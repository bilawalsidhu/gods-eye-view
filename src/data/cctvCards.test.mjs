// src/data/cctvCards.test.mjs
// Pure-helper tests for the ambient CCTV thumbnail-card overlay: greedy
// declutter, the no-flicker frame-persistence rule, retry pacing, and the
// bounded thumbnail-cache prune. Rendering geometry (placeCard/cardAlpha) is
// shared with firmsLabels.js and covered by firmsLabels.test.mjs; the radial
// keyhole edge fade is covered by the celestialRing suite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CCTV_CARD_FETCH_BURST_LIMIT,
  CCTV_CARD_FETCH_BURST_SPACING_MS,
  CCTV_CARD_FETCH_STEADY_SPACING_MS,
  CCTV_CARD_MIN_SEP_PX,
  CCTV_FRAME_CACHE_MAX,
  CCTV_FRAME_PREFETCH_MAX_ALTITUDE_M,
  CCTV_HOVER_CARD_FADE_START_M,
  CCTV_HOVER_CARD_FADE_END_M,
  allowsCctvFramePrefetch,
  applyFrameResult,
  cardFetchPolicy,
  createCctvThumbnailOverlayEntry,
  createFrameSlot,
  declutterCctvCards,
  frameFetchDue,
  frameRetryDelayMs,
  planFrameCachePrune,
} from './cctvCards.js';

// ─── declutterCctvCards ──────────────────────────────────────────────────────

test('declutterCctvCards: nearest-first greedy accept with min separation', () => {
  const kept = declutterCctvCards([
    { id: 'far', sx: 100, sy: 100, distanceKm: 5 },
    { id: 'near', sx: 110, sy: 110, distanceKm: 1 },   // wins the overlap: nearer
    { id: 'clear', sx: 400, sy: 400, distanceKm: 9 },
  ], { minSepPx: 130 });
  assert.deepEqual(kept, ['near', 'clear']);
});

test('declutterCctvCards: separation is radial (Euclidean), matching the vessel pass', () => {
  // 100px apart on one axis: inside a 130px separation, outside a 90px one.
  const candidates = [
    { id: 'a', sx: 0, sy: 0, distanceKm: 1 },
    { id: 'b', sx: 100, sy: 0, distanceKm: 2 },
  ];
  assert.deepEqual(declutterCctvCards(candidates, { minSepPx: 130 }), ['a']);
  assert.deepEqual(declutterCctvCards(candidates, { minSepPx: 90 }), ['a', 'b']);
});

test('declutterCctvCards: respects the limit and drops malformed rows', () => {
  const kept = declutterCctvCards([
    { id: 'a', sx: 0, sy: 0, distanceKm: 1 },
    { id: 'b', sx: 500, sy: 0, distanceKm: 2 },
    { id: 'c', sx: 1000, sy: 0, distanceKm: 3 },
    { id: '', sx: 200, sy: 200, distanceKm: 0 },
    { id: 'nan', sx: NaN, sy: 0, distanceKm: 0 },
    null,
  ], { minSepPx: 130, limit: 2 });
  assert.deepEqual(kept, ['a', 'b']);
});


test('thumbnail entry carries the exact shipped contract and stable frame-slot reference', () => {
  const frameSlot = createFrameSlot();
  const entry = createCctvThumbnailOverlayEntry({
    id: 'cam-a',
    position: { x: 1, y: 2, z: 3 },
    title: 'Main & 5th',
    frameSlot,
    rank: 2,
  });
  assert.equal(entry.variant, 'thumbnail');
  assert.equal(entry.collisionGroup, 'ambient-card');
  assert.equal(entry.paintLane, 'surface-marker');
  assert.equal(entry.altitudeFadeStart, 1_600);
  assert.equal(entry.altitudeFadeEnd, 2_000);
  assert.equal(entry.interactive, true);
  assert.equal(entry.image, frameSlot, 'host receives the source-owned stable slot by reference');
  assert.equal(entry.thumbnailWidth, 96);
  assert.equal(entry.thumbnailHeight, 54);
  assert.equal(entry.thumbnailPadX, 4);
  assert.equal(entry.thumbnailTitleHeight, 13);
  assert.equal(entry.requireImage, true);
  assert.equal(entry.edgeFade, 'keyhole');
  assert.equal(entry.verticalOnly, true);
  assert.equal(entry.gapPx, 22);
  assert.equal(entry.leaderOffsetPx, 16);
  // CCTV shipped as a stateless per-frame rebuild with an anchor-separation
  // pass. Both are opt-ins on the shared host: without them the arbiter's
  // min-lifetime/cooldown/sticky-corner hysteresis makes cards stick below
  // their icon and take ~1.5 s to return, and rectangle overlap alone lets them
  // stack about twice as densely as shipped.
  assert.equal(entry.stateless, true);
  assert.equal(entry.minAnchorSeparationPx, CCTV_CARD_MIN_SEP_PX);
});

