import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from 'cesium';
import { createNamedMarkers, namedPointId } from './namedMarkers.js';
import { createIngestion } from './ingestion.js';
import { createInstallationSource } from './source.js';
import { loadMilitaryNames } from '../../data/militaryNames.js';
import { fromDegrees } from '../../geo/index.js';
import { createLifecycle } from './lifecycle.js';
import { bindFakeCesiumCamera } from '../../testSupport/fakeCameraPort.mjs';
import { fakeDrawPort } from '../../testSupport/fakeDrawPort.mjs';
import {
  fakeSceneFrame,
  fakeSceneQuery,
} from '../../testSupport/fakeCesiumScene.mjs';
import { createLocalInfrastructureOverlayEntry } from '../../data/localGeojsonCore.js';

function setup(t, { presentation = null, capabilities = null } = {}) {
  /** The clock the Atlas stems ease by, and every frame the layer asked for. */
  let nowMs = 5_000;
  const renderRequests = [];
  let labels = [],
    options,
    publications = 0,
    visible = false;
  const overlayHost = {
    setEntries(id, entries, policy) {
      assert.equal(id, 'military-installations');
      labels = entries;
      options = policy;
      publications++;
    },
    clearSource() {
      labels = [];
    },
    setVisible(_id, value) {
      visible = value;
    },
    // The boxes the overlay painted last frame, by entry id.
    paintRect(id, entryId) {
      assert.equal(id, 'military-installations');
      return boxes.get(entryId) ?? null;
    },
  };
  const boxes = new Map();
  let x = -100;
  t.mock.method(
    C.SceneTransforms,
    'worldToWindowCoordinates',
    () => new C.Cartesian2(x, 300),
  );
  const camera = {
    changed: new C.Event(),
    moveEnd: new C.Event(),
    positionWC: C.Cartesian3.fromDegrees(0, 0, 1e6),
    directionWC: new C.Cartesian3(0, 0, -1),
  };
  const state = {
    viewer: {
      camera,
      dataSources: { add() {}, remove() {} },
      scene: {
        canvas: { clientWidth: 1280, clientHeight: 800 },
        preRender: new C.Event(),
        primitives: { add: (p) => p, remove() {} },
      },
    },
    enabled: true,
    contextAnchor: { latitude: 0, longitude: 0 },
  };
  const draw = fakeDrawPort();
  bindFakeCesiumCamera(state.viewer, {
    ...(capabilities ? { capabilities: new Set(capabilities) } : {}),
    draw,
    query: fakeSceneQuery(state.viewer),
    frame: fakeSceneFrame(state.viewer),
  });
  const services = {
    render: {
      governorRequestRender: (reason) => renderRequests.push(reason),
    },
    picking: { registerPickOwner() {}, unregisterPickOwner() {} },
    context: { clearSelectedEntityContextForLayer() {} },
  };
  let loads = 0;
  const parts = {
    rendering: {
      attach() {},
      setShown() {},
      detach() {},
      installationSurfaceHeightM: () => 0,
      clearRendered() {},
    },
    viewport: { scheduleLoad: () => loads++, clearUnavailableRetry() {} },
    selection: { installInteraction() {} },
    ingestion: { setInstallationStatus() {} },
  };
  const ctx = {
    state,
    services,
    parts,
    source: {},
    overlayHost,
    presentation,
    now: () => nowMs,
  };
  parts.namedMarkers = createNamedMarkers(ctx);
  const lifecycle = createLifecycle(ctx).methods;
  lifecycle.init(state.viewer);
  lifecycle.enable();
  const records = [1, 2].map((n) => ({
    id: `osm:military:w${n}`,
    name: `Site ${n}`,
    namedArea: true,
    areaM2: 100 / n,
    latitude: 0,
    longitude: 0,
    pointOnly: true,
  }));
  const points = () =>
    [...draw.sets.values()].find(
      (set) => set.kind === 'points' && !set.disposed,
    );
  return {
    state,
    camera,
    draw,
    points,
    get labels() {
      return labels;
    },
    get options() {
      return options;
    },
    get visible() {
      return visible;
    },
    records,
    markers: parts.namedMarkers,
    lifecycle,
    boxes,
    setX: (value) => {
      x = value;
    },
    publications: () => publications,
    loads: () => loads,
    renderRequests,
    /** Draw `count` frames 1/60 s apart on the stems' clock. */
    frames(count = 1) {
      for (let i = 0; i < count; i++) {
        nowMs += 1000 / 60;
        state.viewer.scene.preRender.raiseEvent();
      }
    },
  };
}

