import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GNSS_CONSTELLATIONS,
  SATELLITE_CLASSES,
  classificationGroupsFor,
  isGnssConstellation,
  resolveSatelliteConstellation,
  resolveSatelliteCountryCode,
  satelliteClassColor,
  satelliteClassLabel,
  satelliteClassOf,
  satelliteClassText,
  satelliteOrbitClass,
} from './satelliteClass.js';
import satellitesLayer from './satellites.js';
import {
  CATALOG_GROUPS,
  GNSS_NAV_COLOR_HEX,
  classPointStyle,
} from '../layers/satellites/policy.js';
import { SATELLITE_CLASS_DISPLAY } from '../layers/satellites/classes.js';
import { buildSpotlightPredicate } from './spotlight.js';

const {
  _catalogGroupForTest,
  _clearDenseCatalogStateForTest,
  _setDenseCatalogStateForTest,
} = satellitesLayer.testing;

/**
 * A real, parseable TLE under an arbitrary 5-digit catalog number, so the dense
 * load exercises the production path. Both fixtures deliberately avoid 25544 —
 * that is the ISS, and the ISS is force-classified as a STATION everywhere.
 * @param {string} satnum Five-digit catalog number.
 * @param {string} name Object name line.
 */
const tleFor = (satnum, name) => [
  name,
  `1 ${satnum}U 98067A   08264.51782528 -.00002182  00000-0 -11606-4 0  2927`,
  `2 ${satnum}  51.6416 247.4627 0006703 130.5360 325.0288 15.72125391563537`,
].join('\n');

const ALT_TLE = tleFor('33333', 'DRIFTER-1');
const ISS_TLE = tleFor('25544', 'ISS (ZARYA)');

/** Every CelesTrak group the catalog ingests, plus the dense-mode tag. */
const INGESTED_GROUPS = [...CATALOG_GROUPS.map((group) => group.tag), 'dense'];

test('every ingested CelesTrak group resolves to a real class', () => {
  // Guards against drift: adding a group to CATALOG_GROUPS without classifying
  // it would silently dump those satellites into the catch-all bucket.
  for (const group of INGESTED_GROUPS) {
    const { klass } = satelliteClassOf(group);
    assert.ok(SATELLITE_CLASSES[klass], `${group} maps to an unknown class ${klass}`);
  }
});

test('the three GNSS constellations share one NAV color and split by subtype', () => {
  const navGroups = ['gps-ops', 'glonass', 'galileo'];
  const colors = new Set(navGroups.map(satelliteClassColor));
  assert.equal(colors.size, 1, 'GPS, GLONASS and Galileo must read as one NAV family');
  assert.equal([...colors][0], SATELLITE_CLASSES.nav.color);

  assert.equal(satelliteClassLabel('gps-ops'), 'NAV · GPS');
  assert.equal(satelliteClassLabel('glonass'), 'NAV · GLONASS');
  assert.equal(satelliteClassLabel('galileo'), 'NAV · GALILEO');
});

test('class labels name the type, and the ISS names itself', () => {
  assert.equal(satelliteClassLabel('geo'), 'GEO');
  assert.equal(satelliteClassLabel('stations'), 'STATION');
  assert.equal(satelliteClassLabel('visual'), 'VISUAL');
  assert.equal(satelliteClassLabel('dense'), 'COMMS · STARLINK');
  assert.equal(satelliteClassLabel('stations', { isIss: true }), 'STATION · ISS');
});

test('the ISS is a STATION whichever group a partial outage ingested it from', () => {
  // CelesTrak lists the ISS in `visual` as well as `stations`, and a rebuild
  // survives a partial group failure. If the stations feed drops, the ISS is
  // ingested as `visual` — its card must not then read "VISUAL · ISS" beside
  // the red station dot.
  assert.equal(satelliteClassLabel('visual', { isIss: true }), 'STATION · ISS');
  assert.equal(satelliteClassLabel('geo', { isIss: true }), 'STATION · ISS');
  assert.equal(satelliteClassLabel(undefined, { isIss: true }), 'STATION · ISS');
  // Non-ISS satellites in those groups are unaffected.
  assert.equal(satelliteClassLabel('visual'), 'VISUAL');
});

test('an unknown group falls back to the neutral bucket instead of vanishing', () => {
  assert.equal(satelliteClassOf('weather').klass, 'visual');
  assert.equal(satelliteClassOf(undefined).klass, 'visual');
  assert.equal(satelliteClassColor(null), SATELLITE_CLASSES.visual.color);
  assert.equal(satelliteClassLabel('some-new-celestrak-group'), 'VISUAL');
});

