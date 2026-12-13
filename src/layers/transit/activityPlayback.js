import {
  sameActivityArea,
  validTransitActivity,
} from '../../data/transitActivity.js';

export const PLAY_STEP_S = 15;
const READ_INTERVAL_MS = 500;
const MAX_BUFFER_MS = 1_500;
const MAX_FRAMES = 8;

/** Check the entire requested sequence before any of it becomes pickable. */
export function validActivitySequence(value, area, now) {
  if (!validTransitActivity(value, area.at, now)) return false;
  const frames = area.frames ?? 1;
  if (frames === 1) return value.following === undefined;
  return (
    Array.isArray(value.following) &&
    value.following.length === frames - 1 &&
    value.following.every(
      (frame, i) =>
        frame?.following === undefined &&
        validTransitActivity(frame, area.at + (i + 1) * PLAY_STEP_S, now),
    )
  );
}

/**
 * Play one recorded area. Read at most one window ahead, keeping at most
 * two small windows, and publish only the last sample at or before the cursor.
 * A source without batching can still step through one response at a time.
 */
export function createActivityPlayback({
  area,
  clock,
  instant,
  read,
  lastRead,
  retryAt,
  frameLimit,
  current,
  publish,
  hide,
}) {
  const queue = [];
  let stopped = false;
  let inFlight = false;
  let timedOut = false;
  let timer, bufferTimer, release;
  let gate = null;

  function gateAt(at) {
    if (gate === at) return;
    gate = at;
    clock.gate?.('transit', at === null ? null : at * 1000);
  }

  function resume() {
    clearTimeout(bufferTimer);
    release?.();
    release = null;
  }

  function wait() {
    if (!clock.wait || release || timedOut) return;
    release = clock.wait('transit');
    bufferTimer = setTimeout(() => {
      timedOut = true;
      resume();
    }, MAX_BUFFER_MS);
  }

  function load(at, count) {
    inFlight = true;
    const query = { ...area, at };
    if (count > 1) query.frames = count;
    void read(query).then((answer) => {
      if (stopped) return;
      inFlight = false;
      timedOut = false;
      resume();
      gateAt(null);
      if (!answer) {
        if (!current()) hide();
        return;
      }
      const { following, ...first } = answer;
      queue.push(first);
      for (const frame of following ?? []) {
        queue.push({
          ...frame,
          area: { ...area, at: frame.atMs / 1000 },
          received: answer.received,
        });
      }
      // A queued read must never invalidate the answer that just arrived.
      advance();
    });
  }

  function advance() {
    if (stopped || !clock.isPlaying()) return;
    const at = instant();
    if (at == null) return;
    let ready;
    while (queue.length && queue[0].area.at <= at) ready = queue.shift();
    if (ready && at - ready.area.at <= PLAY_STEP_S) publish(ready);
    const shown = current()?.area.at;
    if (shown != null && at - shown > PLAY_STEP_S) hide();
    const missing = shown == null || shown < at;
    if (!missing) resume();
    const now = clock.wallNow();
    if (retryAt() > now || globalThis.document?.hidden) {
      gateAt(null);
      resume();
      return;
    }
    const rate = clock.getRate?.();
    const lookAhead = Number.isFinite(rate) && rate > 0;
    // One to one and a half seconds of motion per read at the common
    // playback speeds. Never request an instant beyond the wall clock.
    const size = lookAhead
      ? Math.min(
          MAX_FRAMES,
          frameLimit || 1,
          Math.max(1, Math.ceil((rate * 1.5) / PLAY_STEP_S)),
        )
      : 1;
    const target = missing ? at : (queue.at(-1)?.area.at ?? at) + PLAY_STEP_S;
    if (missing && (inFlight || timer != null)) {
      gateAt(null);
      wait();
    }
    if (inFlight || timer != null) return;
    if (
      !missing &&
      (!lookAhead || queue.length >= size || target * 1000 > now - 1000)
    ) {
      gateAt(null);
      return;
    }
    const count = Math.max(
      1,
      Math.min(
        size,
        1 + Math.floor((now - 1000 - target * 1000) / (PLAY_STEP_S * 1000)),
      ),
    );
    if (missing) {
      gateAt(null);
      if (lookAhead) wait();
    } else gateAt(target);
    const delay = READ_INTERVAL_MS - (now - lastRead());
    if (delay > 0) {
      timer = setTimeout(() => {
        timer = null;
        advance();
      }, delay);
    } else load(target, count);
  }

  return {
    matches: (next) => sameActivityArea({ ...area, at: next.at }, next),
    advance,
    stop() {
      stopped = true;
      clearTimeout(timer);
      resume();
      gateAt(null);
      queue.length = 0;
    },
  };
}
