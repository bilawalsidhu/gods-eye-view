// The spoken analyst line keeps its <=25-word contract (speech.js header) and
// does not name one left-out flight twice when it lacks two filtered fields.
import test from 'node:test';
import assert from 'node:assert/strict';
import { attachVoiceResult } from './speech.js';
import { countWords } from './speechLint.js';

test('unknown values on two filtered fields keep the spoken line within 25 words', () => {
  const say = attachVoiceResult('analyst_query', {
    ok: true,
    action: 'analyst_query',
    count: 0,
    complete: true,
    scopeLabel: 'anywhere in the loaded data',
    coverage: { layersQueried: [{ layerKey: 'flights' }] },
    items: [],
    flightsFilterNote:
      'Flights shows only airliners, so other flights are not counted.',
    unknownValues: [
      { field: 'routeOrigin', records: 1 },
      { field: 'routeDestination', records: 1 },
    ],
    summary: {
      count: 0,
      unknown: { routeOrigin: 1, routeDestination: 1 },
      unknownRecords: 1,
    },
  }).say;
  assert.ok(
    countWords(say) <= 25,
    `too long (${countWords(say)} words): ${say}`,
  );
  assert.match(say, / 1 not counted: origin or destination unknown\. /);
});
