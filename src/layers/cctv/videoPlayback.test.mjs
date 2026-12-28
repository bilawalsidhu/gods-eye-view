import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import {
  attachCctvVideo,
  createLeaseId,
  mediaUrlKey,
  nextVideoTime,
  playlistSegments,
  startPositionIn,
  liveStartIn,
  startTimeOf,
  withStartTime,
} from './videoPlayback.js';

const LEASE_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** What an insecure context exposes: getRandomValues but no randomUUID. */
const insecureCrypto = {
  getRandomValues: (array) => webcrypto.getRandomValues(array),
};
function video() {
  const v = new EventTarget();
  Object.assign(v, {
    src: '',
    pause() {},
    load() {},
    removeAttribute() {},
    play: () => Promise.resolve(),
  });
  return v;
}
test('switch during lazy import never starts the stale decoder', async () => {
  let resolve;
  let constructed = 0;
  class Hls {
    constructor() {
      constructed++;
    }
    static isSupported() {
      return true;
    }
  }
  const source = video();
  const playback = attachCctvVideo(source, '/api/cctv/media/a', 'hls', {
    loadHls: () =>
      new Promise((r) => {
        resolve = r;
      }),
  });
  playback.dispose();
  resolve({ default: Hls });
  await playback.ready;
  assert.equal(constructed, 0);
  assert.equal(source.src, '');
});
test('missing decoder uses honest failure fallback once', async () => {
  let failures = 0;
  const playback = attachCctvVideo(video(), '/api/cctv/media/a', 'hls', {
    loadHls: async () => {
      throw new Error('unavailable');
    },
    onFailure: () => failures++,
  });
  await playback.ready;
  playback.dispose();
  assert.equal(failures, 1);
});

test('native HLS releases its client lease without response-header access', async () => {
  const source = video();
  source.canPlayType = () => 'probably';
  const releases = [];
  const playback = attachCctvVideo(source, '/api/cctv/media/a', 'hls', {
    loadHls: async () => ({ default: { isSupported: () => false } }),
    fetchImpl: async (url, init) => {
      releases.push({ url, init });
    },
  });
  await playback.ready;
  assert.match(source.src, /\/api\/cctv\/media\/a\?lease=[a-f0-9-]{36}$/);
  const requested = source.src;
  playback.dispose();
  playback.dispose();
  assert.equal(releases.length, 1);
  assert.equal(releases[0].url, requested);
  assert.equal(releases[0].init.method, 'DELETE');
});

test('lease ids are v4 UUIDs with or without crypto.randomUUID', () => {
  assert.match(createLeaseId(), LEASE_V4);
  const ids = new Set();
  for (let i = 0; i < 64; i++) ids.add(createLeaseId(insecureCrypto));
  assert.equal(ids.size, 64);
  for (const id of ids) assert.match(id, LEASE_V4);
});

test('HLS starts on a plain-HTTP LAN page without crypto.randomUUID', async () => {
  const source = video();
  source.canPlayType = () => 'probably';
  const playback = attachCctvVideo(source, '/api/cctv/media/a', 'hls', {
    loadHls: async () => ({ default: { isSupported: () => false } }),
    fetchImpl: async () => {},
    cryptoImpl: insecureCrypto,
  });
  try {
    await playback.ready;
    const lease = new URL(
      source.src,
      'http://192.168.1.10:4173/',
    ).searchParams.get('lease');
    assert.match(lease, LEASE_V4);
  } finally {
    playback.dispose();
  }
});

test('finite video feeds retain looping while live HLS does not loop', async () => {
  for (const feedType of ['mp4', 'webm', 'hls']) {
    const source = video();
    source.loop = feedType === 'hls';
    source.canPlayType = () => 'probably';
    let imports = 0;
    const playback = attachCctvVideo(source, '/api/cctv/media/a', feedType, {
      loadHls: async () => {
        imports++;
        return { default: { isSupported: () => false } };
      },
      fetchImpl: async () => {},
    });
    try {
      await playback.ready;
      assert.equal(source.loop, feedType !== 'hls');
      assert.equal(imports, feedType === 'hls' ? 1 : 0);
    } finally {
      playback.dispose();
    }
  }
});

