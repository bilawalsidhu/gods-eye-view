import test from 'node:test';
import assert from 'node:assert/strict';
import { createRendering } from './rendering.js';
import { fakeDrawPort } from '../../testSupport/fakeDrawPort.mjs';
import {
  DARK_CASING_ALPHA,
  DARK_CASING_PAD_PX,
  GLOW_LINE_SPEC,
  HEAT_LINE_CAP,
  JAM_GLOW_PULSE_AMP,
  JAM_GLOW_PULSE_BASE,
  LOW_TIER_LINE_SPEC,
} from './policy.js';

/** A road of `length` metres along x, in the flow bucket `level` gives. */
const road = (level, length = 100, x = 0) => ({
  flow: { level },
  segmentDist: [length],
  waypoints: [
    { x, y: 6378137, z: 0 },
    { x: x + length, y: 6378137, z: 0 },
  ],
});

function setup({
  live = true,
  heatline = true,
  showLines = false,
  preset = 'normal',
  qualityTier = null,
  withOverSet = false,
  withDots = true,
} = {}) {
  const draw = fakeDrawPort();
  const demand = [];
  const state = {
    _viewer: {},
    _liveMode: live,
    _showLines: showLines,
    _showDots: withDots,
    _dots: withDots ? [{}] : [],
    _presetDots: 'on',
    _stylePreset: preset,
    _qualityTier: qualityTier,
    _heatJam: [],
    _heatLineCount: 0,
    _heatSet: draw.lines({ id: 'traffic:1:heat', clampTo: 'tiles' }),
    _heatOverSet: withOverSet
      ? draw.lines({ id: 'traffic:1:heat-over', clampTo: 'tiles' })
      : null,
  };
  const rendering = createRendering({
    state,
    services: {},
    parts: {
      style: { heatlineOn: () => heatline },
      animation: { syncRenderDemand: () => demand.push(state._heatLineCount) },
    },
    source: {},
  });
  const items = () => [...draw.set('traffic:1:heat').items.values()];
  const overItems = () =>
    withOverSet ? [...draw.set('traffic:1:heat-over').items.values()] : [];
  return {
    state,
    rendering,
    items,
    overItems,
    demand,
    record: draw.set('traffic:1:heat'),
    overRecord: withOverSet ? draw.set('traffic:1:heat-over') : null,
  };
}

test('unified glow lines drape free/slow/jam with bucket widths and powers, skipping closures', () => {
  const { state, rendering, items, overItems, demand } = setup({
    showLines: true,
    withOverSet: true,
  });
  rendering.rebuildHeatLines([
    road(0.9, 90, 3), // free
    road(0.2, 50, 1), // jam
    road(0.6, 80, 2), // slow
    { ...road(0.2), flow: { level: 0.2, closure: true } }, // closed: skipped
  ]);
  const under = items();
  const over = overItems();
  assert.equal(under.length, 2, 'free and slow live in _heatSet');
  assert.equal(over.length, 1, 'jam draws on top in _heatOverSet');
  const [freeLine, slowLine] = under;
  const [jamLine] = over;
  assert.equal(freeLine.mode, 'draped');
  assert.equal(freeLine.clampTo, 'both');
  assert.equal(freeLine.widthPx, GLOW_LINE_SPEC.normal.free.widthPx);
  assert.deepEqual(freeLine.style, {
    kind: 'glow',
    color: GLOW_LINE_SPEC.normal.free.color,
    power: GLOW_LINE_SPEC.normal.free.power,
  });
  assert.equal(slowLine.widthPx, GLOW_LINE_SPEC.normal.slow.widthPx);
  assert.equal(jamLine.widthPx, GLOW_LINE_SPEC.normal.jam.widthPx);
  assert.deepEqual(jamLine.style, {
    kind: 'glow',
    color: GLOW_LINE_SPEC.normal.jam.color,
    power: GLOW_LINE_SPEC.normal.jam.power,
  });
  assert.equal(state._heatLineCount, 3);
  assert.equal(rendering.heatPulsing(), false, 'lines never demand extra idle frames');
  assert.deepEqual(demand, [3]);
});

test('two-way roads sharing a waypoints array deduplicate to one line with the worst bucket', () => {
  const { state, rendering, items, overItems } = setup({
    showLines: true,
    withOverSet: true,
  });
  const sharedWaypoints = [
    { x: 0, y: 6378137, z: 0 },
    { x: 200, y: 6378137, z: 0 },
  ];
  rendering.rebuildHeatLines([
    { flow: { level: 0.9 }, segmentDist: [200], waypoints: sharedWaypoints },
    { flow: { level: 0.2 }, segmentDist: [200], waypoints: sharedWaypoints },
  ]);
  assert.equal(state._heatLineCount, 1);
  assert.equal(items().length, 0);
  assert.equal(overItems().length, 1, 'kept worst bucket (jam)');
});

