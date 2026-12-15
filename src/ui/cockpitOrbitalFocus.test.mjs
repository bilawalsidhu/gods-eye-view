// src/ui/cockpitOrbitalFocus.test.mjs — the orbital view's Live Signals
// rows and its ground focus: the rows list the Mapped Installations layer's
// sites around the satellite (getNearby) and the nearest satellites; a site
// row, or a click on the site's marker (the layer's pick ids), turns the
// camera onto it and holds it as the satellite moves; a click elsewhere, the
// row again, NADIR or the site leaving the reach eases the view back, never
// in one jump; a satellite row rides that satellite and stays in orbit.
// The layers are stubs with the real methods' shapes. Over happy-dom.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, defineComponent, h, nextTick } from 'vue';
import * as Cesium from 'cesium';
import {
  bindFakeCesiumCamera,
  followEntity,
} from '../testSupport/fakeCameraPort.mjs';
import { followedOf } from '../data/followed.js';
import { fakeScenePorts } from '../testSupport/fakeCesiumScene.mjs';
import {
  FAKE_EVENT_TYPES,
  FakeScreenSpaceEventHandler,
  fakeInput,
} from '../input/testDoubles.mjs';
import { CockpitViewController } from './cockpitController.js';
import { setLocale, t as translate } from '../i18n/index.js';
import { useCockpitStore } from './stores/cockpit.js';
import { useHudStore } from './stores/hud.js';
import CockpitView from './views/CockpitView.vue';
import ContextView from './views/ContextView.vue';
import IntelHudView from './views/IntelHudView.vue';
import { claimPointer, releasePointer } from '../data/inputOwnership.js';
import { setClickCardHitTest } from '../data/pickRegistry.js';
import { ORBITAL_FOCUS_EASE_TAU_MS } from '../cockpitOrbitalFocus.js';
import { ORBITAL_HOP_MS } from '../cockpitOrbitalSatellites.js';

const START_MS = 1_800_000_000_000;
const ASPECT = 16 / 9;
const FRAME_MS = 16;

/** Satellites the layer knows, by NORAD id: the ridden one and its neighbours. */
const SATELLITES = Object.freeze({
  25544: {
    name: 'ISS (ZARYA)',
    lat: 30,
    lon: -97,
    alt: 420_000,
    cls: 'stations',
  },
  49260: {
    name: 'LANDSAT 9',
    lat: 31.5,
    lon: -95,
    alt: 705_000,
    cls: 'imaging',
  },
  40697: {
    name: 'SENTINEL-2A',
    lat: 26,
    lon: -99,
    alt: 786_000,
    cls: 'imaging',
  },
  99001: {
    name: 'DEB FRAGMENT',
    lat: 30.2,
    lon: -97.1,
    alt: 430_000,
    cls: 'debris',
  },
});

/** Mapped sites as the installations layer keeps them. */
const SITES = Object.freeze({
  alpha: {
    id: 'osm:military:way/101',
    osmKey: 'way/101',
    name: 'Camp Alpha',
    class: 'base',
    lat: 31,
    lon: -96.5,
    memberNames: ['North Field'],
    localNames: { en: 'Camp Alpha', ru: 'Лагерь Альфа' },
    at: { x: 100, y: 100 },
    // Where the overlay paints its label box: nothing picks there.
    labelAt: { x: 140, y: 70 },
  },
  bravo: {
    id: 'osm:military:way/202',
    osmKey: 'way/202',
    name: 'Bravo Field',
    class: 'airfield',
    lat: 29.2,
    lon: -97.8,
    at: { x: 300, y: 300 },
  },
  // Beyond the ±45° reach of the ISS at its start.
  far: {
    id: 'osm:military:way/303',
    osmKey: 'way/303',
    name: 'Far Range',
    class: 'range',
    lat: 33.5,
    lon: -101,
    at: { x: 500, y: 50 },
  },
});

const EMPTY_GROUND = Object.freeze({ x: 640, y: 360 });

/** The Mapped Installations layer: its records, getNearby, getById, findByPick. */
function installationsLayer() {
  const records = Object.values(SITES).map((site) => ({
    id: site.id,
    osmKey: site.osmKey,
    name: site.name,
    class: site.class,
    kind: 'installation',
    latitude: site.lat,
    longitude: site.lon,
    memberNames: site.memberNames || [],
    ...(site.localNames && { localNames: site.localNames }),
    sources: [{ name: 'OpenStreetMap', id: site.osmKey }],
  }));
  const layer = {
    enabled: true,
    records,
    calls: { getNearby: 0 },
    withPosition(record) {
      return {
        ...record,
        position: Cesium.Cartesian3.fromDegrees(
          record.longitude,
          record.latitude,
          0,
        ),
      };
    },
    // As the layer's own: loaded installations within `rangeM` of
    // `center`, nearest first, each with its drawn position and distance.
    getNearby(center, rangeM, maxCount = 50) {
      layer.calls.getNearby += 1;
      if (!center) return [];
      const from = Cesium.Cartographic.fromCartesian(center);
      const geodesic = new Cesium.EllipsoidGeodesic();
      return layer.records
        .filter((record) => record.kind === 'installation')
        .map((record) => {
          geodesic.setEndPoints(
            from,
            Cesium.Cartographic.fromDegrees(record.longitude, record.latitude),
          );
          return {
            ...layer.withPosition(record),
            distanceM: geodesic.surfaceDistance,
          };
        })
        .filter((record) => record.distanceM <= rangeM)
        .sort((a, b) => a.distanceM - b.distanceM)
        .slice(0, maxCount);
    },
    getById(id) {
      if (!layer.enabled) return null;
      const record = layer.records.find((r) => r.id === String(id));
      return record ? layer.withPosition(record) : null;
    },
    // A query hit on a named marker carries its installation id.
    findByPick(hit) {
      const id = hit?.meta?.installationId ?? null;
      return id ? layer.getById(id) : null;
    },
    // As the layer's: the label box the overlay paints, where no primitive
    // picks (the dot is left to the pick ids here).
    findAt(position) {
      const site = Object.values(SITES).find(
        (s) =>
          s.labelAt &&
          s.labelAt.x === position?.x &&
          s.labelAt.y === position?.y,
      );
      return site ? layer.getById(site.id) : null;
    },
  };
  return layer;
}

/** The satellites layer: tracking, the Cockpit subject and every position. */
function satellitesLayer(viewer) {
  const positions = new Map(
    Object.entries(SATELLITES).map(([id, sat]) => [Number(id), { ...sat }]),
  );
  const layer = {
    tracked: 25544,
    calls: [],
    position(id) {
      const sat = positions.get(id);
      return Cesium.Cartesian3.fromDegrees(sat.lon, sat.lat, sat.alt);
    },
    move(dLat, dLon) {
      const sat = positions.get(layer.tracked);
      sat.lat += dLat;
      sat.lon += dLon;
    },
    getCockpitSubject() {
      if (layer.tracked === null) return null;
      const sat = positions.get(layer.tracked);
      return {
        kind: 'satellite',
        layerId: 'satellites',
        id: String(layer.tracked),
        noradId: layer.tracked,
        name: sat.name,
        classLabel: sat.cls.toUpperCase(),
        latitude: sat.lat,
        longitude: sat.lon,
        altitudeM: sat.alt,
        velocityMps: 7_600,
        groundTrackDeg: 51.6,
        satelliteClass: sat.cls,
        stale: false,
      };
    },
    getCockpitPosition(result) {
      if (layer.tracked === null) return null;
      return Cesium.Cartesian3.clone(layer.position(layer.tracked), result);
    },
    getAllPositions(maxCount = 300) {
      return [...positions.entries()].slice(0, maxCount).map(([id, sat]) => ({
        id,
        label: sat.name,
        position: layer.position(id),
        latitude: sat.lat,
        longitude: sat.lon,
        altitudeM: sat.alt,
        satelliteClass: sat.cls,
      }));
    },
    // As the layer's: the nearest shown satellites, bounded, with the
    // asked-for ids and classes left out.
    getNearestPositions(
      center,
      maxCount = 8,
      { excludeIds = [], excludeClasses = [] } = {},
    ) {
      layer.calls.push(['nearest']);
      const skip = new Set(excludeIds.map(String));
      return layer
        .getAllPositions()
        .filter((entry) => !skip.has(String(entry.id)))
        .filter((entry) => !excludeClasses.includes(entry.satelliteClass))
        .map((entry) => ({
          ...entry,
          distanceM: Cesium.Cartesian3.distance(center, entry.position),
        }))
        .sort((a, b) => a.distanceM - b.distanceM)
        .slice(0, maxCount);
    },
    /** The satellite leaves the catalogue. */
    remove(id) {
      positions.delete(Number(id));
    },
    add(id, satellite) {
      positions.set(id, satellite);
    },
    // As the layer's: tracking hands the camera to Cesium's follow.
    trackById(noradId) {
      const id = Number(noradId);
      if (!positions.has(id)) return false;
      layer.calls.push(['track', id]);
      layer.tracked = id;
      followEntity(viewer, {
        position: { getValue: () => layer.position(id) },
      });
      return true;
    },
    setCockpitSubject(noradId) {
      layer.calls.push(['subject', noradId]);
      return true;
    },
    refocusTrackedById: () => true,
    drop() {
      layer.tracked = null;
    },
  };
  return layer;
}

