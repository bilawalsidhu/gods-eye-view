import { fromDegrees } from '../../geo/ellipsoid.js';
import { clone, distance } from '../../geo/vector.js';
import { t } from '../../i18n/index.js';
import {
  CABLE_REFERENCE_LABEL_WINNER_CAP,
  CABLE_REFERENCE_LABEL_MAX_DISTANCE_M,
  CABLE_STEM_FULL_DISTANCE_M,
  CABLE_STEM_MAX_DISTANCE_M,
  BASE_CABLE_COLOR,
  BASE_LANDING_COLOR,
  CABLE_OVERLAY_SOURCE_ID,
  CABLE_OVERLAY_COLLISION_CAPACITY,
  defaultSweepClock,
  CABLE_SWEEP_MOTION_PROBE_INTERVAL_MS,
  CABLE_SWEEP_MOTION_EPSILON_M,
  STEM_TARGET_PX,
  CABLE_STEM_TIP_EPSILON_SQ,
} from './policy.js';

/**
 * Smoothstep stem elevation factor in `[0, 1]` from camera distance to a
 * reference point: 0 at or beyond `CABLE_STEM_MAX_DISTANCE_M` (flush/hidden at
 * orbit) ramping smoothly to 1 at or below `CABLE_STEM_FULL_DISTANCE_M`.
 * @param {number} distanceM
 * @returns {number}
 */
export function stemElevationFactor(distanceM) {
  if (!Number.isFinite(distanceM) || distanceM >= CABLE_STEM_MAX_DISTANCE_M) {
    return 0;
  }
  if (distanceM <= CABLE_STEM_FULL_DISTANCE_M) return 1;
  const span = CABLE_STEM_MAX_DISTANCE_M - CABLE_STEM_FULL_DISTANCE_M;
  const u = (CABLE_STEM_MAX_DISTANCE_M - distanceM) / span;
  return u * u * (3 - 2 * u);
}

/**
 * Select the nearest visible cable references without exceeding the bounded
 * cohort cap the shared host is offered.
 * @param {object[]} records Records annotated with `visible` and `distanceM`.
 * @param {number} [limit]
 * @returns {object[]}
 */
export function selectCableReferenceLabelWinners(
  records,
  limit = CABLE_REFERENCE_LABEL_WINNER_CAP,
) {
  const cap = Math.max(
    0,
    Math.min(CABLE_REFERENCE_LABEL_WINNER_CAP, Math.floor(Number(limit) || 0)),
  );
  if (!Array.isArray(records) || cap === 0) return [];
  return records
    .filter(
      (record) =>
        record?.visible === true &&
        record.label &&
        Number.isFinite(record.distanceM) &&
        record.distanceM <= CABLE_REFERENCE_LABEL_MAX_DISTANCE_M,
    )
    .sort(
      (a, b) =>
        a.distanceM - b.distanceM ||
        String(a.id || '').localeCompare(String(b.id || '')),
    )
    .slice(0, cap);
}

/**
 * Distance-derived arbiter priority. Quantized to 50 km buckets so a slowly
 * moving camera does not reshuffle equal-rank labels on every sweep; nearer
 * references still win collisions, matching the shipped nearest-first feel.
 * @param {number} distanceM
 * @returns {number}
 */
export function cableReferencePriority(distanceM) {
  const dist = Number.isFinite(distanceM)
    ? Math.max(0, distanceM)
    : CABLE_REFERENCE_LABEL_MAX_DISTANCE_M;
  return 1000 - Math.round(dist / 50000);
}

/**
 * Build one shared-host ambient label for a cable or landing-point reference.
 * The entry stays attached to the record's mutable tip Cartesian and is
 * created once per record; only `priority` is refreshed per sweep.
 * `interactive: false` follows the infrastructure precedent — the depth-tested
 * native point/stem/line remains the click surface, and a non-interactive
 * label keeps the host's per-frame accessibility/hit sync allocation-free.
 * @param {object} record Reference record ({ id, kind, label, tip }).
 * @returns {object}
 */
