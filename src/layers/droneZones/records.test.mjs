import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DRONE_ZONE_COUNTRIES, countriesInView } from './countries/index.js';
import { norway } from './countries/norway.js';
import { switzerland } from './countries/switzerland.js';
import { us } from './countries/us.js';
import {
  polygonAreaM2,
  simplifyRing,
  zoneHeight,
  zonePeriods,
  zoneRow,
  zoneSnapshot,
  zoneStatus,
  zonesNextChange,
} from './records.js';
import { createDroneZonesSource } from './source.js';

// Real answers of 26 Dec 2026, trimmed to a few zones and vertices.
const fixture = (name) =>
  JSON.parse(
    readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'),
  );
const readUs = (overrides = {}) =>
  us.read(async (url) =>
    url.includes('Part_Time')
      ? (overrides.partTime ?? fixture('us_part_time'))
      : (overrides.fullTime?.(url) ?? fixture('us_full_time')),
  );
const byId = (zones) => new Map(zones.map((zone) => [zone.stableId, zone]));
const NOW = Date.UTC(2026, 11, 26, 12);

test('US: security zones ban drones, and the coastal band only near military vessels', async () => {
  const zones = byId(await readUs());
  assert.equal(zones.size, 7);
  const { polygons, ...facts } = zones.get('us-2');
  assert.equal(facts.zoneClass, 'prohibited');
  assert.equal(facts.reason, 'SECURITY');
  assert.equal(facts.authority, 'Federal Aviation Administration');
  assert.equal(facts.lowerAltitude, 'SFC');
  assert.match(facts.upperAltitude, /^\d+ ft AGL$/);
  assert.ok(facts.name && facts.rule);
  assert.ok(polygons[0][0].length >= 4);
  const waters = zones.get('us-1300');
  assert.equal(waters.zoneClass, 'conditions');
  assert.match(waters.rule, /vessels/);
  assert.equal(zones.get('us-1376').name, 'Hoover Dam 1');
});

test('US: part-time zones keep their own ids and their times', async () => {
  const zones = byId(await readUs());
  const active = zones.get('us-part-4');
  const later = zones.get('us-part-1');
  assert.equal(zoneStatus(active, NOW), 'active');
  assert.equal(zoneStatus(later, NOW), 'upcoming');
  assert.equal(zoneStatus(active, active.periods[0][1]), 'ended');
  // None today is not a failure; a list that is not one is.
  assert.equal((await readUs({ partTime: { features: [] } })).length, 5);
  await assert.rejects(readUs({ partTime: { error: { code: 400 } } }));
  await assert.rejects(readUs({ fullTime: () => ({ features: [] }) }));
});

test('US: every page is read, and a list that never ends is a failure', async () => {
  const offsets = [];
  const page = (url) => {
    const offset = Number(new URL(url).searchParams.get('resultOffset'));
    offsets.push(offset);
    const { features } = fixture('us_full_time');
    return {
      features: features.map((feature) => ({
        ...feature,
        properties: {
          ...feature.properties,
          OBJECTID: feature.properties.OBJECTID + offset * 10_000,
        },
      })),
      properties: { exceededTransferLimit: offsets.length < 2 },
    };
  };
  assert.equal((await readUs({ fullTime: page })).length, 12);
  assert.equal(offsets.length, 2);
  assert.ok(offsets[1] > offsets[0]);
  await assert.rejects(
    readUs({
      fullTime: () => ({
        ...fixture('us_full_time'),
        properties: { exceededTransferLimit: true },
      }),
    }),
  );
});

test('Switzerland: a ban is "no drones", a limit by weight or height is not a full one', async () => {
  const zones = byId(
    await switzerland.read(async () => fixture('switzerland')),
  );
  assert.equal(zones.size, 6);
  const { polygons: _, ...facts } = zones.get('ch-KTAG301');
  assert.deepEqual(facts, {
    stableId: 'ch-KTAG301',
    name: 'Klingnauer Stausee',
    zoneClass: 'prohibited',
    rule: 'The operation of unmanned aircraft is prohibited. Exemption permits may be applied for at the competent cantonal specialist office.',
    reason: 'NATURE',
    authority: 'Canton of Aargau',
    lowerAltitude: 'SFC',
    upperAltitude: '120 m AGL',
  });
  const basel = zones.get('ch-CTR0016');
  assert.equal(basel.zoneClass, 'permission');
  assert.deepEqual([basel.overGrams, basel.aboveMetres], [250, 120]);
  assert.equal(zoneStatus(zones.get('ch-LSEA001'), NOW), 'active');
  assert.equal(zoneStatus(zones.get('ch-GT9990'), NOW), 'upcoming');
});

