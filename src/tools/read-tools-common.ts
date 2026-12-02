import { z } from 'zod';
import type { BdpClient, BdpResponse, QueryParameters } from '../bdp-client.js';
import { BdpError } from '../bdp-client.js';
import { formatPagedResponse } from './paged-response.js';

export const DEFAULT_TAKE = 20;
export const MAX_TAKE = 100;
/** BDP calls its identifiers GUIDs and does not promise RFC 4122 version bits, so accept any 8-4-4-4-12 hex value. */
export const guidSchema = z.guid();

/** Strict ISO 8601 UTC timestamp ending in Z, with real calendar values (rejects e.g. 2025-02-30). */
export function isUtcTimestamp(value: string): boolean {
  const match = value.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,9})?Z$/);
  if (!match) return false;
  const parsed = new Date(`${match[1]}Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 19) === match[1];
}

/** Documented OData-style name search: `$filter=contains(name,'x')`. Single quotes are doubled per OData. */
export function nameContainsFilter(nameContains: string | undefined): { $filter?: string } {
  return nameContains === undefined ? {} : { $filter: `contains(name,'${nameContains.replaceAll("'", "''")}')` };
}

export const paginationSchema = {
  take: z.number().int().positive().optional()
    .describe('Maximum records to request (capped at 100; default 20).'),
  skip: z.number().int().nonnegative().optional()
    .describe('Number of records to skip (default 0).'),
};

export function listQuery(
  take: number | undefined,
  skip: number | undefined,
  filters: QueryParameters = {},
): { query: QueryParameters; take: number; skip: number } {
  const boundedTake = Math.min(take ?? DEFAULT_TAKE, MAX_TAKE);
  const offset = skip ?? 0;
  return { query: { ...filters, take: boundedTake, skip: offset }, take: boundedTake, skip: offset };
}

export async function page(
  client: BdpClient,
  path: string,
  query: QueryParameters,
  take: number,
  skip: number,
): Promise<BdpResponse> {
  return client.getJson(path, { ...query, take, skip });
}

export function pagedContent(response: BdpResponse, skip: number, take: number) {
  return { content: [{ type: 'text' as const, text: formatPagedResponse(response, skip, take) }] };
}

export function errorContent(error: unknown, fallback: string) {
  return {
    isError: true as const,
    content: [{ type: 'text' as const, text: error instanceof BdpError ? error.message : fallback }],
  };
}
