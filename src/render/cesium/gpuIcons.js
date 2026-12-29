/**
 * @module render/cesium/gpuIcons
 * @description The Cesium draw port's GPU icon sets: an icon set whose items
 * move (`motionSegments`), glide their course (`courseGlide`), recede
 * toward the limb (`recede`, the set's), pick through a larger proxy,
 * switch images by drawn size, or that takes columns (`columns`), draws as
 * one instanced primitive (`IconSetPrimitive`) over an icon set's typed
 * columns (`iconSet.js`) instead of a billboard collection. Each item is one
 * row; the GPU moves it along its segment on the set's motion clock, so a
 * row is written only when its item changes.
 *
 * What these sets draw as billboards do not: an icon set becomes one when
 * an item first needs it (or it first takes columns), and stays one. They
 * draw what billboards draw, clustering included (the draw port clusters
 * the rows where their segments put them in the frame drawn); on WebGL 1
 * they refuse what each row reads from its extras texture
 * there is none of: clamped heights, `fadeByDistance`, `displayRange`, pixel
 * offsets, anchors other than the centre, and axis and screen rotations.
 *
 * A clamped row (`clampGround`, `relativeGround`) stands on the ground
 * taken between the heights under its segment's two ends, sampled after a
 * frame draws, `GROUND_SAMPLES_PER_FRAME` ends a frame across the port's
 * sets: the loaded terrain first, then, but for `clampTo: 'terrain'`, the
 * drawn surface (`SURFACE_SAMPLES_PER_FRAME`, where the scene samples it).
 * An end with no height yet stands on the ellipsoid. Every end is sampled
 * again once the globe's tiles finish loading, and, clamped to more than
 * terrain, every `GROUND_REFRESH_MS`. Their
 * images (URLs, SVG, blobs, keyed canvases and atlas slots of those)
 * are rasterised square into the icon atlas every GPU icon set shares, and
 * refused when it has no room left for them: an SVG at its own size (its
 * root's larger `width`/`height`, as a billboard rasterises it), any other
 * image at the item's larger side.
 *
 * A view (`{views, first}`, `viewSheets`) is not in that atlas: its sheet is
 * a texture of its own, and its row draws the frame that shows its subject
 * from the eye (`data/viewSheet.js`), lying flat on the ground along its
 * course. Until the sheet is registered and loaded, and if it cannot load,
 * the row draws the view's `fallback` image along its course (upright with
 * `upright`; nothing without one). A set draws views from at most two
 * sheets (`MAX_SET_SHEETS`), each in its own texture, in colour where it
 * says `colour`; a view of a third is refused.
 *
 * Choices the contract leaves open, taken conservatively:
 * - `horizonCull` judges each row no lower than `ICON_CULL_HEIGHT_M` above
 *   the ellipsoid, as the layers drawing their own icon sets do for sea
 *   level and grounded contacts below it (`ICON_CULL_LIFT`).
 * - A row's course is its motion's (`hold.courseDeg`, `lerp.course0Deg`,
 *   the arc's track), else the item's `course`.
 * - Rows draw in the order they were added; removing one moves the last
 *   into its place.
 * - `Columns.dirty` runs include their `end`, and are trusted only when the
 *   ids are those of the last columns, row for row.
 * - A `lerp` whose `t1` is not after `t0` steps from `from` to `to` 1 ms
 *   after `t0`.
 */
import * as Cesium from 'cesium';
import {
  createIconSet,
  ICON_CULL_LIFT,
  ICON_GROUND_CLAMP,
  ICON_GROUND_NONE,
  ICON_GROUND_PLANE,
  ICON_GROUND_RELATIVE,
  ICON_RECEDES,
  ICON_ROTATES,
  ICON_TINT_TO_MODEL,
  ICON_UPRIGHT_FALLBACK,
  ICON_VIEWS,
  ICON_VIEWS_SECOND,
} from '../../data/iconSet.js';
import { wallClockSeconds } from '../../data/iconTrueSize.js';
import {
  writeArcSegment,
  writeCourseGlide,
  writeHoldSegment,
  writeLerpSegment,
} from '../../data/iconSegment.js';
import { contextIconSlots, IconSetPrimitive } from './iconSetPrimitive.js';
import { iconAtlas, MAX_ICON_SLOTS } from '../../data/iconAtlas.js';
import {
  glideOffset,
  LERP_STEP_MS,
  motionEndsAt,
} from '../motion/iconMotion.js';
import { blobUrl, toCartesianInto } from './common.js';
import { isViewRef } from '../../data/viewSheet.js';
import { shadowAmount } from './earthShadow.js';
import { heightsFor } from './heights.js';
import { hypot3 } from '../../geo/vector.js';

/** The capabilities GPU icon sets bring. */
const GPU_ICON_CAPABILITIES = Object.freeze([
  'columns',
  'motionSegments',
  'courseGlide',
  'iconMoves',
]);

/**
 * GPU icon sets also offer `viewSheets` and `iconTrueSize` except on WebGL 1,
 * where a set drawing views or true-size sprites could not read its rows'
 * display range, fade and offset.
 * @param {object} [scene] A Cesium scene; none (a test's) is taken as WebGL 2.
 */

/**
 * A draw-set item's pick id: `{set, id, meta}` with `meta` as the item now
 * is. A class, so `meta` is one shared getter, not one made per row.
 */
class ItemPickId {
  constructor(set, id, record) {
    this.set = set;
    this.id = id;
    this._record = record;
  }

  get meta() {
    return this._record.items.get(this.id)?.meta;
  }
}

export function gpuIconCapabilities(scene) {
  return scene?.context?.webgl2 === false
    ? [...GPU_ICON_CAPABILITIES]
    : [...GPU_ICON_CAPABILITIES, 'viewSheets', 'iconTrueSize'];
}

/** View sheets one GPU icon set draws from. */
export const MAX_SET_SHEETS = 2;

/** Whether a subject's block of frames, from its first cell, is in `layout`. */
export const blockFits = (first, layout) =>
  first + layout.frames <= layout.columns * layout.rows;

const nonZero = (v) =>
  Boolean(v) && (v.x !== 0 || v.y !== 0 || (v.z ?? 0) !== 0);

/** Whether a curve is one (as the billboards read it). */
const isCurve = (curve) => Boolean(curve) && curve.far > curve.near;

/** Whether a `displayRange` shows anything: `[near, far)` is not empty. */
const displayable = (range) => !range || range[1] > range[0];

/** An anchor as the row's vertical origin: the edge on the position. */
const ANCHORS = { center: 0, bottom: 1, top: -1 };

const GROUND_MODES = {
  clampGround: ICON_GROUND_CLAMP,
  relativeGround: ICON_GROUND_RELATIVE,
};

/** Segment ends sampled for their ground after a frame, across the sets. */
const GROUND_SAMPLES_PER_FRAME = 256;
/** Of those, how many also sample the drawn surface (each draws a view). */
const SURFACE_SAMPLES_PER_FRAME = 8;
/** How often rows clamped to more than terrain are sampled again, ms. */
const GROUND_REFRESH_MS = 5000;

/**
 * An image's atlas key and own raster size (`resolveImage`), written here: a
 * URL itself, SVG as a data URL, a blob as its object URL, a generated canvas
 * by its key.
 */
const resolvedImage = { url: '', px: null };

/**
 * `image`'s atlas key and own raster size (px; null: none given) in
 * `resolvedImage`, read at once (the next call rewrites it); else null.
 */
function resolveImage(image) {
  if (typeof image === 'string') {
    resolvedImage.url = image;
    resolvedImage.px = svgRasterPx(image);
    return resolvedImage;
  }
  let url = null;
  let px = null;
  if (typeof image?.svg === 'string') {
    const svg = resolveSvg(image);
    url = svg.url;
    px = svg.px;
  } else if (image?.blob) url = blobUrl(image.blob);
  else if (image?.canvas && typeof image.key === 'string')
    url = `\u0000key\u0000${image.key}`;
  if (url === null) return null;
  resolvedImage.url = url;
  resolvedImage.px = px;
  return resolvedImage;
}

/** What a row's segment and course easing are written from: copies, a
 *  segment's points too when `deep` (a move's, written in place later). */
function motionOf(item, deep = false) {
  return {
    // How it was copied: a deep copy's points are its own, written in place.
    deep,
    pos: item.pos ? ownCopy(item.pos) : undefined,
    course: item.course,
    motion: item.motion
      ? deep
        ? ownSegmentCopy(item.motion)
        : ownCopy(item.motion)
      : undefined,
    courseGlide: item.courseGlide ? ownCopy(item.courseGlide) : undefined,
  };
}

/**
 * `{ ...value }` in an object of this module's own: an `OwnPoint` for a
 * point, else an `OwnCopy`. Written in place later, its numbers stay
 * unboxed whatever other code writes into objects shaped as the one copied.
 */
function ownCopy(value) {
  if (value !== null && typeof value === 'object' && onlyXyz(value))
    return new OwnPoint(value.x, value.y, value.z);
  return Object.assign(new OwnCopy(), value);
}

/** `segmentCopy(motion)` in objects of this module's own (`ownCopy`). */
function ownSegmentCopy(motion) {
  const out = new OwnSegment();
  for (const key in motion) {
    if (undefinedField(motion, key)) continue;
    const value = objectField(motion, key);
    if (value !== null) out[key] = ownCopy(value);
    else copyField(out, motion, key);
  }
  return out;
}

/**
 * `value`'s fields (a point, `{ x, y, z }` or `{ lon, lat, height }`, or a
 * course glide) in `own`, reused when it has the same fields, else in a new
 * object.
 */
function copyFlat(own, value) {
  // A point copied into a point: x, y and z by name. Copied by computed key,
  // across every layer's shapes, each number read is boxed into a new one.
  if (own && onlyXyz(own) && onlyXyz(value)) {
    own.x = value.x;
    own.y = value.y;
    own.z = value.z;
    return own;
  }
  // A place copied into a place: its numbers by name too.
  const fields = lonLatFields(value);
  if (own && fields !== 0 && lonLatFields(own) === fields) {
    own.lon = value.lon;
    own.lat = value.lat;
    if (fields === LON_LAT_HEIGHT) own.height = value.height;
    return own;
  }
  if (own) {
    let keys = 0;
    let same = true;
    for (const key in value) {
      if (!Object.hasOwn(own, key)) {
        same = false;
        break;
      }
      keys++;
    }
    if (same) {
      for (const key in own) keys--;
      if (keys === 0) {
        for (const key in value) own[key] = value[key];
        return own;
      }
    }
  }
  return ownCopy(value);
}

/** A point a row keeps of its own (`copyFlat`): x, y and z, nothing else. */
class OwnPoint {
  constructor(x, y, z) {
    this.x = x;
    this.y = y;
    this.z = z;
  }
}

/**
 * A segment a row keeps of its own (`takeMove`, `ownSegmentCopy`), its
 * fields copied in (`copyInto`): a class, so its fields are kept apart from
 * every other object's that starts empty.
 */
class OwnSegment {}

/** Any other copy of this module's own (`ownCopy`), fields as copied. */
class OwnCopy {}

/** `copyFlat` for a course glide: its numbers by name when it has just them. */
function copyGlide(own, value) {
  if (own && onlyGlide(own) && onlyGlide(value)) {
    own.fromCourseDeg = value.fromCourseDeg;
    own.t0 = value.t0;
    own.rateDps = value.rateDps;
    return own;
  }
  return copyFlat(own, value);
}

/** Whether `value`'s own enumerable fields are a glide's three, no others. */
function onlyGlide(value) {
  let n = 0;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    if (key !== 'fromCourseDeg' && key !== 't0' && key !== 'rateDps')
      return false;
    n++;
  }
  return n === 3;
}

/** `lonLatFields`: lon and lat, and those with height. */
const LON_LAT = 2;
const LON_LAT_HEIGHT = 3;

/**
 * Whether `value`'s own enumerable fields are lon and lat (`LON_LAT`), or
 * those and height (`LON_LAT_HEIGHT`), and no others; else 0.
 */
function lonLatFields(value) {
  let n = 0;
  let height = false;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    if (key === 'height') height = true;
    else if (key !== 'lon' && key !== 'lat') return 0;
    n++;
  }
  if (height) return n === 3 ? LON_LAT_HEIGHT : 0;
  return n === 2 ? LON_LAT : 0;
}

/** Whether `value`'s own enumerable fields are x, y and z, and no others. */
function onlyXyz(value) {
  let n = 0;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    if (key !== 'x' && key !== 'y' && key !== 'z') return false;
    n++;
  }
  return n === 3;
}

/**
 * Copy `from`'s fields into `to`, in place: a point's numbers into a point of
 * `to`'s own, kept in `points` by field (made once, kept while the field is
 * undefined), any other value as it is. Fields `to` has and `from` lacks
 * become undefined.
 */
