// A run's state in the page language: a failed run's reason too.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setLocale } from '../i18n/index.js';
import { runName, runStatusText } from './runText.js';

const failed = (code, message) => ({
  status: 'failed',
  error: { code, message },
});

test('a failed run gives the tool’s own reason in English and its kind in another language', (t) => {
  t.after(() => setLocale('en'));
  setLocale('en');
  assert.equal(
    runStatusText(failed('unavailable', 'The camera catalog did not answer.')),
    'The camera catalog did not answer.',
  );
  setLocale('de');
  assert.equal(
    runStatusText(failed('unavailable', 'The camera catalog did not answer.')),
    'Die Datenquelle ist gerade nicht verfügbar.',
  );
  assert.equal(
    runStatusText(failed('internal', 'The workflow stopped with an error.')),
    'Der Workflow wurde mit einem Fehler beendet.',
  );
  assert.equal(runStatusText(failed('mystery', 'Boom')), 'Fehlgeschlagen');
  assert.equal(runStatusText({ status: 'failed' }), 'Fehlgeschlagen');
});

test('a live workflow’s refusal shows as it came, already in the page’s language', (t) => {
  t.after(() => setLocale('en'));
  setLocale('de');
  assert.equal(
    runStatusText(
      failed('refused', 'Box ist 1.200 km breit · Grenze 1.000 km'),
    ),
    'Box ist 1.200 km breit · Grenze 1.000 km',
  );
  assert.equal(runStatusText(failed('refused', '')), 'Fehlgeschlagen');
});

test('a run’s name: the person’s own, else its place and workflow', () => {
  const run = { title: 'Satellite passes', placeName: 'Area 3', resolvedInput: { scope: { kind: 'aoi', geometry: 'polygon' } } };
  assert.equal(runName(run), 'Area 3 · Satellite passes');
  assert.equal(runName({ ...run, name: 'Port watch' }), 'Port watch');
  assert.equal(runName({ ...run, placeName: null }), 'Drawn area · Satellite passes');
});
