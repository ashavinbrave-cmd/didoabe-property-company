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

const pendingSubmissionKeys = new Map<string, string>();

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
  const response = await fetch(`/api/public/${route}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify({ ...payload, ...verification }),
  });
  if (!response.ok) throw new Error('Public submission failed.');
  pendingSubmissionKeys.delete(fingerprint);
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
