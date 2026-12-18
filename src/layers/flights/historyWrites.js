import {
  liftGroundedHistory,
  standHistoryAt,
} from '../../data/timelineHistory.js';

/**
 * The in-place edits the Flights and Military parts make to a contact's
 * position history, by the store and id the history is kept under, so a
 * caller that keeps a copy of the histories can repeat each edit. A part
 * takes these from its context (`historyWrites`), this module by default.
 */

/**
 * Lift a grounded contact's history onto the floor (`liftGroundedHistory`).
 * @param {Map<string, object[]>} store The layer's histories, by id.
 * @param {string} id
 * @param {{x: number, y: number, z: number}} position The newest fix lifted (ECEF).
 * @param {number|null} fromM The height it was drawn at.
 * @param {number} toM The height it is lifted to.
 */
export function lift(store, id, position, fromM, toM) {
  liftGroundedHistory(store.get(id), position, fromM, toM);
}

/**
 * Stand every fix of a contact's history at one height (`standHistoryAt`).
 * @param {Map<string, object[]>} store The layer's histories, by id.
 * @param {string} id
 * @param {number} heightM
 */
export function stand(store, id, heightM) {
  standHistoryAt(store.get(id), heightM);
}