test('active CCTV thumbnail is protected while ambient and pinned policies stay distinct', () => {
  const base = { id: 'cam-a', position: { x: 1, y: 2, z: 3 }, title: 'A', frameSlot: createFrameSlot() };
  const ambient = createCctvThumbnailOverlayEntry(base);
  const pinned = createCctvThumbnailOverlayEntry({ ...base, pinned: true });
  const active = createCctvThumbnailOverlayEntry({ ...base, active: true });
  assert.equal(ambient.protected, false);
  assert.equal(ambient.pinned, false);
  assert.equal(ambient.paintLane, 'surface-marker');
  assert.equal(pinned.pinned, true);
  assert.equal(pinned.paintLane, 'thumbnail');
  assert.equal(active.protected, true);
  assert.equal(active.paintLane, 'thumbnail');
  assert.ok(active.priority > pinned.priority && pinned.priority > ambient.priority);
});

test('CCTV card module cannot resurrect a canvas, projection, listener, or private hit store', () => {
  const source = readFileSync(new URL('./cctvCards.js', import.meta.url), 'utf8');
  const forbidden = [
    /createElement\(\s*['"]canvas['"]\s*\)/,
    /postRender\.addEventListener/,
    /cartesianToCanvasCoordinates/,
    /SceneTransforms/,
    /hitTestCctvCard/,
    /setCctvCardHitRects/,
  ];
  for (const pattern of forbidden) assert.doesNotMatch(source, pattern);
});

// ─── cardFetchPolicy — cold-fill burst pacing (finding 3) ───────────────────

test('cardFetchPolicy: cold fill bursts up to 4 in flight at 250 ms spacing', () => {
  assert.deepEqual(
    cardFetchPolicy({ coldFill: true, inFlight: 0, sinceLastLaunchMs: CCTV_CARD_FETCH_BURST_SPACING_MS }),
    { mode: 'burst', launch: true }
  );
  assert.deepEqual(
    cardFetchPolicy({ coldFill: true, inFlight: CCTV_CARD_FETCH_BURST_LIMIT - 1, sinceLastLaunchMs: 260 }),
    { mode: 'burst', launch: true }
  );
  // Blocked at the concurrency cap and inside the launch spacing.
  assert.equal(cardFetchPolicy({ coldFill: true, inFlight: CCTV_CARD_FETCH_BURST_LIMIT, sinceLastLaunchMs: 9_999 }).launch, false);
  assert.equal(cardFetchPolicy({ coldFill: true, inFlight: 0, sinceLastLaunchMs: CCTV_CARD_FETCH_BURST_SPACING_MS - 1 }).launch, false);
});

test('cardFetchPolicy: steady state keeps the 1-fetch/s single-flight gate', () => {
  assert.deepEqual(
    cardFetchPolicy({ coldFill: false, inFlight: 0, sinceLastLaunchMs: CCTV_CARD_FETCH_STEADY_SPACING_MS }),
    { mode: 'steady', launch: true }
  );
  // An in-flight fetch blocks the tick; so does the 1 s spacing.
  assert.equal(cardFetchPolicy({ coldFill: false, inFlight: 1, sinceLastLaunchMs: 9_999 }).launch, false);
  assert.equal(cardFetchPolicy({ coldFill: false, inFlight: 0, sinceLastLaunchMs: 999 }).launch, false);
  // First-ever launch (no prior fetch) is immediate.
  assert.equal(cardFetchPolicy({ coldFill: false, inFlight: 0 }).launch, true);
});

// ─── applyFrameResult — the no-flicker persistence rule ─────────────────────

test('applyFrameResult: success replaces the frame and stamps it', () => {
  const slot = createFrameSlot();
  const next = applyFrameResult(slot, { ok: true, frame: 'FRAME-1' }, 5_000);
  assert.deepEqual(next, { frame: 'FRAME-1', stamp: 5_000, failCount: 0, lastAttemptAt: 5_000 });
});

test('applyFrameResult: a FAILED fetch persists the drawn frame and stamp', () => {
  const drawn = applyFrameResult(createFrameSlot(), { ok: true, frame: 'FRAME-1' }, 5_000);
  const afterFail = applyFrameResult(drawn, { ok: false }, 65_000);
  // The owner's zero-flicker rule: the card keeps rendering FRAME-1.
  assert.equal(afterFail.frame, 'FRAME-1');
  assert.equal(afterFail.stamp, 5_000);
  assert.equal(afterFail.failCount, 1);
  assert.equal(afterFail.lastAttemptAt, 65_000);
  // A later success replaces it and clears the failure streak.
  const recovered = applyFrameResult(afterFail, { ok: true, frame: 'FRAME-2' }, 130_000);
  assert.equal(recovered.frame, 'FRAME-2');
  assert.equal(recovered.stamp, 130_000);
  assert.equal(recovered.failCount, 0);
});

test('applyFrameResult: an ok result without a frame counts as a failure', () => {
  const drawn = applyFrameResult(createFrameSlot(), { ok: true, frame: 'FRAME-1' }, 5_000);
  const next = applyFrameResult(drawn, { ok: true }, 9_000);
  assert.equal(next.frame, 'FRAME-1');
  assert.equal(next.failCount, 1);
});

// ─── frameRetryDelayMs / frameFetchDue ──────────────────────────────────────

test('frameRetryDelayMs: doubles per failure, capped at 5 minutes', () => {
  assert.equal(frameRetryDelayMs(0), 15_000);
  assert.equal(frameRetryDelayMs(1), 30_000);
  assert.equal(frameRetryDelayMs(2), 60_000);
  assert.equal(frameRetryDelayMs(10), 300_000);
});

test('frameFetchDue: an untouched slot is due immediately', () => {
  assert.equal(frameFetchDue(createFrameSlot(), 300_000, 1_000), true);
  assert.equal(frameFetchDue(null, 300_000, 1_000), false);
});

test('frameFetchDue: a fresh frame is not due until its cadence elapses', () => {
  const slot = applyFrameResult(createFrameSlot(), { ok: true, frame: 'F' }, 10_000);
  assert.equal(frameFetchDue(slot, 300_000, 10_000 + 299_999), false);
  assert.equal(frameFetchDue(slot, 300_000, 10_000 + 300_000), true);
});

test('frameFetchDue: failures back off instead of hammering the source', () => {
  let slot = applyFrameResult(createFrameSlot(), { ok: false }, 10_000);
  // First retry waits the doubled delay (failCount=1 -> 30s).
  assert.equal(frameFetchDue(slot, 300_000, 10_000 + 29_999), false);
  assert.equal(frameFetchDue(slot, 300_000, 10_000 + 30_000), true);
  // A slot with a PERSISTED frame still backs off between failed refreshes.
  slot = applyFrameResult(createFrameSlot(), { ok: true, frame: 'F' }, 0);
  slot = applyFrameResult(slot, { ok: false }, 300_000);
  assert.equal(frameFetchDue(slot, 300_000, 300_000 + 20_000), false);
  assert.equal(frameFetchDue(slot, 300_000, 300_000 + 30_000), true);
});

// ─── planFrameCachePrune ────────────────────────────────────────────────────

test('planFrameCachePrune: never drops live card ids (grace included)', () => {
  const slots = [
    { id: 'live-1', stamp: 10 },
    { id: 'graced', stamp: 5 },
    { id: 'old', stamp: 1 },
  ];
  const drops = planFrameCachePrune(slots, ['live-1', 'graced'], 2);
  assert.deepEqual(drops, ['old']);
});

test('planFrameCachePrune: spare slots kept newest-first up to the cap', () => {
  const slots = [
    { id: 'live', stamp: 100 },
    { id: 'spare-new', stamp: 90 },
    { id: 'spare-mid', stamp: 50 },
    { id: 'spare-old', stamp: 10 },
  ];
  const drops = planFrameCachePrune(slots, ['live'], 3);
  assert.deepEqual(drops.sort(), ['spare-old']);
  assert.deepEqual(planFrameCachePrune(slots, ['live'], 1).sort(),
    ['spare-mid', 'spare-new', 'spare-old']);
});

test('planFrameCachePrune: default cap is the exported cache bound', () => {
  const slots = Array.from({ length: CCTV_FRAME_CACHE_MAX + 5 }, (_, i) => ({
    id: `cam-${String(i).padStart(3, '0')}`,
    stamp: i,
  }));
  const drops = planFrameCachePrune(slots, []);
  assert.equal(drops.length, 5);
  // Oldest stamps go first.
  assert.deepEqual(drops.sort(), ['cam-000', 'cam-001', 'cam-002', 'cam-003', 'cam-004']);
});

// ─── allowsCctvFramePrefetch ────────────────────────────────────────────────

test('allowsCctvFramePrefetch retains the 35 km bulk prefetch ceiling independent of the 45–50.4 km hover reveal', () => {
  assert.equal(CCTV_FRAME_PREFETCH_MAX_ALTITUDE_M, 35_000);
  assert.ok(
    CCTV_FRAME_PREFETCH_MAX_ALTITUDE_M < CCTV_HOVER_CARD_FADE_START_M,
    'bulk prefetch ceiling stays below the hover reveal band',
  );
  assert.ok(CCTV_HOVER_CARD_FADE_START_M < CCTV_HOVER_CARD_FADE_END_M);
  assert.equal(allowsCctvFramePrefetch(1_500), true);
  assert.equal(allowsCctvFramePrefetch(20_000), true);
  assert.equal(allowsCctvFramePrefetch(35_000), true);
  assert.equal(allowsCctvFramePrefetch(35_001), false);
  assert.equal(allowsCctvFramePrefetch(CCTV_HOVER_CARD_FADE_START_M), false);
  assert.equal(allowsCctvFramePrefetch(CCTV_HOVER_CARD_FADE_END_M), false);
  assert.equal(allowsCctvFramePrefetch(500_000), false);
  assert.equal(allowsCctvFramePrefetch(3_000_000), false);
  // Missing / non-finite pose degrades safely to allowed.
  assert.equal(allowsCctvFramePrefetch(undefined), true);
  assert.equal(allowsCctvFramePrefetch(null), true);
  assert.equal(allowsCctvFramePrefetch(NaN), true);
});

// ─── hover preview ceiling (HAL-1665) ───────────────────────────────────────

test('hover previews are in full across City and fade out by the height City is left', async () => {
  const { VIEW_BAND_BOUNDS_M, VIEW_BAND_HYSTERESIS, nextBand } =
    await import('./viewBands.js');
  assert.equal(CCTV_HOVER_CARD_FADE_START_M, VIEW_BAND_BOUNDS_M[4]);
  assert.equal(CCTV_HOVER_CARD_FADE_START_M, 45_000);
  assert.equal(
    CCTV_HOVER_CARD_FADE_END_M,
    Math.round(VIEW_BAND_BOUNDS_M[4] * (1 + VIEW_BAND_HYSTERESIS)),
  );
  assert.equal(CCTV_HOVER_CARD_FADE_END_M, 50_400);
  // Pinned hover thumbnail entries use the 45–50.4 km reveal band while bulk
  // prefetch stays capped at 35 km.
  const pinned = createCctvThumbnailOverlayEntry({
    id: 'cam-hover',
    position: { x: 1, y: 2, z: 3 },
    title: 'Hover Cam',
    frameSlot: createFrameSlot(),
    pinned: true,
  });
  assert.equal(pinned.altitudeFadeStart, 45_000);
  assert.equal(pinned.altitudeFadeEnd, 50_400);
  assert.equal(CCTV_FRAME_PREFETCH_MAX_ALTITUDE_M, 35_000);
  // Smart Layers switches Cameras on below 39.6 km: the preview is in full
  // there, and wherever a climbing view is still in City.
  const cityEntryM = Math.round(
    VIEW_BAND_BOUNDS_M[4] * (1 - VIEW_BAND_HYSTERESIS),
  );
  assert.ok(cityEntryM < CCTV_HOVER_CARD_FADE_START_M);
  assert.equal(nextBand(5, CCTV_HOVER_CARD_FADE_END_M), 5);
  assert.equal(nextBand(5, CCTV_HOVER_CARD_FADE_END_M + 1), 4);
});
