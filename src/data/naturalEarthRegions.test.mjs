// src/data/naturalEarthRegions.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statSync, readFileSync } from 'node:fs';
import {
  findNaturalRegion,
  listRegions,
  lookupNaturalRegionOutline,
} from './naturalEarthRegions.js';
import { greatCircleKm, pointInRing } from '../geoDistance.js';

const PACK_DIR = new URL('./local_data/natural_earth/', import.meta.url);

test('marquee ranges resolve with sane areas (owner acceptance: Alps + Rockies)', async () => {
  const alps = await findNaturalRegion('Alps');
  assert.ok(alps, 'Alps must resolve');
  assert.equal(alps.kind, 'natural');
  assert.equal(alps.featurecla, 'Range/mtn');
  assert.ok(
    alps.areaKm2 > 150_000 && alps.areaKm2 < 350_000,
    `Alps area sane (got ${Math.round(alps.areaKm2)} km²)`,
  );

  const rockies = await findNaturalRegion('Rocky Mountains');
  assert.ok(rockies, 'Rocky Mountains must resolve');
  assert.ok(
    rockies.areaKm2 >= 700_000 && rockies.areaKm2 < 1_500_000,
    `Rockies area sane (got ${Math.round(rockies.areaKm2)} km²)`,
  );
  assert.ok(rockies.bboxDiagonalKm > 2000, 'Rockies span thousands of km');
  const coordinates = rockies.polygons.flat();
  const minLon = Math.min(...coordinates.map(([lon]) => lon));
  const minLat = Math.min(...coordinates.map(([, lat]) => lat));
  const maxLon = Math.max(...coordinates.map(([lon]) => lon));
  const maxLat = Math.max(...coordinates.map(([, lat]) => lat));
  assert.equal(
    rockies.bboxDiagonalKm,
    greatCircleKm({ lat: minLat, lon: minLon }, { lat: maxLat, lon: maxLon }),
    'Natural Earth bbox conversion maps [lon, lat] data into { lat, lon } points',
  );
});

test('aliases and articles: "the Alps", "Rockies", "Sahara Desert", "Himalaya"', async () => {
  const alps = await findNaturalRegion('the Alps');
  assert.equal(alps?.name, 'Alps');
  assert.equal(alps?.candidates, 1);
  assert.equal((await findNaturalRegion('Alps mountains'))?.name, 'Alps');
  assert.equal((await findNaturalRegion('Rockies'))?.name, 'Rocky Mountains');
  assert.equal(
    (await findNaturalRegion('the Rockies'))?.name,
    'Rocky Mountains',
  );
  assert.equal((await findNaturalRegion('Sahara Desert'))?.name, 'Sahara');
  assert.equal((await findNaturalRegion('Himalaya'))?.name, 'Himalayas');
  assert.equal((await findNaturalRegion('  THE ALPS  '))?.name, 'Alps');
});

test('duplicate natural-region names expose ambiguity instead of claiming uniqueness', async () => {
  assert.ok((await findNaturalRegion('Cordillera Oriental'))?.candidates > 1);
  assert.ok((await findNaturalRegion('Canadian Shield'))?.candidates > 1);
});

test('major deserts/ranges resolve with sane areas', async () => {
  const sahara = await findNaturalRegion('Sahara');
  assert.ok(
    sahara && sahara.areaKm2 > 8_000_000 && sahara.areaKm2 < 12_000_000,
    `Sahara ~9-11M km² (got ${sahara && Math.round(sahara.areaKm2)})`,
  );

  const andes = await findNaturalRegion('Andes');
  assert.ok(
    andes && andes.areaKm2 > 2_000_000 && andes.areaKm2 < 4_000_000,
    `Andes area sane (got ${andes && Math.round(andes.areaKm2)})`,
  );

  const himalayas = await findNaturalRegion('Himalayas');
  assert.ok(
    himalayas && himalayas.areaKm2 > 300_000 && himalayas.areaKm2 < 700_000,
    `Himalayas area sane (got ${himalayas && Math.round(himalayas.areaKm2)})`,
  );
});

test('marine features resolve as kind "marine"', async () => {
  const gom = await findNaturalRegion('Gulf of Mexico');
  assert.ok(gom, 'Gulf of Mexico must resolve');
  assert.equal(gom.kind, 'marine');
  assert.equal(gom.featurecla, 'gulf');
  assert.ok(
    gom.areaKm2 > 1_200_000 && gom.areaKm2 < 1_800_000,
    `Gulf of Mexico area sane (got ${Math.round(gom.areaKm2)} km²)`,
  );
});

