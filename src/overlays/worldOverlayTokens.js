/**
 * @module worldOverlayTokens
 * @description Visual constants shared by the world-overlay host, painters,
 * and source presentation bridges. Keep source selection and data semantics in
 * their owning modules; this file is the single home for cross-source canvas
 * presentation values.
 */

/** The most entries of one source the overlay host keeps before projecting them. */
export const MAX_SOURCE_COHORT_LIMIT = 900;

// The page's theme, read as this module loads and again when the page changes
// theme: a canvas cannot use CSS variables, and a frame must not look them up.
// Each default is the one src/ui/styles/map-cards.css sets, for a page without
// that sheet, and stands in for a value the canvas could not use.
const _root = globalThis.document?.documentElement;
const _theme = _root && globalThis.getComputedStyle?.(_root);
const themed = (name) => _theme?.getPropertyValue?.(name)?.trim() || '';

/** A theme's `r g b` triplet as `r, g, b`, or the default. */
function channels(name, fallback) {
  const value = themed(name).split(/\s+/);
  return value.length === 3 &&
    value.every((one) => /^\d{1,3}$/.test(one) && Number(one) <= 255)
    ? value.join(', ')
    : fallback;
}

/** The colour as `#rrggbb`. */
function hex(name, fallback) {
  const value = channels(name, '');
  if (!value) return fallback;
  return (
    '#' +
    value
      .split(', ')
      .map((channel) => Number(channel).toString(16).padStart(2, '0'))
      .join('')
  );
}

function pixels(name, fallback) {
  const value = /^(\d+(?:\.\d+)?)px$/.exec(themed(name));
  return value ? Number(value[1]) : fallback;
}