function fixture(t, { reducedMotion = false } = {}) {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(
    defineComponent(() => () => [
      h(ContextView),
      h(IntelHudView),
      h(CockpitView),
    ]),
  ).use(pinia);
  app.mount(host);
  useHudStore(pinia);
  const store = useCockpitStore(pinia);
  const previousMatchMedia = globalThis.matchMedia;
  globalThis.matchMedia = (query) => ({
    matches: query.includes('reduce') && reducedMotion,
  });
  const listeners = () => ({ addEventListener: () => () => {} });
  const shots = [];
  const picks = new Map();
  const viewer = {
    clock: { currentTime: null },
    camera: {
      frustum: { fov: 1, aspectRatio: ASPECT },
      cancelFlight() {},
      setView({ destination, orientation }) {
        shots.push({
          destination: Cesium.Cartesian3.clone(destination),
          direction: Cesium.Cartesian3.clone(orientation.direction),
          up: Cesium.Cartesian3.clone(orientation.up),
        });
      },
    },
    entities: { contains: () => false },
    scene: {
      preUpdate: listeners(),
      screenSpaceCameraController: { enableInputs: true },
    },
    trackedEntityChanged: listeners(),
  };
  // The renderer's own click and double-click: its click picks into its
  // selection; its double-click follows what it picks, which would end the
  // orbital view. Counted when the scene's input lets them run.
  const handler = {
    stockClicks: 0,
    stockDoubleClicks: 0,
  };
  handler.stockDouble = ({ position }) => {
    handler.stockDoubleClicks += 1;
    const picked = picks.get(`${position.x},${position.y}`);
    followEntity(
      viewer,
      picked ? { position: { getValue: () => null } } : null,
    );
  };
  // The viewer's stock handler holds them, so the scene's input has them to
  // hold off.
  const stock = new FakeScreenSpaceEventHandler();
  stock.setInputAction(() => {}, FAKE_EVENT_TYPES.LEFT_CLICK);
  stock.setInputAction(handler.stockDouble, FAKE_EVENT_TYPES.LEFT_DOUBLE_CLICK);
  viewer.screenSpaceEventHandler = stock;

  const sites = installationsLayer();
  const satellites = satellitesLayer(viewer);
  const modeEvents = [];
  const onMode = (event) => modeEvents.push(event.detail);
  window.addEventListener('gev:cockpit-mode-changed', onMode);
  // The Cockpit drives the camera, reads frames and picks through ports: the
  // Cesium camera port over the fake camera, and a pick that answers from
  // the named markers the test draws.
  const ports = fakeScenePorts(viewer);
  bindFakeCesiumCamera(viewer, {
    ...ports,
    query: {
      ...ports.query,
      pick: (x, y) =>
        picks.get(`${x},${y}`) ?? { set: '', id: '', surface: true },
    },
  });
  const input = fakeInput(viewer);
  const cockpit = new CockpitViewController(viewer, {
    services: {
      flightsLayer: { getTrackedInfo: () => null },
      militaryFlightsLayer: { getTrackedInfo: () => null },
      aisLiveVesselsLayer: { getCockpitSubject: () => null },
      satellitesLayer: satellites,
      militaryInstallationsLayer: sites,
      militaryAwarenessLayer: {},
      isLayerEnabled: (layerId) =>
        layerId === 'military-installations' ? sites.enabled : true,
      isTr3b: () => false,
      holdContinuousRender() {},
      releaseContinuousRender() {},
      cachedGroundFloor: () => null,
      GROUND_FLOOR_LIFT_M: 0,
    },
    isEntryAllowed: () => false,
    isBridgeEntryAllowed: () => false,
    isOrbitEntryAllowed: () => true,
    publish: {
      presence: (view) => store.publishPresence(view),
      instruments: (view) => store.publishInstruments(view),
      route: (view) => store.publishRoute(view),
      radar: (view) => store.publishRadar(view),
      orbital: (view) => store.publishOrbital(view),
      signals: (rows) => store.publishSignals(rows),
    },
  });
  let stockHolds = 0;
  cockpit.holdStockFollow = () => {
    stockHolds += 1;
    let held = true;
    return () => {
      if (held) stockHolds -= 1;
      held = false;
    };
  };
  Object.assign(cockpit, {
    setVisionMode() {},
    showBriefPage() {},
    startBriefRotation() {},
    stopBriefRotation() {},
    scheduleContextLayout() {},
    updateLocalPosition() {},
    maybeRefreshRegionalBrief() {},
    updateContext() {},
    updateRoute() {},
  });
  // Named markers pick as items carrying `{ installationId }`, as the layer
  // draws them.
  for (const site of Object.values(SITES))
    picks.set(`${site.at.x},${site.at.y}`, {
      set: 'installations:named',
      id: site.id,
      meta: { installationId: site.id },
    });

  const originalNow = performance.now;
  const originalDateNow = Date.now;
  let nowMs = START_MS;
  performance.now = () => nowMs;
  Date.now = () => nowMs;

  t.after(() => {
    window.removeEventListener('gev:cockpit-mode-changed', onMode);
    cockpit.stop();
    input.destroy();
    app.unmount();
    globalThis.matchMedia = previousMatchMedia;
    performance.now = originalNow;
    Date.now = originalDateNow;
    document.body.classList.remove(
      'cockpit-mode',
      'cockpit-bridge',
      'cockpit-orbit',
    );
  });

  const frame = () => {
    nowMs += FRAME_MS;
    cockpit.update();
    return shots.at(-1);
  };
  /** A click, with the renderer's own click when the input lets it run. */
  const click = (position) => {
    if (input.stockEnabled('select')) handler.stockClicks += 1;
    input.tap(position);
  };
  return {
    $: (selector) => document.querySelector(selector),
    cockpit,
    viewer,
    store,
    shots,
    handler,
    sites,
    satellites,
    modeEvents,
    frame,
    input,
    click,
    /**
     * A double-click as the scene's input sees it: a click, a second press
     * and the double. The renderer's own follow runs unless the second
     * press held it off.
     */
    doubleClick(position) {
      click(position);
      input.down(position);
      input.up(position);
      if (stockHolds === 0 && input.stockEnabled('dblclickFollow'))
        handler.stockDouble({ position });
      input.dblclick(position);
    },
    /** Rebuild the Context card on the next frame, past its clock. */
    refreshCard() {
      nowMs += 1000;
      cockpit.update();
    },
  };
}

async function settle() {
  await nextTick();
  await Promise.resolve();
}

async function inOrbit(t, options) {
  const scene = fixture(t, options);
  assert.equal(scene.cockpit.enter(), true);
  await settle();
  scene.frame();
  scene.refreshCard();
  await settle();
  return scene;
}

const angleDeg = (a, b) =>
  Cesium.Math.toDegrees(Cesium.Cartesian3.angleBetween(a, b));

const sitePosition = (key) =>
  Cesium.Cartesian3.fromDegrees(SITES[key].lon, SITES[key].lat, 0);

/** How far the camera looks from a site, degrees. */
function missDeg(shot, key) {
  const line = Cesium.Cartesian3.subtract(
    sitePosition(key),
    shot.destination,
    new Cesium.Cartesian3(),
  );
  return angleDeg(shot.direction, line);
}

/** The camera's angle from nadir, degrees. */
function offNadir(shot) {
  const toCentre = Cesium.Cartesian3.negate(
    shot.destination,
    new Cesium.Cartesian3(),
  );
  return angleDeg(shot.direction, toCentre);
}

