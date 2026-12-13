import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LAYER_RESTORE_ORIGINS,
  LAYER_STATE_REGISTRY,
  SMART_LAYER_ORIGIN,
} from '../data/layerState.js';
import { LayerStateCoordinator } from '../data/layerStateCoordinator.js';
import { LayerLifecycle } from '../data/lifecycle.js';
import { createCameraEvents } from '../render/camera/events.js';
import { LayerBindings } from '../ui/layerBindings.js';
import {
  ENABLE_DISSOLVE_MS,
  ENABLE_WAVE_STAGGER_MS,
  RETIRE_DISSOLVE_MS,
  createSmartLayersController,
} from './controller.js';
import {
  LAYER_POLICY,
  LONG_DWELL_MS,
  PROBE_TIMEOUT_MS,
  RETRY_BACKOFF_MS,
  RETRY_COOLDOWN_MS,
  SETTLE_MS,
  TIME_SETTLE_MS,
} from './policy.js';

const BOSTON = { lat: 42.36, lon: -71.06 };
/** Sufficient to drain concurrent light/warm enable waves without reaching LONG_DWELL_MS. */
const WAVE_SETTLE_MS = ENABLE_WAVE_STAGGER_MS * 6;

function fakeTimers() {
  let now = 1_000;
  let nextId = 1;
  const tasks = new Map();
  return {
    timers: {
      now: () => now,
      setTimeout(fn, ms) {
        const id = nextId++;
        tasks.set(id, { fn, at: now + Math.max(0, ms) });
        return id;
      },
      clearTimeout(id) {
        tasks.delete(id);
      },
    },
    pendingCount: () => tasks.size,
    async advance(ms) {
      // Drain microtasks queued before time advances, matching JS event-loop order.
      for (let i = 0; i < 20; i++) await Promise.resolve();
      const target = now + ms;
      while (true) {
        let earliest = null;
        for (const [id, task] of tasks) {
          if (task.at <= target && (!earliest || task.at < earliest.at)) {
            earliest = { id, ...task };
          }
        }
        if (!earliest) break;
        now = earliest.at;
        tasks.delete(earliest.id);
        earliest.fn();
        for (let i = 0; i < 20; i++) await Promise.resolve();
      }
      now = target;
      for (let i = 0; i < 20; i++) await Promise.resolve();
    },
  };
}

function fakeManager({
  enabled = [],
  failIds = new Set(),
  camerasNear = true,
  cctvLoadImmediate = true,
} = {}) {
  const rows = new Map();
  for (const id of Object.keys(LAYER_POLICY)) {
    rows.set(id, {
      id,
      enabled: enabled.includes(id),
      lifecycleState: 'idle',
      showInTogglePanel: true,
      stats: { lastUpdate: 1 },
    });
  }
  const reqListeners = new Set();
  const listeners = new Set();
  const calls = [];
  let nearState = camerasNear;
  const cctvMod = {
    hasCamerasNear: () => nearState,
  };
  const layers = new Map([['cctv', { module: cctvMod }]]);

  return {
    calls,
    setCamerasNear(val) {
      nearState = val;
    },
    emitChange(change) {
      for (const fn of [...listeners]) fn(change);
    },
    manager: {
      layers,
      getAll: () => [...rows.values()].map((r) => ({ ...r })),
      isEnabled: (id) => Boolean(rows.get(id)?.enabled),
      subscribeVisibilityRequests(fn) {
        reqListeners.add(fn);
        return () => reqListeners.delete(fn);
      },
      subscribe(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      async setEnabled(id, next, { origin = 'user' } = {}) {
        calls.push({ id, enabled: next, origin });
        for (const fn of [...reqListeners]) {
          fn({
            type: 'visibility-requested',
            layerId: id,
            enabled: next,
            origin,
          });
        }
        if (next && failIds.has(id)) {
          for (const fn of [...listeners]) {
            fn({
              type: 'visibility-failed',
              layerId: id,
              enabled: true,
              origin,
            });
          }
          return false;
        }
        const row = rows.get(id);
        if (row) row.enabled = Boolean(next);
        if (id === 'cctv' && next && cctvLoadImmediate && nearState === null) {
          nearState = true;
        }
        for (const fn of [...listeners]) {
          fn({
            type: 'visibility',
            layerId: id,
            enabled: Boolean(next),
            origin,
          });
        }
        return true;
      },
    },
  };
}

function fakeCamera(initialPose = { ...BOSTON, height: 23_000_000 }) {
  let pose = { ...initialPose };
  const listeners = new Map();
  return {
    camera: {
      flying: false,
      pose: () => ({ ...pose }),
      viewRectangle: () => null,
      on(event, cb) {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event).add(cb);
        return () => listeners.get(event)?.delete(cb);
      },
    },
    setPose(nextPose) {
      pose = { ...pose, ...nextPose };
    },
    moveTo(nextPose, event = 'changed') {
      pose = { ...pose, ...nextPose };
      for (const cb of [...(listeners.get(event) || [])]) cb();
    },
    emit(event) {
      for (const cb of [...(listeners.get(event) || [])]) cb();
    },
  };
}

function fakeClock() {
  let live = true;
  let simNow = 10_000_000;
  let wall = 10_000_000;
  const listeners = new Set();
  return {
    clock: {
      isLive: () => live,
      now: () => simNow,
      wallNow: () => wall,
      subscribe(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    },
    setReplay(backMs) {
      live = false;
      simNow = wall - backMs;
      for (const fn of [...listeners]) fn();
    },
    setLive() {
      live = true;
      simNow = wall;
      for (const fn of [...listeners]) fn();
    },
  };
}

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    map,
  };
}

test('cold start adopts startLayers with no transition, and nothing runs before 1300 ms quiet', async () => {
  const { timers, advance } = fakeTimers();
  const fm = fakeManager({
    enabled: [
      'flights',
      'military',
      'satellites',
      'ais-live-vessels',
      'weather-cyclones',
      'local-firms',
    ],
  });
  const fc = fakeCamera({ ...BOSTON, height: 23_000_000 });
  const transitions = [];

  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: [
      'flights',
      'military',
      'satellites',
      'ais-live-vessels',
      'weather-cyclones',
      'local-firms',
    ],
  });
  ctrl.subscribe((e) => {
    if (e.type === 'transition') transitions.push(e.transition);
  });

  assert.deepEqual(ctrl.getState().autoActiveIds.sort(), [
    'ais-live-vessels',
    'flights',
    'local-firms',
    'military',
    'satellites',
    'weather-cyclones',
  ]);
  await advance(SETTLE_MS);
  assert.equal(fm.calls.length, 0, 'start settle at G0 makes no calls');
  assert.equal(transitions.length, 0, 'start settle emits no toast');

  // Zoom to G1 (3,500 km): nothing before 1300 ms; activity at 1299 ms restarts wait.
  fc.moveTo({ height: 3_500_000 });
  await advance(1299);
  assert.equal(fm.calls.length, 0);
  fc.moveTo({ height: 3_490_000 });
  await advance(1299);
  assert.equal(fm.calls.length, 0);
  await advance(1);
  assert.deepEqual(fm.calls, [
    { id: 'earthquakes', enabled: true, origin: SMART_LAYER_ORIGIN },
  ]);
  await advance(ENABLE_WAVE_STAGGER_MS * 2);
  assert.deepEqual(fm.calls, [
    { id: 'earthquakes', enabled: true, origin: SMART_LAYER_ORIGIN },
    { id: 'fire-perimeters', enabled: true, origin: SMART_LAYER_ORIGIN },
    { id: 'weather-lightning', enabled: true, origin: SMART_LAYER_ORIGIN },
  ]);
  assert.equal(transitions.length, 1);
  assert.deepEqual(transitions[0].enabled, [
    'earthquakes',
    'fire-perimeters',
    'weather-lightning',
  ]);
  ctrl.destroy();
});

test('Cameras arrive with the first settle at District, in one notice, with no second wave at 2600 ms', async () => {
  const { timers, advance } = fakeTimers();
  const fm = fakeManager({
    enabled: ['flights', 'satellites', 'ais-live-vessels'],
    camerasNear: true,
  });
  const fc = fakeCamera({ ...BOSTON, height: 23_000_000 });
  const transitions = [];

  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
  });
  ctrl.subscribe((e) => {
    if (e.type === 'transition') {
      transitions.push(e.transition);
      ctrl.notifyToastShown(e.transition.id);
    }
  });
  await advance(SETTLE_MS + WAVE_SETTLE_MS);

  // Zoom straight to G6 (5 km): Cameras come with the first settle (1300 ms).
  fc.moveTo({ height: 5_000 });
  await advance(SETTLE_MS - 1);
  assert.equal(fm.manager.isEnabled('cctv'), false);
  await advance(1);
  assert.equal(fm.manager.isEnabled('satellites'), false);
  assert.equal(fm.manager.isEnabled('cctv'), true);
  await advance(WAVE_SETTLE_MS);
  assert.equal(fm.manager.isEnabled('traffic'), true);
  assert.equal(fm.manager.isEnabled('cctv'), true);
  assert.equal(transitions.length, 1);
  assert.ok(transitions[0].enabled.includes('cctv'));
  assert.ok(transitions[0].retired.includes('satellites'));
  // Cameras lead the layers that arrive at District.
  assert.deepEqual(transitions[0].enabled.slice(0, 2), ['cctv', 'traffic']);

  // Nothing more happens when the old long dwell would have ended.
  const callsAfterSettle = fm.calls.length;
  await advance(LONG_DWELL_MS);
  assert.equal(transitions.length, 1);
  assert.equal(fm.calls.length, callsAfterSettle);
  ctrl.destroy();
});

test('user OFF locks off, user ON locks on, pin removes AUTO chip, and Undo reverses with user origin', async () => {
  const { timers, advance } = fakeTimers();
  const fm = fakeManager({
    enabled: ['flights', 'satellites', 'ais-live-vessels'],
  });
  const fc = fakeCamera({ ...BOSTON, height: 23_000_000 });
  const hostEvents = [];

  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    host: { onEvent: (e) => hostEvents.push(e) },
  });
  await advance(SETTLE_MS);

  // Zoom to G1 → earthquakes enabled automatically.
  fc.moveTo({ height: 3_500_000 });
  await advance(SETTLE_MS + WAVE_SETTLE_MS);
  assert.equal(ctrl.isAuto('earthquakes'), true);

  // User turns earthquakes OFF → locked off, does not come back on next settle.
  await fm.manager.setEnabled('earthquakes', false, { origin: 'user' });
  assert.equal(ctrl.isAuto('earthquakes'), false);
  assert.ok(ctrl.getState().sessionLockedOff.includes('earthquakes'));
  assert.ok(
    hostEvents.some(
      (e) =>
        e.name === 'smart_layers.layer_locked' &&
        e.layerId === 'earthquakes' &&
        e.enabled === false &&
        e.surface === 'row',
    ),
  );
  fc.moveTo({ height: 3_400_000 });
  await advance(SETTLE_MS);
  assert.equal(fm.manager.isEnabled('earthquakes'), false);

  // Pin satellites → stays on, no longer auto, survives zoom to G3.
  await ctrl.pin('satellites');
  assert.equal(ctrl.isAuto('satellites'), false);
  assert.ok(ctrl.getState().sessionLockedOn.includes('satellites'));
  assert.ok(
    hostEvents.some(
      (e) =>
        e.name === 'smart_layers.layer_locked' &&
        e.layerId === 'satellites' &&
        e.enabled === true &&
        e.surface === 'chip',
    ),
  );

  // Zoom to G3: satellites stays ON (locked), weather-radar + rail turn on
  // (fire-perimeters already arrived at Continental).
  fc.moveTo({ height: 500_000 });
  await advance(SETTLE_MS + WAVE_SETTLE_MS);
  assert.equal(fm.manager.isEnabled('satellites'), true);
  assert.equal(fm.manager.isEnabled('weather-radar'), true);
  assert.equal(fm.manager.isEnabled('rail'), true);
  assert.equal(fm.manager.isEnabled('fire-perimeters'), true);

  // Undo turns off Regional's additions (weather-radar and rail) with origin 'user' and locks them off.
  fm.calls.length = 0;
  const locksBeforeUndo = hostEvents.filter(
    (e) => e.name === 'smart_layers.layer_locked',
  ).length;
  await ctrl.undo();
  assert.equal(fm.manager.isEnabled('weather-radar'), false);
  assert.equal(fm.manager.isEnabled('rail'), false);
  assert.ok(fm.calls.every((c) => c.origin === 'user'));
  assert.equal(
    hostEvents.filter((e) => e.name === 'smart_layers.layer_locked').length,
    locksBeforeUndo,
    'Undo suppresses per-layer lock telemetry',
  );
  assert.ok(hostEvents.some((e) => e.name === 'smart_layers.undone'));
  ctrl.destroy();
});

test('scene-origin OFF removes ownership without locking; pause suppresses changes and resumes silently', async () => {
  const { timers, advance } = fakeTimers();
  const fm = fakeManager({
    enabled: ['flights', 'satellites', 'ais-live-vessels'],
  });
  const fc = fakeCamera({ ...BOSTON, height: 23_000_000 });
  let isPaused = false;
  const transitions = [];

  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    paused: () => isPaused,
    startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
  });
  ctrl.subscribe((e) => {
    if (e.type === 'transition') transitions.push(e.transition);
  });
  await advance(SETTLE_MS);

  // Pause (e.g. Stories mode), scene turns off flights.
  isPaused = true;
  ctrl.syncPause();
  await fm.manager.setEnabled('flights', false, { origin: 'scene' });
  assert.equal(ctrl.isAuto('flights'), false);
  assert.equal(ctrl.getState().sessionLockedOff.includes('flights'), false);

  fc.moveTo({ height: 3_500_000 });
  await advance(5_000);
  assert.equal(
    fm.manager.isEnabled('earthquakes'),
    false,
    'nothing changes while paused',
  );

  // Resume: reconciles and evaluates silently (no toast).
  isPaused = false;
  ctrl.syncPause();
  await advance(SETTLE_MS + WAVE_SETTLE_MS);
  assert.equal(fm.manager.isEnabled('flights'), true);
  assert.equal(fm.manager.isEnabled('earthquakes'), true);
  assert.equal(transitions.length, 0, 'resume emits no toast');
  ctrl.destroy();
});

test('fresh share link starts dormant until band changes and never retires share layers', async () => {
  const { timers, advance } = fakeTimers();
  const fm = fakeManager({ enabled: ['earthquakes', 'satellites'] });
  const fc = fakeCamera({ ...BOSTON, height: 500_000 });
  const transitions = [];

  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    hasShareState: () => true,
  });
  ctrl.subscribe((e) => {
    if (e.type === 'transition') transitions.push(e.transition);
  });

  assert.equal(ctrl.getState().phase, 'dormant');
  assert.deepEqual(ctrl.getState().autoActiveIds, []);
  await advance(SETTLE_MS);
  // First settle records baseline G3 without touching layers.
  assert.equal(ctrl.getState().phase, 'dormant');
  assert.equal(ctrl.getState().band, 3);
  assert.equal(fm.calls.length, 0);

  // Panning within G3 stays dormant.
  fc.moveTo({ lat: 42.4, height: 500_000 });
  await advance(SETTLE_MS);
  assert.equal(ctrl.getState().phase, 'dormant');
  assert.equal(fm.calls.length, 0);

  // Zooming to G5 wakes Smart Layers, adds G5 layers, keeps share-restored satellites & earthquakes.
  fc.moveTo({ height: 25_000 });
  await advance(SETTLE_MS + WAVE_SETTLE_MS);
  assert.equal(ctrl.getState().phase, 'active');
  assert.equal(
    fm.manager.isEnabled('satellites'),
    true,
    'share layer never retired',
  );
  assert.equal(
    fm.manager.isEnabled('earthquakes'),
    true,
    'share layer never retired',
  );
  assert.equal(fm.manager.isEnabled('transit'), true);
  assert.equal(transitions.length, 1);
  ctrl.destroy();
});

test('time flip applies after 1500 ms and cancels if returned to live sooner', async () => {
  const { timers, advance } = fakeTimers();
  const fm = fakeManager({
    enabled: ['flights', 'satellites', 'ais-live-vessels'],
  });
  const fc = fakeCamera({ ...BOSTON, height: 23_000_000 });
  const fclk = fakeClock();
  const transitions = [];

  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    clock: fclk.clock,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    host: { timeCapable: (id) => id === 'satellites' },
  });
  ctrl.subscribe((e) => {
    if (e.type === 'transition') transitions.push(e.transition);
  });
  await advance(SETTLE_MS);

  // Quick scrub back and forth inside 1500 ms changes nothing.
  fclk.setReplay(3_600_000);
  await advance(1_000);
  fclk.setLive();
  await advance(2_000);
  assert.equal(fm.manager.isEnabled('flights'), true);
  assert.equal(transitions.length, 0);

  // Held scrub for 1500 ms turns off live-only owned layers.
  fclk.setReplay(3_600_000);
  await advance(TIME_SETTLE_MS - 1);
  assert.equal(fm.manager.isEnabled('flights'), true);
  await advance(1);
  assert.equal(fm.manager.isEnabled('flights'), false);
  assert.equal(fm.manager.isEnabled('ais-live-vessels'), false);
  assert.equal(fm.manager.isEnabled('satellites'), true);
  assert.equal(transitions.length, 1);
  assert.deepEqual(transitions[0].lead, { kind: 'time', timeMode: 'replay' });
  ctrl.destroy();
});

test('selected layer is never retired, failed enable cools down, switch off/on and exportSession round-trip', async () => {
  const { timers, advance } = fakeTimers();
  const fm = fakeManager({
    enabled: ['flights', 'satellites', 'ais-live-vessels'],
    failIds: new Set(['fire-perimeters']),
  });
  const fc = fakeCamera({ ...BOSTON, height: 23_000_000 });
  let selected = 'satellites';

  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    selectionLayerId: () => selected,
    startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
  });
  await advance(SETTLE_MS);

  // Zoom to G3: satellites stays because it owns selection; fire-perimeters fails and cools down.
  fc.moveTo({ height: 500_000 });
  await advance(SETTLE_MS + WAVE_SETTLE_MS);
  assert.equal(fm.manager.isEnabled('satellites'), true);
  const perimeterAttempts = fm.calls.filter(
    (c) => c.id === 'fire-perimeters',
  ).length;
  assert.equal(perimeterAttempts, 1);

  // Another pan settle inside cooldown does not retry fire-perimeters.
  fc.moveTo({ lat: 42.4, height: 500_000 });
  await advance(SETTLE_MS + WAVE_SETTLE_MS);
  assert.equal(
    fm.calls.filter((c) => c.id === 'fire-perimeters').length,
    1,
    'cooldown suppresses retry',
  );

  // Switch off cancels timers and drops chips while keeping layers on.
  ctrl.setEnabled(false);
  assert.equal(ctrl.getState().enabled, false);
  assert.deepEqual(ctrl.getState().autoActiveIds, []);
  assert.equal(fm.manager.isEnabled('flights'), true);

  // Switch back on re-adopts and evaluates immediately.
  selected = null;
  ctrl.setEnabled(true);
  await advance(WAVE_SETTLE_MS);
  assert.equal(ctrl.getState().enabled, true);
  assert.equal(fm.manager.isEnabled('satellites'), false);

  // exportSession round-trips locks into a new controller (renderer switch).
  await fm.manager.setEnabled('weather-radar', false, { origin: 'user' });
  const exported = ctrl.exportSession();
  ctrl.destroy();

  const fm2 = fakeManager({ enabled: ['flights', 'ais-live-vessels'] });
  const ctrl2 = createSmartLayersController({
    manager: fm2.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    hasShareState: () => true,
    host: { session: exported },
  });
  assert.equal(ctrl2.getState().phase, 'active', 'session skips dormant');
  assert.ok(ctrl2.getState().sessionLockedOff.includes('weather-radar'));
  await advance(SETTLE_MS);
  assert.equal(fm2.manager.isEnabled('weather-radar'), false);
  ctrl2.destroy();
});

test('Cameras probe announces only when cameras are near and retires silently otherwise', async () => {
  // Case 1: cameras near after load -> announced.
  {
    const { timers, advance } = fakeTimers();
    const fm = fakeManager({
      enabled: ['flights', 'ais-live-vessels'],
      camerasNear: null,
      cctvLoadImmediate: false,
    });
    const fc = fakeCamera({ ...BOSTON, height: 5_000 });
    const transitions = [];
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'ais-live-vessels'],
    });
    ctrl.subscribe((e) => {
      if (e.type === 'transition') {
        transitions.push(e.transition);
        ctrl.notifyToastShown(e.transition.id);
      }
    });
    await advance(SETTLE_MS); // start settle at G6
    fc.moveTo({ height: 4_500 });
    await advance(SETTLE_MS); // the first settle starts the probe
    assert.equal(fm.manager.isEnabled('cctv'), true);
    const beforeProbeResolve = transitions.length;
    fm.setCamerasNear(true);
    fm.emitChange({ type: 'data-updated', layerId: 'cctv' });
    await advance(10);
    assert.equal(transitions.length, beforeProbeResolve + 1);
    assert.ok(transitions.at(-1).enabled.includes('cctv'));
    ctrl.destroy();
  }

  // Case 2: probe times out with no cameras -> silently retired, never announced.
  {
    const { timers, advance } = fakeTimers();
    const fm = fakeManager({
      enabled: ['flights', 'ais-live-vessels'],
      camerasNear: null,
      cctvLoadImmediate: false,
    });
    const fc = fakeCamera({ ...BOSTON, height: 5_000 });
    const transitions = [];
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'ais-live-vessels'],
    });
    ctrl.subscribe((e) => {
      if (e.type === 'transition') transitions.push(e.transition);
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 4_500 });
    await advance(LONG_DWELL_MS);
    assert.equal(fm.manager.isEnabled('cctv'), true);
    const countBefore = transitions.length;
    await advance(PROBE_TIMEOUT_MS);
    assert.equal(fm.manager.isEnabled('cctv'), false);
    assert.equal(
      transitions.length,
      countBefore,
      'unanswered probe never announced',
    );
    ctrl.destroy();
  }
});

test('replay scrub during a camera settle respects TIME_SETTLE_MS and never mutates mid-zoom', async () => {
  const { timers, advance } = fakeTimers();
  const fm = fakeManager({
    enabled: ['flights', 'satellites', 'ais-live-vessels'],
  });
  const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
  const clock = fakeClock();
  const transitions = [];

  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    clock: clock.clock,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
  });
  ctrl.subscribe((e) => {
    if (e.type === 'transition') transitions.push(e.transition);
  });

  await advance(SETTLE_MS); // G0 live baseline

  // Zoom into G1 (starts 1300 ms camera settle) and 200 ms later briefly scrub
  // into replay, then return to live before 1500 ms.
  fc.moveTo({ height: 3_500_000 });
  await advance(200);
  clock.setReplay(3_600_000); // timeSettleTimer waits until t = 1700 ms
  await advance(SETTLE_MS - 200); // t = 1300 ms: camera settle fires while scrub < 1500 ms!
  await advance(ENABLE_WAVE_STAGGER_MS * 2); // t = 1480 ms: earthquakes wave fires, still < 1700 ms

  assert.equal(
    ctrl.getState().timeMode,
    'live',
    'camera settle must not short-circuit an unsettled replay scrub',
  );
  assert.equal(
    fm.manager.isEnabled('flights'),
    true,
    'live-only flights stays on before TIME_SETTLE_MS',
  );
  assert.equal(fm.manager.isEnabled('earthquakes'), true);

  // Return to live before TIME_SETTLE_MS elapses -> replay never triggers.
  await advance(20);
  clock.setLive();
  await advance(TIME_SETTLE_MS);
  assert.equal(ctrl.getState().timeMode, 'live');
  assert.equal(fm.manager.isEnabled('flights'), true);

  // Now scrub into replay FIRST, and start moving camera before 1500 ms elapses:
  // when 1500 ms hits while camera is still settling, defer until camera settles!
  clock.setReplay(3_600_000);
  await advance(1000);
  fc.moveTo({ height: 1_500_000 }); // camera settle won't fire until +1300 ms (t = 2300 ms)
  await advance(500); // t = 1500 ms: TIME_SETTLE_MS fires while camera is still settling
  assert.equal(
    fm.manager.isEnabled('flights'),
    true,
    'replay time flip defers while camera settle is in flight',
  );
  await advance(SETTLE_MS - 500); // t = 2300 ms: camera settles -> applies replay + G2 cleanly
  assert.equal(ctrl.getState().timeMode, 'replay');
  assert.equal(fm.manager.isEnabled('flights'), false);
  ctrl.destroy();
});

test('renderer switch restores keep-only auto layers even across a paused Stories hop', async () => {
  const { timers, advance } = fakeTimers();
  const fm1 = fakeManager({
    enabled: ['flights', 'satellites', 'ais-live-vessels'],
  });
  const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });

  const ctrl1 = createSmartLayersController({
    manager: fm1.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
  });

  await advance(SETTLE_MS); // G0
  // Descend through G3 (dwell for Active Fires + Weather Radar) down to G4 where
  // both weather-radar and local-firms are keep-only (○).
  fc.moveTo({ height: 500_000 });
  await advance(LONG_DWELL_MS);
  assert.equal(fm1.manager.isEnabled('local-firms'), true);
  assert.equal(fm1.manager.isEnabled('weather-radar'), true);

  fc.moveTo({ height: 80_000 });
  await advance(LONG_DWELL_MS);
  assert.equal(ctrl1.getState().band, 4);
  assert.equal(fm1.manager.isEnabled('local-firms'), true);
  assert.equal(fm1.manager.isEnabled('weather-radar'), true);

  // Switch Explore (renderer 1) -> Stories (renderer 2, paused the entire time).
  const session1 = ctrl1.exportSession();
  ctrl1.destroy();

  const fmStories = fakeManager({ enabled: [] });
  const ctrlStories = createSmartLayersController({
    manager: fmStories.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    paused: () => true,
    hasShareState: () => true,
    host: { session: session1 },
  });
  await advance(SETTLE_MS * 2);
  assert.equal(fmStories.manager.isEnabled('local-firms'), false);
  const session2 = ctrlStories.exportSession();
  ctrlStories.destroy();

  // Switch Stories (renderer 2) -> Explore (renderer 3, unpaused):
  // handedView carries only durable layers (not smart-enabled weather-radar / local-firms).
  const fm3 = fakeManager({ enabled: ['flights', 'ais-live-vessels'] });
  const transitions3 = [];
  const ctrl3 = createSmartLayersController({
    manager: fm3.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    hasShareState: () => true,
    startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    host: { session: session2 },
  });
  ctrl3.subscribe((e) => {
    if (e.type === 'transition') transitions3.push(e.transition);
  });

  await advance(SETTLE_MS + WAVE_SETTLE_MS);
  assert.equal(
    fm3.manager.isEnabled('weather-radar'),
    true,
    'keep-only weather-radar is restored after renderer switch',
  );
  assert.equal(
    fm3.manager.isEnabled('local-firms'),
    true,
    'keep-only local-firms is restored after renderer switch',
  );
  assert.ok(ctrl3.isAuto('weather-radar'));
  assert.ok(ctrl3.isAuto('local-firms'));
  assert.equal(transitions3.length, 0, 'renderer-switch resume is silent');
  ctrl3.destroy();
});

test('#1 continuous motion between moveStart and moveEnd never settles early and honors 500 ms moveEnd delay', async () => {
  const { timers, advance } = fakeTimers();
  const fm = fakeManager({
    enabled: ['flights', 'satellites', 'ais-live-vessels'],
  });
  const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
  });
  await advance(SETTLE_MS + WAVE_SETTLE_MS);

  // Move below `changed` threshold after `moveStart` for 2 seconds: no change!
  fc.moveTo({ height: 3_500_000 }, 'moveStart');
  await advance(2_000);
  assert.equal(
    fm.manager.isEnabled('earthquakes'),
    false,
    'never settles before moveEnd during continuous motion',
  );

  // Cesium emits moveEnd 500 ms after motion stopped -> remaining wait is 800 ms.
  fc.emit('moveEnd');
  await advance(799);
  assert.equal(fm.manager.isEnabled('earthquakes'), false);
  await advance(1);
  assert.equal(fm.manager.isEnabled('earthquakes'), true);
  ctrl.destroy();
});

test('#2 production LayerLifecycle: pausing aborts an in-flight enable before it settles ON', async () => {
  const { timers, advance } = fakeTimers();
  const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
  const manager = new LayerLifecycle({});
  let releaseInit;
  const initBlocked = new Promise((r) => {
    releaseInit = r;
  });
  let paused = false;
  const visibilityEvents = [];

  for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
    manager.register({
      id,
      name: id,
      init: () => true,
      enable: () => true,
      disable: () => true,
      update: () => true,
      getStats: () => ({ lastUpdate: 1 }),
    });
    await manager.setEnabled(id, true, { origin: LAYER_RESTORE_ORIGINS.local });
  }
  manager.register({
    id: 'earthquakes',
    name: 'Earthquakes (24h)',
    init: async () => {
      await initBlocked;
      return true;
    },
    enable: () => true,
    disable: () => true,
    update: () => true,
    getStats: () => ({ lastUpdate: 1 }),
  });
  manager.subscribe((change) => {
    if (change.type === 'visibility' && change.layerId === 'earthquakes') {
      visibilityEvents.push({ enabled: change.enabled, paused });
    }
  });

  const ctrl = createSmartLayersController({
    manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    paused: () => paused,
    startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
  });
  await advance(SETTLE_MS);

  fc.moveTo({ height: 3_500_000 });
  await advance(SETTLE_MS);
  // earthquakes init is pending; now pause before init resolves!
  paused = true;
  ctrl.syncPause();
  releaseInit();
  await advance(50);

  assert.equal(
    manager.isEnabled('earthquakes'),
    false,
    'aborted in-flight enable must not settle ON while paused',
  );
  assert.deepEqual(visibilityEvents, []);
  ctrl.destroy();
});

test('#3 one slow layer does not block the first-stage toast or Cameras', async () => {
  const { timers, advance } = fakeTimers();
  const fm = fakeManager({
    enabled: ['flights', 'satellites', 'ais-live-vessels'],
    camerasNear: true,
  });
  const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
  const transitions = [];
  let releaseTraffic;
  const trafficBlocked = new Promise((r) => {
    releaseTraffic = r;
  });
  const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
  fm.manager.setEnabled = async (id, next, opts) => {
    if (id === 'traffic' && next) {
      await trafficBlocked;
    }
    return origSetEnabled(id, next, opts);
  };

  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
  });
  ctrl.subscribe((e) => {
    if (e.type === 'transition') {
      transitions.push(e.transition);
      ctrl.notifyToastShown(e.transition.id);
    }
  });
  await advance(SETTLE_MS);

  // Descend directly to 5 km (G6): satellites retires, traffic hangs, and
  // transit and Cameras finish at once.
  fc.moveTo({ height: 5_000 });
  await advance(SETTLE_MS + WAVE_SETTLE_MS);
  assert.ok(
    transitions.length >= 1,
    'first-stage toast publishes without waiting for slow traffic',
  );
  assert.ok(transitions.at(-1).enabled.includes('transit'));
  assert.ok(transitions.at(-1).retired.includes('satellites'));
  assert.equal(
    fm.manager.isEnabled('cctv'),
    true,
    'Cameras come on at the first settle even while traffic is still pending',
  );
  assert.ok(transitions.at(-1).enabled.includes('cctv'));
  assert.equal(fm.manager.isEnabled('traffic'), false);

  releaseTraffic();
  await advance(10);
  assert.equal(fm.manager.isEnabled('traffic'), true);
  assert.ok(transitions.at(-1).enabled.includes('traffic'));
  ctrl.destroy();
});

test('#4 ongoing replay scrub restarts 1.5 s timer while ordinary playback ticks do not', async () => {
  const { timers, advance } = fakeTimers();
  const fm = fakeManager({
    enabled: ['flights', 'satellites', 'ais-live-vessels'],
  });
  const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
  let live = true;
  let playing = false;
  let jumps = 0;
  let wall = 10_000_000;
  let sim = wall;
  const listeners = new Set();
  const notifyClock = () => {
    const state = { live, timeMs: sim, playing, jumps };
    for (const fn of [...listeners]) fn(state);
  };
  const clock = {
    isLive: () => live,
    isPlaying: () => playing,
    now: () => sim,
    wallNow: () => wall,
    getState: () => ({ live, timeMs: sim, playing, jumps }),
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };

  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    clock,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
  });
  await advance(SETTLE_MS);

  // Seek -1 h, then seek -2 h at +1000 ms -> timer restarts for another 1500 ms!
  live = false;
  sim = wall - 3_600_000;
  jumps += 1;
  notifyClock();
  await advance(1_000);
  sim = wall - 7_200_000;
  jumps += 1;
  notifyClock();
  await advance(500);
  assert.equal(
    fm.manager.isEnabled('flights'),
    true,
    'replay must not apply 500 ms after second seek',
  );

  // Ordinary playback ticks (jumps unchanged) do NOT reset the timer.
  playing = true;
  for (let i = 0; i < 4; i++) {
    await advance(250);
    sim += 1_000;
    notifyClock();
  }
  // Total since second seek = 500 + 1000 = 1500 ms -> replay applies!
  assert.equal(ctrl.getState().timeMode, 'replay');
  assert.equal(fm.manager.isEnabled('flights'), false);
  ctrl.destroy();
});

