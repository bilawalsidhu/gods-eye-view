import test from 'node:test';
import assert from 'node:assert/strict';
import { createRendering } from './rendering.js';
import { createQueries } from './queries.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { fleetModelFakes } from '../../testSupport/fleetModelFakes.mjs';
import { spriteDrawOrder } from '../../data/spriteOrder.js';
import {
  SELECTED_ICON_PX,
  transitIcon,
  transitPipIcon,
} from '../../data/transitIcons.js';
import { TRANSIT_VIEWS } from '../../data/transitViews.js';
import {
  MARKER_PIXEL_SIZE,
  TRANSIT_DETECT_FULL_BRACKET_M,
  TRANSIT_DETECT_MAX_ALTITUDE_M,
  TRANSIT_FADE_BY_DISTANCE,
  TRANSIT_PIP_PICK_PROXY,
  TRANSIT_PIP_PICK_PROXY_PX,
  TRANSIT_SCALE_BY_DISTANCE,
  TRANSIT_SILHOUETTE_SWITCH_PX,
  transitDetectBracketAlpha,
  transitDistanceFade,
  transitDistanceScale,
  transitInPipBand,
  transitSilhouetteSwitchPx,
} from './policy.js';

const noop = () => {};

function setupTransit(
  t,
  {
    capabilities = new Set(['iconTrueSize']),
    cameraHeightM = 4_000,
    stylePreset = 'normal',
  } = {},
) {
  let heightM = cameraHeightM;
  let poseCalls = 0;
  const cameraPos = () => ({ x: 6_378_137 + heightM, y: 0, z: 0 });
  const viewer = {
    scene: { canvas: { clientWidth: 1280, clientHeight: 800 } },
  };
  const { draw, unbind } = bindFakeDraw(viewer, {
    capabilities,
    camera: {
      pose: () => {
        poseCalls += 1;
        return {
          lat: 0,
          lon: 0,
          height: heightM,
          position: cameraPos(),
        };
      },
      viewRectangle: () => null,
      on: () => noop,
    },
    query: {
      isOccluded: () => false,
      project: () => null,
    },
  });
  t.after(unbind);

  const state = {
    _viewer: viewer,
    _enabled: true,
    _markersShown: true,
    _stylePreset: stylePreset,
    _selectedKey: null,
    _cockpitSubjectKey: null,
    _vehicles: new Map(),
    _visible: new Set(),
    _moving: new Set(),
    _heightDirty: new Set(),
    _activeFeeds: new Map(),
    _detectRevision: 0,
    _detectBuiltAt: -Infinity,
    _detectCache: null,
    _visibilityAt: -Infinity,
    _shownCount: 0,
    _pipLod: false,
    _iconExtras: true,
    now: () => Date.now(),
  };

  const parts = {
    height: { nearGround: () => false, syncGroundGate() {} },
    trails: { update: noop, style: noop },
    selection: { refreshSelectedCard: noop },
    controls: { shownCounts: () => ({ total: 0, byFeed: new Map() }) },
  };
  const queries = createQueries({ state, parts });
  parts.queries = queries;
  const rendering = createRendering({
    state,
    services: {
      render: {
        governorRequestRender: noop,
        holdContinuousRender: noop,
        releaseContinuousRender: noop,
      },
      ground: { GROUND_FLOOR_LIFT_M: 0 },
      sprites: { spriteDrawOrder },
    },
    parts,
  });
  parts.rendering = rendering;
  rendering.createMarkers(viewer);
  rendering.showMarkers();

  const add = (key, extra = {}) => {
    const entry = {
      key,
      feedId: 'mbta',
      mode: 'bus',
      courseDeg: null,
      record: { id: key, routeId: '78', lat: 0, lon: 0 },
      toCart: { x: 6_378_137, y: 0, z: 0 },
      surfaceReady: true,
      heightPending: false,
      ...extra,
    };
    state._vehicles.set(key, entry);
    state._visible.add(entry);
    rendering.addMarker(key, entry);
    entry.marker.show = true;
    rendering.markDirty(entry);
    return entry;
  };

  const item = (key) => {
    rendering.flushMarkers();
    for (const set of draw.sets.values())
      if (!set.disposed && set.items.has(key)) return set.items.get(key);
    return null;
  };

  return {
    state,
    draw,
    rendering,
    queries,
    add,
    item,
    setHeight(nextM) {
      heightM = nextM;
    },
    poseCalls: () => poseCalls,
  };
}

