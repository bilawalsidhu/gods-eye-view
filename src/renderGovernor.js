/**
 * Idle render governor.
 *
 * The problem: Cesium's default render loop repaints every vsync forever, so
 * the app burned ~60% GPU + ~54% of a core with ZERO layers enabled and a
 * parked camera. The fix: flip the scene into Cesium's `requestRenderMode`
 * whenever nothing animates per frame, and return to the continuous loop the
 * moment something does.
 *
 * Architecture — a binary mode driven by owner holds, kept by the
 * renderer's frame port (`src/render/contract/frame.d.ts`), which is the one
 * place the loop's mode is set:
 *
 * - **Continuous mode** (every frame drawn) while ANY hold is registered. Every per-frame animator — fleet
 *   interpolation, traffic sim, satellite motion, tracked-entity follow,
 *   style crossfades, a playing CCTV video — registers a hold for exactly the
 *   lifetime of its scene-loop listener or animation. While one is active,
 *   behavior is the same as without the governor, preserving the
 *   interpolation and tracking invariants.
 * - **Idle mode** (drawn on demand) when zero holds. The renderer draws
 *   on camera input and tile loads by itself; every other scene mutation
 *   must call `governorRequestRender()` for its one frame. Discrete
 *   mutators (layer poll ticks, slider writes, annotation changes) route
 *   through that.
 *
 * Holds are identity-keyed (one per owner id), NOT a counter — a module
 * that double-holds or double-releases cannot corrupt the mode. Owners are
 * short stable strings ('flights', 'traffic', 'style-anim', …) so the
 * diagnostics read like a story.
 *
 * Frame rate: the loop draws at the frame rate the user sets in the Display
 * panel (`setFrameRateCap`, DEFAULT_FRAME_RATE until then; 0, unlimited,
 * leaves the display's), held or not. No hold lowers it: a moving layer
 * that needs fewer updates than that skips its own work on the frames
 * between, but the map draws every frame.
 *
 * Update frames: a hold may say how often its owner's own work needs to run
 * (`holdContinuousRender(owner, { updateFps })`); moving layers hold through
 * their pace (renderPace.js) at 15, 20, 30 or 60, or with none (every frame)
 * when their fastest mark needs more. Each owner with a rate has its own
 * update frames at that rate (`isUpdateFrame(owner)`), on an even beat at any
 * display rate, and does its own work on them only: another owner's hold,
 * rated or not, never changes them. While the camera moves, a followed target
 * is tracked or the world clock plays (SCENE_MOVING_HOLDS), every frame is an
 * update frame for every owner, as what each draws moves on screen then.
 * Camera movement takes a 'camera' hold from `moveStart` to `moveEnd`.
 *
 * The governor's per-frame work is one comparison a tick for each rate an
 * owner asked for; it allocates nothing.
 */

/** @typedef {import('./render/contract/frame').FramePort} FramePort */
/** @typedef {import('./render/contract/camera').CameraPort} CameraPort */

/** The most frames a second drawn until the user sets their own (the Display
 *  panel's Frame rate, ./viewFrameRate.js). */
export const DEFAULT_FRAME_RATE = 60;
/** The most frames a second drawn, whatever moves; 0: the display's rate. */
let _frameRateCap = DEFAULT_FRAME_RATE;

let _frame = null;
/** Owners holding, each with the frame port's release once installed. */
const _holds = new Map();
/** Removes the camera move listeners added at install. */
let _removeCameraListeners = null;
/** Stops hearing the installed port's holds. */
let _offHeldChange = null;

/** How often each owner said its own work needs to run; none: every frame. */
const _updateRateOf = new Map();
/**
 * The update frames of each rate an owner asked for: whether the frame under
 * way is one (`update`), when the next is due on the loop's clock (`next`),
 * the wall and page times of the last (`wallMs`, `pageMs`) and how many
 * owners ask that rate. Owners at one rate update on the same frames.
 */
