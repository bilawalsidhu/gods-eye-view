import coverage from './suggestionCoverage.json' with { type: 'json' };
import { coverageCell } from './suggestionCoverage.js';

/**
 * What to suggest on the globe, in a zoomed-in view, or on a place card.
 */
const BY_VIEW = Object.freeze({
  globe: ['satellites', 'flights', 'ais-live-vessels'],
  region: ['flights', 'satellites', 'recent-imagery'],
  city: ['flights', 'cctv', 'recent-imagery'],
  street: ['street-level', 'cctv', 'flights'],
  place: ['flights', 'ais-live-vessels', 'satellites'],
});

const STREET_SCALE_KM = 5;
const worldwide = new Set(coverage.global);
const cameras = new Set(coverage.cctv);
const photos = new Set(coverage['street-level']);

/** With a layer on, what goes with it. */
const COMPANIONS = Object.freeze({
  flights: ['ais-live-vessels', 'satellites'],
  'ais-live-vessels': ['flights'],
  satellites: ['flights'],
  'local-firms': ['wind'],
  earthquakes: ['local-firms'],
});

const MAX_SUGGESTIONS = 3;

/** Suggested layers are deferred: Context shows no suggestion chips for now. */
export const SUGGESTED_LAYERS_SHOWN = false;

/**
 * Up to `MAX_SUGGESTIONS` layer ids to suggest.
 * @param {object[]} rows The data manager's layer rows.
 * @param {{globe?: boolean, grounded?: boolean, place?: boolean, city?: boolean, scaleKm?: number, center?: {lat: number, lon: number}}} [view]
 *   A globe view, a grounded local view, or a place card.
 * @returns {string[]}
 */
export function suggestLayers(
  rows,
  {
    globe = false,
    grounded = false,
    place = false,
    city = false,
    scaleKm,
    center,
  } = {},
) {
  const byId = new Map((rows || []).map((row) => [row.id, row]));
  const on = (rows || []).filter((row) => row.enabled).map((row) => row.id);
  const localTier = city
    ? scaleKm <= STREET_SCALE_KM
      ? 'street'
      : 'city'
    : 'region';
  const cell = coverageCell(center);
  const candidates = [
    ...on.flatMap((id) => COMPANIONS[id] || []),
    ...(place
      ? BY_VIEW.place
      : globe
        ? BY_VIEW.globe
        : grounded && !on.length
          ? BY_VIEW[localTier]
          : []),
  ];
  const picked = [];
  for (const id of candidates) {
    if (picked.length >= MAX_SUGGESTIONS) break;
    const row = byId.get(id);
    if (
      !row ||
      row.enabled ||
      picked.includes(id) ||
      !(
        worldwide.has(id) ||
        (id === 'cctv' && cameras.has(cell)) ||
        (id === 'street-level' && photos.has(cell))
      ) ||
      row.showInTogglePanel === false ||
      row.stats?.keyRequired === true ||
      row.stats?.sourceUnavailable === true ||
      // AIS and FIRMS use server-side keys. Before a successful update the
      // browser cannot distinguish a keyless host from an unused feed.
      ((id === 'ais-live-vessels' || id === 'local-firms') &&
        !row.stats?.lastUpdate)
    )
      continue;
    picked.push(id);
  }
  return picked;
}
