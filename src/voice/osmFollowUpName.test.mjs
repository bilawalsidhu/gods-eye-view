// An osm_query follow-up uses the country name in the UI language, even for a capped list.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnalystEngine } from '../data/analystEngine.js';
import { createAreaStore } from '../data/areaStore.js';
import { setLocale } from '../i18n/index.js';
import { preloadPlaceNames } from '../ui/placeNames.js';
import { osmQuery } from './osmActions.js';
import { attachVoiceResult as withSpeech } from './speech.js';
import {
  initialVoiceCardState,
  reduceVoiceCard,
  voiceCardView,
} from './voiceCardPresentation.js';

const square = (w, s, e, n) => [
  [w, s],
  [e, s],
  [e, n],
  [w, n],
  [w, s],
];
const FEATURES = [
  {
    id: 'node/1',
    lat: 49.61,
    lon: 6.12,
    tags: { name: 'CHL', amenity: 'hospital', emergency: 'yes' },
  },
  {
    id: 'node/2',
    lat: 49.5,
    lon: 6.0,
    tags: { name: 'HRS', amenity: 'hospital' },
  },
];

function card(result) {
  const shaped = withSpeech('analyst_query', result, {});
  return voiceCardView(
    [
      {
        type: 'action-call',
        callId: 'c1',
        name: 'analyst_query',
        arguments: {},
      },
      {
        type: 'action-result',
        callId: 'c1',
        name: 'analyst_query',
        result: shaped,
      },
    ].reduce(reduceVoiceCard, initialVoiceCardState()),
  ).result;
}

async function run(truncated) {
  const area = createAreaStore().put({
    geometry: [[square(5.7, 49.4, 6.6, 50.2)]],
    name: 'Luxembourg',
    level: 'country',
    source: 'natural-earth',
    sourceId: 'ne:country:luxembourg',
  });
  const records = [];
  const engine = createAnalystEngine({
    getRecords: (key) => (key === 'osm-places' ? records : []),
    resolveRegionRing: async () => null,
    getViewContext: () => ({ lat: 49.6, lon: 6.1, viewRadiusKm: 60 }),
  });
  let enabled = false;
  const value = {
    dataManager: {
      layers: new Map([['osm-places', { module: { setResults() {} } }]]),
      isEnabled: () => enabled,
      getLayerLifecycleState: () => ({
        enabled,
        lifecycleState: enabled ? 'enabled' : 'disabled',
        uncertain: false,
      }),
      subscribeVisibilityRequests: () => () => {},
      subscribe: () => () => {},
    },
    getArea: (id) => (id === area.areaId ? area : null),
    viewBox: () => [5.7, 49.4, 6.6, 50.2],
    enableLayer: async (on) => {
      enabled = on;
      return { ok: true };
    },
    search: async () => ({
      ok: true,
      mode: 'features',
      features: FEATURES,
      truncated,
    }),
    rememberResults: (rows, presentation, options) => {
      records.splice(0, records.length, ...rows);
      engine.remember('osm-places', rows, { presentation, ...options });
    },
  };
  const first = await osmQuery(value, {
    what: 'hospitals',
    areaId: area.areaId,
    limit: truncated ? 1 : 10,
  });
  assert.equal(first.ok, true, JSON.stringify(first));
  return engine.query({
    layers: ['osm-places'],
    followUp: true,
    filters: [{ field: 'emergency', op: 'eq', value: 'yes' }],
  });
}

for (const truncated of [false, true]) {
  test(`sv: an osm_query follow-up names the country in Swedish (truncated=${truncated})`, async () => {
    setLocale('sv');
    try {
      assert.equal(await preloadPlaceNames(), true);
      const followUp = await run(truncated);
      assert.equal(followUp.ok, true, JSON.stringify(followUp));
      if (truncated) assert.match(followUp.display.caveat, /there are more/);
      const view = card(followUp);
      assert.match(view.title, /inom Luxemburg/, view.title);
      assert.doesNotMatch(view.title, /Luxembourg/, view.title);
    } finally {
      setLocale('en');
    }
  });
}
