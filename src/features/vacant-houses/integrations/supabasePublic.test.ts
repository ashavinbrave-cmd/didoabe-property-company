import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getPublicSubmissionErrorMessage,
  PublicSubmissionError,
  submitPublicApplication,
  submitVacancyInquiry,
} from './supabasePublic';

const verification = { turnstileToken: 'turnstile-token', website: '' };
const application = {
  propertyId: 'property-123',
  propertyReference: 'ref-123',
  propertyName: 'Kira House',
  propertyLocation: 'Kira',
  monthlyRentUgx: 850000,
  applicantFullName: 'Amina Example',
  applicantEmail: 'amina@example.com',
  telephoneNumber: '+256772123456',
  preferredAlternativeLocation: 'Ntinda',
  submittedAt: '2026-10-03T00:00:00.000Z',
};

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

test('posts applications to the same-origin proxy and reuses an idempotency key on retry', async () => {
  const calls: Array<{ url: RequestInfo | URL; init?: RequestInit }> = [];
  await withMockedFetch(async (url, init) => {
    calls.push({ url, init });
    return new Response(null, { status: calls.length === 1 ? 502 : 202 });
  }, async () => {
    await assert.rejects(submitPublicApplication(application, verification));
    await submitPublicApplication(application, { ...verification, turnstileToken: 'fresh-token' });
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, '/api/public/applications');
  const firstHeaders = new Headers(calls[0].init?.headers);
  const secondHeaders = new Headers(calls[1].init?.headers);
  assert.match(firstHeaders.get('Idempotency-Key') ?? '', /^[A-Za-z0-9._~-]{16,128}$/);
  assert.equal(secondHeaders.get('Idempotency-Key'), firstHeaders.get('Idempotency-Key'));
  assert.equal(firstHeaders.get('x-didoabe-api-key'), null);
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), {
    propertyId: 'property-123',
    applicantName: 'Amina Example',
    applicantEmail: 'amina@example.com',
    applicantPhone: '+256772123456',
    occupation: '',
    moveInDate: '',
    householdSize: 1,
    message: 'Preferred alternative location: Ntinda',
    turnstileToken: 'fresh-token',
    website: '',
  });
});

test('posts vacancy inquiries to the same-origin proxy', async () => {
  let url: RequestInfo | URL | undefined;
  let body: unknown;
  await withMockedFetch(async (input, init) => {
    url = input;
    body = JSON.parse(String(init?.body));
    return new Response(null, { status: 202 });
  }, () => submitVacancyInquiry({
    visitorName: 'Amina Example',
    visitorEmail: 'amina@example.com',
    preferredLocation: 'Kira',
    telephoneNumber: '+256772123456',
    submittedAt: '2026-10-03T00:00:00.000Z',
  }, verification));

  assert.equal(url, '/api/public/inquiries');
  assert.deepEqual(body, {
    visitorName: 'Amina Example',
    visitorEmail: 'amina@example.com',
    visitorPhone: '+256772123456',
    preferredLocation: 'Kira',
    subject: 'Vacancy inquiry for Kira',
    message: 'Please notify me about vacancies in Kira.',
    turnstileToken: 'turnstile-token',
    website: '',
  });
});

test('maps safe proxy error codes to useful public inquiry messages', async () => {
  await withMockedFetch(async () => Response.json(
    { ok: false, error: 'verification_failed', detail: 'must not be shown' },
    { status: 403 },
  ), async () => {
    await assert.rejects(
      submitVacancyInquiry({
        visitorName: 'Amina Example',
        visitorEmail: 'amina@example.com',
        preferredLocation: 'Kira',
        telephoneNumber: '+256772123456',
        submittedAt: '2026-10-03T00:00:00.000Z',
      }, verification),
      (error: unknown) => {
        assert.ok(error instanceof PublicSubmissionError);
        assert.equal(error.code, 'verification_failed');
        assert.match(getPublicSubmissionErrorMessage(error, 'inquiry'), /spam check/i);
        assert.doesNotMatch(error.message, /must not be shown/);
        return true;
      },
    );
  });
});

test('uses a connection message for browser network failures', () => {
  assert.match(
    getPublicSubmissionErrorMessage(new TypeError('fetch failed'), 'inquiry'),
    /connection problem/i,
  );
});

test('aborted submissions remain unconfirmed and reuse their idempotency key on retry', async () => {
  const calls: Array<{ init?: RequestInit }> = [];
  await withMockedFetch(async (_url, init) => {
    calls.push({ init });
    if (calls.length === 1) throw new DOMException('The request was aborted.', 'AbortError');
    return new Response(null, { status: 202 });
  }, async () => {
    await assert.rejects(
      submitVacancyInquiry({
        visitorName: 'Amina Example',
        visitorEmail: 'amina@example.com',
        preferredLocation: 'Kira',
        telephoneNumber: '+256772123456',
        submittedAt: '2026-10-03T00:00:00.000Z',
      }, verification),
      (error: unknown) => {
        assert.match(getPublicSubmissionErrorMessage(error, 'inquiry'), /connection problem/i);
        return true;
      },
    );
    await submitVacancyInquiry({
      visitorName: 'Amina Example',
      visitorEmail: 'amina@example.com',
      preferredLocation: 'Kira',
      telephoneNumber: '+256772123456',
      submittedAt: '2026-10-03T00:00:00.000Z',
    }, { ...verification, turnstileToken: 'fresh-token' });
  });

  assert.ok(calls[0].init?.signal instanceof AbortSignal);
  assert.equal(
    new Headers(calls[0].init?.headers).get('Idempotency-Key'),
    new Headers(calls[1].init?.headers).get('Idempotency-Key'),
  );
});

test('reports rate-limited proxy responses as a temporary service problem', async () => {
  await withMockedFetch(async () => new Response(null, { status: 429 }), async () => {
    await assert.rejects(
      submitVacancyInquiry({
        visitorName: 'Amina Example',
        visitorEmail: 'amina@example.com',
        preferredLocation: 'Kira',
        telephoneNumber: '+256772123456',
        submittedAt: '2026-10-03T00:00:00.000Z',
      }, verification),
      (error: unknown) => {
        assert.ok(error instanceof PublicSubmissionError);
        assert.equal(error.code, 'submission_service_unavailable');
        assert.match(getPublicSubmissionErrorMessage(error, 'inquiry'), /try again later/i);
        return true;
      },
    );
  });
});