const _beats = new Map();
/**
 * Holds that move the camera or the scene's time on every frame: while one
 * is out every frame is an update frame for every owner, as what each draws
 * moves on screen every frame.
 */
const SCENE_MOVING_HOLDS = ['camera', 'tracked-entity', 'world-time'];
/** Whether a scene-moving hold is out (SCENE_MOVING_HOLDS). */
let _sceneMoving = false;
/** Reads wall time (epoch ms); injectable at install for tests. */
let _wallClock = () => Date.now();
/** Reads the page's clock (`performance.now()` ms); injectable for tests. */
let _pageClock = () => globalThis.performance?.now() ?? Date.now();
/** Stops hearing the installed port's ticks. */
let _offTick = null;

function syncSceneMoving() {
  _sceneMoving = false;
  for (let i = 0; i < SCENE_MOVING_HOLDS.length; i++)
    if (_holds.has(SCENE_MOVING_HOLDS[i])) _sceneMoving = true;
}

/** A beat at `rate` for one more owner; a new one is an update frame now. */
function joinBeat(rate) {
  let beat = _beats.get(rate);
  if (!beat) {
    beat = {
      owners: 0,
      update: true,
      next: -Infinity,
      wallMs: _wallClock(),
      pageMs: _pageClock(),
    };
    _beats.set(rate, beat);
  }
  beat.owners += 1;
}

/** One owner fewer at `rate`; the beat goes with its last. */
function leaveBeat(rate) {
  const beat = _beats.get(rate);
  if (!beat) return;
  beat.owners -= 1;
  if (beat.owners <= 0) _beats.delete(rate);
}

/** Note `ownerId`'s update rate (0: none). */
function setUpdateRate(ownerId, rate) {
  const before = _updateRateOf.get(ownerId) ?? 0;
  if (before === rate) return;
  if (before) leaveBeat(before);
  if (rate > 0) {
    _updateRateOf.set(ownerId, rate);
    joinBeat(rate);
  } else _updateRateOf.delete(ownerId);
}

/** Draw at the user's cap, held or not. */
function applyRate() {
  _frame?.setTargetFps(_frameRateCap);
}

// The tick under way, read by tickBeat (kept here so a tick allocates nothing).
let _tickNow = 0;
let _tickSlack = 0;
let _tickWallMs = 0;
let _tickPageMs = 0;

/**
 * A beat's tick: at `rate` update frames a second, the tick nearest each
 * one's due time (within half a tick) is one, and the next is due a period
 * after this one was, so they keep an even beat at any display rate.
 */
function tickBeat(beat, rate) {
  if (_tickNow + _tickSlack < beat.next) {
    beat.update = false;
    return;
  }
  beat.update = true;
  beat.wallMs = _tickWallMs;
  beat.pageMs = _tickPageMs;
  const period = 1000 / rate;
  beat.next =
    beat.next + period > _tickNow ? beat.next + period : _tickNow + period;
}

/**
 * Each tick: which owners' update frames it is.
 * @param {{now: number, dt: number}} t
 */
function onTick(t) {
  if (_beats.size === 0) return;
  _tickNow = t.now;
  _tickSlack = t.dt > 0 ? t.dt * 500 : 0;
  _tickWallMs = _wallClock();
  _tickPageMs = _pageClock();
  _beats.forEach(tickBeat);
}

/** The beat `ownerId` updates on, or null: every frame. */
function beatOf(ownerId) {
  if (!_frame || _sceneMoving) return null;
  const rate = _updateRateOf.get(ownerId);
  return rate ? (_beats.get(rate) ?? null) : null;
}

