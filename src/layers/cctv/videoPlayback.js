/**
 * A v4 UUID for the client lease. `crypto.randomUUID` only exists in secure
 * contexts, so a page opened over plain HTTP from another machine (the
 * HOST=0.0.0.0 LAN opt-in) has none; `getRandomValues` exists in every context
 * and yields the same shape the server's lease check accepts.
 */
export function createLeaseId(cryptoImpl = globalThis.crypto) {
  if (typeof cryptoImpl.randomUUID === 'function') {
    return cryptoImpl.randomUUID();
  }
  const bytes = cryptoImpl.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0'));
  return [
    hex.slice(0, 4),
    hex.slice(4, 6),
    hex.slice(6, 8),
    hex.slice(8, 10),
    hex.slice(10),
  ]
    .map((group) => group.join(''))
    .join('-');
}

/** A stream fails to stills after this many failed recoveries in a row. */
const MAX_FAILURES_IN_A_ROW = 3;
/** The wait before a recovery. */
const RECOVERY_DELAY_MS = 2000;
/** How often a source with nothing recorded after a time is asked again. */
const GAP_RETRY_MS = 60_000;
/** How long a stream may take to play before it fails to stills. */
const STARTUP_TIMEOUT_MS = 30_000;

/** Edit a URL's query, keeping a relative URL relative. */
function editQuery(url, edit) {
  const hashAt = url.indexOf('#');
  const hash = hashAt < 0 ? '' : url.slice(hashAt);
  const rest = hashAt < 0 ? url : url.slice(0, hashAt);
  const queryAt = rest.indexOf('?');
  const path = queryAt < 0 ? rest : rest.slice(0, queryAt);
  const params = new URLSearchParams(
    queryAt < 0 ? '' : rest.slice(queryAt + 1),
  );
  edit(params);
  const query = params.toString();
  return `${path}${query ? `?${query}` : ''}${hash}`;
}

/**
 * What a media URL names, for telling a new source from the same one asked
 * again: the URL without the `ts`, `lease` and `grant` parameters Core adds itself.
 * @param {?string} url
 * @returns {?string}
 */
export function mediaUrlKey(url) {
  if (typeof url !== 'string' || !url) return null;
  return editQuery(url, (params) => {
    params.delete('ts');
    params.delete('lease');
    params.delete('grant');
  });
}

/**
 * A recorded source's start time: its `at` parameter, Unix milliseconds.
 * @param {string} url
 * @returns {?number} null for a live source.
 */
export function startTimeOf(url) {
  let at = null;
  editQuery(url, (params) => {
    const value = params.get('at');
    if (value !== null && /^\d+$/.test(value)) at = Number(value);
  });
  return Number.isSafeInteger(at) ? at : null;
}

/**
 * The source URL that starts at `at` (Unix milliseconds).
 * @param {string} url
 * @param {number} at
 * @returns {string}
 */
export function withStartTime(url, at) {
  return editQuery(url, (params) => params.set('at', String(Math.round(at))));
}

/**
 * The segments of a media playlist's text: each one's capture time (from
 * `EXT-X-PROGRAM-DATE-TIME`, carried forward over segments without one) and
 * duration, in milliseconds.
 * @param {string} text
 * @returns {{t: ?number, d: number}[]}
 */
export function playlistSegments(text) {
  const segments = [];
  let time = null;
  let duration = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) {
      const parsed = Date.parse(line.slice(25));
      time = Number.isFinite(parsed) ? parsed : null;
    } else if (line.startsWith('#EXTINF:')) {
      const seconds = Number.parseFloat(line.slice(8));
      duration = Number.isFinite(seconds) ? Math.round(seconds * 1000) : 0;
    } else if (!line.startsWith('#') && duration !== null) {
      segments.push({ t: time, d: duration });
      if (time !== null) time += duration;
      duration = null;
    }
  }
  return segments;
}

