// src/ui/missionPanels.test.mjs — the selected Space Mission renders what
// the launches layer publishes (`subscribePanel()`), over happy-dom.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, h, nextTick } from 'vue';
import { usePinnedStore } from './stores/pinned.js';
import { useSpaceMissionsStore } from './stores/spaceMissions.js';
import MissionDetail from './views/panels/MissionDetail.vue';

function fixture(t) {
  document.body.replaceChildren();
  // Context's scroller, which holds the Missions list.
  const scroller = document.body.appendChild(document.createElement('div'));
  scroller.className = 'global-context-panel-inner';
  const host = scroller.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp({
    render: () => h(MissionDetail),
  }).use(pinia);
  app.mount(host);
  t.after(() => app.unmount());
  const store = useSpaceMissionsStore(pinia);
  const calls = [];
  const record =
    (name) =>
    (...args) =>
      calls.push([name, ...args]);
  store.connect({
    selectMissionAt: record('select'),
    deselectMission: record('deselect'),
    focusSelectedLaunchSite: record('focus'),
    startSelectedReplay: record('replay'),
    toggleReplayPause: record('toggle'),
    cancelReplay: record('cancel'),
    setReplaySpeed: record('speed'),
  });
  const $ = (selector) => document.querySelector(selector);
  const publish = async (view) => {
    store.publish(view);
    await nextTick();
    await nextTick();
  };
  return { $, publish, calls, scroller, pinia };
}

const replay = (extra = {}) => ({
  available: true,
  active: false,
  paused: false,
  toggleIcon: 'pause',
  toggleLabel: 'Pause replay',
  transportLabel: null,
  speed: '1',
  speedText: '1×',
  speedProgress: '20%',
  ...extra,
});

const mission = (extra = {}) => ({
  id: 'starlink-12-3',
  scrollRequest: 1,
  lat: 28.56,
  lon: -80.58,
  title: 'STARLINK 12-3',
  provider: 'SpaceX',
  status: 'Go for Launch',
  site: null,
  time: '2026-11-01T10:00:00Z',
  when: 'Nov 1, 2026, 10:00 AM UTC',
  orbit: 'LEO',
  ascent: 'ESTIMATED',
  distance: '410 KM',
  speed: '7.66 KM/S',
  speedTitle: '27,576 km/h',
  payloads: [],
  payloadsMore: null,
  stages: [],
  replay: replay(),
  ...extra,
});

const factRows = (panel) =>
  [...panel.querySelectorAll('dl.mission-card__rows > .mission-card__row')].map(
    (row) => [
      row.querySelector('dt').textContent,
      row.querySelector('dd').textContent,
    ],
  );

