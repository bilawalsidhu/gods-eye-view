/**
 * Await event-loop turns until `condition()` holds.
 *
 * For a test whose code under test does its async work internally, with no
 * promise to await: it waits on the condition itself, a macrotask turn at a
 * time, and never on an amount of time or a count of turns, so how fast the
 * machine runs never decides the result. A condition that never holds is a
 * test that never finishes, which CI's job limit reports.
 */
export async function until(condition) {
  while (!(await condition()))
    await new Promise((resolve) => setImmediate(resolve));
}

/**
 * Await `count` event-loop turns: enough for in-process work that nothing
 * holds to run, so a test can check what has not happened yet.
 */
export async function turns(count = 10) {
  for (let turn = 0; turn < count; turn += 1)
    await new Promise((resolve) => setImmediate(resolve));
}
