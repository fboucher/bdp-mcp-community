import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it, vi } from 'vitest';
import { createServer } from '../src/server.js';
import type { Config } from '../src/config.js';

const config: Config = {
  baseUrl: 'https://example.test',
  tenantId: 'example-tenant',
  clientId: 'example-client',
  clientSecret: 'example-secret',
  scope: 'example-scope',
  transport: 'stdio',
  httpHost: '127.0.0.1',
  httpPort: 3000,
  readOnly: true,
  allowDestructive: false,
};

const id = '123e4567-e89b-42d3-a456-426614174000';
const fixture = { id, name: 'Fictional resource' };

async function callTool(
  name: string,
  args: Record<string, unknown>,
  apiResponse: (url: URL) => Response = () => Response.json([fixture], {
    headers: { 'X-Total-Count': '1' },
  }),
) {
  const apiRequests: URL[] = [];
  const http = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input));
    if (url.hostname === 'login.microsoftonline.com') {
      return Response.json({ access_token: 'fixture-token', expires_in: 3600 });
    }
    apiRequests.push(url);
    return apiResponse(url);
  });
  const server = createServer(config, http);
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const result = await client.callTool({ name, arguments: args });
    return { result, apiRequests };
  } finally {
    await client.close();
    await server.close();
  }
}

function resultText(result: Awaited<ReturnType<typeof callTool>>['result']): string {
  if (!Array.isArray(result.content)) throw new Error('Expected text tool result');
  const first: unknown = result.content[0];
  if (
    typeof first !== 'object' || first === null ||
    !('type' in first) || first.type !== 'text' ||
    !('text' in first) || typeof first.text !== 'string'
  ) {
    throw new Error('Expected text tool result');
  }
  return first.text;
}

