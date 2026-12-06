// src/ui/omnibarWorkflows.test.mjs — Omnibar lines that ask for a workflow at
// a place, and where their row sits among the others.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CORE_WORKFLOWS } from '../workflows/coreWorkflows.js';
import { placeScope, typedCoordinates } from '../workflows/placeScope.js';
import { createOmnibar } from './omnibarRows.js';
import { workflowAsk } from './omnibarWorkflows.js';

const ask = (line) => {
  const found = workflowAsk(line, CORE_WORKFLOWS);
  return found && [found.def.workflowId, found.place, found.asked];
};

test('a workflow by its title or phrase, with a place, "here" or nothing', () => {
  for (const [line, expected] of [
    ['live cameras in Austin', ['live_cameras', 'Austin', true]],
    ['Live cameras here', ['live_cameras', null, true]],
    ['live cameras near here', ['live_cameras', null, true]],
    ['run live cameras at this spot', ['live_cameras', null, true]],
    [
      'show me the traffic cameras in San Antonio, TX',
      ['live_cameras', 'San Antonio, TX', true],
    ],
    ['next satellite pass over Kyiv?', ['satellite_pass', 'Kyiv', true]],
    ['satellite pass here', ['satellite_pass', null, true]],
    ['run satellite pass', ['satellite_pass', null, true]],
    [
      'next iss pass from 50.45, 30.52',
      ['satellite_pass', '50.45, 30.52', true],
    ],
    // Named, but no place said: offered, not run.
    ['satellite pass', ['satellite_pass', null, false]],
    // One word is a layer's word too: offered after the layer's own rows.
    ['cameras in Austin', ['live_cameras', 'Austin', false]],
    ['cctv near austin', ['live_cameras', 'austin', false]],
    ['run cctv here', ['live_cameras', null, true]],
  ])
    assert.deepEqual(ask(line), expected, line);
  for (const line of [
    'show cctv',
    'cameras of Paris',
    'satellites',
    'passengers in Austin',
    'live cameras austin',
  ])
    assert.equal(ask(line), null, line);
});

test('a line that asks outright puts the workflow first and Enter runs it', () => {
  const omnibar = createOmnibar({
    layers: [{ id: 'cctv', name: 'CCTV', enabled: false }],
  });
  const asked = omnibar.rows('live cameras in Austin', {
    workflows: CORE_WORKFLOWS,
  });
  assert.equal(asked.rows[0].kind, 'workflow');
  assert.equal(asked.rows[0].workflowId, 'live_cameras');
  assert.equal(asked.rows[0].label, 'Run Live cameras here');
  assert.equal(asked.rows[0].hint, 'Austin');
  assert.equal(asked.defaultIndex, 0);
  const offered = omnibar.rows('cctv near austin', {
    workflows: CORE_WORKFLOWS,
  });
  assert.notEqual(offered.rows[0].kind, 'workflow', 'the layer leads');
  const at = offered.rows.findIndex((row) => row.kind === 'workflow');
  assert.ok(at > 0);
  assert.ok(
    offered.rows.slice(at + 1).every((row) => row.kind === 'ask'),
    'before Ask GEV',
  );
  assert.equal(
    omnibar
      .rows('live cameras in Austin')
      .rows.some((row) => row.kind === 'workflow'),
    false,
    'no workflows registered, no row',
  );
});

test('a found place is an area when it has an extent, else a point; typed coordinates are a point', () => {
  assert.deepEqual(
    placeScope({
      name: 'Austin',
      latitude: 30.27,
      longitude: -97.74,
      extent: [-97.94, 30.52, -97.56, 30.1],
    }),
    {
      kind: 'aoi',
      geometry: 'polygon',
      positions: [
        { lat: 30.1, lon: -97.94 },
        { lat: 30.52, lon: -97.94 },
        { lat: 30.52, lon: -97.56 },
        { lat: 30.1, lon: -97.56 },
      ],
      name: 'Austin',
    },
  );
  assert.deepEqual(
    placeScope({ name: 'Kyiv', latitude: 50.45, longitude: 30.52 }),
    {
      kind: 'aoi',
      geometry: 'point',
      positions: [{ lat: 50.45, lon: 30.52 }],
      name: 'Kyiv',
    },
  );
  assert.equal(placeScope({ name: 'Nowhere' }), null);
  assert.deepEqual(typedCoordinates('50.45, 30.52'), {
    latitude: 50.45,
    longitude: 30.52,
  });
  assert.deepEqual(typedCoordinates('-33.9 151.2'), {
    latitude: -33.9,
    longitude: 151.2,
  });
  assert.equal(typedCoordinates('95, 10'), null);
  assert.equal(typedCoordinates('Austin'), null);
});
