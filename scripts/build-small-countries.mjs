#!/usr/bin/env node
/**
 * Build `src/data/local_data/geoboundaries/small_countries.json`, the outlines
 * `src/data/adminBoundaries.js` puts in place of Natural Earth's for countries
 * and territories too small for its scale: it draws Monaco (2 km²) as 17 km²,
 * mostly France.
 *
 * Source: geoBoundaries gbOpen ADM0, pinned by commit and by the SHA-256 of
 * each file, so a rerun reproduces the pack byte for byte. Downloads are cached
 * outside the repository and never committed. The README beside the pack
 * records the licence of each outline.
 *
 * Usage: node scripts/build-small-countries.mjs [--cache <dir>]
 */

import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  encodeUnit,
  geojsonPolygons,
  ringAreaKm2,
  simplifyPolygons,
  unitTolerance,
} from './build-admin-packs.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = 'src/data/local_data/geoboundaries/small_countries.json';
const COMMIT = '9469f09';
const urlOf = (iso) =>
  `https://github.com/wmgeolab/geoBoundaries/raw/${COMMIT}/releaseData/gbOpen/${iso}/ADM0/geoBoundaries-${iso}-ADM0.geojson`;

/** By ISO 3166-1 alpha-3 code: the code the packs use, and its geoBoundaries file's SHA-256. */
const SOURCES = {
  ASM: {
    iso2: 'AS',
    sha256: 'ec2fda26fb14a493c483cfb445f1087c0a6e75a79d68c5426e680dce5396f8ef',
  },
  BMU: {
    iso2: 'BM',
    sha256: '9ebb77a75466545b591e493b66c44bb82830069df2b2c375d9a17e679be601fe',
  },
  COK: {
    iso2: 'CK',
    sha256: '213972fbb83bec6c5678a7671823983633166ae032439de8903fb59b8896d05e',
  },
  GIB: {
    iso2: 'GI',
    sha256: '66b89469a4956ab5946999b5f5d65c9bb26fea02349a08e2575227703de30ebc',
  },
  LIE: {
    iso2: 'LI',
    sha256: '8a447218181a4649807bd4803ff9ff81873b3a770f60142ec42c58220bfaeae8',
  },
  MCO: {
    iso2: 'MC',
    sha256: '782f642ae163ac729516d8e7faa223f354c32b2719577bb332d7eb7be7e7b7c1',
  },
  MDV: {
    iso2: 'MV',
    sha256: '67946ca5af6ff4c85e7bdf63901addccfeac239e2d9b8e97d81eb6a3d5e90f3a',
  },
  MHL: {
    iso2: 'MH',
    sha256: '13445171e902d4400cb9c3fb02492d212c57a7106612cc69c4f6e5b2ec8d0a12',
  },
  NRU: {
    iso2: 'NR',
    sha256: '3f6b35591f16f04b07d5882a38d79c95c80b1754bd34f7f1cba0a5d127688aa3',
  },
  SGP: {
    iso2: 'SG',
    sha256: 'd347c753ec38568609f9414da6b85ec46d2a776d1a3c99b9634822735a335c38',
  },
  SYC: {
    iso2: 'SC',
    sha256: '942dfb20a5ffc9867ef647d98258532ed587b63b1e1e93df90f1837a1d781a93',
  },
  TUV: {
    iso2: 'TV',
    sha256: '84aad1891d78f181ebd0b4898772c6258f98c51ca7aaef2053fadb8f12ac385e',
  },
  VAT: {
    iso2: 'VA',
    sha256: '7deb521dbc378d5bce40dda500caca3addc1adcaea0d56658f4121a13bad7def',
  },
};

/** As `PARAMS` in build-admin-packs.mjs: detail scaled to the unit, islets kept. */
const PARAMS = {
  toleranceFactor: 0.004,
  minToleranceDeg: 0.00003,
  maxToleranceDeg: 0.001,
  minPartKm2: 0.02,
  minPartShare: 0,
  minHoleKm2: 0.02,
};
const DECIMALS = 5;

const args = process.argv.slice(2);
const cacheDir = path.resolve(
  args.includes('--cache')
    ? args[args.indexOf('--cache') + 1]
    : path.join(os.tmpdir(), 'gev-small-countries'),
);

async function fetchPinned(iso, sha256) {
  const file = path.join(cacheDir, `${iso}.geojson`);
  let bytes = await readFile(file).catch(() => null);
  if (!bytes) {
    const response = await fetch(urlOf(iso));
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${iso}`);
    bytes = Buffer.from(await response.arrayBuffer());
    await mkdir(cacheDir, { recursive: true });
    await writeFile(file, bytes);
  }
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== sha256)
    throw new Error(`${iso}: SHA-256 ${digest} is not the pinned ${sha256}`);
  return JSON.parse(bytes);
}

const areaOf = (polygons) =>
  polygons.reduce(
    (sum, [outer, ...holes]) =>
      sum +
      ringAreaKm2(outer) -
      holes.reduce((all, hole) => all + ringAreaKm2(hole), 0),
    0,
  );

const countries = {};
for (const [iso, { iso2, sha256 }] of Object.entries(SOURCES)) {
  const source = await fetchPinned(iso, sha256);
  const polygons = source.features.flatMap(({ geometry }) =>
    geojsonPolygons(geometry),
  );
  const kept = simplifyPolygons(
    polygons,
    PARAMS,
    unitTolerance(polygons, PARAMS),
    DECIMALS,
  );
  countries[iso2] = encodeUnit({ polygons: kept, decimals: DECIMALS });
  console.log(
    `${iso}: ${areaOf(polygons).toFixed(2)} km² in ${polygons.length} parts → ` +
      `${areaOf(kept).toFixed(2)} km² in ${kept.length}, ` +
      `${kept.flat().reduce((sum, ring) => sum + ring.length, 0)} vertices`,
  );
}
const text =
  JSON.stringify({
    meta: {
      title: 'Outlines of small countries and territories',
      source: 'geoBoundaries gbOpen ADM0',
      commit: COMMIT,
      files: SOURCES,
      decimals: DECIMALS,
      params: PARAMS,
    },
    countries,
  }) + '\n';
await writeFile(path.join(ROOT, OUT), text);
console.log(`${OUT}: ${Buffer.byteLength(text)} bytes`);
