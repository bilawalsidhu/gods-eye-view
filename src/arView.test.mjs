import './testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { arSupported, createArView } from './arView.js';
import { fromDegrees, toDegrees } from './geo/index.js';
import { bindRenderer } from './render/rendererOf.js';
import { createStubRenderer } from './render/stub/index.js';
import { memoryStorage } from './testSupport/memoryStorage.mjs';

const PHONE = { longitude: -9.1, latitude: 38.7, altitude: 50, accuracy: 8 };
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** A phone: its sensors, camera and position answer as the test says. */
function phone({ motion = 'granted', camera = true, position = true } = {}) {
  const heard = new Map();
  const track = Object.assign(new EventTarget(), {
    stopped: false,
    stop: () => (track.stopped = true),
    getSettings: () => ({ width: 1920, height: 1080 }),
  });
  const tracks = [track];
  const stream = { getTracks: () => tracks, getVideoTracks: () => tracks };
  const localStorage = memoryStorage();
  let clock = 0;
  const timers = new Set();
  const doc = globalThis.document;
  const create = doc.createElement.bind(doc);
  return {
    tracks,
    heard,
    saved: localStorage.values,
    timers,
    fire(type, event) {
      clock += 1000;
      for (const listener of heard.get(type) ?? []) listener(event);
    },
    win: {
      isSecureContext: true,
      document: Object.assign(new EventTarget(), {
        hidden: false,
        body: doc.body,
        createElement(tag) {
          const element = create(tag);
          if (tag === 'canvas') element.getContext = () => ({ fillRect() {} });
          return element;
        },
      }),
      performance: { now: () => clock },
      screen: { orientation: { angle: 0 } },
      DeviceOrientationEvent: { requestPermission: async () => motion },
      matchMedia: () => ({ matches: true }),
      localStorage,
      navigator: {
        mediaDevices: {
          getUserMedia: async () => {
            if (!camera) throw new Error('NotAllowedError');
            return stream;
          },
        },
        geolocation: {
          getCurrentPosition: (ok, no) =>
            position ? ok({ coords: PHONE }) : no({ code: 1 }),
          watchPosition: () => 7,
          clearWatch() {},
        },
      },
      setTimeout(run) {
        timers.add(run);
        return run;
      },
      clearTimeout: (run) => timers.delete(run),
      addEventListener: (type, listener) =>
        heard.set(type, [...(heard.get(type) ?? []), listener]),
      removeEventListener: (type, listener) =>
        heard.set(
          type,
          heard.get(type).filter((other) => other !== listener),
        ),
    },
  };
}

function setup(t, { layers = true, leaseGlobe, ...options } = {}) {
  const renderer = createStubRenderer();
  const host = {};
  const unbind = bindRenderer(host, renderer);
  const device = phone(options);
  const views = [];
  const holds = [];
  let actions;
  const ar = createArView(host, {
    win: device.win,
    hasLayers: () => layers,
    leaseGlobe,
    links: {
      holdWrites: (held) =>
        holds.push([held, Math.round(renderer.camera.pose().lat)]),
    },
    store: {
      publish: (view) => views.push(view),
      connect: (given) => (actions = given),
      detach() {},
    },
  });
  t.after(() => {
    ar.destroy();
    unbind();
    renderer.destroy();
  });
  const shown = () => views.at(-1);
  return { renderer, device, holds, shown, ar, act: (n, v) => actions[n](v) };
}

const north = { alpha: 0, beta: 90, gamma: 0 };

/** Start, with every permission given and the phone facing north. */
async function enter(s) {
  const started = s.act('start');
  await settle();
  s.device.fire('deviceorientationabsolute', north);
  await started;
}

test('the eye stands at the phone and looks where its camera looks', async (t) => {
  const s = setup(t);
  const started = s.act('start');
  assert.equal(s.shown().phase, 'starting');
  await settle();
  s.device.fire('deviceorientationabsolute', { ...north, alpha: 270 });
  await started;
  assert.equal(s.shown().phase, 'on');
  const pose = s.renderer.camera.pose();
  assert.ok(Math.abs(pose.lat - PHONE.latitude) < 1e-6);
  assert.ok(Math.abs(pose.lon - PHONE.longitude) < 1e-6);
  assert.ok(Math.abs(toDegrees(pose.heading) - 90) < 0.01, 'east');
  assert.ok(Math.abs(pose.pitch) < 1e-4, 'level');
  assert.equal(s.renderer.globe.sky.get().atmosphere, false);
  assert.equal(s.renderer.globe.imagery.list().length, 1, 'covered in black');
  assert.equal(s.renderer.camera.controls.enabled, false);
  assert.ok(document.body.classList.contains('ar-mode'));
});

test('leaving puts everything back, and the phone’s place never reaches the link', async (t) => {
  const s = setup(t);
  const before = s.renderer.camera.pose();
  const sky = s.renderer.globe.sky.get();
  await enter(s);
  s.act('stop');
  const after = s.renderer.camera.pose();
  for (const key of ['lat', 'lon', 'height', 'heading', 'pitch', 'fovy'])
    assert.ok(Math.abs(after[key] - before[key]) < 1e-3, key);
  assert.deepEqual(s.renderer.globe.sky.get(), sky);
  assert.equal(s.renderer.globe.imagery.list().length, 0);
  assert.equal(s.renderer.camera.controls.enabled, true);
  assert.ok(!document.body.classList.contains('ar-mode'));
  assert.equal(s.device.tracks[0].stopped, true, 'the camera is off');
  assert.equal(s.device.heard.get('deviceorientation').length, 0);
  const home = Math.round(before.lat);
  assert.deepEqual(s.holds, [
    [true, home],
    [false, home],
  ]);
});

