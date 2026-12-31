// A click on a vessel selects it and centres it once, keeping the camera's
// view; the camera does not follow it, a drag afterwards keeps the
// selection, and one thing is selected at a time across layers
// (src/data/clickSelect.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clickCard,
  isOwnedByOtherLayer,
  setClickCardHitTest,
} from '../../data/pickRegistry.js';
import { fakeInput } from '../../input/testDoubles.mjs';
// Registers the trails' pick ids, as the app does on load.
import '../../data/trailRenderer.js';
import { _setFollowClickClockForTest } from '../../data/inputOwnership.js';
import {
  _resetSelectionForTest,
  claimSelection,
  currentSelection,
} from '../../data/clickSelect.js';
import { flyToWorldTarget } from '../../worldFocus.js';
import { distance, fromDegrees, normalize, sub } from '../../geo/index.js';
import {
  SLIDE_END,
  SLIDE_START,
  bindClickCamera,
  cockpitDouble,
  dragOnMap,
  slideClock,
  slidingQuery,
  separateClick,
} from '../../testSupport/clickCamera.mjs';
import { createSelection } from './selection.js';
import { readShareFollowSubject } from '../../ui/shareFollow.js';
import { createPinia } from 'pinia';
import { installEntityContext } from '../../ui/entityContextBridge.js';
import { useEntityCardStore } from '../../ui/stores/entityCard.js';

const part = (named = {}) =>
  new Proxy(named, {
    get: (target, key) => (key in target ? target[key] : () => undefined),
  });

function vesselsLayer(t, { query = null } = {}) {
  _resetSelectionForTest();
  let picked = null;
  let drilled = [];
  const viewer = {
    isDestroyed: () => false,
    scene: {
      canvas: new EventTarget(),
      pick: () => picked,
      drillPick: () => drilled,
    },
  };
  const camera = bindClickCamera(viewer, { query });
  const input = fakeInput(viewer);
  let drawnHeightM = 0;
  const vessel = { id: 'v1', name: 'NORTHERN STAR', lat: 30.2, lon: -97.6 };
  const other = { id: 'v2', name: 'SOUTHERN CROSS', lat: 29.9, lon: -97.1 };
  // Keyed by its catalog UUID, with no MMSI.
  const catalogued = {
    id: 'a9bc01b8-28d8-e116-1e73-1be093830bb3',
    mmsi: '',
    name: 'EVER GIVEN',
    lat: 30.6,
    lon: 32.3,
  };
  const state = {
    feed: { enabled: true },
    records: {
      byId: new Map([
        [vessel.id, vessel],
        [other.id, other],
        [catalogued.id, catalogued],
      ]),
    },
    icons: {
      setId: 'vessels:icons',
      has: (id) => [vessel.id, other.id, catalogued.id].includes(id),
    },
    selectedRecord: null,
  };
  const focusRequests = [];
  const selection = createSelection({
    vesselState: { state },
    services: {
      picking: { isOwnedByOtherLayer, clickCard },
      // The shell's policy passes a click's request on to this flight.
      worldFocus: {
        requestWorldFocus: (detail) => {
          focusRequests.push(detail);
          return flyToWorldTarget(viewer, detail);
        },
      },
      context: part(),
    },
    parts: {
      rendering: part({
        iconPosition: (record) => fromDegrees(record.lon, record.lat, 0),
        // Where the layer draws it now (its placement): read by the follow.
        drawnPositionNow: (record) =>
          fromDegrees(record.lon, record.lat, drawnHeightM),
        getVisual: (record) => ({ iconId: record.id }),
        // Every category shown.
        categoryShown: () => true,
      }),
      cards: part({ displayVesselName: (record) => record.name }),
      photos: part(),
      tracking: part(),
    },
    layer: { source: 'AIS' },
  });
  selection.bindVesselInteraction(viewer, new EventTarget());
  t.after(() => {
    selection.removeVesselInteraction();
    input.destroy();
    camera.unbind();
    _resetSelectionForTest();
  });
  return {
    state,
    vessel,
    other,
    catalogued,
    selection,
    viewer,
    camera,
    /** Move where the layer draws the vessels (their placement). */
    drawAt(heightM) {
      drawnHeightM = heightM;
    },
    input,
    focusRequests,
    click(id, at = separateClick()) {
      picked = id ? { id: { set: 'vessels:icons', id } } : null;
      input.tap(at);
      picked = null;
    },
    /** A click on `id`'s icon with its trail's head drawn over it. */
    clickUnderTrail(id) {
      const trail = { id: { set: 'trail:1', id: 'gev-trail:1:head' } };
      picked = trail;
      drilled = [trail, { id: { set: 'vessels:icons', id } }];
      input.tap(separateClick());
      picked = null;
      drilled = [];
    },
  };
}