/**
 * Whether the frame under way is an update frame for `ownerId`: an owner
 * that holds with an `updateFps` runs its own per-frame work on its update
 * frames only, and leaves what it drew as it is on the others. Each owner
 * keeps its own rate: another owner's hold, rated or not, never changes it.
 * True on every frame for an owner with no rate, while the camera moves, a
 * followed target is tracked or the world clock plays (SCENE_MOVING_HOLDS),
 * or with no governor installed. Allocates nothing.
 * @param {string} ownerId The owner's hold id ('flights', 'satellites').
 * @returns {boolean}
 */
export function isUpdateFrame(ownerId) {
  const beat = beatOf(ownerId);
  return beat ? beat.update : true;
}

/**
 * Wall time (epoch ms) of `ownerId`'s last update frame, while it updates
 * on some frames only: the time its live motion (a `live` motion clock's
 * `at`) is drawn at, so marks moved on the GPU move on its update frames
 * only. NaN while it updates every frame (isUpdateFrame): the renderer
 * draws them at its own time. Read on an update frame it is this frame's.
 * @param {string} ownerId
 * @returns {number}
 */
export function updateFrameTime(ownerId) {
  const beat = beatOf(ownerId);
  return beat ? beat.wallMs : Number.NaN;
}

/**
 * The page's clock (`performance.now()` ms) at `ownerId`'s last update
 * frame, while it updates on some frames only: the clock its flowing dashes
 * run on (a line set's `flowClock`). NaN otherwise, as `updateFrameTime`.
 * @param {string} ownerId
 * @returns {number}
 */
export function updateFrameNow(ownerId) {
  const beat = beatOf(ownerId);
  return beat ? beat.pageMs : Number.NaN;
}

/**
 * The frames a second the loop draws, held or not: the Display panel's
 * Frame rate. 0 (or less, or not a number) is unlimited: the
 * display's own rate.
 * @param {number} fps
 */
export function setFrameRateCap(fps) {
  const value = Number(fps);
  _frameRateCap = Number.isFinite(value) && value > 0 ? value : 0;
  _frame?.setTargetFps(_frameRateCap);
}

/** The cap `setFrameRateCap` set; 0 is unlimited. */
export function frameRateCap() {
  return _frameRateCap;
}

/** Debug trail of the most recent one-shot render requests (idle mode only). */
const _recentRequests = [];
const RECENT_REQUEST_CAP = 16;

function holdOnFrame(ownerId) {
  if (_frame && !_holds.get(ownerId))
    _holds.set(ownerId, _frame.holdContinuous(ownerId));
}

/** Pose sampling while the camera moves (see watchCameraMotion). */
const CAMERA_SAMPLE_MS = 250;
const CAMERA_POSITION_TOLERANCE_M = 1e-3;
const CAMERA_DIRECTION_TOLERANCE = 1e-9;

function near(a, b, tolerance) {
  return (
    Math.abs(a.x - b.x) <= tolerance &&
    Math.abs(a.y - b.y) <= tolerance &&
    Math.abs(a.z - b.z) <= tolerance
  );
}

/**
 * Hold continuous render while the camera moves. The camera port's
 * `moveStart` takes the hold and `moveEnd` releases it. Cesium compares the
 * pose with the last frame's to the last rounding error, and at some poses
 * the camera drifts by a rounding error every frame, so `moveEnd` never
 * comes (see `installGlobeInViewRecovery` in app/globeInViewRecovery.js). So from `moveStart` until
 * `moveEnd` the pose is also sampled every 250 ms with a tolerance for that
 * drift: half a second at rest releases the hold and a later move takes it
 * again (Cesium raises no new `moveStart` under that drift). Sampling runs
 * until `moveEnd`, however long that takes; it costs four checks a second.
 * @returns {(() => void)|null} Removes the listeners and the sampling.
 */
