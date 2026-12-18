

const PROFILE_BY_STYLE = {
  surveillance: 'mono',
  thermal: 'mono',
  noir: 'mono',
  retro: 'crt',
};

const DOT_STYLE = {
  mono: {
    jam: { rgba: [255, 255, 255, 0.95], sizeDelta: 3, outline: { rgba: [0, 0, 0, 0.9], width: 2 } },
    slow: { rgba: [255, 255, 255, 0.9], sizeDelta: 1, outline: { rgba: [0, 0, 0, 0.85], width: 1 } },
    free: { rgba: [255, 255, 255, 0.85], sizeDelta: 0, outline: { rgba: [0, 0, 0, 0.8], width: 1 } },
  },
  crt: {
    jam: { rgba: [255, 59, 48, 0.95], sizeDelta: 3, outline: { rgba: [0, 0, 0, 0.9], width: 2 } },
    slow: { rgba: [255, 179, 0, 0.92], sizeDelta: 2, outline: { rgba: [0, 0, 0, 0.85], width: 1 } },
    free: { rgba: [0, 255, 102, 0.9], sizeDelta: 1, outline: null },
  },
};

/**
 * Classify a StyleManager preset name into a traffic styling profile.
 * @param {string|null|undefined} styleName - Active style (e.g. 'surveillance').
 * @returns {'normal'|'mono'|'crt'} Styling profile; unknown → 'normal'.
 */
export function trafficStyleProfile(styleName) {
  return PROFILE_BY_STYLE[styleName] || 'normal';
}

/**
 * Preset dot color for a congestion bucket, or null to keep the shipped
 * FLOW_BUCKET_COLORS value. Null/'sim' buckets always return null.
 * @param {string|null|undefined} styleName - Active style name.
 * @param {'free'|'slow'|'jam'|'sim'|null|undefined} bucket - Flow bucket.
 * @returns {number[]|null} [r,g,b,a] with rgb 0–255, alpha 0–1, or null.
 */
export function presetDotRgba(styleName, bucket) {
  const entry = DOT_STYLE[trafficStyleProfile(styleName)]?.[bucket];
  return entry ? entry.rgba : null;
}

/**
 * Pixel-size delta a preset adds on top of the shipped dot sizing.
 * @param {string|null|undefined} styleName - Active style name.
 * @param {'free'|'slow'|'jam'|'sim'|null|undefined} bucket - Flow bucket.
 * @returns {number} Pixels to add (0 under the normal profile / sim dots).
 */
export function presetSizeDelta(styleName, bucket) {
  const entry = DOT_STYLE[trafficStyleProfile(styleName)]?.[bucket];
  return entry ? entry.sizeDelta : 0;
}

/**
 * Dark halo for a preset dot, or null for none. Why: NVG auto-gain pushes
 * the whole scene near saturation, so a bright dot has almost no contrast
 * against a bright road — a dark outline restores LOCAL contrast, which
 * every luma-mapping shader preserves. Null under the normal profile and
 * for sim dots (shipped dots never draw outlines).
 * @param {string|null|undefined} styleName - Active style name.
 * @param {'free'|'slow'|'jam'|'sim'|null|undefined} bucket - Flow bucket.
 * @returns {{rgba:number[], width:number}|null} Outline spec or null.
 */
export function presetDotOutline(styleName, bucket) {
  const entry = DOT_STYLE[trafficStyleProfile(styleName)]?.[bucket];
  return entry?.outline || null;
}

/**
 * Detection-overlay tier key for a traffic contact's flow bucket. The
 * detection canvas composites ABOVE the post-FX chain, so tier colors are
 * literal screen RGB in every preset — the brackets carry the congestion
 * classification the in-scene dots can no longer encode under mono
 * presets. Per-theme colors live in detection.js THEME_MAP `tiers`
 * (veh_jam / veh_slow / veh_free / veh_nodata).
 *
 * Callers pass 'sim' for LIVE-mode roads TomTom has no data for; in
 * keyless mode they must pass null so contacts keep the stock 'vehicle'
 * tier — the keyless experience stays byte-identical.
 *
 * @param {'free'|'slow'|'jam'|'sim'|null|undefined} bucket - Flow bucket.
 * @returns {string|null} Tier key, or null (no override → stock 'vehicle').
 */
export function trafficBucketTier(bucket) {
  if (bucket === 'free' || bucket === 'slow' || bucket === 'jam') return `veh_${bucket}`;
  if (bucket === 'sim') return 'veh_nodata';
  return null;
}