// ---------------------------------------------------------------------------
// Recorded HLS sources
// ---------------------------------------------------------------------------

const T0 = Date.parse('2026-01-02T03:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
/** A media playlist of 6 s segments from `start`. */
function variantText(start, count = 3, { endList = true } = {}) {
  const lines = ['#EXTM3U', '#EXT-X-TARGETDURATION:6', '#EXT-X-VERSION:7'];
  for (let i = 0; i < count; i++) {
    lines.push(`#EXT-X-PROGRAM-DATE-TIME:${iso(start + i * 6000)}`);
    lines.push('#EXTINF:6.000,', `seg${i}.m4s`);
  }
  if (endList) lines.push('#EXT-X-ENDLIST');
  return lines.join('\n');
}

/** A stand-in for hls.js's default loader: it records the loads it makes. */
class BaseLoader {
  static loads = [];
  constructor() {
    this.stats = { loading: { start: 0, first: 0, end: 0 }, loaded: 0 };
  }
  load(context) {
    BaseLoader.loads.push(context.url);
  }
}

/** A stand-in for hls.js: it records the calls the player makes. */
function fakeHls() {
  const made = [];
  class Hls {
    static Events = {
      ERROR: 'error',
      MANIFEST_PARSED: 'manifestParsed',
      LEVEL_LOADED: 'levelLoaded',
      FRAG_LOADED: 'fragLoaded',
    };
    static ErrorTypes = { MEDIA_ERROR: 'mediaError', NETWORK_ERROR: 'net' };
    static ErrorDetails = {
      MANIFEST_LOAD_ERROR: 'manifestLoadError',
      FRAG_LOAD_ERROR: 'fragLoadError',
      LEVEL_LOAD_ERROR: 'levelLoadError',
    };
    static DefaultConfig = { loader: BaseLoader };
    static isSupported() {
      return true;
    }
    constructor(config) {
      this.config = config;
      this.handlers = new Map();
      this.calls = [];
      this.levels = [{ uri: 'https://media.example/cam/variant.m3u8' }];
      this.playingDate = null;
      made.push(this);
    }
    on(event, handler) {
      this.handlers.set(event, handler);
    }
    emit(event, data) {
      this.handlers.get(event)?.(event, data);
    }
    attachMedia() {}
    loadSource(url) {
      this.calls.push(['loadSource', url]);
    }
    startLoad(position) {
      this.calls.push(['startLoad', position]);
    }
    stopLoad() {
      this.calls.push(['stopLoad']);
    }
    recoverMediaError() {
      this.calls.push(['recoverMediaError']);
    }
    destroy() {}
  }
  return { Hls, made };
}

/** A media element that records what the player asks of it. */
function mediaElement() {
  const v = video();
  v.played = 0;
  v.paused = 0;
  v.currentTime = 0;
  v.playbackRate = 1;
  v.buffered = { length: 0, end: () => 0 };
  v.play = () => {
    v.played++;
    return Promise.resolve();
  };
  v.pause = () => {
    v.paused++;
  };
  return v;
}

/** A response like fetch's. */
function response(
  status,
  body,
  url = 'https://media.example/cam/variant.m3u8',
) {
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    text: async () => String(body),
    json: async () => JSON.parse(body),
  };
}

/** Attach a recorded stream to a fake hls.js and wait for it to be made. */
async function attachRecorded(url, { variant, ...options } = {}) {
  const { Hls, made } = fakeHls();
  const fetches = [];
  const element = mediaElement();
  const playback = attachCctvVideo(element, url, 'hls', {
    loadHls: async () => ({ default: Hls }),
    fetchImpl: async (requested, init = {}) => {
      fetches.push({ url: requested, init });
      if (init.method === 'DELETE') return response(204, '');
      return typeof variant === 'function' ? variant(requested) : variant;
    },
    ...options,
  });
  await playback.ready;
  return { playback, hls: made[0], element, fetches, Hls };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));