test('#5 #6 #7 renderer-switch late share-restore adoption, switch-cycle share protection, and Back/Forward exit from dormant', async () => {
  // #5: Exported ownership adopts start trio restored late via share-restore.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 500_000 });
    let paused = true;
    const fm = fakeManager({ enabled: [] });
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      paused: () => paused,
      hasShareState: () => true,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host: {
        session: {
          autoActiveIds: ['flights', 'satellites', 'ais-live-vessels'],
          startupOwnedIds: ['flights', 'satellites', 'ais-live-vessels'],
          sessionLockedOn: [],
          sessionLockedOff: [],
          hydratedIds: ['flights', 'satellites', 'ais-live-vessels'],
          band: 0,
        },
      },
    });
    // Handed view restores the start trio via share-restore while paused.
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await fm.manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.share,
      });
    }
    paused = false;
    ctrl.notifyInitialShareRestoreSettled();
    await advance(SETTLE_MS);
    assert.equal(
      fm.manager.isEnabled('satellites'),
      false,
      'adopted satellites retires cleanly at Regional view after renderer switch',
    );
    assert.ok(ctrl.isAuto('flights'));
    assert.ok(ctrl.isAuto('ais-live-vessels'));
    ctrl.destroy();
  }

  // #6: Cycling master switch off/on on a Regional share link does NOT claim or retire shared Satellites.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 500_000 });
    const fm = fakeManager({ enabled: [] });
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      hasShareState: () => true,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await fm.manager.setEnabled('satellites', true, {
      origin: LAYER_RESTORE_ORIGINS.share,
    });
    await advance(SETTLE_MS);
    ctrl.setEnabled(false);
    ctrl.setEnabled(true);
    await advance(SETTLE_MS);
    assert.equal(
      fm.manager.isEnabled('satellites'),
      true,
      'shared Satellites must survive Smart Layers switch cycle at Regional view',
    );
    assert.equal(ctrl.isAuto('satellites'), false);
    ctrl.destroy();
  }

  // #7: Back/Forward navigation restore exits dormant and evaluates silently.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 3_500_000 });
    const fm = fakeManager({ enabled: ['flights'] });
    const transitions = [];
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      hasShareState: () => true,
    });
    ctrl.subscribe((e) => {
      if (e.type === 'transition') transitions.push(e.transition);
    });
    await advance(SETTLE_MS);
    assert.equal(ctrl.getState().phase, 'dormant');
    ctrl.notifyNavigationRestoreSettled();
    assert.equal(ctrl.getState().phase, 'active');
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    assert.equal(fm.manager.isEnabled('earthquakes'), true);
    assert.equal(
      transitions.length,
      0,
      'navigation restore evaluation is silent',
    );
    ctrl.destroy();
  }
});

test('#8 #9 #10 Undo preserves clock timer, silent pan keeps Undo alive, and selection mid-retire protects layer', async () => {
  // #8: Undo preserves pending replay clock timer.
  {
    const { timers, advance } = fakeTimers();
    const fm = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
    });
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const clock = fakeClock();
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      clock: clock.clock,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    fc.moveTo({ height: 3_500_000 });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    assert.equal(fm.manager.isEnabled('earthquakes'), true);

    clock.setReplay(3_600_000);
    await advance(500);
    assert.equal(await ctrl.undo(), true);
    assert.equal(fm.manager.isEnabled('earthquakes'), false);

    // Remaining 1000 ms of replay settle still fires!
    await advance(1_000);
    assert.equal(ctrl.getState().timeMode, 'replay');
    assert.equal(fm.manager.isEnabled('flights'), false);
    ctrl.destroy();
  }

  // #9: Silent pan retirement does not wipe visible Country toast's Undo target.
  {
    const { timers, advance } = fakeTimers();
    const fm = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
    });
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    // Descend straight to Country (1500 km): enables earthquakes + weather-radar.
    fc.moveTo({ height: 1_500_000 });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    assert.equal(fm.manager.isEnabled('earthquakes'), true);
    assert.equal(fm.manager.isEnabled('weather-radar'), true);

    // Pan to Paris (outside US radar coverage): radar retires silently.
    fc.moveTo({ lat: 48.85, lon: 2.35, height: 1_500_000 });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    assert.equal(fm.manager.isEnabled('weather-radar'), false);

    // Pressing Undo on the still-visible Country toast reverses earthquakes!
    assert.equal(await ctrl.undo(), true);
    assert.equal(fm.manager.isEnabled('earthquakes'), false);
    ctrl.destroy();
  }

  // #10: Selecting Vessels while Flights retirement is awaiting protects Vessels.
  {
    const { timers, advance } = fakeTimers();
    const fm = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
    });
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const clock = fakeClock();
    let selected = null;
    let releaseFlights;
    const flightsBlocked = new Promise((r) => {
      releaseFlights = r;
    });
    const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
    fm.manager.setEnabled = async (id, next, opts) => {
      if (id === 'flights' && !next) await flightsBlocked;
      return origSetEnabled(id, next, opts);
    };

    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      clock: clock.clock,
      timers,
      storage: memoryStorage(),
      selectionLayerId: () => selected,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS);

    clock.setReplay(3_600_000);
    await advance(TIME_SETTLE_MS);
    // While Flights disable is in flight, select Vessels!
    selected = 'ais-live-vessels';
    releaseFlights();
    await advance(10);
    assert.equal(fm.manager.isEnabled('flights'), false);
    assert.equal(
      fm.manager.isEnabled('ais-live-vessels'),
      true,
      'newly selected Vessels is protected before its retirement call',
    );
    ctrl.destroy();
  }
});

test('#11 #12 production LayerLifecycle: refused retirement keeps ownership and blocked heavy layer does not charge budget', async () => {
  const { timers, advance } = fakeTimers();
  const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
  const manager = new LayerLifecycle({});
  const makeMod = (id) => ({
    id,
    name: id,
    init: () => true,
    enable: () => true,
    disable: () => true,
    update: () => true,
    getStats: () => ({ lastUpdate: 1 }),
  });
  for (const id of [
    ...Object.keys(LAYER_POLICY),
    'telegeography-submarine-cables',
  ]) {
    manager.register(makeMod(id));
  }

  let blockSatOff = true;
  manager.addVisibilityGuard((change) => {
    if (change.layerId === 'satellites' && !change.enabled && blockSatOff) {
      return { reason: 'temporarily-held' };
    }
    if (change.layerId === 'telegeography-submarine-cables' && change.enabled) {
      return { reason: 'plan-locked' };
    }
    return null;
  });

  for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
    await manager.setEnabled(id, true, { origin: LAYER_RESTORE_ORIGINS.local });
  }

  const ctrl = createSmartLayersController({
    manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    host: { available: (id) => (id === 'local-firms' ? true : undefined) },
  });
  await advance(SETTLE_MS);

  // #12: Blocked Submarine Cables (305 MB) must NOT consume heap budget.
  const cablesOk = await manager.setEnabled(
    'telegeography-submarine-cables',
    true,
    { origin: 'user' },
  );
  assert.equal(cablesOk, false);

  // #11: Zoom to Regional (500 km): guard blocks Satellites OFF -> keeps ownership;
  // Active Fires (165 MB) still fits in 300 MB budget!
  fc.moveTo({ height: 500_000 });
  await advance(LONG_DWELL_MS);
  assert.equal(manager.isEnabled('satellites'), true);
  assert.equal(
    ctrl.isAuto('satellites'),
    true,
    'refused retirement keeps AUTO ownership',
  );
  assert.equal(
    manager.isEnabled('local-firms'),
    true,
    'blocked Submarine Cables did not consume Active Fires budget',
  );

  // Remove guard and settle again -> Satellites now retires cleanly!
  blockSatOff = false;
  fc.moveTo({ height: 490_000 });
  await advance(SETTLE_MS);
  assert.equal(manager.isEnabled('satellites'), false);
  ctrl.destroy();
});

test('#14 #15 #16 Cameras probe: no disable on pause/motion, no announce before enable+lastUpdate, and timed-out cold probe never repeats', async () => {
  // #15: Production LayerLifecycle where cctv init() invalidates panel before enable() runs.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 300_000 });
    const manager = new LayerLifecycle({});
    const transitions = [];
    let releaseEnable;
    const enableGate = new Promise((r) => {
      releaseEnable = r;
    });
    let catalogReady = false;
    let lastUpdate = null;

    for (const id of [
      'flights',
      'ais-live-vessels',
      'transit',
      'bikeshare',
      'traffic',
      'weather-radar',
    ]) {
      manager.register({
        id,
        name: id,
        init: () => true,
        enable: () => true,
        disable: () => true,
        update: () => true,
        getStats: () => ({ lastUpdate: 1 }),
      });
    }
    manager.register({
      id: 'cctv',
      name: 'CCTV',
      init: async (_viewer, { panel }) => {
        catalogReady = true;
        panel?.invalidate?.(); // Fires during init() before enable()!
        return true;
      },
      enable: async () => {
        await enableGate;
        lastUpdate = Date.now();
        return true;
      },
      disable: () => true,
      update: () => true,
      getStats: () => ({ lastUpdate }),
      hasCamerasNear: () => (catalogReady ? true : null),
    });
    await manager.setEnabled('flights', true, {
      origin: LAYER_RESTORE_ORIGINS.local,
    });
    await manager.setEnabled('ais-live-vessels', true, {
      origin: LAYER_RESTORE_ORIGINS.local,
    });

    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'ais-live-vessels'],
    });
    ctrl.subscribe((e) => {
      if (e.type === 'transition') transitions.push(e.transition);
    });
    await advance(SETTLE_MS); // start
    fc.moveTo({ height: 4_500 });
    await advance(LONG_DWELL_MS); // starts cctv probe -> init() fires panel invalidation!
    assert.equal(
      transitions.some((t) => t.enabled.includes('cctv')),
      false,
      'must not announce Cameras before enable() and lastUpdate',
    );
    releaseEnable();
    await advance(10);
    assert.equal(
      transitions.some((t) => t.enabled.includes('cctv')),
      true,
      'announces Cameras once enable() succeeds and lastUpdate is set',
    );
    ctrl.destroy();
  }

  // #14: Pausing or moving during a pending probe must NOT call setEnabled('cctv', false) while paused/moving.
  {
    const { timers, advance } = fakeTimers();
    const fm = fakeManager({
      enabled: ['flights', 'ais-live-vessels'],
      camerasNear: null,
      cctvLoadImmediate: false,
    });
    const fc = fakeCamera({ ...BOSTON, height: 5_000 });
    let paused = false;
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      paused: () => paused,
      startLayerIds: ['flights', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 4_500 });
    await advance(LONG_DWELL_MS);
    const disableBefore = fm.calls.filter(
      (c) => c.id === 'cctv' && c.enabled === false,
    ).length;
    paused = true;
    ctrl.syncPause();
    const disableDuringPause = fm.calls.filter(
      (c) => c.id === 'cctv' && c.enabled === false,
    ).length;
    assert.equal(
      disableDuringPause,
      disableBefore,
      'cancelling probe on pause must not call setEnabled(false) during pause',
    );
    // After the pause the settled view probes again (the pause, not the
    // catalog, ended the first one); left unanswered, it retires cleanly.
    paused = false;
    ctrl.syncPause();
    await advance(SETTLE_MS);
    await advance(PROBE_TIMEOUT_MS);
    assert.equal(fm.manager.isEnabled('cctv'), false);
    ctrl.destroy();
  }

  // #16: Timed-out cold probe never repeats on subsequent pans or across renderer rebuilds.
  {
    const { timers, advance } = fakeTimers();
    const fm = fakeManager({
      enabled: ['flights', 'ais-live-vessels'],
      camerasNear: null,
      cctvLoadImmediate: false,
    });
    const fc = fakeCamera({ ...BOSTON, height: 300_000 });
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 4_500 });
    await advance(LONG_DWELL_MS);
    await advance(PROBE_TIMEOUT_MS);
    const cctvEnablesAfterFirst = fm.calls.filter(
      (c) => c.id === 'cctv' && c.enabled === true,
    ).length;
    assert.equal(cctvEnablesAfterFirst, 1);

    // Pan within District view and wait 2.6 s -> must NOT probe a second time!
    fc.moveTo({ lat: 42.38, lon: -71.05, height: 4_500 });
    await advance(LONG_DWELL_MS);
    assert.equal(
      fm.calls.filter((c) => c.id === 'cctv' && c.enabled === true).length,
      1,
      'cold probe never repeats after timeout',
    );

    // Even across a renderer rebuild, exported session prevents repeating the cold probe.
    const exported = ctrl.exportSession();
    ctrl.destroy();
    const fm2 = fakeManager({
      enabled: ['flights', 'ais-live-vessels'],
      camerasNear: null,
      cctvLoadImmediate: false,
    });
    const ctrl2 = createSmartLayersController({
      manager: fm2.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      hasShareState: () => true,
      host: { session: exported },
    });
    await advance(LONG_DWELL_MS);
    fc.moveTo({ lat: 42.39, lon: -71.04, height: 4_500 });
    await advance(LONG_DWELL_MS);
    assert.equal(
      fm2.calls.filter((c) => c.id === 'cctv' && c.enabled === true).length,
      0,
      'cold probe attempt persists across renderer rebuild',
    );
    ctrl2.destroy();
  }
});

test('R3 #1 + priority order: slow first layer announces on success, Undo locks off, late failure stays silent, District keeps priority order', async () => {
  // (a) The first successful enable creates the toast and its Undo target.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
    });
    const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
    fm.manager.setEnabled = (id, next, opts) => {
      if (id === 'earthquakes' && next) {
        return new Promise((resolve) => {
          timers.setTimeout(() => {
            if (opts?.signal?.aborted) {
              resolve(false);
              return;
            }
            void origSetEnabled(id, next, opts).then(resolve);
          }, 925);
        });
      }
      return origSetEnabled(id, next, opts);
    };
    const transitions = [];
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host: {
        available: (id) =>
          id === 'local-firms' ||
          id === 'fire-perimeters' ||
          id === 'weather-lightning'
            ? false
            : undefined,
      },
    });
    ctrl.subscribe((e) => {
      if (e.type === 'transition') {
        transitions.push({ at: timers.now(), transition: e.transition });
      }
    });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    const moveAt = timers.now();
    fc.moveTo({ height: 3_500_000 });
    await advance(SETTLE_MS);
    assert.deepEqual(transitions, []);
    assert.equal(await ctrl.undo(), false);
    await advance(925);
    assert.equal(transitions.length, 1);
    assert.equal(transitions[0].at - moveAt, SETTLE_MS + 925);
    assert.deepEqual(transitions[0].transition.enabled, ['earthquakes']);

    assert.equal(await ctrl.undo(), true);
    assert.ok(ctrl.getState().sessionLockedOff.includes('earthquakes'));
    await advance(1_000);
    assert.equal(fm.manager.isEnabled('earthquakes'), false);
    ctrl.destroy();
  }

  // (b) A failed sole enable creates no toast or Undo target.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
      failIds: new Set(['earthquakes']),
    });
    const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
    fm.manager.setEnabled = (id, next, opts) => {
      if (id === 'earthquakes' && next) {
        return new Promise((resolve) => {
          timers.setTimeout(() => {
            if (opts?.signal?.aborted) {
              resolve(false);
              return;
            }
            void origSetEnabled(id, next, opts).then(resolve);
          }, 925);
        });
      }
      return origSetEnabled(id, next, opts);
    };
    const events = [];
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host: {
        available: (id) =>
          id === 'local-firms' ||
          id === 'fire-perimeters' ||
          id === 'weather-lightning'
            ? false
            : undefined,
      },
    });
    ctrl.subscribe((e) => {
      if (e.type === 'transition' || e.type === 'hide-toast') events.push(e);
    });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    fc.moveTo({ height: 3_500_000 });
    await advance(SETTLE_MS);
    assert.deepEqual(events, []);
    await advance(925);
    assert.deepEqual(events, []);
    assert.equal(ctrl.isAuto('earthquakes'), false);
    assert.equal(ctrl.getLastTransition(), null);
    ctrl.destroy();
  }

  // (c) District toast always orders enabled layers by PRIORITY (Traffic before Live Transit before Bike Share).
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
    });
    const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
    fm.manager.setEnabled = (id, next, opts) => {
      if (id === 'traffic' && next) {
        return new Promise((resolve) => {
          timers.setTimeout(() => {
            void origSetEnabled(id, next, opts).then(resolve);
          }, 400);
        });
      }
      return origSetEnabled(id, next, opts);
    };
    const transitions = [];
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    ctrl.subscribe((e) => {
      if (e.type === 'transition') {
        transitions.push(e.transition);
        ctrl.notifyToastShown(e.transition.id);
      }
    });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    fc.moveTo({ height: 500_000 }); // Regional: weather-radar + fire-perimeters (transit is keep-only)
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    transitions.length = 0;
    fc.moveTo({ height: 5_000 }); // District: enables traffic + transit, retires weather-radar
    await advance(SETTLE_MS + ENABLE_WAVE_STAGGER_MS * 2);
    assert.equal(transitions.length, 1);
    assert.deepEqual(transitions[0].enabled, ['cctv', 'transit']);
    await advance(400);
    assert.equal(transitions.length, 2);
    assert.equal(transitions[1].id, transitions[0].id);
    assert.ok(transitions[1].merged);
    assert.deepEqual(
      transitions[1].enabled,
      ['cctv', 'traffic', 'transit'],
      'District toast preserves PRIORITY order even when Live Transit resolves before Traffic',
    );
    assert.deepEqual(transitions[0].retired, [
      'weather-cyclones',
      'weather-radar',
    ]);
    await advance(500);
    assert.equal(fm.manager.isEnabled('traffic'), true);
    assert.equal(fm.manager.isEnabled('transit'), true);
    assert.equal(fm.manager.isEnabled('rail'), true);
    ctrl.destroy();
  }
});

test('R3 #2: switching Smart Layers off/on during camera motion preserves motion state', async () => {
  // (a) moveStart -> off -> moveEnd at Continental -> on evaluates immediately.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
    });
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);

    fc.emit('moveStart');
    ctrl.setEnabled(false);
    fc.setPose({ height: 3_500_000 });
    fc.emit('moveEnd');
    ctrl.setEnabled(true);
    await advance(WAVE_SETTLE_MS);
    assert.equal(
      fm.manager.isEnabled('earthquakes'),
      true,
      'switching back on after moveEnd while off evaluates Continental immediately',
    );
    ctrl.destroy();
  }

  // (b) off -> moveStart -> on while still moving waits for moveEnd before enabling City layers.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
    });
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS);

    ctrl.setEnabled(false);
    fc.setPose({ height: 25_000 });
    fc.emit('moveStart');
    ctrl.setEnabled(true);
    await advance(5_000);
    assert.equal(
      fm.manager.isEnabled('transit'),
      false,
      'must not enable City layers while camera motion started during off is still active',
    );
    fc.emit('moveEnd');
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    assert.equal(
      fm.manager.isEnabled('transit'),
      true,
      'City layers enable after moveEnd settles',
    );
    ctrl.destroy();
  }
});

test('R3 #3 #4 #5: production LayerLifecycle kept enable adoption, refused-retire cap, and epoch-keyed heap reservation', async () => {
  const makeStdMod = (id, overrides = {}) => ({
    id,
    name: id,
    init: () => true,
    enable: () => true,
    disable: () => true,
    update: () => true,
    getStats: () => ({ lastUpdate: 1 }),
    ...overrides,
  });

  // R3 #3: Continental Earthquakes keeps its running initialization at Country.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    let releaseFirstInit;
    let initCalls = 0;
    for (const id of Object.keys(LAYER_POLICY)) {
      if (id === 'earthquakes') {
        manager.register(
          makeStdMod(id, {
            init: async () => {
              initCalls += 1;
              if (initCalls === 1) {
                await new Promise((r) => {
                  releaseFirstInit = r;
                });
              }
              return true;
            },
          }),
        );
      } else {
        manager.register(makeStdMod(id));
      }
    }
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);

    // Continental starts enabling Earthquakes (stuck in init #1).
    fc.moveTo({ height: 3_500_000 });
    await advance(SETTLE_MS);
    assert.equal(initCalls, 1);

    // Move to Country while Earthquakes #1 is still initializing.
    fc.emit('moveStart');
    fc.setPose({ height: 1_500_000 });
    fc.emit('moveEnd');
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    releaseFirstInit();
    await advance(50);

    assert.equal(
      manager.isEnabled('earthquakes'),
      true,
      'Earthquakes finishes loading at Country',
    );
    assert.equal(initCalls, 1);
    assert.equal(ctrl.isAuto('earthquakes'), true);
    assert.equal(manager.isEnabled('weather-radar'), true);
    ctrl.destroy();
  }

  // R3 #4: Constrained cap (6) holds when a retirement is refused by a lifecycle guard.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY))
      manager.register(makeStdMod(id));
    manager.addVisibilityGuard((change) =>
      change.layerId === 'satellites' && !change.enabled
        ? { reason: 'held-by-guard' }
        : null,
    );
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      profile: () => 'constrained',
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    // Country: tries to retire Satellites (refused by guard!) to make room for Weather Radar.
    // Earthquakes takes the sixth slot.
    fc.moveTo({ height: 1_500_000 });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    assert.equal(manager.isEnabled('satellites'), true);
    assert.equal(manager.isEnabled('earthquakes'), true);
    assert.equal(
      manager.isEnabled('weather-radar'),
      false,
      'Weather Radar skipped so constrained cap stays <= 6 when Satellites retirement is refused',
    );
    assert.equal(ctrl.getState().autoActiveIds.length, 6);

    // Regional retires weather-cyclones and earthquakes (2 slots freed), Satellites stays
    // refused, so Weather Radar and Fire Perimeters take the freed slots and Rail is skipped
    // to hold cap <= 6.
    fc.moveTo({ height: 500_000 });
    await advance(LONG_DWELL_MS);
    await advance(WAVE_SETTLE_MS);
    assert.equal(manager.isEnabled('satellites'), true);
    assert.equal(manager.isEnabled('fire-perimeters'), true);
    assert.equal(manager.isEnabled('weather-radar'), true);
    assert.equal(
      manager.isEnabled('rail'),
      false,
      'Rail skipped so constrained cap stays <= 6 when Satellites retirement is refused',
    );
    assert.ok(ctrl.getState().autoActiveIds.length <= 6);
    ctrl.destroy();
  }

  // R3 #5: Superseded Submarine Cables cancellation does NOT release newer request's 305 MB reservation.
  {
    const { timers, advance } = fakeTimers();
    // Start over mid-Atlantic so local-firms stays cold at G0 before Cables #1 reserves 305 MB.
    const fc = fakeCamera({ lat: 30, lon: -40, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    let releaseCables1;
    let releaseCables2;
    let cablesInitCount = 0;
    for (const id of [
      ...Object.keys(LAYER_POLICY),
      'telegeography-submarine-cables',
    ]) {
      if (id === 'telegeography-submarine-cables') {
        manager.register(
          makeStdMod(id, {
            init: async () => {
              cablesInitCount += 1;
              if (cablesInitCount === 1) {
                await new Promise((r) => {
                  releaseCables1 = r;
                });
              } else {
                await new Promise((r) => {
                  releaseCables2 = r;
                });
              }
              return true;
            },
          }),
        );
      } else {
        manager.register(makeStdMod(id));
      }
    }
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host: { available: (id) => (id === 'local-firms' ? true : undefined) },
    });
    await advance(SETTLE_MS);

    // Launch Cables #1, let it enter init(), then supersede with Cables #2 and let #1 unwind as cancelled.
    const p1 = manager.setEnabled('telegeography-submarine-cables', true, {
      origin: 'user',
    });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    const p2 = manager.setEnabled('telegeography-submarine-cables', true, {
      origin: 'user',
    });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    assert.equal(typeof releaseCables1, 'function');
    releaseCables1();
    await p1;

    // Move to Boston Regional while Cables #2 (305 MB) is STILL enabling: Active Fires must stay off!
    fc.moveTo({ ...BOSTON, height: 500_000 });
    await advance(LONG_DWELL_MS);
    assert.equal(
      manager.isEnabled('local-firms'),
      false,
      'older Cables cancellation must not release newer Cables 305 MB reservation',
    );
    releaseCables2?.();
    await p2;
    ctrl.destroy();
  }
});

test('R3 #6 #7: renderer switch retires handedView Satellites at District and restores confirmed Cameras on cold catalog', async () => {
  const { timers, advance } = fakeTimers();
  const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
  const fm1 = fakeManager({
    enabled: ['flights', 'satellites', 'ais-live-vessels'],
    camerasNear: null,
    cctvLoadImmediate: true,
  });
  const ctrl1 = createSmartLayersController({
    manager: fm1.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
  });
  await advance(SETTLE_MS);

  // Zoom to Boston District: Satellites retires, Cameras probes and confirms ON.
  fc.moveTo({ height: 5_000 });
  await advance(LONG_DWELL_MS);
  assert.equal(fm1.manager.isEnabled('satellites'), false);
  assert.equal(fm1.manager.isEnabled('cctv'), true);
  assert.equal(ctrl1.isAuto('cctv'), true);

  const exported = ctrl1.exportSession();
  ctrl1.destroy();

  // Switch renderer: fresh manager with cold cctv catalog (hasCamerasNear() === null until load)
  // AND handedView share-restoring the durable start trio (flights, satellites, ais-live-vessels).
  const fm2 = fakeManager({
    enabled: [],
    camerasNear: null,
    cctvLoadImmediate: true,
  });
  const transitions = [];
  const ctrl2 = createSmartLayersController({
    manager: fm2.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    hasShareState: () => true,
    host: { session: exported },
  });
  ctrl2.subscribe((e) => {
    if (e.type === 'transition') transitions.push(e.transition);
  });
  for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
    await fm2.manager.setEnabled(id, true, {
      origin: LAYER_RESTORE_ORIGINS.share,
    });
  }
  ctrl2.notifyInitialShareRestoreSettled();
  await advance(LONG_DWELL_MS);

  assert.equal(
    fm2.manager.isEnabled('satellites'),
    false,
    'R3 #6: handedView-restored Satellites is retired again at District view',
  );
  assert.equal(
    fm2.manager.isEnabled('cctv'),
    true,
    'R3 #7: previously confirmed Cameras silently re-probes on cold rebuilt catalog',
  );
  assert.equal(ctrl2.isAuto('cctv'), true);
  assert.equal(transitions.length, 0, 'renderer-switch resume stays silent');
  ctrl2.destroy();
});

test('R3 #8 #9 #10: sticky silent trigger across motion, scoped Undo on older toast, and share-restored Cameras clears probe reconcile', async () => {
  // R3 #8: notifyNavigationRestoreSettled and unpause delivered between moveStart and moveEnd stay silent.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
    });
    const transitions = [];
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    ctrl.subscribe((e) => {
      if (e.type === 'transition') transitions.push(e.transition);
    });
    await advance(SETTLE_MS);

    fc.emit('moveStart');
    fc.setPose({ height: 500_000 });
    ctrl.notifyNavigationRestoreSettled();
    fc.emit('moveEnd');
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    assert.equal(fm.manager.isEnabled('weather-radar'), true);
    assert.equal(
      transitions.length,
      0,
      'navigation restore delivered mid-motion must still settle silently',
    );
    ctrl.destroy();
  }

  // R3 #9: Undoing an older Continental toast after District settle started preserves District work + Cameras long-dwell timer.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
      camerasNear: true,
    });
    const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
    let releaseDistrict;
    const districtGate = new Promise((r) => {
      releaseDistrict = r;
    });
    fm.manager.setEnabled = async (id, next, opts) => {
      if (id === 'satellites' && !next) {
        // Delay retirement slightly so District hasn't replaced Continental's toast yet.
        await districtGate;
      }
      return origSetEnabled(id, next, opts);
    };
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host: {
        available: (id) =>
          id === 'local-firms' ||
          id === 'fire-perimeters' ||
          id === 'weather-lightning'
            ? false
            : undefined,
      },
    });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);

    // Continental: Earthquakes ON, toast #1 active.
    fc.moveTo({ height: 3_500_000 });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    assert.equal(fm.manager.isEnabled('earthquakes'), true);
    assert.deepEqual(ctrl.getLastTransition()?.enabled, ['earthquakes']);

    // Move to District: District settle starts (retiring Satellites awaited, Cameras long-dwell timer armed).
    fc.moveTo({ height: 5_000 });
    await advance(SETTLE_MS);
    // Click Undo on the older Continental toast while District is mid-apply!
    assert.equal(await ctrl.undo(), true);
    assert.equal(fm.manager.isEnabled('earthquakes'), false);
    assert.ok(ctrl.getState().sessionLockedOff.includes('earthquakes'));

    // Release District work and advance through Cameras long dwell.
    releaseDistrict();
    await Promise.resolve();
    await advance(LONG_DWELL_MS);
    assert.equal(fm.manager.isEnabled('traffic'), true);
    assert.equal(fm.manager.isEnabled('transit'), true);
    assert.equal(
      fm.manager.isEnabled('cctv'),
      true,
      'District enables and Cameras long-dwell timer survive Undo of older Continental toast',
    );
    ctrl.destroy();
  }

  // R3 #10: Interrupted Cameras probe followed by share-restore enabling Cameras keeps Cameras ON.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 5_000 });
    const manager = new LayerLifecycle({});
    let paused = false;
    let releaseCctvInit;
    let cctvInits = 0;
    for (const id of [
      'flights',
      'ais-live-vessels',
      'transit',
      'bikeshare',
      'traffic',
      'weather-radar',
    ]) {
      manager.register({
        id,
        name: id,
        init: () => true,
        enable: () => true,
        disable: () => true,
        update: () => true,
        getStats: () => ({ lastUpdate: 1 }),
      });
    }
    manager.register({
      id: 'cctv',
      name: 'CCTV',
      init: async () => {
        cctvInits += 1;
        if (cctvInits === 1) {
          await new Promise((r) => {
            releaseCctvInit = r;
          });
        }
        return true;
      },
      enable: () => true,
      disable: () => true,
      update: () => true,
      getStats: () => ({ lastUpdate: 1 }),
      hasCamerasNear: () => (cctvInits === 0 ? null : false),
    });
    await manager.setEnabled('flights', true, {
      origin: LAYER_RESTORE_ORIGINS.local,
    });
    await manager.setEnabled('ais-live-vessels', true, {
      origin: LAYER_RESTORE_ORIGINS.local,
    });

    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      paused: () => paused,
      startLayerIds: ['flights', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS);
    // Trigger cold probe and interrupt it via pause.
    fc.moveTo({ height: 4_500 });
    await advance(LONG_DWELL_MS);
    paused = true;
    ctrl.syncPause();
    releaseCctvInit();
    await advance(10);

    // Now share-restore enables Cameras explicitly.
    await manager.setEnabled('cctv', true, {
      origin: LAYER_RESTORE_ORIGINS.share,
    });
    assert.equal(manager.isEnabled('cctv'), true);

    // Resume from pause: old interrupted probe must NOT turn off share-restored Cameras!
    paused = false;
    ctrl.syncPause();
    await advance(SETTLE_MS);
    assert.equal(
      manager.isEnabled('cctv'),
      true,
      'share-restored Cameras must stay ON after an earlier interrupted probe',
    );
    assert.equal(ctrl.isAuto('cctv'), false);
    ctrl.destroy();
  }
});

