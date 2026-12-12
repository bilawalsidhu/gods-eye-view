// A Flights contact's card: one with a model of its own turns that model at
// the top of its card, as the globe draws it; a simulated contact's card
// always says SIM TRACK, without anything expanded.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as Cesium from 'cesium';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { createQueries } from '../layers/flights/queries.js';
import { createRendering } from '../layers/flights/rendering.js';
import { createIcons } from '../layers/flights/icons.js';
import { createContactIcons } from '../data/aircraftIconLayer.js';
import { describeEntity, recordFacts } from '../data/entityContext.js';
import { subjectModelSpec } from '../data/fleetModels.js';
import { setLocale } from '../i18n/index.js';
import { heroKindOf, heroModel, heroModelReady } from './entityHeroViews.js';
import { useEntityCardStore } from './stores/entityCard.js';
import EntityCard from './views/panels/EntityCard.vue';

// The fleet's own catalog and type map, every model's bytes standing in.
const read = (name) =>
  JSON.parse(
    fs.readFileSync(
      new URL(`../../public/models/fleet/${name}`, import.meta.url),
      'utf8',
    ),
  );
const catalog = read('catalog.json');
const set = {
  catalog,
  types: read('types.json'),
  bytes: new Map(Object.keys(catalog).map((name) => [name, new Uint8Array(1)])),
};

const OWN_BYTES = new Uint8Array([103, 108, 84, 70]);
const CONTACT_MODELS = {
  'own-craft': { gltf: OWN_BYTES, lengthM: 12, clip: 'Loop' },
};

/** Contacts: a model of its own, an unknown model key, a simulated one, a plain one. */
const RECORDS = {
  own001: {
    callsign: 'OWN1',
    typeCode: 'B738',
    model: 'own-craft',
    altitude: 1000,
    rawLat: 1,
    rawLon: 2,
  },
  unk001: {
    callsign: 'UNK1',
    typeCode: 'B738',
    model: 'no-such-model',
    altitude: 1000,
    rawLat: 1,
    rawLon: 2,
  },
  sim001: {
    callsign: 'SIM1',
    typeCode: 'B738',
    altitude: 1000,
    rawLat: 1,
    rawLon: 2,
    simulated: true,
  },
  abc123: {
    callsign: 'TEST123',
    typeCode: 'B738',
    altitude: 1000,
    rawLat: 1,
    rawLon: 2,
  },
};

/** The Flights layer's queries over RECORDS, given CONTACT_MODELS. */
function flightsLayer() {
  const icons = createContactIcons();
  const ids = Object.keys(RECORDS);
  const flightState = {
    feed: { _count: ids.length },
    _icons: icons,
    _models: new Map(),
    _detectionObjects: new Map(),
    _displayDelay: { currentMs: 0, step: () => 0 },
    _scratchNearbyPos: new Cesium.Cartesian3(),
    _simulatedIds: new Set(['sim001']),
    records: {
      data: new Map(ids.map((id) => [id, { ...RECORDS[id] }])),
      missingPolls: new Map(),
    },
  };
  const services = {
    aircraftPresentation: {
      isTr3b: () => false,
      tr3bAircraftClass: (_, k) => k,
      tr3bTypeLabel: (_, label) => label,
    },
    militaryRegistry: { isMilitaryIcao: () => false },
    camera: {},
    focus: {},
    recession: {},
    labels: { formatFlightLevel: (altitude) => String(altitude) },
  };
  const parts = {
    testing: {},
    tracking: {
      _trackedModelRegimeActive: () => true,
      _routeIsPlausible: () => false,
    },
    motion: {
      _trackedVisualCached: () => null,
      _trackedDisplayCached: () => null,
      _deadReckon: () => null,
    },
  };
  const context = {
    flightState,
    services,
    parts,
    contactModels: CONTACT_MODELS,
  };
  parts.rendering = createRendering(context);
  parts.icons = createIcons(context);
  const queries = createQueries(context);
  const at = Cesium.Cartesian3.fromDegrees(2, 1, 1000);
  for (const id of ids) {
    icons.put({ id, pos: { x: 0, y: 0, z: 0 }, show: true });
    icons.update(
      id,
      {
        pos: { x: at.x, y: at.y, z: at.z },
        motion: { kind: 'hold', courseDeg: 0 },
      },
      { expiresAt: Infinity },
    );
  }
  const layer = {
    id: 'flights',
    name: 'Flights',
    enabled: true,
    module: queries.methods,
  };
  const dataManager = {
    layers: new Map([['flights', layer]]),
    isEnabled: () => true,
    getAll: () => [layer],
  };
  return { queries, dataManager };
}

const cardOf = (dataManager, id) =>
  describeEntity(dataManager, { layerId: 'flights', id: `flights:${id}` });

