/**
 * @module data/aircraftViews
 * @description Maps an icon kind and its frame to its block of AIRCRAFT_VIEWS
 * and registers the sheet on a draw port. Course-rotated icons of rendered
 * kinds take a view. Other icons keep the flat glyph. A subject with frames
 * (the helicopter's rotor, `spriteFrames.js`) holds one block per frame, one
 * after another from its first cell.
 * AIRCRAFT_VIEWS is built from `aircraftViews.json`, the manifest that ships
 * with the sheet (`public/sprites/README.md`).
 */
import { aircraftIcon, FLEET_ICON_PX } from './aircraftIcons.js';
import { spriteFrameCount, spriteStillFrame } from './spriteFrames.js';
import manifest from './aircraftViews.json' with { type: 'json' };

// The bake's SUBJECTS order.
const SUBJECTS = Object.keys(manifest.subjects);
const SHEET = Object.freeze({
  image: `/sprites/${manifest.image}`,
  halfImage: `/sprites/${manifest.halfImage}`,
  cellPx: manifest.cellPx,
  columns: manifest.columns,
  rows: manifest.rows,
  ringStepDeg: manifest.ringStepDeg,
  rings: Object.freeze([...manifest.rings]),
});
const FRAMES = SHEET.rings.reduce((sum, n) => sum + n, 0);
export const AIRCRAFT_VIEWS = Object.freeze({
  id: 'aircraft-views',
  sheet: SHEET,
  frames: FRAMES,
  subjects: Object.freeze(
    Object.fromEntries(
      SUBJECTS.map((name) => [name, manifest.subjects[name].first]),
    ),
  ),
});

/**
 * The helicopter's manifest entry, with its rotor `frames`
 * (`spriteFrame(HELICOPTER_VIEW, id, nowMs, moving)` picks one).
 */
export const HELICOPTER_VIEW = manifest.subjects.helicopter;

/** One frozen image ref per block, so equal refs are the same object. */
const refs = new Map();

/**
 * The ref of the block at `first`, with the flat glyph of `kind` (and its
 * `frame`) as its fallback: what the renderer draws until the sheet
 * has loaded, and for good if it cannot load.
 */
function refAt(first, kind, frame) {
  let ref = refs.get(first);
  if (!ref) {
    ref = Object.freeze({
      views: AIRCRAFT_VIEWS.id,
      first,
      fallback: aircraftIcon(kind, FLEET_ICON_PX, frame),
    });
    refs.set(first, ref);
  }
  return ref;
}

/**
 * The view image of an icon kind: `{views, first, fallback}`, the sheet's
 * id, the first cell of the kind's block (of its `frame`'s block, for a
 * subject with frames) and its flat glyph, or null for a kind with no views.
 * @param {string} kind An icon kind (`rendering._iconKind`).
 * @param {number} [frame] A subject with frames' frame, 0 to its count - 1
 *   (`spriteFrame`; its still frame otherwise).
 * @returns {{views: string, first: number, fallback: string}|null}
 */
export function aircraftViewRef(kind, frame) {
  const name = DEFAULT_JET_KINDS.has(kind) ? 'airliner' : kind;
  if (!Object.hasOwn(manifest.subjects, name)) return null;
  const subject = manifest.subjects[name];
  const count = spriteFrameCount(subject);
  if (count === 1) return refAt(subject.first, name);
  const f =
    Number.isInteger(frame) && frame >= 0 && frame < count
      ? frame
      : spriteStillFrame(subject);
  return refAt(subject.first + f * FRAMES, name, f);
}

/** Classes with no glyph of their own, drawn as the default jet. */
const DEFAULT_JET_KINDS = new Set(['unknown', 'balloon', 'regionaljet']);

/** Fraction of each view cell diameter spanned by the baked subject's bounding sphere. */
export const AIRCRAFT_VIEW_FILL = manifest.fill;

/**
 * Dark-outline compensation: the sheet draws a 0.9 cell px
 * dark edge around each rendered silhouette (1.8 cell px across its diameter),
 * making the sprite read ~3% wider than the bare mesh. Shrinking the world quad
 * by `(cellSubjectPx - 1.8) / cellSubjectPx` keeps the visible silhouette
 * length locked to the 3D model's length across the handoff.
 */
const CELL_SUBJECT_PX = manifest.cellPx * AIRCRAFT_VIEW_FILL;
export const AIRCRAFT_VIEW_EDGE_SHRINK =
  (CELL_SUBJECT_PX - 1.8) / CELL_SUBJECT_PX;

/**
 * Fraction of the 96-unit `vehicle` glyph cell filled by the van body's length:
 * in `aircraftIcons.js` the body spans y −39..40 (79 units) scaled by
 * `GLYPH_HALF_EXTENT / BODY_HALF_EXTENT.vehicle` (44 / 40.7) inside 96 units.
 */
