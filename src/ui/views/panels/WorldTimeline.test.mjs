// The world timeline shows the world time while a layer with time to show is
// on, with play and pause on the left and the way back to live on the right.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, h, nextTick, shallowRef } from 'vue';
import { createPinia } from 'pinia';
import { worldClock } from '../../../time/worldClock.js';
import WorldTimeline from './WorldTimeline.vue';
import { useWorldTimeStore } from '../../stores/worldTime.js';

// The wall clock, held there for each test; play's clock moves only when the
// test moves it.
const NOW = Date.UTC(2026, 10, 30, 17, 30);
let monotonicMs = 0;
/** Move play's clock on by `ms`. */
const elapse = (ms) => {
  monotonicMs += ms;
};

function mount(t, props) {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  monotonicMs = 0;
  t.mock.method(globalThis.performance, 'now', () => monotonicMs);
  document.body.replaceChildren();
  const pinia = createPinia();
  const app = createApp(WorldTimeline, props).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => {
    app.unmount();
    // The store outlives the view; dispose it with its clock subscription.
    useWorldTimeStore(pinia).$dispose();
    worldClock.goLive();
    // The clock keeps its rate; the next test starts at real time.
    worldClock.setRate(1);
  });
  return () => document.getElementById('world-timeline');
}

// A layer that moves with the clock and has an hour of frames.
function supportingLayer(t, at) {
  const release = worldClock.hold('test-radar');
  const unregister = worldClock.register({
    id: 'test-radar',
    coverage: () => ({ start: at - 3_600_000, end: at }),
  });
  t.after(() => {
    unregister();
    release();
  });
  return () => {
    unregister();
    release();
  };
}

test('the timeline shows live, and plays, pauses and goes back', async (t) => {
  const bar = mount(t);
  const at = Date.UTC(2026, 9, 30, 6, 15, 42);
  supportingLayer(t, at);
  await nextTick();
  assert.ok(bar(), 'shown while live');
  const live = bar().querySelector('.world-timeline-live');
  assert.equal(live.disabled, true, 'already live');
  assert.equal(live.getAttribute('aria-pressed'), 'true');

  worldClock.seek(at);
  await nextTick();
  assert.ok(bar());
  const time = bar().querySelector('time');
  assert.equal(time.getAttribute('datetime'), new Date(at).toISOString());
  assert.match(time.textContent, /UTC$/);
  const play = bar().querySelector('.world-timeline-play');
  assert.equal(play.getAttribute('aria-label'), 'Play');

  play.click();
  await nextTick();
  assert.equal(worldClock.isPlaying(), true);
  assert.equal(play.getAttribute('aria-label'), 'Pause');
  play.click();
  await nextTick();
  assert.equal(worldClock.isPlaying(), false);

  assert.equal(bar().querySelector('.world-timeline-live').disabled, false);
  bar().querySelector('.world-timeline-live').click();
  await nextTick();
  assert.equal(worldClock.isLive(), true);
  assert.ok(bar(), 'still shown, live');
  assert.equal(bar().querySelector('.world-timeline-live').disabled, true);
});

test('the timeline hides while no layer with time to show is on', async (t) => {
  const bar = mount(t);
  const at = Date.UTC(2026, 9, 30, 6, 15, 42);
  await nextTick();
  assert.equal(bar() === null, true, 'live, nothing to play');
  worldClock.seek(at);
  await nextTick();
  assert.equal(bar() === null, true, 'away from live, but nothing to play');
  const changes = [];
  let measure;
  const observer = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(callback) { measure = callback; }
    observe() {}
    disconnect() { measure = null; }
  };
  document.body.classList.add('mobile-shell');
  t.after(() => {
    document.body.classList.remove('mobile-shell');
    globalThis.ResizeObserver = observer;
  });
  const layout = () => changes.push(Boolean(bar()));
  window.addEventListener('gev:timeline-layout', layout);
  t.after(() => window.removeEventListener('gev:timeline-layout', layout));
  const remove = supportingLayer(t, at);
  await nextTick();
  assert.ok(bar());
  assert.equal(changes.at(-1), true);
  for (const height of [78, 112]) {
    bar().getBoundingClientRect = () => ({ height });
    measure();
    assert.equal(document.body.style.getPropertyValue('--world-timeline-lift'),
      `calc(${height}px + var(--timeline-tab-gap, 6px) + 4px)`);
  }
  remove();
  await nextTick();
  assert.equal(bar() === null, true, 'the layer went off');
  assert.equal(changes.at(-1), false);
  assert.equal(measure, null);
  assert.equal(document.body.style.getPropertyValue('--world-timeline-lift'), '');
});