test('a contact with a model of its own carries its key to the card, never as a fact', () => {
  const { queries, dataManager } = flightsLayer();
  const record = queries.mapAnalystRecord('own001', RECORDS.own001);
  assert.equal(record.ownModel, 'own-craft');
  assert.equal(
    recordFacts(record).facts.some((fact) => fact.value === 'own-craft'),
    false,
  );
  assert.equal(cardOf(dataManager, 'own001').modelSubject.model, 'own-craft');
  // A key the layer was not given draws by its type: no own model.
  assert.equal(
    'ownModel' in queries.mapAnalystRecord('unk001', RECORDS.unk001),
    false,
  );
  assert.equal('model' in cardOf(dataManager, 'unk001').modelSubject, false);
  assert.equal('model' in cardOf(dataManager, 'abc123').modelSubject, false);
});

test('its card previews its own model, with its clip; an unknown key previews its type’s fleet model', () => {
  const { queries } = flightsLayer();
  const own = queries.methods.getContactModelSpec('own-craft');
  assert.equal(own.gltf, OWN_BYTES);
  assert.equal(own.length, 12);
  assert.equal(queries.methods.getContactModelSpec('no-such-model'), null);
  const subject = { fleet: 'aircraft', typeCode: 'B738', model: 'own-craft' };
  assert.deepEqual(heroModel(subject, { set, own }), {
    gltf: OWN_BYTES,
    basePath: own.url,
    animation: 'Loop',
  });
  // The model is in hand before the fleet set has loaded.
  assert.equal(heroModel(subject, { own })?.gltf, OWN_BYTES);
  const fleet = subjectModelSpec(set, subject);
  assert.deepEqual(
    heroModel({ ...subject, model: 'no-such-model' }, { set, own: null }),
    { gltf: set.bytes.get(fleet.model), basePath: fleet.url, animation: null },
  );
});

test('a contact with a model of its own has a model view even when the fleet set lacks its type', () => {
  const { queries } = flightsLayer();
  const own = queries.methods.getContactModelSpec('own-craft');
  const subject = { fleet: 'aircraft', typeCode: 'ZZZZ', model: 'own-craft' };
  const empty = { ...set, bytes: new Map() };
  assert.equal(heroModelReady(subject, { set: empty }), false);
  assert.equal(heroModelReady(subject, { set: empty, own }), true);
  assert.equal(heroModelReady(subject, { own }), true, 'no set loaded');
  assert.equal(
    heroKindOf({
      kind: 'aircraft',
      model: heroModelReady(subject, { set: empty, own }),
    }),
    'flight',
  );
});

function mountCard(t) {
  t.mock.method(globalThis, 'fetch', () =>
    Promise.reject(new Error('offline')),
  );
  const { queries } = flightsLayer();
  // Only the readers a card asks of its layer: this fixture builds no
  // controls for the card's filter rows.
  const { getAnalystRecords, getContactModelSpec } = queries.methods;
  const layer = {
    id: 'flights',
    name: 'Flights',
    enabled: true,
    module: { getAnalystRecords, getContactModelSpec },
  };
  const dataManager = {
    layers: new Map([['flights', layer]]),
    isEnabled: () => true,
    getAll: () => [layer],
  };
  const pinia = createPinia();
  const cards = useEntityCardStore(pinia);
  cards.connect({ dataManager: () => dataManager });
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp(EntityCard).use(pinia);
  app.mount(host);
  t.after(() => {
    app.unmount();
    cards.connect(null);
    setLocale('en');
  });
  return {
    cards,
    select: (id) => cards.select({ layerId: 'flights', id: `flights:${id}` }),
    marker: () => host.querySelector('.entity-card__simulated'),
    facts: () =>
      [...host.querySelectorAll('.entity-card__fact')].map((fact) => [
        fact.querySelector('dt')?.textContent,
        fact.querySelector('dd')?.textContent?.trim(),
      ]),
  };
}

test('a simulated contact’s card always says SIM TRACK in its plain line type; a real one’s does not', async (t) => {
  const card = mountCard(t);
  card.select('sim001');
  await nextTick();
  assert.equal(card.cards.card?.simulated, true);
  const marker = card.marker();
  assert.equal(marker?.textContent, 'SIM TRACK');
  // The card's own small line, not a warning or a coloured tone.
  assert.equal(marker.classList.contains('entity-card__source-line'), true);
  assert.equal(
    [...marker.classList].some((name) => name.includes('--')),
    false,
  );
  assert.equal(marker.closest('details, [hidden]'), null);
  assert.equal(marker.closest('[role="alert"]'), null);
  card.select('abc123');
  await nextTick();
  assert.equal(card.cards.card?.simulated, false);
  assert.equal(card.marker(), null);
});

test('SIM TRACK is said in the card’s language', async (t) => {
  const card = mountCard(t);
  setLocale('de');
  card.select('sim001');
  await nextTick();
  assert.equal(card.marker()?.textContent, 'SIM-SPUR');
});