/** Every value the page's theme decides, as the theme stands now. */
function readLook() {
  const CARD = channels('--map-card-rgb', '4, 12, 16');
  const LINE = channels('--map-line-rgb', '190, 232, 242');
  const LEADER = channels('--map-leader-rgb', '147, 213, 228');
  const ACCENT_RGB = channels('--map-accent-rgb', '107, 232, 255');
  const GLASS = channels('--map-glass-rgb', '2, 18, 26');
  const BRACKET = channels('--map-bracket-rgb', '0, 244, 255');
  const INK_HEX = hex('--map-ink-rgb', '#05080C');
  // Labels beside contacts are placed by one digit's width, so theirs is a
  // fixed-pitch font.
  const FIXED_FONT = themed('--map-fixed-font') || 'JetBrains Mono, monospace';
  const LABEL_RADIUS = pixels('--map-label-radius', 2);
  // Map-card fonts: JetBrains Mono has no Arabic or Hebrew glyphs and the
  // generic monospace fallback is a fixed-pitch Arabic face that stretches every
  // word; Arabic falls through to Noto Sans Arabic, Hebrew to Noto Sans Hebrew
  // (both loaded with the page fonts).
  const FONT =
    themed('--map-font') ||
    '"JetBrains Mono", "Noto Sans Arabic", "Noto Sans Hebrew", monospace';

  const NEWS_FONT =
    themed('--map-news-font') ||
    'Inter, "Noto Sans Arabic", system-ui, sans-serif';

  return {
    NEWS_CARD_FONTS: {
      title: `600 11px ${NEWS_FONT}`,
      meta: `9px ${FONT}`,
      credit: `8px ${NEWS_FONT}`,
    },
    WORLD_OVERLAY_STYLE: {
      background: `rgba(${CARD}, 0.82)`,
      selectedBackground: `rgba(${channels('--map-card-selected-rgb', '5, 18, 24')}, 0.94)`,
      border: `rgba(${LINE}, 0.18)`,
      selectedBorder: `rgba(${ACCENT_RGB}, 0.72)`,
      title: `rgba(${channels('--map-text-rgb', '232, 240, 244')}, 0.96)`,
      detail: `rgba(${channels('--map-detail-rgb', '147, 161, 173')}, 0.92)`,
      leader: `rgba(${LEADER}, 0.58)`,
      accent: hex('--map-accent-rgb', '#6be8ff'),
      // A selected or outlined mark that is not a card.
      mark: hex('--map-mark-rgb', '#00d4ff'),
      fontLabel: `500 10px ${FONT}`,
      fontTrack: `600 10px ${FONT}`,
      fontTitle: `600 12px ${FONT}`,
      fontDetail: `500 10.5px ${FONT}`,
      fontSelected: `600 13px ${FONT}`,
      fontTrackedTitle: `600 13px ${FONT}`,
      fontTrackedDetail: `500 11px ${FONT}`,
      radius: pixels('--map-card-radius', 4),
      anchorDotRadius: 3.2,
      anchorDotStrokeWidth: 1,
      anchorDotStroke: `rgba(${CARD}, 0.96)`,
      leaderWidth: 1.35,
    },
    CCTV_THUMBNAIL_STYLE: {
      padding: 4,
      titleHeight: 13,
      titleChars: 15,
      background: `rgba(${CARD}, 0.82)`,
      titleColor: `rgba(${channels('--map-caption-rgb', '210, 236, 244')}, 0.95)`,
      titleFont: `600 10px ${FIXED_FONT}`,
      accent: `rgb(${ACCENT_RGB})`,
      leader: `rgba(${ACCENT_RGB}, 0.6)`,
      rule: `rgba(${ACCENT_RGB}, 0.95)`,
      ruleHeight: 2,
      radius: LABEL_RADIUS,
    },
    NATIVE_CARD_STYLE: {
      radius: LABEL_RADIUS,
      plateAlpha: 0.84,
      borderColor: hex('--map-glass-line-rgb', '#e8f4ff'),
      borderAlpha: 0.18,
      borderWidth: 0.85,
      shelfCasingColor: INK_HEX,
      shelfCasingAlpha: 0.24,
      shelfCasingWidth: 2.0,
      shelfAccentAlpha: 0.92,
      shelfAccentWidth: 1.25,
      dividerColor: `rgba(${channels('--map-glass-line-rgb', '232, 244, 255')}, 0.12)`,
      dividerHeight: 6,
      detailColor: `rgba(${channels('--map-glass-detail-rgb', '214, 228, 236')}, 0.88)`,
      mutedColor: `rgba(${channels('--map-glass-muted-rgb', '147, 168, 182')}, 0.78)`,
      microColor: `rgba(${channels('--map-glass-small-rgb', '200, 224, 238')}, 0.86)`,
      emphasisInk: INK_HEX,
      filledInk: hex('--map-filled-ink-rgb', '#06130b'),
      emphasisStroke: `rgba(${channels('--map-chip-line-rgb', '3, 8, 12')}, 0.55)`,
      // Behind the glass close in, and around the words on it.
      smokeColor: hex('--map-smoke-rgb', '#050a12'),
      haloColor: hex('--map-halo-rgb', '#04080e'),
      padX: 8,
      padY: 6,
      minWidth: 132,
      maxWidth: 236,
      titleHeight: 15,
      lineHeight: 14,
      microGap: 6,
      chipPadX: 4,
      chipGap: 6,
      chipHeight: 13,
      tickGapPx: 10,
      morphDurationMs: 160,
      detailFadeStartMs: 80,
      detailFadeEndMs: 200,
      fontTitle: `600 12px ${FONT}`,
      fontMicro: `500 10px ${FONT}`,
      fontDetail: `500 10px ${FONT}`,
      fontChip: `700 9px ${FONT}`,
    },
    DETECTION_STYLE: {
      font: `600 10px ${FIXED_FONT}`,
      microFont: `500 9px ${FIXED_FONT}`,
      glowPx: 3,
    },
    bracket: {
      line: `rgba(${BRACKET}, 0.9)`,
      label: `rgba(${channels('--map-bracket-text-rgb', '200, 250, 255')}, 0.97)`,
      labelBg: `rgba(${GLASS}, 0.66)`,
      calloutPlate: `rgba(${GLASS}, 0.46)`,
      calloutPlateSpace: `rgba(${GLASS}, 0.54)`,
      glow: `rgba(${BRACKET}, 0.4)`,
      dim: 'rgba(150, 200, 215, 0.66)',
      cardBorder: 'rgba(255, 255, 255, 0.12)',
      blend: 'screen',
      filter: 'contrast(1.05) saturate(1.05)',
      scanline: 0.05,
      tiers: {
        civil: '#22e0ff',
        military: '#ffb347',
        sea: '#3fe0c8',
        space: '#bda4ff',
        vehicle: '#8fa6b4',
        veh_jam: '#e05252',
        veh_slow: '#f0b23e',
        veh_free: '#2ecc71',
        veh_nodata: '#c9c9c9',
        transit_bus: '#5EF08A',
        transit_trolleybus: '#B6F04A',
        transit_tram: '#FFC24A',
        transit_cable_tram: '#FF8F4A',
        transit_subway: '#FF4538',
        transit_monorail: '#FF6FB8',
        transit_rail: '#D9A6FF',
        transit_funicular: '#E8C98A',
        transit_aerial_lift: '#7FA8FF',
        transit_ferry: '#5FD6FF',
        transit_unknown: '#D8DDE5',
        fire: '#ff5a36',
        seismic: '#ff5fa2',
        launch: '#fff1c2',
        fixture: '#7fb6c4',
        site: '#c9a36a',
        emergency: '#ff3b30',
        aq_good: '#2ecc71',
        aq_moderate: '#f1c40f',
        aq_usg: '#ff8c38',
        aq_unhealthy: '#ff4538',
        aq_very_unhealthy: '#c85aff',
        aq_hazardous: '#d6336c',
      },
    },
  };
}

