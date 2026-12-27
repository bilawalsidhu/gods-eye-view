/** Navigation-integrity cells from one ADS-B snapshot: aircraft-reported accuracy, not proof of jamming or spoofing. */
import {
  GNSS_WINDOW_MS,
  createGnssH3Records,
  gnssProvenance,
} from '../../layers/gnss/model.js';
import { defineTool, ToolError } from '../catalog.js';
import {
  POINT_SCHEMA,
  distanceKm,
  resolveArea,
  resolvePoint,
} from '../area.js';
import { suggestView } from '../views.js';
import { LIMIT_SCHEMA, capRows, countNoun, isoTime } from '../results.js';

const LEVEL_RANK = { high: 2, medium: 1, low: 0 };
/**
 * Under three aircraft one flagged aircraft past the one-aircraft discount
 * makes a cell high (1 of 2 is 50%): such cells are shown, as on the map,
 * but flagged and not counted as anomalous.
 */
const SMALL_SAMPLE_AIRCRAFT = 3;
const KM_PER_NM = 1.852;
const PROVENANCE = gnssProvenance({ scope: 'single-snapshot' });
const CAVEAT =
  'Cells count aircraft the per-aircraft classifier flags: GPS loss inferred by the readsb decoder, a reported NACp below 8, ' +
  'or a reported NIC below 7 (except NIC 0 with NACp 10 or more). A missing NIC or NACp does not itself flag an aircraft. ' +
  'Avionics faults and old transponders report the same, so GNSS interference is unconfirmed.';

export const getGnssIntegrity = defineTool({
  name: 'get_gnss_integrity',
  title: 'GNSS navigation integrity',
  description:
    'Navigation-integrity cells (H3 resolution 4, the gpsjam.org grid) from one adsb.lol ADS-B snapshot ' +
    'within about 460 km (250 nm) of the point rounded to whole degrees: anomalous cells first, then nearest the point. ' +
    'The radius selects aircraft by their current position. An aircraft that lost GPS is counted at its last good position when available. A cell center outside the radius is marked beyond_sample_radius. ' +
    'An aircraft is flagged on GPS loss inferred by the readsb decoder, a reported NACp below 8, or a reported NIC below 7 (except NIC 0 with NACp 10 or more). A missing NIC or NACp does not itself flag it. ' +
    'A cell is anomalous (medium or high) when, after discounting one aircraft, at least 2% of its aircraft are flagged; ' +
    'this is NOT confirmed GPS interference. small_sample marks cells under 3 aircraft, which are not counted as anomalous.',
  inputSchema: {
    type: 'object',
    properties: { location: POINT_SCHEMA, limit: LIMIT_SCHEMA },
    required: ['location'],
    additionalProperties: false,
  },
  requires: ['gnss'],
  async run(args, { services, signal }) {
    const point = await resolvePoint(args.location, { services, signal });
    let snapshot;
    try {
      snapshot = await services.gnss.getSnapshot(
        { latitude: point.lat, longitude: point.lon },
        { signal },
      );
    } catch (error) {
      if (error?.status !== 429) throw error;
      const seconds = Number.isFinite(error.retryAfterMs)
        ? Math.max(1, Math.ceil(error.retryAfterMs / 1000))
        : null;
      throw new ToolError(
        'retry_later',
        `The GNSS integrity feed is rate limited; ${seconds ? `try again in about ${seconds} s` : 'try again later'}`,
        { retryAfterSeconds: seconds },
      );
    }
    const now = Date.now();
    const h3 = services.gnss?.loadH3
      ? await services.gnss.loadH3()
      : await import('h3-js');
    const { accumulateGnssObservations, binGnssCells, gnssCellKey } =
      createGnssH3Records(h3);
    const assessed = snapshot.ageMs <= GNSS_WINDOW_MS;
    const stale = snapshot.stale === true || !assessed;
    const anchor = snapshot.anchor ?? null;
    const radiusKm = Number.isFinite(snapshot.radiusNm)
      ? Math.round(snapshot.radiusNm * KM_PER_NM)
      : null;
    const sampleKm =
      anchor && Number.isFinite(snapshot.radiusNm)
        ? snapshot.radiusNm * KM_PER_NM
        : null;
    const rows = binGnssCells(
      accumulateGnssObservations(new Map(), snapshot.rows, now, {
        observedAt: now - snapshot.ageMs,
      }),
    )
      .map((cell) => {
        const small = cell.aircraft < SMALL_SAMPLE_AIRCRAFT;
        return {
          cell,
          small,
          rank: small ? 0 : LEVEL_RANK[cell.level],
          distance: distanceKm(point, cell),
        };
      })
      .sort(
        (a, b) =>
          b.rank - a.rank ||
          a.distance - b.distance ||
          a.cell.id.localeCompare(b.cell.id),
      )
      .map(({ cell, small, distance }) => ({
        id: cell.id,
        lat: cell.lat,
        lon: cell.lon,
        level: cell.level,
        aircraft: cell.aircraft,
        degraded: cell.degraded,
        score_percent: cell.percentDegraded,
        small_sample: small,
        beyond_sample_radius:
          sampleKm === null ? null : distanceKm(anchor, cell) > sampleKm,
        distance_km: Number(distance.toFixed(1)),
      }));
    const anomalies = rows.filter(
      (row) => row.level !== 'low' && !row.small_sample,
    ).length;
    const assessedCells = rows.filter((row) => !row.small_sample).length;
    const here = gnssCellKey(point.lat, point.lon);
    const locationCell = rows.find((row) => row.id === here) ?? null;
    const framing =
      anchor && radiusKm
        ? { area: await resolveArea({ ...anchor, radius_km: radiusKm }) }
        : { point };
    const summary = !assessed
      ? `GNSS observations near ${point.label} are ${Math.round(snapshot.ageMs / 60_000)} minutes old; no current assessment.`
      : rows.length
        ? `${countNoun(rows.length, 'navigation-integrity cell')} near ${point.label} in one aircraft snapshot; ${countNoun(assessedCells, 'cell')} with at least ${SMALL_SAMPLE_AIRCRAFT} aircraft, ${anomalies} of them anomalous${stale ? ' (the snapshot may be stale)' : ''}. A cell with at least ${SMALL_SAMPLE_AIRCRAFT} aircraft is anomalous (medium or high) when, after discounting one aircraft, at least 2% of its aircraft are flagged for low reported navigation accuracy or GPS loss; it does not prove GNSS interference.`
        : `No aircraft observations eligible for a cell assessment near ${point.label} in the latest snapshot${stale ? ' (the snapshot may be stale)' : ''}; this does not establish normal GPS operation.`;
    return {
      summary,
      data: {
        view: suggestView(services, { ...framing, layers: ['gnss-integrity'] }),
        location: point,
        sample: { anchor, radius_km: radiusKm },
        stale,
        observed_at: assessed ? isoTime(now - snapshot.ageMs) : null,
        observation_age_ms: snapshot.ageMs,
        attribution: 'adsb.lol contributors (ODbL 1.0)',
        provenance: PROVENANCE,
        caveat: CAVEAT,
        anomaly_cells: assessed ? anomalies : null,
        location_cell: locationCell,
        ...capRows(rows, args.limit),
      },
    };
  },
});
