import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ATLAS_BADGE_STEM_UNITS,
  ATLAS_STEM_LIMITS,
  atlasBadgeStemSvg,
  atlasGlowStemSvg,
  atlasPosePitch,
  atlasSpriteSize,
  atlasStemVariant,
  atlasUpAxis,
} from './atlasMarkers.js';
import { svgRasterPx } from '../render/cesium/gpuIcons.js';

const deg = (d) => (d * Math.PI) / 180;
const dataUrl = (svg) =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

test('atlasStemVariant shortens and drops stems with height and pitch', () => {
  assert.equal(atlasStemVariant(25_000, deg(-35)), 'full');
  assert.equal(atlasStemVariant(90_000, deg(-35)), 'short');
  assert.equal(atlasStemVariant(400_000, deg(-35)), 'none');
  assert.equal(atlasStemVariant(25_000, deg(-70)), 'short');
  assert.equal(atlasStemVariant(25_000, deg(-89)), 'none');
  // Height alone when the pitch is unknown.
  assert.equal(atlasStemVariant(25_000, Number.NaN), 'full');
  assert.equal(atlasStemVariant(Number.NaN, deg(-35)), 'none');
});

test('atlasStemVariant holds its variant inside the hysteresis bands', () => {
  const { shortAboveM, shortSteeperRad, pitchHysteresisRad } =
    ATLAS_STEM_LIMITS;
  const justAbove = shortAboveM * 1.05;
  const justBelow = shortAboveM * 0.95;
  assert.equal(atlasStemVariant(justAbove, deg(-35), 'full'), 'full');
  assert.equal(atlasStemVariant(justAbove, deg(-35), 'short'), 'short');
  assert.equal(atlasStemVariant(justBelow, deg(-35), 'short'), 'short');
  assert.equal(atlasStemVariant(justBelow, deg(-35), 'full'), 'full');
  const steeper = -(shortSteeperRad + pitchHysteresisRad / 2);
  assert.equal(atlasStemVariant(25_000, steeper, 'full'), 'full');
  assert.equal(atlasStemVariant(25_000, steeper, 'short'), 'short');
});

test('atlasPosePitch reads the pose pitch or derives it from its direction', () => {
  assert.equal(atlasPosePitch({ pitch: -0.5 }), -0.5);
  const position = { x: 7_000_000, y: 0, z: 0 };
  const down = atlasPosePitch({ position, direction: { x: -1, y: 0, z: 0 } });
  assert.ok(Math.abs(down + Math.PI / 2) < 1e-12);
  const level = atlasPosePitch({ position, direction: { x: 0, y: 1, z: 0 } });
  assert.ok(Math.abs(level) < 1e-12);
  assert.ok(Number.isNaN(atlasPosePitch({})));
});

test('atlasUpAxis is the frozen unit ellipsoid normal', () => {
  const axis = atlasUpAxis(-90, 35);
  assert.ok(Object.isFrozen(axis));
  assert.ok(Math.abs(Math.hypot(axis.x, axis.y, axis.z) - 1) < 1e-12);
  assert.ok(Math.abs(axis.x) < 1e-12);
  assert.ok(axis.y < 0 && axis.z > 0);
});

test('glow stem sprites are cached, rimless and rasterise within the atlas cap', () => {
  const full = atlasGlowStemSvg({ color: '#5cc8ff', stem: 'full' });
  assert.equal(full, atlasGlowStemSvg({ color: '#5cc8ff', stem: 'full' }));
  const short = atlasGlowStemSvg({ color: '#5cc8ff', stem: 'short' });
  const none = atlasGlowStemSvg({ color: '#5cc8ff', stem: 'none' });
  assert.ok(full.stemUnits > short.stemUnits && short.stemUnits > 0);
  assert.equal(none.stemUnits, 0);
  assert.deepEqual(atlasSpriteSize(none, 24), [24, 24]);
  assert.ok(atlasSpriteSize(full, 24)[1] > atlasSpriteSize(short, 24)[1]);
  for (const sprite of [full, short, none]) {
    assert.ok(Object.isFrozen(sprite) && Object.isFrozen(sprite.image));
    const px = svgRasterPx(dataUrl(sprite.image.svg));
    assert.ok(px > 0 && px <= 256, `raster ${px}`);
    // Rimless: no dark disc or outline behind the luminous head.
    assert.ok(!/fill="#0/.test(sprite.image.svg));
  }
  assert.ok(full.image.svg.includes('<linearGradient'));
  assert.ok(!none.image.svg.includes('<linearGradient'));
});

test('badge stem sprites carry the rim, a glyph and optional focus brackets', () => {
  const badge = atlasBadgeStemSvg({ rim: '#ffa07a' });
  assert.equal(badge.stemUnits, ATLAS_BADGE_STEM_UNITS);
  assert.ok(badge.image.svg.includes('stroke="#ffa07a"'));
  assert.ok(badge.image.svg.includes('stroke="#ffffff"'), 'white glyph');
  const active = atlasBadgeStemSvg({
    rim: '#ffd97a',
    brackets: true,
    stemUnits: 0,
  });
  assert.notEqual(active, badge);
  assert.equal(active.heightUnits, 48);
  assert.ok(active.image.svg.includes('stroke-linecap="round"'));
  assert.ok(!active.image.svg.includes('<linearGradient'));
  const px = svgRasterPx(dataUrl(badge.image.svg));
  assert.ok(px > 0 && px <= 256);
});