test('unselected non-view vehicles wire GPU scaleByDistance, imageLod corridor pip, fadeByDistance, and pickProxy', (t) => {
  const { add, item } = setupTransit(t, {
    capabilities: new Set(['iconTrueSize']),
  });
  const bus = add('mbta:78', { mode: 'bus', courseDeg: 90 });
  const it = item('mbta:78');

  assert.deepEqual(it.scaleByDistance, TRANSIT_SCALE_BY_DISTANCE);
  assert.deepEqual(it.fadeByDistance, TRANSIT_FADE_BY_DISTANCE);
  assert.deepEqual(it.pickProxy, TRANSIT_PIP_PICK_PROXY);
  assert.deepEqual(it.pickProxy.size, [
    TRANSIT_PIP_PICK_PROXY_PX,
    TRANSIT_PIP_PICK_PROXY_PX,
  ]);
  assert.equal(
    it.image,
    transitPipIcon('normal'),
    'far image is the soft luminous corridor pip',
  );
  assert.deepEqual(it.imageLod, {
    near: transitIcon('bus', undefined, { style: 'normal', heading: true }),
    switchPx: transitSilhouetteSwitchPx(bus.marker.width),
  });
});

test('unselected view-sheet vehicles wire scaleByDistance, fadeByDistance, upright luminous pip fallback, and no imageLod', async (t) => {
  await fleetModelFakes();
  const { add, item } = setupTransit(t, {
    capabilities: new Set(['viewSheets', 'iconTrueSize']),
  });
  add('mbta:view-bus', { mode: 'bus', courseDeg: 45 });
  const it = item('mbta:view-bus');

  assert.equal(it.image.views, TRANSIT_VIEWS.id);
  assert.equal(it.image.first, TRANSIT_VIEWS.subjects.city_bus);
  assert.equal(
    it.image.fallback,
    transitPipIcon('normal'),
    'far-zoom GPU view cross-fade lands on the borderless luminous corridor pip',
  );
  assert.equal(it.image.upright, true, 'corridor pip fallback stays upright');
  assert.equal(
    it.imageLod,
    undefined,
    'GPU icons forbid combining ViewRef with imageLod',
  );
  assert.deepEqual(it.scaleByDistance, TRANSIT_SCALE_BY_DISTANCE);
  assert.deepEqual(it.fadeByDistance, TRANSIT_FADE_BY_DISTANCE);
  assert.deepEqual(it.pickProxy, TRANSIT_PIP_PICK_PROXY);
});

test('WebGL 1 renderers without iconTrueSize omit GPU-icon-only extras while keeping native scaleByDistance', (t) => {
  const { add, item } = setupTransit(t, {
    capabilities: new Set(['motionSegments']),
  });
  add('mbta:gl1', { mode: 'bus', courseDeg: 180 });
  const it = item('mbta:gl1');

  assert.deepEqual(it.scaleByDistance, TRANSIT_SCALE_BY_DISTANCE);
  assert.equal(it.fadeByDistance, undefined, 'WebGL 1 omits fadeByDistance');
  assert.equal(
    it.imageLod,
    undefined,
    'WebGL 1 omits imageLod so turning buses stay on native BillboardCollection without screen-rotation error',
  );
  assert.equal(
    it.pickProxy,
    undefined,
    'WebGL 1 omits pickProxy so turning buses stay on native BillboardCollection',
  );
  assert.equal(
    it.image,
    transitIcon('bus', undefined, { style: 'normal', heading: true }),
    'WebGL 1 renders directional bus glyph directly with native scaleByDistance',
  );
});

