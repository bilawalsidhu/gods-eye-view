// src/data/ourAirportsAtc.test.mjs
// Gates on the bundled OurAirports ATC frequency pack and its lookup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { greatCircleKm } from '../geoDistance.js';
import {
  ADVISORY_CLASSES,
  AREA_CLASSES,
  CLASS_LABELS,
  CONTROLLED_CLASSES,
  airportByIdent,
  frequenciesByClass,
  isControlled,
  loadAtcFrequencies,
  nearestAirportsWithFrequencies,
} from './ourAirportsAtc.js';

const PACK = new URL(
  './local_data/ourairports_atc/frequencies.json',
  import.meta.url,
);
const BUDGET_BYTES = 1024 * 1024;

test('pack byte-size budget: frequencies.json <= 1 MB', () => {
  // The whole point of curating this pack rather than bundling the 14 MB of raw
  // OurAirports CSV. A rebuild is expected to move this number (the upstream is
  // a live database) — it is not expected to move it past the budget. If it
  // does, tighten the curation in scripts/build-atc-frequencies.mjs; do not
  // raise the number here without saying why in the pack README.
  const bytes = statSync(PACK).size;
  assert.ok(
    bytes <= BUDGET_BYTES,
    `pack is ${bytes} bytes, over the ${BUDGET_BYTES} byte budget`,
  );
});