test('Switzerland: a ban for drones over a weight is "no drones", with the weight', async () => {
  const [feature] = fixture('switzerland').features;
  feature.properties.restrictionConditions =
    'The operation of unmanned aircraft weighing more than 250 g is prohibited.';
  const [zone] = await switzerland.read(async () => ({ features: [feature] }));
  assert.deepEqual(
    [zone.zoneClass, zone.overGrams, zone.aboveMetres],
    ['prohibited', 250, undefined],
  );
});

test('Norway: bans, permissions, a camera ban and warnings are told apart', async () => {
  const zones = byId(await norway.read(async () => fixture('norway')));
  const classOf = (id) => zones.get(`no-${id}`).zoneClass;
  assert.equal(classOf('5960F2A'), 'prohibited');
  assert.equal(classOf('0BF4951'), 'prohibited');
  assert.equal(classOf('666927C'), 'permission');
  assert.equal(classOf('FBF4246'), 'permission');
  assert.equal(classOf('FB9FC45'), 'conditions');
  assert.equal(classOf('1CF866B'), 'conditions');
  const airport = zones.get('no-666927C');
  assert.match(airport.rule, /permission from air traffic control/);
  assert.equal(airport.authority, 'Avinor AS');
});

test('Norway: a seasonal ban is in force in each of its seasons only', async () => {
  const zones = byId(await norway.read(async () => fixture('norway')));
  const birds = zones.get('no-703FD85');
  assert.equal(birds.periods.length, 2);
  for (const [start, end] of birds.periods) {
    assert.equal(zoneStatus(birds, start), 'active');
    assert.notEqual(zoneStatus(birds, end), 'active');
  }
  assert.equal(zoneStatus(birds, birds.periods[0][0] - 1), 'upcoming');
  assert.equal(zoneStatus(birds, birds.periods.at(-1)[1]), 'ended');
  assert.equal(zonesNextChange([birds], NOW), birds.periods[0][0]);
});

test('a type nobody listed has no class, and is never called harmless', async () => {
  for (const [country, name, field] of [
    [switzerland, 'switzerland', 'restriction'],
    [norway, 'norway', 'type'],
  ]) {
    const { features } = fixture(name);
    const feature = features.at(-1);
    assert.ok(field in feature.properties, `${name} has ${field}`);
    feature.properties[field] = 'NO_RESTRICTION';
    // A text that bans drones would decide on its own.
    feature.properties.restrictionConditions = null;
    const [zone] = await country.read(async () => ({ features: [feature] }));
    assert.equal(zone.zoneClass, undefined);
  }
});

test('a zone that cannot be drawn is counted; none at all is a failure', () => {
  const geometry = {
    type: 'Polygon',
    coordinates: [
      [
        [7, 46],
        [7.1, 46],
        [7.1, 46.1],
        [7, 46],
      ],
    ],
  };
  const good = zoneRow({ stableId: 'ch-1', name: null }, geometry);
  assert.deepEqual(Object.keys(good), ['stableId', 'polygons']);
  const bad = zoneRow({ stableId: 'ch-2' }, { type: 'Point', coordinates: [] });
  assert.equal(bad, null);
  assert.deepEqual(zoneSnapshot([good, bad]), { rows: [good], notShown: 1 });
  // An outline that goes out and back has no area, so nothing is drawn.
  const flat = [
    [
      [7, 46],
      [7.1, 46.1],
      [7.2, 46.2],
      [7, 46],
    ],
  ];
  assert.equal(
    zoneRow({ stableId: 'ch-3' }, { type: 'Polygon', coordinates: flat }),
    null,
  );
  const both = {
    type: 'MultiPolygon',
    coordinates: [flat, geometry.coordinates],
  };
  assert.equal(zoneRow({ stableId: 'ch-4' }, both).polygons.length, 1);
  assert.equal(zoneSnapshot([bad]), null);
});

test('times that cannot be read leave the zone in force and say so', () => {
  const times = zonePeriods([['soon', '2027-01-01T00:00:00Z']]);
  assert.deepEqual(times, {
    periods: [[null, Date.UTC(2027, 0, 1)]],
    timesUnclear: true,
  });
  assert.equal(zoneStatus(times, NOW), 'active');
  assert.equal(zoneStatus({}, NOW), 'active');
});

