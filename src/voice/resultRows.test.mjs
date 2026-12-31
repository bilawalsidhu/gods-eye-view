// src/voice/resultRows.test.mjs — ranked result rows open their items by
// canonical identity, in the voice card and in chat's result cards.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestVoiceUi } from '../testSupport/voiceUi.mjs';
import { mountVoiceView } from '../testSupport/voiceView.mjs';
import { useEntityCardStore } from '../ui/stores/entityCard.js';
import { VoiceCardControls } from './voiceCard.js';
import {
  isResultRowSelected,
  resultRowCount,
  resultRowIdentity,
  selectResultRow,
} from './resultRows.js';
import { normalizeReferents } from './referents.js';

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

const TANKER = {
  n: 1,
  label: '1 MR TANKER 1',
  layerId: 'ais-live-vessels',
  id: '477111001',
  lat: 26.52,
  lon: 56.28,
};
const GULF = {
  n: 2,
  label: 'GULF HORIZON',
  layerId: 'ais-live-vessels',
  id: '477111002',
  lat: 26.48,
  lon: 56.35,
};

function result(overrides = {}) {
  return {
    visible: true,
    title: '293 vessels in Strait of Hormuz',
    chips: [],
    lines: [],
    referents: [TANKER, GULF],
    notes: [],
    totalCount: 293,
    shownCount: 2,
    complete: true,
    coverageStatus: 'ready',
    show: 'highlight',
    ...overrides,
  };
}

// The entity card store with a stand-in select: the items still in their
// feed open, the rest are gone.
function stubCards(pinia, live = new Set([TANKER.id])) {
  const cards = useEntityCardStore(pinia);
  const calls = [];
  cards.select = (identity, options) => {
    calls.push({ identity, options });
    if (!live.has(identity.id)) return false;
    cards.card = {
      key: `${identity.layerId}:${identity.id}`,
      layerId: identity.layerId,
      identity: { layerId: identity.layerId, id: identity.id },
    };
    return true;
  };
  return { cards, calls };
}

test('a row names its item by layer and id, never by its number', () => {
  assert.deepEqual(resultRowIdentity(TANKER), {
    layerId: 'ais-live-vessels',
    id: '477111001',
  });
  assert.equal(resultRowIdentity({ n: 1, label: 'Tower' }), null);
  assert.equal(resultRowIdentity({ n: 1, layerId: 'x', id: '' }), null);
  assert.deepEqual(resultRowIdentity({ layerId: 'earthquakes', id: 42 }), {
    layerId: 'earthquakes',
    id: '42',
  });
});

test('selecting a row flies to its item without following it, and asks by identity alone', () => {
  const calls = [];
  const cards = {
    select(identity, options) {
      calls.push({ identity, options });
      return true;
    },
  };
  assert.equal(selectResultRow(cards, TANKER), 'selected');
  assert.deepEqual(calls, [
    {
      identity: { layerId: 'ais-live-vessels', id: '477111001' },
      options: { fly: true, explicit: true, follow: false, requireLive: true },
    },
  ]);
  // A label would let the card describe an item that has left its feed.
  assert.equal('label' in calls[0].identity, false);
  assert.equal(selectResultRow({ select: () => false }, TANKER), 'gone');
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args);
  try {
    assert.equal(
      selectResultRow(
        {
          select() {
            throw new Error('panel boom');
          },
        },
        TANKER,
      ),
      'error',
    );
  } finally {
    console.warn = origWarn;
  }
  assert.equal(warnings.length, 1);
  assert.equal(selectResultRow(cards, { n: 1, label: 'Tower' }), 'unavailable');
  assert.equal(selectResultRow(null, TANKER), 'unavailable');
});

test('selectResultRow reports error (not gone) when the real entity-card store hits a throwing live reader', async (t) => {
  const { createPinia } = await import('pinia');
  const { useEntityCardStore } = await import('../ui/stores/entityCard.js');
  const pinia = createPinia();
  const cards = useEntityCardStore(pinia);
  t.after(() => cards.connect(null));
  const throwingManager = {
    isEnabled: () => true,
    layers: new Map([
      [
        'flights',
        {
          module: {
            getAnalystRecords() {
              throw new Error('live flights store exploded');
            },
          },
        },
      ],
    ]),
  };
  cards.connect({ dataManager: () => throwingManager });
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args);
  try {
    const outcome = selectResultRow(cards, {
      n: 1,
      layerId: 'flights',
      id: 'a1b2c3',
      label: 'UAL123',
    });
    assert.equal(outcome, 'error');
  } finally {
    console.warn = origWarn;
  }
  assert.equal(warnings.length, 1);
});

