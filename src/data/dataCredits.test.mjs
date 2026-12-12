import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DATA_CREDITS,
  LIVEUAMAP_CREDIT,
  NYC_DOT_DISCLAIMER,
  transitFeedCredit,
} from './dataCredits.js';
import { getTransitFeed } from './transitFeeds.js';
import { bindFakeCesiumCredits } from '../testSupport/fakeCreditsPort.mjs';
import { bindRenderer } from '../render/rendererOf.js';

test('every credit carries a unique key and some markup to render', () => {
  const keys = DATA_CREDITS.map((entry) => entry.key);
  assert.ok(keys.includes('copernicus-sentinel'));
  assert.equal(
    new Set(keys).size,
    keys.length,
    'a duplicate key would silently shadow one provider’s credit',
  );
  for (const entry of DATA_CREDITS) {
    assert.ok(entry.key, 'a credit without a key cannot be registered');
    assert.ok(
      entry.html && entry.html.trim().length > 0,
      `credit ${entry.key} has nothing to show`,
    );
  }
});

test("Canada's retired AQHI has no credit: no layer reads ECCC data", () => {
  assert.deepEqual(
    DATA_CREDITS.filter(
      (entry) =>
        entry.key === 'eccc-aqhi' ||
        /AQHI|Environment and Climate Change Canada/.test(entry.html),
    ).map((entry) => entry.key),
    [],
  );
});

test('main attribution credits Open-Meteo for Context and Cockpit weather', () => {
  const credit = DATA_CREDITS.find((entry) => entry.key === 'open-meteo');
  assert.match(credit.html, /Context and Cockpit/);
  assert.match(credit.html, /href="https:\/\/open-meteo\.com\/en\/licence"/);
  assert.match(credit.html, /CC BY 4\.0/);
});

test('adsbdb is credited and carries its published route-data restriction', () => {
  const credit = DATA_CREDITS.find((entry) => entry.key === 'adsbdb');
  assert.ok(
    credit,
    'adsbdb supplies aircraft type and routes and must be credited',
  );
  // adsbdb publishes this restriction for its route data. Pin the provider's
  // credits and restriction here so a later edit cannot silently remove them.
  assert.match(credit.html, /David Taylor, Edinburgh/);
  assert.match(credit.html, /Jim Mason, Glasgow/);
  assert.match(
    credit.html,
    /may not be\s+copied, published, or incorporated into other databases/,
  );
  assert.match(credit.html, /explicit permission of David J Taylor, Edinburgh/);
  assert.match(credit.html, /PlaneBase/);
  assert.match(credit.html, /Guillaume Michel/);
  assert.match(credit.html, /href="https:\/\/www\.adsbdb\.com"/);
});

test('Planespotters is credited with a plain followable link', () => {
  const credit = DATA_CREDITS.find((entry) => entry.key === 'planespotters');
  assert.ok(credit, 'the tracked aircraft photos come from Planespotters');
  assert.match(credit.html, /href="https:\/\/www\.planespotters\.net"/);
  assert.doesNotMatch(credit.html, /nofollow/);
});

test('Wikimedia Commons and Wikidata are credited with plain followable links', () => {
  const credit = DATA_CREDITS.find(
    (entry) => entry.key === 'wikimedia-commons',
  );
  assert.ok(credit, 'the selected vessel photos come from Wikimedia Commons');
  assert.match(credit.html, /href="https:\/\/commons\.wikimedia\.org"/);
  assert.match(credit.html, /href="https:\/\/www\.wikidata\.org"/);
  assert.match(credit.html, /credited beside it/);
  assert.doesNotMatch(credit.html, /nofollow/);
});

