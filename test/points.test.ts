import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config.js';
import { createServer } from '../src/server.js';

const pointId = '123e4567-e89b-42d3-a456-426614174000';

interface Captured {
  url: URL;
  body: { query: string; variables: Record<string, unknown>; operationName?: string };
}

async function connect(
  options: { readOnly?: boolean; allowDestructive?: boolean } = {},
  reply: () => Response = () => Response.json({
    data: { updatePoint: { statusCode: 200, identity: { id: pointId, path: 'Fictional/Path' }, metadata: [] } },
  }),
) {
  const config: Config = {
    baseUrl: 'https://example.test',
    tenantId: 'example-tenant',
    clientId: 'example-client',
    clientSecret: 'example-secret',
    scope: 'example-scope',
    transport: 'stdio',
    httpHost: '127.0.0.1',
    httpPort: 3000,
    readOnly: options.readOnly ?? false,
    allowDestructive: options.allowDestructive ?? false,
  };
  const requests: Captured[] = [];
  const http = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === 'login.microsoftonline.com') {
      return Response.json({ access_token: 'fixture-token', expires_in: 3600 });
    }
    requests.push({ url, body: JSON.parse(String(init?.body)) as Captured['body'] });
    return reply();
  });
  const server = createServer(config, http);
  const client = new Client({ name: 'points-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return {
    client,
    requests,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

function text(result: Awaited<ReturnType<Client['callTool']>>): string {
  const first: unknown = Array.isArray(result.content) ? result.content[0] : undefined;
  if (typeof first !== 'object' || first === null || !('text' in first) || typeof first.text !== 'string') {
    throw new Error('Expected text content');
  }
  return first.text;
}

describe('bdp_update_point', () => {
  it('is neither listed nor callable in read-only mode', async () => {
    const { client, requests, close } = await connect({ readOnly: true });
    try {
      expect((await client.listTools()).tools.map((tool) => tool.name)).not.toContain('bdp_update_point');
      const result = await client.callTool({ name: 'bdp_update_point', arguments: { pointId, newValue: '21' } });
      expect(result.isError).toBe(true);
      expect(requests).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it('is listed when writes are enabled, without needing the destructive flag', async () => {
    const { client, close } = await connect({ readOnly: false, allowDestructive: false });
    try {
      const tool = (await client.listTools()).tools.find(({ name }) => name === 'bdp_update_point');
      expect(tool?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
    } finally {
      await close();
    }
  });

  it('sends the fixed mutation with the values only as variables, and returns the written result', async () => {
    const { client, requests, close } = await connect();
    try {
      const result = await client.callTool({ name: 'bdp_update_point', arguments: { pointId, newValue: '21.5' } });
      expect(result.isError).not.toBe(true);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.url.pathname).toBe('/graphql');
      expect(requests[0]?.body.variables).toEqual({ pointId, newValue: '21.5' });
      expect(requests[0]?.body.query).toContain('updatePoint(pointId: $pointId, newValue: $newValue)');
      expect(requests[0]?.body.query).not.toContain(pointId);
      expect(JSON.parse(text(result))).toEqual({
        pointId,
        newValue: '21.5',
        result: { statusCode: 200, identity: { id: pointId, path: 'Fictional/Path' }, metadata: [] },
      });
    } finally {
      await close();
    }
  });

  it.each([
    [21.5, '21.5'],
    [0, '0'],
    [true, 'true'],
    [false, 'false'],
  ])('sends %j as the text %j', async (value, expected) => {
    const { client, requests, close } = await connect();
    try {
      const result = await client.callTool({ name: 'bdp_update_point', arguments: { pointId, newValue: value } });
      expect(result.isError).not.toBe(true);
      expect(requests[0]?.body.variables.newValue).toBe(expected);
    } finally {
      await close();
    }
  });

  it.each([
    ['an invalid point ID', { pointId: 'not-a-guid', newValue: '1' }],
    ['an empty value', { pointId, newValue: '' }],
    ['a missing value', { pointId }],
    ['a non-finite number', { pointId, newValue: Number.POSITIVE_INFINITY }],
    ['an oversized value', { pointId, newValue: 'x'.repeat(257) }],
  ])('rejects %s before any API call', async (_label, args) => {
    const { client, requests, close } = await connect();
    try {
      const result = await client.callTool({ name: 'bdp_update_point', arguments: args });
      expect(result.isError).toBe(true);
      expect(requests).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it.each([
    ['UNAUTHENTICATED', 'credentials'],
    ['FORBIDDEN', 'not writeable'],
    ['BAD_USER_INPUT', 'point ID'],
  ])('maps the GraphQL %s error to a clear message without echoing the response', async (code, expected) => {
    const { client, close } = await connect({}, () => Response.json({
      data: { updatePoint: null },
      errors: [{ message: 'private fixture detail', extensions: { code } }],
    }));
    try {
      const result = await client.callTool({ name: 'bdp_update_point', arguments: { pointId, newValue: '1' } });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain(code);
      expect(text(result)).toContain(expected);
      expect(text(result)).not.toContain('private fixture');
    } finally {
      await close();
    }
  });

  it('reports an unknown GraphQL error code and an HTTP failure without leaking bodies', async () => {
    const unknown = await connect({}, () => Response.json({ errors: [{ message: 'private fixture', extensions: { code: 'TEAPOT' } }] }));
    try {
      const result = await unknown.client.callTool({ name: 'bdp_update_point', arguments: { pointId, newValue: '1' } });
      expect(result.isError).toBe(true);
      expect(text(result)).toBe('BDP rejected the write (TEAPOT)');
    } finally {
      await unknown.close();
    }

    const failing = await connect({}, () => Response.json({ detail: 'private fixture' }, { status: 502 }));
    try {
      const result = await failing.client.callTool({ name: 'bdp_update_point', arguments: { pointId, newValue: '1' } });
      expect(result.isError).toBe(true);
      expect(text(result)).toBe('BDP GraphQL request failed (HTTP 502)');
    } finally {
      await failing.close();
    }
  });

  it('does not report success when BDP returns no result', async () => {
    const { client, close } = await connect({}, () => Response.json({ data: { updatePoint: null } }));
    try {
      const result = await client.callTool({ name: 'bdp_update_point', arguments: { pointId, newValue: '1' } });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain('may not have been written');
    } finally {
      await close();
    }
  });

  it('does not make bdp_graphql_query able to send the same mutation', async () => {
    const { client, requests, close } = await connect();
    try {
      const result = await client.callTool({
        name: 'bdp_graphql_query',
        arguments: { query: `mutation { updatePoint(pointId: "${pointId}", newValue: "1") { statusCode } }` },
      });
      expect(result.isError).toBe(true);
      expect(requests).toHaveLength(0);
    } finally {
      await close();
    }
  });
});

describe('tool annotations', () => {
  it('every registered tool declares explicit read-only and destructive hints, with every flag enabled', async () => {
    const { client, close } = await connect({ readOnly: false, allowDestructive: true });
    try {
      const { tools } = await client.listTools();
      expect(tools.length).toBeGreaterThan(0);
      for (const tool of tools) {
        expect(typeof tool.annotations?.readOnlyHint, `${tool.name} readOnlyHint`).toBe('boolean');
        expect(typeof tool.annotations?.destructiveHint, `${tool.name} destructiveHint`).toBe('boolean');
        expect(tool.annotations?.readOnlyHint && tool.annotations.destructiveHint, `${tool.name} contradictory`).toBeFalsy();
      }
    } finally {
      await close();
    }
  });

  it('exposes only read-only tools in read-only mode, even when the destructive flag is set', async () => {
    const { client, close } = await connect({ readOnly: true, allowDestructive: true });
    try {
      const { tools } = await client.listTools();
      expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
    } finally {
      await close();
    }
  });
});
