// src/ui/views/panels/RunPassList.test.mjs — a Next satellite pass run in
// Context ▸ Runs: a card with the pass to come (or under way), counting
// down, its facts, Path and Open; then the window's bar and every pass as a
// row by day, a row's click putting its pass in the card.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, h, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { composeCatalog, defineTool } from '../../../tools/catalog.js';
import { createWorkflowRegistry } from '../../../workflows/registry.js';
import { createRuns } from '../../../workflows/runs.js';
import { formatRunTime } from '../../../workflows/runText.js';
import { useRunsStore } from '../../stores/runs.js';
import RunsPanel from './RunsPanel.vue';

const AREA = {
  kind: 'aoi',
  geometry: 'point',
  positions: [{ lat: 50.45, lon: 30.52 }],
  name: 'Area 3',
  drawn: true,
};
const MIN = 60_000;
const at = (minutes) => new Date(Date.now() + minutes * MIN).toISOString();

/** A pass of `name` rising `rise` minutes from now and lasting `minutes`. */
function pass(rise, minutes, { name = 'ISS (ZARYA)', ...more } = {}) {
  return {
    section: 'upcoming',
    label: name,
    time: at(rise),
    window: { from: at(rise), to: at(rise + minutes) },
    track: [
      { lat: 50, lon: 29 },
      { lat: 51, lon: 31 },
    ],
    open: { layerId: 'satellites', id: '25544' },
    at: { lat: 50.45, lon: 30.52 },
    pass: {
      peak: at(rise + minutes / 2),
      set: at(rise + minutes),
      maxDeg: 38,
      riseDir: 'SW',
      setDir: 'E',
      visible: true,
      sunlit: true,
      observerDark: true,
      before: false,
      after: false,
      ...more,
    },
  };
}

let answer = { evidence: [], fallbacks: [], data: {}, layout: 'passList' };
const passTimes = defineTool({
  name: 'pass_times',
  title: 'Pass times',
  description: 'Lists passes.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: true },
  run: async () => ({ summary: 'passes', data: answer.data }),
});

async function mount(t, { evidence, fallbacks = [], hours = 24, capped = false, layout = 'passList', test: passTest }) {
  answer = {
    evidence,
    fallbacks,
    layout,
    data: { window: { from: at(0), to: at(hours * 60) }, capped, ...(passTest ? { test: passTest } : {}) },
  };
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'satellite_pass',
    tool: 'pass_times',
    title: 'Next satellite pass',
    group: 'monitor',
    frame: 'orbit',
    appliesTo: { scopes: ['aoi', 'scene'] },
    collect: () => ({
      summary: 'passes',
      evidence: answer.evidence,
      fallbacks: answer.fallbacks,
      ...(answer.layout ? { layout: answer.layout } : {}),
    }),
  });
  const shown = new Set();
  const artifacts = {
    set() {},
    show: (id) => (shown.add(id), 1),
    hide: (id) => shown.delete(id),
    shown: (id) => shown.has(id),
    clear: (id) => shown.delete(id),
  };
  const runs = createRuns({ registry, catalog: composeCatalog({ tools: [passTimes] }), artifacts });
  const pinia = createPinia();
  const store = useRunsStore(pinia);
  store.connect({ runs, registry, scopes: () => [], frameRun: () => {} });
  t.after(() => store.connect(null));
  document.body.replaceChildren();
  const app = createApp({ render: () => h(RunsPanel) }).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  const run = store.start({ workflowId: 'satellite_pass', params: {}, scope: AREA }).run;
  await runs.done(run.runId);
  store.select(run.runId);
  await nextTick();
  return { store, runs, runId: run.runId };
}

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const text = (el) => el?.textContent.replace(/\s+/g, ' ').trim() ?? '';
// A button's words, without its icon's ligature.
const words = (el) => {
  const copy = el.cloneNode(true);
  for (const icon of copy.querySelectorAll('.ui-icon')) icon.remove();
  return text(copy);
};

test('the card names the next pass, counts down to it and lists its facts', async (t) => {
  await mount(t, { evidence: [pass(75, 6), pass(200, 6), pass(400, 6)] });
  assert.equal(text($('[data-run-pass-label]')), 'Next pass · ISS (ZARYA)');
  assert.match(text($('[data-run-pass-countdown]')), /^in 1 h 1\d min$/);
  assert.deepEqual(
    $$('[data-run-pass-card] dt').map(text),
    ['Rises', 'Highest', 'Sets', 'Lasts', 'Visible'],
  );
  assert.equal(text($('[data-run-pass-card] [data-fact="lasts"] dd')), '6 min');
  assert.equal(words($('[data-run-pass-card] [data-run-action="path"]')), 'Path');
  // A long name (SENTINEL-2C) overhung the button: it reads Open, as the run
  // list's Open does, and the name is in the card's label and the tooltip.
  assert.equal(words($('[data-run-pass-card] [data-run-action="open"]')), 'Open');
  assert.equal($('[data-run-pass-card] [data-run-action="open"]').getAttribute('title'), 'Open ISS (ZARYA)');
  assert.equal(Boolean($('[data-run-next-pass]')), false, 'no second card');
  assert.equal(Boolean($('.run-detail__evidence')), false, 'no evidence list');
});

