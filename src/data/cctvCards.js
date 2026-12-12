/**
 * @module cctvCards
 * @description Screen-space thumbnail cards for the citywide ambient CCTV tier. Small
 * canvas cards show the latest paced static frame at each LOD-selected camera's screen
 * position.
 *
 * The shared world-overlay host owns projection, collision, paint and hit rectangles. The
 * CCTV layer (src/layers/cctv/cards.js) selects cameras on moveEnd with LOD and grace,
 * and fetches frames through the policy-gated pacer. This module owns the pure card
 * policy helpers for decluttering, frame persistence, retry pacing and cache pruning. It
 * supplies stable frame slots to the host.
 *
 * Zero-flicker contract:
 * - An AMBIENT entry whose frame slot has no drawn frame yet (`stamp === 0`)
 *   renders NOTHING — no placeholder, no chip. The camera icon alone carries
 *   it. Sole exception: a PINNED (hover-summoned, `entry.pinned === true`)
 *   entry paints its chrome at once, with an empty thumb until its fast-tracked
 *   frame lands.
 * - Entries hold a LIVE reference to their per-camera frame slot; when a
 *   fetched frame lands (applyFrameResult assigned onto the stable slot) the
 *   card appears/updates on the next postRender without any entry rebuild.
 * - A failed fetch never clears a drawn frame (applyFrameResult persistence).
 *
 * Edge fade consistency: cards fade toward the screen edges via the SAME radial
 * keyhole ramp the detection overlay uses (keyholeLabelAlphaFromGeometry — opaque
 * inside the central keyhole, linear feather outward), multiplied with the shared
 * distance ramp (cardAlpha).
 */

import { VIEW_BAND_BOUNDS_M, VIEW_BAND_HYSTERESIS } from './viewBands.js';
import { CCTV_THUMBNAIL_STYLE } from '../overlays/worldOverlayTokens.js';

// ─── Card geometry / style constants ───────────────────────────────────────

/** Thumbnail display size (CSS px, 16:9). */
const CCTV_CARD_THUMB_W = 96;
const CCTV_CARD_THUMB_H = 54;
/** Offscreen frame-canvas size (2x thumb for DPI crispness). */
export const CCTV_FRAME_CANVAS_W = 192;
export const CCTV_FRAME_CANVAS_H = 108;
/**
 * Min screen separation between accepted card anchors (greedy declutter).
 * 112 px exceeds the 104 px card width, so accepted boxes cannot overlap. This controls
 * card density.
 */
export const CCTV_CARD_MIN_SEP_PX = 112;
/** Ambient cards yield the top HUD band to mission text and controls. */
const CCTV_CARD_SAFE_TOP_RATIO = 0.18;
const CCTV_CARD_SAFE_TOP_MAX_PX = 150;
/** Bounded thumbnail cache (frame slots kept beyond the live card set). */
export const CCTV_FRAME_CACHE_MAX = 96;

// Altitude scaling for active cards: full size up to 1,800 m, 0.45 at 6,000 m
// and 0.35 at 9,500 m; fades out across 7,500–9,500 m.
const CCTV_CARD_SCALE_FULL_M = 1_800;
const CCTV_CARD_SCALE_MID_M = 6_000;
export const CCTV_CARD_FADE_START_M = 7_500;
export const CCTV_CARD_FADE_END_M = 9_500;
const CCTV_CARD_SCALE_AT_MID = 0.45;
const CCTV_CARD_SCALE_MIN = 0.35;

// Ambient CCTV thumbnail cards appear only at deep street zoom (<= 2 km) so
// city, regional, and macro views stay clean micro-dots and compact counts.
export const CCTV_AMBIENT_CARD_FADE_START_M = 1_600;
export const CCTV_AMBIENT_CARD_FADE_END_M = 2_000;
// Hover-summoned previews are in full across City and District, the bands
// Smart Layers switches Cameras on in, and fade out by the height a climbing
// view leaves City for Metro (50.4 km).
export const CCTV_HOVER_CARD_FADE_START_M = VIEW_BAND_BOUNDS_M[4];
export const CCTV_HOVER_CARD_FADE_END_M = Math.round(
  VIEW_BAND_BOUNDS_M[4] * (1 + VIEW_BAND_HYSTERESIS),
);

/**
 * Highest viewer altitude (metres) where background CCTV frame prefetch and
 * bulk view-geometry loading run (35 km). Kept separate from the hover-preview
 * fade ceiling (`CCTV_HOVER_CARD_FADE_END_M`, 50.4 km) so city-entry views and
 * manual high-altitude enables (including on constrained devices) skip bulk
 * prefetching and avoid showing `LOADING FRAMES X/Y` above 35 km, while
 * intentional hover previews and explicitly selected cameras still load on
 * demand.
 */
