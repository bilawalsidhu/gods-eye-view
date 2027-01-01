// resolve_area and the analyst area scopes as the voice runner sees them:
// what reaches the annotation engine, what reaches the model, and which
// outline a "drawn" or "outlined" scope counts over.
//
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { createOutlineRungs } from '../annotations/outlineRungs.js';
import { createAnnotationResolver } from '../annotations/resolver.js';
import { createVoiceAreas, spokenArea } from './areaActions.js';
import { pointInPreparedArea } from '../data/areaGeometry.js';
import { FEATURE_SOURCE_METHODS } from '../sources/featureSource.js';
import { presentResult } from './resultDisplay.js';
import { setLocale } from '../i18n/index.js';
import { createAnalystEngine } from '../data/analystEngine.js';
import { findAdminCandidates as findBundledAdminCandidates } from '../data/adminBoundaries.js';
import { bindRenderer } from '../render/rendererOf.js';
import { fakeCameraPort } from '../testSupport/fakeCameraPort.mjs';
import { turns } from '../testSupport/until.mjs';

const square = (w, s, e, n) => [
  [w, s],
  [e, s],
  [e, n],
  [w, n],
  [w, s],
];

const BAGMATI_POLYGONS = [
  [square(84.4, 26.9, 86.6, 28.4), square(85.3, 27.6, 85.4, 27.7)],
];

/**
 * The annotation outline ladder as the area actions see it: an anchor, then
 * a deferred outline (here Bagmati from the guarded Nominatim route).
 */
function fakeLadder({
  outline,
  calls = [],
  delay = null,
  label = 'Bagmati Province',
  match = /bagmati/i,
} = {}) {
  return {
    calls,
    async resolveAnnotationTarget(request) {
      calls.push(request);
      if (!match.test(request.target)) return null;
      return {
        lat: 27.7,
        lon: 85.3,
        label,
        ring: null,
        resolveOutline: async () => {
          if (delay) await delay;
          if (outline !== undefined) return outline;
          return {
            ring: BAGMATI_POLYGONS[0][0],
            polygons: BAGMATI_POLYGONS,
            adminArea: 'Bagmati Province',
            adminLevel: 'admin1',
            synthesized: false,
            outlineSource: 'nominatim',
          };
        },
      };
    },
  };
}

const PUNJABS = [
  {
    kind: 'state',
    name: 'Punjab',
    country: 'India',
    source: 'natural-earth',
    polygons: [[square(73.8, 29.5, 77, 32.5)]],
  },
  {
    kind: 'state',
    name: 'Punjab',
    country: 'Pakistan',
    source: 'natural-earth',
    polygons: [[square(69.3, 27.7, 73.7, 34)]],
  },
];

function fakeAnnotations() {
  const marks = [];
  let seq = 0;
  return {
    marks,
    calls: [],
    async annotate(specs) {
      this.calls.push(specs);
      const results = specs.map((spec) => {
        const origin = spec.manual
          ? spec.origin === 'area'
            ? 'area'
            : 'drawn'
          : 'voice';
        const mark = {
          id: `anno-${(seq += 1)}`,
          type: spec.type,
          manual: spec.manual === true,
          owner: spec.owner || null,
          ring: spec.ring,
          // As the engine does: a drawn area's label carries its size after
          // the person's own name.
          name: spec.manual ? spec.label || null : null,
          label:
            origin === 'drawn'
              ? [spec.label, '1.2 ha'].filter(Boolean).join(' — ')
              : spec.label,
          areaId: spec.areaId || null,
          reach: spec.reach || null,
          origin,
          synthesized: spec.approximate === true,
          createdAt: seq,
        };
        marks.push(mark);
        return { ok: true, id: mark.id };
      });
      return { drawn: results.length, results };
    },
    list() {
      return marks;
    },
  };
}

function makeAreas(overrides = {}) {
  const annotations = overrides.annotations || fakeAnnotations();
  const areas = createVoiceAreas({
    viewer: {},
    annotations,
    annotationResolver: fakeLadder(),
    findRegion: async () => null,
    findAdminCandidates: async (q) => (/^punjab$/i.test(q) ? PUNJABS : []),
    ...overrides,
  });
  return { areas, annotations };
}

test('resolve_area outlines every part and hands the model a handle, not coordinates', async () => {
  const { areas, annotations } = makeAreas();
  const result = await areas.resolveAreaAction({
    query: 'Bagmati province',
    draw: true,
  });
  assert.equal(result.ok, true);
  assert.equal(result.level, 'admin1');
  assert.equal(result.source, 'osm');
  assert.equal(result.sourceIdentity, 'Bagmati Province');
  assert.equal(areas.store.get(result.areaId).meta.adminLevel, 'admin1');
  assert.equal(result.display.source, 'OpenStreetMap');
  assert.equal(result.holes, 1);
  assert.equal(result.drawn, true);
  assert.match(result.say, /^Bagmati Province — about [\d,]+ km²$/);
  assert.equal(JSON.stringify(result).includes('coordinates'), false);
  const [spec] = annotations.calls[0];
  assert.equal(spec.manual, true);
  assert.equal(spec.origin, 'area');
  assert.equal(spec.areaId, result.areaId);
  assert.equal(spec.polygons[0].length, 2, 'the hole is drawn too');
});