test('the hidden timeline does not redraw as the world time moves', async (t) => {
  const bar = mount(t);
  await nextTick();
  assert.equal(bar(), null, 'hidden with no layer that has time to show');
  // Count the view's renders from here on.
  const view = document.body.querySelector('div').__vue_app__._instance;
  let renders = 0;
  const run = view.effect.run;
  view.effect.run = function (...args) {
    renders += 1;
    return run.apply(this, args);
  };
  const at = Date.UTC(2026, 9, 30, 6, 15, 42);
  for (let i = 0; i < 5; i += 1) {
    worldClock.seek(at + i * 60_000);
    await nextTick();
  }
  assert.equal(bar(), null);
  assert.equal(renders, 0, 'nothing drawn, nothing redrawn');
});

/** DOM writes (attribute, text and child-list changes) in the page over `count` clock moves. */
async function writesOver(count, move) {
  let writes = 0;
  const observer = new MutationObserver((records) => {
    writes += records.length;
  });
  observer.observe(document.body, {
    attributes: true,
    characterData: true,
    childList: true,
    subtree: true,
  });
  for (let i = 1; i <= count; i += 1) {
    move(i);
    await nextTick();
  }
  writes += observer.takeRecords().length;
  observer.disconnect();
  return writes;
}

test('with its controls off, the bar keeps its place and draws nothing as the clock moves', async (t) => {
  const at = Date.UTC(2026, 9, 30, 6, 15, 42);
  const replay = (i) => worldClock.seek(at - 3_600_000 + i * 30_000);
  const counts = {};
  for (const controls of [true, false]) {
    await t.test(`controls ${controls ? 'shown' : 'off'}`, async (each) => {
      const bar = mount(each, { controls });
      const release = supportingLayer(each, at);
      worldClock.seek(at - 3_600_000);
      await nextTick();
      assert.ok(bar(), 'the bar shows with a layer that has time to show');
      assert.ok(
        document.documentElement.classList.contains('has-world-timeline'),
      );
      counts[controls ? 'shown' : 'off'] = await writesOver(100, replay);
      release();
      await nextTick();
      assert.equal(bar(), null, 'and goes with it, controls or not');
    });
  }
  t.diagnostic(
    `DOM writes per 100 clock moves: controls shown ${counts.shown}, off ${counts.off}`,
  );
  assert.ok(counts.shown > 0);
  assert.equal(counts.off, 0);
});

test('with its controls off, the view does not render again; on, it shows the time at once', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  monotonicMs = 0;
  t.mock.method(globalThis.performance, 'now', () => monotonicMs);
  document.body.replaceChildren();
  const controls = shallowRef(false);
  const pinia = createPinia();
  const app = createApp({
    render: () => h(WorldTimeline, { controls: controls.value }),
  }).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => {
    app.unmount();
    useWorldTimeStore(pinia).$dispose();
    worldClock.goLive();
    worldClock.setRate(1);
  });
  const at = Date.UTC(2026, 9, 30, 6, 15, 42);
  supportingLayer(t, at);
  worldClock.seek(at - 3_600_000);
  await nextTick();
  const bar = () => document.getElementById('world-timeline');
  assert.ok(bar());
  const view = app._instance.subTree.component;
  let renders = 0;
  const run = view.effect.run;
  view.effect.run = function (...args) {
    renders += 1;
    return run.apply(this, args);
  };
  for (let i = 1; i <= 100; i += 1) {
    worldClock.seek(at - 3_600_000 + i * 30_000);
    await nextTick();
  }
  assert.equal(renders, 0, 'nothing drawn again');
  const end = at - 3_600_000 + 100 * 30_000;
  assert.notEqual(
    bar().querySelector('time').getAttribute('datetime'),
    new Date(end).toISOString(),
  );

  controls.value = true;
  await nextTick();
  assert.equal(
    bar().querySelector('time').getAttribute('datetime'),
    new Date(end).toISOString(),
  );
  assert.equal(Number(bar().querySelector('input').value), end);
});