export const CCTV_FRAME_PREFETCH_MAX_ALTITUDE_M = 35_000;

/**
 * Whether background/bulk CCTV frame prefetch and view-geometry loading are
 * allowed at `eyeHeightM`. Non-finite heights (missing camera pose) count as
 * allowed so contexts without an altitude degrade safely.
 * @param {number|null|undefined} eyeHeightM
 * @param {number} [maxAltitudeM=CCTV_FRAME_PREFETCH_MAX_ALTITUDE_M]
 * @returns {boolean}
 */
export function allowsCctvFramePrefetch(
  eyeHeightM,
  maxAltitudeM = CCTV_FRAME_PREFETCH_MAX_ALTITUDE_M,
) {
  return !Number.isFinite(eyeHeightM) || eyeHeightM <= maxAltitudeM;
}

// Frame-fetch pacing.
/** Steady-state global gate: one card-frame fetch per second. */
export const CCTV_CARD_FETCH_STEADY_SPACING_MS = 1_000;
/** Cold-fill burst spacing between fetch launches. */
export const CCTV_CARD_FETCH_BURST_SPACING_MS = 250;
/** Cold-fill burst max concurrent in-flight fetches. */
export const CCTV_CARD_FETCH_BURST_LIMIT = 4;

/** Distance fade: full inside 70%, gone past this (metro scale stays live). */
const FADE_DISTANCE_M = 150000;
/** Base per-camera retry spacing; doubles per consecutive failure. */
const RETRY_BASE_MS = 15_000;
const RETRY_MAX_MS = 5 * 60 * 1000;

export const CCTV_OVERLAY_SOURCE_ID = 'cctv';
/** The source a CCTV count marker takes clicks as. */
export const CCTV_COUNT_CARD_SOURCE_ID = 'cctv-count';
const CCTV_THUMBNAIL_ALTITUDE_SCALE = Object.freeze({
  fullEnd: CCTV_CARD_SCALE_FULL_M,
  midEnd: CCTV_CARD_SCALE_MID_M,
  end: CCTV_CARD_FADE_END_M,
  midValue: CCTV_CARD_SCALE_AT_MID,
  endValue: CCTV_CARD_SCALE_MIN,
  smoothToMid: true,
});

// ─── Pure helpers (exported for unit tests — no Cesium, no DOM) ────────────

/**
 * Greedy nearest-first screen-space declutter over LOD-selected candidates
 * (the vessel/FIRMS min-separation idiom): accept a candidate only when its
 * anchor keeps `minSepPx` from every already-accepted anchor, so cards never
 * pile onto each other or bury neighboring camera icons.
 * @param {Array<{id:string,sx:number,sy:number,distanceKm:number}>} candidates
 * @param {Object} [options]
 * @param {number} [options.minSepPx]
 * @param {number} [options.limit]
 * @returns {string[]} Accepted ids, nearest-first.
 */
export function declutterCctvCards(
  candidates,
  { minSepPx = CCTV_CARD_MIN_SEP_PX, limit = Infinity } = {},
) {
  const valid = (Array.isArray(candidates) ? candidates : [])
    .filter(
      (c) =>
        c &&
        typeof c.id === 'string' &&
        c.id &&
        Number.isFinite(c.sx) &&
        Number.isFinite(c.sy),
    )
    .sort(
      (a, b) =>
        (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity) ||
        a.id.localeCompare(b.id),
    );
  const minSq = minSepPx * minSepPx;
  const accepted = [];
  const acceptedIds = [];
  for (const candidate of valid) {
    if (acceptedIds.length >= limit) break;
    let clear = true;
    for (let i = 0; i < accepted.length; i++) {
      const dx = candidate.sx - accepted[i].sx;
      const dy = candidate.sy - accepted[i].sy;
      if (dx * dx + dy * dy < minSq) {
        clear = false;
        break;
      }
    }
    if (!clear) continue;
    accepted.push(candidate);
    acceptedIds.push(candidate.id);
  }
  return acceptedIds;
}

/**
 * Cold-fill burst pacing as a pure decision, so the pacer tick stays trivially
 * testable. While any selected card still lacks its FIRST frame (`coldFill`), up
 * to `CCTV_CARD_FETCH_BURST_LIMIT` fetches may be in flight with
 * `CCTV_CARD_FETCH_BURST_SPACING_MS` between launches; once every selected card
 * has a first frame the layer drops back to the steady-state global gate (single
 * in-flight fetch, one launch per second — an in-flight fetch still blocks the
 * tick, so slow responses only lower the rate).
 * @param {Object} [input]
 * @param {boolean} [input.coldFill] - A selected card lacks its first frame.
 * @param {number} [input.inFlight] - Current in-flight fetch count.
 * @param {number} [input.sinceLastLaunchMs] - Ms since the last fetch launch.
 * @returns {{mode:('burst'|'steady'), launch:boolean}}
 */
