import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnalystEngine } from '../data/analystEngine.js';
import { prepareArea } from '../data/areaGeometry.js';
import { setLocale } from '../i18n/index.js';
import { preloadPlaceNames } from '../ui/placeNames.js';
import { attachVoiceResult as withSpeech } from './speech.js';
import {
  initialVoiceCardState,
  reduceVoiceCard,
  voiceCardView,
} from './voiceCardPresentation.js';

const box = (w, s, e, n) => [
  [w, s],
  [e, s],
  [e, n],
  [w, n],
  [w, s],
];
const FLIGHTS = [
  {
    id: 'DAL1',
    lat: 33.64,
    lon: -84.43,
    altitudeM: 9000,
    speedMps: 230,
    military: false,
    onGround: false,
  },
];
// The records areaResolver/areaActions store for each choice.
const AREAS = {
  state: {
    areaId: 'ne:state:united-states-of-america-georgia',
    name: 'Georgia',
    level: 'admin1',
    country: 'United States of America',
    source: 'natural-earth',
    sourceLabel: 'Natural Earth',
  },
  country: {
    areaId: 'ne:country:georgia',
    name: 'Georgia',
    level: 'country',
    source: 'natural-earth',
    sourceLabel: 'Natural Earth',
  },
  drawn: {
    areaId: 'anno:a1',
    name: 'Sweden',
    level: 'drawn',
    source: 'drawn',
    sourceLabel: 'drawn by hand',
  },
};

function engine() {
  const prepared = prepareArea([[box(-85.6, 30.4, -80.8, 35)]]);
  return createAnalystEngine({
    getRecords: (key) => (key === 'flights' ? FLIGHTS : []),
    resolveRegionRing: async () => null,
    getViewContext: () => ({ lat: 33.7, lon: -84.4, viewRadiusKm: 150 }),
    resolveAreaScope: async ({ areaId }) => {
      const area = Object.values(AREAS).find((a) => a.areaId === areaId);
      return area
        ? { ok: true, area: { ...area, prepared } }
        : { ok: false, code: 'AREA_UNKNOWN' };
    },
  });
}

async function cardTitle(areaId) {
  const result = await engine().query({
    layers: ['flights'],
    scope: { kind: 'area', areaId },
  });
  assert.equal(result.ok, true);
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

for (const [locale, country] of [
  ['sv', 'Georgien'],
  ['ru', 'Грузия'],
]) {
  test(`${locale}: a count inside the US state Georgia does not name the country`, async () => {
    setLocale(locale);
    try {
      await preloadPlaceNames();
      const state = await cardTitle(AREAS.state.areaId);
      assert.doesNotMatch(
        `${state.title} ${state.lines[0]}`,
        new RegExp(country),
      );
      // Control: the country keeps its translation.
      const nation = await cardTitle(AREAS.country.areaId);
      assert.match(nation.title, new RegExp(country));
    } finally {
      setLocale('en');
    }
  });
}

test('sv: a hand-drawn area keeps the name the person gave it', async () => {
  setLocale('sv');
  try {
    await preloadPlaceNames();
    const drawn = await cardTitle(AREAS.drawn.areaId);
    assert.match(drawn.title, /Sweden/);
    assert.doesNotMatch(drawn.title, /Sverige/);
  } finally {
    setLocale('en');
  }
});