test('Contacts camera motion reprojects and declutters existing labels without source loads or primitive replacement', (t) => {
  const h = setup(t);
  h.markers.sync(h.records);
  assert.equal(h.markers.stats().pointsOnScreen, 0);
  h.setX(600);
  h.camera.changed.raiseEvent();
  h.camera.moveEnd.raiseEvent();
  assert.equal(h.markers.stats().pointsOnScreen, 2);
  assert.equal(h.labels.length, 2);
  assert.equal(h.options.collisionCapacity, 24);
  assert.equal(h.options.cohortLimit, 512);
  assert.equal(h.visible, true);
  assert.equal(h.loads(), 0);
  assert.equal(h.publications(), 3);
  const items = [...h.points().items.values()];
  assert.deepEqual(
    items.map((item) => [
      item.id,
      item.pixelSize,
      item.outlineWidth,
      item.disableDepthTest,
      item.show,
    ]),
    h.records.map((r) => [namedPointId(r.id), 7, 1, Infinity, true]),
  );
  assert.equal(h.points().spec.horizonCull, true);
  assert.equal(h.points().show, true);
  h.setX(1400);
  h.camera.positionWC = C.Cartesian3.fromDegrees(0, 0, 1.1e6);
  h.state.viewer.scene.preRender.raiseEvent();
  assert.equal(
    h.markers.stats().pointsOnScreen,
    0,
    'small pose changes refresh before render',
  );
  h.lifecycle.disable();
  assert.equal(h.points().show, false);
  assert.equal(
    h.camera.changed.numberOfListeners,
    1,
    'only the viewport listener remains',
  );
  assert.equal(h.state.viewer.scene.preRender.numberOfListeners, 0);
  assert.equal(h.labels.length, 0);
  assert.equal(h.visible, false);
  h.state.records = h.records;
  h.setX(600);
  h.lifecycle.enable();
  assert.equal(h.labels.length, 2);
  assert.equal(h.publications(), 5);
  h.lifecycle.destroy(h.state.viewer);
  assert.equal(h.camera.changed.numberOfListeners, 0);
  assert.equal(
    h.camera.moveEnd.numberOfListeners,
    1,
    "only the camera port's own",
  );
  assert.equal(h.state.viewer.scene.preRender.numberOfListeners, 0);
});

test('wide named markers retain primitives until close polygons publish with the same identity', async (t) => {
  const { retainNamedHandoff } = await import('./ingestion.js');
  const h = setup(t);
  h.setX(600);
  h.markers.sync(h.records);
  const first = h.labels[0];
  const box = { west: -1, east: 1, south: -1, north: 1 };
  h.markers.sync(retainNamedHandoff(h.records, [], box));
  assert.equal(h.labels[0], first);
  assert.equal(first.title, 'Site 1');
  const polygon = {
    ...h.records[0],
    namedArea: false,
    name: 'Military area',
    pointOnly: false,
    footprint: [
      [0, 0],
      [0.1, 0],
      [0, 0.1],
      [0, 0],
    ],
  };
  const handed = retainNamedHandoff(h.records, [polygon], box);
  assert.equal(handed.length, 2);
  assert.equal(handed[0].name, 'Site 1');
  assert.equal(handed[0].pointOnly, false);
  h.markers.sync(handed);
  assert.equal(h.labels[0], first);
  assert.equal(first.title, 'Site 1');
  assert.equal(h.labels.length, 2, 'no duplicate title at handoff');
  assert.equal(
    retainNamedHandoff(h.records, [], { west: 1, east: 2, south: 1, north: 2 })
      .length,
    0,
  );
  h.lifecycle.destroy(h.state.viewer);
});

