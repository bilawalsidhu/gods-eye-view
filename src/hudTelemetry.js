/**
 * @module hudTelemetry
 * @description Pure, deterministic Keyhole HUD formatting and kinetic telemetry
 * math (strictly <= 44 chars/line, zero DOM, zero Cesium, zero LLM calls).
 *
 * Top-Left Keyhole HUD (Two-Tone Header + 2-Line Amber-Ruled Telemetry):
 * - Header (1 nowrap two-tone line, <= 44 chars):
 *   `ALL-SOURCE // OSINT` (Open Core default: amber + bright white) or
 *   `<TIER> // @HANDLE` (Hosted identity override: amber tier + bright white handle)
 * - Body Line 1 ($0 Local Geography, 1 nowrap line, <= 44 chars):
 *   `SAN FRANCISCO, US · NORTH AMERICA` or `NORTH PACIFIC · OFF SAN FRANCISCO`
 * - Body Line 2 (Priority-ordered live telemetry, 1 nowrap line, <= 44 chars):
 *   1. Target Lock (actively following): `▲ LOCK <CALLSIGN> · AZM <000°> · RNG <DIST>`
 *   2. Kinetic Turret (moving/panning):  `▸ <CH> · SLEW <N>°/S · AZM <000°> · RNG <DIST>`
 *   3. Multi-INT Fusion Bus (settled):   `▸ FUSION: ADS-B · AIS · SGP4 · Δ 01S`
 *      or 0 layers:                      `▸ BUS: 3D-TILES EO · PASSIVE COLLECT`
 *      or degraded/syncing:              `▸ FUSION: ADS-B · AIS +2 · AIS DEGRADED`
 *      or not updating (its data's age): `▸ FUSION: ADS-B · AIS +2 · AIS 3M AGO`
 */
import { toDegrees } from './geo/index.js';
import {
  FEED_STATE_SEVERITY,
  feedProvenanceEnvelope,
  layerSnapshots,
  provenanceTag,
} from './data/layerSnapshot.js';
import { hypot3 } from './geo/vector.js';
import { ageUnit } from './time/ageUnit.js';

/** Hard character budget per Top-Left Keyhole HUD line. */
export const HUD_MAX_LINE_CHARS = 44;

/** Default Open Core two-tone identity parts (amber tier + bright white tag). */
export const DEFAULT_CORE_IDENTITY = Object.freeze({
  tier: 'ALL-SOURCE',
  handle: 'OSINT',
});

/** Default combined header string for Open Core OSS. */
export const DEFAULT_CORE_CLEARANCE = `${DEFAULT_CORE_IDENTITY.tier} // ${DEFAULT_CORE_IDENTITY.handle}`;

/** Deterministic 1:1 protocol codes for data layers on the Fusion Bus. */
export const LAYER_PROTOCOL_CODES = Object.freeze({
  flights: 'ADS-B',
  military: 'MIL',
  'ais-live-vessels': 'AIS',
  satellites: 'SGP4',
  cctv: 'CCTV',
  'local-firms': 'FIRMS',
  'fire-perimeters': 'WFIGS',
  'gnss-integrity': 'GNSS',
  earthquakes: 'USGS',
  'weather-radar': 'WX',
  'weather-satellite': 'GOES',
  'weather-lightning': 'GLM',
  'weather-cyclones': 'NHC',
  wind: 'WIND',
  'air-quality': 'AQI',
  radio: 'SDR',
  'local-adsb': 'RTL-RX',
  transit: 'GTFS',
  rail: 'RAIL',
  bikeshare: 'GBFS',
  traffic: 'TRAF',
  'telegeography-submarine-cables': 'CABLES',
  'rocket-launches': 'LAUNCH',
  'military-installations': 'BASES',
  'military-awareness': 'CTX',
  'local-datacenters': 'DC',
  'local-dams': 'DAMS',
  'osm-places': 'OSM',
  'recent-imagery': 'SATIMG',
  'drone-airspace': 'NOTAM',
  'us-tfr': 'TFR',
  'wildlife-sightings': 'BIO',
  's2-ghostmaps': 'S2',
  news: 'NEWS',
  shipwrecks: 'WRECKS',
  directions: 'ROUTE',
  'alpr-cameras': 'ALPR',
  'street-level': 'STVIEW',
  'sea-marks': 'NAVAID',
  'ski-pistes': 'PISTE',
});

const STYLE_CHANNEL_CODES = Object.freeze({
  thermal: 'FLIR',
  surveillance: 'NVG',
  retro: 'CRT',
  noir: 'NOIR',
  anime: 'ANIME',
});