const look = readLook();

/** The fonts of a news card. */
export const NEWS_CARD_FONTS = look.NEWS_CARD_FONTS;

/** Shared visual tokens used by every world-overlay source. */
export const WORLD_OVERLAY_STYLE = look.WORLD_OVERLAY_STYLE;

/** Host options for a source that shows one selected, still card. */
export const SELECTED_CARD_SOURCE_OPTIONS = Object.freeze({
  cohortLimit: 1,
  collisionCapacity: 1,
  moving: false,
});

/**
 * A clicked item's card, drawn above its marker and over every other card.
 * Stateless: it comes and goes with the click, without the label arbiter's
 * 2.5 s minimum life (MIN_LIFETIME_MS); hidden behind the planet.
 */
export function selectedCard({
  id,
  title,
  details,
  accent,
  position,
  interactive = false,
}) {
  return {
    id,
    selected: true,
    interactive,
    title,
    details,
    accent,
    priority: Number.MAX_SAFE_INTEGER,
    gapPx: 15,
    verticalOnly: true,
    placement: 'above',
    stateless: true,
    horizonCull: true,
    position,
  };
}

/**
 * Where a card hangs off its marker: the gap and the leader's start follow the
 * marker size.
 */
export function cardClearance(
  markerPx,
  { minGapPx = 12, verticalOnly = true, leaderInsetPx = 6 } = {},
) {
  const gapPx = Math.max(minGapPx, markerPx + 8);
  return {
    gapPx,
    leaderOffsetPx: Math.max(2, gapPx - leaderInsetPx),
    verticalOnly,
    viewportMargin: 4,
  };
}

/** CCTV's field-tested thumbnail-card overrides on top of shared card chrome. */
export const CCTV_THUMBNAIL_STYLE = look.CCTV_THUMBNAIL_STYLE;

/**
 * Shared visual tokens for the unified native selected/tracked map card
 * (`paintNativeCard`). Mirrors `paintDetectionCallout`'s Cockpit Glass surface
 * (radius 2, `#e8f4ff` whisper hairline border, target-facing tier shelf +
 * cardinal tick T-junction, zero `shadowBlur`) so ambient labels and selected
 * cards belong to one coherent AR family.
 */
