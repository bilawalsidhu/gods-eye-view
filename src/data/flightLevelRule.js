/**
 * When aircraft heights are pressure altitudes, which are shown as flight
 * levels. A flight level is a pressure altitude, so while the rule says the
 * heights are measured another way (such as by GPS), the card leaves out its
 * flight level and every aircraft readout shows the height in feet. Without a
 * rule every height is taken as a pressure altitude.
 */

let rule = () => true;
let shown = true;
const listeners = new Set();

/**
 * Says when the aircraft heights shown are pressure altitudes.
 * @param {(() => boolean) | null} next Called each time a flight level would
 *   be shown; null restores the default (always).
 */
export function setFlightLevelRule(next) {
  rule = typeof next === 'function' ? next : () => true;
  noteFlightLevelRuleChange();
}

/** Whether the aircraft heights shown now are pressure altitudes. */
export function heightsArePressure() {
  return rule() === true;
}

/**
 * Asks the rule again, for a host whose answer may have changed (the time
 * shown moved, say): views that keep a flight level (the route profile) are
 * told only when the answer flips.
 */
export function noteFlightLevelRuleChange() {
  const now = heightsArePressure();
  if (now === shown) return;
  shown = now;
  for (const listener of listeners) listener(now);
}

/**
 * Calls `listener` each time the rule's answer flips.
 * @param {(pressure: boolean) => void} listener
 * @returns {() => void} Stops the calls.
 */
export function onFlightLevelRuleChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
