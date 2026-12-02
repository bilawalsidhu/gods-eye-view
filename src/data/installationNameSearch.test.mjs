// An installation is found by every name it goes by: the title shown in the
// UI language (localNames), the English data name and the name as mapped.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMilitaryInstallations } from './militaryInstallationData.js';
import { recordMatches, recordTitle, searchEntities } from './entityContext.js';
import { setLocale } from '../i18n/index.js';
import { createControls } from '../layers/installations/controls.js';

const { records } = normalizeMilitaryInstallations({
  elements: [
    {
      type: 'way',
      id: 1,
      center: { lat: 33.9, lon: 44.3 },
      tags: {
        military: 'airfield',
        name: 'قاعدة بلد الجوية',
        'name:en': 'Balad Air Base',
        'name:ru': 'Авиабаза Балад',
      },
    },
  ],
});

function manager() {
  const state = {
    enabled: true,
    records,
    recordById: new Map(records.map((r) => [r.id, r])),
  };
  const module = createControls({ state, services: {}, parts: {} }).methods;
  const layer = {
    id: 'military-installations',
    name: 'Mapped Installations',
    enabled: true,
    module,
  };
  return {
    module,
    layer,
    dm: {
      layers: new Map([[layer.id, layer]]),
      getAll: () => [layer],
      isEnabled: () => true,
    },
  };
}

test('omnibar and Context filter find a site by its shown, English and original names', (t) => {
  t.after(() => setLocale('en'));
  setLocale('ru');
  const { module, layer, dm } = manager();
  const [analyst] = module.getAnalystRecords();
  const shown = recordTitle(analyst);
  assert.equal(shown, 'Авиабаза Балад');
  for (const query of [shown, 'Balad Air Base', 'قاعدة بلد الجوية']) {
    const hits = searchEntities(dm, query).map((hit) => hit.identity.id);
    assert.deepEqual(hits, [records[0].id], `omnibar: ${query}`);
    assert.equal(
      recordMatches(analyst, query.toLowerCase(), '', layer.id),
      true,
      `Context filter: ${query}`,
    );
  }
  // An unrelated name still misses.
  assert.deepEqual(searchEntities(dm, 'Ramstein'), []);
});