test('the track runs over the time the layers show, to now, and scrubs', async (t) => {
  const bar = mount(t);
  const now = Date.now();
  const at = now - 2 * 86_400_000;
  const release = worldClock.hold('test-launches');
  const unregister = worldClock.register({
    id: 'test-launches',
    coverage: () => ({ start: at - 86_400_000, end: at, marks: [at - 86_400_000, at] }),
  });
  t.after(() => {
    unregister();
    release();
  });
  await nextTick();
  const input = bar().querySelector('input[type=range]');
  assert.equal(Number(input.min), at - 86_400_000);
  assert.ok(Number(input.max) >= now, 'reaches to now');
  assert.equal(bar().querySelectorAll('.world-timeline-tick').length, 2);

  worldClock.play();
  input.value = String(at);
  input.dispatchEvent(new Event('input'));
  await nextTick();
  assert.equal(worldClock.isPlaying(), false, 'a scrub stops playback');
  assert.equal(worldClock.now(), at);
  assert.equal(bar().querySelector('time').getAttribute('datetime'), new Date(at).toISOString());

  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
  await nextTick();
  assert.equal(worldClock.now(), at - 86_400_000, 'the arrow goes to the previous mark');
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
  await nextTick();
  assert.equal(worldClock.now(), at, 'and back to the next');

  input.value = String(Date.now() + 2_000);
  input.dispatchEvent(new Event('input'));
  await nextTick();
  assert.equal(worldClock.isLive(), true, 'a scrub to now goes live');

  // A layer that reaches ahead of now, as satellites do.
  const holdAhead = worldClock.hold('test-ahead');
  const unregisterAhead = worldClock.register({
    id: 'test-ahead',
    coverage: () => ({ start: now, end: now + 3 * 86_400_000 }),
  });
  t.after(() => {
    unregisterAhead();
    holdAhead();
  });
  await nextTick();
  const ahead = Date.now() + 86_400_000;
  input.value = String(ahead);
  input.dispatchEvent(new Event('input'));
  await nextTick();
  assert.equal(worldClock.isLive(), false, 'a scrub past now stays there');
  assert.equal(worldClock.now(), ahead);
});

test('on a track that runs over years, only the last minutes are near now', async (t) => {
  const bar = mount(t);
  const now = Date.now();
  // A layer whose source covers fourteen years, up to now.
  const start = now - 14 * 365 * 86_400_000;
  const release = worldClock.hold('test-years');
  const unregister = worldClock.register({
    id: 'test-years',
    coverage: () => ({ start, end: now }),
  });
  t.after(() => {
    unregister();
    release();
  });
  await nextTick();
  const input = bar().querySelector('input[type=range]');

  // A day back is a day back, though it is well within a share of the track.
  input.value = String(now - 86_400_000);
  input.dispatchEvent(new Event('input'));
  await nextTick();
  assert.equal(worldClock.isLive(), false, 'a day back stays off live');
  assert.equal(worldClock.now(), now - 86_400_000);

  input.value = String(now - 10 * 60_000);
  input.dispatchEvent(new Event('input'));
  await nextTick();
  assert.equal(worldClock.isLive(), false, 'ten minutes back stays off live');

  input.value = String(Date.now() - 60_000);
  input.dispatchEvent(new Event('input'));
  await nextTick();
  assert.equal(worldClock.isLive(), true, 'a minute back goes live');
});

test('play does nothing at live, and runs in real time from a time in the past', async (t) => {
  const bar = mount(t);
  const now = Date.now();
  const start = now - 10 * 86_400_000;
  const release = worldClock.hold('test-launches');
  const unregister = worldClock.register({
    id: 'test-launches',
    coverage: () => ({ start, end: now - 86_400_000 }),
  });
  t.after(() => {
    unregister();
    release();
  });
  await nextTick();
  // Weather's replay stepping its own frames does not take the track's play.
  const stepped = [];
  const driver = worldClock.attachDriver({
    play: () => stepped.push('play'),
    pause: () => stepped.push('pause'),
  });
  t.after(() => driver.detach());
  assert.equal(worldClock.isLive(), true);
  bar().querySelector('.world-timeline-play').click();
  await nextTick();
  assert.equal(worldClock.isLive(), true, 'play at live stays live');
  assert.equal(worldClock.isPlaying(), false, 'and plays nothing');
  assert.equal(worldClock.now(), NOW, 'still at now');

  // Paused in the past, play runs from there.
  const from = start + 86_400_000;
  worldClock.seek(from);
  await nextTick();
  bar().querySelector('.world-timeline-play').click();
  elapse(1_000);
  worldClock.pause();
  await nextTick();
  assert.deepEqual(stepped, []);
  assert.equal(worldClock.now(), from + 1_000, 'on a second from where it was');
  assert.equal(worldClock.getRate(), 1, 'real time to start with');
  worldClock.play({ continuous: true });

  // Playing on to now goes live.
  worldClock.seek(Date.now() + 1_000);
  await nextTick();
  assert.equal(worldClock.isLive(), true);
  assert.equal(worldClock.isPlaying(), false);
  assert.equal(worldClock.getRate(), 1, 'live plays at the rate of the world');
});