test('the UCS Satellite Database is acknowledged with its version and webpage', () => {
  // UCS database manual, section 3: references name the version (the Excel
  // file's name) and link www.ucsusa.org/satellite_database.
  const credit = DATA_CREDITS.find(
    (entry) => entry.key === 'ucs-satellite-database',
  );
  assert.ok(credit, 'the satellite classes and operators come from UCS');
  assert.match(credit.html, /UCS-Satellite-Database 5-1-2023/);
  assert.match(
    credit.html,
    /href="https:\/\/www\.ucsusa\.org\/satellite_database"/,
  );
});

test('the imaging sensor swaths credit operator and agency specifications', () => {
  // Each sensor-pack entry cites its operator's or agency's own pages;
  // no aggregator database is credited.
  const credit = DATA_CREDITS.find((entry) => entry.key === 'imaging-sensors');
  assert.ok(credit, 'the orbital zoom caps come from the sensor pack');
  assert.match(credit.html, /operator and agency specifications/);
  assert.doesNotMatch(credit.html, /OSCAR|wmo\.int/);
});

test('OpenStreetMap has one generic data credit with separate tile and names distributors', () => {
  const osm = DATA_CREDITS.filter((entry) =>
    entry.html.includes('openstreetmap.org/copyright'),
  );
  assert.equal(osm.length, 1);
  assert.equal(osm[0].key, 'openstreetmap');
  assert.match(osm[0].html, /Map and place data/);
  assert.match(osm[0].html, /© OpenStreetMap contributors/);
  assert.match(
    DATA_CREDITS.find((entry) => entry.key === 'openfreemap').html,
    /Vector tiles:/,
  );
  assert.match(
    DATA_CREDITS.find((entry) => entry.key === 'overture-military-names').html,
    /Overture Maps Foundation/,
  );
});

test('the Data attribution list holds the OpenStreetMap and OpenMapTiles credits, never on the map line', () => {
  for (const key of ['openstreetmap', 'openfreemap']) {
    const entry = DATA_CREDITS.find((credit) => credit.key === key);
    assert.ok(entry, `${key} is in the static list`);
    assert.notEqual(entry.inline, true);
  }
  assert.match(
    DATA_CREDITS.find((credit) => credit.key === 'openfreemap').html,
    /openmaptiles\.org/,
  );
});

test('the NYC camera credit carries NYC DOT’s requested disclaimer', () => {
  const credit = DATA_CREDITS.find((entry) => entry.key === 'nyc-cctv');
  assert.ok(credit, 'NYC DOT camera frames must be credited');
  assert.ok(credit.html.includes(NYC_DOT_DISCLAIMER));
  assert.match(credit.html, /make no representation as to the accuracy/);
  assert.match(credit.html, /observe posted signage/);
});

test('the Ontario 511 camera credit carries the licence attribution statement', () => {
  const credit = DATA_CREDITS.find((entry) => entry.key === 'ontario-511-cctv');
  assert.ok(credit, 'Ontario 511 camera frames must be credited');
  assert.ok(
    credit.html.includes(
      'Contains information licensed under the <a href="https://www.ontario.ca/page/open-government-licence-ontario"',
    ),
  );
  assert.match(credit.html, />Open Government Licence – Ontario<\/a>/);
  assert.match(credit.html, /Provided as is, without warranty/);
});