test('a refusal says which permission is missing, and leaves nothing on', async (t) => {
  for (const [options, problem] of [
    [{ motion: 'denied' }, 'motion'],
    [{ camera: false }, 'camera'],
    [{ position: false }, 'location'],
  ]) {
    const s = setup(t, options);
    await s.act('start');
    assert.equal(s.shown().problem, problem);
    assert.equal(s.shown().phase, 'off');
    assert.equal(s.shown().stream, null);
    if (problem !== 'camera')
      assert.equal(s.device.tracks[0].stopped, true, `${problem}: camera off`);
    assert.ok(!document.body.classList.contains('ar-mode'));
    s.act('stop');
    assert.equal(s.shown().problem, null, 'closed');
  }
});

test('leaving while the browser still asks turns the camera off when it answers', async (t) => {
  const s = setup(t);
  const started = s.act('start');
  s.act('stop');
  await started;
  assert.equal(s.shown().phase, 'off');
  assert.equal(s.device.tracks[0].stopped, true);
  assert.ok(!document.body.classList.contains('ar-mode'));
});

test('a camera another app takes ends the view and is named', async (t) => {
  const s = setup(t);
  await enter(s);
  s.device.tracks[0].dispatchEvent(new Event('ended'));
  assert.equal(s.shown().phase, 'off');
  assert.equal(s.shown().problem, 'camera');
  assert.ok(!document.body.classList.contains('ar-mode'));
});

test('the camera goes off with the page out of sight', async (t) => {
  const s = setup(t);
  await enter(s);
  s.device.win.document.hidden = true;
  s.device.win.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(s.shown().phase, 'off');
  assert.equal(s.device.tracks[0].stopped, true);
});

test('destroying the application mid-view leaves nothing on', async (t) => {
  const s = setup(t);
  await enter(s);
  s.ar.destroy();
  assert.equal(s.shown(), null);
  assert.equal(s.device.tracks[0].stopped, true);
  assert.equal(s.renderer.camera.controls.enabled, true);
});

test('a phone held still asks for no new frame', async (t) => {
  const s = setup(t);
  await enter(s);
  let commands = 0;
  t.after(s.renderer.camera.onCommand(() => commands++));
  for (let i = 0; i < 5; i++)
    s.device.fire('deviceorientationabsolute', { ...north, alpha: 0.05 });
  assert.equal(commands, 0, 'still, over five ground checks');
  s.device.fire('deviceorientationabsolute', { ...north, alpha: 10 });
  assert.equal(commands, 1, 'turned');
});

test('Google 3D gives way to the plain globe, and comes back after', async (t) => {
  const calls = [];
  const s = setup(t, {
    leaseGlobe() {
      calls.push('leased');
      return { release: async () => calls.push('released') };
    },
  });
  await enter(s);
  assert.deepEqual(calls, ['leased']);
  s.act('stop');
  assert.deepEqual(calls, ['leased', 'released']);
});

test('a map another view holds does not keep the AR view from opening', async (t) => {
  const s = setup(t, {
    leaseGlobe() {
      throw new Error('already held');
    },
  });
  await enter(s);
  assert.equal(s.shown().phase, 'on');
});

test('a device whose sensors never answer is told so', async (t) => {
  const s = setup(t);
  const started = s.act('start');
  await settle();
  for (const run of [...s.device.timers]) run();
  await started;
  assert.equal(s.shown().problem, 'motion');
  assert.ok(!document.body.classList.contains('ar-mode'));
});

test('an iPhone held upright waits for north, then finds it when tipped', async (t) => {
  const s = setup(t);
  const started = s.act('start');
  await settle();
  const turn = (angles, webkitCompassHeading) =>
    s.device.fire('deviceorientation', { ...angles, webkitCompassHeading });
  turn(north, 200);
  await started;
  assert.equal(s.shown().phase, 'compass');
  const waits = () => document.body.classList.contains('ar-waiting');
  assert.equal(waits(), true, 'the globe seen from afar is not shown');
  turn({ alpha: 0, beta: 40, gamma: 0 }, 90);
  assert.equal(s.shown().phase, 'on');
  assert.equal(waits(), false);
  assert.ok(
    Math.abs(toDegrees(s.renderer.camera.pose().heading) - 90) < 0.01,
    'east, by the compass',
  );
});

test('the correction turns the view and is kept for the next visit', async (t) => {
  const s = setup(t);
  await enter(s);
  s.act('correct', 12);
  assert.ok(Math.abs(toDegrees(s.renderer.camera.pose().heading) - 12) < 0.01);
  assert.deepEqual([...s.device.saved.values()], ['12']);
});

test('with no layer on, the view says it has nothing to show', async (t) => {
  for (const layers of [true, false]) {
    const s = setup(t, { layers });
    await enter(s);
    assert.equal(s.shown().empty, !layers);
    s.act('stop');
  }
});

test('another owner’s camera move ends the AR view', async (t) => {
  const s = setup(t);
  await enter(s);
  s.renderer.camera.flyTo(fromDegrees(10, 20, 5e5));
  assert.equal(s.shown().phase, 'off');
  assert.ok(!document.body.classList.contains('ar-mode'));
});

test('a computer, or a page without HTTPS, is offered no AR view', () => {
  const { win } = phone();
  assert.equal(arSupported(win), true);
  assert.equal(arSupported({ ...win, isSecureContext: false }), false);
  assert.equal(
    arSupported({ ...win, matchMedia: () => ({ matches: false }) }),
    false,
  );
  assert.equal(arSupported(undefined), false);
});
