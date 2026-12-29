// Whether a layer's reads at the world clock's time failed, for its stats.

/**
 * Whether a layer's reads at the world clock's time failed, for its stats
 * (`timedReadFailed`). A read that would replace what is shown (`replace`,
 * not `quiet`) and fails counts at once. Any other read that fails (one
 * ahead of the time, or a quiet reload) counts only once the rows applied
 * no longer reach the time shown (the follower's `reachesAt`): play ran past
 * them. A read that applies clears both; a read of the time shown clears a
 * failure ahead of it, and one of another time the last one's failure too,
 * while a retry of the time that failed keeps it until it answers. A read
 * whose signal aborted changes nothing.
 * @returns {{starting: (atMs: number, options?: object) => void,
 *   settled: (atMs: number, options: object|undefined, applied: unknown) => void,
 *   failed: (reaches: () => boolean) => boolean, reset: () => void}}
 */
export function timedReadFailures() {
  let shownAt = null;
  let ahead = false;
  const shows = (options) =>
    options?.replace === true && options?.quiet !== true;
  return {
    /** A read at `atMs` starts. */
    starting(atMs, options) {
      if (!shows(options)) return;
      ahead = false;
      if (shownAt !== null && shownAt !== atMs) shownAt = null;
    },
    /** It ended: `applied` false when it failed. */
    settled(atMs, options, applied) {
      if (options?.signal?.aborted) return;
      if (applied !== false) {
        shownAt = null;
        ahead = false;
      } else if (shows(options)) shownAt = atMs;
      else ahead = true;
    },
    /** Whether the time shown has no usable rows because a read failed. */
    failed: (reaches) => shownAt !== null || (ahead && reaches() !== true),
    /** The layer was reset: nothing failed. */
    reset() {
      shownAt = null;
      ahead = false;
    },
  };
}
