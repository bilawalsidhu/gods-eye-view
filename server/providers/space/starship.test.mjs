import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createStarshipRelay,
  engineEvents,
  normalizeFeed,
  normalizeWebcast,
  sampleUnixTime,
  starshipFeedUrl,
  starshipWebcastUrl,
} from './starship.js';

/** Flight 16's engine log as the webcast feed reported it (33 / 6 engines). */
const B = [
  [-10.0, '.'],
  [-7.73, '0'.repeat(33)],
  [-0.73, '111111110110111111111111111111111'],
  [-0.63, '1'.repeat(33)],
  [138.27, '111000011000011111111111111111111'],
  [139.5, '111000011000000000000000000000000'],
  [147.53, '111111111111100000000000000000000'],
  [160.1, '111111111111100000000000000000000'],
  [169.83, '111000000000000000000000000000000'],
  [183.73, '0'.repeat(33)],
  [191.57, '.'],
  [347.17, '0'.repeat(33)],
  [367.64, '101000000000000000000000000000000'],
  [387.3, '101000000000000000000000000000000'],
  [390.6, '0'.repeat(33)],
  [419.13, '.'],
];
const S = [
  [-10.0, '.'],
  [140.6, '000000'],
  [142.07, '110000'],
  [142.5, '111111'],
  [395.7, '.'],
  [459.1, '111111'],
  [485.9, '000000'],
  [496.3, '.'],
  [1539.37, '000000'],
  [1539.6, '000010'],
  [1557.63, '000000'],
];

test('the feed is off unless the operator names it', () => {
  assert.equal(starshipFeedUrl({}), '');
  assert.equal(starshipFeedUrl({ STARSHIP_FEED_URL: ' ' }), '');
  assert.equal(
    starshipFeedUrl({ STARSHIP_FEED_URL: 'default' }),
    'https://stardash.live/api/feed',
  );
  assert.equal(
    starshipFeedUrl({ STARSHIP_FEED_URL: 'https://example.test/feed' }),
    'https://example.test/feed',
  );
  assert.equal(starshipWebcastUrl({}), '');
  assert.match(
    starshipWebcastUrl({ STARSHIP_WEBCAST_URL: 'default' }),
    /^https:\/\/clouds\.stardash\.live\//,
  );
});

test('the engine log gives the flight its real events', () => {
  const at = Object.fromEntries(engineEvents(B, S).map((e) => [e.key, e.met]));
  assert.deepEqual(at, {
    liftoff: -0.73,
    meco: 139.5,
    staging: 142.07,
    boostback: 147.53,
    boostbackEnd: 183.73,
    landing: 367.64,
    landingEnd: 390.6,
    seco: 485.9,
    relight: 1539.6,
    relightEnd: 1557.63,
  });
});

test('the webcast record is reduced and checked', () => {
  const raw = {
    v: 1,
    flight: 16,
    t0: 1797887636,
    at: 1797903424.23,
    met: 15782.1,
    on: true,
    ship: { spd: 26410, alt: 266 },
    boo: { spd: null, alt: null },
    eng: { b: B, s: [...S, [1600, 'not bits'], ['x', '000000']] },
  };
  const w = normalizeWebcast(raw, raw.at + 2);
  assert.equal(w.on, true);
  assert.deepEqual(w.ship, { spd: 26410, alt: 266 });
  assert.equal(w.events.length, 10);
  assert.equal(normalizeWebcast({ ...raw, v: 2 }, raw.at), null);
  assert.equal(normalizeWebcast({ ...raw, on: true }, raw.at + 600).on, false);
});

test('a feed sample is placed in time from GPS seconds', () => {
  assert.equal(sampleUnixTime({ gps: 1480275998 }), 1480275998 + 315964800 - 18);
  const now = 1797903424;
  const feed = normalizeFeed(
    {
      samples: [
        {
          veh: 'ship43',
          name: 'Starship Flight 16',
          gps: now - 2 - 315964800 + 18,
          lat: 25.9,
          lon: -95,
          alt: 120000,
          spd: 6000,
          traj: [
            [25.9, -95, 120000, 0],
            [25.8, -94, 125000, 0],
            [0, 0, -5, 0],
          ],
        },
        { veh: 'bad', lat: 200, lon: 0, gps: now },
      ],
      status: { t0: now - 600, t0_paused: false },
      focus: 'ship43',
      names: { ship43: 'Starship Flight 16' },
    },
    now,
  );
  assert.equal(feed.vehicles.length, 1);
  const [v] = feed.vehicles;
  assert.equal(v.live, true);
  // The plan stops at its first below-ground padding point.
  assert.equal(v.plan.length, 2);
  assert.equal(feed.t0, now - 600);
  assert.equal(feed.focusName, 'Starship Flight 16');
});

test('the relay asks the feed once for many readers and keeps the track', async () => {
  let calls = 0;
  let nowMs = 1797903424000;
  const fetchImpl = async (url) => {
    calls += 1;
    const t = nowMs / 1000;
    const body = url.includes('webcast')
      ? { v: 1, t0: t - 600, at: t, met: 600, on: true, eng: { b: [], s: [] } }
      : {
          samples: [
            {
              veh: 'ship43',
              gps: t - 315964800 + 18,
              lat: 25.9,
              lon: -95 + (t % 100) / 1000,
              alt: 120000,
            },
          ],
          status: { t0: t - 600 },
        };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  const relay = createStarshipRelay({
    fetchImpl,
    now: () => nowMs,
    feedUrl: 'https://example.test/feed',
    webcastUrl: 'https://example.test/webcast',
  });
  await relay.demand();
  await relay.demand();
  assert.equal(calls, 2, 'one feed and one webcast fetch for two readers');
  nowMs += 6000;
  await relay.demand();
  const body = relay.body();
  assert.equal(body.live, true);
  assert.equal(body.webcast.on, true);
  assert.equal(body.vehicles[0].trail.length, 2);
});

test('a failing feed answers an error and backs off', async () => {
  let calls = 0;
  const nowMs = 1797903424000;
  const relay = createStarshipRelay({
    fetchImpl: async () => {
      calls += 1;
      return { ok: false, status: 503, text: async () => '' };
    },
    now: () => nowMs,
    feedUrl: 'https://example.test/feed',
  });
  await relay.demand();
  assert.equal(relay.body().ok, false);
  assert.match(relay.body().error, /503/);
  await relay.demand();
  assert.equal(calls, 1, 'no retry before the back-off');
});