function copyInto(to, from, points) {
  for (const key in to) if (!(key in from)) to[key] = undefined;
  for (const key in from) {
    // A segment's numbers copied by name, and judged where they are read
    // (handed to a call, a number is boxed): read by computed key, a number is
    // boxed into a new one (see copyFlat). An object there is copied below.
    switch (key) {
      case 't0': {
        const v = from.t0;
        if (v === null || typeof v !== 'object') {
          to.t0 = v;
          continue;
        }
        break;
      }
      case 't1': {
        const v = from.t1;
        if (v === null || typeof v !== 'object') {
          to.t1 = v;
          continue;
        }
        break;
      }
      case 'course0Deg': {
        const v = from.course0Deg;
        if (v === null || typeof v !== 'object') {
          to.course0Deg = v;
          continue;
        }
        break;
      }
      case 'courseSlopeDeg': {
        const v = from.courseSlopeDeg;
        if (v === null || typeof v !== 'object') {
          to.courseSlopeDeg = v;
          continue;
        }
        break;
      }
      case 'minDtS': {
        const v = from.minDtS;
        if (v === null || typeof v !== 'object') {
          to.minDtS = v;
          continue;
        }
        break;
      }
      case 'maxDtS': {
        const v = from.maxDtS;
        if (v === null || typeof v !== 'object') {
          to.maxDtS = v;
          continue;
        }
        break;
      }
      case 'speedMps': {
        const v = from.speedMps;
        if (v === null || typeof v !== 'object') {
          to.speedMps = v;
          continue;
        }
        break;
      }
      case 'trackDeg': {
        const v = from.trackDeg;
        if (v === null || typeof v !== 'object') {
          to.trackDeg = v;
          continue;
        }
        break;
      }
      case 'turnRateDps': {
        const v = from.turnRateDps;
        if (v === null || typeof v !== 'object') {
          to.turnRateDps = v;
          continue;
        }
        break;
      }
      case 'climbMps': {
        const v = from.climbMps;
        if (v === null || typeof v !== 'object') {
          to.climbMps = v;
          continue;
        }
        break;
      }
      case 'courseDeg': {
        const v = from.courseDeg;
        if (v === null || typeof v !== 'object') {
          to.courseDeg = v;
          continue;
        }
        break;
      }
    }
    const value = from[key];
    if (value !== null && typeof value === 'object') {
      const own = (points[key] = copyFlat(points[key], value));
      to[key] = own;
    } else to[key] = value;
  }
}

/** What a row's ground was last written from: its mode and segment ends. */
const createGroundKey = () => ({
  mode: 0,
  fx: 0,
  fy: 0,
  fz: 0,
  tx: 0,
  ty: 0,
  tz: 0,
});

/** Whether two numbers read the same (NaN as NaN). */
const sameNumber = (a, b) => a === b || (a !== a && b !== b);

/** Whether a ground key holds `mode` and these segment ends. */
function sameGroundKey(key, mode, from, to) {
  return (
    key.mode === mode &&
    sameNumber(key.fx, from.x) &&
    sameNumber(key.fy, from.y) &&
    sameNumber(key.fz, from.z) &&
    sameNumber(key.tx, to.x) &&
    sameNumber(key.ty, to.y) &&
    sameNumber(key.tz, to.z)
  );
}

/** Write `mode` and these segment ends into a ground key. */
function writeGroundKey(key, mode, from, to) {
  key.mode = mode;
  key.fx = from.x;
  key.fy = from.y;
  key.fz = from.z;
  key.tx = to.x;
  key.ty = to.y;
  key.tz = to.z;
}

/** A UTC day, in ms. */
const DAY_MS = 86_400_000;
/** A day, in seconds (Cesium's `TimeConstants.SECONDS_PER_DAY`). */
const SECONDS_PER_DAY = 86_400;
/** The furthest time from 1970 a Date holds, in ms. */
const MAX_DATE_MS = 8_640_000_000_000_000;

/**
 * A row's motion in objects of its own: `pos`, `course`, `motion` (one
 * segment per kind, reused) and `courseGlide`; as `moveIcons` last gave it,
 * or as the row's segment was last drawn from.
 */
function createMoved(id) {
  return {
    id,
    pos: undefined,
    course: undefined,
    motion: undefined,
    courseGlide: undefined,
    ownPos: null,
    ownGlide: null,
    segments: new Map(),
    // Each kind's points, by field (`copyInto`).
    points: new Map(),
    // Whether the row moves as this says: false once its item is handed over
    // again, the objects kept for its next move.
    active: false,
  };
}

/** Copy `move`'s motion fields into `moved`, allocating nothing once a row
 *  has had each kind of segment (and its position and glide their form). */
function takeMove(moved, move) {
  if (move.pos) moved.pos = moved.ownPos = copyFlat(moved.ownPos, move.pos);
  else moved.pos = undefined;
  moved.course = move.course;
  if (move.courseGlide)
    moved.courseGlide = moved.ownGlide = copyGlide(
      moved.ownGlide,
      move.courseGlide,
    );
  else moved.courseGlide = undefined;
  const motion = move.motion;
  if (!motion) {
    moved.motion = undefined;
    return;
  }
  let segment = moved.segments.get(motion.kind);
  let points = moved.points.get(motion.kind);
  if (!segment) {
    moved.segments.set(motion.kind, (segment = new OwnSegment()));
    moved.points.set(motion.kind, (points = {}));
  }
  copyInto(segment, motion, points);
  moved.motion = segment;
}

/** A segment with each of its points copied, its undefined fields left out. */
function segmentCopy(motion) {
  const out = {};
  for (const key in motion) {
    const value = motion[key];
    if (value === undefined) continue;
    out[key] =
      value !== null && typeof value === 'object' ? { ...value } : value;
  }
  return out;
}

// The fields points, segments and glides keep numbers in are read and
// written by name below: by computed key, a number is boxed into a new one
// each time it is read or written.

/** Whether `a` and `b` read the same at `key` (as `sameValue` judges). */
function sameField(a, b, key) {
  switch (key) {
    case 'x': {
      const p = a.x;
      const q = b.x;
      return p === q || (typeof p === 'object' && bothObjects(p, q));
    }
    case 'y': {
      const p = a.y;
      const q = b.y;
      return p === q || (typeof p === 'object' && bothObjects(p, q));
    }
    case 'z': {
      const p = a.z;
      const q = b.z;
      return p === q || (typeof p === 'object' && bothObjects(p, q));
    }
    case 'lon': {
      const p = a.lon;
      const q = b.lon;
      return p === q || (typeof p === 'object' && bothObjects(p, q));
    }
    case 'lat': {
      const p = a.lat;
      const q = b.lat;
      return p === q || (typeof p === 'object' && bothObjects(p, q));
    }
    case 'height': {
      const p = a.height;
      const q = b.height;
      return p === q || (typeof p === 'object' && bothObjects(p, q));
    }
    case 't0': {
      const p = a.t0;
      const q = b.t0;
      return p === q || (typeof p === 'object' && bothObjects(p, q));
    }
    case 't1': {
      const p = a.t1;
      const q = b.t1;
      return p === q || (typeof p === 'object' && bothObjects(p, q));
    }
    case 'course0Deg': {
      const p = a.course0Deg;
      const q = b.course0Deg;
      return p === q || (typeof p === 'object' && bothObjects(p, q));
    }
    case 'courseSlopeDeg': {
      const p = a.courseSlopeDeg;
      const q = b.courseSlopeDeg;
      return p === q || (typeof p === 'object' && bothObjects(p, q));
    }
    case 'minDtS': {
      const p = a.minDtS;
      const q = b.minDtS;
      return p === q || (typeof p === 'object' && bothObjects(p, q));
    }
    case 'maxDtS': {
      const p = a.maxDtS;
      const q = b.maxDtS;
      return p === q || (typeof p === 'object' && bothObjects(p, q));
    }
    case 'speedMps': {
      const p = a.speedMps;
      const q = b.speedMps;
      return p === q || (typeof p === 'object' && bothObjects(p, q));
    }
    case 'trackDeg': {
      const p = a.trackDeg;
      const q = b.trackDeg;
      return p === q || (typeof p === 'object' && bothObjects(p, q));
    }
    case 'turnRateDps': {
      const p = a.turnRateDps;
      const q = b.turnRateDps;
      return p === q || (typeof p === 'object' && bothObjects(p, q));
    }
    case 'climbMps': {
      const p = a.climbMps;
      const q = b.climbMps;
      return p === q || (typeof p === 'object' && bothObjects(p, q));
    }
    case 'courseDeg': {
      const p = a.courseDeg;
      const q = b.courseDeg;
      return p === q || (typeof p === 'object' && bothObjects(p, q));
    }
    case 'fromCourseDeg': {
      const p = a.fromCourseDeg;
      const q = b.fromCourseDeg;
      return p === q || (typeof p === 'object' && bothObjects(p, q));
    }
    case 'rateDps': {
      const p = a.rateDps;
      const q = b.rateDps;
      return p === q || (typeof p === 'object' && bothObjects(p, q));
    }
    default:
      return same(a[key], b[key]);
  }
}

/** `from`'s `key` written into `to`. */
function copyField(to, from, key) {
  switch (key) {
    case 'x':
      to.x = from.x;
      return;
    case 'y':
      to.y = from.y;
      return;
    case 'z':
      to.z = from.z;
      return;
    case 'lon':
      to.lon = from.lon;
      return;
    case 'lat':
      to.lat = from.lat;
      return;
    case 'height':
      to.height = from.height;
      return;
    case 't0':
      to.t0 = from.t0;
      return;
    case 't1':
      to.t1 = from.t1;
      return;
    case 'course0Deg':
      to.course0Deg = from.course0Deg;
      return;
    case 'courseSlopeDeg':
      to.courseSlopeDeg = from.courseSlopeDeg;
      return;
    case 'minDtS':
      to.minDtS = from.minDtS;
      return;
    case 'maxDtS':
      to.maxDtS = from.maxDtS;
      return;
    case 'speedMps':
      to.speedMps = from.speedMps;
      return;
    case 'trackDeg':
      to.trackDeg = from.trackDeg;
      return;
    case 'turnRateDps':
      to.turnRateDps = from.turnRateDps;
      return;
    case 'climbMps':
      to.climbMps = from.climbMps;
      return;
    case 'courseDeg':
      to.courseDeg = from.courseDeg;
      return;
    case 'fromCourseDeg':
      to.fromCourseDeg = from.fromCourseDeg;
      return;
    case 'rateDps':
      to.rateDps = from.rateDps;
      return;
    default:
      to[key] = from[key];
  }
}

/** Whether `value` reads undefined at `key`. */
function undefinedField(value, key) {
  switch (key) {
    case 'x':
      return value.x === undefined;
    case 'y':
      return value.y === undefined;
    case 'z':
      return value.z === undefined;
    case 'lon':
      return value.lon === undefined;
    case 'lat':
      return value.lat === undefined;
    case 'height':
      return value.height === undefined;
    case 't0':
      return value.t0 === undefined;
    case 't1':
      return value.t1 === undefined;
    case 'course0Deg':
      return value.course0Deg === undefined;
    case 'courseSlopeDeg':
      return value.courseSlopeDeg === undefined;
    case 'minDtS':
      return value.minDtS === undefined;
    case 'maxDtS':
      return value.maxDtS === undefined;
    case 'speedMps':
      return value.speedMps === undefined;
    case 'trackDeg':
      return value.trackDeg === undefined;
    case 'turnRateDps':
      return value.turnRateDps === undefined;
    case 'climbMps':
      return value.climbMps === undefined;
    case 'courseDeg':
      return value.courseDeg === undefined;
    case 'fromCourseDeg':
      return value.fromCourseDeg === undefined;
    case 'rateDps':
      return value.rateDps === undefined;
    default:
      return value[key] === undefined;
  }
}

/** `value`'s `key` when it holds an object (not null), else null. */
function objectField(value, key) {
  switch (key) {
    case 'x':
      return objectOrNull(value.x);
    case 'y':
      return objectOrNull(value.y);
    case 'z':
      return objectOrNull(value.z);
    case 'lon':
      return objectOrNull(value.lon);
    case 'lat':
      return objectOrNull(value.lat);
    case 'height':
      return objectOrNull(value.height);
    case 't0':
      return objectOrNull(value.t0);
    case 't1':
      return objectOrNull(value.t1);
    case 'course0Deg':
      return objectOrNull(value.course0Deg);
    case 'courseSlopeDeg':
      return objectOrNull(value.courseSlopeDeg);
    case 'minDtS':
      return objectOrNull(value.minDtS);
    case 'maxDtS':
      return objectOrNull(value.maxDtS);
    case 'speedMps':
      return objectOrNull(value.speedMps);
    case 'trackDeg':
      return objectOrNull(value.trackDeg);
    case 'turnRateDps':
      return objectOrNull(value.turnRateDps);
    case 'climbMps':
      return objectOrNull(value.climbMps);
    case 'courseDeg':
      return objectOrNull(value.courseDeg);
    case 'fromCourseDeg':
      return objectOrNull(value.fromCourseDeg);
    case 'rateDps':
      return objectOrNull(value.rateDps);
    default:
      return objectOrNull(value[key]);
  }
}