test('play holds at the end of a track that reaches past now', async (t) => {
  const bar = mount(t);
  const now = Date.now();
  // An hour ahead is within the track's share of now, but still ahead of it.
  const end = now + 3_600_000;
  const release = worldClock.hold('test-ahead');
  const unregister = worldClock.register({
    id: 'test-ahead',
    coverage: () => ({ start: now - 10 * 86_400_000, end }),
  });
  t.after(() => {
    unregister();
    release();
  });
  await nextTick();
  // Paused just past now, play plays on rather than from the top.
  worldClock.seek(Date.now() + 1_000);
  await nextTick();
  const from = worldClock.now();
  bar().querySelector('.world-timeline-play').click();
  elapse(1_000);
  worldClock.pause();
  assert.equal(worldClock.now(), from + 1_000, 'plays on from where it was');
  worldClock.play();
  worldClock.seek(end + 60_000);
  await nextTick();
  assert.equal(worldClock.isPlaying(), false);
  assert.equal(worldClock.isLive(), false);
  assert.equal(worldClock.now(), end);
});

test('the speed chosen sets how fast play runs, at once while playing', async (t) => {
  const bar = mount(t);
  const now = Date.now();
  const release = worldClock.hold('test-launches');
  const unregister = worldClock.register({
    id: 'test-launches',
    coverage: () => ({ start: now - 10 * 86_400_000, end: now - 86_400_000 }),
  });
  t.after(() => {
    unregister();
    release();
  });
  await nextTick();
  const select = bar().querySelector('select.world-timeline-speed');
  assert.equal(select.value, 'real');
  assert.deepEqual(
    [...select.options].map((option) => option.value),
    ['real', 'minute', 'hour', 'day', 'week'],
  );
  select.value = 'week';
  select.dispatchEvent(new Event('change'));
  // Play runs from a time in the past (at live it does nothing).
  worldClock.seek(now - 5 * 86_400_000);
  await nextTick();
  bar().querySelector('.world-timeline-play').click();
  assert.equal(worldClock.getRate(), 604_800, 'a week a second');
  select.value = 'hour';
  select.dispatchEvent(new Event('change'));
  await nextTick();
  assert.equal(worldClock.isPlaying(), true);
  assert.equal(worldClock.getRate(), 3_600, 'changed while playing');
  select.value = 'minute';
  select.dispatchEvent(new Event('change'));
  await nextTick();
  assert.equal(worldClock.getRate(), 60, 'a minute a second');
  select.value = 'real';
  select.dispatchEvent(new Event('change'));
  await nextTick();
  assert.equal(worldClock.getRate(), 1, 'the world as it goes');
});

test('a speed chosen while weather replay steps takes playback over', async (t) => {
  const bar = mount(t);
  const at = Date.now() - 3_600_000;
  supportingLayer(t, at);
  const calls = [];
  const driver = worldClock.attachDriver({
    play() {
      calls.push('play');
      driver.driven(true, at - 600_000);
    },
    pause() {
      calls.push('pause');
      driver.driven(false);
    },
  });
  t.after(() => driver.detach());
  worldClock.play();
  await nextTick();
  assert.equal(worldClock.getState().stepping, true);
  const select = bar().querySelector('select.world-timeline-speed');
  select.value = 'hour';
  select.dispatchEvent(new Event('change'));
  await nextTick();
  assert.deepEqual(calls, ['play', 'pause']);
  assert.equal(worldClock.getState().stepping, false);
  assert.equal(worldClock.isPlaying(), true);
  assert.equal(worldClock.getRate(), 3_600);
  assert.equal(worldClock.now(), at - 600_000, 'on from where it was');
  elapse(100);
  assert.equal(worldClock.now(), at - 600_000 + 3_600 * 100, 'an hour a second');
  worldClock.pause();
});

