import { readSnapshotTimeline } from '../sources/live/contract.js';
import { fixesReachMs, TIMELINE_HELD_MS } from './timelineFixes.js';

/** The longest play waits on a snapshot before it goes on without it. */
export const SNAPSHOT_WAIT_MS = 8_000;
/** How long a snapshot that failed to load waits before it is asked again. */
export const SNAPSHOT_RETRY_MS = 5_000;
/**
 * How much play keeps of the loaded fixes after the newest snapshot: it holds
 * this far short of their end (at most half of them), so a contact never
 * reaches the end of its fixes while the next snapshot loads.
 */
export const SNAPSHOT_HOLD_MARGIN_MS = 60_000;
/**
 * How far ahead, in real time at the clock's rate, play asks for snapshots:
 * at a high rate it asks several steps before the time needs them.
 */
export const SNAPSHOT_PREFETCH_MS = 4_000;
/**
 * The least real time between the snapshots play asks for when their records
 * carry fixes: at a high rate it passes over the steps between, whose
 * contacts the fixes either side of them place.
 */
export const SNAPSHOT_EVERY_MS = 6_000;
/**
 * How far, in real time at the clock's rate, the newest snapshot is still
 * ahead of the time when a fast play asks for the next: a contact first seen
 * between the two is loaded before its time comes.
 */
export const SNAPSHOT_AHEAD_MS = 2_000;
/**
 * The most of the timeline it passes over so: one first seen between two
 * snapshots comes with the later.
 */
export const SNAPSHOT_STRIDE_MAX_MS = 360_000;

/**
 * The least of the timeline a layer keeps a contact for that an incomplete
 * snapshot lacks (`keepMissingMs`).
 */
export const SNAPSHOT_KEEP_MISSING_MS = 5 * 60_000;

/**
 * How far apart, in real time, the layers on one clock ask for their next
 * snapshots while it plays: they share its steps, and all asking at once
 * put the work of every layer in the same frames.
 */
export const SNAPSHOT_TURN_MS = 1_200;

/**
 * How long the paused time rests on a step after the newest loaded before its
 * snapshot is asked for: a drag along the timeline passes many steps, and
 * putting each one's contacts in place would hold its frames.
 */
export const SNAPSHOT_REST_MS = 250;
/** The layers following each clock, in the order they take turns. */
const followers = new WeakMap();

/**
 * What a layer's `load` answers once it applied `snapshot`: `{ reachMs }`,
 * how far its records' fixes reach (fixesReachMs), when they carry fixes;
 * else true.
 * @param {{records?: Array<{fixes?: unknown}>}} snapshot
 * @returns {true|{reachMs: number}}
 */
export function snapshotAnswer(snapshot) {
  const reachMs = fixesReachMs(snapshot?.records);
  return reachMs === null ? true : { reachMs };
}

