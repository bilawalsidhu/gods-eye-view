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
import { resetListCardMemory } from '../../kit/ContextListCard.vue';
import RecentImageryReadout from '../../recentImagery/RecentImageryReadout.vue';
import { setDayView } from '../../recentImagery/dayView.js';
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
// A panel whose run the test replaces, as each record update does.
const mountReactive = (t, initial) => {
  document.body.replaceChildren();
  const run = ref(initial);
  const app = createApp(
    defineComponent({ render: () => h(RecentImageryRunPanel, { run: run.value }) }),
  );
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  return run;
};
const present = () => ({
  ok: true,
  headers: new Headers({ 'Data-Present': 'true' }),
  blob: async () => new Blob(['png'], { type: 'image/png' }),
});
// The Pictures/List choice is one for the page: set it with the switch.
const chooseDayView = async (value) => {
  document.querySelector(`.ri-day-view [data-view="${value}"]`).click();
  await flush();
};
// A record as runs copies it: plain data, every object new.
const plainCopy = (value) => JSON.parse(JSON.stringify(value));
const cardKeys = () =>
  [...document.querySelectorAll('.ri-card')].map((card) => card.dataset.key);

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
  t.after(() => {
    setDayView('pictures');
    globalThis.localStorage?.removeItem('gev.recentImagery.dayView');
  });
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
  await chooseDayView('pictures');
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

test('Show, Hide or a rename keeps a kept run’s pictures without asking again', async (t) => {
  resetListCardMemory();
  let asked = 0;
  keptThumbnailRequest.value = async () => (asked++, present());
  t.after(() => (keptThumbnailRequest.value = null));
  const run = mountReactive(t, keptRun('k1', keptDays(4)));
  await flush();
  assert.equal(document.querySelectorAll('.ri-thumb-img').length, 4);
  assert.equal(asked, 4);
  // What Show on map publishes: a new record, the same kept view.
  run.value = { ...run.value, artifactsShown: true };
  await flush();
  assert.equal(document.querySelectorAll('.ri-thumb-img').length, 4);
  // A record copied whole brings a new copy of the same box and days.
  run.value = plainCopy({ ...run.value, artifactsShown: false });
  await flush();
  assert.equal(document.querySelectorAll('.ri-thumb-img').length, 4);
  assert.equal(asked, 4, 'nothing is asked again');
});

test('a chosen satellite chip survives a rename', async (t) => {
  resetListCardMemory();
  const run = mountReactive(t, keptRun('k2', twoSatellites()));
  await flush();
  document.querySelectorAll('.ri-satellites [data-city-option]')[1].click();
  await flush();
  assert.deepEqual(cardKeys(), ['d1', 'd3']);
  run.value = plainCopy({ ...run.value, name: 'Renamed' });
  await flush();
  assert.deepEqual(cardKeys(), ['d1', 'd3']);
});

test('a new picture request starts the pictures over and asks for the page on screen again', async (t) => {
  resetListCardMemory();
  const first = [];
  keptThumbnailRequest.value = async (candidate) => (first.push(candidate.key), present());
  t.after(() => (keptThumbnailRequest.value = null));
  mountReactive(t, keptRun('k3', keptDays(8)));
  await flush();
  assert.equal(first.length, 6);
  const again = [];
  keptThumbnailRequest.value = async (candidate) => (again.push(candidate.key), present());
  await flush();
  assert.deepEqual(again.sort(), ['d0', 'd1', 'd2', 'd3', 'd4', 'd5']);
  assert.equal(document.querySelectorAll('.ri-thumb-img').length, 6);
});