const loadsOf = (hls) =>
  hls.calls.filter(([name]) => name === 'loadSource').map(([, url]) => url);
const atOf = (url) => new URL(url, 'http://x/').searchParams.get('at');

test('mediaUrlKey ignores the time stamp and lease the player adds', () => {
  assert.equal(
    mediaUrlKey('/api/cctv/media/a?ts=1&lease=x'),
    mediaUrlKey('/api/cctv/media/a?ts=2'),
  );
  assert.equal(
    mediaUrlKey('https://m.example/c/master.m3u8?t=tok&ts=9'),
    'https://m.example/c/master.m3u8?t=tok',
  );
  assert.notEqual(
    mediaUrlKey('https://m.example/c/master.m3u8?t=a'),
    mediaUrlKey('https://m.example/c/master.m3u8?t=b'),
  );
  assert.equal(mediaUrlKey(null), null);
  assert.equal(startTimeOf('/m?at=1767322800000'), 1767322800000);
  assert.equal(startTimeOf('/m?at=soon'), null);
  assert.equal(atOf(withStartTime('/m?at=1&t=x', 5)), '5');
});

test('a playlist position is the segments before the start time plus the difference', () => {
  const text = variantText(T0);
  assert.deepEqual(playlistSegments(text), [
    { t: T0, d: 6000 },
    { t: T0 + 6000, d: 6000 },
    { t: T0 + 12000, d: 6000 },
  ]);
  assert.equal(startPositionIn(text, T0 + 8500), 8.5);
  assert.equal(startPositionIn(text, T0 - 60_000), 0);
  assert.equal(startPositionIn(text, T0), 0);
  assert.equal(nextVideoTime({ next: 5 }).next, 5);
  assert.equal(nextVideoTime({ next: null }).next, null);
  assert.equal(nextVideoTime({ next: 'later' }), null);
  assert.equal(nextVideoTime({ error: 'gone' }), null);
});

test('a start time reads the variant once and starts loading where it falls', async () => {
  BaseLoader.loads = [];
  const text = variantText(T0);
  const { playback, hls, fetches } = await attachRecorded(
    `https://media.example/cam/master.m3u8?at=${T0 + 8500}`,
    { variant: response(200, text) },
  );
  try {
    assert.equal(hls.config.autoStartLoad, false);
    assert.deepEqual(hls.calls, [['loadSource', loadsOf(hls)[0]]]);
    hls.emit('manifestParsed');
    await flush();
    const read = fetches.find(({ init }) => init.method !== 'DELETE');
    assert.equal(read.url, 'https://media.example/cam/variant.m3u8');
    assert.equal(read.init.cache, 'no-store');
    assert.deepEqual(hls.calls.at(-1), ['startLoad', 8.5]);

    // hls.js's first load of that variant is answered with the text read;
    // every other load goes to the network.
    const Loader = hls.config.pLoader;
    const answered = [];
    new Loader().load(
      { url: read.url },
      {},
      {
        onSuccess: (res) => answered.push(res),
      },
    );
    await flush();
    assert.deepEqual(answered, [{ url: read.url, data: text, code: 200 }]);
    new Loader().load({ url: read.url }, {}, { onSuccess() {} });
    assert.deepEqual(BaseLoader.loads, [read.url]);
  } finally {
    playback.dispose();
  }
});

test('a live window starts three typical segments before its end', () => {
  // Nine-second segments with one of 30 s (a source declaring a 30 s target).
  const live = [9, 9, 30, 9, 9, 9, 9, 9]
    .map((d) => `#EXTINF:${d}.000,\nseg${d}.ts`)
    .join('\n');
  assert.equal(
    liveStartIn(`#EXTM3U\n#EXT-X-TARGETDURATION:30\n${live}\n`),
    93 - 27,
  );
  assert.equal(liveStartIn('#EXTM3U\n#EXTINF:2.0,\na.ts\n'), 0);
  assert.equal(liveStartIn('#EXTM3U\n'), 0);
});