test('the pack records its own provenance, including that it has no commit', () => {
  // OurAirports is community-edited and has no version to pin, so the fetch
  // timestamp and the row counts ARE the provenance. A pack that cannot say
  // when it was taken cannot be audited later.
  const pack = JSON.parse(readFileSync(PACK, 'utf8'));
  assert.match(pack.meta.fetched, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  assert.equal(
    pack.meta.commit,
    null,
    'a live database must not claim a pinned commit',
  );
  assert.match(pack.meta.license, /[Pp]ublic domain/);
  assert.ok(
    pack.meta.coverage.sourceFrequencyRows > pack.meta.coverage.frequencies,
  );
});

test('every frequency is inside the VHF air band and carries a known class', async () => {
  // Rows outside 108–137 MHz in the source are HF, UHF military, prose ranges
  // and blanks; shipping one would render as a plausible-looking number a
  // listener could never tune.
  const { airports } = await loadAtcFrequencies();
  assert.ok(airports.length > 5_000, 'pack looks truncated');
  const known = new Set([
    ...CONTROLLED_CLASSES,
    ...ADVISORY_CLASSES,
    ...AREA_CLASSES,
  ]);
  for (const airport of airports) {
    assert.ok(
      airport.frequencies.length > 0,
      `${airport.ident} has no frequencies`,
    );
    assert.ok(Number.isFinite(airport.lat) && Number.isFinite(airport.lon));
    for (const { type, mhz, label } of airport.frequencies) {
      assert.ok(known.has(type), `${airport.ident}: unknown class ${type}`);
      assert.equal(label, CLASS_LABELS[type]);
      assert.ok(
        mhz >= 108 && mhz <= 137,
        `${airport.ident}: ${mhz} MHz is out of band`,
      );
    }
  }
});

test('most of the pack has no controller, and the loader says so', async () => {
  // The rule the UI has to respect: "uncontrolled field — CTAF" is the MAJORITY
  // answer, not an edge case. A build that silently drops the advisory classes
  // would leave the feature able only to describe airports that have a tower.
  const { airports, meta } = await loadAtcFrequencies();
  const advisoryOnly = airports.filter(
    (a) =>
      !a.frequencies.some((f) =>
        ['TWR', 'GND', 'APP', 'ATIS'].includes(f.type),
      ),
  );
  assert.ok(
    advisoryOnly.length > airports.length / 2,
    'the pack should still be majority no-tower; if not, check the curation',
  );
  assert.equal(
    meta.coverage.advisoryOnly + meta.coverage.centerOnlyNoTower,
    advisoryOnly.length,
  );
  // ...and at least one of them must actually answer false, or isControlled()
  // is not doing the work the UI depends on.
  const uncontrolled = advisoryOnly.find(
    (a) => !a.frequencies.some((f) => f.type === 'CNTR'),
  );
  assert.equal(isControlled(uncontrolled), false);
});

test('an area-centre frequency alone does not make an airport controlled', async () => {
  // CNTR is published against an airport but answers for a whole region: an
  // aircraft over a CNTR-listed grass strip has no tower to talk to. Every
  // airport whose only non-advisory class is CNTR must read as uncontrolled,
  // and the classes must partition cleanly (no class counted twice).
  const { airports } = await loadAtcFrequencies();
  const centerOnly = airports.filter((a) =>
    a.frequencies.every((f) => f.type === 'CNTR'),
  );
  assert.ok(
    centerOnly.length > 0,
    'the pack should still carry CNTR-only rows',
  );
  assert.ok(centerOnly.every((a) => !isControlled(a)));
  assert.equal(
    isControlled({ frequencies: [{ type: 'CNTR', mhz: 125.1 }] }),
    false,
  );
  assert.equal(
    isControlled({
      frequencies: [
        { type: 'CNTR', mhz: 125.1 },
        { type: 'TWR', mhz: 118.3 },
      ],
    }),
    true,
  );
  const sets = [CONTROLLED_CLASSES, ADVISORY_CLASSES, AREA_CLASSES].flat();
  assert.equal(new Set(sets).size, sets.length);
});

test('field elevation is carried, and absent means absent rather than sea level', async () => {
  // A phase classifier reads height above the FIELD. If a missing elevation
  // decoded as 0 instead of null, every airport without one would look like it
  // sat at sea level and an aircraft on the ramp at a 2,000 m plateau field
  // would classify as cruise.
  const { airports, meta } = await loadAtcFrequencies();
  const austin = await airportByIdent('KAUS');
  assert.ok(
    Math.abs(austin.elevationM - 165.2) < 0.2,
    'KAUS is 542 ft / 165 m',
  );
  const missing = airports.filter((a) => a.elevationM === null);
  assert.equal(missing.length, meta.coverage.withoutElevation);
  assert.ok(missing.length > 0, 'the null case must be exercised by real data');
  for (const airport of airports) {
    assert.ok(
      airport.elevationM === null || Number.isFinite(airport.elevationM),
      `${airport.ident}: elevation must be a number or null, never undefined`,
    );
  }
});

test('the loader decodes by the published column map, not by fixed indices', async () => {
  // The pack rows are bare arrays. If the loader spelled the indices by hand,
  // appending a column upstream would silently shift every field one across
  // and the failure would surface as wrong data, not as an error.
  const pack = JSON.parse(readFileSync(PACK, 'utf8'));
  assert.deepEqual(Object.keys(pack.columns).sort(), [
    'ELEVATION_M',
    'FREQUENCIES',
    'IDENT',
    'LAT',
    'LON',
    'NAME',
  ]);
  const [row] = pack.airports;
  const decoded = await airportByIdent(row[pack.columns.IDENT]);
  assert.equal(decoded.name, row[pack.columns.NAME]);
  assert.equal(decoded.lat, row[pack.columns.LAT]);
  assert.equal(decoded.lon, row[pack.columns.LON]);
  assert.equal(decoded.elevationM, row[pack.columns.ELEVATION_M]);
  assert.equal(
    decoded.frequencies.length,
    row[pack.columns.FREQUENCIES].length,
  );
});

test('a tower airport groups by class and reads as controlled', async () => {
  const austin = await airportByIdent('kaus');
  assert.ok(austin, 'KAUS must be in the pack');
  assert.equal(isControlled(austin), true);
  const byClass = frequenciesByClass(austin);
  assert.ok(byClass.TWR?.length, 'KAUS must publish a tower frequency');
  // Absent means absent — a class the airport does not publish must not appear
  // as an empty array a caller could render as a blank row.
  for (const [type, entries] of Object.entries(byClass)) {
    assert.ok(entries.length > 0, `${type} present but empty`);
  }
});

test('nearest lookup is ordered, bounded by maxKm, and can demand a controller', async () => {
  const AUSTIN = [30.1975, -97.662];
  // Limit high enough that the radius, not the limit, is what cuts the list —
  // otherwise "maxKm is honoured" is proved by the sort and not by the filter.
  const near = await nearestAirportsWithFrequencies(...AUSTIN, {
    limit: 50,
    maxKm: 60,
  });
  assert.ok(near.length > 0);
  assert.equal(
    near[0].ident,
    'KAUS',
    'the field you are standing on comes first',
  );
  assert.equal(near[0].distanceKm < 1, true);
  for (let i = 1; i < near.length; i += 1) {
    assert.ok(
      near[i].distanceKm >= near[i - 1].distanceKm,
      'results must be nearest-first',
    );
    assert.ok(near[i].distanceKm <= 60, 'maxKm must be honoured');
  }
  // The lat/lon pre-filter is a RECTANGLE, so its corners reach ~1.4 × maxKm.
  // XS12 (63.4 km) and KBAZ (65.9 km) sit inside that box and outside the
  // circle: if the great-circle check after it is dropped they come back, and
  // "airports within 60 km" quietly becomes "airports within 60-85 km,
  // depending on bearing".
  const idents = new Set(near.map((a) => a.ident));
  for (const outside of ['XS12', 'KBAZ']) {
    assert.equal(
      idents.has(outside),
      false,
      `${outside} is in the box but out of range`,
    );
  }
  const controlled = await nearestAirportsWithFrequencies(...AUSTIN, {
    limit: 10,
    maxKm: 120,
    controlledOnly: true,
  });
  assert.ok(controlled.every(isControlled), 'controlledOnly must filter');
  assert.ok(controlled.length < near.length + 10);
});

test('the longitude window wraps the antimeridian instead of rejecting across it', async () => {
  // Anadyr (UHMA, 177.741°E) and Provideniya (UHMD, 173.243°W) are the closest
  // cross-antimeridian pair in the pack — 432 km apart, 9.0° apart the short
  // way round and 351.0° apart the long way. At this latitude a 500 km search
  // opens a ±10.6° longitude window, so the short way is inside it and the long
  // way is not: a plain `Math.abs(a.lon - lon)` rejects Provideniya outright
  // and reports no airport across the strait.
  const hits = await nearestAirportsWithFrequencies(64.7349, 177.741, {
    maxKm: 500,
    limit: 20,
  });
  const provideniya = hits.find((a) => a.ident === 'UHMD');
  assert.ok(
    provideniya,
    'an airport west of the antimeridian must be reachable from east of it',
  );
  assert.ok(
    Math.round(provideniya.distanceKm) === 432,
    'and at its real distance',
  );
});

test('the longitude window is wide enough near the poles', async () => {
  // ENSB (Svalbard, 78.2461°N 15.4656°E) is 496.745 km from 78°N 37.2656°E, so
  // a 500 km search must find it. The two points are 21.8° of longitude apart;
  // a window of maxKm / (111 * cos(lat)) is only 21.665° there and rejected it
  // before the distance was measured. A circle of radius r around latitude φ
  // reaches asin(sin(r / R) / cos φ) of longitude, which grows faster than
  // 1 / cos φ as the circle approaches a pole.
  const hits = await nearestAirportsWithFrequencies(78, 37.2656, {
    maxKm: 500,
    limit: 50,
  });
  const ensb = hits.find((a) => a.ident === 'ENSB');
  assert.ok(ensb, 'an airport inside the radius must not be filtered out');
  assert.equal(Math.round(ensb.distanceKm * 1000) / 1000, 496.745);
});

test('the bounding prefilter never drops an airport the distance would keep', async () => {
  // The prefilter is an optimisation; its answer must equal a plain scan with
  // only the great-circle check. Sweep latitudes into the polar caps, a few
  // radii and longitudes on both sides of the antimeridian, and compare.
  const { airports } = await loadAtcFrequencies();
  const brute = (lat, lon, maxKm) =>
    airports
      .filter((a) => greatCircleKm({ lat, lon }, a) <= maxKm)
      .map((a) => a.ident)
      .sort();
  let compared = 0;
  for (const lat of [0, 45, 62, 70, 76, 78, 80, 84, 88, 90, -62, -78, -90]) {
    for (const lon of [-179.5, -90, 0, 15.4656, 37.2656, 90, 179.5]) {
      for (const maxKm of [50, 250, 500, 1500]) {
        const found = (
          await nearestAirportsWithFrequencies(lat, lon, {
            maxKm,
            limit: Number.MAX_SAFE_INTEGER,
          })
        )
          .map((a) => a.ident)
          .sort();
        assert.deepEqual(
          found,
          brute(lat, lon, maxKm),
          `${lat}, ${lon} within ${maxKm} km`,
        );
        compared += 1;
      }
    }
  }
  assert.equal(compared, 13 * 7 * 4);
});

test('a nonsense position returns nothing rather than throwing', async () => {
  for (const [lat, lon] of [
    [Number.NaN, 0],
    [0, undefined],
    ['30', '-97'],
  ]) {
    assert.deepEqual(await nearestAirportsWithFrequencies(lat, lon), []);
  }
  assert.equal(await airportByIdent('  '), null);
  assert.equal(await airportByIdent('ZZZZ9'), null);
});
