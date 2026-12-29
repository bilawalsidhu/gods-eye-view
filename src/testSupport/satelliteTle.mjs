/** Owned synthetic catalog TLE fixture helper for satellite tests; never live requests. */
export function satelliteTle(id, invalid = false) {
  const motion = invalid ? ' 0.00000000' : '15.48899044';
  return `OWNED ORBIT FIXTURE ${id}\n1 ${id}U 98067A   26289.78971908  .00007803  00000+0  15012-3 0  9995\n2 ${id}  51.6326  58.3278 0006748 271.9059  88.1156 ${motion}590607`;
}
