/** Natural hazard queries: earthquakes, volcanoes, floods and active fires. */

import { suggestView } from '../views.js';
import { defineTool, ToolError } from '../catalog.js';
import { AREA_SCHEMA, areaContains, resolveArea } from '../area.js';
import { LIMIT_SCHEMA, capRows, countNoun, isoTime } from '../results.js';
import {
  FLOOD_CATEGORIES,
  floodSeverity,
} from '../../layers/floodGauges/records.js';
import {
  TSUNAMI_LEVELS,
  tsunamiSeverity,
} from '../../layers/tsunami/records.js';
import {
  VOLCANO_ALERT_LEVELS,
  volcanoConcern,
} from '../../layers/volcanoes/records.js';
import {
  FIRMS_CONFIDENCE_MODES,
  MIN_FRP_MW_MAX,
  MIN_FRP_MW_MIN,
  firePassesFilter,
  normalizeFireFilter,
} from '../../data/firmsIntensity.js';
import { normalizeConfidence } from '../../data/firmsAdapt.js';

function acquiredMsUtc(acqDate, acqTime) {
  if (typeof acqDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(acqDate))
    return NaN;
  const timeText = String(acqTime ?? '').trim();
  if (!/^\d{1,4}$/.test(timeText)) return NaN;
  const hhmm = timeText.padStart(4, '0');
  const hours = Number(hhmm.slice(0, 2));
  const minutes = Number(hhmm.slice(2, 4));
  if (hours > 23 || minutes > 59) return NaN;
  const timestamp = Date.parse(
    `${acqDate}T${hhmm.slice(0, 2)}:${hhmm.slice(2, 4)}:00.000Z`,
  );
  return Number.isFinite(timestamp) &&
    new Date(timestamp).toISOString().slice(0, 10) === acqDate
    ? timestamp
    : NaN;
}

export const getEarthquakes = defineTool({
  name: 'get_earthquakes',
  title: 'Recent earthquakes',
  description:
    'Earthquakes of magnitude 2.5 or more from the USGS feed for the last 24 ' +
    'hours, strongest first. Optionally limited to an area and a minimum magnitude.',
  inputSchema: {
    type: 'object',
    properties: {
      area: AREA_SCHEMA,
      min_magnitude: { type: 'number', minimum: 2.5, maximum: 10 },
      limit: LIMIT_SCHEMA,
    },
    additionalProperties: false,
  },
  requires: ['earthquakes'],
  async run(args, { services, signal }) {
    const area = args.area
      ? await resolveArea(args.area, { services, signal })
      : null;
    const minimum = args.min_magnitude ?? 2.5;
    const events = (await services.earthquakes.getSnapshot({ signal }))
      .filter(
        (event) => event.mag >= minimum && (!area || areaContains(area, event)),
      )
      .sort((a, b) => b.mag - a.mag || (b.time ?? 0) - (a.time ?? 0));
    const result = capRows(events, args.limit);
    const where = area ? ` in ${area.label}` : ' worldwide';
    const strongest = events[0]
      ? `; strongest M${events[0].mag.toFixed(1)}${events[0].place ? ` ${events[0].place}` : ''}`
      : '';
    return {
      summary: `${countNoun(events.length, 'earthquake')} of M${minimum}+ in the last 24 hours${where}${strongest}.`,
      data: {
        view: suggestView(
          services,
          area
            ? { area, layers: ['earthquakes'] }
            : {
                point: { lat: 20, lon: 0 },
                altitudeM: 15_000_000,
                layers: ['earthquakes'],
              },
        ),
        ...result,
        rows: result.rows.map((event) => ({
          id: event.usgsId ?? event.stableId,
          magnitude: event.mag,
          place: event.place,
          time: isoTime(event.time),
          lat: event.lat,
          lon: event.lon,
          depth_km: event.depthKm,
        })),
      },
    };
  },
});