test('canonical aliases transfer named marker ownership without replacing markers or labels', (t) => {
  const h = setup(t);
  h.setX(600);
  const parent = h.records[1];
  h.markers.sync([parent]);
  let originalPoint;
  h.markers.visit((_id, point) => {
    originalPoint = point;
  });
  const label = h.labels[0];
  for (const record of [
    { ...parent, id: h.records[0].id, aliasIds: [parent.id], pointOnly: false },
    { ...parent, aliasIds: [h.records[0].id], pointOnly: false },
    parent,
  ]) {
    h.markers.sync([record]);
    h.markers.visit((id, point) => {
      const currentLabel = h.labels[0];
      assert.equal(id, record.id);
      assert.equal(point, originalPoint);
      assert.equal(currentLabel, label);
      assert.equal(point.id.installationId, record.id);
      assert.deepEqual(h.points().items.get(namedPointId(record.id)).meta, {
        installationId: record.id,
      });
      assert.equal(currentLabel.id, record.id);
    });
  }
  assert.equal(h.labels.length, 1);
  h.lifecycle.destroy(h.state.viewer);
});

test('the bounded host cohort ranks wide points and polygon titles by area', (t) => {
  const h = setup(t);
  h.markers.sync(
    Array.from({ length: 600 }, (_, n) => ({
      ...h.records[0],
      id: `site:${n}`,
      name: `Site ${n}`,
      areaM2: n,
      pointOnly: n % 2 === 0,
    })),
  );
  assert.equal(h.labels.length, 512);
  assert.equal(h.labels[0].id, 'site:599');
  assert.equal(h.labels.at(-1).id, 'site:88');
  assert.ok(
    h.labels.every(
      (entry) =>
        !entry.stateless &&
        entry.horizonCull &&
        entry.collisionGroup === 'ambient-card' &&
        entry.interactive === false,
    ),
  );
  const first = h.labels[0];
  const publications = h.publications();
  for (let i = 0; i < 100; i++) {
    h.camera.positionWC = C.Cartesian3.fromDegrees(0, 0, 1e6 + i + 1);
    h.state.viewer.scene.preRender.raiseEvent();
  }
  assert.equal(h.labels[0], first);
  assert.equal(
    h.publications(),
    publications,
    'camera frames never rebuild host entries',
  );
  h.lifecycle.destroy(h.state.viewer);
  assert.equal(h.labels.length, 0);
});

test('wide and polygon titles use the Data Centers entry contract and persistent shared domain', (t) => {
  const h = setup(t);
  h.markers.sync([h.records[0], { ...h.records[1], pointOnly: false }]);
  assert.equal(h.options.moving, false);
  assert.equal(h.options.solveIntervalMs, undefined);
  assert.equal(h.options.maxVisible, 24);
  for (const entry of h.labels) {
    const reference = createLocalInfrastructureOverlayEntry({
      id: entry.id,
      layerId: 'military-installations',
      position: entry.position,
      properties: { name: entry.title },
      priority: entry.priority,
      accent: entry.accent,
    });
    // Not interactive: an interactive entry is a card that takes the click
    // from an aircraft or vessel drawn under it. A click on the label box
    // finds the site through its painted box (labelAt).
    assert.deepEqual(entry, { ...reference, selected: false });
  }
  h.lifecycle.destroy(h.state.viewer);
});

test('labelAt finds the site whose label box was painted at a point, in CSS px', (t) => {
  const h = setup(t);
  h.markers.sync(h.records);
  const [first, second] = h.records.map((record) => record.id);
  h.boxes.set(first, { x: 100, y: 100, w: 80, h: 20 });
  h.boxes.set(second, { x: 300, y: 100, w: 60, h: 20 });
  assert.equal(h.markers.labelAt({ x: 120, y: 110 }), first);
  assert.equal(h.markers.labelAt({ x: 360, y: 120 }), second, 'edges count');
  assert.equal(h.markers.labelAt({ x: 250, y: 110 }), null, 'between boxes');
  assert.equal(h.markers.labelAt(null), null);
  assert.equal(h.markers.labelAt({ x: Number.NaN, y: 110 }), null);
  // A site no longer marked has no label to find, even with a stale box.
  h.markers.sync([h.records[1]]);
  assert.equal(h.markers.labelAt({ x: 120, y: 110 }), null);
  assert.equal(h.markers.labelAt({ x: 320, y: 110 }), second);
  // Nor does a layer that is off.
  h.state.enabled = false;
  assert.equal(h.markers.labelAt({ x: 320, y: 110 }), null);
  h.state.enabled = true;
  h.lifecycle.destroy(h.state.viewer);
});