test('selected and cockpit-followed vehicles keep full silhouette visibility without shrink or fade-out', async (t) => {
  await fleetModelFakes();
  const { state, rendering, add, item } = setupTransit(t, {
    capabilities: new Set(['viewSheets', 'iconTrueSize']),
  });
  const viewBus = add('mbta:selected-view', { mode: 'bus', courseDeg: 120 });
  const flatBus = add('mbta:selected-flat', { mode: 'bus', courseDeg: null });

  // Select the view-sheet vehicle: full view + glyph fallback, no scale/fade/pip.
  state._selectedKey = viewBus.key;
  rendering.paintSelected(viewBus);
  let selectedView = item(viewBus.key);
  assert.equal(selectedView.scaleByDistance, undefined);
  assert.equal(selectedView.fadeByDistance, undefined);
  assert.equal(selectedView.imageLod, undefined);
  assert.equal(selectedView.pickProxy, undefined);
  assert.equal(
    selectedView.image.fallback,
    transitIcon('bus', SELECTED_ICON_PX, { style: 'normal', heading: true }),
    'selected view keeps directional silhouette fallback, never corridor pip',
  );
  assert.equal(selectedView.image.upright, undefined);

  // Deselect: altitude declutter restores cleanly.
  state._selectedKey = null;
  rendering.paintSelected(viewBus);
  selectedView = item(viewBus.key);
  assert.deepEqual(selectedView.scaleByDistance, TRANSIT_SCALE_BY_DISTANCE);
  assert.deepEqual(selectedView.fadeByDistance, TRANSIT_FADE_BY_DISTANCE);
  assert.equal(selectedView.image.fallback, transitPipIcon('normal'));
  assert.equal(selectedView.image.upright, true);

  // Select the flat-glyph vehicle: full silhouette directly, no imageLod/fade.
  state._selectedKey = flatBus.key;
  rendering.paintSelected(flatBus);
  let selectedFlat = item(flatBus.key);
  assert.equal(
    selectedFlat.image,
    transitIcon('bus', SELECTED_ICON_PX, { style: 'normal', heading: false }),
  );
  assert.equal(selectedFlat.imageLod, undefined);
  assert.equal(selectedFlat.scaleByDistance, undefined);
  assert.equal(selectedFlat.fadeByDistance, undefined);
  assert.equal(selectedFlat.pickProxy, undefined);

  // Release selection, then hold as cockpit subject: still exempt from fade/shrink.
  state._selectedKey = null;
  state._cockpitSubjectKey = flatBus.key;
  rendering.applySpriteStyle(flatBus);
  selectedFlat = item(flatBus.key);
  assert.equal(selectedFlat.scaleByDistance, undefined);
  assert.equal(selectedFlat.fadeByDistance, undefined);
  assert.equal(selectedFlat.imageLod, undefined);
});

test('visual presets update corridor pip and proportional switchPx cleanly across Normal, CRT, NVG, FLIR, and Noir', (t) => {
  const { rendering, add, item } = setupTransit(t, {
    capabilities: new Set(['iconTrueSize']),
  });
  const entry = add('mbta:preset', { mode: 'tram', courseDeg: 270 });

  for (const style of ['normal', 'retro', 'surveillance', 'thermal', 'noir']) {
    rendering.setStylePreset(style);
    const it = item(entry.key);
    assert.equal(it.image, transitPipIcon(style), `${style}: pip matches`);
    assert.equal(
      it.imageLod.near,
      transitIcon('tram', undefined, { style, heading: true }),
      `${style}: near silhouette matches`,
    );
    assert.ok(
      Math.abs(
        it.imageLod.switchPx / entry.marker.width -
          TRANSIT_SILHOUETTE_SWITCH_PX / MARKER_PIXEL_SIZE,
      ) < 1e-9,
      `${style}: switchPx scales proportionally with marker width`,
    );
    assert.deepEqual(it.scaleByDistance, TRANSIT_SCALE_BY_DISTANCE);
    assert.deepEqual(it.fadeByDistance, TRANSIT_FADE_BY_DISTANCE);
  }
});

