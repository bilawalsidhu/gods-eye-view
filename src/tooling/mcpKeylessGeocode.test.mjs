// The local MCP server's place lookup without a server geocoder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalToolServices } from '../../server/mcp/services.js';

function services(photonUrl) {
  const asked = [];
  const { places } = createLocalToolServices({
    photonUrl,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      asked.push(url.host);
      if (url.pathname === '/api/geocode')
        return Response.json({ code: 'NOMINATIM_DISABLED' }, { status: 503 });
      return Response.json({
        features: [
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [2.3522, 48.8566] },
            properties: { name: 'Paris', country: 'France', type: 'city' },
          },
        ],
      });
    },
  });
  return { places, asked };
}

test('MCP place names go to the Photon the operator chose', async () => {
  const usual = services('https://photon.example.test/api/');
  const paris = await usual.places.resolve('Paris');
  assert.deepEqual(paris.point, { lat: 48.8566, lon: 2.3522 });
  assert.deepEqual(usual.asked, ['localhost:4173', 'photon.example.test']);
});

test('an empty PHOTON_URL keeps MCP place names on the app server', async () => {
  const off = services('');
  await assert.rejects(off.places.resolve('Paris'), /Geocode HTTP 503/);
  assert.deepEqual(off.asked, ['localhost:4173']);
});

/** One Photon feature: a named place at a point. */
const place = (name, countrycode, lon, lat) => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [lon, lat] },
  properties: { osm_key: 'place', name, countrycode },
});

/**
 * Photon's answers, in its own order: it ranks and names places by the
 * language asked for, and by their local names when none is.
 */
const PHOTON_ANSWERS = {
  Sweden: {
    local: [
      place('Sverige', 'SE', 14.52, 59.67),
      place('Sweden', 'US', -70.82, 44.13),
    ],
    en: [
      place('Sweden', 'SE', 14.52, 59.67),
      place('Sweden', 'US', -70.82, 44.13),
    ],
  },
  Gothenburg: {
    local: [
      place('Gothenburg', 'US', -100.16, 40.93),
      place('Göteborg', 'SE', 11.97, 57.71),
    ],
    en: [
      place('Gothenburg', 'SE', 11.97, 57.71),
      place('Gothenburg', 'US', -100.16, 40.93),
    ],
  },
};

test('an English place name is the place abroad, not its namesake in America', async () => {
  const { places } = createLocalToolServices({
    photonUrl: 'https://photon.example.test/api/',
    fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/geocode')
        return Response.json({ code: 'NOMINATIM_DISABLED' }, { status: 503 });
      const answers = PHOTON_ANSWERS[url.searchParams.get('q')];
      const language = new Headers(init?.headers).get('Accept-Language');
      return Response.json({
        features: language === 'en' ? answers.en : answers.local,
      });
    },
  });
  assert.deepEqual((await places.resolve('Sweden')).point, {
    lat: 59.67,
    lon: 14.52,
  });
  assert.deepEqual((await places.resolve('Gothenburg')).point, {
    lat: 57.71,
    lon: 11.97,
  });
});

/** The same feature as `place`, with the OpenStreetMap object it stands for. */
const known = (osm_id, name, countrycode, lon, lat) => {
  const feature = place(name, countrycode, lon, lat);
  Object.assign(feature.properties, { osm_type: 'R', osm_id });
  return feature;
};