test('selection promotes exactly one entry and deselection restores that same label', (t) => {
  const h = setup(t);
  h.markers.sync(h.records);
  const original = h.labels[0];
  h.state.selectedId = h.records[0].id;
  h.markers.sync(h.records);
  assert.equal(h.labels.length, 2);
  assert.equal(h.labels[0], original);
  assert.equal(original.variant, 'selected');
  assert.equal(h.labels.filter((e) => e.selected).length, 1);
  assert.equal(h.options.maxVisible, 23);
  h.state.selectedId = null;
  h.markers.sync(h.records);
  assert.equal(h.labels[0], original);
  assert.equal(original.variant, 'card');
  assert.equal(original.selected, false);
  assert.deepEqual(original.details, []);
  h.lifecycle.destroy(h.state.viewer);
});

test('Contacts can select a point outside the normal title cap or an unnamed polygon', (t) => {
  const h = setup(t);
  const records = Array.from({ length: 520 }, (_, i) => ({
    ...h.records[0],
    id: `site:${i}`,
    areaM2: 1000 - i,
  }));
  records.push({
    ...h.records[0],
    id: 'unnamed',
    name: 'Military area',
    namedArea: false,
    pointOnly: false,
  });
  for (const id of ['site:519', 'unnamed']) {
    h.state.selectedId = id;
    h.markers.sync(records);
    assert.equal(h.labels[0].id, id);
    assert.equal(h.labels[0].variant, 'selected');
    assert.equal(h.labels.filter((e) => e.selected).length, 1);
    assert.equal(h.labels.length, 512);
  }
  h.lifecycle.destroy(h.state.viewer);
});

test('[Visual-3] nearby duplicate-title OSM fragments deduplicate to one canonical label', (t) => {
  const h = setup(t);
  const records = [
    {
      ...h.records[0],
      id: 'way/edwards-main',
      name: 'Edwards Air Force Base',
      latitude: 34.905,
      longitude: -117.884,
      areaM2: 120_000_000,
    },
    {
      ...h.records[0],
      id: 'node/edwards-airfield',
      name: 'Edwards Air Force Base',
      latitude: 34.94,
      longitude: -117.81,
      areaM2: 5_000_000,
    },
    {
      ...h.records[0],
      id: 'way/vandenberg',
      name: 'Vandenberg Space Force Base',
      latitude: 34.742,
      longitude: -120.572,
      areaM2: 80_000_000,
    },
  ];
  h.markers.sync(records);
  assert.deepEqual(
    h.labels.map((e) => e.id),
    ['way/edwards-main', 'way/vandenberg'],
    'duplicate nearby Edwards Air Force Base fragment must be deduplicated to the largest canonical installation',
  );
  h.lifecycle.destroy(h.state.viewer);
});

test('badge presentation uses unified circular dark-glass badges and gates ambient labels to regional/close zoom', (t) => {
  const h = setup(t, {
    presentation: {
      markerStyle: 'badge',
      badgeDiscFill: '#0a0e12',
      cardStyle: 'glass',
      overlayOptions: {
        variant: 'label',
        paintLane: 'surface-marker',
        altitudeFadeStart: 120_000,
        altitudeFadeEnd: 240_000,
        maxDistance: 350_000,
      },
    },
  });
  const records = [
    {
      ...h.records[0],
      id: 'osm:airfield:1',
      name: 'Nellis AFB',
      class: 'airfield',
      areaM2: 50_000_000,
    },
    {
      ...h.records[1],
      id: 'osm:naval:2',
      name: 'Naval Base San Diego',
      class: 'naval_base',
      areaM2: 30_000_000,
    },
  ];
  h.markers.sync(records);
  const iconSet = [...h.draw.sets.values()].find((s) => s.kind === 'icons');
  assert.ok(iconSet, 'badge mode creates an icons draw set');
  assert.ok(
    iconSet.spec.drawOrder < 0,
    'installations stack below live contacts',
  );
  const airfieldItem = iconSet.items.get(namedPointId('osm:airfield:1'));
  assert.ok(airfieldItem.image?.svg?.includes('<circle'), 'macro dot svg');
  assert.ok(
    airfieldItem.imageLod?.near?.svg?.includes('#0a0e12'),
    'near LOD uses unified dark-glass circular badge',
  );
  // Ambient labels are gated to regional/close zoom (zero orbital label soup).
  assert.equal(h.labels[0].variant, 'label');
  assert.equal(h.labels[0].paintLane, 'surface-marker');
  assert.equal(h.labels[0].altitudeFadeEnd, 240_000);
  // Selecting an installation promotes its card to stay visible at any altitude.
  h.state.selectedId = 'osm:airfield:1';
  h.markers.sync(records);
  assert.equal(h.labels[0].variant, 'selected');
  assert.equal(h.labels[0].paintLane, 'selected');
  assert.equal(h.labels[0].altitudeFadeEnd, Number.POSITIVE_INFINITY);
  assert.equal(h.labels[1].variant, 'label');
  assert.equal(h.labels[1].altitudeFadeEnd, 240_000);
  h.lifecycle.destroy(h.state.viewer);
});