test('detection labels respect TRANSIT_DETECT_MAX_ALTITUDE_M and never crowd regional views', (t) => {
  const { state, rendering, queries, add, setHeight } = setupTransit(t, {
    capabilities: new Set(['iconTrueSize']),
    cameraHeightM: 5_000,
  });
  const bus78 = add('mbta:78', {
    mode: 'bus',
    record: { id: '78', routeId: '78', lat: 0, lon: 0 },
  });
  const bus92 = add('mbta:92', {
    mode: 'bus',
    record: { id: '92', routeId: '92', lat: 0, lon: 0 },
  });

  // Street / city view (5 km <= 8 km): labels & full-opacity brackets active.
  state._detectBuiltAt = -Infinity;
  let contacts = queries.methods.getDetectableObjects();
  assert.equal(contacts.length, 2);
  for (const contact of contacts) {
    assert.equal(contact.pipLod, false);
    assert.equal(contact.skipLabel, false);
    assert.equal(contact.bracketAlpha, 1);
  }
  const nearHalfW = contacts[0].bracketHalfWidth;

  // Transition band (9 km inside 8–10 km): full vehicle icons are already shown,
  // brackets hug the scaled icon and ease in smoothly (0 < bracketAlpha < 1).
  setHeight(9_000);
  contacts = queries.methods.getDetectableObjects();
  assert.equal(contacts.length, 2);
  assert.equal(contacts[0].pipLod, false);
  assert.equal(contacts[0].skipLabel, false);
  assert.ok(
    contacts[0].bracketHalfWidth < nearHalfW,
    `bracket shrinks with GPU distance scale (${contacts[0].bracketHalfWidth} < ${nearHalfW})`,
  );
  assert.ok(
    contacts[0].bracketAlpha > 0 && contacts[0].bracketAlpha < 1,
    `bracket fades in smoothly at 9 km (alpha=${contacts[0].bracketAlpha})`,
  );
  const alphaAt9km = contacts[0].bracketAlpha;
  setHeight(8_500);
  const sameArrayAt8_5km = queries.methods.getDetectableObjects();
  assert.equal(
    sameArrayAt8_5km,
    contacts,
    'in-band descent updates bracketAlpha in place without reallocating contacts',
  );
  assert.ok(
    sameArrayAt8_5km[0].bracketAlpha > alphaAt9km,
    `bracket opacity increases monotonically on descent (${sameArrayAt8_5km[0].bracketAlpha} > ${alphaAt9km})`,
  );

  // Mid-altitude pip/cross-fade band (12 km & 14.5 km > 10 km): unselected
  // vehicles never receive detection brackets while still circular glow pips.
  setHeight(12_000);
  assert.equal(
    queries.methods.getDetectableObjects().length,
    0,
    'unselected vehicles at 12 km stay excluded while icons are still cross-fading from glow pips',
  );
  setHeight(14_500);
  assert.equal(
    queries.methods.getDetectableObjects().length,
    0,
    'unselected vehicles at 14.5 km stay excluded in the glow-pip band',
  );

  // Select route 92, then climb above TRANSIT_DETECT_MAX_ALTITUDE_M (35 km).
  state._selectedKey = bus92.key;
  setHeight(TRANSIT_DETECT_MAX_ALTITUDE_M + 25_000);
  state._visibilityAt = -Infinity;
  rendering.refreshVisibility();
  contacts = queries.methods.getDetectableObjects();
  const byId = new Map(contacts.map((c) => [c.sourceId, c]));
  assert.equal(
    byId.has(bus78.key),
    false,
    'unselected vehicles are excluded from detection above 10 km so neither labels nor phantom brackets render over glow pips or faded fleets',
  );
  assert.equal(
    byId.get(bus92.key).pipLod,
    false,
    'selected vehicle stays exempt from high-altitude suppression',
  );
  assert.equal(
    byId.get(bus92.key).bracketAlpha,
    1,
    'selected vehicle keeps full bracket opacity at any altitude',
  );
  assert.equal(
    byId.get(bus92.key).skipLabel,
    true,
    'selected vehicle uses its own card instead of ambient label',
  );

  // Small 200 m zoom across the 10 km boundary (below 5% camera threshold, no visibility sweep)
  // immediately invalidates the cached detection altitude band even within the 250 ms throttle.
  state._selectedKey = null;
  setHeight(TRANSIT_DETECT_MAX_ALTITUDE_M - 100);
  state._detectBuiltAt = -Infinity;
  queries.refreshDetectCache();
  assert.equal(
    queries.methods.getDetectableObjects().length,
    2,
    'both vehicles detectable just below 10 km',
  );
  setHeight(TRANSIT_DETECT_MAX_ALTITUDE_M + 100);
  assert.equal(
    queries.methods.getDetectableObjects().length,
    0,
    'crossing 9.9 km -> 10.1 km immediately clears unselected detection contacts without waiting for maintenance throttle',
  );
  setHeight(TRANSIT_DETECT_MAX_ALTITUDE_M - 100);
  assert.equal(
    queries.methods.getDetectableObjects().length,
    2,
    'crossing 10.1 km -> 9.9 km immediately restores unselected detection contacts without waiting for maintenance throttle',
  );
});