export const getVolcanoes = defineTool({
  name: 'get_volcanoes',
  title: 'US volcano status',
  description:
    'United States volcanoes from the USGS Volcano Hazards Program with their ' +
    'current alert level (NORMAL, ADVISORY, WATCH, WARNING) and aviation colour ' +
    'code, most concerning first. By default only volcanoes above NORMAL are ' +
    'returned; set min_alert_level to NORMAL for all monitored volcanoes or ' +
    'include_unmonitored for the whole catalogue. Covers US states and ' +
    'territories only.',
  inputSchema: {
    type: 'object',
    properties: {
      area: AREA_SCHEMA,
      min_alert_level: { type: 'string', enum: [...VOLCANO_ALERT_LEVELS] },
      include_unmonitored: { type: 'boolean' },
      limit: LIMIT_SCHEMA,
    },
    additionalProperties: false,
  },
  requires: ['volcanoes'],
  async run(args, { services, signal }) {
    const area = args.area
      ? await resolveArea(args.area, { services, signal })
      : null;
    const minimum = VOLCANO_ALERT_LEVELS.indexOf(
      args.min_alert_level ?? 'ADVISORY',
    );
    const all = await services.volcanoes.getSnapshot({ signal });
    const volcanoes = all
      .filter(
        (volcano) =>
          (!area || areaContains(area, volcano)) &&
          (args.include_unmonitored === true ||
            ((volcano.alertLevel !== null || volcano.colorCode !== null) &&
              volcanoConcern(volcano) >= minimum)),
      )
      .sort(
        (a, b) =>
          volcanoConcern(b) - volcanoConcern(a) || a.name.localeCompare(b.name),
      );
    const result = capRows(volcanoes, args.limit);
    const elevated = volcanoes.filter((volcano) => volcanoConcern(volcano) > 0);
    const where = area ? ` in ${area.label}` : ' in the United States';
    const top = elevated[0]
      ? `; highest ${elevated[0].name} at ${elevated[0].alertLevel ?? elevated[0].colorCode}`
      : '';
    return {
      summary: `${countNoun(volcanoes.length, 'volcano', 'volcanoes')}${where}, ${elevated.length} above normal${top}.`,
      data: {
        view: suggestView(
          services,
          area
            ? { area, layers: ['volcanoes'] }
            : elevated[0]
              ? {
                  point: { lat: elevated[0].lat, lon: elevated[0].lon },
                  altitudeM: 400_000,
                  layers: ['volcanoes'],
                }
              : {
                  point: { lat: 50, lon: -130 },
                  altitudeM: 12_000_000,
                  layers: ['volcanoes'],
                },
        ),
        ...result,
        rows: result.rows.map((volcano) => ({
          id: volcano.vnum,
          name: volcano.name,
          alert_level: volcano.alertLevel,
          color_code: volcano.colorCode,
          monitored: volcano.monitored,
          threat: volcano.threat,
          region: volcano.region,
          lat: volcano.lat,
          lon: volcano.lon,
          elevation_m: volcano.elevationM,
          notice_time: isoTime(volcano.noticeTimeMs),
          notice_url: volcano.noticeUrl,
        })),
      },
    };
  },
});

