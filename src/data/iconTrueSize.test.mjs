import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ICON_SMOOTH_MAX_K_PX,
  VIEW_GLYPH_FADE_MIN_PX,
  VIEW_GLYPH_FADE_MAX_PX,
  MODEL_HANDOFF_MIN_PREWARM_PX,
  MODEL_HANDOFF_MIN_ADD_PX,
  MODEL_HANDOFF_MIN_KEEP_PX,
  MODEL_HANDOFF_MAX_BOOST,
  MODEL_DISSOLVE_MS,
  MODEL_DISSOLVE_SHAPE_CHANGE_MS,
  iconSmoothMax,
  iconTrueSizePx,
  iconDrawnPx,
  iconModelHandoffThresholds,
  iconModelMatchMinPixelSize,
  iconTrueSizeTintMix,
  iconViewGlyphWeight,
  iconDissolveAlpha,
  iconDissolveReverse,
  iconNearFarScale,
  wallClockSeconds,
  cssMetersPerPixel,
  modelHandoffRangeM,
} from './iconTrueSize.js';
import { modelDrawnScale } from './modelVisualAnchor.js';

test('iconSmoothMax is exact outside the smoothing band and C1 monotonic inside it', () => {
  const k = ICON_SMOOTH_MAX_K_PX;
  // Exact equality whenever |a - b| >= k.
  assert.equal(iconSmoothMax(40, 20, k), 40);
  assert.equal(iconSmoothMax(40, 32, k), 40);
  assert.equal(iconSmoothMax(40, 48, k), 48);
  assert.equal(iconSmoothMax(40, 70, k), 70);
  // Gentle +k/4 knee at a === b.
  assert.equal(iconSmoothMax(40, 40, k), 40 + k / 4);
  // Monotonic as true size grows while symbolic size also grows (zooming in).
  let prev = 0;
  for (let d = 10_000; d >= 200; d -= 50) {
    const sym = 20 * (0.5 + 2.5 * Math.max(0, 1 - (d - 1000) / 8_000_000));
    const mpp = d / 1200;
    const drawn = iconDrawnPx(sym, 82.5, mpp, k);
    assert.ok(
      drawn >= prev - 1e-12,
      `drawn size must never shrink zooming in: d=${d}, prev=${prev}, drawn=${drawn}`,
    );
    prev = drawn;
  }
});

test('model handoff thresholds prewarm early, swap crisp at symPx, and finish tint/plane before addPx', () => {
  assert.equal(MODEL_DISSOLVE_SHAPE_CHANGE_MS, 260);
  for (const symPx of [14, 18, 20, 24, 30, 37, 38]) {
    const { prewarmPx, addPx, keepPx } = iconModelHandoffThresholds(symPx);
    assert.ok(prewarmPx >= MODEL_HANDOFF_MIN_PREWARM_PX);
    assert.ok(addPx >= MODEL_HANDOFF_MIN_ADD_PX);
    assert.ok(keepPx >= MODEL_HANDOFF_MIN_KEEP_PX);
    assert.ok(prewarmPx <= keepPx, 'prewarm admits before keep floor');
    assert.ok(addPx > keepPx, 'hysteresis prevents flicker');
    // At addPx, sprite drawn size is at most symPx + 2 (crisp on Retina).
    if (symPx >= MODEL_HANDOFF_MIN_ADD_PX) {
      assert.equal(
        iconSmoothMax(symPx, addPx),
        symPx + ICON_SMOOTH_MAX_K_PX / 4,
      );
    }
    // Tint matching and ground-plane tilt finish cleanly at addPx (`[sym - 2k, sym]`).
    assert.equal(iconTrueSizeTintMix(symPx, addPx), 1);
    assert.equal(
      iconTrueSizeTintMix(symPx, symPx - 2 * ICON_SMOOTH_MAX_K_PX),
      0,
    );
  }
  // Widebody concrete check: 37 -> prewarm 21 / add 37 / keep 29.
  assert.deepEqual(iconModelHandoffThresholds(37), {
    prewarmPx: 21,
    addPx: 37,
    keepPx: 29,
  });
});

