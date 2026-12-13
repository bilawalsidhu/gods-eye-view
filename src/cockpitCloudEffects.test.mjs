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

test('CockpitCloudEffects stops rAF when clouds are invisible or page is hidden and wakes when clouds appear', (t) => {
  document.body.replaceChildren();
  document.body.classList.add('cockpit-mode');
  const rafQueue = [];
  let nextRaf = 1;
  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (fn) => {
    const id = nextRaf++;
    rafQueue.push({ id, fn });
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    const idx = rafQueue.findIndex((entry) => entry.id === id);
    if (idx >= 0) rafQueue.splice(idx, 1);
  };
  t.after(() => {
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancelRaf;
    document.body.classList.remove('cockpit-mode');
    document.body.replaceChildren();
  });

  let clearCalls = 0;
  let drawCalls = 0;
  const fakeGl = {
    VERTEX_SHADER: 1,
    FRAGMENT_SHADER: 2,
    COMPILE_STATUS: 3,
    LINK_STATUS: 4,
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
    getUniformLocation: () => ({}),
    viewport() {},
    useProgram() {},
    uniform2f() {},
    uniform1f() {},
    clearColor() {},
    clear() {
      clearCalls += 1;
    },
    drawArrays() {
      drawCalls += 1;
    },
  };

  const origCreateElement = document.createElement.bind(document);
  document.createElement = (tag) => {
    const el = origCreateElement(tag);
    if (tag === 'canvas') el.getContext = () => fakeGl;
    return el;
  };
  t.after(() => {
    document.createElement = origCreateElement;
  });

  const effects = initCockpitCloudEffects({});
  t.after(() => effects.destroy());

  // Enabling with targetStrength === 0 (clear sky) does not spin rAF.
  effects.setEnabled(true);
  assert.equal(rafQueue.length, 0, 'invisible clouds do not run 60 Hz rAF');

  // Cloudy weather wakes the rAF loop and renders.
  effects.applyWeather(
    { cloudCoverPct: 95, windKph: 20, windDirectionDeg: 90, weatherCode: 3 },
    1200,
  );
  effects.strength = 0.8;
  assert.equal(rafQueue.length, 1, 'visible clouds wake rAF');
  rafQueue.shift().fn(1000);
  assert.ok(drawCalls >= 1, 'visible clouds draw');
  assert.equal(rafQueue.length, 1, 'visible clouds schedule next frame');

  // Hiding the tab cancels rAF immediately; becoming visible restarts it.
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    value: true,
  });
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'hidden',
  });
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(rafQueue.length, 0, 'hidden tab stops cloud rAF');

  Object.defineProperty(document, 'hidden', {
    configurable: true,
    value: false,
  });
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'visible',
  });
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(rafQueue.length, 1, 'visible tab restarts cloud rAF');

  // Fading back to invisible clears once and stops rAF (no repeated gl.clear).
  effects.targetStrength = 0;
  effects.strength = 0.01;
  clearCalls = 0;
  rafQueue.shift().fn(2000);
  assert.equal(rafQueue.length, 0, 'faded-out clouds stop rAF');
  assert.equal(clearCalls, 1, 'clears canvas once on hide');
  effects.clear();
  assert.equal(
    clearCalls,
    1,
    'redundant clear() is skipped once already cleared',
  );
});
