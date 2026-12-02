export interface PublicSubmissionEnv {
  PUBLIC_SITE_ORIGIN?: string;
  PORTAL_API_BASE_URL?: string;
  PUBLIC_API_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
}

type SubmissionKind = 'applications' | 'inquiries';

const MAX_BODY_BYTES = 8 * 1024;
const MAX_TEXT_LENGTH = 500;
const TURNSTILE_TIMEOUT_MS = 8_000;
const PORTAL_TIMEOUT_MS = 12_000;

function jsonResponse(status: number, body: { ok: false; error: string } | { ok: true }) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function configuredOrigin(value: string | undefined, allowLocalHttp = false): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const localHttp = allowLocalHttp && url.protocol === 'http:' &&
      (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
    if ((!localHttp && url.protocol !== 'https:') || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

async function readLimitedBody(request: Request): Promise<string | null> {
  const reader = request.body?.getReader();
  if (!reader) return '';

  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown, minLength = 1, maxLength = MAX_TEXT_LENGTH): value is string {
  return typeof value === 'string' && value.trim().length >= minLength && value.length <= maxLength;
}

function validEmail(value: unknown): value is string {
  return text(value, 3, 254) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function validPhone(value: unknown): value is string {
  return text(value, 7, 40) && /^[+\d][\d\s().-]*$/.test(value);
}

function validApplication(value: Record<string, unknown>): boolean {
  return text(value.propertyId, 1, 128) &&
    text(value.applicantName, 2, 200) &&
    validEmail(value.applicantEmail) &&
    validPhone(value.applicantPhone) &&
    (value.occupation === undefined || text(value.occupation, 0, 200)) &&
    (value.moveInDate === undefined || text(value.moveInDate, 0, 40)) &&
    (value.householdSize === undefined ||
      (typeof value.householdSize === 'number' && Number.isInteger(value.householdSize) &&
        value.householdSize >= 1 && value.householdSize <= 30)) &&
    (value.message === undefined || text(value.message, 0, MAX_TEXT_LENGTH));
}

function validInquiry(value: Record<string, unknown>): boolean {
  return (value.propertyId === undefined || text(value.propertyId, 1, 128)) &&
    (value.preferredLocation === undefined || text(value.preferredLocation, 0, 180)) &&
    text(value.visitorName, 2, 120) &&
    validEmail(value.visitorEmail) &&
    (value.visitorPhone === undefined || validPhone(value.visitorPhone)) &&
    text(value.subject, 2, 200) &&
    text(value.message, 2, MAX_TEXT_LENGTH);
}

async function verifyTurnstile(token: string, secret: string, hostname: string): Promise<boolean> {
  const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ secret, response: token }),
    signal: AbortSignal.timeout(TURNSTILE_TIMEOUT_MS),
  });
  if (!response.ok) return false;
  const result: unknown = await response.json();
  return isRecord(result) && result.success === true && result.hostname === hostname;
}

export async function handlePublicSubmission(
  request: Request,
  env: PublicSubmissionEnv,
  kind: SubmissionKind,
): Promise<Response> {
  if (request.method !== 'POST') {
    return jsonResponse(405, { ok: false, error: 'method_not_allowed' });
  }

  const expectedOrigin = configuredOrigin(env.PUBLIC_SITE_ORIGIN, true);
  const portalBaseUrl = configuredOrigin(env.PORTAL_API_BASE_URL);
  const publicApiKey = env.PUBLIC_API_KEY?.trim();
  if (!expectedOrigin || !portalBaseUrl || !publicApiKey || !env.TURNSTILE_SECRET_KEY?.trim()) {
    return jsonResponse(503, { ok: false, error: 'submission_service_unavailable' });
  }
  if (request.headers.get('Origin') !== expectedOrigin) {
    return jsonResponse(403, { ok: false, error: 'origin_not_allowed' });
  }
  const contentType = request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    return jsonResponse(415, { ok: false, error: 'json_required' });
  }
  const idempotencyKey = request.headers.get('Idempotency-Key');
  if (!idempotencyKey || !/^[A-Za-z0-9._~-]{16,128}$/.test(idempotencyKey)) {
    return jsonResponse(400, { ok: false, error: 'idempotency_key_required' });
  }

  const rawBody = await readLimitedBody(request);
  if (rawBody === null) return jsonResponse(413, { ok: false, error: 'request_too_large' });

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return jsonResponse(400, { ok: false, error: 'invalid_json' });
  }
  if (!isRecord(body) || !text(body.turnstileToken, 1, 2048) || !text(body.website, 0, 200)) {
    return jsonResponse(400, { ok: false, error: 'invalid_submission' });
  }
  if (body.website.trim()) return jsonResponse(202, { ok: true });

  const valid = kind === 'applications' ? validApplication(body) : validInquiry(body);
  if (!valid) return jsonResponse(400, { ok: false, error: 'invalid_submission' });

  let verified: boolean;
  try {
    verified = await verifyTurnstile(
      body.turnstileToken,
      env.TURNSTILE_SECRET_KEY!,
      new URL(expectedOrigin).hostname,
    );
  } catch {
    return jsonResponse(503, { ok: false, error: 'verification_unavailable' });
  }
  if (!verified) return jsonResponse(403, { ok: false, error: 'verification_failed' });

  const portalPayload = kind === 'applications'
    ? {
        propertyId: body.propertyId,
        applicantName: body.applicantName,
        applicantEmail: body.applicantEmail,
        applicantPhone: body.applicantPhone,
        ...(body.occupation !== undefined ? { occupation: body.occupation } : {}),
        ...(body.moveInDate !== undefined ? { moveInDate: body.moveInDate } : {}),
        ...(body.householdSize !== undefined ? { householdSize: body.householdSize } : {}),
        ...(body.message !== undefined ? { message: body.message } : {}),
      }
    : {
        ...(body.propertyId !== undefined ? { propertyId: body.propertyId } : {}),
        ...(body.preferredLocation !== undefined ? { preferredLocation: body.preferredLocation } : {}),
        visitorName: body.visitorName,
        visitorEmail: body.visitorEmail,
        ...(body.visitorPhone !== undefined ? { visitorPhone: body.visitorPhone } : {}),
        subject: body.subject,
        message: body.message,
      };

  let upstream: Response;
  try {
    upstream = await fetch(`${portalBaseUrl}/api/public/${kind}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-didoabe-api-key': publicApiKey,
        'Idempotency-Key': idempotencyKey,
      },
      redirect: 'manual',
      body: JSON.stringify(portalPayload),
      signal: AbortSignal.timeout(PORTAL_TIMEOUT_MS),
    });
  } catch {
    return jsonResponse(502, { ok: false, error: 'portal_unavailable' });
  }
  if (!upstream.ok) return jsonResponse(502, { ok: false, error: 'portal_rejected_submission' });
  return jsonResponse(202, { ok: true });
}