const FEED_STATUS_TOKENS = Object.freeze({
  degraded: { full: 'DEGRADED', short: 'DEGR' },
  partial: { full: 'PARTIAL', short: 'PART' },
  fallback: { full: 'FALLBACK', short: 'FALLBK' },
  unavailable: { full: 'OFFLINE', short: 'OFF' },
  loading: { full: 'SYNC', short: 'SYNC' },
});

/**
 * A feed that stopped updating, as its data's age: `3M AGO`, short `3M`
 * (`45S`, `5H`, `2D`); `CACHED` when the age is not known.
 * @param {number|null|undefined} ageSec
 * @returns {{full: string, short: string}}
 */
export function staleAgeToken(ageSec) {
  const age = ageUnit(Number.isFinite(ageSec) ? ageSec * 1000 : Number.NaN);
  if (!age) return { full: 'CACHED', short: 'CACHED' };
  const short = `${age.count}${age.unit.toUpperCase()}`;
  return { full: `${short} AGO`, short };
}

const CLEARANCE_PREFIX = 'CLEARANCE: ';
const MAX_FUSION_TAGS = 3;

/**
 * Resolve a deterministic uppercase protocol code for a layer row/snapshot.
 * @param {{ id?: string|null, name?: string|null }|string|null|undefined} layer
 * @returns {string}
 */
export function layerProtocolCode(layer) {
  const id =
    typeof layer === 'string'
      ? layer.trim().toLowerCase()
      : String(layer?.id ?? '')
          .trim()
          .toLowerCase();
  if (id && Object.hasOwn(LAYER_PROTOCOL_CODES, id)) {
    return LAYER_PROTOCOL_CODES[id];
  }
  const fallback = String(
    (typeof layer === 'object' ? layer?.id || layer?.name : layer) || 'FEED',
  )
    .toUpperCase()
    .replace(/[^A-Z0-9-]+/g, '')
    .slice(0, 6);
  return fallback || 'FEED';
}

/**
 * Split a HUD identity into two-tone header parts `{ tier, handle }` within
 * {@link HUD_MAX_LINE_CHARS} (`tier` rendered in amber, `handle` in crisp white
 * after `//`). Preserves the tier and `@HANDLE`, trimming extra standing
 * ribbons first if an override would otherwise exceed 44 characters.
 * @param {{ classification?: string|null, system?: string|null }|null|undefined} identity
 * @returns {{ tier: string, handle: string|null }}
 */
