import { watch } from 'vue';
import { drawnPlaceIdentity } from './placeCard.js';
import { DRAW_MARK_DETAILS_EVENT } from './contextEvents.js';

/**
 * Drawn shapes' cards in Context. Draw's details button, and a shape just
 * finished, open the shape's card on Inspect as a pick opens an item's: its
 * size, points, centre and box, Nearby, and the workflows that fit it. A
 * shape renamed or reshaped while its card shows is read again; a removed
 * one closes it. Call from a component's setup; returns the stop.
 * @param {{display: object, cards: object, pinned: object, doc?: Document}} deps
 *   The display, entity card and pinned stores.
 * @returns {() => void}
 */
export function useDrawnShapeCards({
  display,
  cards,
  pinned,
  doc = globalThis.document,
}) {
  const rows = () => display.draw?.marks ?? [];
  const rowOf = (id) => rows().find((row) => row.id === id);
  function open(row) {
    const identity = drawnPlaceIdentity(row);
    if (identity && cards.select(identity, { explicit: true }) !== false)
      pinned.show('inspect');
  }
  const onDetails = (event) => {
    const row = rowOf(event?.detail?.id);
    if (row) open(row);
  };
  doc?.addEventListener?.(DRAW_MARK_DETAILS_EVENT, onDetails);
  // A shape just finished opens its card, unless it was drawn for another
  // feature that asked for none (the draw tool's `drawOnce`).
  const stopFinished = watch(
    () => display.draw?.finished?.seq,
    (seq, before) => {
      const finished = display.draw?.finished;
      if (seq === before || !finished?.openCard) return;
      const row = rowOf(finished.id);
      if (row?.summary) open(row);
    },
  );
  const stopSync = watch(rows, (list) => {
    const shown = cards.card?.identity;
    if (typeof shown?.id !== 'string' || !shown.id.startsWith('drawn:')) return;
    const row = list.find((entry) => `drawn:${entry.id}` === shown.id);
    if (!row?.summary) {
      cards.clear();
      return;
    }
    const drawn = shown.place?.drawn;
    const changed =
      shown.label !== row.title ||
      drawn?.points !== row.summary.points ||
      drawn?.areaM2 !== row.summary.areaM2 ||
      drawn?.lengthM !== row.summary.lengthM;
    if (changed) cards.select(drawnPlaceIdentity(row), { reveal: false });
  });
  return () => {
    doc?.removeEventListener?.(DRAW_MARK_DETAILS_EVENT, onDetails);
    stopFinished();
    stopSync();
  };
}
