import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSlewTracker,
  DEFAULT_CORE_CLEARANCE,
  DEFAULT_CORE_IDENTITY,
  euclideanDistanceM,
  formatAzimuthDeg,
  formatChannelCode,
  formatHudClearanceLine,
  formatHudFusionBusLine,
  formatHudIdentityParts,
  formatHudLockLine,
  formatHudSlewLine,
  formatHudWhereLine,
  formatIngestDelta,
  formatPassiveBasemapCode,
  formatSlantRange,
  formatViewportScale,
  HUD_MAX_LINE_CHARS,
  layerProtocolCode,
  regionLabelFor,
  sanitizeTargetLabel,
  staleAgeToken,
} from './hudTelemetry.js';

const NOW = 1_760_000_000_000;

test('Header defaults to two-tone ALL-SOURCE // OSINT and caps host overrides <= 44 chars', () => {
  assert.deepEqual(formatHudIdentityParts(null), DEFAULT_CORE_IDENTITY);
  assert.equal(formatHudClearanceLine(null), DEFAULT_CORE_CLEARANCE);
  assert.equal(formatHudClearanceLine({}), 'ALL-SOURCE // OSINT');
  assert.deepEqual(
    formatHudIdentityParts({
      classification: 'FRONTIER',
      system: '@BILAWAL',
    }),
    { tier: 'FRONTIER', handle: '@BILAWAL' },
  );
  assert.equal(
    formatHudClearanceLine({
      classification: 'FRONTIER',
      system: '@BILAWAL',
    }),
    'FRONTIER // @BILAWAL',
  );
  // Legacy CLEARANCE: prefix and inline handle are normalized cleanly without duplication.
  assert.deepEqual(
    formatHudIdentityParts({
      classification: 'CLEARANCE: CARTOGRAPHER // @ATLAS',
      system: '@ATLAS',
    }),
    { tier: 'CARTOGRAPHER', handle: '@ATLAS' },
  );
  // Excess standing ribbons are trimmed before the @HANDLE so the header stays <= 44 chars.
  const trimmed = formatHudClearanceLine({
    classification: 'CARTOGRAPHER // RX // CORE // FIRST LIGHT',
    system: '@BILAWALSIDHU',
  });
  assert.ok(trimmed.length <= HUD_MAX_LINE_CHARS, trimmed);
  assert.ok(trimmed.startsWith('CARTOGRAPHER // '));
  assert.ok(trimmed.endsWith('@BILAWALSIDHU'), trimmed);

  // Even a very long handle on the longest tier fits <= 44 chars.
  const longHandle = formatHudClearanceLine({
    classification: 'CARTOGRAPHER',
    system: '@SUPERLONGOPERATORCALLSIGN99999999',
  });
  assert.ok(longHandle.length <= HUD_MAX_LINE_CHARS, longHandle);
  assert.ok(longHandle.startsWith('CARTOGRAPHER // @'));
});

test('region labels near the edges of Europe, the Middle East and Africa', () => {
  const cities = [
    ['Mosul', 36.34, 43.13, 'MIDDLE EAST'],
    ['Erbil', 36.19, 44.01, 'MIDDLE EAST'],
    ['Aleppo', 36.2, 37.16, 'MIDDLE EAST'],
    ['Jeddah', 21.49, 39.19, 'MIDDLE EAST'],
    ['Algiers', 36.75, 3.06, 'AFRICA'],
    ['Tunis', 36.81, 10.18, 'AFRICA'],
    ['Khartoum', 15.5, 32.56, 'AFRICA'],
    ['Asmara', 15.32, 38.93, 'AFRICA'],
    ['Cairo', 30.04, 31.24, 'AFRICA'],
    ['Port Said', 31.26, 32.31, 'AFRICA'],
    ['Suez', 30.01, 32.55, 'AFRICA'],
    ['Valletta', 35.9, 14.51, 'EUROPE'],
    ['Heraklion', 35.34, 25.14, 'EUROPE'],
    ['Malaga', 36.72, -4.42, 'EUROPE'],
    ['Mojácar', 37.14, -1.85, 'EUROPE'],
    ['Gaziantep', 37.07, 37.38, 'EUROPE'],
  ];
  assert.deepEqual(
    cities.map(([city, lat, lon]) => `${city}: ${regionLabelFor(lat, lon)}`),
    cities.map(([city, , , region]) => `${city}: ${region}`),
  );
});