/** The off-nadir angle to a site from the camera's position, degrees. */
function siteOffNadir(shot, key) {
  const line = Cesium.Cartesian3.subtract(
    sitePosition(key),
    shot.destination,
    new Cesium.Cartesian3(),
  );
  const toCentre = Cesium.Cartesian3.negate(
    shot.destination,
    new Cesium.Cartesian3(),
  );
  return angleDeg(line, toCentre);
}

/**
 * Run frames, the satellite drifting a little each one, and return the
 * largest turn of the camera between two frames.
 */
function run(scene, frames, { drift = 0.0005 } = {}) {
  let largest = 0;
  let previous = scene.shots.at(-1);
  for (let i = 0; i < frames; i += 1) {
    scene.satellites.move(drift, drift);
    const shot = scene.frame();
    largest = Math.max(largest, angleDeg(previous.direction, shot.direction));
    previous = shot;
  }
  return largest;
}

/** Frames enough for the focus easing to land (about 12 time constants). */
const LAND_FRAMES = Math.ceil((12 * ORBITAL_FOCUS_EASE_TAU_MS) / FRAME_MS);

/**
 * No frame turns the camera further than this: a smooth turn, no jump. The
 * focus clock moves about 6% of the way in a 16 ms frame, so even a swing
 * back from the 45° reach stays under it.
 */
const MAX_TURN_PER_FRAME_DEG = 3;

/** A Live Signals row's button, by layer and id. */
const rowButton = (scene, layerId, id) =>
  scene.$(
    `#cockpit-signal-list button[data-signal-layer="${layerId}"][data-signal-id="${id}"]`,
  );
const siteRow = (scene, key) =>
  rowButton(scene, 'military-installations', SITES[key].id);
/** The orbital panel's satellite navigation: previous, next and closest. */
const nav = (scene) => scene.cockpit.orbital.navigation;
/** Ride a satellite as the orbital panel's controls do. */
const ride = (scene, id) => scene.cockpit.rideOrbitalSatellite(id);
/** The rows as published: title, detail, tone and target. */
const rows = (scene) => scene.store.signals ?? [];
/** Rebuild the rows and let the view render them. */
async function refreshRows(scene) {
  scene.refreshCard();
  await settle();
}

/** Let a hop land and rebuild the rows. */
async function settleFrames(scene) {
  run(scene, Math.ceil(ORBITAL_HOP_MS / FRAME_MS) + 15, { drift: 0 });
  await refreshRows(scene);
}

test('in orbit Live Signals lists the sites getNearby finds; the panel the nearest satellites', async (t) => {
  const scene = await inOrbit(t);
  const { $, sites } = scene;
  assert.ok(sites.calls.getNearby > 0, 'asked the installations layer');
  assert.equal($('#cockpit-context').hidden, true, 'no Contact card in orbit');
  const shown = rows(scene);
  assert.ok(shown.length <= 5, 'five rows at most');
  assert.equal(shown[0].title, 'TRACK ACQUIRED', 'the track row stays first');
  // The sites in reach, nearest to nadir first; no satellite rows.
  const sitesShown = shown.filter(
    (row) => row.target?.layerId === 'military-installations',
  );
  assert.deepEqual(
    sitesShown.map((row) => row.target.id).sort(),
    [SITES.alpha.id, SITES.bravo.id].sort(),
  );
  for (const row of sitesShown) {
    assert.match(row.detail, /^(BASE|AIRFIELD) · OFF-NADIR \d+\.\d°$/);
    assert.match(row.className, /nearby actionable/);
  }
  assert.ok(
    !shown.some((row) => row.target?.layerId === 'satellites'),
    'no satellite rows in Live Signals',
  );
  assert.equal(
    scene.$('#cockpit-signal-list [data-signal-layer="satellites"]'),
    null,
  );
  // The panel's navigation carries the nearest satellites (debris out).
  const { previous, next, closest } = nav(scene);
  assert.equal(previous, null, 'no history yet');
  assert.equal(next?.id, 49260);
  assert.deepEqual(
    closest.map((satellite) => [satellite.id, satellite.label]),
    [
      [49260, 'LANDSAT 9'],
      [40697, 'SENTINEL-2A'],
    ],
  );
  for (const satellite of closest)
    assert.match(satellite.distance, /^[\d,.]+\s+KM$/);
  // Each row names its own action.
  assert.equal(
    siteRow(scene, 'alpha').getAttribute('aria-label'),
    'Keep the camera on Camp Alpha',
  );
  // Rebuilt on the clock, rows keep their keys and times.
  const before = shown.map((row) => [row.key, row.time]);
  await refreshRows(scene);
  assert.deepEqual(
    rows(scene).map((row) => [row.key, row.time]),
    before,
  );
});

test('a site row turns the camera onto it, holds it, and reads its off-nadir angle', async (t) => {
  const scene = await inOrbit(t);
  const { $, cockpit, store } = scene;
  assert.ok(missDeg(scene.shots.at(-1), 'alpha') > 10, 'not centred at nadir');
  siteRow(scene, 'alpha').click();
  assert.equal(cockpit.orbital.focus.key, SITES.alpha.id);
  // The first frames turn part of the way: no jump onto the site.
  assert.ok(missDeg(scene.frame(), 'alpha') > 5, 'still turning');
  const largest = run(scene, LAND_FRAMES);
  assert.ok(
    largest > 0.1 && largest < MAX_TURN_PER_FRAME_DEG,
    `turned ${largest}° in a frame`,
  );
  for (let i = 0; i < 20; i += 1) {
    scene.satellites.move(0.002, 0.002);
    const shot = scene.frame();
    assert.ok(
      missDeg(shot, 'alpha') < 1e-5,
      `frame ${i}: ${missDeg(shot, 'alpha')}°`,
    );
  }
  for (let i = 0; i < 8; i += 1) scene.frame();
  await settle();
  const shot = scene.shots.at(-1);
  assert.equal(
    $('#cockpit-orbital-look-readout').textContent,
    `OFF-NADIR ${siteOffNadir(shot, 'alpha').toFixed(1)}°`,
  );
  assert.equal($('#cockpit-orbital-focus').textContent, 'FOCUS · Camp Alpha');
  assert.equal(
    $('#cockpit-orbital-look-readout').getAttribute('aria-live'),
    'off',
  );
  assert.equal(store.orbital.footprintKm, null);
  assert.match($('.cockpit-orbital-swath').textContent, /^SWATH ≈ [\d.]+ KM$/);
  // The held site's row reads as the subject does, first among the sites.
  const held = rows(scene).find((row) => row.target?.id === SITES.alpha.id);
  assert.match(held.className, /^track actionable$/);
  assert.match(held.detail, /^FOCUS · BASE · OFF-NADIR/);
  assert.equal(
    siteRow(scene, 'alpha').getAttribute('aria-label'),
    'Release the camera from Camp Alpha',
  );
  // The held site's FOCUS is a status, worded apart from the FOCUS command.
  t.after(() => setLocale('en'));
  setLocale('es');
  await refreshRows(scene);
  const heldEs = rows(scene).find((row) => row.target?.id === SITES.alpha.id);
  assert.match(heldEs.detail, /^ENFOQUE · /);
  assert.match(
    $('#cockpit-orbital-focus').textContent,
    /^ENFOQUE · /,
    'the card names the held site with the same word',
  );
  assert.equal(translate('FOCUS'), 'ENFOCAR', 'the command keeps its verb');
});

test('another site row switches the focus; the held site row ends it', async (t) => {
  const scene = await inOrbit(t);
  const { cockpit } = scene;
  siteRow(scene, 'alpha').click();
  run(scene, LAND_FRAMES);
  await settle();
  siteRow(scene, 'bravo').click();
  assert.equal(cockpit.orbital.focus.key, SITES.bravo.id);
  const largest = run(scene, LAND_FRAMES);
  assert.ok(largest < MAX_TURN_PER_FRAME_DEG, `turned ${largest}° in a frame`);
  assert.ok(missDeg(scene.shots.at(-1), 'bravo') < 1e-5);
  await settle();
  assert.match(
    rows(scene).find((row) => row.target?.id === SITES.alpha.id).className,
    /^nearby/,
  );
  siteRow(scene, 'bravo').click();
  assert.equal(cockpit.orbital.focus, null);
  const back = run(scene, LAND_FRAMES, { drift: 0 });
  assert.ok(back < MAX_TURN_PER_FRAME_DEG);
  assert.ok(offNadir(scene.shots.at(-1)) < 1e-6, 'back at nadir');
});