export const VEHICLE_SPRITE_FILL = (79 * (44 / 40.7)) / 96;

/** Fallback world length (m) for airport vehicles before the fleet model set loads. */
const VEHICLE_TRUE_SIZE_FALLBACK_M = 5;

/**
 * World quad diameter (metres) that makes an aircraft's view sprite match its
 * 3D fleet model's real fuselage length 1:1 at perspective size.
 *
 * The view sheet frames each baked class by its farthest mesh vertex
 * (`manifest.subjects[key].radiusM`, NOT the bounding-box half-diagonal
 * `modelSpec.nativeRadiusM`, which is 1.10–1.40× larger). Scaling the baked
 * quad by `modelSpec.length / subject.lengthM` matches the exact airframe
 * length even for proxy airframes (e.g. a 54.9 m B763 drawn with the 62.8 m
 * B789 widebody sprite). Returns `0` for symbolic-only kinds (`station`, `tr3b`).
 * An airport vehicle drawn as its flat van glyph is sized by the glyph's body
 * (`VEHICLE_SPRITE_FILL`); drawn from the sheet (`view`), by the car's block.
 * @param {string|null|undefined} kind Icon kind (`rendering._iconKind`).
 * @param {{url?: string|null, length?: number, nativeRadiusM?: number, scale?: number}|null|undefined} [modelSpec]
 * @param {{view?: boolean}} [options] Whether the icon draws its view.
 * @returns {number}
 */
export function aircraftViewQuadDiameterM(
  kind,
  modelSpec,
  { view = false } = {},
) {
  if (!kind || kind === 'station' || kind === 'tr3b' || kind === 'tr3bHot')
    return 0;
  if (kind === 'vehicle' && !(view && manifest.subjects.vehicle)) {
    const lengthM =
      modelSpec?.url && modelSpec.length > 0
        ? modelSpec.length
        : VEHICLE_TRUE_SIZE_FALLBACK_M;
    return lengthM / VEHICLE_SPRITE_FILL;
  }
  const key = DEFAULT_JET_KINDS.has(kind) ? 'airliner' : kind;
  const subject = manifest.subjects[key];
  const radiusM = subject?.radiusM;
  if (!(radiusM > 0)) {
    return modelSpec?.url && modelSpec.length > 0 ? modelSpec.length : 0;
  }
  const lengthRatio =
    modelSpec?.url && modelSpec.length > 0 && subject.lengthM > 0
      ? modelSpec.length / subject.lengthM
      : 1;
  return (
    ((2 * radiusM * lengthRatio) / AIRCRAFT_VIEW_FILL) *
    AIRCRAFT_VIEW_EDGE_SHRINK
  );
}

// Each view block frames a baked model. Its transparent margin and the
// proportions of a proxy (e.g. a widebody) belong to that model's geometry.
const framedModels = SUBJECTS.map((key) => {
  const { model, radiusM } = manifest.subjects[key];
  return {
    name: model
      .split('/')
      .pop()
      .replace(/\.glb$/, ''),
    quadM: (2 * radiusM) / AIRCRAFT_VIEW_FILL,
  };
});

// The framed model of each block of the sheet: a subject with frames (a
// helicopter's rotor) has a block per frame, one after another, every one of
// them its own model's.
const blockModels = [];
SUBJECTS.forEach((key, index) => {
  const subject = manifest.subjects[key];
  const block = subject.first / FRAMES;
  for (let frame = 0; frame < spriteFrameCount(subject); frame++)
    blockModels[block + frame] = framedModels[index];
});

/** The baked model and world diameter of a view sprite before instance scaling. */
export function aircraftViewFrame(image) {
  return image?.views === AIRCRAFT_VIEWS.id
    ? blockModels[image.first / FRAMES]
    : undefined;
}

/** Draw ports the sheet is registered on. */
const registered = new WeakSet();

/**
 * Register the aircraft view sheet on a draw port, once per port, when its
 * renderer draws view sheets, its image URL resolved as the layer resolves
 * its other assets (the fleet models'). Safe to call any number of times.
 * @param {{views?: Function}|null} drawPort
 * @param {ReadonlySet<string>|null} [capabilities] The renderer's.
 * @param {(url: string) => string} [resolveAsset] The layer's asset URL
 *   resolver.
 * @returns {boolean} Whether icons on this port can draw views.
 */
export function registerAircraftViews(
  drawPort,
  capabilities,
  resolveAsset = (url) => url,
) {
  if (!drawPort || typeof drawPort.views !== 'function') return false;
  if (!capabilities?.has?.('viewSheets')) return false;
  if (!registered.has(drawPort)) {
    const sheet = AIRCRAFT_VIEWS.sheet;
    drawPort.views(AIRCRAFT_VIEWS.id, {
      ...sheet,
      image: resolveAsset(sheet.image),
      halfImage: resolveAsset(sheet.halfImage),
    });
    registered.add(drawPort);
  }
  return true;
}