test('a click on a vessel selects it and centres it once; nothing is followed', (t) => {
  const app = vesselsLayer(t);
  const pose = app.camera.port.pose();
  app.click('v1');
  assert.equal(app.state.selectedRecord, app.vessel);
  assert.equal(app.focusRequests.length, 1);
  assert.equal(app.focusRequests[0].keepView, true);
  assert.equal(app.camera.flights.length, 1, 'one centring flight');
  assert.equal(app.camera.follows.length, 0);
  assert.equal(app.camera.followed, null);
  const at = fromDegrees(app.vessel.lon, app.vessel.lat, 0);
  const look = normalize(sub(at, app.camera.flights[0].destination));
  assert.ok(distance(look, normalize(pose.direction)) < 1e-9, 'centred');
  assert.equal(currentSelection()?.layerId, 'ais-live-vessels');
});

test('a vessel icon, card and Escape leave an active cockpit in control', (t) => {
  const app = vesselsLayer(t);
  const previous = globalThis.document;
  let cockpit = true;
  globalThis.document = {
    body: {
      classList: { contains: (name) => cockpit && name === 'cockpit-mode' },
    },
  };
  t.after(() => {
    setClickCardHitTest(null);
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  });
  claimSelection('satellites', '60001');
  app.click('v1');
  setClickCardHitTest(() => ({
    sourceId: 'ais-live-vessels',
    entryId: 'vessel:v1',
  }));
  app.click(null);
  assert.equal(
    app.selection.selectAndFocusVessel(app.vessel),
    false,
    'accessible card activation',
  );
  assert.equal(currentSelection()?.layerId, 'satellites');
  assert.equal(app.state.selectedRecord, null);
  assert.deepEqual(app.focusRequests, []);

  cockpit = false;
  setClickCardHitTest(null);
  app.click('v1');
  const escape = () =>
    app.state.keyTarget.dispatchEvent(
      Object.assign(new Event('keydown'), { key: 'Escape' }),
    );
  cockpit = true;
  escape();
  assert.equal(app.state.selectedRecord, app.vessel);
  cockpit = false;
  escape();
  assert.equal(app.state.selectedRecord, null);
});

test('a second map click follows a ship keyed by its catalog UUID, with no MMSI, under its trail', (t) => {
  const app = vesselsLayer(t);
  const id = app.catalogued.id;
  app.click(id);
  assert.equal(app.state.selectedRecord, app.catalogued);
  assert.equal(currentSelection()?.id, id);
  assert.equal(app.camera.followed, null);
  app.clickUnderTrail(id);
  assert.equal(app.camera.followed?.key, `ais-live-vessels:${id}`);
  assert.equal(app.state.selectedRecord, app.catalogued, 'still selected');
});

test('a drag after the click keeps the vessel selected and the camera free', (t) => {
  const app = vesselsLayer(t);
  app.click('v1');
  dragOnMap(app.input);
  app.camera.drag({ dLon: 0.4, height: 80_000 });
  assert.equal(app.state.selectedRecord, app.vessel);
  assert.equal(app.camera.followed, null);
  assert.equal(app.camera.flights.length, 1);
});

test('a second click on the selected vessel follows it where the layer draws it; a click on the followed one keeps the follow', (t) => {
  const app = vesselsLayer(t);
  app.click('v1');
  dragOnMap(app.input);
  app.camera.drag({ dLon: 0.4 });
  app.click('v1');
  assert.equal(app.camera.flights.length, 1, 'not centred again');
  const followed = app.camera.followed;
  assert.equal(followed?.key, 'ais-live-vessels:v1');
  assert.equal(app.camera.follows.length, 1);
  assert.equal(app.state.selectedRecord, app.vessel, 'still selected');
  assert.equal(currentSelection()?.id, 'v1');
  // The camera reads the layer's own placement, as the icon is drawn, and
  // the drawn item where the renderer moves the icons itself.
  assert.deepEqual(followed.item, { set: 'vessels:icons', id: 'v1' });
  app.drawAt(12);
  assert.ok(
    distance(followed.position(0), fromDegrees(-97.6, 30.2, 12)) < 1e-6,
  );
  // The share link names the followed vessel.
  const subject = readShareFollowSubject({ viewer: app.viewer });
  assert.equal(subject?.kind, 'vessel');
  assert.equal(subject?.id, 'v1');
  // A click on the followed vessel keeps the follow as it is.
  app.click('v1');
  assert.equal(app.camera.followed, followed);
  assert.equal(app.camera.follows.length, 1, 'no fresh follow');
});