test('R4 #1–#7: Undo vs concurrent pin, post-retire heap budget, non-overlapping stages, silent aborted enable, slow pan after flight, off->switch->on keep layer, and failed abort cleanup', async () => {
  const makeStdMod = (id, overrides = {}) => ({
    id,
    name: id,
    init: () => true,
    enable: () => true,
    disable: () => true,
    update: () => true,
    getStats: () => ({ lastUpdate: 1 }),
    ...overrides,
  });
  const makeGate = () => {
    let open;
    const promise = new Promise((r) => {
      open = r;
    });
    return { open, promise };
  };
  const spin = async () => {
    for (let i = 0; i < 40; i++) await Promise.resolve();
  };

  // R4 #1: Pinning Transit while Undo awaits Traffic disable keeps Transit ON & lockedOn.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    const trafficOff = makeGate();
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'traffic' ? { disable: () => trafficOff.promise } : {},
        ),
      );
    }
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    fc.moveTo({ height: 3_000_000 });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    await spin();
    fc.moveTo({ height: 5_000 });
    await advance(SETTLE_MS);
    await spin();
    await advance(WAVE_SETTLE_MS);
    await spin();
    assert.deepEqual(ctrl.getLastTransition()?.enabled, [
      'traffic',
      'transit',
      'rail',
    ]);

    const undoPromise = ctrl.undo();
    await spin();
    assert.equal(await ctrl.pin('transit'), true);
    assert.ok(ctrl.getState().sessionLockedOn.includes('transit'));
    trafficOff.open(true);
    await undoPromise;

    assert.equal(manager.isEnabled('traffic'), false);
    assert.equal(
      manager.isEnabled('transit'),
      true,
      'user pin during Undo must not be overwritten',
    );
    assert.equal(ctrl.getState().sessionLockedOff.includes('transit'), false);
    ctrl.destroy();
  }

  // R4 #2: Enabling Submarine Cables while a District retirement is pending blocks cold Cameras.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    const satOff = makeGate();
    for (const id of [
      ...Object.keys(LAYER_POLICY),
      'telegeography-submarine-cables',
    ]) {
      manager.register(
        makeStdMod(
          id,
          id === 'satellites'
            ? { disable: () => satOff.promise }
            : id === 'cctv'
              ? { hasCamerasNear: () => true }
              : {},
        ),
      );
    }
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 5_000 });
    await advance(SETTLE_MS); // The settle starts retiring satellites
    assert.equal(manager.isEnabled('cctv'), false);
    await manager.setEnabled('telegeography-submarine-cables', true, {
      origin: 'user',
    });
    satOff.open(true);
    await spin();
    await advance(50);

    assert.equal(manager.isEnabled('telegeography-submarine-cables'), true);
    assert.equal(
      manager.isEnabled('cctv'),
      false,
      'fresh post-retirement plan respects 300 MB heap budget',
    );
    ctrl.destroy();
  }

  // R4 #3: Holding Satellites retirement past 2.6 s does not overlap stages or lose Radar ownership.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    const satOff = makeGate();
    const radarInit = makeGate();
    const calls = [];
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'satellites'
            ? { disable: () => satOff.promise }
            : id === 'weather-radar'
              ? { init: () => radarInit.promise }
              : {},
        ),
      );
    }
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    manager.subscribeVisibilityRequests((e) => {
      if (e.origin === SMART_LAYER_ORIGIN) calls.push([e.layerId, e.enabled]);
    });
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host: { available: (id) => (id === 'local-firms' ? true : undefined) },
    });
    ctrl.subscribe((e) => {
      if (e.type === 'transition') ctrl.notifyToastShown(e.transition.id);
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 500_000 });
    await advance(LONG_DWELL_MS);
    assert.equal(
      calls.filter(([id, en]) => id === 'satellites' && !en).length,
      1,
      'stage 2 defers while stage 1 retirement is pending',
    );
    satOff.open(true);
    await spin();
    await advance(WAVE_SETTLE_MS);
    radarInit.open(true);
    await spin();
    await advance(WAVE_SETTLE_MS);

    assert.equal(manager.isEnabled('weather-radar'), true);
    assert.equal(ctrl.isAuto('weather-radar'), true);
    assert.equal(manager.isEnabled('fire-perimeters'), true);
    assert.equal(ctrl.isAuto('fire-perimeters'), true);
    assert.ok(ctrl.getLastTransition()?.enabled.includes('weather-radar'));
    assert.ok(ctrl.getLastTransition()?.enabled.includes('fire-perimeters'));
    ctrl.destroy();
  }

  // R4 #4: Moving away while Continental Earthquakes is still enabling cancels it without a toast.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    const eqInit = makeGate();
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'earthquakes' ? { init: () => eqInit.promise } : {},
        ),
      );
    }
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const events = [];
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host: {
        available: (id) =>
          id === 'local-firms' ||
          id === 'fire-perimeters' ||
          id === 'weather-lightning'
            ? false
            : undefined,
      },
    });
    ctrl.subscribe((e) => {
      if (e.type === 'transition' || e.type === 'hide-toast') events.push(e);
    });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    fc.moveTo({ height: 3_500_000 });
    await advance(SETTLE_MS);
    assert.equal(ctrl.getLastTransition(), null);

    fc.moveTo({ height: 10_000_000 }, 'moveStart');
    fc.emit('moveEnd');
    await advance(SETTLE_MS);
    eqInit.open(true);
    await spin();

    assert.equal(manager.isEnabled('earthquakes'), false);
    assert.equal(ctrl.getLastTransition(), null);
    assert.deepEqual(events, []);
    ctrl.destroy();
  }

  // R4 #5: Production createCameraEvents slow pan after flightEnd does not settle before moveEnd.
  {
    const { timers, advance } = fakeTimers();
    const fm = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
    });
    let h = 10_000_000;
    let x = h;
    let flying = false;
    const pose = () => ({
      lat: 42,
      lon: -71,
      height: h,
      heading: 0,
      roll: 0,
      fovy: 1,
      position: { x, y: 0, z: 0 },
      direction: { x: 0, y: 1, z: 0 },
      up: { x: 0, y: 0, z: 1 },
    });
    const ev = createCameraEvents({
      pose,
      report: (e) => {
        throw e;
      },
    });
    const cam = {
      pose,
      on: ev.on,
      get flying() {
        return flying;
      },
      viewRectangle: () => null,
    };
    const ctrl = createSmartLayersController({
      camera: cam,
      manager: fm.manager,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    const frame = () => {
      ev.stepMoveDetection(timers.now());
      ev.stepChanged();
    };
    frame();
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    flying = true;
    h = x = 3_500_000;
    frame();
    flying = false;
    ev.emit('flightEnd');
    for (let i = 0; i < 90; i++) {
      await advance(16);
      x += 20;
      frame();
    }
    assert.equal(
      fm.manager.isEnabled('earthquakes'),
      false,
      'slow pan after flightEnd must wait for moveEnd before enabling layers',
    );
    // Once motion actually stops, moveEnd fires after 500 ms and settles 800 ms later.
    await advance(500);
    frame();
    await advance(800);
    assert.equal(fm.manager.isEnabled('earthquakes'), true);
    ctrl.destroy();
  }

  // R4 #6: Active Fires carried from Regional to Metro survives off -> renderer switch -> on.
  {
    const storage = memoryStorage();
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm1 = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
    });
    const ctrl1 = createSmartLayersController({
      manager: fm1.manager,
      camera: fc.camera,
      timers,
      storage,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host: { available: (id) => (id === 'local-firms' ? true : undefined) },
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 500_000 });
    await advance(LONG_DWELL_MS);
    fc.moveTo({ height: 80_000 });
    await advance(LONG_DWELL_MS);
    assert.equal(ctrl1.isAuto('local-firms'), true);

    ctrl1.setEnabled(false);
    const session = ctrl1.exportSession();
    ctrl1.destroy();

    const fm2 = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
    });
    const ctrl2 = createSmartLayersController({
      manager: fm2.manager,
      camera: fc.camera,
      timers,
      storage,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      hasShareState: () => true,
      host: {
        session,
        available: (id) => (id === 'local-firms' ? true : undefined),
      },
    });
    ctrl2.notifyInitialShareRestoreSettled();
    ctrl2.setEnabled(true);
    await advance(LONG_DWELL_MS);
    assert.equal(
      fm2.manager.isEnabled('local-firms'),
      true,
      'remembered keep-only Active Fires restores on switch-on after renderer switch',
    );
    assert.equal(ctrl2.isAuto('local-firms'), true);
    ctrl2.destroy();
  }

  // R4 #7: Failed abort cleanup keeps AUTO ownership so next Globe settle retires the layer.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    const updateGate = makeGate();
    let disableSucceeds = false;
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'earthquakes'
            ? {
                update: () => updateGate.promise,
                disable: () => disableSucceeds,
              }
            : {},
        ),
      );
    }
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    fc.moveTo({ height: 3_500_000 });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 10_000_000 });
    await advance(SETTLE_MS);
    updateGate.open(true);
    await spin();
    assert.equal(
      ctrl.isAuto('earthquakes'),
      true,
      'failed abort cleanup retains AUTO ownership while layer remains enabled',
    );
    disableSucceeds = true;
    await advance(LONG_DWELL_MS);
    assert.equal(manager.isEnabled('earthquakes'), false);
    assert.equal(ctrl.isAuto('earthquakes'), false);
    ctrl.destroy();
  }
});

test('R5 #1–#5: Undo vs share navigation, direct selection adoption, cancelled Cameras retirement, late cleanup in replay, and off-handoff vs later share', async () => {
  const makeStdMod = (id, overrides = {}) => ({
    id,
    name: id,
    init: () => true,
    enable: () => true,
    disable: () => true,
    update: () => true,
    getStats: () => ({ lastUpdate: 1 }),
    ...overrides,
  });
  const makeGate = () => {
    let open;
    const promise = new Promise((r) => {
      open = r;
    });
    return { open, promise };
  };
  const spin = async () => {
    for (let i = 0; i < 60; i++) await Promise.resolve();
  };

  // R5 #1: Share navigation opening while Undo awaits Traffic disable must neither
  // turn off the new share's Bike Share nor restore pre-navigation Weather Radar.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    const trafficOff = makeGate();
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'traffic' ? { disable: () => trafficOff.promise } : {},
        ),
      );
    }
    manager.finalizeRegistrations(
      LAYER_STATE_REGISTRY.filter((r) => manager.layers.has(r.id)),
    );
    const coordinator = new LayerStateCoordinator(manager, null, {
      storage: memoryStorage(),
    });
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 80_000 });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 5_000 });
    await advance(SETTLE_MS);

    const undoPromise = ctrl.undo();
    await spin();
    const navPromise = coordinator.applyShareLayerState({
      shareLayerState: { enabledLayerIds: ['transit'] },
    });
    await spin();
    trafficOff.open(true);
    await Promise.all([undoPromise, navPromise]);
    ctrl.notifyNavigationRestoreSettled();
    await advance(LONG_DWELL_MS);

    assert.equal(manager.isEnabled('transit'), true);
    assert.equal(ctrl.getState().sessionLockedOff.includes('transit'), false);
    assert.equal(manager.isEnabled('weather-radar'), false);
    assert.deepEqual(coordinator.getDurableState().enabledLayerIds, [
      'transit',
    ]);
    coordinator.destroy();
    ctrl.destroy();
  }

  // R5 #2: Direct satellite selection adopts Satellites into durable state and locks it ON.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY))
      manager.register(makeStdMod(id));
    manager.finalizeRegistrations(
      LAYER_STATE_REGISTRY.filter((r) => manager.layers.has(r.id)),
    );
    const coordinator = new LayerStateCoordinator(manager, null, {
      storage: memoryStorage(),
    });
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS);

    const bindings = new LayerBindings({});
    bindings._dataManager = manager;
    const ev = { detail: { origin: 'user', layerId: 'satellites', id: 25544 } };
    bindings._persistAwarenessSelection(ev);
    bindings._persistAwarenessSelection(ev, true);

    assert.equal(ctrl.isAuto('satellites'), false);
    assert.ok(ctrl.getState().sessionLockedOn.includes('satellites'));
    fc.moveTo({ height: 500_000 });
    await advance(LONG_DWELL_MS);
    assert.equal(
      manager.isEnabled('satellites'),
      true,
      'adopted Satellites must stay ON at Regional view',
    );
    coordinator.destroy();
    ctrl.destroy();
  }

  // R5 #3: Panning during negative Cameras probe retirement keeps management so Globe retires it.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    const cctvDisable = makeGate();
    let near = null;
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'cctv'
            ? {
                hasCamerasNear: () => near,
                init: () => {
                  near = false;
                  return true;
                },
                disable: () => cctvDisable.promise,
              }
            : {},
        ),
      );
    }
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 5_000 });
    await advance(LONG_DWELL_MS);
    await spin();
    assert.equal(
      manager.getLayerLifecycleState('cctv').lifecycleState,
      'disabling',
    );

    fc.moveTo({ height: 10_000_000 });
    cctvDisable.open(true);
    await spin();
    await advance(LONG_DWELL_MS);

    assert.equal(
      manager.isEnabled('cctv'),
      false,
      'cancelled probe retirement must be retried cleanly at Globe view',
    );
    assert.equal(ctrl.isAuto('cctv'), false);
    ctrl.destroy();
  }

  // R5 #4: Late abort cleanup failure after replay settle schedules silent retirement.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const clock = fakeClock();
    const manager = new LayerLifecycle({});
    const eqUpdate = makeGate();
    let cleanupOk = false;
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'earthquakes'
            ? { update: () => eqUpdate.promise, disable: () => cleanupOk }
            : {},
        ),
      );
    }
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      clock: clock.clock,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 3_500_000 });
    await advance(SETTLE_MS);

    clock.setReplay(86_400_000);
    await advance(TIME_SETTLE_MS);
    await spin();
    assert.equal(ctrl.getState().timeMode, 'replay');

    eqUpdate.open(true);
    await spin();
    cleanupOk = true;
    await advance(SETTLE_MS + 100);
    assert.equal(
      manager.isEnabled('earthquakes'),
      false,
      'late cleanup failure schedules silent reconcile that retires Earthquakes in replay',
    );
    assert.equal(ctrl.isAuto('earthquakes'), false);
    ctrl.destroy();
  }

  // R5 #5: After renderer switch while Smart Layers is OFF, opening a new share with Active Fires
  // at Globe view must NOT be retired when Smart Layers is turned back ON.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm1 = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
    });
    const ctrl1 = createSmartLayersController({
      manager: fm1.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host: { available: (id) => (id === 'local-firms' ? true : undefined) },
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 500_000 });
    await advance(LONG_DWELL_MS);
    ctrl1.setEnabled(false);
    const session = ctrl1.exportSession();
    ctrl1.destroy();

    const fm2 = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
    });
    const ctrl2 = createSmartLayersController({
      manager: fm2.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage({ 'gev:smart-layers:v1': '0' }),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      hasShareState: () => true,
      host: { session },
    });
    ctrl2.notifyInitialShareRestoreSettled();
    fc.setPose({ height: 10_000_000 });
    await fm2.manager.setEnabled('local-firms', true, {
      origin: LAYER_RESTORE_ORIGINS.share,
    });
    ctrl2.notifyNavigationRestoreSettled();
    ctrl2.setEnabled(true);
    await advance(LONG_DWELL_MS);

    assert.equal(
      fm2.manager.isEnabled('local-firms'),
      true,
      'new share Active Fires must not be claimed or retired after off->renderer-switch->on',
    );
    assert.equal(ctrl2.isAuto('local-firms'), false);
    ctrl2.destroy();
  }
});

test('R6 #1–#4: renderer handoff vs second share, direct adoption during retirement, Undo entering Stories pause, and refused Undo rollback', async () => {
  const makeStdMod = (id, overrides = {}) => ({
    id,
    name: id,
    init: () => true,
    enable: () => true,
    disable: () => true,
    update: () => true,
    getStats: () => ({ lastUpdate: 1 }),
    ...overrides,
  });
  const makeGate = () => {
    let open;
    const promise = new Promise((r) => {
      open = r;
    });
    return { open, promise };
  };
  const spin = async () => {
    for (let i = 0; i < 60; i++) await Promise.resolve();
  };

  // R6 #1: Second share link arriving during renderer-switch resume hydration
  // must NOT be treated as part of the initial handoff or retired at Globe.
  {
    const { timers: t1, advance: adv1 } = fakeTimers();
    const fc1 = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm1 = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
    });
    const ctrl1 = createSmartLayersController({
      manager: fm1.manager,
      camera: fc1.camera,
      timers: t1,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await adv1(SETTLE_MS);
    fc1.moveTo({ height: 5_000 });
    await adv1(LONG_DWELL_MS);
    const session = ctrl1.exportSession();
    ctrl1.destroy();

    let paused = true;
    const transitUpdate = makeGate();
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 5_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'transit' ? { update: () => transitUpdate.promise } : {},
        ),
      );
    }
    manager.finalizeRegistrations(
      LAYER_STATE_REGISTRY.filter((r) => manager.layers.has(r.id)),
    );
    const coordinator = new LayerStateCoordinator(manager, null, {
      storage: memoryStorage(),
    });
    const initial = coordinator.start({
      shareLayerState: {
        enabledLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      },
    });
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      storage: memoryStorage(),
      paused: () => paused,
      host: { session },
      hasShareState: () => true,
    });
    await initial;
    paused = false;
    ctrl.notifyInitialShareRestoreSettled();
    await advance(SETTLE_MS);
    await spin();
    assert.equal(ctrl.isAuto('rail'), true);

    paused = true;
    fc.moveTo({ height: 10_000_000 });
    ctrl.syncPause();
    const nav = coordinator.applyShareLayerState({
      shareLayerState: { enabledLayerIds: ['rail'] },
    });
    await spin();
    transitUpdate.open(true);
    await nav;
    paused = false;
    ctrl.notifyNavigationRestoreSettled();
    await advance(LONG_DWELL_MS);
    await spin();

    assert.equal(
      manager.isEnabled('rail'),
      true,
      'second share Rail stays ON after renderer switch',
    );
    assert.deepEqual(coordinator.getDurableState().enabledLayerIds, ['rail']);
    coordinator.destroy();
    ctrl.destroy();
  }

  // R6 #2: Direct satellite adoption while Smart Layers retirement is in flight supersedes the disable.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    const satDisable = makeGate();
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'satellites' ? { disable: () => satDisable.promise } : {},
        ),
      );
    }
    manager.finalizeRegistrations(
      LAYER_STATE_REGISTRY.filter((r) => manager.layers.has(r.id)),
    );
    const coordinator = new LayerStateCoordinator(manager, null, {
      storage: memoryStorage(),
    });
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS);

    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS);
    await spin();
    assert.equal(
      manager.getLayerLifecycleState('satellites').lifecycleState,
      'disabling',
    );

    const bindings = new LayerBindings({});
    bindings._dataManager = manager;
    bindings._persistAwarenessSelection({
      detail: { origin: 'user', layerId: 'satellites', id: 25544 },
    });
    assert.ok(ctrl.getState().sessionLockedOn.includes('satellites'));
    satDisable.open(true);
    await spin();
    await advance(LONG_DWELL_MS);

    assert.equal(
      manager.isEnabled('satellites'),
      true,
      'adopted Satellites supersedes in-flight Smart Layers retirement and stays ON',
    );
    assert.ok(
      coordinator.getDurableState().enabledLayerIds.includes('satellites'),
    );
    coordinator.destroy();
    ctrl.destroy();
  }

  // R6 #3: Entering pause (e.g. Stories) mid-Undo stops remaining Undo layer changes.
  {
    let paused = false;
    const trafficDisable = makeGate();
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'traffic' ? { disable: () => trafficDisable.promise } : {},
        ),
      );
    }
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const calls = [];
    manager.subscribeVisibilityRequests((e) =>
      calls.push([e.layerId, e.enabled, e.origin]),
    );
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      paused: () => paused,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    fc.moveTo({ height: 80_000 });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    fc.moveTo({ height: 5_000 });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);

    const undoPromise = ctrl.undo();
    await spin();
    assert.deepEqual(calls.at(-1), ['traffic', false, 'user']);
    paused = true;
    ctrl.syncPause();
    const beforePause = calls.length;
    trafficDisable.open(true);
    await undoPromise;
    await spin();

    assert.deepEqual(
      calls.slice(beforePause),
      [],
      'Undo must issue zero layer calls once paused',
    );
    assert.equal(manager.isEnabled('weather-radar'), false);
    assert.equal(manager.isEnabled('transit'), true);
    ctrl.destroy();
  }

  // R6 #4: Refused Undo disable returns false, rolls back lock, preserves AUTO, and skips undone telemetry.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(id, id === 'earthquakes' ? { disable: () => false } : {}),
      );
    }
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const events = [];
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host: {
        available: (id) =>
          id === 'local-firms' ||
          id === 'fire-perimeters' ||
          id === 'weather-lightning'
            ? false
            : undefined,
        onEvent: (e) => events.push(e),
      },
    });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    fc.moveTo({ height: 3_500_000 });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    assert.equal(manager.isEnabled('earthquakes'), true);

    const undone = await ctrl.undo();
    assert.equal(undone, false, 'refused Undo returns false');
    assert.equal(manager.isEnabled('earthquakes'), true);
    assert.equal(
      ctrl.isAuto('earthquakes'),
      true,
      'refused Undo keeps AUTO ownership on still-visible layer',
    );
    assert.deepEqual(ctrl.getState().sessionLockedOff, []);
    assert.equal(
      events.some((e) => e.name === 'smart_layers.undone'),
      false,
      'refused Undo emits no smart_layers.undone telemetry',
    );
    ctrl.destroy();
  }
});

test('R7 #1–#3: overlapping retirements + adoption, adoption while Undo disables, and switch-off mid-Undo', async () => {
  const makeStdMod = (id, overrides = {}) => ({
    id,
    name: id,
    init: () => true,
    enable: () => true,
    disable: () => true,
    update: () => true,
    getStats: () => ({ lastUpdate: 1 }),
    ...overrides,
  });
  const makeGate = () => {
    let open;
    const promise = new Promise((r) => {
      open = r;
    });
    return { open, promise };
  };
  const spin = async () => {
    for (let i = 0; i < 60; i++) await Promise.resolve();
  };

  // R7 #1: Moving Regional -> Metro while Satellites retirement is pending neither aborts
  // the retirement nor queues a duplicate disable, and direct adoption still supersedes it.
  {
    const first = makeGate();
    let disableCount = 0;
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'satellites'
            ? {
                disable: () => (++disableCount === 1 ? first.promise : true),
              }
            : {},
        ),
      );
    }
    manager.finalizeRegistrations(
      LAYER_STATE_REGISTRY.filter((r) => manager.layers.has(r.id)),
    );
    const coordinator = new LayerStateCoordinator(manager, null, {
      storage: memoryStorage(),
    });
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS);
    await spin();
    fc.moveTo({ height: 80_000 });
    await advance(SETTLE_MS);
    await spin();
    assert.equal(disableCount, 1);
    assert.equal(
      manager.getLayerLifecycleState('satellites').lifecycleState,
      'disabling',
    );

    const bindings = new LayerBindings({});
    bindings._dataManager = manager;
    bindings._persistAwarenessSelection({
      detail: { origin: 'user', layerId: 'satellites', id: 25544 },
    });
    first.open(true);
    await spin();
    await advance(LONG_DWELL_MS);

    assert.equal(manager.isEnabled('satellites'), true);
    assert.ok(ctrl.getState().sessionLockedOn.includes('satellites'));
    assert.ok(
      coordinator.getDurableState().enabledLayerIds.includes('satellites'),
    );
    coordinator.destroy();
    ctrl.destroy();
  }

  // R7 #2: Direct satellite adoption while Undo disables Satellites supersedes Undo and keeps Satellites ON.
  {
    const disableGate = makeGate();
    let delayDisable = false;
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'satellites'
            ? { disable: () => (delayDisable ? disableGate.promise : true) }
            : {},
        ),
      );
    }
    manager.finalizeRegistrations(
      LAYER_STATE_REGISTRY.filter((r) => manager.layers.has(r.id)),
    );
    const coordinator = new LayerStateCoordinator(manager, null, {
      storage: memoryStorage(),
    });
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 500_000 });
    await advance(LONG_DWELL_MS);
    await spin();
    fc.moveTo({ height: 10_000_000 });
    await advance(SETTLE_MS);
    await spin();

    delayDisable = true;
    const undoPromise = ctrl.undo();
    await spin();
    const bindings = new LayerBindings({});
    bindings._dataManager = manager;
    bindings._persistAwarenessSelection({
      detail: { origin: 'user', layerId: 'satellites', id: 25544 },
    });
    disableGate.open(true);
    await undoPromise;
    await spin();

    assert.equal(manager.isEnabled('satellites'), true);
    assert.equal(
      ctrl.getState().sessionLockedOff.includes('satellites'),
      false,
    );
    assert.ok(ctrl.getState().sessionLockedOn.includes('satellites'));
    assert.ok(
      coordinator.getDurableState().enabledLayerIds.includes('satellites'),
    );
    coordinator.destroy();
    ctrl.destroy();
  }

  // R7 #3: Switching Smart Layers off while Undo awaits Traffic stops further Undo layer changes.
  {
    const trafficOff = makeGate();
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'traffic' ? { disable: () => trafficOff.promise } : {},
        ),
      );
    }
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const calls = [];
    manager.subscribeVisibilityRequests((e) =>
      calls.push([e.layerId, e.enabled, e.origin]),
    );
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    await spin();
    fc.moveTo({ height: 80_000 });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    await spin();
    fc.moveTo({ height: 5_000 });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    await spin();

    const undoPromise = ctrl.undo();
    await spin();
    ctrl.setEnabled(false);
    const beforeSwitchOff = calls.length;
    trafficOff.open(true);
    await undoPromise;
    await spin();

    assert.deepEqual(
      calls.slice(beforeSwitchOff),
      [],
      'switching Smart Layers off stops remaining Undo layer operations',
    );
    assert.equal(manager.isEnabled('transit'), true);
    assert.equal(manager.isEnabled('weather-radar'), false);
    ctrl.destroy();
  }

  // R8 bonus: Clear All (`clearSelectedLayers`, origin 'user') mid-Undo stops Undo
  // from re-enabling retired layers even while Clear All is still awaiting another disable.
  {
    const trafficOff = makeGate();
    const fireOff = makeGate();
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'traffic'
            ? { disable: () => trafficOff.promise }
            : id === 'fire-perimeters'
              ? { disable: () => fireOff.promise }
              : {},
        ),
      );
    }
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS);
    await spin();
    fc.moveTo({ height: 80_000 });
    await advance(SETTLE_MS);
    await spin();
    fc.moveTo({ height: 5_000 });
    await advance(SETTLE_MS);
    await spin();

    const undoPromise = ctrl.undo();
    await spin();
    const clearPromise = manager.clearSelectedLayers({ origin: 'user' });
    await spin();
    // Release Traffic BEFORE Clear All finishes Fire Perimeters!
    trafficOff.open(true);
    await undoPromise;
    fireOff.open(true);
    await clearPromise;
    await spin();
    assert.equal(
      manager.isEnabled('weather-radar'),
      false,
      'Clear All mid-Undo prevents Undo from bringing retired Weather Radar back ON',
    );
    assert.equal(manager.isEnabled('bikeshare'), false);
    ctrl.destroy();
  }

  // R9 #1: Explicit Clear All during a context-change pause does NOT trigger a
  // spontaneous post-unpause evaluation that pops Active Fires back on.
  {
    let paused = false;
    const radarOff = makeGate();
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'weather-radar' ? { disable: () => radarOff.promise } : {},
        ),
      );
    }
    manager.finalizeRegistrations(
      LAYER_STATE_REGISTRY.filter((r) => manager.layers.has(r.id)),
    );
    const coordinator = new LayerStateCoordinator(manager, null, {
      storage: memoryStorage(),
    });
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      paused: () => paused,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host: { available: (id) => (id === 'local-firms' ? true : undefined) },
    });
    await coordinator.start({
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      allowLocalState: false,
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS);
    await spin();

    const undoPromise = ctrl.undo();
    await spin();
    // Simulate ContextControls.clearSelectedLayers toggling pause around clearSelectedLayers.
    paused = true;
    ctrl.syncPause();
    await manager.clearSelectedLayers({ origin: 'user' });
    paused = false;
    ctrl.syncPause();
    radarOff.open(true);
    await undoPromise;
    await spin();
    assert.equal(manager.getEnabledLayerIds().size, 0);

    await advance(SETTLE_MS + LONG_DWELL_MS);
    await spin();
    assert.deepEqual(
      [...manager.getEnabledLayerIds()],
      [],
      'Clear All pause release must not spontaneously enable Active Fires with no camera input',
    );
    assert.deepEqual(coordinator.getDurableState().enabledLayerIds, []);
    coordinator.destroy();
    ctrl.destroy();
  }

  // R9 #2: Voice OFF superseding an in-flight Undo disable preserves sessionLockedOff
  // and does not restore AUTO ownership on Satellites.
  {
    const g = makeGate();
    const h = makeGate();
    let delay = false;
    let disables = 0;
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'satellites'
            ? {
                disable: () =>
                  !delay
                    ? true
                    : ++disables === 1
                      ? g.promise
                      : disables === 2
                        ? h.promise
                        : true,
              }
            : {},
        ),
      );
    }
    manager.finalizeRegistrations(
      LAYER_STATE_REGISTRY.filter((r) => manager.layers.has(r.id)),
    );
    const coordinator = new LayerStateCoordinator(manager, null, {
      storage: memoryStorage(),
    });
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host: { available: (id) => (id === 'local-firms' ? true : undefined) },
    });
    await coordinator.start({
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      allowLocalState: false,
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 500_000 });
    await advance(LONG_DWELL_MS);
    await spin();
    fc.moveTo({ height: 10_000_000 });
    await advance(SETTLE_MS);
    await spin();

    delay = true;
    const undoPromise = ctrl.undo();
    await spin();
    const voiceOff = manager.setEnabled('satellites', false, {
      origin: 'voice',
    });
    await spin();
    g.open(true);
    await spin();
    assert.ok(ctrl.getState().sessionLockedOff.includes('satellites'));
    assert.equal(ctrl.isAuto('satellites'), false);

    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS);
    await spin();
    h.open(true);
    await Promise.all([voiceOff, undoPromise]);
    await spin();

    fc.moveTo({ height: 10_000_000 });
    await advance(SETTLE_MS);
    await spin();
    assert.equal(
      manager.isEnabled('satellites'),
      false,
      'voice OFF superseding Undo keeps Satellites locked OFF across bands',
    );
    assert.equal(
      coordinator.getDurableState().enabledLayerIds.includes('satellites'),
      false,
    );
    coordinator.destroy();
    ctrl.destroy();
  }
});

test('R10 #1–#2: overlapping Undos preserve newer voice OFF lock and direct Clear All blocks Regional long-dwell Active Fires', async () => {
  const makeStdMod = (id, overrides = {}) => ({
    id,
    name: id,
    init: () => true,
    enable: () => true,
    disable: () => true,
    update: () => true,
    getStats: () => ({ lastUpdate: 1 }),
    ...overrides,
  });
  const makeGate = () => {
    let open;
    const promise = new Promise((r) => {
      open = r;
    });
    return { open, promise };
  };
  const spin = async () => {
    for (let i = 0; i < 60; i++) await Promise.resolve();
  };

  // R10 #1: A second toast's Undo starting while the first Undo awaits Satellites disable
  // must NOT erase the first Undo's superseded record when voice OFF arrives for Satellites.
  {
    const g = makeGate();
    const h = makeGate();
    let delay = false;
    let disables = 0;
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'satellites'
            ? {
                disable: () =>
                  !delay
                    ? true
                    : ++disables === 1
                      ? g.promise
                      : disables === 2
                        ? h.promise
                        : true,
              }
            : {},
        ),
      );
    }
    manager.finalizeRegistrations(
      LAYER_STATE_REGISTRY.filter((r) => manager.layers.has(r.id)),
    );
    const coordinator = new LayerStateCoordinator(manager, null, {
      storage: memoryStorage(),
    });
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host: { available: (id) => (id === 'local-firms' ? true : undefined) },
    });
    await coordinator.start({
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      allowLocalState: false,
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 500_000 });
    await advance(LONG_DWELL_MS);
    await spin();
    fc.moveTo({ height: 10_000_000 });
    await advance(SETTLE_MS);
    await spin();

    delay = true;
    const undo1 = ctrl.undo();
    await spin();
    assert.equal(
      manager.getLayerLifecycleState('satellites').lifecycleState,
      'disabling',
    );

    fc.moveTo({ height: 3_500_000 });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    await spin();
    assert.ok(ctrl.getLastTransition()?.enabled.includes('earthquakes'));
    const undo2 = ctrl.undo();
    await spin();

    const voiceOff = manager.setEnabled('satellites', false, {
      origin: 'voice',
    });
    await spin();
    g.open(true);
    await spin();
    assert.ok(ctrl.getState().sessionLockedOff.includes('satellites'));
    assert.equal(ctrl.isAuto('satellites'), false);

    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS);
    await spin();
    h.open(true);
    await Promise.all([undo1, undo2, voiceOff]);
    await spin();

    fc.moveTo({ height: 10_000_000 });
    await advance(SETTLE_MS);
    await spin();
    assert.equal(
      manager.isEnabled('satellites'),
      false,
      'voice OFF must survive overlapping Undos and a return to Globe',
    );
    assert.equal(
      coordinator.getDurableState().enabledLayerIds.includes('satellites'),
      false,
    );
    coordinator.destroy();
    ctrl.destroy();
  }

  // R10 #2: Calling LayerLifecycle.clearSelectedLayers() directly during District dwell
  // clears Cameras with the rest while Clear All awaits slow disables.
  {
    const trafficDisable = makeGate();
    let delay = false;
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'traffic'
            ? { disable: () => (delay ? trafficDisable.promise : true) }
            : id === 'cctv'
              ? { hasCamerasNear: () => true }
              : {},
        ),
      );
    }
    manager.finalizeRegistrations(
      LAYER_STATE_REGISTRY.filter((r) => manager.layers.has(r.id)),
    );
    const coordinator = new LayerStateCoordinator(manager, null, {
      storage: memoryStorage(),
    });
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await coordinator.start({
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      allowLocalState: false,
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 5_000 });
    await advance(SETTLE_MS);
    await spin();
    assert.equal(manager.isEnabled('traffic'), true);
    assert.equal(manager.isEnabled('cctv'), true);

    delay = true;
    const clearPromise = manager.clearSelectedLayers({ origin: 'user' });
    await spin();
    await advance(LONG_DWELL_MS);
    await spin();
    trafficDisable.open(true);
    await clearPromise;
    await advance(LONG_DWELL_MS);
    await spin();

    assert.deepEqual(
      [...manager.getEnabledLayerIds()],
      [],
      'direct Clear All during District dwell must leave all layers cleared including Cameras',
    );
    assert.deepEqual(coordinator.getDurableState().enabledLayerIds, []);
    coordinator.destroy();
    ctrl.destroy();
  }
});