test('atlas installations follow the shared tiers: dot, stemmed dot, flat badge', (t) => {
  const h = setup(t, {
    capabilities: ['iconTrueSize'],
    presentation: {
      markerStyle: 'badge',
      badgeDiscFill: '#0a0e12',
      badgeAccent: '#f2b84b',
      badgeGlyphColor: '#ffe2a8',
      atlas: true,
    },
  });
  const records = [
    {
      ...h.records[0],
      id: 'osm:airfield:1',
      name: 'Nellis AFB',
      class: 'airfield',
      areaM2: 50_000_000,
    },
  ];
  const item = () =>
    [...h.draw.sets.values()]
      .find((s) => s.kind === 'icons')
      .items.get(namedPointId('osm:airfield:1'));
  const isBadge = (it) => it.image.svg.includes('fill="#0a0e12"');
  h.camera.pitch = -0.6;
  // 32 km (above the 25 km metro tier): the rimless dot, no stem, and never
  // the badge however near the site.
  h.camera.positionCartographic = { height: 32_000 };
  h.markers.sync(records);
  assert.equal(item().rotationMode, undefined);
  assert.equal(item().imageLod, undefined);
  assert.ok(!isBadge(item()));
  assert.ok(item().image.svg.includes('#f2b84b'));
  // 10 km (metro tier): the dot on a stem along the local vertical, once
  // the stem has grown.
  h.camera.positionCartographic = { height: 10_000 };
  h.camera.moveEnd.raiseEvent();
  h.frames(60);
  const metro = item();
  assert.equal(metro.rotationMode, 'axis');
  assert.equal(metro.anchor, 'center');
  assert.ok(!isBadge(metro));
  assert.ok(metro.image.svg.includes('<linearGradient'), 'a stem');
  assert.ok(
    metro.image.svg.includes('<radialGradient') &&
      metro.image.svg.includes('fill="#ffffff"'),
    'luminous radial-glow orb with bright inner pip',
  );
  assert.ok(metro.size[1] > metro.size[0] * 3);
  // Selected in the metro tier: the flat badge with focus brackets, never turned.
  h.state.selectedId = 'osm:airfield:1';
  h.markers.sync(records);
  assert.ok(isBadge(item()));
  assert.ok(item().image.svg.includes('stroke="#fff1c2"'), 'focus brackets');
  assert.equal(item().rotationMode, undefined);
  assert.equal(item().size[0], item().size[1]);
  h.state.selectedId = null;
  h.markers.sync(records);
  assert.equal(item().rotationMode, 'axis');
  // 1.5 km (street tier): the tactical badge flat on its ground point, once
  // the stem has sunk.
  h.camera.positionCartographic = { height: 1_500 };
  h.camera.moveEnd.raiseEvent();
  h.frames(60);
  const street = item();
  assert.ok(isBadge(street));
  assert.ok(street.image.svg.includes('stroke="#f2b84b"'));
  assert.equal(street.rotationMode, undefined, 'a glyph is never turned');
  assert.equal(street.alignedAxis, undefined);
  assert.equal(street.anchor, 'center');
  assert.equal(street.size[0], street.size[1], 'no stem');
  assert.ok(!street.image.svg.includes('<linearGradient'), 'no stem');
  // Back above the tier: the dot, its turn cleared.
  h.camera.positionCartographic = { height: 32_000 };
  h.camera.moveEnd.raiseEvent();
  h.frames(60);
  assert.equal(item().rotationMode, undefined);
  assert.ok(!isBadge(item()));
  h.lifecycle.destroy(h.state.viewer);
});