export function createCableOverlayEntry(record) {
  const kind = record?.kind === 'landing-point' ? 'landing-point' : 'cable';
  return {
    id: String(record?.id || ''),
    position: record?.tip,
    variant: 'label',
    title: String(record?.label || ''),
    accent: kind === 'cable' ? BASE_CABLE_COLOR : BASE_LANDING_COLOR,
    priority: cableReferencePriority(record?.distanceM),
    collisionGroup: 'ambient-label',
    paintLane: 'ambient-label',
    interactive: false,
    minDistance: 0,
    maxDistance: CABLE_REFERENCE_LABEL_MAX_DISTANCE_M,
    distanceFadeStartRatio: 0.65,
    distanceScale: {
      near: 150000,
      nearValue: 1,
      far: CABLE_REFERENCE_LABEL_MAX_DISTANCE_M,
      farValue: 0.68,
    },
    edgeFade: 'keyhole',
    horizonCull: true,
    terrainOcclusion: false,
    gapPx: 14,
    verticalOnly: true,
    placement: 'above',
  };
}

/**
 * The name card of the cable or landing point a click named, standing where
 * the click met it: always shown (past the label cap and at any distance)
 * and ahead of every label, until a click lands elsewhere. `selected` picks
 * the paint lane and collision protection.
 * @param {{id: string, kind: string, label: string, position: object}} named
 *   `id` names this selection; `position` is ECEF.
 * @returns {object}
 */
export function createCableNameCard({ id, kind, label, position, accent }) {
  const landing = kind === 'landing-point';
  const name = String(label || '');
  return {
    id: `selected:${id}`,
    position,
    selected: true,
    interactive: false,
    title: landing
      ? t('LANDING POINT · {name}', { name })
      : t('CABLE · {name}', { name }),
    accent: accent || (landing ? BASE_LANDING_COLOR : BASE_CABLE_COLOR),
    priority: Number.MAX_SAFE_INTEGER,
    edgeFade: 'keyhole',
    horizonCull: true,
    terrainOcclusion: false,
    gapPx: 14,
    verticalOnly: true,
    placement: 'above',
  };
}

/**
 * Bind the cable layer's host visibility and entry lifecycle to the shared
 * world overlay (same contract as the infrastructure publisher). The layer's
 * destroy calls hide(); there is no destroy here, so a re-init reuses the
 * publisher, and a hidden one drops late publishes until show().
 * @param {object} [options]
 * @param {string} [options.sourceId]
 * @param {object} [options.host] Test seam for the three host lifecycle calls.
 * @returns {{show:function():void,publish:function(object[]):void,hide:function():void}}
 */
export function createCableOverlayPublisher({
  sourceId = CABLE_OVERLAY_SOURCE_ID,
  host,
} = {}) {
  let visible = false;
  let published = false;
  const sourceOptions = {
    cohortLimit: CABLE_REFERENCE_LABEL_WINNER_CAP,
    collisionCapacity: CABLE_OVERLAY_COLLISION_CAPACITY,
    moving: false,
  };

  return {
    show() {
      if (visible) return;
      visible = true;
      host.setVisible(sourceId, true);
    },
    publish(entries) {
      if (!visible) return;
      host.setEntries(sourceId, entries, sourceOptions);
      published = entries.length > 0;
    },
    hide() {
      if (published) host.clearSource(sourceId);
      if (visible) host.setVisible(sourceId, false);
      visible = false;
      published = false;
    },
  };
}

/**
 * Dirty gate for the reference sweep. TWO dirty conditions, no timer:
 *
 * 1. EVENT (primary): sweep on the first frame after moveEnd, layer enable or
 *    load completion.
 * 2. MOTION FALLBACK: while frames render on a tracked/orbit camera that never
 *    emits `moveEnd`, sample camera displacement at most once per
 *    `CABLE_SWEEP_MOTION_PROBE_INTERVAL_MS` and sweep only past
 *    `CABLE_SWEEP_MOTION_EPSILON_M`.
 *
 * @param {object} [options]
 * @param {function():number} [options.now] Monotonic clock (test seam).
 * @param {number} [options.probeIntervalMs]
 * @param {number} [options.motionEpsilonM]
 */