test('jam glow lines pulse in O(1) via setOptions while dots hold the loop, and stay quiet when dots are off', () => {
  const { state, rendering, overRecord } = setup({
    showLines: true,
    withOverSet: true,
    withDots: true,
  });
  rendering.rebuildHeatLines([road(0.2), road(0.25, 50), road(0.6)]);
  const writes = overRecord.writes;
  rendering.pulseHeatLines(260 * (Math.PI / 2));
  assert.equal(overRecord.writes, writes, 'no per-item upsert when setOptions is available');
  assert.ok(
    Math.abs(overRecord.spec.alpha - (JAM_GLOW_PULSE_BASE + JAM_GLOW_PULSE_AMP)) < 1e-12,
  );
  // Lines-only view (dots hidden) does not pulse.
  state._showDots = false;
  overRecord.spec.alpha = 1;
  rendering.pulseHeatLines(0);
  assert.equal(overRecord.spec.alpha, 1);
});

test('heat-lines are capped jam first, longest first', () => {
  const s = setup({ showLines: false });
  const roads = [];
  for (let i = 0; i < HEAT_LINE_CAP; i++) roads.push(road(0.6, 10 + i));
  roads.push(road(0.2, 5));
  s.rendering.rebuildHeatLines(roads);
  const lines = s.items();
  assert.equal(lines.length, HEAT_LINE_CAP);
  const jamLines = lines.filter((l) => l.widthPx === GLOW_LINE_SPEC.normal.jam.widthPx);
  assert.equal(jamLines.length, 1, 'the jam line kept first');
  const slowLines = lines.filter((l) => l.widthPx === GLOW_LINE_SPEC.normal.slow.widthPx);
  assert.equal(slowLines[0].positions[1].x, 10 + HEAT_LINE_CAP - 1);
});

test('mono and CRT presets add dark solid casing under slow/jam (and all 3 in CRT)', () => {
  const mono = setup({
    showLines: true,
    preset: 'surveillance',
    withOverSet: true,
  });
  mono.rendering.rebuildHeatLines([road(0.9), road(0.6), road(0.2)]);
  const monoUnder = mono.items();
  const monoOver = mono.overItems();
  const monoCasings = monoUnder.filter((l) => l.style.kind === 'solid');
  assert.equal(monoCasings.length, 2, 'mono puts dark casing under slow and jam');
  assert.equal(monoCasings[0].style.color[3], DARK_CASING_ALPHA);
  assert.equal(
    monoCasings.some((c) => c.widthPx === GLOW_LINE_SPEC.mono.jam.widthPx + DARK_CASING_PAD_PX),
    true,
  );
  assert.deepEqual(monoOver[0].style.color, GLOW_LINE_SPEC.mono.jam.color);

  const crt = setup({ showLines: true, preset: 'retro', withOverSet: true });
  crt.rendering.rebuildHeatLines([road(0.9), road(0.6), road(0.2)]);
  const crtCasings = crt.items().filter((l) => l.style.kind === 'solid');
  assert.equal(crtCasings.length, 3, 'CRT puts dark casing under all three buckets');
});

test('low tier falls back to single-primitive solid lines with no casing or pulse', () => {
  const s = setup({
    showLines: true,
    qualityTier: 'low',
    preset: 'retro',
    withOverSet: true,
  });
  s.rendering.rebuildHeatLines([road(0.9), road(0.6), road(0.2)]);
  const all = [...s.items(), ...s.overItems()];
  assert.equal(all.length, 3, 'no extra casing items on low tier');
  assert.ok(all.every((l) => l.style.kind === 'solid'));
  assert.equal(
    all.find((l) => l.widthPx === LOW_TIER_LINE_SPEC.crt.jam.widthPx)?.style.kind,
    'solid',
  );
  assert.equal(s.state._heatJam.length, 0, 'no jam pulse on low tier');
});

test('no lines in simulation or with the mode off, and removal empties both sets', () => {
  for (const options of [{ live: false }, { heatline: false }]) {
    const { rendering, items, record } = setup(options);
    rendering.rebuildHeatLines([road(0.2)]);
    assert.equal(items().length, 0);
    assert.equal(record.writes, 0, 'an empty set is left alone');
  }
  const { state, rendering, items, overItems } = setup({
    showLines: true,
    withOverSet: true,
  });
  rendering.rebuildHeatLines([road(0.2), road(0.9)]);
  rendering.removeHeatLines();
  assert.equal(items().length + overItems().length, 0);
  assert.equal(state._heatLineCount, 0);
  rendering.pulseHeatLines(0);
  assert.equal(items().length + overItems().length, 0, 'nothing to pulse');
});