test('$0 local geography formats city+region, offshore, orbital, and enforces <= 44 chars', () => {
  assert.equal(regionLabelFor(37.79, -122.39), 'NORTH AMERICA');
  assert.equal(regionLabelFor(21.31, -157.86), 'NORTH PACIFIC');
  assert.equal(regionLabelFor(51.51, -0.13), 'EUROPE');
  assert.equal(regionLabelFor(35.68, 139.69), 'EAST ASIA');
  assert.equal(regionLabelFor(-33.87, 151.21), 'OCEANIA');

  // Local city <= 35 km -> crisp city, CC + subtle region.
  assert.deepEqual(
    formatHudWhereLine({
      city: 'San Francisco',
      countryCode: 'US',
      distanceKm: 1.4,
      lat: 37.79,
      lon: -122.39,
      altitudeM: 1800,
    }),
    { primary: 'SAN FRANCISCO, US', secondary: 'NORTH AMERICA' },
  );

  // Offshore Pacific (35-150 km from nearest city) -> ocean primary + OFF CITY.
  assert.deepEqual(
    formatHudWhereLine({
      city: 'Honolulu',
      countryCode: 'US',
      distanceKm: 62,
      lat: 21.1,
      lon: -158.4,
      altitudeM: 8000,
    }),
    { primary: 'NORTH PACIFIC', secondary: 'OFF HONOLULU' },
  );

  // Down close, a city 26 km off is near the view, not where it is.
  const maasvlakte = {
    city: 'The Hague',
    countryCode: 'NL',
    distanceKm: 26,
    lat: 51.94,
    lon: 4.004,
  };
  assert.deepEqual(formatHudWhereLine({ ...maasvlakte, altitudeM: 760 }), {
    primary: 'NEAR THE HAGUE, NL',
    secondary: 'EUROPE',
  });
  assert.equal(
    formatHudWhereLine({ ...maasvlakte, altitudeM: 90_000 }).primary,
    'THE HAGUE, NL',
  );

  // Orbital altitude >= 2,500 km -> region only (no noisy small town).
  assert.deepEqual(
    formatHudWhereLine({
      city: 'San Francisco',
      countryCode: 'US',
      distanceKm: 2,
      lat: 37.79,
      lon: -122.39,
      altitudeM: 4_200_000,
    }),
    { primary: 'NORTH AMERICA', secondary: '' },
  );

  // Long city name drops secondary first rather than overflowing 44 chars.
  const longCity = formatHudWhereLine({
    city: 'Llanfairpwllgwyngyllgogerychwyrndrobwll',
    countryCode: 'GB',
    distanceKm: 4,
    lat: 53.22,
    lon: -4.2,
    altitudeM: 2000,
  });
  const combined = longCity.secondary
    ? `${longCity.primary} · ${longCity.secondary}`
    : longCity.primary;
  assert.ok(combined.length <= HUD_MAX_LINE_CHARS, combined);
});

test('channel and passive basemap codes map real styles and map stacks', () => {
  assert.equal(formatChannelCode('normal', 'photoreal'), 'EO-3D');
  assert.equal(formatChannelCode('normal', 'esri-imagery'), 'EO-SAT');
  assert.equal(formatChannelCode('normal', 'bing-aerial'), 'EO-SAT');
  assert.equal(formatChannelCode('normal', 'osm'), 'EO-MAP');
  assert.equal(formatChannelCode('thermal', 'photoreal'), 'FLIR');
  assert.equal(formatChannelCode('surveillance', 'osm'), 'NVG');
  assert.equal(formatChannelCode('retro', 'photoreal'), 'CRT');
  assert.equal(formatChannelCode('noir', 'photoreal'), 'NOIR');
  assert.equal(formatChannelCode('anime', 'esri-imagery'), 'ANIME');

  assert.equal(formatPassiveBasemapCode('normal', 'photoreal'), '3D-TILES EO');
  assert.equal(formatPassiveBasemapCode('normal', 'esri-imagery'), 'SAT-TILES');
  assert.equal(formatPassiveBasemapCode('normal', 'osm'), 'MAP-TILES');
  assert.equal(
    formatPassiveBasemapCode('thermal', 'photoreal'),
    '3D-TILES FLIR',
  );
});

