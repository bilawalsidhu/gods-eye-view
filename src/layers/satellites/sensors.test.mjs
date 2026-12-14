import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  indexImagingSensors,
  matchImagingSensor,
  standardSwathKm,
  zoomableSwathKm,
} from './sensors.js';
import { loadImagingSensors } from '../../data/imagingSensors.js';
import {
  groundRangeAtIncidenceKm,
  passCoverage,
  sensorField,
} from '../../data/satellitePasses.js';

const PACK_URL = new URL(
  '../../data/local_data/imaging_sensors/imaging_sensors.json',
  import.meta.url,
);

const PACK = {
  entries: [
    {
      id: 'worldview-3',
      label: 'WorldView-3',
      match: { norad: [40115], nameRegex: '^WORLDVIEW-3' },
      narrowestSwathKm: 13.1,
      swathConfirmed: true,
    },
    {
      id: 'iceye',
      label: 'ICEYE',
      match: { nameRegex: '^ICEYE-X\\d+' },
      narrowestSwathKm: 5,
      swathConfirmed: true,
    },
    {
      id: 'broken',
      label: 'Broken pattern',
      match: { norad: [1], nameRegex: '([' },
      narrowestSwathKm: 9,
      swathConfirmed: true,
    },
    {
      id: 'blacksky',
      label: 'BlackSky',
      match: { nameRegex: '^GLOBAL-\\d+$' },
      narrowestSwathKm: null,
      swathConfirmed: false,
    },
  ],
};

test('a satellite matches its sensor by NORAD number, then by name', () => {
  const index = indexImagingSensors(PACK);
  assert.equal(
    matchImagingSensor(index, { noradId: 40115 })?.id,
    'worldview-3',
  );
  // An id match wins over a name that says otherwise.
  assert.equal(
    matchImagingSensor(index, { noradId: 40115, name: 'ICEYE-X9' })?.id,
    'worldview-3',
  );
  assert.equal(
    matchImagingSensor(index, { noradId: 99999, name: ' iceye-x14 ' })?.id,
    'iceye',
  );
  assert.equal(matchImagingSensor(index, { noradId: 1 })?.id, 'broken');
  assert.equal(matchImagingSensor(index, { name: 'STARLINK-1007' }), null);
  assert.equal(matchImagingSensor(null, { noradId: 40115 }), null);
});

test('only a confirmed swath opens zoom steps past 8x', () => {
  const index = indexImagingSensors(PACK);
  assert.equal(
    zoomableSwathKm(matchImagingSensor(index, { noradId: 40115 })),
    13.1,
  );
  assert.equal(
    zoomableSwathKm(matchImagingSensor(index, { name: 'GLOBAL-21' })),
    null,
  );
  assert.equal(zoomableSwathKm(null), null);
  assert.equal(
    zoomableSwathKm({ swathConfirmed: true, narrowestSwathKm: 0 }),
    null,
    'no swath to zoom to',
  );
});

/** The fields that say how a sensor images (the pack's README). */
const NEW_FIELDS = [
  'imagingMode',
  'maxOffNadirDeg',
  'lookSide',
  'usualLookSide',
  'incidenceDeg',
  'standardMode',
  'usualOffNadirDeg',
  'usualIncidenceDeg',
  'tasked',
  'needsDaylight',
  'constellation',
];

const IMAGING_FIELDS = {
  imagingMode: 'side_looking_sar',
  maxOffNadirDeg: 40.6,
  lookSide: 'both',
  usualLookSide: 'right',
  incidenceDeg: [20, 46],
  standardMode: 1,
  usualOffNadirDeg: 35.2,
  usualIncidenceDeg: [25, 40],
  tasked: false,
  needsDaylight: false,
  constellation: 'RADARSAT',
};

const twoModes = (fields) => ({
  entries: [
    {
      id: 'radar',
      match: { norad: [7] },
      modes: [
        { name: 'A', swathKm: 80, gsdM: 5 },
        { name: 'B', swathKm: 250, gsdM: 5 },
      ],
      narrowestSwathKm: 80,
      ...fields,
    },
  ],
});

const onlySensor = (pack) => indexImagingSensors(pack).byNorad.get(7);

