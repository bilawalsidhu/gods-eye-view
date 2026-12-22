import assert from 'node:assert/strict';
import test from 'node:test';

import { destinationPoint } from '../../geoDistance.js';
import { layerFeedState } from '../../data/feedState.js';
import * as input from '../../data/inputOwnership.js';
import { toLonLatH } from '../../geo/ellipsoid.js';
import { setLocale } from '../../i18n/index.js';
import { inputFor, pickGroundPosition } from '../../input/dispatcher.js';
import { bindRenderer } from '../../render/rendererOf.js';
import { createStubRenderer } from '../../render/stub/index.js';
import {
  createHorizonModel,
  createReceptionHorizonLayer,
  receptionHorizonInfo,
} from './index.js';
import { horizonHeightM, horizonItems } from './rendering.js';

const ANTENNA = Object.freeze({ lat: 30.2672, lon: -97.7431 });

function fixAt(bearingDeg, rangeKm, altitudeFt = 30_000, icao = 'abc123') {
  const point = destinationPoint(
    ANTENNA.lat,
    ANTENNA.lon,
    bearingDeg,
    rangeKm * 1000,
  );
  return {
    icao,
    lat: point.lat,
    lon: point.lon,
    altitudeFt,
    onGround: false,
    at: 1_000,
  };
}

function fakeLocalAdsb(receiverState = {}) {
  const fixListeners = new Set();
  const receiverListeners = new Set();
  let state = { receiverLocation: null, ...receiverState };
  return {
    emit(fix) {
      for (const listener of fixListeners) listener(fix);
    },
    get fixListeners() {
      return fixListeners.size;
    },
    subscribeHeardFixes(listener) {
      fixListeners.add(listener);
      return () => fixListeners.delete(listener);
    },
    receiver: {
      getState: () => state,
      subscribe(listener) {
        receiverListeners.add(listener);
        listener(state);
        return () => receiverListeners.delete(listener);
      },
      set(patch) {
        state = { ...state, ...patch };
        for (const listener of receiverListeners) listener(state);
      },
    },
  };
}

function fakePositions(receivers = []) {
  let state = { configured: true, receivers };
  const listeners = new Set();
  const calls = [];
  return {
    calls,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(patch) {
      state = { ...state, ...patch };
      for (const listener of listeners) listener(state);
    },
    start: () => calls.push('start'),
    stop: () => calls.push('stop'),
    destroy: () => calls.push('destroy'),
  };
}

/** Where the tests click: over the globe, near the middle of the canvas. */
const CLICK = Object.freeze({ x: 400, y: 300 });

/**
 * The layer over the stub renderer, with the application's own pointer
 * ownership: clicks and draw sets go through the ports they use in the app.
 */
function harness(t, { receivers = [], receiverState = {} } = {}) {
  const localAdsb = fakeLocalAdsb(receiverState);
  const positions = fakePositions(receivers);
  const stub = createStubRenderer({ viewport: { width: 800, height: 600 } });
  const viewer = {};
  const unbind = bindRenderer(viewer, stub);
  stub.camera.setView({
    destination: { lon: -98.5, lat: 29.4, height: 400_000 },
  });
  const keyListeners = new Set();
  let painted = 0;
  const layer = createReceptionHorizonLayer({
    localAdsb,
    positions,
    services: { render: { governorRequestRender() {} }, input },
    document: {
      addEventListener: (_type, listener) => keyListeners.add(listener),
      removeEventListener: (_type, listener) => keyListeners.delete(listener),
    },
  });
  layer.init(viewer, { panel: { invalidate: () => (painted += 1) } });
  t.after(() => {
    layer.destroy();
    input.resetPointerOwnership();
    inputFor(viewer).destroy();
    unbind();
  });
  const record = (kind) =>
    stub.testing.setRecord(
      stub.testing.sets().find((id) => id.endsWith(`:${kind}`)),
    );
  return {
    layer,
    localAdsb,
    positions,
    viewer,
    stub,
    walls: () => record('walls'),
    lines: () => record('lines'),
    painted: () => painted,
    keyListeners,
    ground: () => toLonLatH(pickGroundPosition(viewer, CLICK)),
    click: () => stub.testing.pointer('click', CLICK.x, CLICK.y),
    pressKey: (key) => {
      for (const listener of keyListeners) listener({ key });
    },
  };
}