test('paused just before the end, play carries on rather than restarting', async (t) => {
  const bar = mount(t);
  const now = Date.now();
  const end = now + 86_400_000;
  const release = worldClock.hold('test-ahead');
  const unregister = worldClock.register({
    id: 'test-ahead',
    coverage: () => ({ start: now - 86_400_000, end }),
  });
  t.after(() => {
    unregister();
    release();
  });
  await nextTick();
  worldClock.seek(end - 4_000);
  await nextTick();
  bar().querySelector('.world-timeline-play').click();
  elapse(1_000);
  worldClock.pause();
  assert.equal(worldClock.now(), end - 3_000, 'on from there, not back to the start');
});

test('the track zooms around the handle, follows it, and shows it all again', async (t) => {
  const bar = mount(t);
  const now = Date.now();
  const start = now - 26 * 86_400_000;
  const release = worldClock.hold('test-launches');
  const unregister = worldClock.register({
    id: 'test-launches',
    // A month of launches and three hours of lightning, sharing one track.
    coverage: () => ({
      start,
      end: now,
      marks: [start, now - 3 * 3_600_000, now - 2 * 3_600_000, now - 3_600_000],
    }),
  });
  t.after(() => {
    unregister();
    release();
  });
  await nextTick();
  const track = bar().querySelector('.world-timeline-track');
  const input = bar().querySelector('input[type=range]');
  const length = () => Number(input.max) - Number(input.min);
  const full = length();
  assert.equal(bar().querySelectorAll('.world-timeline-tick').length, 4);

  // Live, the handle is at the end: zooming in keeps the view on now.
  for (let i = 0; i < 10; i++) {
    track.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, cancelable: true }));
    await nextTick();
  }
  assert.ok(length() < full / 100, 'zoomed in');
  assert.ok(Number(input.max) >= now, 'still ending at now');
  assert.equal(track.classList.contains('is-zoomed'), true);
  assert.equal(bar().querySelectorAll('.world-timeline-tick').length, 3, 'only the ticks in view');

  // A seek off the view takes the view along.
  worldClock.seek(start + 86_400_000);
  await nextTick();
  assert.ok(Number(input.min) <= start + 86_400_000 && Number(input.max) >= start + 86_400_000);
  assert.ok(length() < full / 100, 'at the same zoom');

  // Minus widens, zero and a double-click show it all.
  input.dispatchEvent(new KeyboardEvent('keydown', { key: '-' }));
  await nextTick();
  input.dispatchEvent(new KeyboardEvent('keydown', { key: '0' }));
  await nextTick();
  assert.ok(Math.abs(length() - full) < 1_000, 'all of it');
  input.dispatchEvent(new KeyboardEvent('keydown', { key: '+' }));
  await nextTick();
  assert.ok(length() < full);
  track.dispatchEvent(new MouseEvent('dblclick'));
  await nextTick();
  assert.equal(track.classList.contains('is-zoomed'), false);
});

test('zoomed, a scrub near now stays off live, and the view keeps a still handle', async (t) => {
  const bar = mount(t);
  const now = Date.now();
  const start = now - 26 * 86_400_000;
  let end = now;
  const release = worldClock.hold('test-launches');
  const unregister = worldClock.register({
    id: 'test-launches',
    coverage: () => ({ start, end, marks: [start, now - 3_600_000] }),
  });
  t.after(() => {
    unregister();
    release();
  });
  await nextTick();
  const track = bar().querySelector('.world-timeline-track');
  const input = bar().querySelector('input[type=range]');
  // Ten notches of a line-mode wheel, as Firefox sends them.
  for (let i = 0; i < 10; i++) {
    track.dispatchEvent(new WheelEvent('wheel', { deltaY: -12, deltaMode: 1, cancelable: true }));
    await nextTick();
  }
  assert.ok(Number(input.max) - Number(input.min) < 6 * 3_600_000, 'lines zoom like pixels');

  // Twenty minutes back is near now on a month, not on a few hours.
  input.value = String(now - 20 * 60_000);
  input.dispatchEvent(new Event('input'));
  await nextTick();
  assert.equal(worldClock.isLive(), false);
  assert.ok(Math.abs(worldClock.now() - (now - 20 * 60_000)) < 1_000);

  // The span running on past the paused handle takes the view back to it.
  end = now + 86_400_000;
  worldClock.coverageChanged();
  await nextTick();
  const at = worldClock.now();
  assert.ok(Number(input.min) <= at && Number(input.max) >= at, 'handle in view');

  // With a modifier, plus is the browser's zoom.
  const browserZoom = new KeyboardEvent('keydown', { key: '+', ctrlKey: true, cancelable: true });
  input.dispatchEvent(browserZoom);
  assert.equal(browserZoom.defaultPrevented, false);

  // A double-click puts back the time its first press moved.
  track.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1 }));
  track.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));
  input.value = String(at - 3_600_000);
  input.dispatchEvent(new Event('input'));
  track.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  await nextTick();
  assert.equal(track.classList.contains('is-zoomed'), false);
  assert.ok(Math.abs(worldClock.now() - at) < 1_000, 'time as it was');
});

