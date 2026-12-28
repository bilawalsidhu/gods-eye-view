import { GEV_REALTIME_TOOLS } from '../../server/providers/openai/tools.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { coreTools } from '../tools/index.js';
import { expectedToolNames } from '../../scripts/voice-bench/grade.mjs';
import {
  JOURNEYS,
  gradeJourney,
  journeyResult,
} from '../../scripts/voice-bench/journeys.mjs';

const byId = (id) => JOURNEYS.find((journey) => journey.id === id);

test('every journey has its own id, short turns and steps on turns it has', () => {
  assert.equal(new Set(JOURNEYS.map((j) => j.id)).size, JOURNEYS.length);
  let characters = 0;
  for (const { id, surfaces, turns, steps } of JOURNEYS) {
    assert.ok(surfaces.length > 0, id);
    assert.ok(
      surfaces.every((surface) => ['voice', 'mcp'].includes(surface)),
      id,
    );
    for (const turn of turns) {
      assert.ok(turn.length > 0 && turn.length <= 90, `${id}: ${turn}`);
      characters += turn.length;
    }
    assert.deepEqual(
      steps.map((step) => step.turn),
      turns.map((_, index) => index),
      id,
    );
  }
  assert.ok(characters <= 4_500);
});

test('every journey expects tools its surface offers', () => {
  const names = (tools) => new Set(tools.map((tool) => tool.name));
  const offered = { voice: names(GEV_REALTIME_TOOLS), mcp: names(coreTools) };
  for (const { id, surfaces, steps } of JOURNEYS)
    for (const surface of surfaces)
      for (const name of steps.flatMap(expectedToolNames))
        assert.ok(offered[surface].has(name), `${id}: ${name}`);
});

test('a later turn is graded by the id an earlier call returned', () => {
  const journey = byId('tokyo-flights-follow');
  const nearest = journeyResult(journey.id, 'analyst_query', 0).items[0];
  const calls = (query) => [
    [{ name: 'fly_to_location', args: { locationId: 'tokyo' } }],
    [
      {
        name: 'set_layer_visibility',
        args: { layerId: 'flights', enabled: true },
      },
    ],
    [
      { name: 'analyst_query', args: { layers: ['flights'] } },
      { name: 'track_entity', args: { query } },
    ],
    [{ name: 'stop_tracking', args: {} }],
  ];
  assert.equal(gradeJourney(journey, calls(nearest.callsign)).ok, true);
  const wrong = gradeJourney(journey, calls('some other flight'));
  assert.equal(wrong.ok, false);
  assert.equal(wrong.stepsOk, 3);
});

test('a journey with a turn that made no call is not right', () => {
  const grade = gradeJourney(byId('paris-closer-globe'), [
    [{ name: 'fly_to_location', args: { query: 'Paris' } }],
    [],
    [{ name: 'zoom_to_globe', args: {} }],
  ]);
  assert.equal(grade.ok, false);
  assert.equal(grade.stepsOk, 2);
});

test('a call with no canned result gets null', () => {
  assert.equal(
    journeyResult('tokyo-flights-follow', 'fly_to_location', 0),
    null,
  );
  assert.equal(journeyResult('tokyo-flights-follow', 'analyst_query', 1), null);
  assert.equal(journeyResult('no-such-journey', 'analyst_query', 0), null);
});