const FEED = {
  band: '1090',
  label: '1090 MHz',
  status: 'located',
  position: ANTENNA,
};

test('the layer requires Local ADS-B and identifies itself', (t) => {
  assert.throws(
    () => createReceptionHorizonLayer({ localAdsb: {}, services: {} }),
    /requires the Local ADS-B layer/,
  );
  const { layer } = harness(t);
  assert.equal(layer.id, 'reception-horizon');
  assert.equal(layer.name, 'Reception Horizon');
});

test('positions heard before the layer is on are drawn once it is', async (t) => {
  const { layer, localAdsb, positions, walls, lines } = harness(t, {
    receivers: [FEED],
  });
  for (const bearing of [0, 5, 10, 15])
    localAdsb.emit(fixAt(bearing, 200 + bearing));
  assert.equal(
    walls().items.size,
    0,
    'nothing is drawn while the layer is off',
  );
  assert.equal(walls().show, false);
  await layer.enable();
  assert.deepEqual(positions.calls, ['start']);
  assert.equal(walls().show, true);
  assert.equal(lines().show, true);
  assert.deepEqual([...walls().items.keys()], ['25k-35k:0']);
  assert.deepEqual(
    [...lines().items.keys()],
    ['rim:25k-35k:0', 'mast', 'farthest'],
  );
  const { antenna, horizon } = layer.getHorizon();
  assert.equal(horizon.counted, 4);
  assert.deepEqual(
    { lat: antenna.lat, lon: antenna.lon },
    { lat: ANTENNA.lat, lon: ANTENNA.lon },
  );
  const stats = layer.getStats();
  assert.equal(stats.countLabel, '215\u00a0km');
  assert.equal(stats.count, 4);
  assert.equal(stats.source, 'Your receiver · this session');
  assert.equal(layerFeedState(stats), 'nominal');
  const controls = layer.getRowControls();
  assert.deepEqual(
    controls.legend.map(({ label }) => label),
    ['<5k\u00a0ft', '5–15k', '15–25k', '25–35k 215\u00a0km', '35k+\u00a0ft'],
  );
  assert.deepEqual(
    controls.legend.map(({ blurb }) => blurb.split(':')[0]),
    [
      'Below 5,000\u00a0ft',
      '5,000–15,000\u00a0ft',
      '15,000–25,000\u00a0ft',
      '25,000–35,000\u00a0ft',
      '35,000\u00a0ft and above',
    ],
  );
  assert.match(
    controls.info,
    /4 positions from 1 aircraft · farthest 215\u00a0km \(116\u00a0NM\) at 15°, FL300/,
  );
});

test('the shell never takes part in picks, so a click reaches the aircraft inside it', (t) => {
  const { walls, lines } = harness(t, { receivers: [FEED] });
  assert.equal(walls().spec.pickable, false);
  assert.equal(lines().spec.pickable, false);
});

test('without an antenna the row guides the operator and keeps positions', async (t) => {
  const { layer, localAdsb, walls, lines } = harness(t);
  await layer.enable();
  localAdsb.emit(fixAt(90, 120));
  const stats = layer.getStats();
  assert.equal(stats.status, 'idle');
  assert.equal(stats.statusMessage, 'Needs your antenna position');
  assert.equal(layerFeedState(stats), 'nominal', 'guidance, not a fault');
  assert.match(
    layer.getRowControls().info,
    /LOCATE in the Radio card.*receiver\.json.*SET ANTENNA\. 1 position waiting\./,
  );
  assert.equal(walls().items.size + lines().items.size, 0);
});

