import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ATLAS_BADGE_EASE_MS,
  ATLAS_BADGE_STEM_UNITS,
  ATLAS_ORB_RECIPES,
  ATLAS_SELECT_COLLAPSE_MS,
  ATLAS_SELECT_HANDOFF_MS,
  ATLAS_SELECT_RELEASE_MS,
  ATLAS_STEM_CURVE,
  ATLAS_STEM_LIMITS,
  ATLAS_STEM_STEPS,
  ATLAS_STEM_STEP_UNITS,
  ATLAS_STEM_UNITS,
  ATLAS_TIERS,
  atlasBadgeStemSvg,
  atlasGlowStemSvg,
  atlasPosePitch,
  atlasSpriteSize,
  atlasStemFactor,
  atlasStemUnits,
  atlasStemVariant,
  atlasStreetTier,
  atlasUpAxis,
  createAtlasSelectionCollapse,
  createAtlasStemAnimator,
} from './atlasMarkers.js';
import { MAX_ICON_SLOTS } from './iconAtlas.js';
import { svgRasterPx } from '../render/cesium/gpuIcons.js';

const deg = (d) => (d * Math.PI) / 180;
const dataUrl = (svg) =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

test('atlasStemVariant grows stems below the 25 km metro tier and drops them straight down', () => {
  assert.equal(ATLAS_TIERS.metroM, 25_000);
  assert.equal(ATLAS_TIERS.streetM, 2_500);
  assert.equal(atlasStemVariant(40_000, deg(-35)), 'none');
  // The metro line itself is flat, from a cold start too.
  assert.equal(atlasStemVariant(25_000, deg(-35)), 'none');
  assert.equal(atlasStemVariant(25_000, deg(-35), null), 'none');
  assert.equal(atlasStemVariant(22_000, deg(-35)), 'rise');
  assert.equal(atlasStemVariant(16_000, deg(-35)), 'short');
  assert.equal(atlasStemVariant(8_000, deg(-35)), 'full');
  assert.equal(atlasStemVariant(1_500, deg(-35)), 'full');
  // Oblique views stay upright through 58°; shortening completes by 74° before nadir.
  assert.equal(atlasStemVariant(8_000, deg(-45)), 'full');
  assert.equal(atlasStemVariant(8_000, deg(-55)), 'full');
  assert.equal(atlasStemVariant(8_000, deg(-65)), 'short');
  assert.equal(atlasStemVariant(8_000, deg(-76)), 'none');
  assert.equal(atlasStemVariant(8_000, deg(-89)), 'none');
  // Height alone when the pitch is unknown.
  assert.equal(atlasStemVariant(8_000, Number.NaN), 'full');
  assert.equal(atlasStemVariant(Number.NaN, deg(-35)), 'none');
  // Each step is longer than the last: the stem grows as the view descends.
  const units = ['none', 'rise', 'short', 'full'].map(
    (stem) => atlasGlowStemSvg({ color: '#5cc8ff', stem }).stemUnits,
  );
  assert.deepEqual(
    [...units].sort((a, b) => a - b),
    units,
  );
});

test('atlasStemVariant holds its variant inside the hysteresis bands', () => {
  const { noneAboveM, shortSteeperRad, pitchHysteresisRad } = ATLAS_STEM_LIMITS;
  const justAbove = noneAboveM * 1.03;
  const justBelow = noneAboveM * 0.97;
  assert.equal(atlasStemVariant(justAbove, deg(-35), 'rise'), 'rise');
  assert.equal(atlasStemVariant(justAbove, deg(-35), 'none'), 'none');
  assert.equal(atlasStemVariant(justBelow, deg(-35), 'none'), 'none');
  assert.equal(atlasStemVariant(justBelow, deg(-35), 'rise'), 'rise');
  const steeper = -(shortSteeperRad + pitchHysteresisRad / 2);
  assert.equal(atlasStemVariant(8_000, steeper, 'full'), 'full');
  assert.equal(atlasStemVariant(8_000, steeper, 'short'), 'short');
});

