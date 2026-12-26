import assert from 'node:assert/strict';
import test from 'node:test';
import { gstime, twoline2satrec } from 'satellite.js';
import { composeCatalog, coreTools } from '../index.js';
import {
  findNextSatellitePass,
  lookAnglesAt,
} from '../../data/satellitePass.js';
import {
  noradIdFromSatnum,
  parseTleText,
  tleCatalogNumber,
} from '../../sources/tle.js';

// Element sets published for 1 January 2024.
const TLE = `ISS (ZARYA)
1 25544U 98067A   24001.50000000  .00016717  00000-0  30270-3 0  9994
2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.50377579432414
CSS (TIANHE)
1 48274U 21035A   24001.50000000  .00020137  00000-0  24481-3 0  9993
2 48274  41.4697 175.8913 0005643 312.8370 141.6893 15.61287398150000
`;
const CLOCK = { now: () => Date.UTC(2024, 0, 1, 12) };
const satellites = (text = TLE, ok = true) => ({
  calls: [],
  async readGroup(group) {
    this.calls.push(group);
    return { ok, status: ok ? 200 : 503, text };
  },
});

test('TLE text parses into named entries with catalog numbers', () => {
  const entries = parseTleText(`${TLE}\nBROKEN\nnot a line\nnor this\n`);
  assert.deepEqual(
    entries.map((entry) => entry.name),
    ['ISS (ZARYA)', 'CSS (TIANHE)'],
  );
  assert.equal(tleCatalogNumber(entries[0].line1), 25544);
  assert.equal(tleCatalogNumber('1 xx'), null);
});

for (const missingLine of [1, 2]) {
  test(`TLE parsing resumes after a set missing line ${missingLine}`, () => {
    const sets = Array.from({ length: 8 }, (_, i) => {
      const lines = TLE.trim().split('\n').slice(0, 3);
      lines[0] = `SAT ${i}`;
      return lines;
    });
    sets[1].splice(missingLine, 1);
    const entries = parseTleText(sets.flat().join('\r\n'));
    assert.deepEqual(
      entries.map((entry) => entry.name),
      ['SAT 0', 'SAT 2', 'SAT 3', 'SAT 4', 'SAT 5', 'SAT 6', 'SAT 7'],
    );
    assert.ok(
      entries.every(
        (entry) => entry.line1.startsWith('1 ') && entry.line2.startsWith('2 '),
      ),
    );
  });
}

test('TLE parsing rejects pairs with mismatched catalog numbers and resumes', () => {
  const text = `SAT A
1 25544U 98067A   24001.50000000  .00016717  00000-0  30270-3 0  9994
2 48274  41.4697 175.8913 0005643 312.8370 141.6893 15.61287398150000
SAT B
1 48274U 21035A   24001.50000000  .00020137  00000-0  24481-3 0  9993
2 48274  41.4697 175.8913 0005643 312.8370 141.6893 15.61287398150000
`;
  const entries = parseTleText(text);
  assert.deepEqual(
    entries.map((entry) => entry.name),
    ['SAT B'],
  );
  assert.equal(tleCatalogNumber(entries[0].line1), 48274);
  assert.equal(tleCatalogNumber(entries[0].line2), 48274);
});

test('TLE parsing accepts matching Alpha-5 pairs and rejects mismatched Alpha-5 pairs', () => {
  const text = `SAT MISMATCH
1 A0000U 98067A   24001.50000000  .00016717  00000-0  30270-3 0  9994
2 A0001  41.4697 175.8913 0005643 312.8370 141.6893 15.61287398150000
SAT ALPHA5
1 A0000U 98067A   24001.50000000  .00016717  00000-0  30270-3 0  9994
2 A0000  41.4697 175.8913 0005643 312.8370 141.6893 15.61287398150000
`;
  const entries = parseTleText(text);
  assert.deepEqual(
    entries.map((entry) => entry.name),
    ['SAT ALPHA5'],
  );
  assert.equal(tleCatalogNumber(entries[0].line1), 100000);
  assert.equal(tleCatalogNumber(entries[0].line2), 100000);
});

test('TLE parsing rejects a pair whose catalog fields are malformed and resumes', () => {
  // Read as digits up to the first non-digit, both fields would be 2554.
  const text = `SAT MALFORMED
1 2554AU 98067A   24001.50000000  .00016717  00000-0  30270-3 0  9994
2 2554B  51.6416 247.4627 0006703 130.5360 325.0288 15.50377579432414
SAT HALF MALFORMED
1 2554AU 98067A   24001.50000000  .00016717  00000-0  30270-3 0  9994
2 02554  51.6416 247.4627 0006703 130.5360 325.0288 15.50377579432414
${TLE}`;
  assert.deepEqual(
    parseTleText(text).map((entry) => entry.name),
    ['ISS (ZARYA)', 'CSS (TIANHE)'],
  );
});

test('Alpha-5 catalog numbers decode, skipping I and O', () => {
  for (const [field, id] of [
    ['A0000', 100000],
    ['A0404', 100404],
    ['H9999', 179999],
    ['J0000', 180000],
    ['N9999', 229999],
    ['P0000', 230000],
    ['T0449', 270449],
    ['Z9999', 339999],
  ]) {
    assert.equal(noradIdFromSatnum(field), id, field);
    assert.equal(tleCatalogNumber(`1 ${field}U`), id, field);
  }
});

test('a digit catalog field reads as it did before', () => {
  assert.equal(noradIdFromSatnum('25544'), 25544);
  assert.equal(noradIdFromSatnum('00404'), 404);
  assert.equal(noradIdFromSatnum('  404'), 404);
  assert.equal(tleCatalogNumber('1 25544U'), 25544);
  assert.equal(tleCatalogNumber('1   404U'), 404);
  // An OMM satrec carries the number unpadded, past five digits.
  assert.equal(noradIdFromSatnum('100000'), 100000);
});

test('a malformed catalog field is no number', () => {
  for (const field of [
    'I0000',
    'O0000',
    'a0404',
    'A00',
    '2554A',
    '255 4',
    '-1234',
    '0x1F0',
    '1.5',
    '1e3',
    '',
    '     ',
  ]) {
    assert.ok(Number.isNaN(noradIdFromSatnum(field)), JSON.stringify(field));
    assert.equal(
      tleCatalogNumber(`1 ${field.padEnd(5)}U`),
      null,
      JSON.stringify(field),
    );
  }
  assert.ok(Number.isNaN(noradIdFromSatnum(undefined)));
});

test('a satellite numbered above 99999 keeps its number and is found by it', async () => {
  // The ISS set with its catalog field in Alpha-5: A0000 is 100000.
  const text = TLE.replaceAll('25544', 'A0000');
  const [iss] = parseTleText(text);
  const { satnum } = twoline2satrec(iss.line1, iss.line2);
  assert.ok(Number.isNaN(Number(satnum))); // what the catalog builders used
  assert.equal(noradIdFromSatnum(satnum), 100000);
  const catalog = composeCatalog({
    tools: coreTools,
    services: { satellites: satellites(text), clock: CLOCK },
  });
  const result = await catalog.call('next_satellite_pass', {
    location: { lat: 40.7, lon: -74 },
    satellite: '100000',
  });
  assert.equal(result.data.satellite, 'ISS (ZARYA)');
  assert.equal(result.data.norad, 100000);
});