/** One airfield drawn by an atlas installations layer at `heightM`. */
function atlasAirfield(t, heightM) {
  const h = setup(t, {
    capabilities: ['iconTrueSize'],
    presentation: { markerStyle: 'badge', atlas: true },
  });
  h.camera.positionCartographic = { height: heightM };
  h.camera.pitch = -0.6;
  const records = [{ ...h.records[0], class: 'airfield' }];
  const set = () => [...h.draw.sets.values()].find((s) => s.kind === 'icons');
  const item = () => set().items.values().next().value;
  /** The drawn stem in CSS px: the sprite stands as tall above as below. */
  const stemPx = () => (item().size[1] - item().size[0]) / 2;
  return { h, records, set, item, stemPx };
}

test('atlas installations enabled straight into the metro tier grow their stems out of the ground', (t) => {
  const { h, records, set, item, stemPx } = atlasAirfield(t, 10_000);
  // No camera move after the first sync: the pin starts at the ground.
  h.markers.sync(records);
  const first = stemPx();
  const lengths = [first];
  for (let i = 0; i < 40; i++) {
    h.frames(1);
    lengths.push(stemPx());
  }
  const full = lengths.at(-1);
  assert.ok(full > 40, `a full stem: ${full} px`);
  assert.ok(first < full * 0.3, `starts near the ground: ${first} px`);
  for (let i = 1; i < lengths.length; i++) {
    assert.ok(lengths[i] >= lengths[i - 1], `frame ${i} never shrinks`);
    assert.ok(
      lengths[i] - lengths[i - 1] <= full * 0.25,
      `frame ${i} never jumps: ${lengths[i - 1]} -> ${lengths[i]} px`,
    );
  }
  assert.ok(lengths[15] >= full * 0.9, `eased in 250 ms: ${lengths[15]} px`);
  assert.equal(item().rotationMode, 'axis');
  // The ground point never moves: centred on it at every length.
  assert.equal(item().anchor, 'center');
  assert.ok(
    h.renderRequests.includes('installation-stems'),
    'it asked for frames while it grew',
  );
  // Settled: a still view asks for no frame and writes nothing.
  h.frames(30);
  h.renderRequests.length = 0;
  const writes = set().writes;
  h.frames(30);
  assert.deepEqual(h.renderRequests, []);
  assert.equal(set().writes, writes);
  h.lifecycle.destroy(h.state.viewer);
});

test('atlas installation stems sink into the ground before the street badge, with no cliff either way', (t) => {
  const { h, records, item, stemPx } = atlasAirfield(t, 8_000);
  h.markers.sync(records);
  h.frames(60);
  const full = stemPx();
  const isBadge = () => item().image.svg.includes('fill="#0a0e12"');
  const heights = [];
  for (let height = 8_000; height >= 1_200; height -= 25) heights.push(height);
  for (let height = 1_200; height <= 8_000; height += 25) heights.push(height);
  let previous = full;
  let wasBadge = false;
  let sawBadge = false;
  for (const height of heights) {
    h.camera.positionCartographic = { height };
    h.frames(1);
    const px = stemPx();
    const badge = isBadge();
    assert.ok(
      Math.abs(px - previous) <= full * 0.1,
      `no jump at ${height} m: ${previous} -> ${px} px`,
    );
    if (badge !== wasBadge)
      assert.equal(
        previous,
        0,
        `the badge changes on a flat stem (${height} m)`,
      );
    if (badge) {
      assert.equal(px, 0, 'a street badge has no stem');
      sawBadge = true;
    }
    wasBadge = badge;
    previous = px;
  }
  assert.equal(sawBadge, true, 'the sweep reached the street tier');
  h.frames(60);
  assert.equal(stemPx(), full, 'and the stem stands full again');
  h.lifecycle.destroy(h.state.viewer);
});