test('atlasStreetTier switches at 2.5 km with hysteresis', () => {
  assert.equal(atlasStreetTier(1_500), true);
  assert.equal(atlasStreetTier(4_000), false);
  assert.equal(atlasStreetTier(2_600, true), true);
  assert.equal(atlasStreetTier(2_600, false), false);
  assert.equal(atlasStreetTier(2_100, false), true);
  assert.equal(atlasStreetTier(Number.NaN, true), false);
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

test('atlasStemFactor is a continuous bell: 0 above the metro tier, 1 through it, 0 before the street tier', () => {
  const oblique = deg(-35);
  assert.equal(atlasStemFactor(40_000, oblique), 0);
  assert.equal(atlasStemFactor(ATLAS_TIERS.metroM, oblique), 0);
  assert.equal(atlasStemFactor(ATLAS_STEM_CURVE.fullBelowM, oblique), 1);
  assert.equal(atlasStemFactor(8_000, oblique), 1);
  // On the ground at every height the street badge can be drawn at: the
  // tier takes over below 0.88 x streetM and lets go above 1.12 x streetM.
  const release = ATLAS_TIERS.streetM * 1.12;
  assert.equal(atlasStemFactor(release, oblique), 0);
  assert.equal(atlasStemFactor(ATLAS_TIERS.streetM, oblique), 0);
  assert.equal(atlasStemFactor(1_000, oblique), 0);
  assert.equal(atlasStreetTier(release, true), false);
  assert.equal(atlasStreetTier(release - 1, true), true);
  // Partly collapsed in between, and rising in between above.
  const collapsing = atlasStemFactor(4_000, oblique);
  assert.ok(collapsing > 0 && collapsing < 1, `${collapsing}`);
  const rising = atlasStemFactor(18_000, oblique);
  assert.ok(rising > 0 && rising < 1, `${rising}`);
  // Not a view: no stem. No pitch: judged by height alone.
  assert.equal(atlasStemFactor(Number.NaN, oblique), 0);
  assert.equal(atlasStemFactor(8_000, Number.NaN), 1);
  // A layer with no street badge keeps its stems to the ground.
  assert.equal(atlasStemFactor(1_000, oblique, { collapse: false }), 1);
  // Its own street ceiling moves the collapse with it.
  assert.equal(atlasStemFactor(4_400, oblique, { streetM: 4_000 }), 0);
  assert.ok(atlasStemFactor(8_000, oblique, { streetM: 4_000 }) > 0.5);
});

test('atlasStemFactor never jumps: no cliff in height or in pitch', () => {
  // A metre of height, anywhere from the globe to the street, moves the
  // stem by well under a thousandth of its length.
  let previous = atlasStemFactor(30_000, deg(-35));
  let steepest = 0;
  for (let height = 30_000; height >= 0; height -= 1) {
    const factor = atlasStemFactor(height, deg(-35));
    steepest = Math.max(steepest, Math.abs(factor - previous));
    previous = factor;
  }
  assert.ok(steepest < 0.001, `steepest step per metre: ${steepest}`);
  // The old cliff: full at 2,501 m, nothing at 2,499 m.
  assert.equal(
    atlasStemFactor(ATLAS_TIERS.streetM + 1, deg(-35)),
    atlasStemFactor(ATLAS_TIERS.streetM - 1, deg(-35)),
  );
  // Stems stay full across oblique angles up to 48°, foreshorten smoothly across
  // 48° -> 74°, and reach 0 well before the 74°–89° nadir singularity.
  assert.equal(atlasStemFactor(8_000, deg(-35)), 1);
  assert.equal(atlasStemFactor(8_000, deg(-48)), 1);
  const midTilt = atlasStemFactor(8_000, deg(-61));
  assert.ok(midTilt > 0.45 && midTilt < 0.55, `mid-tilt: ${midTilt}`);
  assert.equal(atlasStemFactor(8_000, deg(-74)), 0);
  assert.equal(atlasStemFactor(8_000, deg(-80)), 0);
  assert.equal(atlasStemFactor(8_000, deg(-89)), 0);
  // Tilting toward straight down attenuates smoothly to nothing.
  previous = atlasStemFactor(8_000, deg(-30));
  assert.equal(previous, 1);
  steepest = 0;
  for (let tenth = 300; tenth <= 900; tenth += 1) {
    const factor = atlasStemFactor(8_000, deg(-tenth / 10));
    assert.ok(factor <= previous, `monotonic at ${tenth / 10} deg`);
    steepest = Math.max(steepest, previous - factor);
    previous = factor;
  }
  assert.equal(previous, 0, 'no stem straight down');
  assert.ok(steepest < 0.02, `steepest step per 0.1 deg: ${steepest}`);
});

test('baked stem lengths are a short ladder that fits the shared icon atlas', () => {
  assert.equal(ATLAS_STEM_STEPS * ATLAS_STEM_STEP_UNITS, ATLAS_STEM_UNITS.full);
  assert.equal(atlasStemUnits(0, true), 0);
  assert.equal(atlasStemUnits(1, true), ATLAS_STEM_UNITS.full);
  assert.equal(atlasStemUnits(2, true), ATLAS_STEM_UNITS.full);
  assert.equal(atlasStemUnits(-1, true), 0);
  assert.equal(atlasStemUnits(Number.NaN), 0);
  const lengths = new Set();
  for (let i = 0; i <= 1000; i++) lengths.add(atlasStemUnits(i / 1000, true));
  assert.equal(lengths.size, ATLAS_STEM_STEPS + 1);
  // The named variants are on the ladder, so they share its sprites.
  for (const units of Object.values(ATLAS_STEM_UNITS))
    assert.ok(lengths.has(units), `${units}`);
  // A sprite is cached per length: asking by units or by name is one image.
  assert.equal(
    atlasGlowStemSvg({ color: '#5cc8ff', stemUnits: 97 }),
    atlasGlowStemSvg({ color: '#5cc8ff', stem: 'full' }),
  );
  assert.equal(
    atlasGlowStemSvg({ color: '#5cc8ff', stemUnits: 3 }),
    atlasGlowStemSvg({ color: '#5cc8ff', stem: 'none' }),
  );
  // Five accents (three camera kinds, plate readers, installations) drawing
  // every length leave most of the shared atlas to every other layer.
  assert.ok(5 * (ATLAS_STEM_STEPS + 1) <= MAX_ICON_SLOTS * 0.4);
  // The foot stays on the sprite's centre at every length, so a stem that
  // grows or sinks never moves its ground point.
  for (const units of lengths) {
    const sprite = atlasGlowStemSvg({ color: '#5cc8ff', stemUnits: units });
    assert.equal(sprite.stemUnits, units);
    assert.equal(sprite.heightUnits, units ? 2 * (24 + units) : 48);
    const px = svgRasterPx(dataUrl(sprite.image.svg));
    assert.ok(px > 0 && px <= 256, `raster ${px}`);
  }
});

/** Step an animator through `frames` 60 Hz frames of one view. */
function run(animator, height, pitch, frames, clock) {
  const seen = [];
  for (let i = 0; i < frames; i++) {
    clock.ms += 1000 / 60;
    const changed = animator.step(height, pitch, clock.ms);
    seen.push({
      changed,
      factor: animator.factor,
      units: animator.units,
      street: animator.street,
      badgeFactor: animator.badgeFactor,
      badgeScale: animator.badgeScale,
      badgeAlpha: animator.badgeAlpha,
      badgeStep: animator.badgeStep,
      animating: animator.animating,
    });
  }
  return seen;
}

test('the stem animator eases a stem out of the ground in about a quarter second, then idles', () => {
  const animator = createAtlasStemAnimator();
  const clock = { ms: 10_000 };
  assert.equal(animator.units, 0);
  assert.equal(animator.animating, false);
  const grow = run(animator, 8_000, deg(-35), 60, clock);
  assert.ok(grow[0].factor > 0 && grow[0].factor < 0.3, `${grow[0].factor}`);
  assert.equal(grow[0].animating, true);
  for (let i = 1; i < grow.length; i++) {
    assert.ok(grow[i].factor >= grow[i - 1].factor, 'only ever growing');
    assert.ok(grow[i].factor - grow[i - 1].factor < 0.2, 'never a jump');
    assert.ok(
      grow[i].units - grow[i - 1].units <= 2 * ATLAS_STEM_STEP_UNITS,
      'at most two baked lengths a frame',
    );
  }
  // 95 % there after 250 ms, exactly there and idle well inside a second.
  assert.ok(grow[14].factor > 0.94, `at 250 ms: ${grow[14].factor}`);
  const settledAt = grow.findIndex((frame) => !frame.animating);
  assert.ok(settledAt > 12 && settledAt < 40, `settled at frame ${settledAt}`);
  assert.equal(grow[settledAt].factor, 1);
  assert.equal(grow[settledAt].units, ATLAS_STEM_UNITS.full);
  // Once it has arrived a still view changes nothing and asks for nothing.
  for (const frame of run(animator, 8_000, deg(-35), 120, clock)) {
    assert.equal(frame.changed, false);
    assert.equal(frame.animating, false);
  }
  // `step` says when the drawn length changed, and only then.
  let changes = 0;
  let last = 0;
  for (const frame of grow) {
    assert.equal(frame.changed, frame.units !== last);
    if (frame.changed) changes++;
    last = frame.units;
  }
  assert.ok(changes <= ATLAS_STEM_STEPS, `${changes} redraws to grow`);
});

test('the stem animator sinks a stem before the street tier engages, however the view gets there', () => {
  const animator = createAtlasStemAnimator();
  const clock = { ms: 0 };
  run(animator, 8_000, deg(-35), 60, clock);
  // A wheel detent straight into the street tier: the stem is still up, so
  // street badges wait.
  const sink = run(animator, 1_500, deg(-35), 60, clock);
  assert.equal(sink[0].street, false);
  assert.ok(sink[0].units > 0);
  assert.equal(sink[0].animating, true);
  const streetAt = sink.findIndex((frame) => frame.street);
  assert.ok(streetAt > 3, `street after the stem sank (frame ${streetAt})`);
  for (let i = 1; i < sink.length; i++)
    assert.ok(sink[i].factor <= sink[i - 1].factor, 'only ever sinking');
  for (const frame of sink)
    assert.equal(frame.street && frame.units > 0, false, 'never both');
  assert.equal(sink.at(-1).animating, false);
  assert.equal(sink.at(-1).factor, 0);
  // Street badges ease in smoothly (scale + alpha) once the stem hits zero.
  assert.ok(
    sink[streetAt].badgeScale < 0.65 && sink[streetAt].badgeAlpha < 0.7,
    `badge starts small/translucent on entry: scale=${sink[streetAt].badgeScale} alpha=${sink[streetAt].badgeAlpha}`,
  );
  assert.equal(sink.at(-1).badgeScale, 1);
  assert.equal(sink.at(-1).badgeAlpha, 1);
  // Leaving the street tier contracts the street badge smoothly (~200 ms)
  // before releasing street mode and regrowing the stem.
  const rise = run(animator, 8_000, deg(-35), 60, clock);
  assert.equal(rise[0].street, true);
  assert.ok(rise[0].badgeScale < 1 && rise[0].badgeScale > 0.7);
  const releasedAt = rise.findIndex((frame) => !frame.street);
  assert.ok(
    releasedAt >= 10 && releasedAt <= 16,
    `street releases after ~200 ms ease-out (frame ${releasedAt})`,
  );
  for (let i = 1; i < releasedAt; i++) {
    assert.ok(rise[i].badgeScale <= rise[i - 1].badgeScale, 'monotone shrink');
    assert.ok(rise[i].badgeAlpha <= rise[i - 1].badgeAlpha, 'monotone fade');
    assert.equal(rise[i].units, 0, 'stem waits while badge contracts');
  }
  assert.equal(rise.at(-1).units, ATLAS_STEM_UNITS.full);
  assert.equal(rise.at(-1).animating, false);
  // A long pause, then a jump: still eased, never snapped.
  clock.ms += 60_000;
  const after = run(animator, 40_000, deg(-35), 3, clock);
  assert.ok(after[0].factor > 0.4, `eased after a pause: ${after[0].factor}`);
  // Two steps in the same instant ease once.
  const once = animator.factor;
  animator.step(40_000, deg(-35), clock.ms);
  assert.equal(animator.factor, once);
});

test('the stem animator follows a slow zoom with no cliff and resets to the ground', () => {
  const animator = createAtlasStemAnimator();
  const clock = { ms: 0 };
  let previous = 0;
  let sawFull = false;
  let sawStreet = false;
  // 30 km down to 1 km and back, 20 m a frame.
  const heights = [];
  for (let h = 30_000; h >= 1_000; h -= 20) heights.push(h);
  for (let h = 1_000; h <= 30_000; h += 20) heights.push(h);
  for (const height of heights) {
    clock.ms += 1000 / 60;
    animator.step(height, deg(-35), clock.ms);
    assert.ok(
      Math.abs(animator.units - previous) <= ATLAS_STEM_STEP_UNITS,
      `one baked length at a time at ${height} m`,
    );
    if (animator.street) assert.equal(animator.units, 0);
    sawFull ||= animator.units === ATLAS_STEM_UNITS.full;
    sawStreet ||= animator.street;
    previous = animator.units;
  }
  assert.ok(sawFull && sawStreet);
  // Options: no stems at all; no street tier, so stems reach the ground.
  const flat = createAtlasStemAnimator({ stems: false });
  run(flat, 8_000, deg(-35), 60, clock);
  assert.equal(flat.units, 0);
  assert.equal(flat.animating, false);
  const noBadges = createAtlasStemAnimator({ streetBadges: false });
  run(noBadges, 1_000, deg(-35), 60, clock);
  assert.equal(noBadges.units, ATLAS_STEM_UNITS.full);
  assert.equal(noBadges.street, false);
  // Reset: back in the ground, to grow again.
  noBadges.reset();
  assert.equal(noBadges.units, 0);
  assert.equal(noBadges.factor, 0);
  assert.equal(noBadges.animating, false);
  const again = run(noBadges, 1_000, deg(-35), 2, clock);
  assert.ok(again[0].factor < 0.3);
});

test('ATLAS_ORB_RECIPES defines lush luminous bands, rimOpacity parameterization, and translucent unverified orbs', () => {
  assert.deepEqual(
    {
      coreRadius: ATLAS_ORB_RECIPES.metro.coreRadius,
      coreOpacity: ATLAS_ORB_RECIPES.metro.coreOpacity,
      haloRadius: ATLAS_ORB_RECIPES.metro.haloRadius,
      haloOpacity: ATLAS_ORB_RECIPES.metro.haloOpacity,
      haloMidOpacity: ATLAS_ORB_RECIPES.metro.haloMidOpacity,
    },
    {
      coreRadius: 6.4,
      coreOpacity: 0.96,
      haloRadius: 17,
      haloOpacity: 0.78,
      haloMidOpacity: 0.34,
    },
  );
  assert.deepEqual(
    {
      coreRadius: ATLAS_ORB_RECIPES.regional.coreRadius,
      coreOpacity: ATLAS_ORB_RECIPES.regional.coreOpacity,
      haloRadius: ATLAS_ORB_RECIPES.regional.haloRadius,
      haloOpacity: ATLAS_ORB_RECIPES.regional.haloOpacity,
      haloMidOpacity: ATLAS_ORB_RECIPES.regional.haloMidOpacity,
    },
    {
      coreRadius: 6.4,
      coreOpacity: 0.96,
      haloRadius: 16.5,
      haloOpacity: 0.72,
      haloMidOpacity: 0.3,
    },
  );
  assert.deepEqual(
    {
      coreRadius: ATLAS_ORB_RECIPES.continental.coreRadius,
      coreOpacity: ATLAS_ORB_RECIPES.continental.coreOpacity,
      haloRadius: ATLAS_ORB_RECIPES.continental.haloRadius,
      haloOpacity: ATLAS_ORB_RECIPES.continental.haloOpacity,
      haloMidOpacity: ATLAS_ORB_RECIPES.continental.haloMidOpacity,
    },
    {
      coreRadius: 6.0,
      coreOpacity: 0.95,
      haloRadius: 15.5,
      haloOpacity: 0.64,
      haloMidOpacity: 0.25,
    },
  );
  assert.deepEqual(
    {
      coreRadius: ATLAS_ORB_RECIPES.orbital.coreRadius,
      coreOpacity: ATLAS_ORB_RECIPES.orbital.coreOpacity,
      haloRadius: ATLAS_ORB_RECIPES.orbital.haloRadius,
      haloOpacity: ATLAS_ORB_RECIPES.orbital.haloOpacity,
      haloMidOpacity: ATLAS_ORB_RECIPES.orbital.haloMidOpacity,
    },
    {
      coreRadius: 4.5,
      coreOpacity: 0.95,
      haloRadius: 13.5,
      haloOpacity: 0.56,
      haloMidOpacity: 0.22,
    },
  );

  // Explicit subtle contact rim (Option B): draws #04070b ring at requested rimOpacity.
  const rimmed = atlasGlowStemSvg({
    color: '#5cc8ff',
    stem: 'none',
    rim: true,
    rimWidth: 1.0,
    rimOpacity: 0.16,
  });
  assert.ok(rimmed.image.svg.includes('stroke="#04070b"'));
  assert.ok(rimmed.image.svg.includes('stroke-opacity="0.16"'));
  assert.ok(rimmed.image.svg.includes('stroke-width="1"'));

  // Rimless pure luminous glow (Option A): zero dark contact ring.
  const unrimmed = atlasGlowStemSvg({
    color: '#5cc8ff',
    stem: 'none',
    rim: false,
    rimOpacity: 0,
    coreOpacity: 0.62,
  });
  assert.ok(!unrimmed.image.svg.includes('stroke="#04070b"'));
  assert.ok(unrimmed.image.svg.includes('fill-opacity="0.62"'));
  assert.notEqual(rimmed, unrimmed);

  // Unverified (`hollow: true`) orb renders a translucent filled tinted core
  // with a soft inner highlight and full radial halo (never an empty `fill="none"` ring).
  const unverified = atlasGlowStemSvg({
    color: '#5cc8ff',
    stem: 'none',
    rim: false,
    hollow: true,
  });
  assert.ok(
    unverified.image.svg.includes('fill="#5cc8ff" fill-opacity="0.56"'),
  );
  assert.ok(
    unverified.image.svg.includes('fill="#ffffff" fill-opacity="0.34"'),
  );
  assert.ok(!unverified.image.svg.includes('fill="none"'));
  assert.ok(unverified.image.svg.includes('<radialGradient'));
});

test('selection collapse controller enforces phase order, single handoff at >= 160 ms, cancellation, release, and reduced motion', () => {
  assert.equal(ATLAS_SELECT_COLLAPSE_MS, 240);
  assert.equal(ATLAS_SELECT_HANDOFF_MS, 160);
  assert.equal(ATLAS_SELECT_RELEASE_MS, 160);

  let clock = 1_000;
  const controller = createAtlasSelectionCollapse({
    now: () => clock,
    reducedMotion: () => false,
    selectedScale: 1.15,
  });
  let handoffs = 0;
  controller.select('cam-a', {
    stemFactor: 1,
    stemUnits: ATLAS_STEM_UNITS.full,
    onHandoff: () => {
      handoffs += 1;
    },
  });
  assert.equal(controller.stateFor('cam-a').phase, 'collapsing');
  assert.equal(controller.animating, true);
  assert.equal(handoffs, 0);

  // Re-click during COLLAPSING is ignored (no restart, no second flight).
  clock += 40;
  const dup = controller.select('cam-a', {
    stemFactor: 1,
    stemUnits: ATLAS_STEM_UNITS.full,
    onHandoff: () => {
      handoffs += 100;
    },
  });
  assert.equal(dup.ignored, true);

  // Step at 30 FPS (33.3 ms): check monotonic collapse across intermediate
  // rungs (never a 1-frame snap), bounded by easeInOutCubic's peak slope,
  // and handoff firing once at >= 160 ms.
  let prevUnits = controller.stateFor('cam-a').units;
  const visitedUnits = new Set([prevUnits]);
  let sawBlooming = false;
  for (let frame = 1; frame <= 20; frame++) {
    clock = 1_000 + Math.round((frame * 1000) / 30);
    controller.step(clock, 1, ATLAS_STEM_UNITS.full);
    const st = controller.stateFor('cam-a');
    if (clock - 1_000 < ATLAS_SELECT_HANDOFF_MS) {
      assert.equal(handoffs, 0, 'no handoff before 160 ms');
    } else {
      assert.equal(handoffs, 1, 'handoff fires exactly once at >= 160 ms');
    }
    if (st.phase === 'collapsing') {
      assert.ok(st.units <= prevUnits);
      assert.ok(
        prevUnits - st.units <= 5 * ATLAS_STEM_STEP_UNITS,
        `30 FPS easeInOutCubic step ${prevUnits - st.units} <= 40 u`,
      );
      visitedUnits.add(st.units);
      prevUnits = st.units;
    } else if (st.phase === 'blooming') {
      sawBlooming = true;
      assert.equal(st.units, 0);
    }
  }
  assert.ok(
    visitedUnits.size >= 4,
    `expected smooth multi-frame collapse rungs, got ${visitedUnits.size}`,
  );
  assert.equal(sawBlooming, true);
  assert.equal(controller.stateFor('cam-a').phase, 'held');
  assert.equal(controller.animating, false);

  // Re-click in HELD re-requests handoff immediately without re-animating.
  controller.select('cam-a', {
    stemFactor: 1,
    onHandoff: () => {
      handoffs += 1;
    },
  });
  assert.equal(handoffs, 2);
  assert.equal(controller.stateFor('cam-a').phase, 'held');

  // ESC / deselect before handoff cancels token and releases from mid-collapse.
  clock = 5_000;
  let cancelledHandoff = 0;
  controller.select('cam-b', {
    stemFactor: 1,
    stemUnits: ATLAS_STEM_UNITS.full,
    onHandoff: () => {
      cancelledHandoff += 1;
    },
  });
  // Previous marker cam-a is now releasing.
  assert.equal(controller.stateFor('cam-a').phase, 'releasing');
  clock = 5_100;
  controller.step(clock, 1, ATLAS_STEM_UNITS.full);
  const midUnits = controller.stateFor('cam-b').units;
  assert.ok(midUnits > 0 && midUnits < ATLAS_STEM_UNITS.full);
  controller.deselect('cam-b');
  assert.equal(controller.stateFor('cam-b').phase, 'releasing');
  clock = 5_300;
  controller.step(clock, 1, ATLAS_STEM_UNITS.full);
  assert.equal(cancelledHandoff, 0, 'cancelled token never flies');
  assert.equal(controller.stateFor('cam-b').phase, 'idle');
  assert.equal(controller.animating, false);

  // Reduced motion: zero duration, immediate HELD and immediate handoff.
  const reduced = createAtlasSelectionCollapse({
    now: () => 9_000,
    reducedMotion: () => true,
  });
  let reducedHandoffs = 0;
  reduced.select('cam-c', {
    stemFactor: 1,
    stemUnits: ATLAS_STEM_UNITS.full,
    onHandoff: () => {
      reducedHandoffs += 1;
    },
  });
  assert.equal(reducedHandoffs, 1);
  assert.equal(reduced.stateFor('cam-c').phase, 'held');
  assert.equal(reduced.animating, false);
  assert.equal(ATLAS_BADGE_EASE_MS, 220);
});

test('attachHandoff fires once for stemless blooming selections without prior callback and stays cancellable for stemmed selections', () => {
  let clock = 2_000;
  const controller = createAtlasSelectionCollapse({
    now: () => clock,
    reducedMotion: () => false,
    selectedScale: 1.15,
  });

  // Case 1: Stemless selection (e.g., focusById at 32 km) enters blooming with no callback,
  // then attachHandoff supplies the first real flight callback -> must fire once, then reject duplicates.
  controller.select('inst-32km', { stemFactor: 0, stemUnits: 0 });
  assert.equal(controller.stateFor('inst-32km').phase, 'blooming');
  let stemlessFlights = 0;
  assert.equal(
    controller.attachHandoff('inst-32km', () => {
      stemlessFlights += 1;
    }),
    true,
  );
  assert.equal(stemlessFlights, 1, 'first flight callback runs immediately');
  assert.equal(
    controller.attachHandoff('inst-32km', () => {
      stemlessFlights += 1;
    }),
    false,
    'duplicate flight callback during bloom is ignored',
  );
  assert.equal(stemlessFlights, 1);

  // Case 2: Stemmed selection started synchronously via store event with no callback,
  // then attachHandoff supplies the flight -> waits for 160 ms and cancels if deselected at 80 ms.
  clock = 4_000;
  controller.select('dc-12km', {
    stemFactor: 1,
    stemUnits: ATLAS_STEM_UNITS.full,
  });
  let stemmedFlights = 0;
  assert.equal(
    controller.attachHandoff('dc-12km', () => {
      stemmedFlights += 1;
    }),
    true,
  );
  assert.equal(stemmedFlights, 0, 'does not fly immediately on click');
  clock = 4_080;
  controller.step(clock, 1, ATLAS_STEM_UNITS.full);
  assert.equal(stemmedFlights, 0);
  controller.deselect('dc-12km');
  clock = 4_400;
  controller.step(clock, 1, ATLAS_STEM_UNITS.full);
  assert.equal(
    stemmedFlights,
    0,
    'deselecting before 160 ms cancels the attached handoff',
  );
});

test('createAtlasStemAnimator caps displayed factor by pitch envelope on rapid tilts into nadir', () => {
  const anim = createAtlasStemAnimator();
  let t = 0;
  // Settle stems at 8,000 m, -45° oblique.
  for (let i = 0; i < 40; i++) {
    t += 16.67;
    anim.step(8_000, (-45 * Math.PI) / 180, t);
  }
  assert.equal(anim.units, ATLAS_STEM_UNITS.full);

  // Rapid 3°/frame tilt from -45° straight down to -90°.
  for (let deg = 48; deg <= 90; deg += 3) {
    t += 16.67;
    anim.step(8_000, (-deg * Math.PI) / 180, t);
    if (deg >= 74) {
      assert.equal(
        anim.factor,
        0,
        `factor must be 0 at -${deg}° pitch even during a rapid tilt`,
      );
      assert.equal(
        anim.units,
        0,
        `stem units must be 0 at -${deg}° pitch even during a rapid tilt`,
      );
    }
  }
  assert.equal(anim.animating, false, 'settled flat at -90° nadir');

  // Tilting back up to -45° still eases stems smoothly upward instead of snapping.
  t += 16.67;
  anim.step(8_000, (-45 * Math.PI) / 180, t);
  assert.ok(anim.factor > 0 && anim.factor < 0.5, 'eases upward from nadir');
  assert.equal(anim.animating, true);
});