test('a live source reads its variant and starts three typical segments behind its end', async () => {
  const text =
    '#EXTM3U\n#EXT-X-TARGETDURATION:29\n' +
    [9, 9, 9, 9, 9, 9].map((d, i) => `#EXTINF:${d}.0,\ns${i}.ts`).join('\n') +
    '\n';
  const { playback, hls, fetches } = await attachRecorded('/api/cctv/media/a', {
    variant: response(200, text),
  });
  try {
    hls.emit('manifestParsed');
    await flush();
    assert.deepEqual(hls.calls.at(-1), ['startLoad', 27]);
    assert.equal(
      fetches.filter(({ init }) => init.method !== 'DELETE').length,
      1,
    );
  } finally {
    playback.dispose();
  }
});

test('a live source whose variant cannot be read starts as hls.js would', async () => {
  for (const variant of [response(404, '{}'), undefined]) {
    const { playback, hls } = await attachRecorded('/api/cctv/media/a', {
      variant,
    });
    try {
      hls.emit('manifestParsed');
      await flush();
      assert.deepEqual(hls.calls.at(-1), ['startLoad', undefined]);
    } finally {
      playback.dispose();
    }
  }
});

test('a finite playlist goes on into the next one where it ends', async () => {
  const { playback, hls, element, fetches } = await attachRecorded(
    `https://media.example/cam/master.m3u8?at=${T0}`,
    { variant: response(200, variantText(T0)) },
  );
  try {
    hls.emit('levelLoaded', {
      details: {
        live: false,
        fragments: [
          { programDateTime: T0, duration: 6 },
          { programDateTime: T0 + 6000, duration: 6 },
        ],
      },
    });
    element.dispatchEvent(new Event('ended'));
    assert.equal(atOf(loadsOf(hls).at(-1)), String(T0 + 12000));
    assert.equal(
      fetches.filter(({ init }) => init.method === 'DELETE').length,
      0,
      'the lease goes on with the stream',
    );
  } finally {
    playback.dispose();
  }
});

test('a failed load reloads where the playhead was, or from where the segment ends', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { playback, hls, Hls } = await attachRecorded(
    `https://media.example/cam/master.m3u8?at=${T0}`,
    { variant: response(200, variantText(T0)) },
  );
  try {
    const details = {
      live: false,
      fragments: [
        { programDateTime: T0, duration: 6, initSegment: { url: 'a.mp4' } },
        {
          programDateTime: T0 + 6000,
          duration: 6,
          initSegment: { url: 'a.mp4' },
        },
        {
          programDateTime: T0 + 12000,
          duration: 6,
          initSegment: { url: 'b.mp4' },
        },
      ],
    };
    hls.emit('levelLoaded', { details });
    hls.playingDate = new Date(T0 + 3000);
    const fatal = (code, frag) => ({
      fatal: true,
      type: Hls.ErrorTypes.NETWORK_ERROR,
      details: Hls.ErrorDetails.FRAG_LOAD_ERROR,
      response: { code },
      frag,
    });
    hls.emit('error', fatal(403));
    t.mock.timers.tick(2000);
    assert.equal(atOf(loadsOf(hls).at(-1)), String(T0 + 3000));

    hls.emit('fragLoaded');
    hls.emit('levelLoaded', { details });
    hls.emit(
      'error',
      fatal(410, { sn: 1, programDateTime: T0 + 6000, duration: 6 }),
    );
    t.mock.timers.tick(2000);
    assert.equal(atOf(loadsOf(hls).at(-1)), String(T0 + 12000));

    hls.emit('fragLoaded');
    hls.emit('levelLoaded', { details });
    hls.emit('error', fatal(410, { sn: 'initSegment', url: 'a.mp4' }));
    t.mock.timers.tick(2000);
    assert.equal(atOf(loadsOf(hls).at(-1)), String(T0 + 12000));
  } finally {
    playback.dispose();
  }
});