test('an atlas installation switched off and on again grows its stem from the ground', (t) => {
  const { h, records, stemPx } = atlasAirfield(t, 10_000);
  h.markers.sync(records);
  h.frames(60);
  const full = stemPx();
  h.markers.hide();
  h.markers.enable();
  h.markers.sync(records);
  assert.ok(stemPx() < full * 0.3, `restarts near the ground: ${stemPx()} px`);
  h.frames(60);
  assert.equal(stemPx(), full);
  h.lifecycle.destroy(h.state.viewer);
});

test('atlas badges keep the classic LOD without GPU icon extras (WebGL 1)', (t) => {
  const h = setup(t, {
    presentation: { markerStyle: 'badge', atlas: true },
  });
  h.camera.positionCartographic = { height: 10_000 };
  h.camera.pitch = -0.6;
  h.markers.sync([{ ...h.records[0], class: 'airfield' }]);
  h.camera.moveEnd.raiseEvent();
  const set = [...h.draw.sets.values()].find((s) => s.kind === 'icons');
  for (const item of set.items.values())
    assert.equal(item.rotationMode, undefined);
  h.lifecycle.destroy(h.state.viewer);
});

test('atlas installations that arrive in a waiting view grow from the ground, and a restyle of the same sites does not', (t) => {
  const { h, records, stemPx } = atlasAirfield(t, 10_000);
  // The layer is on and the view still for a second before its answer.
  h.markers.sync([]);
  h.frames(60);
  h.markers.sync(records);
  const arrived = stemPx();
  h.frames(60);
  const full = stemPx();
  assert.ok(full > 40);
  assert.ok(arrived < full * 0.3, `arrives near the ground: ${arrived} px`);
  // The same sites drawn again (a selection, a refresh) keep their stems.
  h.markers.sync(records);
  assert.equal(stemPx(), full);
  // Other sites where these were (a flight's arrival at another base).
  h.markers.sync([
    { ...records[0], id: 'osm:military:w99', name: 'Elsewhere' },
  ]);
  assert.ok(stemPx() < full * 0.3, `the new base grows too: ${stemPx()} px`);
  h.lifecycle.destroy(h.state.viewer);
});

test('atlas installation labels sit above the oblique orb and reset to ground badge offsets on selection', (t) => {
  const { h, records, item, stemPx } = atlasAirfield(t, 10_000);
  h.setX(600);
  h.markers.sync(records);
  h.frames(60);
  const full = stemPx();
  assert.ok(full >= 46, `expected full stem (~48 px): ${full}`);
  const label = h.labels.find((entry) => entry.id === records[0].id);
  assert.ok(label, 'label published');
  // Unselected oblique stem pushes label gapPx cleanly past the orb above the stem.
  assert.ok(
    label.gapPx >= 15 + full - 2,
    `unselected label gapPx (${label.gapPx}) should clear full stem (${full})`,
  );
  assert.ok(label.leaderOffsetPx >= full - 2);
  // Selecting drops the site to a ground-anchored focus badge and resets label offsets.
  h.state.selectedId = records[0].id;
  h.markers.sync(records);
  assert.equal(label.gapPx, 15);
  assert.equal(label.leaderOffsetPx, 0);
  assert.equal(item().show, true);
  // Even an unnamed record stays visible when selected so its focus badge renders.
  const unnamed = { ...records[0], namedArea: false };
  h.markers.sync([unnamed]);
  assert.equal(item().show, true);
  h.lifecycle.destroy(h.state.viewer);
});

/**
 * The layer's loader over tiles holding one piece of Fort Campbell (OSM
 * relation 130448) far from its label point, drawing through the real named
 * markers. `cards` is the selected card's place after every render, null
 * where none is drawn.
 */