export const NATIVE_CARD_STYLE = look.NATIVE_CARD_STYLE;

/** Detection fonts and compositor glow retained for the sensor overlay. */
export const DETECTION_STYLE = look.DETECTION_STYLE;

/**
 * Alpha of the tracked readout card's backing plate — the legibility reference
 * every other backing is measured against. Derived from
 * `WORLD_OVERLAY_STYLE.background` and asserted against it in unit tests, so a
 * future retune of the card cannot silently desynchronize the ambient family.
 */
export const CARD_PLATE_ALPHA = 0.82;

/**
 * What survives of a callout plate when SKY, not ground, is behind the label.
 *
 * The plate exists to hold small mono text against sunlit imagery. Against the
 * horizon it has no job to do — there is nothing bright and busy to separate
 * the text from — and at full strength it reads as a row of dark boxes pasted
 * on an empty sky, where bare text reads better.
 *
 * So the plate is SCALED here rather than replaced: every theme keeps its own
 * hue and its own relative weight, and the sky case lands at a whisper that is
 * visually the old bare text while still catching a bright cloud. Which case a
 * given label is in comes from `skyBackdropFactor`, blended across a band so
 * contacts crossing the horizon fade instead of popping.
 */
export const SKY_PLATE_SCALE = 0.22;

/**
 * Sensor-style palettes for the host-owned detection paint lane.
 *
 * `labelBg` is the SCANLINE wash colour and stays on the screen-blended sensor
 * surface. `calloutPlate`/`calloutPlateSpace` are the callout backings and are
 * painted on the shared normal-blend canvas; they are deliberately separate
 * tokens so retuning label legibility can never shift the scanline wash.
 * Each keeps its theme's hue so a plate reads as amber/green/thermal chrome
 * rather than a neutral box dropped on top of the sensor image.
 */