test('a live playlist that fails reloads as given', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { playback, hls, Hls } = await attachRecorded('/api/cctv/media/a?ts=1');
  try {
    hls.emit('levelLoaded', { details: { live: true, fragments: [] } });
    hls.emit('error', {
      fatal: true,
      type: Hls.ErrorTypes.NETWORK_ERROR,
      details: Hls.ErrorDetails.LEVEL_LOAD_ERROR,
      response: { code: 404 },
    });
    t.mock.timers.tick(2000);
    const [first, again] = loadsOf(hls);
    assert.equal(again, first);
    assert.equal(atOf(again), null);
  } finally {
    playback.dispose();
  }
});

test('failures count only in a row, and a refused master shows stills at once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let failures = 0;
  const { playback, hls, Hls } = await attachRecorded('/api/cctv/media/a', {
    onFailure: () => failures++,
  });
  const fatal = {
    fatal: true,
    type: Hls.ErrorTypes.NETWORK_ERROR,
    details: Hls.ErrorDetails.FRAG_LOAD_ERROR,
    response: { code: 0 },
  };
  for (let i = 0; i < 5; i++) {
    hls.emit('error', fatal);
    hls.emit('error', fatal);
    t.mock.timers.tick(2000);
    hls.emit('fragLoaded');
  }
  assert.equal(failures, 0);
  hls.emit('error', fatal);
  hls.emit('error', fatal);
  hls.emit('error', fatal);
  assert.equal(failures, 1);
  playback.dispose();

  const second = await attachRecorded('/api/cctv/media/b', {
    onFailure: () => failures++,
  });
  second.hls.emit('error', {
    fatal: true,
    type: Hls.ErrorTypes.NETWORK_ERROR,
    details: Hls.ErrorDetails.MANIFEST_LOAD_ERROR,
    response: { code: 404 },
  });
  assert.equal(failures, 2);
});

test('the buffer governor paces only a live window', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { playback, hls, element } = await attachRecorded('/api/cctv/media/a');
  try {
    element.buffered = { length: 1, end: () => 2 };
    for (const [details, rate] of [
      [{ live: true, type: null }, 0.8],
      [{ live: true, type: 'EVENT' }, 1],
      [{ live: false, type: 'VOD' }, 1],
    ]) {
      element.playbackRate = 1;
      hls.emit('levelLoaded', { details });
      t.mock.timers.tick(1000);
      assert.equal(element.playbackRate, rate);
    }
  } finally {
    playback.dispose();
  }
});

test('a variant that says when video starts shows stills until then', async (t) => {
  t.mock.timers.enable({
    apis: ['setTimeout', 'setInterval', 'Date'],
    now: T0,
  });
  const events = [];
  const answers = [
    response(404, JSON.stringify({ next: T0 + 90_000 })),
    response(404, JSON.stringify({ next: null })),
    response(404, '{"error":"no video"}'),
  ];
  const { playback, hls } = await attachRecorded(
    `https://media.example/cam/master.m3u8?at=${T0}`,
    {
      variant: () => answers.shift(),
      onStills: () => events.push('stills'),
      onVideo: () => events.push('video'),
      onFailure: () => events.push('failed'),
    },
  );
  try {
    hls.emit('manifestParsed');
    await flush();
    await flush();
    assert.deepEqual(events, ['stills']);
    // The wait stops while paused.
    t.mock.timers.tick(30_000);
    playback.pause();
    t.mock.timers.tick(600_000);
    assert.equal(loadsOf(hls).length, 1);
    playback.resume();
    t.mock.timers.tick(60_000);
    assert.equal(atOf(loadsOf(hls).at(-1)), String(T0 + 90_000));

    // Nothing later known: asked again every minute, moved on by as much.
    hls.emit('manifestParsed');
    await flush();
    await flush();
    t.mock.timers.tick(60_000);
    assert.equal(atOf(loadsOf(hls).at(-1)), String(T0 + 150_000));
    assert.deepEqual(events, ['stills']);
  } finally {
    playback.dispose();
  }
});

