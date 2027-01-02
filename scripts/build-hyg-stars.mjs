#!/usr/bin/env node
/**
 * Build src/data/local_data/sky/bright_stars.json from the HYG star database:
 * every star to visual magnitude 8.5, so the sky holds the faint stars a
 * camera in orbit records, not only the ones the naked eye picks out.
 *
 * Source:   HYG database v4.1 (Hipparcos, Yale Bright Star and Gliese
 *           catalogues combined), https://github.com/astronexus/HYG-Database
 * Fetched:  https://raw.githubusercontent.com/astronexus/HYG-Database/main/hyg/CURRENT/hygdata_v41.csv
 * License:  CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/);
 *           the Data attribution popover carries the credit.
 *
 * Transform (deterministic):
 *   1. RA (hours, converted to degrees), Dec, V magnitude and B−V (`ci`).
 *   2. The Sun (id 0) and stars fainter than LIMIT_MAGNITUDE are left out;
 *      records without a position or magnitude are dropped and counted.
 *   3. RA/Dec rounded to 3 decimals of a degree, magnitudes to 2.
 *   4. Missing B−V is stored as null; the renderer gives it a neutral colour.
 *   5. Records keep database (id) order for a stable diff.
 *
 * Usage:
 *   node scripts/build-hyg-stars.mjs [hygdata_v41.csv]
 * With no argument it downloads the database.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE_URL =
  'https://raw.githubusercontent.com/astronexus/HYG-Database/main/hyg/CURRENT/hygdata_v41.csv';
/** Faintest V magnitude kept. */
export const LIMIT_MAGNITUDE = 8.5;
const OUT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
  'data',
  'local_data',
  'sky',
  'bright_stars.json',
);

/** Split one CSV line, honouring double-quoted fields. */
export function splitCsvLine(line) {
  const fields = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      fields.push(field);
      field = '';
    } else field += char;
  }
  fields.push(field);
  return fields;
}

/** Parse a numeric field; blank or unparsable fields are null. */
function parseField(text) {
  if (text === undefined || text.trim() === '') return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

/**
 * One HYG row as `{id, raDeg, decDeg, vmag, bv}`, given the header's column
 * indexes; null without an id, position or magnitude.
 */
export function parseHygRow(fields, index) {
  const id = parseField(fields[index.id]);
  const raHours = parseField(fields[index.ra]);
  const decDeg = parseField(fields[index.dec]);
  const vmag = parseField(fields[index.mag]);
  if (id === null || raHours === null || decDeg === null || vmag === null)
    return null;
  return { id, raDeg: raHours * 15, decDeg, vmag, bv: parseField(fields[index.ci]) };
}

const round = (value, decimals) => {
  const scale = 10 ** decimals;
  return Math.round(value * scale) / scale;
};

/** Build the committed pack from the raw CSV text. */
export function buildHygPack(
  text,
  { fetched = null, limit = LIMIT_MAGNITUDE } = {},
) {
  const lines = text.split(/\r?\n/);
  const header = splitCsvLine(lines[0]);
  const index = Object.fromEntries(header.map((name, i) => [name, i]));
  const stars = [];
  let dropped = 0;
  for (const line of lines.slice(1)) {
    if (line.trim() === '') continue;
    const record = parseHygRow(splitCsvLine(line), index);
    if (!record) {
      dropped += 1;
      continue;
    }
    // The Sun is id 0; the rest of the sky is what the pack is for.
    if (record.id === 0 || record.vmag > limit) continue;
    stars.push(
      round(record.raDeg, 3),
      round(record.decDeg, 3),
      round(record.vmag, 2),
      record.bv === null ? null : round(record.bv, 2),
    );
  }
  return {
    meta: {
      source:
        'HYG database v4.1 (Hipparcos, Yale Bright Star and Gliese catalogues), astronexus/HYG-Database',
      url: SOURCE_URL,
      license: 'CC BY-SA 4.0',
      fetched,
      frame: 'ICRF/J2000, epoch 2000.0',
      columns: ['raDeg', 'decDeg', 'vmag', 'bv'],
      limit,
      count: stars.length / 4,
      dropped,
    },
    stars,
  };
}

async function readDatabase(file) {
  if (file) return fs.readFileSync(file, 'utf8');
  const response = await fetch(SOURCE_URL);
  if (!response.ok) throw new Error(`${SOURCE_URL}: HTTP ${response.status}`);
  return response.text();
}

async function main() {
  const text = await readDatabase(process.argv[2]);
  const pack = buildHygPack(text, {
    fetched: new Date().toISOString().slice(0, 10),
  });
  // One star per line, as scripts/build-bright-stars.mjs writes it: compact
  // JSON and a readable diff.
  const rows = [];
  for (let i = 0; i < pack.stars.length; i += 4)
    rows.push(JSON.stringify(pack.stars.slice(i, i + 4)).slice(1, -1));
  const body = `{"meta":${JSON.stringify(pack.meta)},\n"stars":[\n${rows.join(',\n')}\n]}\n`;
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, body);
  console.log(
    `wrote ${pack.meta.count} stars (${pack.meta.dropped} dropped) → ${path.relative(process.cwd(), OUT)} (${body.length} bytes)`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
