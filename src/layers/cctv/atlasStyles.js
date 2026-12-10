/**
 * @module layers/cctv/atlasStyles
 * @description Atlas marker styling for the CCTV layer's glow-dot mode
 * (`presentation.markerMode: 'glow'` with `presentation.atlas`).
 *
 * It decorates the icon fields the glow passes already choose, so selection,
 * thinning and clustering stay where they are; only how a chosen camera is
 * drawn changes, by the shared Atlas tiers (`ATLAS_TIERS`):
 * - Above the 25 km metro tier (the globe, continental and outer metro
 *   bands) the plain rimless glow dot.
 * - In the metro tier the glow head stands on a fine gradient stem that grows
 *   as the view descends and sinks back into the ground on the approach to
 *   the street tier, eased over time so it never pops
 *   (`createAtlasStemAnimator`, `data/atlasMarkers.js`), centred on its
 *   ground point and turned along the local vertical so it leans with
 *   perspective.
 * - Below `streetBadgeMaxM` (the 2.5 km street tier) a dark circular badge with
 *   a rim in its feed colour and a white camera glyph, flat on the ground
 *   point its card, hover card and label anchor to. The active camera draws
 *   that badge with warm-white focus brackets at every height.
 * Only the rimless glow head stands on a stem and turns with it: a badge is
 * never turned, so its camera glyph is upright in every view.
 * Every sprite is pre-baked and every decorated field set is cached per
 * record and reused while its inputs hold, so a steady pan writes nothing new.
 */
import {
  atlasBadgeStemSvg,
  atlasGlowStemSvg,
  atlasPosePitch,
  atlasSpriteSize,
  atlasUpAxis,
  createAtlasStemAnimator,
  ATLAS_TIERS,
} from '../../data/atlasMarkers.js';
import { CAMERA_ICON_PX, CCTV_STILL_HEX, CCTV_VIDEO_HEX } from './policy.js';

/** Eye height (m) below which street cameras draw as circular badges. */
export const ATLAS_STREET_BADGE_MAX_M = ATLAS_TIERS.streetM;
/**
 * The active camera's focus-bracket colour: a warm white, so the active badge
 * keeps its feed colour's rim and never reads as an amber infrastructure badge.
 */
export const ATLAS_ACTIVE_HEX = '#fff1c2';

/** Drawn widths (CSS px) of glow heads, street badges and the active badge. */
const GLOW_WIDTH_PX = CAMERA_ICON_PX;
const BADGE_WIDTH_PX = 25;
const ACTIVE_WIDTH_PX = 29;

/**
 * How far a badge reaches from its centre, in the sprite's 48 units: its dark
 * halo (radius 15.6 + 3, half its 2.8 stroke), which the active badge's focus
 * brackets (15.6 + 3.4, half their 2 stroke) match.
 */
const BADGE_REACH_UNITS = 20;

/** Street glow heads (2.5-25 km) shrink gently with distance on the GPU. */
const STREET_GLOW_SCALE_BY_DISTANCE = Object.freeze({
  near: 1_500,
  nearValue: 1.0,
  far: 60_000,
  farValue: 0.62,
});
/** Street badges (< 2.5 km) keep their size close in and ease off far out. */
const STREET_BADGE_SCALE_BY_DISTANCE = Object.freeze({
  near: 400,
  nearValue: 1.1,
  far: 15_000,
  farValue: 0.7,
});

const WHITE = Object.freeze([1, 1, 1, 1]);
/** Plain glow-dot geometry: the 24 px square centred on the anchor. */
const PLAIN_SIZE = Object.freeze([CAMERA_ICON_PX, CAMERA_ICON_PX]);
const PLAIN_GEOMETRY = Object.freeze({
  size: PLAIN_SIZE,
  anchor: 'center',
  rotationMode: undefined,
  alignedAxis: undefined,
});

/** A frozen drawn size for a sprite, shared by every record drawing it. */
const sizes = new WeakMap();
function sizeOf(sprite, widthPx) {
  let byWidth = sizes.get(sprite);
  if (!byWidth) sizes.set(sprite, (byWidth = new Map()));
  let size = byWidth.get(widthPx);
  if (!size) {
    size = Object.freeze(atlasSpriteSize(sprite, widthPx));
    byWidth.set(widthPx, size);
  }
  return size;
}

/** Resolve the Atlas accent hex for a camera feed kind. */
function accentForKind(kind, cyanAccent) {
  return kind === 'still' ? CCTV_STILL_HEX : cyanAccent;
}

/** The stemmed glow sprite of a feed kind at a baked stem length (units). */
function glowSprite(kind, stemUnits, cyanAccent) {
  return atlasGlowStemSvg({
    color: accentForKind(kind, cyanAccent),
    stemUnits,
    pip: true,
  });
}

/**
 * The flat street badge of a feed kind; the active camera's adds warm-white
 * focus brackets around the same rim.
 */