test('a click on a site marker focuses it through the layer; a click elsewhere eases back', async (t) => {
  const scene = await inOrbit(t);
  const { cockpit, handler } = scene;
  scene.click(SITES.alpha.at);
  assert.equal(cockpit.orbital.focus.key, SITES.alpha.id);
  assert.equal(handler.stockClicks, 1, 'Cesium still gets the click');
  run(scene, LAND_FRAMES);
  assert.ok(missDeg(scene.shots.at(-1), 'alpha') < 1e-5);
  scene.click(SITES.alpha.at);
  assert.equal(
    cockpit.orbital.focus.key,
    SITES.alpha.id,
    'kept on a second click',
  );
  const focused = offNadir(scene.shots.at(-1));
  scene.click(EMPTY_GROUND);
  assert.equal(cockpit.orbital.focus, null);
  assert.ok(offNadir(scene.frame()) > focused * 0.8, 'no jump back');
  const largest = run(scene, LAND_FRAMES, { drift: 0 });
  assert.ok(largest < MAX_TURN_PER_FRAME_DEG);
  assert.ok(offNadir(scene.shots.at(-1)) < 1e-6);
  // A site beyond the reach is not focused, and ends a focus as a click
  // elsewhere does.
  scene.click(SITES.far.at);
  assert.equal(cockpit.orbital.focus ?? null, null);
  scene.click(SITES.alpha.at);
  assert.equal(cockpit.orbital.focus.key, SITES.alpha.id);
  scene.click(SITES.far.at);
  assert.equal(cockpit.orbital.focus, null);
});

test('a click a tool owns is left alone', async (t) => {
  const scene = await inOrbit(t);
  const lease = claimPointer('draw');
  t.after(() => releasePointer(lease));
  scene.click(SITES.alpha.at);
  assert.equal(
    scene.cockpit.orbital.focus ?? null,
    null,
    'no focus while drawing',
  );
  releasePointer(lease);
  scene.click(SITES.alpha.at);
  const again = claimPointer('draw');
  t.after(() => releasePointer(again));
  scene.click(EMPTY_GROUND);
  assert.equal(
    scene.cockpit.orbital.focus.key,
    SITES.alpha.id,
    'kept while drawing',
  );
});

// The card or label painted on top takes the click: a site under another
// layer's card does not focus, and a click there does not end a held focus.
test("another layer's card over the orbital view keeps the click", async (t) => {
  const scene = await inOrbit(t);
  let top = { sourceId: 'earthquake-card', entryId: 'earthquake-card:ak1' };
  setClickCardHitTest(() => top);
  t.after(() => setClickCardHitTest(null));
  scene.click(SITES.alpha.at);
  assert.equal(scene.cockpit.orbital.focus ?? null, null, 'covered: no focus');
  top = null;
  scene.click(SITES.alpha.at);
  assert.equal(scene.cockpit.orbital.focus.key, SITES.alpha.id);
  top = { sourceId: 'earthquake-card', entryId: 'earthquake-card:ak1' };
  scene.click(EMPTY_GROUND);
  assert.equal(
    scene.cockpit.orbital.focus.key,
    SITES.alpha.id,
    'covered: kept',
  );
});

test('a double-click on a site focuses it and keeps the orbital view', async (t) => {
  const scene = await inOrbit(t);
  const { cockpit, viewer, handler } = scene;
  scene.doubleClick(SITES.alpha.at);
  assert.equal(handler.stockDoubleClicks, 0, 'Cesium does not track the site');
  assert.equal(followedOf(viewer), null);
  scene.frame();
  assert.equal(cockpit.active, true, 'still in orbit');
  assert.equal(cockpit.orbital.focus.key, SITES.alpha.id);
  scene.doubleClick(SITES.bravo.at);
  assert.equal(cockpit.orbital.focus.key, SITES.bravo.id);
  scene.doubleClick(SITES.far.at);
  assert.equal(
    handler.stockDoubleClicks,
    0,
    'beyond reach: not focused, not tracked',
  );
  scene.frame();
  assert.equal(cockpit.active, true);
  scene.doubleClick(EMPTY_GROUND);
  assert.equal(handler.stockDoubleClicks, 1, 'anywhere else goes on to Cesium');
});

test('the focus ends by itself, easing back, when the site leaves the reach', async (t) => {
  const scene = await inOrbit(t);
  const { cockpit } = scene;
  siteRow(scene, 'bravo').click();
  run(scene, LAND_FRAMES, { drift: 0 });
  let released = null;
  let previous = scene.shots.at(-1);
  let largest = 0;
  for (let i = 0; i < 2000 && released === null; i += 1) {
    scene.satellites.move(0.004, 0.004);
    const shot = scene.frame();
    largest = Math.max(largest, angleDeg(previous.direction, shot.direction));
    previous = shot;
    if (!cockpit.orbital.focus) released = i;
  }
  assert.ok(released > 0, 'the focus ended');
  assert.ok(offNadir(scene.shots.at(-1)) > 40, 'held to the reach');
  largest = Math.max(largest, run(scene, LAND_FRAMES, { drift: 0 }));
  assert.ok(largest < MAX_TURN_PER_FRAME_DEG, `turned ${largest}° in a frame`);
  assert.ok(offNadir(scene.shots.at(-1)) < 1e-6, 'back at nadir');
});

test('turning the layer off ends the focus and says why; a reload around the site keeps it', async (t) => {
  const scene = await inOrbit(t);
  scene.click(SITES.alpha.at);
  run(scene, 5);
  scene.sites.enabled = false;
  scene.frame();
  assert.equal(scene.cockpit.orbital.focus, null, 'layer off');
  assert.equal(scene.cockpit.orbital.focusReleasing, true, 'easing back');
  await refreshRows(scene);
  const status = rows(scene).find((row) => row.title === 'SITES STANDBY');
  assert.ok(status, 'a status row says why no site is listed');
  assert.equal(status.detail, 'ENABLE MAPPED INSTALLATIONS FOR SITE PINGS');
  assert.equal(status.className, 'warning');
  assert.ok(
    !rows(scene).some(
      (row) => row.target?.layerId === 'military-installations',
    ),
  );
  assert.ok(
    !rows(scene).some((row) => row.target?.layerId === 'satellites'),
    'satellites stay in the panel',
  );
  assert.equal(nav(scene).closest.length, 2, 'the panel still offers them');
  scene.sites.enabled = true;
  await refreshRows(scene);
  assert.ok(!rows(scene).some((row) => row.title === 'SITES STANDBY'));
  scene.click(SITES.bravo.at);
  run(scene, LAND_FRAMES);
  // The layer reloads its thinned view: the site leaves its records for a
  // while. It has not moved, so the focus stays on it.
  const loaded = scene.sites.records;
  scene.sites.records = loaded.filter((r) => r.id !== SITES.bravo.id);
  run(scene, 10);
  assert.equal(
    scene.cockpit.orbital.focus.key,
    SITES.bravo.id,
    'kept through a reload',
  );
  assert.ok(missDeg(scene.shots.at(-1), 'bravo') < 1e-5, 'still centred');
  scene.sites.records = loaded;
  // A row the list shows works even if the layer just dropped its site.
  await refreshRows(scene);
  scene.sites.records = loaded.filter((r) => r.id !== SITES.alpha.id);
  siteRow(scene, 'alpha').click();
  assert.equal(scene.cockpit.orbital.focus.key, SITES.alpha.id);
});

