/**
 * A `node --test` reporter that writes each test file's time, in
 * milliseconds, as JSON: the run time Node gives the file's process when it
 * completes. CI shares the files out by these (`npm test -- --record-times`).
 */
import path from 'node:path';

export default async function* unitTestTimes(source) {
  const times = {};
  for await (const event of source) {
    if (event.type !== 'test:complete' || event.data.nesting !== 0) continue;
    const file = event.data.file;
    if (!file) continue;
    const relative = path
      .relative(process.cwd(), file)
      .split(path.sep)
      .join('/');
    // The file's own entry, not a top-level test inside it.
    if (event.data.name !== relative) continue;
    times[relative] = Math.round(event.data.details.duration_ms);
  }
  yield `${JSON.stringify(times)}\n`;
}