/** A value when it is an object (not null), else null. */
const objectOrNull = (value) =>
  value !== null && typeof value === 'object' ? value : null;

/**
 * Whether two values that are not one are the same objects by value
 * (`sameValue`): written out, so two numbers are compared where they are
 * read and never handed to a call.
 */
function bothObjects(p, q) {
  return (
    p !== null &&
    q !== null &&
    typeof p === 'object' &&
    typeof q === 'object' &&
    sameValue(p, q)
  );
}

/** Whether two values are the same (`sameValue`), numbers compared here. */
const same = (a, b) => a === b || (nestedObjects(a, b) && sameValue(a, b));

/** Whether `key` is a field of `value`'s own that a spread copies. */
const ownEnumerable = (value, key) =>
  Object.prototype.propertyIsEnumerable.call(value, key);

/** Whether a value is one of this module's copies (`ownCopy`): an object. */
const ownCopyLike = (value) => value !== null && typeof value === 'object';

/**
 * Whether `copy` is what `value ? { ...value } : undefined` makes now, as
 * `sameValue` compares them, with nothing made to compare.
 */
function sameSpread(copy, value) {
  if (!value) return copy === undefined;
  // Not an object (no layer's): compared with its copy itself.
  if (typeof value !== 'object') return sameValue(copy, { ...value });
  if (!ownCopyLike(copy)) return false;
  let keys = 0;
  for (const key in copy) {
    if (!ownEnumerable(value, key) || !sameField(copy, value, key))
      return false;
    keys++;
  }
  for (const key in value) if (Object.hasOwn(value, key)) keys--;
  return keys === 0;
}

/**
 * `{ ...value }` (`value` an object) written into `own`, a copy made so
 * before, when it has the same fields; else a new copy.
 */
function spreadInto(own, value) {
  if (own === null || typeof own !== 'object') return ownCopy(value);
  let keys = 0;
  for (const key in own) {
    if (!ownEnumerable(value, key)) return ownCopy(value);
    keys++;
  }
  for (const key in value) if (Object.hasOwn(value, key)) keys--;
  if (keys !== 0) return ownCopy(value);
  for (const key in own) copyField(own, value, key);
  return own;
}

/**
 * Whether `copy` is what `segmentCopy(motion)` makes now (`motion` a
 * segment of a row's own, `createMoved`'s), with nothing made to compare.
 */
function sameSegmentCopy(copy, motion) {
  if (!motion) return copy === undefined;
  if (!ownCopyLike(copy)) return false;
  let keys = 0;
  for (const key in copy) {
    if (!(key in motion) || undefinedField(motion, key)) return false;
    const value = objectField(motion, key);
    if (
      value !== null
        ? !sameSpread(copy[key], value)
        : !sameField(copy, motion, key)
    )
      return false;
    keys++;
  }
  for (const key in motion) if (!undefinedField(motion, key)) keys--;
  return keys === 0;
}

/**
 * `segmentCopy(motion)` written into `own`, a copy made so before, when it
 * has the same fields; else a new copy.
 */
function segmentCopyInto(own, motion) {
  if (own === null || typeof own !== 'object') return ownSegmentCopy(motion);
  let keys = 0;
  for (const key in own) {
    if (!(key in motion) || undefinedField(motion, key))
      return ownSegmentCopy(motion);
    keys++;
  }
  for (const key in motion) if (!undefinedField(motion, key)) keys--;
  if (keys !== 0) return ownSegmentCopy(motion);
  for (const key in own) {
    const value = objectField(motion, key);
    if (value !== null) own[key] = spreadInto(own[key], value);
    else copyField(own, motion, key);
  }
  return own;
}

/**
 * Whether `copy` (a `motionOf`) holds the values `motionOf(item, deep)`
 * would, compared as such a copy would be, with nothing made to compare:
 * what `deep` says the new copy would be decides, not how `copy` was made.
 * Equal, `copy` is kept as it is (a deep copy still sees a point the caller
 * changes in place later).
 */
function sameMotionOf(copy, item, deep) {
  if (!copy) return false;
  // Each kind of copy compared by a function of its own: one reading both
  // would box the numbers it reads.
  return deep ? sameDeepMotion(copy, item) : sameShallowMotion(copy, item);
}

/** `sameMotionOf` against a copy that would be made deep. */
function sameDeepMotion(copy, item) {
  return (
    sameSpread(copy.pos, item.pos) &&
    // Numbers compared here: handed to a call, each is boxed.
    (copy.course === item.course || same(copy.course, item.course)) &&
    sameSegmentCopy(copy.motion, item.motion) &&
    sameSpread(copy.courseGlide, item.courseGlide)
  );
}

/** `sameMotionOf` against a copy that would be made shallow. */
function sameShallowMotion(copy, item) {
  return (
    sameSpread(copy.pos, item.pos) &&
    (copy.course === item.course || same(copy.course, item.course)) &&
    sameSpread(copy.motion, item.motion) &&
    sameSpread(copy.courseGlide, item.courseGlide)
  );
}

/**
 * `motionOf(item, deep)` written into `copy` (a `motionOf` made as deep),
 * reusing its copies where they have the fields; else a new one.
 */
function motionInto(copy, item, deep) {
  if (!copy || copy.deep !== deep) return motionOf(item, deep);
  const pos = item.pos;
  copy.pos = pos ? spreadOrCopy(copy.pos, pos) : undefined;
  copy.course = item.course;
  const motion = item.motion;
  copy.motion = motion
    ? deep
      ? segmentCopyInto(copy.motion, motion)
      : spreadOrCopy(copy.motion, motion)
    : undefined;
  const glide = item.courseGlide;
  copy.courseGlide = glide ? spreadOrCopy(copy.courseGlide, glide) : undefined;
  return copy;
}

/** `{ ...value }` (`value` truthy) into `own` where it can be (`spreadInto`). */
const spreadOrCopy = (own, value) =>
  typeof value === 'object' ? spreadInto(own, value) : ownCopy(value);

/** Whether a value is an array or a typed array, read by value. */
const listLike = (value) =>
  Array.isArray(value) ||
  (ArrayBuffer.isView(value) && !(value instanceof DataView));