test('the next pass defaults to the ISS and reports times, peak and direction', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: { satellites: satellites(), clock: CLOCK },
  });
  const result = await catalog.call('next_satellite_pass', {
    location: { lat: 40.7, lon: -74 },
  });
  const { pass } = result.data;
  assert.equal(result.data.satellite, 'ISS (ZARYA)');
  assert.equal(result.data.norad, 25544);
  assert.ok(Date.parse(pass.rise) >= CLOCK.now());
  assert.ok(Date.parse(pass.rise) < Date.parse(pass.peak));
  assert.ok(Date.parse(pass.peak) < Date.parse(pass.set));
  assert.ok(pass.max_elevation_deg >= 10 && pass.max_elevation_deg <= 90);
  assert.match(pass.rise_direction, /^[NESW]{1,3}$/);
  assert.match(
    result.summary,
    new RegExp(
      `^ISS \\(ZARYA\\) next rises over 40.7000, -74.0000 at ${pass.rise} in the ${pass.rise_direction}, peaking at \\d+°`,
    ),
  );
});

test('satellites are matched by name or catalog number, in any group but Starlink', async () => {
  const source = satellites();
  const catalog = composeCatalog({
    tools: coreTools,
    services: { satellites: source, clock: CLOCK },
  });
  const byName = await catalog.call('next_satellite_pass', {
    location: { lat: 0, lon: 0 },
    satellite: 'tianhe',
  });
  assert.equal(byName.data.norad, 48274);
  assert.ok(source.calls.length > 2);
  assert.ok(!source.calls.includes('starlink'), 'Starlink is not read');
  source.calls.length = 0;
  const byNumber = await catalog.call('next_satellite_pass', {
    location: { lat: 0, lon: 0 },
    satellite: '48274',
    group: 'visual',
  });
  assert.equal(byNumber.data.satellite, 'CSS (TIANHE)');
  assert.deepEqual(source.calls, ['visual']);
  await assert.rejects(
    catalog.call('next_satellite_pass', {
      location: { lat: 0, lon: 0 },
      satellite: 'Hubble',
    }),
    /No satellite matching "Hubble" is in any group/,
  );
  await assert.rejects(
    catalog.call('next_satellite_pass', {
      location: { lat: 0, lon: 0 },
      group: 'dense',
    }),
    /must be one of/,
  );
});

// The ISS's element set under another name and number, moved along its orbit
// by `anomaly` degrees, or turned at `motion` revolutions a day.
function elementSet(name, norad, { anomaly, motion } = {}) {
  const [, line1, line2] = TLE.split('\n');
  const id = String(norad).padStart(5, '0');
  let second = `2 ${id}${line2.slice(7)}`;
  if (anomaly !== undefined)
    second = `${second.slice(0, 43)}${anomaly.toFixed(4).padStart(8)}${second.slice(51)}`;
  if (motion !== undefined)
    second = `${second.slice(0, 52)}${motion.toFixed(8).padStart(11)}${second.slice(63)}`;
  return `${name}\n1 ${id}${line1.slice(7)}\n${second}\n`;
}
const GROUPED = {
  stations: TLE,
  resource:
    elementSet('SENTINEL-2A', 40697, { anomaly: 10 }) +
    elementSet('SENTINEL-2B', 42063, { anomaly: 200 }) +
    elementSet('LANDSAT 9', 49260, { anomaly: 100 }),
  galileo:
    elementSet('GSAT0101 (GALILEO-PFM)', 37846, { anomaly: 50 }) +
    elementSet('GSAT0102 (GALILEO-FM2)', 37847, { anomaly: 250 }),
  geo: elementSet('INTELSAT 901', 26824, { motion: 1.0027 }),
};
const grouped = (failing = []) => ({
  calls: [],
  async readGroup(group) {
    this.calls.push(group);
    if (failing.includes(group)) return { ok: false, status: 503, text: '' };
    return { ok: true, status: 200, text: GROUPED[group] ?? '[]' };
  },
});
const passOf = (services, args) =>
  composeCatalog({ tools: coreTools, services }).call('next_satellite_pass', {
    location: { lat: 40.7, lon: -74 },
    ...args,
  });
const byRise = (a, b) => Date.parse(a.pass.rise) - Date.parse(b.pass.rise);

test('a name several satellites share, a constellation or a category gives the one that rises first', async () => {
  const services = { satellites: grouped(), clock: CLOCK };
  const each = {};
  for (const norad of [40697, 42063, 49260])
    each[norad] = (await passOf(services, { satellite: String(norad) })).data;
  const sentinel = await passOf(services, { satellite: 'Sentinel-2' });
  const first = [each[40697], each[42063]].sort(byRise)[0];
  assert.equal(sentinel.data.norad, first.norad);
  assert.equal(sentinel.data.searched, 2);
  assert.deepEqual(sentinel.data.pass, first.pass, 'its whole pass');
  assert.match(sentinel.summary, /\(the first of 2 satellites\)/);
  for (const spelling of ['sentinel 2', 'SENTINEL2', 'sentinel-2b'])
    assert.ok(
      [40697, 42063].includes(
        (await passOf(services, { satellite: spelling })).data.norad,
      ),
      spelling,
    );
  assert.equal(
    (await passOf(services, { satellite: 'sentinel-2b' })).data.searched,
    1,
  );
  const galileo = await passOf(services, { satellite: 'Galileo' });
  assert.equal(galileo.data.searched, 2);
  assert.match(galileo.data.satellite, /^GSAT010[12]/);
  const imaging = await passOf(services, { category: 'imaging' });
  assert.equal(imaging.data.searched, 3);
  assert.equal(imaging.data.norad, Object.values(each).sort(byRise)[0].norad);
});

test('several categories are searched together, each as it would be alone', async () => {
  const services = { satellites: grouped(), clock: CLOCK };
  const { satelliteCandidates } = await import('../index.js');
  const both = await satelliteCandidates(
    { categories: ['imaging', 'stations'] },
    services,
  );
  const alone = async (category) =>
    (await satelliteCandidates({ category }, services)).entries.map(
      (entry) => entry.norad,
    );
  assert.deepEqual(
    both.entries.map((entry) => entry.norad).sort(),
    [...(await alone('stations')), ...(await alone('imaging'))].sort(),
  );
  assert.ok(both.entries.some((entry) => entry.norad === 25544));
  assert.equal(both.where, 'the stations and imaging categories');
  const one = await satelliteCandidates({ categories: ['imaging'] }, services);
  assert.equal(one.where, 'the imaging category', 'one is the category alone');
  const pass = await passOf(services, { categories: ['stations', 'imaging'] });
  assert.equal(pass.data.searched, both.entries.length);
  await assert.rejects(
    passOf(services, { categories: ['probes', 'telecom'] }),
    /No satellite in the telecom and probes categories passes over a place/,
  );
  const passes = await passesOf(services, {
    categories: ['imaging', 'stations'],
    show: 'all',
  });
  assert.match(passes.summary, /in the stations and imaging categories/);
});

