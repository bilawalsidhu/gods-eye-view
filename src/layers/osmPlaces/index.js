import { drawOf } from '../../render/rendererOf.js';
import { msg } from '../../i18n/marker.js';
import { OSM_PLACES_LAYER_ID } from './model.js';
import { createNominatimStatus } from '../../sources/nominatimStatus.js';
import { analystRecordLimit } from '../../data/analystRecordLimit.js';
import { ambientLabelEntry } from '../../data/ambientLabelOverlay.js';
import { createFloorPins, pinAnchor } from '../../data/floorPins.js';
export * from './model.js';

const OVERLAY_SOURCE_ID = OSM_PLACES_LAYER_ID;
/** Numbered and named results that get a map label; the rest are points. */
const LABEL_LIMIT = 48;
const COLOR = '#7fe3ff';
const OUTLINE = [0, 0, 0, 0.8];

/** Each layer's draw set id is its own. */
let instances = 0;

/**
 * OSM Places: the results of the last voice OpenStreetMap search ("hospitals
 * in Kathmandu"), drawn as points (a draw set on the viewer's renderer) with
 * name labels and queryable by
 * analyst_query. The places of the last numbered answer carry its numbers
 * instead of their names (`setNumbered`), so "the second one" reads off the
 * map. It fetches nothing itself; `setResults` replaces the set.
 * The search runs only on an operator-configured Overpass, so without one
 * the layer stays empty. Session-only: never in share links or stored layer
 * state.
 *
 * With `groundFloor` (the application's ground floor: `cachedGroundFloor`,
 * `resolveGroundFloorCells`) each point is given its place's floor, read
 * from that cache, and stands on it while the eye is far from the ground,
 * clamping up close (`PointItem.floor`); it is drawn over everything, and
 * waits off the map for its first read; where that brings no floor it
 * clamps to the drawn ground at any distance until a later read brings one.
 * Without it points clamp to the drawn ground.
 * @param {{overlayHost: object, overpassConfigured?: () => Promise<boolean|null>, groundFloor?: object|null}} options
 */
