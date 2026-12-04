import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config.js';
import { createServer } from '../src/server.js';

const id = '123e4567-e89b-42d3-a456-426614174000';
const other = '00000000-0000-0000-0000-000000000002';

interface Captured {
  url: URL;
  method: string | undefined;
  headers: Record<string, string>;
  body: unknown;
}

async function connect(
  options: { readOnly?: boolean; allowDestructive?: boolean } = {},
  reply: () => Response = () => Response.json({ id, name: 'Fictional dataset' }),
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
  const client = new Client({ name: 'dataset-writes-test', version: '1.0.0' });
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

describe('bdp_update_dataset', () => {
  it('is hidden in read-only mode and listed as a non-destructive write otherwise', async () => {
    const readOnly = await connect({ readOnly: true, allowDestructive: true });
    try {
      expect((await readOnly.client.listTools()).tools.map((tool) => tool.name)).not.toContain('bdp_update_dataset');
    } finally {
      await readOnly.close();
    }
    const writable = await connect();
    try {
      const tool = (await writable.client.listTools()).tools.find(({ name }) => name === 'bdp_update_dataset');
      expect(tool?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
    } finally {
      await writable.close();
    }
  });

  it('sends one JSON Patch replace per changed top-level property', async () => {
    const { client, requests, close } = await connect();
    try {
      const result = await client.callTool({
        name: 'bdp_update_dataset',
        arguments: { datasetId: id, name: 'Renamed', expiresOn: '2099-01-01T00:00:00Z' },
      });
      expect(result.isError).not.toBe(true);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.method).toBe('PATCH');
      expect(requests[0]?.url.pathname).toBe(`/api/DataSets/${id}`);
      expect(requests[0]?.headers['Content-Type']).toBe('application/json-patch+json');
      expect(requests[0]?.body).toEqual([
        { op: 'replace', path: '/name', value: 'Renamed' },
        { op: 'replace', path: '/expiresOn', value: '2099-01-01T00:00:00Z' },
      ]);
    } finally {
      await close();
    }
  });

  it('replaces members as a whole, filling omitted categories with empty arrays', async () => {
    const { client, requests, close } = await connect();
    try {
      await client.callTool({ name: 'bdp_update_dataset', arguments: { datasetId: id, members: { devices: [id, other] } } });
      expect(requests[0]?.body).toEqual([{
        op: 'replace',
        path: '/members',
        value: { buildings: [], floors: [], spaces: [], devices: [id, other], measurementValues: [] },
      }]);
    } finally {
      await close();
    }
  });

  it.each([
    ['nothing to change', { datasetId: id }],
    ['a blank name', { datasetId: id, name: '   ' }],
    ['a past expiry', { datasetId: id, expiresOn: '2000-01-01T00:00:00Z' }],
    ['an invalid member GUID', { datasetId: id, members: { floors: ['nope'] } }],
    ['an unknown member category', { datasetId: id, members: { rooms: [id] } }],
    ['an invalid dataset GUID', { datasetId: 'nope', name: 'x' }],
  ])('rejects %s before any API call', async (_label, args) => {
    const { client, requests, close } = await connect();
    try {
      const result = await client.callTool({ name: 'bdp_update_dataset', arguments: args });
      expect(result.isError).toBe(true);
      expect(requests).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it.each([
    [400, 'HTTP 400'],
    [403, 'HTTP 403'],
    [404, 'HTTP 404'],
    [413, 'HTTP 413'],
    [424, 'HTTP 424'],
  ])('maps HTTP %i to a clear error without leaking the response body', async (status, message) => {
    const { client, close } = await connect({}, () => Response.json({ detail: 'private fixture' }, { status }));
    try {
      const result = await client.callTool({ name: 'bdp_update_dataset', arguments: { datasetId: id, name: 'x' } });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain(message);
      expect(text(result)).not.toContain('private fixture');
    } finally {
      await close();
    }
  });
});

describe('bdp_delete_dataset', () => {
  it('needs both writes and the destructive flag', async () => {
    for (const options of [{ readOnly: true, allowDestructive: true }, { readOnly: false, allowDestructive: false }]) {
      const { client, requests, close } = await connect(options);
      try {
        expect((await client.listTools()).tools.map((tool) => tool.name)).not.toContain('bdp_delete_dataset');
        const result = await client.callTool({ name: 'bdp_delete_dataset', arguments: { datasetId: id } });
        expect(result.isError).toBe(true);
        expect(requests).toHaveLength(0);
      } finally {
        await close();
      }
    }
  });

  it('is listed with the destructive hint when both flags are set', async () => {
    const { client, close } = await connect({ readOnly: false, allowDestructive: true });
    try {
      const tool = (await client.listTools()).tools.find(({ name }) => name === 'bdp_delete_dataset');
      expect(tool?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    } finally {
      await close();
    }
  });

  it.each([
    ['an empty 200', () => new Response(null, { status: 200 })],
    ['a 204', () => new Response(null, { status: 204 })],
    ['a 200 with a JSON body', () => Response.json({ deleted: true })],
  ])('sends DELETE to the dataset route and reports success for %s', async (_label, reply) => {
    const { client, requests, close } = await connect({ readOnly: false, allowDestructive: true }, reply);
    try {
      const result = await client.callTool({ name: 'bdp_delete_dataset', arguments: { datasetId: id } });
      expect(result.isError).not.toBe(true);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.method).toBe('DELETE');
      expect(requests[0]?.url.pathname).toBe(`/api/DataSets/${id}`);
      expect(requests[0]?.body).toBeUndefined();
      expect(JSON.parse(text(result))).toEqual({ datasetId: id, result: 'deleted' });
    } finally {
      await close();
    }
  });

  it('rejects an invalid GUID and reports a 404 without leaking the body', async () => {
    const bad = await connect({ readOnly: false, allowDestructive: true });
    try {
      const result = await bad.client.callTool({ name: 'bdp_delete_dataset', arguments: { datasetId: 'nope' } });
      expect(result.isError).toBe(true);
      expect(bad.requests).toHaveLength(0);
    } finally {
      await bad.close();
    }

    const missing = await connect({ readOnly: false, allowDestructive: true }, () => Response.json({ detail: 'private fixture' }, { status: 404 }));
    try {
      const result = await missing.client.callTool({ name: 'bdp_delete_dataset', arguments: { datasetId: id } });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain('HTTP 404');
      expect(text(result)).not.toContain('private fixture');
    } finally {
      await missing.close();
    }
  });
});