test('the track drags along, a tap goes to its time, and the handle waits off it', async (t) => {
  const bar = mount(t);
  const now = Date.now();
  const start = now - 26 * 86_400_000;
  const release = worldClock.hold('test-launches');
  const unregister = worldClock.register({
    id: 'test-launches',
    coverage: () => ({ start, end: now, marks: [start] }),
  });
  t.after(() => {
    unregister();
    release();
  });
  await nextTick();
  const track = bar().querySelector('.world-timeline-track');
  const input = bar().querySelector('input[type=range]');
  // A 1000 px track from x = 0.
  Object.defineProperty(track, 'clientWidth', { value: 1_000 });
  track.getBoundingClientRect = () => ({ left: 0, width: 1_000, top: 0, height: 24 });
  const press = (type, clientX, pointerId = 1) =>
    track.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX, pointerId }));
  const view = () => ({ min: Number(input.min), max: Number(input.max) });

  // All of it shown, a tap goes to the time under it.
  press('pointerdown', 500);
  press('pointerup', 500);
  await nextTick();
  const middle = start + (now - start) / 2;
  assert.ok(Math.abs(worldClock.now() - middle) < 60_000, 'went to the middle');

  // Zoomed to a day around it, dragging right by half the track goes back half a day.
  for (let i = 0; i < 6; i++) {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: '+' }));
    await nextTick();
  }
  const before = view();
  const day = before.max - before.min;
  press('pointerdown', 600, 2);
  press('pointermove', 700, 2);
  press('pointermove', 1_100, 2);
  press('pointerup', 1_100, 2);
  await nextTick();
  assert.ok(Math.abs(view().max - (before.max - day / 2)) < 1_000, 'dragged half a view');
  assert.ok(Math.abs(worldClock.now() - middle) < 60_000, 'a drag leaves the time');

  // Dragged off the handle, it waits unseen at the edge; a sideways swipe drags too.
  track.dispatchEvent(new WheelEvent('wheel', { deltaX: -2_000, deltaY: 0, cancelable: true }));
  await nextTick();
  assert.ok(view().max < worldClock.now(), 'the handle is past the view');
  assert.equal(input.classList.contains('is-off-view'), true);
  // Moving the time takes the view back to it.
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp' }));
  await nextTick();
  assert.equal(input.classList.contains('is-off-view'), false);
});

test('a pinch measures from where the fingers are, and a lifted finger ends it', async (t) => {
  const bar = mount(t);
  const now = Date.now();
  const start = now - 26 * 86_400_000;
  const release = worldClock.hold('test-launches');
  const unregister = worldClock.register({
    id: 'test-launches',
    coverage: () => ({ start, end: now, marks: [start] }),
  });
  t.after(() => {
    unregister();
    release();
  });
  await nextTick();
  const track = bar().querySelector('.world-timeline-track');
  const input = bar().querySelector('input[type=range]');
  Object.defineProperty(track, 'clientWidth', { value: 1_000 });
  track.getBoundingClientRect = () => ({ left: 0, width: 1_000, top: 0, height: 24 });
  const on = (target, type, clientX, pointerId) =>
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX, pointerId }));
  const length = () => Number(input.max) - Number(input.min);
  for (let i = 0; i < 4; i++) {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: '+' }));
    await nextTick();
  }
  const before = length();
  // A finger on the handle moves before the second comes down.
  on(input, 'pointerdown', 300, 1);
  on(input, 'pointermove', 500, 1);
  on(track, 'pointerdown', 700, 2);
  on(input, 'pointermove', 500, 1);
  await nextTick();
  assert.ok(Math.abs(length() - before) < 1_000, 'no zoom from a stale finger');
  on(track, 'pointermove', 900, 2);
  await nextTick();
  assert.ok(length() < before, 'spread apart, it zooms in');
  // One finger up: the other moving does nothing, and throws nothing.
  const zoomedTo = length();
  on(track, 'pointerup', 900, 2);
  on(input, 'pointermove', 100, 1);
  await nextTick();
  assert.ok(Math.abs(length() - zoomedTo) < 1_000);
  on(input, 'pointercancel', 100, 1);
});

