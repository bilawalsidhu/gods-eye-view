/**
 * @module alpr/markerState
 * @description The ALPR layer's markers: one icon per camera in a draw set,
 * and the layer's own per-marker state, held in the layer. Each marker is a
 * plain carrier object (`{ id, show }`) that the layer registers as the
 * camera's context entity; its state lives in `alprMarkers`:
 * - `record`: the camera record the marker shows.
 * - `position`, `clamped`: where the badge is drawn natively from its floor,
 *   and whether it follows terrain until that floor resolves.
 * - `surfacePosition`: accepted checked surface ECEF anchor, preserved across
 *   canvas-to-native handoff so markers never jump vertically on zoom-out or
 *   cohort exit; cleared on coordinate or map-stack changes.
 * - `selected`: drawn with the selected badge.
 * - `canvasPosition`, `displayPosition`: the canvas anchor and the position the card reads.
 * - `wedge`: the direction wedge's positions, plain ECEF.
 * - `canvasOwned`: the overlay canvas draws the badge; the icon stays as a
 *   faint pick target at the canvas anchor.
 * - `shown`, `surfaceCheckedFor`: whether the icon shows and the anchor last checked.
 * - `sampledBeforeFloor`: a checked depth sample taken before the floor
 *   resolved; the floor window applies to it once it does.
 *
 * With an atlas presentation (`createAlprMarkerSet({ atlas })`) the native
 * icons are baked atlas sprites instead of the badge artwork: a luminous
 * head on a fine gradient stem far out, a dark circular badge with a fine
 * rim and a plate-reader glyph close in, both centred on the marker's ground
 * point and turned along its local vertical (`data/atlasMarkers.js`). A
 * renderer without GPU icon extras (`gpuLod` false, WebGL 1) keeps the badge
 * artwork.
 */
import { createEntityStore } from '../../data/entityRecords.js';
import {
  MARKER_FADE_BY_DISTANCE,
  MARKER_ICON_SIZE,
  MARKER_LOD_SWITCH_PX,
  MARKER_PICK_PROXY_SIZE,
  MARKER_SCALE_BY_DISTANCE,
  SELECTED_MARKER_ICON_SIZE,
} from './policy.js';
import { MARKER_IMAGE, MICRO_DOT_IMAGE, SELECTED_IMAGE } from './visuals.js';
import {
  atlasBadgeStemSvg,
  atlasGlowStemSvg,
  atlasSpriteSize,
  atlasUpAxis,
} from '../../data/atlasMarkers.js';

export const alprMarkers = createEntityStore();

const [NEAR, NEAR_SCALE, FAR, FAR_SCALE] = MARKER_SCALE_BY_DISTANCE;
/** City-wide views hold hundreds of badges; they shrink with distance. */
const SCALE_BY_DISTANCE = Object.freeze({
  near: NEAR,
  nearValue: NEAR_SCALE,
  far: FAR,
  farValue: FAR_SCALE,
});
const [FADE_NEAR, FADE_NEAR_ALPHA, FADE_FAR, FADE_FAR_ALPHA] =
  MARKER_FADE_BY_DISTANCE;
/** Smooth distance attenuation for wide-city and mid-zoom native markers. */
const FADE_BY_DISTANCE = Object.freeze({
  near: FADE_NEAR,
  nearValue: FADE_NEAR_ALPHA,
  far: FADE_FAR,
  farValue: FADE_FAR_ALPHA,
});
/** GPU LOD handoff from wide-city micro-dot to full ALPR badge artwork. */
const MARKER_IMAGE_LOD = Object.freeze({
  near: MARKER_IMAGE,
  switchPx: MARKER_LOD_SWITCH_PX,
});
const MARKER_PICK_PROXY = Object.freeze({
  size: Object.freeze([MARKER_PICK_PROXY_SIZE, MARKER_PICK_PROXY_SIZE]),
});
/** Atlas marker width (CSS px). */
export const ALPR_ATLAS_WIDTH_PX = 26;
/** Atlas selected-marker width (CSS px), room for its focus brackets. */
export const ALPR_ATLAS_SELECTED_WIDTH_PX = 32;
/** Stem length (SVG units) shared by the far head and the near badge. */
const ATLAS_STEM_UNITS = 60;

/**
 * The atlas sprites an ALPR presentation draws, by stem: `far` (glow head),
 * `near` (badge) and `selected` (the badge with focus brackets in
 * `selectedAccent`), each stemmed
 * or flat, with their drawn sizes and the near-image switch.
 * @param {{accent?: string, selectedAccent?: string}} atlas Presentation.
 * @returns {object} The sprites and sizes, and the two accents.
 */