export function cardFetchPolicy({
  coldFill = false,
  inFlight = 0,
  sinceLastLaunchMs = Infinity,
} = {}) {
  if (coldFill) {
    return {
      mode: 'burst',
      launch:
        inFlight < CCTV_CARD_FETCH_BURST_LIMIT &&
        sinceLastLaunchMs >= CCTV_CARD_FETCH_BURST_SPACING_MS,
    };
  }
  return {
    mode: 'steady',
    launch:
      inFlight === 0 && sinceLastLaunchMs >= CCTV_CARD_FETCH_STEADY_SPACING_MS,
  };
}

/**
 * Creates an empty per-camera frame slot. Slots are STABLE objects — card
 * entries reference them directly, and fetch results are Object.assign-ed
 * onto them (via applyFrameResult) so the renderer sees new frames without
 * an entry rebuild.
 * @returns {{frame:*, stamp:number, failCount:number, lastAttemptAt:number}}
 */
export function createFrameSlot() {
  return { frame: null, stamp: 0, failCount: 0, lastAttemptAt: 0 };
}

/**
 * The no-flicker persistence rule, as a pure state transition. A successful
 * fetch replaces the frame and stamps it; a FAILED fetch keeps the previous
 * frame and stamp untouched (the drawn card persists) and only bumps the
 * failure count for retry backoff.
 * @param {{frame:*, stamp:number, failCount:number, lastAttemptAt:number}} prev
 * @param {{ok:boolean, frame?:*}} result
 * @param {number} nowMs
 * @returns {{frame:*, stamp:number, failCount:number, lastAttemptAt:number}}
 */
export function applyFrameResult(prev, result, nowMs) {
  const base = prev || createFrameSlot();
  if (result?.ok && result.frame) {
    return {
      frame: result.frame,
      stamp: nowMs,
      failCount: 0,
      lastAttemptAt: nowMs,
    };
  }
  return {
    frame: base.frame,
    stamp: base.stamp,
    failCount: (base.failCount || 0) + 1,
    lastAttemptAt: nowMs,
  };
}

/**
 * Per-camera attempt spacing: a base gap between attempts, doubling per
 * consecutive failure, capped (a dead source settles at one try per 5 min).
 * @param {number} failCount
 * @returns {number}
 */
export function frameRetryDelayMs(failCount) {
  const fails = Math.max(0, Number(failCount) || 0);
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** fails);
}

/**
 * Whether a frame fetch should be attempted for a slot: the slot must be
 * stale against its source cadence (or never filled), and past the retry
 * spacing since its last attempt.
 * @param {{stamp:number, failCount:number, lastAttemptAt:number}|null} slot
 * @param {number} refreshMs - Source cadence (staticFrameRefreshMs).
 * @param {number} nowMs
 * @returns {boolean}
 */
export function frameFetchDue(slot, refreshMs, nowMs) {
  if (!slot) return false;
  const stale = !(slot.stamp > 0) || nowMs - slot.stamp >= refreshMs;
  if (!stale) return false;
  if (!(slot.lastAttemptAt > 0)) return true;
  return nowMs - slot.lastAttemptAt >= frameRetryDelayMs(slot.failCount);
}

/**
 * Plans the bounded-LRU prune of the thumbnail cache: live card ids are
 * NEVER dropped (their persisted frames are the no-flicker guarantee, grace
 * included); beyond them the newest-stamped slots fill the cap and the rest
 * are dropped.
 * @param {Array<{id:string, stamp:number}>} slots - Cached slot ids + stamps.
 * @param {Iterable<string>} keepIds - Live card ids (selection + grace).
 * @param {number} [cap]
 * @returns {string[]} Ids to drop from the cache.
 */
export function planFrameCachePrune(
  slots,
  keepIds,
  cap = CCTV_FRAME_CACHE_MAX,
) {
  const keep = new Set(keepIds);
  const spare = (Array.isArray(slots) ? slots : [])
    .filter((slot) => slot && typeof slot.id === 'string' && !keep.has(slot.id))
    .sort(
      (a, b) => (b.stamp || 0) - (a.stamp || 0) || a.id.localeCompare(b.id),
    );
  const capacity = Math.max(0, cap - keep.size);
  return spare.slice(capacity).map((slot) => slot.id);
}

/**
 * Build the normalized source-side presentation for one CCTV thumbnail. The
 * stable frame slot is passed by reference; the host reads `slot.frame` on
 * every paint, so a successful fetch appears without rebuilding the entry and
 * a failed fetch cannot clear the last successful pixels.
 * @param {object} input
 * @param {string} input.id
 * @param {object} input.position
 * @param {string} input.title
 * @param {{frame:*,stamp:number}} input.frameSlot
 * @param {number} [input.rank=0]
 * @param {boolean} [input.pinned=false]
 * @param {boolean} [input.active=false]
 * @param {number} [input.gapPx=16]
 * @returns {object}
 */
