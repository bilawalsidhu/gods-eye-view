import test from 'node:test';
import assert from 'node:assert/strict';
import { createImportedDrawing } from './geoImportPins.js';
import { readGeoJsonFeatures } from './geoImportFeatures.js';
import { bindFakeGroundRenderer } from '../testSupport/fakeGroundRenderer.mjs';
import { fromDegrees, toLonLatH } from '../geo/ellipsoid.js';

const FEATURES = [
  {
    kind: 'pin',
    name: 'tower',
    lon: 1,
    lat: 2,
    height: 0,
    mode: 'absolute',
    image: 'blob:icon',
    size: [32, 32],
    scale: 1.5,
    color: [1, 0, 0, 1],
    course: 90,
    pixelOffset: { x: 0, y: -16 },
    scaleByDistance: { near: 1, nearValue: 1, far: 2, farValue: 0.1 },
    offsetScalesByDistance: true,
  },
  { kind: 'pin', lon: 3, lat: 4, height: 0, mode: 'clamp', image: null },
  {
    kind: 'line',
    name: 'walk',
    coords: [
      [1, 2, 50],
      [3, 4, 50],
    ],
    mode: 'draped',
    color: [1, 1, 0, 1],
    width: 6,
  },
  {
    kind: 'polygon',
    rings: [
      [
        [0, 0, 200],
        [1, 0, 200],
        [1, 1, 200],
      ],
    ],
    clamp: false,
    extrude: true,
    fill: [1, 0, 0, 0.8],
    outline: [0, 0, 0, 1],
    outlineWidth: 2,
  },
  {
    kind: 'wall',
    coords: [
      [1, 2, 150],
      [3, 4, 150],
    ],
    fill: [0, 1, 0, 0.5],
    outline: [0, 1, 0, 1],
  },
  {
    kind: 'overlay',
    rect: { west: 0, south: 0, east: 1, north: 1 },
    rotation: 0.3,
    image: 'blob:overlay',
  },
];

/** A drawing of `features` on a renderer double. */
function drawn(features = FEATURES) {
  const viewer = {};
  const ground = bindFakeGroundRenderer(viewer);
  const drawing = createImportedDrawing(viewer, features);
  drawing.mount();
  const items = (kind) => [
    ...ground.draw.set(drawing.ids[kind]).items.values(),
  ];
  return { ground, drawing, items };
}

test('pins draw as icons with the look their file gave them', (t) => {
  const { ground, drawing, items } = drawn();
  t.after(ground.unbind);
  const [pin, ...others] = items('icons');
  assert.deepEqual(drawing.items().icons, [pin], 'what it hands the set');
  assert.equal(others.length, 0, 'a pin with no icon draws nothing');
  assert.deepEqual(pin.pos, { lon: 1, lat: 2, height: 0 });
  assert.equal(pin.height, 'absolute');
  assert.deepEqual(
    [pin.image, pin.size, pin.scale, pin.color],
    ['blob:icon', [32, 32], 1.5, [1, 0, 0, 1]],
  );
  // As Cesium's KML icon: turned by its heading from the Earth's axis.
  assert.deepEqual(
    [pin.rotationMode, pin.alignedAxis, pin.rotation],
    ['axis', { x: 0, y: 0, z: 1 }, -Math.PI / 2],
  );
  assert.deepEqual(pin.pixelOffset, { x: 0, y: -16 });
  assert.equal(pin.offsetScalesByDistance, true);
  assert.equal(pin.scaleByDistance.farValue, 0.1);
  assert.equal(pin.disableDepthTest, undefined, 'at its own height');
  assert.deepEqual(pin.meta, { name: 'tower' });
});

test('paths, polygons, walls and overlays draw as lines and shapes', (t) => {
  const { ground, items } = drawn();
  t.after(ground.unbind);
  const [line] = items('lines');
  assert.equal(line.mode, 'draped');
  assert.equal(line.widthPx, 6);
  assert.deepEqual(line.style, { kind: 'solid', color: [1, 1, 0, 1] });
  assert.ok(
    line.positions.every((p) => Math.abs(toLonLatH(p).height) < 1e-6),
    'draped from the surface',
  );
  const [polygon, wall, overlay] = items('shapes');
  assert.equal(polygon.geometry.perPositionHeight, true);
  assert.equal(polygon.extrudeHeight, 0, 'down to the ellipsoid');
  assert.deepEqual(polygon.outline, [0, 0, 0, 1]);
  assert.equal(polygon.outlineWidth, 2);
  assert.equal(polygon.lit, true);
  assert.equal(polygon.height, undefined);
  assert.equal(wall.geometry.kind, 'wall');
  assert.deepEqual(wall.geometry.positions[0], { lon: 1, lat: 2, height: 150 });
  assert.equal(overlay.geometry.kind, 'rectangle');
  assert.equal(overlay.geometry.rotation, 0.3);
  assert.deepEqual(overlay.fill, { image: 'blob:overlay' });
  assert.equal(overlay.height, 'clampGround');
});