test('the selected mission reads as an item card: map, name and status, actions, fact rows', async (t) => {
  const { $, publish } = fixture(t);
  await publish({ roster: null, mission: mission() });
  const panel = $('#space-mission-panel');
  assert.equal(panel.hidden, false);
  // The top image is the launch site's close-up map.
  assert.equal($('.entity-hero').dataset.hero, 'map');
  assert.notEqual($('.entity-hero .close-up-map'), null);
  assert.notEqual($('.close-up-map__dot'), null);
  assert.equal($('[data-mission-title]').textContent, 'STARLINK 12-3');
  assert.equal($('[data-mission-provider]').textContent, 'SpaceX');
  assert.equal($('[data-mission-status]').textContent, 'Go for Launch');
  assert.deepEqual(
    [...panel.querySelectorAll('.entity-card__action-row > button')].map(
      (button) => button.textContent.replace(/^[a-z_]+/, ''),
    ),
    ['Replay', 'Fly to', 'Pin'],
  );
  // No figures strip and no fold: one row per fact, under the actions.
  assert.equal(panel.querySelector('[data-mission-tile]'), null);
  assert.equal(panel.querySelector('details, summary'), null);
  const actions = panel.querySelector('.mission-card__actions');
  const rowsList = $('dl.mission-card__rows');
  assert.equal(
    actions.compareDocumentPosition(rowsList) &
      Node.DOCUMENT_POSITION_FOLLOWING,
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  assert.deepEqual(factRows(panel), [
    ['Launch time', 'Nov 1, 2026, 10:00 AM UTC'],
    ['Orbit', 'LEO'],
    ['Altitude', '410 KM'],
    ['Speed', '7.66 KM/S'],
    ['Ascent path', 'ESTIMATED'],
    ['PAYLOAD', 'PAYLOAD DATA UNAVAILABLE'],
  ]);
  // The card has no stepping of its own: the Data Layers row steps.
  assert.equal(
    panel.querySelector('[data-mission-prev], [data-mission-next]'),
    null,
  );
  assert.equal(panel.querySelector('[data-mission-index]'), null);
  assert.equal($('[data-mission-site]'), null);
  assert.equal($('[data-mission-speed]').title, '27,576 km/h');
  assert.equal($('[data-mission-stage]'), null);
  await publish({
    roster: null,
    mission: mission({
      site: 'SLC-40',
      distance: null,
      when: null,
      orbit: null,
      payloads: [
        {
          name: 'Sat ×2',
          detail: 'Maker · 500 KG',
          type: 'Comms',
          destination: 'GTO',
        },
      ],
      payloadsMore: '+1 additional payload records',
      stages: [
        {
          name: 'B1080',
          detail: 'FLIGHT 9',
          status: 'Landed',
          destination: 'ASOG',
          position: '28.40, -77.10 · DRONESHIP',
        },
      ],
    }),
  });
  assert.equal($('[data-mission-site]').textContent, 'SLC-40');
  assert.equal($('[data-mission-distance]'), null);
  // A missing fact drops its row; the raw time stands in for the formatted one.
  assert.deepEqual(factRows(panel), [
    ['Launch time', '2026-11-01T10:00:00Z'],
    ['Launch site', 'SLC-40'],
    ['Speed', '7.66 KM/S'],
    ['Ascent path', 'ESTIMATED'],
    ['STAGE', 'B1080 · LandedFLIGHT 9 · ASOG · 28.40, -77.10 · DRONESHIP'],
    ['PAYLOAD', 'Sat ×2 · CommsMaker · 500 KG · GTO'],
    ['', '+1 additional payload records'],
  ]);
  // A launch with no site position has no map and nothing to pin.
  await publish({ roster: null, mission: mission({ lat: null, lon: null }) });
  assert.equal($('.entity-hero'), null);
  assert.equal($('[data-mission-pin]'), null);
  await publish({ roster: null, mission: null });
  assert.equal(panel.hidden, true);
});

test('Pin keeps the mission at its launch site as a place on the Pinned tab', async (t) => {
  const { $, publish, pinia } = fixture(t);
  const pinned = usePinnedStore(pinia);
  await publish({ roster: null, mission: mission({ site: 'SLC-40' }) });
  const pin = $('[data-mission-pin]');
  assert.equal(pin.getAttribute('aria-pressed'), 'false');
  pin.click();
  await nextTick();
  assert.equal(pinned.pins.length, 1);
  const [entry] = pinned.pins;
  assert.equal(entry.kind, 'place');
  // The pin is named for the mission and carries it, to reopen its card.
  assert.equal(entry.title, 'STARLINK 12-3');
  assert.equal(entry.identity.layerId, 'place');
  assert.equal(entry.identity.place.layer, 'rocket-launches');
  assert.equal(entry.identity.place.missionId, 'starlink-12-3');
  assert.equal(entry.identity.lat, 28.56);
  assert.equal(entry.identity.lon, -80.58);
  assert.equal(pin.getAttribute('aria-pressed'), 'true');
  assert.match(pin.textContent, /Pinned$/);
  pin.click();
  await nextTick();
  assert.equal(pinned.pins.length, 0);
  assert.equal(pin.getAttribute('aria-pressed'), 'false');
});

test('the replay controls follow the layer and call its commands', async (t) => {
  const { $, publish, calls } = fixture(t);
  await publish({
    roster: null,
    mission: mission({ replay: replay({ available: false }) }),
  });
  assert.equal($('[data-mission-replay]'), null);
  assert.equal($('.mission-replay-speed-control').hidden, true);
  await publish({ roster: null, mission: mission() });
  assert.equal($('[data-mission-replay-transport]'), null);
  $('[data-mission-replay]').click();
  await publish({
    roster: null,
    mission: mission({
      replay: replay({
        active: true,
        paused: true,
        toggleIcon: 'play_arrow',
        toggleLabel: 'Resume replay',
        transportLabel: 'Liftoff, paused',
        speed: '2.5',
        speedText: '2.50×',
        speedProgress: '60%',
      }),
    }),
  });
  // While it runs, the replay is the top image and pause and cancel take
  // Replay's place.
  assert.equal($('.entity-hero').dataset.hero, 'replay');
  assert.match($('[data-mission-replay-hero]').textContent, /Liftoff, paused/);
  assert.match(
    $('[data-mission-replay-hero]').textContent,
    /410 KM · 7.66 KM\/S/,
  );
  assert.equal($('[data-mission-replay]'), null);
  const transport = $('[data-mission-replay-transport]');
  assert.equal(transport.classList.contains('is-paused'), true);
  assert.equal(transport.getAttribute('aria-label'), 'Liftoff, paused');
  assert.equal($('.mission-replay-speed-control').hidden, false);
  const toggle = $('[data-mission-replay-toggle]');
  assert.equal(toggle.textContent, 'play_arrow');
  assert.equal(toggle.getAttribute('aria-label'), 'Resume replay');
  const speed = $('[data-mission-replay-speed]');
  assert.equal(speed.value, '2.5');
  assert.equal(speed.style.getPropertyValue('--replay-speed-progress'), '60%');
  assert.equal($('[data-mission-replay-speed-output]').textContent, '2.50×');
  toggle.click();
  $('[data-mission-replay-cancel]').click();
  speed.value = '3';
  speed.dispatchEvent(new Event('input'));
  $('[data-mission-focus]').click();
  assert.deepEqual(calls, [
    ['replay'],
    ['toggle'],
    ['cancel'],
    ['speed', 3],
    ['focus'],
  ]);
});

test('each newly presented selection returns Context to the top', async (t) => {
  const { publish, scroller } = fixture(t);
  scroller.scrollTop = 120;
  await publish({ roster: null, mission: mission({ scrollRequest: 4 }) });
  assert.equal(scroller.scrollTop, 0);
  scroller.scrollTop = 80;
  await publish({
    roster: null,
    mission: mission({ scrollRequest: 4, distance: '412 KM' }),
  });
  assert.equal(scroller.scrollTop, 80);
  await publish({ roster: null, mission: mission({ scrollRequest: 5 }) });
  assert.equal(scroller.scrollTop, 0);
});

test('the card has no close of its own (its list card’s Back lets it go); a layer that stops presenting hides it', async (t) => {
  const { $, publish } = fixture(t);
  await publish({ roster: null, mission: mission() });
  assert.equal($('[data-mission-close]'), null);
  await publish({ roster: null, mission: null });
  assert.equal($('#space-mission-panel').hidden, true);
});

test('the fact rows render afresh for each mission, and stay while the same one stays', async (t) => {
  const { $, publish } = fixture(t);
  await publish({ roster: null, mission: mission() });
  const rows = $('dl.mission-card__rows');
  await publish({ roster: null, mission: mission({ distance: '412 KM' }) });
  assert.equal($('dl.mission-card__rows'), rows, 'the same mission');
  assert.equal($('[data-mission-distance]').textContent, '412 KM');
  await publish({ roster: null, mission: mission({ id: 'other-mission' }) });
  assert.notEqual($('dl.mission-card__rows'), rows, 'the next mission');
  assert.equal($('[data-mission-distance]').textContent, '410 KM');
});
