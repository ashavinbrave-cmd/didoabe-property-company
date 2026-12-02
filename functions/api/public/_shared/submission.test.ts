import assert from 'node:assert/strict';
import test from 'node:test';
import { handlePublicSubmission } from './submission';

const env = {
  PUBLIC_SITE_ORIGIN: 'https://public.example',
  PORTAL_API_BASE_URL: 'https://portal.example',
  PUBLIC_API_KEY: 'server-only-key',
  TURNSTILE_SECRET_KEY: 'turnstile-secret',
};

const application = {
  propertyId: 'property-123',
  propertyName: 'Untrusted browser label',
  applicantName: 'Amina Example',
  applicantEmail: 'amina@example.com',
  applicantPhone: '+256772123456',
  occupation: '',
  moveInDate: '',
  householdSize: 1,
  message: '',
  turnstileToken: 'valid-turnstile-token',
  website: '',
};

const inquiry = {
  preferredLocation: 'Kira',
  visitorName: 'Amina Example',
  visitorEmail: 'amina@example.com',
  visitorPhone: '+256772123456',
  subject: 'Vacancy inquiry for Kira',
  message: 'Please notify me about vacancies in Kira.',
  turnstileToken: 'valid-turnstile-token',
  website: '',
};

function request(body: unknown, origin = 'https://public.example') {
  return new Request('https://public.example/api/public/applications', {
    method: 'POST',
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      'Idempotency-Key': '1234567890abcdef',
    },
    body: JSON.stringify(body),
  });
}

async function withMockedFetch(
  mock: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
  run: () => Promise<void>,
) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mock as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('forwards the application contract with server-only auth and idempotency', async () => {
  await withMockedFetch(async (input, init) => {
    if (input === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
      const body = new URLSearchParams(String(init?.body));
      assert.equal(body.get('secret'), env.TURNSTILE_SECRET_KEY);
      assert.equal(body.get('response'), application.turnstileToken);
      return Response.json({ success: true, hostname: 'public.example' });
    }

    assert.equal(input, 'https://portal.example/api/public/applications');
    assert.equal(new Headers(init?.headers).get('x-didoabe-api-key'), env.PUBLIC_API_KEY);
    assert.equal(new Headers(init?.headers).get('Idempotency-Key'), '1234567890abcdef');
    assert.deepEqual(JSON.parse(String(init?.body)), {
      propertyId: 'property-123',
      applicantName: 'Amina Example',
      applicantEmail: 'amina@example.com',
      applicantPhone: '+256772123456',
      occupation: '',
      moveInDate: '',
      householdSize: 1,
      message: '',
    });
    return new Response(null, { status: 201 });
  }, async () => {
    const response = await handlePublicSubmission(request(application), env, 'applications');
    assert.equal(response.status, 202);
    assert.deepEqual(await response.json(), { ok: true });
  });
});

test('forwards vacancy inquiries using the portal inquiry contract', async () => {
  let portalPayload: unknown;
  await withMockedFetch(async (input, init) => {
    if (input === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
      return Response.json({ success: true, hostname: 'public.example' });
    }
    assert.equal(input, 'https://portal.example/api/public/inquiries');
    portalPayload = JSON.parse(String(init?.body));
    return new Response(null, { status: 200 });
  }, async () => {
    const response = await handlePublicSubmission(request(inquiry), env, 'inquiries');
    assert.equal(response.status, 202);
    assert.deepEqual(portalPayload, {
      preferredLocation: 'Kira',
      visitorName: 'Amina Example',
      visitorEmail: 'amina@example.com',
      visitorPhone: '+256772123456',
      subject: 'Vacancy inquiry for Kira',
      message: 'Please notify me about vacancies in Kira.',
    });
  });
});