test('pausing holds a recorded stream where it is, and resuming goes on from there', async () => {
  const { playback, hls, element } = await attachRecorded(
    `https://media.example/cam/master.m3u8?at=${T0}`,
    { variant: response(200, variantText(T0)) },
  );
  try {
    hls.emit('levelLoaded', {
      details: { live: false, type: 'VOD', fragments: [] },
    });
    element.currentTime = 7;
    playback.pause();
    assert.equal(element.paused, 1);
    assert.deepEqual(hls.calls.at(-1), ['stopLoad']);
    element.dispatchEvent(new Event('ended'));
    assert.equal(loadsOf(hls).length, 1);
    playback.resume();
    assert.deepEqual(hls.calls.at(-1), ['startLoad', 7]);
    assert.equal(element.played, 1);
  } finally {
    playback.dispose();
  }

  // A live window resumes from the capture time its frozen frame showed.
  const live = await attachRecorded('/api/cctv/media/a');
  try {
    live.hls.emit('levelLoaded', { details: { live: true, fragments: [] } });
    live.hls.playingDate = new Date(T0 + 42_000);
    live.playback.pause();
    live.hls.playingDate = null;
    live.playback.resume();
    assert.equal(atOf(loadsOf(live.hls).at(-1)), String(T0 + 42_000));
  } finally {
    live.playback.dispose();
  }
});

test('a stream attached while paused shows its first frame and loads no further', async () => {
  const { playback, hls, element } = await attachRecorded('/api/cctv/media/a', {
    paused: true,
  });
  try {
    hls.emit('manifestParsed');
    element.dispatchEvent(new Event('canplay'));
    assert.equal(element.played, 0);
    assert.deepEqual(hls.calls.at(-1), ['stopLoad']);
  } finally {
    playback.dispose();
  }
});

test('a pause holds a waiting recovery until resume', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { playback, hls, element, Hls } = await attachRecorded(
    `https://media.example/cam/master.m3u8?at=${T0}`,
    { variant: response(200, variantText(T0)) },
  );
  try {
    element.dispatchEvent(new Event('canplay'));
    hls.emit('levelLoaded', { details: { live: false, fragments: [] } });
    hls.playingDate = new Date(T0 + 4000);
    hls.emit('error', {
      fatal: true,
      type: Hls.ErrorTypes.NETWORK_ERROR,
      details: Hls.ErrorDetails.FRAG_LOAD_ERROR,
      response: { code: 403 },
    });
    playback.pause();
    t.mock.timers.tick(60_000);
    assert.equal(loadsOf(hls).length, 1, 'nothing reloads while paused');
    playback.resume();
    assert.equal(atOf(loadsOf(hls).at(-1)), String(T0 + 4000));
  } finally {
    playback.dispose();
  }
});

test('a pause holds the start of a variant read in flight until resume', async () => {
  let answer;
  const { playback, hls, element } = await attachRecorded(
    `https://media.example/cam/master.m3u8?at=${T0}`,
    {
      variant: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    },
  );
  try {
    element.dispatchEvent(new Event('canplay'));
    hls.emit('manifestParsed');
    await flush();
    playback.pause();
    answer(response(200, variantText(T0)));
    await flush();
    await flush();
    assert.equal(
      hls.calls.filter(([name]) => name === 'startLoad').length,
      0,
      'no load starts while paused',
    );
    playback.resume();
    assert.deepEqual(hls.calls.at(-1), ['startLoad', 0]);
  } finally {
    playback.dispose();
  }
});

