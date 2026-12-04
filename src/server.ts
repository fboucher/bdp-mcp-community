import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { BdpClient } from './bdp-client.js';
import type { Config } from './config.js';
import { registerGraphqlTools } from './tools/graphql.js';
import { registerDatasetTools } from './tools/datasets.js';
import { registerCuratedGraphqlTools } from './tools/graphql-curated.js';
import { registerInventoryTools } from './tools/inventory.js';
import { registerMeasurementWriteTools } from './tools/measurement-writes.js';
import { registerMeasurementTools } from './tools/measurements.js';
import { registerPointTools } from './tools/points.js';
import { registerSitesTool } from './tools/sites.js';
import { registerSpatialTools } from './tools/spatial.js';

export function createServer(config: Config, http: typeof fetch = fetch): McpServer {
  const server = new McpServer({ name: 'bdp-mcp-community', version: '0.1.0' });
  const client = new BdpClient(config, http);
  registerSitesTool(server, client, config);
  registerGraphqlTools(server, client, config);
  registerCuratedGraphqlTools(server, client, config);
  registerSpatialTools(server, client, config);
  registerInventoryTools(server, client, config);
  registerDatasetTools(server, client, config);
  registerMeasurementTools(server, client, config);
  registerMeasurementWriteTools(server, client, config);
  registerPointTools(server, client, config);
  return server;
}
