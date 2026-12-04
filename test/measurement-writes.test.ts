import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config.js';
import { createServer } from '../src/server.js';

const id = '123e4567-e89b-42d3-a456-426614174000';
const TOOL = 'bdp_update_measurement_value';

interface Captured {
  url: URL;
  method: string | undefined;
  headers: Record<string, string>;
  body: unknown;
}

async function connect(
  options: { readOnly?: boolean; allowDestructive?: boolean } = {},
  reply: () => Response = () => Response.json({ id, value: 72 }),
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
    requests.push({
      url,
      method: init?.method,
      headers: init?.headers as Record<string, string>,
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    });
    return reply();
  });
  const server = createServer(config, http);
  const client = new Client({ name: 'measurement-writes-test', version: '1.0.0' });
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

describe(TOOL, () => {
  it('is neither listed nor callable in read-only mode', async () => {
    const { client, requests, close } = await connect({ readOnly: true, allowDestructive: true });
    try {
      expect((await client.listTools()).tools.map((tool) => tool.name)).not.toContain(TOOL);
      const result = await client.callTool({ name: TOOL, arguments: { measurementValueId: id, value: 1 } });
      expect(result.isError).toBe(true);
      expect(requests).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it('is listed with write annotations when writes are enabled, without the destructive flag', async () => {
    const { client, close } = await connect({ readOnly: false, allowDestructive: false });
    try {
      const tool = (await client.listTools()).tools.find(({ name }) => name === TOOL);
      expect(tool?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
    } finally {
      await close();
    }
  });

  it('sends a JSON Patch replace of /value to the documented endpoint', async () => {
    const { client, requests, close } = await connect();
    try {
      const result = await client.callTool({ name: TOOL, arguments: { measurementValueId: id, value: 72.5 } });
      expect(result.isError).not.toBe(true);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.method).toBe('PATCH');
      expect(requests[0]?.url.pathname).toBe(`/api/MeasurementValues/${id}`);
      expect(requests[0]?.headers['Content-Type']).toBe('application/json-patch+json');
      expect(requests[0]?.body).toEqual([{ op: 'replace', path: '/value', value: 72.5 }]);
      expect(JSON.parse(text(result))).toEqual({ measurementValueId: id, value: 72.5, result: { id, value: 72 } });
    } finally {
      await close();
    }
  });

  it.each([[0], [-3.5], [21], [1e-7]])('sends the JSON number %j unchanged', async (value) => {
    const { client, requests, close } = await connect();
    try {
      const result = await client.callTool({ name: TOOL, arguments: { measurementValueId: id, value } });
      expect(result.isError).not.toBe(true);
      expect(requests[0]?.body).toEqual([{ op: 'replace', path: '/value', value }]);
    } finally {
      await close();
    }
  });

  it('treats 204 No Content as success, without claiming BDP returned data', async () => {
    const { client, close } = await connect({}, () => new Response(null, { status: 204 }));
    try {
      const result = await client.callTool({ name: TOOL, arguments: { measurementValueId: id, value: 1 } });
      expect(result.isError).not.toBe(true);
      expect(JSON.parse(text(result)).result).toBe('BDP accepted the write (no content returned)');
    } finally {
      await close();
    }
  });

  it.each([
    ['an invalid GUID', { measurementValueId: 'not-a-guid', value: 1 }],
    ['a missing value', { measurementValueId: id }],
    ['a boolean value', { measurementValueId: id, value: true }],
    ['a text value', { measurementValueId: id, value: '21' }],
    ['a null value', { measurementValueId: id, value: null }],
    ['an object value', { measurementValueId: id, value: { a: 1 } }],
    ['a non-finite number', { measurementValueId: id, value: Number.POSITIVE_INFINITY }],
  ])('rejects %s before any API call', async (_label, args) => {
    const { client, requests, close } = await connect();
    try {
      const result = await client.callTool({ name: TOOL, arguments: args });
      expect(result.isError).toBe(true);
      expect(requests).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it.each([
    [400, 'HTTP 400; check the request fields'],
    [403, 'HTTP 403; the identity is not authorized'],
    [404, 'HTTP 404; the requested resource was not found'],
    [424, 'HTTP 424; a required upstream resource could not be reached'],
  ])('maps HTTP %i to a clear error without leaking the response body', async (status, message) => {
    const { client, close } = await connect({}, () => Response.json({ detail: 'private fixture' }, { status }));
    try {
      const result = await client.callTool({ name: TOOL, arguments: { measurementValueId: id, value: 1 } });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain(message);
      expect(text(result)).not.toContain('private fixture');
    } finally {
      await close();
    }
  });

  it('retries once with a fresh token after a 401, then reports success', async () => {
    let calls = 0;
    const { client, requests, close } = await connect({}, () => (++calls === 1 ? new Response(null, { status: 401 }) : Response.json({ id })));
    try {
      const result = await client.callTool({ name: TOOL, arguments: { measurementValueId: id, value: 1 } });
      expect(result.isError).not.toBe(true);
      expect(requests).toHaveLength(2);
      expect(requests[1]?.body).toEqual(requests[0]?.body);
    } finally {
      await close();
    }
  });
});
