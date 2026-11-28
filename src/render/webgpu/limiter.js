/**
 * At most `max` tasks at once, first come first served. A task whose signal
 * aborts while it waits is dropped without running.
 */
export function createLimiter(max) {
  let active = 0;
  const waiting = [];
  const wake = () => waiting.shift()?.();

  return async function run(task, signal) {
    while (active >= max) await new Promise((resolve) => waiting.push(resolve));
    if (signal?.aborted) {
      wake(); // the slot stays free: pass it on
      throw signal.reason ?? new Error('aborted');
    }
    active++;
    try {
      return await task();
    } finally {
      active--;
      wake();
    }
  };
}
