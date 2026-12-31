import { fromDegrees } from '../geo/ellipsoid.js';
import { cameraOf, drawOf } from '../render/rendererOf.js';

/**
 * One dot per feed a feed-based layer (Rail, Transit) covers, drawn until a
 * feed is in range (`coverageShown`). A click on one, passed in by the layer's
 * own click handler (`click`), flies straight down over the feed, low enough
 * for it to load. Bike Share's city markers look and click the same, but show
 * only above its gate.
 */

/** A marker's size and white ring, as Bike Share's city markers. */
export const COVERAGE_PIXEL_SIZE = 11;
export const COVERAGE_OUTLINE_WIDTH = 2;
const COVERAGE_OUTLINE_COLOR = Object.freeze([1, 1, 1, 0.9]);

/**
 * A marker's height: above the highest covered ground, so terrain never hides
 * it, while the globe itself hides the markers behind it.
 */
export const COVERAGE_HEIGHT_M = 5000;

/** The lowest and highest a marker's flight ends (m). */
export const COVERAGE_FLY_MIN_M = 40_000;
export const COVERAGE_FLY_MAX_M = 2_000_000;

/**
 * The lowest camera the markers show from below a layer's gate (m): near the
 * ground a marker, COVERAGE_HEIGHT_M up, hangs in the sky. Kept well under
 * COVERAGE_FLY_MIN_M: a pan toward the equator after a flight lowers the
 * camera, as the globe is wider there.
 */
export const COVERAGE_SHOW_MIN_M = 30_000;

/**
 * A marker's id: its layer's id and its feed's. Two layers can list the same
 * feed id, and a pick names its owner by item id alone.
 * @param {string} layerId
 * @param {string} feedId
 */
export function coverageMarkerId(layerId, feedId) {
  return `${layerId}:feed:${feedId}`;
}

/**
 * How high a marker's flight ends over a feed: twice its load radius, so a
 * city's feed fills the view and a national one shows its middle, within
 * COVERAGE_FLY_MIN_M..COVERAGE_FLY_MAX_M (below every feed layer's gate).
 * @param {number} loadRadiusKm
 * @returns {number}
 */
export function coverageFlyHeightM(loadRadiusKm) {
  const height = Number.isFinite(loadRadiusKm) ? loadRadiusKm * 2000 : 0;
  return Math.min(COVERAGE_FLY_MAX_M, Math.max(COVERAGE_FLY_MIN_M, height));
}

/**
 * Whether a layer's markers show: above its gate always; below it only while
 * no feed is in range and the camera is at least COVERAGE_SHOW_MIN_M up.
 * @param {boolean} gateOpen - Whether the camera is below the layer's gate.
 * @param {number} feedsInRange - How many feeds the view keeps active.
 * @param {number} altitudeM - The camera's height (m).
 * @returns {boolean}
 */
export function coverageShown(gateOpen, feedsInRange, altitudeM) {
  if (!gateOpen) return true;
  return feedsInRange === 0 && altitudeM >= COVERAGE_SHOW_MIN_M;
}

/** A CSS `#rrggbb` colour as a renderer colour. */
function colorOf(css) {
  return Object.freeze([
    parseInt(css.slice(1, 3), 16) / 255,
    parseInt(css.slice(3, 5), 16) / 255,
    parseInt(css.slice(5, 7), 16) / 255,
    0.95,
  ]);
}

/**
 * The markers of one layer instance, hidden until shown.
 * @param {object} options
 * @param {object} options.viewer - The viewer the layer draws on.
 * @param {string} options.id - The draw set's id, unique per layer instance.
 * @param {string} options.layerId - The layer's id, which marker ids carry.
 * @param {number} options.drawOrder - The set's place in the sprite order.
 * @param {string} options.color - The markers' colour, `#rrggbb`.
 * @param {(reason: string) => void} options.requestRender
 * @param {() => Function|null} [options.navigation] - The shell's
 *   `runNavigation`, when it gave one: a flight runs as an explicit camera
 *   action, as the other camera controls do.
 */
export function createCoverageMarkers({
  viewer,
  id,
  layerId,
  drawOrder,
  color,
  requestRender,
  navigation = () => null,
}) {
  const set = drawOf(viewer).points({ id, show: false, drawOrder });
  const rgba = colorOf(color);
  /** Feeds by marker id. */
  const feeds = new Map();
  /** The list last placed, so an unchanged list is not drawn again. */
  let placed = null;
  set.set([]);

  /**
   * Mark these feeds, one marker each; a feed without a centre has none.
   * @param {ReadonlyArray<{id: string, center?: {lat: number, lon: number}, loadRadiusKm?: number}>} list
   */
  function place(list) {
    if (list === placed) return;
    placed = list;
    feeds.clear();
    const items = [];
    for (const feed of list) {
      const lat = feed?.center?.lat;
      const lon = feed?.center?.lon;
      if (
        typeof feed?.id !== 'string' ||
        !Number.isFinite(lat) ||
        !Number.isFinite(lon)
      )
        continue;
      const markerId = coverageMarkerId(layerId, feed.id);
      feeds.set(markerId, feed);
      items.push({
        id: markerId,
        pos: fromDegrees(lon, lat, COVERAGE_HEIGHT_M),
        pixelSize: COVERAGE_PIXEL_SIZE,
        color: rgba,
        outlineColor: COVERAGE_OUTLINE_COLOR,
        outlineWidth: COVERAGE_OUTLINE_WIDTH,
      });
    }
    set.set(items);
    if (set.show) requestRender('coverage-markers');
  }

  /**
   * Show the markers or hide them.
   * @param {boolean} shown
   */
  function show(shown) {
    if (set.show === shown) return;
    set.show = shown;
    requestRender('coverage-markers');
  }

  /**
   * The feed a marker id names, or null.
   * @param {unknown} markerId
   */
  function feedOf(markerId) {
    return feeds.get(markerId) ?? null;
  }

  /** Straight down over a feed, low enough for it to load. */
  function flyInto(feed) {
    const fly = () =>
      cameraOf(viewer).flyTo(
        {
          lon: feed.center.lon,
          lat: feed.center.lat,
          height: coverageFlyHeightM(feed.loadRadiusKm),
        },
        { orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 } },
      );
    const runNavigation = navigation();
    if (typeof runNavigation === 'function') runNavigation(fly);
    else fly();
  }

  /**
   * A click's hit: on a shown marker it flies into the marker's feed.
   * @param {{set?: string, id?: unknown}|null|undefined} hit
   * @returns {boolean} Whether the hit was a marker's.
   */
  function click(hit) {
    if (!set.show || !hit || hit.set !== set.id) return false;
    const feed = feedOf(hit.id);
    if (!feed) return false;
    flyInto(feed);
    return true;
  }

  /** Let the markers go. */
  function dispose() {
    set.dispose();
    feeds.clear();
    placed = null;
  }

  return {
    get id() {
      return set.id;
    },
    get shown() {
      return set.show;
    },
    place,
    show,
    feedOf,
    click,
    dispose,
  };
}