test('the browser LOCATE position is used until a decoder reports one', async (t) => {
  const browser = { latitude: 30.1, longitude: -97.6 };
  const { layer, positions, localAdsb } = harness(t, {
    receiverState: { receiverLocation: browser },
  });
  await layer.enable();
  assert.equal(layer.getHorizon().antenna.source, 'browser');
  positions.set({ receivers: [FEED] });
  assert.equal(layer.getHorizon().antenna.source, 'feed');
  positions.set({ receivers: [] });
  localAdsb.receiver.set({ receiverLocation: null });
  assert.equal(layer.getHorizon().antenna, null);
});

test('SET ANTENNA takes the pointer, places the antenna on click and gives it back', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { layer, viewer, click, ground } = harness(t, { receivers: [FEED] });
  const ambient = [];
  inputFor(viewer).onClick((event) => ambient.push(event));
  await layer.enable();
  const chip = () =>
    layer.getRowControls().chips.find((c) => c.id === 'antenna-set');
  assert.equal(chip().label, 'SET ANTENNA');
  chip().onClick();
  assert.equal(input.pointerOwner(), 'reception-horizon');
  assert.equal(chip().label, 'CLICK MAP');
  assert.match(layer.getRowControls().info, /Click your antenna on the globe/);
  const expected = ground();
  click();
  const { antenna } = layer.getHorizon();
  assert.equal(antenna.source, 'manual');
  assert.ok(Math.abs(antenna.lat - expected.lat) < 1e-6);
  assert.ok(Math.abs(antenna.lon - expected.lon) < 1e-6);
  assert.match(layer.getRowControls().info, /^Antenna: set on the map · /);
  assert.equal(ambient.length, 0, 'no layer also selects what is under it');
  assert.equal(input.isPointerFree(), false, 'held until the click dispatches');
  t.mock.timers.tick(0);
  assert.equal(input.isPointerFree(), true);
  assert.equal(chip().label, 'SET ANTENNA');
  click();
  assert.equal(ambient.length, 1, 'the next click is everyone’s again');
  const auto = layer
    .getRowControls()
    .chips.find((c) => c.id === 'antenna-auto');
  assert.ok(auto, 'AUTO appears once the antenna was set by hand');
  auto.onClick();
  assert.equal(layer.getHorizon().antenna.source, 'feed');
  assert.ok(!layer.getRowControls().chips.some((c) => c.id === 'antenna-auto'));
});

test('arming again before the last click has finished keeps the new claim', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { layer, click } = harness(t, { receivers: [FEED] });
  await layer.enable();
  layer.armAntennaPlacement();
  click();
  assert.equal(layer.armAntennaPlacement(), true);
  t.mock.timers.tick(0);
  assert.equal(layer.getHorizon().armed, true);
  assert.equal(input.pointerOwner(), 'reception-horizon');
});

test('a click while not armed and Escape place nothing', async (t) => {
  const { layer, click, pressKey } = harness(t, { receivers: [FEED] });
  await layer.enable();
  click();
  assert.equal(layer.getHorizon().antenna.source, 'feed');
  layer.armAntennaPlacement();
  assert.equal(layer.getHorizon().armed, true);
  pressKey('Escape');
  assert.equal(layer.getHorizon().armed, false);
  assert.equal(input.isPointerFree(), true);
  click();
  assert.equal(layer.getHorizon().antenna.source, 'feed');
});

test('the newest tool has the pointer: it takes over from another and gives way to one', async (t) => {
  const { layer, click } = harness(t, { receivers: [FEED] });
  await layer.enable();
  let drawEnded = 0;
  input.claimPointer('draw', { onLost: () => (drawEnded += 1) });
  assert.equal(layer.armAntennaPlacement(), true);
  assert.equal(drawEnded, 1, 'the other tool is told and turns itself off');

  const other = input.claimPointer('directions');
  assert.equal(layer.getHorizon().armed, false);
  assert.equal(layer.getRowControls().chips[0].label, 'SET ANTENNA');
  click();
  assert.equal(layer.getHorizon().antenna.source, 'feed');
  assert.equal(input.isLeaseCurrent(other), true, 'its claim is left alone');
});