test('oblique and off-center vehicles in the glow-pip slant-range band never enter getDetectableObjects', (t) => {
  const { state, queries, add, setHeight } = setupTransit(t, {
    capabilities: new Set(['iconTrueSize']),
    cameraHeightM: 6_000,
  });
  const nadirBus = add('mbta:nadir', {
    mode: 'bus',
    record: { id: 'nadir', routeId: '1', lat: 0, lon: 0 },
    toCart: { x: 6_378_137, y: 0, z: 0 },
  });
  // Off-center / oblique vehicle 9 km away laterally: at 6 km camera height its
  // 3D slant range is hypot(6_000, 9_000) ≈ 10_817 m (> 10 km pip threshold).
  const obliqueBus = add('mbta:oblique', {
    mode: 'bus',
    record: { id: 'oblique', routeId: '2', lat: 0, lon: 0.08 },
    toCart: { x: 6_378_137, y: 9_000, z: 0 },
  });

  state._detectBuiltAt = -Infinity;
  let contacts = queries.methods.getDetectableObjects();
  assert.deepEqual(
    contacts.map((c) => c.sourceId),
    [nadirBus.key],
    'only the nadir full-icon vehicle enters detection; off-center glow pip is excluded',
  );
  assert.equal(contacts[0].bracketAlpha, 1);

  // Descending to 3 km brings obliqueBus to slant range hypot(3_000, 9_000) ≈ 9_487 m (<= 10 km).
  setHeight(3_000);
  contacts = queries.methods.getDetectableObjects();
  const byId = new Map(contacts.map((c) => [c.sourceId, c]));
  assert.equal(byId.has(nadirBus.key), true);
  assert.equal(byId.has(obliqueBus.key), true);
  assert.equal(byId.get(nadirBus.key).bracketAlpha, 1);
  assert.ok(
    byId.get(obliqueBus.key).bracketAlpha > 0 &&
      byId.get(obliqueBus.key).bracketAlpha < 1,
    `newly admitted oblique vehicle fades in smoothly (alpha=${byId.get(obliqueBus.key).bracketAlpha})`,
  );

  // Climbing back to 6 km pushes obliqueBus back past 10 km slant range:
  // it is excluded immediately on the very next paint with zero bracket leak.
  setHeight(6_000);
  contacts = queries.methods.getDetectableObjects();
  assert.deepEqual(
    contacts.map((c) => c.sourceId),
    [nadirBus.key],
    'off-center vehicle crossing back into glow-pip slant range is immediately excluded',
  );

  // Selected off-center vehicles remain exempt even past 10 km slant range.
  state._selectedKey = obliqueBus.key;
  state._detectRevision += 1;
  state._detectBuiltAt = -Infinity;
  queries.refreshDetectCache();
  contacts = queries.methods.getDetectableObjects();
  const selected = contacts.find((c) => c.sourceId === obliqueBus.key);
  assert.ok(selected, 'selected vehicle stays detectable at any slant range');
  assert.equal(selected.bracketAlpha, 1);
});

