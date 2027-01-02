import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import {
  cotIsExpired, createCotTapHandler, createCotTrackStore,
  decodeCotEvent, extractCotEvents, startCotTap,
} from './cotTap.js';

const FIXTURE = readFileSync(new URL('../../src/data/fixtures/cot-tap-sample.xml', import.meta.url), 'utf8');
const NOW = Date.parse('2026-12-17T16:00:30.000Z');

test('extractCotEvents finds every event in a recorded stream', () => {
  const { events, rest } = extractCotEvents(FIXTURE);
  assert.equal(events.length, 4);
  assert.equal(rest, '');
});

test('a chunk that ends inside "<event" keeps the partial start (#12 bug)', () => {
  const a = '<event version="2.0" uid="a" type="a-n-A" time="2026-12-17T16:00:00Z" stale="2026-12-17T16:05:00Z"><point lat="1" lon="2"/></event><ev';
  const first = extractCotEvents(a);
  assert.equal(first.events.length, 1);
  assert.equal(first.rest, '<ev');
  const second = extractCotEvents(`${first.rest}ent uid="b" type="a-n-A"><point lat="3" lon="4"/></event>`);
  assert.equal(second.events.length, 1);
});

test('decode keeps position, callsign (entities decoded) and drops pings and null island', () => {
  const { events } = extractCotEvents(FIXTURE);
  const tracks = events.map(decodeCotEvent);
  assert.equal(tracks[0].callsign, 'SWA2615');
  assert.equal(tracks[0].altM, 3048);
  assert.equal(tracks[0].courseDeg, 343.3);
  assert.equal(tracks[1].callsign, 'C 1228 & 1234');
  assert.equal(tracks[3], null);
});

test('decode rejects missing uid, bad coordinates and oversized uid', () => {
  assert.equal(decodeCotEvent('<event type="a-n-A"><point lat="1" lon="2"/></event>'), null);
  assert.equal(decodeCotEvent('<event uid="x" type="a-n-A"><point lat="95" lon="2"/></event>'), null);
  assert.equal(decodeCotEvent(`<event uid="${'u'.repeat(200)}" type="a-n-A"><point lat="1" lon="2"/></event>`), null);
});

test('stale tracks expire; a missing stale is kept five minutes, not forever', () => {
  assert.equal(cotIsExpired({ staleMs: NOW - 1 }, NOW), true);
  assert.equal(cotIsExpired({ staleMs: NOW + 1 }, NOW), false);
  assert.equal(cotIsExpired({ staleMs: null, receivedMs: NOW - 4 * 60_000 }, NOW), false);
  assert.equal(cotIsExpired({ staleMs: null, receivedMs: NOW - 6 * 60_000 }, NOW), true);
});

test('store keeps the latest report per uid, expires, and caps size', () => {
  let t = NOW;
  const store = createCotTrackStore({ maxTracks: 2, now: () => t });
  const mk = (uid, staleMs) => ({ uid, lat: 1, lon: 2, staleMs });
  store.upsert(mk('a', NOW + 60_000)); store.upsert(mk('b', NOW + 60_000)); store.upsert(mk('c', NOW + 60_000));
  assert.deepEqual(store.snapshot().map((x) => x.uid), ['b', 'c']);
  assert.equal(store.upsert(mk('d', NOW - 1)), false);
  t = NOW + 120_000;
  assert.equal(store.snapshot().length, 0);
});

function fakeSocket() {
  const s = new EventEmitter();
  s.written = []; s.write = (d) => s.written.push(d); s.setTimeout = () => {}; s.destroy = () => s.emit('close');
  return s;
}

test('the tap refuses a non-local address and never opens a socket', () => {
  let opened = 0;
  const tap = startCotTap({ address: '8.8.8.8:8087', connect: () => { opened += 1; }, logger: { warn() {} } });
  assert.equal(tap.status().state, 'rejected');
  assert.equal(opened, 0);
});

test('the tap reads events from a local socket and never writes to it', () => {
  const socket = fakeSocket();
  const tap = startCotTap({
    address: '127.0.0.1:8087', connect: () => socket, now: () => NOW, store: createCotTrackStore({ now: () => NOW }),
    setTimer: () => 0, clearTimer: () => {},
  });
  socket.emit('connect');
  const half = Math.floor(FIXTURE.length / 2);
  socket.emit('data', Buffer.from(FIXTURE.slice(0, half)));
  socket.emit('data', Buffer.from(FIXTURE.slice(half)));
  assert.equal(tap.status().state, 'live');
  assert.deepEqual(tap.store.snapshot().map((x) => x.uid).sort(), ['ICAO-A1B2C3', 'metro-rail-1228']);
  assert.equal(socket.written.length, 0);
  tap.stop();
});

test('the handler serves JSON, GET only, no cache', () => {
  const tap = { status: () => ({ configured: true, state: 'live' }), store: createCotTrackStore({ now: () => NOW }) };
  tap.store.upsert({ uid: 'a', type: 'a-n-A', callsign: 'A', lat: 1, lon: 2, staleMs: NOW + 1000 });
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } };
  createCotTapHandler(tap).handle({ method: 'GET' }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.equal(JSON.parse(res.body).tracks.length, 1);
  const post = { headers: {}, setHeader() {}, end() {} };
  createCotTapHandler(tap).handle({ method: 'POST' }, post);
  assert.equal(post.statusCode, 405);
});