export const DETECTION_THEME_MAP = Object.freeze({
  retro: {
    line: 'rgba(255, 176, 56, 0.88)',
    label: 'rgba(255, 216, 128, 0.95)',
    labelBg: 'rgba(30, 12, 0, 0.72)',
    calloutPlate: 'rgba(30, 12, 0, 0.48)',
    calloutPlateSpace: 'rgba(30, 12, 0, 0.56)',
    glow: 'rgba(255, 176, 56, 0.45)',
    dim: 'rgba(230, 190, 140, 0.62)',
    cardBorder: 'rgba(255, 210, 150, 0.16)',
    blend: 'screen',
    filter: 'contrast(1.08) saturate(1.04)',
    scanline: 0.085,
    tiers: {
      civil: '#ffd27a',
      military: '#ff8a3c',
      sea: '#ffc06a',
      space: '#ffe0a0',
      vehicle: '#d0a060',
      veh_jam: '#ff3b30',
      veh_slow: '#ffb300',
      veh_free: '#00ff66',
      veh_nodata: '#c9c9c9',
      transit_bus: '#5EF08A',
      transit_trolleybus: '#B6F04A',
      transit_tram: '#FFC24A',
      transit_cable_tram: '#FF8F4A',
      transit_subway: '#FF4538',
      transit_monorail: '#FF6FB8',
      transit_rail: '#D9A6FF',
      transit_funicular: '#E8C98A',
      transit_aerial_lift: '#7FA8FF',
      transit_ferry: '#5FD6FF',
      transit_unknown: '#D8DDE5',
      fire: '#ff5a36',
      seismic: '#ff5fa2',
      launch: '#fff1c2',
      fixture: '#7fb6c4',
      site: '#c9a36a',
      emergency: '#ff3b30',
      aq_good: '#2ecc71',
      aq_moderate: '#f1c40f',
      aq_usg: '#ff8c38',
      aq_unhealthy: '#ff4538',
      aq_very_unhealthy: '#c85aff',
      aq_hazardous: '#d6336c',
    },
  },
  surveillance: {
    line: 'rgba(120, 255, 130, 0.9)',
    label: 'rgba(225, 255, 210, 0.97)',
    labelBg: 'rgba(6, 16, 6, 0.78)',
    calloutPlate: 'rgba(6, 16, 6, 0.48)',
    calloutPlateSpace: 'rgba(6, 16, 6, 0.56)',
    glow: 'rgba(120, 255, 120, 0.42)',
    dim: 'rgba(170, 205, 160, 0.62)',
    cardBorder: 'rgba(190, 255, 190, 0.18)',
    blend: 'screen',
    filter: 'contrast(1.12) saturate(1.12)',
    scanline: 0.09,
    tiers: {
      civil: '#8fe89a',
      military: '#ff5a47',
      sea: '#a6f0c0',
      space: '#9fe8ff',
      vehicle: '#ffc24a',
      veh_jam: '#ff4538',
      veh_slow: '#ffc24a',
      veh_free: '#45d8ff',
      veh_nodata: '#dcdcdc',
      transit_bus: '#5EF08A',
      transit_trolleybus: '#B6F04A',
      transit_tram: '#FFC24A',
      transit_cable_tram: '#FF8F4A',
      transit_subway: '#FF4538',
      transit_monorail: '#FF6FB8',
      transit_rail: '#D9A6FF',
      transit_funicular: '#E8C98A',
      transit_aerial_lift: '#7FA8FF',
      transit_ferry: '#5FD6FF',
      transit_unknown: '#D8DDE5',
      fire: '#ff5a36',
      seismic: '#ff5fa2',
      launch: '#fff1c2',
      fixture: '#7fb6c4',
      site: '#c9a36a',
      emergency: '#ff3b30',
      aq_good: '#2ecc71',
      aq_moderate: '#f1c40f',
      aq_usg: '#ff8c38',
      aq_unhealthy: '#ff4538',
      aq_very_unhealthy: '#c85aff',
      aq_hazardous: '#d6336c',
    },
  },
  thermal: {
    line: 'rgba(255, 224, 170, 0.95)',
    label: 'rgba(255, 236, 208, 0.98)',
    labelBg: 'rgba(20, 20, 20, 0.66)',
    calloutPlate: 'rgba(20, 20, 20, 0.46)',
    calloutPlateSpace: 'rgba(20, 20, 20, 0.54)',
    glow: 'rgba(255, 224, 170, 0.42)',
    dim: 'rgba(245, 222, 196, 0.74)',
    cardBorder: 'rgba(255, 255, 255, 0.15)',
    blend: 'screen',
    filter: 'contrast(1.1) saturate(1.08)',
    scanline: 0.04,
    tiers: {
      civil: '#ffffff',
      military: '#ff7a5c',
      sea: '#ffd0b0',
      space: '#d0e0ff',
      vehicle: '#ffcf9f',
      veh_jam: '#ff4538',
      veh_slow: '#ffc24a',
      veh_free: '#2ecc71',
      veh_nodata: '#d8d8d8',
      transit_bus: '#5EF08A',
      transit_trolleybus: '#B6F04A',
      transit_tram: '#FFC24A',
      transit_cable_tram: '#FF8F4A',
      transit_subway: '#FF4538',
      transit_monorail: '#FF6FB8',
      transit_rail: '#D9A6FF',
      transit_funicular: '#E8C98A',
      transit_aerial_lift: '#7FA8FF',
      transit_ferry: '#5FD6FF',
      transit_unknown: '#D8DDE5',
      fire: '#ff5a36',
      seismic: '#ff5fa2',
      launch: '#fff1c2',
      fixture: '#7fb6c4',
      site: '#c9a36a',
      emergency: '#ff3b30',
      aq_good: '#2ecc71',
      aq_moderate: '#f1c40f',
      aq_usg: '#ff8c38',
      aq_unhealthy: '#ff4538',
      aq_very_unhealthy: '#c85aff',
      aq_hazardous: '#d6336c',
    },
  },
  _default: look.bracket,
});

