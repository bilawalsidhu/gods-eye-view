// A click on a vessel selects it and centres it once, keeping the camera's
// view; the camera does not follow it, a drag afterwards keeps the
// selection, and one thing is selected at a time across layers
// (src/data/clickSelect.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { clickCard, isOwnedByOtherLayer } from '../../data/pickRegistry.js';
import { fakeInput } from '../../input/testDoubles.mjs';
// Registers the trails' pick ids, as the app does on load.
import '../../data/trailRenderer.js';
import {
  _resetSelectionForTest,
  claimSelection,
  currentSelection,
} from '../../data/clickSelect.js';
import { flyToWorldTarget } from '../../worldFocus.js';
import { distance, fromDegrees, normalize, sub } from '../../geo/index.js';
import { bindClickCamera, dragOnMap } from '../../testSupport/clickCamera.mjs';
import { createSelection } from './selection.js';
import { readShareFollowSubject } from '../../ui/shareFollow.js';
import {
  onSceneDoubleClick,
  routeSceneDoubleClick,
} from '../../ui/cockpitInput.js';
import {
  SLIDE_GRACE_MS,
  SLIDE_HIT_RADIUS_PX,
  _setSlideClockForTest,
} from '../../data/selectionSlide.js';
import { CLICK_CENTER_S } from '../../data/clickSelect.js';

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
    click(id, at = { x: 10, y: 10 }) {
      picked = id ? { id: { set: 'vessels:icons', id } } : null;
      input.tap(at);
      picked = null;
    },
    /** A click on `id`'s icon with its trail's head drawn over it. */
    clickUnderTrail(id) {
      const trail = { id: { set: 'trail:1', id: 'gev-trail:1:head' } };
      picked = trail;
      drilled = [trail, { id: { set: 'vessels:icons', id } }];
      input.tap({ x: 10, y: 10 });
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
  app.click(null);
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

/**
 * Where the clicked ship is drawn when its centring begins: 400 px right of
 * the middle of an 800 px wide view. The slide (cubicInOut over
 * CLICK_CENTER_S) has moved it 43 px by 0.3 s and 357 px by 0.7 s, so a
 * pick there finds only the sea.
 */
const SLIDE_START = Object.freeze({ x: 800, y: 300 });

/** A vessel layer whose clicked ship is drawn at SLIDE_START, and the
 *  slide's clock from 0 ms (src/data/selectionSlide.js). */
function slidingVessels(t) {
  const clock = { ms: 0 };
  _setSlideClockForTest(() => clock.ms);
  t.after(() => _setSlideClockForTest(null));
  const app = vesselsLayer(t, {
    query: { project: () => ({ ...SLIDE_START }) },
  });
  return { app, clock };
}

for (const ms of [300, 700]) {
  test(`a second click where the ship was, ${ms} ms into its centring, follows it`, (t) => {
    const { app, clock } = slidingVessels(t);
    app.click('v1', SLIDE_START);
    assert.equal(app.camera.flights.length, 1, 'the slide started');
    clock.ms = ms;
    app.click(null, { x: SLIDE_START.x + 5, y: SLIDE_START.y - 5 });
    assert.equal(app.state.selectedRecord?.id, 'v1', 'still selected');
    assert.equal(app.camera.followed?.key, 'ais-live-vessels:v1', 'followed');
    assert.equal(currentSelection()?.id, 'v1');
  });
}

test('once the centring has landed, a click where the ship was is a click on the sea', (t) => {
  const { app, clock } = slidingVessels(t);
  app.click('v1', SLIDE_START);
  clock.ms = CLICK_CENTER_S * 1000 + SLIDE_GRACE_MS + 1;
  app.click(null, SLIDE_START);
  assert.equal(app.state.selectedRecord ?? null, null, 'deselected');
  assert.equal(app.camera.followed ?? null, null);
  assert.equal(currentSelection(), null);
});

test('during the centring, a click on the sea away from where the ship was deselects it', (t) => {
  const { app, clock } = slidingVessels(t);
  app.click('v1', SLIDE_START);
  clock.ms = 300;
  app.click(null, {
    x: SLIDE_START.x,
    y: SLIDE_START.y + SLIDE_HIT_RADIUS_PX + 20,
  });
  assert.equal(app.state.selectedRecord ?? null, null, 'deselected');
  assert.equal(app.camera.followed ?? null, null);
  assert.equal(currentSelection(), null);
});

test("another layer's selection during the centring ends it: the ship's old spot is sea again", (t) => {
  const { app, clock } = slidingVessels(t);
  app.click('v1', SLIDE_START);
  claimSelection('flights', 'abc123');
  assert.equal(app.state.selectedRecord ?? null, null, 'let go');
  clock.ms = 300;
  // Selected again without a slide (as from a list): nothing slides.
  app.selection.selectVessel(app.vessel);
  assert.equal(currentSelection()?.id, 'v1');
  app.click(null, SLIDE_START);
  assert.equal(app.camera.followed ?? null, null, 'not followed');
  assert.equal(app.state.selectedRecord ?? null, null, 'deselected');
});

test('a fast double-click where the ship was, as its centring slides it away, follows it and enters the bridge once', (t) => {
  const clock = { ms: 0 };
  _setSlideClockForTest(() => clock.ms);
  t.after(() => _setSlideClockForTest(null));
  const drawn = { at: SLIDE_START };
  const app = vesselsLayer(t, { query: { project: () => ({ ...drawn.at }) } });
  // The Cockpit's scene double-click routing beside the layer, as its
  // controller wires it, with the selected ship as the bridge's subject.
  const cockpit = {
    viewer: app.viewer,
    services: {},
    active: false,
    destroyed: false,
    entered: 0,
    resolveEntryKind: () => (app.state.selectedRecord ? 'vessel' : null),
    readVesselInfo: () => {
      const record = app.state.selectedRecord;
      return record
        ? { id: record.id, latitude: record.lat, longitude: record.lon }
        : null;
    },
    enter() {
      this.entered += 1;
    },
    onSceneDoubleClick(position) {
      return onSceneDoubleClick.call(this, position);
    },
    onOrbitalDoubleClick: () => false,
  };
  t.after(routeSceneDoubleClick.call(cockpit));
  // As the browser raises a fast double-click: click, click, dblclick.
  app.click('v1', SLIDE_START);
  clock.ms = 250;
  drawn.at = { x: 400, y: 300 };
  app.click(null, SLIDE_START);
  assert.equal(app.state.selectedRecord, app.vessel, 'selected');
  assert.equal(app.camera.followed?.key, 'ais-live-vessels:v1', 'followed');
  app.input.dblclick(SLIDE_START);
  assert.equal(cockpit.entered, 1, 'the bridge, once');
  assert.equal(app.camera.followed?.key, 'ais-live-vessels:v1');
});