test('a tick shows its label on hover, and a tap by it goes to its mark', async (t) => {
  const bar = mount(t);
  const now = Date.now();
  const start = now - 10 * 86_400_000;
  // Ticks a fifth and seven tenths along a 1000 px track.
  const launch = start + (now - start) * 0.2;
  const quake = start + (now - start) * 0.7;
  const release = worldClock.hold('test-launches');
  const unregister = worldClock.register({
    id: 'test-launches',
    coverage: () => ({
      start,
      end: now,
      marks: [
        start,
        { time: launch, label: 'GAUNTLET PAYLOAD', id: 'l1', kind: 'launch' },
        { time: quake, label: 'M6.4 · Fiji', kind: 'earthquake' },
      ],
    }),
  });
  t.after(() => {
    unregister();
    release();
  });
  await nextTick();
  const track = bar().querySelector('.world-timeline-track');
  const input = bar().querySelector('input[type=range]');
  Object.defineProperty(track, 'clientWidth', { value: 1_000 });
  track.getBoundingClientRect = () => ({ left: 0, width: 1_000, top: 0, height: 24 });
  const press = (type, clientX, pointerId = 1) =>
    track.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX, pointerId }));
  const tip = () => bar().querySelector('.world-timeline-mark-label');
  assert.equal(bar().querySelectorAll('.world-timeline-tick').length, 3, 'ticks stay ticks');
  assert.equal(tip()?.textContent ?? null, null);

  // Hovering within 6 px of a tick shows its label, in place of the track's hint.
  press('pointermove', 205);
  await nextTick();
  assert.equal(tip()?.textContent, 'GAUNTLET PAYLOAD');
  assert.equal(track.hasAttribute('title'), false);
  press('pointermove', 698);
  await nextTick();
  assert.equal(tip()?.textContent, 'M6.4 · Fiji');
  // Further off, or on a tick with no label, nothing shows.
  press('pointermove', 690);
  await nextTick();
  assert.equal(tip()?.textContent ?? null, null);
  assert.equal(track.hasAttribute('title'), true);
  press('pointermove', 2);
  await nextTick();
  assert.equal(tip()?.textContent ?? null, null, 'an unlabelled mark has no label');
  press('pointermove', 205);
  track.dispatchEvent(new PointerEvent('pointerleave', { clientX: 1_100, pointerId: 1 }));
  await nextTick();
  assert.equal(tip()?.textContent ?? null, null, 'leaving the track hides it');

  // A tap by a tick goes to its mark exactly; elsewhere, to the time there.
  press('pointerdown', 704);
  press('pointerup', 704);
  await nextTick();
  assert.equal(worldClock.now(), quake);
  assert.match(input.getAttribute('aria-valuetext'), / · M6\.4 · Fiji$/);
  press('pointerdown', 500);
  press('pointerup', 500);
  await nextTick();
  const middle = start + (now - start) / 2;
  assert.ok(Math.abs(worldClock.now() - middle) < 60_000, 'went to the middle');
  assert.notEqual(worldClock.now(), quake);
  assert.match(input.getAttribute('aria-valuetext'), /UTC$/, 'off a mark, the time alone');
  // A drag from a tick still scrubs.
  press('pointerdown', 200);
  press('pointermove', 300);
  press('pointerup', 300);
  await nextTick();
  assert.ok(Math.abs(worldClock.now() - (start + (now - start) * 0.3)) < 60_000);

  // The arrows go to the marks and tell their labels; focused, the label shows.
  input.dispatchEvent(new Event('focus'));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
  await nextTick();
  assert.equal(worldClock.now(), launch);
  assert.match(input.getAttribute('aria-valuetext'), / · GAUNTLET PAYLOAD$/);
  assert.equal(tip()?.textContent, 'GAUNTLET PAYLOAD');
  input.dispatchEvent(new Event('blur'));
  await nextTick();
  assert.equal(tip()?.textContent ?? null, null);
});

