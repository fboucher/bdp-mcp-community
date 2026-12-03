import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { BdpError } from '../bdp-client.js';
import type { BdpClient } from '../bdp-client.js';
import type { Config } from '../config.js';
import { guidSchema } from './read-tools-common.js';
import { registerSafeTool } from './register-safe-tool.js';

/**
 * Fixed mutation text from the GraphQL reference (mutations.md). It is never built from user input:
 * the point ID and value travel only as variables.
 */
const UPDATE_POINT_MUTATION = `mutation UpdatePoint($pointId: UUID!, $newValue: String) {
  updatePoint(pointId: $pointId, newValue: $newValue) {
    statusCode
    identity { id path }
    metadata { key value }
  }
}`;

const GRAPHQL_ERROR_MESSAGES: Record<string, string> = {
  UNAUTHENTICATED: 'BDP rejected the credentials (UNAUTHENTICATED)',
  FORBIDDEN: 'BDP refused the write (FORBIDDEN): the identity lacks write permission, or the point is not writeable',
  BAD_USER_INPUT: 'BDP rejected the input (BAD_USER_INPUT): check the point ID and that the value format suits the point',
};

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function firstErrorCode(errors: unknown[]): string | undefined {
  const code = record(record(errors[0])?.extensions)?.code;
  return typeof code === 'string' ? code : undefined;
}

/** Turn a GraphQL response into the written result, or throw a BdpError that never echoes the response body. */
function writtenResult(status: number, body: unknown): unknown {
  if (status < 200 || status >= 300) {
    throw new BdpError(`BDP GraphQL request failed (HTTP ${status})`);
  }
  const errors = record(body)?.errors;
  if (Array.isArray(errors) && errors.length > 0) {
    const code = firstErrorCode(errors);
    throw new BdpError((code && GRAPHQL_ERROR_MESSAGES[code]) ?? `BDP rejected the write${code ? ` (${code})` : ''}`);
  }
  const result = record(record(body)?.data)?.updatePoint;
  if (result === null || result === undefined) {
    throw new BdpError('BDP returned no result for the write; the value may not have been written');
  }
  return result;
}

export function registerPointTools(server: McpServer, client: BdpClient, config: Config): void {
  registerSafeTool(server, config, 'bdp_update_point', {
    description:
      'Write a new value to one writeable BDP point through the GraphQL updatePoint mutation. ' +
      'This can change real building equipment, so only use it when the user explicitly asked for that value. ' +
      'BDP refuses points that are not writeable.',
    inputSchema: {
      pointId: guidSchema.describe('GUID of the point to write.'),
      newValue: z.union([z.string().min(1).max(256), z.number().finite(), z.boolean()])
        .describe('The value to write. BDP receives it as text, so 21.5 and "21.5" are equivalent.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, async ({ pointId, newValue }) => {
    const value = String(newValue);
    try {
      const { status, body } = await client.graphqlRequest(UPDATE_POINT_MUTATION, { pointId, newValue: value }, 'UpdatePoint');
      const result = writtenResult(status, body);
      return { content: [{ type: 'text' as const, text: JSON.stringify({ pointId, newValue: value, result }) }] };
    } catch (error) {
      return {
        isError: true as const,
        content: [{ type: 'text' as const, text: error instanceof BdpError ? error.message : 'Unexpected error while writing the point' }],
      };
    }
  });
}
