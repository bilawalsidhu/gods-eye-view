import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { fromDegrees } from '../geo/ellipsoid.js';
import {
  clearSpotlight,
  isSpotlightHighlighted,
  isSpotlightMatch,
  setSpotlight,
} from '../data/spotlight.js';
import { createContactIcons } from '../data/aircraftIconLayer.js';
import { createQueries as createFlightQueries } from './flights/queries.js';
import { createQueries as createVesselQueries } from './vessels/queries.js';
import { createQueries as createMilitaryQueries } from './military/queries.js';
import { createControls as createSatelliteControls } from './satellites/controls.js';

afterEach(() => {
  clearSpotlight();
});

test('flights getDetectableObjects() preserves callsign + lon/lat for unenriched Delta spotlight', () => {
  const jfkPos = fromDegrees(-73.7781, 40.6413, 10_500);
  const icons = createContactIcons();
  icons.put({ id: 'a1b2c3', pos: jfkPos, show: true });
  icons.update(
    'a1b2c3',
    { pos: jfkPos, motion: { kind: 'hold', courseDeg: 90 } },
    { expiresAt: Infinity },
  );
  icons.put({ id: 'd4e5f6', pos: jfkPos, show: true });
  icons.update(
    'd4e5f6',
    { pos: jfkPos, motion: { kind: 'hold', courseDeg: 270 } },
    { expiresAt: Infinity },
  );

  const flightState = {
    feed: {},
    _icons: icons,
    _models: new Map(),
    _detectionObjects: new Map(),
    _displayDelay: { currentMs: 0, step: () => 0 },
    records: {
      data: new Map([
        [
          'a1b2c3',
          {
            callsign: 'DAL747',
            registration: 'N747DL',
            airline: '', // unenriched — must match via callsign prefix
            altitude: 10_500,
            klass: 'widebody',
          },
        ],
        [
          'd4e5f6',
          {
            callsign: 'UAL888',
            registration: 'N888UA',
            airline: '',
            altitude: 10_500,
            klass: 'airliner',
          },
        ],
      ]),
      missingPolls: new Map(),
    },
  };
  const services = {
    aircraftPresentation: {
      isTr3b: () => false,
      tr3bAircraftClass: (_, kind) => kind,
    },
    militaryRegistry: { isMilitaryIcao: () => false },
    focus: {},
    recession: {},
    labels: { formatFlightLevel: (alt) => String(alt) },
  };
  const parts = {
    testing: {},
    icons: {
      _occluder: () => null,
      _displayMs: () => 0,
      _aboveHorizon: () => true,
    },
    rendering: { _modelSpec: () => null, _modelOwnsVisual: () => false },
    tracking: { _trackedModelRegimeActive: () => false },
    motion: { _trackedVisualCached: () => null },
  };
  const queries = createFlightQueries({ flightState, services, parts }).methods;
  const detectables = queries.getDetectableObjects();
  const deltaObj = detectables.find((o) => o.sourceId === 'a1b2c3');
  const unitedObj = detectables.find((o) => o.sourceId === 'd4e5f6');
  assert.ok(deltaObj && unitedObj);

  setSpotlight({
    mode: 'spotlight',
    layers: ['flights'],
    spec: {
      operator: 'Delta',
      region: { center: { lat: 40.6413, lon: -73.7781 }, radiusKm: 50 },
    },
    label: 'Delta flights near JFK',
  });

  assert.equal(isSpotlightMatch('flights', deltaObj.sourceId, deltaObj), true);
  assert.equal(
    isSpotlightHighlighted('flights', deltaObj.sourceId, deltaObj),
    true,
  );
  assert.equal(
    isSpotlightMatch('flights', unitedObj.sourceId, unitedObj),
    false,
  );
  assert.equal(
    isSpotlightHighlighted('flights', unitedObj.sourceId, unitedObj),
    false,
  );
});

