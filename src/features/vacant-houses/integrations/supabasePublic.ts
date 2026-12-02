import type {
  PropertyApplicationPayload,
  PropertyListing,
  VacantInquiryPayload,
} from '../types/property';
import {
  mapApplicationToManagementPortal,
  mapInquiryToManagementPortal,
} from './managementPortalAdapter';

interface SubmissionVerification {
  turnstileToken: string;
  website: string;
}

const publicSubmissionErrorCodes = [
  'method_not_allowed',
  'submission_service_unavailable',
  'origin_not_allowed',
  'json_required',
  'idempotency_key_required',
  'request_too_large',
  'invalid_json',
  'invalid_submission',
  'verification_unavailable',
  'verification_failed',
  'portal_unavailable',
  'portal_rejected_submission',
] as const;

export type PublicSubmissionErrorCode = typeof publicSubmissionErrorCodes[number];

const publicSubmissionErrorCodeSet = new Set<string>(publicSubmissionErrorCodes);

function isPublicSubmissionErrorCode(value: unknown): value is PublicSubmissionErrorCode {
  return typeof value === 'string' && publicSubmissionErrorCodeSet.has(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class PublicSubmissionError extends Error {
  constructor(readonly code: PublicSubmissionErrorCode) {
    super(code);
    this.name = 'PublicSubmissionError';
  }
}

export function getPublicSubmissionErrorMessage(
  error: unknown,
  form: 'application' | 'inquiry',
): string {
  const subject = form === 'inquiry' ? 'inquiry' : 'application';
  if (!(error instanceof PublicSubmissionError)) {
    return `A connection problem interrupted your ${subject}. We could not confirm it was received. Please check your connection and try again.`;
  }

  if (error.code === 'verification_failed') {
    return `The spam check could not verify your ${subject}. Complete a fresh check and try again; it has not been confirmed as received.`;
  }
  if (error.code === 'verification_unavailable') {
    return `The spam check is temporarily unavailable. Your ${subject} has not been confirmed as received. Please try again later.`;
  }
  if (error.code === 'invalid_submission' || error.code === 'request_too_large') {
    return `Some ${subject} details could not be accepted. Check the form and try again; it has not been confirmed as received.`;
  }
  if (
    error.code === 'submission_service_unavailable' ||
    error.code === 'portal_unavailable' ||
    error.code === 'portal_rejected_submission'
  ) {
    return `The Didoabe management system could not confirm your ${subject}. Please try again later or contact the company directly.`;
  }
  return `We could not confirm your ${subject} was received. Please try again later or contact the company directly.`;
}

const pendingSubmissionKeys = new Map<string, string>();
const PUBLIC_SUBMISSION_TIMEOUT_MS = 25_000;

interface DatabaseProperty {
  id: string;
  title: string;
  location: string;
  district: string | null;
  price_ugx: number | string;
  bedrooms: number;
  bathrooms: number;
  description: string | null;
  rental_conditions: string | null;
  photos: string[] | null;
  facilities: string[] | null;
  reference_code: string | null;
  property_type: string | null;
  is_featured: boolean;
  created_at: string;
}

function getConfig() {
  const url = import.meta.env.VITE_SUPABASE_URL;
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY;
  if (!url || !key) {
    throw new Error('Supabase is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to your environment settings.');
  }
  return { url: url.replace(/\/$/, ''), key };
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const { url, key } = getConfig();
  const response = await fetch(`${url}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
  });
  if (!response.ok) {
    const message = await response.text();
    throw new Error(message || `Supabase request failed (${response.status}).`);
  }
  // PostgREST may return a successful 201 response with an empty body
  // when Prefer: return=minimal is used. Do not try to parse empty text as JSON.
  if (response.status === 204) return undefined as T;
  const responseText = await response.text();
  if (!responseText.trim()) return undefined as T;
  return JSON.parse(responseText) as T;
}

function mapProperty(row: DatabaseProperty): PropertyListing {
  const description = row.description ?? '';
  const daysSinceAdded = (Date.now() - new Date(row.created_at).getTime()) / 86400000;
  return {
    id: row.id,
    referenceCode: row.reference_code || row.id,
    name: row.title,
    location: row.location,
    district: row.district ?? '',
    monthlyRentUgx: Number(row.price_ugx),
    bedrooms: row.bedrooms,
    bathrooms: row.bathrooms,
    shortDescription: description.slice(0, 180),
    fullDescription: description,
    rentalConditions: (row.rental_conditions ?? '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean),
    facilities: row.facilities ?? [],
    images: (row.photos ?? []).map((url) => ({ url, alt: row.title })),
    isFeatured: row.is_featured,
    isRecentlyAdded: daysSinceAdded >= 0 && daysSinceAdded <= 30,
    addedAt: row.created_at,
    propertyType: row.property_type ?? '',
    isSampleData: false,
  };
}

export async function getPublicProperties(): Promise<PropertyListing[]> {
  const rows = await request<DatabaseProperty[]>(
    'properties?select=id,title,location,district,price_ugx,bedrooms,bathrooms,description,rental_conditions,photos,facilities,reference_code,property_type,is_featured,created_at&is_published=eq.true&status=eq.available&order=created_at.desc'
  );
  return rows.map(mapProperty);
}

async function submitPublicForm(
  route: 'applications' | 'inquiries',
  payload: object,
  verification: SubmissionVerification,
): Promise<void> {
  const fingerprint = JSON.stringify({ route, payload });
  let idempotencyKey = pendingSubmissionKeys.get(fingerprint);
  if (!idempotencyKey) {
    idempotencyKey = globalThis.crypto?.randomUUID?.();
    if (!idempotencyKey) {
      throw new Error('Secure submission identifiers are not available in this browser.');
    }
    if (pendingSubmissionKeys.size >= 16) {
      const oldest = pendingSubmissionKeys.keys().next().value;
      if (oldest) pendingSubmissionKeys.delete(oldest);
    }
    pendingSubmissionKeys.set(fingerprint, idempotencyKey);
  }
  const controller = new AbortController();
  const timeoutId = globalThis.setTimeout(() => controller.abort(), PUBLIC_SUBMISSION_TIMEOUT_MS);
  try {
    const response = await fetch(`/api/public/${route}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({ ...payload, ...verification }),
      signal: controller.signal,
    });
    if (!response.ok) {
      let responseError: unknown;
      try {
        const body: unknown = await response.json();
        if (isRecord(body)) responseError = body.error;
      } catch {
        // Use the status-based safe fallback when the proxy response is not JSON.
      }
      const code = isPublicSubmissionErrorCode(responseError)
        ? responseError
        : response.status >= 500 || response.status === 408 || response.status === 429
          ? 'submission_service_unavailable'
          : 'invalid_submission';
      throw new PublicSubmissionError(code);
    }
    pendingSubmissionKeys.delete(fingerprint);
  } finally {
    globalThis.clearTimeout(timeoutId);
  }
}

export async function submitPublicApplication(
  payload: PropertyApplicationPayload,
  verification: SubmissionVerification,
): Promise<void> {
  await submitPublicForm('applications', mapApplicationToManagementPortal(payload), verification);
}

export async function submitVacancyInquiry(
  payload: VacantInquiryPayload,
  verification: SubmissionVerification,
): Promise<void> {
  await submitPublicForm('inquiries', mapInquiryToManagementPortal(payload), verification);
}