test('iconModelMatchMinPixelSize matches sprite in handoff band and drops to exact 0 (1.0x) at deep zoom', () => {
  const pose = {
    position: { x: 0, y: 0, z: 0 },
    direction: { x: 0, y: 0, z: -1 },
    fovy: Math.PI / 3,
  };
  const families = [
    {
      name: 'widebody',
      symPx: 37,
      trueSizeM: 67.7,
      nativeRadiusM: 43.76,
      scale: 1,
    },
    {
      name: 'airliner',
      symPx: 30,
      trueSizeM: 39.8,
      nativeRadiusM: 26.42,
      scale: 1,
    },
    {
      name: 'light',
      symPx: 20,
      trueSizeM: 12.3,
      nativeRadiusM: 7.22,
      scale: 1,
    },
    {
      name: 'vehicle (ZVEH car)',
      symPx: 14,
      trueSizeM: 4.62,
      nativeRadiusM: 2.6,
      scale: 1,
    },
    {
      name: 'vessel (tanker)',
      symPx: 25,
      trueSizeM: 335,
      nativeRadiusM: 155,
      scale: 1,
    },
  ];
  for (const fam of families) {
    const modelDiameterM = 2 * fam.nativeRadiusM * fam.scale;
    const { addPx, keepPx } = iconModelHandoffThresholds(fam.symPx);
    // At deep zoom (truePx >= symPx + k): minPixelSize is STRICTLY 0 -> 1.0x scale.
    for (const truePx of [
      fam.symPx + ICON_SMOOTH_MAX_K_PX,
      fam.symPx + 30,
      200,
    ]) {
      const minPx = iconModelMatchMinPixelSize({
        symPx: fam.symPx,
        truePx,
        trueSizeM: fam.trueSizeM,
        modelDiameterM,
      });
      assert.equal(
        minPx,
        0,
        `${fam.name} at truePx=${truePx} must send minPixelSize=0`,
      );
      const rangeM = modelHandoffRangeM(fam.trueSizeM, truePx, pose, 1000);
      const drawn = modelDrawnScale({
        scale: fam.scale,
        minPixelSize: minPx,
        radiusM: fam.nativeRadiusM,
        center: { x: 0, y: 0, z: -rangeM },
        pose,
        viewportHeightPx: 1000,
      });
      assert.equal(
        drawn,
        fam.scale,
        `${fam.name} deep zoom stays strictly 1.0x`,
      );
    }
    // Inside the handoff band [keepPx, symPx + k): matches sprite drawnPx, capped at 1.6x.
    const atAdd = iconModelMatchMinPixelSize({
      symPx: fam.symPx,
      truePx: addPx,
      trueSizeM: fam.trueSizeM,
      modelDiameterM,
    });
    const naturalAtAdd = addPx * (modelDiameterM / fam.trueSizeM);
    assert.ok(atAdd >= naturalAtAdd - 1e-9);
    assert.ok(atAdd <= naturalAtAdd * MODEL_HANDOFF_MAX_BOOST + 1e-9);
    // Even if pushed way below keepPx, boost never exceeds 1.6x.
    const tinyBoost = iconModelMatchMinPixelSize({
      symPx: 40,
      truePx: 10,
      trueSizeM: fam.trueSizeM,
      modelDiameterM,
    });
    assert.ok(
      tinyBoost <=
        10 * (modelDiameterM / fam.trueSizeM) * MODEL_HANDOFF_MAX_BOOST + 1e-9,
    );
    assert.ok(keepPx > 0);
  }
});

test('view-to-glyph weight transitions smoothly across [10, 16] CSS px', () => {
  assert.equal(iconViewGlyphWeight(8), 0);
  assert.equal(iconViewGlyphWeight(VIEW_GLYPH_FADE_MIN_PX), 0);
  const mid = iconViewGlyphWeight(
    (VIEW_GLYPH_FADE_MIN_PX + VIEW_GLYPH_FADE_MAX_PX) / 2,
  );
  assert.ok(Math.abs(mid - 0.5) < 1e-12);
  assert.equal(iconViewGlyphWeight(VIEW_GLYPH_FADE_MAX_PX), 1);
  assert.equal(iconViewGlyphWeight(40), 1);
});

test('wall-clock dissolve fades smoothly out and in and clamps cleanly', () => {
  assert.equal(iconDissolveAlpha(10, 5, 0), 1);
  const rateOut = -1 / 0.18;
  assert.equal(iconDissolveAlpha(10.0, 10.0, rateOut), 1);
  assert.ok(Math.abs(iconDissolveAlpha(10.09, 10.0, rateOut) - 0.5) < 1e-9);
  assert.ok(iconDissolveAlpha(10.18, 10.0, rateOut) < 1e-12);
  assert.equal(iconDissolveAlpha(12.0, 10.0, rateOut), 0);

  const rateIn = 1 / 0.18;
  assert.equal(iconDissolveAlpha(10.0, 10.0, rateIn), 0);
  assert.ok(Math.abs(iconDissolveAlpha(10.09, 10.0, rateIn) - 0.5) < 1e-9);
  assert.ok(Math.abs(iconDissolveAlpha(10.18, 10.0, rateIn) - 1) < 1e-12);
  assert.equal(iconDissolveAlpha(12.0, 10.0, rateIn), 1);
});