/** Whether a value is a plain object (not an array, a blob, a canvas). */
function plainObject(value) {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** `plainObject`, or one of this module's own copies (`ownCopy`), compared as one. */
function plainOrOwn(value) {
  const proto = Object.getPrototypeOf(value);
  return (
    proto === Object.prototype ||
    proto === null ||
    proto === OwnPoint.prototype ||
    proto === OwnCopy.prototype ||
    proto === OwnSegment.prototype
  );
}

/**
 * Whether two values are the same: arrays and plain objects by value,
 * anything else (a blob, a canvas) as the one object. Allocates nothing.
 */
function sameValue(a, b) {
  if (a === b) return true;
  if (
    a === null ||
    b === null ||
    typeof a !== 'object' ||
    typeof b !== 'object'
  )
    return false;
  if (listLike(a)) {
    if (!listLike(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      // Compared here when equal or not both objects: a number handed to a
      // call is boxed into a new one.
      const x = a[i];
      const y = b[i];
      if (x !== y && !(nestedObjects(x, y) && sameValue(x, y))) return false;
    }
    return true;
  }
  if (listLike(b) || !plainOrOwn(a) || !plainOrOwn(b)) return false;
  let keys = 0;
  for (const key in a) {
    if (!Object.hasOwn(b, key) || !sameField(a, b, key)) return false;
    keys++;
  }
  for (const key in b) if (Object.hasOwn(b, key)) keys--;
  return keys === 0;
}

/** Whether two values are both objects (which `sameValue` reads into). */
const nestedObjects = (a, b) =>
  a !== null && b !== null && typeof a === 'object' && typeof b === 'object';

/**
 * A value as it is now: arrays and plain objects copied (kept as they are
 * when frozen through, as a layer's shared constants are, so they compare
 * as the one object), anything else as itself.
 */
function copyValue(value) {
  if (value === null || typeof value !== 'object') return value;
  if (ArrayBuffer.isView(value) && !(value instanceof DataView))
    return value.slice();
  const array = Array.isArray(value);
  if (!array && !plainObject(value)) return value;
  if (frozenThrough(value)) return value;
  if (array) return value.map(copyValue);
  const out = {};
  for (const key of Object.keys(value)) out[key] = copyValue(value[key]);
  return out;
}

/** Whether a value and every array and plain object in it are frozen. */
function frozenThrough(value) {
  if (value === null || typeof value !== 'object') return true;
  if (!Array.isArray(value) && !plainObject(value)) return true;
  if (!Object.isFrozen(value)) return false;
  for (const key of Object.keys(value))
    if (!frozenThrough(value[key])) return false;
  return true;
}

/** No axis: an item turning about none stands upright. */
const NO_AXIS = Object.freeze({});

/** What `rowColorOf` writes: a colour as `toColor`'s, for `setColor`. */
const rowColor = { red: 1, green: 1, blue: 1, alpha: 1 };

/**
 * `toColor(color)`'s channels, for `setColor`, of an array colour (or none),
 * written into one kept. A CSS string is read by `toColor`, its caller's.
 */
function rowColorOf(color) {
  if (color === undefined || color === null) {
    rowColor.red = 1;
    rowColor.green = 1;
    rowColor.blue = 1;
    rowColor.alpha = 1;
    return rowColor;
  }
  // As Cesium's Color takes them: a channel left out is 1.
  rowColor.red = color[0] ?? 1;
  rowColor.green = color[1] ?? 1;
  rowColor.blue = color[2] ?? 1;
  // `toColor` multiplies its alpha by 1: as a number.
  rowColor.alpha = (color[3] ?? 1) * 1;
  return rowColor;
}

/**
 * The arrays `copyValue` made a look of numbers and such: theirs, so a look
 * written again copies into them (`copyValueInto`).
 */
const lookArrays = new WeakSet();

/** Whether `value` is an array holding no objects. */
function flatArray(value) {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    const v = value[i];
    if (v !== null && typeof v === 'object') return false;
  }
  return true;
}

/**
 * `copyValue(value)`, written into `was` where `was` is a copy it made of
 * the same kind and length (a look's own): what a look written again would
 * otherwise copy anew.
 */
function copyValueInto(was, value) {
  if (
    was !== value &&
    ArrayBuffer.isView(value) &&
    !(value instanceof DataView) &&
    lookArrays.has(was) &&
    was.constructor === value.constructor &&
    /** @type {Float64Array} */ (was).length ===
      /** @type {Float64Array} */ (value).length
  ) {
    was.set(value);
    return was;
  }
  if (
    was !== value &&
    Array.isArray(was) &&
    lookArrays.has(was) &&
    flatArray(value) &&
    was.length === value.length &&
    !Object.isFrozen(value)
  ) {
    for (let i = 0; i < value.length; i++) was[i] = value[i];
    return was;
  }
  const copy = copyValue(value);
  if (
    copy !== value &&
    ((ArrayBuffer.isView(copy) && !(copy instanceof DataView)) ||
      flatArray(copy))
  )
    lookArrays.add(copy);
  return copy;
}

/**
 * What a row's look is written from: every field of an item a write reads
 * but where it is and how it moves (`pos`, `course`, `motion`,
 * `courseGlide`), whether it shows (`show`) and its focus, which every write
 * writes. Copies, so an item changed in place is seen as changed; written
 * into `look` (one `lookOf` made) where given, its arrays copied into.
 */
function lookOf(item, look = undefined) {
  if (look === undefined)
    look = {
      image: undefined,
      imageLod: undefined,
      size: undefined,
      scale: undefined,
      alpha: undefined,
      color: undefined,
      scaleByDistance: undefined,
      rotationMode: undefined,
      rotation: undefined,
      alignedAxis: undefined,
      pickProxy: undefined,
      disableDepthTest: undefined,
      trueSizeM: undefined,
      dissolve: undefined,
      tintToModel: undefined,
      alignGroundPlane: undefined,
      pixelOffset: undefined,
      offsetScalesByDistance: undefined,
      anchor: undefined,
      fadeByDistance: undefined,
      displayRange: undefined,
      height: undefined,
      // The item `check` last found drawing this look, and its stamp.
      confirmedItem: null,
      confirmedAt: 0,
    };
  look.image = copyValueInto(look.image, item.image);
  look.imageLod = copyValueInto(look.imageLod, item.imageLod);
  look.size = copyValueInto(look.size, item.size);
  look.scale = item.scale;
  look.alpha = item.alpha;
  look.color = copyValueInto(look.color, item.color);
  look.scaleByDistance = copyValueInto(
    look.scaleByDistance,
    item.scaleByDistance,
  );
  look.rotationMode = item.rotationMode;
  look.rotation = item.rotation;
  look.alignedAxis = copyValueInto(look.alignedAxis, item.alignedAxis);
  look.pickProxy = copyValueInto(look.pickProxy, item.pickProxy);
  look.disableDepthTest = item.disableDepthTest;
  look.trueSizeM = item.trueSizeM;
  look.dissolve = copyValueInto(look.dissolve, item.dissolve);
  look.tintToModel = item.tintToModel;
  look.alignGroundPlane = item.alignGroundPlane;
  look.pixelOffset = copyValueInto(look.pixelOffset, item.pixelOffset);
  look.offsetScalesByDistance = item.offsetScalesByDistance;
  look.anchor = item.anchor;
  look.fadeByDistance = copyValueInto(look.fadeByDistance, item.fadeByDistance);
  look.displayRange = copyValueInto(look.displayRange, item.displayRange);
  look.height = item.height;
  look.confirmedItem = null;
  look.confirmedAt = 0;
  return look;
}

/** Whether an item would write the look a row was written with (`lookOf`). */
function sameLook(look, item) {
  return (
    look !== undefined &&
    look.scale === item.scale &&
    look.alpha === item.alpha &&
    look.rotationMode === item.rotationMode &&
    look.rotation === item.rotation &&
    look.disableDepthTest === item.disableDepthTest &&
    look.trueSizeM === item.trueSizeM &&
    look.tintToModel === item.tintToModel &&
    look.alignGroundPlane === item.alignGroundPlane &&
    look.anchor === item.anchor &&
    look.offsetScalesByDistance === item.offsetScalesByDistance &&
    look.height === item.height &&
    sameValue(look.image, item.image) &&
    sameValue(look.imageLod, item.imageLod) &&
    sameValue(look.size, item.size) &&
    sameValue(look.color, item.color) &&
    sameValue(look.scaleByDistance, item.scaleByDistance) &&
    sameValue(look.alignedAxis, item.alignedAxis) &&
    sameValue(look.pickProxy, item.pickProxy) &&
    sameValue(look.dissolve, item.dissolve) &&
    sameValue(look.pixelOffset, item.pixelOffset) &&
    sameValue(look.fadeByDistance, item.fadeByDistance) &&
    sameValue(look.displayRange, item.displayRange)
  );
}

/**
 * A cache of at most `maxEntries` values and about `maxBytes` of what they
 * hold (as their setter counts it), the least recently used let go first.
 * A value larger than `maxBytes` is not kept.
 */
function createLru(maxEntries, maxBytes) {
  const map = new Map();
  let bytes = 0;
  return {
    get(key) {
      const entry = map.get(key);
      if (entry === undefined) return undefined;
      map.delete(key);
      map.set(key, entry);
      return entry.value;
    },
    set(key, value, size) {
      const known = map.get(key);
      if (known !== undefined) {
        bytes -= known.size;
        map.delete(key);
      }
      if (size > maxBytes) return;
      while (
        map.size >= maxEntries ||
        (map.size > 0 && bytes + size > maxBytes)
      ) {
        const [oldest, entry] = map.entries().next().value;
        map.delete(oldest);
        bytes -= entry.size;
      }
      map.set(key, { value, size });
      bytes += size;
    },
  };
}

/** Entries each SVG cache keeps. */
const SVG_CACHE_ENTRIES = 512;
/**
 * Bytes of strings each SVG cache keeps, counted two a character: the two
 * caches together keep at most twice this.
 */
const SVG_CACHE_BYTES = 4 * 1024 * 1024;
/** SVG data URLs' own raster sizes (px; null: none given), as parsed. */
const svgSizes = createLru(SVG_CACHE_ENTRIES, SVG_CACHE_BYTES);
/** SVG text's data URL and own raster size, by the text. */
const svgTexts = createLru(SVG_CACHE_ENTRIES, SVG_CACHE_BYTES);
/**
 * An `{svg}` image's text when last resolved and what it resolved to, kept
 * as long as the image object is: a layer writing the same objects again
 * neither encodes nor hashes their text.
 */
const svgObjects = new WeakMap();
/**
 * The largest an SVG is rasterised at its own size (px): past it, at this,
 * so an icon exported at 1024 px still packs.
 */
const MAX_OWN_RASTER_PX = 256;
const SVG_DATA_URL = /^data:image\/svg\+xml[;,]/i;
const BASE64_HEADER = /;base64$/i;
const XML_COMMENTS = /<!--[\s\S]*?-->/g;
// The root tag, quoted values whole.
const SVG_ROOT = /<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/i;
const SVG_WIDTH = /\swidth\s*=\s*["']\s*([0-9]*\.?[0-9]+)\s*(px)?\s*["']/i;
const SVG_HEIGHT = /\sheight\s*=\s*["']\s*([0-9]*\.?[0-9]+)\s*(px)?\s*["']/i;

/** SVG text's own raster size (as `svgRasterPx` gives it), or null. */
function svgTextPx(text) {
  const root = SVG_ROOT.exec(text.replace(XML_COMMENTS, ''))?.[0] ?? '';
  const side = (pattern) => {
    const m = pattern.exec(root);
    return m ? Number(m[1]) : NaN;
  };
  const width = side(SVG_WIDTH);
  const height = side(SVG_HEIGHT);
  if (width > 0 && height > 0)
    return Math.min(
      MAX_OWN_RASTER_PX,
      Math.max(1, Math.round(Math.max(width, height))),
    );
  return null;
}

/**
 * An SVG data URL's own raster size: the larger of its root's `width` and
 * `height` in pixels (unitless or `px`), at most `MAX_OWN_RASTER_PX`, or null
 * when it gives no such size.
 */
export function svgRasterPx(url) {
  if (!SVG_DATA_URL.test(url)) return null;
  let px = svgSizes.get(url);
  if (px !== undefined) return px;
  px = null;
  try {
    const comma = url.indexOf(',');
    const body = url.slice(comma + 1);
    px = svgTextPx(
      BASE64_HEADER.test(url.slice(0, comma))
        ? atob(body)
        : decodeURIComponent(body),
    );
  } catch {
    // Not decodable: drawn at the item's size.
  }
  svgSizes.set(url, px, url.length * 2);
  return px;
}

/**
 * An `{svg}` image's data URL and own raster size (its text's, as its data
 * URL decodes to that text).
 */
function resolveSvg(image) {
  const svg = image.svg;
  const known = svgObjects.get(image);
  if (known !== undefined && known.svg === svg) return known.resolved;
  let resolved = svgTexts.get(svg);
  if (resolved === undefined) {
    const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    resolved = { url, px: svgTextPx(svg) };
    svgTexts.set(svg, resolved, (svg.length + url.length) * 2);
  }
  svgObjects.set(image, { svg, resolved });
  return resolved;
}

/**
 * `toCartesianInto(pos, result)`: an `{x, y, z}` point's numbers copied by
 * name here, where `Cartesian3.fromElements` would be handed them (each
 * number handed to a call is boxed into a new one).
 */
function pointInto(pos, result) {
  if ('x' in pos) {
    result.x = pos.x;
    result.y = pos.y;
    result.z = pos.z;
    return result;
  }
  return toCartesianInto(pos, result);
}

/**
 * Whether writing `next` over `value` changes it (as `Object.is` tells them
 * apart, so -0 over 0 is written): small, so it is inlined where numbers are
 * compared.
 */
const differs = (value, next) =>
  value !== next || (next === 0 && 1 / value !== 1 / next);

/** Refuse an item a GPU icon set cannot draw. */
function refuse(what) {
  throw new Error(`the Cesium renderer's GPU icons have no ${what}`);
}

/** Atlas slots a `check` would take anew, by `px|url`: emptied after each. */
const checkFresh = new Set();

/** The sheets a record's set draws views from now, or null with none. */
function sheetsOf(record) {
  return record?.sheets ? record.sheets.filter(Boolean) : null;
}

/** The square raster size an image of own size `own` takes for an item. */
function rasterPxOf(own, item) {
  if (own !== null) return own;
  // By index, not destructured: no iterator made.
  const size = item.size;
  const width = size?.[0] ?? 0;
  const height = size?.[1] ?? 0;
  return Math.max(1, Math.round(Math.max(width, height)));
}

/**
 * @param {{scene: object, capabilities: ReadonlySet<string>,
 *   date?: (() => number)|null,
 *   toColor: (color: unknown) => Cesium.Color,
 *   imageOf: (record: object, image: unknown) => unknown,
 *   peekImage: (ref: {atlas: string, slot: string}) => unknown,
 *   viewsOf?: (id: string) => ({image: string, layout: object, colour?: boolean, scale?: number}|undefined),
 *   requestRender: (reason: string) => void}} options `date` is the epoch
 *   ms a `live` motion clock reads (null: the system clock's); `imageOf` reads an atlas slot
 *   through the draw port's atlases (undefined while it is not registered),
 *   noting that the set draws from it; `peekImage` only reads it;
 *   `viewsOf` reads a registered view sheet (undefined while it is not).
 */
export function createGpuIcons({
  scene,
  capabilities,
  date = null,
  toColor,
  imageOf,
  peekImage,
  viewsOf = () => undefined,
  requestRender,
}) {
  const can = (capability) => capabilities.has(capability);
  /**
   * Whether this item needs a GPU icon set: what billboards cannot draw at
   * all (motion, true size, LOD images, pick proxies, views).
   */
  function needs(item, image) {
    return (
      (item.motion && can('motionSegments')) ||
      (item.courseGlide && can('courseGlide')) ||
      ((item.trueSizeM > 0 ||
        item.dissolve ||
        item.tintToModel ||
        item.alignGroundPlane) &&
        can('iconTrueSize')) ||
      item.pickProxy ||
      item.imageLod ||
      isViewRef(image)
    );
  }
  /**
   * Whether this item would rather draw on a GPU icon set: turned by its
   * projected axis as the stub renderer turns it, which a billboard (its own
   * aligned-axis angle) does not, where the set has the extras.
   */
  function prefers(item) {
    return item.rotationMode === 'axis' && can('iconTrueSize');
  }
  /**
   * Whether a GPU icon set can draw this item at all: not a pixel offset that
   * scales with distance (a KML icon's hot spot), which only billboards draw.
   */
  function drawable(item) {
    return !(item.offsetScalesByDistance && nonZero(item.pixelOffset));
  }
  /** Whether this item needs, or prefers and can take, a GPU icon set. */
  function wants(item, image) {
    return needs(item, image) || (prefers(item) && drawable(item));
  }

  /** Refuse what a GPU icon set cannot draw, before anything changes. */
  function check(items, spec = undefined, record = null) {
    // Atlas slots these items would take anew: they must all fit. Kept
    // between calls, emptied after each.
    const fresh = checkFresh;
    // The sheets the set currently draws views from: its active record
    // slots, then these items' in turn, at most MAX_SET_SHEETS. Read when
    // the first view is met.
    let sheets = null;
    try {
      const list = Array.isArray(items) ? items : Array.from(items);
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        // A row's look as written was checked when it was written.
        if (record?.gpu?.drawsLook(item)) continue;
        if (isViewRef(item.imageLod?.near)) refuse('views as near images');
        if (isViewRef(item.image?.fallback)) refuse('views as fallbacks');
        if (isViewRef(item.image)) {
          if (!can('viewSheets')) refuse('view sheets');
          if (!Number.isInteger(item.image.first) || item.image.first < 0)
            throw new TypeError("a view's first cell is a whole number from 0");
          const registered = viewsOf(item.image.views);
          if (!registered)
            throw new Error(
              `no view sheet '${item.image.views}' is registered: call views() first`,
            );
          if (!blockFits(item.image.first, registered.layout))
            throw new RangeError("a view's frames run past its sheet");
          if (item.rotationMode !== 'course')
            refuse("views but along a course (rotationMode: 'course')");
          if (item.imageLod) refuse('imageLod for a view');
          if (sheets === null) sheets = sheetsOf(record);
          if (!sheets?.includes(item.image.views)) {
            if ((sheets?.length ?? 0) >= MAX_SET_SHEETS)
              refuse(
                `views from more than ${MAX_SET_SHEETS} sheets in a set (${[...sheets, item.image.views].join(', ')})`,
              );
            sheets = [...(sheets ?? []), item.image.views];
          }
        }
        if (item.offsetScalesByDistance && nonZero(item.pixelOffset))
          refuse('pixel offsets scaled by distance');
        // What a row reads from its extras texture, which WebGL 1 has not.
        if (scene.context?.webgl2 === false) {
          if (item.height !== undefined && item.height !== 'absolute')
            refuse('clamped heights on WebGL 1');
          if (item.fadeByDistance) refuse('fadeByDistance on WebGL 1');
          if (item.displayRange) refuse('displayRange on WebGL 1');
          if (nonZero(item.pixelOffset)) refuse('pixelOffset on WebGL 1');
          if (item.anchor !== undefined && item.anchor !== 'center')
            refuse('anchors but the centre on WebGL 1');
          if (item.rotationMode === 'axis') refuse('axis rotation on WebGL 1');
          if (item.rotationMode === 'screen' && (item.rotation ?? 0) !== 0)
            refuse('screen rotation on WebGL 1');
        }
        // A view is not in the atlas; the image it falls back to is.
        checkImage(
          isViewRef(item.image) ? item.image.fallback : item.image,
          item,
          fresh,
        );
        checkImage(item.imageLod?.near, item, fresh);
      }
      // As many as this scene's context addresses (all of them on WebGL 2).
      const room = Math.min(MAX_ICON_SLOTS, contextIconSlots(scene.context));
      if (iconAtlas.size + fresh.size > room)
        throw new Error(
          `the Cesium renderer's GPU icons have no room for ${fresh.size} more images (at most ${room} in all)`,
        );
    } finally {
      // Cleared only when it holds any: clearing makes a new table.
      if (fresh.size > 0) fresh.clear();
    }
  }

  /** Note `given` in `fresh` when it would take an atlas slot anew. */
  function checkImage(given, item, fresh) {
    if (given === undefined) return;
    // An atlas slot as what it holds now (none yet draws once it does).
    const image = typeof given?.atlas === 'string' ? peekImage(given) : given;
    if (image === undefined) return;
    const resolved = resolveImage(image);
    if (resolved === null)
      throw new TypeError(
        'an image is a URL, SVG, blob, keyed canvas or atlas slot',
      );
    const url = resolved.url;
    const px = rasterPxOf(resolved.px, item);
    if (!iconAtlas.has(url, px)) fresh.add(`${px}|${url}`);
  }

  /**
   * Draw `record`'s icons on the GPU from now on: its icon set, the
   * primitive drawing it, and the writes that keep it in step with the
   * record's items.
   */
  function attach(record) {
    const spec = record.spec;
    const scratch = new Cesium.JulianDate();
    const renderScratch = new Cesium.JulianDate();
    const clockDate = new Date(0);
    // An epoch-ms time as a Julian date with nothing allocated: Cesium's
    // fromDate makes an array a call, so the UTC day's start is converted
    // once (leap seconds take effect at a day's start) and the rest added.
    let clockDayMs = Number.NaN;
    const clockDay = new Cesium.JulianDate();
    function julianAt(ms, result) {
      if (!(Math.abs(ms) <= MAX_DATE_MS)) {
        clockDate.setTime(ms);
        return Cesium.JulianDate.fromDate(clockDate, result);
      }
      const whole = Math.trunc(ms);
      const day = Math.floor(whole / DAY_MS) * DAY_MS;
      if (day !== clockDayMs) {
        clockDate.setTime(day);
        Cesium.JulianDate.fromDate(clockDate, clockDay);
        clockDayMs = day;
      }
      return Cesium.JulianDate.addSeconds(
        clockDay,
        (whole - day) / 1000,
        result,
      );
    }
    // The motion clock's time now, and in the frame being drawn: the clock's
    // own `at` when it gives a finite time, else the scene's or wall time.
    function clockTime(frameState, result = scratch) {
      const clock = spec.motionClock;
      const own = clock?.at ? clock.at() : Number.NaN;
      if (clock?.kind === 'scene' && Number.isFinite(own))
        return julianAt(own, result);
      if (clock?.kind === 'scene')
        return Cesium.JulianDate.clone(
          frameState?.time ?? scene.frameState?.time ?? Cesium.JulianDate.now(),
          result,
        );
      const wall = Number.isFinite(own) ? own : date ? date() : Date.now();
      return Cesium.JulianDate.addSeconds(
        julianAt(wall, result),
        -(clock?.delayMs ?? 0) / 1000,
        result,
      );
    }
    const clockGregorian = new Cesium.GregorianDate();
    // Epoch ms of a Julian date, as `Cesium.JulianDate.toDate` gives it, with
    // nothing allocated.
    function msOf(julianDate) {
      const g = Cesium.JulianDate.toGregorianDate(julianDate, clockGregorian);
      return Date.UTC(
        g.year,
        g.month - 1,
        g.day,
        g.hour,
        g.minute,
        g.isLeapSecond ? g.second - 1 : g.second,
        g.millisecond,
      );
    }
    // Its epoch starts at the clock, and the primitive keeps it near it;
    // each move of it writes the moving rows again (`rewriteMoving`).
    const set = createIconSet({
      epoch: clockTime(),
      rebased: () => rewriteMoving(),
    });
    const msScratch = new Cesium.JulianDate();
    const dateScratch = new Date(0);
    // Seconds since the set's epoch of an epoch-ms time. Cesium's fromDate
    // makes an array a call, and segment ends are written for every move:
    // the UTC day's start is converted once (leap seconds take effect at a
    // day's start), the rest of the day added to it.
    let dayStartMs = Number.NaN;
    const dayStart = new Cesium.JulianDate();
    // A time no Date holds goes the way it always went.
    const farTauOf = (time) => {
      dateScratch.setTime(time);
      return set.seconds(Cesium.JulianDate.fromDate(dateScratch, msScratch));
    };
    // The UTC day starting at `day` (ms), converted once.
    const startDay = (day) => {
      dateScratch.setTime(day);
      Cesium.JulianDate.fromDate(dateScratch, dayStart);
      dayStartMs = day;
    };
    // Small, so it is inlined where it is called: a number it returned from
    // a call would be boxed into a new one.
    const tauOf = (time) => {
      if (!(Math.abs(time) <= MAX_DATE_MS)) return farTauOf(time);
      // Whole ms, as a Date keeps them.
      const ms = Math.trunc(time);
      const day = Math.floor(ms / DAY_MS) * DAY_MS;
      if (day !== dayStartMs) startDay(day);
      // `set.seconds(Cesium.JulianDate.addSeconds(dayStart, (ms - day) /
      // 1000))`, step for step, so the same bits: worked out here, nothing
      // is handed to a call (a number handed over is boxed into a new one).
      let days = dayStart.dayNumber;
      let secondsOfDay = dayStart.secondsOfDay + (ms - day) / 1000;
      const extraDays = (secondsOfDay / SECONDS_PER_DAY) | 0;
      days += extraDays;
      secondsOfDay -= SECONDS_PER_DAY * extraDays;
      if (secondsOfDay < 0) {
        days--;
        secondsOfDay += SECONDS_PER_DAY;
      }
      const epoch = set.epoch;
      return (
        (days - epoch.dayNumber) * SECONDS_PER_DAY +
        (secondsOfDay - epoch.secondsOfDay)
      );
    };
    // Farthest squared ECEF radius written into the set (conservative across
    // partial updates/removals, reset on empty/clear/dispose/full rewrite).
    let maxRadiusSquared = 0;
    function trackRadius(p) {
      const r2 = p.x * p.x + p.y * p.y + p.z * p.z;
      if (Number.isFinite(r2) && r2 > maxRadiusSquared) maxRadiusSquared = r2;
    }

    const host = new IconSetPrimitive({
      set,
      // Kept: the primitive reads it within its update and keeps none of it.
      renderTime: (frameState) => clockTime(frameState, renderScratch),
      // Dissolves run on a live clock's own time (its owner's update
      // frames) when it gives a finite one.
      wallTime: () =>
        spec.motionClock?.kind === 'live' && spec.motionClock.at
          ? spec.motionClock.at()
          : Number.NaN,
      requestRender: () => requestRender(`icons:${spec.id}`),
      cull: () => spec.horizonCull === true,
      positionBoundsPaddingPx: () => spec.positionBoundsPaddingPx,
      radialBoundsPaddingPx: () => spec.radialBoundsPaddingPx,
      maxRadiusSquared: () => maxRadiusSquared,
      recede: () => spec.recede,
      translucent: () => spec.blend === 'translucent',
      blend: () => spec.blend,
      drawOrder: () => spec.drawOrder ?? 0,
      earthShadow: () => (spec.earthShadow ? shadowAmount(scene) : 0),
      // The set's active sheets by index: only slots referenced by live rows.
      views: (index) => {
        const id = record.sheets?.[index];
        return !id ? null : (viewsOf(id) ?? null);
      },
      // Picked as the draw port's other items are: `{set, id, meta}` as
      // the item now is, hidden row by row for drill picks.
      pickObject: (id, _set, primitive) => ({
        primitive,
        id: new ItemPickId(spec.id, id, record),
      }),
    });
    record.atlases ??= new Set();
    // Until when (epoch ms on the motion clock) a row may still move or turn.
    let movingUntil = -Infinity;
    const clockMs = () => msOf(clockTime());
    // Rows drawn as part of a cluster, hidden.
    let clustered = new Set();
    // Active view-sheet slot (0 or 1) per row id, and live row counts per slot.
    // Dropping a slot to 0 rows clears `record.sheets[slot]` so unused view sheet
    // textures are released immediately instead of pinned for the set's lifetime.
    const rowSheet = new Map();
    const sheetCounts = [0, 0];
    let sheetDropped = false;

    function setRowSheet(id, slot) {
      const prev = rowSheet.get(id);
      if (prev === slot) return;
      if (prev !== undefined) {
        sheetCounts[prev] -= 1;
        if (sheetCounts[prev] === 0 && record.sheets) {
          record.sheets[prev] = null;
          if (!record.sheets[0] && !record.sheets[1]) record.sheets = null;
          sheetDropped = true;
        }
      }
      if (slot >= 0) {
        rowSheet.set(id, slot);
        sheetCounts[slot] += 1;
      } else {
        rowSheet.delete(id);
      }
    }

    function releaseSheetResources() {
      const dropped = sheetDropped;
      sheetDropped = false;
      if (host.isDestroyed?.()) return;
      if (set.count === 0) host.releaseGpuResources();
      else if (dropped) host.releaseUnusedViews();
    }

    // What each row's segment was last written from, by id.
    const written = new Map();
    // Rows moved by `moveIcons` since their item was last handed over, by
    // id: how they move now (`createMoved`).
    const moved = new Map();
    // What each row's segment and course easing were last drawn from, by
    // id, in objects of its own (`createMoved`): written on every segment
    // write, whatever wrote it, and read to write the row again when the
    // set's epoch moves (`rewriteMoving`). A moved row's is its `moved` one
    // too (`move`): an item written over it is first handed over, its move
    // made inactive, so the two never differ while the move is active.
    const drawn = new Map();
    // A moved row's id, height and motion, as `writeGround` reads it.
    const groundView = { id: undefined, height: undefined, motion: undefined };

    /** What moves an item's row: the item, or the move given it since. */
    const movingOf = (item) => {
      const own = moved.get(item.id);
      return own?.active ? own : item;
    };

    /** `item` for `writeGround`, moving as `moving`. */
    function groundOf(item, moving) {
      if (moving === item) return item;
      groundView.id = item.id;
      // Its height as last written: a move keeps the look.
      const look = looks.get(item.id);
      groundView.height = look ? look.height : item.height;
      groundView.motion = moving.motion;
      return groundView;
    }
    // What each row's look was last written from, by id.
    const looks = new Map();
    // The items `check` just found drawing their row's look, until the write
    // that follows it: that write need not compare them again. Each look
    // notes the item it was found drawing and when (`confirmedItem`,
    // `confirmedAt`); a new stamp lets every note go at once, where clearing
    // a map would make it a new table each time.
    let confirmStamp = 1;
    const confirmedClear = () => {
      confirmStamp++;
    };
    // The ids of the last columns, while no other write came after them.
    let columnIds = null;
    // The items, positions and colours columns made: theirs to write again
    // in place. And the one run of every row, kept.
    const columnItems = new WeakSet();
    const columnPoints = new WeakSet();
    const columnColors = new WeakSet();
    const wholeRun = { start: 0, end: -1 };
    const wholeRuns = [wholeRun];
    // Written in full on the first write.
    let fresh = true;
    // Rows still drawing the image they drew while a newer one loads, by id:
    // the looks asked for since (`{far, near, switchPx, width, height,
    // turn}`), oldest first. A row never blanks for the frames an image takes to
    // decode and pack, and a row stepping through a ladder of images (a stem
    // easing through its baked lengths) follows it as each one packs.
    const held = new Map();
    const HELD_LOOKS_KEPT = 16;
    let stopHeld = null;
    /** Whether a slot's image is still loading: neither packed nor failed. */
    const pendingSlot = (slot) =>
      slot >= 0 && !iconAtlas.ready(slot) && !iconAtlas.failed(slot);
    const pendingLook = (look) =>
      pendingSlot(look.far) || pendingSlot(look.near);

    /**
     * How an item's image is turned: along its course, or by its rotation
     * about the screen or its axis (its up along the axis, as a billboard's;
     * one of zero length stands upright). Written into `turn`.
     */
    function turnOf(item, turn) {
      const axis =
        (item.rotationMode === 'axis' && item.alignedAxis) || NO_AXIS;
      const x = axis.x ?? 0;
      const y = axis.y ?? 0;
      const z = axis.z ?? 0;
      const length = hypot3(x, y, z);
      turn.course = item.rotationMode === 'course';
      turn.rotation =
        item.rotationMode === 'screen' || item.rotationMode === 'axis'
          ? (item.rotation ?? 0)
          : 0;
      turn.x = length > 0 ? x / length : 0;
      turn.y = length > 0 ? y / length : 0;
      turn.z = length > 0 ? z / length : 0;
      return turn;
    }

    // What a write's image and turn are written into, for each row in turn.
    const rowTurn = { course: false, rotation: 0, x: 0, y: 0, z: 0 };
    const rowImage = {
      far: 0,
      near: 0,
      switchPx: 0,
      width: 0,
      height: 0,
      turn: { course: false, rotation: 0, x: 0, y: 0, z: 0 },
    };

    /** Turn `row`'s image as `turn` says (`turnOf`). */
    function writeTurn(row, turn) {
      set.setFlag(row, ICON_ROTATES, turn.course);
      set.setRotation(row, turn.rotation);
      set.setAxis(row, turn.x, turn.y, turn.z);
    }

    /** Draw `row` from `look`'s images, at its size and turned its way. */
    function writeImage(row, look) {
      set.setImage(row, look.far, look.near);
      set.setImageSwitch(row, look.switchPx);
      set.setSize(row, look.width, look.height);
      writeTurn(row, look.turn);
    }

    /**
     * Write a row's image, size and turn, unless the image is still loading
     * and the row draws one that is packed: then it keeps that one, at its
     * size and turned its way, until the new one packs (`releaseHeld`).
     */
    function writeImageOrHold(row, id, look, added) {
      const drawn = added ? -1 : set.imageFar(row);
      if (
        pendingLook(look) &&
        drawn >= 0 &&
        iconAtlas.ready(drawn) &&
        !(set.flags(row) & ICON_VIEWS)
      ) {
        let looksHeld = held.get(id);
        if (!looksHeld) held.set(id, (looksHeld = []));
        // Kept: a copy of its own (a write's look is written again).
        look = { ...look, turn: { ...look.turn } };
        const last = looksHeld[looksHeld.length - 1];
        if (last?.far === look.far && last.near === look.near)
          looksHeld[looksHeld.length - 1] = look;
        else looksHeld.push(look);
        if (looksHeld.length > HELD_LOOKS_KEPT) looksHeld.shift();
        stopHeld ??= iconAtlas.onChange(releaseHeld);
        return;
      }
      held.delete(id);
      writeImage(row, look);
    }

    /**
     * Clear any pending held-look entries and unsubscribe from atlas updates.
     */
    let disposed = false;
    function clearHeld() {
      held.clear();
      stopHeld?.();
      stopHeld = null;
    }

    /**
     * After the atlas changed: each held row takes the newest look asked of
     * it whose images have settled, and stops waiting once that is the last.
     */
    function releaseHeld() {
      if (disposed || record.gpu !== api) {
        clearHeld();
        return;
      }
      let wrote = false;
      for (const [id, looksHeld] of held) {
        const row = set.row(id);
        if (row < 0) {
          held.delete(id);
          continue;
        }
        let settled = looksHeld.length - 1;
        while (settled >= 0 && pendingLook(looksHeld[settled])) settled--;
        if (settled < 0) continue;
        writeImage(row, looksHeld[settled]);
        wrote = true;
        looksHeld.splice(0, settled + 1);
        if (looksHeld.length === 0) held.delete(id);
      }
      if (held.size === 0) {
        stopHeld?.();
        stopHeld = null;
      }
      if (wrote) requestRender(`icons:${spec.id}`);
    }

    /** An item's image as its atlas slot, or -1 while it is not registered. */
    function slotOf(image, item) {
      const resolved = imageOf(record, image);
      if (resolved === undefined) return -1;
      const key = resolveImage(resolved);
      if (key !== null) {
        const url = key.url;
        const px = rasterPxOf(key.px, item);
        return iconAtlas.slot(url, px, resolved?.canvas);
      }
      throw new TypeError(
        'an image is a URL, SVG, blob, keyed canvas or atlas slot',
      );
    }

    /** The course a row's motion (else its item) gives. */
    function courseOf(item) {
      const motion = can('motionSegments') ? item.motion : undefined;
      if (motion?.kind === 'hold') return motion.courseDeg ?? item.course ?? 0;
      if (motion?.kind === 'lerp') return motion.course0Deg ?? item.course ?? 0;
      return item.course ?? 0;
    }

    // What `writeMotion` hands the segment writers, which copy it: reused.
    const lerpArgs = {
      from: new Cesium.Cartesian3(),
      to: new Cesium.Cartesian3(),
      t0: 0,
      t1: 0,
      course0Deg: 0,
      courseSlopeDeg: 0,
    };
    const arcArgs = {
      fix: new Cesium.Cartesian3(),
      t0: 0,
      minDt: 0,
      maxDt: 0,
      speedMps: 0,
      trackDeg: 0,
      turnRateDps: 0,
      climbMps: 0,
    };
    const holdAt = new Cesium.Cartesian3();

    /** Write a row's segment. */
    function writeMotion(row, item) {
      const seg = set.segments;
      const motion = can('motionSegments') ? item.motion : undefined;
      switch (motion?.kind) {
        case 'lerp': {
          const t0 = tauOf(motion.t0);
          // Not after t0: a step 1 ms after it.
          const t1 = Math.max(tauOf(motion.t1), t0 + LERP_STEP_MS / 1000);
          pointInto(motion.from, lerpArgs.from);
          pointInto(motion.to, lerpArgs.to);
          trackRadius(lerpArgs.from);
          trackRadius(lerpArgs.to);
          lerpArgs.t0 = t0;
          lerpArgs.t1 = t1;
          // `courseOf(item)` for a lerp, written out: a number it returned
          // from a call would be boxed into a new one.
          lerpArgs.course0Deg = motion.course0Deg ?? item.course ?? 0;
          lerpArgs.courseSlopeDeg = motion.courseSlopeDeg ?? 0;
          writeLerpSegment(seg, row, lerpArgs);
          return;
        }
        case 'arc': {
          pointInto(motion.fix, arcArgs.fix);
          trackRadius(arcArgs.fix);
          const spanT = Math.max(
            Math.abs(motion.minDtS || 0),
            Math.abs(motion.maxDtS || 0),
          );
          if (spanT > 0) {
            const fixR = hypot3(arcArgs.fix.x, arcArgs.fix.y, arcArgs.fix.z);
            const maxDisp =
              Math.hypot(motion.speedMps || 0, motion.climbMps || 0) * spanT;
            const arcR = fixR + maxDisp;
            const arcR2 = arcR * arcR;
            if (Number.isFinite(arcR2) && arcR2 > maxRadiusSquared)
              maxRadiusSquared = arcR2;
          }
          arcArgs.t0 = tauOf(motion.t0);
          arcArgs.minDt = motion.minDtS;
          arcArgs.maxDt = motion.maxDtS;
          arcArgs.speedMps = motion.speedMps;
          arcArgs.trackDeg = motion.trackDeg;
          arcArgs.turnRateDps = motion.turnRateDps;
          arcArgs.climbMps = motion.climbMps ?? 0;
          writeArcSegment(seg, row, arcArgs);
          return;
        }
        default:
          pointInto(item.pos, holdAt);
          trackRadius(holdAt);
          writeHoldSegment(seg, row, holdAt, courseOf(item));
      }
    }

    /** Whether `check` found `item` drawing its row's look since the stamp. */
    function confirmedNow(item) {
      const look = looks.get(item.id);
      return (
        look !== undefined &&
        look.confirmedAt === confirmStamp &&
        look.confirmedItem === item
      );
    }

    /**
     * Draw an item as its row (added when it has none). With `motion` false
     * (a column change of neither position nor course) its segment and
     * course easing are kept as they are.
     */
    function writeRow(item, motion = true, look = false) {
      let row = set.row(item.id);
      const added = row < 0;
      // A row whose look is as written (a seek replanning every vessel, a
      // fleet moving on) writes only where it is, how it moves, whether it
      // shows and its focus; `look` writes it all.
      const same =
        !added &&
        !look &&
        (confirmedNow(item) || sameLook(looks.get(item.id), item));
      const moving = movingOf(item);
      if (same) {
        set.setFocus(row, item.focus ?? 1);
        writeShown(row, item);
        writeSegment(row, moving, false, motion);
        writeGround(row, groundOf(item, moving));
        return;
      }
      const kept = looks.get(item.id);
      if (kept === undefined) looks.set(item.id, lookOf(item));
      else lookOf(item, kept);
      if (added) row = set.add(item.id);
      const size = item.size;
      const width = size?.[0] ?? 0;
      const height = size?.[1] ?? 0;
      const view = isViewRef(item.image);
      let second = false;
      if (view) {
        // First sheet cell and the atlas slot used until the sheet is ready.
        record.sheets ??= [];
        let index = record.sheets.indexOf(item.image.views);
        if (index < 0) {
          const free = record.sheets.indexOf(null);
          if (free >= 0) {
            record.sheets[free] = item.image.views;
            index = free;
          } else {
            index = record.sheets.push(item.image.views) - 1;
          }
        }
        setRowSheet(item.id, index);
        second = index === 1;
        const fallback =
          item.image.fallback === undefined
            ? -1
            : slotOf(item.image.fallback, item);
        held.delete(item.id);
        set.setImage(row, item.image.first, fallback);
        set.setImageSwitch(row, 0);
        set.setSize(row, width, height);
        writeTurn(row, turnOf(item, rowTurn));
      } else {
        setRowSheet(item.id, -1);
        const far = slotOf(item.image, item);
        const near = item.imageLod ? slotOf(item.imageLod.near, item) : far;
        // Written into the row's look kept for writes, copied if held.
        const look = rowImage;
        look.far = far;
        look.near = near;
        // A switch at 0 px or less is near at any size.
        look.switchPx = item.imageLod
          ? Math.max(item.imageLod.switchPx, 1e-3)
          : 0;
        look.width = width;
        look.height = height;
        turnOf(item, look.turn);
        writeImageOrHold(row, item.id, look, added);
      }
      set.setFlag(row, ICON_VIEWS, view);
      set.setFlag(row, ICON_VIEWS_SECOND, second);
      set.setFlag(
        row,
        ICON_UPRIGHT_FALLBACK,
        view && item.image.upright === true,
      );
      set.setScale(row, item.scale ?? 1);
      set.setAlpha(row, item.alpha ?? 1);
      const color = item.color;
      set.setColor(
        row,
        typeof color === 'string' ? toColor(color) : rowColorOf(color),
      );
      set.setFocus(row, item.focus ?? 1);
      set.setScaleByDistance(
        row,
        isCurve(item.scaleByDistance) ? item.scaleByDistance : undefined,
      );
      set.setFlag(row, ICON_RECEDES, Boolean(spec.recede));
      set.setFlag(row, ICON_CULL_LIFT, spec.horizonCull === true);
      set.setPickProxy(
        row,
        item.pickProxy?.size?.[0] ?? 0,
        item.pickProxy?.size?.[1] ?? 0,
      );
      set.setDepthTestDistance(row, item.disableDepthTest ?? 0);
      if (can('iconTrueSize')) {
        set.setTrueSize(row, item.trueSizeM > 0 ? item.trueSizeM : 0);
        const d = item.dissolve;
        if (d && d.durationMs > 0 && Number.isFinite(d.startedAtMs)) {
          const rate = (d.direction === 'out' ? -1 : 1) / (d.durationMs / 1000);
          set.setDissolve(row, wallClockSeconds(d.startedAtMs), rate);
        } else {
          set.setDissolve(row, 0, 0);
        }
        set.setTrueSizeFlags(
          row,
          (item.tintToModel ? ICON_TINT_TO_MODEL : 0) |
            (item.alignGroundPlane ? ICON_GROUND_PLANE : 0),
        );
      }
      writeShown(row, item);
      writeExtras(row, item);
      writeSegment(row, moving, added, motion);
      writeGround(row, groundOf(item, moving));
    }

    /** Whether a row shows: an empty range shows it nowhere. */
    function writeShown(row, item) {
      set.setShown(
        row,
        item.show !== false &&
          displayable(item.displayRange) &&
          !clustered.has(item.id),
      );
    }

    /** A row's offset, anchor, fade and display range. */
    function writeExtras(row, item) {
      set.setOffset(row, item.pixelOffset?.x ?? 0, item.pixelOffset?.y ?? 0);
      set.setAnchor(row, ANCHORS[item.anchor] ?? 0);
      set.setFade(
        row,
        isCurve(item.fadeByDistance) ? item.fadeByDistance : undefined,
      );
      const range =
        item.displayRange && displayable(item.displayRange)
          ? item.displayRange
          : [0, 0];
      set.setDisplayRange(row, range[0], range[1]);
    }

    /**
     * Write a row's segment and course easing, unless `motion` is false
     * (and the row not new) or its motion is as written.
     */
    function writeSegment(row, item, added, motion) {
      if (!motion && !added) return;
      // A write moving it as it already moves (a restyle, a focus change)
      // keeps its segment and course easing as they are.
      // Compared with what it was last written from in place, and written
      // into that where it has the fields: nothing made for a row as it was.
      const deep = moved.get(item.id) === item;
      const was = written.get(item.id);
      if (!added && sameMotionOf(was, item, deep)) return;
      const from = motionInto(was, item, deep);
      if (from !== was) written.set(item.id, from);
      writeMoving(row, from);
    }

    // The row as the renderer reads it, reused (`writeMoving`).
    const along = {
      pos: undefined,
      course: undefined,
      motion: undefined,
      courseGlide: undefined,
    };

    /**
     * Write every moving row again from what it was last written from, once
     * the set's epoch has moved (a half hour on, or a seek of the scene's
     * clock): shifted, a float32 time keeps its rounding against the old
     * epoch, so a segment written days from it, or a row written near it and
     * brought back, would draw tens of metres off. Rewritten, each time is
     * as exact as one written near the new epoch, and a segment written far
     * from the epoch moves no other row's.
     */
    function rewriteMoving() {
      maxRadiusSquared = 0;
      for (let row = 0; row < set.count; row++) {
        const id = set.idAt(row);
        const kept = drawn.get(id);
        if (!kept) continue;
        writeMoving(row, kept);
        // Its ground span too, taken along the segment as now written.
        const item = record.items.get(id);
        if (item) writeGround(row, groundOf(item, kept));
      }
      releaseRowViews();
    }

    /**
     * Write a row's segment and course easing from `moving` (`pos`, `course`,
     * `motion`, `courseGlide`), as they are now.
     */
    function writeMoving(row, from) {
      // Drawn from values of its own, so a caller's objects changed in place
      // later change nothing a rewrite draws.
      const id = set.idAt(row);
      let moving = drawn.get(id);
      if (from !== moving && moved.get(id) === from) {
        // A move's own objects (`move`): only a move writes them, and each
        // move is drawn at once, so the row is drawn from them as they are,
        // not from a second copy. A write from its item later writes into
        // them (the move is over by then, or wrote the same).
        drawn.set(id, from);
        moving = from;
      }
      if (!moving) drawn.set(id, (moving = createMoved(id)));
      if (from !== moving) takeMove(moving, from);
      writeMotion(row, moving);
      // Its motion, without a glide yet.
      along.pos = moving.pos;
      along.course = moving.course;
      along.motion = can('motionSegments') ? moving.motion : undefined;
      along.courseGlide = undefined;
      let end = motionEndsAt(along);
      const glide = can('courseGlide') ? moving.courseGlide : undefined;
      if (glide) {
        // Written with the offset the app reads, so a half turn goes the way
        // `iconMotion` says.
        writeCourseGlide(
          set.segments,
          row,
          glide.fromCourseDeg,
          tauOf(glide.t0),
          glide.rateDps,
          glideOffset(along.motion, along.course, glide),
        );
        along.courseGlide = glide;
        end = motionEndsAt(along);
      }
      set.segmentWritten(row);
      if (end > movingUntil) movingUntil = end;
    }

    // Clamped rows by id, those whose ground is still to sample, those never
    // sampled yet, and what each row's ground was last written from.
    //
    // `ground` stops walking the queue once the frame's surface samples run
    // out and walks `unsampled` instead, which depends on this rule: every
    // row in `unsampled` is also in `groundQueue`, in the same order. A row
    // enters both together (in `writeGround`, new to the ground) and leaves
    // both together (sampled, off the ground or removed); joining the queue
    // again (a new span, a refresh, waiting for the surface) does not enter
    // it in `unsampled`. After that early stop, queued rows whose row is
    // gone or whose height mode is none are left for a later frame's walk to
    // drop: only set membership waits, nothing drawn changes.
    const grounded = new Set();
    const groundQueue = new Set();
    const unsampled = new Set();
    const groundKeys = new Map();
    let groundRefreshedAt = -Infinity;
    let tilesWereLoaded = false;

    // A row's segment ends as `spanOf` writes them, reused (the set copies
    // them).
    const spanFrom = { x: 0, y: 0, z: 0 };
    const spanTo = { x: 0, y: 0, z: 0 };

    /** The two ends of a row's segment, ECEF, in `spanFrom` and `spanTo`. */
    function spanOf(row, item) {
      const motion = can('motionSegments') ? item.motion : undefined;
      let t0 = 0;
      let t1 = 0;
      if (motion?.kind === 'lerp') {
        t0 = tauOf(motion.t0);
        t1 = Math.max(tauOf(motion.t1), t0 + LERP_STEP_MS / 1000);
      } else if (motion?.kind === 'arc') {
        const t = tauOf(motion.t0);
        t0 = t + motion.minDtS;
        t1 = t + motion.maxDtS;
      }
      set.position(row, t0, spanFrom);
      set.position(row, t1, spanTo);
    }

    /** A row's ground mode and segment ends, queued to sample when new. */
    function writeGround(row, item) {
      const mode = GROUND_MODES[item.height] ?? ICON_GROUND_NONE;
      if (mode === ICON_GROUND_NONE) {
        if (grounded.delete(item.id)) {
          set.setGround(row, ICON_GROUND_NONE);
          set.setGroundHeights(row, 0, 0);
          groundQueue.delete(item.id);
          unsampled.delete(item.id);
          groundKeys.delete(item.id);
        }
        return;
      }
      spanOf(row, item);
      if (!grounded.has(item.id)) {
        grounded.add(item.id);
        unsampled.add(item.id);
      }
      let key = groundKeys.get(item.id);
      if (key && sameGroundKey(key, mode, spanFrom, spanTo)) return;
      if (!key) groundKeys.set(item.id, (key = createGroundKey()));
      writeGroundKey(key, mode, spanFrom, spanTo);
      set.setGround(row, mode, spanFrom, spanTo);
      groundQueue.add(item.id);
    }

    // A row's segment ends and ground heights as read, reused (sampling's
    // apart from `onGround`'s, which a sampled frame could reach); and the
    // rows taking the terrain for now, queued again after the frame's
    // sampling.
    const sampleEnds = [
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 0 },
    ];
    const sampleHeights = [0, 0];
    const onEnds = [
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 0 },
    ];
    const onHeights = [0, 0];
    const later = [];

    /**
     * Sample the ground under the row of `id` from `budget`, or leave it
     * queued: whether its ground changed.
     */
    function groundRow(id, surface, budget) {
      const row = set.row(id);
      if (row < 0 || set.groundMode(row) === ICON_GROUND_NONE) {
        groundQueue.delete(id);
        grounded.delete(id);
        unsampled.delete(id);
        groundKeys.delete(id);
        return false;
      }
      const from = set.groundSpan(row, sampleEnds)[0];
      const to = sampleEnds[1];
      const same = from.x === to.x && from.y === to.y && from.z === to.z;
      const ends = same ? 1 : 2;
      if (budget.ends < ends) return false;
      const drawn = surface && budget.surface >= ends;
      // Out of surface samples: a row never sampled takes the terrain
      // for now and waits; the rest wait as they stand.
      if (surface && !drawn && !unsampled.has(id)) return false;
      groundQueue.delete(id);
      if (surface && !drawn) later.push(id);
      budget.ends -= ends;
      if (drawn) budget.surface -= ends;
      const h0 = groundHeight(from, drawn) ?? 0;
      const h1 = same ? h0 : (groundHeight(to, drawn) ?? 0);
      unsampled.delete(id);
      set.groundHeights(row, sampleHeights);
      if (
        sampleHeights[0] === Math.fround(h0) &&
        sampleHeights[1] === Math.fround(h1)
      )
        return false;
      set.setGroundHeights(row, h0, h1);
      return true;
    }

    /**
     * `p` on a clamped row's ground, as its shader puts it: the ground
     * between the heights under its segment's ends, by how far along it is.
     */
    function onGround(row, p) {
      const from = set.groundSpan(row, onEnds)[0];
      const to = onEnds[1];
      set.groundHeights(row, onHeights);
      const g0 = onHeights[0];
      const g1 = onHeights[1];
      const sx = to.x - from.x;
      const sy = to.y - from.y;
      const sz = to.z - from.z;
      const spanSq = sx * sx + sy * sy + sz * sz;
      const along =
        spanSq > 0
          ? Math.min(
              1,
              Math.max(
                0,
                ((p.x - from.x) * sx +
                  (p.y - from.y) * sy +
                  (p.z - from.z) * sz) /
                  spanSq,
              ),
            )
          : 0;
      const ground = g0 + (g1 - g0) * along;
      const carto = Cesium.Cartographic.fromCartesian(
        Cesium.Cartesian3.fromElements(p.x, p.y, p.z, groundAt),
        undefined,
        groundCarto,
      );
      if (!carto) return p;
      const height =
        set.groundMode(row) === ICON_GROUND_CLAMP
          ? ground
          : carto.height + ground;
      const c = Cesium.Cartesian3.fromRadians(
        carto.longitude,
        carto.latitude,
        height,
      );
      return { x: c.x, y: c.y, z: c.z };
    }

    const groundAt = new Cesium.Cartesian3();
    const groundCarto = new Cesium.Cartographic();
    /**
     * The ground's height under `p`: the drawn surface when `surface`
     * (else, or where it has none, the loaded terrain, but for `clampTo:
     * 'tiles'`); null where neither answers.
     */
    function groundHeight(p, surface) {
      Cesium.Cartesian3.fromElements(p.x, p.y, p.z, groundAt);
      const carto = Cesium.Cartographic.fromCartesian(
        groundAt,
        undefined,
        groundCarto,
      );
      if (!carto) return null;
      const heights = heightsFor(scene);
      if (surface) {
        const h = heights.now(carto);
        if (h !== null) return h;
      }
      if (spec.clampTo === 'tiles') return null;
      return heights.now(carto, { against: 'terrain' });
    }

    /** Let go of the last row `along` and `groundView` were filled from. */
    function releaseRowViews() {
      along.pos = along.course = along.motion = along.courseGlide = undefined;
      groundView.id = groundView.height = groundView.motion = undefined;
    }

    function removeRowState(id) {
      releaseRowViews();
      set.remove(id);
      moved.delete(id);
      written.delete(id);
      drawn.delete(id);
      looks.delete(id);
      held.delete(id);
      grounded.delete(id);
      groundQueue.delete(id);
      unsampled.delete(id);
      groundKeys.delete(id);
      setRowSheet(id, -1);
    }

    /** Bring the rows in line with every item. */
    function sync() {
      fresh = false;
      confirmedClear();
      columnIds = null;
      // Every row is written anew.
      movingUntil = -Infinity;
      maxRadiusSquared = 0;
      written.clear();
      looks.clear();
      for (let row = set.count - 1; row >= 0; row--) {
        const id = set.idAt(row);
        if (!record.items.has(id)) removeRowState(id);
      }
      if (held.size === 0) {
        stopHeld?.();
        stopHeld = null;
      }
      for (const item of record.items.values()) writeRow(item);
      releaseSheetResources();
    }

    /** Show or hide the row of `id` as its item and the clusters `ids` say. */
    function showClustered(id, ids) {
      const row = set.row(id);
      const item = record.items.get(id);
      if (row < 0 || !item) return;
      set.setShown(
        row,
        item.show !== false && displayable(item.displayRange) && !ids.has(id),
      );
    }

    const api = {
      host,
      set,
      sync,
      /** Release atlas listeners, pending held looks and GPU resources when this set goes. */
      dispose() {
        disposed = true;
        maxRadiusSquared = 0;
        clearHeld();
        rowSheet.clear();
        sheetCounts[0] = 0;
        sheetCounts[1] = 0;
        sheetDropped = false;
        record.sheets = null;
        written.clear();
        moved.clear();
        drawn.clear();
        releaseRowViews();
        looks.clear();
        confirmedClear();
        grounded.clear();
        groundQueue.clear();
        unsampled.clear();
        groundKeys.clear();
        if (!host.isDestroyed?.()) host.releaseGpuResources();
        if (record.gpu === api) record.gpu = null;
      },
      /** Whether an item would write the look its row was written with. */
      drawsLook(item) {
        const look = looks.get(item.id);
        if (sameLook(look, item)) {
          look.confirmedItem = item;
          look.confirmedAt = confirmStamp;
          return true;
        }
        if (look !== undefined) look.confirmedItem = null;
        return false;
      },
      /** Rows for these items, already in the record's. */
      write(items) {
        try {
          if (fresh) return sync();
          columnIds = null;
          // By index: an iterator per item is a frame's garbage.
          for (let i = 0; i < items.length; i++) {
            const item = items[i];
            // Handed over again: it moves as its item says.
            const own = moved.get(item.id);
            if (own) own.active = false;
            writeRow(record.items.get(item.id) ?? item);
          }
          releaseSheetResources();
        } finally {
          confirmedClear();
        }
      },
      /** Every row's item was replaced (`set`): none moves by a move given. */
      replaced() {
        moved.clear();
      },
      /**
       * Move rows by their motion alone (the contract's `moveIcons`): each
       * id's row, if there is one, its look as it is. False when every row is
       * to be written anew first.
       */
      move(count, at, onMoved = null) {
        if (fresh) return false;
        // As after any write but columns: the next columns are read whole.
        columnIds = null;
        for (let k = 0; k < count; k++) {
          const move = at(k);
          const row = set.row(move.id);
          if (row < 0) continue;
          // Taken once, into what the row is drawn from (`drawn`), which
          // is then its move too: `writeMoving` below copies nothing.
          let own = drawn.get(move.id);
          if (!own) drawn.set(move.id, (own = createMoved(move.id)));
          if (moved.get(move.id) !== own) moved.set(move.id, own);
          takeMove(own, move);
          own.active = true;
          // Its next item write compares with nothing, so writes it.
          written.delete(move.id);
          writeMoving(row, own);
          const item = record.items.get(move.id);
          if (item) writeGround(row, groundOf(item, own));
          onMoved?.(move.id);
        }
        return true;
      },
      /** Rows of items gone from the record's. */
      drop(ids) {
        if (fresh) return sync();
        columnIds = null;
        for (const id of ids) removeRowState(id);
        if (held.size === 0) {
          stopHeld?.();
          stopHeld = null;
        }
        if (record.items.size === 0 || set.count === 0) {
          movingUntil = -Infinity;
          maxRadiusSquared = 0;
        }
        releaseSheetResources();
      },
      /**
       * Columns as rows, as the contract's `Columns`: each column's value
       * merged into its row's item (added when it has none), and the rows
       * not in `ids` removed.
       */
      columns(columns) {
        confirmedClear();
        if (fresh) sync();
        // The ids as strings, compared with the last columns' where they
        // are read: made anew only when they differ.
        const given = columns.ids;
        const n = given.length;
        let same = columnIds !== null && columnIds.length === n;
        for (let i = 0; same && i < n; i++)
          if (String(given[i]) !== columnIds[i]) same = false;
        const ids = same ? columnIds : given.map(String);
        if (!same) {
          const keep = new Set(ids);
          for (const id of [...record.items.keys()])
            if (!keep.has(id)) {
              record.items.delete(id);
              removeRowState(id);
            }
          if (held.size === 0) {
            stopHeld?.();
            stopHeld = null;
          }
        }
        let runs;
        if (same && columns.dirty) runs = columns.dirty;
        else {
          // One run of them all, kept: read at once by the caller.
          wholeRun.start = 0;
          wholeRun.end = n - 1;
          runs = wholeRuns;
        }
        const {
          positions: p,
          courses,
          shown,
          scales,
          alphas,
          colors,
          meta,
        } = columns;
        // Neither moved nor turned: segments and course easing stay.
        const motion = Boolean(p || courses);
        for (let r = 0; r < runs.length; r++) {
          const run = runs[r];
          for (
            let i = Math.max(0, run.start);
            i <= Math.min(n - 1, run.end);
            i++
          ) {
            const id = ids[i];
            const was = record.items.get(id);
            // Moved since its item: it moves as it was moved.
            const own = moved.get(id);
            let item;
            if (was !== undefined && columnItems.has(was) && !own?.active)
              // An item these columns made before: written again in place
              // (no one else holds it to change), where a copy of it would
              // be a row's garbage on every write.
              item = was;
            else {
              item = { ...(was ?? { id }) };
              columnItems.add(item);
              if (own?.active) {
                delete item.pos;
                delete item.course;
                delete item.motion;
                delete item.courseGlide;
                if (own.pos) item.pos = { ...own.pos };
                if (own.course !== undefined) item.course = own.course;
                if (own.motion) item.motion = segmentCopy(own.motion);
                if (own.courseGlide) item.courseGlide = { ...own.courseGlide };
                own.active = false;
              }
            }
            if (p) {
              const pos = item.pos;
              if (pos !== undefined && columnPoints.has(pos)) {
                // Each number written only when it changed: written, it is
                // boxed into a new one.
                const x = p[i * 3];
                const y = p[i * 3 + 1];
                const z = p[i * 3 + 2];
                if (differs(pos.x, x)) pos.x = x;
                if (differs(pos.y, y)) pos.y = y;
                if (differs(pos.z, z)) pos.z = z;
              } else {
                const made = { x: p[i * 3], y: p[i * 3 + 1], z: p[i * 3 + 2] };
                columnPoints.add(made);
                item.pos = made;
              }
            }
            if (courses) {
              const course = courses[i];
              if (item !== was || differs(item.course, course))
                item.course = course;
            }
            if (shown) item.show = shown[i] !== 0;
            if (scales) {
              const scale = scales[i];
              if (item !== was || differs(item.scale, scale))
                item.scale = scale;
            }
            if (alphas) {
              const alpha = alphas[i];
              if (item !== was || differs(item.alpha, alpha))
                item.alpha = alpha;
            }
            if (colors) {
              let color = item.color;
              if (color === undefined || !columnColors.has(color)) {
                color = [0, 0, 0, 0];
                columnColors.add(color);
                item.color = color;
              }
              for (let k = 0; k < 4; k++) color[k] = colors[i * 4 + k] / 255;
            }
            if (meta) item.meta = meta[i];
            if (item !== was) record.items.set(id, item);
            writeRow(item, motion);
          }
        }
        columnIds = ids;
        if (set.count === 0) maxRadiusSquared = 0;
        releaseSheetResources();
        // The index runs written: what the columns changed.
        return runs;
      },
      /**
       * After `setOptions`: the cull lift follows `horizonCull`, and every
       * row recedes while the set does.
       */
      restyle() {
        for (let row = 0; row < set.count; row++) {
          set.setFlag(row, ICON_CULL_LIFT, spec.horizonCull === true);
          set.setFlag(row, ICON_RECEDES, Boolean(spec.recede));
        }
      },
      /** Rewrite the rows drawing from atlas `id`. */
      reatlas(id) {
        const drawing = [];
        for (const item of record.items.values())
          if (
            item.image?.atlas === id ||
            item.image?.fallback?.atlas === id ||
            item.imageLod?.near?.atlas === id
          )
            drawing.push(item);
        if (fresh) return sync();
        for (const item of drawing) writeRow(item, true, true);
      },
      /**
       * After a frame: sample the ground under clamped rows' segment ends,
       * from `budget` (`{ends, surface}`, spent). Whether a row's ground
       * changed.
       */
      ground(budget) {
        if (grounded.size === 0) return false;
        const loaded = scene.globe?.tilesLoaded === true;
        const now = Date.now();
        const clampTo = spec.clampTo ?? 'both';
        if (
          (loaded && !tilesWereLoaded) ||
          (clampTo !== 'terrain' &&
            now - groundRefreshedAt >= GROUND_REFRESH_MS)
        ) {
          for (const id of grounded) groundQueue.add(id);
          groundRefreshedAt = now;
        }
        tilesWereLoaded = loaded;
        const surface =
          clampTo !== 'terrain' && scene.sampleHeightSupported === true;
        let changed = false;
        // In the queue's order. Out of surface samples, the rows sampled
        // before all wait, so only those never sampled are taken: they stand
        // in the queue in `unsampled`'s order, and any before the row reached
        // were taken (or wait for two ends where one is left, as they still
        // do), so walking `unsampled` takes the rows the queue's rest would.
        for (const id of groundQueue) {
          if (budget.ends < 1 || (surface && budget.surface < 1)) break;
          if (groundRow(id, surface, budget)) changed = true;
        }
        if (surface && budget.surface < 1)
          for (const id of unsampled) {
            if (budget.ends < 1) break;
            if (groundRow(id, surface, budget)) changed = true;
          }
        for (const id of later) groundQueue.add(id);
        later.length = 0;
        return changed;
      },
      /**
       * The rows a cluster pass sees: each whose item is shown, where it
       * is drawn at `frameState`'s time (on its segment, on its ground),
       * with its item.
       */
      drawnRows(frameState) {
        const tau = set.seconds(clockTime(frameState));
        const out = [];
        for (let row = 0; row < set.count; row++) {
          const id = set.idAt(row);
          const item = record.items.get(id);
          if (!item || item.show === false || !displayable(item.displayRange))
            continue;
          const p = set.position(row, tau, { x: 0, y: 0, z: 0 });
          out.push({
            id,
            item,
            position: grounded.has(id) ? onGround(row, p) : p,
          });
        }
        return out;
      },
      /**
       * Where the row of `id` is drawn `aheadMs` after the motion clock's
       * time in `frameState` (now without one), on its ground when clamped;
       * null without a row.
       */
      drawnAt(id, aheadMs = 0, frameState = undefined) {
        const row = set.row(id);
        if (row < 0) return null;
        const tau = set.seconds(clockTime(frameState)) + aheadMs / 1000;
        const p = set.position(row, tau, { x: 0, y: 0, z: 0 });
        return grounded.has(id) ? onGround(row, p) : p;
      },
      /** Hide the rows of `ids` (in clusters); show the rest again. */
      setClustered(ids) {
        const before = clustered;
        clustered = ids;
        // The rows in one of the two only: those leaving a cluster, then
        // those joining one (no union made).
        for (const id of before) if (!ids.has(id)) showClustered(id, ids);
        for (const id of ids) if (!before.has(id)) showClustered(id, ids);
      },
      /** Whether rows still move at the motion clock's time in `frameState`. */
      moving(frameState) {
        return set.count > 0 && msOf(clockTime(frameState)) < movingUntil;
      },
      /** Whether a live-clock row is still moving: frames should keep coming. */
      animating() {
        // A set whose owner asks for its frames (`frames: 'owner'`) is not
        // kept drawing by its moving rows.
        if (
          spec.motionClock?.kind === 'scene' ||
          spec.motionClock?.frames === 'owner' ||
          spec.show === false
        )
          return false;
        return set.count > 0 && clockMs() < movingUntil;
      },
      /** The images shown rows draw: `failed`, `loading` or `settled`. */
      imageState() {
        const firstViews = host.viewsState(0);
        const secondViews = host.viewsState(1);
        let loading = false;
        for (let row = 0; row < set.count; row++) {
          if (!set.shown(row)) continue;
          if (set.flags(row) & ICON_VIEWS) {
            const views =
              set.flags(row) & ICON_VIEWS_SECOND ? secondViews : firstViews;
            // A view row waits on its sheet. Once it fails, the fallback decides.
            if (views === 'ready') continue;
            if (views === 'loading') {
              loading = true;
              continue;
            }
            const fallback = set.imageNear(row);
            if (fallback < 0 || iconAtlas.failed(fallback)) return 'failed';
            if (!iconAtlas.ready(fallback)) loading = true;
            continue;
          }
          for (const slot of [set.imageFar(row), set.imageNear(row)]) {
            if (slot < 0) continue;
            if (iconAtlas.failed(slot)) return 'failed';
            if (!iconAtlas.ready(slot)) loading = true;
          }
          // A row keeping its last image while a newer one loads.
          if (held.has(set.idAt(row))) loading = true;
        }
        return loading ? 'loading' : 'settled';
      },
    };
    return api;
  }

  /**
   * Ensure every atlas image needed by `items` has a slot in `iconAtlas` and
   * report whether all slots are `'ready'`, `'loading'`, or `'failed'`. Used
   * before promoting a populated BillboardCollection so unrelated badges never
   * blank while cold SVG data URLs decode or vanish if an atlas load fails.
   * @returns {'ready'|'loading'|'failed'}
   */
  function warmImages(record, items) {
    if (
      typeof Image === 'undefined' ||
      (typeof document === 'undefined' &&
        typeof OffscreenCanvas === 'undefined')
    )
      return 'ready';
    let loading = false;
    const warmOne = (image, item) => {
      const resolved = imageOf(record, image);
      if (resolved === undefined) return 'ready';
      const key = resolveImage(resolved);
      if (key === null) return 'ready';
      const url = key.url;
      const px = rasterPxOf(key.px, item);
      const slot = iconAtlas.slot(url, px, resolved?.canvas);
      if (iconAtlas.failed(slot)) return 'failed';
      return iconAtlas.ready(slot) ? 'ready' : 'loading';
    };
    for (const item of items) {
      if (isViewRef(item.image)) {
        if (item.image.fallback !== undefined) {
          const state = warmOne(item.image.fallback, item);
          if (state === 'failed') return 'failed';
          if (state === 'loading') loading = true;
        }
        continue;
      }
      const s0 = warmOne(item.image, item);
      if (s0 === 'failed') return 'failed';
      if (s0 === 'loading') loading = true;
      if (item.imageLod) {
        const s1 = warmOne(item.imageLod.near, item);
        if (s1 === 'failed') return 'failed';
        if (s1 === 'loading') loading = true;
      }
    }
    return loading ? 'loading' : 'ready';
  }

  /** A frame's ground samples, shared by the port's GPU icon sets. */
  const groundBudget = () => ({
    ends: GROUND_SAMPLES_PER_FRAME,
    surface: SURFACE_SAMPLES_PER_FRAME,
  });

  return {
    wants,
    needs,
    prefers,
    drawable,
    check,
    warmImages,
    onAtlasChange: (listener) => iconAtlas.onChange(listener),
    attach,
    groundBudget,
  };
}
