// A run's state in the page language: a failed run's reason too.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setLocale } from '../i18n/index.js';
import { satellitePassWorkflow } from './coreWorkflows.js';
import { createWorkflowRegistry } from './registry.js';
import { createRuns } from './runs.js';
import {
  nextPassOf,
  runName,
  runRanAt,
  runSettingsText,
  runStatusText,
  runText,
} from './runText.js';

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

test('a shrink that leaves nothing names its buffer in the page’s language', (t) => {
  t.after(() => setLocale('en'));
  const run = {
    status: 'failed',
    error: {
      code: 'refused',
      message: 'A −0.5 km buffer leaves nothing of this area',
      text: 'A {km} km buffer leaves nothing of this area',
      values: { km: -0.5 },
    },
  };
  setLocale('en');
  assert.equal(
    runStatusText(run),
    'A −0.5 km buffer leaves nothing of this area',
  );
  setLocale('de');
  assert.equal(
    runStatusText(run),
    'Ein Puffer von −0,5 km lässt nichts von diesem Gebiet übrig',
  );
});

test('a run’s name: the person’s own, else its place and workflow', () => {
  const run = {
    title: 'Imaging passes',
    placeName: 'Area 3',
    resolvedInput: { scope: { kind: 'aoi', geometry: 'polygon' } },
  };
  assert.equal(runName(run), 'Area 3 · Imaging passes');
  assert.equal(runName({ ...run, name: 'Port watch' }), 'Port watch');
  assert.equal(
    runName({ ...run, placeName: null }),
    'Drawn area · Imaging passes',
  );
});

test('the next pass is the first coming-up pass not over yet', () => {
  const pass = (label, from, to, section = 'upcoming') => ({
    label,
    section,
    window: { from, to },
  });
  const run = {
    evidence: [
      pass('OLD', '2026-12-08T09:00:00Z', '2026-12-08T09:10:00Z', 'recent'),
      pass('DONE', '2026-12-08T10:00:00Z', '2026-12-08T10:10:00Z'),
      pass('S2C', '2026-12-08T13:40:00Z', '2026-12-08T13:50:00Z'),
      pass('L9', '2026-12-08T16:00:00Z', '2026-12-08T16:10:00Z'),
    ],
  };
  const now = Date.parse('2026-12-08T12:00:00Z');
  assert.equal(nextPassOf(run, now).label, 'S2C');
  assert.equal(
    nextPassOf(run, Date.parse('2026-12-08T13:45:00Z')).label,
    'S2C',
    'under way',
  );
  assert.equal(nextPassOf({ evidence: [] }, now), null);
});

test('the next pass is the soonest, even when a constellation’s passes are listed together before it', () => {
  const pass = (label, from, to) => ({
    label,
    section: 'upcoming',
    window: { from, to },
  });
  // The list groups a constellation's satellites, so a lone satellite with an
  // earlier pass can come after them.
  const run = {
    evidence: [
      pass('S2C', '2026-12-08T13:40:00Z', '2026-12-08T13:50:00Z'),
      pass('S2B', '2026-12-08T15:40:00Z', '2026-12-08T15:50:00Z'),
      pass('ICEYE-X27', '2026-12-08T12:20:00Z', '2026-12-08T12:30:00Z'),
    ],
  };
  assert.equal(
    nextPassOf(run, Date.parse('2026-12-08T12:00:00Z')).label,
    'ICEYE-X27',
  );
  assert.equal(
    nextPassOf(run, Date.parse('2026-12-08T12:25:00Z')).label,
    'ICEYE-X27',
    'up now',
  );
  assert.equal(
    nextPassOf(run, Date.parse('2026-12-08T12:31:00Z')).label,
    'S2C',
  );
});