test('the panel rides a satellite, staying in orbit; Previous goes back', async (t) => {
  const scene = await inOrbit(t);
  const { cockpit, satellites, viewer, modeEvents } = scene;
  assert.equal(nav(scene).previous, null, 'no history yet');
  siteRow(scene, 'alpha').click();
  run(scene, 5);
  const before = Cesium.Cartesian3.clone(scene.shots.at(-1).destination);

  const firstTrack = cockpit.signalItems.find((item) => item.key === 'track');
  firstTrack.timestamp -= 60_000;
  assert.equal(nav(scene).closest[0].id, 49260);
  assert.equal(ride(scene, nav(scene).closest[0].id), true);
  const newTrack = cockpit.signalItems.filter((item) => item.key === 'track');
  assert.equal(newTrack.length, 1);
  assert.ok(
    newTrack[0].timestamp > firstTrack.timestamp,
    'the new ride’s own time',
  );
  assert.deepEqual(satellites.calls.slice(-2), [
    ['track', 49260],
    ['subject', 49260],
  ]);
  assert.equal(followedOf(viewer), null, 'the Cockpit keeps the camera');
  assert.equal(cockpit.subjectId, 49260);
  assert.equal(cockpit.orbital.focus, null, 'the focus is reset');
  assert.equal(modeEvents.at(-1)?.active, true);
  await settle();
  const shown = rows(scene);
  assert.deepEqual(
    [shown[0].title, shown[0].detail],
    ['TRACK ACQUIRED', 'LANDSAT 9 · NADIR VIEW'],
  );
  assert.equal(shown.filter((row) => row.title === 'TRACK ACQUIRED').length, 1);
  assert.ok(
    !shown.some((row) => row.target?.layerId === 'satellites'),
    'no satellite rows',
  );
  assert.deepEqual(
    nav(scene).previous,
    { id: 25544, label: 'ISS (ZARYA)' },
    'Previous while there is history',
  );

  // The camera hops along the way, never in one jump.
  const target = satellites.position(49260);
  const hopM = Cesium.Cartesian3.distance(before, target);
  let previous = before;
  let largestStep = 0;
  for (let i = 0; i < Math.ceil(ORBITAL_HOP_MS / FRAME_MS) + 2; i += 1) {
    const shot = scene.frame();
    assert.equal(cockpit.active, true, `still in orbit at frame ${i}`);
    largestStep = Math.max(
      largestStep,
      Cesium.Cartesian3.distance(previous, shot.destination),
    );
    previous = shot.destination;
  }
  assert.ok(
    largestStep < hopM * 0.1,
    `largest step ${largestStep} m of ${hopM} m`,
  );
  assert.ok(
    Cesium.Cartesian3.distance(previous, target) < 1,
    'landed on the satellite',
  );
  run(scene, LAND_FRAMES, { drift: 0 });
  assert.ok(offNadir(scene.shots.at(-1)) < 1e-6, 'looking at nadir');

  // On to another, then Previous twice back to the start.
  await refreshRows(scene);
  assert.ok(nav(scene).closest.some((satellite) => satellite.id === 40697));
  ride(scene, 40697);
  assert.equal(cockpit.subjectId, 40697);
  await settle();
  assert.equal(nav(scene).previous?.id, 49260);
  ride(scene, nav(scene).previous.id);
  assert.equal(cockpit.subjectId, 49260);
  await settle();
  assert.equal(nav(scene).previous?.id, 25544);
  ride(scene, nav(scene).previous.id);
  assert.equal(cockpit.subjectId, 25544);
  await settle();
  assert.equal(nav(scene).previous, null, 'back at the start');
  scene.frame();
  assert.equal(cockpit.active, true);
  assert.ok(
    !satellites.calls.some(([, id]) => id === 99001),
    'debris never offered',
  );
});

test('while the camera hops, no stale rows; on landing, rows measured from the new satellite', async (t) => {
  const scene = await inOrbit(t);
  const { cockpit } = scene;
  ride(scene, 49260);
  await settle();
  // Mid-hop: TRACK ACQUIRED only, and no Closest satellites, nothing
  // measured from the old satellite's frame (which would list LANDSAT 9
  // itself at 0 km). Previous stays offered.
  const midHop = () => {
    assert.deepEqual(
      rows(scene).map((row) => row.title),
      ['TRACK ACQUIRED'],
    );
    assert.deepEqual(nav(scene).closest, []);
    assert.equal(nav(scene).previous?.id, 25544);
  };
  midHop();
  scene.frame();
  scene.refreshCard();
  await settle();
  assert.ok(cockpit.orbital.hop, 'still hopping');
  midHop();
  // Landed: the first frame on the satellite rebuilds them at once.
  for (let i = 0; i < Math.ceil(ORBITAL_HOP_MS / FRAME_MS) + 2; i += 1)
    scene.frame();
  await settle();
  const shown = rows(scene);
  assert.ok(
    shown.some((row) => row.target?.layerId === 'military-installations'),
    'sites back',
  );
  assert.ok(!shown.some((row) => row.target?.layerId === 'satellites'));
  const { closest, previous } = nav(scene);
  assert.ok(closest.length > 0, 'closest measured from the new satellite');
  assert.ok(
    !closest.some((satellite) => satellite.id === 49260),
    'never the ridden one',
  );
  assert.equal(previous?.id, 25544, 'ISS as Previous');
});

test('Previous to a satellite that left the catalogue offers the one before it', async (t) => {
  const scene = await inOrbit(t);
  const { cockpit, satellites } = scene;
  ride(scene, 49260);
  for (let i = 0; i < 80; i += 1) scene.frame();
  await settle();
  ride(scene, 40697);
  for (let i = 0; i < 80; i += 1) scene.frame();
  await settle();
  assert.equal(nav(scene).previous?.id, 49260);
  satellites.remove(49260);
  ride(scene, nav(scene).previous.id);
  assert.equal(cockpit.subjectId, 40697, 'still on the same satellite');
  await settle();
  assert.deepEqual(
    nav(scene).previous,
    { id: 25544, label: 'ISS (ZARYA)' },
    'the one before',
  );
  ride(scene, nav(scene).previous.id);
  assert.equal(cockpit.subjectId, 25544);
});

test('orbital navigation reaches a fourth satellite beyond the visible signal rows', async (t) => {
  const scene = await inOrbit(t);
  const { cockpit, satellites, store } = scene;
  satellites.add(99900, {
    name: 'Farther satellite',
    lat: 40,
    lon: -88,
    alt: 620_000,
    cls: 'imaging',
  });
  await refreshRows(scene);
  satellites.add(99901, {
    name: 'Near satellite',
    lat: 24,
    lon: -100,
    alt: 700_000,
    cls: 'imaging',
  });
  await refreshRows(scene);
  for (const id of [49260, 40697, 99901, 99900]) {
    assert.equal(store.orbital.navigation.next?.id, id);
    if (id === 99900)
      assert.ok(
        !nav(scene).closest.some((row) => row.id === id),
        'not among the Closest rows',
      );
    assert.equal(cockpit.rideOrbitalSatellite(id), true);
    run(scene, Math.ceil(ORBITAL_HOP_MS / FRAME_MS) + 15, { drift: 0 });
    await refreshRows(scene);
  }
  assert.equal(store.orbital.navigation.next, null);
  assert.equal(store.orbital.navigation.previous?.id, 99901);
  assert.equal(cockpit.rideOrbitalSatellite(99901), true);
});

test('changing satellites in orbit keeps the map lease: imagery is neither handed back nor leased again', async (t) => {
  const scene = await inOrbit(t);
  const { cockpit, store } = scene;
  const calls = [];
  cockpit.orbital.imagery = {
    release: () => {
      calls.push('release');
      return Promise.resolve();
    },
  };
  cockpit.services.acquireOrbitImagery = () => {
    calls.push('acquire');
    return null;
  };
  const first = cockpit.subjectId;
  const next = store.orbital.navigation.next?.id;
  assert.ok(next, 'a satellite to hop to');
  assert.equal(cockpit.rideOrbitalSatellite(next), true);
  await settleFrames(scene);
  assert.equal(store.orbital.navigation.previous?.id, first);
  assert.equal(cockpit.rideOrbitalSatellite(first), true);
  await settleFrames(scene);
  assert.equal(cockpit.subjectId, first);
  assert.deepEqual(calls, [], 'the map stack is not switched between rides');
  cockpit.exit();
  assert.deepEqual(calls, ['release'], 'the exit hands the map back once');
});

test('with Installations off no site is offered, by row, list or click', async (t) => {
  const scene = await inOrbit(t);
  const { cockpit, sites } = scene;
  // The real layer keeps its records and getNearby answers while off.
  sites.enabled = false;
  await refreshRows(scene);
  assert.ok(rows(scene).some((row) => row.title === 'SITES STANDBY'));
  assert.equal(
    cockpit.orbital.listedSites.size,
    0,
    'nothing kept to focus from',
  );
  assert.equal(cockpit.toggleOrbitalFocus(SITES.alpha.id), false);
  scene.click(SITES.alpha.at);
  assert.equal(cockpit.orbital.focus ?? null, null);
});