test('R11 #1–#3: Clear All during retirement stays OFF, overlapping Undos preserve unrelated restores, and Clear All cancels pending clock settle', async () => {
  const makeStdMod = (id, overrides = {}) => ({
    id,
    name: id,
    init: () => true,
    enable: () => true,
    disable: () => true,
    update: () => true,
    getStats: () => ({ lastUpdate: 1 }),
    ...overrides,
  });
  const makeGate = () => {
    let open;
    const promise = new Promise((r) => {
      open = r;
    });
    return { open, promise };
  };
  const spin = async () => {
    for (let i = 0; i < 60; i++) await Promise.resolve();
  };

  // R11 #1: Clear All while Smart Layers is retiring Satellites must NOT abort
  // the retirement into LayerLifecycle's re-enable compensation path.
  {
    const satDisable = makeGate();
    let paused = false;
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'satellites' ? { disable: () => satDisable.promise } : {},
        ),
      );
    }
    manager.finalizeRegistrations(
      LAYER_STATE_REGISTRY.filter((r) => manager.layers.has(r.id)),
    );
    const coordinator = new LayerStateCoordinator(manager, null, {
      storage: memoryStorage(),
    });
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      paused: () => paused,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await coordinator.start({
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      allowLocalState: false,
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS);
    await spin();
    assert.equal(
      manager.getLayerLifecycleState('satellites').lifecycleState,
      'disabling',
    );

    paused = true;
    ctrl.syncPause();
    await manager.clearSelectedLayers({ origin: 'user' });
    paused = false;
    ctrl.syncPause();
    satDisable.open(true);
    await spin();
    await advance(SETTLE_MS + LONG_DWELL_MS);
    await spin();

    assert.deepEqual(
      [...manager.getEnabledLayerIds()],
      [],
      'Satellites must finish disabling cleanly OFF instead of re-enabling via abort compensation',
    );
    assert.deepEqual(coordinator.getDurableState().enabledLayerIds, []);
    assert.ok(ctrl.getState().sessionLockedOff.includes('satellites'));
    coordinator.destroy();
    ctrl.destroy();
  }

  // R11 #2: A second toast's Undo must not cancel unrelated layer restores in the first Undo.
  {
    const radarEnable = makeGate();
    let delay = false;
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'weather-radar'
            ? { enable: () => (delay ? radarEnable.promise : true) }
            : {},
        ),
      );
    }
    manager.finalizeRegistrations(
      LAYER_STATE_REGISTRY.filter((r) => manager.layers.has(r.id)),
    );
    const coordinator = new LayerStateCoordinator(manager, null, {
      storage: memoryStorage(),
    });
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host: { available: (id) => (id === 'local-firms' ? true : undefined) },
    });
    await coordinator.start({
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      allowLocalState: false,
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 500_000 });
    await advance(LONG_DWELL_MS);
    await spin();
    fc.moveTo({ height: 10_000_000 });
    await advance(SETTLE_MS);
    await spin();

    delay = true;
    const undo1 = ctrl.undo();
    await spin();
    assert.equal(
      manager.getLayerLifecycleState('weather-radar').lifecycleState,
      'enabling',
    );

    fc.moveTo({ height: 3_500_000 });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    await spin();
    assert.ok(ctrl.getLastTransition()?.enabled.includes('earthquakes'));
    const undo2 = ctrl.undo();
    await spin();

    radarEnable.open(true);
    await Promise.all([undo1, undo2]);
    await spin();

    assert.equal(manager.isEnabled('earthquakes'), false);
    assert.equal(manager.isEnabled('weather-radar'), true);
    assert.equal(manager.isEnabled('fire-perimeters'), true);
    assert.equal(manager.isEnabled('rail'), true);
    assert.ok(ctrl.getState().sessionLockedOn.includes('fire-perimeters'));
    assert.ok(ctrl.getState().sessionLockedOn.includes('rail'));
    assert.ok(ctrl.getState().sessionLockedOff.includes('earthquakes'));
    coordinator.destroy();
    ctrl.destroy();
  }

  // R11 #3: Clear All cancels any pending clock settle timer so it does not repopulate the cleared view.
  {
    const clk = fakeClock();
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY))
      manager.register(makeStdMod(id));
    manager.finalizeRegistrations(
      LAYER_STATE_REGISTRY.filter((r) => manager.layers.has(r.id)),
    );
    const coordinator = new LayerStateCoordinator(manager, null, {
      storage: memoryStorage(),
    });
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      clock: clk.clock,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await coordinator.start({
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      allowLocalState: false,
    });
    await advance(SETTLE_MS);
    clk.setReplay(300_000);
    await advance(TIME_SETTLE_MS);
    await spin();
    fc.moveTo({ height: 3_500_000 });
    await advance(SETTLE_MS);
    await spin();

    clk.setLive();
    await advance(TIME_SETTLE_MS - 1);
    await manager.clearSelectedLayers({ origin: 'user' });
    await spin();
    await advance(100);
    await spin();

    assert.deepEqual(
      [...manager.getEnabledLayerIds()],
      [],
      'Clear All must cancel pending Live/Replay clock settle timer',
    );
    assert.equal(ctrl.getLastTransition(), null);
    assert.equal(ctrl.getState().timeMode, 'live');
    coordinator.destroy();
    ctrl.destroy();
  }
});

test('R12 #1–#2: Clear All suppresses delayed pre-clear moveEnd while keeping next motion active, and retries failed retirement', async () => {
  const makeStdMod = (id, overrides = {}) => ({
    id,
    name: id,
    init: () => true,
    enable: () => true,
    disable: () => true,
    update: () => true,
    getStats: () => ({ lastUpdate: 1 }),
    ...overrides,
  });
  const makeGate = () => {
    let open;
    const promise = new Promise((r) => {
      open = r;
    });
    return { open, promise };
  };
  const spin = async () => {
    for (let i = 0; i < 60; i++) await Promise.resolve();
  };

  // R12 #1: Clear All clicked 400 ms after motion stops suppresses the delayed
  // 500 ms moveEnd from repopulating a stationary view, while a later genuine
  // camera move wakes Smart Layers normally.
  {
    let paused = false;
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY))
      manager.register(makeStdMod(id));
    manager.finalizeRegistrations(
      LAYER_STATE_REGISTRY.filter((r) => manager.layers.has(r.id)),
    );
    const coordinator = new LayerStateCoordinator(manager, null, {
      storage: memoryStorage(),
    });
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      paused: () => paused,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host: { available: (id) => (id === 'local-firms' ? true : undefined) },
    });
    await coordinator.start({
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      allowLocalState: false,
    });
    await advance(SETTLE_MS);

    fc.setPose({ height: 500_000 });
    fc.emit('moveStart');
    fc.emit('changed');
    await advance(400);

    paused = true;
    ctrl.syncPause();
    await manager.clearSelectedLayers({ origin: 'user' });
    paused = false;
    ctrl.syncPause();
    await spin();
    assert.deepEqual([...manager.getEnabledLayerIds()], []);

    await advance(100);
    fc.emit('moveEnd');
    await advance(LONG_DWELL_MS + SETTLE_MS);
    await spin();
    assert.deepEqual(
      [...manager.getEnabledLayerIds()],
      [],
      'delayed moveEnd from pre-clear motion must not repopulate stationary view',
    );
    assert.equal(ctrl.getLastTransition(), null);

    // Next genuine camera movement still works normally.
    fc.setPose({ height: 25_000 });
    fc.emit('moveStart');
    fc.emit('changed');
    fc.emit('moveEnd');
    await advance(SETTLE_MS);
    await spin();
    assert.equal(
      manager.isEnabled('transit'),
      true,
      'subsequent genuine camera move wakes Smart Layers normally',
    );
    coordinator.destroy();
    ctrl.destroy();
  }

  // R12 #2: If a pending Smart Layers retirement skipped by Clear All fails,
  // Smart Layers issues one follow-up disable so the view honors Clear All.
  {
    const hold = makeGate();
    let disableCount = 0;
    let paused = false;
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'satellites'
            ? { disable: () => (++disableCount === 1 ? hold.promise : true) }
            : {},
        ),
      );
    }
    manager.finalizeRegistrations(
      LAYER_STATE_REGISTRY.filter((r) => manager.layers.has(r.id)),
    );
    const coordinator = new LayerStateCoordinator(manager, null, {
      storage: memoryStorage(),
    });
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      paused: () => paused,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await coordinator.start({
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      allowLocalState: false,
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS);
    await spin();
    assert.equal(
      manager.getLayerLifecycleState('satellites').lifecycleState,
      'disabling',
    );

    paused = true;
    ctrl.syncPause();
    await manager.clearSelectedLayers({ origin: 'user' });
    paused = false;
    ctrl.syncPause();
    hold.open(false);
    await spin();
    await advance(SETTLE_MS + LONG_DWELL_MS);
    await spin();

    assert.equal(disableCount, 2);
    assert.deepEqual(
      [...manager.getEnabledLayerIds()],
      [],
      'failed pending retirement skipped by Clear All is retried cleanly OFF',
    );
    assert.deepEqual(coordinator.getDurableState().enabledLayerIds, []);
    assert.ok(ctrl.getState().sessionLockedOff.includes('satellites'));
    coordinator.destroy();
    ctrl.destroy();
  }
});

test('R13 #1–#2: scene ON supersedes Clear All retry and sub-threshold post-clear zoom across band boundary fires settle', async () => {
  const makeStdMod = (id, overrides = {}) => ({
    id,
    name: id,
    init: () => true,
    enable: () => true,
    disable: () => true,
    update: () => true,
    getStats: () => ({ lastUpdate: 1 }),
    ...overrides,
  });
  const makeGate = () => {
    let open;
    const promise = new Promise((r) => {
      open = r;
    });
    return { open, promise };
  };
  const spin = async () => {
    for (let i = 0; i < 60; i++) await Promise.resolve();
  };

  // R13 #1: A scene enabling Satellites while paused after Clear All supersedes
  // the pre-clear pending retirement and must NOT trigger Clear All's OFF retry.
  {
    const hold = makeGate();
    let disableCount = 0;
    let paused = false;
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'satellites'
            ? { disable: () => (++disableCount === 1 ? hold.promise : true) }
            : {},
        ),
      );
    }
    manager.finalizeRegistrations(
      LAYER_STATE_REGISTRY.filter((r) => manager.layers.has(r.id)),
    );
    const coordinator = new LayerStateCoordinator(manager, null, {
      storage: memoryStorage(),
    });
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      paused: () => paused,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await coordinator.start({
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      allowLocalState: false,
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS);
    await spin();
    assert.equal(
      manager.getLayerLifecycleState('satellites').lifecycleState,
      'disabling',
    );

    paused = true;
    ctrl.syncPause();
    await manager.clearSelectedLayers({ origin: 'user' });
    paused = false;
    ctrl.syncPause();
    await spin();

    paused = true;
    ctrl.syncPause();
    const sceneReq = manager.setEnabled('satellites', true, {
      origin: 'scene',
    });
    hold.open(true);
    await spin();
    const sceneResult = await sceneReq;
    await spin();

    assert.equal(sceneResult, true);
    assert.equal(
      manager.isEnabled('satellites'),
      true,
      'scene request must keep Satellites ON without Clear All retry interfering',
    );
    assert.equal(disableCount, 1);
    coordinator.destroy();
    ctrl.destroy();
  }

  // R13 #2: A sub-threshold post-clear zoom crossing a band boundary during the
  // 500 ms moveEnd window is detected by pose comparison and triggers settle.
  {
    let paused = false;
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY))
      manager.register(makeStdMod(id));
    manager.finalizeRegistrations(
      LAYER_STATE_REGISTRY.filter((r) => manager.layers.has(r.id)),
    );
    const coordinator = new LayerStateCoordinator(manager, null, {
      storage: memoryStorage(),
    });
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      paused: () => paused,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await coordinator.start({
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      allowLocalState: false,
    });
    await advance(SETTLE_MS);

    fc.setPose({ height: 6_161_000 });
    fc.emit('moveStart');
    fc.emit('changed');
    await advance(400);

    paused = true;
    ctrl.syncPause();
    await manager.clearSelectedLayers({ origin: 'user' });
    paused = false;
    ctrl.syncPause();
    await spin();
    assert.deepEqual([...manager.getEnabledLayerIds()], []);

    // Small 2 km zoom below `changed` threshold crossing into Continental (< 6,160 km).
    await advance(40);
    fc.setPose({ height: 6_159_000 });
    await advance(500);
    fc.emit('moveEnd');
    await advance(SETTLE_MS);
    await spin();

    assert.equal(
      manager.isEnabled('earthquakes'),
      true,
      'genuine post-clear zoom crossing band boundary must trigger Continental settle',
    );
    coordinator.destroy();
    ctrl.destroy();
  }
});

test('R14 #1–#2: mid-Clear-All scene ON is never re-marked for retry and paused retirement failure retries on resume', async () => {
  const makeStdMod = (id, overrides = {}) => ({
    id,
    name: id,
    init: () => true,
    enable: () => true,
    disable: () => true,
    update: () => true,
    getStats: () => ({ lastUpdate: 1 }),
    ...overrides,
  });
  const makeGate = () => {
    let open;
    const promise = new Promise((r) => {
      open = r;
    });
    return { open, promise };
  };
  const spin = async () => {
    for (let i = 0; i < 60; i++) await Promise.resolve();
  };

  // R14 #1: Scene requesting Satellites ON while Clear All is mid-batch (disabling
  // Vessels before Flights) must permanently supersede the pending Satellites disable.
  {
    const flightHold = makeGate();
    const vesselHold = makeGate();
    const satHold = makeGate();
    let satDisables = 0;
    let paused = false;
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'flights'
            ? { disable: () => flightHold.promise }
            : id === 'ais-live-vessels'
              ? { disable: () => vesselHold.promise }
              : id === 'satellites'
                ? {
                    disable: () =>
                      ++satDisables === 1 ? satHold.promise : true,
                  }
                : {},
        ),
      );
    }
    manager.finalizeRegistrations(
      LAYER_STATE_REGISTRY.filter((r) => manager.layers.has(r.id)),
    );
    const coordinator = new LayerStateCoordinator(manager, null, {
      storage: memoryStorage(),
    });
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      paused: () => paused,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await coordinator.start({
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      allowLocalState: false,
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS);
    await spin();
    assert.equal(
      manager.getLayerLifecycleState('satellites').lifecycleState,
      'disabling',
    );

    const clearing = manager.clearSelectedLayers({ origin: 'user' });
    await spin();
    paused = true;
    ctrl.syncPause();
    const sceneReq = manager.setEnabled('satellites', true, {
      origin: 'scene',
    });
    await spin();
    vesselHold.open(true);
    await spin();
    satHold.open(true);
    await spin();
    const sceneResult = await sceneReq;
    flightHold.open(true);
    await clearing;
    await spin();

    assert.equal(sceneResult, true);
    assert.equal(
      manager.isEnabled('satellites'),
      true,
      'subsequent Clear All target disable must never re-arm retry for scene-owned Satellites',
    );
    assert.equal(satDisables, 1);

    // Resume from scene pause and settle again: Satellites stays ON and non-AUTO.
    paused = false;
    ctrl.syncPause();
    await advance(SETTLE_MS + LONG_DWELL_MS);
    await spin();
    fc.moveTo({ height: 140_000 });
    await advance(SETTLE_MS + LONG_DWELL_MS);
    await spin();
    assert.equal(
      manager.isEnabled('satellites'),
      true,
      'scene-owned Satellites remains visible after resume and another camera settle',
    );
    assert.equal(ctrl.isAuto('satellites'), false);
    coordinator.destroy();
    ctrl.destroy();
  }

  // R15: Scene taking over Satellites during a pending retirement (without Clear All)
  // releases AUTO ownership so resume + settle leaves Satellites visible and non-AUTO.
  {
    const satHold = makeGate();
    let paused = false;
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'satellites' ? { disable: () => satHold.promise } : {},
        ),
      );
    }
    manager.finalizeRegistrations(
      LAYER_STATE_REGISTRY.filter((r) => manager.layers.has(r.id)),
    );
    const coordinator = new LayerStateCoordinator(manager, null, {
      storage: memoryStorage(),
    });
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      paused: () => paused,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await coordinator.start({
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      allowLocalState: false,
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS);
    await spin();
    assert.equal(
      manager.getLayerLifecycleState('satellites').lifecycleState,
      'disabling',
    );

    paused = true;
    ctrl.syncPause();
    const sceneOn = manager.setEnabled('satellites', true, { origin: 'scene' });
    satHold.open(true);
    assert.equal(await sceneOn, true);
    await spin();

    paused = false;
    ctrl.syncPause();
    await advance(SETTLE_MS + LONG_DWELL_MS);
    await spin();
    assert.equal(
      manager.isEnabled('satellites'),
      true,
      'scene-owned Satellites survives playback resume without Clear All',
    );
    assert.equal(ctrl.isAuto('satellites'), false);
    coordinator.destroy();
    ctrl.destroy();
  }

  // R14 #2: A pending Satellites retirement rejected during a pause defers its
  // Clear All retry until pause resumes, then turns Satellites cleanly OFF.
  {
    const satHold = makeGate();
    let satDisables = 0;
    let paused = false;
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(
          id,
          id === 'satellites'
            ? { disable: () => (++satDisables === 1 ? satHold.promise : true) }
            : {},
        ),
      );
    }
    manager.finalizeRegistrations(
      LAYER_STATE_REGISTRY.filter((r) => manager.layers.has(r.id)),
    );
    const coordinator = new LayerStateCoordinator(manager, null, {
      storage: memoryStorage(),
    });
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      paused: () => paused,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await coordinator.start({
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      allowLocalState: false,
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS);
    await spin();

    paused = true;
    ctrl.syncPause();
    await manager.clearSelectedLayers({ origin: 'user' });
    paused = false;
    ctrl.syncPause();
    await spin();

    paused = true;
    ctrl.syncPause();
    satHold.open(false);
    await spin();
    assert.equal(satDisables, 1, 'no retry while paused for scene');

    paused = false;
    ctrl.syncPause();
    await advance(SETTLE_MS + LONG_DWELL_MS);
    await spin();

    assert.equal(satDisables, 2);
    assert.equal(
      manager.isEnabled('satellites'),
      false,
      'deferred Clear All retry executes on resume and turns Satellites OFF',
    );
    assert.ok(ctrl.getState().sessionLockedOff.includes('satellites'));
    coordinator.destroy();
    ctrl.destroy();
  }
});

test('R17 #1–#2: back-to-back pauses drop un-restored AUTO snapshot and first settle does not reclaim scene-enabled failed startup default', async () => {
  const makeStdMod = (id, overrides = {}) => ({
    id,
    name: id,
    init: () => true,
    enable: () => true,
    disable: () => true,
    update: () => true,
    getStats: () => ({ lastUpdate: 1 }),
    ...overrides,
  });
  const spin = async () => {
    for (let i = 0; i < 60; i++) await Promise.resolve();
  };

  // R17 #1: Scene 1 turns Satellites off; Scene 2 starts 300 ms after resume
  // (before the 1,300 ms settle) and turns Satellites on -> Scene 2 owns it.
  {
    let paused = false;
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY))
      manager.register(makeStdMod(id));
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      paused: () => paused,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS);
    assert.equal(ctrl.isAuto('satellites'), true);

    paused = true;
    ctrl.syncPause();
    await manager.setEnabled('satellites', false, { origin: 'scene' });
    fc.moveTo({ height: 500_000 });
    paused = false;
    ctrl.syncPause();
    await advance(300);
    assert.equal(ctrl.isAuto('satellites'), false);
    assert.equal(manager.isEnabled('satellites'), false);

    paused = true;
    ctrl.syncPause();
    await manager.setEnabled('satellites', true, { origin: 'scene' });
    paused = false;
    ctrl.syncPause();
    await advance(SETTLE_MS);
    await spin();

    assert.equal(
      manager.isEnabled('satellites'),
      true,
      'second playback turning on Satellites after first left it off must keep it visible',
    );
    assert.equal(ctrl.isAuto('satellites'), false);
    ctrl.destroy();
  }

  // R17 #2: Failed initial startup default later enabled by a scene before the
  // first settle must NOT be reclaimed by phase === 'starting'.
  {
    let paused = false;
    let rejectSat = true;
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register(
        makeStdMod(id, id === 'satellites' ? { enable: () => !rejectSat } : {}),
      );
    }
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      const ok = await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
      assert.equal(ok, id !== 'satellites');
    }
    rejectSat = false;

    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      paused: () => paused,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    assert.equal(ctrl.isAuto('satellites'), false);

    paused = true;
    ctrl.syncPause();
    await manager.setEnabled('satellites', true, { origin: 'scene' });
    fc.moveTo({ height: 500_000 });
    paused = false;
    ctrl.syncPause();
    await advance(SETTLE_MS);
    await spin();

    assert.equal(
      manager.isEnabled('satellites'),
      true,
      'first settle must not reclaim a startup default enabled by a scene',
    );
    assert.equal(ctrl.isAuto('satellites'), false);
    ctrl.destroy();
  }
});

test('R18 #1–#2: first OFF triggering syncPause preserves pausedAutoIds and scene ON before syncPause keeps scene ownership', async () => {
  const makeStdMod = (id, overrides = {}) => ({
    id,
    name: id,
    init: () => true,
    enable: () => true,
    disable: () => true,
    update: () => true,
    getStats: () => ({ lastUpdate: 1 }),
    ...overrides,
  });
  const spin = async () => {
    for (let i = 0; i < 60; i++) await Promise.resolve();
  };

  // R18 #1: A story hold turning off the first AUTO layer (flights) BEFORE
  // syncPause() runs still snapshots flights into pausedAutoIds so leaving
  // Stories restores AUTO ownership on all three startup layers.
  {
    let paused = false;
    const clk = fakeClock();
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY))
      manager.register(makeStdMod(id));
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      clock: clk.clock,
      timers,
      storage: memoryStorage(),
      paused: () => paused,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS);

    // Pause becomes true AND the hold immediately turns off flights BEFORE syncPause().
    paused = true;
    await manager.setEnabled('flights', false, { origin: 'scene' });
    await manager.setEnabled('satellites', false, { origin: 'scene' });
    await manager.setEnabled('ais-live-vessels', false, { origin: 'scene' });
    ctrl.syncPause();

    // Hold releases and restores all three BEFORE syncPause() (origin 'programmatic').
    paused = false;
    await manager.setEnabled('flights', true, { origin: 'programmatic' });
    await manager.setEnabled('satellites', true, { origin: 'programmatic' });
    await manager.setEnabled('ais-live-vessels', true, {
      origin: 'programmatic',
    });
    ctrl.syncPause();
    await advance(SETTLE_MS);
    await spin();

    assert.equal(ctrl.isAuto('flights'), true);
    assert.equal(ctrl.isAuto('satellites'), true);
    assert.equal(ctrl.isAuto('ais-live-vessels'), true);

    clk.setReplay(24 * 3_600_000);
    await advance(TIME_SETTLE_MS);
    await spin();
    assert.equal(
      manager.isEnabled('flights'),
      false,
      'flights retains AUTO ownership across Stories hold and retires in replay',
    );
    ctrl.destroy();
  }

  // R18 #2: Second scene queueing Satellites ON immediately before syncPause()
  // does NOT reclaim Satellites from Pause #1's snapshot.
  {
    let paused = false;
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY))
      manager.register(makeStdMod(id));
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      paused: () => paused,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS);
    assert.equal(ctrl.isAuto('satellites'), true);

    paused = true;
    ctrl.syncPause();
    await manager.setEnabled('satellites', false, { origin: 'scene' });
    fc.moveTo({ height: 500_000 });
    paused = false;
    ctrl.syncPause();
    await advance(300);

    paused = true;
    const enabling = manager.setEnabled('satellites', true, {
      origin: 'scene',
    });
    ctrl.syncPause();
    await enabling;
    paused = false;
    ctrl.syncPause();
    await advance(SETTLE_MS);
    await spin();

    assert.equal(
      manager.isEnabled('satellites'),
      true,
      'second scene queuing ON before syncPause keeps Satellites visible after resume',
    );
    assert.equal(ctrl.isAuto('satellites'), false);
    ctrl.destroy();
  }
});

test('R19 #1–#3: single scene multi-shot keeps final shot ON, Stories restore preserves off->on ownership, and already-paused startup preserves AUTO across hold', async () => {
  const makeStdMod = (id, overrides = {}) => ({
    id,
    name: id,
    init: () => true,
    enable: () => true,
    disable: () => true,
    update: () => true,
    getStats: () => ({ lastUpdate: 1 }),
    ...overrides,
  });
  const spin = async () => {
    for (let i = 0; i < 60; i++) await Promise.resolve();
  };

  // R19 #1: One uninterrupted Core scene turns Satellites off in shot 1 and on
  // in shot 2 at 500 km -> resume keeps Satellites visible and non-AUTO.
  {
    let paused = false;
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY))
      manager.register(makeStdMod(id));
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      paused: () => paused,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS);
    assert.equal(ctrl.isAuto('satellites'), true);

    paused = true;
    ctrl.syncPause();
    await manager.setEnabled('satellites', false, { origin: 'scene' });
    fc.moveTo({ height: 500_000 });
    await manager.setEnabled('satellites', true, { origin: 'scene' });
    paused = false;
    ctrl.syncPause();
    await advance(SETTLE_MS);
    await spin();

    assert.equal(
      manager.isEnabled('satellites'),
      true,
      'final shot enabling Satellites keeps it ON after playback ends',
    );
    assert.equal(ctrl.isAuto('satellites'), false);
    ctrl.destroy();
  }

  // R19 #2: Visiting a hold (origin 'scene' OFF -> 'programmatic' ON) while
  // Smart Layers is switched OFF preserves remembered AUTO ownership on switch-on.
  {
    let paused = false;
    const clk = fakeClock();
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY))
      manager.register(makeStdMod(id));
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      clock: clk.clock,
      timers,
      storage: memoryStorage(),
      paused: () => paused,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host: { timeCapable: () => false },
    });
    await advance(SETTLE_MS);
    ctrl.setEnabled(false);

    paused = true;
    ctrl.syncPause();
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, false, { origin: 'scene' });
    }
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, { origin: 'programmatic' });
    }
    paused = false;
    ctrl.syncPause();
    ctrl.setEnabled(true);
    await advance(SETTLE_MS);
    await spin();

    assert.equal(ctrl.isAuto('flights'), true);
    clk.setReplay(86_400_000);
    await advance(TIME_SETTLE_MS);
    await spin();
    assert.equal(
      manager.isEnabled('flights'),
      false,
      'switch-on after Stories hold restores AUTO ownership and retires in replay',
    );
    ctrl.destroy();
  }

  // R19 #3: Starting already paused (e.g. loading screen) and entering/leaving
  // a Stories hold before ever unpausing preserves AUTO ownership for all three start layers.
  {
    let paused = true;
    const clk = fakeClock();
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY))
      manager.register(makeStdMod(id));
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      clock: clk.clock,
      timers,
      storage: memoryStorage(),
      paused: () => paused,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host: { timeCapable: () => false },
    });

    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, false, { origin: 'scene' });
    }
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, { origin: 'programmatic' });
    }
    paused = false;
    ctrl.syncPause();
    await advance(SETTLE_MS);
    await spin();

    assert.equal(ctrl.isAuto('flights'), true);
    assert.equal(ctrl.isAuto('satellites'), true);
    assert.equal(ctrl.isAuto('ais-live-vessels'), true);
    clk.setReplay(86_400_000);
    await advance(TIME_SETTLE_MS);
    await spin();
    assert.equal(
      manager.isEnabled('flights'),
      false,
      'startup pause + Stories hold preserves AUTO ownership into replay',
    );
    ctrl.destroy();
  }

  // R20 (P3): Nested Hosted story hold temporarily showing Flights & Satellites
  // (`origin: 'story'`) then closing back to Stories list and restoring via
  // `origin: 'programmatic'` preserves AUTO ownership for all three start layers.
  {
    let paused = false;
    const clk = fakeClock();
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY))
      manager.register(makeStdMod(id));
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      clock: clk.clock,
      timers,
      storage: memoryStorage(),
      paused: () => paused,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host: { timeCapable: () => false },
    });
    await advance(SETTLE_MS);

    paused = true;
    ctrl.syncPause();
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, false, { origin: 'story' });
    }
    // Nested story frame temporarily shows flights & satellites, then closes back to list.
    await manager.setEnabled('flights', true, { origin: 'story' });
    await manager.setEnabled('satellites', true, { origin: 'story' });
    await manager.setEnabled('flights', false, { origin: 'story' });
    await manager.setEnabled('satellites', false, { origin: 'story' });
    // Leaving Stories restores all three via 'programmatic'.
    for (const id of ['flights', 'satellites', 'ais-live-vessels']) {
      await manager.setEnabled(id, true, { origin: 'programmatic' });
    }
    paused = false;
    ctrl.syncPause();
    await advance(SETTLE_MS);
    await spin();

    assert.equal(ctrl.isAuto('flights'), true);
    assert.equal(ctrl.isAuto('satellites'), true);
    assert.equal(ctrl.isAuto('ais-live-vessels'), true);
    clk.setReplay(86_400_000);
    await advance(TIME_SETTLE_MS);
    await spin();
    assert.equal(
      manager.isEnabled('flights'),
      false,
      'nested story playback showing AUTO layers still restores AUTO and retires Flights in free-tier replay',
    );
    ctrl.destroy();
  }
});

test('R22: hashchange share stays dormant without adding layers, and Back to local step regains AUTO on start layers', async () => {
  // 1. A real share opened mid-session enters dormant and keeps exact share layers until band changes.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
    });
    let paused = false;
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      paused: () => paused,
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    assert.equal(ctrl.getState().phase, 'active');

    // Incoming Regional share with ONLY Satellites enabled.
    paused = true;
    ctrl.syncPause();
    fc.setPose({ height: 500_000 });
    await fm.manager.setEnabled('flights', false, {
      origin: LAYER_RESTORE_ORIGINS.share,
    });
    await fm.manager.setEnabled('ais-live-vessels', false, {
      origin: LAYER_RESTORE_ORIGINS.share,
    });
    await fm.manager.setEnabled('satellites', true, {
      origin: LAYER_RESTORE_ORIGINS.share,
    });
    paused = false;
    ctrl.notifyNavigationRestoreSettled({ isShare: true });
    assert.equal(ctrl.getState().phase, 'dormant');
    assert.deepEqual(ctrl.getState().autoActiveIds, []);

    await advance(LONG_DWELL_MS);
    assert.equal(ctrl.getState().phase, 'dormant');
    assert.equal(fm.manager.isEnabled('satellites'), true);
    assert.equal(fm.manager.isEnabled('flights'), false);
    assert.equal(fm.manager.isEnabled('ais-live-vessels'), false);
    assert.equal(fm.manager.isEnabled('weather-radar'), false);
    assert.equal(fm.manager.isEnabled('earthquakes'), false);

    // 2. Pressing Back to the previous local Globe step restores AUTO on all three start layers.
    paused = true;
    ctrl.syncPause();
    fc.setPose({ height: 10_000_000 });
    await fm.manager.setEnabled('flights', true, {
      origin: LAYER_RESTORE_ORIGINS.local,
    });
    await fm.manager.setEnabled('satellites', true, {
      origin: LAYER_RESTORE_ORIGINS.local,
    });
    await fm.manager.setEnabled('ais-live-vessels', true, {
      origin: LAYER_RESTORE_ORIGINS.local,
    });
    paused = false;
    ctrl.notifyNavigationRestoreSettled({ isShare: false });
    await advance(SETTLE_MS);
    assert.equal(ctrl.getState().phase, 'active');
    assert.deepEqual(ctrl.getState().autoActiveIds.slice().sort(), [
      'ais-live-vessels',
      'flights',
      'satellites',
    ]);
    // Zooming to Regional now retires Satellites automatically again.
    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS);
    assert.equal(fm.manager.isEnabled('satellites'), false);
    ctrl.destroy();
  }
});

test('R23: renderer switch preserves dormant share phase without enabling extra layers at the same band', async () => {
  const { timers, advance } = fakeTimers();
  const fc = fakeCamera({ ...BOSTON, height: 500_000 });
  const fm1 = fakeManager({ enabled: ['satellites'] });
  const ctrl1 = createSmartLayersController({
    manager: fm1.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    hasShareState: () => true,
  });
  await advance(SETTLE_MS);
  assert.equal(ctrl1.getState().phase, 'dormant');
  assert.equal(ctrl1.getState().band, 3);
  const session = ctrl1.exportSession();
  assert.equal(session.dormant, true);
  assert.equal(session.dormantBaselineReady, true);
  ctrl1.destroy();

  // Switch renderer at the same regional altitude: must stay dormant with only Satellites enabled.
  const fm2 = fakeManager({ enabled: ['satellites'] });
  const ctrl2 = createSmartLayersController({
    manager: fm2.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    hasShareState: () => true,
    host: { session },
  });
  ctrl2.notifyInitialShareRestoreSettled();
  await advance(LONG_DWELL_MS);
  assert.equal(ctrl2.getState().phase, 'dormant');
  assert.equal(fm2.manager.isEnabled('satellites'), true);
  assert.equal(fm2.manager.isEnabled('flights'), false);
  assert.equal(fm2.manager.isEnabled('weather-radar'), false);
  assert.equal(fm2.manager.isEnabled('earthquakes'), false);

  // Changing band wakes cleanly from dormant without retiring the share's Satellites.
  fc.moveTo({ height: 25_000 });
  await advance(SETTLE_MS + WAVE_SETTLE_MS);
  assert.equal(ctrl2.getState().phase, 'active');
  assert.equal(fm2.manager.isEnabled('satellites'), true);
  assert.equal(fm2.manager.isEnabled('transit'), true);
  ctrl2.destroy();
});

