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
 * - `displayHeight`, `displayHeightPosition`: the ground height the readout
 *   position was last placed from, and that position, so a still frame
 *   resolving the same height builds no new position.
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
import {
  MARKER_IMAGE,
  MICRO_DOT_IMAGE,
  SELECTED_IMAGE,
  hexRgbTriple,
} from './visuals.js';
import {
  atlasBadgeStemSvg,
  atlasGlowStemSvg,
  atlasSpriteSize,
  atlasStemUnits,
  atlasUpAxis,
  ATLAS_STEM_UNITS,
  createAtlasSelectionCollapse,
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
/** Atlas city-coverage dot width (CSS px), shown zoomed out past the cameras. */
export const ALPR_ATLAS_CITY_DOT_PX = 22;

/**
 * How far the focus brackets reach from a badge's centre, in the sprite's
 * 48 SVG units (`data/atlasMarkers.js` brackets: radius 15.6 + 3.4, plus half
 * their 2-unit stroke).
 */
const ATLAS_BRACKET_REACH_UNITS = 20;
/** Air (CSS px) between the brackets' top and the callout's tick. */
const ATLAS_CALLOUT_AIR_PX = 3;

/**
 * How far (CSS px) from the selected atlas badge's centre its callout's tick
 * stops, on whichever side the card stands: just past the focus brackets'
 * reach, the same all round. The badge is flat and upright, so its square
 * brackets reach the same along each screen axis.
 * @param {number} scale The marker's distance scale (`markerScale`).
 * @returns {number} Clearance from the badge's centre (CSS px).
 */
export function alprAtlasCalloutClearancePx(scale) {
  const width = ALPR_ATLAS_SELECTED_WIDTH_PX * scale;
  return (width * ATLAS_BRACKET_REACH_UNITS) / 48 + ATLAS_CALLOUT_AIR_PX;
}

/** A frozen drawn size for a sprite at a width, shared by every marker. */
const atlasSizes = new WeakMap();
function atlasSizeOf(sprite, widthPx) {
  let byWidth = atlasSizes.get(sprite);
  if (!byWidth) atlasSizes.set(sprite, (byWidth = new Map()));
  let size = byWidth.get(widthPx);
  if (!size) {
    size = Object.freeze(atlasSpriteSize(sprite, widthPx));
    byWidth.set(widthPx, size);
  }
  return size;
}

/**
 * The atlas sprites an ALPR presentation draws: a rimless glow head on a stem
 * of each baked length (`head(units)`, built when a view first draws it;
 * `heads` names four of them), the plate-reader badge in the layer's accent
 * (street tier) and the selected badge (focus brackets in `selectedAccent`),
 * both flat on the ground point so they sit on the apex of the camera's view
 * wedge, the flat city-coverage dot, and the accents as canvas `'r, g, b'`
 * triples, built once per presentation.
 * @param {{accent?: string, selectedAccent?: string}} atlas Presentation.
 * @returns {object} The sprites and accents.
 */
export function alprAtlasSprites(atlas) {
  const accent = atlas.accent ?? '#52d4ff';
  const selectedAccent = atlas.selectedAccent ?? '#ff6474';
  /** The glow head on each baked stem length, by its SVG units. */
  const byUnits = new Map();
  const head = (units) => {
    let sprite = byUnits.get(units);
    if (!sprite) {
      sprite = atlasGlowStemSvg({ color: accent, stemUnits: units, pip: true });
      byUnits.set(units, sprite);
    }
    return sprite;
  };
  // Distinct license-plate glyph so plate readers read apart from CCTV cameras.
  const badge = (brackets) =>
    atlasBadgeStemSvg({
      rim: accent,
      glyph: 'plate',
      brackets,
      bracketColor: selectedAccent,
      stemUnits: 0,
    });
  return Object.freeze({
    head,
    heads: Object.freeze({
      get none() {
        return head(ATLAS_STEM_UNITS.none);
      },
      get rise() {
        return head(ATLAS_STEM_UNITS.rise);
      },
      get short() {
        return head(ATLAS_STEM_UNITS.short);
      },
      get full() {
        return head(ATLAS_STEM_UNITS.full);
      },
    }),
    badge: badge(false),
    selected: badge(true),
    cityDot: head(0),
    accent,
    selectedAccent,
    accentRgb: hexRgbTriple(accent),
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
function alprIconItem(
  carrier,
  gpuLod,
  sprites = null,
  view = null,
  collapse = null,
) {
  const marker = alprMarkers.read(carrier) ?? {};
  const canvas = Boolean(marker.canvasOwned && marker.canvasPosition);
  const surface = !canvas && Boolean(marker.surfacePosition);
  // Axis-turned atlas icons need the GPU icon extras (WebGL 2) `gpuLod` marks.
  if (sprites && gpuLod)
    return alprAtlasIconItem(
      carrier,
      marker,
      canvas,
      surface,
      sprites,
      view,
      collapse,
    );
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
 * The atlas sprite a marker draws in a view: while collapsing on selection (or
 * regrowing on deselection), the glow head on the collapse controller's stem;
 * once down, the flat selected badge; in the street tier, the flat camera
 * badge; else the glow head on the view's stem.
 * @param {object} sprites From `alprAtlasSprites`.
 * @param {{units: number, street: boolean}} view The view's stem and tier.
 * @param {boolean} selected Whether the marker is selected.
 * @param {{phase: string, units: number}|null} [collapse=null] Selection collapse state.
 * @returns {import('../../data/atlasMarkers.js').AtlasSprite} The sprite.
 */
export function alprAtlasSpriteFor(sprites, view, selected, collapse = null) {
  if (selected && collapse?.phase === 'collapsing')
    return sprites.head(collapse.units);
  if (!selected && collapse?.phase === 'releasing' && !view.street)
    return sprites.head(collapse.units);
  if (selected) return sprites.selected;
  if (view.street) return sprites.badge;
  return sprites.head(view.units);
}

/**
 * The atlas icon a marker draws, centred on its ground point: a stemmed
 * glow head is symmetric about it, so the axis rotation turns the stem about
 * its foot (badges are flat and never turned). A stemmed sprite is picked where it is drawn (its empty lower
 * half never is); only a flat one takes the larger pick proxy. While the
 * canvas owns the marker it stays a faint pick target.
 */
function alprAtlasIconItem(
  carrier,
  marker,
  canvas,
  surface,
  sprites,
  view,
  collapse = null,
) {
  const selected = Boolean(marker.selected);
  const sprite = alprAtlasSpriteFor(sprites, view, selected, collapse);
  const collapsing = selected && collapse?.phase === 'collapsing';
  const blooming = selected && collapse?.phase === 'blooming';
  const stemmed = sprite.stemUnits > 0;
  const width =
    selected && !collapsing
      ? ALPR_ATLAS_SELECTED_WIDTH_PX
      : ALPR_ATLAS_WIDTH_PX;
  const easingStreet = !selected && view.street;
  return {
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
    image: sprite.image,
    size: atlasSizeOf(sprite, width),
    scale: blooming ? collapse.scale : easingStreet ? view.badgeScale : 1,
    alpha: blooming ? collapse.alpha : easingStreet ? view.badgeAlpha : 1,
    anchor: 'center',
    // Written either way, so a flat redraw clears a stemmed one's turn.
    rotationMode: stemmed ? 'axis' : undefined,
    alignedAxis: stemmed ? upAxisOf(marker) : undefined,
    ...(canvas
      ? { color: PICK_TARGET_COLOR }
      : {
          scaleByDistance: SCALE_BY_DISTANCE,
          ...(selected ? {} : { fadeByDistance: FADE_BY_DISTANCE }),
          ...(stemmed || (selected && !collapsing)
            ? {}
            : { pickProxy: MARKER_PICK_PROXY }),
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
    item.pickProxy ? 'proxy' : '',
    item.fadeByDistance ? 'fade' : 'solid',
    item.size[0],
    item.scale ?? 1,
    item.alpha ?? 1,
    item.show,
    item.color ? 'pick' : 'badge',
    item.anchor,
  ].join('|');
}

/**
 * The layer's markers, drawn as one icon set: carriers by camera id, and
 * the writes to the set, batched until `flush`.
 * @param {{atlas?: object|null, onPopulate?: (() => void)|null}} [options]
 *   `atlas`: draw atlas sprites (`accent`, `selectedAccent`) instead of the
 *   badge artwork, where the GPU icons have their extras (`gpuLod`, WebGL 2).
 *   `onPopulate`: called as the first marker joins an empty set, before it is
 *   drawn, so the layer can start its stems from the ground.
 * @returns {object}
 */
export function createAlprMarkerSet({ atlas = null, onPopulate = null } = {}) {
  const sprites = atlas ? alprAtlasSprites(atlas) : null;
  /** The view's stem (a baked length, SVG units), street flag and badge ease. */
  const view = { units: 0, street: false, badgeScale: 1, badgeAlpha: 1 };
  const selectionCollapse = createAtlasSelectionCollapse({
    selectedScale: 1,
    streetStartScale: ALPR_ATLAS_WIDTH_PX / ALPR_ATLAS_SELECTED_WIDTH_PX,
  });
  const carriers = new Map();
  /** The key of each icon last sent to the set, by id. */
  const sent = new Map();
  const dirty = new Set();
  let icons = null;
  let gpuLod = false;

  function markCollapseCarriersDirty(extraIds = []) {
    for (const id of [...selectionCollapse.trackedIds(), ...extraIds]) {
      const carrier = carriers.get(id);
      if (carrier) dirty.add(carrier);
    }
  }

  function flush() {
    if (!icons || !dirty.size) return;
    const items = [];
    for (const carrier of dirty) {
      if (carriers.get(carrier.id) !== carrier) continue;
      const collapse =
        gpuLod && sprites ? selectionCollapse.stateFor(carrier.id) : null;
      const item = alprIconItem(carrier, gpuLod, sprites, view, collapse);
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
    /** Whether the markers draw atlas sprites (an atlas presentation, WebGL 2). */
    get atlas() {
      return Boolean(gpuLod && sprites);
    },
    /**
     * The atlas sprite a marker draws in the current view, selected or not
     * (null without atlas sprites): what the close-in canvas paints too.
     * @param {boolean} selected Whether the marker is selected.
     * @returns {object|null} The sprite.
     */
    atlasSprite(selected, id = null) {
      if (!gpuLod || !sprites) return null;
      const collapse = id != null ? selectionCollapse.stateFor(id) : null;
      return alprAtlasSpriteFor(sprites, view, selected, collapse);
    },
    /** Begin selection collapse for `id`; fires `onHandoff` at 160 ms (or immediately if flat). */
    selectAtlas(id, onHandoff = null, { instant = false } = {}) {
      if (!gpuLod || !sprites) {
        onHandoff?.();
        return { ignored: false, token: 0 };
      }
      const prevIds = selectionCollapse.trackedIds();
      const result = selectionCollapse.select(id, {
        stemUnits: view.units,
        street: view.street,
        onHandoff,
        instant,
      });
      if (!result.ignored) markCollapseCarriersDirty(prevIds);
      return result;
    },
    /** Release the active marker so its stem regrows. */
    deselectAtlas(id = null) {
      const prevIds = selectionCollapse.trackedIds();
      if (selectionCollapse.deselect(id)) markCollapseCarriersDirty(prevIds);
    },
    /** Reset selection collapse and cancel any unfired handoff (layer disable / clear). */
    resetAtlasSelection() {
      const prevIds = selectionCollapse.trackedIds();
      selectionCollapse.reset();
      markCollapseCarriersDirty(prevIds);
    },
    /** Step selection collapse one frame; marks affected markers dirty when changed. */
    stepAtlasSelection(nowMs, stemFactor, stemUnits = view.units) {
      if (!gpuLod || !sprites) return false;
      const prevIds = selectionCollapse.trackedIds();
      const changed = selectionCollapse.step(nowMs, stemFactor, stemUnits);
      if (changed) markCollapseCarriersDirty(prevIds);
      return changed;
    },
    /** Current collapse state for `id`. */
    atlasSelectionState(id) {
      return selectionCollapse.stateFor(id);
    },
    /** Whether selection collapse, bloom, or release is currently animating. */
    get atlasSelectionAnimating() {
      return Boolean(gpuLod && sprites && selectionCollapse.animating);
    },
    /**
     * The atlas accents, `{ accent, selectedAccent, accentRgb }` (null
     * without atlas sprites); `accentRgb` is the canvas `'r, g, b'` triple.
     */
    get atlasAccents() {
      return gpuLod && sprites ? sprites : null;
    },
    /**
     * The flat atlas city-coverage dot image, behind the same gate as every
     * other atlas look and the legend (an atlas presentation with GPU icon
     * extras): null on WebGL 1, which keeps the classic artwork and copy.
     */
    get atlasCityIcon() {
      return gpuLod && sprites ? sprites.cityDot.image : null;
    },
    /**
     * Set the view's stem and tier: the stem every glow head stands on, as
     * the layer's stem animation eases it (`createAtlasStemAnimator`), and
     * whether street badges draw. Every marker redraws at the next `flush` on
     * a change; an unchanged stem and tier change nothing.
     * @param {number|string} stem Stem length in SVG units (drawn at the
     *   nearest baked length), or a named variant (`ATLAS_STEM_UNITS`).
     * @param {boolean} street Whether the view is in the street tier.
     * @returns {boolean} Whether anything changed.
     */
    /** Current street-badge scale ease (0.42..1) for canvas-owned markers. */
    get atlasBadgeScale() {
      return view.street ? view.badgeScale : 1;
    },
    /** Current street-badge alpha ease (0.50..1) for canvas-owned markers. */
    get atlasBadgeAlpha() {
      return view.street ? view.badgeAlpha : 1;
    },
    setAtlasView(stem, street, badgeScale = 1, badgeAlpha = 1) {
      if (!sprites || !gpuLod) return false;
      const units =
        typeof stem === 'number'
          ? atlasStemUnits(stem)
          : (ATLAS_STEM_UNITS[stem] ?? 0);
      const nextScale = street ? badgeScale : 1;
      const nextAlpha = street ? badgeAlpha : 1;
      if (
        view.units === units &&
        view.street === street &&
        view.badgeScale === nextScale &&
        view.badgeAlpha === nextAlpha
      )
        return false;
      view.units = units;
      view.street = street;
      view.badgeScale = nextScale;
      view.badgeAlpha = nextAlpha;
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
      if (carriers.size === 0) onPopulate?.();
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