test("the Houston camera credit names TranStar's terms and the permission they require", () => {
  const credit = DATA_CREDITS.find((entry) => entry.key === 'houston-cctv');
  assert.ok(credit, 'Houston TranStar camera frames must be credited');
  assert.match(credit.html, /\(Houston, when enabled\)/);
  assert.ok(
    credit.html.includes(
      'href="https://traffic.houstontranstar.org/disclaimer.aspx"',
    ),
  );
  assert.match(credit.html, /TxDOT's written permission/);
});

test('every Street Level imagery source is in the attribution lightbox', () => {
  for (const key of [
    'mapillary',
    'google-street-view',
    'kartaview',
    'panoramax',
  ])
    assert.ok(
      DATA_CREDITS.some((entry) => entry.key === key),
      `${key} has no credit`,
    );
});

test('a credit with several links becomes one credit per link, in order', async () => {
  const {
    creditsFromMarkup,
    OSM_CREDIT,
    OPENMAPTILES_CREDIT,
    WOF_CREDIT,
    BHOTE_KOSHI_CREDIT,
  } = await import('./dataCredits.js');
  const html = (key) => DATA_CREDITS.find((entry) => entry.key === key).html;
  const read = (markup) =>
    creditsFromMarkup(markup).map(({ text, href }) => [text, href]);
  assert.deepEqual(read(OSM_CREDIT.html), [
    [
      'Map and place data © OpenStreetMap contributors',
      'https://www.openstreetmap.org/copyright',
    ],
    ['(ODbL)', 'https://opendatacommons.org/licenses/odbl/1-0/'],
  ]);
  assert.deepEqual(read(OPENMAPTILES_CREDIT.html), [
    ['Vector tiles: OpenFreeMap', 'https://openfreemap.org'],
    ['© OpenMapTiles', 'https://openmaptiles.org'],
  ]);
  assert.deepEqual(read(html('nasa-gibs'))[1], [
    'HLS Sentinel-2 days: Contains modified Copernicus Sentinel data',
    'https://lpdaac.usgs.gov/products/hlss30v002/',
  ]);
  assert.deepEqual(read(html('wfigs')), [
    [
      'Wildfire perimeters: National Interagency Fire Center (WFIGS)',
      'https://data-nifc.opendata.arcgis.com/',
    ],
    ['Incident information: InciWeb', 'https://inciweb.wildfire.gov/'],
  ]);
  assert.deepEqual(
    read(BHOTE_KOSHI_CREDIT.html)[1][0].slice(0, 15),
    'and GeoPera (CC',
  );
  assert.deepEqual(
    read(WOF_CREDIT.html).map(([text]) => text),
    [
      "Neighborhood boundaries: Who's On First and contributors, simplified",
      '(sources and licences)',
    ],
  );
  const link = (text) => `<a href="https://example.org">${text}</a>`;
  assert.deepEqual(
    read(`${link('A')} by Hoffleit &amp; Warren ${link('B')}`).map(
      ([text]) => text,
    ),
    ['A', 'by Hoffleit & Warren B'],
    'a character reference is not a separator',
  );
  assert.deepEqual(read(html('usgs')), [
    ['Earthquakes: Data courtesy of the U.S. Geological Survey', undefined],
  ]);
  for (const entry of DATA_CREDITS) {
    const credits = creditsFromMarkup(entry.html);
    const links = entry.html.match(/<a\b/g)?.length ?? 0;
    assert.equal(credits.length, Math.max(links, 1), entry.key);
    assert.ok(
      credits.every((credit) => credit.inline === false),
      `${entry.key} belongs in the attribution list`,
    );
  }
});

test('data credits go through the renderer to the attribution list', async () => {
  const { registerDataCredits, registerDynamicCredit, TOMTOM_CREDIT } =
    await import('./dataCredits.js');
  const shown = [];
  const viewer = bindFakeCesiumCredits({
    creditDisplay: {
      // The renderer's own CesiumJS credit aside.
      addStaticCredit: (c) => c.html.includes('CesiumJS') || shown.push(c),
      removeStaticCredit() {},
    },
  });
  const credits = DATA_CREDITS.filter((entry) =>
    ['openstreetmap', 'usgs'].includes(entry.key),
  );
  registerDataCredits(viewer, credits);
  assert.equal(shown.length, 3);
  assert.ok(shown.every((credit) => !credit.showOnScreen));
  const odbl = shown.find((credit) => credit.html.includes('opendatacommons'));
  assert.match(odbl.html, /href="https:\/\/opendatacommons.org/);
  // As the source wrote it: only the licence's name is the link.
  assert.match(odbl.html, /\(<a [^>]*>ODbL<\/a>\)/);
  assert.equal(registerDynamicCredit(viewer, TOMTOM_CREDIT), true);
  assert.equal(registerDynamicCredit(viewer, TOMTOM_CREDIT), true);
  assert.equal(shown.length, 4, 'a dynamic credit is added once');
  assert.match(shown[3].html, /Traffic flow data © <a [^>]*>TomTom<\/a>/);
  assert.equal(registerDynamicCredit({}, { key: 'none', html: 'x' }), false);
});

test('the News layer credits its built-in sources', () => {
  const credit = (key) => DATA_CREDITS.find((entry) => entry.key === key);
  // GDELT's terms ask for a citation and a link.
  assert.match(
    credit('gdelt-news').html,
    /href="https:\/\/www\.gdeltproject\.org\/"[^>]*>GDELT Project</,
  );
  // World News API's free plan asks for this exact link.
  assert.match(
    credit('worldnewsapi').html,
    /<a href="https:\/\/worldnewsapi\.com\/"[^>]*>World News API<\/a>/,
  );
  assert.match(LIVEUAMAP_CREDIT.html, />Liveuamap</);
  assert.ok(
    !DATA_CREDITS.some((entry) => entry.key === LIVEUAMAP_CREDIT.key),
    'Liveuamap is credited only once its key is in use',
  );
  assert.doesNotMatch(credit('news').html, /No single provider/);
});

test('the PR #1506 camera packs are credited with their sources and terms', () => {
  const html = (key) => DATA_CREDITS.find((entry) => entry.key === key)?.html;
  assert.match(html('ottawa-cctv') || '', /traffic\.ottawa\.ca/);
  assert.match(html('quebec-cctv') || '', /CC BY 4\.0/);
  assert.match(html('quebec-cctv') || '', /OpenStreetMap contributors/);
  assert.match(html('tripcheck-cctv') || '', /courtesy of ODOT/);
  // MLIT's terms ask for the source in this form, with the page link.
  assert.match(html('mlit-river-cctv') || '', /出典：国土交通省/);
  assert.match(
    html('mlit-river-cctv') || '',
    /href="https:\/\/www\.river\.go\.jp\//,
  );
});

test('Warsaw and Poznań credits carry the data date their licences ask for', () => {
  const warsaw = getTransitFeed('ztm-warszawa');
  // 2026-11-09T06:00:00Z as a GTFS-RT header timestamp (seconds).
  const credit = transitFeedCredit(warsaw, { feedTimestamp: 1_794_204_000 });
  assert.match(credit.html, /, data of 2026-11-09\)/);
  assert.match(credit.html, /href="http:\/\/api\.um\.warszawa\.pl"/);
  assert.equal(credit.key, 'transit-ztm-warszawa-2026-11-09');
  // Without a feed timestamp the fetch time is the download date.
  const poznan = transitFeedCredit(getTransitFeed('ztm-poznan'), {
    feedTimestamp: null,
    fetchedAt: Date.UTC(2026, 10, 10, 12),
  });
  assert.match(poznan.html, /data of 2026-11-10/);
  // Undated feeds keep one credit line for the session.
  const mbta = transitFeedCredit(getTransitFeed('mbta'), {
    feedTimestamp: 1_794_204_000,
  });
  assert.equal(mbta.key, 'transit-mbta');
  assert.doesNotMatch(mbta.html, /data of/);
});

test('the always-on rail credit names live feeds only, never timetables', () => {
  // Every train shown is where its operator reported it; none is placed
  // from a timetable.
  const rail = DATA_CREDITS.find((entry) => entry.key === 'rail-gtfs-rt');
  assert.ok(rail);
  assert.match(rail.html, /realtime feeds/);
  assert.doesNotMatch(rail.html, /timetable|placed from/i);
});

test('the OpenAQ credit says where each station names its network and licence', () => {
  const credit = DATA_CREDITS.find((entry) => entry.key === 'openaq');
  assert.match(
    credit.html,
    /The originating network and its licence are named in each station’s details\.$/,
  );
});

test('the classified satellites credit the amateur observers and their keeper', () => {
  const credit = DATA_CREDITS.find(
    (entry) => entry.key === 'amateur-optical-tracking',
  );
  assert.ok(credit, 'the classified satellites come from amateur observers');
  assert.match(credit.html, /Amateur Optical Tracking \(SeeSat-L\)/);
  assert.match(credit.html, /Mike McCants/);
  assert.match(credit.html, /href="https:\/\/www\.mmccants\.org\/"/);
});

test('Recent Imagery’s NASA days credit the data behind each picture, not only GIBS', async () => {
  // HLS S30 is Sentinel-2 (Copernicus notice), HLS L30 is Landsat (USGS asks
  // for a source statement), VIIRS true colour is a LANCE product (LANCE asks
  // for its acknowledgement). Each statement stays with its own link.
  const { creditsFromMarkup } = await import('./dataCredits.js');
  const credit = DATA_CREDITS.find((entry) => entry.key === 'nasa-gibs');
  const entries = creditsFromMarkup(credit.html).map(({ text, href }) => [
    text,
    href,
  ]);
  assert.match(entries[0][0], /Global Imagery Browse Services \(GIBS\)/);
  assert.deepEqual(entries.slice(1), [
    [
      'HLS Sentinel-2 days: Contains modified Copernicus Sentinel data',
      'https://lpdaac.usgs.gov/products/hlss30v002/',
    ],
    [
      'HLS Landsat days: Landsat image courtesy of the U.S. Geological Survey',
      'https://lpdaac.usgs.gov/products/hlsl30v002/',
    ],
    [
      "VIIRS days: We acknowledge the use of data and/or imagery from NASA's Land, Atmosphere Near real-time Capability for Earth observations (LANCE), part of NASA's Earth Science Data and Information System (ESDIS).",
      'https://www.earthdata.nasa.gov/data/projects/lance',
    ],
  ]);
});

test('the river discharge credit shows on the map through the credits port while its owner shows data', async () => {
  const { hideOnScreenCredit, riverDischargeCreditHtml, showOnScreenCredit } =
    await import('./dataCredits.js');
  const shown = [];
  const viewer = {};
  bindRenderer(viewer, {
    credits: {
      addStatic(credit) {
        shown.push(credit);
        return () => shown.splice(shown.indexOf(credit), 1);
      },
      list: () => [...shown],
      on: () => () => {},
    },
  });
  const read = () =>
    shown.map(({ text, href, inline }) => [text, href, inline]);
  assert.equal(
    showOnScreenCredit(
      viewer,
      'river-discharge',
      riverDischargeCreditHtml(2026),
    ),
    true,
  );
  assert.deepEqual(read(), [
    ['River discharge data by Open-Meteo.com', 'https://open-meteo.com/', true],
    [
      'Contains modified Copernicus Emergency Management Service information 2026',
      'https://cds.climate.copernicus.eu/licences/cems-floods',
      true,
    ],
  ]);
  assert.equal(
    showOnScreenCredit(
      viewer,
      'river-discharge',
      riverDischargeCreditHtml(2026),
    ),
    false,
    'the same credit is not added twice',
  );
  assert.equal(shown.length, 2);
  assert.equal(
    showOnScreenCredit(
      viewer,
      'river-discharge',
      riverDischargeCreditHtml(2027),
    ),
    true,
  );
  assert.equal(shown.length, 2, 'a new year replaces the credit');
  assert.match(shown[1].text, /information 2027$/);
  assert.equal(hideOnScreenCredit(viewer, 'river-discharge'), true);
  assert.deepEqual(shown, []);
  assert.equal(hideOnScreenCredit(viewer, 'river-discharge'), false);
  // A scene with no credits port has nothing to show it on.
  assert.equal(showOnScreenCredit({}, 'river-discharge', 'x'), false);
});
