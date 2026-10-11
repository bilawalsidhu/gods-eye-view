/** US EPA air quality index bands, by their upper bound. */
export const AQI_BANDS = Object.freeze([
  { max: 50, label: 'Good', color: '#00e400' },
  { max: 100, label: 'Moderate', color: '#ffff00' },
  { max: 150, label: 'Unhealthy for sensitive groups', color: '#ff7e00' },
  { max: 200, label: 'Unhealthy', color: '#ff0000' },
  { max: 300, label: 'Very unhealthy', color: '#8f3f97' },
  { max: Infinity, label: 'Hazardous', color: '#7e0023' },
]);
export const AIR_QUALITY_MAX_POINTS = 80;
const GRID_STEPS_DEG = Object.freeze([0.25, 0.5, 1, 2, 5, 10, 20, 30]);
const MAX_LATITUDE = 80;

/** Index of the EPA band an AQI value falls in, or -1 when unknown. */
export function aqiBandIndex(aqi) {
  if (!Number.isFinite(aqi) || aqi < 0) return -1;
  return AQI_BANDS.findIndex((band) => aqi <= band.max);
}

/**
 * Sample points on a fixed world lattice covering a view rectangle.
 *
 * The lattice step is the finest that keeps the rectangle within
 * `AIR_QUALITY_MAX_POINTS`, and points sit on multiples of the step, so
 * nearby views ask for the same points and reuse cached answers. With no
 * rectangle (the whole globe in view) the coarsest lattice is used worldwide.
 * @param {number[]|null} rectangle [west, south, east, north] in degrees.
 * @returns {{stepDeg: number, points: Array<{lat: number, lon: number}>}}
 */
export function airQualityGrid(rectangle) {
  let [west, south, east, north] = Array.isArray(rectangle)
    ? rectangle
    : [-180, -MAX_LATITUDE, 180, MAX_LATITUDE];
  if (
    ![west, south, east, north].every(Number.isFinite) ||
    !(west < east) ||
    !(south < north)
  )
    [west, south, east, north] = [-180, -MAX_LATITUDE, 180, MAX_LATITUDE];
  south = Math.max(south, -MAX_LATITUDE);
  north = Math.min(north, MAX_LATITUDE);
  west = Math.max(west, -180);
  east = Math.min(east, 180);
  for (const stepDeg of GRID_STEPS_DEG) {
    const points = [];
    for (
      let lat = Math.ceil(south / stepDeg) * stepDeg;
      lat <= north && points.length <= AIR_QUALITY_MAX_POINTS;
      lat += stepDeg
    )
      for (
        let lon = Math.ceil(west / stepDeg) * stepDeg;
        lon <= east && lon < 180 && points.length <= AIR_QUALITY_MAX_POINTS;
        lon += stepDeg
      )
        points.push({
          lat: Number(lat.toFixed(2)),
          lon: Number(lon.toFixed(2)),
        });
    if (points.length && points.length <= AIR_QUALITY_MAX_POINTS)
      return { stepDeg, points };
  }
  return { stepDeg: 30, points: [] };
}

const reading = (value) =>
  Number.isFinite(value) && value >= 0 ? value : null;

/**
 * Pair an Open-Meteo air quality response with the points that were asked
 * for. The service answers in request order, with a single object for a
 * single point. Returns null when the shape or count does not match; a point
 * with no index value (open ocean far from the model grid, for example) is
 * kept with nulls.
 * @param {unknown} payload
 * @param {Array<{lat: number, lon: number}>} points
 * @returns {Array<object>|null}
 */
export function normalizeAirQuality(payload, points) {
  const list = Array.isArray(payload) ? payload : [payload];
  if (list.length !== points.length) return null;
  const rows = [];
  for (const [index, entry] of list.entries()) {
    const current = entry?.current;
    if (!current || typeof current !== 'object') return null;
    const { lat, lon } = points[index];
    const usAqi = reading(current.us_aqi);
    rows.push({
      stableId: `${lat},${lon}`,
      lat,
      lon,
      usAqi,
      band: aqiBandIndex(usAqi),
      pm25: reading(current.pm2_5),
      pm10: reading(current.pm10),
      ozone: reading(current.ozone),
      timeMs: Number.isFinite(current.time) ? current.time * 1000 : null,
    });
  }
  return rows;
}
