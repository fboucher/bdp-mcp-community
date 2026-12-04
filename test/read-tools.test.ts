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
    ['bdp_list_buildings', { organizationId: id }, `/api/Organizations/${id}/Buildings`],
    ['bdp_list_sites', {}, '/api/Sites'],
    ['bdp_list_sites', { organizationId: id }, `/api/Organizations/${id}/Sites`],
    ['bdp_list_floors', { buildingId: id }, `/api/Buildings/${id}/Floors`],
    ['bdp_list_spaces', { buildingId: id }, `/api/Buildings/${id}/Spaces`],
    ['bdp_list_spaces', { floorId: id }, `/api/Floors/${id}/Spaces`],
    ['bdp_get_entity', { entityType: 'Building', id }, `/api/Buildings/${id}`],
    ['bdp_list_devices', { spaceId: id }, `/api/Spaces/${id}/Devices`],
    ['bdp_list_devices', { buildingId: id }, `/api/Buildings/${id}/Devices`],
    ['bdp_list_devices', { floorId: id }, `/api/Floors/${id}/Devices`],
    ['bdp_list_devices', { sourceId: id }, `/api/Sources/${id}/Devices`],
    ['bdp_list_device_groups', { sourceId: id }, `/api/Sources/${id}/DeviceGroups`],
    ['bdp_list_device_groups', { buildingId: id }, `/api/Buildings/${id}/DeviceGroups`],
    ['bdp_list_sources', {}, '/api/Sources'],
    ['bdp_list_datasets', {}, '/api/DataSets'],
    ['bdp_get_dataset', { datasetId: id }, `/api/DataSets/${id}`],
    ['bdp_list_event_hubs', {}, '/api/EventHubs'],
    ['bdp_get_entity', { entityType: 'EventHub', id }, `/api/EventHubs/${id}`],
    ['bdp_get_measurement_values', { buildingId: id }, `/api/Buildings/${id}/MeasurementValues`],
    ['bdp_get_measurement_values', { floorId: id }, `/api/Floors/${id}/MeasurementValues`],
    ['bdp_get_measurement_values', { spaceId: id }, `/api/Spaces/${id}/MeasurementValues`],
    ['bdp_get_measurement_values', { deviceId: id }, `/api/Devices/${id}/MeasurementValues`],
    ['bdp_get_measurement_values', { deviceGroupId: id }, `/api/DeviceGroups/${id}/MeasurementValues`],
    ['bdp_get_measurement_values', { datasetId: id }, `/api/DataSets/${id}/MeasurementValues`],
    // The spec spells the single-measurement history route in the singular.
    ['bdp_get_historical_values', { measurementValueId: id }, `/api/MeasurementValue/${id}/HistoricalValues`],
    ['bdp_get_historical_values', { deviceId: id }, `/api/Devices/${id}/HistoricalValues`],
    ['bdp_get_historical_values', { deviceGroupId: id }, `/api/DeviceGroups/${id}/HistoricalValues`],
    ['bdp_get_historical_values', { spaceId: id }, `/api/Spaces/${id}/HistoricalValues`],
    ['bdp_get_historical_values', { floorId: id }, `/api/Floors/${id}/HistoricalValues`],
    ['bdp_get_historical_values', { buildingId: id }, `/api/Buildings/${id}/HistoricalValues`],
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

  const query = (url: URL | undefined) => Object.fromEntries(url!.searchParams);

  describe('query parameters follow the BDP OpenAPI spec', () => {
    it('never sends OData parameters', async () => {
      const { apiRequests } = await callTool('bdp_list_organizations', { nameContains: 'x', take: 5, skip: 1 });
      expect([...apiRequests[0]!.searchParams.keys()].filter((key) => key.startsWith('$'))).toEqual([]);
    });

    it('maps nameContains to the plain name parameter, URL-encoded, with no quote escaping', async () => {
      for (const [tool, args] of [
        ['bdp_list_organizations', {}],
        ['bdp_list_sites', {}],
        ['bdp_list_buildings', {}],
        ['bdp_list_floors', { buildingId: id }],
        ['bdp_list_spaces', { floorId: id }],
        ['bdp_list_devices', { floorId: id }],
        ['bdp_list_sources', {}],
        ['bdp_list_datasets', {}],
        ['bdp_list_event_hubs', {}],
        ['bdp_get_measurement_values', { deviceId: id }],
      ] as const) {
        const { apiRequests } = await callTool(tool, { ...args, nameContains: "O'Brien & Sons" });
        expect(apiRequests[0]?.searchParams.get('name')).toBe("O'Brien & Sons");
        expect(apiRequests[0]?.searchParams.has('nameContains')).toBe(false);
      }
    });

    it('lists buildings with the spec filters only', async () => {
      const { apiRequests } = await callTool('bdp_list_buildings', {
        nameContains: 'HQ', referenceId: 'ref-1', metadata: 'name.contains("Area")', includeCounts: true, orderBy: 'NameDescending',
      });
      expect(apiRequests[0]?.pathname).toBe('/api/Buildings');
      expect(query(apiRequests[0])).toEqual({
        name: 'HQ', referenceId: 'ref-1', metadata: 'name.contains("Area")', includeCounts: 'true', orderBy: 'NameDescending', take: '20', skip: '0',
      });
    });

    it('rejects siteId together with organizationId', async () => {
      const { result, apiRequests } = await callTool('bdp_list_buildings', { siteId: id, organizationId: id });
      expect(result.isError).toBe(true);
      expect(apiRequests).toHaveLength(0);
    });

    it('does not send the ontologyType or update-time filters that the buildings route does not have', async () => {
      const { apiRequests } = await callTool('bdp_list_buildings', { ontologyType: 'Building', updatedAfter: '2025-01-01T00:00:00Z' });
      expect(query(apiRequests[0])).toEqual({ take: '20', skip: '0' });
    });

    it('lists spaces by floor or building with the same filters', async () => {
      for (const [scope, path] of [[{ buildingId: id }, `/api/Buildings/${id}/Spaces`], [{ floorId: id }, `/api/Floors/${id}/Spaces`]] as const) {
        const { apiRequests } = await callTool('bdp_list_spaces', { ...scope, ontologyType: 'Office', commissionedStatus: 'All', referenceId: 'r' });
        expect(apiRequests[0]?.pathname).toBe(path);
        expect(query(apiRequests[0])).toEqual({ ontologyType: 'Office', commissionedStatus: 'All', referenceId: 'r', take: '20', skip: '0' });
      }
    });

    it.each([
      [{}, 'exactly one parent scope'],
      [{ floorId: id, buildingId: id }, 'exactly one parent scope'],
    ])('rejects invalid space scoping %j', async (args, message) => {
      const { result, apiRequests } = await callTool('bdp_list_spaces', args);
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain(message);
      expect(apiRequests).toHaveLength(0);
    });

    it('sends every documented device filter on each of the four parent routes', async () => {
      for (const scope of ['buildingId', 'floorId', 'spaceId', 'sourceId']) {
        const { apiRequests } = await callTool('bdp_list_devices', {
          [scope]: id,
          nameContains: 'VAV',
          referenceId: 'r',
          ontologyType: 'Air_Temperature_Sensor_Equipment,Humidity_Sensor_Equipment',
          productType: 'P1',
          vendorIdentifier: 'v',
          commissionedStatus: 'Decommissioned',
          orderBy: 'NameDescending',
        });
        expect(query(apiRequests[0])).toEqual({
          name: 'VAV', referenceId: 'r', ontologyType: 'Air_Temperature_Sensor_Equipment,Humidity_Sensor_Equipment',
          productType: 'P1', vendorIdentifier: 'v', commissionedStatus: 'Decommissioned', orderBy: 'NameDescending', take: '20', skip: '0',
        });
      }
    });

    it.each([
      ['bdp_list_devices', {}, 'exactly one parent scope: buildingId, floorId, spaceId, sourceId'],
      ['bdp_list_devices', { buildingId: id, spaceId: id }, 'exactly one parent scope'],
      ['bdp_list_device_groups', {}, 'exactly one parent scope: buildingId, sourceId'],
      ['bdp_list_device_groups', { buildingId: id, sourceId: id }, 'exactly one parent scope: buildingId, sourceId'],
      ['bdp_get_measurement_values', {}, 'exactly one parent scope'],
      ['bdp_get_measurement_values', { deviceId: id, spaceId: id }, 'exactly one parent scope'],
      ['bdp_get_historical_values', {}, 'exactly one parent scope'],
    ])('rejects %s with %j before any API call', async (tool, args, message) => {
      const { result, apiRequests } = await callTool(tool, args);
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain(message);
      expect(apiRequests).toHaveLength(0);
    });

    it('does not offer parent routes that BDP does not have (device groups by floor or space)', async () => {
      for (const args of [{ floorId: id }, { spaceId: id }]) {
        const { result, apiRequests } = await callTool('bdp_list_device_groups', args);
        expect(result.isError).toBe(true);
        expect(apiRequests).toHaveLength(0);
      }
    });

    it('lists device groups with the spec filters and no name filter', async () => {
      const { apiRequests } = await callTool('bdp_list_device_groups', {
        sourceId: id, referenceId: 'r', commissionedStatus: 'Commissioned', orderBy: 'SensorCountDescending', nameContains: 'AHU',
      });
      expect(apiRequests[0]?.pathname).toBe(`/api/Sources/${id}/DeviceGroups`);
      expect(query(apiRequests[0])).toEqual({
        referenceId: 'r', commissionedStatus: 'Commissioned', orderBy: 'SensorCountDescending', take: '20', skip: '0',
      });
    });

    it('rejects an unknown commissionedStatus or orderBy value', async () => {
      for (const [tool, args] of [
        ['bdp_list_devices', { floorId: id, commissionedStatus: '1' }],
        ['bdp_list_datasets', { orderBy: 'Newest' }],
      ] as const) {
        const { result, apiRequests } = await callTool(tool, args);
        expect(result.isError).toBe(true);
        expect(apiRequests).toHaveLength(0);
      }
    });

    it('filters sources by name, type and order', async () => {
      const { apiRequests } = await callTool('bdp_list_sources', { nameContains: 'Gateway', type: 32, orderBy: 'NameAscending' });
      expect(query(apiRequests[0])).toEqual({ name: 'Gateway', type: '32', orderBy: 'NameAscending', take: '20', skip: '0' });
      const bad = await callTool('bdp_list_sources', { type: 3 });
      expect(bad.result.isError).toBe(true);
    });

    it('filters datasets by name and order', async () => {
      const { apiRequests } = await callTool('bdp_list_datasets', { nameContains: 'Energy', orderBy: 'CreatedOnDescending' });
      expect(query(apiRequests[0])).toEqual({ name: 'Energy', orderBy: 'CreatedOnDescending', take: '20', skip: '0' });
    });

    it('sends every documented measurement value filter, including commissionedStatus, for a dataset', async () => {
      const { apiRequests } = await callTool('bdp_get_measurement_values', {
        datasetId: id,
        nameContains: 'Temp',
        ontologyType: 'Air_Temperature_Sensor',
        unit: 'degC',
        isWriteable: false,
        referenceId: 'r',
        metadata: 'value="x"',
        updatedAfter: '2025-01-01T00:00:00Z',
        context: 'Room',
        commissionedStatus: 'All',
        orderBy: 'TimestampDescending',
      });
      expect(apiRequests[0]?.pathname).toBe(`/api/DataSets/${id}/MeasurementValues`);
      expect(query(apiRequests[0])).toEqual({
        name: 'Temp', ontologyType: 'Air_Temperature_Sensor', unit: 'degC', isWriteable: 'false', referenceId: 'r',
        metadata: 'value="x"', updatedAfter: '2025-01-01T00:00:00Z', context: 'Room', commissionedStatus: 'All',
        orderBy: 'TimestampDescending', take: '20', skip: '0',
      });
    });

    it.each(['2025-01-01', '2025-02-30T00:00:00Z', '2025-01-01T00:00:00+02:00', 'yesterday'])(
      'rejects the invalid updatedAfter %s before any API call',
      async (bad) => {
        const { result, apiRequests } = await callTool('bdp_get_measurement_values', { deviceId: id, updatedAfter: bad });
        expect(result.isError).toBe(true);
        expect(resultText(result)).toContain('updatedAfter must be a valid ISO-8601 UTC timestamp');
        expect(apiRequests).toHaveLength(0);
      },
    );

    it('rejects an unknown measurement context', async () => {
      const { result, apiRequests } = await callTool('bdp_get_measurement_values', { deviceId: id, context: 'Garage' });
      expect(result.isError).toBe(true);
      expect(apiRequests).toHaveLength(0);
    });

    it('sends from, to and orderBy for historical values, all optional', async () => {
      const full = await callTool('bdp_get_historical_values', {
        deviceId: id, from: '2025-01-01T00:00:00Z', to: '2025-01-02T00:00:00Z', orderBy: 'TimestampDescending',
      });
      expect(query(full.apiRequests[0])).toEqual({
        from: '2025-01-01T00:00:00Z', to: '2025-01-02T00:00:00Z', orderBy: 'TimestampDescending', take: '20', skip: '0',
      });
      const open = await callTool('bdp_get_historical_values', { measurementValueId: id });
      expect(query(open.apiRequests[0])).toEqual({ take: '20', skip: '0' });
    });
  });

  it('returns an empty measurement page and handles 413, 424 and 429 explicitly', async () => {
    const empty = await callTool('bdp_get_measurement_values', { buildingId: id }, () => Response.json([]));
    expect(JSON.parse(resultText(empty.result)).items).toEqual([]);

    for (const [status, message] of [[413, 'reduce take'], [424, 'upstream resource'], [429, 'too many requests']] as const) {
      const { result } = await callTool('bdp_get_historical_values', { measurementValueId: id }, () =>
        Response.json({ detail: 'private fixture' }, { status }));
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain(message);
      expect(resultText(result)).not.toContain('private fixture');
    }
  });

  it('rejects non-UTC, invalid, and decreasing historical ranges without calling BDP', async () => {
    for (const [from, to] of [
      ['2025-01-01T00:00:00+00:00', '2025-01-02T00:00:00Z'],
      ['2025-02-31T00:00:00Z', '2025-03-01T00:00:00Z'],
      ['2025-01-02T00:00:00Z', '2025-01-01T00:00:00Z'],
    ]) {
      const { result, apiRequests } = await callTool('bdp_get_historical_values', { measurementValueId: id, from, to });
      expect(result.isError).toBe(true);
      expect(apiRequests).toHaveLength(0);
    }
  });
});
