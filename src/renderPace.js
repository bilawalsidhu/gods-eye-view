/**
 * Moves a moving layer's marks as often as they move on screen, in place of
 * a hold on the render loop for as long as the layer is on.
 *
 * A mark should move at most PACE_STEP_PX between two updates, so a layer
 * needs `fastest on-screen speed / PACE_STEP_PX` updates a second. The pace
 * keeps that between PACE_MIN_HZ (animated marks never stall) and
 * PACE_MAX_HZ (room in the frame for everything else the scene draws).
 * Below PACE_HOLD_HZ it asks for one frame at a time on a timer, so the
 * loop stays on demand; from there it holds the loop, which then draws at
 * the user's frame rate, and says how often the layer updates, a rate the
 * display divides evenly (the render governor's update frames). The pace
 * never lowers the map's frame rate: the layer skips its own work on the
 * frames between its updates (`take`, or the governor's `isUpdateFrame`).
 */

/** The most a mark may move on screen between two draws, in pixels. */
export const PACE_STEP_PX = 0.5;
/** Draws a second however slowly the marks move. */
export const PACE_MIN_HZ = 3;
/** Draws a second however fast the marks move. */
export const PACE_MAX_HZ = 30;
/** From this many draws a second the pace holds the loop instead. */
const PACE_HOLD_HZ = 12;
/** Below this the hold is let go again (a gap, so it does not flap; above
 * a helicopter's rotor frames a second, 10, so a turning rotor alone draws
 * on the timer at its own rate). */
const PACE_RELEASE_HZ = 11;
/** Held update rates, each dividing 60 and 120 evenly so updates come at
 *  even gaps. */
const HELD_RATES = [15, 20, 30];
/** Timers at or above this wait (ms) align onto a shared phase grid so idle
 *  orbital layers wake on the same tick instead of interleaving draws. */
export const IDLE_COALESCE_MIN_MS = 100;
/** Shared idle cadence (ms), matching PACE_MIN_HZ (3 Hz). */
const IDLE_COALESCE_PERIOD_MS = 1000 / PACE_MIN_HZ;
/** Active shared idle timer buckets, isolated per `setTimeout` implementation. */
const sharedIdleBucketsBySchedule = new WeakMap();

function defaultNow() {
  return globalThis.performance?.now() ?? Date.now();
}

/**
 * Grid-aligned wait (ms) from `nowMs` for a low-rate idle timer
 * (`waitMs >= IDLE_COALESCE_MIN_MS`). Waits faster than `IDLE_COALESCE_MIN_MS`
 * pass through unchanged; waits between 100 ms and the 3 Hz floor snap to
 * harmonic subdivisions (6 Hz / 9 Hz) whose ticks still land on the 3 Hz grid.
 */
export function coalescedIdleDelayMs(waitMs, nowMs) {
  if (!(waitMs > IDLE_COALESCE_MIN_MS) || !Number.isFinite(nowMs))
    return waitMs;
  const sub = Math.max(1, Math.round(IDLE_COALESCE_PERIOD_MS / waitMs));
  const step = IDLE_COALESCE_PERIOD_MS / sub;
  const nextSlot = Math.floor((nowMs + step * 0.5) / step) + 1;
  return Math.max(1, nextSlot * step - nowMs);
}

/**
 * Schedule `fn` after `waitMs`, coalescing low-rate timers
 * (`waitMs > IDLE_COALESCE_MIN_MS`) onto a shared phase bucket when default
 * timers are in use. Returns a cancel function.
 * @param {() => void} fn
 * @param {number} waitMs
 * @param {object} [options]
 * @param {Function} [options.setTimeout]
 * @param {Function} [options.clearTimeout]
 * @param {() => number} [options.now]
 * @param {boolean} [options.shared]
 * @returns {() => void}
 */