test('a satellite in a high orbit is never the first of a category to rise', async () => {
  const services = { satellites: grouped(), clock: CLOCK };
  const nav = await passOf(services, { category: 'nav' });
  assert.equal(nav.data.searched, 2, 'the two Galileo MEO satellites');
  await assert.rejects(
    passOf(services, { category: 'telecom' }),
    /No satellite in the telecom category passes over a place/,
  );
  assert.equal(
    (await passOf(services, { satellite: 'Intelsat 901' })).data.norad,
    26824,
    'by name it is still found',
  );
});

test('a name not in the group asked for is looked for in the others; a failed group is skipped', async () => {
  const source = grouped(['weather', 'planet']);
  const services = { satellites: source, clock: CLOCK };
  const found = await passOf(services, {
    satellite: 'Landsat 9',
    group: 'stations',
  });
  assert.equal(found.data.norad, 49260);
  assert.equal(source.calls[0], 'stations');
  assert.ok(source.calls.includes('resource'));
  const down = {
    satellites: grouped(['resource', 'weather', 'planet', 'sar', 'classified']),
    clock: CLOCK,
  };
  await assert.rejects(
    passOf(down, { category: 'imaging' }),
    (error) => error.code === 'unavailable',
  );
});

test('a satellite already overhead is not the first to rise among several', async () => {
  const services = { satellites: grouped(), clock: CLOCK };
  const lone = (await passOf(services, { satellite: '40697' })).data.pass;
  const during = {
    satellites: grouped(),
    clock: { now: () => Date.parse(lone.peak) },
  };
  const alone = await passOf(during, { satellite: '40697' });
  assert.equal(alone.data.pass.rise, lone.peak, 'asked alone: overhead now');
  const among = await passOf(during, { satellite: 'Sentinel-2' });
  assert.ok(Date.parse(among.data.pass.rise) > Date.parse(lone.set));
  // A high pass under way, and none so high in the hour after it.
  const soon = await passOf(
    {
      satellites: grouped(),
      clock: { now: () => Date.parse('2024-01-01T17:50:24Z') },
    },
    { satellite: 'Sentinel-2', hours: 1, min_elevation_deg: 40 },
  );
  assert.equal(soon.data.pass, null, 'none is still to rise');
  assert.equal(soon.data.passes.length, 1);
  assert.match(soon.summary, /is over .+ now; no other pass starts in the/);
});

test('a pass that never comes is a normal answer, and catalog failures are unavailable', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: { satellites: satellites(), clock: CLOCK },
  });
  // The ISS orbit is inclined 51.6°, so it never rises 10° above the pole.
  const none = await catalog.call('next_satellite_pass', {
    location: { lat: 89.9, lon: 0 },
    hours: 6,
  });
  assert.equal(none.data.pass, null);
  assert.equal(
    none.summary,
    'ISS (ZARYA) has no pass over 89.9000, 0.0000 in the next 6 hours.',
  );
  const down = composeCatalog({
    tools: coreTools,
    services: { satellites: satellites('', false), clock: CLOCK },
  });
  await assert.rejects(
    down.call('next_satellite_pass', { location: { lat: 0, lon: 0 } }),
    (error) =>
      error.code === 'unavailable' && /could not be read/.test(error.message),
  );
});

test('an answer that is no satellite list is unavailable, and an empty list is still empty', async () => {
  const ask = (readGroup, tool = 'next_satellite_pass') =>
    composeCatalog({
      tools: coreTools,
      services: { satellites: { readGroup }, clock: CLOCK },
    }).call(tool, { location: { lat: 0, lon: 0 }, category: 'imaging' });
  const unavailable = (error) =>
    error.code === 'unavailable' &&
    /satellite list \(resource\) could not be read/.test(error.message);
  for (const text of [
    '<!DOCTYPE html><html><body>Sign in</body></html>',
    '{}',
    '{"error":"Internal error"}',
    '',
    '[{"OBJECT_NAME":"SENTINEL-2A","NORAD_CAT',
  ])
    for (const tool of ['next_satellite_pass', 'satellite_passes'])
      await assert.rejects(
        ask(async () => ({ ok: true, status: 200, text }), tool),
        unavailable,
        `${tool}: ${text}`,
      );
  await assert.rejects(
    composeCatalog({
      tools: coreTools,
      services: {
        satellites: {
          readGroup: async () => ({ ok: true, status: 200, text: '{}' }),
        },
        clock: CLOCK,
      },
    }).call('satellites_overhead', { location: { lat: 0, lon: 0 } }),
    (error) =>
      error.code === 'unavailable' && /could not be read/.test(error.message),
    'not "0 satellites overhead"',
  );
  await assert.rejects(
    ask(async () => {
      throw new TypeError('Failed to fetch');
    }),
    unavailable,
  );
  // One group unread among others that answer is skipped, as before.
  const one = await ask(async (group) => ({
    ok: true,
    status: 200,
    text: group === 'resource' ? GROUPED.resource : '{}',
  }));
  assert.ok(one.data.searched > 0);
  await assert.rejects(
    ask(async () => ({ ok: true, status: 200, text: '[]' })),
    /No satellite in the imaging category passes over a place/,
  );
});

test('satellites overhead are those above the elevation, highest first', async () => {
  const source = satellites();
  const services = { satellites: source, clock: CLOCK };
  const catalog = composeCatalog({ tools: coreTools, services });
  const pass = (
    await catalog.call('next_satellite_pass', {
      location: { lat: 40.7, lon: -74 },
    })
  ).data.pass;
  const atPeak = {
    satellites: source,
    clock: { now: () => Date.parse(pass.peak) },
  };
  const overhead = await composeCatalog({
    tools: coreTools,
    services: atPeak,
  }).call('satellites_overhead', {
    location: { lat: 40.7, lon: -74 },
  });
  assert.equal(overhead.data.rows[0].name, 'ISS (ZARYA)');
  assert.ok(
    Math.abs(overhead.data.rows[0].elevation_deg - pass.max_elevation_deg) < 1,
  );
  assert.equal(overhead.data.at, pass.peak);
  const strict = await composeCatalog({
    tools: coreTools,
    services: atPeak,
  }).call('satellites_overhead', {
    location: { lat: 40.7, lon: -74 },
    min_elevation_deg: 90,
  });
  assert.equal(strict.data.total, 0);
  assert.match(
    strict.summary,
    /^0 satellites from the stations group are at least 90° above/,
  );
});

