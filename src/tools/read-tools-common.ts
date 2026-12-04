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

/**
 * BDP's OpenAPI spec filters by name with a plain `name` query parameter (a "contains" match),
 * not with an OData `$filter`.
 */
export const nameContainsSchema = z.string().min(1).optional()
  .describe('Return only records whose name contains this text.');

export const referenceIdSchema = z.string().min(1).optional()
  .describe('Return only records whose referenceId contains this text.');

export const metadataSchema = z.string().min(1).optional()
  .describe('BDP metadata sub-query, for example: name.contains("Floor area") and value="12". Sent URL-encoded as the metadata filter.');

export const ontologyTypeSchema = z.string().min(1).optional()
  .describe('Filter by ontology type, for example Office or Air_Temperature_Sensor_Equipment.');

/** BDP hides decommissioned records unless asked; make that visible to callers. */
export const commissionedStatusSchema = z.enum(['All', 'Commissioned', 'Decommissioned']).optional()
  .describe('Which records to return. BDP returns only Commissioned records when this is omitted.');

export const nameOrderBySchema = z.enum(['NameAscending', 'NameDescending']).optional()
  .describe('Result order (NameAscending when omitted).');

/**
 * Resolve exactly one parent scope to its list route, for example `/api/Floors/{id}/Devices`.
 * `scopes` maps each input name to the route segment BDP uses for that parent.
 */
export function scopedRoute<Scopes extends Record<string, string>>(
  resource: string,
  scopes: Scopes,
  ids: Partial<Record<keyof Scopes, string | undefined>>,
): { scope: keyof Scopes; path: string } {
  const selected = (Object.keys(scopes) as (keyof Scopes)[]).filter((scope) => ids[scope] !== undefined);
  if (selected.length !== 1) {
    throw new BdpError(`Provide exactly one parent scope: ${Object.keys(scopes).join(', ')}`);
  }
  const scope = selected[0]!;
  return { scope, path: `/api/${scopes[scope]}/${encodeURIComponent(ids[scope]!)}/${resource}` };
}

/** Throw a clear error when a timestamp input is not a real ISO-8601 UTC time ending in Z. */
export function requireUtcTimestamp(name: string, value: string | undefined): void {
  if (value !== undefined && !isUtcTimestamp(value)) {
    throw new BdpError(`${name} must be a valid ISO-8601 UTC timestamp ending in Z`);
  }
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