function badgeSprite(kind, active, cyanAccent) {
  return atlasBadgeStemSvg({
    rim: accentForKind(kind, cyanAccent),
    glyph: 'camera',
    glyphColor: '#ffffff',
    brackets: active,
    bracketColor: ATLAS_ACTIVE_HEX,
    // Opaque when active: an opaque icon writes depth on the near plane, so
    // the camera's translucent monitor plane cannot draw across its badge.
    ...(active ? { discOpacity: 1 } : {}),
    stemUnits: 0,
  });
}

/**
 * Atlas styling for one CCTV layer, or null when its presentation does not
 * opt in (`presentation.atlas` absent or false) or its icons cannot draw it
 * (`canDraw` false: a WebGL 1 renderer has no axis rotation for icons).
 * @param {object|null} presentation The layer's presentation options.
 * @param {(camera: object) => string} [kindOf] A camera's feed kind
 *   (`'video'`, `'still'` or `'unknown'`), for the active camera's rim.
 * @param {boolean} [canDraw] Whether the icon set draws axis rotation.
 * @param {() => number} [now] The clock the stems ease by (ms).
 * @returns {object|null} The styler: `beginPass(pose)`, `tierChanged(pose)`,
 *   `animating`, `resetStems()`, `badgeHalfPx(active)`, `bucketFields`,
 *   `streetFields` and `activeFields`.
 */