describe('REST read tools over an in-memory MCP connection', () => {
  it.each([
    ['bdp_list_organizations', {}, '/api/Organizations'],
    ['bdp_list_buildings', {}, '/api/Buildings'],
    ['bdp_list_buildings', { siteId: id }, `/api/Sites/${id}/Buildings`],
    ['bdp_list_floors', { buildingId: id }, `/api/Buildings/${id}/Floors`],
    ['bdp_list_spaces', { buildingId: id }, `/api/Buildings/${id}/Spaces`],
    ['bdp_list_spaces', { floorId: id }, `/api/Floors/${id}/Spaces`],
    ['bdp_get_entity', { entityType: 'Building', id }, `/api/Buildings/${id}`],
    ['bdp_list_devices', { spaceId: id }, `/api/Spaces/${id}/Devices`],
    ['bdp_list_devices', { buildingId: id }, `/api/Buildings/${id}/Devices`],
    ['bdp_list_devices', { sourceId: id }, `/api/Sources/${id}/Devices`],
    ['bdp_list_device_groups', { sourceId: id }, `/api/Sources/${id}/DeviceGroups`],
    ['bdp_list_device_groups', { buildingId: id }, `/api/Buildings/${id}/DeviceGroups`],
    ['bdp_list_sources', {}, '/api/Sources'],
    ['bdp_list_datasets', {}, '/api/DataSets'],
    ['bdp_get_dataset', { datasetId: id }, `/api/DataSets/${id}`],
    ['bdp_get_dataset_measurement_values', { datasetId: id }, `/api/DataSets/${id}/MeasurementValues`],
    ['bdp_get_measurement_values', { deviceId: id }, `/api/Devices/${id}/MeasurementValues`],
    [
      'bdp_get_historical_values',
      { measurementValueId: id, startTime: '2025-01-01T00:00:00Z', endTime: '2025-01-02T00:00:00Z' },
      `/api/MeasurementValues/${id}/HistoricalValues`,
    ],
  ])('calls the expected endpoint for %s', async (tool, args, expectedPath) => {
    const { result, apiRequests } = await callTool(tool, { ...args, take: 1000, skip: 3 });
    expect(result.isError).not.toBe(true);
    expect(apiRequests).toHaveLength(1);
    expect(apiRequests[0]?.pathname).toBe(expectedPath);
    if (tool !== 'bdp_get_entity' && tool !== 'bdp_get_dataset') {
      expect(apiRequests[0]?.searchParams.get('take')).toBe('100');
      expect(apiRequests[0]?.searchParams.get('skip')).toBe('3');
    }
  });

  it('returns response-header pagination and a continuation offset', async () => {
    const { result } = await callTool(
      'bdp_list_organizations',
      { take: 2, skip: 0 },
      () => Response.json([fixture, { ...fixture, id: '00000000-0000-0000-0000-000000000002' }], {
        headers: { 'Content-Range': 'items 0-1/5' },
      }),
    );
    const page = JSON.parse(resultText(result));
    expect(page.pagination).toEqual({ skip: 0, take: 2, returned: 2, total: 5, hasMore: true, nextSkip: 2 });
    expect(page.hint).toContain('skip=2');
  });

  it('does not advertise offset pagination for a single dataset response', async () => {
    const { result } = await callTool('bdp_get_dataset', { datasetId: id }, () => Response.json(fixture));
    const response = JSON.parse(resultText(result));
    expect(response.items).toEqual(fixture);
    expect(response.pagination.hasMore).toBeNull();
    expect(response.pagination.nextSkip).toBeUndefined();
  });

  it('truncates oversized pages at a valid item boundary and preserves the next offset', async () => {
    const rows = Array.from({ length: 100 }, (_, index) => ({
      id: `row-${index}`,
      description: 'fixture '.repeat(100),
    }));
    const { result } = await callTool('bdp_list_organizations', { take: 100 }, () =>
      Response.json(rows, { headers: { 'X-Total-Count': '100' } }),
    );
    const text = resultText(result);
    const page = JSON.parse(text);
    expect(new TextEncoder().encode(text).byteLength).toBeLessThanOrEqual(24 * 1024);
    expect(page.truncated).toBe(true);
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.length).toBeLessThan(rows.length);
    expect(page.pagination.nextSkip).toBe(page.items.length);
    expect(page.hint).toContain('response was truncated');
  });

  it('rejects invalid GUIDs and conflicting parent scopes before making an API request', async () => {
    const invalidGuid = await callTool('bdp_list_floors', { buildingId: 'not-a-guid' });
    expect(invalidGuid.result.isError).toBe(true);
    expect(invalidGuid.apiRequests).toHaveLength(0);

    const conflictingScopes = await callTool('bdp_list_devices', { buildingId: id, spaceId: id });
    expect(conflictingScopes.result.isError).toBe(true);
    expect(resultText(conflictingScopes.result)).toContain('exactly one parent scope');
    expect(conflictingScopes.apiRequests).toHaveLength(0);
  });

  it.each([
    ['bdp_list_organizations', {}],
    ['bdp_list_buildings', { siteId: id }],
    ['bdp_list_floors', { buildingId: id }],
    ['bdp_list_spaces', { floorId: id }],
    ['bdp_get_entity', { entityType: 'Building', id }],
  ])('reports a spatial 404 without leaking the response body (%s)', async (tool, args) => {
    const { result } = await callTool(tool, args, () => Response.json({ secret: 'private fixture' }, { status: 404 }));
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain('HTTP 404');
    expect(resultText(result)).not.toContain('private fixture');
  });

  it('accepts GUIDs that are not RFC 4122 versioned, since BDP only promises GUIDs', async () => {
    for (const nonRfcId of ['00000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111']) {
      const { result, apiRequests } = await callTool('bdp_list_floors', { buildingId: nonRfcId });
      expect(result.isError).not.toBe(true);
      expect(apiRequests[0]?.pathname).toBe(`/api/Buildings/${nonRfcId}/Floors`);
    }
  });

  describe('documented filters only', () => {
    it('sends the documented ontologyType and update-time filters for all buildings', async () => {
      const { apiRequests } = await callTool('bdp_list_buildings', {
        ontologyType: 'Building',
        updatedAfter: '2025-01-01T00:00:00Z',
        updatedBefore: '2025-02-01T00:00:00.5Z',
      });
      expect(apiRequests[0]?.pathname).toBe('/api/Buildings');
      expect(Object.fromEntries(apiRequests[0]!.searchParams)).toEqual({
        ontologyType: 'Building',
        updatedAfter: '2025-01-01T00:00:00Z',
        updatedBefore: '2025-02-01T00:00:00.5Z',
        take: '20',
        skip: '0',
      });
    });

    it('lists a site\'s buildings with paging only, and never sends siteId as a query parameter', async () => {
      const { apiRequests } = await callTool('bdp_list_buildings', { siteId: id });
      expect(Object.fromEntries(apiRequests[0]!.searchParams)).toEqual({ take: '20', skip: '0' });
    });

    it.each([
      [{ ontologyType: 'Building' }, 'ontologyType'],
      [{ updatedAfter: '2025-01-01T00:00:00Z' }, 'updatedAfter'],
    ])('rejects siteId combined with a filter the site route ignores (%j)', async (extra, name) => {
      const { result, apiRequests } = await callTool('bdp_list_buildings', { siteId: id, ...extra });
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain(`siteId cannot be combined with ${name}`);
      expect(apiRequests).toHaveLength(0);
    });

    it.each(['2025-01-01', '2025-02-30T00:00:00Z', '2025-01-01T00:00:00+02:00', 'yesterday'])(
      'rejects the invalid timestamp %s before any API call',
      async (bad) => {
        const { result, apiRequests } = await callTool('bdp_list_buildings', { updatedAfter: bad });
        expect(result.isError).toBe(true);
        expect(resultText(result)).toContain('updatedAfter must be a valid ISO-8601 UTC timestamp');
        expect(apiRequests).toHaveLength(0);
      },
    );

    it('maps nameContains to the documented $filter and escapes single quotes', async () => {
      for (const [tool, args] of [
        ['bdp_list_organizations', {}],
        ['bdp_list_floors', { buildingId: id }],
      ] as const) {
        const { apiRequests } = await callTool(tool, { ...args, nameContains: "O'Brien" });
        expect(apiRequests[0]?.searchParams.get('$filter')).toBe("contains(name,'O''Brien')");
        expect(apiRequests[0]?.searchParams.has('name')).toBe(false);
      }
    });

    it('does not offer an undocumented exact-name parameter on the spatial list tools', async () => {
      // Unknown keys must not silently reach BDP as a query parameter that it may ignore.
      const { apiRequests } = await callTool('bdp_list_floors', { buildingId: id, name: 'Level 1' });
      expect(apiRequests.every((url) => !url.searchParams.has('name'))).toBe(true);
    });

    it('lists spaces by building with ontologyType, and by floor without it', async () => {
      const byBuilding = await callTool('bdp_list_spaces', { buildingId: id, ontologyType: 'Office' });
      expect(byBuilding.apiRequests[0]?.pathname).toBe(`/api/Buildings/${id}/Spaces`);
      expect(byBuilding.apiRequests[0]?.searchParams.get('ontologyType')).toBe('Office');

      const byFloor = await callTool('bdp_list_spaces', { floorId: id });
      expect(byFloor.apiRequests[0]?.pathname).toBe(`/api/Floors/${id}/Spaces`);
      expect(byFloor.apiRequests[0]?.searchParams.has('ontologyType')).toBe(false);
    });

    it.each([
      [{}, 'exactly one parent scope'],
      [{ floorId: id, buildingId: id }, 'exactly one parent scope'],
      [{ floorId: id, ontologyType: 'Office' }, 'ontologyType can only be used with buildingId'],
    ])('rejects invalid space scoping %j', async (args, message) => {
      const { result, apiRequests } = await callTool('bdp_list_spaces', args);
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain(message);
      expect(apiRequests).toHaveLength(0);
    });
  });

  describe('devices, device groups, sources and datasets: documented routes and filters only', () => {
    it('sends ontologyType for devices by building, and nameContains for devices by space or source', async () => {
      const byBuilding = await callTool('bdp_list_devices', { buildingId: id, ontologyType: 'Air_Temperature_Sensor_Equipment' });
      expect(byBuilding.apiRequests[0]?.searchParams.get('ontologyType')).toBe('Air_Temperature_Sensor_Equipment');
      expect(byBuilding.apiRequests[0]?.searchParams.has('$filter')).toBe(false);

      for (const args of [{ spaceId: id }, { sourceId: id }]) {
        const { apiRequests } = await callTool('bdp_list_devices', { ...args, nameContains: "Dave's" });
        expect(apiRequests[0]?.searchParams.get('$filter')).toBe("contains(name,'Dave''s')");
        expect(apiRequests[0]?.searchParams.has('ontologyType')).toBe(false);
      }
    });

    it.each([
      ['bdp_list_devices', { buildingId: id, nameContains: 'x' }, 'nameContains is not available with buildingId'],
      ['bdp_list_devices', { spaceId: id, ontologyType: 'x' }, 'ontologyType can only be used with buildingId'],
      ['bdp_list_devices', { sourceId: id, ontologyType: 'x' }, 'ontologyType can only be used with buildingId'],
      ['bdp_list_device_groups', { buildingId: id, nameContains: 'x' }, 'nameContains is not available with buildingId'],
      ['bdp_list_devices', {}, 'exactly one parent scope: buildingId, spaceId, sourceId'],
      ['bdp_list_device_groups', { buildingId: id, sourceId: id }, 'exactly one parent scope: buildingId, sourceId'],
    ])('rejects %s with %j before any API call', async (tool, args, message) => {
      const { result, apiRequests } = await callTool(tool, args);
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain(message);
      expect(apiRequests).toHaveLength(0);
    });

    it('does not offer parent routes that BDP does not document (devices by floor, groups by floor or space)', async () => {
      for (const [tool, args] of [
        ['bdp_list_devices', { floorId: id }],
        ['bdp_list_device_groups', { floorId: id }],
        ['bdp_list_device_groups', { spaceId: id }],
      ] as const) {
        const { result, apiRequests } = await callTool(tool, args);
        expect(result.isError).toBe(true);
        expect(apiRequests).toHaveLength(0);
      }
    });

    it('lists device groups by source with nameContains', async () => {
      const { apiRequests } = await callTool('bdp_list_device_groups', { sourceId: id, nameContains: 'AHU' });
      expect(apiRequests[0]?.pathname).toBe(`/api/Sources/${id}/DeviceGroups`);
      expect(apiRequests[0]?.searchParams.get('$filter')).toBe("contains(name,'AHU')");
    });

    it('sends only paging to the sources list, and nameContains to the datasets list', async () => {
      const sources = await callTool('bdp_list_sources', { name: 'Gateway' });
      expect([...sources.apiRequests[0]!.searchParams.keys()].sort()).toEqual(['skip', 'take']);

      const datasets = await callTool('bdp_list_datasets', { nameContains: 'Energy' });
      expect(datasets.apiRequests[0]?.searchParams.get('$filter')).toBe("contains(name,'Energy')");
      expect(datasets.apiRequests[0]?.searchParams.has('name')).toBe(false);
    });

    it('sends only paging for dataset measurement values', async () => {
      const { apiRequests } = await callTool('bdp_get_dataset_measurement_values', {
        datasetId: id,
        commissionedStatus: '1',
      });
      expect([...apiRequests[0]!.searchParams.keys()].sort()).toEqual(['skip', 'take']);
    });
  });

  it('returns an empty measurement page and handles 413 and 424 explicitly', async () => {
    const empty = await callTool('bdp_get_measurement_values', { buildingId: id }, () => Response.json([]));
    expect(JSON.parse(resultText(empty.result)).items).toEqual([]);

    for (const [status, message] of [[413, 'reduce take'], [424, 'upstream resource']] as const) {
      const { result } = await callTool('bdp_get_historical_values', {
        measurementValueId: id,
        startTime: '2025-01-01T00:00:00Z',
        endTime: '2025-01-02T00:00:00Z',
      }, () => Response.json({ detail: 'private fixture' }, { status }));
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain(message);
      expect(resultText(result)).not.toContain('private fixture');
    }
  });

  it('rejects non-UTC, invalid, and decreasing historical ranges without calling BDP', async () => {
    for (const range of [
      ['2025-01-01T00:00:00+00:00', '2025-01-02T00:00:00Z'],
      ['2025-02-31T00:00:00Z', '2025-03-01T00:00:00Z'],
      ['2025-01-02T00:00:00Z', '2025-01-01T00:00:00Z'],
    ]) {
      const { result, apiRequests } = await callTool('bdp_get_historical_values', {
        measurementValueId: id,
        startTime: range[0],
        endTime: range[1],
      });
      expect(result.isError).toBe(true);
      expect(apiRequests).toHaveLength(0);
    }
  });
});