test('class colors are distinct, valid, and never borrow the military amber', () => {
  const colors = Object.keys(SATELLITE_CLASSES).map((k) => SATELLITE_CLASSES[k].color);
  assert.equal(new Set(colors).size, colors.length, 'two classes share a color');
  for (const color of colors) {
    assert.match(color, /^#[0-9a-f]{6}$/, `${color} is not a 6-digit hex`);
  }
  // Amber 40-48deg is the app-wide known-military convention (flights.js
  // MIL_TINT #FFB800 / militaryFlights.js #FFB800 + #FFD166). A satellite
  // class landing there would read as a military air contact.
  const hueOf = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const d = max - min;
    if (d === 0) return 0;
    let h;
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return ((h * 60) + 360) % 360;
  };
  const saturationOf = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    if (max === 0) return 0;
    return (max - min) / max;
  };
  for (const klass of Object.keys(SATELLITE_CLASSES)) {
    const color = SATELLITE_CLASSES[klass].color;
    const amberish = hueOf(color) >= 35 && hueOf(color) <= 50 && saturationOf(color) > 0.45;
    assert.equal(amberish, false, `${klass} (${color}) sits in the military amber band`);
  }
});

test('the dense shell stays dimmer than the class it sits among', () => {
  // NVG/FLIR collapse the scene to Rec.601 luma, and DENSE mode puts thousands
  // of COMMS points in the same LEO volume as VISUAL. Luma separation is what
  // keeps the core catalog readable through the dense shell.
  const luma = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  };
  assert.ok(
    luma(SATELLITE_CLASSES.visual.color) - luma(SATELLITE_CLASSES.comms.color) > 0.2,
    'COMMS must stay well below VISUAL in luminance',
  );
  assert.ok(
    luma(SATELLITE_CLASSES.station.color) > luma(SATELLITE_CLASSES.visual.color),
    'STATION is the brightest core class',
  );
});

test('the STARLINK row chip is stateless and declares the params to apply', () => {
  // The chip never carries its own state: it declares the params to apply, so
  // whatever else drives the catalog param (Space Missions capture/restore)
  // stays authoritative. Whether it reads ACTIVE is decided by the dense LOAD,
  // not the param — see the load-lifecycle tests below.
  try {
    _setDenseCatalogStateForTest({});
    const chip = satellitesLayer.getRowControls().chips.find((entry) => entry.id === 'catalog');
    assert.equal(chip.id, 'catalog');
    assert.equal(chip.label, 'STARLINK');
    assert.equal(chip.active, false);
    assert.equal(chip.busy, false);
    assert.equal(chip.state, 'idle');
    assert.deepEqual(chip.params, { catalog: 'dense' }, 'clicking from core requests dense');
    assert.ok(chip.title.length > 0, 'the chip explains itself on hover');
  } finally {
    _clearDenseCatalogStateForTest();
  }
});

test('an invalid catalog mode is rejected without disturbing the chip', () => {
  satellitesLayer.setParams({ catalog: 'core' });
  satellitesLayer.setParams({ catalog: 'everything' });
  assert.equal(satellitesLayer.getParams().catalog, 'core');
  const chip = satellitesLayer.getRowControls().chips.find((entry) => entry.id === 'catalog');
  assert.equal(chip.active, false);
});

test('a real stations-feed outage keeps the ISS counted under STATIONS', async () => {
  // End-to-end version of the tally rule: drive a real rebuild in which only
  // the `visual` group answers, so the ISS is genuinely ingested as `visual`.
  // The STATIONS chip must still count it or it disagrees with the card.
  const originalFetch = globalThis.fetch;
  const log = console.log;
  const warn = console.warn;
  console.log = () => {};
  console.warn = () => {};
  try {
    _setDenseCatalogStateForTest({});
    const viewer = { scene: { primitives: { add: (p) => p, remove() {} } } };
    globalThis.fetch = async (url) => ({
      ok: true,
      text: async () => (String(url).endsWith('/visual') ? ISS_TLE : ''),
    });

    await satellitesLayer.update(viewer);
    assert.equal(_catalogGroupForTest(25544), 'visual',
      'the outage really did ingest the ISS from the visual group');

    const counted = satellitesLayer
      .getRowControls()
      .chips.filter((entry) => entry.count !== undefined);
    assert.deepEqual(counted.map((entry) => [entry.id, entry.count]), [['class-stations', 1]],
      'STATIONS survives the outage because the ISS is counted there, and only there');
    const [iss] = satellitesLayer.getAnalystRecords();
    assert.equal(iss?.satelliteClass, 'STATIONS · ISS',
      'the card says the same thing the chip does');
  } finally {
    console.log = log;
    console.warn = warn;
    globalThis.fetch = originalFetch;
    _clearDenseCatalogStateForTest();
  }
});