test('straits resolve to the pack polygon under the names people use', async () => {
  for (const [query, name] of [
    ['Strait of Taiwan', 'Taiwan Strait'],
    ['Formosa Strait', 'Taiwan Strait'],
    ['Singapore Strait', 'Strait of Singapore'],
    ['Strait of Bosphorus', 'Bosporus'],
    ['Bosphorus', 'Bosporus'],
    ['Bosphorus Strait', 'Bosporus'],
    ['Malacca Strait', 'Strait of Malacca'],
    ['the Strait of Malacca', 'Strait of Malacca'],
    ['Florida Strait', 'Straits of Florida'],
    ['Dardanelles Strait', 'Dardanelles'],
    ['Strait of Korea', 'Korea Strait'],
  ]) {
    const region = await findNaturalRegion(query);
    assert.equal(region?.name, name, `${query} → ${name}`);
    assert.equal(region.kind, 'marine', query);
    assert.ok(
      region.polygons.every((ring) => ring.length >= 8),
      query,
    );
  }
  // A strait word never turns an island or a city into a strait.
  assert.equal(await findNaturalRegion('Lombok Strait'), null);
  assert.equal(await findNaturalRegion('Strait of Hormuz'), null);
  // Slivers in the pack are no shape for the water they are named for.
  for (const query of [
    'Strait of Gibraltar',
    'Bab el Mandeb',
    'Yucatan Channel',
  ])
    assert.equal(await findNaturalRegion(query), null, query);
});

test('nonsense / non-natural-region queries return null', async () => {
  assert.equal(await findNaturalRegion('Zilker Park'), null);
  assert.equal(await findNaturalRegion('Texas'), null);
  assert.equal(await findNaturalRegion(''), null);
  assert.equal(await findNaturalRegion(null), null);
  assert.equal(await findNaturalRegion('qqqqzzzz'), null);
});

test('returned polygons have >=8 vertices with valid lon/lat', async () => {
  for (const q of [
    'Alps',
    'Rocky Mountains',
    'Sahara',
    'Andes',
    'Himalayas',
    'Gulf of Mexico',
  ]) {
    const r = await findNaturalRegion(q);
    assert.ok(r, `${q} resolves`);
    assert.ok(r.polygons.length >= 1, `${q} has polygons`);
    for (const ring of r.polygons) {
      assert.ok(
        ring.length >= 8,
        `${q} ring has >=8 vertices (got ${ring.length})`,
      );
      for (const [lon, lat] of ring) {
        assert.ok(lon >= -180 && lon <= 180, `${q} lon in range (${lon})`);
        assert.ok(lat >= -90 && lat <= 90, `${q} lat in range (${lat})`);
      }
    }
  }
});

test('whole pack: every feature ring has >=8 vertices and valid coords', () => {
  for (const file of ['regions.json', 'marine.json']) {
    const pack = JSON.parse(readFileSync(new URL(file, PACK_DIR), 'utf8'));
    assert.ok(
      pack.meta?.license?.toLowerCase().includes('public domain'),
      `${file} meta declares PD license`,
    );
    assert.ok(pack.meta?.fetched, `${file} meta records fetch time`);
    assert.ok(
      pack.features.length > 200,
      `${file} has hundreds of features (got ${pack.features.length})`,
    );
    for (const ft of pack.features) {
      assert.ok(
        ft.name && typeof ft.name === 'string',
        `${file} feature named`,
      );
      for (const ring of ft.polygons) {
        assert.ok(
          ring.length >= 8,
          `${file} ${ft.name}: ring >=8 verts (got ${ring.length})`,
        );
        for (const [lon, lat] of ring) {
          assert.ok(
            Number.isFinite(lon) && lon >= -180 && lon <= 180,
            `${file} ${ft.name}: lon valid`,
          );
          assert.ok(
            Number.isFinite(lat) && lat >= -90 && lat <= 90,
            `${file} ${ft.name}: lat valid`,
          );
        }
      }
    }
  }
});

test('pack byte-size budget: regions.json + marine.json <= 3 MB', () => {
  const total =
    statSync(new URL('regions.json', PACK_DIR)).size +
    statSync(new URL('marine.json', PACK_DIR)).size;
  assert.ok(
    total <= 3 * 1024 * 1024,
    `pack total ${total} bytes exceeds 3 MB budget`,
  );
});

test('listRegions() enumerates both kinds for diagnostics', async () => {
  const list = await listRegions();
  assert.ok(
    list.length > 1000,
    `pack has 1000+ named regions (got ${list.length})`,
  );
  assert.ok(list.some((e) => e.kind === 'natural'));
  assert.ok(list.some((e) => e.kind === 'marine'));
  // diagnostics entries carry no geometry payload
  assert.equal(list[0].polygons, undefined);
});