test('satellite azimuths that round to 360 read as 0', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: { satellites: satellites(), clock: CLOCK },
  });
  // At these points the ISS's raw azimuths fall just below 360°; check that
  // first so the test cannot pass on a raw value near 0.
  const [, line1, line2] = TLE.split('\n');
  const iss = twoline2satrec(line1, line2);
  const nearNorth = (deg) => deg > 359.5 && deg < 360;
  const rawPass = findNextSatellitePass({
    satrec: iss,
    latDeg: 10,
    lonDeg: 30,
    fromMs: CLOCK.now(),
  });
  assert.ok(nearNorth(rawPass.riseAzDeg), `rise ${rawPass.riseAzDeg}°`);
  const rawLook = lookAnglesAt(iss, CLOCK.now(), 39.25, 65.75);
  assert.ok(nearNorth(rawLook.azDeg), `azimuth ${rawLook.azDeg}°`);
  const pass = await catalog.call('next_satellite_pass', {
    location: { lat: 10, lon: 30 },
  });
  assert.equal(pass.data.pass.rise_azimuth_deg, 0);
  assert.equal(pass.data.pass.rise_direction, 'N');
  const overhead = await catalog.call('satellites_overhead', {
    location: { lat: 39.25, lon: 65.75 },
  });
  assert.equal(overhead.data.rows[0].name, 'ISS (ZARYA)');
  assert.equal(overhead.data.rows[0].azimuth_deg, 0);
});

test('stale orbit and launch data are reported', async () => {
  const stale = {
    readGroup: async () => ({ ok: true, status: 200, text: TLE, stale: true }),
  };
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      satellites: stale,
      clock: CLOCK,
      launches: {
        getLaunchSnapshot: async () => ({ payload: [], stale: true }),
      },
    },
  });
  const overhead = await catalog.call('satellites_overhead', {
    location: { lat: 0, lon: 0 },
  });
  assert.equal(overhead.data.stale, true);
  assert.match(overhead.summary, /\(orbit data may be stale\)\.$/);
  const launches = await catalog.call('get_recent_launches', {});
  assert.equal(launches.data.stale, true);
  assert.match(launches.summary, /\(data may be stale\)\.$/);
});

test('satellite and launch sources read the proxies stale markers', async () => {
  const { createSatelliteSource } =
    await import('../../layers/satellites/source.js');
  const { createLaunchSource } =
    await import('../../layers/launches/source.js');
  const satellites = createSatelliteSource({
    fetchImpl: async () =>
      new Response(TLE, { headers: { 'x-tle-cache': 'STALE-ERROR' } }),
  });
  assert.equal((await satellites.readGroup('stations')).stale, true);
  const launches = createLaunchSource({
    fetchImpl: async () =>
      Response.json([], { headers: { 'X-GEV-Cache': 'STALE-ERROR' } }),
  });
  assert.deepEqual(await launches.getLaunchSnapshot(), {
    payload: [],
    stale: true,
  });
  const { getLaunches } = launches;
  assert.deepEqual(await getLaunches(), []);
});

const passesOf = (services, args) =>
  composeCatalog({ tools: coreTools, services }).call('satellite_passes', {
    location: { lat: 40.7, lon: -74 },
    ...args,
  });

test('satellite passes lists each imaging satellite once each side: its next pass coming up, its last one recent', async () => {
  const services = { satellites: grouped(), clock: CLOCK };
  const { data, summary } = await passesOf(services, {});
  assert.equal(
    data.searched,
    3,
    'the three imaging satellites, high orbits left out',
  );
  const now = CLOCK.now();
  const rises = data.upcoming.rows.map((row) => Date.parse(row.rise));
  assert.deepEqual(
    rises,
    [...rises].sort((a, b) => a - b),
    'soonest first',
  );
  const sets = data.recent.rows.map((row) => Date.parse(row.set));
  assert.deepEqual(
    sets,
    [...sets].sort((a, b) => b - a),
    'latest first',
  );
  for (const row of data.upcoming.rows) assert.ok(Date.parse(row.set) >= now);
  for (const row of data.recent.rows) assert.ok(Date.parse(row.set) < now);
  assert.equal(
    new Set(data.upcoming.rows.map((row) => row.norad)).size,
    data.upcoming.rows.length,
    'one row per satellite',
  );
  const [row] = data.upcoming.rows;
  assert.equal(row.category, 'imaging');
  assert.ok(row.passes >= 1);
  assert.ok(row.max_elevation_deg >= 10);
  assert.match(row.rise_direction, /^[NESW]{1,3}$/);
  assert.ok(
    row.track.length > 10 &&
      row.track.every(
        ([lon, lat]) => Number.isFinite(lon) && Math.abs(lat) <= 90,
      ),
  );
  assert.ok(
    row.track_view[0] > 0 && row.track_view[1] < row.track.length - 1,
    'its rise-to-set points sit inside the track',
  );
  assert.match(summary, /of 3 satellites in the imaging category can image/);
  for (const each of [...data.upcoming.rows, ...data.recent.rows]) {
    assert.ok(['swath', 'reach'].includes(each.coverage), each.coverage);
    assert.ok(each.sun_elevation_deg >= 5, 'optical passes in daylight only');
    assert.match(each.sensor, /Sentinel-2|Landsat/);
    assert.match(each.constellation, /^(Sentinel-2|Landsat)$/);
    // Group by's other keys, from the same sensor entry.
    assert.match(each.operator, /ESA|NASA/);
    assert.match(each.sensor_type, /multispectral/);
    assert.ok(Number.isFinite(each.off_nadir_deg));
    assert.ok(Date.parse(each.rise) <= Date.parse(each.closest));
    assert.ok(Date.parse(each.closest) <= Date.parse(each.set) + 1000);
  }
  assert.equal(Date.parse(data.window.now), now);
  assert.equal(data.edge_only, 0, 'push-broom sensors have no edge');
});

test('satellite passes keeps to the window, the name and the row limit asked for', async () => {
  const services = { satellites: grouped(), clock: CLOCK };
  const sentinels = await passesOf(services, {
    satellite: 'Sentinel-2',
    category: 'imaging',
  });
  assert.equal(sentinels.data.searched, 2);
  const ahead = await passesOf(services, { hours_back: 0, hours_ahead: 6 });
  assert.equal(ahead.data.recent.total, 0);
  const limit = Date.parse(ahead.data.window.to);
  for (const row of ahead.data.upcoming.rows)
    assert.ok(Date.parse(row.rise) <= limit);
  const one = await passesOf(services, { limit: 1 });
  assert.equal(one.data.upcoming.rows.length, 1);
  assert.ok(one.data.upcoming.total >= 1);
  await assert.rejects(
    passesOf(services, { satellite: 'No Such Bird', category: 'imaging' }),
    /No satellite matching/,
  );
});