test('an arrow during the ease back from a focus turns on the arrows’ clock', async (t) => {
  const scene = await inOrbit(t);
  const { cockpit } = scene;
  siteRow(scene, 'alpha').click();
  run(scene, LAND_FRAMES);
  scene.click(EMPTY_GROUND);
  scene.frame();
  assert.equal(cockpit.orbital.focusReleasing, true);
  const view = { ...cockpit.orbital.lookView };
  assert.ok(
    Math.abs(view.pitchDeg) > 1 || Math.abs(view.yawDeg) > 1,
    'still turned',
  );
  cockpit.onKeyDown({
    key: 'ArrowUp',
    target: document.body,
    preventDefault() {},
    stopImmediatePropagation() {},
  });
  assert.equal(cockpit.orbital.focusReleasing, false);
  // The arrow tilts on from where the view is, not from nadir.
  assert.ok(
    Math.abs(cockpit.orbital.lookTarget.yawDeg - view.yawDeg) < 1e-6,
    'across kept',
  );
  assert.ok(
    cockpit.orbital.lookTarget.pitchDeg > view.pitchDeg,
    'tilted on up',
  );
});

test('leaving orbit leaves no orbital rows to act on', async (t) => {
  const scene = await inOrbit(t);
  scene.click(SITES.alpha.at);
  run(scene, 5);
  scene.satellites.drop();
  scene.frame();
  assert.equal(scene.cockpit.active, false);
  assert.equal(scene.store.presence.context, false);
  scene.click(SITES.bravo.at);
  assert.equal(scene.cockpit.toggleOrbitalFocus(SITES.bravo.id), false);
  assert.equal(scene.cockpit.onOrbitalClick(SITES.bravo.at), false);
  assert.equal(scene.cockpit.rideOrbitalSatellite(49260), false);
  assert.equal(
    scene.cockpit.handleOrbitalSignalClick(
      'military-installations',
      SITES.bravo.id,
    ),
    false,
  );
});

test('NADIR and Home end a focus; an arrow takes the view over where it is', async (t) => {
  const scene = await inOrbit(t);
  const { $, cockpit } = scene;
  const press = (key) =>
    cockpit.onKeyDown({
      key,
      target: document.body,
      preventDefault() {},
      stopImmediatePropagation() {},
    });
  scene.click(SITES.alpha.at);
  run(scene, LAND_FRAMES);
  await settle();
  $('#cockpit-orbital-nadir').click();
  assert.equal(cockpit.orbital.focus, null);
  assert.ok(offNadir(scene.frame()) > 5, 'eases back');
  scene.click(SITES.alpha.at);
  run(scene, LAND_FRAMES);
  press('Home');
  assert.equal(cockpit.orbital.focus, null);
  scene.click(SITES.alpha.at);
  run(scene, LAND_FRAMES);
  const held = { ...cockpit.orbital.lookView };
  press('ArrowUp');
  assert.equal(cockpit.orbital.focus, null);
  assert.equal(
    cockpit.orbital.lookTarget.pitchDeg,
    Math.floor(held.pitchDeg / 5 + 1e-9) * 5 + 5,
  );
});

test('reduced motion cuts onto the site, back, and between satellites', async (t) => {
  const scene = await inOrbit(t, { reducedMotion: true });
  await settle();
  scene.click(SITES.alpha.at);
  assert.ok(missDeg(scene.frame(), 'alpha') < 1e-5, 'on it at once');
  scene.click(EMPTY_GROUND);
  assert.ok(offNadir(scene.frame()) < 1e-6, 'back at once');
  ride(scene, 49260);
  const shot = scene.frame();
  assert.ok(
    Cesium.Cartesian3.distance(
      shot.destination,
      scene.satellites.position(49260),
    ) < 1,
  );
});

test('stopping the Cockpit leaves both clicks to the renderer', async (t) => {
  const scene = await inOrbit(t);
  scene.cockpit.stop();
  scene.doubleClick(SITES.alpha.at);
  assert.equal(scene.handler.stockClicks, 1, 'its own click runs');
  assert.equal(scene.handler.stockDoubleClicks, 1, 'and its own follow');
  assert.equal(scene.input.stockEnabled('select'), true);
  assert.equal(scene.input.stockEnabled('dblclickFollow'), true);
});

test('the focused site keeps its row after nearer sites push it down', async (t) => {
  const scene = await inOrbit(t);
  siteRow(scene, 'alpha').click();
  run(scene, LAND_FRAMES);
  // Eight more sites appear right below the satellite, all nearer to nadir.
  for (let i = 0; i < 8; i += 1)
    scene.sites.records.push({
      id: `osm:military:way/9${i}`,
      osmKey: `way/9${i}`,
      name: `Near ${i}`,
      class: 'base',
      kind: 'installation',
      latitude: 30.4 + i * 0.01,
      longitude: -96.6,
      memberNames: [],
      sources: [],
    });
  await refreshRows(scene);
  const sitesShown = rows(scene).filter(
    (row) => row.target?.layerId === 'military-installations',
  );
  assert.equal(sitesShown.length, 4, 'four site rows below TRACK ACQUIRED');
  assert.equal(
    sitesShown[0].target.id,
    SITES.alpha.id,
    'the focused site is kept, first',
  );
  siteRow(scene, 'alpha').click();
  assert.equal(
    scene.cockpit.orbital.focus,
    null,
    'its row still ends the focus',
  );
});

test('a site the layer drops in a reload keeps its row, and its row still focuses it', async (t) => {
  const scene = await inOrbit(t);
  await settle();
  const before = rows(scene).map((row) => row.key);
  const loaded = scene.sites.records;
  // The thinned view reloads without Camp Alpha for a moment.
  scene.sites.records = loaded.filter((r) => r.id !== SITES.alpha.id);
  await refreshRows(scene);
  assert.deepEqual(
    rows(scene).map((row) => row.key),
    before,
    'the rows hold still',
  );
  siteRow(scene, 'alpha').click();
  assert.equal(
    scene.cockpit.orbital.focus?.key,
    SITES.alpha.id,
    'focused from its row',
  );
  siteRow(scene, 'alpha').click();
  // Gone for good: after a while it leaves the rows.
  for (let i = 0; i < 12; i += 1) await refreshRows(scene);
  assert.ok(
    !rows(scene).some((row) => row.target?.id === SITES.alpha.id),
    'forgotten later',
  );
});

test('shown rows keep their places while they still qualify', async (t) => {
  const scene = await inOrbit(t);
  // Two more sites in reach, so the four site rows are all taken.
  for (const [i, latitude, longitude] of [
    [1, 30.7, -96.3],
    [2, 29.4, -97.7],
  ])
    scene.sites.records.push({
      id: `osm:military:way/88${i}`,
      osmKey: `way/88${i}`,
      name: `Filler ${i}`,
      class: 'base',
      kind: 'installation',
      latitude,
      longitude,
      memberNames: [],
      sources: [],
    });
  await refreshRows(scene);
  const sitesBefore = rows(scene)
    .filter((row) => row.target?.layerId === 'military-installations')
    .map((row) => row.target.id);
  assert.equal(sitesBefore.length, 4, 'every site row taken');
  // A site appears right below the satellite, nearer to nadir than all.
  scene.sites.records.push({
    id: 'osm:military:way/999',
    osmKey: 'way/999',
    name: 'Directly Below',
    class: 'base',
    kind: 'installation',
    latitude: 30.01,
    longitude: -97.01,
    memberNames: [],
    sources: [],
  });
  await refreshRows(scene);
  const sitesAfter = rows(scene)
    .filter((row) => row.target?.layerId === 'military-installations')
    .map((row) => row.target.id);
  assert.deepEqual(
    sitesAfter,
    sitesBefore,
    'no row moves while its site is in reach',
  );
  // Once a shown site leaves the list, the nearer one takes its slot.
  scene.sites.records = scene.sites.records.filter(
    (r) => r.id !== SITES.bravo.id,
  );
  for (let i = 0; i < 12; i += 1) await refreshRows(scene);
  assert.ok(
    rows(scene).some((row) => row.target?.id === 'osm:military:way/999'),
    'the nearer site fills the freed slot',
  );
});

/**
 * A view from the station: its camera 20 m above the satellite, looking 65°
 * below level toward the north, as the satellites layer gives it. Camp Alpha,
 * about 120 km to the north-east of a satellite 420 km up, is some 74°
 * below level from it: within the view's reach.
 */