test('a run’s settings in words, in its controls’ order, only those shown', () => {
  const def = {
    controls: [
      {
        param: 'category',
        kind: 'select',
        options: [
          { value: 'imaging', label: 'Imaging' },
          { value: 'radar', label: 'Radar' },
        ],
      },
      { param: 'hoursAhead', kind: 'number', label: 'Hours ahead' },
      { param: 'night', kind: 'toggle', label: 'At night too' },
      {
        param: 'kinds',
        kind: 'chips',
        options: [
          { value: 'a', label: 'Alpha' },
          { value: 'b', label: 'Beta' },
        ],
      },
      {
        param: 'minPeak',
        kind: 'number',
        label: 'Lowest peak',
        when: { param: 'category', value: 'radar' },
      },
    ],
  };
  assert.equal(
    runSettingsText(def, {
      category: 'imaging',
      hoursAhead: 24,
      night: false,
      kinds: ['b', 'a'],
      minPeak: 30,
    }),
    'Imaging, Hours ahead 24, Alpha, Beta',
  );
  assert.equal(
    runSettingsText(def, { category: 'radar', night: true }),
    'Radar, At night too',
  );
  assert.equal(runSettingsText(null, {}), '');
});

test('a run ran when it last started; a queued one when it was made', () => {
  assert.equal(runRanAt({ createdAt: 1000, startedAt: 5000 }), 5000);
  assert.equal(runRanAt({ createdAt: 1000, startedAt: null }), 1000);
});

test('a buffered run’s name says how far its place grew or shrank', () => {
  const run = (km) => ({
    title: 'Recent imagery',
    placeName: 'Lake Tahoe',
    resolvedInput: {
      params: { buffer_km: km },
      scope: { kind: 'aoi', geometry: 'polygon' },
    },
  });
  assert.equal(runName(run(2)), 'Lake Tahoe + 2 km · Recent imagery');
  assert.equal(runName(run(-1)), 'Lake Tahoe − 1 km · Recent imagery');
  assert.equal(runName(run(0)), 'Lake Tahoe · Recent imagery');
  assert.equal(runName(run(2.5)), 'Lake Tahoe + 2.5 km · Recent imagery');
  assert.equal(
    runName({ ...run(2), name: 'Tahoe watch' }),
    'Tahoe watch',
    'the person’s own name stays',
  );
});

test('a run’s settings in words list its buffer', () => {
  const def = {
    controls: [{ param: 'hours', kind: 'number', label: 'Hours', default: 24 }],
  };
  assert.equal(
    runSettingsText(def, { hours: 24, buffer_km: 2 }),
    'Hours 24, Buffer +2 km',
  );
  assert.equal(
    runSettingsText(def, { hours: 24, buffer_km: -1.5 }),
    'Hours 24, Buffer −1.5 km',
  );
  assert.equal(runSettingsText(def, { hours: 24, buffer_km: 0 }), 'Hours 24');
  assert.equal(runSettingsText(def, { hours: 24 }), 'Hours 24');
});

test('a run’s settings leave out a control for unbuffered runs when it had a buffer', () => {
  const def = {
    controls: [
      {
        param: 'radiusKm',
        kind: 'number',
        label: 'Radius',
        default: 2,
        unbuffered: true,
      },
    ],
  };
  assert.equal(
    runSettingsText(def, { radiusKm: 10, buffer_km: 1 }),
    'Buffer +1 km',
  );
  assert.equal(runSettingsText(def, { radiusKm: 10 }), 'Radius 10');
});

test('a Satellite overhead pass run kept under its former title still reads in French', async (t) => {
  t.after(() => setLocale('en'));
  const registry = createWorkflowRegistry();
  registry.register(satellitePassWorkflow);
  const runs = createRuns({
    registry,
    catalog: { get: () => null },
    now: () => 1,
  });
  runs.restore([
    {
      runId: 'old-1',
      workflowId: 'satellite_pass',
      title: 'Next pass of a satellite',
      name: null,
      placeName: 'Paris',
      status: 'succeeded',
      createdAt: 1,
      endedAt: 2,
      resolvedInput: {
        params: {},
        scope: {
          kind: 'scene',
          bounds: { west: 4, south: 51, east: 5, north: 52 },
        },
        at: 1,
      },
      steps: [
        { label: { text: 'Next pass of a satellite' }, status: 'succeeded' },
      ],
    },
  ]);
  await setLocale('fr');
  const record = runs.get('old-1');
  assert.equal(runName(record), 'Paris · Prochain passage d’un satellite');
  assert.equal(
    runText(record.steps[0].label),
    'Prochain passage d’un satellite',
  );
});
