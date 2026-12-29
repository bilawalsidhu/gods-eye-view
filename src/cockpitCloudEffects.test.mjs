import './testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cockpitCloudRenderSize,
  cockpitWeatherRefreshDue,
  initCockpitCloudEffects,
} from './cockpitCloudEffects.js';

test('cockpit cloud framebuffer stays low resolution on large displays', () => {
  assert.deepEqual(cockpitCloudRenderSize(2048, 1152), {
    width: 520,
    height: 293,
  });
  assert.deepEqual(cockpitCloudRenderSize(1280, 720), {
    width: 520,
    height: 293,
  });
});

test('cockpit cloud framebuffer never upscales or collapses to zero', () => {
  assert.deepEqual(cockpitCloudRenderSize(640, 360), {
    width: 269,
    height: 151,
  });
  assert.deepEqual(cockpitCloudRenderSize(0, Number.NaN), {
    width: 1,
    height: 1,
  });
});

test('cockpit weather refreshes after time or meaningful movement', () => {
  const anchor = { latitude: 30, longitude: -97 };
  assert.equal(
    cockpitWeatherRefreshDue({
      nowMs: 1000,
      fetchedAt: 500,
      anchor,
      point: anchor,
      hasWeather: false,
    }),
    true,
  );
  assert.equal(
    cockpitWeatherRefreshDue({
      nowMs: 60_000,
      fetchedAt: 0,
      anchor,
      point: { latitude: 30.01, longitude: -97 },
      hasWeather: true,
    }),
    false,
  );
  assert.equal(
    cockpitWeatherRefreshDue({
      nowMs: 5 * 60_000,
      fetchedAt: 0,
      anchor,
      point: anchor,
      hasWeather: true,
    }),
    true,
  );
  assert.equal(
    cockpitWeatherRefreshDue({
      nowMs: 60_000,
      fetchedAt: 0,
      anchor,
      point: { latitude: 30.3, longitude: -97 },
      hasWeather: true,
    }),
    true,
  );
});

/**
 * A cockpit with frames, timers and the clock under the test's hand, and a
 * WebGL double that records every draw's time and strength.
 */
function cockpitStage(t) {
  const clock = { now: 0 };
  const frames = new Map();
  const timers = new Map();
  let ids = 0;
  const saved = {
    raf: globalThis.requestAnimationFrame,
    cancel: globalThis.cancelAnimationFrame,
    setTimeout: window.setTimeout,
    clearTimeout: window.clearTimeout,
    createElement: document.createElement,
  };
  globalThis.requestAnimationFrame = (fn) => {
    frames.set(++ids, fn);
    return ids;
  };
  globalThis.cancelAnimationFrame = (id) => frames.delete(id);
  window.setTimeout = (fn, ms) => {
    timers.set(++ids, { fn, at: clock.now + ms, ms });
    return ids;
  };
  window.clearTimeout = (id) => timers.delete(id);
  t.mock.method(performance, 'now', () => clock.now);
  const created = [];
  const makeGl = (draws) => ({
    VERTEX_SHADER: 1,
    FRAGMENT_SHADER: 2,
    LINK_STATUS: 4,
    COMPILE_STATUS: 3,
    ARRAY_BUFFER: 5,
    STATIC_DRAW: 6,
    FLOAT: 7,
    COLOR_BUFFER_BIT: 8,
    TRIANGLES: 9,
    createShader: () => ({}),
    shaderSource() {},
    compileShader() {},
    getShaderParameter: () => true,
    createProgram: () => ({}),
    attachShader() {},
    linkProgram() {},
    deleteShader() {},
    deleteProgram() {},
    getProgramParameter: () => true,
    createBuffer: () => ({}),
    bindBuffer() {},
    bufferData() {},
    getAttribLocation: () => 0,
    enableVertexAttribArray() {},
    vertexAttribPointer() {},
    getUniformLocation: (_program, name) => name,
    viewport() {},
    useProgram() {},
    uniform2f() {},
    uniform1f(name, value) {
      if (name === 'uTime') draws.pending.time = value;
      if (name === 'uStrength') draws.pending.strength = value;
    },
    clearColor() {},
    clear() {
      draws.clears += 1;
    },
    drawArrays() {
      draws.list.push({ ...draws.pending });
    },
  });
  document.createElement = function (tag, ...rest) {
    const element = saved.createElement.call(this, tag, ...rest);
    if (tag === 'canvas') {
      const draws = { list: [], pending: {}, clears: 0 };
      const gl = makeGl(draws);
      element.getContext = () => gl;
      created.push(draws);
    }
    return element;
  };
  document.body.classList.add('cockpit-mode');
  t.after(() => {
    globalThis.requestAnimationFrame = saved.raf;
    globalThis.cancelAnimationFrame = saved.cancel;
    window.setTimeout = saved.setTimeout;
    window.clearTimeout = saved.clearTimeout;
    document.createElement = saved.createElement;
    document.body.classList.remove('cockpit-mode');
  });
  /** Advance to `ms`: run due timers, then the frame at each 16 ms step. */
  const runTo = (ms) => {
    while (clock.now < ms) {
      clock.now = Math.min(ms, clock.now + 16);
      for (const [id, timer] of [...timers].sort((a, b) => a[1].at - b[1].at))
        if (timer.at <= clock.now && timers.has(id)) {
          timers.delete(id);
          timer.fn();
        }
      const due = [...frames];
      frames.clear();
      for (const [, fn] of due) fn(clock.now);
    }
  };
  return { clock, frames, timers, created, runTo };
}

