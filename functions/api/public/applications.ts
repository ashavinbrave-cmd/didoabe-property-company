import { handlePublicSubmission } from './_shared/submission';

interface Env {
  PUBLIC_SITE_ORIGIN?: string;
  PORTAL_API_BASE_URL?: string;
  PUBLIC_API_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
}

export function onRequestPost({ request, env }: { request: Request; env: Env }): Promise<Response> {
  return handlePublicSubmission(request, env, 'applications');
}