test('disabling hides the shell, stops polling and releases the pointer; positions still count', async (t) => {
  const { layer, localAdsb, positions, walls, lines, viewer, keyListeners } =
    harness(t, { receivers: [FEED] });
  await layer.enable();
  layer.armAntennaPlacement();
  assert.equal(inputFor(viewer).subscriberCount(), 1);
  await layer.disable();
  assert.equal(walls().show, false);
  assert.equal(lines().show, false);
  assert.deepEqual(positions.calls, ['start', 'stop']);
  assert.equal(input.isPointerFree(), true);
  assert.equal(inputFor(viewer).subscriberCount(), 0);
  assert.equal(keyListeners.size, 0);
  localAdsb.emit(fixAt(45, 150));
  assert.equal(layer.getHorizon().horizon.counted, 1);
});

test('RESET forgets the session; destroy lets go of everything it made', async (t) => {
  const { layer, localAdsb, positions, stub } = harness(t, {
    receivers: [FEED],
  });
  await layer.enable();
  localAdsb.emit(fixAt(45, 150));
  const reset = () =>
    layer.getRowControls().chips.find((c) => c.id === 'reset');
  assert.equal(reset().disabled, false);
  reset().onClick();
  assert.equal(layer.getHorizon().horizon.counted, 0);
  assert.equal(reset().disabled, true);
  layer.destroy();
  assert.equal(localAdsb.fixListeners, 0);
  assert.ok(positions.calls.includes('destroy'));
  assert.deepEqual(stub.testing.sets(), []);
});

test('the panel is asked to paint when the row changes, and reading the row asks for nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { layer, localAdsb, painted } = harness(t, { receivers: [FEED] });
  await layer.enable();
  const before = painted();
  layer.getRowControls();
  layer.getStats();
  assert.equal(painted(), before);
  for (let bearing = 0; bearing < 50; bearing += 5)
    localAdsb.emit(fixAt(bearing, 150));
  assert.equal(painted(), before, 'a burst waits for one redraw');
  t.mock.timers.tick(1_000);
  assert.equal(painted(), before + 1);
  layer.armAntennaPlacement();
  assert.equal(painted(), before + 2);
});

test('a manual antenna must be a real position', async (t) => {
  const { layer } = harness(t, { receivers: [FEED] });
  await layer.enable();
  assert.equal(layer.setAntennaPosition({ lat: 0, lon: 0 }), false);
  assert.equal(layer.setAntennaPosition({ lat: 'x', lon: 1 }), false);
  assert.equal(layer.getHorizon().antenna.source, 'feed');
  assert.equal(layer.setAntennaPosition({ lat: 31, lon: -97 }), true);
  assert.equal(layer.getHorizon().antenna.source, 'manual');
});

test('the info line names what was ignored and formats altitude like the HUD', () => {
  const model = createHorizonModel();
  model.setAntenna(ANTENNA);
  model.ingest(fixAt(270, 95, 12_500, 'a'));
  model.ingest(fixAt(10, 5_000, 30_000, 'b'));
  const info = receptionHorizonInfo(model.snapshot(), {
    ...ANTENNA,
    source: 'browser',
    feedLabel: null,
  });
  assert.equal(
    info,
    'Antenna: browser location (LOCATE) · 1 position from 1 aircraft · farthest 95\u00a0km (51\u00a0NM) at 270°, 12,500\u00a0ft · 1 position beyond line of sight ignored',
  );
});

test('a wall and rim per outline run, a mast and a drop line', () => {
  const model = createHorizonModel();
  model.setAntenna(ANTENNA);
  for (let bearing = 0; bearing < 360; bearing += 2)
    model.ingest(fixAt(bearing, 150 + (bearing % 20), 30_000));
  for (const bearing of [100, 105, 110])
    model.ingest(fixAt(bearing, 60, 3_000));
  const { walls, lines } = horizonItems(model.snapshot());
  assert.deepEqual(
    walls.map(({ id }) => id),
    ['below-5k:0', '25k-35k:0'],
    'one arc below 5k, one closed ring at 25–35k',
  );
  assert.deepEqual(
    lines.map(({ id }) => id),
    ['rim:below-5k:0', 'rim:25k-35k:0', 'mast', 'farthest'],
  );
  const [arc, ring] = walls.map(({ geometry }) => geometry);
  assert.equal(arc.kind, 'wall');
  assert.deepEqual(ring.positions[0], ring.positions.at(-1), 'closed');
  assert.notDeepEqual(arc.positions[0], arc.positions.at(-1), 'open');
  const metres = (feet) => feet * 0.3048;
  assert.ok(ring.minimumHeights.every((h) => h === metres(25_000)));
  assert.ok(ring.maximumHeights.every((h) => h === metres(35_000)));
  const top = toLonLatH(ring.positions[0]);
  assert.ok(Math.abs(top.height - metres(35_000)) < 0.01, 'rim at the ceiling');
});