test('heavy cold hydrates serialize instead of starting concurrently, while light layers run immediately', async () => {
  const makeGate = () => {
    let open;
    const promise = new Promise((r) => {
      open = r;
    });
    return { open, promise };
  };

  // (a) Same evaluation: cold ais-live-vessels (69.3 MB) + cold local-firms (165 MB)
  // serialize on resume while light cold fire-perimeters (10.1 MB) starts concurrently.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 500_000 });
    const fm = fakeManager({ enabled: ['flights'] });
    const vesselsGate = makeGate();
    const firmsGate = makeGate();
    const enableStarts = [];
    const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
    fm.manager.setEnabled = async (id, next, opts) => {
      if (next) enableStarts.push(id);
      if (id === 'ais-live-vessels' && next) await vesselsGate.promise;
      if (id === 'local-firms' && next) await firmsGate.promise;
      return origSetEnabled(id, next, opts);
    };

    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      hasShareState: () => true,
      host: {
        session: {
          autoActiveIds: ['flights', 'local-firms'],
          startupOwnedIds: ['flights'],
          sessionLockedOn: [],
          sessionLockedOff: [],
          hydratedIds: ['flights'],
          band: 3,
        },
      },
    });

    await advance(SETTLE_MS);
    assert.ok(
      enableStarts.includes('ais-live-vessels'),
      'first heavy cold layer starts immediately',
    );
    await advance(WAVE_SETTLE_MS);
    assert.ok(
      enableStarts.includes('fire-perimeters'),
      'light cold layer starts concurrently with heavy cold hydrate',
    );
    assert.equal(
      enableStarts.includes('local-firms'),
      false,
      'second heavy cold layer waits until first heavy cold hydrate settles',
    );

    vesselsGate.open();
    await advance(10);
    assert.equal(fm.manager.isEnabled('ais-live-vessels'), true);
    assert.ok(
      enableStarts.includes('local-firms'),
      'second heavy cold layer starts once first settles',
    );
    assert.equal(
      enableStarts.indexOf('ais-live-vessels') <
        enableStarts.indexOf('local-firms'),
      true,
    );

    firmsGate.open();
    await advance(10);
    assert.equal(fm.manager.isEnabled('local-firms'), true);
    assert.equal(ctrl.isAuto('local-firms'), true);
    ctrl.destroy();
  }

  // (b) Stage 1 -> Stage 2: slow cold ais-live-vessels (69.3 MB) started at SETTLE_MS
  // serializes Stage 2's cold local-firms (165 MB) at G3 until ais-live-vessels finishes.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 500_000 });
    const fm = fakeManager({ enabled: ['flights'] });
    const vesselsGate = makeGate();
    const enableStarts = [];
    const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
    fm.manager.setEnabled = async (id, next, opts) => {
      if (next) enableStarts.push(id);
      if (id === 'ais-live-vessels' && next) await vesselsGate.promise;
      return origSetEnabled(id, next, opts);
    };

    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights'],
    });

    await advance(LONG_DWELL_MS);
    assert.ok(enableStarts.includes('ais-live-vessels'));
    assert.equal(
      enableStarts.includes('local-firms'),
      false,
      'Stage 2 cold local-firms waits for Stage 1 cold ais-live-vessels to settle',
    );

    vesselsGate.open();
    await advance(10);
    assert.equal(fm.manager.isEnabled('ais-live-vessels'), true);
    assert.equal(fm.manager.isEnabled('local-firms'), true);
    assert.equal(ctrl.isAuto('local-firms'), true);
    ctrl.destroy();
  }

  // (c) Stage 1 -> Stage 2 at G6: slow cold ais-live-vessels (69.3 MB) serializes
  // cold cctv (40 MB) both for direct enable (camerasNear: true) and cold probe (camerasNear: null).
  for (const camerasNear of [true, null]) {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 5_000 });
    const fm = fakeManager({
      enabled: ['flights'],
      camerasNear,
      cctvLoadImmediate: true,
    });
    const vesselsGate = makeGate();
    const enableStarts = [];
    const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
    fm.manager.setEnabled = async (id, next, opts) => {
      if (next) enableStarts.push(id);
      if (id === 'ais-live-vessels' && next) await vesselsGate.promise;
      return origSetEnabled(id, next, opts);
    };

    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights'],
    });

    await advance(LONG_DWELL_MS);
    assert.ok(enableStarts.includes('ais-live-vessels'));
    assert.equal(
      enableStarts.includes('cctv'),
      false,
      `cold cctv (camerasNear=${String(camerasNear)}) waits for in-flight cold ais-live-vessels`,
    );

    vesselsGate.open();
    await advance(10);
    assert.equal(fm.manager.isEnabled('ais-live-vessels'), true);
    assert.equal(fm.manager.isEnabled('cctv'), true);
    assert.equal(ctrl.isAuto('cctv'), true);
    ctrl.destroy();
  }

  // (d) User locking off a queued heavy cold layer while the first heavy cold layer
  // is still hydrating prevents the second layer from ever calling setEnabled(true).
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 500_000 });
    const fm = fakeManager({ enabled: ['flights'] });
    const vesselsGate = makeGate();
    const smartEnableStarts = [];
    const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
    fm.manager.setEnabled = async (id, next, opts) => {
      if (next && opts?.origin === SMART_LAYER_ORIGIN) {
        smartEnableStarts.push(id);
      }
      if (id === 'ais-live-vessels' && next) await vesselsGate.promise;
      return origSetEnabled(id, next, opts);
    };

    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights'],
    });

    await advance(LONG_DWELL_MS);
    assert.equal(smartEnableStarts.includes('local-firms'), false);

    // User explicitly locks local-firms OFF while it is queued behind ais-live-vessels.
    await fm.manager.setEnabled('local-firms', false, { origin: 'user' });
    assert.ok(ctrl.getState().sessionLockedOff.includes('local-firms'));

    vesselsGate.open();
    await advance(10);
    assert.equal(
      smartEnableStarts.includes('local-firms'),
      false,
      'queued heavy cold layer locked off by user must not be enabled after first finishes',
    );
    assert.equal(fm.manager.isEnabled('local-firms'), false);
    ctrl.destroy();
  }
});

for (const [destination, height, wanted] of [
  ['Regional', 150_000, true],
  ['Globe', 10_000_000, false],
]) {
  test(`a slow light enable is ${wanted ? 'adopted' : 'cancelled'} when moving from Country to ${destination}`, async () => {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager();
    const gate = Promise.withResolvers();
    const signals = [];
    const notices = [];
    const setEnabled = fm.manager.setEnabled;
    fm.manager.setEnabled = async (id, next, opts) => {
      if (id === 'fire-perimeters' && next) {
        signals.push(opts.signal);
        await gate.promise;
        if (opts.signal.aborted) return false;
      }
      return setEnabled(id, next, opts);
    };
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      host: { available: (id) => id === 'fire-perimeters' },
    });
    ctrl.subscribe(({ type, transition }) => {
      if (
        type === 'transition' &&
        transition.enabled.includes('fire-perimeters')
      ) {
        notices.push({
          band: transition.band,
          on: fm.manager.isEnabled('fire-perimeters'),
        });
        ctrl.notifyToastShown(transition.id);
      }
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 800_000 });
    await advance(7_000);
    assert.equal(signals.length, 1);
    fc.moveTo({ height }, 'moveStart');
    fc.emit('moveEnd');
    await advance(7_000);
    assert.equal(
      signals.length,
      1,
      'one Fire Perimeters enable across both bands',
    );
    assert.equal(signals[0].aborted, !wanted);
    assert.deepEqual(notices, []);
    gate.resolve();
    await advance(7_000);
    assert.equal(fm.manager.isEnabled('fire-perimeters'), wanted);
    assert.deepEqual(
      notices,
      wanted ? [{ band: ctrl.getState().band, on: true }] : [],
    );
    ctrl.destroy();
  });
}

for (const finishDuringMotion of [true, false]) {
  test(`a queued heavy cold enable is retained when its predecessor finishes ${finishDuringMotion ? 'during motion' : 'in the next band'}`, async () => {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager();
    const vessels = Promise.withResolvers();
    const fires = Promise.withResolvers();
    const starts = [];
    const setEnabled = fm.manager.setEnabled;
    fm.manager.setEnabled = async (id, next, opts) => {
      if (next) {
        starts.push(id);
        if (id === 'ais-live-vessels') await vessels.promise;
        if (id === 'local-firms') await fires.promise;
        if (opts.signal.aborted) return false;
      }
      return setEnabled(id, next, opts);
    };
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      hasShareState: () => true,
      host: {
        available: (id) =>
          ['ais-live-vessels', 'local-firms', 'weather-radar'].includes(id),
      },
    });
    const transitions = [];
    ctrl.subscribe((event) => {
      if (event.type === 'transition') {
        transitions.push(event.transition);
        ctrl.notifyToastShown(event.transition.id);
      }
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 3_500_000 });
    await advance(SETTLE_MS);
    assert.deepEqual(starts, ['ais-live-vessels']);
    assert.ok(ctrl.isAuto('local-firms'), 'queued behind vessels');
    assert.deepEqual(transitions, [], 'neither cold enable has succeeded');

    fc.moveTo({ height: 1_000_000 }, 'moveStart');
    if (finishDuringMotion) {
      vessels.resolve();
      await advance(0);
      assert.deepEqual(
        starts,
        ['ais-live-vessels'],
        'queued fire load waits during motion',
      );
    }
    fc.emit('moveEnd');
    await advance(SETTLE_MS);
    if (!finishDuringMotion) {
      assert.ok(
        !starts.includes('local-firms'),
        'kept heavy loads still serialize across runs',
      );
      vessels.resolve();
      await advance(0);
    }
    assert.equal(starts.filter((id) => id === 'ais-live-vessels').length, 1);
    assert.equal(starts.filter((id) => id === 'local-firms').length, 1);
    assert.ok(ctrl.isAuto('local-firms'));
    assert.equal(fm.manager.isEnabled('local-firms'), false);
    assert.equal(
      transitions.some((t) => t.enabled.includes('local-firms')),
      false,
    );
    const countryToast = transitions.at(-1);
    assert.ok(countryToast.enabled.includes('weather-radar'));

    fires.resolve();
    await advance(LONG_DWELL_MS);
    assert.ok(fm.manager.isEnabled('local-firms'));
    const announcements = transitions.filter((t) =>
      t.enabled.includes('local-firms'),
    );
    assert.equal(announcements.length, 1);
    assert.equal(announcements[0].id, countryToast.id);
    assert.ok(announcements[0].merged);
    ctrl.destroy();
  });
}

test('a heavy cold enable finishing after toast dismissal stays silent', async () => {
  const { timers, advance } = fakeTimers();
  const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
  const fm = fakeManager();
  const fires = Promise.withResolvers();
  const setEnabled = fm.manager.setEnabled;
  fm.manager.setEnabled = async (id, next, opts) => {
    if (id === 'local-firms' && next) await fires.promise;
    return setEnabled(id, next, opts);
  };
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    host: { available: (id) => id === 'earthquakes' || id === 'local-firms' },
  });
  const transitions = [];
  ctrl.subscribe((event) => {
    if (event.type === 'transition') {
      transitions.push(event.transition);
      ctrl.notifyToastShown(event.transition.id);
    }
  });
  await advance(SETTLE_MS);
  fc.moveTo({ height: 3_500_000 });
  await advance(SETTLE_MS);
  assert.deepEqual(
    transitions.map((t) => t.enabled),
    [['earthquakes']],
  );
  ctrl.notifyToastDismissed(transitions[0].id);
  fires.resolve();
  await advance(0);
  assert.ok(fm.manager.isEnabled('local-firms'));
  assert.equal(transitions.length, 1);
  ctrl.destroy();
});

test('silently retires AUTO layers whose initial fetch fails unavailable, while preserving manual and previously loaded layers', async () => {
  const { timers, advance } = fakeTimers();
  const fc = fakeCamera({ ...BOSTON, height: 23_000_000 });
  const statsById = new Map(
    Object.keys(LAYER_POLICY).map((id) => [
      id,
      { lastUpdate: 1, error: null, loading: false, refreshing: false },
    ]),
  );
  // weather-cyclones starts adopted and has not yet completed a successful fetch.
  statsById.set('weather-cyclones', {
    lastUpdate: null,
    error: null,
    loading: true,
    refreshing: false,
  });
  // satellites already loaded once (lastUpdate != null).
  statsById.set('satellites', {
    lastUpdate: 100,
    error: null,
    loading: false,
    refreshing: false,
  });

  const fm = fakeManager({
    enabled: [
      'flights',
      'military',
      'satellites',
      'ais-live-vessels',
      'weather-cyclones',
    ],
  });
  const activityListeners = new Set();
  const origGetAll = fm.manager.getAll.bind(fm.manager);
  fm.manager.getAll = () =>
    origGetAll().map((row) => ({
      ...row,
      lifecycleState: row.enabled ? 'enabled' : 'idle',
      stats: { ...statsById.get(row.id) },
    }));
  fm.manager.subscribeActivity = (fn) => {
    activityListeners.add(fn);
    return () => activityListeners.delete(fn);
  };
  const emitActivity = (change) => {
    for (const fn of [...activityListeners]) fn(change);
  };

  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: [
      'flights',
      'military',
      'satellites',
      'ais-live-vessels',
      'weather-cyclones',
    ],
  });

  // Initial fetch for weather-cyclones finishes unavailable with zero prior data.
  statsById.set('weather-cyclones', {
    lastUpdate: null,
    error: 'Cyclone data unavailable',
    loading: false,
    refreshing: false,
  });
  emitActivity({ type: 'status', layerId: 'weather-cyclones' });
  await advance(10);

  assert.equal(
    fm.manager.isEnabled('weather-cyclones'),
    false,
    'AUTO layer failing its initial fetch with zero data must silently retire',
  );
  assert.equal(ctrl.isAuto('weather-cyclones'), false);
  assert.equal(
    ctrl.getState().sessionLockedOff.includes('weather-cyclones'),
    false,
    'silent unavailable retirement must NOT lock the layer off for manual toggle',
  );

  // Start settle must respect cooldown and not immediately re-enable weather-cyclones.
  await advance(SETTLE_MS);
  assert.equal(fm.manager.isEnabled('weather-cyclones'), false);

  // A previously loaded AUTO layer hitting a transient refresh error stays ON.
  statsById.set('satellites', {
    lastUpdate: 100,
    error: 'Transient CelesTrak timeout',
    loading: false,
    refreshing: false,
  });
  emitActivity({ type: 'status', layerId: 'satellites' });
  await advance(10);
  assert.equal(
    fm.manager.isEnabled('satellites'),
    true,
    'AUTO layer with prior snapshot keeps its last good data on transient refresh error',
  );

  // A user-enabled layer that is unavailable stays ON so the user gets explicit feedback.
  await fm.manager.setEnabled('weather-cyclones', true, { origin: 'user' });
  emitActivity({ type: 'status', layerId: 'weather-cyclones' });
  await advance(10);
  assert.equal(
    fm.manager.isEnabled('weather-cyclones'),
    true,
    'user-enabled unavailable layer must remain ON',
  );

  ctrl.destroy();
});

test('Smart Layers dissolve: 380 ms enable ramp, 240 ms retire ramp before disable, reduced-motion snap, abort restore, and safe no-op', async () => {
  const createFakeRaf = () => {
    let nextHandle = 1;
    const pending = new Map();
    return {
      pending,
      requestAnimationFrame(cb) {
        const handle = nextHandle++;
        pending.set(handle, cb);
        return handle;
      },
      cancelAnimationFrame(handle) {
        pending.delete(handle);
      },
      async flush(ts) {
        const batch = [...pending.entries()];
        pending.clear();
        for (const [, cb] of batch) cb(ts);
        for (let i = 0; i < 20; i++) await Promise.resolve();
      },
    };
  };

  // 1. Enable ramps 0 -> 1 over 380 ms; retire ramps 1 -> 0 over 240 ms BEFORE disable, then restores 1.
  {
    const { timers, advance } = fakeTimers();
    const raf = createFakeRaf();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
    });
    const events = [];
    const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
    fm.manager.setEnabled = async (id, enabled, opts) => {
      events.push({ kind: 'setEnabled', id, enabled });
      return origSetEnabled(id, enabled, opts);
    };
    const host = {
      setLayerOpacity(id, alpha) {
        events.push({ kind: 'opacity', id, alpha });
      },
    };

    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host,
      requestAnimationFrame: raf.requestAnimationFrame,
      cancelAnimationFrame: raf.cancelAnimationFrame,
      reducedMotion: false,
    });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    events.length = 0;

    // Descend to Continental (3.5M m): fire-perimeters & weather-lightning arrive.
    fc.moveTo({ height: 3_500_000 });
    await advance(SETTLE_MS + ENABLE_WAVE_STAGGER_MS);

    const perimsFirstOpacity = events.findIndex(
      (e) =>
        e.kind === 'opacity' && e.id === 'fire-perimeters' && e.alpha === 0,
    );
    const perimsEnableIdx = events.findIndex(
      (e) => e.kind === 'setEnabled' && e.id === 'fire-perimeters' && e.enabled,
    );
    assert.ok(
      perimsFirstOpacity >= 0 && perimsFirstOpacity < perimsEnableIdx,
      'layer opacity is primed to 0 before enable() starts',
    );
    assert.ok(raf.pending.size > 0, 'arrival dissolve schedules rAF');

    await advance(ENABLE_DISSOLVE_MS / 2);
    await raf.flush(timers.now());
    const midPerims = events
      .filter((e) => e.kind === 'opacity' && e.id === 'fire-perimeters')
      .at(-1);
    assert.ok(
      Math.abs(midPerims.alpha - 0.5) < 1e-6,
      `midpoint of 380 ms enable dissolve is 0.5 (got ${midPerims?.alpha})`,
    );

    await advance(ENABLE_DISSOLVE_MS / 2);
    await raf.flush(timers.now());
    const endPerims = events
      .filter((e) => e.kind === 'opacity' && e.id === 'fire-perimeters')
      .at(-1);
    assert.equal(endPerims.alpha, 1);
    // Let the staggered third wave (weather-lightning) finish its arrival dissolve too.
    await advance(ENABLE_WAVE_STAGGER_MS);
    await raf.flush(timers.now());
    assert.equal(raf.pending.size, 0, 'completed arrival dissolve stops rAF');

    // Now descend to Metro (45 km): satellites retires (1 -> 0 over 240 ms before disable).
    events.length = 0;
    fc.moveTo({ height: 45_000 });
    await advance(SETTLE_MS);

    assert.equal(
      fm.manager.isEnabled('satellites'),
      true,
      'satellites remains enabled while 240 ms retirement dissolve runs',
    );
    assert.ok(raf.pending.size > 0, 'retirement dissolve schedules rAF');

    await advance(RETIRE_DISSOLVE_MS / 2);
    await raf.flush(timers.now());
    const midSat = events
      .filter((e) => e.kind === 'opacity' && e.id === 'satellites')
      .at(-1);
    assert.ok(
      Math.abs(midSat.alpha - 0.5) < 1e-6,
      `midpoint of 240 ms retire dissolve is 0.5 (got ${midSat?.alpha})`,
    );
    assert.equal(
      fm.manager.isEnabled('satellites'),
      true,
      'satellites is still enabled halfway through retirement dissolve',
    );

    await advance(RETIRE_DISSOLVE_MS / 2);
    await raf.flush(timers.now());
    assert.equal(
      fm.manager.isEnabled('satellites'),
      false,
      'satellites disables once 240 ms retirement dissolve finishes at alpha 0',
    );
    const satEvents = events.filter((e) => e.id === 'satellites');
    const zeroIdx = satEvents.findIndex(
      (e) => e.kind === 'opacity' && e.alpha === 0,
    );
    const disableIdx = satEvents.findIndex(
      (e) => e.kind === 'setEnabled' && e.enabled === false,
    );
    assert.ok(
      zeroIdx >= 0 && disableIdx > zeroIdx,
      'opacity reaches 0 before manager.setEnabled(false)',
    );
    assert.equal(
      satEvents.at(-1).kind === 'opacity' && satEvents.at(-1).alpha === 1,
      true,
      'opacity resets to 1 after disable so manual re-enable is full strength',
    );
    ctrl.destroy();
  }

  // 2. prefers-reduced-motion bypasses rAF on both enable and retire.
  {
    const { timers, advance } = fakeTimers();
    const raf = createFakeRaf();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
    });
    const opacities = [];
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host: {
        setLayerOpacity(id, alpha) {
          opacities.push({ id, alpha });
        },
      },
      requestAnimationFrame: raf.requestAnimationFrame,
      cancelAnimationFrame: raf.cancelAnimationFrame,
      reducedMotion: true,
    });
    await advance(SETTLE_MS);
    opacities.length = 0;

    fc.moveTo({ height: 45_000 });
    await advance(SETTLE_MS);
    assert.equal(raf.pending.size, 0, 'reduced motion never schedules rAF');
    assert.equal(
      fm.manager.isEnabled('satellites'),
      false,
      'reduced motion disables retiring layer immediately',
    );
    assert.equal(
      opacities.some((e) => e.alpha < 1),
      false,
      'reduced motion snaps directly to alpha 1 without dipping below 1',
    );
    ctrl.destroy();
  }

  // 3. Aborting mid-retire (e.g. camera pan starts) cancels rAF, restores opacity to 1, and skips disable.
  {
    const { timers, advance } = fakeTimers();
    const raf = createFakeRaf();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
    });
    const satAlphas = [];
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host: {
        setLayerOpacity(id, alpha) {
          if (id === 'satellites') satAlphas.push(alpha);
        },
      },
      requestAnimationFrame: raf.requestAnimationFrame,
      cancelAnimationFrame: raf.cancelAnimationFrame,
      reducedMotion: false,
    });
    await advance(SETTLE_MS);
    satAlphas.length = 0;

    fc.moveTo({ height: 45_000 });
    await advance(SETTLE_MS);
    await advance(RETIRE_DISSOLVE_MS / 2);
    await raf.flush(timers.now());
    assert.ok(satAlphas.at(-1) < 1);

    // Camera begins moving mid-dissolve -> abort retirement & restore full opacity.
    fc.emit('moveStart');
    for (let i = 0; i < 20; i++) await Promise.resolve();
    assert.equal(raf.pending.size, 0, 'cancelled retire clears pending rAF');
    assert.equal(satAlphas.at(-1), 1, 'cancelled retire restores alpha 1');
    assert.equal(
      fm.manager.isEnabled('satellites'),
      true,
      'cancelled retire skips disable',
    );
    ctrl.destroy();
  }

  // A moving desktop restores the interrupted fade from its current alpha.
  {
    const { timers, advance } = fakeTimers();
    const raf = createFakeRaf();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
    });
    const satAlphas = [];
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      displayQuality: { preset: 'high', resolved: 'high' },
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host: {
        setLayerOpacity(id, alpha) {
          if (id === 'satellites') satAlphas.push(alpha);
        },
      },
      requestAnimationFrame: raf.requestAnimationFrame,
      cancelAnimationFrame: raf.cancelAnimationFrame,
      reducedMotion: false,
    });
    await advance(SETTLE_MS);
    satAlphas.length = 0;

    fc.moveTo({ height: 45_000 });
    await advance(700);
    await advance(RETIRE_DISSOLVE_MS / 2);
    await raf.flush(timers.now());
    assert.ok(satAlphas.at(-1) < 1);

    const half = satAlphas.at(-1);
    fc.emit('moveStart');
    await advance(60);
    assert.equal(satAlphas.at(-1), half);
    await raf.flush(timers.now());
    assert.ok(satAlphas.at(-1) > half && satAlphas.at(-1) < 1);
    await advance(120);
    await raf.flush(timers.now());
    assert.equal(satAlphas.at(-1), 1);
    assert.ok(fm.manager.isEnabled('satellites'));
    ctrl.destroy();
  }

  // 4. Layers without opacity support (hook returns false) safely no-op without delaying disable.
  {
    const { timers, advance } = fakeTimers();
    const raf = createFakeRaf();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
    });
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host: { setLayerOpacity: () => false },
      requestAnimationFrame: raf.requestAnimationFrame,
      cancelAnimationFrame: raf.cancelAnimationFrame,
      reducedMotion: false,
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 45_000 });
    await advance(SETTLE_MS);
    assert.equal(raf.pending.size, 0, 'unsupported layer schedules no rAF');
    assert.equal(fm.manager.isEnabled('satellites'), false);
    ctrl.destroy();
  }

  // 5. Built-in default resolves `module.setLayerOpacity` (e.g. Hosted wildfire `uOpacity`) automatically.
  {
    const { timers, advance } = fakeTimers();
    const raf = createFakeRaf();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
    });
    const wildfireAlphas = [];
    fm.manager.layers.set('local-firms', {
      module: {
        setLayerOpacity(alpha) {
          wildfireAlphas.push(alpha);
        },
      },
    });
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      requestAnimationFrame: raf.requestAnimationFrame,
      cancelAnimationFrame: raf.cancelAnimationFrame,
      reducedMotion: false,
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 3_500_000 });
    await advance(SETTLE_MS);
    assert.equal(wildfireAlphas[0], 0);
    await advance(ENABLE_DISSOLVE_MS);
    await raf.flush(timers.now());
    assert.equal(wildfireAlphas.at(-1), 1);
    ctrl.destroy();
  }
});

test('a CCTV probe that times out and cannot retire leaves the layer visible, never on at alpha 0', async () => {
  const { timers, advance } = fakeTimers();
  const fm = fakeManager({
    enabled: ['flights', 'ais-live-vessels'],
    camerasNear: null,
    cctvLoadImmediate: false,
  });
  const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
  // The manager declines to turn CCTV off.
  fm.manager.setEnabled = async (id, enabled, opts) =>
    id === 'cctv' && !enabled ? false : origSetEnabled(id, enabled, opts);
  const alphas = [];
  const fc = fakeCamera({ ...BOSTON, height: 5_000 });
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'ais-live-vessels'],
    host: {
      setLayerOpacity(id, alpha) {
        if (id === 'cctv') alphas.push(alpha);
      },
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    reducedMotion: false,
  });
  await advance(SETTLE_MS);
  fc.moveTo({ height: 4_500 });
  await advance(LONG_DWELL_MS);
  assert.equal(fm.manager.isEnabled('cctv'), true);
  assert.equal(alphas[0], 0, 'the probe primes its dissolve at 0');
  await advance(PROBE_TIMEOUT_MS);
  await advance(10);
  assert.equal(fm.manager.isEnabled('cctv'), true, 'still on');
  assert.equal(alphas.at(-1), 1, 'and visible');
  ctrl.destroy();
});

test('a queued notice cannot appear after moving away', async () => {
  const { timers, advance } = fakeTimers();
  const fm = fakeManager({ enabled: ['flights'] });
  const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights'],
  });
  await advance(SETTLE_MS);
  const events = [];
  ctrl.subscribe((e) => {
    if (e.type === 'hide-toast') events.push(e);
  });
  ctrl.notifyToastQueued(1);
  fc.emit('moveStart');
  assert.equal(events.length, 1);
  fc.emit('moveEnd');
  assert.equal(events.length, 1);
  ctrl.destroy();
});

test('calm notices: a zoom that only turns layers off says nothing, and visible Undo lasts through a movement and closes at the next stop', async () => {
  const { timers, advance } = fakeTimers();
  const fm = fakeManager({
    enabled: ['flights', 'satellites', 'ais-live-vessels'],
  });
  const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
  const events = [];
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
  });
  ctrl.subscribe((e) => {
    if (e.type === 'transition' || e.type === 'hide-toast') events.push(e);
  });
  await advance(SETTLE_MS);
  // Down to Continental: layers arrive and are announced.
  fc.moveTo({ height: 3_500_000 });
  await advance(SETTLE_MS + LONG_DWELL_MS);
  await advance(10);
  const arrived = events.filter((e) => e.type === 'transition');
  assert.ok(arrived.length >= 1, 'arrivals are announced');
  assert.ok(arrived.at(-1).transition.enabled.length > 0);
  // As the presenter does when it shows the notice.
  ctrl.notifyToastQueued(arrived.at(-1).transition.id);
  ctrl.notifyToastShown?.(arrived.at(-1).transition.id);
  events.length = 0;
  fc.moveTo({ height: 3_400_000 }, 'moveStart');
  assert.deepEqual(events, [], 'motion does not cut off a visible Undo');
  assert.equal(ctrl.getLastTransition().id, arrived.at(-1).transition.id);
  // Back up to Globe: retire the old notice before the next plan.
  fc.moveTo({ height: 12_000_000 });
  fc.emit('moveEnd');
  assert.deepEqual(
    events.map((e) => e.type),
    ['hide-toast'],
  );
  events.length = 0;
  await advance(SETTLE_MS + LONG_DWELL_MS + 600);
  await advance(10);
  assert.ok(
    ctrl
      .getState()
      .autoActiveIds.every((id) =>
        [
          'flights',
          'satellites',
          'ais-live-vessels',
          'military',
          'weather-cyclones',
          'local-firms',
        ].includes(id),
      ),
    `Continental-only layers retired: ${ctrl.getState().autoActiveIds}`,
  );
  assert.equal(
    events.filter((e) => e.type === 'transition').length,
    0,
    'a retire-only zoom is silent',
  );
  ctrl.destroy();
});

test('setAutoManaged syncs on Smart Layers ownership, manual pin, and retirement', async () => {
  const { timers, advance } = fakeTimers();
  const fm = fakeManager({
    enabled: ['flights', 'satellites', 'ais-live-vessels'],
  });
  const radarAutoStates = [];
  fm.manager.layers.set('weather-radar', {
    module: {
      setAutoManaged(value) {
        radarAutoStates.push(value);
      },
    },
  });
  const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
  });
  await advance(SETTLE_MS);
  // Descend to Country (1,500 km): weather-radar becomes auto-managed.
  fc.moveTo({ height: 1_500_000 });
  await advance(SETTLE_MS);
  assert.equal(radarAutoStates.at(-1), true);
  // Pinning weather-radar clears auto-managed so manual altitude floor applies.
  await ctrl.pin('weather-radar');
  assert.equal(radarAutoStates.at(-1), false);
  ctrl.destroy();
});

// HAL-1643: one failed radar request retired the layer in silence and kept
// it away for five minutes, whatever the camera did.
test('a layer that failed once is tried again by itself 15 s later, then 60 s, then only on a settled view after 5 min', async () => {
  const { timers, advance } = fakeTimers();
  const failIds = new Set(['weather-radar']);
  const fm = fakeManager({ enabled: ['flights'], failIds });
  const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights'],
  });
  const attemptTimes = [];
  const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
  fm.manager.setEnabled = (id, next, opts) => {
    if (id === 'weather-radar' && next) attemptTimes.push(timers.now());
    return origSetEnabled(id, next, opts);
  };
  const attempts = () => attemptTimes.length;
  await advance(SETTLE_MS + WAVE_SETTLE_MS);
  fc.moveTo({ height: 456_700 });
  await advance(SETTLE_MS + WAVE_SETTLE_MS);
  assert.equal(attempts(), 1);
  assert.equal(ctrl.isAuto('weather-radar'), false);

  // Still inside the first wait: a pan does not try again.
  fc.moveTo({ lat: BOSTON.lat + 0.2, height: 456_700 });
  await advance(SETTLE_MS + WAVE_SETTLE_MS);
  assert.equal(attempts(), 1);

  // The camera rests; the first wait ends and the view is planned again.
  await advance(RETRY_BACKOFF_MS[0]);
  assert.equal(attempts(), 2, 'tried again without a camera move');
  // The second wait runs from that try.
  const remainingSecondWait =
    attemptTimes[1] + RETRY_BACKOFF_MS[1] - timers.now();
  await advance(remainingSecondWait - 1);
  assert.equal(attempts(), 2);
  await advance(1);
  assert.equal(attempts(), 3);

  // Three failures in a row: no more tries by itself.
  await advance(RETRY_COOLDOWN_MS * 2);
  assert.equal(attempts(), 3);
  // The source answers again; the next settled view brings the radar.
  failIds.clear();
  fc.moveTo({ lat: BOSTON.lat, height: 456_700 });
  await advance(SETTLE_MS + WAVE_SETTLE_MS);
  assert.equal(attempts(), 4);
  assert.equal(fm.manager.isEnabled('weather-radar'), true);
  assert.equal(ctrl.isAuto('weather-radar'), true);
  ctrl.destroy();
});

test('a layer whose source answers the second request arrives by itself, and its next failure is a first one again', async () => {
  const { timers, advance } = fakeTimers();
  const failIds = new Set(['weather-radar']);
  const fm = fakeManager({ enabled: ['flights'], failIds });
  const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights'],
  });
  const transitions = [];
  ctrl.subscribe((event) => {
    if (event.type === 'transition') transitions.push(event.transition);
  });
  await advance(SETTLE_MS);
  fc.moveTo({ height: 456_700 });
  await advance(SETTLE_MS);
  assert.equal(fm.manager.isEnabled('weather-radar'), false);
  failIds.clear();
  await advance(RETRY_BACKOFF_MS[0]);
  assert.equal(fm.manager.isEnabled('weather-radar'), true);
  assert.equal(ctrl.isAuto('weather-radar'), true);
  assert.ok(
    transitions.at(-1)?.enabled.includes('weather-radar'),
    'the late arrival is announced',
  );
  ctrl.destroy();
});