test('the pointer shows the nearer of two ticks within 6 px, and a zoom or a pan clears it', async (t) => {
  const bar = mount(t);
  const now = Date.now();
  const start = now - 10 * 86_400_000;
  // Two ticks 8 px apart on a 1000 px track, at 200 and 208 px.
  const first = start + (now - start) * 0.2;
  const second = start + (now - start) * 0.208;
  const release = worldClock.hold('test-launches');
  const unregister = worldClock.register({
    id: 'test-launches',
    coverage: () => ({
      start,
      end: now,
      marks: [
        { time: first, label: 'FIRST', kind: 'launch' },
        { time: second, label: 'SECOND', kind: 'launch' },
      ],
    }),
  });
  t.after(() => {
    unregister();
    release();
  });
  await nextTick();
  const track = bar().querySelector('.world-timeline-track');
  Object.defineProperty(track, 'clientWidth', { value: 1_000 });
  track.getBoundingClientRect = () => ({ left: 0, width: 1_000, top: 0, height: 24 });
  const pointer = (type, clientX) =>
    track.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX, pointerId: 1 }));
  const tip = () => bar().querySelector('.world-timeline-mark-label');
  // Where the first tick sits now, in px along the track.
  const firstAt = () =>
    Number.parseFloat(bar().querySelector('.world-timeline-tick').style.left) * 10;
  // The handle between them, so a zoom keeps both in view.
  worldClock.seek((first + second) / 2);
  await nextTick();
  pointer('pointermove', 203);
  await nextTick();
  assert.equal(tip()?.textContent, 'FIRST');
  pointer('pointermove', 205);
  await nextTick();
  assert.equal(tip()?.textContent, 'SECOND', 'the nearer of the two');

  // A wheel zoom moves the ticks from under the pointer: the label goes.
  track.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, cancelable: true }));
  await nextTick();
  assert.equal(track.classList.contains('is-zoomed'), true);
  assert.equal(tip()?.textContent ?? null, null, 'a zoom clears the label');
  // So does a pan, by wheel or by drag.
  pointer('pointermove', firstAt());
  await nextTick();
  assert.equal(tip()?.textContent, 'FIRST');
  track.dispatchEvent(
    new WheelEvent('wheel', { deltaY: 40, shiftKey: true, cancelable: true }),
  );
  await nextTick();
  assert.equal(tip()?.textContent ?? null, null, 'a pan clears the label');

  // A tap between them goes to the nearer mark.
  track.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  await nextTick();
  assert.equal(track.classList.contains('is-zoomed'), false);
  pointer('pointerdown', 205);
  pointer('pointerup', 205);
  await nextTick();
  assert.equal(worldClock.now(), second, 'a tap goes to the nearer mark');
});

test('the speed shown follows the world clock, and Play runs at its rate', async (t) => {
  const bar = mount(t);
  const now = Date.now();
  const release = worldClock.hold('test-launches');
  const unregister = worldClock.register({
    id: 'test-launches',
    coverage: () => ({ start: now - 10 * 86_400_000, end: now - 86_400_000 }),
  });
  t.after(() => {
    unregister();
    release();
  });
  await nextTick();
  const select = () => bar().querySelector('select.world-timeline-speed');
  assert.equal(select().value, 'real');
  // A host sets the rate: the selector shows it.
  worldClock.setRate(86_400);
  await nextTick();
  assert.equal(select().value, 'day');
  // A rate not offered shows as the nearest offered speed, and Play keeps it.
  worldClock.setRate(5_000);
  await nextTick();
  assert.equal(select().value, 'hour');
  // Play runs from a time in the past (at live it does nothing).
  worldClock.seek(now - 5 * 86_400_000);
  await nextTick();
  bar().querySelector('.world-timeline-play').click();
  assert.equal(worldClock.isPlaying(), true);
  assert.equal(worldClock.getRate(), 5_000, 'Play runs at the clock\'s own rate');
  worldClock.pause();
  // Chosen on the selector while paused, the clock takes it at once.
  select().value = 'week';
  select().dispatchEvent(new Event('change'));
  await nextTick();
  assert.equal(worldClock.getRate(), 604_800);
  assert.equal(select().value, 'week');
});