test('a pass under way is green and counts what is left', async (t) => {
  await mount(t, { evidence: [pass(-2, 6), pass(200, 6)] });
  assert.equal(text($('[data-run-pass-label]')), 'Pass under way · ISS (ZARYA)');
  const countdown = $('[data-run-pass-countdown]');
  assert.match(text(countdown), /^Up now · \d+:\d\d left$/);
  assert.equal(countdown.classList.contains('run-passes__figure--now'), true);
});

test('a geostationary satellite is in view the whole window', async (t) => {
  await mount(t, { evidence: [pass(0, 24 * 60, { before: true, after: true })] });
  assert.equal(text($('[data-run-pass-countdown]')), 'In view the whole window');
  assert.match(text($('[data-fact="rises"] dd')), /^before /);
  assert.match(text($('[data-fact="sets"] dd')), /^after /);
});

test('when every pass is over the card says so', async (t) => {
  await mount(t, { evidence: [pass(-90, 6), pass(-30, 6)] });
  assert.equal(text($('[data-run-passes-over]')), 'All passes in this window are over');
  assert.equal(Boolean($('[data-run-pass-card]')), false);
});

test('a run without the layout shows as before', async (t) => {
  await mount(t, { evidence: [pass(75, 6), pass(200, 6)], layout: null });
  assert.equal(Boolean($('[data-run-next-pass]')), true);
  assert.equal(Boolean($('.run-detail__evidence')), true);
  assert.equal(Boolean($('[data-run-passes]')), false);
});

test('no pass in the window leaves only the note', async (t) => {
  await mount(t, { evidence: [], fallbacks: ['No pass above 10° in the next 24 hours.'] });
  assert.match(text($('.run-detail__notes')), /No pass above 10°/);
  assert.equal(Boolean($('[data-run-passes]')), false);
  assert.equal(Boolean($('[data-run-next-pass]')), false);
});

test('the window: its label, a tick per pass and rows by day', async (t) => {
  await mount(t, { evidence: [pass(75, 6), pass(200, 6), pass(400, 6)] });
  assert.equal(text($('[data-run-window-label]')), 'Next 24 hours · 3 passes');
  assert.equal($$('[data-run-window] .run-passes__tick').length, 3);
  assert.ok($$('[data-run-window] .run-passes__day-label').length >= 1);
  const rows = $$('[data-run-pass-row]');
  assert.equal(rows.length, 3);
  for (const row of rows) {
    assert.match(text(row.querySelector('.run-passes__time')), /\d{1,2}:\d\d/);
    assert.equal(text(row.querySelector('.nearby-lists__meta')), '38°');
    assert.match(text(row.querySelector('.run-passes__left')), /^in /);
  }
  assert.equal(rows[0].getAttribute('aria-current'), 'true');
  assert.equal(rows[0].closest('li').classList.contains('nearby-lists__row--nearest'), true);
  assert.equal(rows[1].getAttribute('aria-current'), null);
  assert.deepEqual($$('.run-passes__scale span').map(text).slice(1), ['+12 h', '+24 h']);
});

test('several satellites name the satellite in each row, on a line of its own under the time', async (t) => {
  await mount(t, { evidence: [pass(75, 6), pass(90, 6, { name: 'NOAA 19' })] });
  assert.match(text($$('.run-passes__time')[1]), /^\d{1,2}:\d\d( [AP]M)?$/);
  assert.equal(text($$('[data-run-pass-row]')[1].querySelector('.run-passes__satellite')), 'NOAA 19');
});

test('one satellite gives its rows no name line', async (t) => {
  await mount(t, { evidence: [pass(75, 6), pass(200, 6)] });
  assert.equal($$('.run-passes__satellite').length, 0);
});

test('a capped window says how many and until when', async (t) => {
  await mount(t, { evidence: [pass(75, 6), pass(200, 6), pass(400, 6)], capped: true });
  assert.match(text($('[data-run-window-label]')), /^First 3 passes · until \S/);
});

