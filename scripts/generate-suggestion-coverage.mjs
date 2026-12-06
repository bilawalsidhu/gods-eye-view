import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { coverageCell } from '../src/ui/suggestionCoverage.js';

const root = new URL('../', import.meta.url);
const cameras = readdirSync(new URL('config/', root))
  .filter((name) => /^cctv_sources\..+\.json$/.test(name))
  .map((name) => `config/${name}`);
const read = (path) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
const cells = (points) =>
  [...new Set(points.map(coverageCell).filter(Boolean))].sort();
const coverage = {
  global: [
    'ais-live-vessels',
    'flights',
    'local-firms',
    'recent-imagery',
    'satellites',
    'wind',
  ],
  cctv: cells([
    ...cameras.flatMap(read),
    ...read('public/quebec-cameras.json').cameras,
  ]),
  'street-level': [
    ...new Set(
      Object.values(
        read('config/street-level-suggestion-coverage.json').cities,
      ).flat(),
    ),
  ].sort(),
};
const output = JSON.stringify(coverage) + '\n';
if (gzipSync(output).length >= 30_000)
  throw new Error('Suggestion coverage exceeds 30 kB gzipped');
const generated = new URL('src/ui/suggestionCoverage.json', root);
if (process.argv.includes('--check')) {
  if (readFileSync(generated, 'utf8') !== output)
    throw new Error(
      'Run node scripts/generate-suggestion-coverage.mjs to update the bundled coverage',
    );
} else writeFileSync(generated, output);