test('a catalog rebuild refreshes the detection overlay class strings', async () => {
  // The overlay caches one record per satellite and stamps id/class at
  // creation. A rebuild can re-tag a satellite (whichever group survives an
  // outage wins dedupe), so a cache that outlives the catalog shows the old
  // class forever.
  const originalFetch = globalThis.fetch;
  const log = console.log;
  const warn = console.warn;
  console.log = () => {};
  console.warn = () => {};
  try {
    _setDenseCatalogStateForTest({});
    const viewer = { scene: { primitives: { remove() {} } } };
    let homeGroup = 'geo';
    globalThis.fetch = async (url) => ({
      ok: true,
      text: async () => (String(url).endsWith(`/${homeGroup}`) ? ALT_TLE : ''),
    });

    // Every class on: the seeded satellite's class must not hide it.
    satellitesLayer.setParams({
      classes: { telecom: true, probes: true, debris: true },
    });
    await satellitesLayer.update(viewer);
    const first = satellitesLayer.getDetectableObjects().find((o) => o.sourceId === 33333);
    assert.ok(first, 'the seeded satellite is collectable');
    // Collected on every paint: one array refilled, each satellite's own object.
    const list = satellitesLayer.getDetectableObjects();
    assert.equal(satellitesLayer.getDetectableObjects(), list);
    assert.equal(list.find((o) => o.sourceId === 33333), first);
    // A payload with no SATCAT record and no recognisable name takes its
    // group's class (src/layers/satellites/classes.js).
    assert.equal(first.klass, 'TELECOM');

    homeGroup = 'resource';
    await satellitesLayer.update(viewer);
    const second = satellitesLayer.getDetectableObjects().find((o) => o.sourceId === 33333);
    assert.equal(second.klass, 'IMAGING', 'the cached record does not outlive its catalog');
  } finally {
    console.log = log;
    console.warn = warn;
    globalThis.fetch = originalFetch;
    _clearDenseCatalogStateForTest();
  }
});

test('a dependency owner hiding the points surrenders the whole row', async () => {
  try {
    _setDenseCatalogStateForTest({});
    assert.equal(satellitesLayer.getRowControls().chips.length, 8);

    // Points hidden: nothing is drawn.
    satellitesLayer.setParams({ showPoints: false });
    const owned = satellitesLayer.getRowControls();
    assert.deepEqual(owned.chips, [], 'no chip to click while the owner holds the params');
    assert.equal(owned.legend, undefined, 'no counts describing an empty sky');

    satellitesLayer.setParams({ showPoints: true });
    assert.equal(satellitesLayer.getRowControls().chips.length, 8, 'released on restore');
  } finally {
    _clearDenseCatalogStateForTest();
  }
});