test('heights read as aviation limits, and an unknown one is not guessed', () => {
  assert.equal(zoneHeight(0, 'M', 'AGL'), 'SFC');
  assert.equal(zoneHeight(2000, 'M', 'AGL'), '2,000 m AGL');
  assert.equal(zoneHeight(99999, 'M', 'AMSL'), 'Unlimited');
  for (const bad of [null, '', -1, 'x'])
    assert.equal(zoneHeight(bad, 'm', 'AGL'), null);
  assert.equal(zoneHeight(10, 'FL', 'AGL'), null);
});

test('an outline loses its small bends, stays closed and within the tolerance', () => {
  // A 2 km circle of 720 points, wobbling by 5 m.
  const lonM = 111_320 * Math.cos(Math.PI / 3);
  const ring = Array.from({ length: 721 }, (_, i) => {
    const angle = ((i % 720) * Math.PI) / 360;
    const radius = 2000 + (i % 2) * 5;
    return [
      10 + (radius * Math.cos(angle)) / lonM,
      60 + (radius * Math.sin(angle)) / 111_320,
    ];
  });
  const simple = simplifyRing(ring, 20);
  assert.ok(simple.length < 60, `${simple.length} points`);
  assert.deepEqual(simple[0], simple.at(-1));
  const metres = ([lon, lat]) => [(lon - 10) * lonM, (lat - 60) * 111_320];
  const line = simple.map(metres);
  for (const [x, y] of ring.map(metres)) {
    const off = Math.min(
      ...line.slice(1).map(([bx, by], i) => {
        const [ax, ay] = line[i];
        const [dx, dy] = [bx - ax, by - ay];
        const along = Math.max(
          0,
          Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)),
        );
        return Math.hypot(x - ax - along * dx, y - ay - along * dy);
      }),
    );
    assert.ok(off <= 21, `${off} m off`);
  }
  // A site hardly larger than the tolerance keeps its size.
  for (const metresWide of [4, 30, 60, 200]) {
    const small = ring.map(([lon, lat]) => [
      10 + ((lon - 10) * metresWide) / 4000,
      60 + ((lat - 60) * metresWide) / 4000,
    ]);
    const change =
      polygonAreaM2([simplifyRing(small, 20)]) / polygonAreaM2([small]) - 1;
    assert.ok(Math.abs(change) <= 0.05, `${metresWide} m: ${change}`);
  }
});

test('only the countries in view are named, across the date line too', () => {
  const ids = (west, south, east, north) =>
    countriesInView({ west, south, east, north }).map(({ id }) => id);
  assert.deepEqual(ids(8, 47, 9, 47.5), ['ch']);
  assert.deepEqual(ids(5, 45, 11, 62), ['ch', 'no']);
  assert.deepEqual(ids(14, 78, 16, 79), ['no']);
  assert.deepEqual(ids(2, 48, 3, 49), []);
  assert.deepEqual(ids(-100, 30, -90, 40), ['us']);
  assert.deepEqual(ids(170, 50, -170, 55), ['us']);
  for (const { id, mapUrl } of DRONE_ZONE_COUNTRIES) {
    assert.match(id, /^[a-z]{2}$/);
    assert.match(mapUrl, /^https:\/\//);
  }
});

test('the source reads one country and refuses a malformed answer', async () => {
  const good = { rows: [], notShown: 0, version: 'a', fetchedAt: 5 };
  const asked = [];
  let answer = () => Response.json(good);
  const source = createDroneZonesSource({
    fetchImpl: async (url) => (asked.push(url), answer()),
  });
  assert.deepEqual(await source.getSnapshot({ country: 'ch' }), {
    ...good,
    stale: false,
  });
  assert.deepEqual(asked, ['/api/drone-zones/ch']);
  answer = () => Response.json(good, { headers: { 'X-Data-Stale': 'true' } });
  assert.equal((await source.getSnapshot({ country: 'ch' })).stale, true);
  for (const field of Object.keys(good)) {
    answer = () => Response.json({ ...good, [field]: null });
    await assert.rejects(source.getSnapshot({ country: 'ch' }), field);
  }
  answer = () => new Response('', { status: 502 });
  await assert.rejects(source.getSnapshot({ country: 'ch' }));
});