test('a live window whose segment is gone reloads at its live edge', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { playback, hls, Hls } = await attachRecorded('/api/cctv/media/a');
  try {
    hls.emit('levelLoaded', { details: { live: true, fragments: [] } });
    hls.playingDate = new Date(T0);
    hls.emit('error', {
      fatal: true,
      type: Hls.ErrorTypes.NETWORK_ERROR,
      details: Hls.ErrorDetails.FRAG_LOAD_ERROR,
      response: { code: 410 },
      frag: { sn: 9, programDateTime: T0 + 6000, duration: 6 },
    });
    t.mock.timers.tick(2000);
    const [first, again] = loadsOf(hls);
    assert.equal(again, first, 'live as given, not a near-past stream');
    assert.equal(atOf(again), null);
  } finally {
    playback.dispose();
  }
});

test('a reload over a shown frame holds that frame until the new source plays', async () => {
  const events = [];
  const { playback, hls, element } = await attachRecorded('/api/cctv/media/a', {
    onHold: () => events.push(['hold', loadsOf(hls).length]),
    onVideo: () => events.push(['video']),
  });
  try {
    element.readyState = 4;
    element.dispatchEvent(new Event('canplay'));
    hls.emit('levelLoaded', { details: { live: true, fragments: [] } });
    hls.playingDate = new Date(T0 + 5000);
    playback.pause();
    playback.resume();
    assert.deepEqual(events, [['hold', 1]], 'held before the new source loads');
    assert.equal(loadsOf(hls).length, 2);
    element.dispatchEvent(new Event('canplay'));
    assert.deepEqual(events, [['hold', 1], ['video']]);
  } finally {
    playback.dispose();
  }
});

test('a stream that fails disposes through its handle', async () => {
  const element = mediaElement();
  const playback = attachCctvVideo(element, '/clip.mp4', 'mp4');
  let wrapped = 0;
  const dispose = playback.dispose;
  playback.dispose = () => {
    wrapped++;
    dispose();
  };
  element.dispatchEvent(new Event('error'));
  assert.equal(wrapped, 1);
});

test('a live recovery held back by a pause goes on from the paused frame', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { playback, hls, element, Hls } =
    await attachRecorded('/api/cctv/media/a');
  try {
    element.dispatchEvent(new Event('canplay'));
    hls.emit('levelLoaded', { details: { live: true, fragments: [] } });
    hls.playingDate = new Date(T0 + 5000);
    hls.emit('error', {
      fatal: true,
      type: Hls.ErrorTypes.NETWORK_ERROR,
      details: Hls.ErrorDetails.LEVEL_LOAD_ERROR,
      response: { code: 404 },
    });
    playback.pause();
    hls.playingDate = null;
    t.mock.timers.tick(60_000);
    playback.resume();
    assert.equal(atOf(loadsOf(hls).at(-1)), String(T0 + 5000));
  } finally {
    playback.dispose();
  }
});

test('a variant whose body breaks off is read again from the same time', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const broken = response(200, '');
  broken.text = () => Promise.reject(new Error('connection reset'));
  const { playback, hls } = await attachRecorded(
    `https://media.example/cam/master.m3u8?at=${T0 + 8000}`,
    { variant: broken },
  );
  try {
    hls.emit('manifestParsed');
    await flush();
    await flush();
    t.mock.timers.tick(2000);
    assert.equal(loadsOf(hls).length, 2);
    assert.equal(atOf(loadsOf(hls).at(-1)), String(T0 + 8000));
  } finally {
    playback.dispose();
  }
});

test('a load a pause held back times out like any start', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let failures = 0;
  let answer;
  const { playback, hls, element } = await attachRecorded(
    `https://media.example/cam/master.m3u8?at=${T0}`,
    {
      variant: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
      onFailure: () => failures++,
    },
  );
  element.dispatchEvent(new Event('canplay'));
  hls.emit('manifestParsed');
  await flush();
  playback.pause();
  answer(response(200, variantText(T0)));
  await flush();
  await flush();
  t.mock.timers.tick(120_000);
  assert.equal(failures, 0, 'a paused stream does not time out');
  playback.resume();
  assert.deepEqual(hls.calls.at(-1), ['startLoad', 0]);
  t.mock.timers.tick(30_000);
  assert.equal(failures, 1, 'the held-back start still has a deadline');
});

