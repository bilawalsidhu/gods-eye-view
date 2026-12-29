/** Air-quality stations rated on the US AQI as the layer rates them; an empty result does not mean clean air. */
import {
  BIDI_CONTROLS,
  OBSERVATION_MAX_AGE_MS,
  STALE_AFTER_MS,
  isCurrentObservation,
  currentStationValues,
} from '../../layers/airQuality/model.js';
import {
  mergeObservations,
  mergeStationValues,
} from '../../layers/airQuality/merge.js';
import {
  AQI_PARAMETERS,
  aqiStations,
  stationIndex,
  usAqiBand,
} from '../../layers/airQuality/usAqi.js';
import { suggestView } from '../views.js';
import { defineTool, ToolError } from '../catalog.js';
import {
  AREA_SCHEMA,
  areaCenter,
  areaContains,
  distanceKm,
  resolveArea,
} from '../area.js';
import { LIMIT_SCHEMA, capRows, countNoun, isoTime } from '../results.js';

const round = (value, digits) =>
  Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
const plainText = (text) =>
  typeof text === 'string' ? text.replace(BIDI_CONTROLS, '') || null : null;
const secondsUntil = (ms, now = Date.now()) =>
  Number.isFinite(ms) ? Math.max(1, Math.ceil((ms - now) / 1000)) : null;
const retryText = (seconds) =>
  seconds ? `try again in about ${seconds} s` : 'try again later';
const OPENAQ_TERMS_URL = 'https://docs.openaq.org/about/terms';
const US_AQI_NOTE =
  "Computed by God's Eye View from each station's recent concentrations, as the Air quality layer does; not an official reading.";

function providerFailure(error, entry) {
  const network = entry?.network || 'The air-quality provider';
  switch (error?.code) {
    case 'no_key':
      return new ToolError(
        'unavailable',
        `${network} needs its API key configured on the God's Eye View server`,
      );
    case 'key_rejected':
    case 'access_denied':
      return new ToolError(
        'unavailable',
        `${network} refused the server's API key`,
      );
    case 'not_configured':
      return new ToolError(
        'unavailable',
        `${network} is switched off on this server`,
      );
    case 'rate_limited': {
      const seconds = secondsUntil(error.retryAt);
      return new ToolError(
        'retry_later',
        `${network} is temporarily limited; ${retryText(seconds)}`,
        { retryAfterSeconds: seconds },
      );
    }
    case 'malformed':
      return new ToolError(
        'malformed',
        `${network} answered with malformed observations`,
      );
    default:
      return new ToolError('unavailable', `${network} is unavailable`);
  }
}

