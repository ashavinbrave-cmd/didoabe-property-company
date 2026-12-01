# Private management portal connection

The public Vacant Houses feature currently uses its clearly labelled sample
listings. Application and vacancy inquiry writes are routed through same-origin
Cloudflare Pages Functions in `functions/api/public/`. The private portal has
no staging base URL yet, so the Pages binding must remain unset and the proxy
will fail closed until staging is provisioned.

## Property feed

The portal shape is `ManagementPortalProperty`. The adapter maps portal prices,
descriptions, conditions, and `/uploads/...` photo paths into the public
`PropertyListing` model. It returns `null` for unpublished or non-`Available`
properties. The portal API also enforces this rule for public list, detail,
and application endpoints.

## Applications

The public form gathers applicant name, email, and phone. The adapter maps
these to the portal's `applicantName`, `applicantEmail`, and `applicantPhone`
fields and maps the optional alternative location into `message`. The proxy
forwards only the portal contract and does not rely on the client-supplied
property name; the portal validates and canonicalizes `propertyId`.

## Vacancy inquiries

The public inquiry form collects a name, email, phone, and preferred location.
The adapter generates the required portal inquiry subject and message fields.

## Connection/security boundary

The proxy sends writes to `${PORTAL_API_BASE_URL}/api/public/applications` or
`${PORTAL_API_BASE_URL}/api/public/inquiries`, with `Content-Type:
application/json`, an optional `x-didoabe-api-key` server binding, and the
`Idempotency-Key` header. The portal base is its `APP_URL` origin. The
application and inquiry payloads follow the portal contract documented in
`PUBLIC_SITE_INTEGRATION.md`; no portal response body is exposed to the
browser.

Never put `PUBLIC_API_KEY`, staff credentials, or session tokens into the
public website bundle. Browser CORS is not authentication. Configure
`PUBLIC_SITE_ORIGIN`, `PORTAL_API_BASE_URL`, `TURNSTILE_SECRET_KEY`, and the
public `VITE_TURNSTILE_SITE_KEY` as documented in the root README. Also set the
private portal's own `PUBLIC_SITE_ORIGIN` to the exact public website origin.
Turnstile is
verified server-side, the hidden honeypot is not forwarded, request origin and
schema are checked, and request bodies are capped. The portal also receives an
idempotency key.

The Supabase property-listing GET and all WhatsApp draft flows are unchanged.

