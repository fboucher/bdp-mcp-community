import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { BdpError } from '../bdp-client.js';
import type { BdpClient } from '../bdp-client.js';
import type { Config } from '../config.js';
import { DEFAULT_TAKE, MAX_TAKE, errorContent, guidSchema, paginationSchema } from './read-tools-common.js';
import { registerSafeTool } from './register-safe-tool.js';

/**
 * Curated, read-only GraphQL tools. Every query below is fixed text assembled only from the constant
 * fragments in this file; caller-supplied values travel solely as GraphQL variables.
 */

const BRICK_PREFIX = 'https://brickschema.org/schema/Brick#';
const MAX_LISTED_ITEMS = 50;
const MAX_ERROR_MESSAGE = 200;

type JsonObject = Record<string, unknown>;

function record(value: unknown): JsonObject | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonObject : undefined;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Run a fixed query and return `data`, or throw a BdpError. The first GraphQL error message is kept (bounded) to expose schema drift. */
async function runFixedQuery(
  client: BdpClient,
  query: string,
  variables: Record<string, unknown>,
  operationName: string,
): Promise<JsonObject> {
  const { status, body } = await client.graphqlRequest(query, variables, operationName);
  if (status < 200 || status >= 300) throw new BdpError(`BDP GraphQL request failed (HTTP ${status})`);
  const errors = list(record(body)?.errors);
  if (errors.length > 0) {
    const first = record(errors[0]);
    const code = record(first?.extensions)?.code;
    const message = typeof first?.message === 'string' ? first.message.slice(0, MAX_ERROR_MESSAGE) : 'unknown error';
    throw new BdpError(`BDP GraphQL query failed${typeof code === 'string' ? ` (${code})` : ''}: ${message}`);
  }
  const data = record(record(body)?.data);
  if (!data) throw new BdpError('BDP GraphQL response did not contain data');
  return data;
}

const BUILDING_OVERVIEW_QUERY = (includeZones: boolean) => `query BuildingOverview($buildingId: UUID!) {
  buildings(where: { id: { eq: $buildingId } }) {
    id
    name
    area
    referenceId
    type
    levels { id name area rooms { id } }${includeZones ? '\n    zones { id name type }' : ''}
  }
}`;

/** Accept a Brick class name such as Air_Temperature_Sensor, or a full ontology URI. */
export function resolvePointType(pointType: string): string {
  if (/^https?:\/\/\S+$/i.test(pointType)) return pointType;
  if (/^[A-Za-z][A-Za-z0-9_]*$/.test(pointType)) return `${BRICK_PREFIX}${pointType}`;
  throw new BdpError('pointType must be a Brick class name such as Air_Temperature_Sensor, or a full http(s) URI');
}

function findPointsQuery(filters: { type: boolean; writeable: boolean; name: boolean }): string {
  const clauses = [
    ...(filters.type ? ['{ exactType: { eq: $exactType } }'] : []),
    ...(filters.writeable ? ['{ isWriteable: { eq: true } }'] : []),
    ...(filters.name ? ['{ name: { contains: $name } }'] : []),
  ];
  const where = clauses.length > 0 ? `where: { and: [ ${clauses.join(' ')} ] }, ` : '';
  const declarations = [
    '$buildingId: UUID!',
    '$take: Int',
    '$skip: Int',
    ...(filters.type ? ['$exactType: String'] : []),
    ...(filters.name ? ['$name: String'] : []),
  ].join(', ');
  return `query FindEquipmentPoints(${declarations}) {
  buildings(where: { id: { eq: $buildingId } }) {
    id
    points(${where}order: { name: ASC }, take: $take, skip: $skip) {
      id name exactType value unit dataType isWriteable timestamp
    }
  }
}`;
}

