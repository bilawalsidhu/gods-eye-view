import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  IDLE_CAMERA_COLOR,
  ROAD_AGENCY_CAMERA_COLOR,
  ROAD_AGENCY_SOURCE_KINDS,
  isRoadAgencyCamera,
} from '../layers/cctv/policy.js';

test('road-agency cameras are recognised by source kind, case-insensitively', () => {
  assert.equal(isRoadAgencyCamera({ sourceKind: 'txdot-its' }), true);
  assert.equal(isRoadAgencyCamera({ sourceKind: 'Colorado-COtrip' }), true);
  assert.equal(isRoadAgencyCamera({ sourceKind: 'alaska-511' }), true);
  for (const camera of [
    { sourceKind: 'municipal-webcam' },
    { sourceKind: 'usgs-hivis' },
    { sourceKind: 'seed' },
    { sourceKind: 'configured' },
    {},
    null,
  ])
    assert.equal(isRoadAgencyCamera(camera), false);
});

test('the road-agency tint is traffic-cone orange, distinct from the idle tint', () => {
  const [r, g, b, a] = ROAD_AGENCY_CAMERA_COLOR;
  assert.ok(r > 0.95 && g > 0.5 && g < 0.6 && b < 0.25, `${[r, g, b]}`);
  assert.equal(a, 0.92);
  assert.notDeepEqual(ROAD_AGENCY_CAMERA_COLOR, IDLE_CAMERA_COLOR);
});

test('every source kind the server packs emit is classified on purpose', () => {
  const dir = new URL('../../server/providers/cctv/', import.meta.url);
  const emitted = new Set();
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.js')) continue;
    const text = fs.readFileSync(path.join(dir.pathname, name), 'utf8');
    for (const match of text.matchAll(/sourceKind: '([a-z0-9-]+)'/g))
      emitted.add(match[1]);
    for (const match of text.matchAll(
      /export const [A-Z_]+_SOURCE_KIND = '([a-z0-9-]+)'/g,
    ))
      emitted.add(match[1]);
    // World camera policies are keyed by source kind; Québec picks its
    // kind per camera.
    for (const match of text.matchAll(/^  '([a-z0-9-]+)': \{$/gm))
      emitted.add(match[1]);
    for (const match of text.matchAll(/'(quebec-[a-z0-9-]+)'/g))
      emitted.add(match[1]);
  }
  assert.ok(emitted.size >= 30, `${emitted.size}`);
  // A new pack must be added to one list or the other, not left to chance.
  assert.deepEqual(
    [...emitted].filter((kind) => !ROAD_AGENCY_SOURCE_KINDS.has(kind)).sort(),
    [
      'mlit-river',
      'municipal-webcam',
      'quebec-montreal-osm',
      'quebec-webcam-link',
      'usgs-hivis',
    ],
  );
  for (const kind of ROAD_AGENCY_SOURCE_KINDS)
    assert.ok(emitted.has(kind), `${kind} is no longer emitted`);
});

test('cameras near a home anchor outrank the pack anchors under a cap', async () => {
  const { homeAnchors, prioritizeSources } =
    await import('../../server/providers/cctv/normalize.js');
  const downtown = [{ lat: 32.7767, lon: -96.797 }];
  const cameras = [
    // South of the core, so outside the home radius around Carrollton.
    { id: 'downtown-1', lat: 32.72, lon: -96.8 },
    { id: 'downtown-2', lat: 32.7, lon: -96.8 },
    { id: 'carrollton-far', lat: 32.99, lon: -96.9 },
    { id: 'carrollton-near', lat: 32.976, lon: -96.89 },
    { id: 'unplaced' },
  ];
  const ids = (list) => list.map(({ id }) => id);
  // Without a home anchor the downtown core wins the cap.
  assert.deepEqual(ids(prioritizeSources(cameras, 2, downtown, [])), [
    'downtown-1',
    'downtown-2',
  ]);
  const home = homeAnchors({ CCTV_HOME_ANCHORS: '32.9756,-96.8900' });
  assert.deepEqual(ids(prioritizeSources(cameras, 3, downtown, home)), [
    'carrollton-near',
    'carrollton-far',
    'downtown-1',
  ]);
  // A home anchor far from every camera changes nothing.
  assert.deepEqual(
    ids(
      prioritizeSources(cameras, 2, downtown, [{ lat: 61.58, lon: -149.44 }]),
    ),
    ['downtown-1', 'downtown-2'],
  );
  assert.deepEqual(
    homeAnchors({
      CCTV_HOME_ANCHORS:
        ' 32.9756 , -96.89 ;39.5186,-104.7614;bad;95,0;1,2,3;;',
    }),
    [
      { lat: 32.9756, lon: -96.89 },
      { lat: 39.5186, lon: -104.7614 },
    ],
  );
  assert.deepEqual(homeAnchors({}), []);
});
