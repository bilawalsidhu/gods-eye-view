/**
 * Tell the cards how each outline a result left pending ended.
 *
 * The engine reports an outline that was drawn or not found. It reports
 * nothing for a mark taken off the map first, and its report can come before
 * the result that lists the mark, so those marks are read from the board.
 *
 * @param {object} options
 * @param {object|null} options.annotations The annotation engine.
 * @param {{subscribe: Function}} options.session
 * @param {(outcome: {id: string, status: string}) => void} options.onOutcome
 *   Once per ended outline; `status` is 'resolved' when the mark has an
 *   outline, 'removed' when it left the map, else the engine's.
 * @param {(event: object) => void} options.onEvent The engine's own events.
 * @returns {() => void} Stops listening.
 */
export function bindOutlineOutcomes({
  annotations,
  session,
  onOutcome,
  onEvent,
}) {
  const waiting = new Set();
  const readBoard = () => {
    if (!waiting.size) return;
    const board = new Map(annotations.list().map((mark) => [mark.id, mark]));
    for (const id of [...waiting]) {
      const mark = board.get(id);
      if (mark?.pendingOutline) continue;
      waiting.delete(id);
      onOutcome({
        id,
        status: !mark ? 'removed' : mark.ring ? 'resolved' : 'failed',
      });
    }
  };
  const offs = [
    annotations?.onOutlineEvent?.((event) => {
      waiting.delete(event.id);
      // A mark named again keeps its drawn outline when the new trace fails.
      const drawn = annotations
        .list?.()
        .some((mark) => mark.id === event.id && mark.ring);
      onOutcome({ id: event.id, status: drawn ? 'resolved' : event.status });
      onEvent(event);
    }),
  ];
  if (annotations?.list && annotations.onChange)
    offs.push(
      annotations.onChange(readBoard),
      session.subscribe((event) => {
        if (event.type !== 'action-result') return;
        for (const item of outlineMarksOf(event.result))
          if (item.status === 'pending') waiting.add(item.id);
        readBoard();
      }),
    );
  return () => {
    waiting.clear();
    for (const off of offs) off?.();
  };
}

/**
 * The marks of a result whose outline is still traced or could not be:
 * `[{id, label, status: 'pending'|'failed'}]`.
 */
export function outlineMarksOf(result) {
  return (Array.isArray(result?.items) ? result.items : [])
    .filter(
      (item) =>
        item?.ok &&
        item.id &&
        (item.outlinePending || (item.outlineUnavailable && !item.outline)),
    )
    .map((item) => ({
      id: String(item.id),
      label: item.label || item.target || '',
      status: item.outlinePending ? 'pending' : 'failed',
    }));
}

/**
 * Apply one outcome to a card's marks; the same array when it changes none.
 * A mark that had no outline can still get one: naming its place again
 * retries it. A traced one stays traced.
 */
export function settleOutline(marks, { id, status } = {}) {
  const key = id == null ? null : String(id);
  const settles = (mark) =>
    mark.id === key &&
    (mark.status === 'pending' ||
      (mark.status === 'failed' && status === 'resolved'));
  if (!marks?.some(settles)) return marks;
  if (status === 'removed') return marks.filter((mark) => !settles(mark));
  return marks.map((mark) =>
    settles(mark)
      ? { ...mark, status: status === 'resolved' ? 'resolved' : 'failed' }
      : mark,
  );
}
