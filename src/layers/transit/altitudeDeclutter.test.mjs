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
  TRANSIT_DETECT_MAX_ALTITUDE_M,
  TRANSIT_FADE_BY_DISTANCE,
  TRANSIT_PIP_PICK_PROXY,
  TRANSIT_PIP_PICK_PROXY_PX,
  TRANSIT_SCALE_BY_DISTANCE,
  TRANSIT_SILHOUETTE_SWITCH_PX,
  transitDistanceFade,
  transitDistanceScale,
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
  const cameraPos = () => ({ x: 6_378_137 + heightM, y: 0, z: 0 });
  const viewer = {
    scene: { canvas: { clientWidth: 1280, clientHeight: 800 } },
  };
  const { draw, unbind } = bindFakeDraw(viewer, {
    capabilities,
    camera: {
      pose: () => ({
        lat: 0,
        lon: 0,
        height: heightM,
        position: cameraPos(),
      }),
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
    height: { nearGround: () => false },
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
  assert.equal(
    it.fadeByDistance,
    undefined,
    'WebGL 1 omits fadeByDistance',
  );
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

  // Street / city view (5 km <= 15 km): labels & brackets active, full size.
  state._detectBuiltAt = -Infinity;
  let contacts = queries.methods.getDetectableObjects();
  assert.equal(contacts.length, 2);
  for (const contact of contacts) {
    assert.equal(contact.pipLod, false);
    assert.equal(contact.skipLabel, false);
  }
  const nearHalfW = contacts[0].bracketHalfWidth;

  // Mid-city view (12 km <= 15 km): labels still active, brackets hug scaled icon.
  setHeight(12_000);
  state._detectRevision += 1;
  state._detectBuiltAt = -Infinity;
  queries.refreshDetectCache();
  contacts = queries.methods.getDetectableObjects();
  assert.equal(contacts[0].pipLod, false);
  assert.equal(contacts[0].skipLabel, false);
  assert.ok(
    contacts[0].bracketHalfWidth < nearHalfW,
    `bracket shrinks with GPU distance scale (${contacts[0].bracketHalfWidth} < ${nearHalfW})`,
  );

  // Select route 92, then climb above TRANSIT_DETECT_MAX_ALTITUDE_M (40 km).
  state._selectedKey = bus92.key;
  setHeight(TRANSIT_DETECT_MAX_ALTITUDE_M + 25_000);
  state._visibilityAt = -Infinity;
  rendering.refreshVisibility();
  contacts = queries.methods.getDetectableObjects();
  const byId = new Map(contacts.map((c) => [c.sourceId, c]));
  assert.equal(
    byId.has(bus78.key),
    false,
    'unselected vehicles are excluded from detection above 15 km so neither labels nor phantom brackets render over faded fleets',
  );
  assert.equal(
    byId.get(bus92.key).pipLod,
    false,
    'selected vehicle stays exempt from high-altitude suppression',
  );
  assert.equal(
    byId.get(bus92.key).skipLabel,
    true,
    'selected vehicle uses its own card instead of ambient label',
  );

  // Small 200 m zoom across the 15 km boundary (below 5% camera threshold, no visibility sweep)
  // immediately invalidates the cached detection altitude band on maintenance refresh.
  state._selectedKey = null;
  setHeight(14_900);
  state._detectBuiltAt = -Infinity;
  queries.refreshDetectCache();
  assert.equal(
    queries.methods.getDetectableObjects().length,
    2,
    'both vehicles detectable at 14.9 km',
  );
  setHeight(15_100);
  state._detectBuiltAt = -Infinity;
  queries.refreshDetectCache();
  assert.equal(
    queries.methods.getDetectableObjects().length,
    0,
    'crossing 14.9 km -> 15.1 km immediately clears unselected detection contacts',
  );
  setHeight(14_900);
  state._detectBuiltAt = -Infinity;
  queries.refreshDetectCache();
  assert.equal(
    queries.methods.getDetectableObjects().length,
    2,
    'crossing 15.1 km -> 14.9 km immediately restores unselected detection contacts',
  );
});

test('distance scale and regional fade curves decline monotonically across altitude tiers', () => {
  // Street / low city: full scale and full opacity.
  assert.equal(transitDistanceScale(2_000), 1);
  assert.equal(transitDistanceScale(8_000), 1);
  assert.equal(transitDistanceFade(2_000), 1);
  assert.equal(transitDistanceFade(45_000), 1);

  // City -> metro transition: smooth shrink to compact pip scale by 35 km.
  const at14km = transitDistanceScale(14_000);
  assert.ok(at14km > 0.45 && at14km < 0.65, `14 km scale=${at14km}`);
  assert.equal(transitDistanceScale(35_000), TRANSIT_SCALE_BY_DISTANCE.farValue);
  assert.equal(transitDistanceScale(90_000), TRANSIT_SCALE_BY_DISTANCE.farValue);

  // Metro -> regional/continental: smooth opacity fade to 0 by 100 km.
  const at60km = transitDistanceFade(60_000);
  const at80km = transitDistanceFade(80_000);
  assert.ok(at60km > at80km && at80km > 0, `60=${at60km}, 80=${at80km}`);
  assert.equal(transitDistanceFade(100_000), 0);
  assert.equal(transitDistanceFade(250_000), 0);
});
