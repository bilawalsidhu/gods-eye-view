// Which AIS feed Live Vessels reads.
//
// AISStream stops on 31 Dec 2026 and issues no new keys, so the vessel proxy
// takes its feed from the AIS_PROVIDER setting:
//
//   digitraffic  Finland and the Baltic, keyless (the default)
//   openwaters   a worldwide aggregate over an AISStream-compatible socket;
//                needs a token and a bounding box inside the plan's area cap
//   aisstream    kept until it shuts down; chosen by default until then while
//                an AISSTREAM_API_KEY is present
//
// Pure: it reads the environment and time it is given and returns the decision, so a
// bad setting is reported as a configuration error rather than guessed at.

export const OPENWATERS_URL = 'wss://ais.openwaters.io/v0/stream';

/** AISStream's last day is 31 Dec 2026 UTC; from here a key no longer picks it. */
export const AISSTREAM_SHUTDOWN_MS = Date.UTC(2027, 0, 1);

/** Open Waters' personal token allows 400 sq degrees; a plan can raise it. */
export const OPENWATERS_DEFAULT_MAX_AREA_SQ_DEG = 400;

const PROVIDER_IDS = ['digitraffic', 'openwaters', 'aisstream'];

/**
 * Area of AISStream-style boxes, `[[lat, lon], [lat, lon]]` corners in either
 * order, in square degrees. Boxes are summed, not merged: the cap is on what
 * is subscribed to.
 * @param {number[][][]} boxes
 */
export function boundingBoxAreaSqDeg(boxes) {
  return boxes.reduce(
    (total, [[lat1, lon1], [lat2, lon2]]) =>
      total + Math.abs(lat2 - lat1) * Math.abs(lon2 - lon1),
    0,
  );
}

/**
 * Read OPENWATERS_BOUNDING_BOXES strictly. Unlike AISSTREAM_BOUNDING_BOXES it
 * has no worldwide default to fall back to, so a bad value is an error.
 * @returns {{boxes: number[][][]}|{error: string}}
 */
function readOpenWatersBoxes(raw) {
  const setting = 'OPENWATERS_BOUNDING_BOXES';
  const hint = `${setting} is JSON like [[[59,10],[61,12]]]: corners as [lat,lon].`;
  if (!String(raw ?? '').trim()) {
    return {
      error: `${setting} is not set. Open Waters does not allow a worldwide box; name the area to show. ${hint}`,
    };
  }
  let boxes;
  try {
    boxes = JSON.parse(raw);
  } catch {
    return { error: `${setting} is not valid JSON. ${hint}` };
  }
  const corner = (value) =>
    Array.isArray(value) &&
    value.length === 2 &&
    value.every((part) => typeof part === 'number' && Number.isFinite(part)) &&
    Math.abs(value[0]) <= 90 &&
    Math.abs(value[1]) <= 180;
  const valid =
    Array.isArray(boxes) &&
    boxes.length > 0 &&
    boxes.every(
      (box) => Array.isArray(box) && box.length === 2 && box.every(corner),
    );
  return valid ? { boxes } : { error: `${setting} has no usable box. ${hint}` };
}

function openWatersProvider(env) {
  const base = {
    id: 'openwaters',
    label: 'Open Waters',
    regional: false,
    url: env.OPENWATERS_URL || OPENWATERS_URL,
  };
  const token = String(env.OPENWATERS_API_TOKEN ?? '').trim();
  if (!token) {
    return {
      ...base,
      configError:
        'OPENWATERS_API_TOKEN is not set. Create a free personal token at openwaters.io.',
    };
  }
  const capSetting = String(env.OPENWATERS_MAX_AREA_SQ_DEG ?? '').trim();
  const cap = capSetting
    ? Number(capSetting)
    : OPENWATERS_DEFAULT_MAX_AREA_SQ_DEG;
  if (!(Number.isFinite(cap) && cap > 0)) {
    return {
      ...base,
      configError: `OPENWATERS_MAX_AREA_SQ_DEG must be a positive number, not "${capSetting}".`,
    };
  }
  const read = readOpenWatersBoxes(env.OPENWATERS_BOUNDING_BOXES);
  if (read.error) return { ...base, configError: read.error };
  const area = Math.round(boundingBoxAreaSqDeg(read.boxes) * 10) / 10;
  if (area > cap) {
    return {
      ...base,
      configError: `Open Waters boxes cover ${area} sq degrees, over the ${cap} sq degrees the token allows. Narrow OPENWATERS_BOUNDING_BOXES.`,
    };
  }
  return {
    ...base,
    configError: null,
    apiKey: token,
    boundingBoxes: read.boxes,
  };
}

/**
 * Decide the provider from the environment.
 * @param {Record<string, string|undefined>} [env]
 * @param {number} [now] Wall time (ms).
 * @returns {{id: 'digitraffic'|'openwaters'|'aisstream'|null, label: string,
 *   regional: boolean, configError: string|null, url?: string, apiKey?: string,
 *   boundingBoxes?: number[][][]}} `id` is null only when AIS_PROVIDER names
 *   nothing known; `configError` then says why nothing connects.
 */
export function resolveAisProvider(env = process.env, now = Date.now()) {
  const chosen = String(env.AIS_PROVIDER ?? '')
    .trim()
    .toLowerCase();
  const id =
    !chosen || chosen === 'auto'
      ? env.AISSTREAM_API_KEY && now < AISSTREAM_SHUTDOWN_MS
        ? 'aisstream'
        : 'digitraffic'
      : chosen;
  if (!PROVIDER_IDS.includes(id)) {
    return {
      id: null,
      label: 'AIS',
      regional: false,
      configError: `AIS_PROVIDER "${env.AIS_PROVIDER}" is not one of ${PROVIDER_IDS.join(', ')}.`,
    };
  }
  if (id === 'openwaters') return openWatersProvider(env);
  return id === 'digitraffic'
    ? { id, label: 'Digitraffic', regional: true, configError: null }
    : { id, label: 'AISStream', regional: false, configError: null };
}