test('destroying a file takes its sets with it', (t) => {
  const { ground, drawing } = drawn();
  t.after(ground.unbind);
  drawing.destroy();
  assert.equal(ground.liveSets().length, 0);
  assert.deepEqual(drawing.items(), { icons: [], lines: [], shapes: [] });
});

test('hiding a file hides its sets', (t) => {
  const { ground, drawing } = drawn();
  t.after(ground.unbind);
  drawing.show = false;
  for (const id of Object.values(drawing.ids))
    assert.equal(ground.draw.set(id).show, false);
  drawing.show = true;

  assert.equal(ground.draw.set(drawing.ids.icons).show, true);
});

test('a ground pin on the bare ellipsoid stands at 0, not on its sagging tiles', async (t) => {
  const pin = { kind: 'pin', lon: 1, lat: 2, height: 0, mode: 'clamp' };
  for (const [source, sag, expected] of [
    ['ellipsoid', -46000, 0],
    ['ellipsoid', -500, 0],
    ['terrain', -30, -30],
    ['terrain', -4000, -4000],
  ]) {
    const { ground, drawing } = drawn([
      { ...pin, image: 'blob:icon' },
      { ...pin, lon: 3, image: 'blob:icon' },
    ]);
    t.after(ground.unbind);
    ground.globe.terrain = () => sag;
    const probes = [];
    ground.renderer.query.sampleHeight = async (points) => {
      probes.push(points);
      return points.map(() => ({ height: 0, source }));
    };
    await drawing.refreshGround();
    assert.deepEqual(
      drawing.items().icons.map((i) => i.pos.height),
      [expected, expected],
      `${source} ${sag}`,
    );
    assert.equal(probes.length, 2, 'asked once for the file, both ways');
    assert.deepEqual(probes[0], [{ lon: 1, lat: 2 }]);
    drawing.destroy();
  }
});

test('the ellipsoid is asked about once for each surface', async (t) => {
  const pin = { kind: 'pin', lon: 1, lat: 2, height: 0, mode: 'clamp' };
  const { ground, drawing } = drawn([{ ...pin, image: 'blob:icon' }]);
  t.after(ground.unbind);
  let version = 1;
  ground.renderer.globe.surfaceVersion = () => version;
  ground.globe.terrain = () => -30;
  let asked = 0;
  ground.renderer.query.sampleHeight = async (points) => {
    asked += 1;
    return points.map(() => ({ height: -30, source: 'terrain' }));
  };
  await drawing.refreshGround();
  await drawing.refreshGround();
  assert.equal(asked, 2, 'one probe, both ways, for the first surface');
  version = 2;
  await drawing.refreshGround();
  assert.equal(asked, 4, 'and again for the next');
  assert.equal(drawing.items().icons[0].pos.height, -30);
});

/**
 * `count` clamp pins in view over a mesh (the globe hidden), the mesh
 * standing `mesh` metres up, and each clamp query the port was asked.
 */
function overMesh(t, count, mesh = 120) {
  const pins = Array.from({ length: count }, (_, i) => ({
    kind: 'pin',
    lon: 1 + i * 0.001,
    lat: 2,
    height: 0,
    mode: 'clamp',
    image: 'blob:icon',
  }));
  const { ground, drawing } = drawn(pins);
  t.after(ground.unbind);
  ground.capabilities.add('sampleHeight');
  ground.globe.show = false;
  ground.globe.terrain = () => 5;
  ground.renderer.query.sampleHeight = async (points) =>
    points.map(() => ({ height: 5, source: 'terrain' }));
  ground.renderer.camera.viewRectangle = () => ({
    west: 0,
    south: 0,
    east: 3,
    north: 3,
  });
  const surface = { version: 1, mesh };
  ground.renderer.globe.surfaceVersion = () => surface.version;
  const clamps = [];
  /** Told of each clamp query as it is asked, before it answers. */
  let onAsk = () => {};
  ground.renderer.query.clampToSurface = async (positions) => {
    clamps.push(positions.length);
    await onAsk(clamps.length);
    return positions.map((p) => {
      const { lon, lat } = toLonLatH(p);
      return fromDegrees(lon, lat, surface.mesh);
    });
  };
  const heights = () =>
    drawing.items().icons.map((i) => Math.round(i.pos.height * 1e3) / 1e3);
  return {
    drawing,
    surface,
    clamps,
    heights,
    /** Call `next(n)` as the nth query is asked; it answers after. */
    onAsk(next) {
      onAsk = next;
    },
  };
}