test('draw failures stay honest in the result, spoken line, and card', async (t) => {
  const cases = [
    {
      name: 'annotation cap',
      annotations: {
        annotate: async () => ({
          ok: false,
          capped: true,
          results: [{ ok: false, error: 'annotation limit reached' }],
        }),
        list: () => [],
      },
      reason: /annotation limit reached/,
    },
    {
      name: 'renderer failure',
      annotations: {
        annotate: async () => ({
          ok: false,
          results: [{ ok: false, error: 'renderer unavailable' }],
        }),
        list: () => [],
      },
      reason: /renderer unavailable/,
    },
    {
      name: 'missing annotation engine',
      annotations: null,
      reason: /unavailable/,
    },
  ];

  for (const entry of cases) {
    await t.test(entry.name, async () => {
      const areas = createVoiceAreas({
        viewer: {},
        annotations: entry.annotations,
        annotationResolver: fakeLadder(),
        findRegion: async () => null,
        findAdminCandidates: async () => [],
      });
      const result = await areas.resolveAreaAction({
        query: 'Bagmati province',
        draw: true,
      });
      assert.equal(result.ok, true, 'the area itself resolved');
      assert.equal(result.partial, true);
      assert.equal(result.drawn, false);
      assert.match(result.notDrawn, entry.reason);
      assert.match(result.say, /resolved the area, but couldn't draw/i);
      assert.match(result.say, entry.reason);
      const card = presentResult('resolve_area', result, {
        query: 'Bagmati province',
      });
      assert.ok(card.display.chips.some((chip) => chip.label === 'partial'));
      assert.ok(card.display.lines.some((line) => /Not drawn:/i.test(line)));
    });
  }
});

test('a newer turn cancels area drawing before any annotation or flight commits', async () => {
  let release;
  let entered;
  const enteredDraw = new Promise((resolve) => {
    entered = resolve;
  });
  let committed = false;
  const annotations = {
    generation: () => 0,
    async annotate(_specs, options) {
      entered();
      await new Promise((resolve) => {
        release = resolve;
      });
      if (options.signal?.aborted || !options.isCurrent?.())
        return { aborted: true, drawn: 0, results: [] };
      committed = true;
      return { drawn: 1, results: [{ ok: true, id: 'late-area' }] };
    },
    list: () => [],
  };
  const { areas } = makeAreas({ annotations });
  const controller = new AbortController();
  const pending = areas.resolveAreaAction(
    { query: 'Bagmati province', draw: true },
    {
      signal: controller.signal,
      isCurrent: () => !controller.signal.aborted,
    },
  );
  await enteredDraw;
  controller.abort();
  release();
  const result = await pending;
  assert.equal(result.code, 'CANCELLED');
  assert.equal(result.cancelled, true);
  assert.equal(committed, false);
});

test('an outline counts over the stored geometry, not the drawn copy', async () => {
  const { areas } = makeAreas();
  const resolved = await areas.resolveAreaAction({
    query: 'Bagmati',
    draw: true,
  });
  const scope = await areas.resolveAreaScope({ kind: 'annotation' });
  assert.equal(scope.ok, true);
  assert.equal(
    scope.area.areaId,
    resolved.areaId,
    'the outline resolves back to its area',
  );
  assert.equal(
    pointInPreparedArea(scope.area.prepared, 27.65, 85.35),
    false,
    'inside the hole',
  );
  assert.equal(pointInPreparedArea(scope.area.prepared, 27.0, 85.0), true);
});

test('"the area I drew" is the newest hand-drawn outline, never a voice outline', async () => {
  const { areas, annotations } = makeAreas();
  const none = await areas.resolveAreaScope({ kind: 'drawn' });
  assert.equal(none.ok, false);
  assert.equal(none.code, 'NO_DRAWN_AREA');
  await annotations.annotate([
    { type: 'area', manual: true, ring: square(0, 0, 1, 1), label: null },
  ]);
  await areas.resolveAreaAction({ query: 'Bagmati', draw: true });
  const drawn = await areas.resolveAreaScope({ kind: 'drawn' });
  assert.equal(drawn.ok, true);
  assert.equal(drawn.area.name, 'the drawn area');
  assert.equal(pointInPreparedArea(drawn.area.prepared, 0.5, 0.5), true);
  // By id, and an unknown id refuses.
  const byId = await areas.resolveAreaScope({
    kind: 'annotation',
    id: 'anno-1',
  });
  assert.equal(byId.area.name, 'the drawn area');
  const unknown = await areas.resolveAreaScope({
    kind: 'annotation',
    id: 'anno-99',
  });
  assert.equal(unknown.ok, false);
  await annotations.annotate([
    { type: 'area', manual: true, ring: square(2, 2, 3, 3), label: 'Depot' },
  ]);
  const named = await areas.resolveAreaScope({ kind: 'drawn' });
  assert.equal(named.area.name, 'Depot', 'its name, not its size label');
  const expired = await areas.resolveAreaScope({
    kind: 'area',
    areaId: 'area-99',
  });
  assert.equal(expired.code, 'AREA_UNKNOWN');
});

/** Shapes on the board, `annotations.selectedId` the one selected. */
async function drawnBoard(specs, options = {}) {
  const annotations = fakeAnnotations();
  annotations.getSelectedId = () => annotations.selectedId ?? null;
  const made = makeAreas({ annotations, ...options });
  await annotations.annotate(specs);
  const ask = () => made.areas.resolveAreaScope({ kind: 'drawn' });
  return { ...made, ask };
}
const drawnArea = (label, at, extra = {}) => ({
  type: 'area',
  manual: true,
  ring: square(at, at, at + 1, at + 1),
  label,
  ...extra,
});
const YARD = drawnArea('Yard', 0);
const DEPOT = drawnArea('Depot', 2);
const PIN = { type: 'pin', manual: true, label: 'Gate' };
const LINE = { type: 'route', manual: true, label: 'Fence' };

test('the drawn area is the selected shape, else the newest', async () => {
  const { annotations, ask } = await drawnBoard([YARD, DEPOT]);
  assert.equal((await ask()).area.name, 'Depot', 'nothing selected: newest');
  annotations.selectedId = 'anno-1';
  const older = await ask();
  assert.equal(older.area.name, 'Yard', 'the older one, selected');
  assert.equal(pointInPreparedArea(older.area.prepared, 0.5, 0.5), true);
  assert.equal(pointInPreparedArea(older.area.prepared, 2.5, 2.5), false);
});

test('a drawn shape whose card is open is the drawn area; the one picked on the map wins', async () => {
  let card = { identity: { id: 'drawn:anno-1' } };
  const { annotations, ask } = await drawnBoard([YARD, DEPOT], {
    openCard: () => card,
  });
  assert.equal((await ask()).area.name, 'Yard');
  annotations.selectedId = 'anno-2';
  assert.equal((await ask()).area.name, 'Depot');
  annotations.selectedId = null;
  card = { identity: { id: 'anno-1' } };
  assert.equal((await ask()).area.name, 'Depot', 'another card selects none');
});

test('a hidden shape is never the drawn area, even with its card open', async () => {
  const { annotations, ask } = await drawnBoard([YARD, DEPOT], {
    openCard: () => ({ identity: { id: 'drawn:anno-2' } }),
  });
  annotations.marks[1].hidden = true;
  assert.equal((await ask()).area.name, 'Yard');
  annotations.marks[0].hidden = true;
  const none = await ask();
  assert.equal(none.code, 'NO_DRAWN_AREA');
  assert.equal(none.error, 'Draw or select a shape first.');
});

test("a run's own outline on the map is not the drawn area", async () => {
  const buffer = drawnArea('Buffer', 4, { owner: 'workflow' });
  const { ask } = await drawnBoard([YARD, buffer]);
  assert.equal((await ask()).area.name, 'Yard');
  const alone = await drawnBoard([buffer]);
  assert.equal((await alone.ask()).code, 'NO_DRAWN_AREA');
});

test('a pin or a line has no area to count in', async () => {
  const pin = await drawnBoard([PIN]);
  assert.equal((await pin.ask()).error, 'Draw or select a shape first.');
  const { annotations, ask } = await drawnBoard([YARD, PIN, LINE]);
  assert.equal((await ask()).area.name, 'Yard', 'not selected: passed over');
  for (const id of ['anno-2', 'anno-3']) {
    annotations.selectedId = id;
    const refused = await ask();
    assert.equal(refused.code, 'NO_DRAWN_AREA');
    assert.equal(
      refused.error,
      'The selected shape has no area to count in. Select or draw an area.',
    );
  }
});

test('a selected outline that is not hand-drawn leaves the newest drawn area', async () => {
  const { areas, annotations, ask } = await drawnBoard([YARD, DEPOT]);
  await areas.resolveAreaAction({ query: 'Bagmati', draw: true });
  annotations.selectedId = 'anno-3';
  assert.equal((await ask()).area.name, 'Depot');
});

test('an ambiguous name returns candidates for the model to ask about', async () => {
  const { areas } = makeAreas();
  const result = await areas.resolveAreaAction({ query: 'Punjab', draw: true });
  assert.equal(result.ok, false);
  assert.equal(result.needsClarification, true);
  assert.deepEqual(
    result.candidates.map((c) => `${c.name}/${c.country}`),
    ['Punjab/India', 'Punjab/Pakistan'],
  );
  const picked = await areas.resolveAreaAction({
    candidateId: result.candidates[1].candidateId,
  });
  assert.equal(picked.ok, true);
  assert.equal(picked.country, 'Pakistan');
  assert.equal(picked.display.source, 'Natural Earth');
});

test('an ambiguous name is settled by the view: the ground at mid-screen, else where the camera stands', async () => {
  // Nothing under mid-screen (open sky, no pick): the camera's own position
  // over the Indian Punjab chooses it.
  const viewer = {};
  const camera = fakeCameraPort({ pose: { lon: 75.5, lat: 31 } });
  bindRenderer(viewer, { camera: camera.port });
  const { areas } = makeAreas({ viewer });
  const byCamera = await areas.resolveAreaAction({ query: 'Punjab' });
  assert.equal(byCamera.ok, true);
  assert.equal(byCamera.country, 'India');

  // A camera that cannot say where it is settles nothing: the model asks.
  camera.setPose({ lon: NaN, lat: NaN });
  const unknown = await areas.resolveAreaAction({ query: 'Punjab' });
  assert.equal(unknown.needsClarification, true);

  // The ground at mid-screen wins over the camera's position.
  const pakistan = PUNJABS[1].polygons[0][0];
  const lon = (pakistan[0][0] + pakistan[1][0]) / 2;
  const lat = (pakistan[0][1] + pakistan[2][1]) / 2;
  camera.setPose({ lon: 75.5, lat: 31 });
  const ladder = fakeLadder();
  const { areas: picking } = makeAreas({
    viewer,
    annotationResolver: {
      ...ladder,
      pickWorldFromScreen: (v, x, y) =>
        v === viewer && x === 0.5 && y === 0.5 ? { lat, lon } : null,
    },
  });
  const byGround = await picking.resolveAreaAction({ query: 'Punjab' });
  assert.equal(byGround.ok, true);
  assert.equal(byGround.country, 'Pakistan');
});

test('names reach the annotation outline ladder with the level as entity kind', async () => {
  const ladder = fakeLadder();
  const { areas } = makeAreas({ annotationResolver: ladder });
  await areas.resolveAreaAction({ query: 'Bagmati province' });
  const [request] = ladder.calls;
  assert.equal(request.target, 'Bagmati province');
  assert.equal(request.entityKind, 'state');
  assert.equal(request.footprint, true);
  assert.equal(request.allowDistant, true);
});

test('a verified province accepts a bare query with a separate level', async () => {
  const { areas } = makeAreas({ annotationResolver: fakeLadder() });
  const result = await areas.resolveAreaAction({
    query: 'Bagmati',
    level: 'admin1',
  });
  assert.equal(result.ok, true);
  assert.equal(result.name, 'Bagmati Province');
  assert.equal(result.level, 'admin1');
  assert.equal(result.sourceIdentity, 'Bagmati Province');

  const unverified = makeAreas({
    annotationResolver: fakeLadder({
      outline: {
        ring: BAGMATI_POLYGONS[0][0],
        polygons: BAGMATI_POLYGONS,
        adminArea: 'Bagmati',
        synthesized: false,
        outlineSource: 'nominatim',
      },
    }),
  });
  const refused = await unverified.areas.resolveAreaAction({
    query: 'Bagmati',
    level: 'admin1',
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'AREA_IDENTITY_UNVERIFIED');
  assert.equal(unverified.areas.store.size, 0);

  const implicit = makeAreas({
    annotationResolver: fakeLadder({
      outline: {
        ring: BAGMATI_POLYGONS[0][0],
        polygons: BAGMATI_POLYGONS,
        adminArea: 'Bagmati',
        synthesized: false,
        outlineSource: 'nominatim',
      },
    }),
  });
  const implicitRefusal = await implicit.areas.resolveAreaAction({
    query: 'Bagmati',
  });
  assert.equal(implicitRefusal.ok, false);
  assert.equal(implicitRefusal.code, 'AREA_IDENTITY_UNVERIFIED');
  assert.equal(implicit.areas.store.size, 0);

  const retired = makeAreas({
    annotationResolver: fakeLadder({
      label: 'Bagmati',
      outline: {
        ring: BAGMATI_POLYGONS[0][0],
        polygons: BAGMATI_POLYGONS,
        adminArea: 'Bagmati Zone',
        synthesized: false,
        outlineSource: 'nominatim',
      },
    }),
  });
  const retiredRefusal = await retired.areas.resolveAreaAction({
    query: 'Bagmati',
  });
  assert.equal(retiredRefusal.ok, false);
  assert.equal(retiredRefusal.code, 'AREA_IDENTITY_MISMATCH');
  assert.equal(retired.areas.store.size, 0);
});

test('an explicit level accepts the names the administrative matcher reads as that unit', async () => {
  const bundled = () =>
    makeAreas({ findAdminCandidates: findBundledAdminCandidates }).areas;
  for (const [query, level, name] of [
    ['State of Texas', 'admin1', 'Texas'],
    ['State of Texas', undefined, 'Texas'],
    ['USA', 'country', 'United States of America'],
    ['UK', 'country', 'United Kingdom'],
  ]) {
    const result = await bundled().resolveAreaAction({ query, level });
    assert.equal(result.ok, true, `${query} (${level}): ${result.error}`);
    assert.equal(result.name, name);
    assert.equal(result.level, level || 'admin1');
  }
  // The level still has to match the unit.
  for (const [query, level] of [
    ['State of Texas', 'country'],
    ['USA', 'admin1'],
  ]) {
    const areas = bundled();
    const result = await areas.resolveAreaAction({ query, level });
    assert.equal(result.ok, false, `${query} is not a ${level}`);
    assert.equal(areas.store.size, 0);
  }

  // The outline ladder's identity check reads the same forms.
  const prefixed = makeAreas().areas;
  const bagmati = await prefixed.resolveAreaAction({
    query: 'Province of Bagmati',
    level: 'admin1',
  });
  assert.equal(bagmati.ok, true, bagmati.error);
  assert.equal(bagmati.name, 'Bagmati Province');
  const wrongLevel = makeAreas().areas;
  const county = await wrongLevel.resolveAreaAction({
    query: 'Province of Bagmati',
    level: 'admin2',
  });
  assert.equal(county.ok, false);
  assert.equal(county.code, 'AREA_IDENTITY_MISMATCH');
  assert.equal(wrongLevel.store.size, 0);
});

test('a current Zone the source verified is not refused as retired', async () => {
  const gamo = makeAreas({
    annotationResolver: fakeLadder({
      label: 'Gamo Zone',
      match: /gamo/i,
      outline: {
        ring: BAGMATI_POLYGONS[0][0],
        polygons: BAGMATI_POLYGONS,
        adminArea: 'Gamo Zone',
        adminLevel: 'admin2',
        synthesized: false,
        outlineSource: 'nominatim',
      },
    }),
  });
  const result = await gamo.areas.resolveAreaAction({ query: 'Gamo Zone' });
  assert.equal(result.ok, true, result.error);
  assert.equal(gamo.areas.store.size, 1);
});

test('an outline named with accents is accepted for the same name spoken without them', async () => {
  const quebec = makeAreas({
    annotationResolver: fakeLadder({
      label: 'Québec',
      match: /quebec/i,
      outline: {
        ring: BAGMATI_POLYGONS[0][0],
        polygons: BAGMATI_POLYGONS,
        adminArea: 'Québec',
        adminLevel: 'admin1',
        synthesized: false,
        outlineSource: 'nominatim',
      },
    }),
  });
  const result = await quebec.areas.resolveAreaAction({
    query: 'Quebec province',
  });
  assert.equal(result.ok, true, result.error);
});

test('a place no outline source can trace is refused, not guessed', async () => {
  const miss = makeAreas({
    annotationResolver: fakeLadder({ outline: null }),
  });
  const none = await miss.areas.resolveAreaAction({ query: 'Bagmati' });
  assert.equal(none.code, 'AREA_NOT_FOUND');
  const off = makeAreas({
    annotationResolver: fakeLadder({
      outline: { unavailable: true, retryable: false },
    }),
  });
  const refused = await off.areas.resolveAreaAction({ query: 'Bagmati' });
  assert.equal(refused.code, 'AREA_UNAVAILABLE');
  assert.match(refused.error, /stays a point/);
  const unknown = await off.areas.resolveAreaAction({ query: 'Atlantis' });
  assert.equal(unknown.code, 'AREA_NOT_FOUND');
});

test('an old or unverified administrative outline is refused and never stored', async () => {
  for (const [outline, code] of [
    [
      {
        ring: BAGMATI_POLYGONS[0][0],
        polygons: BAGMATI_POLYGONS,
        adminArea: 'Bagmati Zone',
        outlineSource: 'nominatim',
      },
      'AREA_IDENTITY_MISMATCH',
    ],
    [
      {
        ring: BAGMATI_POLYGONS[0][0],
        polygons: BAGMATI_POLYGONS,
        adminArea: 'Bagmati Province',
        adminLevel: 'admin2',
        outlineSource: 'nominatim',
      },
      'AREA_IDENTITY_MISMATCH',
    ],
    [
      {
        ring: BAGMATI_POLYGONS[0][0],
        polygons: BAGMATI_POLYGONS,
        adminArea: 'Bagmati Province',
        outlineSource: 'nominatim',
      },
      'AREA_IDENTITY_UNVERIFIED',
    ],
    [
      {
        ring: BAGMATI_POLYGONS[0][0],
        polygons: BAGMATI_POLYGONS,
        outlineSource: 'nominatim',
      },
      'AREA_IDENTITY_UNVERIFIED',
    ],
    [
      {
        ring: BAGMATI_POLYGONS[0][0],
        polygons: BAGMATI_POLYGONS,
        synthesized: true,
        outlineSource: 'nominatim',
      },
      'AREA_IDENTITY_UNVERIFIED',
    ],
  ]) {
    const { areas } = makeAreas({
      annotationResolver: fakeLadder({ outline }),
    });
    const result = await areas.resolveAreaAction({
      query: 'Bagmati province',
      draw: true,
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
    assert.equal(areas.store.size, 0, 'a refused outline is not reusable');
    const repeated = await areas.resolveAreaAction({
      query: 'Bagmati province',
    });
    assert.equal(repeated.code, code);
    assert.equal(repeated.areaId, undefined);
    assert.equal(areas.store.size, 0);
  }
});

test('a region scope reuses the ladder and asks on ambiguity', async () => {
  const { areas } = makeAreas();
  const region = await areas.resolveRegion('Bagmati');
  assert.equal(region.name, 'Bagmati Province');
  assert.equal(region.sourceLabel, 'OpenStreetMap');
  assert.ok(region.prepared);
  const asked = await areas.resolveRegion('Punjab');
  assert.equal(asked.needsClarification, true);
  assert.equal(await areas.resolveRegion('Atlantis'), null);
});

test('a region whose boundary is only unavailable for now is a slow lookup, not an unknown place', async () => {
  const { areas } = makeAreas({
    // Neither a ring nor "none": the outline source failed this time.
    annotationResolver: fakeLadder({ outline: { failed: true } }),
  });
  assert.deepEqual(await areas.resolveRegion('Bagmati'), {
    name: 'Bagmati',
    ring: null,
    error: 'region-timeout',
  });
  // The count says to ask again, never to try a state or a country.
  const counted = await createAnalystEngine({
    getRecords: () => [],
    resolveRegionRing: (name, options) => areas.resolveRegion(name, options),
    getViewContext: () => ({ lat: 27.7, lon: 85.3, viewRadiusKm: 150 }),
  }).query({ layers: ['flights'], scope: { kind: 'region', name: 'Bagmati' } });
  assert.equal(counted.code, 'region-timeout');
  assert.match(counted.error, /ask again in a moment/);
  assert.doesNotMatch(counted.error, /try a state/);
  // A place no outline source can ever trace is no slow lookup.
  const off = makeAreas({
    annotationResolver: fakeLadder({
      outline: { unavailable: true, retryable: false },
    }),
  });
  assert.equal(await off.areas.resolveRegion('Bagmati'), null);
});

test('a city with no boundary is counted over a radius around its geocoded point', async () => {
  const asked = [];
  const placeSearch = {
    geocode: async (name) => {
      asked.push(name);
      return /springfield/i.test(name)
        ? {
            answered: true,
            place: {
              lat: 39.8,
              lng: -89.65,
              name: 'Springfield',
              label: 'Springfield, IL, USA',
              types: ['locality', 'political'],
            },
          }
        : /gotham/i.test(name)
          ? {
              answered: true,
              place: {
                lat: 40.7,
                lng: -74,
                label: 'Gotham Street',
                types: ['route'],
              },
            }
          : { answered: true, place: null };
    },
  };
  const { areas } = makeAreas({
    placeSearch,
    annotationResolver: fakeLadder({ outline: null }),
  });
  const city = await areas.resolveRegion('Springfield');
  assert.deepEqual(city.center, { lat: 39.8, lon: -89.65 });
  assert.ok(city.radiusKm > 0);
  assert.equal(city.approximate, true);
  assert.equal(pointInPreparedArea(city.prepared, 39.8, -89.65), true);
  assert.equal(pointInPreparedArea(city.prepared, 41.9, -87.6), false);
  // A street, or a name nothing matches, is no city to put a radius around.
  assert.equal(await areas.resolveRegion('Gotham'), null);
  assert.equal(await areas.resolveRegion('Atlantis'), null);
  assert.deepEqual(asked, ['Springfield', 'Gotham', 'Atlantis']);
});

test('a slow lookup picks a place by the view it was asked over, also after the camera flies', async () => {
  const pack = Promise.withResolvers();
  let pose = { lat: 39.96, lon: -83.0, height: 60_000 };
  const viewer = {};
  bindRenderer(viewer, {
    camera: {
      ...fakeCameraPort().port,
      pose: () => pose,
      viewRectangle: () => ({
        west: pose.lon - 1,
        south: pose.lat - 1,
        east: pose.lon + 1,
        north: pose.lat + 1,
      }),
    },
  });
  const biases = [];
  const outlineAsks = [];
  const { areas } = makeAreas({
    viewer,
    // The bundled places are the real ones: Springfield, Ohio is near Columbus.
    annotationResolver: createAnnotationResolver({
      featureSource: Object.fromEntries(
        FEATURE_SOURCE_METHODS.map((method) => [
          method,
          async () => ({ unavailable: true, retryable: false }),
        ]),
      ),
      outlineRungs: createOutlineRungs({
        nominatim: {
          lookup: async (ask) => {
            outlineAsks.push(ask);
            return null;
          },
        },
      }),
    }),
    findRegion: () => pack.promise,
    placeSearch: {
      geocode: async (_name, { bias }) => {
        biases.push(bias);
        return {
          answered: true,
          place: {
            lat: 53.96,
            lng: -1.08,
            name: 'Nowhereville',
            label: 'Nowhereville, UK',
            types: ['locality', 'political'],
          },
        };
      },
    },
  });
  const over = (region) =>
    pointInPreparedArea(region.prepared, 39.92, -83.81) ? 'Ohio' : 'elsewhere';
  const pending = areas.resolveRegion('Springfield');
  // A name no bundled place has is searched near that view too.
  const searched = areas.resolveRegion('Nowhereville');
  pose = { lat: 39.8, lon: -89.65, height: 60_000 };
  pack.resolve(null);
  assert.equal(over(await pending), 'Ohio');
  await searched;
  assert.ok(biases.length > 0);
  for (const bias of biases)
    assert.equal(bias, '38.9600,-84.0000|40.9600,-82.0000');
  assert.deepEqual(
    outlineAsks.map(({ query, lat, lon }) => ({ query, lat, lon })),
    [{ query: 'Nowhereville', lat: 39.96, lon: -83.0 }],
  );
});

test('a boundary lookup that threw is asked again, never a radius around the city', async () => {
  const hostAsked = [];
  const { areas } = makeAreas({
    placeSearch: {
      geocode: async () => ({
        answered: true,
        place: {
          lat: 39.8,
          lng: -89.65,
          name: 'Springfield',
          types: ['locality', 'political'],
        },
      }),
    },
    annotationResolver: {
      resolveAnnotationTarget: async () => {
        throw new Error('503 Service Unavailable');
      },
    },
    resolveNamedScope: async (name) => {
      hostAsked.push(name);
      return null;
    },
  });
  assert.deepEqual(await areas.resolveRegion('Springfield'), {
    name: 'Springfield',
    ring: null,
    error: 'region-timeout',
  });
  assert.deepEqual(hostAsked, ['Springfield'], 'the host resolver is asked');
});

test('an area around a landmark uses its enclosing outline, else a labelled buffer', async () => {
  const around = (outline, extra = {}) => ({
    resolveAnnotationTarget: async (request) => {
      assert.equal(request.entityKind, 'compound', 'grounds, not the building');
      return {
        lat: 37.7955,
        lon: -122.3937,
        label: 'Ferry Building',
        ring: null,
        ...(outline === undefined
          ? {}
          : { resolveOutline: async () => outline }),
        ...extra,
      };
    },
  });
  const grounds = makeAreas({
    annotationResolver: around({
      ring: square(-122.395, 37.794, -122.392, 37.797),
      polygons: [[square(-122.395, 37.794, -122.392, 37.797)]],
      synthesized: false,
      outlineSource: 'openfreemap',
    }),
  });
  const real = await grounds.areas.resolveAreaAction({
    query: 'Ferry Building, San Francisco',
    around: true,
  });
  assert.equal(real.ok, true);
  assert.equal(real.source, 'openfreemap');
  assert.equal(real.approximate, undefined);
  assert.equal(real.drawn, true, 'an around-area is always drawn');
  assert.equal(real.display.basis, 'enclosing mapped area');
  assert.equal(real.name, 'Ferry Building');

  // No enclosing outline (Nominatim off, nothing in the tiles): a buffer.
  const bare = makeAreas({
    annotationResolver: around({ unavailable: true, retryable: false }),
  });
  const approx = await bare.areas.resolveAreaAction({
    query: 'Ferry Building',
    around: true,
  });
  assert.equal(approx.ok, true);
  assert.equal(approx.approximate, true);
  assert.equal(approx.source, 'approximate');
  assert.match(approx.say, /^Rough area around Ferry Building/);
  assert.equal(approx.display.basis, '250 m around the landmark');
  assert.equal(bare.annotations.calls[0][0].approximate, true, 'drawn dashed');
  assert.ok(approx.areaKm2 > 0.15 && approx.areaKm2 < 0.25);

  // A buffer the ladder sized itself is still a buffer.
  const sized = makeAreas({
    annotationResolver: around({
      ring: square(-122.395, 37.794, -122.392, 37.797),
      synthesized: true,
    }),
  });
  const disc = await sized.areas.resolveAreaAction({
    query: 'Ferry Building',
    around: true,
  });
  assert.equal(disc.approximate, true);

  // A radius the user gave never needs the outline, so it is never looked up.
  let outlineLookups = 0;
  const radius = makeAreas({
    annotationResolver: {
      resolveAnnotationTarget: async () => ({
        lat: 37.7955,
        lon: -122.3937,
        ring: null,
        resolveOutline: async () => {
          outlineLookups += 1;
          return null;
        },
      }),
    },
  });
  const sizedBuffer = await radius.areas.resolveAreaAction({
    query: 'Ferry Building',
    around: true,
    radiusM: 400,
  });
  assert.equal(sizedBuffer.display.basis, '400 m around the landmark');
  assert.equal(outlineLookups, 0, 'no outline request for a sized buffer');

  const missing = makeAreas({
    annotationResolver: { resolveAnnotationTarget: async () => null },
  });
  const lost = await missing.areas.resolveAreaAction({
    query: 'Nowhere Hall',
    around: true,
  });
  assert.equal(lost.code, 'AREA_NOT_FOUND');
});

test('a superseded resolve returns cancelled and draws nothing', async () => {
  const { areas, annotations } = makeAreas();
  let current = true;
  const pending = areas.resolveAreaAction(
    { query: 'Bagmati', draw: true },
    { isCurrent: () => current },
  );
  current = false;
  const result = await pending;
  assert.equal(result.code, 'CANCELLED');
  assert.equal(annotations.calls.length, 0);
});

test('spoken areas round to two significant figures', () => {
  assert.equal(spokenArea(20_312.4), 'about 20,000 km²');
  assert.equal(spokenArea(0.196), 'about 0.2 km²');
  assert.equal(spokenArea(1234), 'about 1,200 km²');
  assert.equal(spokenArea(0), null);
});

// ── Review regressions: board ownership, eviction, runner replacement ──

/** Annotations fake with the engine's board generation and clear(). */
function boardAnnotations() {
  const fake = fakeAnnotations();
  let generation = 0;
  fake.generation = () => generation;
  fake.clear = () => {
    generation += 1;
    fake.marks.length = 0;
  };
  return fake;
}

test('a clear during a slow lookup is not undone by a late outline', async () => {
  let release;
  const annotations = boardAnnotations();
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const areas = createVoiceAreas({
    viewer: {},
    annotations,
    findRegion: async () => null,
    findAdminCandidates: async () => [],
    annotationResolver: fakeLadder({ delay: gate }),
  });
  const pending = areas.resolveAreaAction({ query: 'Bagmati', draw: true });
  await turns();
  annotations.clear(); // the person clears the map while the lookup runs
  release();
  const result = await pending;
  assert.equal(result.ok, true, 'the area itself still resolves');
  assert.equal(result.drawn, false);
  assert.match(result.notDrawn, /cleared/);
  assert.equal(result.partial, true);
  assert.match(result.say, /couldn't draw the outline:.*cleared/i);
  assert.equal(annotations.calls.length, 0, 'nothing drawn, no camera flight');
  // Asked again after the clear, it draws.
  const again = await areas.resolveAreaAction({ query: 'Bagmati', draw: true });
  assert.equal(again.drawn, true);
});

test('an outlined area keeps its full geometry past store eviction', async () => {
  const { areas } = makeAreas();
  const resolved = await areas.resolveAreaAction({
    query: 'Bagmati',
    draw: true,
  });
  // Far more areas than the store holds, none of them on the map.
  for (let i = 0; i < 40; i += 1)
    areas.store.put({
      geometry: [[square(i, 0, i + 0.5, 0.5)]],
      name: `filler ${i}`,
      source: 'osm',
    });
  const scope = await areas.resolveAreaScope({ kind: 'annotation' });
  assert.equal(scope.ok, true);
  assert.equal(scope.area.areaId, resolved.areaId);
  assert.equal(
    pointInPreparedArea(scope.area.prepared, 27.65, 85.35),
    false,
    'the hole is still a hole',
  );
  assert.equal(areas.store.has(resolved.areaId), true);
});

test('an outline from before a page reload asks to resolve again, never counts its drawing', async () => {
  const annotations = fakeAnnotations();
  const first = createVoiceAreas({
    viewer: {},
    annotations,
    annotationResolver: fakeLadder(),
    findRegion: async () => null,
    findAdminCandidates: async () => [],
  });
  await first.resolveAreaAction({ query: 'Bagmati', draw: true });
  // A new runner means a reloaded page: the store is new while the persisted
  // outline stays on the map. A mic restart keeps the runner (and handles);
  // see integrationContract.test.mjs.
  const second = createVoiceAreas({
    viewer: {},
    annotations,
    findRegion: async () => null,
    findAdminCandidates: async () => [],
  });
  const scope = await second.resolveAreaScope({ kind: 'annotation' });
  assert.equal(scope.ok, false);
  assert.equal(scope.code, 'AREA_EXPIRED');
});

test('a voice outline without an area handle counts over every part it drew', async () => {
  const { areas, annotations } = makeAreas();
  annotations.marks.push({
    id: 'anno-9',
    ring: square(0, 0, 1, 1),
    polygons: [[square(0, 0, 1, 1)], [square(2, 2, 3, 3)]],
    label: 'Presidio',
    origin: 'voice',
    createdAt: 99,
  });
  const scope = await areas.resolveAreaScope({ kind: 'annotation' });
  assert.equal(scope.ok, true);
  assert.equal(scope.area.approximate, false);
  assert.equal(pointInPreparedArea(scope.area.prepared, 2.5, 2.5), true);
  annotations.marks.push({
    id: 'anno-10',
    ring: square(5, 5, 6, 6),
    label: 'Around the pier',
    origin: 'voice',
    synthesized: true,
    createdAt: 100,
  });
  const buffer = await areas.resolveAreaScope({ kind: 'annotation' });
  assert.equal(buffer.area.approximate, true, 'a buffer says approximate');
});

test('an area around a landmark keeps the enclosing feature’s parts and holes', async () => {
  const { areas, annotations } = makeAreas({
    annotationResolver: {
      resolveAnnotationTarget: async () => ({
        lat: 37.7955,
        lon: -122.3937,
        ring: null,
        resolveOutline: async () => ({
          ring: square(-122.395, 37.794, -122.392, 37.797),
          polygons: [
            [
              square(-122.395, 37.794, -122.392, 37.797),
              square(-122.394, 37.795, -122.393, 37.796),
            ],
            [square(-122.39, 37.79, -122.389, 37.791)],
          ],
          adminArea: 'Pier Complex',
          synthesized: false,
          outlineSource: 'nominatim',
        }),
      }),
    },
  });
  const result = await areas.resolveAreaAction({
    query: 'Pier Complex',
    around: true,
  });
  assert.equal(result.source, 'osm');
  assert.equal(result.parts, 2);
  assert.equal(result.holes, 1);
  assert.equal(result.approximate, undefined);
  assert.equal(annotations.calls[0][0].polygons.length, 2, 'both parts drawn');
  const scope = await areas.resolveAreaScope({
    kind: 'area',
    areaId: result.areaId,
  });
  assert.equal(
    pointInPreparedArea(scope.area.prepared, 37.7955, -122.3935),
    false,
    'the courtyard hole',
  );
  assert.equal(
    pointInPreparedArea(scope.area.prepared, 37.7905, -122.3895),
    true,
    'the second part',
  );
});

test('a US city from its bundled Census place is the city a natural ask names', async () => {
  const sanFrancisco = () =>
    makeAreas({
      annotationResolver: fakeLadder({
        label: 'San Francisco',
        match: /san francisco/i,
        outline: {
          ring: BAGMATI_POLYGONS[0][0],
          polygons: BAGMATI_POLYGONS,
          adminArea: 'San Francisco',
          adminLevel: 'city',
          synthesized: false,
          outlineSource: 'us-census',
        },
      }),
    });
  for (const level of [undefined, 'natural', 'city']) {
    const { areas } = sanFrancisco();
    const result = await areas.resolveAreaAction({
      query: 'San Francisco',
      ...(level ? { level } : {}),
    });
    assert.equal(result.ok, true, `${level}: ${result.error}`);
    assert.equal(result.name, 'San Francisco');
  }
  // Asked as a state, a city is still not one.
  const { areas } = sanFrancisco();
  const state = await areas.resolveAreaAction({
    query: 'San Francisco',
    level: 'admin1',
  });
  assert.equal(state.ok, false);
  assert.equal(state.code, 'AREA_IDENTITY_MISMATCH');
});

test('resolve_area honors explicit draw: false with around: true while keeping default draw for around', async () => {
  for (const [extra, expectedDrawn, expectedCalls] of [
    [{ draw: false }, undefined, 0],
    [{}, true, 1],
  ]) {
    const h = makeAreas();
    const res = await h.areas.resolveAreaAction({
      query: 'Bagmati',
      around: true,
      ...extra,
    });
    assert.equal(res.ok, true);
    assert.equal(res.drawn, expectedDrawn);
    assert.equal(h.annotations.calls.length, expectedCalls);
  }
});

test('an area found by its name is marked so; a drawn one and one around a landmark are not', async () => {
  const { areas, annotations } = makeAreas();
  await annotations.annotate([
    { type: 'area', manual: true, ring: square(0, 0, 1, 1), label: null },
  ]);
  const drawn = await areas.resolveAreaScope({ kind: 'drawn' });
  assert.equal(drawn.area.name, 'the drawn area');
  assert.equal(drawn.area.namedPlace, undefined);
  for (const [extra, namedPlace] of [
    [{}, true],
    [{ around: true, draw: false }, undefined],
  ]) {
    const { areaId } = await areas.resolveAreaAction({
      query: 'Bagmati',
      ...extra,
    });
    const { area } = await areas.resolveAreaScope({ kind: 'area', areaId });
    assert.equal(area.namedPlace, namedPlace);
  }
});

test('resolveNamedScope silently resolves strategic places without overriding Natural Earth polygons or ambiguity', async () => {
  const strategicCalls = [];
  const { areas, annotations } = makeAreas({
    findAdminCandidates: async (name) => {
      if (/^punjab$/i.test(name)) return PUNJABS;
      if (/^texas$/i.test(name)) {
        return [
          {
            kind: 'state',
            name: 'Texas',
            country: 'United States',
            source: 'natural-earth',
            polygons: [[square(-106, 26, -94, 36)]],
          },
        ];
      }
      return [];
    },
    resolveNamedScope: async (name) => {
      strategicCalls.push(name);
      return /hormuz/i.test(name)
        ? {
            name: 'Strait of Hormuz',
            kind: 'strait',
            center: { lat: 26.56, lon: 56.25 },
            radiusKm: 130,
            source: 'curated-places',
            approximate: true,
          }
        : null;
    },
  });

  const texas = await areas.resolveRegion('Texas');
  assert.equal(texas?.name, 'Texas');
  assert.equal(texas?.source, 'natural-earth');
  assert.deepEqual(strategicCalls, []);

  assert.equal((await areas.resolveRegion('Punjab')).needsClarification, true);
  assert.deepEqual(strategicCalls, []);

  const hormuz = await areas.resolveRegion('Strait of Hormuz');
  assert.equal(hormuz?.name, 'Strait of Hormuz');
  assert.deepEqual(hormuz?.center, { lat: 26.56, lon: 56.25 });
  assert.equal(hormuz?.radiusKm, 130);
  assert.equal(annotations.calls.length, 0);
  assert.deepEqual(strategicCalls, ['Strait of Hormuz']);

  const scope = await areas.resolveAreaScope({
    kind: 'area',
    areaId: hormuz.areaId,
  });
  assert.equal(scope.ok, true);
  assert.deepEqual(scope.area.center, { lat: 26.56, lon: 56.25 });
  assert.equal(scope.area.radiusKm, 130);
  assert.ok(Array.isArray(scope.area.bbox));
});

test('resolveNamedScope supports bbox-only approximate scopes (polar & antimeridian-safe)', async () => {
  const { pointInPreparedArea } = await import('../data/areaGeometry.js');
  const { areas } = makeAreas({
    findAdminCandidates: async () => [],
    resolveNamedScope: async (name) => {
      if (/^pacific ocean$/i.test(name)) {
        return {
          name: 'Pacific Ocean',
          bbox: [120, -55, -70, 60],
          source: 'approximate',
          sourceLabel: 'Strategic gazetteer',
          approximate: true,
        };
      }
      if (/^arctic$/i.test(name)) {
        return {
          name: 'Arctic',
          bbox: [-180, 66.5, 180, 90],
          source: 'approximate',
          sourceLabel: 'Strategic gazetteer',
          approximate: true,
        };
      }
      return null;
    },
  });

  const pacific = await areas.resolveRegion('Pacific Ocean');
  assert.equal(pacific?.name, 'Pacific Ocean');
  assert.deepEqual(pacific?.bbox, [120, -55, -70, 60]);
  assert.equal(pacific?.prepared?.bboxOnly, true);
  assert.equal(pointInPreparedArea(pacific.prepared, 21, -157), true);
  assert.equal(pointInPreparedArea(pacific.prepared, 48, 2), false);

  const arctic = await areas.resolveRegion('Arctic');
  assert.equal(arctic?.name, 'Arctic');
  assert.equal(pointInPreparedArea(arctic.prepared, 80, 15), true);
  assert.equal(pointInPreparedArea(arctic.prepared, 50, 15), false);
});

/** A geocoder-only anchor: a named natural feature with no traceable outline. */
function naturalFeatureLadder({ viewport, outline = null, calls = [] } = {}) {
  return {
    calls,
    async resolveAnnotationTarget(request) {
      calls.push(request);
      if (!/lake ohrid|mount erebus/i.test(request.target)) return null;
      return {
        lat: 41.0,
        lon: 20.75,
        label: /erebus/i.test(request.target) ? 'Mount Erebus' : 'Lake Ohrid',
        ring: null,
        source: 'geocode',
        naturalFeature: true,
        ...(viewport ? { viewport } : {}),
        resolveOutline: async () => outline,
      };
    },
  };
}

test('coordinates are a 10 km circle around the point, labelled approximate', async () => {
  const { areas } = makeAreas();
  const shown = await areas.resolveAreaAction({ query: '25.25, 56.62' });
  assert.equal(shown.ok, true);
  assert.equal(shown.approximate, true);
  assert.equal(shown.name, '25.2500° N, 56.6200° E');
  const region = await areas.resolveRegion('25.25, 56.62');
  assert.equal(pointInPreparedArea(region.prepared, 25.33, 56.62), true);
  assert.equal(pointInPreparedArea(region.prepared, 25.35, 56.62), false);
  // A level asks for an administrative unit, never a circle.
  const city = await areas.resolveAreaAction({
    query: '25.25, 56.62',
    level: 'city',
  });
  assert.equal(city.ok, false);
});

test('the Strait of Hormuz resolves offline to an approximate circle, labelled so', async () => {
  const { areas, annotations } = makeAreas();
  const region = await areas.resolveRegion('Strait of Hormuz');
  assert.equal(region?.name, 'Strait of Hormuz');
  assert.equal(region.approximate, true);
  assert.equal(region.sourceLabel, 'approximate outline');
  assert.equal(pointInPreparedArea(region.prepared, 26.57, 56.25), true);
  assert.equal(
    pointInPreparedArea(region.prepared, 25.3, 55.3),
    false,
    'Dubai is not in the strait',
  );

  const shown = await areas.resolveAreaAction({ query: 'Hormuz Strait' });
  assert.equal(shown.ok, true);
  assert.equal(shown.approximate, true);
  assert.equal(shown.source, 'approximate');
  assert.equal(shown.display.source, 'approximate outline');
  assert.match(shown.say, /^Rough area around Strait of Hormuz/);
  assert.equal(shown.display.basis, 'buffer sized to the place');
  assert.equal(annotations.calls.length, 0, 'nothing drawn unless asked');

  // Counting over it says the area is approximate, to the model and on screen.
  const engine = createAnalystEngine({
    getRecords: () => [
      { id: 'TANKER1', lat: 26.57, lon: 56.25, speedKts: 11 },
      { id: 'DUBAI1', lat: 25.27, lon: 55.29, speedKts: 0 },
    ],
    resolveRegionRing: (name, options) => areas.resolveRegion(name, options),
    getViewContext: () => ({ lat: 26.5, lon: 56.3, viewRadiusKm: 300 }),
  });
  const count = await engine.query({
    layers: ['ais-live-vessels'],
    scope: { kind: 'region', name: 'Strait of Hormuz' },
  });
  assert.equal(count.ok, true, count.error);
  assert.equal(count.count, 1);
  assert.equal(count.scopeLabel, 'over Strait of Hormuz (approximate outline)');
  assert.match(count.display.scope, /approximate outline/);
  const card = presentResult('analyst_query', count);
  assert.match(card.display.title, /approximate outline/);
});

test('"Pas-de-Calais" stays the French department, not the Dover circle', async () => {
  const { areas } = makeAreas({
    annotationResolver: {
      async resolveAnnotationTarget(request) {
        if (!/calais/i.test(request.target)) return null;
        return {
          lat: 50.49,
          lon: 2.29,
          label: 'Pas-de-Calais, Hauts-de-France, France',
          ring: square(1.55, 50.02, 3.19, 51.0),
          source: 'bundled',
        };
      },
    },
  });
  const region = await areas.resolveRegion('Pas-de-Calais');
  assert.notEqual(region?.name, 'Strait of Dover');
  assert.equal(
    pointInPreparedArea(region.prepared, 50.29, 2.78),
    true,
    'Arras is in the department',
  );
  for (const query of ['Strait of Dover', 'Dover Strait']) {
    const strait = await makeAreas().areas.resolveRegion(query);
    assert.equal(strait?.name, 'Strait of Dover', query);
    assert.equal(strait.approximate, true, query);
  }
});

test('a river-shaped extent does not become a circle over unrelated seaports', async () => {
  const { areas } = makeAreas({
    annotationResolver: {
      async resolveAnnotationTarget(request) {
        if (!/thames/i.test(request.target)) return null;
        return {
          lat: 51.5,
          lon: -0.5,
          label: 'Thames',
          ring: null,
          source: 'geocode',
          naturalFeature: true,
          viewport: {
            low: { latitude: 51.4, longitude: -2.03 },
            high: { latitude: 51.75, longitude: 0.9 },
          },
          resolveOutline: async () => null,
        };
      },
    },
  });
  const region = await areas.resolveRegion('Thames');
  assert.equal(
    Boolean(
      region?.prepared && pointInPreparedArea(region.prepared, 50.9, -1.4),
    ),
    false,
    'Southampton is not on the Thames',
  );
});

test('a strait spelled another way resolves to the marine pack polygon, not a circle', async () => {
  const { findNaturalRegion } = await import('../data/naturalEarthRegions.js');
  const { areas } = makeAreas({ findRegion: findNaturalRegion });
  for (const [query, name] of [
    ['Strait of Taiwan', 'Taiwan Strait'],
    ['Singapore Strait', 'Strait of Singapore'],
    ['Strait of Bosphorus', 'Bosporus'],
  ]) {
    const region = await areas.resolveRegion(query);
    assert.equal(region?.name, name, query);
    assert.equal(region.source, 'natural-earth', query);
    assert.equal(region.approximate, false, query);
  }
});

test('a natural feature the geocoder finds without a polygon is a circle sized from its extent', async () => {
  const viewport = {
    low: { latitude: 40.85, longitude: 20.6 },
    high: { latitude: 41.2, longitude: 20.9 },
  };
  for (const outline of [null, { unavailable: true, retryable: false }]) {
    const { areas } = makeAreas({
      annotationResolver: naturalFeatureLadder({ viewport, outline }),
    });
    const result = await areas.resolveAreaAction({ query: 'Lake Ohrid' });
    assert.equal(result.ok, true, result.error);
    assert.equal(result.name, 'Lake Ohrid');
    assert.equal(result.approximate, true);
    assert.equal(result.display.source, 'approximate outline');
    assert.equal(result.display.basis, 'buffer sized to the place');
    // The circle holds the whole extent and not much more.
    const [w, s, e, n] = result.bbox;
    assert.ok(w <= 20.6 && e >= 20.9 && s <= 40.85 && n >= 41.2);
    assert.ok(
      result.areaKm2 > 1_000 && result.areaKm2 < 2_500,
      `${result.areaKm2}`,
    );
  }
});

test('a natural feature whose outline lookup failed for now is asked again, not kept as a circle', async () => {
  const viewport = {
    low: { latitude: 40.85, longitude: 20.6 },
    high: { latitude: 41.2, longitude: 20.9 },
  };
  let outline; // undefined: the lookup failed for now
  const ladder = naturalFeatureLadder({ viewport });
  const { areas } = makeAreas({
    annotationResolver: {
      async resolveAnnotationTarget(request) {
        const anchor = await ladder.resolveAnnotationTarget(request);
        return anchor && { ...anchor, resolveOutline: async () => outline };
      },
    },
  });
  const first = await areas.resolveRegion('Lake Ohrid');
  assert.equal(first?.error, 'region-timeout');
  const shown = await areas.resolveAreaAction({ query: 'Lake Ohrid' });
  assert.equal(shown.ok, false);
  assert.equal(shown.code, 'AREA_UNAVAILABLE');

  // The source is back and has the real outline: the next ask gets it.
  outline = { ring: square(20.62, 40.9, 20.85, 41.17), outlineSource: 'osm' };
  const again = await areas.resolveRegion('Lake Ohrid');
  assert.equal(again?.name, 'Lake Ohrid');
  assert.equal(again.approximate, false);
});

test('a natural feature with no extent still refuses cleanly', async () => {
  const empty = makeAreas({ annotationResolver: naturalFeatureLadder() });
  const none = await empty.areas.resolveAreaAction({ query: 'Lake Ohrid' });
  assert.equal(none.ok, false);
  assert.equal(none.code, 'AREA_NOT_FOUND');
  assert.equal(await empty.areas.resolveRegion('Mount Erebus'), null);
  // An administrative ask never takes a natural feature's circle.
  const asked = makeAreas({
    annotationResolver: naturalFeatureLadder({
      viewport: {
        low: { latitude: 40.85, longitude: 20.6 },
        high: { latitude: 41.2, longitude: 20.9 },
      },
    }),
  });
  const admin = await asked.areas.resolveAreaAction({
    query: 'Lake Ohrid',
    level: 'admin1',
  });
  assert.equal(admin.ok, false);
});

test('a host gazetteer answers a curated strait first; the built-in circle is the fallback', async () => {
  const asked = [];
  const host = (answer) => async (name) => {
    asked.push(name);
    return answer;
  };
  const hosted = makeAreas({
    resolveNamedScope: host({
      name: 'Strait of Hormuz',
      center: { lat: 26.6, lon: 56.4 },
      radiusKm: 120,
      source: 'approximate',
      sourceLabel: 'Host gazetteer',
      approximate: true,
    }),
  });
  const region = await hosted.areas.resolveRegion('Hormuz');
  assert.deepEqual(asked, ['Hormuz']);
  assert.deepEqual(region?.center, { lat: 26.6, lon: 56.4 });
  assert.equal(region.radiusKm, 120);
  assert.equal(region.sourceLabel, 'Host gazetteer');

  // The host has nothing: the built-in circle answers.
  asked.length = 0;
  const empty = makeAreas({ resolveNamedScope: host(null) });
  const fallback = await empty.areas.resolveRegion('Hormuz');
  assert.deepEqual(asked, ['Hormuz']);
  assert.equal(fallback?.name, 'Strait of Hormuz');
  assert.equal(fallback.radiusKm, 60);
  assert.equal(fallback.sourceLabel, 'approximate outline');
  assert.equal(fallback.approximate, true);
});

test('resolve_area and analyst_query take the host gazetteer’s shape for the same strait', async () => {
  // A corridor polygon of the host's own, not a circle.
  const corridor = square(55.6, 25.9, 57.2, 27.0);
  const asked = [];
  const { areas } = makeAreas({
    resolveNamedScope: async (name) => {
      asked.push(name);
      return /hormuz/i.test(name)
        ? {
            name: 'Strait of Hormuz',
            ring: corridor,
            source: 'approximate',
            sourceLabel: 'Host gazetteer',
          }
        : null;
    },
  });
  const shown = await areas.resolveAreaAction({ query: 'Strait of Hormuz' });
  assert.equal(shown.ok, true, shown.error);
  assert.equal(shown.name, 'Strait of Hormuz');
  assert.deepEqual(shown.bbox, [55.6, 25.9, 57.2, 27]);
  assert.equal(shown.display.source, 'Host gazetteer');
  assert.deepEqual(asked, ['Strait of Hormuz']);

  // The same name counted: inside the host's corridor, outside Core's circle.
  const engine = createAnalystEngine({
    getRecords: () => [{ id: 'EAST1', lat: 26.0, lon: 57.1, speedKts: 9 }],
    resolveRegionRing: (name, options) => areas.resolveRegion(name, options),
    getViewContext: () => ({ lat: 26.5, lon: 56.3, viewRadiusKm: 300 }),
  });
  const count = await engine.query({
    layers: ['ais-live-vessels'],
    scope: { kind: 'region', name: 'Strait of Hormuz' },
  });
  assert.equal(count.ok, true, count.error);
  assert.equal(count.count, 1);
  assert.match(count.display.scope, /Host gazetteer/);

  // The host has nothing for a geocoded natural feature: its extent circle.
  const lake = makeAreas({
    annotationResolver: naturalFeatureLadder({
      viewport: {
        low: { latitude: 40.85, longitude: 20.6 },
        high: { latitude: 41.2, longitude: 20.9 },
      },
    }),
    resolveNamedScope: async () => null,
  });
  const ohrid = await lake.areas.resolveAreaAction({ query: 'Lake Ohrid' });
  assert.equal(ohrid.ok, true, ohrid.error);
  assert.equal(ohrid.approximate, true);
  assert.equal(ohrid.display.source, 'approximate outline');
  // …and the host's shape when it has one, before that circle.
  const hostLake = makeAreas({
    annotationResolver: naturalFeatureLadder({
      viewport: {
        low: { latitude: 40.85, longitude: 20.6 },
        high: { latitude: 41.2, longitude: 20.9 },
      },
    }),
    resolveNamedScope: async () => ({
      name: 'Lake Ohrid',
      ring: square(20.65, 40.9, 20.85, 41.15),
      source: 'approximate',
    }),
  });
  const hosted = await hostLake.areas.resolveAreaAction({
    query: 'Lake Ohrid',
  });
  assert.deepEqual(hosted.bbox, [20.65, 40.9, 20.85, 41.15]);
});

test('a host answer with only an extent is the same rectangle in resolve_area and analyst_query', async () => {
  const hostBox = (bbox) =>
    makeAreas({
      resolveNamedScope: async (name) =>
        /hormuz/i.test(name)
          ? {
              name: 'Strait of Hormuz',
              bbox,
              source: 'approximate',
              sourceLabel: 'Host gazetteer',
              basis: 'Approximate extent of Strait of Hormuz',
              approximate: true,
            }
          : null,
    });
  const { areas } = hostBox([55.2, 25.8, 57.3, 27.2]);
  const shown = await areas.resolveAreaAction({ query: 'Strait of Hormuz' });
  assert.equal(shown.ok, true, shown.error);
  assert.deepEqual(shown.bbox, [55.2, 25.8, 57.3, 27.2]);
  assert.equal(shown.approximate, true);
  assert.equal(shown.display.source, 'Host gazetteer');
  assert.equal(shown.display.basis, 'Approximate extent of Strait of Hormuz');
  assert.match(shown.say, /^Rough area around Strait of Hormuz/);
  const scope = await areas.resolveAreaScope({
    kind: 'area',
    areaId: shown.areaId,
  });
  // Inside the box, outside Core's 60 km circle.
  assert.equal(pointInPreparedArea(scope.area.prepared, 25.9, 57.2), true);

  const engine = createAnalystEngine({
    getRecords: () => [{ id: 'EAST1', lat: 25.9, lon: 57.2, speedKts: 9 }],
    resolveRegionRing: (name, options) => areas.resolveRegion(name, options),
    resolveAreaScope: (s) => areas.resolveAreaScope(s),
    getViewContext: () => ({ lat: 26.5, lon: 56.3, viewRadiusKm: 300 }),
  });
  for (const scopeArg of [
    { kind: 'region', name: 'Strait of Hormuz' },
    { kind: 'area', areaId: shown.areaId },
  ]) {
    const count = await engine.query({
      layers: ['ais-live-vessels'],
      scope: scopeArg,
    });
    assert.equal(count.ok, true, count.error);
    assert.equal(count.count, 1, scopeArg.kind);
    assert.match(count.scopeLabel, /\(approximate outline\)$/);
    const narrowed = await engine.query({
      followUp: true,
      filters: [{ field: 'speedKts', op: 'gt', value: 5 }],
    });
    assert.equal(narrowed.count, 1, scopeArg.kind);
    for (const { areaKind } of [count, narrowed])
      assert.equal(areaKind, 'place_box', scopeArg.kind);
  }

  // A box across 180° stays as today: the ladder's own answer.
  const across = hostBox([179, 25.8, -179, 27.2]);
  const crossing = await across.areas.resolveAreaAction({
    query: 'Strait of Hormuz',
  });
  assert.equal(crossing.ok, true);
  assert.equal(crossing.display.source, 'approximate outline');
  assert.notDeepEqual(crossing.bbox, [179, 25.8, -179, 27.2]);
});

const geocoder = (places) => ({
  async geocode(query) {
    const place = places[query];
    return { place: place ? { name: query, ...place } : null };
  },
});
const ARUSHA = { Arusha: { lat: -3.37, lng: 36.69 } };

test("an hour's flight is a drawn, countable circle with its aircraft assumed", async () => {
  const opened = [];
  const { areas, annotations } = makeAreas({
    placeSearch: geocoder(ARUSHA),
    openAreaPage: (id) => opened.push(id),
  });
  const result = await areas.resolveAreaAction({
    query: 'Arusha',
    reach: { minutes: 60 },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.reach, {
    minutes: 60,
    by: 'jetliner',
    roundTrip: false,
    assumed: true,
    radiusKm: 850,
  });
  assert.equal(result.approximate, true);
  assert.match(
    result.say,
    /850 km around Arusha: 1 h by jetliner, the aircraft assumed/,
  );
  const [spec] = annotations.calls[0];
  assert.equal(spec.approximate, true, 'dashed');
  assert.equal(spec.areaId, result.areaId);
  assert.equal(spec.label, 'Arusha · 1 h · Jetliner');
  assert.deepEqual(opened, [result.annotationId], 'its page opens in Context');
  const { area } = await areas.resolveAreaScope({
    kind: 'area',
    areaId: result.areaId,
  });
  assert.equal(
    pointInPreparedArea(area.prepared, -1.29, 36.82),
    true,
    'Nairobi',
  );
  assert.equal(
    pointInPreparedArea(area.prepared, 9.0, 38.75),
    false,
    'Addis Ababa',
  );
  assert.equal(area.radiusKm, 850);
});

test('a named aircraft decides, then the selected one, then a jetliner', async () => {
  const at = { lat: 10, lon: 20, label: 'N1' };
  const asked = async (reach, aircraftClass) => {
    const { areas } = makeAreas({
      placeSearch: geocoder(ARUSHA),
      selectedAircraft: () => aircraftClass && { ...at, aircraftClass },
    });
    const { reach: got } = await areas.resolveAreaAction({
      query: 'Arusha',
      reach: { minutes: 60, ...reach },
    });
    return [got.by, got.assumed];
  };
  assert.deepEqual(await asked({ by: 'jetliner' }, 'helicopter'), [
    'jetliner',
    false,
  ]);
  assert.deepEqual(await asked({}, 'helicopter'), ['helicopter', false]);
  assert.deepEqual(await asked({}, 'fastjet'), ['jetliner', true]);
  assert.deepEqual(await asked({}, null), ['jetliner', true]);
});

test('a flight time rounds to whole minutes before hours, by voice and on screen', async () => {
  for (const [minutes, spoken, shown] of [
    [59.6, '1 h by', '1 h ·'],
    [119.7, '2 h by', '2 h ·'],
    [90.4, '1 h 30 min by', '1 h 30 min ·'],
    [59.4, '59 min by', '59 min ·'],
  ]) {
    const { areas, annotations } = makeAreas({
      placeSearch: geocoder(ARUSHA),
    });
    const { say } = await areas.resolveAreaAction({
      query: 'Arusha',
      reach: { minutes },
    });
    assert.ok(say.includes(`Arusha: ${spoken}`), say);
    const { label } = annotations.calls[0][0];
    assert.ok(label.includes(`Arusha · ${shown}`), label);
  }
});

test('a flight from coordinates is named by both of them, from a place by its first part', async () => {
  const at = { lat: -85, lng: 20 };
  for (const [query, name] of [
    ['-85, 20', '-85, 20'],
    ['Arusha, Tanzania', 'Arusha'],
  ]) {
    const { areas, annotations } = makeAreas({
      placeSearch: geocoder({ [query]: at }),
    });
    const { say } = await areas.resolveAreaAction({
      query,
      reach: { minutes: 60 },
    });
    assert.ok(say.includes(`around ${name}: `), say);
    assert.ok(annotations.calls[0][0].label.startsWith(`${name} · `));
  }
});

for (const locale of ['ar', 'he', 'en'])
  test(`the place in a flight-time card's title keeps its order in ${locale}`, async (t) => {
    t.after(() => setLocale('en'));
    setLocale(locale);
    for (const place of ['30 St Mary Axe', '-85, 20']) {
      const { areas, annotations } = makeAreas({
        placeSearch: geocoder({ [place]: { lat: -85, lng: 20 } }),
      });
      const result = await areas.resolveAreaAction({
        query: place,
        reach: { minutes: 45, by: 'helicopter' },
      });
      const { title } = presentResult('resolve_area', result).display;
      assert.ok(
        title.startsWith(
          locale === 'en' ? `${place} · ` : `\u2068${place}\u2069 · `,
        ),
        title,
      );
      // The name saved with the drawing and the spoken line stay plain.
      assert.ok(annotations.calls[0][0].label.startsWith(`${place} · `));
      assert.doesNotMatch(result.say, /[\u2066-\u2069]/);
    }
  });

// Hebrew and German write km as English does.
for (const [locale, area, basis] of [
  [
    'ar',
    '\u2068101,760 كم²\u2069',
    '\u2068180 كم\u2069 · \u2068240 كم/س\u2069',
  ],
  [
    'he',
    '\u2068101,760 קמ"ר\u2069',
    '\u2068180 km\u2069 · \u2068240 km/h\u2069',
  ],
  ['ru', '101 760 км²', '180 км · 240 км/ч'],
  ['de', '101.760 km²', '180 km · 240 km/h'],
  ['en', '101,760 km²', '180 km · 240 km/h'],
])
  test(`an area card gives each number its unit in ${locale}`, async (t) => {
    t.after(() => setLocale('en'));
    setLocale(locale);
    const { areas } = makeAreas({ placeSearch: geocoder(ARUSHA) });
    const result = await areas.resolveAreaAction({
      query: 'Arusha',
      reach: { minutes: 45, by: 'helicopter' },
    });
    const { lines } = presentResult('resolve_area', result).display;
    assert.deepEqual(
      lines.map((line) => line.replaceAll('\u00a0', ' ')),
      [area, basis],
    );
  });

test('a flight time with no place starts at the selected aircraft', async () => {
  const { areas } = makeAreas({
    selectedAircraft: () => ({
      lat: 10,
      lon: 20,
      label: 'KLM1',
      aircraftClass: 'airliner',
    }),
  });
  const result = await areas.resolveAreaAction({ reach: { minutes: 30 } });
  assert.match(result.say, /around KLM1: 30 min by jetliner$/);
  const none = await makeAreas().areas.resolveAreaAction({
    reach: { minutes: 30 },
  });
  assert.equal(none.code, 'BAD_AREA');
});

test('a flight past what can be drawn, or from nowhere, is refused plainly', async () => {
  const { areas, annotations } = makeAreas({ placeSearch: geocoder(ARUSHA) });
  const far = await areas.resolveAreaAction({
    query: 'Arusha',
    reach: { minutes: 1200 },
  });
  assert.equal(far.code, 'AREA_TOO_LARGE');
  assert.match(far.error, /17000 km, more than the 9000 km/);
  const lost = await areas.resolveAreaAction({
    query: 'Nowhere',
    reach: { minutes: 60 },
  });
  assert.equal(lost.code, 'AREA_NOT_FOUND');
  assert.equal(annotations.calls.length, 0);
});

test('an aircraft switched on the page changes what the same handle counts', async () => {
  const { areas, annotations } = makeAreas({ placeSearch: geocoder(ARUSHA) });
  const { areaId } = await areas.resolveAreaAction({
    query: 'Arusha',
    reach: { minutes: 60 },
  });
  const [mark] = annotations.marks;
  mark.reach = { ...mark.reach, by: 'helicopter' };
  assert.equal(areas.store.get(areaId).meta.radiusKm, 240);
  assert.match(areas.store.get(areaId).name, /by helicopter from Arusha/);
  // A mark kept from before a reload: a new store works it out again.
  const later = makeAreas({ annotations }).areas;
  const kept = await later.resolveAreaScope({ kind: 'area', areaId });
  assert.equal(kept.area.radiusKm, 240);
});
