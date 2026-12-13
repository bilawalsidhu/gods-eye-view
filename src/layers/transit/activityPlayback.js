import {
  sameActivityArea,
  validTransitActivity,
} from '../../data/transitActivity.js';

export const PLAY_STEP_S = 15;
export const READ_INTERVAL_MS = 500;
const MAX_BUFFER_MS = 1_500;
const MAX_FRAMES = 8;
// Even a full page would flash by in less than 200 ms past this speed.
// Keep the timeline free and resume from the cursor on slowdown or pause.
export const MAX_ACTIVITY_RATE = (MAX_FRAMES * PLAY_STEP_S) / 0.2;

/** Can these samples last until another request could complete? */
export function canSustainActivity(rate, latency, frames) {
  return (
    rate * Math.max(READ_INTERVAL_MS, latency ?? 0) <=
    frames * PLAY_STEP_S * 1000
  );
}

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
  canBuffer,
  fromPause = false,
  overlap = [],
  initialLatency,
  current,
  publish,
  hide,
}) {
  const queue = overlap;
  let stopped = false;
  let inFlight = false;
  let timedOut = false;
  let sampling = false;
  // Until the first read completes, lead by a quarter of the read
  // interval. At extreme rates even one sample window can pass in 30 ms.
  let latency = initialLatency ?? READ_INTERVAL_MS / 4;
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
      fromPause = false;
      timedOut = false;
      resume();
      gateAt(null);
      if (!answer) {
        // A dense area can fit a shorter batch. The same rate limit applies.
        if (count > frameLimit()) advance();
        return;
      }
      latency = answer.latency;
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
    const now = clock.wallNow();
    if (retryAt() > now || globalThis.document?.hidden) {
      gateAt(null);
      resume();
      return;
    }
    const rate = clock.getRate?.();
    const lookAhead = Number.isFinite(rate) && rate > 0;
    const size = lookAhead
      ? Math.min(
          MAX_FRAMES,
          frameLimit(),
          Math.max(1, Math.ceil((rate * 1.5) / PLAY_STEP_S)),
        )
      : 1;
    // If consuming one page takes less time than acquiring it, transit
    // must not slow the entire timeline. Sample at the expected time of
    // arrival, aligned to the start of its 15-second interval. No sample
    // (even on a fast response) becomes visible until the cursor reaches it.
    sampling = lookAhead && !canSustainActivity(rate, latency, size);
    // Play can start between two steps with a precise paused frame.
    // Let the first sustainable read keep that frame up to its boundary.
    // Pans that replace this window release the hold and cannot renew it.
    const buffer = !sampling && canBuffer(fromPause);
    if (!buffer && shown != null && shown < at) hide();
    if (!missing || !buffer) resume();
    if (!buffer || missing) gateAt(null);
    if (inFlight || timer != null) {
      if (missing && buffer) wait();
      return;
    }
    if (queue.length >= size || (!missing && !lookAhead)) {
      gateAt(null);
      return;
    }
    const end = queue.at(-1)?.area.at;
    let target =
      end != null ? end + PLAY_STEP_S : missing ? at : at + PLAY_STEP_S;
    if (lookAhead && !buffer) {
      const predicted = Math.floor(
        (clock.now() + rate * latency) / (PLAY_STEP_S * 1000),
      );
      // While panning the clock is free to advance by an entire window
      // before a response arrives. Keep its useful part ahead of the cursor.
      target = Math.max(target, predicted * PLAY_STEP_S);
    }
    if (target > at && target * 1000 > now - 1000) {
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
    if (buffer && missing && lookAhead && target === at) wait();
    else if (buffer && !missing) gateAt(target);
    const delay = READ_INTERVAL_MS - (now - lastRead());
    if (delay > 0) {
      timer = setTimeout(() => {
        timer = null;
        advance();
      }, delay);
    } else load(target, count);
  }

  return {
    get sampling() {
      return sampling;
    },
    // During a local pan, already verified samples can fill the time
    // until the next read arrives. Never carry more than one page.
    overlap(covers) {
      const n = Math.ceil(
        ((clock.getRate?.() ?? 0) * Math.max(READ_INTERVAL_MS, latency)) /
          (PLAY_STEP_S * 1000),
      );
      return queue
        .slice(0, Math.min(n, MAX_FRAMES))
        .filter((frame) => covers(frame.area));
    },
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