/**
 * Let a layer of live contacts (flights, military aircraft, vessels) follow
 * the world clock when, and only when, its source declares a timeline: it can
 * answer a snapshot at a given time (see readSnapshotTimeline). With no
 * timeline this does nothing at all: the layer never follows the clock and
 * stays live.
 *
 * While the layer is on, it follows the clock. At the live edge the layer
 * polls as it always has. Away from it the layer is `active()`: it stops
 * polling and shows the snapshots this asks for.
 *
 * - A jump (a seek, time going backwards, leaving live) drops what loads,
 *   holds play, and asks for the snapshot at the step at or before the time;
 *   `load(atMs, {signal, replace: true})` puts it in place of every contact.
 * - Playing on, it stays a snapshot ahead of the time: it asks for the next
 *   step as the clock nears the newest it has, and play does not pass a
 *   snapshot still loading (for at most SNAPSHOT_WAIT_MS). Those snapshots
 *   are applied as polls are (`replace: false`), so contacts move on smoothly.
 * - When the source's timeline declares `spanMs`, its records carry their
 *   fixes from `spanMs` before a snapshot's time to `spanMs` after it, and
 *   the layer places each contact on them by the clock. Playing on, it asks
 *   for the next step SNAPSHOT_PREFETCH_MS of play ahead (at least a step),
 *   at a high rate one SNAPSHOT_EVERY_MS of play past the newest (`strideMs`),
 *   and play holds only SNAPSHOT_HOLD_MARGIN_MS short of the end of the
 *   newest snapshot's fixes, not at the step still loading. A seek or a move
 *   back that stays within the fixes the loaded snapshots carry is then no
 *   jump: nothing is cleared, play does not wait, and contacts move to the
 *   time smoothly. A move to a step before the newest loaded asks for that
 *   step once (`replace: true`): it brings back the contacts that left
 *   after it and drops those not there yet, while those it has keep their
 *   place, as their fixes put them. Paused, a move to a step after the
 *   newest does the same once the time rests there (SNAPSHOT_REST_MS).
 *   When play stops, what loads ahead is dropped and the snapshot of the time
 *   it stopped at takes the newest one's place (`replace: true`).
 * - Outside the source's coverage the layer is `clear()`ed and nothing loads;
 *   while the coverage is not known yet nothing loads and nothing is cleared.
 * - Back at live, `resumeLive()` polls at once and its snapshot takes the
 *   place of every contact: those it has move on from where they are drawn,
 *   and only those it lacks go. The contacts stay until it answers; when it
 *   answers anything but true (it could not be had), the layer is `clear()`ed.
 *   A rejection named AbortError (a newer poll took its place) clears nothing.
 *
 * `load` resolves true once the snapshot is applied, or `{ reachMs }` when its
 * records carry fixes, the newest of them (`fixesReachMs`), and false (or
 * rejects) when it could not be; it must not apply anything once `signal` aborts. A
 * rejection named AbortError is a request the source dropped for a newer
 * one: it is not a failure, and nothing is cleared. `quiet` is true for a
 * load of a time whose contacts are shown already (a move within the loaded
 * fixes, a quiet reload): its failure leaves them as they are. A failure
 * tells the clock's listeners (`coverageChanged`), so what waits on the
 * layer's state at the time looks again.
 *
 * @param {{id: string, clock: ReturnType<typeof import('./worldClock.js').createWorldClock>,
 *   source: () => object|null,
 *   load: (atMs: number, options: {signal: AbortSignal, replace: boolean, quiet: boolean}) =>
 *     Promise<boolean|{reachMs: number}>,
 *   clear: () => void, resumeLive: () => boolean|Promise<boolean>,
 *   onModeChange?: () => void,
 *   now?: () => number, setTimeout?: typeof globalThis.setTimeout,
 *   clearTimeout?: typeof globalThis.clearTimeout}} options `source`
 *   returns the layer's current source; it is read when the layer starts.
 */
