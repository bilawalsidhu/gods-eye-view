/**
 * Ranked result rows in the voice card and in chat's result cards: each row
 * names its item by canonical identity (`{ layerId, id, lat, lon }`), never
 * by its number, so a row in an older chat turn still opens the item it
 * listed after a newer result renumbers the list.
 */

/** The identity a row selects by, or null for a row that names no item. */
export function resultRowIdentity(row) {
  const layerId = typeof row?.layerId === 'string' ? row.layerId : '';
  const id = row?.id == null ? '' : String(row.id);
  return layerId && id ? { layerId, id } : null;
}

/** A stable key for a row's item; null for a row that names none. */
export function resultRowKey(row) {
  const identity = resultRowIdentity(row);
  return identity ? `${identity.layerId}:${identity.id}` : null;
}

/**
 * Select a row's item and fly to it, as a click on the map does, opening its
 * card in Context. A row whose item has left its live feed moves nothing.
 * Only the identity is asked for: a label would let the card describe an
 * item that is gone.
 *
 * Reserve `'gone'` strictly for a confirmed live-record miss (`false`);
 * runtime selection or navigation exceptions return `'error'` and log the
 * underlying error so they are never disguised as a missing feed record.
 * @param {{select?: Function}} cards The entity card store.
 * @param {object} row
 * @returns {'selected'|'gone'|'error'|'unavailable'}
 */
export function selectResultRow(cards, row) {
  const identity = resultRowIdentity(row);
  if (!identity || typeof cards?.select !== 'function') return 'unavailable';
  try {
    const selected = cards.select(identity, {
      fly: true,
      explicit: true,
      follow: false,
      requireLive: true,
    });
    return selected ? 'selected' : 'gone';
  } catch (error) {
    console.warn('[ResultRows] Failed to open result row', identity, error);
    return 'error';
  }
}

/** Whether the open card is the row's item. */
export function isResultRowSelected(card, row) {
  const identity = resultRowIdentity(row);
  if (!identity || !card || card.layerId !== identity.layerId) return false;
  const shown = card.identity || {};
  return [shown.id, shown.vesselId].some(
    (value) => value != null && String(value) === identity.id,
  );
}

/**
 * The truncation count a result shows beside its rows ("5 of 293"), or null
 * when the rows are the whole result.
 */
export function resultRowCount(result) {
  const shown = Number(result?.shownCount ?? result?.referents?.length ?? 0);
  const total = Number(result?.totalCount);
  if (!Number.isFinite(total) || !(total > shown) || shown <= 0) return null;
  return { shown, total };
}
