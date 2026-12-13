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
import { blobUrl, toCartesian } from './common.js';
import { isViewRef } from '../../data/viewSheet.js';
import { heightsFor } from './heights.js';
import { hypot3 } from '../../geo/vector.js';

/** The capabilities GPU icon sets bring. */
const GPU_ICON_CAPABILITIES = Object.freeze([
  'columns',
  'motionSegments',
  'courseGlide',
]);

/**
 * GPU icon sets also offer `viewSheets` and `iconTrueSize` except on WebGL 1,
 * where a set drawing views or true-size sprites could not read its rows'
 * display range, fade and offset.
 * @param {object} [scene] A Cesium scene; none (a test's) is taken as WebGL 2.
 */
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
/** Maximum ground-queue row visits per frame across all sets. */
const GROUND_VISITS_PER_FRAME = 256;
/** Of those, how many also sample the drawn surface (each draws a view). */
const SURFACE_SAMPLES_PER_FRAME = 8;
/** Maximum surface-only refresh visits per frame across all sets. */
const SURFACE_VISITS_PER_FRAME = 16;
/** Consecutive budget-skip visits before stopping a queue scan for this frame. */
const MAX_BUDGET_SKIPS = 8;
/** How often rows clamped to more than terrain are sampled again, ms. */
const GROUND_REFRESH_MS = 5000;

/** Whether two positions (ECEF `{x,y,z}` / Cartesian3 or `{lon,lat,height}`) are equal. */
function samePos(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  if ('x' in a && 'x' in b) return a.x === b.x && a.y === b.y && a.z === b.z;
  return sameValue(a, b);
}

function copyPos(pos) {
  if (!pos) return undefined;
  return 'x' in pos ? { x: pos.x, y: pos.y, z: pos.z } : { ...pos };
}

function sameMotionObject(a, b) {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'hold':
      return a.courseDeg === b.courseDeg;
    case 'lerp':
      return (
        a.t0 === b.t0 &&
        a.t1 === b.t1 &&
        a.course0Deg === b.course0Deg &&
        a.courseSlopeDeg === b.courseSlopeDeg &&
        samePos(a.from, b.from) &&
        samePos(a.to, b.to)
      );
    case 'arc':
      return (
        a.t0 === b.t0 &&
        a.minDtS === b.minDtS &&
        a.maxDtS === b.maxDtS &&
        a.speedMps === b.speedMps &&
        a.trackDeg === b.trackDeg &&
        a.turnRateDps === b.turnRateDps &&
        a.climbMps === b.climbMps &&
        samePos(a.fix, b.fix)
      );
    default:
      return sameValue(a, b);
  }
}

function copyMotion(motion) {
  if (!motion) return undefined;
  const out = { ...motion };
  if (motion.from && typeof motion.from === 'object')
    out.from = copyPos(motion.from);
  if (motion.to && typeof motion.to === 'object') out.to = copyPos(motion.to);
  if (motion.fix && typeof motion.fix === 'object')
    out.fix = copyPos(motion.fix);
  return out;
}

function sameGlide(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.fromCourseDeg === b.fromCourseDeg &&
    a.t0 === b.t0 &&
    a.rateDps === b.rateDps
  );
}

/** What a row's segment and course easing are written from. */
function motionOf(item) {
  return {
    pos: copyPos(item.pos),
    course: item.course,
    motion: copyMotion(item.motion),
    courseGlide: item.courseGlide ? { ...item.courseGlide } : undefined,
  };
}

/** Whether `item` writes the same segment and course easing as snapshot `prev`. */
function sameMotion(prev, item) {
  return (
    prev !== undefined &&
    prev.course === item.course &&
    samePos(prev.pos, item.pos || undefined) &&
    sameMotionObject(prev.motion, item.motion || undefined) &&
    sameGlide(prev.courseGlide, item.courseGlide || undefined)
  );
}

/** Whether a value is an array or a typed array, read by value. */
const listLike = (value) =>
  Array.isArray(value) ||
  (ArrayBuffer.isView(value) && !(value instanceof DataView));