test('a capped window runs until its last listed rise, as the run head does, never before the window opens', async (t) => {
  let h = await mount(t, { evidence: [pass(75, 6), pass(200, 6), pass(400, 6)], capped: true });
  let run = h.runs.get(h.runId);
  assert.equal(text($('[data-run-window-label]')), `First 3 passes · until ${formatRunTime(run.evidence[2].window.from)}`);
  // Every pass already under way: the list is full when the window opens.
  h = await mount(t, { evidence: [pass(-90, 200), pass(-30, 200)], capped: true });
  run = h.runs.get(h.runId);
  assert.equal(text($('[data-run-window-label]')), `First 2 passes · until ${formatRunTime(run.data.window.from)}`);
});

test('a row puts its pass in the card and shows its path; clicking it again keeps the path', async (t) => {
  const h = await mount(t, { evidence: [pass(75, 6), pass(200, 6), pass(400, 6)] });
  const second = () => $$('[data-run-pass-row]')[1];
  second().click();
  await nextTick();
  assert.equal(text($('[data-run-pass-label]')), 'Pass 2 of 3 · ISS (ZARYA)');
  assert.equal(h.runs.get(h.runId).pathShown, 1);
  assert.equal(second().getAttribute('aria-current'), 'true');
  second().click();
  await nextTick();
  assert.equal(h.runs.get(h.runId).pathShown, 1, 'still shown');
  assert.equal($('[data-run-pass-card] [data-run-action="path"]').getAttribute('aria-pressed'), 'true');
});

test('a pass under way counts down in its row', async (t) => {
  await mount(t, { evidence: [pass(-2, 6), pass(200, 6)] });
  const left = $('[data-run-pass-row] .run-passes__left');
  assert.match(text(left), /^\d+:\d\d left$/);
  assert.equal(left.classList.contains('run-passes__left--now'), true);
});

test('an imaging pass: the card says when it images the place, how far its track passes and the sun; rows give the distance', async (t) => {
  const imaging = (rise, km, sun) =>
    pass(rise, 1, {
      name: 'SENTINEL-2C',
      maxDeg: 86,
      imaging: {
        coverage: 'swath',
        closest: at(rise + 0.5),
        km,
        offNadir: 3.6,
        sun,
        daylight: sun >= 5,
        sensor: 'Sentinel-2A/B/C',
        field: { kind: 'swath', inner_km: 0, outer_km: 145, side: null },
      },
    });
  await mount(t, { evidence: [imaging(3757, 50, 46), imaging(4100, 120, 40)], hours: 72, test: 'imaging' });
  assert.equal(text($('[data-run-pass-label]')), 'Next pass that can image it · SENTINEL-2C');
  assert.deepEqual(
    $$('[data-run-pass-card] dt').map(text),
    ['Images it', 'Ground track', 'Sun', 'Highest', 'Sensor'],
  );
  assert.equal(text($('[data-run-pass-card] [data-fact="track"] dd')), '50 km away · swath reaches 145 km');
  assert.equal(text($('[data-run-pass-card] [data-fact="sun"] dd')), '46° · daylight');
  assert.equal(text($('[data-run-pass-card] [data-fact="highest"] dd')), '86°');
  assert.equal(text($('[data-run-pass-card] [data-fact="sensor"] dd')), 'Sentinel-2A/B/C');
  assert.equal(text($('[data-run-window-label]')), 'Next 72 hours · 2 passes can image it');
  assert.deepEqual(
    $$('[data-run-pass-row] .nearby-lists__meta').map(text),
    ['50 km', '120 km'],
  );
});

test('a radar card says where it looks and that it images in the dark; a tasked one its angle', async (t) => {
  const looking = pass(30, 1, {
    name: 'SENTINEL-1A',
    imaging: {
      coverage: 'reach',
      closest: at(30.5),
      km: 262,
      offNadir: 31,
      sun: -20,
      daylight: false,
      sensor: 'Sentinel-1A/C/D',
      field: { kind: 'reach', inner_km: 206, outer_km: 637, side: 'right' },
    },
  });
  const pointing = pass(90, 1, {
    name: 'WORLDVIEW-3',
    imaging: {
      coverage: 'reach',
      closest: at(90.5),
      km: 210,
      offNadir: 18.4,
      sun: 30,
      daylight: true,
      sensor: 'WorldView-3',
      field: { kind: 'reach', inner_km: 0, outer_km: 651, side: null },
    },
  });
  await mount(t, { evidence: [looking, pointing], hours: 72, test: 'imaging' });
  assert.equal(text($('[data-run-pass-card] [data-fact="track"] dd')), '262 km away · looks 206–637 km out');
  assert.equal(text($('[data-run-pass-card] [data-fact="sun"] dd')), '-20° · dark');
  $('[data-run-pass-row="1"]').click();
  await nextTick();
  assert.equal(text($('[data-run-pass-card] [data-fact="track"] dd')), '210 km away · 18° off nadir');
});