test('a pending retry does not bring a layer back after Clear All, after Smart Layers is switched off, or after destroy', async () => {
  const start = async () => {
    const { timers, advance } = fakeTimers();
    const failIds = new Set(['weather-radar']);
    const fm = fakeManager({ enabled: ['flights'], failIds });
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights'],
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 456_700 });
    await advance(SETTLE_MS);
    assert.equal(fm.manager.isEnabled('weather-radar'), false);
    // The source answers from here on: only a retry is missing.
    failIds.clear();
    const callsBefore = fm.calls.length;
    const enabledIds = () =>
      fm.manager
        .getAll()
        .filter((row) => row.enabled)
        .map((row) => row.id);
    const enablesSince = () =>
      fm.calls.slice(callsBefore).filter((c) => c.enabled === true);
    return { advance, fm, ctrl, enabledIds, enablesSince };
  };

  // Clear All, as LayerLifecycle.clearSelectedLayers reports it.
  {
    const { advance, fm, ctrl, enabledIds, enablesSince } = await start();
    for (const id of enabledIds())
      await fm.manager.setEnabled(id, false, { origin: 'user' });
    fm.emitChange({
      type: 'selection-cleared',
      origin: 'user',
      enabledLayerIds: [],
    });
    await advance(RETRY_BACKOFF_MS[0] + RETRY_BACKOFF_MS[1] + SETTLE_MS);
    assert.deepEqual(enabledIds(), [], 'the view stays empty');
    assert.deepEqual(enablesSince(), []);
    ctrl.destroy();
  }

  // Smart Layers switched off: what is on stays, nothing more arrives.
  {
    const { advance, ctrl, enabledIds, enablesSince } = await start();
    const before = enabledIds();
    ctrl.setEnabled(false);
    await advance(RETRY_BACKOFF_MS[0] + RETRY_BACKOFF_MS[1] + SETTLE_MS);
    assert.deepEqual(enabledIds(), before);
    assert.deepEqual(enablesSince(), []);
    ctrl.destroy();
  }

  // Destroyed: its timer is gone with it.
  {
    const { advance, ctrl, enabledIds, enablesSince } = await start();
    const before = enabledIds();
    ctrl.destroy();
    await advance(RETRY_BACKOFF_MS[0] + RETRY_BACKOFF_MS[1] + SETTLE_MS);
    assert.deepEqual(enabledIds(), before);
    assert.deepEqual(enablesSince(), []);
  }
});

// HAL-1643: after a renderer switch the radar module is new and Smart Layers
// owns the layer from the first moment, with no ownership change to report;
// the module must still hear it is automatic, or it draws at the manual floor.
test('a layer adopted from a renderer-switch session is told it is automatic at once', () => {
  const { timers } = fakeTimers();
  const fm = fakeManager({ enabled: ['flights', 'weather-radar'] });
  const radarAutoStates = [];
  fm.manager.layers.set('weather-radar', {
    module: {
      setAutoManaged(value) {
        radarAutoStates.push(value);
      },
    },
  });
  const fc = fakeCamera({ ...BOSTON, height: 456_700 });
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    host: {
      session: {
        autoActiveIds: ['flights', 'weather-radar'],
        hydratedIds: ['flights', 'weather-radar'],
        band: 3,
      },
    },
  });
  assert.deepEqual(radarAutoStates, [true]);
  assert.equal(ctrl.isAuto('weather-radar'), true);
  ctrl.destroy();
  assert.equal(radarAutoStates.at(-1), false);
});

test('aborting after parallel retirement dissolves restores opacity on all remaining enabled layers', async () => {
  const spin = async () => {
    for (let i = 0; i < 16; i++) await Promise.resolve();
  };
  let nextRafId = 1;
  const rafPending = new Map();
  const raf = {
    requestAnimationFrame(cb) {
      const id = nextRafId++;
      rafPending.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id) {
      rafPending.delete(id);
    },
    async flush(ts) {
      const entries = [...rafPending.entries()];
      rafPending.clear();
      for (const [, cb] of entries) cb(ts);
      await spin();
    },
  };
  const makeGate = () => {
    let open;
    const promise = new Promise((r) => {
      open = r;
    });
    return { promise, open };
  };
  const { timers, advance } = fakeTimers();
  const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
  const fm = fakeManager({
    enabled: ['flights', 'satellites', 'ais-live-vessels'],
  });
  const opacityByLayer = new Map();
  let holdNextDisable = false;
  let firstDisableGate = null;
  let heldLayerId = null;
  const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
  fm.manager.setEnabled = async (id, next, opts) => {
    if (!next && holdNextDisable && !firstDisableGate) {
      heldLayerId = id;
      firstDisableGate = makeGate();
      await firstDisableGate.promise;
    }
    return origSetEnabled(id, next, opts);
  };
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
    host: {
      setLayerOpacity(id, alpha) {
        opacityByLayer.set(id, alpha);
      },
    },
    requestAnimationFrame: raf.requestAnimationFrame,
    cancelAnimationFrame: raf.cancelAnimationFrame,
    reducedMotion: false,
  });
  await advance(SETTLE_MS);
  await advance(ENABLE_DISSOLVE_MS + 50);
  await raf.flush(timers.now());
  await spin();
  // Descend to Country (1.5 Mm) so weather-radar, weather-lightning, weather-cyclones are auto-enabled.
  fc.moveTo({ height: 1_500_000 });
  await advance(SETTLE_MS);
  await advance(ENABLE_DISSOLVE_MS + 50);
  await raf.flush(timers.now());
  await spin();
  assert.equal(fm.manager.isEnabled('weather-radar'), true);
  assert.equal(fm.manager.isEnabled('weather-lightning'), true);
  assert.equal(fm.manager.isEnabled('weather-cyclones'), true);
  // Descend to District (5 km) so multiple wide layers dissolve in parallel and retire.
  holdNextDisable = true;
  fc.moveTo({ height: 5_000 });
  await advance(SETTLE_MS);
  await advance(RETIRE_DISSOLVE_MS + 50);
  await raf.flush(timers.now());
  await spin();
  assert.ok(firstDisableGate, 'first retiring layer disable should be held');
  // Camera moves while the first disable is pending, aborting the retirement pass.
  fc.emit('moveStart');
  firstDisableGate.open(true);
  await spin();
  assert.equal(fm.manager.isEnabled(heldLayerId), false);
  // Every still-enabled layer must have its opacity restored to 1 (never stuck at 0).
  let stillEnabledWeather = 0;
  for (const id of ['weather-radar', 'weather-lightning', 'weather-cyclones']) {
    if (fm.manager.isEnabled(id)) {
      stillEnabledWeather++;
      assert.equal(
        opacityByLayer.get(id),
        1,
        `still-enabled layer ${id} must not be left invisible after abort`,
      );
    }
  }
  assert.ok(
    stillEnabledWeather >= 1,
    'expected at least one remaining retiring layer to stay enabled after abort',
  );
  ctrl.destroy();
});

test('mid-ascent silent retirement clears AUTO street layers before moveEnd while preserving manual layers', async () => {
  const { timers, advance } = fakeTimers();
  const fc = fakeCamera({ ...BOSTON, height: 2_000 });
  const fm = fakeManager({
    enabled: ['flights', 'ais-live-vessels', 'traffic', 'cctv'],
  });
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'ais-live-vessels', 'traffic'],
  });
  await advance(SETTLE_MS);
  // Make traffic AUTO-owned; toggle cctv manually so it must survive ascent.
  assert.equal(ctrl.isAuto('traffic'), true);
  assert.equal(ctrl.isAuto('cctv'), false);
  // Ascend continuously from District (2 km) to Country (800 km) without moveEnd.
  fc.emit('moveStart');
  fc.moveTo({ height: 800_000 }, 'changed');
  await advance(0);
  await Promise.resolve();
  assert.equal(
    fm.manager.isEnabled('traffic'),
    false,
    'AUTO street traffic must retire mid-ascent once 3+ bands above District',
  );
  assert.equal(
    fm.manager.isEnabled('cctv'),
    true,
    'manually owned CCTV must never be retired mid-ascent',
  );
  ctrl.destroy();
});

test('mid-ascent silent retirement re-reads live ownership when a visibility listener pins another AUTO layer', async () => {
  const { timers, advance } = fakeTimers();
  const fc = fakeCamera({ ...BOSTON, height: 2_000 });
  const fm = fakeManager({
    enabled: ['flights', 'ais-live-vessels', 'traffic', 'cctv'],
  });
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'ais-live-vessels', 'traffic', 'cctv'],
  });
  await advance(SETTLE_MS);
  assert.equal(ctrl.isAuto('traffic'), true);
  assert.equal(ctrl.isAuto('cctv'), true);
  // Synchronously pin CCTV when Traffic's mid-ascent disable fires.
  let pinResult = null;
  fm.manager.subscribe((change) => {
    if (
      change?.type === 'visibility' &&
      change.layerId === 'traffic' &&
      change.enabled === false
    ) {
      pinResult = ctrl.pin('cctv');
    }
  });
  fc.emit('moveStart');
  fc.moveTo({ height: 800_000 }, 'changed');
  await advance(0);
  await Promise.resolve();
  assert.equal(await pinResult, true);
  assert.equal(fm.manager.isEnabled('traffic'), false);
  assert.equal(
    fm.manager.isEnabled('cctv'),
    true,
    'CCTV pinned inside a synchronous retirement listener must stay enabled',
  );
  assert.equal(ctrl.isAuto('cctv'), false);
  ctrl.destroy();
});

test('toggling Smart Layers OFF then ON releases sessionLockedOff and re-populates current band cleanly', async () => {
  const { timers, advance } = fakeTimers();
  const fc = fakeCamera({ ...BOSTON, height: 3_500_000 });
  const fm = fakeManager({
    enabled: ['flights', 'satellites', 'ais-live-vessels'],
  });
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
  });
  await advance(SETTLE_MS + WAVE_SETTLE_MS);
  assert.equal(fm.manager.isEnabled('flights'), true);
  assert.equal(fm.manager.isEnabled('earthquakes'), true);

  // User turns off all layers manually (and/or via Clear All) and switches Smart Layers OFF.
  for (const id of [
    'flights',
    'military',
    'ais-live-vessels',
    'satellites',
    'weather-cyclones',
    'earthquakes',
    'local-firms',
    'fire-perimeters',
    'weather-lightning',
  ]) {
    if (fm.manager.isEnabled(id)) {
      await fm.manager.setEnabled(id, false, { origin: 'user' });
    }
  }
  // Keep one user-pinned layer ON to confirm sessionLockedOn survives switch-on.
  await fm.manager.setEnabled('transit', true, { origin: 'user' });
  ctrl.setEnabled(false);
  assert.ok(ctrl.getState().sessionLockedOff.includes('flights'));
  assert.ok(ctrl.getState().sessionLockedOff.includes('ais-live-vessels'));

  // Turning Smart Layers back ON releases sessionLockedOff and populates the Continental band cleanly.
  ctrl.setEnabled(true);
  await advance(WAVE_SETTLE_MS * 2);
  assert.deepEqual(ctrl.getState().sessionLockedOff, []);
  assert.equal(fm.manager.isEnabled('flights'), true);
  assert.equal(fm.manager.isEnabled('military'), true);
  assert.equal(fm.manager.isEnabled('ais-live-vessels'), true);
  assert.equal(fm.manager.isEnabled('satellites'), true);
  assert.equal(fm.manager.isEnabled('earthquakes'), true);
  assert.equal(
    fm.manager.isEnabled('transit'),
    true,
    'explicitly enabled user layer stays ON across Smart Layers toggle',
  );
  assert.equal(ctrl.isAuto('transit'), false);
  ctrl.destroy();
});

test('Full Reset (notifyGlobeReset) clears sessionLockedOff and re-populates Globe layers cleanly', async () => {
  // Case 1: Smart Layers ON -> Clear All / manual OFF -> Full Reset populates Globe band.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 500_000 });
    const fm = fakeManager({
      enabled: ['flights', 'ais-live-vessels'],
    });
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS);

    await fm.manager.setEnabled('flights', false, { origin: 'user' });
    await fm.manager.setEnabled('ais-live-vessels', false, { origin: 'user' });
    assert.ok(ctrl.getState().sessionLockedOff.includes('flights'));

    fc.setPose({ height: 23_000_000 });
    ctrl.notifyGlobeReset();
    await advance(WAVE_SETTLE_MS);
    assert.deepEqual(ctrl.getState().sessionLockedOff, []);
    assert.equal(fm.manager.isEnabled('flights'), true);
    assert.equal(fm.manager.isEnabled('ais-live-vessels'), true);
    assert.equal(fm.manager.isEnabled('satellites'), true);
    ctrl.destroy();
  }

  // Case 2: Clear All -> Smart Layers OFF -> Full Reset -> Smart Layers ON populates Globe band.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 500_000 });
    const fm = fakeManager({
      enabled: ['flights', 'ais-live-vessels', 'satellites'],
    });
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'ais-live-vessels', 'satellites'],
    });
    await advance(SETTLE_MS);

    await fm.manager.setEnabled('flights', false, { origin: 'user' });
    await fm.manager.setEnabled('ais-live-vessels', false, { origin: 'user' });
    await fm.manager.setEnabled('satellites', false, { origin: 'user' });
    ctrl.setEnabled(false);

    fc.setPose({ height: 23_000_000 });
    ctrl.notifyGlobeReset();
    assert.equal(
      fm.manager.isEnabled('flights'),
      false,
      'Full Reset while Smart Layers is OFF does not turn Smart Layers on implicitly',
    );
    assert.deepEqual(ctrl.getState().sessionLockedOff, []);

    ctrl.setEnabled(true);
    await advance(WAVE_SETTLE_MS);
    assert.equal(fm.manager.isEnabled('flights'), true);
    assert.equal(fm.manager.isEnabled('ais-live-vessels'), true);
    assert.equal(fm.manager.isEnabled('satellites'), true);
    ctrl.destroy();
  }
});

test('stale sessionLockedOn after an empty share restore does not block Smart Layers OFF->ON or Full Reset', async () => {
  // Case 1: Pin globe defaults -> empty share restore turns them off -> OFF->ON repopulates cleanly.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 23_000_000 });
    const fm = fakeManager({
      enabled: ['flights', 'ais-live-vessels', 'satellites'],
    });
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'ais-live-vessels', 'satellites'],
    });
    await advance(SETTLE_MS);

    await ctrl.pin('flights');
    await ctrl.pin('ais-live-vessels');
    await ctrl.pin('satellites');
    assert.ok(ctrl.getState().sessionLockedOn.includes('flights'));

    // Empty share link turns all layers off with share origin.
    for (const id of [
      'flights',
      'military',
      'ais-live-vessels',
      'satellites',
      'weather-cyclones',
      'local-firms',
    ]) {
      if (fm.manager.isEnabled(id)) {
        await fm.manager.setEnabled(id, false, {
          origin: LAYER_RESTORE_ORIGINS.share,
        });
      }
    }
    ctrl.notifyNavigationRestoreSettled({ isShare: true });
    assert.deepEqual(
      ctrl.getState().sessionLockedOn,
      [],
      'share-disabled layers drop stale sessionLockedOn entries',
    );

    // Toggling Smart Layers OFF -> ON repopulates the Globe band cleanly.
    ctrl.setEnabled(false);
    ctrl.setEnabled(true);
    await advance(WAVE_SETTLE_MS);
    assert.equal(fm.manager.isEnabled('flights'), true);
    assert.equal(fm.manager.isEnabled('ais-live-vessels'), true);
    assert.equal(fm.manager.isEnabled('satellites'), true);
    ctrl.destroy();
  }

  // Case 2: Stale sessionLockedOn from an exported session -> Full Reset prunes inactive locks and cancels pending timers.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 23_000_000 });
    const fm = fakeManager({ enabled: [] });
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      host: {
        session: {
          autoActiveIds: [],
          startupOwnedIds: [],
          sessionLockedOn: ['flights', 'ais-live-vessels', 'satellites'],
          sessionLockedOff: [],
          hydratedIds: [],
          band: 0,
        },
      },
    });
    // Schedule a pending settle timer via camera motion, then invoke Full Reset.
    fc.emit('moveStart');
    fc.emit('moveEnd');
    ctrl.notifyGlobeReset();
    await advance(WAVE_SETTLE_MS);
    assert.deepEqual(ctrl.getState().sessionLockedOn, []);
    assert.equal(fm.manager.isEnabled('flights'), true);
    assert.equal(fm.manager.isEnabled('ais-live-vessels'), true);
    assert.equal(fm.manager.isEnabled('satellites'), true);
    ctrl.destroy();
  }
});

test('beginTourSession owns Step 1 satellites through District retirement, preserves user-pinned traffic, and restores Smart Layers OFF on skip', async () => {
  const { timers, advance } = fakeTimers();
  const fc = fakeCamera({ ...BOSTON, height: 2_000 });
  const fm = fakeManager({
    enabled: ['flights', 'ais-live-vessels', 'traffic'],
  });
  const storage = memoryStorage();
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage,
    startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
  });
  // Turn Smart Layers OFF and explicitly pin traffic ON before starting the tour.
  ctrl.setEnabled(false);
  const storedBeforeTour = storage.getItem('gev_smart_layers_enabled_v1');
  await fm.manager.setEnabled('traffic', true, { origin: 'user' });
  assert.equal(ctrl.getState().enabled, false);
  assert.equal(fm.manager.isEnabled('satellites'), false);
  assert.equal(fm.manager.isEnabled('traffic'), true);

  // Begin temporary tour session: activates Smart Layers in-memory without writing storage.
  const session = ctrl.beginTourSession();
  assert.equal(ctrl.getState().enabled, true);
  assert.equal(
    storage.getItem('gev_smart_layers_enabled_v1'),
    storedBeforeTour,
  );

  // Step 1: snap to Globe and ensure orbital layers -> satellites is AUTO-owned.
  fc.moveTo({ height: 24_000_000 });
  session.ensureAutoLayers(['satellites', 'flights', 'ais-live-vessels']);
  await advance(20);
  assert.equal(fm.manager.isEnabled('satellites'), true);
  assert.equal(ctrl.isAuto('satellites'), true);

  // Step 2: descend to District -> Smart Layers retires AUTO-owned satellites automatically!
  fc.moveTo({ height: 1_900 });
  fc.emit('moveEnd');
  await advance(SETTLE_MS + LONG_DWELL_MS + 600);
  assert.equal(
    fm.manager.isEnabled('satellites'),
    false,
    'District settlement retires tour-ensured AUTO satellites cleanly',
  );

  // Step 3: releasing district traffic MUST preserve user-pinned traffic!
  session.releaseAutoLayers(['traffic', 'cctv']);
  await advance(20);
  assert.equal(fm.manager.isEnabled('traffic'), true);

  // Skip: ends session, restores Smart Layers OFF without mutating storage,
  // keeps user-pinned traffic ON, and leaves satellites OFF.
  session.end({ restoreVisibility: true });
  await advance(20);
  assert.equal(ctrl.getState().enabled, false);
  assert.equal(
    storage.getItem('gev_smart_layers_enabled_v1'),
    storedBeforeTour,
  );
  assert.equal(fm.manager.isEnabled('satellites'), false);
  assert.equal(fm.manager.isEnabled('traffic'), true);

  ctrl.destroy();
});

test('HAL-1704: constrained retirement reclaims memory, refunds hydratedIds across Boston/NYC -> SF -> Global, and preserves AIS/desktop', async () => {
  const SF = { lat: 37.7749, lon: -122.4194 };

  // 1. Constrained 800m -> SF 800m -> Global 18,000km: retired layers invoke
  //    releaseMemory() + host.releaseLayerMemory(), refund hydratedIds, push mobile
  //    volume caps, and never starve AIS.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 18_000_000 });
    const fm = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
    });
    const moduleReleased = [];
    const hostReleased = [];
    const volumeCaps = new Map();
    for (const id of Object.keys(LAYER_POLICY)) {
      fm.manager.layers.set(id, {
        module: {
          releaseMemory() {
            moduleReleased.push(id);
            return true;
          },
          setVolumeCap(cap) {
            volumeCaps.set(id, cap);
          },
        },
      });
    }
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      profile: () => 'constrained',
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      host: {
        releaseLayerMemory(id) {
          hostReleased.push(id);
        },
      },
    });
    await advance(SETTLE_MS);
    assert.equal(fm.manager.isEnabled('ais-live-vessels'), true);
    assert.ok(
      volumeCaps.get('ais-live-vessels')?.maxModels > 0,
      'constrained profile pushes mobile volume cap to managed layers',
    );

    // Zoom into Boston 800 m (G6 Street): retires satellites & weather-cyclones,
    // admits rail, transit, traffic.
    fc.moveTo({ ...BOSTON, height: 800 });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    assert.equal(fm.manager.isEnabled('traffic'), true);
    assert.equal(fm.manager.isEnabled('transit'), true);
    assert.equal(fm.manager.isEnabled('rail'), true);
    assert.equal(fm.manager.isEnabled('satellites'), false);
    assert.ok(
      moduleReleased.includes('satellites'),
      'retired satellites calls module.releaseMemory()',
    );
    assert.ok(
      hostReleased.includes('satellites'),
      'retired satellites calls host.releaseLayerMemory()',
    );
    assert.equal(
      ctrl.exportSession().hydratedIds.includes('satellites'),
      false,
      'retired satellites is refunded from hydratedIds on constrained',
    );
    assert.equal(
      volumeCaps.get('traffic')?.maxDots,
      1200,
      'traffic receives constrained mobile dot cap',
    );

    // Jump to SF 800 m, then ascend to Global 18,000 km: street/metro layers
    // retire, reclaim memory, and refund hydratedIds cleanly while AIS stays ON.
    fc.moveTo({ ...SF, height: 800 });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    fc.moveTo({ ...SF, height: 18_000_000 });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    assert.equal(fm.manager.isEnabled('traffic'), false);
    assert.equal(fm.manager.isEnabled('transit'), false);
    assert.equal(fm.manager.isEnabled('rail'), false);
    assert.equal(fm.manager.isEnabled('ais-live-vessels'), true);
    assert.equal(fm.manager.isEnabled('satellites'), true);
    for (const retiredId of ['traffic', 'transit', 'rail']) {
      assert.ok(
        moduleReleased.includes(retiredId),
        `${retiredId} released memory on Global ascent`,
      );
      assert.equal(
        ctrl.exportSession().hydratedIds.includes(retiredId),
        false,
        `${retiredId} refunded from hydratedIds after retirement`,
      );
      assert.equal(
        volumeCaps.get(retiredId),
        null,
        `${retiredId} clears mobile volume cap once unmanaged`,
      );
    }
    ctrl.destroy();
  }

  // 2. Budget recycling: retiring a heavy layer (local-firms, 28 MB) refunds its
  //    budget so AIS (69.3 MB) can be admitted once available instead of starving.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 1_500_000 });
    const fm = fakeManager({ enabled: ['flights', 'military'] });
    let aisAvailable = false;
    const released = [];
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      profile: () => 'constrained',
      startLayerIds: ['flights', 'military'],
      releaseLayerMemory(id) {
        released.push(id);
        return true;
      },
      host: {
        available: (id) => (id === 'ais-live-vessels' ? aisAvailable : true),
      },
    });
    await advance(SETTLE_MS);
    assert.equal(fm.manager.isEnabled('local-firms'), true);
    assert.ok(ctrl.exportSession().hydratedIds.includes('local-firms'));

    // Pan to mid-Atlantic (no FIRMS coverage) -> retires & refunds local-firms.
    fc.moveTo({ lat: 35.0, lon: -40.0, height: 1_500_000 });
    await advance(SETTLE_MS);
    assert.equal(fm.manager.isEnabled('local-firms'), false);
    assert.ok(released.includes('local-firms'));
    assert.equal(
      ctrl.exportSession().hydratedIds.includes('local-firms'),
      false,
      'retired heavy local-firms is refunded from hydratedIds',
    );

    // Now AIS becomes available: refunded budget admits AIS (69.3 MB) cleanly.
    aisAvailable = true;
    fc.moveTo({ ...BOSTON, height: 18_000_000 });
    await advance(SETTLE_MS);
    assert.equal(
      fm.manager.isEnabled('ais-live-vessels'),
      true,
      'AIS is admitted cleanly after local-firms budget refund',
    );
    ctrl.destroy();
  }

  // 3. Failed release hook (returns false) does NOT falsely refund hydratedIds.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({ enabled: ['flights', 'satellites'] });
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      profile: () => 'constrained',
      startLayerIds: ['flights', 'satellites'],
      releaseLayerMemory: () => false,
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS);
    assert.equal(fm.manager.isEnabled('satellites'), false);
    assert.equal(
      ctrl.exportSession().hydratedIds.includes('satellites'),
      true,
      'failed reclaim retains layer in hydratedIds so budget never over-commits',
    );
    ctrl.destroy();
  }

  // 4. Desktop profile is unaffected: retirement keeps layers warm in hydratedIds,
  //    never invokes releaseLayerMemory, and passes null volume caps.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({
      enabled: ['flights', 'satellites', 'ais-live-vessels'],
    });
    const released = [];
    const caps = [];
    fm.manager.layers.set('satellites', {
      module: {
        releaseMemory: () => released.push('satellites'),
        setVolumeCap: (cap) => caps.push(cap),
      },
    });
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      profile: () => 'desktop',
      startLayerIds: ['flights', 'satellites', 'ais-live-vessels'],
      releaseLayerMemory: (id) => released.push(id),
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS);
    assert.equal(fm.manager.isEnabled('satellites'), false);
    assert.deepEqual(released, [], 'desktop never reclaims retired layers');
    assert.equal(
      ctrl.exportSession().hydratedIds.includes('satellites'),
      true,
      'desktop keeps retired layers warm in hydratedIds',
    );
    assert.ok(
      caps.every((c) => c === null),
      'desktop never applies constrained mobile volume caps',
    );
    ctrl.destroy();
  }
});

test('HAL-1704: moveStart race aborts stale constrained admissions, cleans up ignored-signal enables, and preserves mid-retire reclaim', async () => {
  // (a) Constrained moveStart immediately aborts an in-flight admission and
  //     queued hydration so nothing leaks into the new view or hydratedIds.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({ enabled: ['flights'] });
    const trafficGate = Promise.withResolvers();
    const trafficSignals = [];
    const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
    fm.manager.setEnabled = async (id, next, opts) => {
      if (id === 'traffic' && next) {
        trafficSignals.push(opts?.signal);
        await trafficGate.promise;
        if (opts?.signal?.aborted) return false;
      }
      return origSetEnabled(id, next, opts);
    };
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      profile: () => 'constrained',
      startLayerIds: ['flights'],
    });
    await advance(SETTLE_MS);

    fc.moveTo({ height: 800 });
    await advance(SETTLE_MS);
    assert.equal(trafficSignals.length, 1);
    assert.equal(trafficSignals[0].aborted, false);

    // Camera starts moving toward Global before traffic hydration finishes.
    fc.moveTo({ height: 18_000_000 }, 'moveStart');
    assert.equal(
      trafficSignals[0].aborted,
      true,
      'constrained moveStart aborts in-flight admission immediately',
    );
    trafficGate.resolve();
    await advance(10);
    assert.equal(fm.manager.isEnabled('traffic'), false);
    assert.equal(
      ctrl.exportSession().hydratedIds.includes('traffic'),
      false,
      'aborted pre-motion admission never charges hydratedIds',
    );
    ctrl.destroy();
  }

  // (b) If a slow/stub layer ignores opts.signal and still resolves ok=true after
  //     moveStart on constrained, controller disables & reclaims it cleanly.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({ enabled: ['flights'] });
    const trafficGate = Promise.withResolvers();
    const released = [];
    const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
    fm.manager.setEnabled = async (id, next, opts) => {
      if (id === 'traffic' && next) {
        await trafficGate.promise;
        // Deliberately ignore opts.signal.aborted to simulate a stubborn layer.
        return origSetEnabled(id, next, { ...opts, signal: undefined });
      }
      return origSetEnabled(id, next, opts);
    };
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      profile: () => 'constrained',
      startLayerIds: ['flights'],
      releaseLayerMemory(id) {
        released.push(id);
        return true;
      },
    });
    await advance(SETTLE_MS);

    fc.moveTo({ height: 800 });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 18_000_000 }, 'moveStart');
    trafficGate.resolve();
    await advance(20);
    for (let i = 0; i < 10; i++) await Promise.resolve();

    assert.equal(
      fm.manager.isEnabled('traffic'),
      false,
      'stubborn pre-motion layer resolving after moveStart is disabled cleanly',
    );
    assert.ok(
      released.includes('traffic'),
      'stubborn pre-motion layer is reclaimed on constrained',
    );
    assert.equal(
      ctrl.exportSession().hydratedIds.includes('traffic'),
      false,
      'reclaimed stale admission does not remain in hydratedIds',
    );
    ctrl.destroy();
  }

  // (c) moveStart during an awaited retirement still completes constrained
  //     reclaim and refunds hydratedIds once disable resolves.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({ enabled: ['flights', 'satellites'] });
    const disableGate = Promise.withResolvers();
    const released = [];
    const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
    fm.manager.setEnabled = async (id, next, opts) => {
      if (id === 'satellites' && !next) {
        await disableGate.promise;
      }
      return origSetEnabled(id, next, opts);
    };
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      profile: () => 'constrained',
      startLayerIds: ['flights', 'satellites'],
      releaseLayerMemory(id) {
        released.push(id);
        return true;
      },
    });
    await advance(SETTLE_MS);
    assert.ok(ctrl.exportSession().hydratedIds.includes('satellites'));

    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS);
    // Camera moves while satellites retirement disable is still awaiting.
    fc.emit('moveStart');
    disableGate.resolve();
    for (let i = 0; i < 10; i++) await Promise.resolve();

    assert.equal(fm.manager.isEnabled('satellites'), false);
    assert.ok(
      released.includes('satellites'),
      'retirement completing after moveStart still invokes reclaim',
    );
    assert.equal(
      ctrl.exportSession().hydratedIds.includes('satellites'),
      false,
      'retirement completing after moveStart still refunds hydratedIds',
    );
    ctrl.destroy();
  }

  // (d) Mid-ascent retirement on constrained reclaims street layers and refunds
  //     hydratedIds even before moveEnd, and cancels in-flight street enables.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 800 });
    const fm = fakeManager({
      enabled: ['flights', 'ais-live-vessels', 'traffic'],
    });
    const released = [];
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      profile: () => 'constrained',
      startLayerIds: ['flights', 'ais-live-vessels', 'traffic'],
      releaseLayerMemory(id) {
        released.push(id);
        return true;
      },
    });
    await advance(SETTLE_MS);
    assert.ok(ctrl.exportSession().hydratedIds.includes('traffic'));

    fc.emit('moveStart');
    fc.moveTo({ height: 800_000 }, 'changed');
    for (let i = 0; i < 10; i++) await Promise.resolve();

    assert.equal(fm.manager.isEnabled('traffic'), false);
    assert.ok(released.includes('traffic'));
    assert.equal(
      ctrl.exportSession().hydratedIds.includes('traffic'),
      false,
      'mid-ascent constrained retirement refunds hydratedIds immediately',
    );
    ctrl.destroy();
  }
});

