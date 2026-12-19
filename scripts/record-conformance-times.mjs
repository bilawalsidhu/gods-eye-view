#!/usr/bin/env node
/**
 * Write `src/render/conformance/checkTimes.json` from conformance reports:
 * each check's time, in milliseconds, which `qa:conformance -- --shard`
 * deals the checks out by. Record from CI's reports, whose runners the
 * shares are balanced for: download the browser-gate-conformance artifacts
 * of a run and pass their `conformance.json` files.
 *
 *   node scripts/record-conformance-times.mjs <conformance.json>...
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CHECK_TIMES = path.join(
  ROOT,
  'src/render/conformance/checkTimes.json',
);

/** One check-to-ms object from reports' `times`, keyed in sorted order. */
export function mergeTimes(reports) {
  const times = {};
  for (const report of reports) Object.assign(times, report.times ?? {});
  return Object.fromEntries(
    Object.keys(times)
      .sort()
      .map((id) => [id, Math.round(times[id])]),
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const files = process.argv.slice(2);
  if (!files.length) throw new Error('pass the conformance.json reports');
  const times = mergeTimes(
    files.map((file) => JSON.parse(readFileSync(file, 'utf8'))),
  );
  writeFileSync(CHECK_TIMES, `${JSON.stringify(times, null, 2)}\n`);
  console.log(
    `wrote ${path.relative(ROOT, CHECK_TIMES)}: ${Object.keys(times).length} checks`,
  );
}
