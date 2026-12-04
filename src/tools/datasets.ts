import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { BdpClient } from '../bdp-client.js';
import { BdpError } from '../bdp-client.js';
import type { Config } from '../config.js';
import {
  errorContent,
  guidSchema,
  listQuery,
  nameContainsSchema,
  pagedContent,
  page,
  paginationSchema,
} from './read-tools-common.js';
import { registerSafeTool } from './register-safe-tool.js';

const datasetMembersSchema = z.object({
  buildings: z.array(guidSchema).optional(),
  floors: z.array(guidSchema).optional(),
  spaces: z.array(guidSchema).optional(),
  devices: z.array(guidSchema).optional(),
  measurementValues: z.array(guidSchema).optional(),
}).strict();

const datasetExpirationSchema = z.string().datetime({ offset: false })
  .refine((value) => Date.parse(value) > Date.now(), 'expiresOn must be in the future');

export function registerDatasetTools(server: McpServer, client: BdpClient, config: Config): void {
  registerSafeTool(server, config, 'bdp_create_dataset', {
    description: 'Create a named, expiring dataset containing selected BDP resource IDs.',
    inputSchema: {
      name: z.string().trim().min(1).describe('Non-empty dataset name.'),
      expiresOn: datasetExpirationSchema
        .describe('Future ISO 8601 UTC expiration timestamp ending in Z.'),
      members: datasetMembersSchema.describe('Optional arrays of GUIDs grouped by resource type.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, async ({ name, expiresOn, members }) => {
    try {
      return pagedContent(await client.sendJson('/api/DataSets', { name, expiresOn, members }), 0, 1);
    } catch (error) {
      return errorContent(error, 'Unexpected error while creating the dataset');
    }
  });

  registerSafeTool(server, config, 'bdp_list_datasets', {
    description: 'List datasets visible to the configured BDP identity, optionally filtered by name.',
    inputSchema: {
      ...paginationSchema,
      nameContains: nameContainsSchema,
      orderBy: z.enum(['NameAscending', 'NameDescending', 'CreatedOnAscending', 'CreatedOnDescending']).optional()
        .describe('Result order (NameAscending when omitted).'),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ take, skip, nameContains, orderBy }) => {
    const request = listQuery(take, skip, { name: nameContains, orderBy });
    try {
      return pagedContent(await page(client, '/api/DataSets', request.query, request.take, request.skip), request.skip, request.take);
    } catch (error) {
      return errorContent(error, 'Unexpected error while listing datasets');
    }
  });

  registerSafeTool(server, config, 'bdp_get_dataset', {
    description: 'Retrieve one dataset by its GUID.',
    inputSchema: { datasetId: guidSchema.describe('GUID of the dataset.') },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ datasetId }) => {
    try {
      const response = await client.getJson(`/api/DataSets/${encodeURIComponent(datasetId)}`);
      return pagedContent(response, 0, 1);
    } catch (error) {
      return errorContent(error, 'Unexpected error while retrieving the dataset');
    }
  });

  registerSafeTool(server, config, 'bdp_update_dataset', {
    description:
      'Change the name, expiry, or members of a dataset. Give at least one. ' +
      'Members are replaced as a whole, not merged: list every member you want to keep, in every category.',
    inputSchema: {
      datasetId: guidSchema.describe('GUID of the dataset to change.'),
      name: z.string().trim().min(1).optional().describe('New dataset name.'),
      expiresOn: datasetExpirationSchema.optional().describe('New future ISO 8601 UTC expiration timestamp ending in Z.'),
      members: datasetMembersSchema.optional()
        .describe('The complete new member list. Categories you omit become empty.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, async ({ datasetId, name, expiresOn, members }) => {
    try {
      // BDP supports only JSON Patch "replace" on these three top-level paths; /members must be sent whole.
      const operations: { op: 'replace'; path: string; value: unknown }[] = [];
      if (name !== undefined) operations.push({ op: 'replace', path: '/name', value: name });
      if (expiresOn !== undefined) operations.push({ op: 'replace', path: '/expiresOn', value: expiresOn });
      if (members !== undefined) {
        operations.push({
          op: 'replace',
          path: '/members',
          value: {
            buildings: members.buildings ?? [],
            floors: members.floors ?? [],
            spaces: members.spaces ?? [],
            devices: members.devices ?? [],
            measurementValues: members.measurementValues ?? [],
          },
        });
      }
      if (operations.length === 0) throw new BdpError('Provide at least one of name, expiresOn, or members');
      const response = await client.patchJson(`/api/DataSets/${encodeURIComponent(datasetId)}`, operations);
      return pagedContent(response, 0, 1);
    } catch (error) {
      return errorContent(error, 'Unexpected error while updating the dataset');
    }
  });

  registerSafeTool(server, config, 'bdp_delete_dataset', {
    description:
      'Permanently delete a dataset. This cannot be undone. The buildings, devices and values the dataset pointed at are not deleted. ' +
      'Only use it when the user explicitly asked to delete this dataset.',
    inputSchema: { datasetId: guidSchema.describe('GUID of the dataset to delete.') },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  }, async ({ datasetId }) => {
    try {
      await client.deleteResource(`/api/DataSets/${encodeURIComponent(datasetId)}`);
      return { content: [{ type: 'text' as const, text: JSON.stringify({ datasetId, result: 'deleted' }) }] };
    } catch (error) {
      return errorContent(error, 'Unexpected error while deleting the dataset');
    }
  });
}