function watchCameraMotion(camera, { schedule, unschedule }) {
  if (typeof camera?.on !== 'function') return null;
  const pose = () => camera.pose?.() ?? null;
  const last = { position: null, direction: null };
  let timer = null;
  let restingSamples = 0;
  const copy = (v) => (v ? { x: v.x, y: v.y, z: v.z } : null);
  const remember = () => {
    const now = pose();
    last.position = copy(now?.position);
    last.direction = copy(now?.direction);
  };
  const stopSampling = () => {
    if (timer !== null) unschedule(timer);
    timer = null;
  };
  const sample = () => {
    timer = null;
    const now = pose();
    const position = now?.position;
    const direction = now?.direction;
    const atRest =
      !position ||
      !direction ||
      !last.position ||
      (near(position, last.position, CAMERA_POSITION_TOLERANCE_M) &&
        near(direction, last.direction, CAMERA_DIRECTION_TOLERANCE));
    if (atRest) {
      restingSamples += 1;
      if (restingSamples >= 2) releaseContinuousRender('camera');
    } else {
      restingSamples = 0;
      holdContinuousRender('camera');
    }
    remember();
    timer = schedule(sample, CAMERA_SAMPLE_MS);
  };
  const removeStart = camera.on('moveStart', () => {
    holdContinuousRender('camera');
    stopSampling();
    restingSamples = 0;
    remember();
    timer = schedule(sample, CAMERA_SAMPLE_MS);
  });
  const removeEnd = camera.on('moveEnd', () => {
    stopSampling();
    releaseContinuousRender('camera');
  });
  return () => {
    stopSampling();
    removeStart();
    removeEnd();
  };
}

/**
 * Install the governor on the renderer's frame port, which keeps the loop
 * drawing every frame while any owner holds and on demand otherwise (and
 * draws one settling frame when the last hold goes). Idempotent. Before
 * install, hold/release still record into the holds (and apply at install
 * time); requests are safe no-ops — so modules can call all three
 * unconditionally in tests without a renderer. With `camera`, a camera move
 * holds the loop drawing every frame (see watchCameraMotion); installing
 * again watches the camera given then.
 * @param {FramePort} frame
 * @param {{camera?: CameraPort|null, setTimeout?: Function,
 *   clearTimeout?: Function, wallClock?: () => number,
 *   pageClock?: () => number}} [options] The renderer's camera port, and
 *   injectable timers, wall clock and page clock for tests.
 * @returns {void}
 */
export function installRenderGovernor(
  frame,
  {
    camera = null,
    setTimeout: schedule = globalThis.setTimeout,
    clearTimeout: unschedule = globalThis.clearTimeout,
    wallClock = () => Date.now(),
    pageClock = () => globalThis.performance?.now() ?? Date.now(),
  } = {},
) {
  if (
    typeof frame?.holdContinuous !== 'function' ||
    typeof frame.onHeldChange !== 'function'
  )
    throw new TypeError('installRenderGovernor requires a frame port');
  _removeCameraListeners?.();
  _removeCameraListeners = null;
  _wallClock = wallClock;
  _pageClock = pageClock;
  releaseContinuousRender('camera');
  if (_frame !== frame) {
    if (_frame) releaseFrameHolds();
    _offHeldChange?.();
    _offTick?.();
    _frame = frame;
    // Installed before any layer, so this runs first in each tick.
    _offTick = frame.on?.('preUpdate', onTick) ?? null;
    const offHeld = frame.onHeldChange(applyRate);
    const offHolds = frame.onHoldsChange?.(() => applyRate()) ?? null;
    _offHeldChange = () => {
      offHeld();
      offHolds?.();
    };
    applyRate();
    for (const ownerId of _holds.keys()) holdOnFrame(ownerId);
  }
  _removeCameraListeners = watchCameraMotion(camera, { schedule, unschedule });
}

function releaseFrameHolds() {
  for (const [ownerId, release] of _holds) {
    release?.();
    _holds.set(ownerId, null);
  }
}

