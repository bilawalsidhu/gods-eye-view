// What is on the vessels layer but is not a vessel (an aid to navigation, a
// distress beacon, a search-and-rescue aircraft) has a card whose head names
// what it is, never the vessels layer; a vessel's head keeps its layer.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { setLocale } from '../i18n/index.js';
import { useEntityCardStore } from './stores/entityCard.js';
import EntityCard from './views/panels/EntityCard.vue';

/** Context records as the vessels layer hands them out, by vessel id. */
const RECORDS = {
  aid: {
    vesselId: 'aid',
    mmsi: '992351234',
    name: 'NO 4 BUOY',
    shipType: null,
  },
  beacon: { vesselId: 'beacon', mmsi: '974123456', name: null, shipType: null },
  sar: { vesselId: 'sar', mmsi: '111232500', name: 'RESCUE 1', shipType: null },
  ship: {
    vesselId: 'ship',
    mmsi: '235000001',
    name: 'NORDIC STAR',
    shipType: '70',
  },
};

function mountCard(t) {
  t.mock.method(globalThis, 'fetch', () =>
    Promise.reject(new Error('offline')),
  );
  const layer = {
    id: 'ais-live-vessels',
    name: 'Live AIS Vessels',
    enabled: true,
    module: {
      getContextRecord: (key) => {
        const record = RECORDS[key];
        return record
          ? { id: record.name || record.mmsi, lat: 51, lon: 1, ...record }
          : null;
      },
    },
  };
  const dataManager = {
    layers: new Map([['ais-live-vessels', layer]]),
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
    async kindLine(id, extra = {}) {
      cards.select({
        layerId: 'ais-live-vessels',
        id: `ais-live-vessels:${id}`,
        vesselId: id,
        ...extra,
      });
      await nextTick();
      return host.querySelector('.entity-card__kind')?.textContent.trim();
    },
  };
}

test("the card's head names an aid, a beacon or a SAR aircraft, never the vessels layer", async (t) => {
  const card = mountCard(t);
  assert.equal(await card.kindLine('aid'), 'AID TO NAVIGATION');
  assert.equal(await card.kindLine('beacon'), 'DISTRESS BEACON · EPIRB');
  assert.equal(await card.kindLine('sar'), 'SAR AIRCRAFT');
  assert.match(
    await card.kindLine('ship'),
    /Vessels/,
    "a vessel's head keeps its layer",
  );
});

test('a card built without its record names an aid by its MMSI', async (t) => {
  const card = mountCard(t);
  // Gone from the feed: the card has the identity only.
  assert.equal(
    await card.kindLine('992999999', { label: 'NO 9 BUOY' }),
    'AID TO NAVIGATION',
  );
});

test("the head's word is in the card's language", async (t) => {
  const card = mountCard(t);
  setLocale('es');
  assert.equal(await card.kindLine('aid'), 'AYUDA A LA NAVEGACIÓN');
});
