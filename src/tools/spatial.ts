import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { BdpClient } from '../bdp-client.js';
import { BdpError } from '../bdp-client.js';
import type { Config } from '../config.js';
import {
  DEFAULT_TAKE,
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
} from './read-tools-common.js';
import { registerSafeTool } from './register-safe-tool.js';

const entityTypes = {
  Organization: 'Organizations',
  Site: 'Sites',
  Building: 'Buildings',
  Floor: 'Floors',
  Space: 'Spaces',
  Device: 'Devices',
  DeviceGroup: 'DeviceGroups',
  Source: 'Sources',
  DataSet: 'DataSets',
  EventHub: 'EventHubs',
  MeasurementValue: 'MeasurementValues',
} as const;

export function registerSpatialTools(server: McpServer, client: BdpClient, config: Config): void {
  registerSafeTool(server, config, 'bdp_list_organizations', {
    description: 'List organizations available to the configured BDP identity, optionally filtered by name.',
    inputSchema: { ...paginationSchema, nameContains: nameContainsSchema, orderBy: nameOrderBySchema },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ take, skip, nameContains, orderBy }) => {
    const request = listQuery(take, skip, { name: nameContains, orderBy });
    try {
      return pagedContent(await page(client, '/api/Organizations', request.query, request.take, request.skip), request.skip, request.take);
    } catch (error) {
      return errorContent(error, 'Unexpected error while listing organizations');
    }
  });

  registerSafeTool(server, config, 'bdp_list_buildings', {
    description:
      'List buildings. Pass siteId or organizationId (not both) to list only the buildings of that site or organization.',
    inputSchema: {
      ...paginationSchema,
      siteId: guidSchema.optional().describe('List only the buildings of this site.'),
      organizationId: guidSchema.optional().describe('List only the buildings of this organization.'),
      nameContains: nameContainsSchema,
      referenceId: referenceIdSchema,
      metadata: metadataSchema,
      includeCounts: z.boolean().optional()
        .describe('Also return device and measurement counts per building. Slower, so only ask for it when needed.'),
      orderBy: nameOrderBySchema,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ take, skip, siteId, organizationId, nameContains, ...filters }) => {
    try {
      if (siteId !== undefined && organizationId !== undefined) {
        throw new BdpError('Provide siteId or organizationId, not both');
      }
      const request = listQuery(take, skip, { name: nameContains, ...filters });
      const path = siteId !== undefined
        ? `/api/Sites/${encodeURIComponent(siteId)}/Buildings`
        : organizationId !== undefined
          ? `/api/Organizations/${encodeURIComponent(organizationId)}/Buildings`
          : '/api/Buildings';
      return pagedContent(await page(client, path, request.query, request.take, request.skip), request.skip, request.take);
    } catch (error) {
      return errorContent(error, 'Unexpected error while listing buildings');
    }
  });

  registerSafeTool(server, config, 'bdp_list_floors', {
    description: 'List floors belonging to a building.',
    inputSchema: {
      ...paginationSchema,
      buildingId: guidSchema.describe('Building that contains the floors.'),
      nameContains: nameContainsSchema,
      referenceId: referenceIdSchema,
      metadata: metadataSchema,
      orderBy: nameOrderBySchema,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ take, skip, buildingId, nameContains, ...filters }) => {
    const request = listQuery(take, skip, { name: nameContains, ...filters });
    try {
      const path = `/api/Buildings/${encodeURIComponent(buildingId)}/Floors`;
      return pagedContent(await page(client, path, request.query, request.take, request.skip), request.skip, request.take);
    } catch (error) {
      return errorContent(error, 'Unexpected error while listing floors');
    }
  });

  registerSafeTool(server, config, 'bdp_list_spaces', {
    description: 'List the spaces of exactly one floor or one building.',
    inputSchema: {
      ...paginationSchema,
      floorId: guidSchema.optional().describe('Floor that contains the spaces.'),
      buildingId: guidSchema.optional().describe('Building that contains the spaces.'),
      nameContains: nameContainsSchema,
      referenceId: referenceIdSchema,
      metadata: metadataSchema,
      ontologyType: ontologyTypeSchema,
      commissionedStatus: commissionedStatusSchema,
      orderBy: nameOrderBySchema,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ take, skip, floorId, buildingId, nameContains, ...filters }) => {
    try {
      if ((floorId === undefined) === (buildingId === undefined)) {
        throw new BdpError('Provide exactly one parent scope: floorId or buildingId');
      }
      const request = listQuery(take, skip, { name: nameContains, ...filters });
      const path = floorId !== undefined
        ? `/api/Floors/${encodeURIComponent(floorId)}/Spaces`
        : `/api/Buildings/${encodeURIComponent(buildingId!)}/Spaces`;
      return pagedContent(await page(client, path, request.query, request.take, request.skip), request.skip, request.take);
    } catch (error) {
      return errorContent(error, 'Unexpected error while listing spaces');
    }
  });

  registerSafeTool(server, config, 'bdp_get_entity', {
    description:
      'Retrieve one organization, site, building, floor, space, device, device group, source, dataset, event hub, or measurement value by its ID.',
    inputSchema: {
      entityType: z.enum(Object.keys(entityTypes) as [keyof typeof entityTypes, ...(keyof typeof entityTypes)[]])
        .describe('Type of entity to retrieve.'),
      id: guidSchema.describe('GUID of the entity.'),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ entityType, id }) => {
    try {
      const response = await client.getJson(`/api/${entityTypes[entityType]}/${encodeURIComponent(id)}`);
      return pagedContent(response, 0, DEFAULT_TAKE);
    } catch (error) {
      return errorContent(error, 'Unexpected error while retrieving the entity');
    }
  });
}