export function alprAtlasSprites(atlas) {
  const accent = atlas.accent ?? '#52d4ff';
  const selectedAccent = atlas.selectedAccent ?? '#ff6474';
  const build = (stemmed) => {
    const far = atlasGlowStemSvg({
      color: accent,
      stem: stemmed ? 'short' : 'none',
      pip: true,
    });
    const badge = (brackets) =>
      atlasBadgeStemSvg({
        rim: accent,
        glyph: 'plate',
        brackets,
        bracketColor: selectedAccent,
        stemUnits: stemmed ? ATLAS_STEM_UNITS : 0,
      });
    const near = badge(false);
    // Selection keeps the family rim and adds focus brackets.
    const selected = badge(true);
    const size = Object.freeze(atlasSpriteSize(near, ALPR_ATLAS_WIDTH_PX));
    return Object.freeze({
      far,
      near,
      selected,
      size,
      selectedSize: Object.freeze(
        atlasSpriteSize(selected, ALPR_ATLAS_SELECTED_WIDTH_PX),
      ),
      // The classic switch at the same fraction of the drawn height.
      imageLod: Object.freeze({
        near: near.image,
        switchPx: (MARKER_LOD_SWITCH_PX / MARKER_ICON_SIZE) * size[1],
      }),
    });
  };
  return Object.freeze({
    stemmed: build(true),
    flat: build(false),
    accent,
    selectedAccent,
  });
}

/** Under the canvas badge: faint, but still picked. */
const PICK_TARGET_COLOR = Object.freeze([1, 1, 1, 0.01]);

/**
 * Where a marker's icon is drawn: the canvas anchor while the canvas owns
 * it, else its checked surface anchor when known, else its floor placement.
 * @param {{id: string}} carrier
 * @returns {import('../../render/contract/common').Ecef|null|undefined}
 */
export function alprIconPosition(carrier) {
  const marker = alprMarkers.read(carrier);
  if (!marker) return null;
  if (marker.canvasOwned && marker.canvasPosition) return marker.canvasPosition;
  return marker.surfacePosition ?? marker.position;
}

/**
 * The icon a marker draws now.
 * @param {{id: string}} carrier
 * @param {boolean} gpuLod Whether the draw port supports GPU icon LOD + extras.
 * @returns {import('../../render/contract/draw').IconItem}
 */
function alprIconItem(carrier, gpuLod, sprites = null) {
  const marker = alprMarkers.read(carrier) ?? {};
  const canvas = Boolean(marker.canvasOwned && marker.canvasPosition);
  const surface = !canvas && Boolean(marker.surfacePosition);
  // Axis-turned atlas icons need the GPU icon extras (WebGL 2) `gpuLod` marks.
  if (sprites && gpuLod)
    return alprAtlasIconItem(carrier, marker, canvas, surface, sprites);
  const size = marker.selected ? SELECTED_MARKER_ICON_SIZE : MARKER_ICON_SIZE;
  const useLod = !canvas && !marker.selected && gpuLod;
  return {
    id: carrier.id,
    pos: canvas
      ? marker.canvasPosition
      : surface
        ? marker.surfacePosition
        : marker.position,
    // Ground clamping is the placeholder until a marker's floor or surface resolves.
    height: !canvas && !surface && marker.clamped ? 'clampGround' : 'absolute',
    image: marker.selected
      ? SELECTED_IMAGE
      : useLod
        ? MICRO_DOT_IMAGE
        : MARKER_IMAGE,
    size: [size, size],
    disableDepthTest: Number.POSITIVE_INFINITY,
    show: marker.shown !== false,
    // The context carrier: what a pick hands to point-and-ask.
    meta: carrier,
    ...(canvas
      ? { color: PICK_TARGET_COLOR }
      : {
          scaleByDistance: SCALE_BY_DISTANCE,
          ...(marker.selected
            ? {}
            : {
                fadeByDistance: FADE_BY_DISTANCE,
                ...(useLod
                  ? {
                      imageLod: MARKER_IMAGE_LOD,
                      pickProxy: MARKER_PICK_PROXY,
                    }
                  : {}),
              }),
        }),
  };
}

/** Each record's frozen local vertical, computed once. */
const upAxes = new WeakMap();
/** A marker's local vertical, from the record it shows. */
function upAxisOf(marker) {
  const record = marker.record;
  if (!record) return undefined;
  let axis = upAxes.get(record);
  if (!axis) {
    axis = atlasUpAxis(record.longitude, record.latitude);
    upAxes.set(record, axis);
  }
  return axis;
}

/**
 * The atlas icon a marker draws: the stemmed glow head swapping on the GPU
 * to the stemmed badge close in, the selected badge when selected, and a
 * faint centred pick target while the canvas owns it.
 */
function alprAtlasIconItem(carrier, marker, canvas, surface, sprites) {
  const selected = Boolean(marker.selected);
  const stemmed = sprites.stemmed === sprites.current;
  const set = sprites.current;
  const item = {
    id: carrier.id,
    pos: canvas
      ? marker.canvasPosition
      : surface
        ? marker.surfacePosition
        : marker.position,
    height: !canvas && !surface && marker.clamped ? 'clampGround' : 'absolute',
    disableDepthTest: Number.POSITIVE_INFINITY,
    show: marker.shown !== false,
    meta: carrier,
  };
  if (canvas) {
    // The canvas draws the badge; this stays a faint pick target.
    return {
      ...item,
      image: set.near.image,
      size: set.size,
      anchor: 'center',
      rotationMode: stemmed ? 'axis' : undefined,
      alignedAxis: stemmed ? upAxisOf(marker) : undefined,
      color: PICK_TARGET_COLOR,
    };
  }
  return {
    ...item,
    image: selected ? set.selected.image : set.far.image,
    size: selected ? set.selectedSize : set.size,
    // Centred on the ground point: a stemmed sprite is symmetric about it,
    // so the axis rotation turns the stem about its foot.
    anchor: 'center',
    // Written either way, so a flat redraw clears a stemmed one's turn.
    rotationMode: stemmed ? 'axis' : undefined,
    alignedAxis: stemmed ? upAxisOf(marker) : undefined,
    scaleByDistance: SCALE_BY_DISTANCE,
    ...(selected
      ? {}
      : {
          fadeByDistance: FADE_BY_DISTANCE,
          imageLod: set.imageLod,
          pickProxy: MARKER_PICK_PROXY,
        }),
  };
}