// What never moves (an aid to navigation, a station, a platform) has nothing
// to follow: a second click keeps it selected and leaves the camera be. A
// distress beacon drifts, so it is followed as a ship is.
test('a second click on an aid to navigation does not follow it; a beacon is followed', (t) => {
  const app = vesselsLayer(t);
  app.vessel.mmsi = '992351234';
  app.click('v1');
  app.click('v1');
  assert.equal(app.camera.followed, null);
  assert.equal(app.camera.follows.length, 0);
  assert.equal(app.state.selectedRecord, app.vessel, 'still selected');
  app.other.mmsi = '970123456';
  app.click('v2');
  app.click('v2');
  assert.equal(app.camera.followed?.key, 'ais-live-vessels:v2');
});

test('a click on another vessel or the map while following ends the follow', (t) => {
  const app = vesselsLayer(t);
  app.click('v1');
  app.click('v1');
  assert.equal(app.camera.followed?.key, 'ais-live-vessels:v1');
  app.click('v2');
  assert.equal(app.state.selectedRecord, app.other);
  assert.equal(app.camera.followed, null);
  assert.equal(app.camera.flights.length, 2, 'centred once');
  app.click('v2');
  assert.equal(app.camera.followed?.key, 'ais-live-vessels:v2');
  app.click(null, { x: 500, y: 500 });
  assert.equal(app.state.selectedRecord, null);
  assert.equal(app.camera.followed, null);
});

test('the followed vessel selected again stays followed; another layer’s follow lets it go', (t) => {
  const app = vesselsLayer(t);
  app.click('v1');
  app.click('v1');
  const followed = app.camera.followed;
  // Found again in its feed, or picked again.
  app.selection.selectVessel(app.vessel);
  assert.equal(app.camera.followed, followed);
  assert.equal(app.state.followTarget, followed);
  app.camera.port.follow({ key: 'flights:abc123', position: () => null });
  assert.equal(app.state.selectedRecord, null);
});

test('another layer’s selection lets the vessel go; the vessel’s takes it back', (t) => {
  const app = vesselsLayer(t);
  app.click('v1');
  claimSelection('flights', 'abc123');
  assert.equal(app.state.selectedRecord, null);
  assert.equal(currentSelection()?.layerId, 'flights');
  app.click('v1');
  assert.equal(currentSelection()?.layerId, 'ais-live-vessels');
  app.click(null);
  assert.equal(app.state.selectedRecord, null);
  assert.equal(currentSelection(), null);
});

/** A vessel layer whose clicked ship is drawn at `drawn.at`, and the
 *  slide's clock from 0 ms (src/data/selectionSlide.js). */
function slidingVessels(t) {
  const clock = slideClock(t);
  const { drawn, query } = slidingQuery();
  return { app: vesselsLayer(t, { query }), clock, drawn };
}

test('a second click where the ship was, during its centring, follows it', (t) => {
  const { app, clock } = slidingVessels(t);
  app.click('v1', SLIDE_START);
  assert.equal(app.camera.flights.length, 1, 'the slide started');
  clock.ms = 700;
  app.click(null, { x: SLIDE_START.x + 5, y: SLIDE_START.y - 5 });
  assert.equal(app.state.selectedRecord?.id, 'v1', 'still selected');
  assert.equal(app.camera.followed?.key, 'ais-live-vessels:v1', 'followed');
  assert.equal(currentSelection()?.id, 'v1');
});

test('a double-click on a ship already selected follows it: the second click, where it stood, keeps it', (t) => {
  const { app, clock } = slidingVessels(t);
  _setFollowClickClockForTest(() => clock.ms);
  t.after(() => _setFollowClickClockForTest());
  app.click('v1', SLIDE_START);
  // Long after its centring, somewhere else on screen.
  clock.ms = 60_000;
  const at = { x: SLIDE_START.x + 200, y: SLIDE_START.y };
  app.click('v1', at);
  assert.equal(app.camera.followed?.key, 'ais-live-vessels:v1');
  // The follow has framed it: another ship is under the pointer now.
  clock.ms += 300;
  app.click('v2', at);
  assert.equal(app.state.selectedRecord?.id, 'v1', 'still selected');
  assert.equal(app.camera.followed?.key, 'ais-live-vessels:v1');
});

test('a fast double-click where the ship was, as its centring slides it away, follows it; a new double-click enters the bridge once', (t) => {
  const { app, clock, drawn } = slidingVessels(t);
  // The Cockpit's scene double-click routing beside the layer, with the
  // selected ship as the bridge's subject.
  const cockpit = cockpitDouble(t, app.viewer, {
    resolveEntryKind: () => (app.state.selectedRecord ? 'vessel' : null),
    readVesselInfo: () => {
      const record = app.state.selectedRecord;
      return record
        ? { id: record.id, latitude: record.lat, longitude: record.lon }
        : null;
    },
  });
  // As the browser raises a fast double-click: click, click, dblclick.
  app.click('v1', SLIDE_START);
  clock.ms = 250;
  drawn.at = SLIDE_END;
  app.click(null, SLIDE_START);
  assert.equal(app.state.selectedRecord, app.vessel, 'selected');
  assert.equal(app.camera.followed?.key, 'ais-live-vessels:v1', 'followed');
  app.input.dblclick(SLIDE_START);
  assert.equal(cockpit.entered, 0, 'the pair that follows stays on the map');
  assert.equal(app.camera.followed?.key, 'ais-live-vessels:v1');
  app.click('v1', SLIDE_START);
  app.click('v1', SLIDE_START);
  app.input.dblclick(SLIDE_START);
  assert.equal(cockpit.entered, 1, 'a pair on the followed ship enters once');
  assert.equal(app.camera.followed?.key, 'ais-live-vessels:v1');
});