test('HAL-1704 review regressions: unhooked modules, release epoch races, cancelled enables, heavy cap, and desktop ascent', async () => {
  // 1a. A module without a release hook (e.g. Satellites, whose disable() only hides)
  //     must NOT falsely refund hydratedIds on constrained retirement.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({ enabled: ['flights', 'satellites'] });
    fm.manager.layers.set('satellites', { module: {} });
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      profile: () => 'constrained',
      startLayerIds: ['flights', 'satellites'],
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS);
    assert.equal(fm.manager.isEnabled('satellites'), false);
    assert.equal(
      ctrl.exportSession().hydratedIds.includes('satellites'),
      true,
      'module without releaseMemory hook must retain its hydratedIds charge',
    );
    ctrl.destroy();
  }

  // 1b. Async epoch race: a delayed first release finishing after a re-enable
  //     and a failed second release must NOT remove the second hydration charge
  //     and must recheck ownership before calling host.releaseLayerMemory.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({ enabled: ['flights', 'satellites'] });
    const firstRelease = Promise.withResolvers();
    let releaseCalls = 0;
    let hostReleaseCalls = 0;
    fm.manager.layers.set('satellites', {
      module: {
        async releaseMemory() {
          releaseCalls += 1;
          if (releaseCalls === 1) {
            await firstRelease.promise;
            return true;
          }
          return false;
        },
      },
    });
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      profile: () => 'constrained',
      startLayerIds: ['flights', 'satellites'],
      host: {
        releaseLayerMemory(id) {
          if (id === 'satellites') hostReleaseCalls += 1;
          return true;
        },
      },
    });
    await advance(SETTLE_MS);

    // First retirement starts and stalls inside module.releaseMemory().
    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS);
    assert.equal(releaseCalls, 1);

    // Ascend back to Globe (re-enables satellites -> epoch 2), then descend again
    // (second retirement fails releaseMemory() -> stays charged).
    fc.moveTo({ height: 10_000_000 });
    await advance(SETTLE_MS);
    assert.equal(fm.manager.isEnabled('satellites'), true);
    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS);
    assert.equal(fm.manager.isEnabled('satellites'), false);
    assert.equal(releaseCalls, 2);

    // Now the stale first release resolves true: it must NOT call host release
    // or wipe epoch 2's hydratedIds entry.
    firstRelease.resolve();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    assert.equal(
      ctrl.exportSession().hydratedIds.includes('satellites'),
      true,
      'stale release from earlier epoch must not refund a newer failed-release hydration',
    );
    assert.equal(
      hostReleaseCalls,
      1,
      'stale first release must skip host.releaseLayerMemory once epoch advanced',
    );
    ctrl.destroy();
  }

  // 2a. Confirmed cancellation returning false (matching production LayerLifecycle)
  //     still invokes releaseMemory on constrained so partial allocations free.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({ enabled: ['flights'] });
    const trafficGate = Promise.withResolvers();
    const released = [];
    const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
    fm.manager.setEnabled = async (id, next, opts) => {
      if (id === 'traffic' && next) {
        await trafficGate.promise;
        if (opts?.signal?.aborted) return false;
      }
      return origSetEnabled(id, next, opts);
    };
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      profile: () => 'constrained',
      startLayerIds: ['flights'],
      releaseLayerMemory(id) {
        released.push(id);
        return true;
      },
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 800 });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 18_000_000 }, 'moveStart');
    trafficGate.resolve();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    assert.ok(
      released.includes('traffic'),
      'confirmed constrained enable cancellation returning false still calls releaseMemory',
    );
    ctrl.destroy();
  }

  // 2b. Stale ignored-signal enable resolving AFTER a newer enable succeeded at
  //     the settled view must NOT disable the newer layer or strip AUTO ownership.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({ enabled: ['flights'] });
    const firstTrafficGate = Promise.withResolvers();
    let trafficAttempts = 0;
    const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
    fm.manager.setEnabled = async (id, next, opts) => {
      if (id === 'traffic' && next) {
        trafficAttempts += 1;
        if (trafficAttempts === 1) {
          await firstTrafficGate.promise;
          return origSetEnabled(id, next, { ...opts, signal: undefined });
        }
      }
      return origSetEnabled(id, next, opts);
    };
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      profile: () => 'constrained',
      startLayerIds: ['flights'],
      releaseLayerMemory: () => true,
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 800 });
    await advance(SETTLE_MS);
    assert.equal(trafficAttempts, 1);

    // Move briefly and re-settle at street level: second Traffic enable succeeds.
    fc.moveTo({ height: 900 }, 'moveStart');
    fc.moveTo({ height: 800 }, 'moveEnd');
    await advance(SETTLE_MS);
    assert.equal(trafficAttempts, 2);
    assert.equal(fm.manager.isEnabled('traffic'), true);
    assert.ok(ctrl.getState().autoActiveIds.includes('traffic'));

    // Now the stale first enable resolves ok=true: newer Traffic stays ON and AUTO.
    firstTrafficGate.resolve();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    assert.equal(
      fm.manager.isEnabled('traffic'),
      true,
      'stale first enable must not disable a newer settled Traffic enable',
    );
    assert.ok(
      ctrl.getState().autoActiveIds.includes('traffic'),
      'stale first enable must not strip AUTO ownership of newer Traffic',
    );
    ctrl.destroy();
  }

  // 3a. Refusing FIRMS disable on constrained prevents AIS admission (never 2 heavy AUTO layers).
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 18_000_000 });
    const fm = fakeManager({
      enabled: [
        'flights',
        'military',
        'satellites',
        'weather-cyclones',
        'local-firms',
      ],
    });
    const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
    fm.manager.setEnabled = async (id, next, opts) => {
      if (id === 'local-firms' && !next) return false;
      return origSetEnabled(id, next, opts);
    };
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      profile: () => 'constrained',
      startLayerIds: [
        'flights',
        'military',
        'satellites',
        'weather-cyclones',
        'local-firms',
      ],
      releaseLayerMemory: () => true,
    });
    await advance(SETTLE_MS);
    assert.equal(fm.manager.isEnabled('local-firms'), true);
    assert.equal(
      fm.manager.isEnabled('ais-live-vessels'),
      false,
      'AIS must not be admitted when FIRMS retirement is refused on constrained',
    );
    ctrl.destroy();
  }

  // 3b. When FIRMS retirement + release succeed at Globe (136.7 -> 108.7 MB), AIS is admitted.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 18_000_000 });
    const fm = fakeManager({
      enabled: [
        'flights',
        'military',
        'satellites',
        'weather-cyclones',
        'local-firms',
      ],
    });
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      profile: () => 'constrained',
      startLayerIds: [
        'flights',
        'military',
        'satellites',
        'weather-cyclones',
        'local-firms',
      ],
      releaseLayerMemory: () => true,
    });
    await advance(SETTLE_MS);
    assert.equal(fm.manager.isEnabled('local-firms'), false);
    assert.equal(
      fm.manager.isEnabled('ais-live-vessels'),
      true,
      'AIS replaces warm FIRMS cleanly once FIRMS retirement and release free budget',
    );
    ctrl.destroy();
  }

  // P2-1. Desktop mid-ascent climb past retirement threshold and return to District
  //       before settling preserves kept-enable behavior (no spurious abort / double enable).
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({ enabled: ['flights'] });
    const trafficGate = Promise.withResolvers();
    let trafficEnables = 0;
    let trafficAborts = 0;
    const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
    fm.manager.setEnabled = async (id, next, opts) => {
      if (id === 'traffic' && next) {
        trafficEnables += 1;
        opts?.signal?.addEventListener('abort', () => {
          trafficAborts += 1;
        });
        await trafficGate.promise;
        if (opts?.signal?.aborted) return false;
      }
      return origSetEnabled(id, next, opts);
    };
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      profile: () => 'desktop',
      startLayerIds: ['flights'],
    });
    await advance(SETTLE_MS);

    fc.moveTo({ height: 800 });
    await advance(SETTLE_MS);
    assert.equal(trafficEnables, 1);

    // Briefly cross Metro retirement altitude during motion, then return to District and settle.
    fc.emit('moveStart');
    fc.moveTo({ height: 80_000 }, 'changed');
    fc.moveTo({ height: 800 }, 'moveEnd');
    await advance(SETTLE_MS);
    trafficGate.resolve();
    for (let i = 0; i < 10; i++) await Promise.resolve();

    assert.equal(
      trafficAborts,
      0,
      'desktop kept-enable must not be aborted mid-ascent when returning to District',
    );
    assert.equal(
      trafficEnables,
      1,
      'desktop kept-enable must not trigger a duplicate Traffic enable',
    );
    ctrl.destroy();
  }
});

test('HAL-1704 Pass 2 regressions: pending heavy disable, refused cleanup re-adopt, delayed disable epoch, and tour enrollment', async () => {
  // P1-1a: Holding FIRMS disable pending while a second camera move settles
  //        must count FIRMS toward the heavy-slot limit until disable finishes.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 18_000_000 });
    const fm = fakeManager({
      enabled: [
        'flights',
        'military',
        'satellites',
        'weather-cyclones',
        'local-firms',
      ],
    });
    const firmsDisableGate = Promise.withResolvers();
    let firmsDisables = 0;
    const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
    fm.manager.setEnabled = async (id, next, opts) => {
      if (id === 'local-firms' && !next) {
        firmsDisables += 1;
        await firmsDisableGate.promise;
        return false;
      }
      return origSetEnabled(id, next, opts);
    };
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      profile: () => 'constrained',
      startLayerIds: [
        'flights',
        'military',
        'satellites',
        'weather-cyclones',
        'local-firms',
      ],
      releaseLayerMemory: () => true,
    });
    await advance(SETTLE_MS);
    assert.equal(firmsDisables, 1);

    // Second camera settle fires while FIRMS disable is still pending.
    fc.moveTo({ lat: BOSTON.lat + 1, lon: BOSTON.lon, height: 18_000_000 });
    await advance(SETTLE_MS);
    assert.equal(
      fm.manager.isEnabled('ais-live-vessels'),
      false,
      'AIS must not be admitted while FIRMS disable is still pending',
    );

    // Now FIRMS disable refuses: both layers must never end up active together.
    firmsDisableGate.resolve();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    assert.equal(fm.manager.isEnabled('local-firms'), true);
    assert.equal(fm.manager.isEnabled('ais-live-vessels'), false);
    ctrl.destroy();
  }

  // P1-1b: When ignored-signal cleanup disable is refused, keep AUTO ownership
  //        rather than leaving the heavy layer enabled but unmanaged.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({ enabled: ['flights'] });
    const trafficGate = Promise.withResolvers();
    const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
    fm.manager.setEnabled = async (id, next, opts) => {
      if (id === 'traffic' && next) {
        await trafficGate.promise;
        return origSetEnabled(id, next, { ...opts, signal: undefined });
      }
      if (id === 'traffic' && !next) return false;
      return origSetEnabled(id, next, opts);
    };
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      profile: () => 'constrained',
      startLayerIds: ['flights'],
      releaseLayerMemory: () => true,
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 800 });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 18_000_000 }, 'moveStart');
    trafficGate.resolve();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    assert.equal(fm.manager.isEnabled('traffic'), true);
    assert.ok(
      ctrl.getState().autoActiveIds.includes('traffic'),
      'refused ignored-signal cleanup must keep AUTO ownership instead of leaking unmanaged',
    );
    ctrl.destroy();
  }

  // P1-2: Delayed first disable promise resolving after re-enable + failed second
  //       release must NOT invoke releaseMemory again or refund the newer epoch.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({ enabled: ['flights', 'satellites'] });
    const firstDisablePromise = Promise.withResolvers();
    let disableCalls = 0;
    let releaseCalls = 0;
    const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
    fm.manager.setEnabled = async (id, next, opts) => {
      if (id === 'satellites' && !next) {
        disableCalls += 1;
        const res = await origSetEnabled(id, next, opts);
        if (disableCalls === 1) {
          await firstDisablePromise.promise;
        }
        return res;
      }
      return origSetEnabled(id, next, opts);
    };
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      profile: () => 'constrained',
      startLayerIds: ['flights', 'satellites'],
      releaseLayerMemory(id) {
        if (id !== 'satellites') return true;
        releaseCalls += 1;
        // Second retirement's release fails (call 1); any stale call would return true.
        return releaseCalls !== 1;
      },
    });
    await advance(SETTLE_MS);

    // First retirement turns satellites off, then stalls before disable resolves.
    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS);
    assert.equal(disableCalls, 1);
    assert.equal(fm.manager.isEnabled('satellites'), false);

    // Re-enable satellites (epoch 2), then retire again (release fails -> stays charged).
    fc.moveTo({ height: 10_000_000 });
    await advance(SETTLE_MS);
    assert.equal(fm.manager.isEnabled('satellites'), true);
    fc.moveTo({ height: 500_000 });
    await advance(SETTLE_MS);
    assert.equal(disableCalls, 2);
    assert.equal(releaseCalls, 1);
    assert.equal(ctrl.exportSession().hydratedIds.includes('satellites'), true);

    // Now the stale first disable resolves: epoch mismatch must skip release entirely.
    firstDisablePromise.resolve();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    assert.equal(
      releaseCalls,
      1,
      'stale disable completion must not invoke releaseMemory for a newer epoch',
    );
    assert.equal(
      ctrl.exportSession().hydratedIds.includes('satellites'),
      true,
      'stale disable completion must not refund a newer hydration',
    );
    ctrl.destroy();
  }

  // P2-1: Stale aborted Traffic enable resolving after beginTourSession().ensureAutoLayers(['traffic'])
  //       must not disable or strip AUTO ownership from the tour-enrolled layer.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 10_000_000 });
    const fm = fakeManager({ enabled: ['flights'] });
    const staleTrafficGate = Promise.withResolvers();
    let trafficAttempts = 0;
    const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
    fm.manager.setEnabled = async (id, next, opts) => {
      if (id === 'traffic' && next) {
        trafficAttempts += 1;
        if (trafficAttempts === 1) {
          await staleTrafficGate.promise;
          return origSetEnabled(id, next, { ...opts, signal: undefined });
        }
      }
      return origSetEnabled(id, next, opts);
    };
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      profile: () => 'constrained',
      startLayerIds: ['flights'],
      releaseLayerMemory: () => true,
    });
    await advance(SETTLE_MS);
    fc.moveTo({ height: 800 });
    await advance(SETTLE_MS);
    assert.equal(trafficAttempts, 1);

    fc.moveTo({ height: 18_000_000 }, 'moveStart');
    const tour = ctrl.beginTourSession();
    tour.ensureAutoLayers(['traffic']);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    assert.equal(trafficAttempts, 2);
    assert.equal(fm.manager.isEnabled('traffic'), true);
    assert.ok(ctrl.getState().autoActiveIds.includes('traffic'));

    staleTrafficGate.resolve();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    assert.equal(
      fm.manager.isEnabled('traffic'),
      true,
      'stale enable must not disable tour-owned Traffic',
    );
    assert.ok(
      ctrl.getState().autoActiveIds.includes('traffic'),
      'stale enable must not strip AUTO ownership of tour-owned Traffic',
    );
    tour.end('complete');
    ctrl.destroy();
  }

  // Pass 3 P1: Refused ignored-signal cleanup during a pause must preserve
  // ownership in pausedAutoIds so resume restores AUTO instead of stacking heavy layers.
  {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 1_500_000 });
    const fm = fakeManager({ enabled: ['flights'] });
    let aisAvailable = false;
    let pausedFlag = false;
    const firmsEnableGate = Promise.withResolvers();
    const firmsDisableGate = Promise.withResolvers();
    const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
    fm.manager.setEnabled = async (id, next, opts) => {
      if (id === 'local-firms' && next) {
        await firmsEnableGate.promise;
        return origSetEnabled(id, next, { ...opts, signal: undefined });
      }
      if (id === 'local-firms' && !next) {
        await firmsDisableGate.promise;
        return false;
      }
      return origSetEnabled(id, next, opts);
    };
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      profile: () => 'constrained',
      startLayerIds: ['flights'],
      paused: () => pausedFlag,
      host: {
        available: (id) => (id === 'ais-live-vessels' ? aisAvailable : true),
      },
      releaseLayerMemory: () => true,
    });
    await advance(SETTLE_MS);

    // Move triggers abort of in-flight FIRMS; FIRMS ignores signal and starts cleanup disable.
    fc.moveTo({ height: 18_000_000 }, 'moveStart');
    firmsEnableGate.resolve();
    for (let i = 0; i < 6; i++) await Promise.resolve();

    // Pause Smart Layers while cleanup disable is pending, then refuse disable.
    pausedFlag = true;
    ctrl.syncPause();
    firmsDisableGate.resolve();
    for (let i = 0; i < 10; i++) await Promise.resolve();

    // Resume with AIS available: FIRMS must regain AUTO ownership (never both enabled with FIRMS unmanaged).
    aisAvailable = true;
    pausedFlag = false;
    ctrl.syncPause();
    fc.moveTo({ height: 18_000_000 }, 'moveEnd');
    await advance(SETTLE_MS);
    assert.equal(fm.manager.isEnabled('local-firms'), true);
    assert.ok(
      ctrl.getState().autoActiveIds.includes('local-firms'),
      'refused cleanup during pause restores AUTO ownership on resume',
    );
    assert.equal(
      fm.manager.isEnabled('ais-live-vessels'),
      false,
      'AIS must not stack alongside unretirable FIRMS after resume',
    );
    ctrl.destroy();
  }
});

// HAL-1665: Cameras from City, Data Centers from Metro.

const enablesOf = (fm, id) =>
  fm.calls.filter((call) => call.id === id && call.enabled === true).length;

test('Cameras come on at City with one notice that names them first', async () => {
  const { timers, advance } = fakeTimers();
  const fm = fakeManager({ enabled: ['flights', 'ais-live-vessels'] });
  const fc = fakeCamera({ ...BOSTON, height: 300_000 });
  const transitions = [];
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'ais-live-vessels'],
  });
  ctrl.subscribe((e) => {
    if (e.type === 'transition') {
      transitions.push(e.transition);
      ctrl.notifyToastShown(e.transition.id);
    }
  });
  await advance(SETTLE_MS + WAVE_SETTLE_MS);

  // Metro (70 km): Data Centers arrive, Cameras do not.
  fc.moveTo({ height: 70_000 });
  await advance(SETTLE_MS + WAVE_SETTLE_MS);
  assert.equal(fm.manager.isEnabled('local-datacenters'), true);
  assert.equal(ctrl.isAuto('local-datacenters'), true);
  assert.equal(fm.manager.isEnabled('cctv'), false);
  assert.ok(transitions.at(-1).enabled.includes('local-datacenters'));

  // City (22 km): Cameras arrive 1.3 s after the view settles, not 2.6 s.
  transitions.length = 0;
  fc.moveTo({ height: 22_000 });
  await advance(SETTLE_MS - 1);
  assert.equal(fm.manager.isEnabled('cctv'), false);
  await advance(1);
  assert.equal(fm.manager.isEnabled('cctv'), true);
  assert.equal(ctrl.isAuto('cctv'), true);
  await advance(WAVE_SETTLE_MS);
  assert.equal(transitions.length, 1);
  assert.equal(transitions[0].enabled[0], 'cctv');
  await advance(LONG_DWELL_MS);
  assert.equal(transitions.length, 1, 'no second notice');

  // District (3 km): Street Traffic joins; ALPR is never asked for.
  fc.moveTo({ height: 3_000 });
  await advance(SETTLE_MS + WAVE_SETTLE_MS);
  assert.equal(fm.manager.isEnabled('traffic'), true);
  assert.equal(fm.manager.isEnabled('local-datacenters'), true);
  assert.equal(
    fm.calls.some((call) => call.id === 'alpr-cameras'),
    false,
  );
  ctrl.destroy();
});

test('a Cameras probe a camera move stopped before the catalog loaded is tried again', async () => {
  const { timers, advance } = fakeTimers();
  const fm = fakeManager({
    enabled: ['flights', 'ais-live-vessels'],
    camerasNear: null,
    cctvLoadImmediate: false,
  });
  const fc = fakeCamera({ ...BOSTON, height: 300_000 });
  const transitions = [];
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'ais-live-vessels'],
  });
  ctrl.subscribe((e) => {
    if (e.type === 'transition') transitions.push(e.transition);
  });
  await advance(SETTLE_MS);

  fc.moveTo({ height: 22_000 });
  await advance(SETTLE_MS);
  assert.equal(enablesOf(fm, 'cctv'), 1, 'the first settled City view probes');
  assert.equal(ctrl.exportSession().cctvColdProbeAttempted, true);

  // A nudge of the camera, catalog still loading: the probe is stopped and
  // the page is free to probe again.
  fc.moveTo({ lat: 42.37, lon: -71.05, height: 21_000 });
  assert.equal(ctrl.exportSession().cctvColdProbeAttempted, false);
  await advance(SETTLE_MS);
  assert.equal(enablesOf(fm, 'cctv'), 2, 'the next settled view probes again');
  assert.equal(
    transitions.some((t) => t.enabled.includes('cctv')),
    false,
    'nothing is announced before the catalog answers',
  );

  fm.setCamerasNear(true);
  fm.emitChange({ type: 'data-updated', layerId: 'cctv' });
  await advance(10);
  assert.equal(ctrl.isAuto('cctv'), true);
  assert.ok(transitions.at(-1).enabled.includes('cctv'));
  ctrl.destroy();
});

test('a Cameras probe that ran out its time is not tried again', async () => {
  const { timers, advance } = fakeTimers();
  const fm = fakeManager({
    enabled: ['flights', 'ais-live-vessels'],
    camerasNear: null,
    cctvLoadImmediate: false,
  });
  const fc = fakeCamera({ ...BOSTON, height: 300_000 });
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'ais-live-vessels'],
  });
  await advance(SETTLE_MS);
  fc.moveTo({ height: 22_000 });
  await advance(SETTLE_MS + PROBE_TIMEOUT_MS);
  assert.equal(enablesOf(fm, 'cctv'), 1);
  assert.equal(fm.manager.isEnabled('cctv'), false);
  assert.equal(ctrl.exportSession().cctvColdProbeAttempted, true);
  fc.moveTo({ lat: 42.37, lon: -71.05, height: 21_000 });
  await advance(SETTLE_MS + PROBE_TIMEOUT_MS);
  assert.equal(enablesOf(fm, 'cctv'), 1);
  ctrl.destroy();
});

test('Cameras are looked for within 40 km, and within 50 km once Smart Layers has them on', async () => {
  const { timers, advance } = fakeTimers();
  const fm = fakeManager({ enabled: ['flights', 'ais-live-vessels'] });
  const radii = [];
  let nearKm = 30;
  fm.manager.layers.get('cctv').module.hasCamerasNear = (lat, lon, km) => {
    radii.push(km);
    return nearKm <= km;
  };
  const fc = fakeCamera({ ...BOSTON, height: 22_000 });
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'ais-live-vessels'],
  });
  await advance(SETTLE_MS);
  assert.equal(ctrl.isAuto('cctv'), true);
  assert.ok(radii.includes(40));

  // The nearest camera is now 45 km off: outside the probe, inside the keep.
  radii.length = 0;
  nearKm = 45;
  fc.moveTo({ lat: 42.5, lon: -71.3 });
  await advance(SETTLE_MS);
  assert.deepEqual([...new Set(radii)], [50]);
  assert.equal(fm.manager.isEnabled('cctv'), true);

  // 55 km off: retired; and 45 km is then too far to start them again.
  nearKm = 55;
  fc.moveTo({ lat: 42.7, lon: -71.6 });
  await advance(SETTLE_MS + RETIRE_DISSOLVE_MS + 50);
  assert.equal(fm.manager.isEnabled('cctv'), false);
  nearKm = 45;
  radii.length = 0;
  fc.moveTo({ lat: 42.71, lon: -71.61 });
  await advance(SETTLE_MS);
  assert.deepEqual([...new Set(radii)], [40]);
  assert.equal(fm.manager.isEnabled('cctv'), false);
  ctrl.destroy();
});

test('a fast climb retires Street Traffic at Metro, Cameras at Regional and Data Centers at the globe', async () => {
  const { timers, advance } = fakeTimers();
  const start = [
    'flights',
    'ais-live-vessels',
    'traffic',
    'cctv',
    'local-datacenters',
  ];
  const fm = fakeManager({ enabled: start });
  const fc = fakeCamera({ ...BOSTON, height: 3_000 });
  const transitions = [];
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: start,
  });
  ctrl.subscribe((e) => {
    if (e.type === 'transition') transitions.push(e.transition);
  });
  await advance(SETTLE_MS);
  for (const id of start) assert.equal(ctrl.isAuto(id), true, id);

  const climbTo = async (height) => {
    fc.moveTo({ height }, 'changed');
    await advance(0);
    await Promise.resolve();
  };
  fc.emit('moveStart');
  await climbTo(20_000); // City
  assert.equal(fm.manager.isEnabled('traffic'), true);
  await climbTo(60_000); // Metro
  assert.equal(fm.manager.isEnabled('traffic'), false);
  assert.equal(fm.manager.isEnabled('cctv'), true, 'kept through Metro');
  await climbTo(119_000);
  assert.equal(fm.manager.isEnabled('cctv'), true);
  await climbTo(121_000); // Regional
  assert.equal(fm.manager.isEnabled('cctv'), false);
  assert.equal(fm.manager.isEnabled('local-datacenters'), true);
  await climbTo(3_000_000); // Continental
  assert.equal(fm.manager.isEnabled('local-datacenters'), true);
  await climbTo(7_500_000); // Globe
  assert.equal(fm.manager.isEnabled('local-datacenters'), false);
  assert.deepEqual(transitions, [], 'a climb that only retires says nothing');
  ctrl.destroy();
});

test('Data Centers are told they are automatic, stay off over open ocean and stay on in replay', async () => {
  const { timers, advance } = fakeTimers();
  const fm = fakeManager({ enabled: ['flights', 'ais-live-vessels'] });
  const told = [];
  fm.manager.layers.set('local-datacenters', {
    module: { setAutoManaged: (flag) => told.push(flag) },
  });
  const fc = fakeCamera({ lat: 35, lon: -40, height: 70_000 });
  const clock = fakeClock();
  const transitions = [];
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    clock: clock.clock,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'ais-live-vessels'],
  });
  ctrl.subscribe((e) => {
    if (e.type === 'transition') transitions.push(e.transition);
  });
  await advance(SETTLE_MS);

  // Mid-Atlantic at Metro and City: never asked for.
  fc.moveTo({ height: 22_000 });
  await advance(SETTLE_MS);
  assert.equal(enablesOf(fm, 'local-datacenters'), 0);
  assert.deepEqual(told, []);

  // Over Boston at Metro: on, and told so.
  fc.moveTo({ ...BOSTON, height: 70_000 });
  await advance(SETTLE_MS);
  assert.equal(fm.manager.isEnabled('local-datacenters'), true);
  assert.equal(told.at(-1), true);

  // Replay: flights go, Data Centers stay and are not named.
  transitions.length = 0;
  clock.setReplay(3_600_000);
  await advance(TIME_SETTLE_MS + RETIRE_DISSOLVE_MS + 50);
  assert.equal(fm.manager.isEnabled('flights'), false);
  assert.equal(fm.manager.isEnabled('local-datacenters'), true);
  assert.equal(
    transitions.some((t) => t.retired.includes('local-datacenters')),
    false,
  );

  // Pinned by the person: no longer automatic.
  await ctrl.pin('local-datacenters');
  assert.equal(told.at(-1), false);
  ctrl.destroy();
});

test('Cameras whose catalog loads after the probe ran out its time come on without a camera move', async () => {
  const { timers, advance } = fakeTimers();
  const fc = fakeCamera({ ...BOSTON, height: 300_000 });
  const manager = new LayerLifecycle({});
  const transitions = [];
  let releaseEnable;
  const enableGate = new Promise((resolve) => {
    releaseEnable = resolve;
  });
  let catalogReady = false;
  let lastUpdate = null;
  for (const id of ['flights', 'ais-live-vessels']) {
    manager.register({
      id,
      name: id,
      init: () => true,
      enable: () => true,
      disable: () => true,
      update: () => true,
      getStats: () => ({ lastUpdate: 1 }),
    });
    await manager.setEnabled(id, true, { origin: LAYER_RESTORE_ORIGINS.local });
  }
  manager.register({
    id: 'cctv',
    name: 'CCTV',
    init: () => true,
    enable: async () => {
      await enableGate;
      catalogReady = true;
      lastUpdate = Date.now();
      return true;
    },
    disable: () => true,
    update: () => true,
    getStats: () => ({ lastUpdate }),
    hasCamerasNear: () => (catalogReady ? true : null),
  });
  const ctrl = createSmartLayersController({
    manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'ais-live-vessels'],
  });
  ctrl.subscribe((e) => {
    if (e.type === 'transition') transitions.push(e.transition);
  });
  await advance(SETTLE_MS);

  // City: the probe starts, and the catalog takes longer than the probe waits.
  fc.moveTo({ height: 22_000 });
  await advance(SETTLE_MS + PROBE_TIMEOUT_MS);
  assert.equal(ctrl.isAuto('cctv'), false);
  assert.equal(
    transitions.some((t) => t.enabled.includes('cctv')),
    false,
  );

  // The catalog arrives, the camera at rest: Cameras come on and are named.
  releaseEnable();
  await advance(10);
  await advance(SETTLE_MS + 10);
  assert.equal(manager.isEnabled('cctv'), true);
  assert.equal(ctrl.isAuto('cctv'), true);
  assert.ok(transitions.at(-1).enabled.includes('cctv'));
  ctrl.destroy();
});

test('Cameras are told they are automatic before a probe switches them on, and told otherwise when the person takes them', async () => {
  const { timers, advance } = fakeTimers();
  const fm = fakeManager({
    enabled: ['flights', 'ais-live-vessels'],
    camerasNear: null,
    cctvLoadImmediate: false,
  });
  const told = [];
  const cctvModule = fm.manager.layers.get('cctv').module;
  cctvModule.setAutoManaged = (flag) => told.push(flag);
  const toldAtEnable = [];
  const setEnabled = fm.manager.setEnabled.bind(fm.manager);
  fm.manager.setEnabled = async (id, next, options) => {
    if (id === 'cctv' && next) toldAtEnable.push(told.at(-1) ?? null);
    return setEnabled(id, next, options);
  };
  const fc = fakeCamera({ ...BOSTON, height: 300_000 });
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: ['flights', 'ais-live-vessels'],
  });
  await advance(SETTLE_MS);
  assert.deepEqual(told, []);

  // City, catalog not loaded: the probe's enable finds the layer already told.
  fc.moveTo({ height: 22_000 });
  await advance(SETTLE_MS);
  assert.deepEqual(toldAtEnable, [true]);
  // Other layers changing while the probe waits do not take that back.
  fm.emitChange({ type: 'data-updated', layerId: 'flights' });
  await advance(10);
  assert.equal(told.at(-1), true);

  fm.setCamerasNear(true);
  fm.emitChange({ type: 'data-updated', layerId: 'cctv' });
  await advance(10);
  assert.equal(ctrl.isAuto('cctv'), true);
  assert.equal(told.at(-1), true);

  // The person pins Cameras: theirs now.
  await ctrl.pin('cctv');
  assert.equal(told.at(-1), false);
  ctrl.destroy();
});

test('single light/warm Smart Layer enable fires immediately at 0 ms with zero stagger delay', async () => {
  const { timers, advance, pendingCount } = fakeTimers();
  const fm = fakeManager({
    enabled: [
      'flights',
      'military',
      'ais-live-vessels',
      'satellites',
      'weather-cyclones',
      'local-firms',
    ],
  });
  const fc = fakeCamera({ ...BOSTON, height: 23_000_000 });
  const enableTimes = [];
  const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
  fm.manager.setEnabled = (id, next, opts) => {
    if (next) enableTimes.push({ id, at: timers.now() });
    return origSetEnabled(id, next, opts);
  };
  const transitions = [];
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: [
      'flights',
      'military',
      'ais-live-vessels',
      'satellites',
      'weather-cyclones',
      'local-firms',
    ],
    host: {
      available: (id) =>
        id === 'fire-perimeters' || id === 'weather-lightning'
          ? false
          : undefined,
    },
  });
  ctrl.subscribe((e) => {
    if (e.type === 'transition') transitions.push(e.transition);
  });
  await advance(SETTLE_MS);

  const moveAt = timers.now();
  fc.moveTo({ height: 3_500_000 });
  await advance(SETTLE_MS - 1);
  assert.deepEqual(enableTimes, []);
  await advance(1);
  assert.deepEqual(enableTimes, [
    { id: 'earthquakes', at: moveAt + SETTLE_MS },
  ]);
  assert.equal(transitions.length, 1);
  assert.deepEqual(transitions[0].enabled, ['earthquakes']);
  assert.equal(pendingCount(), 0);
  ctrl.destroy();
});

test('multiple concurrent light/warm enables stagger across 0 ms, +90 ms, +180 ms waves and emit one transition', async () => {
  assert.equal(ENABLE_WAVE_STAGGER_MS, 90);
  const { timers, advance, pendingCount } = fakeTimers();
  const fm = fakeManager({
    enabled: [
      'flights',
      'military',
      'ais-live-vessels',
      'satellites',
      'weather-cyclones',
      'local-firms',
    ],
  });
  const fc = fakeCamera({ ...BOSTON, height: 23_000_000 });
  const enableTimes = [];
  const origSetEnabled = fm.manager.setEnabled.bind(fm.manager);
  fm.manager.setEnabled = (id, next, opts) => {
    if (next) enableTimes.push({ id, at: timers.now() });
    return origSetEnabled(id, next, opts);
  };
  const transitions = [];
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    storage: memoryStorage(),
    startLayerIds: [
      'flights',
      'military',
      'ais-live-vessels',
      'satellites',
      'weather-cyclones',
      'local-firms',
    ],
  });
  ctrl.subscribe((e) => {
    if (e.type === 'transition') transitions.push(e.transition);
  });
  await advance(SETTLE_MS);

  const moveAt = timers.now();
  fc.moveTo({ height: 3_500_000 });
  await advance(SETTLE_MS);
  const settleAt = moveAt + SETTLE_MS;

  // Wave 0 fires immediately at settle; wave 1 & 2 have not started yet.
  assert.deepEqual(enableTimes, [{ id: 'earthquakes', at: settleAt }]);
  assert.equal(transitions.length, 0);

  // Just before +90 ms: still only wave 0.
  await advance(ENABLE_WAVE_STAGGER_MS - 1);
  assert.equal(enableTimes.length, 1);

  // At +90 ms: wave 1 fires.
  await advance(1);
  assert.deepEqual(enableTimes, [
    { id: 'earthquakes', at: settleAt },
    { id: 'fire-perimeters', at: settleAt + ENABLE_WAVE_STAGGER_MS },
  ]);
  assert.equal(transitions.length, 0);

  // Just before +180 ms: still only wave 0 & 1.
  await advance(ENABLE_WAVE_STAGGER_MS - 1);
  assert.equal(enableTimes.length, 2);

  // At +180 ms: wave 2 fires and the coalesced notice announces all three once.
  await advance(1);
  assert.deepEqual(enableTimes, [
    { id: 'earthquakes', at: settleAt },
    { id: 'fire-perimeters', at: settleAt + ENABLE_WAVE_STAGGER_MS },
    { id: 'weather-lightning', at: settleAt + ENABLE_WAVE_STAGGER_MS * 2 },
  ]);
  assert.equal(transitions.length, 1);
  assert.deepEqual(transitions[0].enabled, [
    'earthquakes',
    'fire-perimeters',
    'weather-lightning',
  ]);
  assert.equal(pendingCount(), 0);
  ctrl.destroy();
});

