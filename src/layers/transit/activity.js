import { greatCircleKm } from '../../geoDistance.js';
import { t } from '../../i18n/index.js';
import { findCamera } from '../../render/rendererOf.js';
import { transitCategoryOfMode } from './categories.js';
import {
  canSustainActivity,
  createActivityPlayback,
  MAX_ACTIVITY_RATE,
  PLAY_STEP_S,
  READ_INTERVAL_MS,
  validActivitySequence,
} from './activityPlayback.js';
import { createActivityMarkers } from './activityMarkers.js';
import {
  ACTIVITY_ENTER_HEIGHT_M,
  ACTIVITY_EXIT_HEIGHT_M,
  containsActivityArea,
  convergesOnActivity,
  narrowsActivityRadius,
  sameActivityArea,
  transitActivityArea,
} from '../../data/transitActivity.js';

const LIVE_REFRESH_MS = 15_000;
const EXPIRE_MS = 45_000;
const DETAIL_HANDOFF_MS = 8_000;
// The oldest available second still needs the preceding two minutes of fixes.
const TRACK_WINDOW_MS = 58 * 60_000;
const SEEK_DELAY_MS = 160;
const PAN_MARGIN_NM = 3;
// A full batch spans 105 seconds after the cursor and has 120 seconds
// of lookback. Probe again beyond that window on the next sample step.
const NEW_TRACK_WINDOW_S = 240;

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
  let displayFocus;
  let failed = null;
  let markers = null;
  let approach = null;
  let lastRefinement = Infinity;
  let motionCheck = -Infinity;
  let travel;
  let lastRedirect = -Infinity;
  let recordedView;
  let descent;
  let handoffUntil = null;
  let opacity = 1;
  let expireTimer, timeTimer, unsubscribe, release, unregister;
  let available = false;
  let tier;
  let lastRead = -Infinity;
  const maxFrames = source.activityFrameLimit || 1;
  let reducedBatch;
  let retryTimer;
  let recovering = false;
  let playRate;
  let lastLatency;
  let lastJump;
  let playback;
  let playing = false;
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

  function fastForward() {
    return clock?.isPlaying?.() && clock.getRate?.() > MAX_ACTIVITY_RATE;
  }

  function coverage() {
    if (!available || !source.activityHistory?.()) return null;
    const end = now();
    return { start: end - TRACK_WINDOW_MS, end };
  }

  function stopPlayback() {
    playback?.stop();
    playback = null;
  }

  function cancel() {
    pending?.detach?.();
    pending?.controller.abort();
    pending = null;
  }

  // Only a rate limit applies to the account. Other failures apply only to
  // this viewport and time mode, independent of its moving replay cursor.
  function retryAt(area) {
    if (!failed) return 0;
    if (failed.limited) return failed.until;
    return (failed.area.at === undefined) === (area.at === undefined) &&
      sameActivityArea({ ...failed.area, at: area.at }, area)
      ? failed.until
      : 0;
  }

  // The cursor can cross several complete upstream windows without a
  // seek or a camera event. Probe only on the regular read cadence.
  function frameLimit() {
    if (!reducedBatch || now() >= reducedBatch.until) return maxFrames;
    const { area, frames, probeFrames, probeAt, probeFailed } = reducedBatch;
    // After a larger probe fails, leave sustainable playback alone.
    // Retest sooner only if speed or latency requires it.
    if (
      probeFailed &&
      canSustainActivity(clock.getRate?.(), lastLatency, frames)
    )
      return frames;
    const moved = Math.abs(instant() - area.at) >= NEW_TRACK_WINDOW_S;
    return moved && now() >= probeAt ? probeFrames : frames;
  }

  // Only the last working size can justify holding the shared clock.
  // A larger speculative read may spend its entire latency on a refusal.
  function canBuffer(starting) {
    if (!starting && state._cameraDebounceTimer != null) return false;
    if (!reducedBatch) return true;
    if (reducedBatch.probeFailed && now() < reducedBatch.probeAt) return false;
    return canSustainActivity(
      clock.getRate?.(),
      lastLatency,
      reducedBatch.frames,
    );
  }

  function limitBatch(
    area,
    frames,
    probeFrames = maxFrames,
    probeFailed = false,
  ) {
    const wall = now();
    reducedBatch = {
      area,
      frames,
      probeFrames,
      probeFailed,
      probeAt: wall + (probeFailed ? 3000 : 2500),
      until: wall + 30_000,
    };
  }

  function read(area, signal, arrival = false) {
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
    if (retryAt(area) > now()) return Promise.resolve(null);
    failed = null;
    const controller = new AbortController();
    const request = { area, controller, started: now(), arrival };
    pending = request;
    if (signal) {
      const abort = () => {
        if (pending === request) cancel();
      };
      signal.addEventListener('abort', abort, { once: true });
      request.detach = () => signal.removeEventListener('abort', abort);
    }
    request.promise = (async () => {
      try {
        if (area.at !== undefined) {
          // Pausing, seeking and changing the viewport share playback's
          // read budget. An obsolete timer is cancelled with its request.
          const delay = lastRead + READ_INTERVAL_MS - now();
          if (delay > 0) {
            await new Promise((resolve) => {
              const finish = () => {
                clearTimeout(timer);
                controller.signal.removeEventListener('abort', finish);
                resolve();
              };
              const timer = setTimeout(finish, delay);
              controller.signal.addEventListener('abort', finish, {
                once: true,
              });
            });
            if (controller.signal.aborted || pending !== request) return null;
          }
          lastRead = request.started = now();
        }
        // The viewport size is local tracking state. Send only the
        // requested circle and time window to the source.
        const { viewRadiusNm, ...query } = area;
        const result = await source.requestActivity(query, {
          signal: controller.signal,
        });
        if (controller.signal.aborted || pending !== request) return null;
        if (!validActivitySequence(result, area, now()))
          throw new Error('Invalid transit activity');
        const received = now();
        lastLatency = Math.max(0, received - request.started);
        cached = {
          ...result,
          area,
          received,
          latency: lastLatency,
        };
        failed = null;
        if (area.frames === maxFrames) reducedBatch = null;
        else if (reducedBatch && area.frames > reducedBatch.frames) {
          // Keep a successful intermediate size for subsequent windows.
          // A larger probe may still exceed the track or response limit.
          limitBatch(area, area.frames);
        }
        clearTimeout(retryTimer);
        recovering = false;
        return cached;
      } catch (error) {
        if (pending === request && !controller.signal.aborted) {
          if (error?.reduceFrames && area.frames > 1) {
            const known = reducedBatch?.frames ?? maxFrames;
            const half = Math.floor(area.frames / 2);
            const probe = area.frames > known;
            // Use the last working size immediately. On the next window
            // try the intermediate size before probing a full page again.
            // This avoids repeating an entire chain of size refusals.
            limitBatch(
              area,
              Math.min(known, half),
              half > known ? half : maxFrames,
              probe,
            );
            return null;
          }
          const retry = error?.retryInSec;
          const delay =
            Number.isFinite(retry) && retry > 0
              ? retry * 1000
              : LIVE_REFRESH_MS;
          failed = {
            area,
            until: now() + delay,
            limited: error?.rateLimited === true,
          };
          // A paused cursor has no future clock tick to retry it. Allow
          // one recovery at the specified time, never a parked retry loop.
          if (
            failed.limited &&
            state._enabled &&
            !recovering &&
            delay <= 60_000
          ) {
            recovering = true;
            retryTimer = setTimeout(() => {
              if (state._enabled && instant() != null && timeTimer == null)
                tick();
            }, delay);
          }
        }
        return null;
      } finally {
        request.detach?.();
        if (pending === request) pending = null;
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

  function waitForDetail(until = now() + DETAIL_HANDOFF_MS) {
    clearTimeout(expireTimer);
    handoffUntil = displayed
      ? Math.min(until, displayed.received + EXPIRE_MS)
      : until;
    expireTimer = setTimeout(hide, Math.max(0, handoffUntil - now()));
  }

  function handingOff() {
    return (
      handoffUntil != null &&
      handoffUntil > now() &&
      displayed?.cells.some(
        (row) => state._categories[transitCategoryOfMode(row[2])] !== false,
      )
    );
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
      displayed.area,
    );
    state._panel?.invalidate();
  }

  function publish(answer, preview, focus = answer?.area) {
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
      if (!failed || failed.until <= now())
        failed = {
          area: answer.area,
          until: now() + LIVE_REFRESH_MS,
          credit: true,
        };
      state._panel?.invalidate();
      return;
    }
    // Publishing an older buffered sample cannot clear a newer transport
    // failure. Only a successful read can clear that retry interval.
    if (failed?.credit) failed = null;
    const until = handoffUntil;
    if (approach && preview === approach) clearTimeout(expireTimer);
    else hide();
    if (preview && approach !== preview) {
      approach = preview;
      approach.signal.addEventListener('abort', hide, { once: true });
      approach.offClick = parts.selection.watchActivityClick(approach.viewer);
    }
    displayed = answer;
    displayFocus = { lat: focus.lat, lon: focus.lon };
    lastRefinement = answer.area.radiusNm;
    restyle();
    if (answer.area.at === undefined) {
      if (until != null && !active) return waitForDetail(until);
      expireTimer = setTimeout(
        hide,
        Math.max(0, EXPIRE_MS - (now() - answer.received)),
      );
    }
  }

  // A rapid dive outgrows a regional grid before a stationary camera
  // could admit the fleet. Lead the descent by at most two smaller
  // measured views. Both reuse the same single-flight read and tap lane.
  function refine(heightM, readPoint, accepted) {
    // On a fast descent a reply may take longer than the entire City band.
    // Estimate the altitude on arrival from the last actual request cost.
    // A level pan or a reversal gets no lead.
    const time = now();
    // A covered stop can start a wider refresh, then resume the dive
    // before it returns. Keep the small answer and make room for detail.
    if (
      (heightM < ACTIVITY_ENTER_HEIGHT_M || heightM < descent?.height * 0.98) &&
      displayed &&
      pending &&
      !pending.arrival &&
      pending.area.at === undefined &&
      pending.area.radiusNm > displayed.area.radiusNm
    ) {
      revision++;
      cancel();
    }
    const prior = descent;
    if (!prior || time - prior.time >= 100 || heightM > prior.height)
      descent = { height: heightM, time };
    if (
      !displayed ||
      displayed.area.at != null ||
      pending ||
      (!approach &&
        (!automatic || (!active && !handingOff()) || !state._enabled)) ||
      state._selectedKey ||
      state._cockpitSubjectKey ||
      !(heightM > 0 && heightM < 320_000) ||
      globalThis.document?.hidden ||
      instant() !== undefined
    )
      return;
    const elapsed = time - prior?.time;
    const predicted =
      prior && elapsed >= 60 && elapsed < 800 && prior.height > heightM
        ? heightM *
          Math.pow(
            heightM / prior.height,
            Math.min(1_600, displayed.latency) / elapsed,
          )
        : heightM;
    if (heightM >= ACTIVITY_EXIT_HEIGHT_M && predicted > 40_000) return;
    const radiusNm =
      heightM <= 14_000 ||
      (heightM < ACTIVITY_EXIT_HEIGHT_M && predicted <= 5_000)
        ? 2
        : 12;
    if (lastRefinement <= radiusNm) return;
    const point = readPoint();
    if (
      !point ||
      !transitActivityArea(point, heightM, {
        feeds: parts.viewport.pollableFeeds(),
      }) ||
      !containsActivityArea(displayed.area, point, radiusNm) ||
      (!sameActivityArea(
        { ...displayed.area, ...displayFocus },
        {
          ...point,
          radiusNm: displayed.area.radiusNm,
        },
      ) &&
        !convergesOnActivity(displayed.area, displayFocus, point))
    )
      return;
    const previous = displayed;
    const owner = approach;
    const current = revision;
    lastRefinement = radiusNm;
    const area = { lat: point.lat, lon: point.lon, radiusNm };
    void read(area, owner?.signal, !owner).then((answer) => {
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
      if (!answer.cells.length) {
        // An empty inner circle says nothing about the surrounding area.
        // Keep only the outer cells at their original scale and expiry.
        const cells = previous.cells.filter(
          ([lat, lon]) => !containsActivityArea(area, { lat, lon }, 0),
        );
        if (cells.length) {
          displayed = { ...previous, cells };
          restyle();
        } else hide();
        return;
      }
      publish(answer, owner);
      if (answer !== displayed) return;
      accepted?.(area);
      // The last camera event can precede a delayed city response.
      // Finish the same descent at the actual height, never widening it.
      if (radiusNm > 2) {
        const height = parts.viewport.getCameraAltitude(owner?.viewer);
        if (height <= 14_000) refine(height, readPoint, accepted);
      }
    });
  }

  // Once the layer owns the view it follows lateral travel itself. During
  // a fast crossing, wait for two matching destination samples and warm a
  // small circle at the covered hub. It can only appear when the actual
  // camera focus reaches it. Slow pans use the focus directly.
  function followLive(heightM, readPoint) {
    if (
      !automatic ||
      released ||
      !state._enabled ||
      state._selectedKey ||
      state._cockpitSubjectKey ||
      globalThis.document?.hidden
    )
      return;
    refine(heightM, readPoint);
    const wall = now();
    if (!active || approach || wall < motionCheck + 100) return;
    motionCheck = wall;
    const point = readPoint();
    const previous = travel;
    travel = point && { point, wall };
    if (!point || pending || !(heightM > 0 && heightM <= 2_700_000)) return;
    if (
      displayed &&
      sameActivityArea(
        { ...displayed.area, ...displayFocus },
        { ...point, radiusNm: displayed.area.radiusNm },
      )
    )
      return;
    if (displayed && !containsActivityArea(displayed.area, point, 0)) hide();

    const fast =
      previous &&
      wall - previous.wall < 500 &&
      greatCircleKm(point, previous.point) > (wall - previous.wall) * 0.01;
    const area = transitActivityArea(point, heightM, {
      feeds: parts.viewport.pollableFeeds(),
      preferCenter: fast,
    });
    if (!area) return;
    area.radiusNm = Math.max(area.radiusNm, 5);
    travel.area = area;
    if (
      cached &&
      cached.area.at === undefined &&
      wall - cached.received < LIVE_REFRESH_MS &&
      sameActivityArea(cached.area, area) &&
      containsActivityArea(cached.area, point, 0)
    ) {
      publish(cached, null, point);
      return;
    }
    if (
      !sameActivityArea(previous?.area, area) ||
      wall < lastRedirect + 1000 ||
      retryAt(area) > wall
    )
      return;
    lastRedirect = wall;
    requestArrival(area, readPoint);
  }

  function requestArrival(area, readPoint) {
    const current = ++revision;
    void read(area, undefined, true).then((answer) => {
      if (
        !answer ||
        current !== revision ||
        !state._enabled ||
        (!active && !(handoffUntil > now())) ||
        !automatic ||
        released ||
        globalThis.document?.hidden ||
        instant() !== undefined
      )
        return;
      const focus = readPoint();
      if (focus && containsActivityArea(answer.area, focus, 0))
        publish(answer, null, focus);
    });
  }

  function clear() {
    stopPlayback();
    revision++;
    active = false;
    motionCheck = -Infinity;
    travel = null;
    lastRedirect = -Infinity;
    recordedView = null;
    descent = null;
    cancel();
    hide();
  }

  // At street scale a moving camera can leave the small reuse tolerance
  // faster than the service can reply. After the first lateral displacement,
  // read a margin of three nautical miles and reuse it only while it fully
  // contains the desired circle. Changing scale or settling restores the
  // ordinary request. No speculative second viewport or future fixes.
  function followRecordedView(area, at) {
    const previous = recordedView;
    if (
      state._cameraDebounceTimer != null &&
      previous?.radiusNm === area.radiusNm
    ) {
      const outer = previous.area;
      if (
        containsActivityArea(outer, area, area.radiusNm) ||
        (outer.radiusNm === area.radiusNm && sameActivityArea(outer, area))
      )
        return { ...outer, at };
      recordedView = {
        radiusNm: area.radiusNm,
        area: {
          ...area,
          viewRadiusNm: area.radiusNm,
          radiusNm: Math.min(120, area.radiusNm + PAN_MARGIN_NM),
        },
      };
    } else recordedView = { radiusNm: area.radiusNm, area };
    return { ...recordedView.area, at };
  }

  function sync(center, heightM, feeds) {
    const at = instant();
    const recorded = at !== undefined;
    const wide =
      automatic &&
      !state._selectedKey &&
      !state._cockpitSubjectKey &&
      (state._volumeCap?.summaryOnly ||
        heightM >= (active ? ACTIVITY_EXIT_HEIGHT_M : ACTIVITY_ENTER_HEIGHT_M));
    const bounds = findCamera(state._viewer)?.viewRectangle();
    const retained =
      center && source.activityHistory?.()
        ? transitActivityArea(center, heightM, {
            feeds,
            recorded: true,
            previousRadiusNm: recordedView?.radiusNm,
            bounds,
          })
        : null;
    if (available !== Boolean(retained)) {
      available = Boolean(retained);
      clock?.coverageChanged?.();
    }
    const area = recorded
      ? at === null || !retained
        ? null
        : followRecordedView(retained, at)
      : wide && center
        ? transitActivityArea(center, heightM, { feeds, bounds })
        : null;
    if (!area) {
      const arriving =
        automatic &&
        !recorded &&
        !state._selectedKey &&
        !state._cockpitSubjectKey &&
        heightM > 0 &&
        heightM < ACTIVITY_ENTER_HEIGHT_M &&
        center;
      const incoming =
        arriving &&
        pending?.arrival &&
        containsActivityArea(pending.area, center, 0);
      const handingOff =
        arriving &&
        displayed &&
        displayed.area.at === undefined &&
        sameActivityArea(displayed.area, {
          ...center,
          radiusNm: displayed.area.radiusNm,
        });
      if (handingOff || incoming) {
        if (!handingOff && displayed) hide();
        // A failed or empty detail feed cannot keep an old summary alive.
        // Rechecks cannot extend the original observation's expiry.
        waitForDetail(handoffUntil ?? undefined);
        // A destination count can still beat a slow vehicle poll. Cancel
        // it on the first visible replacement or a further change of view.
        if (!incoming) {
          revision++;
          cancel();
        }
      } else {
        // A fast crossing can choose a nearby hub while the final focus
        // lands outside its circle. Try that actual focus once on arrival,
        // alongside the first detail poll and under its original deadline.
        const target = pending?.area ?? cached?.area;
        const missed =
          arriving &&
          active &&
          handoffUntil == null &&
          !released &&
          lastRedirect !== -Infinity &&
          !failed &&
          target &&
          !containsActivityArea(target, center, 0);
        clear();
        if (missed) {
          const local = transitActivityArea(center, Math.min(heightM, 30_000), {
            feeds,
          });
          if (local) {
            waitForDetail();
            requestArrival(local, () => parts.viewport.detailView().center);
          }
        }
      }
      active = recorded || wide;
      return recorded || wide;
    }
    active = true;
    // An adjacent coarser recording may bridge a zoom only when it
    // contains the entire new view. On a pullback, keep the smaller
    // recording only if the new circle contains it and the camera still
    // points inside it. Preserve the original cells and observation time.
    const overlaps = (old) => {
      if (!recorded || old.at == null || !containsActivityArea(old, center, 0))
        return false;
      // A padded 2 NM pan and an unpadded 5 NM view both read 5 NM.
      // Compare the actual zoom steps and use the full measured circle
      // for the containment check.
      const previous = old.viewRadiusNm ?? old.radiusNm;
      const radius = retained.radiusNm;
      if (previous === radius) return true;
      return previous < radius
        ? narrowsActivityRadius(radius, previous) &&
            containsActivityArea(retained, old, old.radiusNm)
        : narrowsActivityRadius(previous, radius) &&
            containsActivityArea(old, retained, radius);
    };
    if (recorded && clock?.isPlaying?.()) {
      if (fastForward()) {
        stopPlayback();
        cancel();
        hide();
        return true;
      }
      // The local request can still fit after the camera leaves the
      // coarser recording that bridged the zoom. Recheck both the visible
      // sample and the remaining queue, even if the read can finish.
      const covered = (old) =>
        old.at != null &&
        (sameActivityArea({ ...old, at }, area) || overlaps(old));
      if (
        displayed &&
        (displayed.atMs > clock.now() || !covered(displayed.area))
      )
        hide();
      if (!playback?.follow(area, covered, retained.radiusNm)) {
        const starting = !playback;
        const overlap = playback?.overlap(overlaps);
        stopPlayback();
        revision++;
        cancel();
        // A 413 is local to a circle and its track window, not the whole
        // session. A distant seek or a change of area gets a fresh budget.
        const dense = reducedBatch?.area;
        if (
          dense &&
          (dense.radiusNm !== area.radiusNm ||
            Math.abs(area.at - dense.at) >= NEW_TRACK_WINDOW_S ||
            !sameActivityArea({ ...dense, at }, area))
        )
          reducedBatch = null;
        playback = createActivityPlayback({
          area,
          clock,
          instant,
          read,
          cancel,
          publish,
          hide,
          frameLimit,
          canBuffer,
          fromPause: starting && displayed?.area.at != null,
          // A pan can pad the request. Only a finer grid or an actual
          // pullback needs a replacement at the current step.
          refining:
            displayed?.area.radiusNm >= area.radiusNm * 2 ||
            displayed?.area.radiusNm < retained.radiusNm,
          overlap,
          initialLatency: lastLatency,
          current: () => displayed,
          lastRead: () => lastRead,
          retryAt,
        });
      }
      playback.advance();
      return true;
    }
    stopPlayback();
    const current = ++revision;
    if (displayed && !sameActivityArea(displayed.area, area)) {
      // A steep approach can stop above City with a small but still
      // accurate circle. Preserve that subset only over the same ground
      // while the larger view loads, subject to the original expiry.
      const subset =
        !recorded &&
        displayed.area.at === undefined &&
        displayed.area.radiusNm < area.radiusNm &&
        sameActivityArea(displayed.area, {
          ...center,
          radiusNm: displayed.area.radiusNm,
        });
      // A pause requests the exact second. Keep the last eligible step
      // over the same ground until that replacement arrives. A real
      // seek, including one backwards inside this step, clears first.
      const paused =
        recorded &&
        overlaps(displayed.area) &&
        displayed.atMs <= clock.now() &&
        clock.now() - displayed.atMs <= PLAY_STEP_S * 1000;
      if (!subset && !paused) hide();
    }
    if (
      cached &&
      sameActivityArea(cached.area, area) &&
      (recorded || now() - cached.received < EXPIRE_MS)
    )
      publish(cached, null, center);
    void read(area).then((answer) => {
      if (current !== revision || !state._enabled || !active) return;
      if (answer) publish(answer, null, center);
      else {
        hide();
        state._panel?.invalidate();
      }
    });
    return true;
  }

  function tick() {
    timeTimer = null;
    if (state._enabled) parts.viewport.runProximityCheck();
  }

  function onTime(event) {
    const next = instant();
    const jump = event?.jumps !== undefined && lastJump !== event.jumps;
    lastJump = event?.jumps;
    const previous = cursor;
    const wasPlaying = playing;
    playing = !!clock.isPlaying?.();
    cursor = next;
    const previousRate = playRate;
    playRate = clock.getRate?.();
    if (
      next === previous &&
      !jump &&
      wasPlaying === playing &&
      (!playing || playRate === previousRate)
    ) {
      // A wait can release at the boundary with the next page still
      // missing. The cursor then moves inside the same 15-second step.
      if (
        playing &&
        displayed?.area.at < next &&
        clock.now() - displayed.atMs > PLAY_STEP_S * 1000
      )
        hide();
      return;
    }
    if (!jump && wasPlaying && !playing && next != null && previous != null) {
      // A speed change can pause and resume in the same task. Let it
      // retain the queued window. Only a lasting pause needs an exact
      // read, still paced against all prior reads.
      const current = revision;
      queueMicrotask(() => {
        if (
          state._enabled &&
          !playing &&
          current === revision &&
          timeTimer == null
        )
          tick();
      });
      return;
    }
    if (
      !jump &&
      playing &&
      next != null &&
      previous != null &&
      (next >= previous || !wasPlaying)
    ) {
      if (timeTimer == null) {
        if (fastForward()) {
          if (wasPlaying && playRate === previousRate) return;
          stopPlayback();
        }
        // A window predicted for fast playback can be minutes ahead at
        // the new speed. Start from the cursor on the same read budget.
        if (playRate < previousRate && playback) {
          if (playback.skipsInterval(next)) stopPlayback();
          else playback.slowDown();
        }
        if (playback) playback.advance();
        else tick();
      }
      return;
    }
    clearTimeout(timeTimer);
    timeTimer = null;
    clear();
    cached = null;
    if (next == null || previous == null) {
      if (!failed?.limited) failed = null;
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
    lastRead = -Infinity;
    reducedBatch = null;
    lastLatency = undefined;
    clearTimeout(retryTimer);
    recovering = false;
    clear();
    cached = null;
    if (!failed?.limited || failed.until <= now() || state._destroyed)
      failed = null;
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
      playing = !!clock.isPlaying?.();
      playRate = clock.getRate?.();
      unsubscribe = clock.subscribe(onTime);
    },
    disable,
    suspend() {
      if (playback) {
        stopPlayback();
        cancel();
      }
    },
    mode,
    setTier(value) {
      if (value === tier) return;
      tier = value;
      restyle();
    },
    sync,
    refine,
    cameraMoved(heightM, readPoint) {
      if (!clock || clock.isLive()) return followLive(heightM, readPoint);
      if (!active) return;
      // Reconcile recorded coverage while the camera is moving. A new
      // area cancels the old queue and releases its time gate. The regular
      // settled check still gets the last position of every gesture.
      const wall = now();
      if (wall < motionCheck + READ_INTERVAL_MS || timeTimer != null) return;
      motionCheck = wall;
      parts.viewport.runProximityCheck();
    },
    restyle,
    get automatic() {
      return automatic && !released;
    },
    get automaticPresentation() {
      return automatic;
    },
    get active() {
      return active;
    },
    handingOff,
    get released() {
      return released;
    },
    managed(value, promote) {
      // The controller also clears caps when it stops or the renderer is
      // replaced. Keep this presentation until disable or explicit promotion.
      released = !!(automatic && state._enabled && !value && !promote);
      if (released || automatic === value) return;
      automatic = value;
      if (state._enabled && (value || promote)) {
        parts.rendering.restyleProjectedVehicles();
        parts.viewport.runProximityCheck();
      }
    },
    prepare({
      point,
      heightM,
      feeds,
      bounds,
      signal,
      rapid,
      replacement,
      onArea,
    }) {
      if (
        state._destroyed ||
        state._enabled ||
        signal?.aborted ||
        instant() !== undefined ||
        (!replacement && heightM < ACTIVITY_ENTER_HEIGHT_M)
      )
        return;
      if (replacement) {
        const local = transitActivityArea(point, Math.min(30_000, heightM), {
          feeds,
        });
        if (local) return read(local, signal);
        return;
      }
      // A steep approach only needs the near city when the centre itself
      // is covered. Keep the broad answer for off-centre coverage.
      const area =
        (rapid && transitActivityArea(point, 30_000, { feeds })) ||
        transitActivityArea(point, heightM, { feeds, bounds });
      if (area) {
        onArea?.(area);
        return read(area, signal);
      }
    },
    presenting() {
      return Boolean(approach);
    },
    // Never initialize the fleet, clock, timers for polling, or models
    // just to draw one already authorized and attributed area.
    present(answer, { viewer, signal, tier, point }) {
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
      publish(answer, { viewer, signal, tier }, point);
      return Boolean(approach);
    },
    async update({ signal } = {}) {
      if (active) parts.viewport.runProximityCheck();
      // An attributed local answer is already a usable first load. A
      // background expansion must not keep admission cancellable until
      // the next gesture, which would destroy the adopted summary.
      if (
        displayed?.cells.length &&
        displayed.area.at === undefined &&
        pending &&
        pending.area.radiusNm > displayed.area.radiusNm
      )
        return;
      await pending?.promise;
      // If a response included a new feed, let the existing metadata read
      // finish before the manager decides whether the first load succeeded.
      if (active && failed && !displayed && cached && state._catalogRequest)
        await parts.viewport.prepareCoverage({ signal });
    },
    detailReady() {
      if (active || handoffUntil == null) return;
      for (const entry of state._visible) {
        if (entry.marker?.show || entry.modelOwnsVisual === true) {
          if (pending?.arrival) {
            revision++;
            cancel();
          }
          hide();
          break;
        }
      }
    },
    counts() {
      if (!active && !handingOff()) return null;
      const counts = new Map();
      for (const row of displayed?.cells || []) {
        const key = transitCategoryOfMode(row[2]);
        counts.set(key, (counts.get(key) || 0) + row[3]);
      }
      return counts;
    },
    stats() {
      if (!active && !handingOff()) return null;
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
          : available && fastForward() && instant() != null
            ? t('Pause replay') +
              ' · ' +
              t('Play speed') +
              ' ≤ ' +
              MAX_ACTIVITY_RATE +
              '×'
            : pending
              ? ''
              : t('Unavailable'),
        stale: !displayed && !!failed,
        error: !displayed && !pending && failed ? t('Unavailable') : null,
        ...(!displayed &&
          failed && {
            retryInSec: Math.max(0, Math.ceil((failed.until - now()) / 1000)),
            activityRetry: {
              limited: !!failed.limited,
              mode: failed.limited
                ? null
                : failed.area.at === undefined
                  ? 'live'
                  : 'replay',
              waitMs: Math.max(0, failed.until - now()),
            },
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