test('indexImagingSensors keeps the imaging fields', () => {
  const sensor = onlySensor(twoModes(IMAGING_FIELDS));
  for (const [field, value] of Object.entries(IMAGING_FIELDS))
    assert.deepEqual(sensor[field], value, field);
  assert.ok(Object.isFrozen(sensor.incidenceDeg));
  // A mode may carry its own incidence range, checked the same way.
  const modal = onlySensor({
    entries: [
      {
        id: 'radar',
        match: { norad: [7] },
        modes: [
          { name: 'A', swathKm: 80, incidenceDeg: [20, 45] },
          { name: 'B', swathKm: 250, incidenceDeg: [45, 20] },
        ],
      },
    ],
  });
  assert.deepEqual(modal.modes[0].incidenceDeg, [20, 45]);
  assert.equal(modal.modes[1].incidenceDeg, null);
  // Absent fields read as null, not undefined.
  const bare = onlySensor(twoModes({}));
  for (const field of Object.keys(IMAGING_FIELDS))
    assert.equal(bare[field], null, field);
});

test('invalid imaging fields become null', () => {
  const sensor = onlySensor(
    twoModes({
      imagingMode: 'warp',
      maxOffNadirDeg: Number.NaN,
      lookSide: 'up',
      usualLookSide: 'both',
      incidenceDeg: [45, 20],
      standardMode: 9,
      usualOffNadirDeg: 95,
      usualIncidenceDeg: [40, 25],
      tasked: 'yes',
      needsDaylight: 1,
      constellation: '  ',
    }),
  );
  for (const field of Object.keys(IMAGING_FIELDS))
    assert.equal(sensor[field], null, field);
  for (const incidenceDeg of [[20], [20, 'x'], [20, 20], 'wide'])
    assert.equal(
      onlySensor(twoModes({ incidenceDeg })).incidenceDeg,
      null,
      JSON.stringify(incidenceDeg),
    );
  for (const standardMode of [-1, 1.5, 2])
    assert.equal(
      onlySensor(twoModes({ standardMode })).standardMode,
      null,
      String(standardMode),
    );
  assert.equal(
    onlySensor(twoModes({ maxOffNadirDeg: -5 })).maxOffNadirDeg,
    null,
    'a negative limit',
  );
});

test('standardSwathKm prefers the standard mode', () => {
  const sensor = {
    modes: [{ swathKm: 80 }, { swathKm: 250 }],
    standardMode: 1,
    narrowestSwathKm: 80,
  };
  assert.equal(standardSwathKm(sensor), 250);
  assert.equal(standardSwathKm({ ...sensor, standardMode: null }), 80);
  assert.equal(
    standardSwathKm({ ...sensor, modes: [{ swathKm: 80 }, { swathKm: null }] }),
    80,
    'a standard mode without a width falls back',
  );
  assert.equal(standardSwathKm(null), null);
  assert.equal(standardSwathKm({ modes: [], narrowestSwathKm: null }), null);
});

test('the bundled pack is well formed and cites its sources', () => {
  const pack = JSON.parse(readFileSync(PACK_URL, 'utf8'));
  assert.ok(pack.entries.length >= 40);
  assert.ok(
    readFileSync(PACK_URL).length < 60_000,
    'small enough for the layer',
  );
  const ids = new Set();
  for (const entry of pack.entries) {
    assert.ok(entry.id && !ids.has(entry.id), `unique id ${entry.id}`);
    ids.add(entry.id);
    assert.ok(entry.match.norad || entry.match.nameRegex, entry.id);
    if (entry.match.nameRegex) new RegExp(entry.match.nameRegex);
    assert.ok(entry.sources.length > 0, `${entry.id} cites a source`);
    if (entry.swathConfirmed) {
      assert.ok(entry.narrowestSwathKm > 0, entry.id);
      // The narrowest *standard* swath: sampling modes (Himawari's landmark
      // area) and older generations (Dove Classic) may be narrower.
      const swaths = entry.modes
        .map((mode) => mode.swathKm)
        .filter(Number.isFinite);
      assert.ok(
        swaths.includes(entry.narrowestSwathKm),
        `${entry.id}: the narrowest swath is one of its modes`,
      );
    }
  }
});

