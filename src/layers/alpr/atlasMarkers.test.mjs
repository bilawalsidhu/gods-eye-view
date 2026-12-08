import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALPR_ATLAS_WIDTH_PX,
  alprAtlasSprites,
  alprMarkers,
  createAlprMarkerSet,
} from './markerState.js';
import { hexRgbTriple, paintDirectionWedge } from './visuals.js';
import { stemScreenAngle } from './overlay.js';
import { fromDegrees } from '../../geo/index.js';
import { fakeDrawPort } from '../../testSupport/fakeDrawPort.mjs';

const ATLAS = { accent: '#ff8a73', selectedAccent: '#ffd97a' };

function markerHarness(options, { gpuLod = true } = {}) {
  const drawPort = fakeDrawPort();
  const markers = createAlprMarkerSet(options);
  markers.attach(drawPort.icons({ id: 'alpr:atlas:markers' }), { gpuLod });
  const set = drawPort.set('alpr:atlas:markers');
  const record = { id: 'alpr:1', latitude: 35.1, longitude: -89.85 };
  const carrier = markers.add(record.id);
  const marker = alprMarkers.write(carrier);
  marker.record = record;
  marker.position = fromDegrees(record.longitude, record.latitude, 90);
  marker.clamped = false;
  markers.flush();
  return { markers, set, carrier, marker };
}

test('atlas ALPR markers stand stemmed heads that swap to badges on the GPU', () => {
  const { set } = markerHarness({ atlas: ATLAS });
  const item = set.items.get('alpr:1');
  const sprites = alprAtlasSprites(ATLAS).stemmed;
  assert.equal(item.image, sprites.far.image);
  assert.equal(item.imageLod.near, sprites.near.image);
  // Centred on the ground point, which the symmetric sprite turns about.
  assert.equal(item.anchor, 'center');
  assert.equal(item.rotationMode, 'axis');
  assert.equal(item.size[0], ALPR_ATLAS_WIDTH_PX);
  assert.ok(item.size[1] > item.size[0] * 2);
  // The sprite's lower half is empty: the head and stem stand above its centre.
  assert.equal(sprites.near.heightUnits, 2 * (24 + sprites.near.stemUnits));
  // The far head and the near badge share the sprite geometry, so the swap
  // keeps the stem where it is.
  assert.equal(sprites.far.heightUnits, sprites.near.heightUnits);
  assert.ok(sprites.near.image.svg.includes('stroke="#ff8a73"'));
  const { x, y, z } = item.alignedAxis;
  assert.ok(Math.abs(Math.hypot(x, y, z) - 1) < 1e-9);
});

test('atlas ALPR markers draw flat in straight-down views and redraw once', () => {
  const { markers, set } = markerHarness({ atlas: ATLAS });
  const writes = set.writes;
  assert.equal(markers.setStemmed(true), false, 'already stemmed');
  assert.equal(markers.setStemmed(false), true);
  markers.flush();
  const item = set.items.get('alpr:1');
  assert.equal(item.rotationMode, undefined);
  assert.equal(item.size[0], item.size[1]);
  assert.equal(set.writes, writes + 1);
  markers.flush();
  assert.equal(set.writes, writes + 1, 'an unchanged flush writes nothing');
});

test('the selected atlas ALPR marker carries the focus accent and brackets', () => {
  const { markers, set, carrier, marker } = markerHarness({ atlas: ATLAS });
  marker.selected = true;
  markers.changed(carrier);
  markers.flush();
  const item = set.items.get('alpr:1');
  assert.ok(item.image.svg.includes('stroke="#ffd97a"'));
  assert.ok(item.image.svg.includes('stroke-linecap="round"'));
  assert.equal(item.imageLod, undefined);
  assert.deepEqual(markers.atlasAccents, ATLAS);
});

test('atlas ALPR markers keep the classic artwork without GPU icon extras (WebGL 1)', () => {
  const { markers, set } = markerHarness({ atlas: ATLAS }, { gpuLod: false });
  const item = set.items.get('alpr:1');
  assert.equal(item.rotationMode, undefined);
  assert.equal(typeof item.image, 'string');
  assert.equal(markers.atlas, null);
  assert.equal(markers.atlasAccents, null);
  assert.equal(markers.setStemmed(false), false);
});

test('without an atlas presentation ALPR markers keep the classic artwork', () => {
  const { markers, set } = markerHarness();
  const item = set.items.get('alpr:1');
  assert.equal(item.anchor, undefined);
  assert.equal(markers.atlas, null);
  assert.equal(markers.atlasAccents, null);
  assert.equal(markers.setStemmed(false), false);
});

test('stemScreenAngle follows the projected vertical and wedges take the accent', () => {
  const anchor = fromDegrees(-89.85, 35.1, 0);
  const origin = { x: 100, y: 200 };
  const record = { latitude: 35.1, longitude: -89.85 };
  // Up projects straight up the screen: no turn.
  assert.equal(
    stemScreenAngle(
      { project: () => ({ x: 100, y: 180 }) },
      anchor,
      origin,
      record,
    ),
    0,
  );
  // Up projects to the right: a quarter turn clockwise.
  const right = stemScreenAngle(
    { project: () => ({ x: 120, y: 200 }) },
    anchor,
    origin,
    record,
  );
  assert.ok(Math.abs(right - Math.PI / 2) < 1e-9);
  // Straight down: the vertical projects to a point and the sprite stays upright.
  assert.equal(
    stemScreenAngle(
      { project: () => ({ x: 100, y: 200 }) },
      anchor,
      origin,
      record,
    ),
    0,
  );
  assert.equal(hexRgbTriple('#ff8a73'), '255, 138, 115');
  assert.equal(hexRgbTriple('nope'), null);
  const styles = [];
  const ctx = {
    createLinearGradient: () => ({
      addColorStop: (_stop, color) => styles.push(color),
    }),
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() {},
    stroke() {},
    set strokeStyle(value) {
      styles.push(value);
    },
  };
  paintDirectionWedge(ctx, origin, origin, origin, false, '255, 138, 115');
  assert.ok(styles.some((color) => color.includes('255, 138, 115')));
  assert.ok(!styles.some((color) => color.includes('82, 212, 255')));
});