export function createCctvAtlasStyles(
  presentation,
  kindOf = () => 'video',
  canDraw = true,
  now = () => performance.now(),
) {
  const options = presentation?.atlas;
  if (!canDraw || !options || presentation?.markerMode !== 'glow') return null;
  const stems = options.stems !== false;
  const streetBadges = options.streetBadges !== false;
  const cyanAccent =
    typeof options.accent === 'string' && options.accent
      ? options.accent
      : CCTV_VIDEO_HEX;
  const badgeMaxM = Number.isFinite(options.streetBadgeMaxM)
    ? options.streetBadgeMaxM
    : ATLAS_STREET_BADGE_MAX_M;

  /** The stem eased toward the view's, and the street tier it gates. */
  const animator = createAtlasStemAnimator({
    stems,
    streetBadges,
    streetM: badgeMaxM,
  });
  /** What the last pass drew: its baked stem length (units), badges, and badge ramp. */
  let variant = 0;
  let badges = false;
  let badgeStep = 0;
  let badgeScale = 1;
  let badgeAlpha = 1;
  /** Plain decorations of the band 0 and 1 styles, by style object. */
  const plain = new WeakMap();

  /** The record's frozen local vertical, computed once. */
  function axisOf(record) {
    let axis = record._atlasAxis;
    if (!axis) {
      const { lon, lat } = record.camera;
      axis = record._atlasAxis = atlasUpAxis(lon, lat);
    }
    return axis;
  }

  /**
   * The fields `record` last cached, when they were built for the same shape,
   * source style, feed kind, stem length and badge step: compared field by
   * field, so a steady pass allocates nothing.
   */
  function cachedFields(record, shape, source, kind, step = 0) {
    return record._atlasShape === shape &&
      record._atlasSource === source &&
      record._atlasKind === kind &&
      record._atlasVariant === variant &&
      record._atlasBadgeStep === step
      ? record._atlasFields
      : null;
  }

  /** Cache `fields` on `record` under its shape, source, kind, stem and badge step. */
  function cache(record, shape, source, kind, fields, step = 0) {
    record._atlasShape = shape;
    record._atlasSource = source;
    record._atlasKind = kind;
    record._atlasVariant = variant;
    record._atlasBadgeStep = step;
    record._atlasFields = Object.freeze(fields);
    return record._atlasFields;
  }

  /** A style drawn as the plain centred glow dot. */
  function plainFields(style) {
    let fields = plain.get(style);
    if (!fields) {
      fields = Object.freeze({ ...style, alpha: 1, ...PLAIN_GEOMETRY });
      plain.set(style, fields);
    }
    return fields;
  }

  /**
   * Geometry for a sprite drawn `widthPx` wide at `record`: centred on the
   * ground point, and turned along the local vertical when stemmed (the
   * sprite is symmetric about its ground point, so it turns about it).
   */
  function spriteGeometry(sprite, widthPx, record) {
    return {
      size: sizeOf(sprite, widthPx),
      anchor: 'center',
      rotationMode: sprite.stemUnits ? 'axis' : undefined,
      alignedAxis: sprite.stemUnits ? axisOf(record) : undefined,
    };
  }

  /** A street or active badge's fields, scaled for street distances. */
  function badgeFields(record, sprite, widthPx, scale = 1.0, alpha = 1.0) {
    return {
      show: true,
      image: sprite.image,
      imageLod: undefined,
      color: WHITE,
      scale,
      alpha,
      scaleByDistance: STREET_BADGE_SCALE_BY_DISTANCE,
      fadeByDistance: undefined,
      ...spriteGeometry(sprite, widthPx, record),
    };
  }

  /** The active camera's badge fields (see `activeFields`). */
  function activeFields(record) {
    const kind = kindOf(record.camera);
    return (
      cachedFields(record, 'active', null, kind) ??
      cache(
        record,
        'active',
        null,
        kind,
        badgeFields(
          record,
          badgeSprite(kind, true, cyanAccent),
          ACTIVE_WIDTH_PX,
        ),
      )
    );
  }

  return {
    /**
     * Read the view once per pass: the stem its glow heads stand on (eased
     * one step toward the view's, as a baked length in SVG units) and whether
     * street cameras draw as badges.
     * @param {object} pose The camera pose of this pass.
     * @returns {{stem: number, badges: boolean}} This pass's choices.
     */
    beginPass(pose) {
      animator.step(pose?.height, atlasPosePitch(pose), now());
      variant = animator.units;
      badges = animator.street;
      badgeStep = animator.badgeStep;
      badgeScale = animator.badgeScale;
      badgeAlpha = animator.badgeAlpha;
      return { stem: variant, badges };
    },

    /**
     * Whether the stems are still easing toward the view's: the layer asks
     * for another frame while they are, and for none once they have arrived.
     */
    get animating() {
      return animator.animating;
    },

    /** Put the stems back in the ground: the layer was switched on. */
    resetStems() {
      animator.reset();
    },

    /**
     * How far (CSS px) a camera's flat badge reaches from its ground point
     * at its largest drawn scale, so a tag or card anchored there starts
     * outside it; 0 while the camera draws as a glow head (the active camera
     * always draws its badge).
     * @param {boolean} active Whether it is the active camera.
     * @returns {number} The badge's half-extent (CSS px), or 0.
     */
    badgeHalfPx(active) {
      if (!active && !badges) return 0;
      const width = active ? ACTIVE_WIDTH_PX : BADGE_WIDTH_PX;
      return Math.ceil(
        (width * STREET_BADGE_SCALE_BY_DISTANCE.nearValue * BADGE_REACH_UNITS) /
          48,
      );
    },

    /**
     * Ease the stems one step toward the view at `pose`, and say whether a
     * pass would now draw another baked stem length or badge tier than the
     * last pass did, so the layer runs that pass as the stem reaches it
     * instead of when the camera settles. Allocates nothing.
     * @param {object} pose A camera pose.
     * @returns {boolean} Whether the drawn stem or tier changed since the
     *   last pass.
     */
    tierChanged(pose) {
      animator.step(pose?.height, atlasPosePitch(pose), now());
      return (
        animator.units !== variant ||
        animator.street !== badges ||
        animator.badgeStep !== badgeStep
      );
    },

    /**
     * Decorate a glow bucket's style for its winning record: plain macro dot
     * in band 0, luminous radial-glow orb in band 1 and band 2 (with stem when
     * in the metro tier; the active winner as the active badge in band 2).
     * @param {object} style The bucket's style.
     * @param {object} record The bucket's winning camera record.
     * @param {number} band The glow altitude band (0-2).
     * @param {string} kind The bucket's majority feed kind.
     * @param {boolean} active Whether the winner is the active camera.
     * @returns {object} The icon fields to write.
     */
    bucketFields(style, record, band, kind, active) {
      if (band === 0) return plainFields(style);
      if (band === 2 && active) return activeFields(record);
      const stemUnits = band === 2 ? variant : 0;
      const shape = band === 1 ? 'regional-glow' : 'glow';
      const hit = cachedFields(record, shape, style, kind);
      if (hit) return hit;
      const sprite = glowSprite(kind, stemUnits, cyanAccent);
      return cache(record, shape, style, kind, {
        ...style,
        image: sprite.image,
        imageLod: undefined,
        color: WHITE,
        alpha: 1.0,
        ...spriteGeometry(sprite, GLOW_WIDTH_PX, record),
      });
    },

    /**
     * The fields of a street-band camera: a stemmed glow head above
     * `streetBadgeMaxM`, a circular badge below it.
     * @param {object} record The camera record.
     * @param {string} kind Its feed kind.
     * @param {boolean} active Whether it is the active camera.
     * @returns {object} The icon fields to write.
     */
    streetFields(record, kind, active) {
      if (active) return activeFields(record);
      const shape = badges ? 'badge' : 'street-glow';
      const step = badges ? badgeStep : 0;
      const hit = cachedFields(record, shape, null, kind, step);
      if (hit) return hit;
      if (badges)
        return cache(
          record,
          shape,
          null,
          kind,
          badgeFields(
            record,
            badgeSprite(kind, false, cyanAccent),
            BADGE_WIDTH_PX,
            badgeScale,
            badgeAlpha,
          ),
          step,
        );
      const sprite = glowSprite(kind, variant, cyanAccent);
      return cache(record, shape, null, kind, {
        show: true,
        image: sprite.image,
        imageLod: undefined,
        color: WHITE,
        scale: 1.0,
        alpha: 1.0,
        scaleByDistance: STREET_GLOW_SCALE_BY_DISTANCE,
        fadeByDistance: undefined,
        ...spriteGeometry(sprite, GLOW_WIDTH_PX, record),
      });
    },

    /**
     * The active camera's badge: its feed rim with focus brackets, flat on
     * its ground point.
     * @param {object} record The active camera record.
     * @returns {object} The icon fields to write.
     */
    activeFields,
  };
}
