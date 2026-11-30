/**
 * @module data/transitViews
 * @description Which block of the transit view sheet (`viewSheet.js`) a
 * transit or rail vehicle's icon draws from. Each transit model the fleet
 * table names (`resolveTransit`, fleetModels.js) is rendered there from a
 * sphere of camera angles, from straight above down to the horizon; a
 * renderer with the `viewSheets` capability lays the icon flat on the ground
 * along its course and draws the view that matches where the eye is, so a
 * bus seen at an oblique angle looks solid instead of flat. Only vehicles
 * that read at icon size draw views (`ICON_VIEW_MODELS`); trams, metros and
 * trains, a hairline at that size, keep their flat icon until their model
 * takes over. The sheet holds them too (a long train as one view of its
 * whole set), for drawing them larger.
 */
import manifest from './transitViews.json' with { type: 'json' };

const SHEET = Object.freeze({
  image: `/sprites/${manifest.image}`,
  cellPx: manifest.cellPx,
  columns: manifest.columns,
  rows: manifest.rows,
  ringStepDeg: manifest.ringStepDeg,
  rings: Object.freeze([...manifest.rings]),
});

/**
 * The transit models' view sheet (`public/sprites/transit-views.webp`,
 * manifest `transitViews.json`): from straight above down to the horizon,
 * a vehicle on the ground never being seen from below. Each subject is the
 * model of that name in the fleet set, and its first cell.
 */
export const TRANSIT_VIEWS = Object.freeze({
  id: 'transit-views',
  sheet: SHEET,
  frames: SHEET.rings.reduce((sum, n) => sum + n, 0),
  subjects: Object.freeze(
    Object.fromEntries(
      Object.entries(manifest.subjects).map(([name, s]) => [name, s.first]),
    ),
  ),
});

/**
 * The models whose view draws at icon size: road vehicles, ferries and
 * gondolas. A vehicle on rails is many times longer than wide, so at an
 * icon's 20 px its view would be under a pixel wide.
 */
export const ICON_VIEW_MODELS = Object.freeze(
  new Set([
    'city_bus',
    'articulated_bus',
    'double_decker',
    'trolleybus',
    'coach',
    'van',
    'car',
    'fast_ferry',
    'gondola',
  ]),
);

/** One frozen image ref per model and fallback, so equal refs are the same. */
const refs = new Map();

/**
 * The view image of a vehicle drawn as fleet model `model` at icon size:
 * `{views, first, fallback}`, the sheet's id, the first cell of the model's
 * block and the flat icon to draw while the sheet loads, or if it fails.
 * Null for a model not drawn as a view at icon size (`ICON_VIEW_MODELS`):
 * the vehicle keeps its flat icon.
 * @param {string|null|undefined} model Fleet model name (`resolveTransit`).
 * @param {string} fallback The vehicle's flat icon, pointed along its course.
 * @returns {{views: string, first: number, fallback: string}|null}
 */
export function transitViewRef(model, fallback) {
  if (!ICON_VIEW_MODELS.has(model)) return null;
  const first = TRANSIT_VIEWS.subjects[model];
  if (!Number.isInteger(first)) return null;
  const key = `${model}|${fallback}`;
  let ref = refs.get(key);
  if (!ref) {
    ref = Object.freeze({ views: TRANSIT_VIEWS.id, first, fallback });
    refs.set(key, ref);
  }
  return ref;
}

/** Draw ports the sheet is registered on. */
const registered = new WeakSet();

/**
 * Register the transit view sheet on a draw port, once per port, when its
 * renderer draws view sheets, its image URL resolved as the layer resolves
 * its other assets (the fleet models'). Safe to call any number of times.
 * @param {{views?: Function}|null} drawPort
 * @param {ReadonlySet<string>|null} [capabilities] The renderer's.
 * @param {(url: string) => string} [resolveAsset] The layer's asset URL
 *   resolver.
 * @returns {boolean} Whether icons on this port can draw views.
 */
export function registerTransitViews(
  drawPort,
  capabilities,
  resolveAsset = (url) => url,
) {
  if (!drawPort || typeof drawPort.views !== 'function') return false;
  if (!capabilities?.has?.('viewSheets')) return false;
  if (!registered.has(drawPort)) {
    drawPort.views(TRANSIT_VIEWS.id, {
      ...SHEET,
      image: resolveAsset(SHEET.image),
    });
    registered.add(drawPort);
  }
  return true;
}