/**
 * Register a continuous-render hold. Idempotent per owner.
 * Call where the owner's per-frame work BEGINS (scene listener installed,
 * animation starts, tracking begins). The loop then draws every frame at the
 * user's frame rate, whatever `updateFps` says.
 * @param {string} ownerId Short stable id, e.g. 'flights', 'traffic'.
 * @param {{updateFps?: number}} [options] How often the owner's own work
 *   needs to run, for an owner that runs it on update frames only
 *   (isUpdateFrame); none: every frame.
 * @returns {void}
 */
export function holdContinuousRender(ownerId, { updateFps = 0 } = {}) {
  if (!ownerId) return;
  setUpdateRate(ownerId, updateFps > 0 ? updateFps : 0);
  if (!_holds.has(ownerId)) _holds.set(ownerId, null);
  holdOnFrame(ownerId);
  syncSceneMoving();
  applyRate();
}

/**
 * Release a hold. Safe when never held.
 * Call where the owner's per-frame work ENDS (listener removed, animation
 * settled, tracking stopped, layer disabled).
 * @param {string} ownerId
 * @returns {void}
 */
export function releaseContinuousRender(ownerId) {
  if (!ownerId || !_holds.has(ownerId)) return;
  const release = _holds.get(ownerId);
  _holds.delete(ownerId);
  setUpdateRate(ownerId, 0);
  syncSceneMoving();
  release?.();
  applyRate();
}

/**
 * Whether an owner other than `ownerId` holds continuous rendering now.
 * Allocates nothing, for a per-frame check.
 * @param {string} ownerId
 * @returns {boolean}
 */
export function isHeldByOther(ownerId) {
  for (const owner of _holds.keys()) if (owner !== ownerId) return true;
  return false;
}

/**
 * One-shot render request for a discrete scene mutation (layer tick, slider
 * write, annotation change). Always forwards to the frame port — while held
 * that is harmless (and forwarding closes the request-then-last-release
 * race); only idle-mode requests are recorded in diagnostics. Cheap enough
 * to call unconditionally after any mutation.
 * @param {string} [reason] For diagnostics only.
 * @returns {void}
 */
export function governorRequestRender(reason = 'unspecified') {
  if (!_frame) return;
  if (_holds.size === 0) {
    _recentRequests.push({ reason, at: Date.now() });
    if (_recentRequests.length > RECENT_REQUEST_CAP) _recentRequests.shift();
  }
  _frame.requestRender(reason);
}

/**
 * @returns {{installed: boolean, mode: 'continuous'|'idle', holds: string[],
 *   recentRequests: Array<{reason: string, at: number}>}}
 */
export function getRenderGovernorDiagnostics() {
  return {
    installed: Boolean(_frame),
    mode: _holds.size > 0 ? 'continuous' : 'idle',
    holds: [..._holds.keys()].sort(),
    recentRequests: [..._recentRequests],
  };
}

/** Release the installed frame port after its animation owners have stopped. */
export function uninstallRenderGovernor(frame) {
  if (!_frame || _frame !== frame) return;
  _removeCameraListeners?.();
  _removeCameraListeners = null;
  releaseFrameHolds();
  _offHeldChange?.();
  _offHeldChange = null;
  _offTick?.();
  _offTick = null;
  _frame = null;
  _holds.clear();
  _updateRateOf.clear();
  _beats.clear();
  _sceneMoving = false;
  _wallClock = () => Date.now();
  _pageClock = () => globalThis.performance?.now() ?? Date.now();
  _recentRequests.length = 0;
}

/** Test seam: reset module state between unit tests. */
export function _resetRenderGovernorForTest() {
  _frameRateCap = DEFAULT_FRAME_RATE;
  _removeCameraListeners?.();
  _removeCameraListeners = null;
  _offHeldChange?.();
  _offHeldChange = null;
  _offTick?.();
  _offTick = null;
  _frame = null;
  _holds.clear();
  _updateRateOf.clear();
  _beats.clear();
  _sceneMoving = false;
  _wallClock = () => Date.now();
  _pageClock = () => globalThis.performance?.now() ?? Date.now();
  _recentRequests.length = 0;
}
