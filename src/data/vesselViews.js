/**
 * @module data/vesselViews
 * @description Which block of the vessel view sheet (`viewSheet.js`) a
 * vessel's icon draws from. Each hull shape (`vesselShape`, vesselTypes.js)
 * is rendered there from a sphere of camera angles, from straight above
 * down to the horizon; a renderer with the `viewSheets` capability lays the icon
 * flat on the water along its course and draws the view that matches where
 * the eye is, so a ship seen at an oblique angle looks solid instead of
 * like a flat hull. An aid to navigation keeps its upright buoy.
 */
import manifest from './vesselViews.json' with { type: 'json' };
import { vesselSprite } from './vesselSprites.js';
import { VESSEL_KINDS } from './vesselTypes.js';

const SHEET = Object.freeze({
  image: `/sprites/${manifest.image}`,
  halfImage: `/sprites/${manifest.halfImage}`,
  cellPx: manifest.cellPx,
  columns: manifest.columns,
  rows: manifest.rows,
  ringStepDeg: manifest.ringStepDeg,
  rings: Object.freeze([...manifest.rings]),
});

/**
 * The vessel hull shapes' view sheet (`public/sprites/vessel-views.webp`,
 * manifest `vesselViews.json`): from straight above down to the horizon, a
 * ship never being seen from below. Each hull shape's first cell: the ten
 * hull kinds, then the shapes drawn within a kind.
 */
export const VESSEL_VIEWS = Object.freeze({
  id: 'vessel-views',
  sheet: SHEET,
  frames: SHEET.rings.reduce((sum, n) => sum + n, 0),
  subjects: Object.freeze(
    Object.fromEntries(
      Object.entries(manifest.subjects).map(([name, s]) => [name, s.first]),
    ),
  ),
});

/** Fraction of each view cell spanned by a subject's bounding sphere. */
export const VESSEL_VIEW_FILL = manifest.fill;

/**
 * The sheet's 0.9 cell px dark edge makes a sprite read 1.8 cell px longer
 * than its hull; the world quad shrinks by that much so the drawn hull is as
 * long as the 3D model across the handoff.
 */
const CELL_SUBJECT_PX = manifest.cellPx * VESSEL_VIEW_FILL;
const VESSEL_VIEW_EDGE_SHRINK = (CELL_SUBJECT_PX - 1.8) / CELL_SUBJECT_PX;

/** The sheet subject a hull shape and kind draw (as `vesselViewRef`). */
function subjectOf(shape, kind = shape) {
  const held = (name) => Number.isInteger(VESSEL_VIEWS.subjects[name]);
  const flat = VESSEL_KINDS.includes(kind) ? kind : 'other';
  return { subject: held(shape) ? shape : held(flat) ? flat : 'other', flat };
}

/**
 * World quad diameter (metres) at which a vessel's view sprite draws its
 * hull `lengthM` long, as its 3D model is: the subject's bounding sphere
 * over the sheet's fill, scaled by the vessel's length over the baked
 * model's. 0 without a length.
 * @param {string} shape One of `VESSEL_SHAPES` (`vesselShape`).
 * @param {string} kind One of `VESSEL_KINDS` (`vesselKind`).
 * @param {number} lengthM The vessel's (or its model's) length.
 * @returns {number}
 */
export function vesselViewQuadDiameterM(shape, kind, lengthM) {
  const meta = manifest.subjects[subjectOf(shape, kind).subject];
  if (!(lengthM > 0) || !(meta?.radiusM > 0) || !(meta.lengthM > 0)) return 0;
  return (
    ((2 * meta.radiusM * (lengthM / meta.lengthM)) / VESSEL_VIEW_FILL) *
    VESSEL_VIEW_EDGE_SHRINK
  );
}

/** One frozen image ref per shape and kind, so equal refs are the same. */
const refs = new Map();

/**
 * The view image of a vessel: `{views, first, fallback}`, the sheet's id,
 * the first cell of its hull shape's block and its kind's flat hull sprite
 * (drawn while the sheet loads, or if it fails). A shape the sheet does not
 * hold draws its kind's block, and a kind it does not hold `other`'s.
 * @param {string} shape One of `VESSEL_SHAPES` (`vesselShape`).
 * @param {string} [kind] One of `VESSEL_KINDS` (`vesselKind`); the shape
 *   itself by default.
 * @returns {{views: string, first: number, fallback: string}}
 */
export function vesselViewRef(shape, kind = shape) {
  const { subject, flat } = subjectOf(shape, kind);
  const key = `${subject}|${flat}`;
  let ref = refs.get(key);
  if (!ref) {
    ref = Object.freeze({
      views: VESSEL_VIEWS.id,
      first: VESSEL_VIEWS.subjects[subject],
      fallback: vesselSprite(flat),
    });
    refs.set(key, ref);
  }
  return ref;
}

/** Draw ports the sheet is registered on. */
const registered = new WeakSet();

/**
 * Register the vessel view sheet on a draw port, once per port, when its
 * renderer draws view sheets, its image URL resolved as the layer resolves
 * its other assets (the fleet models'). Safe to call any number of times.
 * @param {{views?: Function}|null} drawPort
 * @param {ReadonlySet<string>|null} [capabilities] The renderer's.
 * @param {(url: string) => string} [resolveAsset] The layer's asset URL
 *   resolver.
 * @returns {boolean} Whether icons on this port can draw views.
 */
export function registerVesselViews(
  drawPort,
  capabilities,
  resolveAsset = (url) => url,
) {
  if (!drawPort || typeof drawPort.views !== 'function') return false;
  if (!capabilities?.has?.('viewSheets')) return false;
  if (!registered.has(drawPort)) {
    const sheet = VESSEL_VIEWS.sheet;
    drawPort.views(VESSEL_VIEWS.id, {
      ...sheet,
      image: resolveAsset(sheet.image),
      halfImage: resolveAsset(sheet.halfImage),
    });
    registered.add(drawPort);
  }
  return true;
}