function plateWithAlpha(rgba, alpha) {
  const match = /rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,/.exec(String(rgba));
  return match
    ? `rgba(${match[1]}, ${match[2]}, ${match[3]}, ${alpha})`
    : `rgba(${channels('--map-glass-rgb', '2, 18, 26')}, ${alpha})`;
}

/**
 * Precomputed native-card backing plates derived directly from each detection
 * theme's `calloutPlate` hue at `NATIVE_CARD_STYLE.plateAlpha` (0.84), plus a
 * neutral dark glass tone for monochrome Noir. Resolved as the page's theme is read, so
 * theme switches and per-frame paints allocate nothing.
 */
export const NATIVE_CARD_THEME_PLATES = {
  retro: plateWithAlpha(
    DETECTION_THEME_MAP.retro.calloutPlate,
    NATIVE_CARD_STYLE.plateAlpha,
  ),
  surveillance: plateWithAlpha(
    DETECTION_THEME_MAP.surveillance.calloutPlate,
    NATIVE_CARD_STYLE.plateAlpha,
  ),
  thermal: plateWithAlpha(
    DETECTION_THEME_MAP.thermal.calloutPlate,
    NATIVE_CARD_STYLE.plateAlpha,
  ),
  noir: `rgba(18, 18, 20, ${NATIVE_CARD_STYLE.plateAlpha})`,
  _default: plateWithAlpha(
    DETECTION_THEME_MAP._default.calloutPlate,
    NATIVE_CARD_STYLE.plateAlpha,
  ),
};

/**
 * Resolve any visual preset / alias (`crt`, `nvg`, `flir`, `noir`, `normal`,
 * `satellite`, etc.) to a canonical overlay theme key.
 * @param {string|null|undefined} themeName
 * @returns {'retro'|'surveillance'|'thermal'|'noir'|'_default'}
 */
export function resolveOverlayThemeKey(themeName) {
  const raw = String(themeName || '')
    .trim()
    .toLowerCase();
  if (raw === 'retro' || raw === 'crt') return 'retro';
  if (raw === 'surveillance' || raw === 'nvg') return 'surveillance';
  if (raw === 'thermal' || raw === 'flir') return 'thermal';
  if (raw === 'noir') return 'noir';
  return '_default';
}

/**
 * Return the precomputed 0.84-alpha native-card plate color for a visual theme.
 * @param {string|null|undefined} themeName
 * @returns {string}
 */
export function nativeCardPlateForTheme(themeName) {
  return NATIVE_CARD_THEME_PLATES[resolveOverlayThemeKey(themeName)];
}

/**
 * Precomputed translucent Cockpit Glass callout plates derived directly from
 * each detection theme's `calloutPlate` so ambient glass labels/cards share
 * the exact backdrop grammar as Flights/Vessels/Satellites callouts.
 */
export const GLASS_CALLOUT_THEME_PLATES = {
  retro: DETECTION_THEME_MAP.retro.calloutPlate,
  surveillance: DETECTION_THEME_MAP.surveillance.calloutPlate,
  thermal: DETECTION_THEME_MAP.thermal.calloutPlate,
  noir: 'rgba(18, 18, 20, 0.46)',
  _default: DETECTION_THEME_MAP._default.calloutPlate,
};

/**
 * Return the precomputed translucent callout plate color for a visual theme.
 * @param {string|null|undefined} themeName
 * @returns {string}
 */
export function glassCalloutPlateForTheme(themeName) {
  return GLASS_CALLOUT_THEME_PLATES[resolveOverlayThemeKey(themeName)];
}

/**
 * Parse `#RRGGBB`, `"r, g, b"`, or `rgb(r, g, b)`/`rgba(r, g, b, a)` into RGB
 * channels. Portable helper kept inside `worldOverlayTokens` to avoid crossing
 * package boundaries into `detectionDraw.js`.
 * @param {string} color
 * @returns {{r:number,g:number,b:number}|null}
 */