export function createCableReferenceSweepGate({
  now = defaultSweepClock,
  probeIntervalMs = CABLE_SWEEP_MOTION_PROBE_INTERVAL_MS,
  motionEpsilonM = CABLE_SWEEP_MOTION_EPSILON_M,
} = {}) {
  const motionEpsilonSq = motionEpsilonM ** 2;
  const lastSweptPosition = { x: 0, y: 0, z: 0 };
  let hasSweptPosition = false;
  let dirty = true;
  let lastProbeAt = -Infinity;

  function accept(camera, time) {
    lastProbeAt = time;
    const position = camera?.positionWC;
    hasSweptPosition = Boolean(position);
    if (position) copyInto(position, lastSweptPosition);
    return true;
  }

  return {
    markDirty() {
      dirty = true;
    },
    shouldRun(camera) {
      if (dirty) {
        dirty = false;
        return accept(camera, now());
      }
      if (!camera) return false;
      const time = now();
      if (time - lastProbeAt < probeIntervalMs) return false;
      lastProbeAt = time;
      const position = camera.positionWC;
      if (!position) return false;
      if (
        hasSweptPosition &&
        distanceSquared(position, lastSweptPosition) <= motionEpsilonSq
      ) {
        return false;
      }
      return accept(camera, time);
    },
    reset() {
      dirty = true;
      lastProbeAt = -Infinity;
      hasSweptPosition = false;
    },
  };
}

/**
 * Recompute one stem tip in place on the sweep cadence. When `factor <= 0`,
 * the tip returns to `record.base` in place so any overlay label attached to
 * `record.tip` settles cleanly back to sea level without dangling at its
 * previous elevated altitude.
 * @param {object} record Reference record with base/tip/reference.
 * @param {{x: number, y: number, z: number}} cameraPositionWC ECEF eye.
 * @param {number} canvasHeight CSS-pixel canvas height.
 * @param {number} fov Camera field of view (radians).
 * @param {{targetPx?: number, factor?: number, distanceM?: number}} [options]
 * @returns {boolean} True when the tip moved beyond the settle epsilon.
 */
export function updateCableReferenceStem(
  record,
  cameraPositionWC,
  canvasHeight,
  fov,
  { targetPx = STEM_TARGET_PX, factor = 1, distanceM, maxHeightM = 85000 } = {},
) {
  let nextTip;
  if (!(factor > 0)) {
    nextTip = record.base;
  } else {
    const range = Number.isFinite(distanceM)
      ? distanceM
      : distance(cameraPositionWC, record.base);
    const effectiveDistance = Math.max(range, 5000);
    const height = canvasHeight || 1080;
    const fieldOfView = fov || Math.PI / 3;
    const metersPerPixelFactor = (2 * Math.tan(fieldOfView / 2)) / height;
    const minHeight = Math.max(150, 700 * factor);
    const maxHeight = Math.max(minHeight, maxHeightM * factor);
    const tipHeight = Math.max(
      minHeight,
      Math.min(
        maxHeight,
        effectiveDistance * metersPerPixelFactor * targetPx * factor,
      ),
    );
    nextTip = fromDegrees(
      record.reference.lon,
      record.reference.lat,
      tipHeight,
    );
  }
  if (distanceSquared(record.tip, nextTip) <= CABLE_STEM_TIP_EPSILON_SQ) {
    return false;
  }
  copyInto(nextTip, record.tip);
  return true;
}

const distanceSquared = (a, b) => distance(a, b) ** 2;
const copyInto = (from, to) => Object.assign(to, clone(from));

export function clampLabel(value, maxLength = 34) {
  const text = String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(1, maxLength - 3))}...`;
}