export function createCctvThumbnailOverlayEntry({
  id,
  position,
  title,
  frameSlot,
  rank = 0,
  pinned = false,
  active = false,
  gapPx = 16,
} = {}) {
  const hostGap = Math.max(14, (Number(gapPx) || 14) + 6);
  const ambient = !pinned && !active;
  return {
    id,
    position,
    variant: 'thumbnail',
    // Ambient CCTV thumbnails sit in the `surface-marker` lane so they dim to
    // 0.35x over live contacts and never claim occupied collision rects
    // against callouts; `worldOverlay` paints `thumbnail` entries in this lane
    // on the z6 shared canvas strictly after `detection-surface-brackets`
    // (street traffic) and strictly before `detection-callouts` (Flights /
    // Vessels / Satellites). Hover-summoned and active camera cards remain in
    // the interactive `thumbnail` lane above both.
    paintLane: ambient ? 'surface-marker' : 'thumbnail',
    title,
    details: [],
    image: frameSlot,
    requireImage: true,
    accent: CCTV_THUMBNAIL_STYLE.accent,
    priority: active ? 1_000_000 : pinned ? 900_000 : 100_000 - rank,
    selected: false,
    pinned,
    protected: active,
    active,
    collisionGroup: 'ambient-card',
    zIndex: ambient ? 10 : 50,
    interactive: true,
    minDistance: 0,
    maxDistance: FADE_DISTANCE_M,
    distanceFadeStartRatio: 0.7,
    altitudeScale: active ? CCTV_THUMBNAIL_ALTITUDE_SCALE : null,
    altitudeFadeStart: active
      ? CCTV_CARD_FADE_START_M
      : pinned
        ? CCTV_HOVER_CARD_FADE_START_M
        : CCTV_AMBIENT_CARD_FADE_START_M,
    altitudeFadeEnd: active
      ? CCTV_CARD_FADE_END_M
      : pinned
        ? CCTV_HOVER_CARD_FADE_END_M
        : CCTV_AMBIENT_CARD_FADE_END_M,
    edgeFade: 'keyhole',
    horizonCull: true,
    terrainOcclusion: false,
    gapPx: hostGap,
    leaderOffsetPx: Math.max(2, hostGap - 6),
    verticalOnly: true,
    // CCTV shipped as a STATELESS per-frame rebuild: cards popped in and out on
    // the frame the geometry said so, and above/below was re-decided from
    // geometry every frame with no memory. Opting out of the shared arbiter's
    // min-lifetime, re-entry cooldown, fades and sticky corner restores that
    // feel — the hysteresis is what produced sticky mid-screen below-placements
    // and the ~1.5 s delay before a card could come back after a nadir sweep.
    stateless: true,
    // The shipped per-frame pass rejected cards whose ANCHORS were closer than
    // this (scaled with the card). Rectangle overlap alone let them stack about
    // twice as densely, because the leader gap does not shrink with the card.
    minAnchorSeparationPx: CCTV_CARD_MIN_SEP_PX,
    viewportMargin: 4,
    viewportPadding: 60,
    safeTopRatio: CCTV_CARD_SAFE_TOP_RATIO,
    safeTopMaxPx: CCTV_CARD_SAFE_TOP_MAX_PX,
    pinnedBypassesSafeTop: true,
    thumbnailWidth: CCTV_CARD_THUMB_W,
    thumbnailHeight: CCTV_CARD_THUMB_H,
    thumbnailPadX: CCTV_THUMBNAIL_STYLE.padding,
    thumbnailPadTop: CCTV_THUMBNAIL_STYLE.padding,
    thumbnailPadBottom: CCTV_THUMBNAIL_STYLE.padding,
    thumbnailTitleGap: 2,
    thumbnailTitleHeight: CCTV_THUMBNAIL_STYLE.titleHeight,
    thumbnailTitleChars: CCTV_THUMBNAIL_STYLE.titleChars,
    thumbnailBackground: CCTV_THUMBNAIL_STYLE.background,
    thumbnailTitleColor: CCTV_THUMBNAIL_STYLE.titleColor,
    thumbnailTitleFont: CCTV_THUMBNAIL_STYLE.titleFont,
    thumbnailLeaderColor: CCTV_THUMBNAIL_STYLE.leader,
    thumbnailRuleColor: CCTV_THUMBNAIL_STYLE.rule,
    thumbnailRuleHeight: CCTV_THUMBNAIL_STYLE.ruleHeight,
    thumbnailRadius: CCTV_THUMBNAIL_STYLE.radius,
  };
}
