import test from 'node:test';
import assert from 'node:assert/strict';

import { installVueDom } from './testSupport/vueDom.mjs';
import { calculateLogoGaze, initLogoGaze } from './logoGaze.js';

const rect = { left: 100, top: 50, width: 80, height: 40 };

test('logo gaze is neutral when the cursor is centered', () => {
  assert.deepEqual(calculateLogoGaze(140, 70, rect), { x: 0, y: 0 });
});

test('logo gaze follows direction and caps at the requested offset', () => {
  const gaze = calculateLogoGaze(1140, 70, rect, 28);
  assert.ok(Math.abs(gaze.x - 28) < 1e-9);
  assert.equal(gaze.y, 0);
});

test('logo gaze uses the more visible default travel', () => {
  const gaze = calculateLogoGaze(1140, 70, rect);
  assert.ok(Math.abs(gaze.x - 34) < 1e-9);
  assert.equal(gaze.y, 0);
});

test('logo gaze ramps proportionally inside the full-gaze distance', () => {
  const gaze = calculateLogoGaze(300, 70, rect, 28);
  assert.ok(Math.abs(gaze.x - 14) < 1e-9);
  assert.equal(gaze.y, 0);
});

test('logo gaze preserves diagonal direction while staying bounded', () => {
  const gaze = calculateLogoGaze(640, 570, rect, 28);
  assert.ok(Math.abs(Math.hypot(gaze.x, gaze.y) - 28) < 1e-9);
  assert.ok(gaze.x > 0);
  assert.ok(gaze.y > 0);
});

test('logo gaze fails closed for invalid geometry', () => {
  assert.deepEqual(calculateLogoGaze(10, 10, { ...rect, width: 0 }), { x: 0, y: 0 });
  assert.deepEqual(calculateLogoGaze(Number.NaN, 10, rect), { x: 0, y: 0 });
});

test('gaze reuses visible bounds and stops animating a hidden loader', async (t) => {
  t.after(installVueDom());
  document.body.innerHTML =
    '<div id="loading-screen"><span data-logo-gaze></span></div>';
  const logo = document.querySelector('[data-logo-gaze]');
  const bounds = t.mock.method(logo, 'getBoundingClientRect', () => rect);
  window.fetch = async () => ({ ok: false });
  const raf = t.mock.method(window, 'requestAnimationFrame', () => 1);
  const remove = initLogoGaze();
  try {
    bounds.mock.resetCalls();
    const move = () =>
      window.dispatchEvent(
        new PointerEvent('pointermove', { clientX: 300, clientY: 70 }),
      );
    for (let i = 0; i < 10; i++) move();
    assert.equal(bounds.mock.callCount(), 0);
    assert.equal(raf.mock.callCount(), 1);
    window.dispatchEvent(new Event('resize'));
    assert.ok(bounds.mock.callCount() > 0);
    logo.parentElement.classList.add('hidden');
    await new Promise((resolve) => setTimeout(resolve, 0));
    raf.mock.calls[0].arguments[0]();
    move();
    assert.equal(raf.mock.callCount(), 1);
  } finally {
    remove();
  }
});