test('the Days heading counts calendar days and names the page as the live readout does', async (t) => {
  resetListCardMemory();
  // Two products on one date are one day.
  const pair = keptDays(2);
  pair[1].date = pair[0].date;
  pair[1].candidate.day = pair[0].date;
  pair[1].candidate.product = 'L30';
  mountPanel(t, keptRun('k4', pair));
  await flush();
  const heading = () =>
    document.querySelector('.ri-days-head .ri-label').textContent.replace(/\s+/g, ' ').trim();
  assert.equal(document.querySelectorAll('.ri-card').length, 2);
  assert.equal(heading(), 'Days · 1');
  // Thirteen pictures over eleven days: the range says of how many.
  const days = keptDays(13);
  for (const index of [11, 12]) {
    days[index].date = days[index - 11].date;
    days[index].candidate.day = days[index - 11].date;
    days[index].candidate.product = 'L30';
  }
  mountPanel(t, keptRun('k5', days));
  await flush();
  assert.equal(heading(), 'Days · 11 · 1–6 of 13');
  document.querySelector('[data-list-next]').click();
  await flush();
  assert.equal(heading(), 'Days · 11 · 7–12 of 13');
  // Every picture its own day: the range alone.
  mountPanel(t, keptRun('k6', keptDays(8)));
  await flush();
  assert.equal(heading(), 'Days · 8 · 1–6');
});

test('a kept run lists the days under its Max cloud, and the heading says how many it hides', async (t) => {
  resetListCardMemory();
  const days = keptDays(4);
  const cloud = (day, max) => {
    day.cloud = max;
    day.candidate.cloud = { min: max, max };
  };
  cloud(days[1], 50);
  cloud(days[2], 50);
  cloud(days[3], 80);
  // The day that was shown stays listed, as a pin does in the live list.
  mountPanel(t, keptRun('k7', days, { maxCloud: 20, shownDayId: 'd2' }));
  await flush();
  assert.deepEqual(cardKeys(), ['d0', 'd2']);
  assert.equal(document.querySelector('.ri-days-head .ri-label').textContent.trim(), 'Days');
  assert.equal(
    document.querySelector('.ri-days-hidden').textContent.replace(/\s+/g, ' ').trim(),
    '2 of 4 shown · Max cloud 20%',
  );
  // Any cloud lists every day, with no line.
  mountPanel(t, keptRun('k8', days, { maxCloud: null }));
  await flush();
  assert.equal(document.querySelectorAll('.ri-card').length, 4);
  assert.equal(document.querySelector('.ri-days-hidden'), null);
  assert.equal(document.querySelector('.ri-days-head .ri-label').textContent.trim(), 'Days · 4');
});

test('in List the day shown last visit says so, not that it is on the map', async (t) => {
  resetListCardMemory();
  t.after(() => setDayView('pictures'));
  mountPanel(t, keptRun('k9', keptDays(2), { shownDayId: 'd1' }));
  await flush();
  await chooseDayView('list');
  const date = (key) =>
    document.querySelector(`.ri-card[data-key="${key}"] .ri-card-date`).textContent.trim();
  assert.doesNotMatch(date('d1'), /on the map/);
  assert.match(date('d1'), /shown last visit/);
  assert.doesNotMatch(date('d0'), /shown last visit/);
  await chooseDayView('pictures');
  assert.doesNotMatch(date('d1'), /shown last visit/, 'a picture card names the date alone');
});

test('the day shown last visit says so in its accessible name', async (t) => {
  resetListCardMemory();
  mountPanel(t, keptRun('k10', keptDays(2), { shownDayId: 'd1' }));
  await flush();
  const label = (key) =>
    document.querySelector(`.ri-card[data-key="${key}"] .ri-card-open`).getAttribute('aria-label');
  assert.match(label('d1'), / · shown last visit$/);
  assert.doesNotMatch(label('d0'), /shown last visit/);
});

test('kept day cards are read-only: no button, no tab stop, their words kept', async (t) => {
  resetListCardMemory();
  mountPanel(t, keptRun('k11', keptDays(2)));
  await flush();
  const opens = [...document.querySelectorAll('.ri-card .ri-card-open')];
  assert.equal(opens.length, 2);
  for (const open of opens) {
    assert.notEqual(open.tagName, 'BUTTON');
    assert.ok(open.tabIndex < 0, 'no tab stop');
    assert.match(open.getAttribute('aria-label'), /4–10%/);
  }
});

