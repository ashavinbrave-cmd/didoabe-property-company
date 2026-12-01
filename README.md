# Didoabe Property Company Website

A lightweight React and Vite website for Didoabe Property Company. The frontend is static; public vacancy applications and inquiries are passed through Cloudflare Pages Functions to the private management portal. The website itself does not store submissions.

## Features

- Home, about, services, landlord, tenant, process, reporting information, FAQ, contact, and Vacant Houses sections.
- A homepage Vacant Houses carousel and a dedicated listings page available from desktop and mobile navigation. Included listings are labelled demonstrations, not confirmed Didoabe vacancies.
- Responsive navigation and light/dark display themes.
- A browser-only rental income scenario calculator. It has no prefilled rent or fee rate and uses only values entered by the visitor.
- General contact forms validate locally and prepare WhatsApp drafts. The visitor must review the draft and press **Send** in WhatsApp before the company receives it. Vacancy applications and inquiries use a same-origin, spam-protected portal proxy when configured. Telephone, email, and map links are also provided.
- Local property photos with generated smaller JPEG variants, intrinsic dimensions, responsive source selection, lazy loading below the fold, and a one-shot branded fallback if an image fails to load.
- Browser metadata is updated for the active site section. Hash-based navigation keeps the site on one static document.

The reporting panel is a layout illustration; it contains no real client, tenant, rent, fee, transaction, or payment data. Service availability, scope, fees, costs, and payment arrangements must be confirmed with the company for each property.

## Company information

The source content includes the company name, contact information, Kampala office addresses, postal address, listed service areas, mission, and values. Verify these facts and any service terms with the company before publication.

Main content is maintained in `src/data/companyData.ts`. Site sections are in `src/components/`, with application navigation and page metadata in `src/App.tsx`.

## Run locally

Use a supported Node.js version for the installed Vite release, then run:

```sh
npm ci
npm run dev
```

Vite opens the homepage at `http://localhost:3000`. The homepage carousel advances automatically in both directions; the Vacant Houses page is available from the navigation. For temporary testing from another device on the same network, run `npm run dev:lan`; this exposes the development server to the local network.
The standalone Vite server does not run Cloudflare Pages Functions. The online submission routes are available in Cloudflare Pages once the deployment settings below are configured.

The included listings are demonstration data only. Application and vacancy inquiry submissions use same-origin Cloudflare Pages Functions. Configure production and preview bindings independently: keep preview submissions disabled until a staging portal is provisioned, and enable production only with the production portal origin and matching server-side credentials. WhatsApp, telephone, email, and office address values remain placeholders and are not linked until all official contact details are supplied and verified.

## Checks

```sh
npm run typecheck
npm test
npm run build
```

`npm run lint` is an alias for the TypeScript checks; ESLint is not configured.

## Cloudflare Pages deployment

Create a Pages project using this repository and configure these bindings for the environment being deployed:

- **Build command:** `npm run build`
- **Build output directory:** `dist`
- **Build variable:** `VITE_TURNSTILE_SITE_KEY` (the public Turnstile site key; not a secret)
- **Pages runtime variables:** `PUBLIC_SITE_ORIGIN` (exact public origin), `PORTAL_API_BASE_URL` (portal origin, only after staging is provisioned), and `TURNSTILE_SECRET_KEY` (encrypted secret)
- **Pages secret:** `PUBLIC_API_KEY` (encrypted portal `PUBLIC_API_KEY`, when required by the portal)

`functions/api/public/applications.ts` and `functions/api/public/inquiries.ts` provide the same-origin submission routes. Keep all portal credentials in Cloudflare Pages runtime variables/secrets; never use a `VITE_` name for them. The proxy returns a service-unavailable response when its site origin, portal base URL, API key, or Turnstile secret is missing, so submissions remain disabled until configured. Do not configure preview submissions against production; enable them only after a private portal staging environment exists. Set the Cloudflare Turnstile widget hostname to the public website hostname.
Before enabling staging, also set the private portal's own `PUBLIC_SITE_ORIGIN` to the exact public website origin.

The app uses hash-based navigation, so page sections do not need rewrite rules. `public/_headers` provides response headers and cache policies copied into `dist` by Vite. Its Content Security Policy includes hashes for the two inline scripts in `index.html`; update those hashes if either script changes. Cloudflare Pages serves the built files and Functions; no Node.js API server or database is required.

The site generates its canonical URL from the deployed origin. A sitemap with absolute URLs is not included because the production domain must be confirmed first.

## Source archive

From the project root, run `./scripts/package-source.ps1`. The script excludes `node_modules`, `dist`, `.aistudio`, existing release archives, environment files, and ZIP files. Deploy `dist/`; do not upload the source archive as the site.

`src/assets/images/` mirrors the base JPEG photos in `public/assets/images/`; smaller responsive variants are stored beside the published base images. These copies are not full-resolution photographic originals.
