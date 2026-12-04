// KartaView's /2.0/photo/ ignores zoomLevel
// and searches only a short default radius unless `radius` (1..500 m) is sent.
// Contract recorded live on 2026-12-04 (keyless GETs to api.kartaview.org):
// Paris (48.8566, 2.3522) and Bucharest (44.4268, 26.1025) return 0 records
// at zoomLevel 3, 12 and 18 alike; with radius=500 they return photos 52 m and
// 31 m away (not in distance order); radius=2000 answers HTTP 400.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createKartaViewProvider } from './index.js';
import { createKartaViewSource } from './source.js';

const DEFAULT_RADIUS_M = 15; // the live default is a few tens of metres at most
const metresBetween = (a, b) =>
  Math.hypot(
    (a.lat - b.lat) * 111_320,
    (a.lon - b.lon) * 111_320 * Math.cos((a.lat * Math.PI) / 180),
  );

function record(id, centre, metresNorth) {
  return {
    id: String(id),
    sequenceId: `s${id}`,
    sequenceIndex: '0',
    lat: String(centre.lat + metresNorth / 111_320),
    lng: String(centre.lon),
    heading: '90',
    projection: 'PLANE',
    fieldOfView: '0',
    shotDate: '2016-08-23 20:17:47.000',
    storage: 'storage2',
    filepathLTh: `2016/8/24/lth/${id}.jpg`,
    filepathProc: `2016/8/24/proc/${id}.jpg`,
  };
}

const PARIS = { lat: 48.8566, lon: 2.3522 };
const BUCHAREST = { lat: 44.4268, lon: 26.1025 };
// Farther record first: the API does not sort by distance.
const PHOTOS = [
  record(1, PARIS, 434),
  record(2, PARIS, 52),
  record(3, BUCHAREST, 31),
];

function json(body, status = 200) {
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  let done = false;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Map(),
    body: {
      getReader: () => ({
        read: async () =>
          done
            ? { done: true }
            : ((done = true), { done: false, value: bytes }),
        cancel: async () => {},
      }),
    },
    json: async () => body,
  };
}

function liveContract(asked) {
  return async (url) => {
    const u = new URL(url);
    if (u.pathname !== '/2.0/photo/')
      return { ok: true, status: 200, headers: new Map() };
    const params = Object.fromEntries(u.searchParams);
    asked.push(params);
    const radiusParam = u.searchParams.get('radius');
    if (
      radiusParam !== null &&
      !(Number(radiusParam) >= 1 && Number(radiusParam) <= 500)
    )
      return json({ status: { apiCode: 400, httpCode: 400 } }, 400);
    const radius =
      radiusParam === null ? DEFAULT_RADIUS_M : Number(radiusParam);
    const at = { lat: Number(params.lat), lon: Number(params.lng) };
    const data = PHOTOS.filter(
      (r) =>
        metresBetween(at, { lat: Number(r.lat), lon: Number(r.lng) }) <= radius,
    ); // zoomLevel is ignored, as the live API does
    return json({
      status: { apiCode: 600, httpCode: 200 },
      result: { data, hasMoreData: false },
    });
  };
}

function provider(asked) {
  const source = createKartaViewSource({ fetchImpl: liveContract(asked) });
  return createKartaViewProvider({ source }).create({
    services: {},
    getFilter: () => ({ pano: 'all', sinceMs: null }),
    isActive: () => true,
    notify() {},
    actions: {
      openImage: async () => true,
      openNearest() {},
      reportError() {},
    },
  });
}

test('a city probe finds KartaView photos tens of metres from the centre', async () => {
  const asked = [];
  const instance = provider(asked);
  for (const city of [PARIS, BUCHAREST]) {
    const hit = await instance.hasImageryNear(city);
    assert.ok(
      hit,
      `a photo lies ${city === PARIS ? 52 : 31} m from the centre, inside CITY_PROBE_RADIUS_M; the probe asked ${JSON.stringify(asked.at(-1))}`,
    );
  }
  for (const params of asked) {
    assert.ok('radius' in params, 'the probe sends an explicit radius');
    assert.ok(
      Number(params.radius) <= 500,
      'the API rejects a radius over 500 m',
    );
  }
});