function stationMount(scene) {
  const position = scene.satellites.position(25544);
  const enu = Cesium.Transforms.eastNorthUpToFixedFrame(position);
  const axis = (x, y, z) =>
    Cesium.Cartesian3.normalize(
      Cesium.Matrix4.multiplyByPointAsVector(
        enu,
        new Cesium.Cartesian3(x, y, z),
        new Cesium.Cartesian3(),
      ),
      new Cesium.Cartesian3(),
    );
  const down = (65 * Math.PI) / 180;
  const direction = axis(0, Math.cos(down), -Math.sin(down));
  const up = axis(0, Math.sin(down), Math.cos(down));
  return {
    position: Cesium.Cartesian3.add(
      position,
      Cesium.Cartesian3.multiplyByScalar(
        axis(0, 0, 1),
        20,
        new Cesium.Cartesian3(),
      ),
      new Cesium.Cartesian3(),
    ),
    direction,
    up,
    right: Cesium.Cartesian3.cross(direction, up, new Cesium.Cartesian3()),
    key: 'zarya',
    label: 'ZARYA',
    noradId: 25544,
    card: null,
    views: [
      { key: 'zarya', label: 'ZARYA', noradId: 25544, card: null },
      { key: 'cupola', label: 'CUPOLA', noradId: 25544, card: null },
    ],
  };
}

test('from a station view, a site row turns the camera onto it from the view’s own point and holds it', async (t) => {
  const scene = await inOrbit(t);
  const { cockpit, satellites } = scene;
  satellites.getCockpitMount = () => stationMount(scene);
  scene.frame();
  await refreshRows(scene);
  const mount = stationMount(scene);
  // Camp Alpha lies below and to the north-east, within 45° of the view.
  assert.ok(missDeg(scene.shots.at(-1), 'alpha') > 5, 'not centred yet');
  siteRow(scene, 'alpha').click();
  assert.equal(cockpit.orbital.focus.key, SITES.alpha.id);
  run(scene, LAND_FRAMES, { drift: 0 });
  for (let i = 0; i < 10; i += 1) {
    const shot = scene.frame();
    // From the view's camera point on the station, not the satellite's.
    assert.ok(
      Cesium.Cartesian3.distance(
        shot.destination,
        stationMount(scene).position,
      ) < 1e-6,
    );
    assert.ok(
      missDeg(shot, 'alpha') < 1e-4,
      `frame ${i}: ${missDeg(shot, 'alpha')}°`,
    );
  }
  // The same site from straight down would be off the view's direction.
  assert.ok(angleDeg(mount.direction, scene.shots.at(-1).direction) > 1);
  // Its row still words the angle from straight down, not from the view.
  await refreshRows(scene);
  const held = rows(scene).find((row) => row.target?.id === SITES.alpha.id);
  const fromNadir = siteOffNadir(scene.shots.at(-1), 'alpha');
  const shown = Number(/OFF-NADIR ([\d.]+)°/.exec(held.detail)[1]);
  assert.ok(Math.abs(shown - fromNadir) < 0.2, `${shown}° vs ${fromNadir}°`);

  // Switching views ends the focus: the new view looks its own way.
  cockpit.nextOrbitalView();
  assert.ok(!cockpit.orbital.focus);
});

test('from a station view, a site beyond 45° of where the view looks is not focused', async (t) => {
  const scene = await inOrbit(t);
  const { cockpit, satellites } = scene;
  // The view looks south; Camp Alpha is to the north-east, behind it.
  satellites.getCockpitMount = () => {
    const mount = stationMount(scene);
    const flip = (v) => Cesium.Cartesian3.negate(v, new Cesium.Cartesian3());
    const enu = Cesium.Transforms.eastNorthUpToFixedFrame(
      scene.satellites.position(25544),
    );
    const south = Cesium.Cartesian3.normalize(
      Cesium.Matrix4.multiplyByPointAsVector(
        enu,
        new Cesium.Cartesian3(0, -0.87, -0.5),
        new Cesium.Cartesian3(),
      ),
      new Cesium.Cartesian3(),
    );
    const up = Cesium.Cartesian3.normalize(
      Cesium.Matrix4.multiplyByPointAsVector(
        enu,
        new Cesium.Cartesian3(0, -0.5, 0.87),
        new Cesium.Cartesian3(),
      ),
      new Cesium.Cartesian3(),
    );
    return {
      ...mount,
      direction: south,
      up,
      right: Cesium.Cartesian3.cross(south, up, new Cesium.Cartesian3()),
      unused: flip,
    };
  };
  scene.frame();
  await refreshRows(scene);
  const row = siteRow(scene, 'alpha');
  if (row) row.click();
  else cockpit.toggleOrbitalFocus?.(SITES.alpha.id);
  assert.ok(!cockpit.orbital.focus);
});

test("a click on a site's label box focuses it, as one on its dot does", async (t) => {
  const scene = await inOrbit(t);
  const { cockpit, handler, sites } = scene;
  // No dot is drawn at the label's place: the layer's own lookup is what
  // finds the site there, through the label box the overlay paints.
  assert.equal(sites.findByPick(null), null, 'no draw item at the label');
  assert.equal(sites.findAt(SITES.alpha.labelAt)?.id, SITES.alpha.id);
  // The overlay reports the label box as the card on top there, as it does
  // for an interactive entry: the site's own label is not another layer's.
  const labels = [SITES.alpha.labelAt];
  setClickCardHitTest((x, y) =>
    labels.some((at) => at.x === x && at.y === y)
      ? { sourceId: 'military-installations', entryId: SITES.alpha.id }
      : null,
  );
  t.after(() => setClickCardHitTest(null));
  scene.click(SITES.alpha.labelAt);
  assert.equal(cockpit.orbital.focus.key, SITES.alpha.id);
  assert.equal(handler.stockClicks, 1, 'Cesium still gets the click');
  run(scene, LAND_FRAMES);
  assert.ok(missDeg(scene.shots.at(-1), 'alpha') < 1e-5);
  // The label of the focused site again keeps it; another site's dot
  // switches.
  scene.click(SITES.alpha.labelAt);
  assert.equal(cockpit.orbital.focus.key, SITES.alpha.id);
  scene.click(SITES.bravo.at);
  assert.equal(cockpit.orbital.focus.key, SITES.bravo.id);
});

test('the FOCUS readout names a site as its row does', async (t) => {
  t.after(() => setLocale('en'));
  setLocale('ru');
  const scene = await inOrbit(t);
  const { $ } = scene;
  await refreshRows(scene);
  const row = rows(scene).find((r) => r.target?.id === SITES.alpha.id);
  siteRow(scene, 'alpha').click();
  run(scene, LAND_FRAMES);
  for (let i = 0; i < 8; i += 1) scene.frame();
  await settle();
  const focusText = $('#cockpit-orbital-focus').textContent;
  assert.equal(row.title, 'Лагерь Альфа');
  assert.match(
    focusText,
    /Лагерь Альфа/,
    'FOCUS readout should use the row name',
  );
});

test('Previous and Next ride on from a station view, past its own modules', async (t) => {
  const scene = await inOrbit(t);
  const { cockpit, satellites, store } = scene;
  // Two more entries of the ISS, where it is: Poisk and a docked vehicle.
  const station = [25544, 36086, 49044];
  satellites.add(36086, { ...SATELLITES[25544], name: 'POISK' });
  satellites.add(49044, { ...SATELLITES[25544], name: 'NAUKA' });
  satellites.getCockpitCompanions = () =>
    station.includes(satellites.tracked)
      ? station.filter((id) => id !== satellites.tracked)
      : [];
  // The station view is Poisk's: riding the ISS hands over to that entry.
  satellites.getCockpitMount = () =>
    station.includes(satellites.tracked)
      ? {
          ...stationMount(scene),
          key: 'poisk',
          label: 'POISK',
          noradId: 36086,
          views: [{ key: 'poisk', label: 'POISK', noradId: 36086, card: null }],
        }
      : null;
  await settleFrames(scene);
  assert.equal(cockpit.subjectId, 36086, 'on the station view’s entry');
  assert.equal(
    store.orbital.navigation.next?.id,
    49260,
    'Next is the nearest other satellite, not a module',
  );
  assert.equal(cockpit.rideOrbitalSatellite(49260), true);
  await settleFrames(scene);
  // An ordinary satellite: both ways.
  const back = store.orbital.navigation.previous?.id;
  assert.ok(station.includes(back), 'Previous returns to the station');
  assert.ok(store.orbital.navigation.next, 'Next from an ordinary satellite');
  assert.equal(cockpit.rideOrbitalSatellite(back), true);
  await settleFrames(scene);
  assert.ok(station.includes(cockpit.subjectId), 'back on the station');
  assert.ok(
    store.orbital.navigation.next &&
      !station.includes(store.orbital.navigation.next.id),
    'Next works again from the station',
  );
});