export function scheduleCoalescedIdle(
  fn,
  waitMs,
  {
    setTimeout: schedule = globalThis.setTimeout,
    clearTimeout: unschedule = globalThis.clearTimeout,
    now = defaultNow,
    shared = schedule === globalThis.setTimeout &&
      unschedule === globalThis.clearTimeout &&
      now === defaultNow,
  } = {},
) {
  if (!(waitMs > IDLE_COALESCE_MIN_MS)) {
    const id = schedule(fn, waitMs);
    return () => unschedule(id);
  }
  const at = now();
  const sub = Math.max(1, Math.round(IDLE_COALESCE_PERIOD_MS / waitMs));
  const step = IDLE_COALESCE_PERIOD_MS / sub;
  const nextSlot = Math.floor((at + step * 0.5) / step) + 1;
  const delayMs = Math.max(1, nextSlot * step - at);
  if (!shared) {
    const id = schedule(fn, delayMs);
    return () => unschedule(id);
  }
  let buckets = sharedIdleBucketsBySchedule.get(schedule);
  if (!buckets) {
    buckets = new Map();
    sharedIdleBucketsBySchedule.set(schedule, buckets);
  }
  // LCM(1, 2, 3) = 6 maps 3 Hz (sub=1), 6 Hz (sub=2) and 9 Hz (sub=3) onto
  // shared integer keys so harmonic ticks fire inside the exact same timer turn.
  const bucketKey = (nextSlot * 6) / sub;
  let bucket = buckets.get(bucketKey);
  if (!bucket) {
    bucket = { callbacks: new Set(), timer: null };
    buckets.set(bucketKey, bucket);
    bucket.timer = schedule(() => {
      if (buckets.get(bucketKey) === bucket) buckets.delete(bucketKey);
      const callbacks = [...bucket.callbacks];
      bucket.callbacks.clear();
      for (const callback of callbacks) callback();
    }, delayMs);
  }
  bucket.callbacks.add(fn);
  return () => {
    if (!bucket.callbacks.delete(fn)) return;
    if (bucket.callbacks.size === 0 && buckets.get(bucketKey) === bucket) {
      buckets.delete(bucketKey);
      unschedule(bucket.timer);
    }
  };
}

/** Draws a second for marks crossing the screen at `pxPerSec`. */
export function paceHzForSpeed(pxPerSec) {
  return pxPerSec / PACE_STEP_PX;
}

/** The held rate for a need of `hz` draws a second. */
function heldRateFor(hz) {
  for (const rate of HELD_RATES) if (hz <= rate) return rate;
  return PACE_MAX_HZ;
}

/**
 * @param {object} options
 * @param {string} options.owner The hold's owner id ('flights', 'satellites').
 * @param {object} [options.render] The render governor's calls
 *   (holdContinuousRender, releaseContinuousRender, governorRequestRender,
 *   isUpdateFrame).
 * @param {Function} [options.setTimeout] Injectable timers for tests.
 * @param {Function} [options.clearTimeout]
 * @param {() => number} [options.now] Injectable wall clock (ms) for tests.
 */
