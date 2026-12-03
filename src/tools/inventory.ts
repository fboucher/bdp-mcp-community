import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { BdpClient } from '../bdp-client.js';
import { BdpError } from '../bdp-client.js';
import type { Config } from '../config.js';
import {
  errorContent,
  guidSchema,
  listQuery,
  nameContainsFilter,
  pagedContent,
  page,
  paginationSchema,
} from './read-tools-common.js';
import { registerSafeTool } from './register-safe-tool.js';

const nameContains = z.string().min(1).optional()
  .describe('Return only records whose name contains this text (BDP $filter contains(name,...)).');

/** Parent routes the BDP REST docs define, per resource. Anything else (for example devices by floor) is not offered. */
const deviceScopes = { buildingId: 'Buildings', spaceId: 'Spaces', sourceId: 'Sources' } as const;
const deviceGroupScopes = { buildingId: 'Buildings', sourceId: 'Sources' } as const;

function scopedPath<Scopes extends Record<string, string>>(
  resource: 'Devices' | 'DeviceGroups',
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

export function registerInventoryTools(server: McpServer, client: BdpClient, config: Config): void {
  registerSafeTool(server, config, 'bdp_list_devices', {
    description:
      'List the devices of exactly one building, space, or source. ' +
      'ontologyType works only with buildingId, and nameContains only with spaceId or sourceId, ' +
      'because BDP documents each filter for only those routes.',
    inputSchema: {
      ...paginationSchema,
      buildingId: guidSchema.optional().describe('Building to list devices for.'),
      spaceId: guidSchema.optional().describe('Space to list devices for.'),
      sourceId: guidSchema.optional().describe('Source to list devices for.'),
      ontologyType: z.string().min(1).optional()
        .describe('Filter by device ontology type, for example Air_Temperature_Sensor_Equipment. Only with buildingId.'),
      nameContains,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ take, skip, buildingId, spaceId, sourceId, ontologyType, nameContains }) => {
    try {
      const { scope, path } = scopedPath('Devices', deviceScopes, { buildingId, spaceId, sourceId });
      if (scope === 'buildingId' && nameContains !== undefined) {
        throw new BdpError('nameContains is not available with buildingId; use spaceId or sourceId');
      }
      if (scope !== 'buildingId' && ontologyType !== undefined) {
        throw new BdpError('ontologyType can only be used with buildingId');
      }
      const request = listQuery(take, skip, scope === 'buildingId' ? { ontologyType } : nameContainsFilter(nameContains));
      return pagedContent(await page(client, path, request.query, request.take, request.skip), request.skip, request.take);
    } catch (error) {
      return errorContent(error, 'Unexpected error while listing devices');
    }
  });

  registerSafeTool(server, config, 'bdp_list_device_groups', {
    description:
      'List the device groups of exactly one building or source. ' +
      'nameContains works only with sourceId, because BDP documents no filters for the building route.',
    inputSchema: {
      ...paginationSchema,
      buildingId: guidSchema.optional().describe('Building to list device groups for.'),
      sourceId: guidSchema.optional().describe('Source to list device groups for.'),
      nameContains,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ take, skip, buildingId, sourceId, nameContains }) => {
    try {
      const { scope, path } = scopedPath('DeviceGroups', deviceGroupScopes, { buildingId, sourceId });
      if (scope === 'buildingId' && nameContains !== undefined) {
        throw new BdpError('nameContains is not available with buildingId; use sourceId');
      }
      const request = listQuery(take, skip, nameContainsFilter(nameContains));
      return pagedContent(await page(client, path, request.query, request.take, request.skip), request.skip, request.take);
    } catch (error) {
      return errorContent(error, 'Unexpected error while listing device groups');
    }
  });

  registerSafeTool(server, config, 'bdp_list_sources', {
    description: 'List sources visible to the configured BDP identity.',
    inputSchema: { ...paginationSchema },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ take, skip }) => {
    const request = listQuery(take, skip);
    try {
      return pagedContent(await page(client, '/api/Sources', request.query, request.take, request.skip), request.skip, request.take);
    } catch (error) {
      return errorContent(error, 'Unexpected error while listing sources');
    }
  });
}