test('pins over a mesh are clamped 32 at a time, and once for each surface', async (t) => {
  const mesh = overMesh(t, 100);
  await mesh.drawing.refreshGround();
  assert.deepEqual(mesh.clamps, [32, 32, 32, 4]);
  assert.ok(mesh.heights().every((h) => h === 120));
  // The camera stops again over the same surface: the finest tiles there
  // would answer the same heights, so none is asked.
  await mesh.drawing.refreshGround();
  assert.equal(mesh.clamps.length, 4);
  assert.ok(mesh.heights().every((h) => h === 120));
  // Another surface: every pin is clamped to it.
  mesh.surface.version = 2;
  mesh.surface.mesh = 80;
  await mesh.drawing.refreshGround();
  assert.deepEqual(mesh.clamps.slice(4), [32, 32, 32, 4]);
  assert.ok(mesh.heights().every((h) => h === 80));
});

test('pins over a mesh are clamped every time when the renderer cannot name its surface', async (t) => {
  const mesh = overMesh(t, 3);
  mesh.surface.version = undefined;
  await mesh.drawing.refreshGround();
  mesh.surface.mesh = 90;
  await mesh.drawing.refreshGround();
  assert.deepEqual(mesh.clamps, [3, 3]);
  assert.deepEqual(mesh.heights(), [90, 90, 90]);
});

test('a placement stopped between two clamp queries keeps none of their heights', async (t) => {
  const mesh = overMesh(t, 40);
  const controller = new AbortController();
  // The first 32 answered; stopped while the last 8 are being clamped.
  mesh.onAsk((n) => {
    if (n === 2) controller.abort();
  });
  await assert.rejects(
    mesh.drawing.refreshGround(controller.signal),
    (err) => err.name === 'AbortError',
  );
  mesh.onAsk(() => {});
  assert.deepEqual(mesh.clamps, [32, 8]);
  // The next stop on the same surface clamps every pin, the first 32 too.
  await mesh.drawing.refreshGround();
  assert.deepEqual(mesh.clamps, [32, 8, 32, 8]);
  assert.ok(mesh.heights().every((h) => h === 120));
});

test('nothing draws after destroy, and an overlay without bounds draws nowhere', async (t) => {
  const { ground, drawing } = drawn([
    { kind: 'pin', lon: 1, lat: 2, height: 0, mode: 'clamp', image: 'b' },
    { kind: 'overlay', rect: null, color: [1, 1, 1, 1] },
  ]);
  t.after(ground.unbind);
  assert.equal(ground.draw.set(drawing.ids.shapes), undefined, 'no shapes');
  assert.equal(drawing.points().length, 1, 'framed by its pin alone');
  const pending = drawing.refreshGround();
  drawing.destroy();
  await pending;
  drawing.mount();
  await drawing.refreshGround();
  assert.equal(ground.liveSets().length, 0);
  assert.deepEqual(drawing.items(), { icons: [], lines: [], shapes: [] });
});

test('a turned overlay across the antimeridian frames there', (t) => {
  const { ground, drawing } = drawn([
    {
      kind: 'overlay',
      rect: { west: 179, south: -1, east: -179, north: 1 },
      rotation: Math.PI / 4,
      color: [1, 1, 1, 1],
    },
  ]);
  t.after(ground.unbind);
  const points = drawing.points();
  assert.equal(points.length, 4);
  for (const [lon, lat] of points) {
    assert.ok(Math.abs(lat) < 2, `latitude ${lat}`);
    assert.ok(Math.abs(lon) > 178 && Math.abs(lon) <= 180, `longitude ${lon}`);
  }
});

test('a KML file mixing a headed hot-spot pin with a headed plain pin mounts on WebGL 2, in either order', async () => {
  const [
    { Window },
    Cesium,
    { createCesiumDraw },
    { readKmlFeatures },
    { fakeDrawScene },
  ] = await Promise.all([
    import('happy-dom'),
    import('cesium'),
    import('../render/cesium/draw.js'),
    import('./geoImportFeatures.js'),
    import('../testSupport/fakeDrawScene.mjs'),
  ]);
  const { DOMParser } = new Window();
  const placemark = (hotSpot) =>
    '<Placemark><Style><IconStyle><heading>90</heading>' +
    '<Icon><href>data:image/png;base64,AAAA</href></Icon>' +
    (hotSpot
      ? '<hotSpot x="0.5" y="0" xunits="fraction" yunits="fraction"/>'
      : '') +
    '</IconStyle></Style><Point><coordinates>1,2,0</coordinates></Point></Placemark>';
  for (const order of [
    [true, false],
    [false, true],
  ]) {
    const doc = new DOMParser().parseFromString(
      '<?xml version="1.0" encoding="UTF-8"?>' +
        '<kml xmlns="http://www.opengis.net/kml/2.2"><Document>' +
        order.map(placemark).join('') +
        '</Document></kml>',
      'application/xml',
    );
    const { features } = readKmlFeatures(doc);
    assert.equal(features.length, 2);
    // A WebGL 2 scene (GPU icon extras), drawn through the Cesium draw port.
    const scene = fakeDrawScene();
    const { port } = createCesiumDraw({
      scene,
      report: (error) => assert.fail(error),
    });
    const viewer = {};
    bindFakeGroundRenderer(viewer, { draw: port });
    const drawing = createImportedDrawing(viewer, features);
    assert.doesNotThrow(() => drawing.mount(), `order ${order}`);
    const icons = scene.added.filter(
      (host) => host instanceof Cesium.BillboardCollection,
    );
    assert.equal(icons.length, 1, 'both pins stay billboards, together');
    assert.equal(icons[0].length, 2);
  }
});