test('a media recovery held back by a pause starts loading again on resume', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  for (const [details, expect] of [
    [{ live: false, type: 'VOD', fragments: [] }, 'startLoad'],
    [{ live: true, fragments: [] }, 'loadSource'],
  ]) {
    const { playback, hls, element, Hls } =
      await attachRecorded('/api/cctv/media/a');
    try {
      element.dispatchEvent(new Event('canplay'));
      hls.emit('levelLoaded', { details });
      hls.playingDate = new Date(T0 + 7000);
      element.currentTime = 7;
      hls.emit('error', { fatal: true, type: Hls.ErrorTypes.MEDIA_ERROR });
      // As hls.js does: recovery detaches the element, resetting its playhead.
      const recover = hls.recoverMediaError.bind(hls);
      hls.recoverMediaError = () => {
        recover();
        element.currentTime = 0;
      };
      playback.pause();
      t.mock.timers.tick(60_000);
      const before = hls.calls.length;
      playback.resume();
      const after = hls.calls.slice(before).map(([name]) => name);
      assert.equal(after[0], 'recoverMediaError');
      assert.ok(after.includes(expect), `${expect} after the recovery`);
      if (expect === 'startLoad')
        assert.deepEqual(hls.calls.at(-1), ['startLoad', 7]);
      else assert.equal(atOf(loadsOf(hls).at(-1)), String(T0 + 7000));
    } finally {
      playback.dispose();
    }
  }
});

test('a live window read while a pause holds it is read again on resume', async () => {
  const windows = [];
  const text = (n) =>
    '#EXTM3U\n#EXT-X-TARGETDURATION:9\n' +
    Array.from({ length: n }, (_, i) => `#EXTINF:9.0,\ns${i}.ts`).join('\n') +
    '\n';
  let answer;
  const { playback, hls, element } = await attachRecorded('/api/cctv/media/a', {
    variant: () =>
      new Promise((resolve) => {
        answer = resolve;
        windows.push(answer);
      }),
  });
  try {
    element.dispatchEvent(new Event('canplay'));
    hls.emit('manifestParsed');
    await flush();
    playback.pause();
    // The window read before the pause lands while paused: not used.
    answer(response(200, text(4)));
    await flush();
    await flush();
    assert.equal(hls.calls.filter(([name]) => name === 'startLoad').length, 0);
    playback.resume();
    await flush();
    // Read again on resume: the newest window, ten segments by then.
    assert.equal(windows.length, 2);
    answer(response(200, text(10)));
    await flush();
    await flush();
    assert.deepEqual(hls.calls.at(-1), ['startLoad', 90 - 27]);
  } finally {
    playback.dispose();
  }
});

test('a playlist 403 re-reads the grant once and retries with it', async () => {
  let refreshes = 0;
  let failures = 0;
  const { playback, hls, Hls } = await attachRecorded(
    '/api/cctv/media/a?grant=old',
    {
      onFailure: () => failures++,
      refreshUrl: async () => {
        refreshes++;
        return '/api/cctv/media/a?grant=new';
      },
    },
  );
  const forbidden = {
    fatal: true,
    type: Hls.ErrorTypes.NETWORK_ERROR,
    details: Hls.ErrorDetails.LEVEL_LOAD_ERROR,
    response: { code: 403 },
  };
  try {
    hls.emit('error', forbidden);
    await flush();
    assert.equal(refreshes, 1);
    const loads = loadsOf(hls);
    assert.equal(loads.length, 2);
    assert.match(loads[1], /grant=new&lease=/);
    assert.equal(failures, 0);
    // A second 403 does not read the catalog again.
    hls.emit('error', forbidden);
    await flush();
    assert.equal(refreshes, 1);
  } finally {
    playback.dispose();
  }
});

test('mediaUrlKey ignores the catalog grant', () => {
  assert.equal(
    mediaUrlKey('/api/cctv/media/a?grant=old'),
    mediaUrlKey('/api/cctv/media/a?grant=new'),
  );
});
