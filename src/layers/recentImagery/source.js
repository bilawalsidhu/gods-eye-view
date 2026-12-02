import { searchHls } from './catalog.js';
import {
  CATALOG_DAYS,
  coverageFor,
  creditFor,
  gibsTemplate,
  groupGranulesByDay,
  mergeCandidates,
  nonCrossingBoxes,
  PRODUCTS,
  tenMetreAllowed,
  utcDay,
  validateBox,
  wvsSnapshotUrl,
} from './model.js';
import { createCogClient } from './cogClient.js';
import { presenceByHalf } from './cogTiles.js';
import { searchStac } from './stac.js';

const DAY_MS = 86_400_000;

/**
 * Deadline for one half's response headers, so a day whose other half
 * answered is not held at "checking".
 */
const DEFAULT_HALF_DEADLINE_MS = 15_000;

/** Deadline of the Sentinel-2 search, so HLS and VIIRS never wait on it. */
const DEFAULT_S2_DEADLINE_MS = 10_000;
const S2_TIMED_OUT = 'Sentinel-2 search timed out';

const s2Failure = (message) => ({
  granules: [],
  truncated: false,
  error: message,
});

/**
 * The Sentinel-2 search raced against its deadline. A failure or a timeout
 * resolves as an error entry; only the caller's cancellation rejects. The
 * deadline cancels the request and settles even over a transport that
 * ignores AbortSignal.
 */
function searchS2(
  query,
  { signal, deadlineMs, setTimeoutImpl, clearTimeoutImpl },
) {
  const controller = new AbortController();
  return new Promise((resolve, reject) => {
    let timer = null;
    const done = () => {
      if (timer !== null) clearTimeoutImpl(timer);
      timer = null;
      signal?.removeEventListener('abort', onAbort);
    };
    function onAbort() {
      controller.abort(signal.reason);
      done();
      reject(signal.reason);
    }
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    if (deadlineMs > 0)
      timer = setTimeoutImpl(() => {
        timer = null;
        controller.abort(new DOMException(S2_TIMED_OUT, 'TimeoutError'));
        done();
        resolve(s2Failure(S2_TIMED_OUT));
      }, deadlineMs);
    searchStac({ ...query, signal: controller.signal }).then(
      (value) => {
        done();
        resolve(value);
      },
      (error) => {
        done();
        if (signal?.aborted) reject(error);
        else
          resolve(
            s2Failure(
              controller.signal.aborted
                ? S2_TIMED_OUT
                : String(error?.message || error),
            ),
          );
      },
    );
  });
}

/**
 * Worldview Snapshots rejects a BBOX with west > east, so a dateline box is
 * probed as its two non-crossing halves, wider first. A plain box is its
 * one normalized half. A day has data when either half does.
 */
function requestBoxes(box) {
  return nonCrossingBoxes(box).sort(
    (a, b) => b.east - b.west - (a.east - a.west),
  );
}

/** A response's Data-Present answer in lower case, or '' when it failed or has none. */
export const dataPresent = (response) =>
  response?.ok
    ? String(response.headers?.get?.('Data-Present') ?? '').toLowerCase()
    : '';

/**
 * One half's snapshot fetch, raced against its own deadline so a half that
 * never answers, even over a transport that ignores AbortSignal, still
 * settles. Its deadline cancels only this half. The caller can cancel it
 * at any time, including while its body is being read.
 */
function probeHalf(
  url,
  { fetchImpl, signal, deadlineMs, setTimeoutImpl, clearTimeoutImpl },
) {
  const controller = new AbortController();
  return new Promise((resolve, reject) => {
    let timer = null;
    const finishTimeout = () => {
      if (timer !== null) clearTimeoutImpl(timer);
      timer = null;
    };
    const stop = (reason) => {
      controller.abort(reason);
      finishTimeout();
      // Settle even if the transport ignores abort.
      reject(reason);
    };
    if (signal?.aborted) {
      stop(signal.reason);
      return;
    }
    signal?.addEventListener('abort', () => stop(signal.reason), {
      once: true,
    });
    if (deadlineMs > 0)
      timer = setTimeoutImpl(
        () =>
          stop(new DOMException('Thumbnail half timed out', 'TimeoutError')),
        deadlineMs,
      );
    let promise;
    try {
      promise = Promise.resolve(fetchImpl(url, { signal: controller.signal }));
    } catch (error) {
      finishTimeout();
      reject(error);
      return;
    }
    promise.then(
      (value) => {
        finishTimeout();
        resolve(value);
      },
      (error) => {
        finishTimeout();
        reject(error);
      },
    );
  });
}

/**
 * Non-enumerable per-half evidence for the box's non-crossing halves:
 * presentBoxes lists the halves Worldview confirmed present, emptyBoxes
 * the halves it confirmed empty. What drapes is decided by drapedParts in rendering.js.
 */
function withHalves(response, { presentBoxes, emptyBoxes }) {
  Object.defineProperties(response, {
    presentBoxes: { value: presentBoxes, configurable: true },
    emptyBoxes: { value: emptyBoxes, configurable: true },
  });
  return response;
}

/**
 * NASA-compatible imagery acquisition; transport and URL builders are replaceable.
 * Thumbnail responses must expose Data-Present: true for image admission, or
 * false for confirmed empty coverage, including injected getThumbnail sources.
 * getThumbnail also sets presentBoxes and emptyBoxes (see withHalves),
 * also on the error it throws when another half was confirmed empty.
 * Without per-half evidence the renderer drapes every side of an HLS
 * dateline box and no side of a VIIRS one.
 */
