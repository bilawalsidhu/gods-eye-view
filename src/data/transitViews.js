/**
 * @module data/transitViews
 * @description Which block of the transit view sheet (`viewSheet.js`) a
 * transit or rail vehicle's icon draws from. Each transit model the fleet
 * table names (`resolveTransit`, fleetModels.js) is rendered there from a
 * sphere of camera angles, from straight above down to the horizon; a
 * renderer with the `viewSheets` capability lays the icon flat on the ground
 * along its course and draws the view that matches where the eye is, so a
 * bus seen at an oblique angle looks solid instead of flat. A train that
 * runs as a set of several cars is drawn as one of its cars
 * (`CAR_VIEW_MODELS`): one car reads at icon size where the whole set would
 * be a hairline, and only its 3D model shows the whole train.
 */
import manifest from './transitViews.json' with { type: 'json' };
import {
  MODEL_DISSOLVE_MS,
  MODEL_DISSOLVE_SHAPE_CHANGE_MS,
} from './iconTrueSize.js';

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
 * The models whose view is one car of the set the model draws whole: a
 * metro, monorail, commuter or regional unit is one of its cars, an
 * intercity train its locomotive and a high-speed set its leading end car.
 * Every other model's view is the whole model (a tram or light-rail vehicle
 * is one vehicle).
 */
export const CAR_VIEW_MODELS = Object.freeze(
  new Set([
    'metro',
    'monorail',
    'commuter_emu',
    'regional_dmu',
    'intercity',
    'high_speed',
  ]),
);

/** Fraction of each view cell spanned by a subject's bounding sphere. */
const TRANSIT_VIEW_FILL = manifest.fill;

/**
 * The sheet's 0.9 cell px dark edge makes a sprite read 1.8 cell px longer
 * than its vehicle; the world quad shrinks by that much so the drawn vehicle
 * is as long as the 3D model across the handoff.
 */
const CELL_SUBJECT_PX = manifest.cellPx * TRANSIT_VIEW_FILL;
const TRANSIT_VIEW_EDGE_SHRINK = (CELL_SUBJECT_PX - 1.8) / CELL_SUBJECT_PX;

/**
 * World quad diameter (metres) at which the view of fleet model `model`
 * draws its vehicle at true size: the subject's bounding sphere over the
 * sheet's fill. A view of the whole model is scaled by the length the model
 * is drawn at (`lengthM`) over the baked model's, so the grown sprite is as
 * long as the 3D model at the handoff; a car's view (`CAR_VIEW_MODELS`) is
 * one car long whatever the set's length. 0 for a model the sheet lacks.
 * @param {string|null|undefined} model Fleet model name (`resolveTransit`).
 * @param {number} [lengthM] The length the model is drawn at.
 * @returns {number}
 */
export function transitViewQuadDiameterM(model, lengthM) {
  const meta = Object.hasOwn(manifest.subjects, model ?? '')
    ? manifest.subjects[model]
    : null;
  if (!(meta?.radiusM > 0)) return 0;
  const scale =
    !CAR_VIEW_MODELS.has(model) && lengthM > 0 && meta.lengthM > 0
      ? lengthM / meta.lengthM
      : 1;
  return (
    ((2 * meta.radiusM * scale) / TRANSIT_VIEW_FILL) * TRANSIT_VIEW_EDGE_SHRINK
  );
}

/**
 * How a transit or rail vehicle's 3D model takes over from its icon, set on
 * its model item (`spec` resolved). An icon grown to true size as the view
 * of the whole model hands over as an aircraft's does: the model matched to
 * the sprite's drawn size across the smooth-max band. A car's view (a train
 * drawn whole only as its model) or an icon at a fixed size changes shape,
 * so the model waits until it is about 4 px wide (`min(length, 6 * beam)`,
 * not a hairline), is drawn strictly 1.0x and dissolves longer.
 * @param {object} item The model item.
 * @param {number} iconTrueSizeM The icon's `trueSizeM` (0 when it has none).
 * @param {number} symPx The icon's size, CSS px.
 */
export function setTransitModelHandoff(item, iconTrueSizeM, symPx) {
  item.symPx = symPx;
  if (iconTrueSizeM > 0 && !CAR_VIEW_MODELS.has(item.spec?.model)) {
    item.trueSizeM = iconTrueSizeM;
    item.addPx = undefined;
    item.keepPx = undefined;
    item.prewarmPx = undefined;
    item.matchSpriteScale = true;
    item.dissolveMs = MODEL_DISSOLVE_MS;
    return;
  }
  const lengthM = item.spec?.length > 0 ? item.spec.length : 0;
  const beamM = item.spec?.beam > 0 ? item.spec.beam : 0;
  item.trueSizeM =
    lengthM > 0 ? (beamM > 0 ? Math.min(lengthM, 6 * beamM) : lengthM) : 0;
  item.addPx = 24;
  item.keepPx = 19;
  item.prewarmPx = 14;
  item.matchSpriteScale = false;
  item.dissolveMs = MODEL_DISSOLVE_SHAPE_CHANGE_MS;
}

/** One frozen image ref per model and fallback, so equal refs are the same. */
const refs = new Map();

/**
 * The view image of a vehicle drawn as fleet model `model` at icon size:
 * `{views, first, fallback}`, the sheet's id, the first cell of the model's
 * block and the flat icon to draw while the sheet loads, if it fails, or once
 * far-zoom distance scaling cross-fades the view down to a corridor pip.
 * Null for a model the sheet lacks: the vehicle keeps its flat icon.
 * @param {string|null|undefined} model Fleet model name (`resolveTransit`).
 * @param {string} fallback The vehicle's flat icon or corridor pip.
 * @param {{upright?: boolean}} [options] `upright: true` keeps the fallback
 *   unrotated on screen (used for rotationally symmetric corridor pips).
 * @returns {{views: string, first: number, fallback: string, upright?: boolean}|null}
 */
export function transitViewRef(model, fallback, { upright = false } = {}) {
  if (!model || !Object.hasOwn(TRANSIT_VIEWS.subjects, model)) return null;
  const first = TRANSIT_VIEWS.subjects[model];
  if (!Number.isInteger(first)) return null;
  const key = `${model}|${upright ? 1 : 0}|${fallback}`;
  let ref = refs.get(key);
  if (!ref) {
    ref = Object.freeze(
      upright
        ? { views: TRANSIT_VIEWS.id, first, fallback, upright: true }
        : { views: TRANSIT_VIEWS.id, first, fallback },
    );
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
