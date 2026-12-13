import { t } from '../../i18n/index.js';
import { findCamera } from '../../render/rendererOf.js';
import { transitCategoryOfMode } from './categories.js';
import { createActivityMarkers } from './activityMarkers.js';
import {
  ACTIVITY_ENTER_HEIGHT_M,
  ACTIVITY_EXIT_HEIGHT_M,
  sameActivityArea,
  transitActivityArea,
  validTransitActivity,
} from '../../data/transitActivity.js';

const LIVE_REFRESH_MS = 15_000;
const EXPIRE_MS = 45_000;
const DETAIL_HANDOFF_MS = 8_000;
// The oldest available second still needs the preceding two minutes of fixes.
const TRACK_WINDOW_MS = 58 * 60_000;
const PLAY_STEP_S = 15;
const PLAY_READ_INTERVAL_MS = 500;
const MAX_BUFFER_MS = 1_500;
const SEEK_DELAY_MS = 160;

/**
 * One compact viewport in flight, one answer retained. A destination may be
 * warmed without a viewer. Once admitted, the layer takes over that request
 * and a cancelled camera prediction can no longer cancel the layer's read.
 */
export function createActivity({ state, source, services, parts }) {
  if (
    typeof source.requestActivity !== 'function' ||
    typeof services.overlays.registerWorldOverlayPaintLane !== 'function'
  )
    return null;
  const clock = source.activityClock;
  const now = () => clock?.wallNow() ?? Date.now();
  let automatic = false;
  let released = false;
  let active = false;
  let pending = null;
  let cached = null;
  let displayed = null;
  let failed = null;
  let markers = null;
  let approach = null;
  let lastRefinement = Infinity;
  let handoffUntil = null;
  let opacity = 1;
  let expireTimer, timeTimer, unsubscribe, release, unregister;
  let available = false;
  let tier;
  let lastRead = -Infinity;
  let lastJump;
  let queued = false;
  let cursor;
  let revision = 0;

  // Live and recorded positions are disjoint. A clock seek never queries
  // a live feed for a time beyond the available track window.
  function instant() {
    if (!clock || clock.isLive()) return undefined;
    const ms = clock.now();
    const wall = now();
    if (
      !source.activityHistory?.() ||
      !Number.isFinite(ms) ||
      ms > wall ||
      ms < wall - TRACK_WINDOW_MS
    )
      return null;
    // A moving cursor reads the start of each short interval. A paused
    // cursor requests the precise second. Neither can show a later fix.
    const seconds = Math.floor(ms / 1000);
    return clock.isPlaying?.()
      ? Math.floor(seconds / PLAY_STEP_S) * PLAY_STEP_S
      : seconds;
  }

  function mode() {
    const at = instant();
    return at === undefined ? 'live' : at === null ? 'unavailable' : 'replay';
  }

  function coverage() {
    if (!available || !source.activityHistory?.()) return null;
    const end = now();
    return { start: end - TRACK_WINDOW_MS, end };
  }

  function releaseBuffer(request) {
    if (!request?.resume) return;
    clearTimeout(request.bufferTimer);
    request.resume();
    request.resume = null;
  }

  // During fast play a slow read could miss every single sample. Wait only
  // when play actually catches the next interval, and never let a stalled
  // summary block the rest of the timeline indefinitely.
  function bufferAtBoundary(next) {
    const request = pending;
    if (
      !request ||
      request.resume ||
      request.area.at == null ||
      next <= request.area.at ||
      next - request.area.at > PLAY_STEP_S ||
      !clock.wait
    )
      return;
    request.resume = clock.wait('transit');
    request.bufferTimer = setTimeout(
      () => releaseBuffer(request),
      MAX_BUFFER_MS,
    );
  }

  function cancel() {
    releaseBuffer(pending);
    pending?.detach?.();
    pending?.controller.abort();
    pending = null;
  }

  function read(area, signal) {
    if (pending && sameActivityArea(pending.area, area)) {
      if (!signal) pending.detach?.();
      return pending.promise;
    }
    cancel();
    if (
      cached &&
      sameActivityArea(cached.area, area) &&
      (area.at !== undefined || now() - cached.received < LIVE_REFRESH_MS)
    )
      return Promise.resolve(cached);
    // A changing replay timestamp cannot bypass a retry interval.
    if (
      failed &&
      failed.until > now() &&
      (failed.area.at === undefined) === (area.at === undefined) &&
      (failed.limited ||
        sameActivityArea({ ...failed.area, at: area.at }, area))
    )
      return Promise.resolve(null);
    failed = null;
    const controller = new AbortController();
    const request = { area, controller };
    pending = request;
    if (area.at !== undefined) lastRead = now();
    if (signal) {
      const abort = () => {
        if (pending === request) cancel();
      };
      signal.addEventListener('abort', abort, { once: true });
      request.detach = () => signal.removeEventListener('abort', abort);
    }
    request.promise = (async () => {
      try {
        const result = await source.requestActivity(area, {
          signal: controller.signal,
        });
        if (controller.signal.aborted || pending !== request) return null;
        if (!validTransitActivity(result, area.at, now()))
          throw new Error('Invalid transit activity');
        cached = { ...result, area, received: now() };
        failed = null;
        return cached;
      } catch (error) {
        if (pending === request && !controller.signal.aborted) {
          const delay = Math.max(
            LIVE_REFRESH_MS,
            (error?.retryInSec || 0) * 1000,
          );
          failed = {
            area,
            until: now() + delay,
            limited: error?.retryInSec > 0,
          };
        }
        return null;
      } finally {
        releaseBuffer(request);
        request.detach?.();
        if (pending === request) {
          pending = null;
          if (queued) schedulePlayback();
        }
      }
    })();
    return request.promise;
  }

  // Before manager admission the compact response owns only its shared
  // paint registration and tap handler. Admission transfers the picture
  // intact and replaces the temporary handler with the normal layer one.
  function releaseApproach(adopt = false) {
    if (!approach) return;
    approach.signal.removeEventListener('abort', hide);
    approach.offClick?.();
    approach = null;
    if (!adopt) {
      markers?.dispose();
      markers = null;
    }
  }

  function hide() {
    clearTimeout(expireTimer);
    handoffUntil = null;
    releaseApproach();
    if (!displayed) return;
    displayed = null;
    markers?.show([], false);
    state._panel?.invalidate();
  }

  function restyle() {
    if (!displayed) return;
    const rows = displayed.cells.filter(
      (row) => state._categories[transitCategoryOfMode(row[2])] !== false,
    );
    markers ??= createActivityMarkers({
      state,
      services,
      viewer: approach?.viewer,
    });
    markers.opacity(approach ? 1 : opacity);
    markers.show(
      rows,
      displayed.area.at !== undefined,
      approach?.tier ?? tier,
      displayed.area.radiusNm,
    );
    state._panel?.invalidate();
  }

  function publish(answer, preview) {
    if (!answer || answer === displayed) return;
    if (answer.area.at !== undefined) {
      const at = instant();
      if (
        at == null ||
        at < answer.area.at ||
        at - answer.area.at > PLAY_STEP_S
      )
        return;
    }
    const credits = services.credits;
    const ids = new Set(answer.feeds);
    const sources = parts.viewport
      .pollableFeeds()
      .filter((feed) => ids.delete(feed.id));
    // The catalog can still be arriving. Its completion runs the view check
    // again, with the newly attributed feeds available. Never announce a
    // successful arrival for an answer we cannot display.
    if (
      ids.size ||
      sources.some(
        (feed) =>
          credits.registerDynamicCredit(
            preview?.viewer ?? state._viewer,
            credits.transitFeedCredit(feed, { fetchedAt: answer.atMs }),
          ) === false,
      )
    ) {
      hide();
      failed = { area: answer.area, until: now() + LIVE_REFRESH_MS };
      state._panel?.invalidate();
      return;
    }
    failed = null;
    if (approach && preview === approach) clearTimeout(expireTimer);
    else hide();
    if (preview && approach !== preview) {
      approach = preview;
      approach.signal.addEventListener('abort', hide, { once: true });
      approach.offClick = parts.selection.watchActivityClick(approach.viewer);
    }
    displayed = answer;
    lastRefinement = answer.area.radiusNm;
    restyle();
    if (answer.area.at === undefined) {
      expireTimer = setTimeout(
        hide,
        Math.max(0, EXPIRE_MS - (now() - answer.received)),
      );
    }
  }

  // A rapid dive outgrows a regional grid before a stationary camera
  // could admit the fleet. Lead the descent by at most two smaller
  // measured views. Both reuse the same single-flight read and tap lane.
  function refine(heightM, readPoint) {
    if (
      !displayed ||
      displayed.area.at != null ||
      pending ||
      (!approach && (!automatic || !active || !state._enabled)) ||
      state._selectedKey ||
      state._cockpitSubjectKey ||
      !(heightM > 0 && heightM < ACTIVITY_EXIT_HEIGHT_M) ||
      globalThis.document?.hidden ||
      instant() !== undefined
    )
      return;
    const radiusNm = heightM <= 14_000 ? 2 : 12;
    if (lastRefinement <= radiusNm) return;
    const point = readPoint();
    if (
      !point ||
      !transitActivityArea(point, heightM, {
        feeds: parts.viewport.pollableFeeds(),
      }) ||
      !sameActivityArea(displayed.area, {
        ...point,
        radiusNm: displayed.area.radiusNm,
      })
    )
      return;
    const previous = displayed;
    const owner = approach;
    const current = revision;
    lastRefinement = radiusNm;
    const area = { lat: point.lat, lon: point.lon, radiusNm };
    void read(area, owner?.signal).then((answer) => {
      if (
        !answer ||
        current !== revision ||
        previous !== displayed ||
        approach !== owner ||
        owner?.signal.aborted ||
        instant() !== undefined
      )
        return;
      const here = readPoint();
      if (!here || !sameActivityArea(area, { ...here, radiusNm })) return;
      publish(answer, owner);
    });
  }

  function clear() {
    revision++;
    active = false;
    cancel();
    hide();
  }

  function sync(center, heightM, feeds) {
    const at = instant();
    const recorded = at !== undefined;
    const wide =
      automatic &&
      !state._selectedKey &&
      !state._cockpitSubjectKey &&
      heightM >= (active ? ACTIVITY_EXIT_HEIGHT_M : ACTIVITY_ENTER_HEIGHT_M);
    const bounds = findCamera(state._viewer)?.viewRectangle();
    const retained =
      center && source.activityHistory?.()
        ? transitActivityArea(center, heightM, {
            feeds,
            recorded: true,
            bounds,
          })
        : null;
    if (available !== Boolean(retained)) {
      available = Boolean(retained);
      clock?.coverageChanged?.();
    }
    const area = recorded
      ? at === null
        ? null
        : retained
      : wide && center
        ? transitActivityArea(center, heightM, { feeds, bounds })
        : null;
    if (!area) {
      const handingOff =
        automatic &&
        !recorded &&
        displayed &&
        displayed.area.at === undefined &&
        heightM > 0 &&
        heightM < ACTIVITY_ENTER_HEIGHT_M &&
        center &&
        sameActivityArea(displayed.area, {
          ...center,
          radiusNm: displayed.area.radiusNm,
        });
      if (handingOff) {
        // A failed or empty detail feed cannot keep an old summary alive.
        // Rechecks cannot extend the original observation's expiry.
        clearTimeout(expireTimer);
        handoffUntil ??= Math.min(
          now() + DETAIL_HANDOFF_MS,
          displayed.received + EXPIRE_MS,
        );
        expireTimer = setTimeout(hide, Math.max(0, handoffUntil - now()));
        active = false;
        revision++;
        cancel();
      } else clear();
      active = recorded || wide;
      return recorded || wide;
    }
    if (at !== undefined) area.at = at;
    if (
      recorded &&
      clock?.isPlaying?.() &&
      pending?.area.at != null &&
      at > pending.area.at &&
      sameActivityArea({ ...pending.area, at }, area)
    ) {
      queued = true;
      return true;
    }
    active = true;
    queued = false;
    const current = ++revision;
    if (displayed && !sameActivityArea(displayed.area, area)) {
      const adjacent =
        recorded &&
        at >= displayed.area.at &&
        at - displayed.area.at <= PLAY_STEP_S &&
        sameActivityArea({ ...displayed.area, at }, area);
      if (!adjacent) hide();
    }
    if (
      cached &&
      sameActivityArea(cached.area, area) &&
      (recorded || now() - cached.received < EXPIRE_MS)
    )
      publish(cached);
    void read(area).then((answer) => {
      if (current !== revision || !state._enabled || !active) return;
      if (answer) publish(answer);
      else {
        hide();
        state._panel?.invalidate();
      }
    });
    return true;
  }

  function tick() {
    timeTimer = null;
    queued = false;
    if (state._enabled) parts.viewport.runProximityCheck();
  }

  // Play coalesces into a single latest cursor, even at 120x. In contrast,
  // a deliberate seek revokes any earlier request immediately.
  function schedulePlayback() {
    queued = true;
    if (pending || timeTimer != null) return;
    const delay = Math.max(0, PLAY_READ_INTERVAL_MS - (now() - lastRead));
    if (!delay) tick();
    else timeTimer = setTimeout(tick, delay);
  }

  function onTime(event) {
    const next = instant();
    const jump = event?.jumps !== undefined && lastJump !== event.jumps;
    lastJump = event?.jumps;
    if (next === cursor) return;
    const previous = cursor;
    cursor = next;
    if (
      !jump &&
      clock.isPlaying?.() &&
      next != null &&
      previous != null &&
      next > previous
    ) {
      if (displayed && next - displayed.area.at > PLAY_STEP_S) hide();
      bufferAtBoundary(next);
      schedulePlayback();
      return;
    }
    clearTimeout(timeTimer);
    timeTimer = null;
    queued = false;
    clear();
    cached = null;
    if (next == null || previous == null) {
      failed = null;
      // Revoke live ownership synchronously even in a background tab.
      if (next !== undefined) parts.viewport.dropLiveFeeds();
      tick();
    } else {
      active = true;
      timeTimer = setTimeout(tick, SEEK_DELAY_MS);
    }
  }

  function disable() {
    if (released) {
      automatic = false;
      released = false;
      state._volumeCap = null;
    }
    unsubscribe?.();
    unsubscribe = null;
    unregister?.();
    unregister = null;
    available = false;
    release?.();
    release = null;
    clearTimeout(timeTimer);
    timeTimer = null;
    queued = false;
    lastRead = -Infinity;
    clear();
    cached = failed = null;
    markers?.dispose();
    markers = null;
    opacity = 1;
  }

  return {
    enable() {
      // A visible preview has already entered the overview band. Continue
      // using its exit threshold when the manager adopts it in Metro.
      if (approach && displayed && automatic) active = true;
      releaseApproach(true);
      if (!clock || unsubscribe) return;
      if (source.activityHistory?.()) {
        unregister = clock.register?.({ id: 'transit', coverage });
        release = clock.hold?.('transit');
      }
      lastJump = clock.getState?.().jumps;
      cursor = instant();
      unsubscribe = clock.subscribe(onTime);
    },
    disable,
    mode,
    setTier(value) {
      if (value === tier) return;
      tier = value;
      restyle();
    },
    sync,
    refine,
    restyle,
    get active() {
      return active;
    },
    get released() {
      return released;
    },
    managed(value, promote) {
      // The controller also clears caps when it stops or the renderer is
      // replaced. Keep this presentation until disable or explicit promotion.
      released = !!(automatic && state._enabled && !value && !promote);
      if (released || automatic === value) return;
      automatic = value;
      if (state._enabled && (value || promote))
        parts.viewport.runProximityCheck();
    },
    prepare({ point, heightM, feeds, bounds, signal }) {
      if (
        state._destroyed ||
        state._enabled ||
        signal?.aborted ||
        instant() !== undefined ||
        heightM < ACTIVITY_ENTER_HEIGHT_M
      )
        return;
      const area = transitActivityArea(point, heightM, { feeds, bounds });
      if (area) return read(area, signal);
    },
    presenting() {
      return Boolean(approach);
    },
    // Never initialize the fleet, clock, timers for polling, or models
    // just to draw one already authorized and attributed area.
    present(answer, { viewer, signal, tier }) {
      if (
        !viewer ||
        state._destroyed ||
        state._enabled ||
        !signal ||
        signal.aborted ||
        globalThis.document?.hidden ||
        instant() !== undefined ||
        answer !== cached ||
        !answer?.cells.length ||
        now() - answer.received >= LIVE_REFRESH_MS
      )
        return false;
      publish(answer, { viewer, signal, tier });
      return Boolean(approach);
    },
    async update({ signal } = {}) {
      if (active) parts.viewport.runProximityCheck();
      await pending?.promise;
      // If a response included a new feed, let the existing metadata read
      // finish before the manager decides whether the first load succeeded.
      if (active && failed && !displayed && cached && state._catalogRequest)
        await parts.viewport.prepareCoverage({ signal });
    },
    detailReady() {
      if (active || !displayed) return;
      for (const entry of state._visible) {
        if (entry.marker?.show) {
          hide();
          break;
        }
      }
    },
    counts() {
      if (!active) return null;
      const counts = new Map();
      for (const row of displayed?.cells || []) {
        const key = transitCategoryOfMode(row[2]);
        counts.set(key, (counts.get(key) || 0) + row[3]);
      }
      return counts;
    },
    stats() {
      if (!active) return null;
      let count = 0;
      for (const [key, n] of this.counts())
        if (state._categories[key] !== false) count += n;
      return {
        count,
        source: 'GTFS-RT',
        lastUpdate: displayed?.atMs ?? null,
        feeds: displayed?.feeds ?? [],
        loading: !displayed && !!pending,
        coverage: displayed
          ? (displayed.area.at === undefined ? t('Observed') : t('History')) +
            ' · ' +
            new Date(displayed.atMs).toISOString().slice(11, 19) +
            ' UTC'
          : pending
            ? ''
            : t('Unavailable'),
        stale: !displayed && !!failed,
        error: !displayed && !pending && failed ? t('Unavailable') : null,
        ...(!displayed &&
          failed && {
            retryInSec: Math.max(0, Math.ceil((failed.until - now()) / 1000)),
          }),
      };
    },
    click(point) {
      return markers?.click(point) ?? false;
    },
    opacity(value) {
      opacity = value;
      markers?.opacity(value);
    },
  };
}