test('referent labels format earthquakes and fires cleanly while preserving canonical IDs', () => {
  const refs = normalizeReferents([
    {
      layerKey: 'earthquakes',
      id: 'us6000ug01',
      magnitude: 4.6,
      place: '42 km E of Honshu, Japan',
      lat: 36.2,
      lon: 140.1,
    },
    {
      layerKey: 'local-firms',
      id: 'FIRE-00965',
      key: '56.1200:-113.4500:1700000000',
      frp: 214.4,
      lat: 56.12,
      lon: -113.45,
    },
  ]);
  assert.equal(refs[0].id, 'us6000ug01');
  assert.equal(refs[0].label, 'M4.6 · 42 km E of Honshu, Japan');
  assert.equal(refs[1].id, '56.1200:-113.4500:1700000000');
  assert.equal(refs[1].label, '214 MW fire');
});

test('the open card marks its row, by id or by vessel id', () => {
  const card = {
    layerId: 'ais-live-vessels',
    identity: { id: 'mmsi-1', vesselId: '477111001' },
  };
  assert.equal(isResultRowSelected(card, TANKER), true);
  assert.equal(isResultRowSelected(card, GULF), false);
  assert.equal(
    isResultRowSelected({ ...card, layerId: 'adsb' }, TANKER),
    false,
  );
  assert.equal(isResultRowSelected(null, TANKER), false);
});

test('a truncated result counts what it shows against its total', () => {
  assert.deepEqual(resultRowCount(result()), { shown: 2, total: 293 });
  assert.equal(resultRowCount(result({ totalCount: 2 })), null);
  assert.equal(resultRowCount(result({ totalCount: null })), null);
  assert.equal(resultRowCount(result({ referents: [], shownCount: 0 })), null);
});

test('voice card rows are buttons that select, mark the open item and say when it has left the feed', async (t) => {
  const { pinia, settle } = mountVoiceView(t);
  const { cards, calls } = stubCards(pinia);
  const ui = createTestVoiceUi({ pinia });
  ui.replace('card', { ...ui.state.card, visible: true, result: result() });
  await settle();

  const buttons = $$('#gev-voice-card-referents button.gev-result-row-button');
  assert.equal(buttons.length, 2);
  assert.equal(buttons[0].type, 'button');
  assert.equal(buttons[0].dataset.layerId, 'ais-live-vessels');
  assert.equal(buttons[0].dataset.entityId, '477111001');
  assert.equal(
    $('#gev-voice-card-result [data-result-count]').textContent,
    '2 of 293 shown',
  );

  buttons[0].click();
  await settle();
  assert.deepEqual(calls[0], {
    identity: { layerId: 'ais-live-vessels', id: '477111001' },
    options: { fly: true, explicit: true, follow: false, requireLive: true },
  });
  const [first, second] = $$('#gev-voice-card-referents li');
  assert.equal(first.dataset.selected, 'true');
  assert.equal(
    first.querySelector('button').getAttribute('aria-current'),
    'true',
  );
  assert.equal(second.dataset.selected, undefined);
  assert.equal(cards.card.identity.id, '477111001');

  // The second vessel has left its feed: the card stays on the first.
  second.querySelector('button').click();
  await settle();
  assert.equal(second.dataset.gone, 'true');
  assert.equal(
    second.querySelector('.gev-result-row-gone').textContent,
    'No longer in feed',
  );
  assert.equal(cards.card.identity.id, '477111001');
  assert.equal(first.dataset.selected, 'true');
});

test('a whole result shows no count', async (t) => {
  const { pinia, settle } = mountVoiceView(t);
  stubCards(pinia);
  const ui = createTestVoiceUi({ pinia });
  ui.replace('card', {
    ...ui.state.card,
    visible: true,
    result: result({ totalCount: 2 }),
  });
  await settle();
  assert.equal($('#gev-voice-card-result [data-result-count]'), null);
});