export const getAirQuality = defineTool({
  name: 'get_air_quality',
  title: 'Air quality stations',
  description:
    "Air-quality monitoring stations in an area, nearest first, each with the US AQI God's Eye View " +
    'computes from its recent concentrations (as the Air quality layer does), its category, leading pollutant, ' +
    'observation time, network and licences, and for an unrated station why each pollutant was left out. ' +
    'Reads OpenAQ through the app server, which needs an OpenAQ key. ' +
    'Stations are discovered over a few calls, so asking again for the same area can list more. ' +
    'An empty result does not mean clean air.',
  inputSchema: {
    type: 'object',
    properties: { area: AREA_SCHEMA, limit: LIMIT_SCHEMA },
    required: ['area'],
    additionalProperties: false,
  },
  requires: ['airQuality'],
  async run(args, { services, signal }) {
    const area = await resolveArea(args.area, { services, signal });
    // 180 and -180 are one meridian; -180..180 is the whole globe.
    if (area.west === area.east || (area.west === 180 && area.east === -180))
      throw new ToolError(
        'invalid_arguments',
        args.area.bbox
          ? 'area.bbox must have different west and east edges'
          : 'The area has no east-west extent; give a bbox or lat/lon with radius_km',
      );
    if (!(area.south < area.north))
      throw new ToolError(
        'invalid_arguments',
        'The area has no north-south extent; give a bbox or lat/lon with radius_km',
      );
    const center = areaCenter(area);
    const source = services.airQuality;
    const { definitions } = source;
    const view = [
      area.west,
      area.south,
      area.east,
      area.north,
      center.lon,
      center.lat,
    ];
    const answers = await Promise.allSettled(
      definitions.map(async ({ id }) => {
        let coverage;
        const readings = await source.getSnapshot({
          provider: id,
          mode: 'aqi',
          view,
          signal,
          onCoverage: (value) => {
            coverage = value;
          },
        });
        return {
          readings,
          coverage:
            coverage !== undefined
              ? coverage
              : (source.getCoverage?.(id) ?? null),
        };
      }),
    );
    signal?.throwIfAborted();
    if (answers.every((answer) => answer.status === 'rejected'))
      throw providerFailure(answers[0].reason, definitions[0]);

    const now = Date.now();
    const isCurrent = (ms) => isCurrentObservation(ms, { now });
    const rate = (station) => {
      const result = stationIndex(currentStationValues(station, isCurrent));
      return {
        ...station,
        aqi: result.aqi ?? null,
        aqiValues: result.used ?? {},
        aqiExcluded: result.excluded ?? {},
        observedMs: result.observedMs ?? station.observedMs,
      };
    };
    const providers = definitions.map((entry, i) => {
      const answer = answers[i];
      const ok = answer.status === 'fulfilled';
      const coverage = ok ? answer.value.coverage : null;
      // Cached readings can still be served when their refresh failed.
      const failure = coverage?.failureStatus;
      const retryAt = ok ? coverage?.retryAt : answer.reason?.retryAt;
      let status = 'ok';
      if (!ok) status = answer.reason?.code ?? 'unavailable';
      else if (Number.isFinite(failure))
        status = failure === 429 ? 'rate_limited' : 'unavailable';
      const waiting =
        status === 'ok' &&
        coverage?.partial === true &&
        Number.isFinite(retryAt) &&
        retryAt > now;
      return {
        id: entry.id,
        network: entry.network,
        status,
        stale: coverage?.stale === true,
        partial: coverage?.partial === true,
        retry_after_seconds:
          status !== 'ok' || waiting ? secondsUntil(retryAt, now) : null,
      };
    });
    const stations = mergeObservations(
      definitions.map((entry, i) => ({
        provider: entry.id,
        direct: entry.direct === true,
        readings:
          answers[i].status === 'fulfilled'
            ? aqiStations(answers[i].value.readings).map(rate)
            : [],
      })),
      {
        view: 'aqi',
        combine: (kept, others) => rate(mergeStationValues(kept, others)),
      },
    )
      .filter(
        (station) =>
          isCurrent(station.observedMs) && areaContains(area, station),
      )
      .map((station) => ({ station, distance: distanceKm(center, station) }))
      .sort(
        (a, b) =>
          a.distance - b.distance ||
          String(a.station.id).localeCompare(String(b.station.id)),
      );
    const rows = stations.map(({ station, distance }) => ({
      id: station.id ?? null,
      station: plainText(station.name),
      provider: station.provider ?? null,
      network: plainText(station.network),
      owner: plainText(station.owner),
      monitor: station.monitor !== false,
      us_aqi: station.aqi?.index ?? null,
      category: usAqiBand(station.aqi?.index)?.label ?? null,
      leading_pollutant: station.aqi
        ? (AQI_PARAMETERS[station.aqi.leading] ?? null)
        : null,
      excluded: station.aqi
        ? null
        : Object.fromEntries(
            Object.entries(station.aqiExcluded)
              .filter(
                ([key, reason]) =>
                  Object.hasOwn(AQI_PARAMETERS, key) &&
                  typeof reason === 'string',
              )
              .map(([key, reason]) => [AQI_PARAMETERS[key], reason]),
          ),
      lat: round(station.lat, 5),
      lon: round(station.lon, 5),
      observed_at: isoTime(station.observedMs),
      stale:
        !Number.isFinite(station.observedMs) ||
        now - station.observedMs > STALE_AFTER_MS,
      distance_km: round(distance, 1),
      licenses: (Array.isArray(station.licenses) ? station.licenses : [])
        // The cap normalizeOpenAqLocations applies, so nothing is cut on the OpenAQ path.
        .slice(0, 20)
        .map((license) => ({
          name: plainText(license?.name),
          attribution: plainText(license?.attribution),
          url: license?.url || null,
        })),
    }));
    const failing = providers.filter((p) => p.status !== 'ok');
    if (!rows.length && failing.length === providers.length) {
      const waits = failing
        .map((p) => p.retry_after_seconds)
        .filter(Number.isFinite);
      const seconds = waits.length ? Math.min(...waits) : null;
      throw new ToolError(
        'retry_later',
        `${failing[0].network} could not refresh its readings; ${retryText(seconds)}`,
        { retryAfterSeconds: seconds },
      );
    }
    const stale =
      providers.some((p) => p.stale) ||
      (rows.length > 0 && rows.every((row) => row.stale));
    const partial = providers.some((p) => p.partial || p.status !== 'ok');
    const rated = rows.filter((row) => row.us_aqi !== null).length;
    const waits = providers
      .filter((p) => p.status === 'ok' && p.partial)
      .map((p) => p.retry_after_seconds)
      .filter(Number.isFinite);
    const wait = waits.length ? Math.min(...waits) : null;
    const notice = failing.length
      ? failing
          .map(
            (p) =>
              ` ${p.network} could not refresh its readings; ${retryText(p.retry_after_seconds)}.`,
          )
          .join('')
      : partial
        ? ` Station discovery for this area is still in progress; ask again with the same area${wait ? ` in about ${wait} s` : ''} for more.`
        : '';
    const summary = rows.length
      ? `${countNoun(rows.length, 'air-quality station')} in ${area.label}, ${rated} rated on the US AQI${stale ? ' (feed may be stale)' : ''}.${notice}`
      : `No US AQI monitor readings in ${area.label} yet${stale ? ' (feed may be stale)' : ''}. This does not establish clean air; station coverage varies by country.${notice}`;
    return {
      summary,
      data: {
        view: suggestView(services, { area, layers: ['air-quality'] }),
        scale: 'US AQI',
        scale_note: US_AQI_NOTE,
        terms_url: definitions.some((entry) => entry.id === 'openaq')
          ? OPENAQ_TERMS_URL
          : null,
        providers,
        stale,
        partial,
        max_observation_age_ms: OBSERVATION_MAX_AGE_MS,
        ...capRows(rows, args.limit),
      },
    };
  },
});