test('azimuth, Euclidean slant range, and Target Lock line stay exact and <= 44 chars', () => {
  assert.equal(formatAzimuthDeg(0), '000°');
  assert.equal(formatAzimuthDeg((42 * Math.PI) / 180), '042°');
  assert.equal(formatAzimuthDeg((-1 * Math.PI) / 180), '359°');
  assert.equal(formatAzimuthDeg(NaN), '---°');

  assert.equal(
    euclideanDistanceM({ x: 6378000, y: 0, z: 0 }, { x: 6379800, y: 0, z: 0 }),
    1800,
  );
  assert.equal(
    euclideanDistanceM({ x: 0, y: 0, z: 0 }, { x: 1000, y: 0, z: 0 }),
    null,
  );

  assert.equal(formatSlantRange(420), '420M');
  assert.equal(formatSlantRange(1800), '1.8KM');
  assert.equal(formatSlantRange(14200), '14.2KM');
  assert.equal(formatSlantRange(412000), '412KM');
  assert.equal(formatSlantRange(null), '—');

  assert.equal(sanitizeTargetLabel('UAL863 · STALE\nFL350'), 'UAL863');
  assert.equal(sanitizeTargetLabel(''), 'TARGET');

  const lock = formatHudLockLine({
    targetName: 'UAL863',
    headingRad: (42 * Math.PI) / 180,
    rangeM: 1800,
  });
  assert.equal(lock, '▲ LOCK UAL863 · AZM 042° · RNG 1.8KM');
  assert.ok(lock.length <= HUD_MAX_LINE_CHARS);

  const longLock = formatHudLockLine({
    targetName: 'EVERGREEN CONTAINER VESSEL SUPERLONGNAME',
    headingRad: (284 * Math.PI) / 180,
    rangeM: 14200,
  });
  assert.ok(longLock.length <= HUD_MAX_LINE_CHARS, longLock);
  assert.match(longLock, /^▲ LOCK EVERGREEN.* · AZM 284° · RNG 14KM$/);
  assert.equal(longLock, '▲ LOCK EVERGREEN · AZM 284° · RNG 14KM');

  // Satellite names with parenthetical aliases drop the alias or snap cleanly
  // to a word boundary instead of clipping mid-token (`WORLDVIEW-3 WV` / `W`).
  for (const rangeM of [950_000, 1_626_000, 2_212_000, 12_500_000]) {
    const wv3 = formatHudLockLine({
      targetName: 'WORLDVIEW-3 (WV-3)',
      headingRad: (42 * Math.PI) / 180,
      rangeM,
    });
    assert.ok(wv3.length <= HUD_MAX_LINE_CHARS, wv3);
    assert.match(wv3, /^▲ LOCK WORLDVIEW-3 · AZM 042° · RNG \d+KM$/);
  }
  const wv3NoParens = formatHudLockLine({
    targetName: 'WORLDVIEW-3 WV-3',
    headingRad: (42 * Math.PI) / 180,
    rangeM: 1_626_000,
  });
  assert.equal(wv3NoParens, '▲ LOCK WORLDVIEW-3 · AZM 042° · RNG 1626KM');

  const noaa = formatHudLockLine({
    targetName: 'NOAA 20 (JPSS-1)',
    headingRad: (180 * Math.PI) / 180,
    rangeM: 2_200_000,
  });
  assert.equal(noaa, '▲ LOCK NOAA 20 · AZM 180° · RNG 2200KM');

  const iss = formatHudLockLine({
    targetName: 'ISS (ZARYA)',
    headingRad: (90 * Math.PI) / 180,
    rangeM: 726_000,
  });
  assert.equal(iss, '▲ LOCK ISS ZARYA · AZM 090° · RNG 726KM');
});

