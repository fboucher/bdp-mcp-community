import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { parse } from 'graphql';
import { describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config.js';
import { resolvePointType } from '../src/tools/graphql-curated.js';
import { createServer } from '../src/server.js';

const buildingId = '123e4567-e89b-42d3-a456-426614174000';
const BRICK = 'https://brickschema.org/schema/Brick#';

interface Captured {
  url: URL;
  body: { query: string; variables: Record<string, unknown>; operationName?: string };
}

const overviewReply = () => Response.json({
  data: {
    buildings: [{
      id: buildingId,
      name: 'Fictional HQ',
      area: 1200.5,
      referenceId: 'ref-1',
      type: 'Building',
      levels: [
        { id: 'l1', name: 'Level 1', area: 600, rooms: [{ id: 'r1' }, { id: 'r2' }, { id: 'r3' }] },
        { id: 'l2', name: 'Level 2', area: 600, rooms: [] },
      ],
      zones: [{ id: 'z1', name: 'Zone A', type: 'HVAC_Zone' }],
    }],
  },
});

async function connect(reply: () => Response, readOnly = true) {
  const config: Config = {
    baseUrl: 'https://example.test',
    tenantId: 'example-tenant',
    clientId: 'example-client',
    clientSecret: 'example-secret',
    scope: 'example-scope',
    transport: 'stdio',
    httpHost: '127.0.0.1',
    httpPort: 3000,
    readOnly,
    allowDestructive: false,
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
  const client = new Client({ name: 'curated-test', version: '1.0.0' });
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

function pointsReply(count: number) {
  return () => Response.json({
    data: {
      buildings: [{
        id: buildingId,
        points: Array.from({ length: count }, (_, index) => ({
          id: `p${index}`, name: `Point ${index}`, exactType: `${BRICK}Air_Temperature_Sensor`, value: 21, unit: 'DEG_C',
          dataType: 'DOUBLE', isWriteable: false, timestamp: '2025-01-01T00:00:00Z',
        })),
      }],
    },
  });
}

describe('curated GraphQL tools', () => {
  it('are read-only tools, available even in read-only mode', async () => {
    const { client, close } = await connect(overviewReply, true);
    try {
      const tools = (await client.listTools()).tools;
      for (const name of ['bdp_building_overview', 'bdp_find_equipment_points']) {
        expect(tools.find((tool) => tool.name === name)?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      }
    } finally {
      await close();
    }
  });
});

describe('bdp_building_overview', () => {
  it('sends a fixed query with the building ID only as a variable, and summarizes levels', async () => {
    const { client, requests, close } = await connect(overviewReply);
    try {
      const result = await client.callTool({ name: 'bdp_building_overview', arguments: { buildingId } });
      expect(result.isError).not.toBe(true);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.url.pathname).toBe('/graphql');
      expect(requests[0]?.body.variables).toEqual({ buildingId });
      expect(requests[0]?.body.query).not.toContain(buildingId);
      expect(requests[0]?.body.query).not.toContain('zones');
      expect(requests[0]?.body.operationName).toBe('BuildingOverview');
      const output = JSON.parse(text(result));
      expect(output).toEqual({
        building: { id: buildingId, name: 'Fictional HQ', area: 1200.5, referenceId: 'ref-1', type: 'Building' },
        levelCount: 2,
        levels: [
          { id: 'l1', name: 'Level 1', area: 600, roomCount: 3 },
          { id: 'l2', name: 'Level 2', area: 600, roomCount: 0 },
        ],
        truncated: false,
      });
    } finally {
      await close();
    }
  });

  it('adds zones to the query and the output when asked', async () => {
    const { client, requests, close } = await connect(overviewReply);
    try {
      const result = await client.callTool({ name: 'bdp_building_overview', arguments: { buildingId, includeZones: true } });
      expect(requests[0]?.body.query).toContain('zones { id name type }');
      expect(JSON.parse(text(result)).zones).toEqual([{ id: 'z1', name: 'Zone A', type: 'HVAC_Zone' }]);
      expect(JSON.parse(text(result)).zoneCount).toBe(1);
    } finally {
      await close();
    }
  });

  it('caps the listed levels and says so', async () => {
    const levels = Array.from({ length: 80 }, (_, index) => ({ id: `l${index}`, name: `L${index}`, area: 1, rooms: [] }));
    const { client, close } = await connect(() => Response.json({ data: { buildings: [{ id: buildingId, name: 'Big', levels }] } }));
    try {
      const output = JSON.parse(text(await client.callTool({ name: 'bdp_building_overview', arguments: { buildingId } })));
      expect(output.levelCount).toBe(80);
      expect(output.levels).toHaveLength(50);
      expect(output.truncated).toBe(true);
      expect(output.hint).toContain('bdp_graphql_query');
    } finally {
      await close();
    }
  });

  it('reports an unknown building, an invalid GUID, and failures without echoing bodies', async () => {
    const missing = await connect(() => Response.json({ data: { buildings: [] } }));
    try {
      const result = await missing.client.callTool({ name: 'bdp_building_overview', arguments: { buildingId } });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain('No building');
    } finally {
      await missing.close();
    }

    const invalid = await connect(overviewReply);
    try {
      const result = await invalid.client.callTool({ name: 'bdp_building_overview', arguments: { buildingId: 'nope' } });
      expect(result.isError).toBe(true);
      expect(invalid.requests).toHaveLength(0);
    } finally {
      await invalid.close();
    }

    const failing = await connect(() => Response.json({ detail: 'private fixture' }, { status: 502 }));
    try {
      const result = await failing.client.callTool({ name: 'bdp_building_overview', arguments: { buildingId } });
      expect(result.isError).toBe(true);
      expect(text(result)).toBe('BDP GraphQL request failed (HTTP 502)');
    } finally {
      await failing.close();
    }
  });

  it('surfaces a bounded GraphQL error message so schema drift is diagnosable', async () => {
    const { client, close } = await connect(() => Response.json({
      errors: [{ message: `Cannot query field "zones" on type "Building". ${'x'.repeat(500)}`, extensions: { code: 'GRAPHQL_VALIDATION_FAILED' } }],
    }));
    try {
      const result = await client.callTool({ name: 'bdp_building_overview', arguments: { buildingId, includeZones: true } });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain('GRAPHQL_VALIDATION_FAILED');
      expect(text(result)).toContain('Cannot query field "zones"');
      expect(text(result).length).toBeLessThan(400);
    } finally {
      await close();
    }
  });
});

describe('bdp_find_equipment_points', () => {
  it('sends only paging and the building when no filter is given', async () => {
    const { client, requests, close } = await connect(pointsReply(3));
    try {
      const result = await client.callTool({ name: 'bdp_find_equipment_points', arguments: { buildingId } });
      expect(result.isError).not.toBe(true);
      expect(requests[0]?.body.variables).toEqual({ buildingId, take: 21, skip: 0 });
      expect(requests[0]?.body.query).not.toContain('where: { and');
      expect(requests[0]?.body.query).not.toContain(buildingId);
      const output = JSON.parse(text(result));
      expect(output.items).toHaveLength(3);
      expect(output.pagination).toEqual({ skip: 0, take: 20, returned: 3, hasMore: false });
    } finally {
      await close();
    }
  });

  it('expands a Brick class name and keeps every filter value in the variables', async () => {
    const { client, requests, close } = await connect(pointsReply(1));
    try {
      await client.callTool({
        name: 'bdp_find_equipment_points',
        arguments: { buildingId, pointType: 'Air_Temperature_Sensor', writeableOnly: true, nameContains: 'x" } } ){ evil', take: 5, skip: 10 },
      });
      const { query, variables } = requests[0]!.body;
      expect(variables).toEqual({
        buildingId, take: 6, skip: 10, exactType: `${BRICK}Air_Temperature_Sensor`, name: 'x" } } ){ evil',
      });
      expect(query).toContain('exactType: { eq: $exactType }');
      expect(query).toContain('isWriteable: { eq: true }');
      expect(query).toContain('name: { contains: $name }');
      expect(query).not.toContain('evil');
      expect(query).not.toContain('Air_Temperature_Sensor');
    } finally {
      await close();
    }
  });

  it('passes a full URI through unchanged', async () => {
    const { client, requests, close } = await connect(pointsReply(0));
    try {
      await client.callTool({ name: 'bdp_find_equipment_points', arguments: { buildingId, pointType: 'https://example.test/ns#Custom_Sensor' } });
      expect(requests[0]?.body.variables.exactType).toBe('https://example.test/ns#Custom_Sensor');
    } finally {
      await close();
    }
  });

  it.each(['bad type!', 'javascript:alert(1)', 'a b', '1abc', 'Air-Temperature'])('rejects the pointType %j before any API call', async (pointType) => {
    const { client, requests, close } = await connect(pointsReply(0));
    try {
      const result = await client.callTool({ name: 'bdp_find_equipment_points', arguments: { buildingId, pointType } });
      expect(result.isError).toBe(true);
      expect(requests).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it('uses one extra row to report hasMore exactly, and never returns more than take', async () => {
    const { client, requests, close } = await connect(pointsReply(6));
    try {
      const output = JSON.parse(text(await client.callTool({ name: 'bdp_find_equipment_points', arguments: { buildingId, take: 5, skip: 10 } })));
      expect(requests[0]?.body.variables.take).toBe(6);
      expect(output.items).toHaveLength(5);
      expect(output.pagination).toEqual({ skip: 10, take: 5, returned: 5, hasMore: true, nextSkip: 15 });
      expect(output.hint).toContain('skip=15');
    } finally {
      await close();
    }
  });

  it('caps take at 100', async () => {
    const { client, requests, close } = await connect(pointsReply(0));
    try {
      await client.callTool({ name: 'bdp_find_equipment_points', arguments: { buildingId, take: 5000 } });
      expect(requests[0]?.body.variables.take).toBe(101);
    } finally {
      await close();
    }
  });

  it('reports an unknown building and a GraphQL error', async () => {
    const missing = await connect(() => Response.json({ data: { buildings: [] } }));
    try {
      const result = await missing.client.callTool({ name: 'bdp_find_equipment_points', arguments: { buildingId } });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain('No building');
    } finally {
      await missing.close();
    }

    const broken = await connect(() => Response.json({ errors: [{ message: 'Unknown argument "take" on field "points"', extensions: { code: 'GRAPHQL_VALIDATION_FAILED' } }] }));
    try {
      const result = await broken.client.callTool({ name: 'bdp_find_equipment_points', arguments: { buildingId } });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain('Unknown argument "take"');
    } finally {
      await broken.close();
    }
  });
});

describe('resolvePointType', () => {
  it('expands class names and keeps URIs', () => {
    expect(resolvePointType('CO2_Sensor')).toBe(`${BRICK}CO2_Sensor`);
    expect(resolvePointType('http://example.test/x#Y')).toBe('http://example.test/x#Y');
  });
});

describe('every generated query is a valid GraphQL query document', () => {
  it.each([
    [{}],
    [{ pointType: 'CO2_Sensor' }],
    [{ writeableOnly: true }],
    [{ nameContains: 'x' }],
    [{ pointType: 'CO2_Sensor', writeableOnly: true, nameContains: 'x' }],
  ])('find points with %j', async (extra) => {
    const { client, requests, close } = await connect(pointsReply(0));
    try {
      await client.callTool({ name: 'bdp_find_equipment_points', arguments: { buildingId, ...extra } });
      const document = parse(requests[0]!.body.query);
      expect(document.definitions.every((definition) => definition.kind === 'OperationDefinition' && definition.operation === 'query')).toBe(true);
    } finally {
      await close();
    }
  });

  it.each([[false], [true]])('overview with includeZones=%s', async (includeZones) => {
    const { client, requests, close } = await connect(overviewReply);
    try {
      await client.callTool({ name: 'bdp_building_overview', arguments: { buildingId, includeZones } });
      const document = parse(requests[0]!.body.query);
      expect(document.definitions.every((definition) => definition.kind === 'OperationDefinition' && definition.operation === 'query')).toBe(true);
    } finally {
      await close();
    }
  });
});