test('every class but Starlink shows by default; each class chip turns its class on and off', async () => {
  const originalFetch = globalThis.fetch;
  const log = console.log;
  const warn = console.warn;
  console.log = () => {};
  console.warn = () => {};
  const served = {
    '/api/celestrak/stations': ISS_TLE,
    '/api/celestrak/resource': tleFor('90002', 'SENTINEL-2A'),
    '/api/celestrak/gps-ops': tleFor('90001', 'GPS BIII-1'),
    '/api/celestrak/geo': tleFor('90004', 'INTELSAT 901'),
    '/api/celestrak/visual': tleFor('90003', 'SL-16 R/B'),
  };
  const shown = () => satellitesLayer.getAllPositions().map((row) => row.id).sort();
  const chip = (id) =>
    satellitesLayer.getRowControls().chips.find((entry) => entry.id === `class-${id}`);
  try {
    _setDenseCatalogStateForTest({});
    globalThis.fetch = async (url) => ({
      ok: true,
      text: async () => served[String(url)] || '',
    });
    await satellitesLayer.update({ scene: { primitives: { add: (p) => p, remove() {} } } });
    assert.deepEqual(shown(), [25544, 90001, 90002, 90003, 90004], 'all but Starlink');
    assert.deepEqual(
      satellitesLayer.getRowControls().chips.map((entry) => entry.label),
      [
        'STATIONS',
        'IMAGING',
        'NAV',
        'TELECOM',
        'STARLINK',
        'PROBES',
        'DEBRIS',
        'CLASSIFIED',
      ],
    );
    assert.equal(chip('imaging').active, true);
    assert.equal(chip('nav').active, true);
    assert.equal(chip('nav').swatch, '#5fe3c0');
    assert.equal(chip('nav').title, 'Navigation · GPS, GLONASS, Galileo, BeiDou');
    assert.equal(chip('telecom').active, true);
    assert.equal(
      satellitesLayer.getRowControls().chips.find((entry) => entry.id === 'catalog').active,
      false,
    );
    assert.deepEqual(chip('nav').params, { classes: { nav: false } });
    assert.deepEqual(chip('telecom').params, { classes: { telecom: false } });
    // One pill per class carries what the legend did: an on class shows its
    // point colour and its count beside its name, an off one only its name.
    const controls = satellitesLayer.getRowControls();
    assert.equal(controls.legend, undefined, 'no separate list of counts');
    assert.deepEqual(
      controls.chips.map((entry) => [entry.id, entry.swatch, entry.count]),
      [
        ['class-stations', SATELLITE_CLASS_DISPLAY.stations.color, 1],
        ['class-imaging', SATELLITE_CLASS_DISPLAY.imaging.color, 1],
        ['class-nav', SATELLITE_CLASS_DISPLAY.nav.color, 1],
        ['class-telecom', SATELLITE_CLASS_DISPLAY.telecom.color, 1],
        ['catalog', undefined, undefined],
        // On, but nothing of the class is loaded: the colour shows, no count.
        ['class-probes', SATELLITE_CLASS_DISPLAY.probes.color, undefined],
        ['class-debris', SATELLITE_CLASS_DISPLAY.debris.color, 1],
        ['class-classified', SATELLITE_CLASS_DISPLAY.classified.color, undefined],
      ],
    );

    satellitesLayer.setParams(chip('nav').params);
    satellitesLayer.setParams(chip('debris').params);
    assert.deepEqual(shown(), [25544, 90002, 90004], 'nav and debris off, telecom stays on');
    assert.equal(chip('debris').active, false);
    assert.equal(chip('debris').swatch, undefined, 'an off pill drops its colour');
    assert.equal(chip('debris').count, undefined, 'and its count');
    assert.equal(chip('debris').label, 'DEBRIS', 'and keeps its name');
    assert.deepEqual(satellitesLayer.getParams().classes, {
      stations: true,
      imaging: true,
      nav: false,
      telecom: true,
      starlink: false,
      probes: true,
      debris: false,
      classified: true,
    });

    satellitesLayer.setParams(chip('nav').params);
    satellitesLayer.setParams(chip('telecom').params);
    satellitesLayer.setParams(chip('imaging').params);
    assert.deepEqual(shown(), [25544, 90001], 'nav back on, telecom and imaging off');
    assert.equal(satellitesLayer.setParams({ classes: 'all' }), false, 'malformed request refused');

    // A saved or shared choice comes back as class letters.
    assert.equal(satellitesLayer.setParams({ classes: 'sip' }), true);
    assert.deepEqual(satellitesLayer.getParams().classes, {
      stations: true,
      imaging: true,
      nav: false,
      telecom: false,
      starlink: false,
      probes: true,
      debris: false,
      classified: true,
    });
    assert.deepEqual(shown(), [25544, 90002], 'restored from letters');
  } finally {
    console.log = log;
    console.warn = warn;
    globalThis.fetch = originalFetch;
    _clearDenseCatalogStateForTest();
  }
});