test('satellite passes gives every satellite when asked, past the 200 rows a list keeps elsewhere', async () => {
  let text = '';
  for (let i = 0; i < 210; i += 1)
    text += elementSet(`USA ${300 + i}`, 90000 + i, { anomaly: (i * 7) % 360 });
  const services = {
    satellites: {
      async readGroup(group) {
        return {
          ok: true,
          status: 200,
          text: group === 'classified' ? text : '',
        };
      },
    },
    clock: CLOCK,
  };
  const { data } = await passesOf(services, {
    category: 'classified',
    hours_back: 0,
    limit: 1000,
  });
  assert.equal(data.upcoming.total, 210);
  assert.equal(data.upcoming.rows.length, 210);
  const chat = await passesOf(services, {
    category: 'classified',
    hours_back: 0,
  });
  assert.equal(chat.data.upcoming.rows.length, 60, 'a chat answer keeps 60');
});

test('a satellite passes row gives its sensor’s field, as Satellite overhead pass does', async () => {
  const services = { satellites: grouped(), clock: CLOCK };
  const { data } = await passesOf(services, {});
  // Sentinel-2 and Landsat image straight down, a swath either side.
  const [row] = data.upcoming.rows;
  assert.equal(row.field.kind, 'swath');
  assert.ok(row.field.outer_km > 50, `${row.field.outer_km}`);
  assert.equal(row.field.inner_km, 0);
  const iss = await passesOf(services, { category: 'stations' });
  assert.equal(iss.data.upcoming.rows[0].field, null, 'no sensor, no field');
});

test('satellite passes lists low-orbit satellites only: a high one stays up for hours, so it has no passes', async () => {
  const high = elementSet('ARKTIKA-M 1', 41105, { motion: 2.006 });
  const services = {
    satellites: {
      async readGroup(group) {
        return {
          ok: true,
          status: 200,
          text: group === 'weather' ? high : (GROUPED[group] ?? ''),
        };
      },
    },
    clock: CLOCK,
  };
  const { data } = await passesOf(services, {});
  assert.equal(data.searched, 3, 'the three low-orbit imaging satellites');
  assert.ok(
    ![...data.upcoming.rows, ...data.recent.rows].some(
      (row) => row.norad === 41105,
    ),
  );
  await assert.rejects(
    passesOf(services, { satellite: 'Arktika-M 1' }),
    /Arktika-M 1 is not in low Earth orbit/,
  );
});

test('satellite passes: "all" adds dark passes and satellites with no sensor data; a shape’s size widens what counts', async () => {
  const unknown = elementSet('NONAME-1', 99001, { anomaly: 50 });
  const services = {
    satellites: {
      async readGroup(group) {
        return {
          ok: true,
          status: 200,
          text: group === 'planet' ? unknown : (GROUPED[group] ?? ''),
        };
      },
    },
    clock: CLOCK,
  };
  const imaging = await passesOf(services, { hours_back: 48, hours_ahead: 48 });
  assert.equal(imaging.data.searched, 3);
  assert.equal(imaging.data.without_sensor_data, 1);
  const all = await passesOf(services, {
    show: 'all',
    hours_back: 48,
    hours_ahead: 48,
  });
  assert.equal(all.data.searched, 4);
  const rows = [...all.data.upcoming.rows, ...all.data.recent.rows];
  const named = rows.filter((row) => row.satellite === 'NONAME-1');
  assert.ok(
    named.length > 0 &&
      named.every(
        (row) =>
          row.coverage === 'overhead' &&
          row.sensor === null &&
          row.max_elevation_deg >= 10,
      ),
  );
  assert.ok(
    rows.some(
      (row) => /-dark$/.test(row.coverage) || row.coverage === 'overhead',
    ),
    'dark or overhead-only passes show with all',
  );
  const wide = await passesOf(services, {
    radius_km: 400,
    hours_back: 48,
    hours_ahead: 48,
  });
  const count = (result) =>
    result.data.upcoming.total + result.data.recent.total;
  assert.ok(count(wide) >= count(imaging));
  for (const row of wide.data.upcoming.rows)
    assert.equal(row.edge_km, Math.max(0, row.closest_km - 400), 'near edge');
  const sum = (result) =>
    Object.values(result.data.upcoming.coverage).reduce((a, b) => a + b, 0);
  assert.equal(sum(wide), wide.data.upcoming.total);
  // None of them with sensor data: listed by how high they rise, and said so.
  const bare = await passesOf(services, { satellite: 'NONAME-1' });
  assert.equal(bare.data.show, 'all');
  assert.equal(bare.data.no_sensor_data, true);
  assert.equal(bare.data.searched, 1);
});

test('satellite passes: a radar on a standing plan has the place in its swath, a pointed one in reach, each with the incidence and side where it would look', async () => {
  const services = {
    satellites: {
      async readGroup(group) {
        return {
          ok: true,
          status: 200,
          text:
            group === 'sar'
              ? elementSet('SENTINEL-1A', 39634, { anomaly: 0 }) +
                elementSet('ICEYE-X2', 43800, { anomaly: 120 })
              : '',
        };
      },
    },
    clock: CLOCK,
  };
  const window = { hours_back: 48, hours_ahead: 48 };
  const { data } = await passesOf(services, window);
  const rows = [...data.upcoming.rows, ...data.recent.rows];
  const named = (name) => rows.filter((row) => row.satellite === name);
  assert.ok(named('SENTINEL-1A').length > 0 && named('ICEYE-X2').length > 0);
  for (const row of named('SENTINEL-1A')) {
    assert.equal(row.coverage, 'swath', 'Sentinel-1 is not pointed');
    assert.equal(row.aim_side, 'right');
    assert.equal(row.field.side, 'right');
  }
  for (const row of named('ICEYE-X2')) assert.equal(row.coverage, 'reach');
  for (const row of rows)
    assert.ok(
      row.track_km >= 0 && row.track_km <= row.edge_km,
      'its track passes no farther than where it would look',
    );
  for (const row of rows) {
    assert.ok(
      row.incidence_deg > row.off_nadir_deg,
      'the incidence adds the earth’s curve to the off-nadir angle',
    );
    assert.ok(['left', 'right'].includes(row.aim_side));
    assert.ok(
      row.edge_km >= row.field.inner_km - 1 &&
        row.edge_km <= row.field.outer_km + 1,
      'it would look inside its ring',
    );
  }
  // An outline with no size is the point; one with size sets the search's reach.
  const dot = await passesOf(services, {
    ...window,
    area: [
      [-74, 40.7],
      [-74, 40.7],
    ],
  });
  assert.deepEqual(
    [...dot.data.upcoming.rows, ...dot.data.recent.rows].map(
      (row) => `${row.satellite} ${row.coverage} ${row.closest}`,
    ),
    rows.map((row) => `${row.satellite} ${row.coverage} ${row.closest}`),
  );
  const line = await passesOf(services, {
    ...window,
    area: [
      [-75, 40.7],
      [-73, 40.7],
    ],
  });
  assert.ok(
    line.data.radius_km > 80 && line.data.radius_km < 90,
    `${line.data.radius_km}`,
  );
});

