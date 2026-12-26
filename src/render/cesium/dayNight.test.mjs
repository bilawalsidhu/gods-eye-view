import assert from 'node:assert/strict';
import test from 'node:test';
import GlobeFS from '@cesium/engine/Source/Shaders/GlobeFS.js';
import {
  BLEND_FAR_M,
  BLEND_NEAR_M,
  GLOBE_SHADER_EDITS,
  NIGHT_FLOOR,
  editGlobeShader,
  skyExposure,
  tilesFade,
} from './dayNight.js';

test("every shading edit matches the installed Cesium's GlobeFS", () => {
  for (const [from] of GLOBE_SHADER_EDITS) {
    const found =
      typeof from === 'string' ? GlobeFS.includes(from) : from.test(GlobeFS);
    if (from instanceof RegExp) from.lastIndex = 0;
    assert.ok(found, `GlobeFS no longer has: ${String(from).slice(0, 80)}`);
  }
  const { text, applied } = editGlobeShader(GlobeFS);
  assert.equal(applied, GLOBE_SHADER_EDITS.length);
  // Cesium's 30% night floor and its fade to daylight up close are gone.
  assert.ok(!text.includes('* 5.0 + 0.3, 0.0, 1.0)'));
  assert.ok(!text.includes('mix(1.0, diffuseIntensity, fade)'));
  assert.ok(text.includes(`+ ${NIGHT_FLOOR.toFixed(3)}, 0.0, 1.0)`));
  // Both lighting paths take the day/night layer alphas.
  assert.ok(
    !text.includes(
      '#if defined(APPLY_DAY_NIGHT_ALPHA) && defined(ENABLE_DAYNIGHT_SHADING)\n',
    ),
  );
  // Editing twice changes nothing more.
  assert.equal(editGlobeShader(text).text, text);
});

test('the tiles fade out between the blend heights, smoothly', () => {
  assert.equal(tilesFade(0), 1);
  assert.equal(tilesFade(BLEND_NEAR_M), 1);
  assert.equal(tilesFade(BLEND_FAR_M), 0);
  assert.equal(tilesFade(40_000_000), 0);
  assert.equal(tilesFade((BLEND_NEAR_M + BLEND_FAR_M) / 2), 0.5);
  let last = 1;
  for (let h = BLEND_NEAR_M; h <= BLEND_FAR_M; h += 100_000) {
    const fade = tilesFade(h);
    assert.ok(fade <= last, `fade rose at ${h} m`);
    last = fade;
  }
});

test('the sky dims with the Sun or the sunlit Earth in view', () => {
  const view = { halfFov: 0.5, earthRadius: 0.2, earthAngle: 2.5, sunUp: 0 };
  // Nothing bright in view: the sky as set.
  assert.equal(skyExposure({ ...view, sunAngle: Math.PI }), 1);
  // The Sun at the centre: the strongest dimming.
  assert.ok(Math.abs(skyExposure({ ...view, sunAngle: 0 }) - 0.15) < 1e-9);
  // The night side filling the view does not dim it ...
  const night = { ...view, earthRadius: 0.6, earthAngle: 0, sunAngle: Math.PI };
  assert.equal(skyExposure({ ...night, sunUp: -0.5 }), 1);
  // ... the day side does.
  assert.ok(skyExposure({ ...night, sunUp: 0.9 }) < 0.5);
});
