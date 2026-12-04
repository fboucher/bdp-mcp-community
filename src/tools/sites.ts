import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { BdpClient } from '../bdp-client.js';
import type { Config } from '../config.js';
import {
  errorContent,
  guidSchema,
  listQuery,
  metadataSchema,
  nameContainsSchema,
  nameOrderBySchema,
  pagedContent,
  page,
  paginationSchema,
} from './read-tools-common.js';
import { registerSafeTool } from './register-safe-tool.js';

export function registerSitesTool(server: McpServer, client: BdpClient, config: Config): void {
  registerSafeTool(server, config, 'bdp_list_sites', {
    description: 'List sites visible to the configured BDP identity. Pass organizationId to list only that organization\'s sites.',
    inputSchema: {
      ...paginationSchema,
      organizationId: guidSchema.optional().describe('List only the sites of this organization.'),
      nameContains: nameContainsSchema,
      metadata: metadataSchema,
      orderBy: nameOrderBySchema,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ take, skip, organizationId, nameContains, ...filters }) => {
    const request = listQuery(take, skip, { name: nameContains, ...filters });
    try {
      const path = organizationId === undefined
        ? '/api/Sites'
        : `/api/Organizations/${encodeURIComponent(organizationId)}/Sites`;
      return pagedContent(await page(client, path, request.query, request.take, request.skip), request.skip, request.take);
    } catch (error) {
      return errorContent(error, 'Unexpected error while listing sites');
    }
  });
}
