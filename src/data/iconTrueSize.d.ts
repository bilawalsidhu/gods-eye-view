/** Smoothing band (CSS px) of the finite-support quadratic smooth-max. */
export declare const ICON_SMOOTH_MAX_K_PX: number;

/** Drawn size (CSS px) where a view sprite starts fading in from its flat glyph. */
export declare const VIEW_GLYPH_FADE_MIN_PX: number;

/** Drawn size (CSS px) where a view sprite reaches 100% (no flat glyph mixed). */
export declare const VIEW_GLYPH_FADE_MAX_PX: number;

/** Minimum apparent world diameter (CSS px) to pre-warm a hidden 3D model. */
export declare const MODEL_HANDOFF_MIN_PREWARM_PX: number;

/** Minimum apparent world diameter (CSS px) to add (show) a 3D model. */
export declare const MODEL_HANDOFF_MIN_ADD_PX: number;

/** Minimum apparent world diameter (CSS px) to keep an active 3D model. */
export declare const MODEL_HANDOFF_MIN_KEEP_PX: number;

/** Maximum temporary boost applied to a 3D model inside the smooth-max handoff band. */
export declare const MODEL_HANDOFF_MAX_BOOST: number;

/** Default wall-clock dissolve duration (seconds) across a 2D↔3D handoff. */
export declare const MODEL_DISSOLVE_S: number;

/** Default wall-clock dissolve duration (milliseconds) when silhouette matches. */
export declare const MODEL_DISSOLVE_MS: number;

/** Wall-clock dissolve duration (milliseconds) when shape changes (badge ↔ vehicle). */
export declare const MODEL_DISSOLVE_SHAPE_CHANGE_MS: number;

/** Wall-clock seconds since the shared wall epoch. */
export declare function wallClockSeconds(nowMs?: number): number;

/** Finite-support C¹ quadratic smooth-max of `a` and `b` over band `k`. */
export declare function iconSmoothMax(a: number, b: number, k?: number): number;

/** Perspective world diameter projected to CSS pixels, or 0 when unavailable. */
export declare function iconTrueSizePx(
  trueSizeM: number,
  metersPerPixel: number,
): number;

/** Drawn sprite size (CSS px) combining symbolic size and true world size. */
export declare function iconDrawnPx(
  symPx: number,
  trueSizeM: number,
  metersPerPixel: number,
  k?: number,
): number;

/** Apparent-size thresholds (CSS px of `truePx`) for pre-warming, adding and keeping a 3D model. */
export declare function iconModelHandoffThresholds(
  symPx: number,
  k?: number,
): { prewarmPx: number; addPx: number; keepPx: number };

/** Per-frame `minPixelSize` matching the sprite in the handoff band, or 0 (`1.0×`) at deep zoom. */
export declare function iconModelMatchMinPixelSize(params: {
  symPx: number;
  truePx: number;
  trueSizeM: number;
  modelDiameterM: number;
  k?: number;
  maxBoost?: number;
}): number;

/** Distance-driven blend weight in `[0, 1]` across `[symPx - 2k, symPx]`. */
export declare function iconTrueSizeTintMix(
  symPx: number,
  truePx: number,
  k?: number,
): number;

/** Far-zoom weight in `[0, 1]` from crisp flat glyph (`0`) to 3D angle view (`1`). */
export declare function iconViewGlyphWeight(drawnPx: number): number;

/** Wall-clock dissolve multiplier in `[0, 1]`. */
export declare function iconDissolveAlpha(
  wallTime: number,
  t0: number,
  rate: number,
): number;

/** Start a dissolve continuously from an existing dissolve's current opacity. */
export declare function iconDissolveReverse(
  existing:
    | { startedAtMs: number; durationMs: number; direction: 'in' | 'out' }
    | null
    | undefined,
  nextDirection: 'in' | 'out',
  nowMs?: number,
  durationMs?: number,
): { startedAtMs: number; durationMs: number; direction: 'in' | 'out' };

/** CSS metres per pixel at `position` along `pose.direction`. */
export declare function cssMetersPerPixel(
  pose:
    | {
        position: { x: number; y: number; z: number };
        direction: { x: number; y: number; z: number };
        fovy: number;
      }
    | null
    | undefined,
  position: { x: number; y: number; z: number } | null | undefined,
  viewportHeightCssPx: number,
): number;

/** Match Cesium's shader-side NearFarScalar interpolation (distance² ** 0.2). */
export declare function iconNearFarScale(
  curve:
    | { near: number; nearValue: number; far: number; farValue: number }
    | null
    | undefined,
  distanceM: number,
): number;

/**
 * Sizes many icons against one camera, allocating nothing: what
 * `cssMetersPerPixel`, `iconNearFarScale`, `iconDrawnPx` and the recession
 * scale give, bit for bit, read and written through its own fields.
 */
export declare class IconSizer {
  constructor();
  /** In: where the icon is (ECEF m), for `measure`. */
  posX: number;
  posY: number;
  posZ: number;
  /** In: the icon's symbolic size (CSS px), for `drawn`. */
  symPx: number;
  /** In: the icon's true diameter (m), for `drawn`. */
  trueSizeM: number;
  /** Out (`measure`): distance from the eye, m. */
  readonly rangeM: number;
  /** Out (`measure`): CSS metres per pixel there, NaN as `cssMetersPerPixel` gives it. */
  readonly metersPerPixel: number;
  /** Out (`measure`): the near-far scale. */
  readonly nearFarScale: number;
  /** Out (`measureRecede`): the recession scale. */
  readonly recedeScale: number;
  /** Out (`drawn`): the drawn size, CSS px. */
  readonly drawnPx: number;
  view(
    pose:
      | {
          position: { x: number; y: number; z: number };
          direction: { x: number; y: number; z: number };
          fovy: number;
        }
      | null
      | undefined,
    eye: { x: number; y: number; z: number } | null | undefined,
    viewportHeightCssPx: number,
  ): void;
  recedeBy(
    frame: {
      active: boolean;
      limbM: number;
      strength: number;
      shrink?: number;
    },
    params: { startLimbRatio: number; scaleFloor: number },
  ): void;
  measure(
    curve:
      | { near: number; nearValue: number; far: number; farValue: number }
      | null
      | undefined,
  ): void;
  measureRecede(): void;
  drawn(): void;
}

/** Eye-space depth (metres) at which `trueSizeM` spans `targetPx` CSS pixels. */
export declare function modelHandoffRangeM(
  trueSizeM: number,
  targetPx: number,
  pose: { fovy: number } | null | undefined,
  viewportHeightCssPx: number,
): number;

/**
 * Fit a two-pixel bracket around the across, along and vertical dimensions of
 * the visual, in the same units as `unitsPerPixel`.
 */
export declare function sizeOrientedBracket(
  out: { bracketHalfWidth: number; bracketHalfHeight: number },
  pose: {
    right: { x: number; y: number; z: number };
    up: { x: number; y: number; z: number };
  },
  frame: ArrayLike<number>,
  beam: number,
  length: number,
  verticalHalfExtent: number,
  unitsPerPixel: number,
): void;

/** Shared GLSL snippet matching the JS helpers bit-for-bit. */
export declare const ICON_TRUE_SIZE_GLSL: string;