test('with Context installed, a second click where the ship was follows it and keeps its card', (t) => {
  const { app, clock, drawn } = slidingVessels(t);
  const pinia = createPinia();
  t.after(
    installEntityContext({
      viewer: app.viewer,
      pinia,
      getDataManager: () => ({
        isEnabled: () => true,
        layers: new Map(),
        getAll: () => [],
      }),
    }),
  );
  const store = useEntityCardStore(pinia);
  let clears = 0;
  store.clear = () => clears++;
  app.click('v1', SLIDE_START);
  clock.ms = 300;
  drawn.at = SLIDE_END;
  app.click(null, SLIDE_START);
  assert.equal(app.camera.followed?.key, 'ais-live-vessels:v1', 'followed');
  assert.equal(clears, 0, 'Context keeps the card');
  app.click(null, { x: 100, y: 100 });
  assert.equal(clears, 1, 'elsewhere the map lets go');
});

test('releaseCameraOwnership stops vessel follow while keeping selection, trail, and Context card open', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const app = vesselsLayer(t);
  const pinia = createPinia();
  const vesselLayer = {
    id: 'ais-live-vessels',
    name: 'Vessels',
    module: {
      getAnalystRecords: () => [
        {
          id: 'v1',
          name: 'NORTHERN STAR',
          lat: app.vessel.lat,
          lon: app.vessel.lon,
          speedKt: 12,
          course: 90,
          type: 'Cargo',
        },
      ],
      isSelected: (id) => app.state.selectedRecord?.id === String(id),
      isFollowed: () => app.selection.isSelectedFollowed(),
    },
  };
  t.after(
    installEntityContext({
      viewer: app.viewer,
      pinia,
      getDataManager: () => ({
        isEnabled: () => true,
        layers: new Map([['ais-live-vessels', vesselLayer]]),
        getAll: () => [vesselLayer],
      }),
    }),
  );
  const store = useEntityCardStore(pinia);
  assert.equal(store.select({ layerId: 'ais-live-vessels', id: 'v1' }), true);

  // Single pick: selected, not followed.
  app.click('v1');
  assert.equal(app.state.selectedRecord, app.vessel);
  assert.equal(app.camera.followed, null);
  assert.equal(app.selection.releaseCameraOwnership(), true);
  assert.equal(app.state.selectedRecord, app.vessel);
  assert.equal(currentSelection()?.id, 'v1');
  assert.equal(store.card?.key, 'ais-live-vessels:v1');

  // Follow -> camera-only release stops follow, clears store.following,
  // preserves selection & card, and allows re-following cleanly.
  app.click('v1');
  assert.equal(app.camera.followed?.key, 'ais-live-vessels:v1');
  assert.equal(store.following, 'ais-live-vessels:v1');
  assert.equal(app.selection.releaseCameraOwnership(), true);
  assert.equal(app.camera.followed, null);
  t.mock.timers.tick(300);
  assert.equal(store.following, null);
  assert.equal(store.card?.key, 'ais-live-vessels:v1');
  assert.equal(app.state.selectedRecord, app.vessel);
  assert.equal(currentSelection()?.id, 'v1');

  // Repeated release is idempotent and Follow can resume cleanly.
  assert.equal(app.selection.releaseCameraOwnership(), true);
  assert.equal(app.selection.followSelected(), true);
  assert.equal(app.camera.followed?.key, 'ais-live-vessels:v1');
});

test('the selected vessel is a wheel-zoom anchor: where it is drawn, and its speed', (t) => {
  const app = vesselsLayer(t);
  app.vessel.speed = 12;
  app.drawAt(8);
  app.click('v1');
  const anchor = currentSelection()?.zoomAnchor?.();
  assert.ok(anchor, 'the selection carries an anchor');
  assert.ok(
    distance(anchor.position, fromDegrees(app.vessel.lon, app.vessel.lat, 8)) <
      1e-6,
    'its drawn position',
  );
  assert.ok(Math.abs(anchor.speedMps - 12 * 0.514444) < 0.01, '12 kn in m/s');
  assert.equal(anchor.minRangeM, 150);
  assert.equal(anchor.clockId, 'ais-live-vessels');
});