test('moving vehicles crossing the 10 km slant-range boundary under a stationary camera update on maintenance refresh', (t) => {
  const { state, queries, add } = setupTransit(t, {
    capabilities: new Set(['iconTrueSize']),
    cameraHeightM: 6_000,
  });
  // Stationary camera at 6,000 m:
  // - lateral 7,900 m -> slant hypot(6_000, 7_900) ≈ 9,920 m (inside <= 10 km)
  // - lateral 8,100 m -> slant hypot(6_000, 8_100) ≈ 10,080 m (outside > 10 km)
  const busA = add('mbta:a', {
    mode: 'bus',
    record: { id: 'a', routeId: '1', lat: 0, lon: 0.071 },
    toCart: { x: 6_378_137, y: 7_900, z: 0 },
  });
  const busB = add('mbta:b', {
    mode: 'bus',
    record: { id: 'b', routeId: '2', lat: 0, lon: 0.073 },
    toCart: { x: 6_378_137, y: 8_100, z: 0 },
  });

  state._detectBuiltAt = -Infinity;
  let contacts = queries.methods.getDetectableObjects();
  assert.deepEqual(
    contacts.map((c) => c.sourceId),
    [busA.key],
    'initial query returns only the nearer bus at 9,920 m slant range',
  );

  // Swap marker positions in place (as playback does) without moving camera or bumping _detectRevision.
  busA.marker.position.y = 8_100;
  busB.marker.position.y = 7_900;

  // After the 250 ms maintenance throttle expires, refreshDetectCache re-evaluates slant-range membership.
  state._detectBuiltAt = -Infinity;
  queries.refreshDetectCache();
  contacts = queries.methods.getDetectableObjects();
  assert.deepEqual(
    contacts.map((c) => c.sourceId),
    [busB.key],
    'inbound bus at 9,920 m is admitted and outbound bus at 10,080 m is evicted under a stationary camera',
  );
  assert.ok(
    contacts[0].bracketAlpha > 0 && contacts[0].bracketAlpha < 1,
    `inbound bus receives its 9,920 m fade-band bracketAlpha (got ${contacts[0].bracketAlpha})`,
  );

  // Bring both buses inside (hasSlantFiltered becomes false), then move one outward past 10 km
  // and move the other within the 8-10 km fade band to verify both eviction and in-place alpha updates.
  busA.marker.position.y = 0;
  state._detectBuiltAt = -Infinity;
  queries.refreshDetectCache();
  contacts = queries.methods.getDetectableObjects();
  assert.deepEqual(
    contacts.map((c) => c.sourceId).sort(),
    [busA.key, busB.key],
    'both buses detectable when inside 10 km slant range',
  );

  busA.marker.position.y = 7_000; // slant hypot(6_000, 7_000) ≈ 9,220 m (fade band)
  const sameBeforeEvict = contacts;
  state._detectBuiltAt = -Infinity;
  queries.refreshDetectCache();
  contacts = queries.methods.getDetectableObjects();
  assert.equal(
    contacts,
    sameBeforeEvict,
    'in-band vehicle motion without boundary crossings updates presentation in place',
  );
  const movedA = contacts.find((c) => c.sourceId === busA.key);
  assert.ok(
    movedA.bracketAlpha > 0 && movedA.bracketAlpha < 1,
    `moving into the 8-10 km band updates bracketAlpha in place (got ${movedA.bracketAlpha})`,
  );

  busB.marker.position.y = 8_100; // crosses outward past 10 km while hasSlantFiltered was false
  state._detectBuiltAt = -Infinity;
  queries.refreshDetectCache();
  contacts = queries.methods.getDetectableObjects();
  assert.deepEqual(
    contacts.map((c) => c.sourceId),
    [busA.key],
    'outbound vehicle crossing 10 km while hasSlantFiltered was false is evicted on maintenance refresh',
  );
});

test('transitInPipBand and transitDetectBracketAlpha keep brackets strictly inside the full-icon band', () => {
  assert.equal(TRANSIT_DETECT_MAX_ALTITUDE_M, 10_000);
  assert.equal(TRANSIT_DETECT_FULL_BRACKET_M, TRANSIT_SCALE_BY_DISTANCE.near);
  assert.equal(transitInPipBand(5_000, 22.5), false);
  assert.equal(transitInPipBand(8_000, 22.5), false);
  assert.equal(transitInPipBand(10_000, 22.5), false);
  assert.equal(transitInPipBand(10_001, 22.5), true);
  assert.equal(transitInPipBand(12_000, 22.5), true);
  assert.equal(transitInPipBand(14_900, 22.5), true);

  assert.equal(transitDetectBracketAlpha(5_000), 1);
  assert.equal(transitDetectBracketAlpha(TRANSIT_DETECT_FULL_BRACKET_M), 1);
  const at9km = transitDetectBracketAlpha(9_000);
  assert.ok(
    Math.abs(at9km - 0.5) < 1e-9,
    `midpoint at 9 km is 0.5, got ${at9km}`,
  );
  assert.equal(transitDetectBracketAlpha(TRANSIT_DETECT_MAX_ALTITUDE_M), 0);
  assert.equal(transitDetectBracketAlpha(15_000), 0);
});