test('a classified satellite from the amateur observers is found by name and in its own category', async () => {
  // The ISS orbit under another name and number, served only by `classified`.
  const usa = TLE.split('\n')
    .slice(0, 3)
    .join('\n')
    .replace('ISS (ZARYA)', 'USA 224')
    .replaceAll('25544', '37348');
  const source = {
    calls: [],
    async readGroup(group) {
      this.calls.push(group);
      return group === 'classified'
        ? { ok: true, status: 200, text: usa }
        : { ok: true, status: 200, text: TLE };
    },
  };
  const catalog = composeCatalog({
    tools: coreTools,
    services: { satellites: source, clock: CLOCK },
  });
  const byName = await catalog.call('next_satellite_pass', {
    location: { lat: 0, lon: 0 },
    satellite: 'USA 224',
  });
  assert.equal(byName.data.norad, 37348);
  assert.ok(source.calls.includes('classified'));
  source.calls.length = 0;
  const byGroup = await catalog.call('next_satellite_pass', {
    location: { lat: 0, lon: 0 },
    satellite: 'USA 224',
    group: 'classified',
  });
  assert.equal(byGroup.data.norad, 37348);
  assert.ok(source.calls.includes('classified'));
  source.calls.length = 0;
  // Imaging no longer holds it: this catalog has no imaging satellite left.
  await assert.rejects(
    catalog.call('next_satellite_pass', {
      location: { lat: 0, lon: 0 },
      category: 'imaging',
    }),
    /No satellite in the imaging category/,
  );
  assert.ok(!source.calls.includes('classified'), 'imaging does not read it');
  source.calls.length = 0;
  const byCategory = await catalog.call('next_satellite_pass', {
    location: { lat: 0, lon: 0 },
    category: 'classified',
  });
  assert.ok(source.calls.includes('classified'));
  assert.equal(byCategory.data.norad, 37348);

  // One a CelesTrak group carries too is that group's, as on the globe.
  const both = composeCatalog({
    tools: coreTools,
    services: {
      satellites: {
        async readGroup(group) {
          return {
            ok: true,
            status: 200,
            text: group === 'classified' || group === 'geo' ? usa : TLE,
          };
        },
      },
      clock: CLOCK,
    },
  });
  await assert.rejects(
    both.call('next_satellite_pass', {
      location: { lat: 0, lon: 0 },
      category: 'classified',
    }),
    /No satellite in the classified category/,
  );

  // Their rocket bodies are debris, not classified, in the category too.
  const rocket = usa.replace('USA 224', 'USA 224 r');
  const withRocket = composeCatalog({
    tools: coreTools,
    services: {
      satellites: {
        async readGroup(group) {
          return {
            ok: true,
            status: 200,
            text: group === 'classified' ? rocket : TLE,
          };
        },
      },
      clock: CLOCK,
    },
  });
  await assert.rejects(
    withRocket.call('next_satellite_pass', {
      location: { lat: 0, lon: 0 },
      category: 'classified',
      satellite: 'USA 224',
    }),
    /No satellite matching "USA 224" is in the classified category/,
  );

  // A name in the category is looked up among the observers' alone.
  await assert.rejects(
    catalog.call('next_satellite_pass', {
      location: { lat: 0, lon: 0 },
      category: 'classified',
      satellite: 'ISS',
    }),
    /No satellite matching "ISS" is in the classified category/,
  );

  // Their catalog down is an outage, not an empty sky.
  const down = composeCatalog({
    tools: coreTools,
    services: {
      satellites: {
        async readGroup(group) {
          return group === 'classified'
            ? { ok: false, status: 502, text: '' }
            : { ok: true, status: 200, text: TLE };
        },
      },
      clock: CLOCK,
    },
  });
  await assert.rejects(
    down.call('next_satellite_pass', {
      location: { lat: 0, lon: 0 },
      category: 'classified',
    }),
    /satellite list \(classified\) could not be read/,
  );
});

test('a host that judges passes its own way gets the pass maths and the satellite lookup from ./tools', async () => {
  const tools = await import('../index.js');
  for (const name of [
    'satelliteCandidates',
    'findPasses',
    'passTrack',
    'coverageOf',
    'sensorField',
    'meanAltitudeKm',
    'elevationAtGroundKm',
    'offNadirAtGroundKm',
    'compassOf',
    'observerSolarElevation',
    'loadImagingSensors',
    'matchImagingSensor',
  ])
    assert.equal(typeof tools[name], 'function', name);
  assert.equal(tools.LEO_MIN_REVS_PER_DAY, 11.25);
  assert.equal(tools.DAYLIGHT_SUN_DEG, 5);
  const found = await tools.satelliteCandidates(
    { satellite: 'Tianhe' },
    { satellites: satellites(), clock: CLOCK },
  );
  assert.deepEqual(
    found.entries.map((entry) => entry.norad),
    [48274],
  );
  const passes = tools.findPasses({
    satrec: found.entries[0].satrec,
    lat: 40.7,
    lon: -74,
    fromMs: CLOCK.now(),
    toMs: CLOCK.now() + 86_400_000,
    minElevDeg: 10,
    withTrack: false,
  });
  assert.ok(passes.length > 0, 'its passes, searched from its orbit');
});

test('a name searched in a category finds only the satellites of that category', async () => {
  const stations = {
    calls: [],
    async readGroup(group) {
      this.calls.push(group);
      // CelesTrak's stations group also carries the CubeSats deployed from
      // the ISS; the Satellites layer does not count them as stations.
      return {
        ok: true,
        status: 200,
        text: TLE + elementSet('LEMUR-2-KAREN', 47463, { anomaly: 120 }),
      };
    },
  };
  const services = { satellites: stations, clock: CLOCK };
  const { satelliteCandidates } = await import('../index.js');
  const unnamed = await satelliteCandidates({ category: 'stations' }, services);
  assert.equal(
    unnamed.entries.some((entry) => entry.norad === 47463),
    false,
    'a CubeSat is no station',
  );
  const named = await satelliteCandidates(
    { satellite: 'LEMUR', category: 'stations' },
    services,
  );
  assert.deepEqual(named.entries, [], 'nor when it is named');
  assert.match(
    named.missing,
    /No satellite matching "LEMUR" is in the stations category/,
  );
  const iss = await satelliteCandidates(
    { satellite: 'ISS', category: 'stations' },
    services,
  );
  assert.deepEqual(
    iss.entries.map((entry) => entry.norad),
    [25544],
    'a station is found by name in its category',
  );
});

