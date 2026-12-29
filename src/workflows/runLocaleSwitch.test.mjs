import assert from 'node:assert/strict';
import test from 'node:test';
import { setLocale } from '../i18n/index.js';
import { runText } from './runText.js';
import { CORE_WORKFLOWS } from './coreWorkflows.js';

const byId = (id) => CORE_WORKFLOWS.find((def) => def.workflowId === id);

test('a finished passes run follows a language switch', async () => {
  await setLocale('en');
  const all = byId('satellite_passes').collect(
    {
      data: {
        show: 'all',
        upcoming: { total: 5, rows: [] },
        recent: { total: 21, rows: [] },
      },
    },
    { params: { hoursAhead: 24, hoursBack: 24 }, scope: null },
  );
  const none = byId('satellite_pass').collect(
    { data: { searched: 1, passes: [] } },
    { params: { hours: 24 }, scope: null },
  );
  await setLocale('ru');
  try {
    const summary = runText(all.summary);
    const noneSummary = runText(none.summary);
    const noneNote = runText(none.fallbacks.at(-1));
    assert.match(summary, /спутник/);
    assert.match(noneSummary, /пролёт/);
    assert.match(noneNote, /пролёт/);
  } finally {
    await setLocale('en');
  }
});