export const getFloodGauges = defineTool({
  name: 'get_flood_gauges',
  title: 'US river gauges in flood',
  description:
    'United States river gauges currently at or above action stage, from the ' +
    'NOAA National Water Prediction Service, worst flooding first. Categories ' +
    'rise action, minor, moderate, major; action is near-flood, not flooding. ' +
    'By default only gauges in flood (minor or worse) are returned; set ' +
    'min_category to action to include near-flood gauges. Observed stages ' +
    'only, no forecasts. Covers US states and territories only.',
  inputSchema: {
    type: 'object',
    properties: {
      area: AREA_SCHEMA,
      min_category: { type: 'string', enum: [...FLOOD_CATEGORIES] },
      limit: LIMIT_SCHEMA,
    },
    additionalProperties: false,
  },
  requires: ['floodGauges'],
  async run(args, { services, signal }) {
    const area = args.area
      ? await resolveArea(args.area, { services, signal })
      : null;
    const minimum = FLOOD_CATEGORIES.indexOf(args.min_category ?? 'minor') + 1;
    const all = await services.floodGauges.getSnapshot({ signal });
    const gauges = all
      .filter(
        (gauge) =>
          (!area || areaContains(area, gauge)) &&
          floodSeverity(gauge) >= minimum,
      )
      .sort(
        (a, b) =>
          floodSeverity(b) - floodSeverity(a) || a.lid.localeCompare(b.lid),
      );
    const result = capRows(gauges, args.limit);
    const where = area ? ` in ${area.label}` : ' in the United States';
    const counts = FLOOD_CATEGORIES.slice()
      .reverse()
      .map((category) => [
        category,
        gauges.filter((gauge) => gauge.category === category).length,
      ])
      .filter(([, count]) => count > 0)
      .map(([category, count]) => `${count} ${category}`)
      .join(', ');
    return {
      summary: `${countNoun(gauges.length, 'river gauge')} at or above ${FLOOD_CATEGORIES[minimum - 1]} stage${where}${counts ? ` (${counts})` : ''}.`,
      data: {
        view: suggestView(
          services,
          area
            ? { area, layers: ['flood-gauges'] }
            : gauges[0]
              ? {
                  point: { lat: gauges[0].lat, lon: gauges[0].lon },
                  altitudeM: 400_000,
                  layers: ['flood-gauges'],
                }
              : {
                  point: { lat: 39, lon: -96 },
                  altitudeM: 8_000_000,
                  layers: ['flood-gauges'],
                },
        ),
        ...result,
        rows: result.rows.map((gauge) => ({
          id: gauge.lid,
          name: gauge.name,
          waterbody: gauge.waterbody,
          state: gauge.state,
          category: gauge.category,
          stage: gauge.stage,
          units: gauge.units,
          flood_stage: gauge.floodStage,
          moderate_stage: gauge.moderateStage,
          major_stage: gauge.majorStage,
          flow_kcfs: gauge.flowKcfs,
          lat: gauge.lat,
          lon: gauge.lon,
          observed_time: isoTime(gauge.observedAtMs),
          url: gauge.url,
        })),
      },
    };
  },
});

export const getTsunamiBulletins = defineTool({
  name: 'get_tsunami_bulletins',
  title: 'Tsunami bulletins',
  description:
    'The latest bulletin from each US tsunami warning centre (NTWC for North ' +
    'America, PTWC for the Pacific and Caribbean), highest level first: ' +
    'INFORMATION (no threat), WATCH, ADVISORY, THREAT or WARNING, with the ' +
    'triggering earthquake magnitude, epicentre and issue time. Each centre ' +
    'publishes only its most recent bulletin, which may be days old; check ' +
    'issued_time. The position is the epicentre, not the coasts covered. A ' +
    'null level is a bulletin type this tool does not classify: read the ' +
    'bulletin at its url.',
  inputSchema: {
    type: 'object',
    properties: {
      min_level: { type: 'string', enum: [...TSUNAMI_LEVELS] },
    },
    additionalProperties: false,
  },
  requires: ['tsunami'],
  async run(args, { services, signal }) {
    const minimum = TSUNAMI_LEVELS.indexOf(args.min_level ?? 'INFORMATION');
    const all = await services.tsunami.getSnapshot({ signal });
    const bulletins = all
      .filter(
        (row) =>
          tsunamiSeverity(row) >= minimum && (minimum === 0 || row.level),
      )
      .sort(
        (a, b) =>
          tsunamiSeverity(b) - tsunamiSeverity(a) ||
          b.issuedAtMs - a.issuedAtMs,
      );
    const top = bulletins[0];
    return {
      summary: top
        ? `${countNoun(bulletins.length, 'tsunami bulletin')}; highest ${top.level ?? top.category ?? 'unclassified'} from ${top.center}, issued ${isoTime(top.issuedAtMs)}.`
        : 'No tsunami bulletins at that level.',
      data: {
        view: suggestView(
          services,
          top
            ? {
                point: { lat: top.lat, lon: top.lon },
                altitudeM: 3_000_000,
                layers: ['tsunami'],
              }
            : {
                point: { lat: 20, lon: -150 },
                altitudeM: 15_000_000,
                layers: ['tsunami'],
              },
        ),
        count: bulletins.length,
        rows: bulletins.map((row) => ({
          id: row.stableId,
          center: row.center,
          level: row.level,
          category: row.category,
          headline: row.headline,
          region: row.region,
          magnitude: row.magnitude,
          lat: row.lat,
          lon: row.lon,
          issued_time: isoTime(row.issuedAtMs),
          url: row.url,
        })),
      },
    };
  },
});