// Every pass of `satrec` in [fromMs, fromMs + hours], the slow way: one
// search after another (one already up at fromMs starts there).
function everyPass(satrec, fromMs, hours, minElevDeg = 10) {
  const endMs = fromMs + hours * 3_600_000;
  const passes = [];
  for (let start = fromMs; start < endMs;) {
    const pass = findNextSatellitePass({
      satrec,
      latDeg: 40.7,
      lonDeg: -74,
      fromMs: start,
      minElevDeg,
      horizonHours: (endMs - start) / 3_600_000,
    });
    if (!pass) break;
    passes.push(pass);
    start = pass.setMs + 1000;
  }
  return passes;
}
const ISS_SATREC = (() => {
  const [, line1, line2] = TLE.split('\n');
  return twoline2satrec(line1, line2);
})();
const firstIssPass = () => everyPass(ISS_SATREC, CLOCK.now(), 24)[0];

test('one satellite: every pass in the window, soonest first, each with a track', async () => {
  const { data } = await passOf({ satellites: satellites(), clock: CLOCK }, {});
  assert.ok(data.passes.length >= 3, `${data.passes.length} passes`);
  assert.equal(data.capped, false);
  assert.deepEqual(data.window, {
    from: new Date(CLOCK.now()).toISOString(),
    to: new Date(CLOCK.now() + 24 * 3_600_000).toISOString(),
  });
  assert.equal(data.passes[0].rise, data.pass.rise);
  let last = -Infinity;
  for (const pass of data.passes) {
    const [rise, peak, set] = [pass.rise, pass.peak, pass.set].map(Date.parse);
    assert.ok(rise > last, 'soonest first');
    last = rise;
    assert.ok(rise < peak && peak < set);
    assert.ok(set >= CLOCK.now() && rise <= CLOCK.now() + 24 * 3_600_000);
    assert.equal(pass.satellite, 'ISS (ZARYA)');
    assert.equal(pass.norad, 25544);
    assert.match(pass.set_direction, /^[NESW]{1,3}$/);
    assert.equal(pass.up_now, false);
    assert.ok(pass.track.length > 1);
    // The points from rise to set: the track runs two minutes either side.
    const [enters, leaves] = pass.track_view;
    assert.ok(enters > 0 && leaves < pass.track.length - 1, pass.track_view);
    const stepS = Math.max(20, (set - rise) / 1000 / 120);
    assert.ok(
      Math.abs((leaves - enters) * stepS - (set - rise) / 1000) <= stepS,
      `${leaves - enters} steps for ${(set - rise) / 1000} s`,
    );
  }
});

test('a pass under way is listed with its true rise and counts as up now', async () => {
  const real = firstIssPass();
  const at = real.riseMs + 60_000;
  const { data } = await passOf(
    { satellites: satellites(), clock: { now: () => at } },
    {},
  );
  const [first] = data.passes;
  assert.equal(first.up_now, true);
  assert.ok(Math.abs(Date.parse(first.rise) - real.riseMs) <= 2000, first.rise);
  assert.ok(
    Math.abs(Date.parse(first.peak) - real.maxElevMs) <= 2000,
    first.peak,
  );
  assert.equal(first.rises_before_window, false);
  assert.equal(
    data.pass.rise,
    new Date(at).toISOString(),
    'data.pass as before',
  );
});

test('a pass under way keeps its true rise with the longest window, 72 hours ahead', async () => {
  const real = firstIssPass();
  const at = real.riseMs + 60_000;
  const { data } = await passOf(
    { satellites: satellites(), clock: { now: () => at } },
    { hours: 72 },
  );
  const [first] = data.passes;
  assert.equal(first.up_now, true);
  assert.ok(Math.abs(Date.parse(first.rise) - real.riseMs) <= 2000, first.rise);
  assert.equal(first.rises_before_window, false);
});

test('visible only keeps the passes to see', async () => {
  const services = { satellites: satellites(), clock: CLOCK };
  const all = await passOf(services, { hours: 72 });
  const seen = await passOf(services, { hours: 72, visible_only: true });
  assert.ok(seen.data.passes.length <= all.data.passes.length);
  for (const pass of seen.data.passes) assert.equal(pass.visible, true);
  for (const pass of all.data.passes)
    assert.equal(typeof pass.ever_dark, 'boolean');
  assert.ok(seen.data.passes.length > 0, 'a pass to see in 72 hours');
  for (const pass of seen.data.passes) {
    const [rise, from, to, set] = [
      pass.rise,
      pass.visible_from,
      pass.visible_to,
      pass.set,
    ].map(Date.parse);
    assert.ok(rise <= from && from <= to && to <= set, JSON.stringify(pass));
    assert.match(pass.visible_from_direction, /^[NESW]{1,3}$/);
    assert.match(pass.visible_to_direction, /^[NESW]{1,3}$/);
    assert.ok(Number.isFinite(pass.visible_max_elevation_deg));
    assert.equal(pass.ever_dark, true);
  }
  const hidden = all.data.passes.find((pass) => !pass.visible);
  if (hidden) assert.equal(hidden.visible_from, null);
});

test('a pass that is seen, lost in Earth’s shadow, then seen again says so (GPS over London, 15 Dec 2026)', async () => {
  // Built from the public elements of 13 Dec 2026.
  const gps = `GPS BIIR-11 (PRN 19)
1 28190U 04009A   26347.25698068 -.00000026  00000-0  00000-0 0  9998
2 28190  54.6908 268.4352 0119401 178.3947  93.5974  2.00570235166531
`;
  const { data, summary } = await composeCatalog({
    tools: coreTools,
    services: {
      satellites: satellites(gps),
      clock: { now: () => Date.UTC(2026, 11, 15, 20) },
    },
  }).call('next_satellite_pass', {
    location: { lat: 51.5, lon: -0.13 },
    satellite: '28190',
  });
  assert.equal(data.pass.visible, true);
  assert.equal(data.pass.visible_again_later, true);
  assert.ok(Date.parse(data.pass.visible_to) < Date.parse(data.pass.set));
  assert.match(summary, /visible to the naked eye from .+, and again later/);
  assert.doesNotMatch(summary, /throughout|only from/);
});

test('the pass list gives the page a turn between satellites that have no pass, as the soonest search does', async (t) => {
  // From the South Pole the ISS's orbit never climbs to 10°: no satellite
  // here has a pass, and each search ends on the no-pass path.
  const count = 12;
  let text = '';
  for (let i = 0; i < count; i += 1)
    text += elementSet(`POLESAT ${i}`, 91000 + i, { anomaly: i * 30 });
  const realSetTimeout = globalThis.setTimeout;
  let yields = 0;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...rest) => {
    if (!ms) yields += 1;
    return realSetTimeout(fn, ms, ...rest);
  });
  // Every look at the clock finds a slice used up.
  let fake = 0;
  t.mock.method(Date, 'now', () => (fake += 13));
  const { data } = await composeCatalog({
    tools: coreTools,
    services: {
      satellites: {
        async readGroup() {
          return { ok: true, status: 200, text };
        },
      },
      clock: CLOCK,
    },
  }).call('next_satellite_pass', {
    location: { lat: -89.9, lon: 0 },
    satellite: 'POLESAT',
    group: 'resource',
    hours: 1,
  });
  assert.equal(data.passes.length, 0);
  // One turn per satellite in the soonest search and one in the list.
  assert.ok(yields >= 2 * count, `${yields} turns for ${count} satellites`);
});