test('chat shows each turn its own result card, and an older turn still opens its own items', async (t) => {
  const { pinia, settle } = mountVoiceView(t);
  const { calls } = stubCards(pinia, new Set([TANKER.id, 'us7000eq1']));
  const ui = createTestVoiceUi({ panel: true, pinia });
  ui.update('chat', { open: true, empty: false });
  ui.setChatMessages([
    { id: 1, role: 'user', text: 'Highlight tankers in Hormuz' },
    {
      id: 2,
      role: 'assistant',
      text: 'Highlighted 293 vessels.',
      results: [{ tool: 'analyst_query', callId: 'call-1', ...result() }],
    },
    { id: 3, role: 'user', text: 'Now earthquakes' },
    {
      id: 4,
      role: 'assistant',
      text: '',
      results: [
        {
          tool: 'analyst_query',
          callId: 'call-2',
          ...result({
            title: 'Loading earthquakes',
            chips: ['teilweise', 'nicht verfügbar', 'NASA'],
            chipTones: ['partial', 'unavailable', undefined],
            coverageStatus: 'loading',
            referents: [
              {
                n: 1,
                label: 'M5.4 Honshu',
                layerId: 'earthquakes',
                id: 'us7000eq1',
              },
            ],
            totalCount: null,
            shownCount: 1,
          }),
        },
      ],
    },
  ]);
  await settle();
  const cardsShown = $$('#gev-chat-messages .gev-chat-result');
  assert.equal(cardsShown.length, 2);
  assert.equal(
    cardsShown[0].querySelector('.gev-chat-result-title').textContent,
    '293 vessels in Strait of Hormuz',
  );
  assert.equal(
    cardsShown[0].querySelector('[data-result-count]').textContent,
    '2 of 293 shown',
  );
  const chips = [
    ...cardsShown[1].querySelectorAll('.gev-chat-result-chips .ui-chip'),
  ];
  assert.deepEqual(
    chips.map((chip) => chip.textContent),
    ['Teilweise', 'Nicht verfügbar', 'NASA'],
  );
  assert.equal(chips[0].dataset.tone, 'partial');
  assert.equal(chips[1].dataset.tone, 'unavailable');
  assert.equal(cardsShown[1].dataset.coverage, 'loading');
  assert.equal(cardsShown[1].querySelector('[data-result-count]'), null);
  // A result-only reply shows the card without an empty text bubble.
  const lastMessage = $$('#gev-chat-messages .gev-chat-message').at(-1);
  assert.equal(lastMessage.querySelector(':scope > span'), null);

  // The older turn's first row opens the tanker, not the newer row 1.
  cardsShown[0].querySelector('button.gev-result-row-button').click();
  await settle();
  assert.deepEqual(calls.at(-1).identity, {
    layerId: 'ais-live-vessels',
    id: '477111001',
  });
  cardsShown[1].querySelector('button.gev-result-row-button').click();
  await settle();
  assert.deepEqual(calls.at(-1).identity, {
    layerId: 'earthquakes',
    id: 'us7000eq1',
  });
});

test('a card listing rows that open their items stays past the idle timeout', () => {
  const timers = [];
  const ui = createTestVoiceUi();
  const card = new VoiceCardControls({
    ui,
    setTimer: (fn, ms) => timers.push({ fn, ms }) && timers.length,
    clearTimer: () => {},
  });
  card.handle({ type: 'interruption' });
  assert.equal(timers.length, 1, 'a card without rows hides when idle');
  card.handle({ type: 'action-call', callId: 'c1', name: 'analyst_query' });
  card.handle({
    type: 'action-result',
    callId: 'c1',
    name: 'analyst_query',
    result: {
      ok: true,
      count: 293,
      coverageStatus: 'ready',
      coverage: { layersQueried: [{ layerKey: 'ais-live-vessels' }] },
      items: [
        { layerKey: 'ais-live-vessels', id: '477111001', name: 'AL ZUBARAH' },
      ],
    },
  });
  assert.equal(card.holdsRows(), true);
  const scheduled = timers.length;
  card.handle({
    type: 'transcript',
    role: 'assistant',
    text: 'Found them.',
    final: true,
  });
  assert.equal(timers.length, scheduled, 'no idle timer while rows are held');
  assert.equal(card.snapshot().visible, true);
  card.destroy();
});

test('names on the cards are isolated, so a leading number stays first in right-to-left text', async (t) => {
  const { pinia, settle } = mountVoiceView(t);
  stubCards(pinia);
  const ui = createTestVoiceUi({ panel: true, pinia });
  const card = result({
    referents: [TANKER, { n: 2, label: '30 St Mary Axe' }],
  });
  ui.replace('card', {
    ...ui.state.card,
    visible: true,
    pointer: { visible: true, kind: 'THIS', text: '30 St Mary Axe' },
    result: card,
  });
  ui.setChatMessages([
    {
      id: 1,
      role: 'assistant',
      text: 'Done.',
      results: [{ tool: 'annotate_map', callId: 'call-1', ...card }],
    },
  ]);
  await settle();
  const names = (selector) => $$(selector).map((name) => name.textContent);
  for (const root of ['#gev-voice-card-referents', '#gev-chat-messages'])
    assert.deepEqual(names(`${root} .gev-result-row-label > bdi`), [
      '1 MR TANKER 1',
      '30 St Mary Axe',
    ]);
  assert.deepEqual(names('#gev-voice-card-pointer-text > bdi'), [
    '30 St Mary Axe',
  ]);
});
