/** USGS aviation colour codes, lowest concern first. */
export const VOLCANO_COLOR_CODES = Object.freeze([
  'GREEN',
  'YELLOW',
  'ORANGE',
  'RED',
]);
/** USGS ground-based alert levels, lowest concern first. */
export const VOLCANO_ALERT_LEVELS = Object.freeze([
  'NORMAL',
  'ADVISORY',
  'WATCH',
  'WARNING',
]);

const text = (value) => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed || null;
};
const httpsUrl = (value) => {
  try {
    const url = new URL(String(value ?? ''));
    return url.protocol === 'https:' && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
};
const member = (list, value) => {
  const upper = String(value ?? '')
    .trim()
    .toUpperCase();
  return list.includes(upper) ? upper : null;
};

/**
 * Join the USGS volcano catalogue with its current notices.
 *
 * The catalogue (`getUSVolcanoes`) carries positions; the monitored list
 * (`getMonitoredVolcanoes`) carries each monitored volcano's current alert
 * level and aviation colour code. A volcano absent from the monitored list, or
 * listed as UNASSIGNED, has a null status: USGS does not monitor it closely
 * enough to assign one, which is not the same as NORMAL.
 *
 * Returns null when either payload is malformed, so the last good snapshot is
 * kept instead of being replaced by a partial one.
 * @param {unknown} catalogue Parsed `getUSVolcanoes` response.
 * @param {unknown} monitored Parsed `getMonitoredVolcanoes` response.
 * @returns {Array<object>|null}
 */
export function normalizeVolcanoSnapshot(catalogue, monitored) {
  if (!Array.isArray(catalogue) || !Array.isArray(monitored)) return null;
  const status = new Map();
  for (const notice of monitored) {
    if (!notice || typeof notice !== 'object') return null;
    const vnum = text(String(notice.vnum ?? ''));
    if (!vnum) continue;
    const sentS = Number(notice.sent_unixtime);
    status.set(vnum, {
      alertLevel: member(VOLCANO_ALERT_LEVELS, notice.alert_level),
      colorCode: member(VOLCANO_COLOR_CODES, notice.color_code),
      noticeUrl: httpsUrl(notice.notice_url),
      noticeTimeMs: Number.isFinite(sentS) && sentS > 0 ? sentS * 1000 : null,
    });
  }
  const rows = [];
  const ids = new Set();
  for (const volcano of catalogue) {
    if (!volcano || typeof volcano !== 'object') return null;
    const vnum = text(String(volcano.vnum ?? ''));
    const name = text(volcano.volcano_name);
    const lat = volcano.latitude;
    const lon = volcano.longitude;
    // A row without identity or position cannot be drawn; skip it rather than
    // discard a catalogue that is otherwise sound.
    if (
      !vnum ||
      !name ||
      !Number.isFinite(lat) ||
      Math.abs(lat) > 90 ||
      !Number.isFinite(lon) ||
      Math.abs(lon) > 180
    )
      continue;
    if (ids.has(vnum)) return null;
    ids.add(vnum);
    const current = status.get(vnum);
    rows.push({
      stableId: vnum,
      vnum,
      name,
      lat,
      lon,
      elevationM: Number.isFinite(volcano.elevation_meters)
        ? volcano.elevation_meters
        : null,
      region: text(volcano.region),
      observatory: text(volcano.obs_fullname),
      threat: text(volcano.nvews_threat),
      url: httpsUrl(volcano.volcano_url),
      monitored: Boolean(current),
      alertLevel: current?.alertLevel ?? null,
      colorCode: current?.colorCode ?? null,
      noticeUrl: current?.noticeUrl ?? null,
      noticeTimeMs: current?.noticeTimeMs ?? null,
    });
  }
  return rows;
}

/** 0 for unassigned or normal; 1-3 for advisory, watch, warning. */
export function volcanoConcern(row) {
  return Math.max(
    0,
    VOLCANO_ALERT_LEVELS.indexOf(row?.alertLevel),
    VOLCANO_COLOR_CODES.indexOf(row?.colorCode),
  );
}
