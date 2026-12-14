/**
 * Google's encoded polyline at Valhalla's precision (1e6), for route fixtures:
 * `[lon, lat]` points in, the `shape` string a Valhalla leg carries out.
 * @param {Array<[number, number]>} points
 * @returns {string}
 */
export function encodePolyline6(points) {
  let out = '';
  let lastLat = 0;
  let lastLon = 0;
  const encode = (value) => {
    let v = value < 0 ? ~(value << 1) : value << 1;
    while (v >= 0x20) {
      out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
      v >>= 5;
    }
    out += String.fromCharCode(v + 63);
  };
  for (const [lon, lat] of points) {
    const la = Math.round(lat * 1e6);
    const lo = Math.round(lon * 1e6);
    encode(la - lastLat);
    encode(lo - lastLon);
    lastLat = la;
    lastLon = lo;
  }
  return out;
}

/**
 * A Valhalla `/route` answer: one leg along `points`, `length` km and `time`
 * s, with `maneuvers` (each `{type, street_names?, length, time,
 * begin_shape_index}`).
 */
export function valhallaAnswer(
  points,
  { length = 0.1236, time = 80.2, maneuvers = [] } = {},
) {
  return {
    trip: {
      status: 0,
      status_message: 'Found route between points',
      units: 'kilometers',
      summary: { length, time },
      legs: [
        {
          shape: encodePolyline6(points),
          summary: { length, time },
          maneuvers,
        },
      ],
    },
  };
}
