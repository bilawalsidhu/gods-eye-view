/**
 * When aircraft heights are pressure altitudes, which are shown as flight
 * levels. A flight level is a pressure altitude, so while the rule says the
 * heights are measured another way (such as by GPS), the card leaves out its
 * flight level and every aircraft readout shows the height in feet. Without a
 * rule every height is taken as a pressure altitude.
 */

let rule = () => true;

/**
 * Says when the aircraft heights shown are pressure altitudes.
 * @param {(() => boolean) | null} next Called each time a flight level would
 *   be shown; null restores the default (always).
 */
export function setFlightLevelRule(next) {
  rule = typeof next === 'function' ? next : () => true;
}

/** Whether the aircraft heights shown now are pressure altitudes. */
export function heightsArePressure() {
  return rule() === true;
}
