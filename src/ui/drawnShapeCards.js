import { watch } from 'vue';
import { drawnPlaceIdentity } from './placeCard.js';
import { DRAW_MARK_DETAILS_EVENT } from './contextEvents.js';

/**
 * Drawn shapes in Context. A click on a shape (Draw's details event), and a
 * shape just finished, open the shape's page in Context ▸ Areas. The shape's
 * card on Inspect (its size, points, centre and box, Nearby) opens from that
 * page (`openDrawnShapeCard`); a shape renamed or reshaped while its card
 * shows is read again, and a removed one closes it. Call from a component's
 * setup; returns the stop.
 * @param {{display: object, cards: object, pinned: object, areas: object,
 *   doc?: Document}} deps The display, entity card, pinned and areas stores.
 * @returns {() => void}
 */
export function useDrawnShapeCards({
  display,
  cards,
  areas,
  doc = globalThis.document,
}) {
  const rows = () => display.draw?.marks ?? [];
  const rowOf = (id) => rows().find((row) => row.id === id);
  const open = (row) => areas.openArea(`drawn:${row.id}`);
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

/**
 * A drawn shape's card on Inspect, as a pick opens an item's: what is inside
 * it now, its size, points, centre and box (Areas ▸ the shape's page).
 * @returns {boolean} Whether it opened.
 */
export function openDrawnShapeCard(row, { cards, pinned }) {
  const identity = drawnPlaceIdentity(row);
  if (!identity || cards.select(identity, { explicit: true }) === false)
    return false;
  pinned.show('inspect');
  return true;
}