export function createOsmPlacesLayer({
  overlayHost,
  // The same once-per-page capability probe as Nominatim's, on Overpass.
  overpassConfigured = createNominatimStatus({ url: '/api/overpass/status' }),
  groundFloor = null,
} = {}) {
  if (!overlayHost) throw new TypeError('OSM Places requires an overlay host');
  let viewer = null;
  /** The places' points, or null before `init` and after `destroy`. */
  let points = null;
  let enabled = false;
  let records = [];
  let meta = null;
  /** The last answer's list: place id → its number there. */
  let numbers = new Map();
  let lastUpdate = null;
  /** true / false from the server's probe, null while unknown. */
  let configured = null;
  // Points on the ground floor, drawn again when a floor they waited for lands.
  const floors = createFloorPins({
    groundFloor,
    redraw: () => render(),
    live: () => Boolean(points),
  });

  function render() {
    if (!points) return;
    floors.begin();
    const items = [];
    const labelled = [];
    for (const record of records) {
      const at = floors.place(record.lat, record.lon);
      if (at)
        items.push({
          id: `osm-place:${record.id}`,
          pos: { lon: record.lon, lat: record.lat, height: at.height },
          height: at.clamp,
          floor: at.floor,
          pixelSize: 9,
          color: COLOR,
          outlineColor: OUTLINE,
          outlineWidth: 2,
          // With a ground floor, over everything (the set's horizon cull hides
          // the far side): on its floor from afar and clamped up close, or
          // clamped at any distance where a read brought no floor. Without a
          // ground floor, clamped, on top only up close (as bikeshare
          // stations): beyond that the depth test keeps far-side points from
          // showing through the globe.
          disableDepthTest: floors.grounded ? Number.POSITIVE_INFINITY : 2500,
        });
      // A label stands at its point, and waits with it for its floor.
      if (at && (record.name || numbers.has(record.id)))
        labelled.push({ record, at });
    }
    // Numbers first: they get a label past the limit and win a crowded spot.
    const rank = ({ record }) => numbers.get(record.id) ?? Infinity;
    const overlay = [
      ...labelled
        .filter((entry) => rank(entry) < Infinity)
        .sort((a, b) => rank(a) - rank(b)),
      ...labelled.filter((entry) => rank(entry) === Infinity),
    ]
      .slice(0, LABEL_LIMIT)
      .map(({ record, at }, index) => ({
        ...ambientLabelEntry({
          id: record.id,
          // At its point as drawn, following it as it switches.
          position: pinAnchor(
            () => points,
            `osm-place:${record.id}`,
            record.lon,
            record.lat,
            at.height,
          ),
          title: numbers.has(record.id)
            ? String(numbers.get(record.id))
            : record.name.slice(0, 40),
          accent: COLOR,
          priority: LABEL_LIMIT - index,
          gapPx: 12,
        }),
        // A filled badge: a group's count on the map is a plain number too.
        ...(numbers.has(record.id) && {
          cardStyle: 'glass',
          emphasis: 'spotlight',
        }),
      }));
    points.set(items);
    floors.warm();
    if (enabled)
      overlayHost.setEntries(OVERLAY_SOURCE_ID, overlay, {
        cohortLimit: LABEL_LIMIT,
        collisionCapacity: LABEL_LIMIT,
        moving: false,
      });
  }

  return {
    id: OSM_PLACES_LAYER_ID,
    name: 'OSM Places',
    // Only an OpenStreetMap search draws here, so it has no row to turn on.
    showInTogglePanel: false,
    icon: 'location_on',
    source: 'OpenStreetMap',
    updateInterval: 0,

    /** Unavailable only once the server says no Overpass is configured. */
    getSourceAvailability() {
      return configured === false
        ? {
            available: false,
            source: OSM_PLACES_LAYER_ID,
            reason: 'Needs an operator-configured Overpass server',
          }
        : { available: true, source: OSM_PLACES_LAYER_ID, reason: null };
    },

    init(nextViewer) {
      viewer = nextViewer;
      Promise.resolve(overpassConfigured?.())
        .then((answer) => {
          if (typeof answer === 'boolean') configured = answer;
        })
        .catch(() => {});
      points?.dispose();
      points = drawOf(viewer).points({
        id: `${OSM_PLACES_LAYER_ID}:${++instances}:points`,
        show: false,
        // Drawn over everything on their floor: hidden past the horizon.
        ...(groundFloor ? { horizonCull: true } : {}),
      });
      overlayHost.setVisible(OVERLAY_SOURCE_ID, false);
    },

    enable() {
      enabled = true;
      if (points) points.show = true;
      overlayHost.setVisible(OVERLAY_SOURCE_ID, true);
      render();
      return true;
    },

    disable() {
      enabled = false;
      if (points) points.show = false;
      overlayHost.clearSource(OVERLAY_SOURCE_ID);
      overlayHost.setVisible(OVERLAY_SOURCE_ID, false);
      return true;
    },

    /** Nothing to poll: results change only through setResults. */
    async update() {
      return true;
    },

    destroy() {
      enabled = false;
      overlayHost.clearSource(OVERLAY_SOURCE_ID);
      overlayHost.setVisible(OVERLAY_SOURCE_ID, false);
      points?.dispose();
      points = null;
      viewer = null;
      records = [];
      numbers = new Map();
      meta = null;
      lastUpdate = null;
    },

    /**
     * Replace the result set, unnumbered until `setNumbered`.
     * @param {object[]} next Records from `mapOsmFeature`.
     * @param {{kind: string, label: string, area: string}} nextMeta
     */
    setResults(next, nextMeta) {
      records = Array.isArray(next) ? next.slice() : [];
      numbers = new Map();
      meta = nextMeta ? { ...nextMeta } : null;
      lastUpdate = Date.now();
      render();
    },

    /**
     * Number the pins as the last answer lists them.
     * @param {Array<string|null>} ids Place ids in list order; null keeps a
     *   number for something that is not a place here.
     */
    setNumbered(ids) {
      const known = new Set(records.map(({ id }) => id));
      const next = new Map(
        ids.map((id, index) => [id, index + 1]).filter(([id]) => known.has(id)),
      );
      if (
        next.size === numbers.size &&
        [...next].every(([id, n]) => numbers.get(id) === n)
      )
        return;
      numbers = next;
      render();
    },

    /** The current search, for panels and voice. */
    getResultsMeta() {
      return meta ? { ...meta, count: records.length } : null;
    },

    getAnalystRecords(maxCount = 2000) {
      if (!enabled) return [];
      const limit = analystRecordLimit(maxCount, { fallback: 2000, min: 1 });
      return records.slice(0, limit).map((record) => ({ ...record }));
    },

    getStats() {
      return {
        count: records.length,
        lastUpdate,
        error: null,
        statusMessage: meta
          ? `${meta.label} · ${meta.area}`
          : msg('Voice place search (needs an Overpass server)'),
      };
    },
  };
}