test('distance scale and regional fade curves decline monotonically across altitude tiers', () => {
  // Street / low city / regional: full scale below 8 km, full opacity through 200 km regional zoom.
  assert.equal(transitDistanceScale(2_000), 1);
  assert.equal(transitDistanceScale(8_000), 1);
  assert.equal(transitDistanceFade(2_000), 1);
  assert.equal(transitDistanceFade(45_000), 1);
  assert.equal(transitDistanceFade(131_000), 1);
  assert.equal(transitDistanceFade(200_000), 1);

  // City -> metro transition: smooth shrink to compact glowing pip scale by 40 km.
  const at14km = transitDistanceScale(14_000);
  assert.ok(at14km > 0.45 && at14km < 0.65, `14 km scale=${at14km}`);
  assert.equal(
    transitDistanceScale(40_000),
    TRANSIT_SCALE_BY_DISTANCE.farValue,
  );
  assert.equal(
    transitDistanceScale(131_000),
    TRANSIT_SCALE_BY_DISTANCE.farValue,
  );

  // Regional -> continental: smooth opacity fade from 200 km to 0 by 900 km.
  const at300km = transitDistanceFade(300_000);
  const at500km = transitDistanceFade(500_000);
  assert.ok(at300km > at500km && at500km > 0, `300=${at300km}, 500=${at500km}`);
  assert.equal(transitDistanceFade(900_000), 0);
  assert.equal(transitDistanceFade(1_500_000), 0);
});

test('detection camera scratch is isolated per layer, reads pose once per paint, and avoids Math.hypot', (t) => {
  const low = setupTransit(t, {
    capabilities: new Set(['iconTrueSize']),
    cameraHeightM: 6_000,
  });
  const high = setupTransit(t, {
    capabilities: new Set(['iconTrueSize']),
    cameraHeightM: 35_000,
  });

  low.add('mbta:near', {
    mode: 'bus',
    record: { id: 'near', routeId: '1', lat: 0, lon: 0 },
    toCart: { x: 6_378_137, y: 0, z: 0 },
  });
  low.add('mbta:far', {
    mode: 'bus',
    record: { id: 'far', routeId: '2', lat: 0, lon: 0.08 },
    toCart: { x: 6_378_137, y: 9_000, z: 0 },
  });
  high.add('mbta:high', {
    mode: 'bus',
    record: { id: 'high', routeId: '3', lat: 0, lon: 0 },
    toCart: { x: 6_378_137, y: 0, z: 0 },
  });

  const origHypot = Math.hypot;
  let hypotCalls = 0;
  Math.hypot = (...args) => {
    hypotCalls += 1;
    return origHypot(...args);
  };
  try {
    const lowBefore = low.poseCalls();
    const lowInitial = low.queries.methods.getDetectableObjects();
    assert.deepEqual(
      lowInitial.map((c) => c.sourceId),
      ['mbta:near'],
    );
    assert.equal(
      low.poseCalls() - lowBefore,
      1,
      'initial cache build from getDetectableObjects reads camera pose once',
    );

    // Interleave a second layer at high altitude: its scratch does not disturb the first.
    assert.deepEqual(high.queries.methods.getDetectableObjects(), []);

    // Descend low layer so the oblique vehicle enters <= 10 km slant range (triggers refresh).
    low.setHeight(3_000);
    const lowBeforeDescent = low.poseCalls();
    const lowAfterDescent = low.queries.methods.getDetectableObjects();
    assert.deepEqual(lowAfterDescent.map((c) => c.sourceId).sort(), [
      'mbta:far',
      'mbta:near',
    ]);
    assert.equal(
      low.poseCalls() - lowBeforeDescent,
      1,
      'slant-range rebuild from getDetectableObjects reuses the paint camera snapshot',
    );

    // High layer remains unaffected by low layer camera updates.
    assert.deepEqual(high.queries.methods.getDetectableObjects(), []);
    assert.equal(
      hypotCalls,
      0,
      'slantRangeM and cameraMovedM use allocation-free hypot3 instead of Math.hypot',
    );
  } finally {
    Math.hypot = origHypot;
  }
});