test('a KML file with more distinct icons than the GPU atlas holds and one headed pin mounts as billboards', async () => {
  const [
    { Window },
    Cesium,
    { createCesiumDraw },
    { readKmlFeatures },
    { fakeDrawScene },
    { MAX_ICON_SLOTS },
  ] = await Promise.all([
    import('happy-dom'),
    import('cesium'),
    import('../render/cesium/draw.js'),
    import('./geoImportFeatures.js'),
    import('../testSupport/fakeDrawScene.mjs'),
    import('./iconAtlas.js'),
  ]);
  const { DOMParser } = new Window();
  const count = MAX_ICON_SLOTS + 1;
  const placemarks = Array.from(
    { length: count },
    (_, i) =>
      '<Placemark><Style><IconStyle>' +
      (i === 0 ? '<heading>90</heading>' : '') +
      `<Icon><href>https://example.test/pin-${i}.gif</href></Icon>` +
      `</IconStyle></Style><Point><coordinates>${i * 0.01},2,0</coordinates></Point></Placemark>`,
  ).join('');
  const doc = new DOMParser().parseFromString(
    '<?xml version="1.0" encoding="UTF-8"?>' +
      `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>${placemarks}</Document></kml>`,
    'application/xml',
  );
  const { features } = readKmlFeatures(doc);
  assert.equal(features.length, count);
  const scene = fakeDrawScene();
  const { port } = createCesiumDraw({
    scene,
    report: (error) => assert.fail(error),
  });
  const viewer = {};
  bindFakeGroundRenderer(viewer, { draw: port });
  const drawing = createImportedDrawing(viewer, features);
  assert.doesNotThrow(() => drawing.mount());
  const icons = scene.added.filter(
    (host) => host instanceof Cesium.BillboardCollection,
  );
  assert.equal(icons.length, 1, 'the headed pin keeps the set on billboards');
  assert.equal(icons[0].length, count);
});

test('a MultiPolygon feature is one entry with its whole geometry', () => {
  const square = (x) => [
    [
      [x, 0],
      [x + 1, 0],
      [x + 1, 1],
      [x, 0],
    ],
  ];
  const { features } = readGeoJsonFeatures(
    {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { name: 'Twin' },
          geometry: {
            type: 'MultiPolygon',
            coordinates: [square(0), square(5)],
          },
        },
        {
          type: 'Feature',
          properties: {},
          geometry: { type: 'Point', coordinates: [3, 4] },
        },
      ],
    },
    '#39d0ff',
  );
  const drawing = createImportedDrawing({}, features);
  const list = drawing.features();
  assert.equal(list.length, 2);
  assert.equal(list[0].kind, 'polygon');
  assert.equal(list[0].name, 'Twin');
  assert.equal(list[0].geometry.type, 'MultiPolygon');
  assert.equal(list[0].geometry.coordinates.length, 2);
  assert.deepEqual(list[0].geometry.coordinates[1], square(5));
  assert.equal(list[1].kind, 'point');
  assert.equal(list[1].name, null);
  assert.deepEqual(list[1].geometry, { type: 'Point', coordinates: [3, 4] });
  assert.equal(drawing.featureOfItem('s0'), 0);
  assert.equal(drawing.featureOfItem('s1'), 0);
  assert.equal(drawing.featureOfItem('p2'), 1);
  assert.equal(drawing.featureOfItem('s9'), null);
});

test('a KML placemark is one entry; overlays are not areas', () => {
  const drawing = createImportedDrawing({}, [
    { ...FEATURES[2], source: 0 },
    { ...FEATURES[3], source: 1 },
    { ...FEATURES[5], source: 2 },
  ]);
  const list = drawing.features();
  assert.deepEqual(
    list.map((f) => [f.index, f.kind, f.geometry.type]),
    [
      [0, 'line', 'LineString'],
      [1, 'polygon', 'Polygon'],
    ],
  );
  assert.deepEqual(list[1].geometry.coordinates[0][0], [0, 0]);
  assert.equal(drawing.featureOfItem('s2'), null);
});