/** What Photon answers to local names: in English first, then as they are called there. */
const LOCAL_NAME_ANSWERS = {
  Sverige: {
    en: [
      known(52822, 'Sweden', 'SE', 14.52, 59.67),
      known(1, 'Sverige', 'NO', 11.86, 59.89),
    ],
    default: [
      known(52822, 'Sverige', 'SE', 14.52, 59.67),
      known(1, 'Sverige', 'NO', 11.86, 59.89),
    ],
  },
  Köln: {
    en: [
      known(62578, 'Cologne', 'DE', 6.96, 50.94),
      known(2, 'Kolno', 'PL', 21.93, 53.41),
    ],
    default: [
      known(62578, 'Köln', 'DE', 6.96, 50.94),
      known(2, 'Kolno', 'PL', 21.93, 53.41),
    ],
  },
  // A fuzzy first answer that is not called that anywhere.
  Kolno: {
    en: [
      known(62578, 'Cologne', 'DE', 6.96, 50.94),
      known(2, 'Kolno', 'PL', 21.93, 53.41),
    ],
    default: [
      known(62578, 'Köln', 'DE', 6.96, 50.94),
      known(2, 'Kolno', 'PL', 21.93, 53.41),
    ],
  },
  Sweden: {
    en: [known(52822, 'Sweden', 'SE', 14.52, 59.67)],
  },
  // Where several languages are spoken, one local name holds them all.
  Suisse: {
    en: [
      known(51701, 'Switzerland', 'CH', 8.23, 46.8),
      known(3, 'Suisse', 'FR', 6.6, 49),
    ],
    default: [
      known(51701, 'Schweiz / Suisse / Svizzera / Svizra', 'CH', 8.23, 46.8),
      known(3, 'Suisse', 'FR', 6.6, 49),
    ],
  },
  Bozen: {
    en: [
      known(47207, 'Bolzano', 'IT', 11.35, 46.5),
      known(4, 'Bozen', 'DE', 10, 50),
    ],
    default: [
      known(47207, 'Bolzano - Bozen', 'IT', 11.35, 46.5),
      known(4, 'Bozen', 'DE', 10, 50),
    ],
  },
  // In Morocco only a space stands between them.
  Tanger: {
    en: [
      known(5, 'Tangier', 'MA', -5.8, 35.7),
      known(6, 'Tanger', 'DE', 11.9, 52.5),
    ],
    default: [
      known(5, 'Tanger طنجة', 'MA', -5.8, 35.7),
      known(6, 'Tanger', 'DE', 11.9, 52.5),
    ],
  },
  // The Hawaiian ʻ is a letter inside a Latin name, not another script.
  Lana: {
    en: [
      known(7, 'Lanai City', 'US', -156.92, 20.83),
      known(8, 'Lana', 'IT', 11.15, 46.61),
    ],
    default: [
      known(7, 'Lānaʻi City', 'US', -156.92, 20.83),
      known(8, 'Lana', 'IT', 11.15, 46.61),
    ],
  },
};

/** The MCP place lookup over `LOCAL_NAME_ANSWERS`, and the languages it asked in. */
function localNameServices({ localAnswers = true } = {}) {
  const languages = [];
  const { places } = createLocalToolServices({
    photonUrl: 'https://photon.example.test/api/',
    fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/geocode')
        return Response.json({ code: 'NOMINATIM_DISABLED' }, { status: 503 });
      const language =
        url.searchParams.get('lang') ??
        new Headers(init?.headers).get('Accept-Language');
      languages.push(language);
      if (language === 'default' && !localAnswers)
        return new Response(null, { status: 503 });
      return Response.json({
        features: LOCAL_NAME_ANSWERS[url.searchParams.get('q')][language],
      });
    },
  });
  return { places, languages };
}

test('a local place name is the place, not a namesake or a similar name abroad', async () => {
  const { places } = localNameServices();
  const sweden = await places.resolve('Sverige');
  assert.deepEqual(sweden.point, { lat: 59.67, lon: 14.52 });
  assert.equal(sweden.name, 'Sweden', 'named in the language asked in');
  assert.deepEqual((await places.resolve('Köln')).point, {
    lat: 50.94,
    lon: 6.96,
  });
});

test('a place named in several languages is found by any one of them', async () => {
  const { places } = localNameServices();
  assert.equal((await places.resolve('Suisse')).name, 'Switzerland');
  assert.equal((await places.resolve('Bozen')).name, 'Bolzano');
  assert.equal((await places.resolve('Tanger')).name, 'Tangier');
});

test('a first answer called something else locally too does not beat the name', async () => {
  const { places } = localNameServices();
  assert.deepEqual((await places.resolve('Kolno')).point, {
    lat: 53.41,
    lon: 21.93,
  });
  assert.equal((await places.resolve('Lana')).name, 'Lana');
});

test('local names are asked for only when the first answer has another name', async () => {
  const { places, languages } = localNameServices();
  await places.resolve('Sweden');
  assert.deepEqual(languages, ['en']);
  await places.resolve('Sverige');
  assert.deepEqual(languages, ['en', 'en', 'default']);
});

test('without the local names the place is chosen by name, as before', async () => {
  const { places } = localNameServices({ localAnswers: false });
  assert.deepEqual((await places.resolve('Köln')).point, {
    lat: 53.41,
    lon: 21.93,
  });
});