const CLOUDY = { weatherCode: 3, cloudCoverPct: 95, windKph: 20 };
const CLEAR = { weatherCode: 0, cloudCoverPct: 0, windKph: 0 };

test('a cloudless cockpit sky stops asking for frames and ticks once a second', (t) => {
  const { frames, timers, created, runTo } = cockpitStage(t);
  const effects = initCockpitCloudEffects({});
  t.after(() => effects.destroy());
  effects.setEnabled(true);
  const draws = created[0];
  runTo(100);
  assert.equal(frames.size, 0, 'no frame is asked for while no cloud shows');
  const idle = [...timers.values()].filter((timer) => timer.ms === 1000);
  assert.equal(idle.length, 1, 'one tick a second');
  const clears = draws.clears;
  runTo(5_100);
  assert.equal(frames.size, 0);
  assert.ok(draws.clears - clears <= 5, 'cleared at most once a second');

  // Cloud arriving brings the frames back at once, and they draw.
  effects.applyWeather(CLOUDY, 1200);
  assert.equal(frames.size, 1, 'the next frame is asked for');
  assert.equal(
    [...timers.values()].filter((timer) => timer.ms === 1000).length,
    0,
    'and the idle tick is dropped',
  );
  runTo(7_000);
  assert.ok(draws.list.length > 0, 'cloud is drawn');
  assert.equal(frames.size, 1, 'and keeps drawing');

  // Suspension stops the idle tick too; resuming starts one chain again.
  effects.applyWeather(CLEAR, 1200);
  runTo(12_000);
  assert.equal(frames.size, 0, 'idle again once the fade-out is done');
  effects.setSuspended(true);
  assert.equal(timers.size, 0, 'suspended: nothing scheduled');
  effects.setSuspended(false);
  runTo(12_100);
  assert.equal(
    frames.size + [...timers.values()].filter((x) => x.ms === 1000).length,
    1,
  );
});

test('the clouds drawn are the clouds drawn with a frame every frame', (t) => {
  const { created, runTo } = cockpitStage(t);
  const idle = initCockpitCloudEffects({});
  const always = initCockpitCloudEffects({});
  // The frame-every-frame loop: never settled, so it never idles.
  always.settledInvisible = () => false;
  t.after(() => {
    idle.destroy();
    always.destroy();
  });
  idle.setEnabled(true);
  always.setEnabled(true);
  const [idleDraws, alwaysDraws] = created;
  const weather = (next) => {
    idle.applyWeather(next, 1200);
    always.applyWeather(next, 1200);
  };
  runTo(3_000);
  weather(CLOUDY);
  runTo(8_000);
  weather(CLEAR);
  runTo(20_000);
  weather(CLOUDY);
  runTo(26_000);
  weather({ ...CLOUDY, cloudCoverPct: 40 });
  runTo(30_000);
  assert.ok(alwaysDraws.list.length > 100);
  assert.equal(idleDraws.list.length, alwaysDraws.list.length);
  idleDraws.list.forEach((draw, i) => {
    const other = alwaysDraws.list[i];
    assert.equal(draw.time, other.time, `draw ${i} time`);
    assert.ok(
      Math.abs(draw.strength - other.strength) < 1e-6,
      `draw ${i} strength ${draw.strength} vs ${other.strength}`,
    );
  });
  assert.equal(
    idle.canvas.classList.contains('active'),
    always.canvas.classList.contains('active'),
  );
});