export function createSnapshotTimeline({
  id,
  clock,
  source,
  load,
  clear,
  resumeLive,
  onModeChange,
  now = () => globalThis.performance.now(),
  setTimeout = globalThis.setTimeout,
  clearTimeout = globalThis.clearTimeout,
}) {
  let timeline = null;
  let releases = [];
  let started = false;
  // Whether the layer was away from live when it last heard of the clock.
  let wasActive = false;
  let lastJumps = null;
  let lastTimeMs = null;
  // Each request's number; an answer to an older one is dropped.
  let sequence = 0;
  let inflight = null;
  // Where the clock was as the last snapshot was applied, when the layer took
  // its contacts as last seen (null: none yet), and how far it had come since
  // the one before.
  let appliedAt = null;
  let appliedGapMs = 0;
  // The times of the newest and oldest snapshots applied since the last jump.
  let lead = null;
  let base = null;
  // The step a move back last asked for, until a newer snapshot applies.
  let scrubbed = null;
  // Cleared for a time outside coverage, so it is not cleared again.
  let empty = false;
  let waiting = null;
  let waitTimer = null;
  // Play waited its longest on the snapshot loading: it goes on without it.
  let capped = false;
  let gated;
  let failedUntil = -Infinity;
  let retryTimer = null;
  let restTimer = null;
  // Each return to live; an answer to an older one is dropped.
  let handovers = 0;
  // A quiet reload of the time shown (`reloadShown`) is owed until one
  // answers, so a failed one is asked again while the clock stays paused.
  let refreshOwed = false;
  // The source told of a better answer while a load was out.
  let told = false;
  // The source told of a better answer than the newest snapshot, while
  // playing: a pause on it asks for it again.
  let behind = false;
  // Whether the clock played when the layer last heard of it.
  let played = false;
  // How far the fixes of each snapshot applied since the last jump reach.
  const reaches = new Map();

  const span = () => {
    let covered;
    try {
      covered = timeline.coverage();
    } catch (error) {
      console.error(`Snapshot coverage failed: ${id}`, error);
      return null;
    }
    return covered &&
      Number.isFinite(covered.start) &&
      Number.isFinite(covered.end) &&
      covered.end >= covered.start
      ? covered
      : null;
  };
  const within = (timeMs, covered) =>
    timeMs >= covered.start && timeMs <= covered.end;
  const stepAtOrBefore = (timeMs) =>
    Math.floor(timeMs / timeline.stepMs) * timeline.stepMs;
  const playsOn = (state) => state.playing && !state.stepping;

  const setGate = (ms) => {
    if (ms === gated) return;
    gated = ms;
    clock.gate(id, ms);
  };
  const stopWaiting = () => {
    const release = waiting;
    waiting = null;
    if (waitTimer !== null) clearTimeout(waitTimer);
    waitTimer = null;
    release?.();
  };
  const startWaiting = () => {
    if (waiting || capped) return;
    waiting = clock.wait(id);
    waitTimer = setTimeout(() => {
      waitTimer = null;
      capped = true;
      stopWaiting();
      setGate(null);
    }, SNAPSHOT_WAIT_MS);
  };
  const stopRetry = () => {
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
  };
  const stopResting = () => {
    if (restTimer !== null) clearTimeout(restTimer);
    restTimer = null;
  };
  // Drop what loads; nothing that answers afterwards applies.
  const cancel = () => {
    stopResting();
    sequence += 1;
    refreshOwed = false;
    inflight?.controller.abort();
    inflight?.settle(false);
    inflight = null;
    capped = false;
    stopWaiting();
    stopRetry();
  };
  const clearOnce = () => {
    if (empty) return;
    empty = true;
    clear();
  };

  // `quiet`: a move within the loaded fixes, which shows the contacts
  // already: play does not wait for it, and its failure clears nothing.
  // `steps`: how many steps it stands past the newest.
  function request(atMs, replace, quiet = false, steps = 1) {
    stopResting();
    // One load at a time: an older one is dropped before a newer starts.
    inflight?.controller.abort();
    inflight?.settle(false);
    // What this asks for answers with all the source has told of.
    told = false;
    const mine = ++sequence;
    const controller = new AbortController();
    // Settles once this load ends: true when it was applied, false when it
    // failed or was dropped.
    let settle;
    const done = new Promise((resolve) => {
      settle = resolve;
    });
    inflight = { atMs, controller, replace, quiet, steps, done, settle };
    const failed = () => {
      settle(false);
      inflight = null;
      // A time that could not be shown shows nothing, not another time.
      if (replace && !quiet) clearOnce();
      // Asked again once the retry is due.
      if (quiet) scrubbed = null;
      capped = false;
      stopWaiting();
      failedUntil = now() + SNAPSHOT_RETRY_MS;
      stopRetry();
      retryTimer = setTimeout(() => {
        retryTimer = null;
        resume();
      }, SNAPSHOT_RETRY_MS);
      // What the layer reports of the time changed: whoever waits on the
      // clock for it looks again.
      clock.coverageChanged();
    };
    // The source dropped this request for a newer one of its own: nothing
    // failed, so nothing is cleared or held back; the time is asked for again
    // as the clock next moves, or shortly.
    const superseded = () => {
      settle(false);
      inflight = null;
      if (quiet) scrubbed = null;
      stopRetry();
      retryTimer = setTimeout(() => {
        retryTimer = null;
        resume();
      }, SNAPSHOT_RETRY_MS);
    };
    // Where the clock was as it was applied.
    let takenAt = null;
    Promise.resolve()
      .then(() =>
        load(atMs, {
          signal: controller.signal,
          replace,
          quiet,
          // The rows are planned as they apply: what they tell is known by
          // then, not only once the load answers.
          applying: () => {
            if (mine !== sequence || controller.signal.aborted) return;
            takenAt ??= clock.now();
            held(atMs, replace);
          },
        }),
      )
      .then(
        (applied) => {
          if (mine !== sequence || controller.signal.aborted) {
            settle(false);
            return;
          }
          if (applied === false) {
            failed();
            return;
          }
          settle(true);
          inflight = null;
          takenAt ??= clock.now();
          appliedGapMs =
            replace || appliedAt === null ? 0 : takenAt - appliedAt;
          appliedAt = takenAt;
          if (replace) refreshOwed = false;
          behind = told;
          held(atMs, replace, applied?.reachMs);
          empty = false;
          capped = false;
          stopWaiting();
          follow(clock.getState());
          if (told && !inflight && !clock.isPlaying())
            reloadShown({ quiet: true });
        },
        (error) => {
          if (mine !== sequence || controller.signal.aborted) {
            settle(false);
            return;
          }
          if (error?.name === 'AbortError') {
            superseded();
            return;
          }
          console.warn(`Snapshot at ${atMs} failed: ${id}`, error);
          failed();
        },
      );
  }

  // The snapshot at `atMs` is applied: the stretch of snapshot times loaded
  // (`base` to `lead`) takes it in. One the stretch does not reach with its
  // fixes (play went on without waiting, far past the newest) starts it
  // afresh: the contacts have no fixes for the time between. The stretch is
  // kept to TIMELINE_HELD_MS, from the end just loaded, which every
  // contact's fixes still cover.
  function held(atMs, replace, reachMs) {
    const reach = 2 * (timeline.spanMs || 0);
    scrubbed = null;
    const afresh =
      replace || lead === null || atMs > lead + reach || atMs < base - reach;
    if (afresh) reaches.clear();
    if (Number.isFinite(reachMs)) reaches.set(atMs, reachMs);
    else reaches.delete(atMs);
    if (afresh) {
      lead = atMs;
      base = atMs;
      return;
    }
    lead = Math.max(lead, atMs);
    base = Math.min(base, atMs);
    if (lead - base > TIMELINE_HELD_MS) {
      if (atMs === lead) base = lead - TIMELINE_HELD_MS;
      else lead = base + TIMELINE_HELD_MS;
    }
    for (const at of reaches.keys())
      if (at < base || at > lead) reaches.delete(at);
  }

  // Ask again for what the time needs, after a failure or a dropped load:
  // a time within the loaded fixes may still need a snapshot near their end.
  function resume() {
    if (!started) return;
    const state = clock.getState();
    if (refreshOwed && !state.live && !state.playing) {
      reloadShown({ quiet: true });
      return;
    }
    if (!state.live && wasActive && heldAt(state.timeMs))
      scrubTo(state.timeMs, state);
    else follow(state);
  }

  // Whether the fixes of the snapshots loaded since the last jump span the
  // time, so contacts can be placed there without a jump.
  const heldAt = (timeMs) =>
    timeline.spanMs > 0 &&
    lead !== null &&
    base !== null &&
    timeMs >= base - timeline.spanMs &&
    timeMs <= lead + timeline.spanMs;

  // The clock moved to a time the loaded fixes span: contacts move there as
  // they are. A step before the newest loaded, or paused one after it, is
  // asked for once, in place of every contact: how far each contact's fixes
  // reach past the newest differs, and one whose fixes end short of the time
  // would be drawn on by its last course.
  function scrubTo(timeMs, state) {
    stopResting();
    const covered = span();
    if (!covered) return;
    if (!within(timeMs, covered)) {
      cancel();
      lead = null;
      base = null;
      setGate(null);
      clearOnce();
      return;
    }
    const step = Math.max(covered.start, stepAtOrBefore(timeMs));
    if (step < lead) {
      if (step !== scrubbed && now() >= failedUntil) {
        scrubbed = step;
        if (inflight?.atMs !== step) request(step, true, true);
      }
      return;
    }
    const paused = !playsOn(state);
    if (paused && step > lead) {
      if (inflight?.atMs === step) return;
      // Another step still loading would put its contacts at this time; a
      // reload of the newest goes on until this step is asked for.
      if (inflight && inflight.atMs !== lead) dropMove();
      restTimer = setTimeout(() => {
        restTimer = null;
        const rested = clock.getState();
        if (!started || rested.live || playsOn(rested) || now() < failedUntil)
          return;
        request(step, true, true);
      }, SNAPSHOT_REST_MS);
      return;
    }
    // A step still loading in place of every contact for another time than
    // this one would put that step's contacts here; paused, so would any
    // later step. Play's own step ahead goes on.
    if (inflight && inflight.atMs !== step && (paused || inflight.replace))
      dropMove();
    if (paused && behind && !inflight && now() >= failedUntil)
      reloadShown({ quiet: true });
    keepUp(timeMs, state);
  }

  // Drop the step a move asked for. A reload it had taken the place of, or
  // would have answered, is still owed to the newest snapshot (`behind`).
  function dropMove() {
    if (refreshOwed || told) behind = true;
    cancel();
    scrubbed = null;
  }

  // Show the time afresh: the snapshot at its step replaces every contact.
  function jumpTo(timeMs) {
    cancel();
    lead = null;
    base = null;
    setGate(null);
    const covered = span();
    if (!covered) return;
    if (!within(timeMs, covered)) {
      clearOnce();
      return;
    }
    startWaiting();
    request(Math.max(covered.start, stepAtOrBefore(timeMs)), true);
  }

  // The time moved on by itself, or nothing moved: load what it now needs.
  function keepUp(timeMs, state) {
    const covered = span();
    if (!covered) return;
    if (!within(timeMs, covered)) {
      cancel();
      lead = null;
      base = null;
      setGate(null);
      clearOnce();
      return;
    }
    const hold = lead === null ? null : holdAt(covered);
    // Play drops a quiet reload of the paused time: the steps it needs load
    // and are waited for as ever, around what is asked for now.
    if (inflight?.refresh && playsOn(state)) {
      inflight.controller.abort();
      inflight.settle(false);
      inflight = null;
      refreshOwed = false;
      behind = true;
    }
    if (inflight) {
      // With fixes past the newest snapshot, play waits only at their end.
      const waitsAt =
        timeline.spanMs > 0 && hold !== null ? hold : inflight.atMs;
      // A quiet load shows contacts already, unless it is of a later step,
      // moved on to while paused: their fixes end where play waits.
      if (
        playsOn(state) &&
        timeMs >= waitsAt &&
        (!inflight.quiet || inflight.atMs > lead)
      )
        startWaiting();
      return;
    }
    if (now() < failedUntil) return;
    if (lead === null) {
      jumpTo(timeMs);
      return;
    }
    if (!playsOn(state)) {
      setGate(null);
      return;
    }
    const step = timeline.stepMs;
    const stride = strideMs(state);
    // Asked for as far ahead of the time as a step at a time would be, and
    // never later than SNAPSHOT_AHEAD_MS of play before the newest's time.
    if (
      lead + Math.min(stride - step, aheadMs(state)) - timeMs >=
      prefetchMs(state)
    ) {
      setGate(hold);
      return;
    }
    const next = Math.min(
      covered.end,
      Math.max(lead + stride, stepAtOrBefore(timeMs) + step),
    );
    if (next <= lead) {
      setGate(null);
      return;
    }
    setGate(capped ? null : timeline.spanMs > 0 ? hold : next);
    // Past what the loaded fixes reach (play went on without waiting), the
    // contacts have no fixes for the time between: the step stands in for
    // them all.
    request(
      next,
      timeline.spanMs > 0 && next > lead + 2 * timeline.spanMs,
      false,
      Math.max(1, Math.round((next - lead) / step)),
    );
  }

  // Where play holds while the next snapshot loads: the newest loaded,
  // or, with fixes past it, SNAPSHOT_HOLD_MARGIN_MS short of where they
  // end: as far as that snapshot's fixes reach, at most the declared span
  // (never past the coverage).
  function holdAt(covered) {
    const reach = timeline.spanMs || 0;
    if (reach <= 0) return lead;
    const margin = Math.min(SNAPSHOT_HOLD_MARGIN_MS, reach / 2);
    const carried = reaches.get(lead);
    const end = Number.isFinite(carried)
      ? Math.min(lead + reach, carried)
      : lead + reach;
    return Math.max(lead, Math.min(covered.end, end - margin));
  }

  // How far ahead of the time play asks for the next step: a step, or with
  // fixes past each snapshot, SNAPSHOT_PREFETCH_MS of play at the clock's
  // rate, up to where play holds.
  function prefetchMs(state) {
    const step = timeline.stepMs;
    const reach = timeline.spanMs || 0;
    if (reach <= 0) return step;
    const rate = Number.isFinite(state.rate) ? Math.abs(state.rate) : 1;
    const margin = Math.min(SNAPSHOT_HOLD_MARGIN_MS, reach / 2);
    return Math.min(
      Math.max(step, reach - margin),
      Math.max(step, rate * SNAPSHOT_PREFETCH_MS) + turnMs(state, rate),
    );
  }

  // How much of its prefetch a play passing over steps may let go by: what
  // leaves the newest snapshot SNAPSHOT_AHEAD_MS of play ahead of the time.
  function aheadMs(state) {
    const rate = Number.isFinite(state.rate) ? Math.abs(state.rate) : 1;
    return rate * (SNAPSHOT_PREFETCH_MS - SNAPSHOT_AHEAD_MS);
  }

  // How much earlier than the first layer this one asks, in its turn among
  // those following the clock: spread over the time between two snapshots.
  function turnMs(state, rate) {
    const order = followers.get(clock);
    const turn = order.indexOf(id);
    if (turn <= 0) return 0;
    return (
      turn * Math.min(SNAPSHOT_TURN_MS * rate, strideMs(state) / order.length)
    );
  }

  // How far past the newest snapshot play asks for the next: a step, or with
  // fixes past each snapshot, the whole steps SNAPSHOT_EVERY_MS of play covers
  // at the clock's rate, at most SNAPSHOT_STRIDE_MAX_MS and half of how far
  // it may play on the newest.
  function strideMs(state) {
    const step = timeline.stepMs;
    const reach = timeline.spanMs || 0;
    if (reach <= 0) return step;
    const rate = Number.isFinite(state.rate) ? Math.abs(state.rate) : 1;
    const margin = Math.min(SNAPSHOT_HOLD_MARGIN_MS, reach / 2);
    const most = Math.floor(
      Math.min(SNAPSHOT_STRIDE_MAX_MS, (reach - margin) / 2) / step,
    );
    return (
      step *
      Math.max(1, Math.min(most, Math.ceil((rate * SNAPSHOT_EVERY_MS) / step)))
    );
  }

  // Play stopped: it loads steps ahead of the time, and their contacts are not
  // those of the time it stopped at. The step still loading is dropped (one
  // whose rows are going in for the time shown goes on), and
  // the snapshot of the time shown asked for unless it is the newest, whole.
  function showStopped(timeMs) {
    const covered = span();
    if (!covered || !within(timeMs, covered)) return;
    if (Math.max(covered.start, stepAtOrBefore(timeMs)) !== lead || behind) {
      cancel();
      reloadShown({ quiet: true });
    } else if (inflight && !inflight.refresh && inflight.atMs !== lead)
      cancel();
  }

  // Back at live: the first live snapshot takes the place of every contact,
  // which stay drawn until it does; one that cannot be had clears them.
  function handOver() {
    const mine = ++handovers;
    const current = () => mine === handovers && started && clock.isLive();
    Promise.resolve()
      .then(() => resumeLive())
      .then(
        (applied) => {
          if (current() && applied !== true) clear();
        },
        (error) => {
          if (!current() || error?.name === 'AbortError') return;
          console.warn(`Live snapshot failed: ${id}`, error);
          clear();
        },
      );
  }

  function follow(state) {
    if (!started) return;
    if (state.live) {
      lastJumps = state.jumps;
      lastTimeMs = null;
      if (!wasActive) return;
      wasActive = false;
      onModeChange?.();
      cancel();
      setGate(null);
      lead = null;
      base = null;
      empty = false;
      failedUntil = -Infinity;
      handOver();
      return;
    }
    // Away from live, a return to it still answering no longer applies.
    handovers += 1;
    const timeMs = state.timeMs;
    // Away from live already: a move may stay within the loaded fixes.
    const wasFollowing = wasActive;
    const jumped =
      !wasActive ||
      state.jumps !== lastJumps ||
      (lastTimeMs !== null && timeMs < lastTimeMs);
    wasActive = true;
    if (!wasFollowing) onModeChange?.();
    lastJumps = state.jumps;
    lastTimeMs = timeMs;
    const stopped = played && !state.playing;
    played = playsOn(state);
    if (stopped && !jumped && timeline.spanMs > 0 && lead !== null)
      showStopped(timeMs);
    if (jumped && wasFollowing && heldAt(timeMs)) scrubTo(timeMs, state);
    else if (jumped) {
      failedUntil = -Infinity;
      jumpTo(timeMs);
    } else keepUp(timeMs, state);
  }

  /**
   * Load the time shown afresh. Resolves true once the snapshot it asked for
   * is applied; false when it failed or was dropped, or nothing was asked
   * for (not following the clock); true when the time shown is outside what
   * the source covers, which shows nothing.
   * @returns {Promise<boolean>}
   */
  function reloadShown({ quiet = false } = {}) {
    if (!started || clock.isLive()) return Promise.resolve(false);
    failedUntil = -Infinity;
    const timeMs = clock.getState().timeMs;
    const covered = quiet && lead !== null ? span() : null;
    if (covered && within(timeMs, covered)) {
      // Shown already: its contacts stay until the answer replaces them, so
      // play does not wait for it and a failure clears nothing.
      refreshOwed = true;
      request(Math.max(covered.start, stepAtOrBefore(timeMs)), true, true);
      if (inflight) inflight.refresh = true;
      return inflight?.done ?? Promise.resolve(true);
    }
    jumpTo(timeMs);
    return inflight?.done ?? Promise.resolve(true);
  }

  function knowsAt(timeMs) {
    return (
      started &&
      lead !== null &&
      base !== null &&
      timeMs >= base - (timeline.spanMs || 0) &&
      timeMs <= lead + (timeline.spanMs || 0)
    );
  }

  return {
    /** How many steps the snapshot being applied stands past the one before:
     *  a contact it lacks has been missing for as many. 1 for any other. */
    stepsApplied: () => inflight?.steps ?? 1,
    /** How long (ms of the timeline) a layer keeps a contact since it was
     *  last in a snapshot, while the one being applied is incomplete and
     *  lacks it: as far as the clock came since the last was applied, however
     *  late either was, and half as far as it had come to that one, so a
     *  contact the last lacked too goes. */
    keepMissingMs: () =>
      Math.max(
        SNAPSHOT_KEEP_MISSING_MS,
        (appliedAt === null ? 0 : clock.now() - appliedAt) +
          Math.max(
            appliedGapMs,
            (inflight?.steps ?? 1) * (timeline?.stepMs ?? 0),
          ) /
            2,
      ),
    /** The source's timeline while the layer follows the clock, else null. */
    get timeline() {
      return started ? timeline : null;
    },
    /** Whether the layer shows the snapshots this loads instead of polling. */
    active: () => started && !clock.isLive(),
    /**
     * Whether the snapshots loaded since the last jump tell who was there at
     * `timeMs`: where their fixes reach, a span either side of them (as
     * `heldAt`), from as soon as a snapshot's rows apply. Outside it (a scrub past what is loaded, while the snapshot for
     * the time loads) a contact before its first fix may well have been
     * there, so it is held at its nearest fix, not hidden, until that
     * snapshot lands and replaces it.
     * @param {number} timeMs
     * @returns {boolean}
     */
    knowsAt,
    /**
     * Whether the rows applied still place contacts at `timeMs` as play
     * would: as `knowsAt`, but ending where the newest snapshot's fixes
     * actually reach when that is short of its span (where play holds,
     * `holdAt`). Past it, play has run beyond what is loaded.
     * @param {number} timeMs
     * @returns {boolean}
     */
    reachesAt(timeMs) {
      if (!knowsAt(timeMs)) return false;
      const carried = reaches.get(lead);
      return !Number.isFinite(carried) || timeMs <= Math.max(lead, carried);
    },
    /**
     * The time the source covers while the layer follows the clock,
     * `{start, end}` in epoch ms; null when it does not follow the clock or
     * the coverage is not known yet.
     * @returns {{start: number, end: number}|null}
     */
    coverage: () => {
      if (!started) return null;
      const covered = span();
      return covered ? { start: covered.start, end: covered.end } : null;
    },
    /** The layer is on: follow the clock if its source declares a timeline. */
    start() {
      if (started) return;
      timeline = readSnapshotTimeline(source());
      if (!timeline) return;
      started = true;
      told = false;
      behind = false;
      played = false;
      wasActive = false;
      lastJumps = null;
      lastTimeMs = null;
      lead = null;
      base = null;
      empty = false;
      failedUntil = -Infinity;
      gated = undefined;
      if (!followers.has(clock)) followers.set(clock, []);
      followers.get(clock).push(id);
      releases = [
        () => {
          const order = followers.get(clock);
          order.splice(order.indexOf(id), 1);
        },
        clock.hold(id),
        clock.register({ id, coverage: () => span() }),
        clock.subscribe(follow),
      ];
      // A source tells of new coverage, or of a better answer for times it
      // has answered; paused, a time already shown is loaded again, quietly:
      // a play pressed meanwhile goes on with what is shown.
      const unsubscribe = timeline.subscribe?.(() => {
        const loading = inflight;
        clock.coverageChanged();
        if (clock.isPlaying()) behind = true;
        // Told while a load is out, it may answer with less than the source
        // has now: the time is asked for again once that load is in.
        if (loading && inflight === loading) told = true;
        else if (!clock.isPlaying() && lead !== null && !inflight)
          reloadShown({ quiet: true });
      });
      if (typeof unsubscribe === 'function') releases.push(unsubscribe);
      follow(clock.getState());
    },
    /** Load the time shown afresh, as when the area the layer asks for moved; see reloadShown. */
    reload: () => reloadShown(),
    /** The layer is off: stop following and drop what loads. */
    stop() {
      if (!started) return;
      started = false;
      handovers += 1;
      cancel();
      setGate(null);
      wasActive = false;
      lead = null;
      base = null;
      for (const release of releases.splice(0).reverse()) release();
      timeline = null;
    },
  };
}