/**
 * Where in a playlist a capture time falls, in seconds from its start: the
 * durations of the segments before the one whose span holds `at`, plus the
 * difference. A time before the first segment (or in a gap between two)
 * starts at the next segment.
 * @param {string} text - The playlist's text.
 * @param {number} at - Unix milliseconds.
 * @returns {number}
 */
export function startPositionIn(text, at) {
  let position = 0;
  let last = 0;
  for (const { t, d } of playlistSegments(text)) {
    if (t !== null && at < t + d)
      return (position + Math.max(0, at - t)) / 1000;
    last = position;
    position += d;
  }
  return last / 1000;
}

/** How long a live window's playlist is read for before starting as hls.js would. */
export const LIVE_READ_TIMEOUT_MS = 8000;

/** How many typical segment lengths behind its newest a live window starts. */
export const LIVE_START_SEGMENTS = 3;

/**
 * Where a live window starts playing, in seconds from its start: three typical
 * segment lengths (the median of its durations) before its end, or its start.
 * hls.js's own start is three target durations back, and a source that
 * declares a target far longer than the segments it sends (or sends a few
 * much longer ones) would play minutes behind.
 * @param {string} text - The live playlist's text.
 * @returns {number}
 */
export function liveStartIn(text) {
  const durations = playlistSegments(text)
    .map(({ d }) => d)
    .filter((d) => d > 0);
  if (!durations.length) return 0;
  const sorted = [...durations].sort((a, b) => a - b);
  const typical = sorted[Math.floor(sorted.length / 2)];
  const total = durations.reduce((sum, d) => sum + d, 0);
  return Math.max(0, total - LIVE_START_SEGMENTS * typical) / 1000;
}

/**
 * The time to try again from a `404` that says when video starts:
 * `{next: <Unix ms>}`, or `{next: null}` when nothing later is known.
 * @param {unknown} body - The parsed JSON body.
 * @returns {?{next: ?number}} null when it says neither.
 */
export function nextVideoTime(body) {
  if (!body || typeof body !== 'object' || !('next' in body)) return null;
  const { next } = body;
  if (next === null) return { next: null };
  return Number.isFinite(next) ? { next } : null;
}

/**
 * The capture time where a playlist ends: its last segment's program date
 * time plus its duration.
 * @param {{fragments?: {programDateTime: ?number, duration: number}[]}} details
 * @returns {?number}
 */
export function playlistEndTime(details) {
  const last = details?.fragments?.at(-1);
  if (!Number.isFinite(last?.programDateTime)) return null;
  return last.programDateTime + Math.round(last.duration * 1000);
}

/**
 * The capture time to go on from when an init segment is gone: the first
 * segment after those using it that plays with another one; else the
 * playlist's end.
 * @param {{fragments?: object[]}} details
 * @param {string} initUrl
 * @returns {?number}
 */
export function timeAfterInit(details, initUrl) {
  const fragments = details?.fragments || [];
  const first = fragments.findIndex((f) => f.initSegment?.url === initUrl);
  if (first >= 0) {
    for (const fragment of fragments.slice(first + 1)) {
      if (fragment.initSegment?.url === initUrl) continue;
      if (Number.isFinite(fragment.programDateTime))
        return fragment.programDateTime;
    }
  }
  return playlistEndTime(details);
}

/** A timer that stops while paused and goes on from where it stopped. */
function pausableTimer(run, delayMs) {
  let left = delayMs;
  let startedAt = 0;
  let id = null;
  const timer = {
    resume() {
      if (id !== null) return;
      startedAt = Date.now();
      id = setTimeout(() => {
        id = null;
        run();
      }, left);
    },
    pause() {
      if (id === null) return;
      clearTimeout(id);
      id = null;
      left = Math.max(0, left - (Date.now() - startedAt));
    },
    cancel() {
      clearTimeout(id);
      id = null;
    },
    /** Time run so far. */
    elapsed() {
      return delayMs - left + (id === null ? 0 : Date.now() - startedAt);
    },
  };
  return timer;
}

