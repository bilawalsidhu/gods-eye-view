// src/ui/views/panels/RecentImageryRunPanel.test.mjs — Recent Imagery's run
// in Context ▸ Runs: the readout moves into its host, which holds nothing
// else (the readout folds its hint and details under its own Details).
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import RecentImageryRunPanel from './RecentImageryRunPanel.vue';

test('the run hosts the readout and nothing else: Details is the readout’s own', async (t) => {
  document.body.replaceChildren();
  const app = createApp(RecentImageryRunPanel, {
    run: { runId: 'r1', liveOn: true, status: 'succeeded' },
  });
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  await nextTick();
  const section = document.querySelector('.run-imagery');
  assert.deepEqual(
    [...section.children].map((node) => node.className),
    ['view-context__imagery-host'],
  );
});

test('a kept imagery run shows its kept days without the layer', async (t) => {
  document.body.replaceChildren();
  let fetched = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => {
    fetched += 1;
    return Promise.reject(new Error('no network in a kept run'));
  };
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  const app = createApp(RecentImageryRunPanel, {
    run: {
      runId: 'r2',
      kept: true,
      liveOn: false,
      status: 'succeeded',
      keptView: {
        scene: { west: 4, south: 51, east: 5, north: 52 },
        days: [
          { id: 'd1', date: '2026-12-10', cloud: 12, thumb: null },
          { id: 'd2', date: '2026-12-08', cloud: null, thumb: null },
          { id: 'd3', date: '2026-12-05', cloud: 80, thumb: null },
        ],
        shownDayId: 'd2',
        kind: 'optical',
        preset: '',
      },
    },
  });
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  await nextTick();
  assert.equal(document.querySelectorAll('.ri-card').length, 3);
  // Read-only: no SHOW chips, no host for the layer's readout.
  assert.equal(document.querySelectorAll('.ri-chip').length, 0);
  assert.equal(document.querySelector('.view-context__imagery-host'), null);
  assert.equal(fetched, 0);
});

test('a kept run with nothing kept shows nothing', async (t) => {
  document.body.replaceChildren();
  const app = createApp(RecentImageryRunPanel, {
    run: { runId: 'r3', kept: true, liveOn: false, status: 'succeeded', keptView: null },
  });
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  await nextTick();
  assert.equal(document.querySelector('.run-imagery'), null);
});
