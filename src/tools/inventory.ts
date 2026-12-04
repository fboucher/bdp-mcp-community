import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { BdpClient } from '../bdp-client.js';
import type { Config } from '../config.js';
import {
  commissionedStatusSchema,
  errorContent,
  guidSchema,
  listQuery,
  metadataSchema,
  nameContainsSchema,
  nameOrderBySchema,
  ontologyTypeSchema,
  pagedContent,
  page,
  paginationSchema,
  referenceIdSchema,
  scopedRoute,
} from './read-tools-common.js';
import { registerSafeTool } from './register-safe-tool.js';

/** Parent routes of the BDP OpenAPI spec (v3), per resource. */
const deviceScopes = { buildingId: 'Buildings', floorId: 'Floors', spaceId: 'Spaces', sourceId: 'Sources' } as const;
const deviceGroupScopes = { buildingId: 'Buildings', sourceId: 'Sources' } as const;

export function registerInventoryTools(server: McpServer, client: BdpClient, config: Config): void {
  registerSafeTool(server, config, 'bdp_list_devices', {
    description: 'List the devices of exactly one building, floor, space, or source.',
    inputSchema: {
      ...paginationSchema,
      buildingId: guidSchema.optional().describe('Building to list devices for.'),
      floorId: guidSchema.optional().describe('Floor to list devices for.'),
      spaceId: guidSchema.optional().describe('Space to list devices for.'),
      sourceId: guidSchema.optional().describe('Source to list devices for.'),
      nameContains: nameContainsSchema,
      referenceId: referenceIdSchema,
      metadata: metadataSchema,
      ontologyType: ontologyTypeSchema
        .describe('Exact ontology type, for example Air_Temperature_Sensor_Equipment. Separate several with commas.'),
      productType: z.string().min(1).optional()
        .describe('Exact product type. Separate several with commas.'),
      vendorIdentifier: z.string().min(1).optional()
        .describe('Return only devices whose vendor identifier contains this text.'),
      commissionedStatus: commissionedStatusSchema,
      orderBy: nameOrderBySchema,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ take, skip, buildingId, floorId, spaceId, sourceId, nameContains, ...filters }) => {
    try {
      const { path } = scopedRoute('Devices', deviceScopes, { buildingId, floorId, spaceId, sourceId });
      const request = listQuery(take, skip, { name: nameContains, ...filters });
      return pagedContent(await page(client, path, request.query, request.take, request.skip), request.skip, request.take);
    } catch (error) {
      return errorContent(error, 'Unexpected error while listing devices');
    }
  });

  registerSafeTool(server, config, 'bdp_list_device_groups', {
    description: 'List the device groups of exactly one building or source.',
    inputSchema: {
      ...paginationSchema,
      buildingId: guidSchema.optional().describe('Building to list device groups for.'),
      sourceId: guidSchema.optional().describe('Source to list device groups for.'),
      referenceId: referenceIdSchema,
      metadata: metadataSchema,
      commissionedStatus: commissionedStatusSchema,
      orderBy: z.enum(['SensorCountAscending', 'SensorCountDescending']).optional()
        .describe('Result order (SensorCountAscending when omitted).'),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ take, skip, buildingId, sourceId, ...filters }) => {
    try {
      const { path } = scopedRoute('DeviceGroups', deviceGroupScopes, { buildingId, sourceId });
      const request = listQuery(take, skip, filters);
      return pagedContent(await page(client, path, request.query, request.take, request.skip), request.skip, request.take);
    } catch (error) {
      return errorContent(error, 'Unexpected error while listing device groups');
    }
  });

  registerSafeTool(server, config, 'bdp_list_sources', {
    description: 'List data sources visible to the configured BDP identity.',
    inputSchema: {
      ...paginationSchema,
      nameContains: nameContainsSchema,
      type: z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(8), z.literal(16), z.literal(32)]).optional()
        .describe(
          'Source type: 1 Density, 2 Vergesense, 4 EcoStruxure Building Operation (SEAL), ' +
          '8 EcoStruxure Building Iot Sensors, 16 EcoStruxure Building Operation (SemanticDB), 32 Data Integration Framework.',
        ),
      orderBy: nameOrderBySchema,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ take, skip, nameContains, type, orderBy }) => {
    const request = listQuery(take, skip, { name: nameContains, type, orderBy });
    try {
      return pagedContent(await page(client, '/api/Sources', request.query, request.take, request.skip), request.skip, request.take);
    } catch (error) {
      return errorContent(error, 'Unexpected error while listing sources');
    }
  });

  registerSafeTool(server, config, 'bdp_list_event_hubs', {
    description: 'List the event hubs (telemetry streams) visible to the configured BDP identity.',
    inputSchema: { ...paginationSchema, nameContains: nameContainsSchema, orderBy: nameOrderBySchema },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ take, skip, nameContains, orderBy }) => {
    const request = listQuery(take, skip, { name: nameContains, orderBy });
    try {
      return pagedContent(await page(client, '/api/EventHubs', request.query, request.take, request.skip), request.skip, request.take);
    } catch (error) {
      return errorContent(error, 'Unexpected error while listing event hubs');
    }
  });
}