export function createRenderPace({
  owner,
  render,
  setTimeout: schedule = globalThis.setTimeout,
  clearTimeout: unschedule = globalThis.clearTimeout,
  now = defaultNow,
}) {
  const hold = render?.holdContinuousRender ?? (() => {});
  const release = render?.releaseContinuousRender ?? (() => {});
  const request = render?.governorRequestRender ?? (() => {});
  const updateFrame = render?.isUpdateFrame ?? (() => true);
  const sharedIdle =
    schedule === globalThis.setTimeout &&
    unschedule === globalThis.clearTimeout &&
    now === defaultNow;
  let running = false;
  let hz = PACE_MIN_HZ;
  let held = false;
  /** The update rate the hold asked for, or -1 while not held. */
  let heldFps = -1;
  let cancelTimer = null;
  let timerHz = 0;
  /** Whether the timer's wait ended: the marks move on the next frame. */
  let due = false;
  /** Wall ms the marks last moved. */
  let movedMs = -Infinity;

  function arm() {
    if (!running || held) return;
    if (cancelTimer !== null) {
      // A pending wait at a much slower rate is cut short.
      if (hz <= timerHz * 1.5) return;
      cancelTimer();
      cancelTimer = null;
    }
    timerHz = hz;
    cancelTimer = scheduleCoalescedIdle(
      () => {
        cancelTimer = null;
        due = true;
        request(owner);
        arm();
      },
      1000 / hz,
      {
        setTimeout: schedule,
        clearTimeout: unschedule,
        now,
        shared: sharedIdle,
      },
    );
  }

  /**
   * Set the draws a second needed now (any number: it is clamped to the
   * pace's range; Infinity asks for the most). Called once a drawn frame.
   */
  function set(needHz) {
    if (!running) return;
    const clamped = Math.min(
      PACE_MAX_HZ,
      needHz >= PACE_MIN_HZ ? needHz : PACE_MIN_HZ,
    );
    // Up at once, down gently: the fastest mark leaving the view is no
    // reason to step the next one.
    hz = clamped >= hz ? clamped : Math.max(clamped, hz * 0.9);
    const wantHold = held ? hz >= PACE_RELEASE_HZ : hz >= PACE_HOLD_HZ;
    if (wantHold) {
      const updateFps = heldRateFor(hz);
      if (!held || updateFps !== heldFps) hold(owner, { updateFps });
      heldFps = updateFps;
      if (cancelTimer !== null) cancelTimer();
      cancelTimer = null;
    } else if (held) {
      release(owner);
      heldFps = -1;
    }
    held = wantHold;
    arm();
  }

  /**
   * Whether the layer's marks should move in this frame, for a layer that
   * moves them itself (moving them asks for a frame, so a layer moving them
   * on every drawn frame keeps the loop drawing). Marks the move when true.
   * Only on the governor's update frames: while held, on each of them.
   */
  function take() {
    if (!updateFrame()) return false;
    const at = now();
    if (!running || held || due || at - movedMs >= 1000 / hz) {
      due = false;
      movedMs = at;
      return true;
    }
    return false;
  }

  function start() {
    if (running) return;
    running = true;
    // Until the first frame says what is needed.
    hz = PACE_RELEASE_HZ;
    due = true;
    movedMs = -Infinity;
    request(owner);
    arm();
  }

  function stop() {
    running = false;
    if (cancelTimer !== null) cancelTimer();
    cancelTimer = null;
    held = false;
    heldFps = -1;
    due = false;
    release(owner);
  }

  return {
    set,
    take,
    start,
    stop,
    state: () => ({ running, hz, held, heldFps }),
  };
}

/** cos 60°: marks further than this from the view's axis are not read. */
const VIEW_COS = 0.5;

/**
 * A move's two points as six numbers (ECEF metres), written by a reader into
 * a screen speed's kept `move` before `seesMove`/`addMove`. `add(from, to)`
 * reads the reader's own objects, and with readers of many shapes (Vec3s,
 * satellite marks, literals) each number it reads is boxed; read from here,
 * every line sees this one class.
 */
export class ScreenMove {
  constructor() {
    this.fromX = 0;
    this.fromY = 0;
    this.fromZ = 0;
    this.toX = 0;
    this.toY = 0;
    this.toZ = 0;
  }
}

/**
 * Reads how fast the fastest mark crosses the screen, from each mark's move
 * as an angle at the eye. Use: `begin` with the camera, `add` each mark's
 * two positions (ECEF), then `pxPerSec` with the time between them.
 * The flat screen stretches an angle away from its centre by 1 / cos², so
 * that is applied too.
 */
