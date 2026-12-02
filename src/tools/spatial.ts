import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { BdpClient } from '../bdp-client.js';
import { BdpError } from '../bdp-client.js';
import type { Config } from '../config.js';
import {
  DEFAULT_TAKE,
  errorContent,
  guidSchema,
  isUtcTimestamp,
  listQuery,
  nameContainsFilter,
  pagedContent,
  page,
  paginationSchema,
} from './read-tools-common.js';
import { registerSafeTool } from './register-safe-tool.js';

const nameContains = z.string().min(1).optional()
  .describe('Return only records whose name contains this text (BDP $filter contains(name,...)).');

const ontologyType = z.string().min(1).optional()
  .describe('Filter by ontology type, for example Office or Conference_Room.');

function timestamp(description: string) {
  return z.string().optional().describe(`${description} ISO 8601 UTC timestamp ending in Z.`);
}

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
  MeasurementValue: 'MeasurementValues',
} as const;

export function registerSpatialTools(server: McpServer, client: BdpClient, config: Config): void {
  registerSafeTool(server, config, 'bdp_list_organizations', {
    description: 'List organizations available to the configured BDP identity, optionally filtered by name.',
    inputSchema: { ...paginationSchema, nameContains },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ take, skip, nameContains }) => {
    const request = listQuery(take, skip, nameContainsFilter(nameContains));
    try {
      return pagedContent(await page(client, '/api/Organizations', request.query, request.take, request.skip), request.skip, request.take);
    } catch (error) {
      return errorContent(error, 'Unexpected error while listing organizations');
    }
  });

  registerSafeTool(server, config, 'bdp_list_buildings', {
    description:
      'List buildings. Pass siteId to list the buildings of one site (paging only). ' +
      'Without siteId you can also filter by ontologyType and by update time.',
    inputSchema: {
      ...paginationSchema,
      siteId: guidSchema.optional().describe('List only the buildings of this site. Cannot be combined with the other filters.'),
      ontologyType,
      updatedAfter: timestamp('Only records updated after this time.'),
      updatedBefore: timestamp('Only records updated before this time.'),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ take, skip, siteId, ontologyType, updatedAfter, updatedBefore }) => {
    try {
      const filters = { ontologyType, updatedAfter, updatedBefore };
      const used = Object.entries(filters).filter(([, value]) => value !== undefined).map(([key]) => key);
      if (siteId !== undefined && used.length > 0) {
        throw new BdpError(`siteId cannot be combined with ${used.join(', ')}: listing a site's buildings only supports paging`);
      }
      for (const key of ['updatedAfter', 'updatedBefore'] as const) {
        const value = filters[key];
        if (value !== undefined && !isUtcTimestamp(value)) {
          throw new BdpError(`${key} must be a valid ISO-8601 UTC timestamp ending in Z`);
        }
      }
      const request = listQuery(take, skip, filters);
      const path = siteId === undefined ? '/api/Buildings' : `/api/Sites/${encodeURIComponent(siteId)}/Buildings`;
      return pagedContent(await page(client, path, request.query, request.take, request.skip), request.skip, request.take);
    } catch (error) {
      return errorContent(error, 'Unexpected error while listing buildings');
    }
  });

  registerSafeTool(server, config, 'bdp_list_floors', {
    description: 'List floors belonging to a building, optionally filtered by name.',
    inputSchema: {
      ...paginationSchema,
      nameContains,
      buildingId: guidSchema.describe('Building that contains the floors.'),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ take, skip, nameContains, buildingId }) => {
    const request = listQuery(take, skip, nameContainsFilter(nameContains));
    try {
      const path = `/api/Buildings/${encodeURIComponent(buildingId)}/Floors`;
      return pagedContent(await page(client, path, request.query, request.take, request.skip), request.skip, request.take);
    } catch (error) {
      return errorContent(error, 'Unexpected error while listing floors');
    }
  });

  registerSafeTool(server, config, 'bdp_list_spaces', {
    description:
      'List the spaces of exactly one floor or one building. ' +
      'ontologyType only works together with buildingId, because BDP does not offer it when listing by floor.',
    inputSchema: {
      ...paginationSchema,
      floorId: guidSchema.optional().describe('Floor that contains the spaces.'),
      buildingId: guidSchema.optional().describe('Building that contains the spaces.'),
      ontologyType,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ take, skip, floorId, buildingId, ontologyType }) => {
    try {
      if ((floorId === undefined) === (buildingId === undefined)) {
        throw new BdpError('Provide exactly one parent scope: floorId or buildingId');
      }
      if (floorId !== undefined && ontologyType !== undefined) {
        throw new BdpError('ontologyType can only be used with buildingId, not floorId');
      }
      const request = listQuery(take, skip, { ontologyType });
      const path = floorId !== undefined
        ? `/api/Floors/${encodeURIComponent(floorId)}/Spaces`
        : `/api/Buildings/${encodeURIComponent(buildingId!)}/Spaces`;
      return pagedContent(await page(client, path, request.query, request.take, request.skip), request.skip, request.take);
    } catch (error) {
      return errorContent(error, 'Unexpected error while listing spaces');
    }
  });

  registerSafeTool(server, config, 'bdp_get_entity', {
    description: 'Retrieve one organization, site, building, floor, space, device, group, source, dataset, or measurement by its ID.',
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
