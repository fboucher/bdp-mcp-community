import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { BdpClient } from '../bdp-client.js';
import type { Config } from '../config.js';
import { errorContent, guidSchema } from './read-tools-common.js';
import { registerSafeTool } from './register-safe-tool.js';

export function registerMeasurementWriteTools(server: McpServer, client: BdpClient, config: Config): void {
  registerSafeTool(server, config, 'bdp_update_measurement_value', {
    description:
      'Write a new numeric value to one writeable BDP measurement value (for example a temperature setpoint) with a JSON Patch replace. ' +
      'This can change real building equipment, so only use it when the user explicitly asked for that value. ' +
      'BDP refuses values that are not writeable (isWriteable false). For text or on/off points use bdp_update_point instead.',
    inputSchema: {
      measurementValueId: guidSchema.describe('GUID of the measurement value to write.'),
      value: z.number().finite().describe('The new numeric value.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, async ({ measurementValueId, value }) => {
    try {
      const path = `/api/MeasurementValues/${encodeURIComponent(measurementValueId)}`;
      const response = await client.patchJson(path, [{ op: 'replace', path: '/value', value }]);
      // The BDP spec documents 204 No Content; tolerate a 200 body from other deployments.
      const result = response.data === null ? 'BDP accepted the write (no content returned)' : response.data;
      return { content: [{ type: 'text' as const, text: JSON.stringify({ measurementValueId, value, result }) }] };
    } catch (error) {
      return errorContent(error, 'Unexpected error while writing the measurement value');
    }
  });
}