test('allows general inquiries without a preferred location', async () => {
  let portalPayload: unknown;
  await withMockedFetch(async (input, init) => {
    if (input === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
      return Response.json({ success: true, hostname: 'public.example' });
    }
    portalPayload = JSON.parse(String(init?.body));
    return new Response(null, { status: 201 });
  }, async () => {
    const generalInquiry = {
      visitorName: inquiry.visitorName,
      visitorEmail: inquiry.visitorEmail,
      visitorPhone: inquiry.visitorPhone,
      subject: inquiry.subject,
      message: inquiry.message,
      turnstileToken: inquiry.turnstileToken,
      website: inquiry.website,
    };
    const response = await handlePublicSubmission(request(generalInquiry), env, 'inquiries');
    assert.equal(response.status, 202);
    assert.deepEqual(portalPayload, {
      visitorName: inquiry.visitorName,
      visitorEmail: inquiry.visitorEmail,
      visitorPhone: inquiry.visitorPhone,
      subject: inquiry.subject,
      message: inquiry.message,
    });
  });
});

test('fails closed when portal or Turnstile configuration is missing', async () => {
  for (const missingConfig of [
    { ...env, PORTAL_API_BASE_URL: undefined },
    { ...env, TURNSTILE_SECRET_KEY: undefined },
  ]) {
    const response = await handlePublicSubmission(request(application), missingConfig, 'applications');
    assert.equal(response.status, 503);
  }
});

test('fails closed when the portal API key is missing', async () => {
  await withMockedFetch(async () => {
    assert.fail('unconfigured submissions must not contact verification or the portal');
  }, async () => {
    const response = await handlePublicSubmission(
      request(application),
      { ...env, PUBLIC_API_KEY: undefined },
      'applications',
    );
    assert.equal(response.status, 503);
  });
});

test('rejects a foreign origin without contacting verification or the portal', async () => {
  await withMockedFetch(async () => {
    assert.fail('fetch should not be called for a foreign origin');
  }, async () => {
    const response = await handlePublicSubmission(request(application, 'https://attacker.example'), env, 'applications');
    assert.equal(response.status, 403);
  });
});

test('accepts a filled honeypot without contacting verification or the portal', async () => {
  await withMockedFetch(async () => {
    assert.fail('honeypot submissions should not be forwarded');
  }, async () => {
    const response = await handlePublicSubmission(
      request({ ...application, website: 'bot-filled-this' }),
      env,
      'applications',
    );
    assert.equal(response.status, 202);
  });
});

test('rejects invalid form data before verification', async () => {
  await withMockedFetch(async () => {
    assert.fail('invalid submissions should not be verified or forwarded');
  }, async () => {
    const response = await handlePublicSubmission(
      request({ ...inquiry, visitorEmail: 'not-an-email' }),
      env,
      'inquiries',
    );
    assert.equal(response.status, 400);
  });
});

test('rejects inquiry names longer than the portal accepts before verification', async () => {
  await withMockedFetch(async () => {
    assert.fail('invalid inquiry names must not be verified or forwarded');
  }, async () => {
    const response = await handlePublicSubmission(
      request({ ...inquiry, visitorName: 'A'.repeat(121) }),
      env,
      'inquiries',
    );
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { ok: false, error: 'invalid_submission' });
  });
});

test('rejects oversized request bodies', async () => {
  const response = await handlePublicSubmission(
    request({ ...application, message: 'x'.repeat(10_000) }),
    env,
    'applications',
  );
  assert.equal(response.status, 413);
});

test('rejects a Turnstile token verified for a different hostname', async () => {
  await withMockedFetch(async () => Response.json({ success: true, hostname: 'attacker.example' }), async () => {
    const response = await handlePublicSubmission(request(application), env, 'applications');
    assert.equal(response.status, 403);
  });
});

test('fails closed with a temporary error when Turnstile verification times out', async () => {
  await withMockedFetch(async () => {
    throw new DOMException('The request was aborted.', 'AbortError');
  }, async () => {
    const response = await handlePublicSubmission(request(application), env, 'applications');
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { ok: false, error: 'verification_unavailable' });
  });
});

test('returns an upstream error when the portal request times out', async () => {
  await withMockedFetch(async (input) => {
    if (input === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
      return Response.json({ success: true, hostname: 'public.example' });
    }
    throw new DOMException('The request was aborted.', 'AbortError');
  }, async () => {
    const response = await handlePublicSubmission(request(inquiry), env, 'inquiries');
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { ok: false, error: 'portal_unavailable' });
  });
});