export const getActiveFires = defineTool({
  name: 'get_active_fires',
  title: 'Active fires',
  description:
    'Satellite fire detections from NASA FIRMS in the last 24 hours (or the 24 ' +
    'hours to window_end, when the source names one) within an ' +
    'area, most intense (fire radiative power) first. Optionally limited to a ' +
    'minimum fire radiative power in megawatts and a confidence level — the ' +
    "same filter as the Active Fires layer's intensity controls.",
  inputSchema: {
    type: 'object',
    properties: {
      area: AREA_SCHEMA,
      min_frp_mw: {
        type: 'number',
        minimum: MIN_FRP_MW_MIN,
        maximum: MIN_FRP_MW_MAX,
        description:
          'Hide detections weaker than this fire radiative power (MW). ' +
          'A typical detection is ~6 MW; 20 MW keeps the top tenth, 100 MW the top percent.',
      },
      confidence: {
        type: 'string',
        enum: [...FIRMS_CONFIDENCE_MODES],
        description:
          '"all" (default), "nominal" (nominal and high), or "high". Many of the ' +
          'strongest fires are rated low confidence, so prefer "all" unless asked.',
      },
      limit: LIMIT_SCHEMA,
    },
    required: ['area'],
    additionalProperties: false,
  },
  requires: ['fires'],
  async run(args, { services, signal }) {
    const area = await resolveArea(args.area, { services, signal });
    const snapshot = await services.fires.getSnapshot({ signal });
    if (snapshot.keyRequired)
      throw new ToolError(
        'unavailable',
        'Fire detections need a NASA FIRMS key configured for this server',
      );
    const filter = normalizeFireFilter({
      minFrp: args.min_frp_mw,
      confidence: args.confidence,
    });
    const fires = snapshot.fires
      .filter(
        (fire) =>
          areaContains(area, fire) &&
          firePassesFilter(
            {
              frp: Number(fire.frp),
              confidence: normalizeConfidence(fire.confidence),
            },
            filter,
          ),
      )
      .sort((a, b) => (b.frp ?? 0) - (a.frp ?? 0));
    const filterNotes = [
      ...(filter.minFrp > 0 ? [`≥ ${filter.minFrp} MW`] : []),
      ...(filter.confidence !== 'all'
        ? [
            `${filter.confidence === 'high' ? 'high' : 'nominal or high'} confidence`,
          ]
        : []),
    ];
    const result = capRows(fires, args.limit);
    // The proxy serves its last good snapshot when a refresh fails, and marks
    // satellites whose download failed.
    const stale = snapshot.stale === true;
    const missing = (snapshot.sources || [])
      .filter((source) => source?.ok === false)
      .map((source) => source.source);
    const notes = [
      ...(stale ? ['data may be stale'] : []),
      ...(missing.length ? [`no data from ${missing.join(', ')}`] : []),
    ];
    return {
      summary:
        `${countNoun(fires.length, 'fire detection')}` +
        (filterNotes.length ? ` (${filterNotes.join(', ')})` : '') +
        ` in ${area.label} ` +
        (Number.isFinite(snapshot.at)
          ? `in the 24 hours to ${isoTime(snapshot.at)}`
          : 'in the last 24 hours') +
        (notes.length ? ` (${notes.join('; ')}).` : '.'),
      data: {
        view: suggestView(services, { area, layers: ['local-firms'] }),
        filter: {
          min_frp_mw: filter.minFrp,
          confidence: filter.confidence,
        },
        stale,
        missing_sources: missing,
        fetched_at: isoTime(snapshot.fetchedAt),
        window_end: Number.isFinite(snapshot.at) ? isoTime(snapshot.at) : null,
        ...result,
        rows: result.rows.map((fire) => ({
          lat: fire.lat,
          lon: fire.lon,
          frp_mw: fire.frp ?? null,
          confidence: fire.confidence ?? null,
          acquired: isoTime(acquiredMsUtc(fire.acqDate, fire.acqTime)),
          satellite: fire.satellite ?? null,
          day_night: fire.daynight ?? null,
        })),
      },
    };
  },
});