test('more passes under way than the list holds: it keeps the ones that rose first, whatever the catalog order', async () => {
  // 26 copies of the ISS's orbit about 2 s apart, all up at its peak; each
  // later copy in the catalog is further along, so rose earlier.
  let text = '';
  for (let i = 0; i < 26; i += 1)
    text += elementSet(`UPSAT ${i}`, 92000 + i, {
      anomaly: 325.0288 + i * 0.15,
    });
  const at = firstIssPass().maxElevMs;
  const { data } = await passOf(
    {
      satellites: {
        async readGroup() {
          return { ok: true, status: 200, text };
        },
      },
      clock: { now: () => at },
    },
    { satellite: 'UPSAT', group: 'resource' },
  );
  assert.equal(data.passes.length, 24);
  assert.ok(data.passes.every((pass) => pass.up_now));
  const names = data.passes.map((pass) => pass.satellite);
  assert.equal(names[0], 'UPSAT 25');
  assert.ok(!names.includes('UPSAT 0') && !names.includes('UPSAT 1'));
});

test('several satellites: the 24 soonest passes across them, each named, under way included', async () => {
  const sets = [elementSet('TESTSAT 0', 90000)];
  for (let i = 1; i <= 30; i += 1)
    sets.push(elementSet(`TESTSAT ${i}`, 90000 + i, { anomaly: i * 12 }));
  const text = sets.join('');
  const at = firstIssPass().riseMs + 60_000;
  const { data } = await passOf(
    {
      satellites: {
        async readGroup() {
          return { ok: true, status: 200, text };
        },
      },
      clock: { now: () => at },
    },
    { satellite: 'TESTSAT', group: 'resource' },
  );
  assert.equal(data.passes.length, 24);
  assert.equal(data.capped, true);
  // TESTSAT 0 is the ISS's own orbit, up now; copies just ahead of it on
  // that orbit rose earlier and are up too.
  assert.equal(data.passes[0].up_now, true);
  assert.equal(
    data.passes.find((pass) => pass.satellite === 'TESTSAT 0')?.up_now,
    true,
  );
  for (let i = 1; i < 24; i += 1)
    assert.ok(
      Date.parse(data.passes[i].rise) >= Date.parse(data.passes[i - 1].rise),
    );
  // The same 24 the slow way: every pass of every copy, soonest first.
  const slow = parseTleText(text)
    .flatMap((entry) => {
      const satrec = twoline2satrec(entry.line1, entry.line2);
      return everyPass(satrec, at, 24).map((pass) => ({
        name: entry.name,
        pass,
      }));
    })
    .sort((a, b) => a.pass.riseMs - b.pass.riseMs)
    .slice(0, 24);
  for (const { name, pass } of slow)
    assert.ok(
      data.passes.some(
        (listed) =>
          listed.satellite === name &&
          Math.abs(Date.parse(listed.set) - pass.setMs) <= 2000,
      ),
      `${name} setting at ${new Date(pass.setMs).toISOString()} is listed`,
    );
});

// A geostationary satellite over longitude `lonDeg` at the element set's
// epoch (noon, 1 January 2024): its mean anomaly is the longitude plus the
// sidereal angle then.
function geostationary(name, norad, lonDeg) {
  const [, line1, line2] = TLE.split('\n');
  const id = String(norad).padStart(5, '0');
  const sidereal = (gstime(new Date(Date.UTC(2024, 0, 1, 12))) * 180) / Math.PI;
  const anomaly = (((lonDeg + sidereal) % 360) + 360) % 360;
  const first = `1 ${id}${line1.slice(7)}`
    .replace(' .00016717', ' .00000000')
    .replace(' 30270-3', ' 00000-0');
  const second =
    `2 ${id}   0.0500   0.0000 0001000   0.0000 ` +
    `${anomaly.toFixed(4).padStart(8)}  1.00273791    10`;
  return `${name}\n${first}\n${second}\n`;
}

test('a geostationary satellite is in view the whole window, its track thinned', async () => {
  const text = geostationary('GEOTEST 1', 90100, -74);
  const [, line1, line2] = text.split('\n');
  const satrec = twoline2satrec(line1, line2);
  for (const ms of [CLOCK.now() - 13 * 3_600_000, CLOCK.now() + 72 * 3_600_000])
    assert.ok(lookAnglesAt(satrec, ms, 40.7, -74).elevDeg > 10, 'set up right');
  const { data } = await passOf(
    {
      satellites: {
        async readGroup(group) {
          return {
            ok: true,
            status: 200,
            text: group === 'stations' ? text : '',
          };
        },
      },
      clock: CLOCK,
    },
    { satellite: 'GEOTEST 1', group: 'stations', hours: 72 },
  );
  assert.equal(data.passes.length, 1);
  const [pass] = data.passes;
  assert.equal(pass.up_now, true);
  assert.equal(pass.rises_before_window, true);
  assert.equal(pass.sets_after_window, true);
  assert.equal(pass.rise, data.window.from);
  assert.equal(pass.set, data.window.to);
  assert.ok(
    pass.track.length > 100 && pass.track.length <= 125,
    `${pass.track.length} points`,
  );
});

test('satellite passes decides the no-sensor fallback per category: stations keep their rows beside imaging', async () => {
  const services = { satellites: grouped(), clock: CLOCK };
  const norads = (result) =>
    [...result.data.upcoming.rows, ...result.data.recent.rows].map(
      (row) => row.norad,
    );
  const alone = await passesOf(services, { categories: ['stations'] });
  assert.ok(norads(alone).includes(25544), 'the ISS alone is listed');
  const both = await passesOf(services, {
    categories: ['stations', 'imaging'],
  });
  assert.ok(norads(both).includes(25544), 'and beside imaging');
  assert.ok(
    norads(both).some((norad) => [40697, 42063, 49260].includes(norad)),
    'with the imaging satellites',
  );
});

test('one category whose catalog is down leaves the others searched; all down is unavailable', async () => {
  const { satelliteCandidates } = await import('../index.js');
  const services = { satellites: grouped(['stations']), clock: CLOCK };
  const both = await satelliteCandidates(
    { categories: ['imaging', 'stations'] },
    services,
  );
  assert.ok(both.entries.length > 0);
  assert.equal(
    both.entries.some((entry) => entry.norad === 25544),
    false,
  );
  const pass = await passOf(services, { categories: ['stations', 'imaging'] });
  assert.equal(pass.data.searched, both.entries.length);
  const down = {
    satellites: {
      async readGroup() {
        return { ok: false, status: 503, text: '' };
      },
    },
    clock: CLOCK,
  };
  await assert.rejects(
    passOf(down, { categories: ['stations', 'imaging'] }),
    (error) => error.code === 'unavailable',
  );
});
