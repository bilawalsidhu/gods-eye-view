/**
 * The fires by power, the strongest first, those of one power in the order
 * given: `[...fires].sort((a, b) => b.frp - a.frp)`, but only their powers
 * are sorted, as numbers. A day's fires (some 100,000) sorted by a comparator
 * hold a frame for about 70 ms.
 * @param {Array<{frp: number}>} fires - Fires, every power a finite number.
 * @returns {Array<Object>} A new array of the same fires.
 */
export function firesByPower(fires) {
  const count = fires.length;
  const powers = new Float64Array(count);
  // Zero is added so that -0 and 0, equal to a comparator, are one power.
  for (let i = 0; i < count; i++) powers[i] = fires[i].frp + 0;
  powers.sort();
  // Each different power, ascending, and where its next fire goes.
  const places = new Int32Array(count);
  let different = 0;
  for (let i = 0; i < count;) {
    const power = powers[i];
    let end = i + 1;
    while (end < count && powers[end] === power) end++;
    powers[different] = power;
    places[different++] = count - end;
    i = end;
  }
  const sorted = new Array(count);
  for (let i = 0; i < count; i++) {
    const fire = fires[i];
    const power = fire.frp;
    let low = 0;
    let high = different - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (powers[middle] < power) low = middle + 1;
      else high = middle;
    }
    sorted[places[low]++] = fire;
  }
  return sorted;
}