export function formatHudIdentityParts(identity) {
  const rawClass =
    typeof identity?.classification === 'string'
      ? identity.classification.trim().replace(/\s+/g, ' ').toUpperCase()
      : '';
  const rawSystem =
    typeof identity?.system === 'string'
      ? identity.system.trim().replace(/\s+/g, ' ').toUpperCase()
      : '';

  if (!rawClass) return { ...DEFAULT_CORE_IDENTITY };

  const withoutPrefix = rawClass.startsWith(CLEARANCE_PREFIX)
    ? rawClass.slice(CLEARANCE_PREFIX.length).trim()
    : rawClass;
  if (!withoutPrefix) return { ...DEFAULT_CORE_IDENTITY };

  const segments = withoutPrefix
    .split(/\s*\/\/\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (segments.length === 0) return { ...DEFAULT_CORE_IDENTITY };

  // Determine the bright-white secondary token (`@HANDLE` or explicit `system`).
  const last = segments[segments.length - 1];
  let handleText = null;
  let headSegments = segments;

  if (rawSystem) {
    handleText = rawSystem;
    if (segments.length > 1 && last === rawSystem) {
      headSegments = segments.slice(0, -1);
    }
  } else if (segments.length > 1 && last.startsWith('@')) {
    handleText = last;
    headSegments = segments.slice(0, -1);
  } else if (segments.length === 2 && !rawSystem) {
    // e.g. `ALL-SOURCE // OSINT` passed as a single string
    handleText = segments[1];
    headSegments = [segments[0]];
  }

  const baseTier = headSegments[0];
  const ribbons = headSegments.slice(1);
  const sep = ' // ';

  const buildTier = (keptRibbons) =>
    keptRibbons.length > 0
      ? `${baseTier} // ${keptRibbons.join(' // ')}`
      : baseTier;
  const totalLen = (t, h) => (h ? t.length + sep.length + h.length : t.length);

  let kept = [...ribbons];
  let tier = buildTier(kept);

  while (totalLen(tier, handleText) > HUD_MAX_LINE_CHARS && kept.length > 0) {
    kept.pop();
    tier = buildTier(kept);
  }

  if (handleText && totalLen(tier, handleText) > HUD_MAX_LINE_CHARS) {
    const budget = HUD_MAX_LINE_CHARS - tier.length - sep.length;
    if (budget >= 2) {
      handleText = handleText.slice(0, budget).trimEnd();
    } else {
      handleText = null;
    }
  }

  if (tier.length > HUD_MAX_LINE_CHARS) {
    tier = tier.slice(0, HUD_MAX_LINE_CHARS).trimEnd();
  }

  return { tier, handle: handleText };
}

/**
 * Format the combined single-line header string (`<TIER> // <HANDLE>` or `<TIER>`),
 * guaranteed <= {@link HUD_MAX_LINE_CHARS}.
 * @param {{ classification?: string|null, system?: string|null }|null|undefined} identity
 * @returns {string}
 */
export function formatHudClearanceLine(identity) {
  const { tier, handle } = formatHudIdentityParts(identity);
  return handle ? `${tier} // ${handle}` : tier;
}

/**
 * Active imaging/optical channel code for the Kinetic Turret readout.
 * Non-normal visual shaders take precedence over the underlying basemap.
 * @param {string|null|undefined} styleName
 * @param {string|null|undefined} mapStackId
 * @returns {string}
 */
export function formatChannelCode(styleName, mapStackId) {
  const styleKey = String(styleName || 'normal').toLowerCase();
  if (Object.hasOwn(STYLE_CHANNEL_CODES, styleKey)) {
    return STYLE_CHANNEL_CODES[styleKey];
  }
  const stackKey = String(mapStackId || 'photoreal').toLowerCase();
  if (stackKey === 'osm') return 'EO-MAP';
  if (
    stackKey === 'esri-imagery' ||
    stackKey === 'bing-aerial' ||
    stackKey === 'bing-labels'
  ) {
    return 'EO-SAT';
  }
  return 'EO-3D';
}

/**
 * Passive basemap label shown when 0 overlay layers are enabled.
 * @param {string|null|undefined} styleName
 * @param {string|null|undefined} mapStackId
 * @returns {string}
 */
export function formatPassiveBasemapCode(styleName, mapStackId) {
  const styleKey = String(styleName || 'normal').toLowerCase();
  const stackKey = String(mapStackId || 'photoreal').toLowerCase();
  let base = '3D-TILES';
  if (stackKey === 'osm') base = 'MAP-TILES';
  else if (
    stackKey === 'esri-imagery' ||
    stackKey === 'bing-aerial' ||
    stackKey === 'bing-labels'
  ) {
    base = 'SAT-TILES';
  }
  if (Object.hasOwn(STYLE_CHANNEL_CODES, styleKey)) {
    return `${base} ${STYLE_CHANNEL_CODES[styleKey]}`;
  }
  return base === '3D-TILES' ? `${base} EO` : base;
}

/**
 * Format camera heading (radians) as zero-padded 3-digit azimuth (`000°`–`359°`).
 * @param {number|null|undefined} headingRad
 * @returns {string}
 */
export function formatAzimuthDeg(headingRad) {
  if (!Number.isFinite(headingRad)) return '---°';
  const deg = ((Math.round(toDegrees(headingRad)) % 360) + 360) % 360;
  return `${String(deg).padStart(3, '0')}°`;
}

/**
 * 3D Euclidean slant distance (metres) between two non-zero ECEF points.
 * Returns null if either point is missing, non-finite, or the origin sentinel.
 * @param {{ x: number, y: number, z: number }|null|undefined} a
 * @param {{ x: number, y: number, z: number }|null|undefined} b
 * @returns {number|null}
 */
export function euclideanDistanceM(a, b) {
  if (!a || !b) return null;
  const coords = [a.x, a.y, a.z, b.x, b.y, b.z];
  if (!coords.every(Number.isFinite)) return null;
  const magA = a.x * a.x + a.y * a.y + a.z * a.z;
  const magB = b.x * b.x + b.y * b.y + b.z * b.z;
  if (magA === 0 || magB === 0) return null;
  return hypot3(a.x - b.x, a.y - b.y, a.z - b.z);
}

/**
 * Format a 3D slant range in metres (`420M`, `1.8KM`, `14.2KM`, `412KM`).
 * @param {number|null|undefined} meters
 * @param {{ compact?: boolean }} [options]
 * @returns {string}
 */
export function formatSlantRange(meters, { compact = false } = {}) {
  if (!Number.isFinite(meters) || meters < 0) return '—';
  if (meters < 1000) return `${Math.round(meters)}M`;
  const km = meters / 1000;
  if (!compact && km < 100) return `${km.toFixed(1)}KM`;
  return `${Math.round(km)}KM`;
}

/**
 * Sanitize a tracked entity callsign/name for the single-line Target Lock readout.
 * @param {string|null|undefined} raw
 * @returns {string}
 */
export function sanitizeTargetLabel(raw) {
  const firstSegment = String(raw || '')
    .split(/[·\n]/)[0]
    .trim();
  const cleaned = firstSegment
    .toUpperCase()
    .replace(/[^A-Z0-9 ._\-/]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || 'TARGET';
}

/**
 * Fit a sanitized target label into `budget` characters without clipping
 * awkwardly mid-token (e.g. `WORLDVIEW-3 (WV-3)` -> `WORLDVIEW-3`, not
 * `WORLDVIEW-3 WV` or `WORLDVIEW-3 W`).
 * @param {string|null|undefined} raw
 * @param {string} cleanName
 * @param {number} budget
 * @returns {string}
 */
function fitTargetLabel(raw, cleanName, budget) {
  const maxChars = Math.max(1, budget);
  if (cleanName.length <= maxChars) return cleanName;
  const firstSegment = String(raw || '')
    .split(/[·\n]/)[0]
    .trim();
  const withoutParens = firstSegment.replace(/\s*\([^)]*\)/g, '').trim();
  const candidate =
    withoutParens && withoutParens !== firstSegment
      ? sanitizeTargetLabel(withoutParens)
      : cleanName;
  if (candidate.length <= maxChars) return candidate;
  const wordBoundary = candidate.lastIndexOf(' ', maxChars);
  if (wordBoundary >= 3) {
    const trimmed = candidate
      .slice(0, wordBoundary)
      .replace(/[\s\-/.:_]+$/, '');
    if (trimmed.length >= 3) return trimmed;
  }
  return (
    candidate
      .slice(0, maxChars)
      .replace(/[\s\-/.:_]+$/, '')
      .trimEnd() || 'TARGET'
  );
}

/**
 * Format Line 2 while actively following/tracking an entity.
 * Guaranteed <= 44 chars: `▲ LOCK <CALLSIGN> · AZM <000°> · RNG <DIST>`.
 * @param {{ targetName?: string|null, headingRad?: number|null, rangeM?: number|null }} params
 * @returns {string}
 */
export function formatHudLockLine({
  targetName = null,
  headingRad = null,
  rangeM = null,
} = {}) {
  const azm = formatAzimuthDeg(headingRad);
  const cleanName = sanitizeTargetLabel(targetName);
  const prefix = '▲ LOCK ';
  let suffix = ` · AZM ${azm} · RNG ${formatSlantRange(rangeM)}`;
  let budget = HUD_MAX_LINE_CHARS - prefix.length - suffix.length;
  if (cleanName.length > budget) {
    suffix = ` · AZM ${azm} · RNG ${formatSlantRange(rangeM, { compact: true })}`;
    budget = HUD_MAX_LINE_CHARS - prefix.length - suffix.length;
  }
  const name = fitTargetLabel(targetName, cleanName, budget);
  return `${prefix}${name}${suffix}`;
}

/**
 * Format Line 2 while the camera is slewing/panning/diving.
 * Guaranteed <= 44 chars: `▸ <CH> · SLEW <N>°/S · AZM <000°> · RNG <DIST>`.
 * Shows `LIMB` when pitched above the horizon (`limb: true`).
 * @param {{
 *   styleName?: string|null,
 *   mapStackId?: string|null,
 *   slewDegPerSec?: number|null,
 *   headingRad?: number|null,
 *   rangeM?: number|null,
 *   limb?: boolean,
 * }} params
 * @returns {string}
 */
export function formatHudSlewLine({
  styleName = 'normal',
  mapStackId = 'photoreal',
  slewDegPerSec = 0,
  headingRad = null,
  rangeM = null,
  limb = false,
} = {}) {
  const ch = formatChannelCode(styleName, mapStackId);
  const slew = Number.isFinite(slewDegPerSec)
    ? Math.min(999, Math.max(0, Math.round(slewDegPerSec)))
    : 0;
  const azm = formatAzimuthDeg(headingRad);
  const rngPart = limb ? 'LIMB' : `RNG ${formatSlantRange(rangeM)}`;

  const full = `▸ ${ch} · SLEW ${slew}°/S · AZM ${azm} · ${rngPart}`;
  if (full.length <= HUD_MAX_LINE_CHARS) return full;

  if (!limb) {
    const compactRng = `RNG ${formatSlantRange(rangeM, { compact: true })}`;
    const medium = `▸ ${ch} · SLEW ${slew}°/S · AZM ${azm} · ${compactRng}`;
    if (medium.length <= HUD_MAX_LINE_CHARS) return medium;
    const tight = `▸ ${ch} · ${slew}°/S · AZM ${azm} · ${compactRng}`;
    if (tight.length <= HUD_MAX_LINE_CHARS) return tight;
  }

  return `▸ ${ch} · ${slew}°/S · AZM ${azm} · ${rngPart}`.slice(
    0,
    HUD_MAX_LINE_CHARS,
  );
}

/**
 * Format minimum ingest packet age in seconds (`Δ 00S`, `Δ 01S`, `Δ 4M`, `Δ 2H`).
 * @param {number|null|undefined} ageSec
 * @returns {string|null}
 */
export function formatIngestDelta(ageSec) {
  if (!Number.isFinite(ageSec) || ageSec < 0) return null;
  const whole = Math.floor(ageSec);
  if (whole < 60) return `Δ ${String(whole).padStart(2, '0')}S`;
  if (whole < 3600) return `Δ ${Math.floor(whole / 60)}M`;
  return `Δ ${Math.floor(whole / 3600)}H`;
}

/**
 * Build a protocol-tag list (`ADS-B · AIS · SGP4 +2`) with at most `maxTags`
 * named codes; returns `''` if `maxTags === 0`.
 * @param {string[]} codes
 * @param {number} maxTags
 * @returns {string}
 */
function formatTagSlice(codes, maxTags) {
  if (maxTags <= 0 || codes.length === 0) return '';
  const shown = codes.slice(0, maxTags);
  const overflow = codes.length - shown.length;
  return overflow > 0 ? `${shown.join(' · ')} +${overflow}` : shown.join(' · ');
}

/**
 * Format Line 2 when the camera is settled: Live Multi-INT Fusion Bus.
 * Guaranteed <= 44 chars with zero extra network requests.
 * @param {Array<object>} [layers] `DataLayerManager.getAll()` rows.
 * @param {{ styleName?: string|null, mapStackId?: string|null, now?: number }} [options]
 * @returns {string}
 */
export function formatHudFusionBusLine(
  layers = [],
  { styleName = 'normal', mapStackId = 'photoreal', now = Date.now() } = {},
) {
  const enabled = layerSnapshots(layers, { now }).filter((s) => s.enabled);

  if (enabled.length === 0) {
    const basemap = formatPassiveBasemapCode(styleName, mapStackId);
    const passive = `▸ BUS: ${basemap} · PASSIVE COLLECT`;
    return passive.length <= HUD_MAX_LINE_CHARS
      ? passive
      : `▸ BUS: ${basemap} · PASSIVE`.slice(0, HUD_MAX_LINE_CHARS);
  }

  // Unique deterministic protocol codes in active roster order.
  const seen = new Set();
  const codes = [];
  for (const snap of enabled) {
    const code = layerProtocolCode(snap);
    if (!seen.has(code)) {
      seen.add(code);
      codes.push(code);
    }
  }

  const envelope = feedProvenanceEnvelope(enabled, { now });
  const warning = provenanceTag(envelope);

  if (warning) {
    const flagged = enabled
      .filter(
        (s) =>
          s.feedState && s.feedState !== 'nominal' && s.feedState !== 'off',
      )
      .sort(
        (a, b) =>
          FEED_STATE_SEVERITY[a.feedState] - FEED_STATE_SEVERITY[b.feedState],
      );

    // Every enabled feed is still doing its initial sync with no data yet.
    if (
      warning.state === 'loading' &&
      flagged.length === enabled.length &&
      enabled.every((s) => s.ageSec === null)
    ) {
      return '▸ FUSION: SYNCING…';
    }

    const worst = flagged[0];
    const worstCode = worst ? layerProtocolCode(worst) : '';
    const stateSpec = (warning.state === 'stale'
      ? staleAgeToken(worst?.ageSec)
      : FEED_STATUS_TOKENS[warning.state]) || {
      full: String(warning.state).toUpperCase(),
      short: String(warning.state).toUpperCase().slice(0, 6),
    };

    const statusOptions = worstCode
      ? [
          `${worstCode} ${stateSpec.full}`,
          `${worstCode} ${stateSpec.short}`,
          stateSpec.full,
        ]
      : [stateSpec.full, stateSpec.short];

    for (const statusText of statusOptions) {
      for (
        let maxTags = Math.min(MAX_FUSION_TAGS, codes.length);
        maxTags >= 1;
        maxTags--
      ) {
        const tagPart = formatTagSlice(codes, maxTags);
        const candidate = `▸ FUSION: ${tagPart} · ${statusText}`;
        if (candidate.length <= HUD_MAX_LINE_CHARS) return candidate;
      }
    }
    return `▸ FUSION: ${statusOptions[0]}`.slice(0, HUD_MAX_LINE_CHARS);
  }

  // Youngest feed packet age; else LISTENING (browser SDR on ADS-B, nothing
  // heard in the last minute); else STATIC (static overlays such as cables or bases).
  const ages = enabled
    .map((s) => s.ageSec)
    .filter((age) => age !== null && Number.isFinite(age));
  const suffix =
    ages.length > 0
      ? formatIngestDelta(Math.min(...ages))
      : layers.some(
            (l) =>
              l.enabled &&
              l.id === 'local-adsb' &&
              l.stats?.receiverListening === true,
          )
        ? 'LISTENING'
        : 'STATIC';

  for (
    let maxTags = Math.min(MAX_FUSION_TAGS, codes.length);
    maxTags >= 1;
    maxTags--
  ) {
    const tagPart = formatTagSlice(codes, maxTags);
    const candidate = `▸ FUSION: ${tagPart} · ${suffix}`;
    if (candidate.length <= HUD_MAX_LINE_CHARS) return candidate;
  }

  return `▸ FUSION: ${codes[0]} · ${suffix}`.slice(0, HUD_MAX_LINE_CHARS);
}

/**
 * Format honest viewport ground scale for the bottom-right telemetry slot,
 * replacing the legacy illustrative GSD / NIIRS estimate.
 * @param {{ widthKm: number, heightKm: number }|null} windowKm
 * @param {number|null|undefined} onaDeg
 * @returns {string}
 */
export function formatViewportScale(windowKm, onaDeg) {
  if (
    windowKm &&
    Number.isFinite(windowKm.widthKm) &&
    Number.isFinite(windowKm.heightKm) &&
    windowKm.widthKm > 0 &&
    windowKm.heightKm > 0
  ) {
    const maxKm = Math.max(windowKm.widthKm, windowKm.heightKm);
    if (maxKm < 1) {
      const wM = Math.max(1, Math.round(windowKm.widthKm * 1000));
      const hM = Math.max(1, Math.round(windowKm.heightKm * 1000));
      return `VIEW: ${wM}×${hM}M`;
    }
    if (maxKm < 100) {
      return `VIEW: ${windowKm.widthKm.toFixed(1)}×${windowKm.heightKm.toFixed(1)}KM`;
    }
    return `VIEW: ${Math.round(windowKm.widthKm)}×${Math.round(windowKm.heightKm)}KM`;
  }
  if (Number.isFinite(onaDeg)) {
    return `ONA: ${Math.max(0, onaDeg).toFixed(1)}°`;
  }
  return 'VIEW: ---';
}

/** Normalize a 3D direction vector, or return null if degenerate. */
function unitDirection(vec) {
  if (!vec) return null;
  const { x, y, z } = vec;
  if (![x, y, z].every(Number.isFinite)) return null;
  const len = hypot3(x, y, z);
  if (!(len > 1e-6)) return null;
  return { x: x / len, y: y / len, z: z / len };
}

/** Direction unit vector from camera heading/pitch radians (ENU fallback). */
function enuDirection(heading, pitch) {
  if (!Number.isFinite(heading) || !Number.isFinite(pitch)) return null;
  const cosP = Math.cos(pitch);
  return {
    x: cosP * Math.sin(heading),
    y: cosP * Math.cos(heading),
    z: Math.sin(pitch),
  };
}

/**
 * Track real camera angular slew rate (°/s) from successive camera look-direction
 * samples and monotonic timestamps, lightly smoothed and reset on cuts/hidden tab.
 */
export function createSlewTracker() {
  let prev = null;
  let smoothed = 0;

  return {
    /**
     * Record a camera pose at monotonic `nowMs` and return the smoothed slew (°/s).
     * @param {{ direction?: {x:number,y:number,z:number}, heading?: number, pitch?: number }|null} pose
     * @param {number} nowMs
     * @returns {number}
     */
    sample(pose, nowMs) {
      if (!pose || !Number.isFinite(nowMs)) return smoothed;
      const dir = unitDirection(pose.direction);
      const enu = enuDirection(pose.heading, pose.pitch);

      if (!prev) {
        prev = { dir, enu, atMs: nowMs };
        return smoothed;
      }

      const dtSec = (nowMs - prev.atMs) / 1000;
      // Guard against zero-delta double-ticks or long gaps (tab hidden, cuts).
      if (dtSec <= 0.01) return smoothed;
      if (dtSec > 2.0) {
        prev = { dir, enu, atMs: nowMs };
        smoothed = 0;
        return 0;
      }

      let angleDeg = 0;
      if (dir && prev.dir) {
        const dot = Math.max(
          -1,
          Math.min(
            1,
            dir.x * prev.dir.x + dir.y * prev.dir.y + dir.z * prev.dir.z,
          ),
        );
        angleDeg = toDegrees(Math.acos(dot));
      }
      // Synthetic camera mocks often change heading/pitch while leaving direction constant.
      if (angleDeg < 1e-4 && enu && prev.enu) {
        const dot = Math.max(
          -1,
          Math.min(
            1,
            enu.x * prev.enu.x + enu.y * prev.enu.y + enu.z * prev.enu.z,
          ),
        );
        angleDeg = toDegrees(Math.acos(dot));
      }

      const inst = angleDeg / dtSec;
      smoothed = smoothed === 0 ? inst : smoothed * 0.55 + inst * 0.45;
      prev = { dir, enu, atMs: nowMs };
      return smoothed;
    },

    /** Reset accumulated rate (e.g. on settle, hidden tab, or camera cut). */
    reset() {
      prev = null;
      smoothed = 0;
    },

    /** Current smoothed angular slew rate (°/s). */
    rate() {
      return smoothed;
    },
  };
}

/** Altitude (m) at or above which the "where" line shows broad region only. */
export const HUD_WHERE_ORBITAL_ALT_M = 2_500_000;

/** Altitude (m) below which the "where" line names the city in view, not the biggest around it. */
export const HUD_WHERE_CLOSE_ALT_M = 20_000;

/** Distance (km) within which a city reads directly without a NEAR/OFF qualifier. */
export const HUD_WHERE_LOCAL_CITY_KM = 35;

/** The same below `HUD_WHERE_CLOSE_ALT_M`: a city further off is only near what is in view. */
export const HUD_WHERE_CLOSE_CITY_KM = 12;

/** Maximum distance (km) from a bundled city before falling back to region only. */
export const HUD_WHERE_MAX_CITY_KM = 150;

const OCEAN_REGIONS = new Set([
  'NORTH PACIFIC',
  'SOUTH PACIFIC',
  'NORTH ATLANTIC',
  'SOUTH ATLANTIC',
  'INDIAN OCEAN',
  'ARCTIC',
  'ANTARCTIC',
]);

/**
 * Coarse, synchronous, zero-cost region/ocean label for a lat/lon point.
 * Used as the instant fallback before `wikidataCities` resolves, over open
 * ocean, at orbital altitudes, and as the subtle regional context tag.
 * @param {number} latDeg
 * @param {number} lonDeg
 * @returns {string}
 */
export function regionLabelFor(latDeg, lonDeg) {
  if (!Number.isFinite(latDeg) || !Number.isFinite(lonDeg)) return 'GLOBAL';
  if (latDeg >= 66.5) return 'ARCTIC';
  if (latDeg <= -60) return 'ANTARCTIC';

  // Americas (keep Hawaii / central North Pacific out of North America)
  if (
    (lonDeg >= -130 && lonDeg <= -52 && latDeg >= 15) ||
    (lonDeg >= -168 && lonDeg < -130 && latDeg >= 52)
  ) {
    return 'NORTH AMERICA';
  }
  if (lonDeg >= -118 && lonDeg <= -58 && latDeg >= 7 && latDeg < 15) {
    return 'CENTRAL AMERICA';
  }
  if (lonDeg >= -82 && lonDeg <= -34 && latDeg >= -56 && latDeg < 13) {
    return 'SOUTH AMERICA';
  }

  // Edges that the wide boxes below get wrong
  if (latDeg >= 36 && latDeg < 37.4 && lonDeg >= 0 && lonDeg <= 11.2) {
    return 'AFRICA'; // Algerian and Tunisian coast
  }
  if (latDeg >= 36 && latDeg < 37 && lonDeg >= 36.5 && lonDeg <= 45) {
    return 'MIDDLE EAST'; // northern Syria and Iraq
  }
  if (latDeg >= 34.5 && latDeg < 36 && lonDeg >= 12 && lonDeg <= 30) {
    return 'EUROPE'; // Malta and Crete
  }
  const redSeaLon = 34 + (28 - latDeg) * 0.6;
  if (latDeg >= 12 && latDeg < 28 && lonDeg >= 32 && lonDeg < redSeaLon) {
    return 'AFRICA'; // west of the Red Sea
  }
  if (latDeg >= 28 && latDeg < 31.6 && lonDeg >= 32 && lonDeg < 32.6) {
    return 'AFRICA'; // Port Said and Suez
  }

  // Europe
  if (lonDeg >= -11 && lonDeg <= 45 && latDeg >= 36 && latDeg < 66.5) {
    return 'EUROPE';
  }

  // Middle East
  if (lonDeg >= 32 && lonDeg <= 63 && latDeg >= 12 && latDeg < 42) {
    return 'MIDDLE EAST';
  }

  // Africa
  if (lonDeg >= -18 && lonDeg <= 52 && latDeg >= -36 && latDeg < 37) {
    return 'AFRICA';
  }

  // Asia
  if (lonDeg >= 45 && lonDeg <= 90 && latDeg >= 36 && latDeg < 66.5) {
    return 'CENTRAL ASIA';
  }
  if (lonDeg >= 60 && lonDeg <= 98 && latDeg >= 5 && latDeg < 36) {
    return 'SOUTH ASIA';
  }
  if (lonDeg >= 90 && lonDeg <= 150 && latDeg >= 20 && latDeg < 66.5) {
    return 'EAST ASIA';
  }
  if (lonDeg >= 92 && lonDeg <= 141 && latDeg >= -11 && latDeg < 20) {
    return 'SOUTHEAST ASIA';
  }

  // Oceania
  if (lonDeg >= 112 && lonDeg <= 180 && latDeg >= -48 && latDeg < 0) {
    return 'OCEANIA';
  }

  // Open oceans
  if (lonDeg >= -75 && lonDeg <= 20) {
    return latDeg >= 0 ? 'NORTH ATLANTIC' : 'SOUTH ATLANTIC';
  }
  if (lonDeg >= 20 && lonDeg <= 115 && latDeg < 30) {
    return 'INDIAN OCEAN';
  }
  return latDeg >= 0 ? 'NORTH PACIFIC' : 'SOUTH PACIFIC';
}

/**
 * Sanitize a place name for uppercase HUD telemetry display.
 * @param {string|null|undefined} raw
 * @returns {string}
 */
function cleanPlaceToken(raw) {
  return String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

/**
 * Format the cheap $0 "Where in the world" line above the live status bus.
 * Returns `{ primary, secondary }` so the UI can render `primary` crisply and
 * `secondary` subtly dimmed, guaranteed `primary + ' · ' + secondary <= 44 chars`.
 * @param {{
 *   city?: string|null,
 *   countryCode?: string|null,
 *   distanceKm?: number|null,
 *   lat?: number|null,
 *   lon?: number|null,
 *   altitudeM?: number|null,
 * }} [params]
 * @returns {{ primary: string, secondary: string }}
 */
export function formatHudWhereLine({
  city = null,
  countryCode = null,
  distanceKm = null,
  lat = null,
  lon = null,
  altitudeM = null,
} = {}) {
  const region = regionLabelFor(lat, lon);
  const orbital =
    Number.isFinite(altitudeM) && altitudeM >= HUD_WHERE_ORBITAL_ALT_M;
  const cleanCity = cleanPlaceToken(city);
  const cleanCc = cleanPlaceToken(countryCode).slice(0, 3);
  const dist = Number.isFinite(distanceKm) ? distanceKm : null;

  if (
    orbital ||
    !cleanCity ||
    (dist !== null && dist > HUD_WHERE_MAX_CITY_KM)
  ) {
    return { primary: region.slice(0, HUD_MAX_LINE_CHARS), secondary: '' };
  }

  const cityWithCc = cleanCc ? `${cleanCity}, ${cleanCc}` : cleanCity;
  const isOcean = OCEAN_REGIONS.has(region);

  let primary;
  let secondary;

  const localKm =
    Number.isFinite(altitudeM) && altitudeM < HUD_WHERE_CLOSE_ALT_M
      ? HUD_WHERE_CLOSE_CITY_KM
      : HUD_WHERE_LOCAL_CITY_KM;
  if (dist !== null && dist > localKm) {
    if (isOcean) {
      primary = region;
      secondary = `OFF ${cleanCity}`;
    } else {
      primary = `NEAR ${cityWithCc}`;
      secondary = region;
    }
  } else {
    primary = cityWithCc;
    secondary = region;
  }

  // Enforce strict <= 44 chars combined (`primary · secondary`).
  if (primary.length > HUD_MAX_LINE_CHARS) {
    return {
      primary: primary.slice(0, HUD_MAX_LINE_CHARS).trimEnd(),
      secondary: '',
    };
  }
  const sep = ' · ';
  if (
    secondary &&
    primary.length + sep.length + secondary.length > HUD_MAX_LINE_CHARS
  ) {
    // Drop secondary first rather than truncating the city or region awkwardly.
    secondary = '';
  }
  return { primary, secondary };
}