export function createScreenSpeed() {
  // The reading's numbers, in one kept typed array: a number in a closure
  // variable is held boxed, so every new fastest move (and the camera's
  // numbers, read per mark from the caller's own pose objects) would cost a
  // new heap number. Written once a reading (begin), and the running fastest.
  const k = new Float64Array(11);
  const EX = 0;
  const EY = 1;
  const EZ = 2;
  const FOCAL = 3;
  const FASTEST2 = 4;
  const EYE_X = 5;
  const EYE_Y = 6;
  const EYE_Z = 7;
  const DIR_X = 8;
  const DIR_Y = 9;
  const DIR_Z = 10;
  let seeing = false;
  const move = new ScreenMove();

  /** `inView` for the kept move's end (`move.toX`...). */
  function moveInView() {
    if (!seeing) return false;
    const dx = move.toX - k[EYE_X];
    const dy = move.toY - k[EYE_Y];
    const dz = move.toZ - k[EYE_Z];
    const range2 = dx * dx + dy * dy + dz * dz;
    const along = dx * k[DIR_X] + dy * k[DIR_Y] + dz * k[DIR_Z];
    return along > 0 && along * along >= VIEW_COS * VIEW_COS * range2;
  }

  /** Whether `to` is in front of the eye, within the view cone. */
  function inView(to) {
    if (!seeing || !to) return false;
    const dx = to.x - k[EYE_X];
    const dy = to.y - k[EYE_Y];
    const dz = to.z - k[EYE_Z];
    const range2 = dx * dx + dy * dy + dz * dz;
    const along = dx * k[DIR_X] + dy * k[DIR_Y] + dz * k[DIR_Z];
    return along > 0 && along * along >= VIEW_COS * VIEW_COS * range2;
  }
  return {
    /**
     * @param {{position: {x,y,z}, direction: {x,y,z}, fovy: number}|null} pose
     * @param {number} heightPx The canvas's height in CSS pixels.
     * @param {{x,y,z}} [eyeMove] How far the eye itself moved between the
     *   two positions: a camera riding one mark sees its neighbours nearly
     *   still.
     * @returns {boolean} Whether there is a camera to read with.
     */
    begin(pose, heightPx, eyeMove = null) {
      k[FASTEST2] = 0;
      const eye = pose?.position ?? null;
      const dir = pose?.direction ?? null;
      seeing = false;
      if (!eye || !dir || !(pose.fovy > 0)) return false;
      seeing = true;
      k[EYE_X] = eye.x;
      k[EYE_Y] = eye.y;
      k[EYE_Z] = eye.z;
      k[DIR_X] = dir.x;
      k[DIR_Y] = dir.y;
      k[DIR_Z] = dir.z;
      k[EX] = eyeMove?.x ?? 0;
      k[EY] = eyeMove?.y ?? 0;
      k[EZ] = eyeMove?.z ?? 0;
      k[FOCAL] = (heightPx || 900) / 2 / Math.tan(pose.fovy / 2);
      return true;
    },
    /**
     * Whether a move ending at `to` (ECEF metres) is in the view `add` reads:
     * `add` counts no move that ends outside it. A reader can ask this first
     * and work out where the mark starts only for those in view.
     */
    sees: (to) => inView(to),
    /**
     * One mark's move from `from` to `to` (ECEF metres), made over `scale`
     * times less time than the moves `pxPerSec` is asked for: a mark whose
     * drawn path ends sooner is read over what is left of it. A move that
     * ends out of view (`sees`) is not counted.
     */
    add(from, to, scale = 1) {
      if (!from || !inView(to)) return;
      const dx = to.x - k[EYE_X];
      const dy = to.y - k[EYE_Y];
      const dz = to.z - k[EYE_Z];
      const range2 = dx * dx + dy * dy + dz * dz;
      const along = dx * k[DIR_X] + dy * k[DIR_Y] + dz * k[DIR_Z];
      const mx = (to.x - from.x) * scale - k[EX];
      const my = (to.y - from.y) * scale - k[EY];
      const mz = (to.z - from.z) * scale - k[EZ];
      // The angle the move subtends, stretched by 1 / cos² off the centre.
      const turn2 =
        ((mx * mx + my * my + mz * mz) * range2) /
        (along * along * along * along);
      if (turn2 > k[FASTEST2]) k[FASTEST2] = turn2;
    },
    /** The kept move a reader writes its two points into (`ScreenMove`). */
    move,
    /** `sees(to)` for the kept move's end. */
    seesMove: () => moveInView(),
    /**
     * `add(from, to)` (a scale of 1) for the kept move: its numbers read from
     * this one shape, whatever the readers' own points are.
     */
    addMove() {
      if (!moveInView()) return;
      const tx = move.toX;
      const ty = move.toY;
      const tz = move.toZ;
      const dx = tx - k[EYE_X];
      const dy = ty - k[EYE_Y];
      const dz = tz - k[EYE_Z];
      const range2 = dx * dx + dy * dy + dz * dz;
      const along = dx * k[DIR_X] + dy * k[DIR_Y] + dz * k[DIR_Z];
      const mx = (tx - move.fromX) * 1 - k[EX];
      const my = (ty - move.fromY) * 1 - k[EY];
      const mz = (tz - move.fromZ) * 1 - k[EZ];
      // The angle the move subtends, stretched by 1 / cos² off the centre.
      const turn2 =
        ((mx * mx + my * my + mz * mz) * range2) /
        (along * along * along * along);
      if (turn2 > k[FASTEST2]) k[FASTEST2] = turn2;
    },
    /** The fastest mark's on-screen speed, for moves `seconds` apart. */
    pxPerSec(seconds) {
      if (!seeing || !(seconds > 0)) return 0;
      return (Math.sqrt(k[FASTEST2]) * k[FOCAL]) / seconds;
    },
  };
}