/** Short ids for image objects (atlas SVG references), by identity. */
const imageIds = new WeakMap();
let nextImageId = 0;
/** An image as a key part: a URL as itself, an image object by identity. */
function imageKey(image) {
  if (!image || typeof image !== 'object') return image;
  let id = imageIds.get(image);
  if (id === undefined) imageIds.set(image, (id = `#${++nextImageId}`));
  return id;
}

/** What tells one drawn icon from another, so unchanged ones are not sent again. */
function itemKey(item) {
  const { pos } = item;
  return [
    pos?.x,
    pos?.y,
    pos?.z,
    item.height,
    imageKey(item.image),
    item.imageLod ? 'lod' : 'plain',
    item.rotationMode,
    item.fadeByDistance ? 'fade' : 'solid',
    item.size[0],
    item.show,
    item.color ? 'pick' : 'badge',
    item.anchor,
  ].join('|');
}

/**
 * The layer's markers, drawn as one icon set: carriers by camera id, and
 * the writes to the set, batched until `flush`.
 * @param {{atlas?: object|null}} [options] `atlas`: draw atlas sprites
 *   (`accent`, `selectedAccent`) instead of the badge artwork.
 * @returns {object}
 */
export function createAlprMarkerSet({ atlas = null } = {}) {
  const sprites = atlas ? { ...alprAtlasSprites(atlas) } : null;
  if (sprites) sprites.current = sprites.stemmed;
  const carriers = new Map();
  /** The key of each icon last sent to the set, by id. */
  const sent = new Map();
  const dirty = new Set();
  let icons = null;
  let gpuLod = false;

  function flush() {
    if (!icons || !dirty.size) return;
    const items = [];
    for (const carrier of dirty) {
      if (carriers.get(carrier.id) !== carrier) continue;
      const item = alprIconItem(carrier, gpuLod, sprites);
      if (!item.pos) continue;
      const key = itemKey(item);
      if (sent.get(carrier.id) === key) continue;
      sent.set(carrier.id, key);
      items.push(item);
    }
    dirty.clear();
    if (items.length) icons.upsert(items);
  }

  return {
    /** Draw the markers into `set`, an icon set made for them. */
    attach(set, options = {}) {
      icons = set;
      gpuLod = options.gpuLod === true;
    },
    /** The icon set, while attached. */
    get icons() {
      return icons;
    },
    /** The atlas sprites drawn now (null without an atlas presentation). */
    get atlas() {
      return (gpuLod && sprites?.current) || null;
    },
    /** The atlas accents, `{ accent, selectedAccent }` (null without one). */
    get atlasAccents() {
      return gpuLod && sprites
        ? { accent: sprites.accent, selectedAccent: sprites.selectedAccent }
        : null;
    },
    /**
     * Stand the atlas markers on stems or draw them flat (straight-down and
     * orbital views); every marker redraws at the next `flush` on a change.
     * @param {boolean} stemmed Whether stems show.
     * @returns {boolean} Whether anything changed.
     */
    setStemmed(stemmed) {
      if (!sprites || !gpuLod) return false;
      const next = stemmed ? sprites.stemmed : sprites.flat;
      if (sprites.current === next) return false;
      sprites.current = next;
      for (const carrier of carriers.values()) dirty.add(carrier);
      return true;
    },
    get size() {
      return carriers.size;
    },
    get(id) {
      return carriers.get(id) ?? null;
    },
    values() {
      return carriers.values();
    },
    /** A new marker for `id`, drawn at the next `flush`. */
    add(id) {
      const carrier = { id, show: true };
      carriers.set(id, carrier);
      dirty.add(carrier);
      return carrier;
    },
    /** Remove the markers with these ids now. */
    remove(ids) {
      const gone = [];
      for (const id of ids) {
        if (!carriers.delete(id)) continue;
        sent.delete(id);
        gone.push(id);
      }
      if (gone.length) icons?.remove(gone);
    },
    /** Redraw `carrier` at the next `flush`, if how it draws changed. */
    changed(carrier) {
      if (carrier) dirty.add(carrier);
    },
    flush,
    clear() {
      carriers.clear();
      sent.clear();
      dirty.clear();
      icons?.clear();
    },
    dispose() {
      carriers.clear();
      sent.clear();
      dirty.clear();
      icons?.dispose();
      icons = null;
    },
  };
}