test('Next from a station view leaves the station, even past a vehicle the station still claims', async (t) => {
  const scene = await inOrbit(t);
  const { cockpit, satellites, store } = scene;
  // Nauka where the ISS is, and a vehicle 4 km above it: outside the 2 km
  // label cluster, inside the station's 5 km reach.
  satellites.add(49044, { ...SATELLITES[25544], name: 'NAUKA' });
  satellites.add(47000, {
    ...SATELLITES[25544],
    alt: SATELLITES[25544].alt + 4_000,
    name: 'PROGRESS',
  });
  const fromStation = (id) =>
    Cesium.Cartesian3.distance(
      satellites.position(id),
      satellites.position(25544),
    );
  // As the layer: anything tracked within the reach is the station, and its
  // view takes the ride back to Nauka on the next frame.
  const onStation = () =>
    satellites.tracked !== null && fromStation(satellites.tracked) <= 5_000;
  satellites.getCockpitMount = () =>
    onStation()
      ? {
          ...stationMount(scene),
          key: 'nauka',
          label: 'NAUKA',
          noradId: 49044,
          views: [{ key: 'nauka', label: 'NAUKA', noradId: 49044, card: null }],
        }
      : null;
  satellites.getCockpitCompanions = () =>
    onStation()
      ? [25544, 49044, 47000].filter(
          (id) => id !== satellites.tracked && fromStation(id) <= 10_000,
        )
      : [];
  await settleFrames(scene);
  assert.equal(cockpit.subjectId, 49044, 'on the station view’s entry');
  const next = store.orbital.navigation.next?.id;
  assert.equal(next, 49260, 'not the vehicle the station claims');
  assert.equal(cockpit.rideOrbitalSatellite(next), true);
  await settleFrames(scene);
  assert.equal(cockpit.subjectId, 49260, 'the ride is not taken back');
  assert.equal(cockpit.orbital.mount, null, 'the station view is left');
  assert.ok(store.orbital.navigation.previous, 'Previous goes back');
});

test('Next twice from a station view never comes back to the station', async (t) => {
  const scene = await inOrbit(t);
  const { cockpit, satellites, store } = scene;
  const station = [25544, 49044];
  satellites.add(49044, { ...SATELLITES[25544], name: 'NAUKA' });
  satellites.getCockpitMount = () =>
    station.includes(satellites.tracked)
      ? {
          ...stationMount(scene),
          key: 'nauka',
          label: 'NAUKA',
          noradId: 49044,
          views: [{ key: 'nauka', label: 'NAUKA', noradId: 49044, card: null }],
        }
      : null;
  satellites.getCockpitCompanions = () =>
    station.includes(satellites.tracked)
      ? station.filter((id) => id !== satellites.tracked)
      : [];
  await settleFrames(scene);
  assert.equal(cockpit.subjectId, 49044, 'on the station view’s entry');
  for (let hop = 0; hop < 2; hop += 1) {
    const next = store.orbital.navigation.next?.id;
    assert.ok(next != null && !station.includes(next), `hop ${hop}: ${next}`);
    assert.equal(cockpit.rideOrbitalSatellite(next), true);
    await settleFrames(scene);
    assert.ok(!station.includes(cockpit.subjectId));
  }
  assert.ok(
    !station.includes(store.orbital.navigation.next?.id),
    'the station is not offered again',
  );
});

test('Previous back from a station lets Next offer the station again', async (t) => {
  const scene = await inOrbit(t);
  const { cockpit, satellites, store } = scene;
  // A station (LANDSAT 9 stands in for it) with one module at its place.
  const station = [49260, 49261];
  satellites.add(49261, { ...SATELLITES[49260], name: 'MODULE' });
  satellites.getCockpitCompanions = () =>
    station.includes(satellites.tracked)
      ? station.filter((id) => id !== satellites.tracked)
      : [];
  await settleFrames(scene);
  assert.equal(cockpit.subjectId, 25544);
  assert.equal(store.orbital.navigation.next?.id, 49260, 'Next is the station');
  assert.equal(cockpit.rideOrbitalSatellite(49260), true);
  await settleFrames(scene);
  assert.equal(store.orbital.navigation.previous?.id, 25544);
  assert.equal(cockpit.rideOrbitalSatellite(25544), true);
  await settleFrames(scene);
  assert.equal(cockpit.subjectId, 25544, 'back on the first satellite');
  // Same catalogue, same positions, the station is no longer on the path.
  assert.ok(
    station.includes(store.orbital.navigation.next?.id),
    `Next after Previous skips the station: ${store.orbital.navigation.next?.id}`,
  );
});

test('a Closest satellites row ridden from the keyboard hands focus to the readout', async (t) => {
  const scene = await inOrbit(t);
  // As the Cockpit coordinator connects it.
  const owner = scene.store.connect({
    rideOrbitalSatellite: (id) => scene.cockpit.rideOrbitalSatellite(id),
  });
  t.after(() => scene.store.detach(owner));
  run(scene, Math.ceil(ORBITAL_HOP_MS / FRAME_MS) + 15, { drift: 0 });
  await refreshRows(scene);
  const row = scene.$('#cockpit-orbital-readout .cockpit-orbital-contact');
  assert.ok(row, 'a Closest satellites row');
  row.focus();
  assert.equal(document.activeElement, row);
  row.click();
  await settle();
  await settle();
  assert.notEqual(scene.cockpit.subjectId, 25544, 'the row rode its satellite');
  assert.equal(
    document.activeElement,
    scene.$(
      '#cockpit-orbital-readout [aria-controls="cockpit-orbital-details"]',
    ),
    'focus stays in the readout',
  );
});

test('a focused Closest satellites row that an update removes hands focus to the readout', async (t) => {
  const scene = await inOrbit(t);
  await settleFrames(scene);
  const rows = document.querySelectorAll(
    '#cockpit-orbital-readout .cockpit-orbital-contact',
  );
  assert.ok(rows.length >= 2, 'two Closest satellites rows');
  const row = rows[rows.length - 1];
  row.focus();
  assert.ok(document.activeElement === row, 'the satellite row receives focus');
  const { navigation } = scene.store.orbital;
  scene.store.publishOrbital({
    ...scene.store.orbital,
    navigation: { ...navigation, closest: navigation.closest.slice(0, -1) },
  });
  await settle();
  await settle();
  const toggle = scene.$(
    '#cockpit-orbital-readout [aria-controls="cockpit-orbital-details"]',
  );
  assert.ok(
    document.activeElement === toggle,
    'focus moves to the readout toggle',
  );
});

test('a focused Closest satellites row that an update moves keeps focus', async (t) => {
  const scene = await inOrbit(t);
  await settleFrames(scene);
  const rows = document.querySelectorAll(
    '#cockpit-orbital-readout .cockpit-orbital-contact',
  );
  assert.ok(rows.length >= 2, 'two Closest satellites rows');
  const row = rows[rows.length - 1];
  row.focus();
  assert.ok(document.activeElement === row, 'the satellite row receives focus');
  const { navigation } = scene.store.orbital;
  const closest = navigation.closest.slice();
  closest.splice(-2, 2, closest.at(-1), closest.at(-2));
  scene.store.publishOrbital({
    ...scene.store.orbital,
    navigation: { ...navigation, closest },
  });
  await settle();
  await settle();
  const moved = document.querySelectorAll(
    '#cockpit-orbital-readout .cockpit-orbital-contact',
  );
  assert.ok(moved[moved.length - 2] === row, 'the same row moved up');
  assert.ok(document.activeElement === row, 'focus stays on the moved row');
});

test('on a phone the orbital readout stays shown with its satellite steps', async (t) => {
  const scene = await inOrbit(t);
  const readout = scene.$('#cockpit-orbital-readout');
  assert.ok(readout);
  document.body.classList.add('cockpit-mode');
  // Every rule of the stylesheet that hides with `display: none !important`:
  // none may select the readout (the phone layout hides the Context windows).
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(
    new URL('./styles/cockpit.css', import.meta.url),
    'utf8',
  ).replace(/\/\*[\s\S]*?\*\//g, '');
  const hiders = [
    ...css.matchAll(/([^{}]+)\{\s*display:\s*none\s*!important;?\s*\}/g),
  ]
    .flatMap((match) => match[1].split(','))
    .map((selector) => selector.trim())
    .filter(Boolean);
  assert.ok(
    hiders.some((selector) => selector.includes('.cockpit-context-window')),
    'the phone rule hiding the Context windows is found',
  );
  const matches = (selector) => {
    try {
      return readout.matches(selector);
    } catch {
      // A selector the DOM double cannot parse (a vendor pseudo-element).
      return false;
    }
  };
  for (const selector of hiders)
    assert.equal(matches(selector), false, selector);
});
