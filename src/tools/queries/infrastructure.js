/** Infrastructure: bundled OpenStreetMap datacenters and dams, and US power outages. */

import { suggestView } from '../views.js';
import { defineTool } from '../catalog.js';
import {
  AREA_SCHEMA,
  areaCenter,
  areaContains,
  distanceKm,
  resolveArea,
} from '../area.js';
import { LIMIT_SCHEMA, capRows, countNoun, isoTime } from '../results.js';

const KINDS = {
  datacenters: { layerId: 'local-datacenters', noun: 'datacenter' },
  dams: { layerId: 'local-dams', noun: 'dam' },
};
const ATTRIBUTION = {
  datacenters: '© OpenStreetMap contributors (ODbL 1.0)',
  dams: '© OpenStreetMap contributors (ODbL 1.0), via Open Infrastructure Map',
};

const round = (value, digits) =>
  Number.isFinite(value) ? Number(value.toFixed(digits)) : null;

export const findInfrastructure = defineTool({
  name: 'find_infrastructure',
  title: 'Datacenters and dams',
  description:
    'Datacenters (with operator and capacity) or dams (with river and power ' +
    'output) mapped in OpenStreetMap within an area, nearest the center first.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: Object.keys(KINDS) },
      area: AREA_SCHEMA,
      limit: LIMIT_SCHEMA,
    },
    required: ['kind', 'area'],
    additionalProperties: false,
  },
  requires: ['infrastructure'],
  async run(args, { services, signal }) {
    const area = await resolveArea(args.area, { services, signal });
    const center = areaCenter(area);
    const { layerId, noun } = KINDS[args.kind];
    const records = await services.infrastructure.getRecords(layerId, {
      signal,
    });
    const rows = records
      .filter((record) => areaContains(area, record))
      .map((record) => ({
        name: record.name,
        operator: record.operator,
        ...(args.kind === 'datacenters'
          ? { capacity: record.capacity }
          : { river: record.river, output: record.output }),
        lat: round(record.lat, 5),
        lon: round(record.lon, 5),
        distance_km: round(distanceKm(center, record), 1),
      }))
      .sort((a, b) => a.distance_km - b.distance_km);
    return {
      summary: `${countNoun(rows.length, `mapped ${noun}`)} in ${area.label}.`,
      data: {
        view: suggestView(services, { area, layers: [layerId] }),
        ...capRows(rows, args.limit),
        attribution: ATTRIBUTION[args.kind],
      },
    };
  },
});

export const getPowerOutages = defineTool({
  name: 'get_power_outages',
  title: 'US power outages by county',
  description:
    'Customers without power by US county, largest first, from the Oak Ridge ' +
    'National Laboratory ODIN feed. ODIN carries reports only from utilities ' +
    'that take part, so a county that is not listed is unreported, not ' +
    'necessarily powered, and totals understate national outages. By default ' +
    'counties with at least 100 customers out are returned. United States only.',
  inputSchema: {
    type: 'object',
    properties: {
      area: AREA_SCHEMA,
      min_customers: { type: 'integer', minimum: 1, maximum: 10_000_000 },
      limit: LIMIT_SCHEMA,
    },
    additionalProperties: false,
  },
  requires: ['powerOutages'],
  async run(args, { services, signal }) {
    const area = args.area
      ? await resolveArea(args.area, { services, signal })
      : null;
    const minimum = args.min_customers ?? 100;
    const all = await services.powerOutages.getSnapshot({ signal });
    const counties = all.filter(
      (row) =>
        row.customersOut >= minimum && (!area || areaContains(area, row)),
    );
    const result = capRows(counties, args.limit);
    const total = counties.reduce((sum, row) => sum + row.customersOut, 0);
    const where = area ? ` in ${area.label}` : ' in the United States';
    const top = counties[0];
    return {
      summary: `${total.toLocaleString('en-US')} customers reported out across ${countNoun(counties.length, 'county', 'counties')}${where}${top ? `; largest ${top.county}, ${top.state} (${top.customersOut.toLocaleString('en-US')})` : ''}. Participating utilities only.`,
      data: {
        view: suggestView(
          services,
          area
            ? { area, layers: ['power-outages'] }
            : top
              ? {
                  point: { lat: top.lat, lon: top.lon },
                  altitudeM: 600_000,
                  layers: ['power-outages'],
                }
              : {
                  point: { lat: 39, lon: -96 },
                  altitudeM: 8_000_000,
                  layers: ['power-outages'],
                },
        ),
        attribution: 'ORNL ODIN (participating utilities only)',
        ...result,
        rows: result.rows.map((row) => ({
          id: row.fips,
          county: row.county,
          state: row.state,
          customers_out: row.customersOut,
          utilities: row.utilities,
          cause: row.cause,
          started_time: isoTime(row.startedAtMs),
          lat: row.lat,
          lon: row.lon,
        })),
      },
    };
  },
});