test('Kinetic Turret slew line formats real slew, azimuth, slant range, LIMB, and stays <= 44 chars', () => {
  const slew = formatHudSlewLine({
    styleName: 'normal',
    mapStackId: 'photoreal',
    slewDegPerSec: 31,
    headingRad: (284 * Math.PI) / 180,
    rangeM: 14200,
  });
  assert.equal(slew, '▸ EO-3D · SLEW 31°/S · AZM 284° · RNG 14.2KM');
  assert.ok(slew.length <= HUD_MAX_LINE_CHARS);

  const limb = formatHudSlewLine({
    styleName: 'thermal',
    mapStackId: 'photoreal',
    slewDegPerSec: 12,
    headingRad: (90 * Math.PI) / 180,
    limb: true,
  });
  assert.equal(limb, '▸ FLIR · SLEW 12°/S · AZM 090° · LIMB');
  assert.ok(limb.length <= HUD_MAX_LINE_CHARS);

  // Extreme wide combination (EO-SAT + 3-digit slew + orbital range) never exceeds 44 chars.
  const extreme = formatHudSlewLine({
    styleName: 'normal',
    mapStackId: 'esri-imagery',
    slewDegPerSec: 245,
    headingRad: (284 * Math.PI) / 180,
    rangeM: 12_500_000,
  });
  assert.ok(extreme.length <= HUD_MAX_LINE_CHARS, extreme);
  assert.match(extreme, /245°\/S · AZM 284° · RNG 12500KM$/);
});

test('createSlewTracker measures angular velocity and resets across cuts/pauses', () => {
  const tracker = createSlewTracker();
  // Sample 0: looking +X
  assert.equal(tracker.sample({ direction: { x: 1, y: 0, z: 0 } }, 1000), 0);
  // Sample 1: 0.5s later rotated 15° around Z => 30°/s
  const rad15 = (15 * Math.PI) / 180;
  const rate = tracker.sample(
    { direction: { x: Math.cos(rad15), y: Math.sin(rad15), z: 0 } },
    1500,
  );
  assert.ok(Math.abs(rate - 30) < 0.1, `expected ~30°/s, got ${rate}`);

  // A 3s gap (tab hidden / cut) resets rate to 0 instead of dividing by stale sample.
  assert.equal(tracker.sample({ direction: { x: 0, y: 1, z: 0 } }, 4500), 0);

  // Explicit reset clears state.
  tracker.reset();
  assert.equal(tracker.rate(), 0);
});