// The live readout as a run shows it, with no days: enough for its switch.
const liveView = () => ({
  hidden: false,
  mode: 'image',
  actions: [],
  notice: { text: '', warn: false, info: false, fit: false },
  strip: { tone: 'nominal', cards: [], state: 'empty', days: 0, empty: '', draw: null, narrow: '' },
  kinds: [],
  kind: 'optical',
  satellite: null,
  inRun: true,
  time: null,
  show: null,
  hint: '',
  slots: [],
  alpha: 100,
  opacityEnabled: false,
  clouds: { hidden: true },
  swap: { live: false },
  exports: [],
  details: [],
});

test('the live readout and a kept run share one Pictures/List choice', async (t) => {
  resetListCardMemory();
  t.after(() => setDayView('pictures'));
  document.body.replaceChildren();
  const app = createApp(
    defineComponent({
      render: () => [
        h(RecentImageryReadout, { view: liveView(), modes: [] }),
        h(RecentImageryRunPanel, { run: keptRun('k12', keptDays(2)) }),
      ],
    }),
  );
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  await flush();
  const live = document.querySelector('section.recent-imagery-readout');
  const kept = document.querySelector('.run-imagery--kept .recent-imagery-readout');
  const choose = async (root, value) => {
    root.querySelector(`.ri-day-view [data-view="${value}"]`).click();
    await flush();
  };
  await choose(kept, 'pictures');
  assert.equal(live.dataset.dayView, 'pictures');
  await choose(kept, 'list');
  assert.equal(live.dataset.dayView, 'list', 'the live readout follows the kept run');
  await choose(live, 'pictures');
  assert.equal(kept.dataset.dayView, 'pictures', 'and the kept run the live readout');
});

test('a panel moved from run A on page 2 to run B asks pictures for the days B shows', async (t) => {
  resetListCardMemory();
  const asked = [];
  keptThumbnailRequest.value = async (candidate) => (asked.push(candidate.key), present());
  t.after(() => (keptThumbnailRequest.value = null));
  const bDays = keptDays(12).map((day) => ({
    ...day,
    id: `b${day.id}`,
    candidate: { ...day.candidate, key: `b${day.id}` },
  }));
  const run = mountReactive(t, keptRun('RA', keptDays(12)));
  await flush();
  document.querySelector('[data-list-next]').click();
  await flush();
  asked.length = 0;
  run.value = keptRun('RB', bDays);
  await flush();
  assert.deepEqual(asked.sort(), cardKeys().sort());
  assert.deepEqual(cardKeys(), ['bd0', 'bd1', 'bd2', 'bd3', 'bd4', 'bd5']);
});

test('pages the person left give their picture requests up to the page on screen', async (t) => {
  resetListCardMemory();
  const started = [];
  const pending = [];
  keptThumbnailRequest.value = (candidate, _box, { signal } = {}) => {
    started.push(candidate.key);
    return new Promise((resolve, reject) => {
      pending.push(() => resolve(present()));
      signal?.addEventListener('abort', () =>
        reject(new DOMException('aborted', 'AbortError')),
      );
    });
  };
  t.after(() => (keptThumbnailRequest.value = null));
  mountPanel(t, keptRun('k13', keptDays(18)));
  await flush();
  document.querySelector('[data-list-next]').click();
  await nextTick();
  document.querySelector('[data-list-next]').click();
  await flush();
  const before = started.length;
  for (const done of pending.splice(0)) done();
  await flush();
  const next = started.slice(before);
  assert.ok(next.length > 0);
  for (const key of next) assert.ok(Number(key.slice(1)) >= 12, `${key} is off screen`);
});
