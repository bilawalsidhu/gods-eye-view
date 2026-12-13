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
  cancel,
  lastRead,
  retryAt,
  frameLimit,
  canBuffer,
  fromPause = false,
  refining = false,
  overlap = [],
  initialLatency,
  current,
  publish,
  hide,
}) {
  const queue = overlap;
  let stopped = false;
  let inFlight = null;
  let timedOut = false;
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
    const requested = area;
    const query = { ...requested, at };
    if (count > 1) query.frames = count;
    inFlight = query;
    void read(query).then((answer) => {
      if (stopped || inFlight !== query) return;
      inFlight = null;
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
      if (refining && sameView(requested)) {
        while (queue.length && queue.at(-1).area.at >= at) queue.pop();
        refining = false;
      }
      queue.push(first);
      for (const frame of following ?? []) {
        queue.push({
          ...frame,
          area: { ...requested, at: frame.atMs / 1000 },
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
    if (shown != null && clock.now() > (shown + PLAY_STEP_S) * 1000) hide();
    const missing = shown == null || shown < at;
    const now = clock.wallNow();
    if (retryAt(area) > now || globalThis.document?.hidden) {
      gateAt(null);
      resume();
      return;
    }
    const rate = clock.getRate?.();
    const lookAhead = Number.isFinite(rate) && rate > 0;
    // Include an imminent step in a cold read. A refinement must also
    // last until the following read can finish. Count the fraction of
    // the current interval that has already elapsed.
    const refillMs = latency + Math.max(READ_INTERVAL_MS, latency);
    const horizonMs = lookAhead ? rate * MAX_BUFFER_MS : 0;
    const untilRefill =
      lookAhead && refining
        ? Math.ceil(
            (clock.now() - at * 1000 + rate * refillMs) / (PLAY_STEP_S * 1000),
          )
        : 1;
    const imminent = clock.now() + horizonMs >= (at + PLAY_STEP_S) * 1000;
    const size = lookAhead
      ? Math.min(
          MAX_FRAMES,
          frameLimit(),
          Math.max(
            imminent && missing ? 2 : 1,
            untilRefill,
            Math.ceil(horizonMs / (PLAY_STEP_S * 1000)),
          ),
        )
      : 1;
    // If consuming one page takes less time than acquiring it, transit
    // must not slow the entire timeline. Sample at the expected time of
    // arrival, aligned to the start of its 15-second interval. No sample
    // (even on a fast response) becomes visible until the cursor reaches it.
    const sampling = lookAhead && !canSustainActivity(rate, latency, size);
    // Play can start between two steps with a precise paused frame.
    // Let the first sustainable read keep that frame up to its boundary.
    // A camera move can finish a wait for a contiguous page already
    // in flight, but cannot start another one.
    // A prediction made during motion may skip the next step. Settling
    // cannot fill that gap by waiting for a later sample.
    const buffer =
      !sampling &&
      (canBuffer(fromPause) || (gate !== null && inFlight?.at === gate)) &&
      !skipsInterval(at);
    if (!buffer && shown != null && shown < at) hide();
    if (!missing || !buffer) resume();
    if (!buffer || missing) gateAt(null);
    const boundary = (queue.at(-1)?.area.at ?? at) + PLAY_STEP_S;
    if (inFlight != null || timer != null) {
      if (missing && buffer) wait();
      // A pan can settle during a read that started with a free clock.
      // Gate at the exact boundary of the last verified sample.
      else if (buffer) gateAt(boundary);
      return;
    }
    if (!refining && (queue.length >= size || (!missing && !lookAhead))) {
      gateAt(null);
      return;
    }
    // During a zoom start at the cursor when possible.
    let target = refining || (missing && !queue.length) ? at : boundary;
    // If a full page would run out early, keep only as many covered
    // steps as necessary. Never leave a hole ahead of the new page.
    if (refining && !missing && untilRefill > size)
      target = Math.min(boundary, at + (untilRefill - size) * PLAY_STEP_S);
    if (lookAhead && !buffer && (!refining || sampling)) {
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
    else if (buffer && !missing) gateAt(boundary);
    const delay = READ_INTERVAL_MS - (now - lastRead());
    if (delay > 0) {
      timer = setTimeout(() => {
        timer = null;
        advance();
      }, delay);
    } else load(target, count);
  }

  function sameView(query, next = area) {
    return query && sameActivityArea({ ...query, at: next.at }, next);
  }

  // A moving camera can predict ahead even at a sustainable rate.
  // Check for missing steps in both queued and outstanding samples.
  function skipsInterval(at) {
    let next = current()?.area.at >= at ? at + PLAY_STEP_S : at;
    for (const frame of queue) {
      if (frame.area.at > next) return true;
      if (frame.area.at === next) next += PLAY_STEP_S;
    }
    return inFlight != null && inFlight.at > next;
  }

  return {
    skipsInterval,
    // A covered coarser page can be temporally contiguous while the
    // first local sample is still far away at the new rate. Keep the
    // covered queue and redirect only a prediction for the new area.
    slowDown() {
      const shown = current()?.area;
      if (!shown || sameView(shown)) return;
      // A prior slowdown may already have requested an earlier step
      // than the first local sample in the queue.
      const queued = queue.find((frame) => sameView(frame.area));
      const first = Math.min(
        queued?.area.at ?? Infinity,
        sameView(inFlight) ? inFlight.at : Infinity,
      );
      // Keep imminent steps. Reassess more distant predictions early
      // enough to redirect a read during a series of rate changes.
      const lead = Math.min(READ_INTERVAL_MS / 2, latency);
      if (
        !Number.isFinite(first) ||
        first * 1000 <= clock.now() + clock.getRate() * lead
      )
        return;
      if (inFlight) {
        inFlight = null;
        cancel();
      }
      refining = true;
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
    // Finish a covered imminent step during a zoom or a pan that adds
    // a margin. The next read uses the new area. A change of scale also
    // requires a refinement, even if the incoming step fills the queue.
    follow(next, covered, radiusNm) {
      if (inFlight && !covered(inFlight)) return false;
      if (!sameView(area, next)) {
        if (!inFlight) return false;
        if ((inFlight.viewRadiusNm ?? inFlight.radiusNm) !== radiusNm) {
          // The incoming page must continue the covered queue without
          // skipping a step. A prediction beyond it cannot bridge a zoom.
          if (skipsInterval(next.at) || !queue.every((v) => covered(v.area)))
            return false;
          refining = true;
        } else if (
          queue.length ||
          next.radiusNm <= radiusNm ||
          inFlight.radiusNm !== radiusNm ||
          inFlight.at > next.at + PLAY_STEP_S
        )
          return false;
        area = next;
      }
      for (let i = queue.length - 1; i >= 0; i--) {
        if (!covered(queue[i].area)) queue.splice(i, 1);
      }
      if (next.radiusNm < area.radiusNm) area = next;
      return true;
    },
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
