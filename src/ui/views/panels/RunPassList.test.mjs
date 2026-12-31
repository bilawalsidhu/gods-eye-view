// src/ui/views/panels/RunPassList.test.mjs — a Satellite overhead pass run in
// Context ▸ Runs: a card with the pass to come (or under way), counting
// down, its facts, Path and Open; then the window's bar and every pass as a
// row by day, a row's click putting its pass in the card.
import '../../../testSupport/registerDom.mjs';
import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, h, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { formatTimeZone } from '../../../i18n/index.js';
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
// The time zone the first row of a card and each day's heading name.
const zone = formatTimeZone(Date.now());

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

async function mount(t, { evidence, fallbacks = [], hours = 24, back = 0, ranAt = 0, capped = false, layout = 'passList' }) {
  answer = {
    evidence,
    fallbacks,
    layout,
    data: {
      // A window with hours back (Imaging passes) says when the run was.
      // `ranAt` minutes from now: a run opened again later.
      window: back
        ? { from: at(ranAt - back * 60), now: at(ranAt), to: at(ranAt + hours * 60) }
        : { from: at(0), to: at(hours * 60) },
      capped,
    },
  };
  const registry = createWorkflowRegistry();
  registry.register({
    workflowId: 'satellite_pass',
    tool: 'pass_times',
    title: 'Satellite overhead pass',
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
  const imagery = [];
  store.connect({
    runs,
    registry,
    scopes: () => [],
    frameRun: () => {},
    showImagery: async (runId, index) => (imagery.push(index), { run: { runId } }),
  });
  t.after(() => store.connect(null));
  document.body.replaceChildren();
  const app = createApp({ render: () => h(RunsPanel) }).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  const run = store.start({ workflowId: 'satellite_pass', params: {}, scope: AREA }).run;
  await runs.done(run.runId);
  store.select(run.runId);
  await nextTick();
  return { store, runs, runId: run.runId, imagery };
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
    [`Rises · ${zone}`, 'Highest', 'Sets', 'Lasts', 'Visible'],
  );
  assert.equal(text($('[data-run-pass-card] [data-fact="lasts"] dd')), '6 min');
  // Visible keeps to one line; a value cut short is still read in full here.
  const visible = $('[data-run-pass-card] [data-fact="visible"] dd');
  assert.equal(visible.getAttribute('title'), text(visible));
  assert.equal($('[data-run-pass-card] [data-fact="lasts"] dd').hasAttribute('title'), false);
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

test('a capped list whose passes are all over says the listed ones are, not every pass in the window', async (t) => {
  await mount(t, { evidence: [pass(-90, 6), pass(-30, 6)], capped: true });
  assert.equal(text($('[data-run-passes-over]')), 'All listed passes are over');
});

test('in a right-to-left page the bar’s scale runs the way its ticks do, each label’s text kept whole', async (t) => {
  await mount(t, { evidence: [pass(75, 6), pass(200, 6)] });
  const marks = $$('.run-passes__scale > span');
  assert.equal(marks.length, 3);
  for (const mark of marks) {
    // The positioned label takes the page's direction (its inline start is
    // the right in Arabic and Hebrew, as the ticks'); only its text is
    // isolated left to right.
    assert.equal(mark.getAttribute('dir'), null);
    assert.equal(mark.querySelector('bdi')?.getAttribute('dir'), 'ltr');
  }
  // The middle label is centred on the bar in either direction.
  const css = fs.readFileSync(new URL('../../styles/entity-card.css', import.meta.url), 'utf8');
  assert.match(css, /\.run-passes__scale span:nth-child\(2\) \{\s*left: 50%;\s*transform: translateX\(-50%\);/);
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
  assert.equal(text($('[data-run-window-label]')), 'Next 24 h · 3 passes');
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

test('after Hide on map the card’s Path is not pressed, and a row’s click draws its path again', async (t) => {
  const h = await mount(t, { evidence: [pass(75, 6), pass(200, 6)] });
  const second = () => $$('[data-run-pass-row]')[1];
  const path = () => $('[data-run-pass-card] [data-run-action="path"]');
  second().click();
  await nextTick();
  assert.equal(path().getAttribute('aria-pressed'), 'true');
  h.runs.hideArtifacts(h.runId);
  await nextTick();
  assert.equal(path().getAttribute('aria-pressed'), 'false', 'a hidden path is not pressed');
  second().click();
  await nextTick();
  const run = h.runs.get(h.runId);
  assert.equal(run.pathShown, 1);
  assert.equal(run.artifactsShown, true, 'the row’s click drew it again');
  assert.equal(path().getAttribute('aria-pressed'), 'true');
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
  await mount(t, { evidence: [imaging(3757, 50, 46), imaging(4100, 120, 40)], hours: 72 });
  assert.equal(text($('[data-run-pass-label]')), 'Next pass that can image it · SENTINEL-2C');
  assert.deepEqual(
    $$('[data-run-pass-card] dt').map(text),
    ['Images it', 'Ground track', 'Sun', 'Highest', 'Sensor'],
  );
  assert.ok(text($('[data-run-pass-card] [data-fact="images"] dd')).endsWith(` ${zone}`));
  assert.ok(text($('.run-passes__day-label')).endsWith(`, ${zone}`));
  assert.equal(text($('[data-run-pass-card] [data-fact="track"] dd')), '50 km away · swath reaches 145 km');
  assert.equal(text($('[data-run-pass-card] [data-fact="sun"] dd')), '46° · daylight');
  assert.equal(text($('[data-run-pass-card] [data-fact="highest"] dd')), '86°');
  assert.equal(text($('[data-run-pass-card] [data-fact="sensor"] dd')), 'Sentinel-2A/B/C');
  assert.equal(text($('[data-run-window-label]')), 'Next 72 h · 2 passes');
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
  await mount(t, { evidence: [looking, pointing], hours: 72 });
  assert.equal(text($('[data-run-pass-card] [data-fact="track"] dd')), '262 km away · looks 206–637 km out');
  assert.equal(text($('[data-run-pass-card] [data-fact="sun"] dd')), '-20° · dark');
  $('[data-run-pass-row="1"]').click();
  await nextTick();
  assert.equal(text($('[data-run-pass-card] [data-fact="track"] dd')), '210 km away · 18° off nadir');
});

/**
 * A satellite's row in an Imaging passes run: its next pass, or its last
 * (`section: 'recent'`), with how many it has in the window.
 */
function satellite(name, rise, { minutes = 8, section = 'upcoming', passes = 1, km = 300, coverage = 'swath', imagery, groups } = {}) {
  const item = pass(rise, minutes, {
    name,
    maxDeg: 61,
    visible: undefined,
    sunlit: undefined,
    observerDark: undefined,
    passes,
    imaging: {
      coverage,
      closest: at(rise + minutes / 2),
      km,
      offNadir: 12,
      sun: 30,
      daylight: true,
      sensor: 'ICEYE',
      field: { kind: 'reach', inner_km: 0, outer_km: 480, side: null },
    },
  });
  return { ...item, section, time: item.pass.imaging.closest, ...(imagery ? { imagery } : {}), ...(groups ? { groups } : {}) };
}

test('Imaging passes: a row per satellite, named first, with its time, distance and passes under it', async (t) => {
  await mount(t, {
    back: 24,
    evidence: [
      satellite('ICEYE-X66', 10, { km: 335 }),
      satellite('NOAA 21 (JPSS-2)', 17, { km: 561, passes: 4 }),
      satellite('ICEYE-X52', -16, { section: 'recent', km: 249 }),
      satellite('ALOS-4', -60, { section: 'recent', km: 390 }),
    ],
  });
  assert.equal(text($('[data-run-pass-label]')), 'Next pass that can image it · ICEYE-X66');
  assert.equal(text($('[data-run-window-label]')), 'Last 24 h · Next 24 h');
  assert.deepEqual($$('[data-run-section-label]').map(text), ['Coming up · 2 satellites', 'Recent · 2 satellites']);
  const rows = $$('[data-run-pass-row]');
  assert.deepEqual(rows.map((row) => text(row.querySelector('.run-passes__name'))), [
    'ICEYE-X66',
    'NOAA 21 (JPSS-2)',
    'ICEYE-X52',
    'ALOS-4',
  ]);
  assert.match(text(rows[0].querySelector('.run-passes__line')), /^\d{1,2}:\d\d( [AP]M)? · 335 km$/);
  assert.match(text(rows[1].querySelector('.run-passes__line')), / · 561 km · 4 passes$/);
  assert.match(text(rows[0].querySelector('.run-passes__left')), /^in /);
  assert.match(text(rows[2].querySelector('.run-passes__left')), / ago$/);
  assert.equal(rows[0].getAttribute('aria-current'), 'true');
  assert.equal($$('.run-passes__time').length, 0, 'no time-first rows');
});

test('Imaging passes: a satellite rising before midnight sits under the day its time is on, with no second group of that day', async (t) => {
  const toMidnight = (new Date().setHours(24, 0, 0, 0) - Date.now()) / MIN;
  await mount(t, {
    back: 24,
    hours: 48,
    evidence: [
      satellite('ICEYE-X1', toMidnight + 1, { minutes: 2 }),
      satellite('ICEYE-X2', toMidnight - 3, { minutes: 12 }),
      satellite('ICEYE-X3', toMidnight + 5, { minutes: 2 }),
    ],
  });
  const days = $$('[data-run-section="upcoming"] .run-passes__day');
  assert.equal(days.length, 1);
  assert.deepEqual(
    [...days[0].querySelectorAll('.run-passes__name')].map(text),
    ['ICEYE-X1', 'ICEYE-X2', 'ICEYE-X3'],
  );
});

test('Imaging passes shows 20 satellites at a time; Show more adds the next 20', async (t) => {
  const many = Array.from({ length: 45 }, (_, i) => satellite(`ICEYE-X${i}`, 10 + i));
  await mount(t, { back: 24, evidence: [...many, satellite('ALOS-4', -60, { section: 'recent' })] });
  const coming = () => $$('[data-run-section="upcoming"] [data-run-pass-row]');
  const more = () => $('[data-run-section="upcoming"] [data-run-more]');
  assert.equal(coming().length, 20);
  assert.equal(text(more()), 'Show 20 more · 20 of 45');
  more().click();
  await nextTick();
  assert.equal(coming().length, 40);
  assert.equal(text(more()), 'Show 5 more · 40 of 45');
  more().click();
  await nextTick();
  assert.equal(coming().length, 45);
  assert.equal(more(), null);
  assert.equal($('[data-run-section="recent"] [data-run-more]'), null, 'one recent satellite needs no more');
});

/** Sensor groups, as an Imaging passes row carries them. */
const ICEYE = { constellation: 'ICEYE', operator: 'ICEYE', type: 'SAR' };
const STRIX = { constellation: 'StriX', operator: 'Synspective', type: 'SAR' };
const S2 = { constellation: 'Sentinel-2', operator: 'ESA / EU Copernicus', type: 'multispectral' };
const NONE = { constellation: null, operator: null, type: null };
const groupBy = (section = 'upcoming') => $(`[data-run-section="${section}"] [data-run-group-by]`);
const heads = (section = 'upcoming') => $$(`[data-run-section="${section}"] [data-run-group]`);
const headName = (head) => text(head.querySelector('.run-passes__group-name'));
const headMeta = (head) => words(head.querySelector('.run-passes__group-meta'));

async function chooseGroup(label, section = 'upcoming') {
  groupBy(section).click();
  await nextTick();
  const item = $$('[data-run-group-menu] [role="menuitemradio"]').find((el) => words(el) === label);
  item.click();
  await nextTick();
}

test('Imaging passes: Group by sits on each section line; its menu offers None, Constellation, Operator and Sensor type, None ticked', async (t) => {
  await mount(t, {
    back: 24,
    evidence: [satellite('ICEYE-X1', 10, { groups: ICEYE }), satellite('ALOS-4', -60, { section: 'recent', groups: NONE })],
  });
  assert.equal(words(groupBy()), 'Group by');
  assert.equal(words(groupBy('recent')), 'Group by');
  assert.equal($('[data-run-group-menu]'), null, 'shut at first');
  groupBy().click();
  await nextTick();
  const items = $$('[data-run-group-menu] [role="menuitemradio"]');
  assert.deepEqual(items.map(words), ['None', 'Constellation', 'Operator', 'Sensor type']);
  assert.deepEqual(items.map((el) => el.getAttribute('aria-checked')), ['true', 'false', 'false', 'false']);
  assert.equal(groupBy().getAttribute('aria-expanded'), 'true');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await nextTick();
  assert.equal($('[data-run-group-menu]'), null, 'Escape shuts it');
});

test('grouped by constellation: a line per group in order of its next pass, the soonest open, the rest folded, Others last', async (t) => {
  await mount(t, {
    back: 24,
    evidence: [
      satellite('NONAME-1', 2, { groups: NONE }),
      satellite('STRIX-1', 5, { groups: STRIX }),
      satellite('ICEYE-X1', 10, { groups: ICEYE }),
      satellite('SENTINEL-2B', 15, { groups: S2 }),
      satellite('ICEYE-X2', 20, { groups: ICEYE }),
    ],
  });
  await chooseGroup('Constellation');
  assert.equal(words(groupBy()), 'Constellation');
  assert.deepEqual(heads().map(headName), ['StriX', 'ICEYE', 'Sentinel-2', 'Others']);
  assert.match(headMeta(heads()[0]), /^1 · next in \d/);
  assert.match(headMeta(heads()[1]), /^2 · next in \d/);
  assert.deepEqual(heads().map((head) => head.getAttribute('aria-expanded')), ['true', 'false', 'false', 'false']);
  const names = () => $$('[data-run-section="upcoming"] .run-passes__name').map(text);
  assert.deepEqual(names(), ['STRIX-1'], 'only the open group’s rows show');
  heads()[1].click();
  await nextTick();
  assert.equal(heads()[1].getAttribute('aria-expanded'), 'true');
  assert.deepEqual(names(), ['STRIX-1', 'ICEYE-X1', 'ICEYE-X2']);
  heads()[0].click();
  await nextTick();
  assert.deepEqual(names(), ['ICEYE-X1', 'ICEYE-X2'], 'a click folds an open group');
  await chooseGroup('None');
  assert.equal(heads().length, 0);
  assert.equal(names().length, 5, 'None gives today’s list back');
});

test('grouped by operator or sensor type, and the recent section groups too', async (t) => {
  await mount(t, {
    back: 24,
    evidence: [
      satellite('ICEYE-X1', 10, { groups: ICEYE }),
      satellite('SENTINEL-2B', 15, { groups: S2 }),
      satellite('STRIX-1', 20, { groups: STRIX }),
      satellite('ICEYE-X9', -30, { section: 'recent', groups: ICEYE }),
      satellite('ALOS-4', -60, { section: 'recent', groups: NONE }),
    ],
  });
  await chooseGroup('Sensor type');
  assert.deepEqual(heads().map(headName), ['SAR', 'Multispectral']);
  assert.match(headMeta(heads()[0]), /^2 · next in \d/);
  assert.deepEqual(heads('recent').map(headName), ['SAR', 'Others']);
  assert.match(headMeta(heads('recent')[0]), /^1 · last .* ago$/);
  assert.equal(words(groupBy('recent')), 'Sensor type', 'one choice for both sections');
  await chooseGroup('Operator');
  assert.deepEqual(heads().map(headName), ['ICEYE', 'ESA / EU Copernicus', 'Synspective']);
});

test('a group under way says up now; a group past 20 satellites shows 20 and its own Show more', async (t) => {
  const many = Array.from({ length: 25 }, (_, i) => satellite(`ICEYE-X${i}`, 10 + i, { groups: ICEYE }));
  await mount(t, { back: 24, evidence: [satellite('STRIX-1', -2, { minutes: 10, groups: STRIX }), ...many] });
  await chooseGroup('Constellation');
  assert.deepEqual(heads().map(headName), ['StriX', 'ICEYE']);
  assert.equal(headMeta(heads()[0]), '1 · next up now');
  heads()[1].click();
  await nextTick();
  const iceye = () => $$('[data-run-section="upcoming"] [data-run-group-rows="ICEYE"] [data-run-pass-row]');
  const more = () => $('[data-run-section="upcoming"] [data-run-group-rows="ICEYE"] [data-run-more]');
  assert.equal(iceye().length, 20);
  assert.equal(text(more()), 'Show 5 more · 20 of 25');
  more().click();
  await nextTick();
  assert.equal(iceye().length, 25);
  assert.equal(more(), null);
  assert.equal($('[data-run-section="upcoming"] > [data-run-more]'), null, 'no section-wide Show more while grouped');
});

test('a recent pass picked: the card says when it imaged the place, and Image shows that day in Recent Imagery', async (t) => {
  const h = await mount(t, {
    back: 24,
    evidence: [
      satellite('ICEYE-X66', 10),
      satellite('SENTINEL-2B', -300, { section: 'recent', imagery: { satellite: 'S2B', day: '2026-12-09' } }),
    ],
  });
  assert.equal($('[data-run-pass-card] [data-run-action="image"]'), null, 'a pass to come has no picture yet');
  $('[data-run-pass-row="1"]').click();
  await nextTick();
  assert.equal(text($('[data-run-pass-label]')), 'Recent pass · SENTINEL-2B');
  assert.match(text($('[data-run-pass-countdown]')), / ago$/);
  assert.equal(text($('[data-run-pass-card] dt')), 'Imaged it');
  const image = $('[data-run-pass-card] [data-run-action="image"]');
  assert.equal(words(image), 'Image');
  image.click();
  await nextTick();
  assert.deepEqual(h.imagery, [1]);
  assert.ok($('[data-run-pass-row="1"] [data-run-pass-image]'), 'its row says Recent Imagery has it');
});

test('the bar runs from hours back to hours ahead, with a now line and a tick per satellite', async (t) => {
  await mount(t, {
    back: 24,
    evidence: [satellite('ICEYE-X66', 10), satellite('ICEYE-X52', -16, { section: 'recent' })],
  });
  const scale = $$('.run-passes__scale span').map(text);
  assert.equal(scale[0], '-24 h');
  assert.match(scale[1], /^now \d{1,2}:\d\d( [AP]M)?$/);
  assert.equal(scale[2], '+24 h');
  assert.match($('[data-run-scale-now]').style.getPropertyValue('--at'), /^(49|50)(\.\d+)?%$/);
  assert.equal($$('[data-run-window] .run-passes__tick').length, 2);
  const line = $('[data-run-window] .run-passes__now');
  assert.ok(line, 'a now line');
  assert.match(line.style.insetInlineStart, /^(49|50)(\.|%)/);
});

test('a run opened again later puts now where the clock is, with the line, not at the time it ran', async (t) => {
  await mount(t, {
    back: 24,
    ranAt: -120,
    evidence: [satellite('ICEYE-X66', 10), satellite('ICEYE-X52', -16, { section: 'recent' })],
  });
  const scale = $$('.run-passes__scale span').map(text);
  assert.equal(scale[0], '-24 h');
  assert.match(scale[1], /^now \d{1,2}:\d\d( [AP]M)?$/);
  assert.equal(scale[2], '+24 h');
  // Two hours into a 48-hour bar that began 24 hours before the run.
  const at = parseFloat($('[data-run-scale-now]').style.getPropertyValue('--at'));
  assert.ok(at > 53.5 && at < 55, String(at));
  assert.ok(Math.abs(parseFloat($('[data-run-window] .run-passes__now').style.insetInlineStart) - at) < 0.5, 'label on the line');
});

test('near the window’s end the now label stays clear of +24 h; the line keeps the true time', async (t) => {
  await mount(t, {
    back: 24,
    ranAt: -23 * 60,
    evidence: [satellite('ICEYE-X66', 10), satellite('ICEYE-X52', -16, { section: 'recent' })],
  });
  assert.equal($('[data-run-scale-now]').style.getPropertyValue('--at'), '78%');
  assert.ok(parseFloat($('[data-run-window] .run-passes__now').style.insetInlineStart) > 97);
});

test('a run opened after its window ended marks the time it ran mid-bar, without now', async (t) => {
  await mount(t, {
    back: 24,
    ranAt: -25 * 60,
    evidence: [satellite('ICEYE-X52', -26 * 60, { section: 'recent' })],
  });
  const scale = $$('.run-passes__scale span').map(text);
  assert.equal(scale[0], '-24 h');
  assert.match(scale[1], /^\d{1,2}:\d\d( [AP]M)?$/);
  assert.equal(scale[2], '+24 h');
  assert.equal($('[data-run-scale-now]'), null);
});

test('Imaging passes: a later satellite picked is named by its place in the list, not as the next pass', async (t) => {
  await mount(t, {
    back: 24,
    evidence: [
      satellite('ICEYE-X66', 10),
      satellite('NOAA 21 (JPSS-2)', 17),
      satellite('ALOS-4', 40),
      satellite('ICEYE-X52', -16, { section: 'recent' }),
    ],
  });
  assert.equal(text($('[data-run-pass-label]')), 'Next pass that can image it · ICEYE-X66');
  $('[data-run-pass-row="2"]').click();
  await nextTick();
  assert.equal(text($('[data-run-pass-label]')), 'Pass 3 of 3 · ALOS-4');
});

test('with nothing coming the card shows the newest recent pass', async (t) => {
  await mount(t, {
    back: 24,
    hours: 0,
    evidence: [satellite('ICEYE-X52', -16, { section: 'recent' }), satellite('ALOS-4', -60, { section: 'recent' })],
  });
  assert.equal(text($('[data-run-pass-label]')), 'Recent pass · ICEYE-X52');
  assert.equal(text($('[data-run-window-label]')), 'Last 24 h');
  assert.deepEqual($$('[data-run-section-label]').map(text), ['Recent · 2 satellites']);
});

test('Every pass overhead: a satellite without sensor data rises and sets, one in the dark or at the edge passes closest', async (t) => {
  const plain = pass(30, 9, { name: 'NONAME-1', passes: 2, visible: undefined });
  const dark = satellite('LANDSAT 9', 60, { coverage: 'swath-dark' });
  await mount(t, { back: 24, evidence: [plain, dark] });
  assert.deepEqual($$('[data-run-pass-card] dt').map(text), [`Rises · ${zone}`, 'Highest', 'Sets', 'Lasts']);
  assert.equal(text($('[data-run-pass-label]')), 'Next pass · NONAME-1');
  $('[data-run-pass-row="1"]').click();
  await nextTick();
  assert.equal(text($('[data-run-pass-card] dt')), 'Closest');
});

test('Group by menu by keyboard: arrows reach the options, and a choice returns focus to the pill', async (t) => {
  await mount(t, { back: 24, evidence: [satellite('ICEYE-X1', 10, { groups: ICEYE }), satellite('STRIX-1', 20, { groups: STRIX })] });
  const pill = groupBy();
  pill.focus();
  pill.click();
  await nextTick();
  pill.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  await nextTick();
  assert.equal(document.activeElement?.getAttribute('role'), 'menuitemradio', 'ArrowDown moves focus into the menu');
  const option = $$('[data-run-group-menu] [role="menuitemradio"]')[2];
  option.focus();
  option.click();
  await nextTick();
  await nextTick();
  assert.equal(document.activeElement, groupBy(), 'choosing returns focus to the pill');
});

test('an Upcoming group whose only pass has ended does not call it next', async (t) => {
  // Run made 30 min ago; STRIX-1 was coming up then, rose 20 min ago and set 12 min ago.
  await mount(t, {
    back: 24,
    ranAt: -30,
    evidence: [satellite('STRIX-1', -20, { minutes: 8, groups: STRIX }), satellite('ICEYE-X1', 30, { groups: ICEYE })],
  });
  await chooseGroup('Operator');
  const meta = heads().map(headMeta);
  assert.ok(!meta.some((line) => /next .* ago$/.test(line)), `no group reads "next … ago": ${JSON.stringify(meta)}`);
  assert.match(meta[1], /^1 · last /, 'the ended group says when its pass was');
  assert.equal(heads()[0].getAttribute('aria-expanded'), 'true');
  assert.equal(headName(heads()[0]), 'ICEYE', 'the group with a pass still to come leads and opens');
});

test('Sensor type group headings are in the reader’s language; the rows stay in their group', async (t) => {
  const { setLocale } = await import('../../../i18n/index.js');
  setLocale('fr');
  t.after(() => setLocale('en'));
  const LANDSAT = { constellation: 'Landsat', operator: 'USGS', type: 'multispectral / thermal' };
  await mount(t, {
    back: 24,
    evidence: [satellite('LANDSAT 9', 10, { groups: LANDSAT }), satellite('ICEYE-X1', 20, { groups: ICEYE })],
  });
  await chooseGroup('Type de capteur');
  assert.deepEqual(heads().map(headName), ['Multispectral et thermique', 'SAR']);
  assert.equal(heads()[0].dataset.runGroup, 'multispectral / thermal', 'the group keeps the pack’s value as its key');
  assert.ok($$('[data-run-section="upcoming"] .run-passes__name').map(text).includes('LANDSAT 9'));
});