test('Multi-INT Fusion Bus handles 0 layers, 1-3 layers, overflow +N, static overlays, syncing, and degraded states', () => {
  // 0 layers -> passive collect
  assert.equal(
    formatHudFusionBusLine([], {
      styleName: 'normal',
      mapStackId: 'photoreal',
      now: NOW,
    }),
    '▸ BUS: 3D-TILES EO · PASSIVE COLLECT',
  );
  assert.equal(
    formatHudFusionBusLine([], {
      styleName: 'normal',
      mapStackId: 'esri-imagery',
      now: NOW,
    }),
    '▸ BUS: SAT-TILES · PASSIVE COLLECT',
  );

  // 3 nominal polling layers -> minimum ingest packet age
  const threeNominal = formatHudFusionBusLine(
    [
      {
        id: 'flights',
        enabled: true,
        stats: { count: 120, lastUpdate: NOW - 1_200 },
      },
      {
        id: 'ais-live-vessels',
        enabled: true,
        stats: { count: 40, lastUpdate: NOW - 8_000 },
      },
      {
        id: 'satellites',
        enabled: true,
        stats: { count: 25, lastUpdate: NOW - 30_000 },
      },
      { id: 'cctv', enabled: false, stats: { count: 10, lastUpdate: NOW } },
    ],
    { now: NOW },
  );
  assert.equal(threeNominal, '▸ FUSION: ADS-B · AIS · SGP4 · Δ 01S');
  assert.ok(threeNominal.length <= HUD_MAX_LINE_CHARS);

  // 6 layers -> capped at 3 named codes + +3 overflow
  const sixLayers = formatHudFusionBusLine(
    [
      {
        id: 'flights',
        enabled: true,
        stats: { count: 10, lastUpdate: NOW - 1_000 },
      },
      {
        id: 'ais-live-vessels',
        enabled: true,
        stats: { count: 10, lastUpdate: NOW - 5_000 },
      },
      {
        id: 'satellites',
        enabled: true,
        stats: { count: 10, lastUpdate: NOW - 10_000 },
      },
      {
        id: 'cctv',
        enabled: true,
        stats: { count: 5, lastUpdate: NOW - 10_000 },
      },
      {
        id: 'local-firms',
        enabled: true,
        stats: { count: 3, lastUpdate: NOW - 10_000 },
      },
      {
        id: 'gnss-integrity',
        enabled: true,
        stats: { count: 2, lastUpdate: NOW - 10_000 },
      },
    ],
    { now: NOW },
  );
  assert.equal(sixLayers, '▸ FUSION: ADS-B · AIS · SGP4 +3 · Δ 01S');
  assert.ok(sixLayers.length <= HUD_MAX_LINE_CHARS);

  // 12 long-code layers still stay <= 44 chars
  const twelveLong = formatHudFusionBusLine(
    [
      'telegeography-submarine-cables',
      'rocket-launches',
      'street-level',
      'shipwrecks',
      'sea-marks',
      'recent-imagery',
      'drone-airspace',
      'local-firms',
      'fire-perimeters',
      'military-installations',
      'flights',
      'ais-live-vessels',
    ].map((id) => ({
      id,
      enabled: true,
      stats: { count: 1, lastUpdate: NOW - 2_000 },
    })),
    { now: NOW },
  );
  assert.ok(twelveLong.length <= HUD_MAX_LINE_CHARS, twelveLong);
  assert.match(twelveLong, /· Δ 02S$/);

  // Static-only overlays (no lastUpdate) show STATIC
  assert.equal(
    formatHudFusionBusLine(
      [
        {
          id: 'telegeography-submarine-cables',
          enabled: true,
          stats: { count: 500 },
        },
        { id: 'military-installations', enabled: true, stats: { count: 30 } },
      ],
      { now: NOW },
    ),
    '▸ FUSION: CABLES · BASES · STATIC',
  );

  // All enabled feeds initially loading -> SYNCING…
  assert.equal(
    formatHudFusionBusLine(
      [
        { id: 'flights', enabled: true, stats: { loading: true, count: 0 } },
        {
          id: 'ais-live-vessels',
          enabled: true,
          stats: { loading: true, count: 0 },
        },
      ],
      { now: NOW },
    ),
    '▸ FUSION: SYNCING…',
  );

  // Degraded / stale feed surfaced honestly without claiming healthy live data
  const stale = formatHudFusionBusLine(
    [
      {
        id: 'flights',
        enabled: true,
        stats: { count: 100, lastUpdate: NOW - 1_000 },
      },
      {
        id: 'ais-live-vessels',
        enabled: true,
        stats: { count: 20, stale: true, lastUpdate: NOW - 600_000 },
      },
      {
        id: 'satellites',
        enabled: true,
        stats: { count: 15, lastUpdate: NOW - 3_000 },
      },
      {
        id: 'cctv',
        enabled: true,
        stats: { count: 4, lastUpdate: NOW - 2_000 },
      },
    ],
    { now: NOW },
  );
  assert.ok(stale.length <= HUD_MAX_LINE_CHARS, stale);
  // A feed that stopped updating says how old its data is.
  assert.match(stale, /AIS 10M AGO$/);
  assert.doesNotMatch(stale, /STALE/);
  assert.doesNotMatch(stale, /Δ \d+S/);

  // Unavailable feed
  const offline = formatHudFusionBusLine(
    [
      {
        id: 'flights',
        enabled: true,
        stats: { count: 0, unavailable: true, error: 'down' },
      },
    ],
    { now: NOW },
  );
  assert.equal(offline, '▸ FUSION: ADS-B · ADS-B OFFLINE');
  assert.ok(offline.length <= HUD_MAX_LINE_CHARS);
});

