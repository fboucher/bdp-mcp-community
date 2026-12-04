import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { BdpClient } from '../bdp-client.js';
import { BdpError } from '../bdp-client.js';
import type { Config } from '../config.js';
import {
  commissionedStatusSchema,
  errorContent,
  guidSchema,
  listQuery,
  metadataSchema,
  nameContainsSchema,
  pagedContent,
  page,
  paginationSchema,
  referenceIdSchema,
  requireUtcTimestamp,
  scopedRoute,
} from './read-tools-common.js';
import { registerSafeTool } from './register-safe-tool.js';

/** Parent routes of the BDP OpenAPI spec (v3) for current measurement values. */
const valueScopes = {
  buildingId: 'Buildings',
  floorId: 'Floors',
  spaceId: 'Spaces',
  deviceId: 'Devices',
  deviceGroupId: 'DeviceGroups',
  datasetId: 'DataSets',
} as const;

/**
 * Parent routes for historical values. The spec spells the single-measurement route
 * `/api/MeasurementValue/{id}/HistoricalValues` (singular), unlike `/api/MeasurementValues/{id}`.
 */
const historyScopes = {
  buildingId: 'Buildings',
  floorId: 'Floors',
  spaceId: 'Spaces',
  deviceId: 'Devices',
  deviceGroupId: 'DeviceGroups',
  measurementValueId: 'MeasurementValue',
} as const;

const scope = (what: string) => guidSchema.optional().describe(`Scope the results to this ${what} (give exactly one scope).`);

const MEASUREMENT_CONTEXTS = ['Room', 'Building', 'Level', 'Site', 'outdoorSpace', 'Zone', 'Wing', 'None'] as const;

export function registerMeasurementTools(server: McpServer, client: BdpClient, config: Config): void {
  registerSafeTool(server, config, 'bdp_get_measurement_values', {
    description:
      'List current measurement values (sensor readings, setpoints, states) for exactly one building, floor, space, ' +
      'device, device group, or dataset. Each item includes its id, value, unit, timestamp and isWriteable.',
    inputSchema: {
      ...paginationSchema,
      buildingId: scope('building'),
      floorId: scope('floor'),
      spaceId: scope('space'),
      deviceId: scope('device'),
      deviceGroupId: scope('device group'),
      datasetId: scope('dataset'),
      nameContains: nameContainsSchema,
      ontologyType: z.string().min(1).optional().describe('Return only values whose ontology type contains this text.'),
      unit: z.string().min(1).optional().describe('Return only values whose unit contains this text.'),
      isWriteable: z.boolean().optional().describe('true for only writeable values (setpoints), false for only read-only ones.'),
      referenceId: referenceIdSchema,
      metadata: metadataSchema,
      updatedAfter: z.string().optional().describe('Only values that changed after this ISO 8601 UTC timestamp ending in Z.'),
      context: z.enum(MEASUREMENT_CONTEXTS).optional().describe('Return only values with this context.'),
      commissionedStatus: commissionedStatusSchema,
      orderBy: z.enum(['TimestampAscending', 'TimestampDescending']).optional().describe('Result order.'),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ take, skip, buildingId, floorId, spaceId, deviceId, deviceGroupId, datasetId, nameContains, ...filters }) => {
    try {
      const { path } = scopedRoute('MeasurementValues', valueScopes, {
        buildingId, floorId, spaceId, deviceId, deviceGroupId, datasetId,
      });
      requireUtcTimestamp('updatedAfter', filters.updatedAfter);
      const request = listQuery(take, skip, { name: nameContains, ...filters });
      return pagedContent(await page(client, path, request.query, request.take, request.skip), request.skip, request.take);
    } catch (error) {
      return errorContent(error, 'Unexpected error while retrieving measurement values');
    }
  });

  registerSafeTool(server, config, 'bdp_get_historical_values', {
    description:
      'Retrieve historical (time-series) values for exactly one measurement value, device, device group, space, floor, or building, ' +
      'optionally within a UTC time range. Prefer one measurementValueId or deviceId: a wide scope with a long range returns a lot of data.',
    inputSchema: {
      ...paginationSchema,
      measurementValueId: scope('measurement value'),
      deviceId: scope('device'),
      deviceGroupId: scope('device group'),
      spaceId: scope('space'),
      floorId: scope('floor'),
      buildingId: scope('building'),
      from: z.string().optional().describe('Start of the time range, ISO 8601 UTC timestamp ending in Z.'),
      to: z.string().optional().describe('End of the time range, ISO 8601 UTC timestamp ending in Z.'),
      orderBy: z.enum(['TimestampAscending', 'TimestampDescending']).optional()
        .describe('Result order (TimestampAscending when omitted).'),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ take, skip, buildingId, floorId, spaceId, deviceId, deviceGroupId, measurementValueId, from, to, orderBy }) => {
    try {
      const { path } = scopedRoute('HistoricalValues', historyScopes, {
        buildingId, floorId, spaceId, deviceId, deviceGroupId, measurementValueId,
      });
      requireUtcTimestamp('from', from);
      requireUtcTimestamp('to', to);
      if (from !== undefined && to !== undefined && Date.parse(from) >= Date.parse(to)) {
        throw new BdpError('from must be earlier than to');
      }
      const request = listQuery(take, skip, { from, to, orderBy });
      return pagedContent(await page(client, path, request.query, request.take, request.skip), request.skip, request.take);
    } catch (error) {
      return errorContent(error, 'Unexpected error while retrieving historical values');
    }
  });
}