test('vessels getDetectableObjects() preserves shipType + lat/lon despite type="SEA" for regional tanker spotlight', () => {
  const tankerPos = fromDegrees(56.25, 26.55, 0);
  const tanker = {
    id: 'mmsi:477123456',
    name: 'SEA OPERA',
    type: 'tanker',
    typeBroad: 'tanker',
    mmsi: '477123456',
    flagCode: 'HK',
    flag: 'Hong Kong',
    lat: 26.55,
    lon: 56.25,
    speed: 12.4,
    heading: 110,
  };
  const cargo = {
    id: 'mmsi:351999888',
    name: 'CARGO KING',
    type: 'cargo',
    typeBroad: 'cargo',
    mmsi: '351999888',
    flagCode: 'PA',
    flag: 'Panama',
    lat: 26.55,
    lon: 56.25,
    speed: 11.2,
    heading: 280,
  };
  const visuals = new Map([
    [
      tanker,
      { visible: true, position: tankerPos, drawnLat: 26.55, drawnLon: 56.25 },
    ],
    [
      cargo,
      { visible: true, position: tankerPos, drawnLat: 26.55, drawnLon: 56.25 },
    ],
  ]);
  const vesselState = {
    state: {
      viewer: null,
      feed: { enabled: true, count: 2 },
      icons: { show: true },
      records: {
        all: [tanker, cargo],
        byId: new Map([
          [tanker.id, tanker],
          [cargo.id, cargo],
        ]),
      },
      selectedRecord: null,
    },
    categories: { tankers: true, cargo: true },
    categoryCounts: new Map([
      ['tankers', 1],
      ['cargo', 1],
    ]),
  };
  const services = {
    labels: { formatKnots: (s) => `${s} kn` },
  };
  const parts = {
    rendering: {
      categoryShown: () => true,
      getVisual: (rec) => visuals.get(rec),
      readVesselNow: () => {},
      sizeDetectionBracket: (obj) => {
        obj.bracketHalfWidth = 10;
        obj.bracketHalfHeight = 10;
      },
    },
    cards: {
      vesselOverlayEntryId: (rec) => rec.id,
    },
    evidence: {},
  };
  const queries = createVesselQueries({
    vesselState,
    services,
    parts,
    layer: {},
  }).methods;
  const detectables = queries.getDetectableObjects();
  const tankerObj = detectables.find((o) => o.sourceId === tanker.id);
  const cargoObj = detectables.find((o) => o.sourceId === cargo.id);
  assert.ok(tankerObj && cargoObj);
  assert.equal(tankerObj.type, 'SEA');
  assert.equal(tankerObj.shipType, 'tanker');

  const hormuzPolygon = [
    [
      [54.5, 25.0],
      [57.5, 25.0],
      [57.5, 27.5],
      [54.5, 27.5],
      [54.5, 25.0],
    ],
  ];
  setSpotlight({
    mode: 'spotlight',
    layers: ['ais-live-vessels'],
    spec: {
      vesselCategory: 'tankers',
      region: { polygons: hormuzPolygon },
    },
    label: 'Tankers in Strait of Hormuz',
  });

  assert.equal(
    isSpotlightMatch('ais-live-vessels', tankerObj.sourceId, tankerObj),
    true,
  );
  assert.equal(
    isSpotlightHighlighted('ais-live-vessels', tankerObj.sourceId, tankerObj),
    true,
  );
  assert.equal(
    isSpotlightMatch('ais-live-vessels', cargoObj.sourceId, cargoObj),
    false,
  );
});