test('ingest delta, protocol codes, and honest viewport ground scale format cleanly', () => {
  assert.equal(formatIngestDelta(0), 'Δ 00S');
  assert.equal(formatIngestDelta(9), 'Δ 09S');
  assert.equal(formatIngestDelta(125), 'Δ 2M');
  assert.equal(formatIngestDelta(7200), 'Δ 2H');
  assert.equal(formatIngestDelta(null), null);

  assert.equal(layerProtocolCode({ id: 'flights' }), 'ADS-B');
  assert.equal(layerProtocolCode({ id: 'military' }), 'MIL');
  assert.equal(layerProtocolCode({ id: 'earthquakes' }), 'USGS');
  assert.equal(layerProtocolCode({ id: 'radio' }), 'SDR');
  assert.equal(layerProtocolCode({ id: 'transit' }), 'GTFS');

  assert.equal(
    formatViewportScale({ widthKm: 0.42, heightKm: 0.24 }, 0),
    'VIEW: 420×240M',
  );
  assert.equal(
    formatViewportScale({ widthKm: 12.4, heightKm: 7.0 }, 15),
    'VIEW: 12.4×7.0KM',
  );
  assert.equal(
    formatViewportScale({ widthKm: 222, heightKm: 111 }, 0),
    'VIEW: 222×111KM',
  );
  assert.equal(formatViewportScale(null, 72.4), 'ONA: 72.4°');
  assert.equal(formatViewportScale(null, NaN), 'VIEW: ---');
});

test('a feed that stopped updating reads as its age, within the 44-character line', () => {
  assert.deepEqual(staleAgeToken(45), { full: '45S AGO', short: '45S' });
  assert.deepEqual(staleAgeToken(180), { full: '3M AGO', short: '3M' });
  assert.deepEqual(staleAgeToken(47 * 3600), { full: '47H AGO', short: '47H' });
  assert.deepEqual(staleAgeToken(999 * 86_400), {
    full: '999D AGO',
    short: '999D',
  });
  assert.deepEqual(staleAgeToken(null), { full: 'CACHED', short: 'CACHED' });

  const NOW = 1_700_000_000_000;
  const ids = ['flights', 'military', 'ais-live-vessels', 'satellites', 'cctv'];
  for (const ageMs of [59_000, 59 * 60_000, 47 * 3_600_000, 999 * 86_400_000]) {
    const line = formatHudFusionBusLine(
      ids.map((id, i) => ({
        id,
        enabled: true,
        stats:
          i === 0
            ? { count: 9, stale: true, lastUpdate: NOW - ageMs }
            : { count: 9, lastUpdate: NOW - 1_000 },
      })),
      { now: NOW },
    );
    assert.ok(line.length <= HUD_MAX_LINE_CHARS, line);
    assert.match(line, / AGO$/, line);
  }
});

test('fusion shows LISTENING before the first local ADS-B message', () => {
  const radio = { id: 'radio', enabled: true, stats: { lastUpdate: null } };
  const layers = [
    {
      id: 'local-adsb',
      enabled: true,
      stats: { receiverListening: true, count: 0, lastUpdate: null },
    },
    radio,
  ];
  assert.equal(
    formatHudFusionBusLine(layers),
    '▸ FUSION: RTL-RX · SDR · LISTENING',
  );
  const busy = formatHudFusionBusLine([
    ...layers,
    ...['military', 'ais-live-vessels', 'satellites', 'cctv'].map((id) => ({
      id,
      enabled: true,
    })),
  ]);
  assert.ok(busy.length <= HUD_MAX_LINE_CHARS, busy);
  assert.match(busy, /LISTENING$/);

  radio.stats = { error: 'down' };
  assert.match(formatHudFusionBusLine(layers), /SDR OFFLINE$/);

  radio.stats = { lastUpdate: NOW - 2_000 };
  assert.match(formatHudFusionBusLine(layers, { now: NOW }), /Δ 02S$/);

  assert.match(
    formatHudFusionBusLine([
      {
        id: 'local-adsb',
        enabled: false,
        stats: { receiverListening: true, count: 0, lastUpdate: null },
      },
      {
        id: 'military-installations',
        enabled: true,
        stats: { count: 4, lastUpdate: null },
      },
    ]),
    /STATIC$/,
  );
});