test('cssMetersPerPixel and modelHandoffRangeM are exact inverses', () => {
  const pose = {
    position: { x: 0, y: 0, z: 0 },
    direction: { x: 0, y: 0, z: -1 },
    fovy: Math.PI / 3,
  };
  const range = modelHandoffRangeM(82.5, 57, pose, 1000);
  assert.ok(range > 1000 && range < 2000);
  const mpp = cssMetersPerPixel(pose, { x: 0, y: 0, z: -range }, 1000);
  const truePx = iconTrueSizePx(82.5, mpp);
  assert.ok(Math.abs(truePx - 57) < 1e-9);
  assert.ok(Number.isNaN(cssMetersPerPixel(pose, { x: 0, y: 0, z: 10 }, 1000)));
});

test('iconDissolveReverse preserves opacity continuously across mid-fade reversals', () => {
  const t0 = Date.now();
  // Fade-out halfway (at +90 ms -> alpha 0.5) reversed into fade-in:
  const enter = {
    startedAtMs: t0,
    durationMs: MODEL_DISSOLVE_MS,
    direction: 'out',
  };
  const revIn = iconDissolveReverse(enter, 'in', t0 + 90, MODEL_DISSOLVE_MS);
  const alphaAtRevIn = iconDissolveAlpha(
    wallClockSeconds(t0 + 90),
    wallClockSeconds(revIn.startedAtMs),
    1000 / revIn.durationMs,
  );
  assert.ok(
    Math.abs(alphaAtRevIn - 0.5) < 1e-6,
    `alpha stays 0.5 (${alphaAtRevIn})`,
  );
  // Reaches 1.0 after the remaining 90 ms:
  const alphaDoneIn = iconDissolveAlpha(
    wallClockSeconds(t0 + 180),
    wallClockSeconds(revIn.startedAtMs),
    1000 / revIn.durationMs,
  );
  assert.ok(Math.abs(alphaDoneIn - 1) < 1e-6);

  // Fade-in at 25% (+45 ms -> alpha 0.25) reversed into fade-out:
  const exit = {
    startedAtMs: t0,
    durationMs: MODEL_DISSOLVE_MS,
    direction: 'in',
  };
  const revOut = iconDissolveReverse(exit, 'out', t0 + 45, MODEL_DISSOLVE_MS);
  const alphaAtRevOut = iconDissolveAlpha(
    wallClockSeconds(t0 + 45),
    wallClockSeconds(revOut.startedAtMs),
    -1000 / revOut.durationMs,
  );
  assert.ok(
    Math.abs(alphaAtRevOut - 0.25) < 1e-6,
    `alpha stays 0.25 (${alphaAtRevOut})`,
  );
  // Reaches 0.0 after the remaining 45 ms:
  const alphaDoneOut = iconDissolveAlpha(
    wallClockSeconds(t0 + 90),
    wallClockSeconds(revOut.startedAtMs),
    -1000 / revOut.durationMs,
  );
  assert.ok(alphaDoneOut < 1e-6);
});

test('iconNearFarScale matches Cesium squared-distance ** 0.2 interpolation', () => {
  const curve = { near: 1000, nearValue: 1.5, far: 1_000_000, farValue: 0.5 };
  assert.equal(iconNearFarScale(null, 5000), 1);
  assert.equal(iconNearFarScale(curve, 500), 1.5);
  assert.equal(iconNearFarScale(curve, 1000), 1.5);
  assert.equal(iconNearFarScale(curve, 2_000_000), 0.5);
  // At 50 km, linear interpolation would give ~1.451, while Cesium's
  // squared-distance ** 0.2 gives ~1.198 (0.0025 ** 0.2 ≈ 0.3017).
  const at50km = iconNearFarScale(curve, 50_000);
  const expected =
    1.5 +
    (0.5 - 1.5) *
      Math.pow(
        (50_000 * 50_000 - 1000 * 1000) / (1_000_000 * 1_000_000 - 1000 * 1000),
        0.2,
      );
  assert.ok(Math.abs(at50km - expected) < 1e-12);
  assert.ok(at50km < 1.25 && at50km > 1.15);
});

