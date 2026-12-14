// src/ui/views/panels/RecentImageryRunPanel.test.mjs — Recent Imagery's run
// in Context ▸ Runs: the readout moves into its host, which holds nothing
// else (the readout folds its hint and details under its own Details).
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { keptThumbnailRequest } from '../../imageryHost.js';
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

const keptDays = (count) =>
  Array.from({ length: count }, (_, index) => ({
    id: `d${index}`,
    date: `2026-12-${String(20 - index).padStart(2, '0')}`,
    cloud: 10,
    candidate: {
      key: `d${index}`,
      product: 'S2',
      day: `2026-12-${String(20 - index).padStart(2, '0')}`,
      satellites: ['S2B'],
      granules: [],
    },
  }));

test('a kept imagery run asks for one picture per visible day and never searches', async (t) => {
  document.body.replaceChildren();
  const asked = [];
  let fetched = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => {
    fetched += 1;
    return Promise.reject(new Error('no search in a kept run'));
  };
  keptThumbnailRequest.value = async (candidate, box) => {
    asked.push([candidate.key, box]);
    return {
      ok: true,
      headers: new Headers({ 'Data-Present': 'true' }),
      blob: async () => new Blob(['png'], { type: 'image/png' }),
    };
  };
  t.after(() => {
    globalThis.fetch = realFetch;
    keptThumbnailRequest.value = null;
  });
  const box = { west: 4, south: 51, east: 5, north: 52 };
  const app = createApp(RecentImageryRunPanel, {
    run: {
      runId: 'r4',
      kept: true,
      liveOn: false,
      status: 'succeeded',
      keptView: {
        scene: box,
        days: keptDays(8),
        shownDayId: 'd0',
        kind: 'optical',
        preset: '',
      },
    },
  });
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0));
  // One page of six days is visible: one request each, for the kept box.
  assert.deepEqual(
    asked.map(([key]) => key).sort(),
    ['d0', 'd1', 'd2', 'd3', 'd4', 'd5'],
  );
  assert.deepEqual(asked[0][1], box);
  assert.equal(fetched, 0);
  assert.equal(document.querySelectorAll('.ri-thumb-img').length > 0, true);
  // The heading and each day's sensor read as in the live readout.
  assert.match(document.body.textContent, /Days/);
  assert.match(document.querySelector('.ri-card-sensor').textContent, /S-2B|Sentinel/);
});