/**
 * One decoder per active camera; both surfaces consume this video element.
 *
 * A live HLS source plays from its live edge. A recorded one may carry a
 * start time, `at=<Unix ms>`: its variant playlist is read first and playback
 * starts at the segment whose span holds that time. A finite playlist
 * continues into the next one where it ends, a segment or playlist that fails
 * is loaded again where the playhead was, and a variant that answers `404`
 * with `{"next": <Unix ms>|null}` shows stills (`onStills`) until the clock
 * reaches the time video starts (`onVideo` when it plays again). A reload
 * over a shown frame calls `onHold` first: the element blanks while the new
 * source loads, so a surface keeps that frame until `onVideo`. While paused
 * (`pause()`) nothing loads; a recovery or start held back runs on `resume()`.
 *
 * @returns {{dispose: () => void, pause: () => void, resume: () => void,
 *   ready: Promise<void>}}
 */
export function attachCctvVideo(
  video,
  url,
  feedType,
  {
    loadHls = () => import('hls.js'),
    onFailure = () => {},
    onStills = () => {},
    onVideo = () => {},
    onHold = () => {},
    paused: startPaused = false,
    fetchImpl = globalThis.fetch,
    cryptoImpl = globalThis.crypto,
    // Resolves a fresh media URL (re-reading the catalog's grant). Used once
    // when the playlist answers 403, e.g. after a server restart.
    refreshUrl = null,
  } = {},
) {
  // Preserve replay for existing finite video feeds; live HLS must not loop.
  video.loop = feedType !== 'hls';
  let disposed = false;
  let paused = startPaused;
  let hls = null;
  let Hls = null;
  const leaseId = feedType === 'hls' ? createLeaseId(cryptoImpl) : null;
  const leased = (sourceUrl) =>
    feedType === 'hls'
      ? editQuery(sourceUrl, (params) => params.set('lease', leaseId))
      : sourceUrl;
  let mediaUrl = leased(url);
  let grantRefreshed = false;
  // The start time the current playlist was asked for; null while live.
  let at = startTimeOf(url);
  let timer = null;
  let startup = null;
  let governor = null;
  let failures = 0;
  // The loaded playlist, as hls.js last read it.
  let details = null;
  // A variant's text read here, handed to hls.js on its first load of it.
  let prefetched = null;
  // While a gap shows stills: the wait for video.
  let gap = null;
  let stills = false;
  // The capture time a pause froze on.
  let frozenAt = null;
  // Each load of the source; an answer for an earlier one is ignored.
  let generation = 0;
  // Whether a frame has shown: until then a paused stream still loads its
  // first frame.
  let shown = false;
  // The recovery a pending timer will run, and what a pause held back.
  let pendingRecovery = null;
  let deferred = null;
  // True from a reload over a shown frame until the new source plays.
  let held = false;
  // True while resume runs what a pause held back.
  let resuming = false;

  const release = () => {
    if (feedType === 'hls') {
      void fetchImpl?.(mediaUrl, { method: 'DELETE', keepalive: true }).catch(
        () => {},
      );
    }
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(timer);
    clearTimeout(startup);
    clearInterval(governor);
    gap?.cancel();
    gap = null;
    hls?.destroy();
    hls = null;
    video.removeEventListener('canplay', play);
    video.removeEventListener('playing', started);
    video.removeEventListener('error', fail);
    video.removeEventListener('ended', ended);
    video.pause();
    video.removeAttribute('src');
    video.load();
    release();
  };
  const fail = () => {
    if (disposed) return;
    // Through the handle, so whoever wrapped its dispose hears this one too.
    handle.dispose();
    onFailure();
  };
  const play = () => {
    if (disposed) return;
    clearTimeout(startup);
    shown = true;
    if (stills || held) {
      stills = false;
      held = false;
      onVideo();
    }
    if (!paused) {
      video.play().catch(() => {});
      return;
    }
    // Attached while paused: its first frame shows, and it loads no further.
    if (hls) {
      frozenAt = playheadTime();
      hls.stopLoad();
    }
  };
  // Playing again after a resume: an element that already could play may not
  // say canplay again.
  const started = () => clearTimeout(startup);
  const armStartup = () => {
    clearTimeout(startup);
    startup = setTimeout(fail, STARTUP_TIMEOUT_MS);
  };
  /** Whether the loaded playlist is finite or an event playlist (it keeps every segment). */
  const keepsSegments = () =>
    !!details && (!details.live || details.type === 'EVENT');
  /** The playhead's capture time, else the start asked for. */
  const playheadTime = () => {
    const date = hls?.playingDate;
    const time = date instanceof Date ? date.getTime() : null;
    return Number.isFinite(time) ? time : at;
  };

  /**
   * Run `load` now, or on resume while a pause holds the stream (a stream
   * that has not shown a frame yet still loads its first one).
   */
  const whenPlaying = (load) => {
    if (paused && shown) deferred = load;
    else load();
  };
  /** Load the source again from `nextAt` (null: live, as given). */
  const reload = (nextAt) => {
    if (disposed || !hls) return;
    clearTimeout(timer);
    pendingRecovery = null;
    gap?.cancel();
    gap = null;
    // A new source replaces the media source and blanks the element: the
    // frame shown stays meanwhile (onHold), until the new one plays.
    if (!stills && !held && video.readyState >= 2) {
      held = true;
      onHold();
    }
    // The lease goes on with the stream; dispose returns it.
    at = nextAt;
    mediaUrl = leased(nextAt === null ? url : withStartTime(url, nextAt));
    details = null;
    prefetched = null;
    generation += 1;
    armStartup();
    hls.stopLoad();
    hls.loadSource(mediaUrl);
  };
  /** Run `run` after the recovery wait; a pause holds it until resume. */
  const afterWait = (run) => {
    clearTimeout(timer);
    pendingRecovery = run;
    timer = setTimeout(() => {
      pendingRecovery = null;
      whenPlaying(run);
    }, RECOVERY_DELAY_MS);
  };
  /** A failed load: go on where the playhead was, or fail after three in a row. */
  const recover = (nextAt) => {
    if (++failures >= MAX_FAILURES_IN_A_ROW) {
      fail();
      return;
    }
    // A live reload held back by a pause goes on from the paused frame's
    // capture time, as a resume does; an explicit target stays.
    afterWait(() => reload(nextAt === null && resuming ? frozenAt : nextAt));
  };
  /** Nothing recorded from `askedAt`: stills until the clock reaches `next`. */
  const waitForVideo = (askedAt, next) => {
    clearTimeout(startup);
    if (!stills) {
      stills = true;
      onStills();
    }
    const wait =
      next === null ? GAP_RETRY_MS : Math.max(0, next - (askedAt ?? next));
    gap = pausableTimer(
      () => reload(next === null ? (askedAt ?? 0) + wait : next),
      wait,
    );
    if (!paused) gap.resume();
  };
  /** A finite playlist played to its end: the next one from there. */
  const ended = () => {
    if (disposed || paused || !details || details.live) return;
    const end = playlistEndTime(details);
    if (end !== null) reload(end);
  };

  /** Read the variant of a recorded source, then start where `at` falls. */
  const startRecorded = async () => {
    const asked = generation;
    const startAt = at;
    const variantUrl = hls.levels?.[0]?.uri;
    if (!variantUrl) {
      recover(startAt);
      return;
    }
    let response;
    try {
      response = await fetchImpl(variantUrl, { cache: 'no-store' });
    } catch {
      response = null;
    }
    if (disposed || asked !== generation) return;
    if (!response?.ok) {
      if (response?.status === 404) {
        let body = null;
        try {
          body = await response.json();
        } catch {
          body = null;
        }
        if (disposed || asked !== generation) return;
        const found = nextVideoTime(body);
        if (found) {
          waitForVideo(startAt, found.next);
          return;
        }
      }
      recover(startAt);
      return;
    }
    let text;
    try {
      text = await response.text();
    } catch {
      // The body broke off after its headers: try again from the same time.
      if (!disposed && asked === generation) recover(startAt);
      return;
    }
    if (disposed || asked !== generation) return;
    const position = startPositionIn(text, startAt);
    prefetched = {
      url: variantUrl,
      responseUrl: response.url || variantUrl,
      text,
    };
    whenPlaying(() => hls.startLoad(position));
  };

  /**
   * Read the variant of a live source, then start three typical segments
   * before its end (`liveStartIn`); hls.js's own start when it cannot be read.
   */
  const startLive = async () => {
    // Held by a pause: read the window when playing goes on, not now (a
    // window read before a long pause would start from segments long gone).
    if (paused && shown) {
      deferred = () => void startLive();
      return;
    }
    const asked = generation;
    const variantUrl = hls.levels?.[0]?.uri;
    let read = null;
    if (variantUrl) {
      try {
        const response = await fetchImpl(variantUrl, {
          cache: 'no-store',
          // A read that hangs starts as hls.js would, not after the startup timeout.
          signal: globalThis.AbortSignal?.timeout?.(LIVE_READ_TIMEOUT_MS),
        });
        if (response?.ok)
          read = {
            responseUrl: response.url || variantUrl,
            text: await response.text(),
          };
      } catch {
        read = null;
      }
    }
    if (disposed || asked !== generation) return;
    if (paused && shown) {
      deferred = () => void startLive();
      return;
    }
    if (!read) {
      hls.startLoad();
      return;
    }
    prefetched = { url: variantUrl, ...read };
    hls.startLoad(liveStartIn(read.text));
  };

  /** hls.js's playlist loader, answering the first load of a variant read here. */
  const prefetchingLoader = (Base) =>
    class PrefetchedPlaylistLoader extends Base {
      load(context, config, callbacks) {
        const held = prefetched;
        if (!held || context.url !== held.url) {
          super.load(context, config, callbacks);
          return;
        }
        prefetched = null;
        const now = globalThis.performance?.now?.() ?? Date.now();
        const stats = this.stats;
        stats.loading.start = stats.loading.first = stats.loading.end = now;
        stats.loaded = stats.total = held.text.length;
        this.context = context;
        this.callbacks = callbacks;
        queueMicrotask(() => {
          if (this.callbacks !== callbacks) return;
          callbacks.onSuccess(
            { url: held.responseUrl, data: held.text, code: 200 },
            stats,
            context,
            null,
          );
        });
      }
    };

  /** A fatal hls.js error: go on where it was, or as hls.js recovers media. */
  const onError = (data) => {
    if (disposed || !data?.fatal) return;
    if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
      if (++failures >= MAX_FAILURES_IN_A_ROW) {
        fail();
        return;
      }
      afterWait(() => {
        if (disposed) return;
        // Recovery detaches the element, which resets its playhead: keep it.
        const position = video.currentTime;
        hls.recoverMediaError();
        // Run on resume, after the pause stopped loading: hls.js restarts
        // loading only if it was loading, so start it again where it was.
        if (!resuming) return;
        if (keepsSegments()) hls.startLoad(position);
        else reload(frozenAt);
      });
      return;
    }
    const status = data.response?.code ?? data.networkDetails?.status;
    // A source not available now (its master playlist refused) is stills at
    // once. A recorded source answers its master either way: where nothing
    // was recorded, its variant says so (a 404 with `next`, startRecorded).
    if (
      data.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR &&
      status === 404
    ) {
      fail();
      return;
    }
    // A live window reloads as given; a finite or event playlist where the
    // playhead was.
    const live = at === null && !keepsSegments();
    let nextAt = live ? null : playheadTime();
    if (status === 403 && refreshUrl && !grantRefreshed) {
      // A stale grant: read the catalog once and go on with the new one.
      grantRefreshed = true;
      Promise.resolve()
        .then(refreshUrl)
        .then((fresh) => {
          if (disposed) return;
          if (typeof fresh !== 'string' || !fresh) return fail();
          url = fresh;
          const go = () => reload(nextAt);
          if (paused) afterWait(go);
          else go();
        })
        .catch(() => fail());
      return;
    }
    const frag = data.frag;
    if (status === 410 && frag && !live) {
      // Gone for good: move past it instead of meeting it again. A live
      // window reloads at its live edge, past it already.
      const goneUntil =
        frag.sn === 'initSegment'
          ? timeAfterInit(details, frag.url)
          : Number.isFinite(frag.programDateTime)
            ? frag.programDateTime + Math.round(frag.duration * 1000)
            : null;
      if (goneUntil !== null)
        nextAt = Math.max(playheadTime() ?? goneUntil, goneUntil);
    }
    recover(nextAt);
  };

  const pause = () => {
    if (disposed || paused) return;
    paused = true;
    clearTimeout(startup);
    gap?.pause();
    // A recovery waiting to run waits for resume instead.
    if (pendingRecovery) {
      clearTimeout(timer);
      deferred = pendingRecovery;
      pendingRecovery = null;
    }
    video.pause();
    if (hls) {
      frozenAt = playheadTime();
      hls.stopLoad();
    }
  };
  const resume = () => {
    if (disposed || !paused) return;
    paused = false;
    if (gap) {
      gap.resume();
      return;
    }
    if (deferred) {
      // What the pause held back (a recovery, a start) goes on now.
      const load = deferred;
      deferred = null;
      armStartup();
      resuming = true;
      try {
        load();
      } finally {
        resuming = false;
      }
      video.play().catch(() => {});
      return;
    }
    if (!hls) {
      video.play().catch(() => {});
      return;
    }
    if (keepsSegments()) {
      armStartup();
      hls.startLoad(video.currentTime);
      video.play().catch(() => {});
      return;
    }
    // A live window holds seconds: go on from the frozen frame's time. A
    // stream paused before its playlist loaded starts as it was asked.
    reload(details ? frozenAt : at);
  };

  video.addEventListener('canplay', play);
  video.addEventListener('playing', started);
  video.addEventListener('error', fail);
  video.addEventListener('ended', ended);
  armStartup();
  const handle = { dispose, pause, resume, ready: null };
  handle.ready = (async () => {
    if (feedType !== 'hls') {
      video.src = mediaUrl;
      return;
    }
    try {
      ({ default: Hls } = await loadHls());
      if (disposed) return;
      if (!Hls.isSupported()) {
        if (video.canPlayType('application/vnd.apple.mpegurl'))
          video.src = mediaUrl;
        else fail();
        return;
      }
      hls = new Hls({
        enableWorker: true,
        autoStartLoad: false,
        maxBufferLength: 24,
        maxMaxBufferLength: 30,
        backBufferLength: 0,
        maxBufferSize: 16 * 1024 * 1024,
        liveSyncDurationCount: 3,
        pLoader: prefetchingLoader(Hls.DefaultConfig.loader),
      });
      hls.on(Hls.Events.ERROR, (_event, data) => onError(data));
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (disposed) return;
        if (at === null) void startLive();
        else void startRecorded();
      });
      hls.on(Hls.Events.LEVEL_LOADED, (_event, data) => {
        details = data?.details || null;
      });
      hls.on(Hls.Events.FRAG_LOADED, () => {
        failures = 0;
      });
      governor = setInterval(() => {
        if (disposed || !video.buffered?.length) return;
        // Only a live window drifts from wall time: a finite or event
        // playlist keeps every segment and plays at 1x.
        if (!details?.live || details.type === 'EVENT') {
          video.playbackRate = 1;
          return;
        }
        const ahead =
          video.buffered.end(video.buffered.length - 1) - video.currentTime;
        // Some agency encoders publish less media time than wall time. Bound
        // correction rather than repeatedly draining the live buffer at 1x.
        video.playbackRate =
          ahead < 6 ? 0.8 : ahead < 12 ? 0.9 : ahead > 24 ? 1.05 : 1;
      }, 1000);
      hls.attachMedia(video);
      hls.loadSource(mediaUrl);
    } catch {
      fail();
    }
  })();
  return handle;
}