test('iconTrueSizeTintMix clamps lower edge at 0 so small symbolic icons never pre-tint at far zoom', () => {
  assert.equal(iconTrueSizeTintMix(8, 0, 8), 0);
  assert.ok(
    iconTrueSizeTintMix(8, 0.01, 8) < 1e-4,
    '8 px icon with negligible truePx stays near 0 instead of 0.5',
  );
  assert.equal(iconTrueSizeTintMix(8, 8, 8), 1);
  assert.equal(iconTrueSizeTintMix(0, 5, 8), 0);
});

test('the sizer reads every icon bit for bit as the helpers it stands for', async () => {
  const { IconSizer, cssMetersPerPixel, iconNearFarScale, iconDrawnPx } =
    await import('./iconTrueSize.js');
  const {
    aircraftRecessionScale,
    aircraftRecessionFrame,
    getAircraftRecessionParams,
  } = await import('./aircraftRecession.js');
  const { distance } = await import('../geo/vector.js');
  const { fromDegrees } = await import('../geo/ellipsoid.js');
  const same = (got, want, what) =>
    assert.ok(Object.is(got, want), `${what}: ${got} vs ${want}`);
  const curves = [
    null,
    { near: 1000, nearValue: 1.5, far: 8e6, farValue: 0.5 },
    { near: 5, nearValue: 1, far: 5, farValue: 2 },
    { near: 0, nearValue: 2, far: Infinity, farValue: 1 },
  ];
  const { setAircraftRecessionParams, resetAircraftRecessionParams } =
    await import('./aircraftRecession.js');
  const sizer = new IconSizer();
  // The production tuning, then one that shrinks with height and starts
  // receding early; heights inside the globe-view blend band too.
  for (const tuning of [
    null,
    {
      shrinkFromM: 1e5,
      shrinkPower: 0.7,
      shrinkFloor: 0.3,
      startLimbRatio: 0.1,
    },
  ]) {
    resetAircraftRecessionParams();
    if (tuning) setAircraftRecessionParams(tuning);
    for (const heightM of [
      -5,
      0,
      900,
      12_000,
      400_000,
      3e6,
      3.6e6,
      4e6,
      4.4e6,
      23e6,
      NaN,
    ]) {
      const eye = fromDegrees(-99, 39.5, heightM > 0 ? heightM : 100);
      const toward = fromDegrees(-99.5, 39, 0);
      const len = distance(eye, toward);
      const pose = {
        position: eye,
        direction: {
          x: (toward.x - eye.x) / len,
          y: (toward.y - eye.y) / len,
          z: (toward.z - eye.z) / len,
        },
        fovy: Math.PI / 3,
        height: heightM,
      };
      for (const [p, vp, camPos] of [
        [pose, 900, eye],
        [pose, 0, eye],
        [null, 900, eye],
        [{ ...pose, fovy: 0 }, 900, null],
        [{ ...pose, position: null }, 900, eye],
        [{ ...pose, direction: undefined }, 900, eye],
      ]) {
        sizer.view(p, camPos, vp);
        sizer.recedeBy(
          aircraftRecessionFrame(p?.height),
          getAircraftRecessionParams(),
        );
        for (let lon = -110; lon <= -88; lon += 5.5)
          for (let lat = 30; lat <= 48; lat += 4.5) {
            const pos = fromDegrees(lon, lat, 10_000);
            for (const curve of curves) {
              sizer.posX = pos.x;
              sizer.posY = pos.y;
              sizer.posZ = pos.z;
              sizer.measure(curve);
              const range = camPos ? distance(camPos, pos) : NaN;
              same(sizer.rangeM, range, 'range');
              same(sizer.metersPerPixel, cssMetersPerPixel(p, pos, vp), 'mpp');
              same(
                sizer.nearFarScale,
                iconNearFarScale(curve, range),
                'near-far',
              );
              sizer.measureRecede();
              same(
                sizer.recedeScale,
                aircraftRecessionScale(range, p?.height),
                `recede at ${heightM}`,
              );
              for (const symPx of [0, 3.5, 20, 41.25])
                for (const trueSizeM of [0, -1, 8, 70, 300]) {
                  sizer.symPx = symPx;
                  sizer.trueSizeM = trueSizeM;
                  sizer.drawn();
                  same(
                    sizer.drawnPx,
                    iconDrawnPx(symPx, trueSizeM, sizer.metersPerPixel),
                    'drawn',
                  );
                }
            }
          }
      }
    }
  }
  resetAircraftRecessionParams();
});