test('cancelling, disabling, clearing, or superseding mid-wave clears pending wave timers without enabling stale layers or leaking timers', async () => {
  const startLayers = [
    'flights',
    'military',
    'ais-live-vessels',
    'satellites',
    'weather-cyclones',
    'local-firms',
  ];

  // (a) setEnabled(false) mid-wave cancels waves 1 and 2 and leaks zero timers.
  {
    const { timers, advance, pendingCount } = fakeTimers();
    const fm = fakeManager({ enabled: startLayers });
    const fc = fakeCamera({ ...BOSTON, height: 23_000_000 });
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: startLayers,
    });
    await advance(SETTLE_MS);

    fc.moveTo({ height: 3_500_000 });
    await advance(SETTLE_MS);
    assert.equal(fm.manager.isEnabled('earthquakes'), true);
    assert.equal(fm.manager.isEnabled('fire-perimeters'), false);
    assert.equal(fm.manager.isEnabled('weather-lightning'), false);
    assert.ok(pendingCount() > 0);

    ctrl.setEnabled(false);
    assert.equal(
      pendingCount(),
      0,
      'setEnabled(false) cancels all pending wave and flush timers synchronously',
    );
    await advance(WAVE_SETTLE_MS);
    assert.equal(fm.manager.isEnabled('fire-perimeters'), false);
    assert.equal(fm.manager.isEnabled('weather-lightning'), false);
    ctrl.destroy();
  }

  // (b) destroy() mid-wave cancels pending wave timers with zero timer leaks.
  {
    const { timers, advance, pendingCount } = fakeTimers();
    const fm = fakeManager({ enabled: startLayers });
    const fc = fakeCamera({ ...BOSTON, height: 23_000_000 });
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: startLayers,
    });
    await advance(SETTLE_MS);

    fc.moveTo({ height: 3_500_000 });
    await advance(SETTLE_MS);
    assert.ok(pendingCount() > 0);

    ctrl.destroy();
    assert.equal(
      pendingCount(),
      0,
      'destroy() cancels all pending wave timers synchronously',
    );
    await advance(WAVE_SETTLE_MS);
    assert.equal(fm.manager.isEnabled('fire-perimeters'), false);
    assert.equal(fm.manager.isEnabled('weather-lightning'), false);
  }

  // (c) Clear All mid-wave cancels pending wave timers and leaves cleared layers off.
  {
    const { timers, advance, pendingCount } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 23_000_000 });
    const manager = new LayerLifecycle({});
    for (const id of Object.keys(LAYER_POLICY)) {
      manager.register({
        id,
        name: id,
        init: () => true,
        enable: () => true,
        disable: () => true,
        update: () => true,
        getStats: () => ({ lastUpdate: 1 }),
      });
    }
    manager.finalizeRegistrations(
      LAYER_STATE_REGISTRY.filter((r) => manager.layers.has(r.id)),
    );
    const coordinator = new LayerStateCoordinator(manager, null, {
      storage: memoryStorage(),
    });
    for (const id of startLayers) {
      await manager.setEnabled(id, true, {
        origin: LAYER_RESTORE_ORIGINS.local,
      });
    }
    const ctrl = createSmartLayersController({
      manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: startLayers,
    });
    await coordinator.start({
      startLayerIds: startLayers,
      allowLocalState: false,
    });
    await advance(SETTLE_MS);

    fc.moveTo({ height: 3_500_000 });
    await advance(SETTLE_MS);
    assert.equal(manager.isEnabled('earthquakes'), true);
    assert.equal(manager.isEnabled('fire-perimeters'), false);
    assert.ok(pendingCount() > 0);

    await manager.clearSelectedLayers({ origin: 'user' });
    assert.equal(
      pendingCount(),
      0,
      'Clear All cancels all pending wave timers synchronously',
    );
    await advance(WAVE_SETTLE_MS);
    assert.equal(manager.isEnabled('earthquakes'), false);
    assert.equal(manager.isEnabled('fire-perimeters'), false);
    assert.equal(manager.isEnabled('weather-lightning'), false);
    coordinator.destroy();
    ctrl.destroy();
  }

  // (d) Superseding mid-wave via camera climb back to Globe cancels stale Continental waves.
  {
    const { timers, advance, pendingCount } = fakeTimers();
    const fm = fakeManager({ enabled: startLayers });
    const fc = fakeCamera({ ...BOSTON, height: 23_000_000 });
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: startLayers,
    });
    await advance(SETTLE_MS);

    fc.moveTo({ height: 3_500_000 });
    await advance(SETTLE_MS);
    assert.equal(fm.manager.isEnabled('earthquakes'), true);
    assert.equal(fm.manager.isEnabled('fire-perimeters'), false);
    assert.ok(pendingCount() > 0);

    // Climb back to Globe mid-wave before +90 ms.
    fc.emit('moveStart');
    assert.equal(
      pendingCount(),
      0,
      'moveStart cancels pending wave timers synchronously',
    );
    fc.setPose({ height: 23_000_000 });
    fc.emit('moveEnd');
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    assert.equal(fm.manager.isEnabled('earthquakes'), false);
    assert.equal(fm.manager.isEnabled('fire-perimeters'), false);
    assert.equal(fm.manager.isEnabled('weather-lightning'), false);
    assert.equal(pendingCount(), 0);
    ctrl.destroy();
  }
});

test('setAutoManaged passes promote: true only on explicit pin, never on row toggle OFF, Smart Layers OFF, or destroy', async () => {
  const setup = async () => {
    const { timers, advance } = fakeTimers();
    const fm = fakeManager({
      enabled: ['flights', 'ais-live-vessels'],
      camerasNear: true,
    });
    const calls = [];
    fm.manager.layers.get('cctv').module.setAutoManaged = (flag, options) => {
      calls.push({ flag, promote: options?.promote === true });
    };
    const fc = fakeCamera({ ...BOSTON, height: 22_000 });
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      storage: memoryStorage(),
      startLayerIds: ['flights', 'ais-live-vessels'],
    });
    await advance(SETTLE_MS + WAVE_SETTLE_MS);
    assert.equal(ctrl.isAuto('cctv'), true);
    assert.deepEqual(calls.at(-1), { flag: true, promote: false });
    calls.length = 0;
    return { fm, ctrl, calls };
  };

  // 1. Explicit pin promotes.
  {
    const { ctrl, calls } = await setup();
    await ctrl.pin('cctv');
    assert.deepEqual(calls, [{ flag: false, promote: true }]);
    ctrl.destroy();
  }

  // 2. Cameras row toggle OFF does NOT promote.
  {
    const { fm, ctrl, calls } = await setup();
    await fm.manager.setEnabled('cctv', false, { origin: 'user' });
    assert.deepEqual(calls, [{ flag: false, promote: false }]);
    ctrl.destroy();
  }

  // 3. Smart Layers OFF does NOT promote.
  {
    const { ctrl, calls } = await setup();
    ctrl.setEnabled(false);
    assert.deepEqual(calls, [{ flag: false, promote: false }]);
    ctrl.destroy();
  }

  // 4. destroy() does NOT promote.
  {
    const { ctrl, calls } = await setup();
    ctrl.destroy();
    assert.deepEqual(calls, [{ flag: false, promote: false }]);
  }
});

test('catalog leads a descent without enabling during motion and a late response cannot bypass a lock', async () => {
  for (const locked of [false, true]) {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ lat: 0, lon: -30, height: 8_000_000 });
    const fm = fakeManager();
    let prepared = 0,
      resolve,
      signal;
    fm.manager.layers.set('transit', {
      module: {
        prepareCoverage(options) {
          prepared++;
          signal = options.signal;
          return new Promise((r) => {
            resolve = r;
          });
        },
      },
    });
    const ctrl = createSmartLayersController({
      camera: fc.camera,
      manager: fm.manager,
      timers,
      storage: memoryStorage(),
      displayQuality: { preset: 'auto', resolved: 'balanced' },
    });
    await advance(2000);
    fc.emit('moveStart');
    fc.moveTo({ height: 1_900_000 });
    await advance(100);
    fc.moveTo({ height: 1_100_000 });
    assert.equal(prepared, 1);
    assert.equal(fm.manager.isEnabled('transit'), false);
    fc.moveTo({ height: 310_000 });
    if (locked) {
      await fm.manager.setEnabled('transit', true);
      await fm.manager.setEnabled('transit', false);
      assert.ok(signal.aborted);
    }
    resolve([{ id: 'extra', center: { lat: 0, lon: -30 }, loadRadiusKm: 100 }]);
    await advance(1000);
    assert.equal(fm.manager.isEnabled('transit'), false);
    fc.emit('moveEnd');
    await advance(349);
    assert.equal(fm.manager.isEnabled('transit'), false);
    await advance(500);
    assert.equal(fm.manager.isEnabled('transit'), !locked);
    ctrl.destroy();
  }
});

test('live quality changes update the ceiling and only moving automatic views sample frames', async () => {
  const { timers, advance } = fakeTimers();
  const fc = fakeCamera({ ...BOSTON, height: 200_000 });
  const fm = fakeManager();
  const events = new EventTarget();
  let sample;
  const ctrl = createSmartLayersController({
    camera: fc.camera,
    manager: fm.manager,
    timers,
    storage: memoryStorage(),
    displayQuality: { preset: 'auto', resolved: 'high' },
    qualityEvents: events,
    frameSignals: {
      on(name, fn) {
        assert.equal(name, 'frame');
        sample = fn;
        return () => {
          sample = null;
        };
      },
    },
  });
  await advance(2400);
  assert.ok(!sample);
  fc.emit('moveStart');
  for (let i = 0; i < 120; i++) sample({ cpuMs: 55 });
  fc.emit('moveEnd');
  assert.ok(!sample);
  await advance(1500);
  assert.equal(ctrl.getState().tier, 'low');
  assert.ok(ctrl.getState().autoActiveIds.length <= 6);
  events.dispatchEvent(
    new CustomEvent('gev:quality-change', {
      detail: { preset: 'ultra', resolved: 'ultra' },
    }),
  );
  await advance(1600);
  assert.equal(ctrl.getState().tier, 'ultra');
  assert.ok(ctrl.getState().autoActiveIds.length > 6);
  fc.emit('moveStart');
  assert.ok(!sample);
  ctrl.destroy();
});

test('intentional catalog cancellation is immediately reversible and Clear All stays empty', async () => {
  const { timers, advance } = fakeTimers();
  const fc = fakeCamera({ lat: 0, lon: -30, height: 8_000_000 });
  const fm = fakeManager();
  const requests = [];
  let subscribed = 0,
    paused = false;
  fm.manager.layers.set('transit', {
    module: {
      prepareCoverage({ signal }) {
        return new Promise((resolve) => requests.push({ signal, resolve }));
      },
    },
  });
  const ctrl = createSmartLayersController({
    camera: fc.camera,
    manager: fm.manager,
    timers,
    storage: memoryStorage(),
    paused: () => paused,
    displayQuality: { preset: 'auto', resolved: 'balanced' },
    frameSignals: {
      on() {
        subscribed++;
        return () => {
          subscribed--;
        };
      },
    },
  });
  await advance(2200);
  fc.emit('moveStart');
  assert.equal(subscribed, 1);
  paused = true;
  ctrl.syncPause();
  assert.equal(subscribed, 0);
  paused = false;
  ctrl.syncPause();
  ctrl.setEnabled(false);
  assert.equal(subscribed, 0);
  ctrl.setEnabled(true);
  fc.moveTo({ height: 320_000 });
  fc.moveTo({ height: 8_000_000 });
  assert.ok(requests[0].signal.aborted);
  fc.moveTo({ height: 320_000 });
  assert.equal(requests.length, 2);
  fm.emitChange({
    type: 'selection-cleared',
    origin: 'user',
    enabledLayerIds: [],
  });
  const n = fm.calls.length;
  assert.ok(requests[1].signal.aborted);
  fc.emit('moveEnd');
  assert.equal(subscribed, 0);
  requests[1].resolve([
    { id: 'extra', center: { lat: 0, lon: -30 }, loadRadiusKm: 100 },
  ]);
  await advance(4000);
  assert.equal(fm.calls.length, n);
  ctrl.destroy();
});

test('automatic activity waits for a stable destination and abandons predictions on reversal, lock or shutdown', async () => {
  for (const profile of ['desktop', 'constrained']) {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 8_000_000 });
    const fm = fakeManager();
    const requests = [];
    fm.manager.layers.set('transit', {
      module: {
        prepareCoverage: async () => [
          { center: BOSTON, id: 'boston', loadRadiusKm: 70 },
        ],
        prepareActivity(request) {
          requests.push(request);
          return new Promise((resolve) =>
            request.signal.addEventListener('abort', () => resolve(), {
              once: true,
            }),
          );
        },
      },
    });
    const ctrl = createSmartLayersController({
      camera: fc.camera,
      manager: fm.manager,
      timers,
      storage: memoryStorage(),
      profile: () => profile,
      displayQuality: { preset: 'low', resolved: 'low' },
    });
    await advance(2000);
    fc.emit('moveStart');
    fc.moveTo({ height: 1_440_000 });
    await advance(80);
    fc.moveTo({ height: 1_200_000 });
    await advance(100);
    assert.equal(requests.length, 0);
    await advance(20);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].heightM, 1_200_000);
    assert.ok(!fm.manager.isEnabled('transit'));
    fc.moveTo({ height: 6_000_000 });
    assert.ok(requests[0].signal.aborted);
    fc.moveTo({ height: 380_000 });
    await advance(150);
    assert.equal(requests.length, 2);
    await fm.manager.setEnabled('transit', true);
    await fm.manager.setEnabled('transit', false);
    assert.ok(requests[1].signal.aborted);
    fc.moveTo({ height: 250_000 });
    fc.emit('moveEnd');
    await advance(2100);
    assert.equal(requests.length, 2);
    assert.ok(!fm.manager.isEnabled('transit'));
    ctrl.destroy();
  }
});

test('only compact data warms before settling and a newly covered area does not pay a second full wait', async () => {
  const { timers, advance } = fakeTimers();
  const focus = { lat: 0, lon: -30 };
  const fc = fakeCamera({ ...focus, height: 8_000_000 });
  const fm = fakeManager();
  let resolve;
  fm.manager.layers.set('transit', {
    module: {
      prepareCoverage: () =>
        new Promise((r) => {
          resolve = r;
        }),
      prepareActivity() {},
    },
  });
  const ctrl = createSmartLayersController({
    camera: fc.camera,
    manager: fm.manager,
    timers,
    storage: memoryStorage(),
    profile: () => 'constrained',
    displayQuality: { preset: 'low', resolved: 'low' },
  });
  await advance(2000);
  fc.emit('moveStart');
  fc.moveTo({ height: 350_000 });
  await advance(200);
  assert.equal(fm.manager.isEnabled('transit'), false);
  fc.emit('moveEnd');
  await advance(1400);
  assert.equal(fm.manager.isEnabled('transit'), false);
  resolve([{ center: focus, id: 'extra', loadRadiusKm: 60 }]);
  await advance(360);
  assert.equal(fm.manager.isEnabled('transit'), true);
  ctrl.destroy();
});

test('a direct replay discovers retained coverage and a seek across a source limit replans within the same band', async () => {
  const { timers, advance } = fakeTimers();
  const fc = fakeCamera({ lat: 0, lon: -30, height: 340000 });
  const fm = fakeManager();
  const time = fakeClock();
  time.setReplay(300000);
  let mode = 'replay',
    catalogs = 0;
  fm.manager.layers.set('transit', {
    module: {
      activityMode: () => mode,
      prepareActivity() {
        assert.fail('never warm a live view during replay');
      },
      async prepareCoverage() {
        catalogs++;
        return [
          {
            id: 'extra',
            center: { lat: 0, lon: -30 },
            loadRadiusKm: 60,
            activityHistory: true,
          },
        ];
      },
    },
  });
  const ctrl = createSmartLayersController({
    manager: fm.manager,
    camera: fc.camera,
    timers,
    clock: time.clock,
    storage: memoryStorage(),
    displayQuality: { preset: 'low', resolved: 'low' },
    host: { timeCapable: (id) => id === 'transit' },
  });
  await advance(4000);
  assert.equal(catalogs, 1);
  assert.ok(fm.manager.isEnabled('transit'));
  mode = 'unavailable';
  time.setReplay(7_200_000);
  await advance(2400);
  assert.ok(!fm.manager.isEnabled('transit'));
  mode = 'replay';
  time.setReplay(120000);
  await advance(2400);
  assert.ok(fm.manager.isEnabled('transit'));
  mode = 'unavailable';
  time.setReplay(30000);
  await advance(2400);
  assert.ok(!fm.manager.isEnabled('transit'));
  ctrl.destroy();
});

test('City road flow asks the actual module before starting and respects the mobile volume ceiling', async () => {
  for (const supported of [false, true]) {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 28_000 });
    const fm = fakeManager();
    const ownership = [],
      caps = [];
    fm.manager.layers.set('traffic', {
      module: {
        canShowCityFlow: () => supported,
        setAutoManaged: (flag) => ownership.push(flag),
        setVolumeCap: (cap) => caps.push(cap),
      },
    });
    const ctrl = createSmartLayersController({
      camera: fc.camera,
      manager: fm.manager,
      timers,
      storage: memoryStorage(),
      displayQuality: { preset: 'low', resolved: 'low' },
      profile: () => 'constrained',
    });
    await advance(3400);
    assert.equal(fm.manager.isEnabled('traffic'), supported);
    if (supported) {
      assert.equal(ownership.at(-1), true);
      assert.equal(caps.at(-1).tileCacheMaxEntries, 24);
      assert.equal(caps.at(-1).tileCacheMaxBytes, 6 * 1024 * 1024);
    }
    fc.moveTo({ height: 3_000 });
    await advance(3200);
    assert.ok(fm.manager.isEnabled('traffic'));
    fc.moveTo({ height: 68_000 });
    await advance(3200);
    assert.equal(fm.manager.isEnabled('traffic'), false);
    assert.equal(ownership.at(-1), false);
    assert.equal(caps.at(-1), null);
    ctrl.destroy();
  }
});

test('automatic stations follow real module capabilities, quality, pinning and exact timeline changes', async () => {
  for (const [profile, tier, reduced] of [
    ['constrained', 'high', true],
    ['desktop', 'low', true],
    ['desktop', 'high', false],
  ]) {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 23_000 });
    const fm = fakeManager();
    const time = fakeClock();
    const caps = new Map(),
      promotions = new Set(),
      reclaimed = new Set();
    const stationIds = ['bikeshare', 'air-quality'];
    for (const id of stationIds) {
      fm.manager.layers.set(id, {
        module: {
          canAutoManage: id === 'air-quality',
          setAutoManaged(flag, options) {
            if (!flag && options?.promote) promotions.add(id);
          },
          setVolumeCap(cap) {
            caps.set(id, cap);
          },
          releaseMemory() {
            reclaimed.add(id);
            return true;
          },
        },
      });
    }
    const ctrl = createSmartLayersController({
      camera: fc.camera,
      manager: fm.manager,
      clock: time.clock,
      timers,
      storage: memoryStorage(),
      displayQuality: { preset: tier, resolved: tier },
      profile: () => profile,
      host: {
        eligible: (id) => stationIds.includes(id),
        exactReplay: true,
        timeCapable: (id) => id === 'air-quality',
      },
    });
    await advance(4000);
    assert.ok(fm.manager.isEnabled('bikeshare'));
    assert.ok(fm.manager.isEnabled('air-quality'));
    assert.deepEqual(
      caps.get('bikeshare'),
      reduced ? { maxStations: 96 } : null,
    );
    assert.deepEqual(
      caps.get('air-quality'),
      reduced ? { maxStations: 48 } : null,
    );
    time.setReplay(15_000);
    await advance(3500);
    assert.equal(ctrl.getState().timeMode, 'replay');
    assert.ok(!fm.manager.isEnabled('bikeshare'));
    assert.ok(fm.manager.isEnabled('air-quality'));
    assert.equal(caps.get('bikeshare'), null);
    if (profile === 'constrained') assert.ok(reclaimed.has('bikeshare'));
    time.setLive();
    await advance(3500);
    assert.ok(fm.manager.isEnabled('bikeshare'));
    assert.ok(await ctrl.pin('bikeshare'));
    assert.ok(promotions.has('bikeshare'));
    assert.equal(caps.get('bikeshare'), null);
    fm.manager.layers.get('air-quality').module.canAutoManage = false;
    fc.moveTo({ height: 75_000 });
    await advance(3500);
    assert.equal(fm.manager.isEnabled('air-quality'), false);
    assert.ok(fm.manager.isEnabled('bikeshare'));
    assert.equal(caps.get('air-quality'), null);
    ctrl.destroy();
  }
});

for (const [extra, expected] of [
  [[], 300],
  [['flights'], null],
]) {
  test(
    'a hydrated automatic summary reserves ' +
      (expected ?? 'no') +
      ' vehicles before reaching detail',
    async () => {
      const { timers, advance } = fakeTimers();
      const fc = fakeCamera({ ...BOSTON, height: 310_000 });
      const fm = fakeManager({ enabled: ['transit'] });
      let cap;
      const hydratedIds = [
        'transit',
        'gnss-integrity',
        'rocket-launches',
        'local-datacenters',
        'military-installations',
        'local-dams',
        ...extra,
      ];
      fm.manager.layers.set('transit', {
        module: {
          prepareActivity() {},
          activityMode: () => 'live',
          activityCoverage: () => ({
            overview: true,
            placementBytesPerVehicle: 2205,
          }),
          setAutoManaged() {},
          setVolumeCap(next) {
            cap = next;
          },
        },
      });
      const ctrl = createSmartLayersController({
        timers,
        camera: fc.camera,
        manager: fm.manager,
        storage: memoryStorage(),
        profile: () => 'desktop',
        displayQuality: { preset: 'high', resolved: 'high' },
        host: {
          session: { hydratedIds, autoActiveIds: ['transit'] },
          eligible: (id) => id === 'transit',
        },
      });
      try {
        await advance(2000);
        assert.equal(cap?.maxVehicles ?? null, expected);
        assert.equal(cap?.summaryOnly === true, expected === null);
        fc.emit('moveStart');
        fc.moveTo({ height: 4000 });
        await advance(500);
        assert.equal(cap?.maxVehicles ?? null, expected);
        fc.emit('moveEnd');
        await advance(2200);
        assert.equal(fm.manager.isEnabled('transit'), true);
        assert.equal(cap?.maxVehicles ?? null, expected);
        assert.equal(cap?.summaryOnly === true, expected === null);
        assert.deepEqual(fm.calls, []);
      } finally {
        ctrl.destroy();
      }
    },
  );
}

test('quality changes update active local limits even when ownership is unchanged', async () => {
  const { timers, advance } = fakeTimers();
  const fc = fakeCamera({ ...BOSTON, height: 24_000 });
  const fm = fakeManager();
  const events = new EventTarget();
  const caps = new Map(),
    tiers = new Map();
  const ids = ['bikeshare', 'air-quality', 'transit'];
  for (const id of ids)
    fm.manager.layers.set(id, {
      module: {
        canAutoManage: true,
        setAutoManaged() {},
        setActivityTier(value) {
          tiers.set(id, value);
        },
        setVolumeCap(value) {
          caps.set(id, value);
        },
      },
    });
  let sample;
  const ctrl = createSmartLayersController({
    camera: fc.camera,
    manager: fm.manager,
    timers,
    storage: memoryStorage(),
    displayQuality: { preset: 'auto', resolved: 'high' },
    qualityEvents: events,
    frameSignals: {
      on(_name, fn) {
        sample = fn;
        return () => {
          sample = null;
        };
      },
    },
    profile: () => 'desktop',
    host: { eligible: (id) => ids.includes(id) },
  });
  await advance(3200);
  assert.deepEqual(
    ids.map((id) => caps.get(id)),
    [null, null, null],
  );
  const count = fm.calls.length;
  fc.emit('moveStart');
  for (let i = 0; i < 120; i++) sample({ cpuMs: 65 });
  fc.emit('moveEnd');
  await advance(2500);
  assert.deepEqual(
    ids.map((id) => tiers.get(id)),
    ['low', 'low', 'low'],
  );
  assert.deepEqual(
    ids.map((id) => caps.get(id)),
    [{ maxStations: 96 }, { maxStations: 48 }, { maxVehicles: 2500 }],
  );
  events.dispatchEvent(
    new CustomEvent('gev:quality-change', {
      detail: { preset: 'high', resolved: 'high' },
    }),
  );
  await advance(2500);
  assert.deepEqual(
    ids.map((id) => tiers.get(id)),
    ['high', 'high', 'high'],
  );
  assert.deepEqual(
    ids.map((id) => caps.get(id)),
    [null, null, null],
  );
  assert.equal(fm.calls.length, count);
  ctrl.destroy();
});

function strictLocalView({
  selected = null,
  profile = 'desktop',
  beforeStart,
} = {}) {
  const { timers, advance } = fakeTimers();
  const camera = fakeCamera({ ...BOSTON, height: 24_000 });
  const fm = fakeManager();
  const time = fakeClock();
  const local = ['traffic', 'bikeshare', 'air-quality'];
  for (const id of local)
    fm.manager.layers.set(id, {
      module: {
        setAutoManaged() {},
        canAutoManage: id === 'air-quality',
        canShowCityFlow: () => id === 'traffic',
      },
    });
  beforeStart?.(fm);
  const ctrl = createSmartLayersController({
    camera: camera.camera,
    manager: fm.manager,
    clock: time.clock,
    timers,
    storage: memoryStorage(),
    displayQuality: { preset: 'high', resolved: 'high' },
    profile: () => profile,
    selectionLayerId: () => selected,
    host: {
      exactReplay: true,
      eligible: (id) => local.includes(id),
      timeCapable: (id) => id === 'air-quality',
    },
  });
  return { advance, camera, fm, ctrl, time };
}

test('leaving live retires live-only local layers before a moving camera stops, and never retires a recorded source', async () => {
  for (const profile of ['constrained', 'desktop']) {
    const { advance, camera, fm, ctrl, time } = strictLocalView({ profile });
    await advance(3000);
    for (const id of ['traffic', 'bikeshare', 'air-quality'])
      assert.ok(fm.manager.isEnabled(id), id);
    camera.emit('moveStart');
    time.setReplay(15_000);
    for (const id of ['traffic', 'bikeshare'])
      assert.equal(fm.manager.isEnabled(id), false, id);
    assert.ok(fm.manager.isEnabled('air-quality'));
    await advance(3500);
    camera.emit('moveEnd');
    await advance(1600);
    assert.equal(ctrl.getState().timeMode, 'replay');
    for (const id of ['traffic', 'bikeshare']) {
      assert.equal(fm.manager.isEnabled(id), false, id);
      assert.equal(fm.calls.filter((c) => c.id === id && !c.enabled).length, 1);
    }
    time.setLive();
    await advance(2200);
    assert.ok(fm.manager.isEnabled('bikeshare'));
    assert.ok(fm.manager.isEnabled('traffic'));
    ctrl.destroy();
  }
});

test('a quick return to live restores automatic arrivals and a short seek still respects pins and selection', async () => {
  const { advance, camera, fm, ctrl, time } = strictLocalView();
  await advance(3000);
  time.setReplay(5000);
  camera.moveTo({ height: 23000 });
  await advance(870);
  assert.ok(
    !fm.manager.isEnabled('bikeshare'),
    'settling inside the debounce cannot restart live work',
  );
  time.setLive();
  await advance(1200);
  assert.ok(fm.manager.isEnabled('bikeshare'));
  assert.ok(fm.manager.isEnabled('traffic'));
  ctrl.destroy();
  const pinned = strictLocalView({ selected: 'bikeshare' });
  await pinned.advance(3000);
  assert.ok(await pinned.ctrl.pin('traffic'));
  pinned.time.setReplay(5000);
  await pinned.advance(2400);
  assert.ok(pinned.fm.manager.isEnabled('traffic'));
  assert.ok(pinned.fm.manager.isEnabled('bikeshare'));
  pinned.ctrl.destroy();
});

test('a replay seek cancels pending desktop arrivals even if a live-only source ignores cancellation', async () => {
  let release, signal;
  const { advance, fm, ctrl, time } = strictLocalView({
    beforeStart({ manager }) {
      const enable = manager.setEnabled;
      manager.setEnabled = (id, next, options) => {
        if (id !== 'traffic' || !next) return enable(id, next, options);
        signal = options.signal;
        return new Promise((resolve) => {
          release = () => resolve(enable(id, next, options));
        });
      };
    },
  });
  await advance(3000);
  assert.ok(signal && !signal.aborted);
  time.setReplay(30_000);
  assert.ok(signal.aborted);
  release();
  await advance(20);
  assert.ok(!fm.manager.isEnabled('traffic'));
  assert.ok(!ctrl.getState().autoActiveIds.includes('traffic'));
  ctrl.destroy();
});

test('an approach cannot publish after a pan, reversal, replay seek, manual lock or teardown', async () => {
  for (const reason of [
    'pan',
    'reverse',
    'replay',
    'lock',
    'disable',
    'destroy',
    'clear',
    'denied',
    'flying-across',
  ]) {
    const { timers, advance } = fakeTimers();
    const fc = fakeCamera({ ...BOSTON, height: 8_000_000 });
    const fm = fakeManager();
    fm.manager.viewer = {};
    const time = fakeClock();
    let reads = 0,
      shown = 0,
      token,
      answer;
    fm.manager.layers.set('transit', {
      module: {
        prepareActivity({ signal }) {
          reads++;
          token = signal;
          return new Promise((r) => {
            answer = r;
          });
        },
        presentActivity() {
          shown++;
          return true;
        },
      },
    });
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      clock: time.clock,
      storage: memoryStorage(),
      displayQuality: { preset: 'high', resolved: 'high' },
      host: {
        exactReplay: true,
        eligible: (id) => id === 'transit' && reason !== 'denied',
      },
    });
    await advance(2000);
    fc.camera.flying = true;
    fc.emit('moveStart');
    for (let i = 0; i < 16; i++) {
      fc.moveTo({
        height: 1_300_000 - 20_000 * i,
        ...(reason === 'flying-across' ? { lon: BOSTON.lon + i * 0.18 } : {}),
      });
      await advance(17);
    }
    if (reason === 'denied' || reason === 'flying-across') {
      assert.equal(reads, 0, reason);
      ctrl.destroy();
      continue;
    }
    assert.equal(reads, 1, reason);
    if (reason === 'pan') {
      await advance(130);
      fc.moveTo({ lon: BOSTON.lon + 8 });
    }
    if (reason === 'reverse') fc.moveTo({ height: 2_000_000 });
    if (reason === 'replay') time.setReplay(5000);
    if (reason === 'lock') await fm.manager.setEnabled('transit', false);
    if (reason === 'disable') ctrl.setEnabled(false);
    if (reason === 'destroy') ctrl.destroy();
    if (reason === 'clear')
      fm.emitChange({
        type: 'selection-cleared',
        origin: 'user',
        enabledLayerIds: [],
      });
    assert.equal(token.aborted, true, reason);
    answer({ cells: [[42, -71, 'bus', 6]] });
    await advance(80);
    assert.equal(shown, 0, reason);
    assert.ok(!fm.manager.isEnabled('transit'));
    ctrl.destroy();
  }
});

test('replay during the first motion releases only automatic live defaults before any settle', async () => {
  for (const ownership of ['automatic', 'pin', 'share']) {
    const { timers, advance } = fakeTimers();
    const fm = fakeManager({ enabled: ['flights'] });
    const time = fakeClock();
    const fc = fakeCamera();
    const ctrl = createSmartLayersController({
      manager: fm.manager,
      camera: fc.camera,
      timers,
      clock: time.clock,
      storage: memoryStorage(),
      startLayerIds: ['flights'],
      hasShareState: () => ownership === 'share',
      host: { exactReplay: true, timeCapable: () => false },
    });
    await advance(200);
    assert.equal(
      ctrl.getState().phase,
      ownership === 'share' ? 'dormant' : 'starting',
    );
    if (ownership === 'pin') assert.ok(await ctrl.pin('flights'));
    fc.emit('moveStart');
    time.setReplay(5_000);
    assert.equal(
      fm.manager.isEnabled('flights'),
      ownership !== 'automatic',
      ownership,
    );
    await advance(4000);
    assert.equal(
      fm.manager.isEnabled('flights'),
      ownership !== 'automatic',
      ownership,
    );
    fc.emit('moveEnd');
    await advance(2000);
    assert.equal(
      fm.manager.isEnabled('flights'),
      ownership !== 'automatic',
      ownership,
    );
    ctrl.destroy();
  }
});

test('a camera settle during exact replay cannot fill a freed live slot with new static infrastructure', async () => {
  for (const visible of [false, true]) {
    const { timers, advance } = fakeTimers();
    const fm = fakeManager();
    const fc = fakeCamera({ ...BOSTON, height: 33_500 });
    const time = fakeClock();
    const id = 'local-datacenters';
    let available = visible;
    const ctrl = createSmartLayersController({
      camera: fc.camera,
      manager: fm.manager,
      clock: time.clock,
      timers,
      displayQuality: { preset: 'high', resolved: 'high' },
      storage: memoryStorage(),
      host: {
        exactReplay: true,
        eligible: (key) => key === id && available,
        timeCapable: (key) => key === id,
      },
    });
    await advance(2500);
    assert.equal(fm.manager.isEnabled(id), visible);
    available = true;
    time.setReplay(30 * 60_000);
    fc.moveTo({ height: 32_500 });
    await advance(900);
    assert.equal(fm.manager.isEnabled(id), visible);
    assert.equal(ctrl.getState().timeMode, 'replay');
    await advance(2400);
    assert.equal(fm.manager.isEnabled(id), visible);
    ctrl.destroy();
  }
});
test('returning to a quiet live city restores automatic roads without a second arrival notice', async () => {
  const { ctrl, fm, time, advance } = strictLocalView();
  const transitions = [];
  ctrl.subscribe((e) => {
    if (e.type === 'transition') transitions.push(e.transition);
  });
  await advance(3200);
  assert.ok(fm.manager.isEnabled('traffic'));
  time.setReplay(1_800_000);
  assert.equal(ctrl.getState().timeMode, 'replay');
  assert.ok(!fm.manager.isEnabled('traffic'));
  await advance(4000);
  time.setLive();
  assert.equal(ctrl.getState().timeMode, 'live');
  await advance(300);
  assert.ok(fm.manager.isEnabled('traffic'));
  await advance(2600);
  assert.deepEqual(transitions, []);
  ctrl.destroy();
});