export function createRecentImagerySource({
  fetchImpl = (...args) => globalThis.fetch(...args),
  thumbnailUrl = wvsSnapshotUrl,
  halfDeadlineMs = DEFAULT_HALF_DEADLINE_MS,
  s2DeadlineMs = DEFAULT_S2_DEADLINE_MS,
  setTimeoutImpl = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeoutImpl = (id) => globalThis.clearTimeout(id),
  cog = createCogClient(),
} = {}) {
  return {
    credit: 'NASA GIBS',
    creditFor,
    /** The COG worker client the renderer drapes Sentinel-2 through. */
    cog,
    searchHls: (query) => searchHls({ ...query, fetchImpl }),
    /**
     * HLS and VIIRS candidates plus, when `s2` is on, Sentinel-2 10 m ones
     * for boxes within the 10 m limit. A failed or timed-out Sentinel-2
     * search is an error entry, not a throw.
     */
    async search({
      box,
      days = CATALOG_DAYS,
      now = new Date(),
      signal,
      s2: wantS2 = true,
    } = {}) {
      const allowed = tenMetreAllowed(box);
      const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
      const validated = validateBox(box);
      const none = { granules: [], truncated: false, error: null };
      // searchHls reports a bad box or clock itself.
      const s2 =
        wantS2 && allowed && validated.ok && Number.isFinite(nowMs)
          ? searchS2(
              {
                product: 'S2',
                box: validated.box,
                startIso: `${utcDay(new Date(nowMs - (days - 1) * DAY_MS))}T00:00:00Z`,
                endIso: new Date(nowMs).toISOString(),
                fetchImpl,
              },
              {
                signal,
                deadlineMs: s2DeadlineMs,
                setTimeoutImpl,
                clearTimeoutImpl,
              },
            )
          : Promise.resolve(none);
      const [found, stac] = await Promise.all([
        searchHls({ box, days, now, signal, fetchImpl }),
        s2,
      ]);
      let s2Days = groupGranulesByDay(stac.granules);
      // A search cut at its item cap may have cut its oldest day short, so
      // that day goes; the newer days are whole. The cut is Sentinel-2's own
      // and does not mark the catalog truncated.
      if (stac.truncated && s2Days.length > 1) {
        const oldest = s2Days.reduce((a, b) => (b.day < a.day ? b : a));
        s2Days = s2Days.filter((candidate) => candidate !== oldest);
      }
      const candidates = s2Days.map((candidate) => ({
        ...candidate,
        coverage: coverageFor(candidate, validated.box),
      }));
      return {
        candidates: mergeCandidates([found.candidates, candidates]),
        truncated: found.truncated,
        errors: stac.error
          ? [...found.errors, { product: 'S2', message: stac.error }]
          : found.errors,
        tenMetre: allowed ? 'ok' : 'too-large',
      };
    },
    async getThumbnail(candidate, box, { size = 256, signal } = {}) {
      signal?.throwIfAborted();
      const halves = requestBoxes(box);
      if (PRODUCTS[candidate?.product]?.cog) {
        // Sentinel-2: the scenes' own previews, drawn by the COG worker. The
        // footprints say which halves of the box have data.
        const evidence = presenceByHalf(candidate.granules ?? [], halves);
        if (!evidence.presentBoxes.length)
          return withHalves(
            new Response(null, { headers: { 'Data-Present': 'false' } }),
            evidence,
          );
        const { bytes } = await cog.thumbnail(
          { box, scenes: candidate.granules, size, kind: 'preview' },
          signal,
        );
        return withHalves(
          new Response(
            bytes ? new Blob([bytes], { type: 'image/png' }) : null,
            { headers: { 'Data-Present': bytes ? 'true' : 'false' } },
          ),
          evidence,
        );
      }
      const deadlineMs = halves.length > 1 ? halfDeadlineMs : 0;
      const results = await Promise.allSettled(
        halves.map((half) =>
          probeHalf(
            thumbnailUrl({
              product: candidate.product,
              day: candidate.day,
              box: half,
              width: size,
              height: size,
            }),
            {
              fetchImpl,
              signal,
              deadlineMs,
              setTimeoutImpl,
              clearTimeoutImpl,
            },
          ),
        ),
      );
      signal?.throwIfAborted();
      // Per half, its Data-Present answer or null when it did not answer.
      const answers = results.map((result) =>
        result.status === 'fulfilled' ? dataPresent(result.value) : null,
      );
      const halvesWhere = (value) =>
        halves.filter((_, i) => answers[i] === value);
      // A missing answer is an error unless another half proved data. The
      // error keeps a half confirmed empty (see withHalves).
      const failure = results.find((result) => result.status === 'rejected');
      if (failure && !answers.includes('true')) {
        const emptyBoxes = halvesWhere('false');
        if (Object.isExtensible(failure.reason))
          withHalves(
            failure.reason,
            emptyBoxes.length
              ? { presentBoxes: [], emptyBoxes }
              : { presentBoxes: null, emptyBoxes: null },
          );
        throw failure.reason;
      }
      // Show the first half with data (the wider wins a tie), else the first
      // not confirmed empty, so an unreadable answer is never called empty.
      // Every half answered here unless one proved data.
      let shown = answers.indexOf('true');
      if (shown < 0) shown = answers.findIndex((answer) => answer !== 'false');
      if (shown < 0) shown = 0;
      return withHalves(results[shown].value, {
        presentBoxes: halvesWhere('true'),
        emptyBoxes: halvesWhere('false'),
      });
    },
    getTileTemplate: (product, day) => gibsTemplate(product, day),
  };
}
