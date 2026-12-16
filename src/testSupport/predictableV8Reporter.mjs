/**
 * The reporter predictableV8.mjs runs its child with: one JSON line for each
 * top-level test's result, read from the runner's structured events. A
 * test's own output arrives as events of its own, which are not written, so
 * nothing a test prints or asserts can add a line.
 */
export default async function* predictableV8Reporter(source) {
  for await (const event of source) {
    if (event.type !== 'test:pass' && event.type !== 'test:fail') continue;
    const { name, nesting, skip, todo, file } = event.data;
    if (nesting !== 0) continue;
    const passed =
      event.type === 'test:pass' &&
      skip === undefined &&
      todo === undefined &&
      event.data.expectFailure === undefined;
    yield `${JSON.stringify({ name, file, passed })}\n`;
  }
}