test('the pack cites no reseller, links its datasheets and names its own fields', () => {
  const pack = JSON.parse(readFileSync(PACK_URL, 'utf8'));
  // Resellers, Gunter's Space Page, and the Copernicus portal whose terms
  // forbid reuse.
  const excluded =
    /euspaceimaging\.com|apollomapping\.com|landinfo\.com|satimagingcorp\.com|space\.skyrocket\.de|dataspace\.copernicus\.eu/;
  const fields = new Set([
    'altitudeKm',
    'narrowestSwathKm',
    'swathKm',
    'gsdM',
    ...NEW_FIELDS,
  ]);
  for (const entry of pack.entries) {
    for (const source of entry.sources)
      assert.doesNotMatch(source, excluded, `${entry.id}: ${source}`);
    // A bare file-host datasheet is cited beside the operator page that
    // links it.
    if (entry.sources.some((source) => /cdn\.sanity\.io/.test(source)))
      assert.ok(
        entry.sources.some((source) => /^https:\/\/vantor\.com\//.test(source)),
        `${entry.id}: the Vantor page for its datasheet`,
      );
    // An unverified value is named by the pack's own field.
    for (const note of entry.unverified) {
      const [field] = /^[A-Za-z_]+/.exec(note) ?? [''];
      if (/^[a-z]+(_[a-z]+)+$|^[a-z]+[A-Z]\w*$/.test(field))
        assert.ok(fields.has(field), `${entry.id}: unknown field ${field}`);
    }
  }
});

test('every bundled entry says how it images', async () => {
  const index = await loadImagingSensors();
  const sensors = new Set([
    ...index.byNorad.values(),
    ...index.patterns.map(({ sensor }) => sensor),
  ]);
  const raw = new Map(
    JSON.parse(readFileSync(PACK_URL, 'utf8')).entries.map((entry) => [
      entry.id,
      entry,
    ]),
  );
  assert.equal(sensors.size, raw.size, 'every entry is matched by something');
  const R = 6371.0088;
  const unpublished = (sensor, field) =>
    sensor.unverified.some((note) =>
      note.startsWith(`${field} (not published`),
    );
  for (const sensor of sensors) {
    const { id } = sensor;
    const entry = raw.get(id);
    // A value written in the pack survives indexing: none is invalid.
    for (const field of NEW_FIELDS)
      if (field in entry)
        assert.notEqual(sensor[field], null, `${id}: invalid ${field}`);
    for (const [i, mode] of sensor.modes.entries())
      if ('incidenceDeg' in mode)
        assert.notEqual(mode.incidenceDeg, null, `${id}: mode ${i} incidence`);
    assert.notEqual(sensor.imagingMode, null, `${id}: imagingMode`);
    assert.equal(typeof sensor.tasked, 'boolean', `${id}: tasked`);
    const sar = sensor.imagingMode === 'side_looking_sar';
    if (sar) {
      assert.notEqual(sensor.lookSide, null, `${id}: lookSide`);
      assert.notEqual(sensor.incidenceDeg, null, `${id}: incidenceDeg`);
      // A radar that looks both ways draws its Swath on its usual side;
      // where none is published it draws only its Reach, and says so.
      if (sensor.lookSide === 'both' && sensor.usualLookSide === null)
        assert.ok(unpublished(sensor, 'usualLookSide'), `${id}: usualLookSide`);
      assert.equal(sensor.needsDaylight, false, `${id}: radar needs no Sun`);
      // Derived from the far incidence at the entry's altitude, and said so.
      const h = sensor.altitudeKm;
      const far = (sensor.incidenceDeg[1] * Math.PI) / 180;
      const derived =
        (Math.asin((R / (R + h)) * Math.sin(far)) * 180) / Math.PI;
      assert.ok(
        Math.abs(sensor.maxOffNadirDeg - derived) <= 0.05,
        `${id}: maxOffNadirDeg ${sensor.maxOffNadirDeg} vs ${derived}`,
      );
      assert.ok(
        sensor.unverified.includes('maxOffNadirDeg derived from incidenceDeg'),
        `${id}: the derived limit is named`,
      );
      const standard = sensor.modes[sensor.standardMode ?? -1];
      if (standard?.incidenceDeg) {
        const [near, far] = standard.incidenceDeg;
        assert.ok(
          near >= sensor.incidenceDeg[0] && far <= sensor.incidenceDeg[1],
          `${id}: the standard mode lies within the radar's range`,
        );
      }
    } else {
      assert.equal(sensor.lookSide, null, `${id}: only a radar looks aside`);
      assert.equal(sensor.incidenceDeg, null, `${id}: only a radar`);
      assert.equal(
        typeof sensor.needsDaylight,
        'boolean',
        `${id}: needsDaylight`,
      );
    }
    if (sensor.imagingMode === 'tasked_agile' && sensor.maxOffNadirDeg === null)
      assert.ok(unpublished(sensor, 'maxOffNadirDeg'), `${id}: maxOffNadirDeg`);
    if (sensor.imagingMode === 'geostationary')
      assert.equal(sensor.maxOffNadirDeg, null, `${id}: no reach from GEO`);
    // Every value is cited, or named as unverified by its field.
    assert.ok(sensor.sources.length > 0, `${id}: sources`);
    for (const note of sensor.unverified) {
      const [field] = /^[A-Za-z]+/.exec(note) ?? [''];
      if (NEW_FIELDS.includes(field) && !(field in entry))
        assert.ok(unpublished(sensor, field), `${id}: ${note}`);
    }
  }
});

test('Resurs-P No. 4 images a 38 km swath, agile to 45 degrees off nadir', async () => {
  const sensor = matchImagingSensor(await loadImagingSensors(), {
    noradId: 59371,
    name: 'RESURS-P 4',
  });
  assert.equal(sensor?.id, 'resurs-p4');
  assert.equal(sensor.sensor, 'Geoton-L1');
  assert.equal(standardSwathKm(sensor), 38);
  assert.equal(zoomableSwathKm(sensor), 38);
  assert.equal(sensor.imagingMode, 'tasked_agile');
  assert.equal(sensor.maxOffNadirDeg, 45);
  assert.equal(sensor.tasked, true);
  assert.equal(sensor.needsDaylight, true);
  // Neither its older siblings nor Resurs-P 5 take its entry by name.
  for (const name of ['RESURS-P 5', 'RESURS-P 41', 'RESURS-P4'])
    assert.notEqual(
      matchImagingSensor(await loadImagingSensors(), { noradId: 1, name })?.id,
      'resurs-p4',
      name,
    );
});

test('COSMO-SkyMed keeps to 20–50° incidence, where Stripmap has its full swath; past 50° a pass is at the edge', async () => {
  const index = await loadImagingSensors();
  for (const [satellite, id, far] of [
    [{ noradId: 44873, name: 'CSG-1' }, 'csg', 60],
    [{ noradId: 31598, name: 'COSMO-SKYMED 1' }, 'cosmo-skymed', 59],
  ]) {
    const sensor = matchImagingSensor(index, satellite);
    assert.equal(sensor?.id, id);
    assert.deepEqual(sensor.incidenceDeg, [20, far]);
    assert.deepEqual(sensor.usualIncidenceDeg, [20, 50]);
    const field = sensorField(sensor, sensor.altitudeKm);
    const at = (incidence) => {
      const km = groundRangeAtIncidenceKm(sensor.altitudeKm, incidence);
      return passCoverage({ field, sensor, acrossKm: [km, km], sunDeg: null })
        ?.coverage;
    };
    assert.equal(at(45), 'reach', id);
    assert.equal(at(55), 'edge', id);
  }
  // Only the second generation's document gives the range.
  const first = matchImagingSensor(index, { noradId: 31598, name: '' });
  assert.ok(
    first.unverified.some((note) => note.startsWith('usualIncidenceDeg')),
  );
});

test('the pack loads once and matches real catalog names', async () => {
  const index = await loadImagingSensors();
  assert.equal(index, await loadImagingSensors(), 'loaded once');
  const cases = [
    [{ noradId: 49260, name: 'LANDSAT 9' }, 'landsat-8-9'],
    [{ noradId: 40115, name: 'WORLDVIEW-3 (WV-3)' }, 'worldview-3'],
    [{ noradId: 1, name: 'FLOCK 4Q-12' }, 'planetscope'],
    [{ noradId: 1, name: 'ICEYE-X40' }, 'iceye'],
    [{ noradId: 1, name: 'SKYSAT-C19' }, 'skysat'],
    [{ noradId: 59371, name: 'RESURS-P 4' }, 'resurs-p4'],
    [{ noradId: 1, name: 'RESURS-P 4' }, 'resurs-p4'],
  ];
  for (const [satellite, id] of cases)
    assert.equal(matchImagingSensor(index, satellite)?.id, id, satellite.name);
});

test('the bundled pack names each operator one way, so Group by Operator keeps it in one group', () => {
  const pack = JSON.parse(readFileSync(PACK_URL, 'utf8'));
  const operators = new Set(
    pack.entries.map((entry) => entry.operator).filter(Boolean),
  );
  // "CGSTL" beside "Chang Guang Satellite Technology (CGSTL)": one operator, two groups.
  const doubled = [...operators].filter((name) =>
    [...operators].some(
      (other) => other !== name && other.includes(`(${name})`),
    ),
  );
  assert.deepEqual(doubled, []);
});