/** Whether a value is a plain object (not an array, a blob, a canvas). */
function plainObject(value) {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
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
    for (let i = 0; i < a.length; i++) if (!sameValue(a[i], b[i])) return false;
    return true;
  }
  if (listLike(b) || !plainObject(a) || !plainObject(b)) return false;
  let keys = 0;
  for (const key in a) {
    if (!Object.hasOwn(b, key) || !sameValue(a[key], b[key])) return false;
    keys++;
  }
  for (const key in b) if (Object.hasOwn(b, key)) keys--;
  return keys === 0;
}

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

/**
 * What a row's look is written from: every field of an item a write reads
 * but where it is and how it moves (`pos`, `course`, `motion`,
 * `courseGlide`), whether it shows (`show`) and its focus, which every write
 * writes. Copies, so an item changed in place is seen as changed.
 */
function lookOf(item) {
  return {
    image: copyValue(item.image),
    imageLod: copyValue(item.imageLod),
    size: copyValue(item.size),
    scale: item.scale,
    alpha: item.alpha,
    color: copyValue(item.color),
    scaleByDistance: copyValue(item.scaleByDistance),
    rotationMode: item.rotationMode,
    rotation: item.rotation,
    alignedAxis: copyValue(item.alignedAxis),
    pickProxy: copyValue(item.pickProxy),
    disableDepthTest: item.disableDepthTest,
    trueSizeM: item.trueSizeM,
    dissolve: copyValue(item.dissolve),
    tintToModel: item.tintToModel,
    alignGroundPlane: item.alignGroundPlane,
    pixelOffset: copyValue(item.pixelOffset),
    offsetScalesByDistance: item.offsetScalesByDistance,
    anchor: item.anchor,
    fadeByDistance: copyValue(item.fadeByDistance),
    displayRange: copyValue(item.displayRange),
    height: item.height,
  };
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

/** Entry- and byte-bounded LRU cache backed by Map insertion order. */
function createByteLru({ maxEntries, maxBytes }) {
  const map = new Map();
  let totalBytes = 0;
  return {
    get(key) {
      const entry = map.get(key);
      if (entry === undefined) return undefined;
      map.delete(key);
      map.set(key, entry);
      return entry.value;
    },
    set(key, value, bytes) {
      if (bytes > maxBytes) return;
      const prev = map.get(key);
      if (prev !== undefined) {
        totalBytes -= prev.bytes;
        map.delete(key);
      }
      while (
        map.size > 0 &&
        (map.size >= maxEntries || totalBytes + bytes > maxBytes)
      ) {
        const oldestKey = map.keys().next().value;
        const oldest = map.get(oldestKey);
        map.delete(oldestKey);
        totalBytes -= oldest.bytes;
      }
      map.set(key, { value, bytes });
      totalBytes += bytes;
    },
  };
}

const SVG_CACHE_MAX_ENTRIES = 512;
const SVG_CACHE_MAX_BYTES = 4 * 1024 * 1024;
/** SVG URLs' own raster sizes (px; null: none given), as parsed (LRU). */
const svgSizes = createByteLru({
  maxEntries: SVG_CACHE_MAX_ENTRIES,
  maxBytes: SVG_CACHE_MAX_BYTES,
});
/** Raw SVG strings -> `{ url, intrinsicPx }` (LRU), shared across fresh `{ svg }` wrappers. */
const svgSources = createByteLru({
  maxEntries: SVG_CACHE_MAX_ENTRIES,
  maxBytes: SVG_CACHE_MAX_BYTES,
});
/** `{ svg }` object -> `{ svg, resolved }`, checked against `.svg` so in-place mutation is safe. */
const svgObjects = new WeakMap();

const SVG_DATA_URL_RE = /^data:image\/svg\+xml[;,]/i;
const BASE64_SUFFIX_RE = /;base64$/i;
const XML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const SVG_ROOT_RE = /<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/i;
const SVG_WIDTH_RE = /\swidth\s*=\s*["']\s*([0-9]*\.?[0-9]+)\s*(px)?\s*["']/i;
const SVG_HEIGHT_RE = /\sheight\s*=\s*["']\s*([0-9]*\.?[0-9]+)\s*(px)?\s*["']/i;

/**
 * The largest an SVG is rasterised at its own size (px): past it, at this,
 * so an icon exported at 1024 px still packs.
 */
const MAX_OWN_RASTER_PX = 256;

/** Parse an SVG document's root `width` and `height` (px / unitless), capped. */
function parseSvgTextPx(text) {
  const root = SVG_ROOT_RE.exec(text.replace(XML_COMMENT_RE, ''))?.[0] ?? '';
  if (!root) return null;
  const wm = SVG_WIDTH_RE.exec(root);
  const hm = SVG_HEIGHT_RE.exec(root);
  const width = wm ? Number(wm[1]) : NaN;
  const height = hm ? Number(hm[1]) : NaN;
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
  if (typeof url !== 'string') return null;
  const first = url.charCodeAt(0);
  if ((first !== 100 && first !== 68) || !SVG_DATA_URL_RE.test(url))
    return null;
  let px = svgSizes.get(url);
  if (px !== undefined) return px;
  px = null;
  try {
    const comma = url.indexOf(',');
    if (comma >= 0) {
      const body = url.slice(comma + 1);
      const text = BASE64_SUFFIX_RE.test(url.slice(0, comma))
        ? atob(body)
        : decodeURIComponent(body);
      px = parseSvgTextPx(text);
    }
  } catch {
    // Not decodable: drawn at the item's size.
  }
  svgSizes.set(url, px, url.length * 2);
  return px;
}

/** Resolve an `{ svg }` image wrapper to `{ url, intrinsicPx }`, caching by wrapper & raw SVG. */
function resolveSvgObject(image) {
  const svg = image.svg;
  const cached = svgObjects.get(image);
  if (cached !== undefined && cached.svg === svg) return cached.resolved;
  let resolved = svgSources.get(svg);
  if (resolved === undefined) {
    const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    const intrinsicPx = parseSvgTextPx(svg);
    resolved = { url, intrinsicPx };
    svgSources.set(svg, resolved, (svg.length + url.length) * 2);
    svgSizes.set(url, intrinsicPx, url.length * 2);
  }
  svgObjects.set(image, { svg, resolved });
  return resolved;
}

const resolvedImageScratch = { url: null, intrinsicPx: null };

/**
 * Resolve an image spec (URL, `{ svg }`, `{ blob }`, `{ canvas, key }`) into
 * `{ url, intrinsicPx }` (reusing `out` to avoid per-call allocations), or null.
 */
function resolveImage(image, out = resolvedImageScratch) {
  if (typeof image === 'string') {
    out.url = image;
    out.intrinsicPx = svgRasterPx(image);
    return out;
  }
  if (image && typeof image === 'object') {
    if (typeof image.svg === 'string') {
      const resolved = resolveSvgObject(image);
      out.url = resolved.url;
      out.intrinsicPx = resolved.intrinsicPx;
      return out;
    }
    if (image.blob) {
      out.url = blobUrl(image.blob);
      out.intrinsicPx = null;
      return out;
    }
    if (image.canvas && typeof image.key === 'string') {
      out.url = `\u0000key\u0000${image.key}`;
      out.intrinsicPx = null;
      return out;
    }
  }
  return null;
}

/** Scratch Date/GregorianDate reused to convert epoch ms <-> JulianDate without allocating. */
const scratchDate = new Date(0);
const scratchGregorian = new Cesium.GregorianDate();

function julianFromMs(ms, result) {
  scratchDate.setTime(ms);
  return Cesium.JulianDate.fromDate(scratchDate, result);
}

function julianToMs(julianDate) {
  const g = Cesium.JulianDate.toGregorianDate(julianDate, scratchGregorian);
  const second = g.isLeapSecond ? g.second - 1 : g.second;
  return Date.UTC(
    g.year,
    g.month - 1,
    g.day,
    g.hour,
    g.minute,
    second,
    g.millisecond,
  );
}

/** The square raster size an image takes for an item, given its intrinsic SVG size. */
function rasterPxFrom(intrinsicPx, item) {
  if (intrinsicPx !== null) return intrinsicPx;
  const [width = 0, height = 0] = item.size ?? [];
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
  function check(items, spec = {}, record = null) {
    // Atlas slots these items would take anew: they must all fit.
    const fresh = new Set();
    // The sheets the set currently draws views from: its active record slots,
    // then these items' in turn, at most MAX_SET_SHEETS.
    let sheets = record?.sheets ? record.sheets.filter(Boolean) : null;
    for (const item of items) {
      // A row's look as written was checked when it was written.
      if (record?.gpu?.drawsLook(item)) continue;
      const refuse = (what) => {
        throw new Error(`the Cesium renderer's GPU icons have no ${what}`);
      };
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
      for (const given of [
        // A view is not in the atlas; the image it falls back to is.
        isViewRef(item.image) ? item.image.fallback : item.image,
        item.imageLod?.near,
      ]) {
        if (given === undefined) continue;
        // An atlas slot as what it holds now (none yet draws once it does).
        const image =
          typeof given?.atlas === 'string' ? peekImage(given) : given;
        const info = image === undefined ? null : resolveImage(image);
        if (image !== undefined && info === null)
          throw new TypeError(
            'an image is a URL, SVG, blob, keyed canvas or atlas slot',
          );
        if (info !== null) {
          const url = info.url;
          const px = rasterPxFrom(info.intrinsicPx, item);
          if (!iconAtlas.has(url, px)) fresh.add(`${px}|${url}`);
        }
      }
    }
    // As many as this scene's context addresses (all of them on WebGL 2).
    const room = Math.min(MAX_ICON_SLOTS, contextIconSlots(scene.context));
    if (iconAtlas.size + fresh.size > room)
      throw new Error(
        `the Cesium renderer's GPU icons have no room for ${fresh.size} more images (at most ${room} in all)`,
      );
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
    // The motion clock's time now, and in the frame being drawn.
    function clockTime(frameState, result = scratch) {
      const clock = spec.motionClock;
      if (clock?.kind === 'scene') {
        const source = frameState?.time ?? scene.frameState?.time;
        return source
          ? Cesium.JulianDate.clone(source, result)
          : julianFromMs(Date.now(), result);
      }
      return Cesium.JulianDate.addSeconds(
        julianFromMs(date ? date() : Date.now(), result),
        -(clock?.delayMs ?? 0) / 1000,
        result,
      );
    }
    // Its epoch starts at the clock, and the primitive keeps it near it.
    const set = createIconSet({ epoch: clockTime() });
    const msScratch = new Cesium.JulianDate();
    const tauOf = (ms) => set.seconds(julianFromMs(ms, msScratch));
    const host = new IconSetPrimitive({
      set,
      renderTime: (frameState) => clockTime(frameState, renderScratch),
      requestRender: () => requestRender(`icons:${spec.id}`),
      cull: () => spec.horizonCull === true,
      positionBoundsPaddingPx: () => spec.positionBoundsPaddingPx,
      recede: () => spec.recede,
      translucent: () => spec.blend === 'translucent',
      blend: () => spec.blend,
      drawOrder: () => spec.drawOrder ?? 0,
      // The set's active sheets by index: only slots referenced by live rows.
      views: (index) => {
        const id = record.sheets?.[index];
        return !id ? null : (viewsOf(id) ?? null);
      },
      // Picked as the draw port's other items are: `{set, id, meta}` as
      // the item now is, hidden row by row for drill picks.
      pickObject: (id, _set, primitive) => ({
        primitive,
        id: {
          set: spec.id,
          id,
          get meta() {
            return record.items.get(id)?.meta;
          },
        },
      }),
    });
    record.atlases ??= new Set();
    // Until when (epoch ms on the motion clock) a row may still move or turn.
    let movingUntil = -Infinity;
    const clockMs = () => julianToMs(clockTime());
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
    // What each row's look was last written from, by id.
    const looks = new Map();
    // The items `check` just found drawing their row's look, by id, until the
    // write that follows it: that write need not compare them again.
    const confirmed = new Map();
    // The ids of the last columns, while no other write came after them.
    let columnIds = null;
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
     * one of zero length stands upright).
     */
    function turnOf(item) {
      const {
        x = 0,
        y = 0,
        z = 0,
      } = (item.rotationMode === 'axis' && item.alignedAxis) || {};
      const length = hypot3(x, y, z);
      return {
        course: item.rotationMode === 'course',
        rotation:
          item.rotationMode === 'screen' || item.rotationMode === 'axis'
            ? (item.rotation ?? 0)
            : 0,
        x: length > 0 ? x / length : 0,
        y: length > 0 ? y / length : 0,
        z: length > 0 ? z / length : 0,
      };
    }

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
      const info = resolveImage(resolved);
      if (info !== null) {
        const url = info.url;
        const px = rasterPxFrom(info.intrinsicPx, item);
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

    /** Write a row's segment. */
    function writeMotion(row, item) {
      const seg = set.segments;
      const motion = can('motionSegments') ? item.motion : undefined;
      const pos = toCartesian(item.pos);
      switch (motion?.kind) {
        case 'lerp': {
          const t0 = tauOf(motion.t0);
          // Not after t0: a step 1 ms after it.
          const t1 = Math.max(tauOf(motion.t1), t0 + LERP_STEP_MS / 1000);
          writeLerpSegment(seg, row, {
            from: toCartesian(motion.from),
            to: toCartesian(motion.to),
            t0,
            t1,
            course0Deg: courseOf(item),
            courseSlopeDeg: motion.courseSlopeDeg ?? 0,
          });
          return;
        }
        case 'arc': {
          const t0 = tauOf(motion.t0);
          writeArcSegment(seg, row, {
            fix: toCartesian(motion.fix),
            t0,
            minDt: motion.minDtS,
            maxDt: motion.maxDtS,
            speedMps: motion.speedMps,
            trackDeg: motion.trackDeg,
            turnRateDps: motion.turnRateDps,
            climbMps: motion.climbMps ?? 0,
          });
          return;
        }
        default:
          writeHoldSegment(seg, row, pos, courseOf(item));
      }
    }

    /**
     * Draw an item as its row (added when it has none). With `motion` false
     * (a column change of neither position nor course) its segment and
     * course easing are kept as they are.
     */
    function writeRow(item, { motion = true, look = false } = {}) {
      let row = set.row(item.id);
      const added = row < 0;
      // A row whose look is as written (a seek replanning every vessel, a
      // fleet moving on) writes only where it is, how it moves, whether it
      // shows and its focus; `look` writes it all.
      const same =
        !added &&
        !look &&
        (confirmed.get(item.id) === item || sameLook(looks.get(item.id), item));
      if (same) {
        set.setFocus(row, item.focus ?? 1);
        writeShown(row, item);
        writeSegment(row, item, false, motion);
        writeGround(row, item);
        return;
      }
      looks.set(item.id, lookOf(item));
      if (added) row = set.add(item.id);
      const [width = 0, height = 0] = item.size ?? [];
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
        writeTurn(row, turnOf(item));
      } else {
        setRowSheet(item.id, -1);
        const far = slotOf(item.image, item);
        const near = item.imageLod ? slotOf(item.imageLod.near, item) : far;
        writeImageOrHold(
          row,
          item.id,
          {
            far,
            near,
            // A switch at 0 px or less is near at any size.
            switchPx: item.imageLod
              ? Math.max(item.imageLod.switchPx, 1e-3)
              : 0,
            width,
            height,
            turn: turnOf(item),
          },
          added,
        );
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
      set.setColor(row, toColor(item.color));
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
      writeSegment(row, item, added, motion);
      writeGround(row, item);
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
      // keeps its segment and course easing as they are without snapshotting.
      if (!added && sameMotion(written.get(item.id), item)) return;
      const from = motionOf(item);
      written.set(item.id, from);
      writeMotion(row, item);
      const activeMotion = can('motionSegments') ? from.motion : undefined;
      const glide = can('courseGlide') ? from.courseGlide : undefined;
      if (glide) {
        // A glide written with the offset the app reads, so a half turn goes
        // the way `iconMotion` says.
        writeCourseGlide(
          set.segments,
          row,
          glide.fromCourseDeg,
          tauOf(glide.t0),
          glide.rateDps,
          glideOffset(activeMotion, from.course, glide),
        );
      }
      const end = motionEndsAt({ motion: activeMotion, courseGlide: glide });
      set.segmentWritten(row);
      if (end > movingUntil) movingUntil = end;
    }

    // Clamped rows by id, split into initial samples (new or moved rows that
    // may take a terrain fallback when surface budget is spent) and refresh
    // samples (terrain fallbacks awaiting surface, reveal/refinement/periodic).
    const grounded = new Set();
    const initialQueue = new Set();
    const refreshQueue = new Set();
    const groundKeys = new Map();
    let groundRefreshedAt = -Infinity;
    let tilesWereLoaded = false;
    let surfaceWasSupported = false;
    let wasHidden = false;
    let groundRefreshPending = false;
    let lastClampTo = spec.clampTo ?? 'both';
    const spanFromScratch = { x: 0, y: 0, z: 0 };
    const spanToScratch = { x: 0, y: 0, z: 0 };
    const groundSpanScratch = [
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 0 },
    ];
    const groundHeightsScratch = [0, 0];

    /** The two ends of a row's segment, ECEF (into scratch objects). */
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
      set.position(row, t0, spanFromScratch);
      set.position(row, t1, spanToScratch);
    }

    /** A row's ground mode and segment ends, queued to sample when new or moved. */
    function writeGround(row, item) {
      const mode = GROUND_MODES[item.height] ?? ICON_GROUND_NONE;
      if (mode === ICON_GROUND_NONE) {
        if (grounded.delete(item.id)) {
          set.setGround(row, ICON_GROUND_NONE);
          set.setGroundHeights(row, 0, 0);
          initialQueue.delete(item.id);
          refreshQueue.delete(item.id);
          groundKeys.delete(item.id);
        }
        return;
      }
      spanOf(row, item);
      const from = spanFromScratch;
      const to = spanToScratch;
      const key = `${mode}|${from.x}|${from.y}|${from.z}|${to.x}|${to.y}|${to.z}`;
      const isNew = !grounded.has(item.id);
      if (isNew) grounded.add(item.id);
      if (!isNew && groundKeys.get(item.id) === key) return;
      groundKeys.set(item.id, key);
      set.setGround(row, mode, from, to);
      initialQueue.add(item.id);
      refreshQueue.delete(item.id);
    }

    /**
     * `p` on a clamped row's ground, as its shader puts it: the ground
     * between the heights under its segment's ends, by how far along it is.
     */
    function onGround(row, p) {
      const [from, to] = set.groundSpan(row);
      const [g0, g1] = set.groundHeights(row);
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

    function removeRowState(id) {
      set.remove(id);
      written.delete(id);
      looks.delete(id);
      held.delete(id);
      grounded.delete(id);
      initialQueue.delete(id);
      refreshQueue.delete(id);
      groundKeys.delete(id);
      setRowSheet(id, -1);
    }

    /** Drain one ground queue under shared sample and visit budgets, rotating skipped rows. */
    function drainGroundQueue(queue, isInitial, surface, budget) {
      if (queue.size === 0) return false;
      if (
        !isInitial &&
        surface &&
        (budget.surface < 1 || budget.surfaceVisits < 1)
      )
        return false;
      if (budget.ends < 1 || budget.visits < 1) return false;
      let changed = false;
      let remaining = queue.size;
      let skips = 0;
      while (remaining > 0 && budget.ends >= 1 && budget.visits >= 1) {
        if (
          !isInitial &&
          surface &&
          (budget.surface < 1 || budget.surfaceVisits < 1)
        )
          break;
        const id = queue.values().next().value;
        remaining--;
        budget.visits--;
        if (!isInitial && surface) budget.surfaceVisits--;
        const row = set.row(id);
        if (row < 0 || set.groundMode(row) === ICON_GROUND_NONE) {
          queue.delete(id);
          grounded.delete(id);
          initialQueue.delete(id);
          refreshQueue.delete(id);
          groundKeys.delete(id);
          continue;
        }
        const [from, to] = set.groundSpan(row, groundSpanScratch);
        const same = from.x === to.x && from.y === to.y && from.z === to.z;
        const ends = same ? 1 : 2;
        const drawn = surface && budget.surface >= ends;
        if (budget.ends < ends || (!isInitial && surface && !drawn)) {
          queue.delete(id);
          queue.add(id);
          skips += 1;
          if (skips >= MAX_BUDGET_SKIPS) break;
          continue;
        }
        skips = 0;
        queue.delete(id);
        if (isInitial && surface && !drawn) refreshQueue.add(id);
        budget.ends -= ends;
        if (drawn) {
          budget.surface -= ends;
          if (isInitial && budget.surfaceVisits > 0) budget.surfaceVisits--;
        }
        const h0 = groundHeight(from, drawn) ?? 0;
        const h1 = same ? h0 : (groundHeight(to, drawn) ?? 0);
        const [g0, g1] = set.groundHeights(row, groundHeightsScratch);
        if (g0 !== Math.fround(h0) || g1 !== Math.fround(h1)) {
          set.setGroundHeights(row, h0, h1);
          changed = true;
        }
      }
      return changed;
    }

    /** Bring the rows in line with every item. */
    function sync() {
      fresh = false;
      confirmed.clear();
      columnIds = null;
      // Every row is written anew.
      movingUntil = -Infinity;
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

    const api = {
      host,
      set,
      sync,
      /** Release atlas listeners, pending held looks and GPU resources when this set goes. */
      dispose() {
        disposed = true;
        clearHeld();
        rowSheet.clear();
        sheetCounts[0] = 0;
        sheetCounts[1] = 0;
        sheetDropped = false;
        record.sheets = null;
        written.clear();
        looks.clear();
        confirmed.clear();
        grounded.clear();
        initialQueue.clear();
        refreshQueue.clear();
        groundKeys.clear();
        groundRefreshPending = false;
        wasHidden = false;
        if (!host.isDestroyed?.()) host.releaseGpuResources();
        if (record.gpu === api) record.gpu = null;
      },
      /** Whether an item would write the look its row was written with. */
      drawsLook(item) {
        if (sameLook(looks.get(item.id), item)) {
          confirmed.set(item.id, item);
          return true;
        }
        confirmed.delete(item.id);
        return false;
      },
      /** Rows for these items, already in the record's. */
      write(items) {
        try {
          if (fresh) return sync();
          columnIds = null;
          for (const item of items) writeRow(record.items.get(item.id) ?? item);
          releaseSheetResources();
        } finally {
          confirmed.clear();
        }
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
        if (record.items.size === 0) movingUntil = -Infinity;
        releaseSheetResources();
      },
      /**
       * Columns as rows, as the contract's `Columns`: each column's value
       * merged into its row's item (added when it has none), and the rows
       * not in `ids` removed.
       */
      columns(columns) {
        confirmed.clear();
        if (fresh) sync();
        const ids = columns.ids.map(String);
        const n = ids.length;
        const same =
          columnIds !== null &&
          columnIds.length === n &&
          ids.every((id, i) => columnIds[i] === id);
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
        const runs =
          same && columns.dirty ? columns.dirty : [{ start: 0, end: n - 1 }];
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
        for (const run of runs)
          for (
            let i = Math.max(0, run.start);
            i <= Math.min(n - 1, run.end);
            i++
          ) {
            const id = ids[i];
            const item = { ...(record.items.get(id) ?? { id }) };
            if (p) item.pos = { x: p[i * 3], y: p[i * 3 + 1], z: p[i * 3 + 2] };
            if (courses) item.course = courses[i];
            if (shown) item.show = shown[i] !== 0;
            if (scales) item.scale = scales[i];
            if (alphas) item.alpha = alphas[i];
            if (colors)
              item.color = [0, 1, 2, 3].map((k) => colors[i * 4 + k] / 255);
            if (meta) item.meta = meta[i];
            record.items.set(id, item);
            writeRow(item, { motion });
          }
        columnIds = ids;
        releaseSheetResources();
      },
      /**
       * After `setOptions`: the cull lift follows `horizonCull`, every row
       * recedes while the set does, and a `clampTo` change invalidates ground.
       */
      restyle() {
        for (let row = 0; row < set.count; row++) {
          set.setFlag(row, ICON_CULL_LIFT, spec.horizonCull === true);
          set.setFlag(row, ICON_RECEDES, Boolean(spec.recede));
        }
        const nextClampTo = spec.clampTo ?? 'both';
        if (nextClampTo !== lastClampTo) {
          lastClampTo = nextClampTo;
          groundRefreshPending = true;
        }
      },
      /** Mark clamped rows for ground re-sampling on the next visible draw. */
      invalidateGround() {
        if (grounded.size > 0) groundRefreshPending = true;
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
        for (const item of drawing) writeRow(item, { look: true });
      },
      /**
       * After a frame: sample the ground under clamped rows' segment ends,
       * from `budget` (`{ends, surface, visits, surfaceVisits}`, spent).
       * Hidden sets suspend sampling and refresh on reveal. Returns whether a
       * row's ground changed.
       */
      ground(budget) {
        if (grounded.size === 0) return false;
        const visible =
          spec.show !== false && host.show !== false && set.show !== false;
        if (!visible) {
          wasHidden = true;
          return false;
        }
        const loaded = scene.globe?.tilesLoaded === true;
        const now = Date.now();
        const clampTo = spec.clampTo ?? 'both';
        const surface =
          clampTo !== 'terrain' && scene.sampleHeightSupported === true;
        let queueRefresh = false;
        if (wasHidden || groundRefreshPending) {
          wasHidden = false;
          groundRefreshPending = false;
          queueRefresh = true;
        }
        if (loaded && !tilesWereLoaded) queueRefresh = true;
        if (surface && !surfaceWasSupported) queueRefresh = true;
        if (groundRefreshedAt === -Infinity) {
          groundRefreshedAt = now;
        } else if (
          clampTo !== 'terrain' &&
          now - groundRefreshedAt >= GROUND_REFRESH_MS
        ) {
          queueRefresh = true;
        }
        tilesWereLoaded = loaded;
        surfaceWasSupported = surface;
        if (queueRefresh) {
          for (const id of grounded)
            if (!initialQueue.has(id)) refreshQueue.add(id);
          groundRefreshedAt = now;
        }
        if (initialQueue.size === 0 && refreshQueue.size === 0) return false;
        if (budget.visits === undefined)
          budget.visits = Math.max(GROUND_VISITS_PER_FRAME, budget.ends);
        if (budget.surfaceVisits === undefined)
          budget.surfaceVisits = Math.max(
            SURFACE_VISITS_PER_FRAME,
            budget.surface * 2,
          );
        let changed = drainGroundQueue(initialQueue, true, surface, budget);
        if (drainGroundQueue(refreshQueue, false, surface, budget))
          changed = true;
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
        for (const id of new Set([...before, ...ids])) {
          if (before.has(id) === ids.has(id)) continue;
          const row = set.row(id);
          const item = record.items.get(id);
          if (row < 0 || !item) continue;
          set.setShown(
            row,
            item.show !== false &&
              displayable(item.displayRange) &&
              !ids.has(id),
          );
        }
      },
      /** Whether rows still move at the motion clock's time in `frameState`. */
      moving(frameState) {
        return set.count > 0 && julianToMs(clockTime(frameState)) < movingUntil;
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
      const info = resolveImage(resolved);
      if (info === null) return 'ready';
      const url = info.url;
      const px = rasterPxFrom(info.intrinsicPx, item);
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

  /** A frame's ground samples and visit caps, shared by the port's GPU icon sets. */
  const groundBudget = () => ({
    ends: GROUND_SAMPLES_PER_FRAME,
    surface: SURFACE_SAMPLES_PER_FRAME,
    visits: GROUND_VISITS_PER_FRAME,
    surfaceVisits: SURFACE_VISITS_PER_FRAME,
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