test('military getDetectableObjects() preserves callsign, military flag, aircraftClass, and lon/lat', () => {
  const dcPos = fromDegrees(-77.0369, 38.9072, 2_500);
  const icons = createContactIcons();
  icons.put({ id: 'ae1234', pos: dcPos, show: true });
  icons.update(
    'ae1234',
    { pos: dcPos, motion: { kind: 'hold', courseDeg: 45 } },
    { expiresAt: Infinity },
  );

  const flightState = {
    feed: {},
    _icons: icons,
    _models: new Map(),
    _detectionObjects: new Map(),
    _displayDelay: { currentMs: 0, step: () => 0 },
    records: {
      data: new Map([
        [
          'ae1234',
          {
            callsign: 'NIGHT1',
            registration: '16-0001',
            type: 'H60',
            klass: 'helicopter',
            altitudeFt: 8200,
            countryCode: 'US',
          },
        ],
      ]),
    },
  };
  const services = {
    aircraftPresentation: {
      tr3bAircraftClass: (_, kind) => kind,
      tr3bTypeLabel: (_, label) => label,
    },
    labels: { formatFlightLevel: (alt) => String(alt) },
  };
  const parts = {
    icons: {
      _occluder: () => null,
      _displayMs: () => 0,
      _aboveHorizon: () => true,
    },
    rendering: { _modelOwnsVisual: () => false },
    tracking: { _trackedModelRegimeActive: () => false },
    motion: { _trackedVisualCached: () => null },
  };
  const queries = createMilitaryQueries({
    flightState,
    services,
    parts,
    layer: {},
  }).methods;
  const detectables = queries.getDetectableObjects();
  assert.equal(detectables.length, 1);
  const milObj = detectables[0];

  setSpotlight({
    mode: 'spotlight',
    layers: ['military', 'flights'],
    spec: {
      militaryOnly: true,
      aircraftClass: 'helicopter',
      region: { center: { lat: 38.9072, lon: -77.0369 }, radiusKm: 50 },
    },
    label: 'Military helicopters near DC',
  });

  assert.equal(isSpotlightMatch('military', milObj.sourceId, milObj), true);
  assert.equal(
    isSpotlightHighlighted('military', milObj.sourceId, milObj),
    true,
  );
});

test('satellites getDetectableObjects() preserves catalog metadata and lon/lat for spotlight parity', () => {
  const satPos = fromDegrees(-100.0, 40.0, 550_000);
  const layerState = {
    _points: new Map([
      [50001, { pos: satPos }],
      [25544, { pos: satPos }],
    ]),
    _denseIds: [],
    _trackedNorad: null,
    _dockedCompanions: new Set(),
    _detectionObjects: new Map(),
    _catalog: new Map([
      [
        50001,
        {
          name: 'STARLINK-31415',
          group: 'starlink',
          satelliteClass: 'comms',
          constellation: 'Starlink',
          orbitClass: 'LEO',
          countryCode: 'US',
        },
      ],
      [
        25544,
        {
          name: 'ISS (ZARYA)',
          group: 'stations',
          satelliteClass: 'stations',
          constellation: '',
          orbitClass: 'LEO',
          countryCode: 'INTL',
        },
      ],
    ]),
    _params: { classes: { comms: true, stations: true } },
  };
  const parts = {
    rendering: {
      _pointsShown: () => true,
      _pointPosition: (id) => layerState._points.get(id)?.pos ?? null,
    },
    cockpit: { _cockpitHeld: () => false },
    stationModels: new Map(),
  };
  const controls = createSatelliteControls({
    state: layerState,
    services: { layerState: {} },
    parts,
    source: {},
  }).methods;
  const detectables = controls.getDetectableObjects();
  const starlinkObj = detectables.find((o) => o.sourceId === 50001);
  const issObj = detectables.find((o) => o.sourceId === 25544);
  assert.ok(starlinkObj && issObj);
  assert.ok(Math.abs(starlinkObj.lat - 40.0) < 1e-4);
  assert.ok(Math.abs(starlinkObj.lon - -100.0) < 1e-4);

  setSpotlight({
    mode: 'spotlight',
    layers: ['satellites'],
    spec: {
      query: 'Starlink',
      region: { center: { lat: 40.0, lon: -100.0 }, radiusKm: 100 },
    },
    label: 'Starlink satellites',
  });

  assert.equal(
    isSpotlightMatch('satellites', String(starlinkObj.sourceId), starlinkObj),
    true,
  );
  assert.equal(
    isSpotlightHighlighted(
      'satellites',
      String(starlinkObj.sourceId),
      starlinkObj,
    ),
    true,
  );
  assert.equal(
    isSpotlightMatch('satellites', String(issObj.sourceId), issObj),
    false,
  );
});