export function registerCuratedGraphqlTools(server: McpServer, client: BdpClient, config: Config): void {
  registerSafeTool(server, config, 'bdp_building_overview', {
    description:
      'Summarize one building in a single call: its levels with a room count each, and optionally its zones. ' +
      'Use it to get a map of a building before asking for equipment or points.',
    inputSchema: {
      buildingId: guidSchema.describe('GUID of the building.'),
      includeZones: z.boolean().optional().describe('Also list the building\'s zones (default false).'),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ buildingId, includeZones = false }) => {
    try {
      const data = await runFixedQuery(client, BUILDING_OVERVIEW_QUERY(includeZones), { buildingId }, 'BuildingOverview');
      const building = record(list(data.buildings)[0]);
      if (!building) throw new BdpError('No building with this ID was found');

      const levels = list(building.levels).map((level) => {
        const item = record(level) ?? {};
        return { id: item.id, name: item.name, area: item.area, roomCount: list(item.rooms).length };
      });
      const zones = list(building.zones).map((zone) => {
        const item = record(zone) ?? {};
        return { id: item.id, name: item.name, type: item.type };
      });
      const truncated = levels.length > MAX_LISTED_ITEMS || (includeZones && zones.length > MAX_LISTED_ITEMS);
      const output = {
        building: { id: building.id, name: building.name, area: building.area, referenceId: building.referenceId, type: building.type },
        levelCount: levels.length,
        levels: levels.slice(0, MAX_LISTED_ITEMS),
        ...(includeZones ? { zoneCount: zones.length, zones: zones.slice(0, MAX_LISTED_ITEMS) } : {}),
        truncated,
        ...(truncated ? { hint: `Only the first ${MAX_LISTED_ITEMS} levels and zones are listed; use bdp_graphql_query for the rest.` } : {}),
      };
      return { content: [{ type: 'text' as const, text: JSON.stringify(output) }] };
    } catch (error) {
      return errorContent(error, 'Unexpected error while building the overview');
    }
  });

  registerSafeTool(server, config, 'bdp_find_equipment_points', {
    description:
      'Find points (sensors, setpoints, commands, statuses) in one building, optionally by type, writeability, or name. ' +
      'Returns each point\'s id, current value, unit and isWriteable; the id is what bdp_update_point needs. ' +
      'pointType matches that exact class only, not its subclasses.',
    inputSchema: {
      ...paginationSchema,
      buildingId: guidSchema.describe('GUID of the building to search.'),
      pointType: z.string().min(1).optional()
        .describe(`Brick class name such as Air_Temperature_Sensor or CO2_Sensor (expanded to ${BRICK_PREFIX}<name>), or a full http(s) URI.`),
      writeableOnly: z.boolean().optional().describe('Return only writeable points, such as setpoints (default false).'),
      nameContains: z.string().min(1).optional().describe('Return only points whose name contains this text.'),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ take, skip, buildingId, pointType, writeableOnly, nameContains }) => {
    try {
      const exactType = pointType === undefined ? undefined : resolvePointType(pointType);
      const boundedTake = Math.min(take ?? DEFAULT_TAKE, MAX_TAKE);
      const offset = skip ?? 0;
      const query = findPointsQuery({ type: exactType !== undefined, writeable: writeableOnly === true, name: nameContains !== undefined });
      // Ask for one extra row so hasMore is exact rather than a guess.
      const variables: Record<string, unknown> = { buildingId, take: boundedTake + 1, skip: offset };
      if (exactType !== undefined) variables.exactType = exactType;
      if (nameContains !== undefined) variables.name = nameContains;

      const data = await runFixedQuery(client, query, variables, 'FindEquipmentPoints');
      const building = record(list(data.buildings)[0]);
      if (!building) throw new BdpError('No building with this ID was found');
      const rows = list(building.points);
      const items = rows.slice(0, boundedTake);
      const hasMore = rows.length > boundedTake;
      const output = {
        items,
        pagination: {
          skip: offset,
          take: boundedTake,
          returned: items.length,
          hasMore,
          ...(hasMore ? { nextSkip: offset + items.length } : {}),
        },
        ...(hasMore ? { hint: `More points are available; request skip=${offset + items.length} to continue.` } : {}),
      };
      return { content: [{ type: 'text' as const, text: JSON.stringify(output) }] };
    } catch (error) {
      return errorContent(error, 'Unexpected error while finding points');
    }
  });
}
