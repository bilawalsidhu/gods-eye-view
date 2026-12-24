// "Which one is…?" after a place search: the places stay on the map as
// numbered pins, and the answer is marked as the very object that was listed.
//
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createGevActionRunner } from './gevActions.js';
import { createReferentRegistry } from './referents.js';
import { createOsmPlacesLayer } from '../layers/osmPlaces/index.js';
import {
  fakeVoiceManager,
  fakeVoiceViewer,
  installVoiceWindow,
} from '../testSupport/voiceRunnerFakes.mjs';
import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';
import { bindFakeDraw } from '../testSupport/fakeDrawPort.mjs';

installVoiceWindow();

const LISBON = JSON.parse(
  readFileSync(
    new URL('../data/fixtures/osm-places-lisbon.json', import.meta.url),
    'utf8',
  ),
);
const KINDS = {
  hospital: ({ amenity }) => amenity === 'hospital',
  school: ({ amenity }) => amenity === 'school',
};

/** A runner over the real OSM Places layer and the Lisbon sample. */
async function conversation() {
  let labels = [];
  const layer = createOsmPlacesLayer({
    overlayHost: {
      setEntries: (_id, entries) => (labels = entries),
      clearSource() {},
      setVisible() {},
    },
    overpassConfigured: async () => true,
  });
  const drawn = {};
  bindFakeDraw(drawn);
  layer.init(drawn);
  layer.enable();
  const marks = [];
  const referents = createReferentRegistry();
  const run = createGevActionRunner({
    viewer: bindFakeCesiumCamera(fakeVoiceViewer()),
    styleManager: {},
    dataManager: fakeVoiceManager([['osm-places', { module: layer }]], {
      isEnabled: (id) => id === 'osm-places',
    }),
    deixis: { referents },
    annotations: {
      list: () => [],
      async annotate(specs) {
        marks.push(...specs);
        return {
          drawn: specs.length,
          failed: 0,
          results: specs.map((spec, index) => ({
            ok: true,
            id: `anno-${index + 1}`,
            label: spec.label,
            latitude: spec.latitude,
            longitude: spec.longitude,
          })),
        };
      },
    },
    areaOptions: {
      findRegion: async () => null,
      findAdminCandidates: async () => [
        {
          kind: 'state',
          name: 'Lisbon',
          country: 'Portugal',
          source: 'natural-earth',
          polygons: [
            [
              [
                [-9.25, 38.69],
                [-9.09, 38.69],
                [-9.09, 38.81],
                [-9.25, 38.81],
                [-9.25, 38.69],
              ],
            ],
          ],
        },
      ],
    },
    osmSearch: async ({ preset }) => ({
      ok: true,
      truncated: false,
      features: LISBON.filter(({ tags }) => KINDS[preset](tags)).map(
        ({ type, id, lat, lon, center, tags }) => ({
          id: `${type}/${id}`,
          ...(center || { lat, lon }),
          tags,
        }),
      ),
    }),
  });
  const { areaId } = await run('resolve_area', {
    query: 'Lisbon',
    level: 'admin1',
  });
  return {
    run,
    areaId,
    marks,
    referents,
    /** The numbered pins now on the map, `{[id]: number}`. */
    pins: () =>
      Object.fromEntries(
        labels
          .filter(({ title }) => /^\d+$/.test(title))
          .map(({ id, title }) => [id, Number(title)]),
      ),
  };
}

const numbersOf = (referents) =>
  Object.fromEntries(referents.map(({ id, n }) => [id, n]));

test('the answer is marked by its number, and the list and its pins stay', async () => {
  const { run, areaId, marks, pins } = await conversation();
  const found = await run('osm_query', { what: 'hospitals', areaId });
  assert.equal(found.referents.length, 5);
  assert.ok(found.count > 5);
  assert.deepEqual(pins(), numbersOf(found.referents));

  const mark = (target) =>
    run('annotate_map', {
      annotations: [{ type: 'area', target, label: `${target} · fact` }],
    });
  const [first, second] = found.referents;
  const marked = await mark('referent:1');
  assert.equal(marked.ok, true, marked.error);
  assert.equal(marks[0].osmId, first.id);
  assert.deepEqual(marks[0].osmTags, [['amenity', 'hospital']]);
  assert.equal(marks[0].latitude, first.lat);
  assert.equal(marks[0].target, undefined, 'nothing is looked up by name');
  assert.deepEqual(pins(), numbersOf(found.referents), 'the others stay');

  await mark('referent:2');
  assert.equal(marks[1].osmId, second.id, '"the second one" still means it');
});

test('what is pointed at takes the highlight green, unless a colour is asked for', async () => {
  const { run, marks } = await conversation();
  const at = { latitude: 38.75, longitude: -9.18 };
  await run('annotate_map', {
    annotations: [
      { type: 'area', target: 'A stadium', entityKind: 'building' },
      { type: 'pin', ...at },
      { type: 'highlight', ...at },
      { type: 'pin', ...at, color: 'red' },
      { type: 'area', target: 'Alvalade', entityKind: 'district' },
      { type: 'arrow', target: 'A stadium', toTarget: 'Alvalade' },
      { type: 'label', ...at, label: 'A note' },
    ],
  });
  assert.deepEqual(
    marks.map(({ color }) => color),
    [
      'highlight',
      'highlight',
      'highlight',
      'red',
      undefined,
      undefined,
      undefined,
    ],
  );
});

test('one thing pointed at speaks in a bubble; several, or another colour, do not', async () => {
  const { run, marks } = await conversation();
  const pin = { type: 'pin', latitude: 38.75, longitude: -9.18, label: 'A, 1' };
  await run('annotate_map', { annotations: [pin] });
  await run('annotate_map', { annotations: [pin, pin] });
  await run('annotate_map', { annotations: [{ ...pin, color: 'red' }] });
  assert.deepEqual(
    marks.map(({ bubble }) => bubble === true),
    [true, false, false, false],
  );
});

test('pins follow the last numbered list, and earlier places are marked by id', async () => {
  const { run, areaId, marks, pins, referents } = await conversation();
  const found = await run('osm_query', { what: 'hospitals', areaId });
  const last = await run('analyst_query', {
    layers: ['osm-places'],
    followUp: true,
    sortBy: 'name',
    sortDir: 'desc',
    limit: 1,
  });
  assert.equal(last.ok, true, last.error);
  const [answer] = referents.list();
  assert.deepEqual(pins(), { [answer.id]: 1 });
  const earlier = found.referents.find(({ id }) => id !== answer.id);
  const byId = await run('annotate_map', {
    annotations: [{ type: 'area', target: earlier.id }],
  });
  assert.equal(byId.ok, true, byId.error);
  assert.equal(marks[0].osmId, earlier.id);

  // Another search: the old places are gone from the map and from the list.
  await run('osm_query', { what: 'schools', areaId });
  const stale = await run('annotate_map', {
    annotations: [{ type: 'area', target: earlier.id }],
  });
  assert.equal(stale.ok, false);
  assert.match(stale.error, /not in the last list/);
  assert.equal(marks.length, 1);
});

test('the numbers leave the map with the conversation that gave them', async () => {
  const { run, areaId, pins, referents } = await conversation();
  await run('osm_query', { what: 'hospitals', areaId });
  referents.clear();
  run.resetConversation();
  assert.deepEqual(pins(), {});
});
