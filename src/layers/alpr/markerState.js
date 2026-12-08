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
function alprIconItem(carrier, gpuLod) {
  const marker = alprMarkers.read(carrier) ?? {};
  const canvas = Boolean(marker.canvasOwned && marker.canvasPosition);
  const surface = !canvas && Boolean(marker.surfacePosition);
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

/** What tells one drawn icon from another, so unchanged ones are not sent again. */
function itemKey(item) {
  const { pos } = item;
  return [
    pos?.x,
    pos?.y,
    pos?.z,
    item.height,
    item.image,
    item.imageLod ? 'lod' : 'plain',
    item.fadeByDistance ? 'fade' : 'solid',
    item.size[0],
    item.show,
    item.color ? 'pick' : 'badge',
  ].join('|');
}

/**
 * The layer's markers, drawn as one icon set: carriers by camera id, and
 * the writes to the set, batched until `flush`.
 * @returns {object}
 */
export function createAlprMarkerSet() {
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
      const item = alprIconItem(carrier, gpuLod);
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
