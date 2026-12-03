import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { BdpClient } from '../bdp-client.js';
import type { Config } from '../config.js';
import { errorContent, guidSchema } from './read-tools-common.js';
import { registerSafeTool } from './register-safe-tool.js';

export function registerMeasurementWriteTools(server: McpServer, client: BdpClient, config: Config): void {
  registerSafeTool(server, config, 'bdp_update_measurement_value', {
    description:
      'Write a new value to one writeable BDP measurement value (for example a setpoint) with a JSON Patch replace. ' +
      'This can change real building equipment, so only use it when the user explicitly asked for that value. ' +
      'BDP refuses values that are not writeable (isWriteable false) or whose type does not match.',
    inputSchema: {
      measurementValueId: guidSchema.describe('GUID of the measurement value to write.'),
      value: z.union([z.number().finite(), z.boolean(), z.string().max(256)])
        .describe('The new value, typed to match the measurement value: a number for Double or Integer, true or false for Boolean, text for String.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, async ({ measurementValueId, value }) => {
    try {
      const path = `/api/MeasurementValues/${encodeURIComponent(measurementValueId)}`;
      const response = await client.patchJson(path, [{ op: 'replace', path: '/value', value }]);
      // BDP answers 200 with a body or 204 with none, depending on the deployment.
      const result = response.data === null ? 'BDP accepted the write (no content returned)' : response.data;
      return { content: [{ type: 'text' as const, text: JSON.stringify({ measurementValueId, value, result }) }] };
    } catch (error) {
      return errorContent(error, 'Unexpected error while writing the measurement value');
    }
  });
}