// ── lookupNaturalRegionOutline (resolver first-rung contract) ──────
test('outline lookup: containing exact names win over broader suffix variants', async () => {
  const r = await lookupNaturalRegionOutline('the Alps', 46.5, 10.0);
  assert.ok(r, 'Alps must resolve with an inside anchor');
  assert.equal(r.name, 'Alps');
  assert.ok(r.ring.length >= 8, 'range-scale ring');
  assert.ok(
    r.areaKm2 > 100000 && r.areaKm2 < 400000,
    `sane Alps area, got ${r.areaKm2}`,
  );
  const range = await lookupNaturalRegionOutline(
    'Alaska Range',
    63.14,
    -148.71,
  );
  assert.equal(range?.name, 'Alaska Range');
  assert.ok(pointInRing(range.ring, 63.14, -148.71));
  assert.equal(
    (await lookupNaturalRegionOutline('Alaska', 63.14, -148.71))?.name,
    'Alaska',
  );
});

test('outline lookup: duplicate names disambiguate by anchor containment', async () => {
  const us = await lookupNaturalRegionOutline('Sierra Nevada', 37.2, -119.0);
  assert.ok(us, 'US anchor must match a Sierra Nevada');
  assert.ok(
    pointInRing(us.ring, 37.2, -119.0),
    'returned ring contains the US anchor',
  );
  const colombia = await lookupNaturalRegionOutline(
    'Cordillera Oriental',
    5,
    -73,
  );
  assert.ok(
    colombia,
    'a single containing candidate resolves a duplicate name',
  );
  assert.ok(pointInRing(colombia.ring, 5, -73));
});

test('outline lookup: overlapping duplicate candidates remain unresolved', async () => {
  assert.equal(
    await lookupNaturalRegionOutline('Canadian Shield', 45.6336, -74.86493),
    null,
  );
});

test('outline lookup: anchor outside every ring → null (wrong-place guard)', async () => {
  assert.equal(
    await lookupNaturalRegionOutline('the Alps', 30.26, -97.77),
    null,
  );
});

test('outline lookup: a unique physical-region name does not override an outside contemporary place', async () => {
  for (const [name, lat, lon] of [
    ['Gold Coast', -28, 153.4],
    ['Santa Cruz', 37, -122],
    ['Isabela', 17, 122],
    ['India', 28, 95], // Northeast India lies outside the physical peninsula.
    ['Korea', 33.5, 126.5], // Jeju lies outside the physical peninsula.
  ]) {
    assert.equal(
      (await findNaturalRegion(name))?.candidates,
      1,
      `${name} has a unique physical namesake`,
    );
    assert.equal(
      await lookupNaturalRegionOutline(name, lat, lon),
      null,
      `${name} requires containment`,
    );
  }
});

test('outline lookup: aliases retain containment checks', async () => {
  const alps = await lookupNaturalRegionOutline('Alps mountains', 46.5, 10);
  assert.equal(alps?.name, 'Alps');
  assert.ok(pointInRing(alps.ring, 46.5, 10));
  assert.equal(
    await lookupNaturalRegionOutline('Alps mountains', -28, 153.4),
    null,
  );
});

test('outline lookup: non-region names never match', async () => {
  assert.equal(
    await lookupNaturalRegionOutline('Zilker Park', 30.26, -97.77),
    null,
  );
  assert.equal(await lookupNaturalRegionOutline('Texas', 31.0, -99.0), null);
});

test('outline lookup: marine regions resolve (Gulf of Mexico)', async () => {
  const gulf = await lookupNaturalRegionOutline('Gulf of Mexico', 25.0, -90.0);
  assert.ok(gulf && gulf.kind === 'marine');
});

test('pointInRing: basic square', () => {
  const sq = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
  ];
  assert.equal(pointInRing(sq, 5, 5), true);
  assert.equal(pointInRing(sq, 15, 5), false);
  assert.equal(
    pointInRing(
      [
        [0, 0],
        [1, 1],
      ],
      0.5,
      0.5,
    ),
    false,
    'degenerate ring',
  );
});

test('same-name parts of one feature are one place; distant namesakes are separate places', async () => {
  for (const name of [
    'Great Rift Valley',
    'Lau Group',
    'Transantarctic Mountains',
  ]) {
    const region = await findNaturalRegion(name);
    assert.equal(region?.places?.length, 1, `${name} is one place`);
    const place = region.places[0];
    assert.equal(place.polygons.length >= 2, true, `${name} keeps every part`);
    assert.ok(
      place.areaKm2 > region.areaKm2,
      `${name} counts more than its largest part`,
    );
  }
  for (const name of ['Flores', 'Cordillera Oriental']) {
    const region = await findNaturalRegion(name);
    assert.equal(region?.places?.length, 2, `${name} names two places`);
    for (const place of region.places) {
      assert.ok(
        Number.isFinite(place.center.lat) && Number.isFinite(place.center.lon),
      );
    }
  }
  assert.equal((await findNaturalRegion('Alps'))?.places?.length, 1);
});