function coldSelection(t, loadNames) {
  const h = setup(t);
  const id = 'osm:military:r130448';
  const piece = [
    [-87.5, 36.56],
    [-87.43, 36.56],
    [-87.43, 36.68],
    [-87.5, 36.68],
    [-87.5, 36.56],
  ];
  const tile = { west: -87.54, east: -87.4, south: 36.53, north: 36.7 };
  const source = createInstallationSource({
    loadNames,
    fetchImpl: async () => Response.json({ unavailable: true }),
    mapTiles: {
      clear() {},
      fetchBounds: async () => ({
        partial: false,
        tiles: [
          {
            military: [
              {
                id: 'ofm:12/1052/1599:1304483:0',
                kind: 'installation',
                class: 'military_land',
                name: 'Military area',
                longitude: -87.465,
                latitude: 36.62,
                footprint: piece,
                rings: [piece],
                featureKey: '1304483',
                tileEpsilon: 0.00002,
                tileBounds: tile,
                tileZoom: 12,
                outlineLines: [piece],
                validation: 'unreviewed',
                sources: [{ name: 'OpenStreetMap', id: 'tile:12/1052/1599' }],
              },
            ],
          },
        ],
      }),
    },
  });
  const cards = [];
  const card = () =>
    h.labels.find((entry) => entry.id === id && entry.selected)?.position ??
    null;
  const draw = () => {
    h.markers.sync(h.state.records);
    cards.push(card());
  };
  Object.assign(h.state, { records: [], recordById: new Map() });
  const ingestion = createIngestion({
    state: h.state,
    source,
    services: {
      render: { governorRequestRender() {} },
      ground: { resolveGroundFloorCellsBounded: async () => {} },
    },
    parts: {
      viewport: {
        loadArea: () => ({
          box: { west: -87.52, east: -87.42, south: 36.58, north: 36.66 },
          coverage: {},
        }),
        clearUnavailableRetry() {},
        scheduleUnavailableRetry() {},
      },
      rendering: { renderRecords: draw, warmInstallationFloors() {} },
    },
  });
  return {
    h,
    id,
    cards,
    load: () => ingestion.loadInstallations(),
    /** What a click on the polygon does to the markers. */
    select() {
      h.state.selectedId = id;
      draw();
    },
    record: () => h.state.recordById.get(id),
    settle: async () => {
      for (let i = 0; i < 40; i++) await Promise.resolve();
    },
  };
}

const samePoint = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z;

test('a polygon selected ahead of the names pack gets its card once, at the label point the pack gives it', async (t) => {
  const names = await loadMilitaryNames();
  const fort = names.byId.get('r130448');
  let release;
  const c = coldSelection(
    t,
    () => new Promise((resolve) => (release = resolve)),
  );
  await c.load();
  const cold = c.record();
  assert.equal(cold.markerPending, true);
  assert.ok(cold.footprints.length > 0, 'the outline is there to click');
  // Its own point is kilometres from where the pack will put it.
  assert.ok(Math.abs(cold.longitude - fort.longitude) > 0.05);

  c.select();
  assert.equal(c.h.state.selectedId, c.id, 'the selection holds');
  assert.equal(c.cards.at(-1), null, 'no card at the provisional point');
  assert.equal(c.h.labels.length, 0);

  release(names);
  await c.settle();
  assert.equal(c.record().name, 'Fort Campbell');
  assert.equal(c.h.state.selectedId, c.id);
  const drawn = c.cards.filter(Boolean);
  assert.ok(drawn.length >= 1, 'the card appears with the pack');
  const label = fromDegrees(fort.longitude, fort.latitude, 0);
  for (const position of drawn)
    assert.ok(samePoint(position, label), 'the card stands at the label point');
  // Once drawn it is not taken away again.
  assert.equal(c.cards.indexOf(drawn[0]), c.cards.length - drawn.length);
  c.h.state.abort.abort();
});

test('a polygon selected ahead of a names pack that cannot be read gets its card once, at its own point', async (t) => {
  let fail;
  const c = coldSelection(
    t,
    () => new Promise((_, reject) => (fail = reject)),
  );
  await c.load();
  const cold = c.record();
  assert.equal(cold.markerPending, true);

  c.select();
  assert.equal(c.cards.at(-1), null, 'no card while the pack may still load');

  fail(new Error('pack unavailable'));
  await c.settle();
  const settled = c.record();
  assert.equal(settled.markerPending, false);
  assert.equal(c.h.state.selectedId, c.id);
  const drawn = c.cards.filter(Boolean);
  assert.ok(drawn.length >= 1, 'the card appears once the pack has failed');
  const own = fromDegrees(cold.longitude, cold.latitude, 0);
  for (const position of drawn)
    assert.ok(samePoint(position, own), 'the card stands at its own point');
  assert.deepEqual(
    [settled.longitude, settled.latitude],
    [cold.longitude, cold.latitude],
  );
  assert.equal(c.cards.indexOf(drawn[0]), c.cards.length - drawn.length);
  c.h.state.abort.abort();
});