test('HEIGHT ×10 stretches only the drawn heights, and says so', async (t) => {
  const { layer, localAdsb, walls, lines } = harness(t, { receivers: [FEED] });
  await layer.enable();
  for (const bearing of [40, 45, 50]) localAdsb.emit(fixAt(bearing, 150));
  const chip = () =>
    layer.getRowControls().chips.find((entry) => entry.id === 'height');
  const ceiling = () =>
    [...walls().items.values()][0].geometry.maximumHeights[0];
  const farthest = () => toLonLatH(lines().items.get('farthest').positions[1]);
  assert.equal(chip().label, 'HEIGHT ×10');
  assert.equal(chip().active, false);
  chip().onClick();
  assert.equal(chip().active, true);
  assert.equal(ceiling(), horizonHeightM(35_000, 10));
  assert.equal(layer.getHorizon().verticalScale, 10);
  assert.match(layer.getRowControls().info, /heights ×10 for display$/);
  const stretched = farthest();
  chip().onClick();
  assert.equal(ceiling(), horizonHeightM(35_000));
  assert.doesNotMatch(layer.getRowControls().info, /heights ×/);
  const real = farthest();
  assert.ok(
    Math.abs(real.lat - stretched.lat) < 1e-6 &&
      Math.abs(real.lon - stretched.lon) < 1e-6,
    'positions are never scaled',
  );
});

test('drawn heights are barometric feet in metres, scaled for display only', () => {
  assert.equal(horizonHeightM(10_000), 3_048);
  assert.equal(horizonHeightM(10_000, 10), 30_480);
  assert.equal(horizonHeightM(-500), 0, 'never below the ellipsoid');
});

test('the row follows the UI language, plural forms and units included', async (t) => {
  t.after(() => setLocale('en'));
  setLocale('ru');
  const model = createHorizonModel();
  model.setAntenna(ANTENNA);
  for (const [bearing, icao] of [
    [10, 'a'],
    [15, 'b'],
    [20, 'c'],
    [25, 'd'],
    [30, 'e'],
  ])
    model.ingest(fixAt(bearing, 120, 30_000, icao));
  const info = receptionHorizonInfo(model.snapshot(), {
    ...ANTENNA,
    source: 'manual',
    feedLabel: null,
  });
  assert.match(info, /^Антенна: задана на карте · 5 позиций от 5 самолётов · /);
  assert.match(info, /самая дальняя — 120\u00a0км/);
  assert.equal(
    receptionHorizonInfo(model.snapshot(), null),
    'Нужно положение антенны: «ГЕОПОЗИЦИЯ» в карточке «Радио», местоположение в receiver.json вашего декодера или «ЗАДАТЬ АНТЕННУ».',
  );

  const { layer } = harness(t, { receivers: [FEED] });
  await layer.enable();
  const controls = layer.getRowControls();
  assert.deepEqual(
    controls.chips.map(({ label }) => label),
    ['ЗАДАТЬ АНТЕННУ', 'ВЫСОТА ×10', 'СБРОС'],
  );
  assert.equal(controls.legend[0].label, '<5k\u00a0фт');
  assert.equal(
    controls.legend[0].blurb,
    'Ниже 5\u00a0000\u00a0фт: пока ничего не принято.',
  );
  setLocale('en');
  assert.equal(layer.getRowControls().chips[0].label, 'SET ANTENNA');
});