test('the shown class is the eight-class one, with NAV for GNSS and a subtype that says more', () => {
  assert.equal(satelliteClassText('nav', 'gps-ops'), 'NAV · GPS');
  assert.equal(satelliteClassText('classified', 'classified'), 'CLASSIFIED');
  assert.equal(
    satelliteClassText('stations', 'visual', { isIss: true }),
    'STATIONS · ISS',
  );
  assert.equal(satelliteClassText('imaging', 'resource'), 'IMAGING');
  assert.equal(satelliteClassText('imaging', 'visual'), 'IMAGING');
  // A subtype that only repeats the class is dropped.
  assert.equal(satelliteClassText('starlink', 'dense'), 'STARLINK');
  // A dead geostationary comsat is debris, not GEO.
  assert.equal(satelliteClassText('debris', 'geo'), 'DEBRIS');
  // Without a class the group's label stands.
  assert.equal(satelliteClassText(null, 'gps-ops'), 'NAV · GPS');
  assert.equal(
    satelliteClassText('telecom', 'gps-ops', { localize: false }),
    'NAV · GPS',
  );
  // Live GNSS constellations read NAV · <CONSTELLATION> even when deduped under visual/geo.
  assert.equal(
    satelliteClassText('telecom', 'visual', {
      constellation: 'beidou',
      localize: false,
    }),
    'NAV · BEIDOU',
  );
  assert.equal(
    satelliteClassText('telecom', 'geo', {
      constellation: 'beidou',
      localize: false,
    }),
    'NAV · BEIDOU',
  );
  // Non-GNSS telecom constellations keep TELECOM · <CONSTELLATION>.
  assert.equal(
    satelliteClassText('telecom', 'geo', {
      constellation: 'oneweb',
      localize: false,
    }),
    'TELECOM · ONEWEB',
  );
  // Debris never appends a constellation subtype or NAV prefix.
  assert.equal(
    satelliteClassText('debris', 'beidou', {
      constellation: 'beidou',
      localize: false,
    }),
    'DEBRIS',
  );
  // Live GNSS dots draw in distinct navigation mint-teal instead of lavender telecom.
  const beidouStyle = classPointStyle('visual', 'telecom', {
    constellation: 'beidou',
  });
  const gpsStyle = classPointStyle('gps-ops', 'telecom', {
    constellation: 'gps',
  });
  const kuiperStyle = classPointStyle('kuiper', 'telecom', {
    constellation: 'kuiper',
  });
  const debrisBeidouStyle = classPointStyle('beidou', 'debris', {
    constellation: 'beidou',
  });
  assert.deepEqual(beidouStyle.color, gpsStyle.color);
  assert.notDeepEqual(beidouStyle.color, kuiperStyle.color);
  assert.notDeepEqual(debrisBeidouStyle.color, gpsStyle.color);
  assert.match(GNSS_NAV_COLOR_HEX, /^#[0-9a-f]{6}$/);
});

test('multi-constellation metadata helpers resolve GNSS, LEO comms, weather, orbit class, and country code', () => {
  assert.deepEqual([...GNSS_CONSTELLATIONS].sort(), [
    'beidou',
    'galileo',
    'glonass',
    'gps',
  ]);
  for (const name of ['gps', 'galileo', 'glonass', 'beidou']) {
    assert.equal(isGnssConstellation(name), true);
  }
  assert.equal(isGnssConstellation('starlink'), false);
  assert.equal(isGnssConstellation(null), false);

  // BeiDou shares the NAV family color and resolves cleanly by group or name.
  assert.equal(satelliteClassColor('beidou'), SATELLITE_CLASSES.nav.color);
  assert.equal(satelliteClassLabel('beidou'), 'NAV · BEIDOU');
  assert.equal(satelliteClassLabel('oneweb'), 'COMMS · ONEWEB');
  assert.equal(satelliteClassLabel('kuiper'), 'COMMS · KUIPER');
  assert.equal(satelliteClassLabel('qianfan'), 'COMMS · QIANFAN');
  assert.equal(satelliteClassLabel('iridium-NEXT'), 'COMMS · IRIDIUM');
  assert.equal(satelliteClassLabel('spire'), 'VISUAL · SPIRE');

  assert.equal(
    resolveSatelliteConstellation({
      groups: ['visual', 'beidou'],
      name: 'BEIDOU-3 M1',
    }),
    'beidou',
  );
  assert.equal(
    resolveSatelliteConstellation({
      groups: ['geo'],
      name: 'BEIDOU-3 G1',
    }),
    'beidou',
  );
  assert.equal(
    resolveSatelliteConstellation({ groups: ['oneweb'], name: 'ONEWEB-0123' }),
    'oneweb',
  );
  assert.equal(
    resolveSatelliteConstellation({ groups: ['kuiper'], name: 'KUIPER-0001' }),
    'kuiper',
  );
  assert.equal(
    resolveSatelliteConstellation({
      groups: ['qianfan'],
      name: 'QIANFAN-1',
    }),
    'qianfan',
  );
  assert.equal(
    resolveSatelliteConstellation({
      groups: ['iridium-NEXT'],
      name: 'IRIDIUM 106',
    }),
    'iridium',
  );
  assert.equal(
    resolveSatelliteConstellation({ groups: ['spire'], name: 'LEMUR-2-X' }),
    'spire',
  );
  assert.equal(
    resolveSatelliteConstellation({ groups: ['noaa'], name: 'NOAA 20' }),
    'noaa',
  );
  assert.equal(
    resolveSatelliteConstellation({ groups: ['goes'], name: 'GOES 18' }),
    'goes',
  );

  // Classification group bridge preserves real groups and appends Core fallback aliases.
  assert.deepEqual(classificationGroupsFor(['beidou']), ['beidou', 'galileo']);
  assert.deepEqual(classificationGroupsFor(['oneweb', 'kuiper']), [
    'oneweb',
    'kuiper',
    'geo',
  ]);
  assert.deepEqual(classificationGroupsFor(['noaa', 'goes']), [
    'noaa',
    'goes',
    'weather',
  ]);
  assert.deepEqual(classificationGroupsFor(['spire']), ['spire', 'resource']);
  assert.deepEqual(classificationGroupsFor(['military']), ['military']);

  // Country code resolution prefers SATCAT, then UCS, then constellation fallback.
  assert.equal(
    resolveSatelliteCountryCode({
      satcatOwner: 'PRC',
      constellation: 'beidou',
    }),
    'CN',
  );
  assert.equal(
    resolveSatelliteCountryCode({
      satcatOwner: 'CIS',
      constellation: 'glonass',
    }),
    'RU',
  );
  assert.equal(
    resolveSatelliteCountryCode({ constellation: 'beidou' }),
    'CN',
  );
  assert.equal(
    resolveSatelliteCountryCode({ constellation: 'galileo' }),
    null,
  );
  assert.equal(
    resolveSatelliteCountryCode({ constellation: 'oneweb' }),
    'GB',
  );

  // Orbit class buckets from satrec mean motion (rad/min) and eccentricity.
  assert.equal(
    satelliteOrbitClass({ no: (2 * Math.PI) / 92, ecco: 0.001 }),
    'LEO',
  );
  assert.equal(
    satelliteOrbitClass({ no: (2 * Math.PI) / 720, ecco: 0.002 }),
    'MEO',
  );
  assert.equal(
    satelliteOrbitClass({ no: (2 * Math.PI) / 1436, ecco: 0.001 }),
    'GEO',
  );
  assert.equal(
    satelliteOrbitClass({ no: (2 * Math.PI) / 718, ecco: 0.72 }),
    'HEO',
  );
  assert.equal(satelliteOrbitClass(null), null);

  // Spotlight constellation subtype predicate matches analyst AND live catalog records
  // in parity while keeping debris excluded.
  const onewebPredicate = buildSpotlightPredicate({
    layers: ['satellites'],
    filters: [{ field: 'satelliteClass', op: 'contains', value: 'oneweb' }],
  });
  assert.equal(
    onewebPredicate('satellites', { satelliteClass: 'TELECOM · ONEWEB' }),
    true,
    'matches analyst record text',
  );
  assert.equal(
    onewebPredicate('satellites', {
      satelliteClass: 'telecom',
      constellation: 'oneweb',
      groups: ['oneweb'],
    }),
    true,
    'matches live catalog record via canonical constellation',
  );
  assert.equal(
    onewebPredicate('satellites', {
      satelliteClass: 'debris',
      constellation: 'oneweb',
      groups: ['oneweb'],
    }),
    false,
    'debris is never mis-matched by constellation subtype',
  );
  assert.equal(
    onewebPredicate('satellites', {
      satelliteClass: 'nav',
      constellation: 'beidou',
      groups: ['visual', 'beidou'],
    }),
    false,
  );

  const navPredicate = buildSpotlightPredicate({
    layers: ['satellites'],
    filters: [{ field: 'satelliteClass', op: 'eq', value: 'nav' }],
  });
  assert.equal(
    navPredicate('satellites', { satelliteClass: 'NAV · BEIDOU' }),
    true,
    'NAV analyst record matches satelliteClass eq nav',
  );
  assert.equal(
    navPredicate('satellites', {
      satelliteClass: 'nav',
      constellation: 'beidou',
    }),
    true,
    'live nav catalog record matches satelliteClass eq nav',
  );
  assert.equal(
    navPredicate('satellites', {
      satelliteClass: 'telecom',
      constellation: 'oneweb',
    }),
    false,
    'telecom satellites do not match satelliteClass eq nav',
  );
});