function parseOverlayRgb(color) {
  if (typeof color !== 'string') return null;
  const text = color.trim();
  const hex = /^#([0-9a-f]{6})$/i.exec(text);
  if (hex) {
    const value = Number.parseInt(hex[1], 16);
    return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 };
  }
  const triplet = /^(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})$/.exec(text);
  if (triplet) {
    return {
      r: Number(triplet[1]),
      g: Number(triplet[2]),
      b: Number(triplet[3]),
    };
  }
  const rgb =
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,[^)]+)?\)$/.exec(
      text,
    );
  if (rgb) {
    return { r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]) };
  }
  return null;
}

/**
 * Normalize bare `"r, g, b"` source accents (used by vessel/FIRMS cards) into
 * valid Canvas2D CSS `rgb(r, g, b)` strings; hex/rgb/rgba pass through.
 * @param {string|null|undefined} color
 * @returns {string}
 */
export function normalizeOverlayColor(color) {
  const text = String(color || WORLD_OVERLAY_STYLE.accent).trim();
  const triplet = /^(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})$/.exec(text);
  if (triplet) return `rgb(${triplet[1]}, ${triplet[2]}, ${triplet[3]})`;
  return text || WORLD_OVERLAY_STYLE.accent;
}

/**
 * Mix a hex, `"r, g, b"`, or `rgb()` accent colour toward white by `pct`
 * (0..1) so tier-tinted card titles read crisply over dark glass while
 * preserving hue identity.
 * @param {string} color
 * @param {number} [pct=0.28]
 * @returns {string}
 */
export function mixColorTowardWhite(color, pct = 0.28) {
  const parsed = parseOverlayRgb(color);
  if (!parsed) return normalizeOverlayColor(color);
  const ratio = Math.max(0, Math.min(1, Number(pct) || 0));
  const r = Math.round(parsed.r * (1 - ratio) + 255 * ratio);
  const g = Math.round(parsed.g * (1 - ratio) + 255 * ratio);
  const b = Math.round(parsed.b * (1 - ratio) + 255 * ratio);
  return `rgb(${r}, ${g}, ${b})`;
}

const _lookListeners = new Set();
let _lookRevision = 0;

/** Changes with the page's theme: a key for what was painted in one. */
export const overlayLookRevision = () => _lookRevision;

/**
 * Called after the page changes theme, with the new values already in the
 * exports above. `renewed` is a card value of the old look as the new one has
 * it, for what was copied from them; any other value comes back as it was.
 * @param {(renewed: (value: *) => *) => void} listener
 * @returns {() => void} Stops the calls.
 */
export function onOverlayLook(listener) {
  _lookListeners.add(listener);
  return () => _lookListeners.delete(listener);
}

/** Take the page's theme as it is now: the same objects, with its values. */
export function refreshOverlayLook() {
  const next = readLook();
  const swaps = new Map();
  for (const [name, values] of Object.entries(next)) {
    // Bracket colours are looked up as they are drawn, never copied.
    if (name !== 'bracket')
      for (const [key, value] of Object.entries(values))
        // Only the news layer uses the mark, and it draws its markers again;
        // other layers have that colour as their own.
        if (
          key !== 'mark' &&
          typeof value === 'string' &&
          look[name][key] !== value
        )
          swaps.set(look[name][key], value);
    Object.assign(look[name], values);
  }
  NATIVE_CARD_THEME_PLATES._default = plateWithAlpha(
    look.bracket.calloutPlate,
    NATIVE_CARD_STYLE.plateAlpha,
  );
  GLASS_CALLOUT_THEME_PLATES._default = look.bracket.calloutPlate;
  _lookRevision++;
  const renewed = (value) => swaps.get(value) ?? value;
  for (const listener of _lookListeners) listener(renewed);
}

if (_theme && typeof globalThis.MutationObserver === 'function')
  new globalThis.MutationObserver(refreshOverlayLook).observe(_root, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });
