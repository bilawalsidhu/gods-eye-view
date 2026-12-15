// src/ui/views/panels/RecentImageryRunPanel.test.mjs — Recent Imagery's run
// in Context ▸ Runs: the readout moves into its host, which holds nothing
// else (the readout folds its hint and details under its own Details).
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, defineComponent, h, nextTick, ref } from 'vue';
import { cloudText, passTimes } from '../../recentImagery.js';
import {
  registerRecentImageryExtensions,
  resetRecentImageryExtensionsForTests,
} from '../../../layers/recentImagery/extensions.js';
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
      cloud: { min: 4, max: 10 },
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

const flush = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0));
};
const keptRun = (runId, days, extra = {}) => ({
  runId,
  kept: true,
  liveOn: false,
  status: 'succeeded',
  keptView: {
    scene: { west: 4, south: 51, east: 5, north: 52 },
    days,
    shownDayId: null,
    kind: 'optical',
    preset: '',
    ...extra,
  },
});
const mountPanel = (t, run) => {
  document.body.replaceChildren();
  const app = createApp(RecentImageryRunPanel, { run });
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
};

test('kept optical cards read the cloud range as the live card does', async (t) => {
  const days = keptDays(1);
  mountPanel(t, keptRun('r5', days));
  await flush();
  const expected = cloudText({ ...days[0].candidate });
  assert.match(expected, /4–10%/);
  assert.equal(document.querySelector('.ri-card-cloud').textContent, expected);
});

test('kept radar cards show pass times, not a cloud figure', async (t) => {
  t.after(() => resetRecentImageryExtensionsForTests());
  registerRecentImageryExtensions({
    products: {
      X1: {
        label: 'X1 TEST',
        name: 'Test one',
        source: 'xone',
        sensor: 'Test sensor',
        resolutionM: 30,
        gibsLayer: 'TEST_LAYER',
        maxLevel: 12,
        format: 'png',
        cmrCollection: 'C1-TEST',
        kind: 'radar',
        cloud: false,
        linkLetter: 'X',
        credit: 'Test credit',
      },
    },
    kindLabels: { radar: 'Radar' },
    displays: [
      {
        id: 'vh',
        label: 'VH grey',
        kinds: ['radar'],
        products: ['X1'],
        default: true,
        notes: 'VH notes',
        recipe: { type: 'channels', expr: { grey: 'r' } },
      },
    ],
  });
  const candidate = {
    key: 'x1:2026-12-10',
    product: 'X1',
    day: '2026-12-10',
    granules: [{ id: 'g', timeStart: '2026-12-10T06:00:01.000Z' }],
  };
  mountPanel(
    t,
    keptRun('r6', [{ id: candidate.key, date: candidate.day, cloud: null, candidate }], {
      kind: 'radar',
      preset: 'vh',
    }),
  );
  await flush();
  assert.equal(passTimes(candidate), '06:00Z');
  assert.equal(document.querySelector('.ri-card-cloudpct').textContent, '06:00Z');
  assert.doesNotMatch(document.body.textContent, /cloud unknown/);
  // Kind and look read as the live readout's labels, never as ids.
  const look = document.querySelector('.ri-kept-look').textContent;
  assert.match(look, /Radar/);
  assert.match(look, /VH grey/);
  assert.doesNotMatch(look, /vh/);
});

test('with no kinds registered the kept readout names neither kind nor look', async (t) => {
  mountPanel(t, keptRun('r7', keptDays(1)));
  await flush();
  assert.equal(document.querySelector('.ri-kept-look'), null);
});

test('one panel moved from kept run A to kept run B drops A’s pictures and asks for B’s', async (t) => {
  document.body.replaceChildren();
  const asked = [];
  let n = 0;
  keptThumbnailRequest.value = async (candidate) => {
    asked.push(candidate.key);
    n += 1;
    return {
      ok: true,
      headers: new Headers({ 'Data-Present': 'true' }),
      blob: async () => new Blob([`png${n}`], { type: 'image/png' }),
    };
  };
  t.after(() => {
    keptThumbnailRequest.value = null;
  });
  const run = ref(keptRun('A', keptDays(2)));
  const app = createApp(
    defineComponent({ render: () => h(RecentImageryRunPanel, { run: run.value }) }),
  );
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  await flush();
  assert.ok(document.querySelectorAll('.ri-thumb-img').length > 0);
  const other = keptDays(2).map((day) => ({
    ...day,
    id: `b${day.id}`,
    candidate: { ...day.candidate, key: `b${day.id}` },
  }));
  asked.length = 0;
  run.value = keptRun('B', other);
  await nextTick();
  // At once, nothing of A's remains on screen.
  assert.equal(
    [...document.querySelectorAll('.ri-card')].some((card) =>
      card.dataset.key.startsWith('d'),
    ),
    false,
  );
  await flush();
  assert.deepEqual(asked.sort(), ['bd0', 'bd1']);
});

const twoSatellites = () => {
  const days = keptDays(4);
  days[0].candidate.satellites = ['S2A'];
  days[1].candidate.satellites = ['S2B'];
  days[2].candidate.satellites = ['S2A'];
  days[3].candidate.satellites = ['S2B'];
  return days;
};
const chipNames = () =>
  [...document.querySelectorAll('.ri-satellites .city-filter__chip')].map(
    (chip) => chip.textContent.trim(),
  );

test('a kept run offers All and one chip per satellite, and a chip hides the other satellite’s days locally', async (t) => {
  let fetched = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => {
    fetched += 1;
    return Promise.reject(new Error('no network'));
  };
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  mountPanel(t, keptRun('r8', twoSatellites()));
  await flush();
  assert.deepEqual(chipNames(), ['All', 'Sentinel-2A', 'Sentinel-2B']);
  assert.equal(document.querySelectorAll('.ri-card').length, 4);
  document.querySelectorAll('.ri-satellites [data-city-option]')[1].click();
  await flush();
  assert.deepEqual(
    [...document.querySelectorAll('.ri-card')].map((c) => c.dataset.key),
    ['d1', 'd3'],
  );
  assert.match(document.body.textContent, /Days · 2/);
  document.querySelector('.ri-satellites .city-filter__chip').click();
  await flush();
  assert.equal(document.querySelectorAll('.ri-card').length, 4);
  assert.equal(fetched, 0);
});

test('a kept run starts on the satellite its list was filtered by', async (t) => {
  mountPanel(t, keptRun('r8b', twoSatellites(), { satellite: 'S2B' }));
  await flush();
  assert.deepEqual(
    [...document.querySelectorAll('.ri-card')].map((c) => c.dataset.key),
    ['d1', 'd3'],
  );
  // A satellite none of the days came from starts on All.
  mountPanel(t, keptRun('r8c', twoSatellites(), { satellite: 'L9' }));
  await flush();
  assert.equal(document.querySelectorAll('.ri-card').length, 4);
});

test('a kept run from one satellite shows no satellite chips', async (t) => {
  mountPanel(t, keptRun('r9', keptDays(2)));
  await flush();
  assert.equal(document.querySelector('.ri-satellites'), null);
});

test('the day switch offers Pictures and List, and List lays the kept days out as a list', async (t) => {
  globalThis.localStorage?.removeItem('gev.recentImagery.dayView');
  t.after(() => globalThis.localStorage?.removeItem('gev.recentImagery.dayView'));
  let fetched = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => {
    fetched += 1;
    return Promise.reject(new Error('no network'));
  };
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  mountPanel(t, keptRun('r10', twoSatellites()));
  await flush();
  const readout = document.querySelector('.recent-imagery-readout');
  assert.equal(readout.dataset.dayView, 'pictures');
  const options = [...document.querySelectorAll('.ri-day-view [data-view]')];
  assert.deepEqual(
    options.map((o) => o.dataset.view),
    ['pictures', 'list'],
  );
  options[1].click();
  await flush();
  assert.equal(readout.dataset.dayView, 'list');
  assert.equal(document.querySelectorAll('.ri-card').length, 4);
  // A list row has room for the full satellite name.
  assert.match(document.querySelector('.ri-card-sensor').textContent, /Sentinel-2A/);
  assert.equal(globalThis.localStorage?.getItem('gev.recentImagery.dayView'), 'list');
  assert.equal(fetched, 0);
});
