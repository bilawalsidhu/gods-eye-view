import { toLonLatH } from '../../geo/ellipsoid.js';
import { formatNumber, isolate, msg, t, tn } from '../../i18n/index.js';
import { inputFor } from '../../input/dispatcher.js';
import { formatQuantity, unitLabel } from '../../ui/unitLabels.js';
import { resolveAntenna } from './antenna.js';
import { createHorizonModel, validAntennaPosition } from './model.js';
import {
  ANTENNA_SOURCE_LABELS,
  HORIZON_HEIGHT_EXAGGERATION,
  HORIZON_REDRAW_MS,
  LAYER_ID,
  LAYER_NAME,
  LAYER_SOURCE,
} from './policy.js';
import { createHorizonRenderer } from './rendering.js';

export { LAYER_ID as RECEPTION_HORIZON_LAYER_ID } from './policy.js';
export { createHorizonModel, horizonArcs } from './model.js';
export { createReceiverPositionSource, resolveAntenna } from './antenna.js';

const KM_PER_NM = 1.852;

/** A count for `{count}` placeholders, in the active language's digits. */
function countValue(n) {
  return { count: formatNumber(n) };
}

function formatKm(km) {
  return formatQuantity(Math.round(km), 'km');
}

function formatRange(km) {
  return `${formatKm(km)} (${formatQuantity(Math.round(km / KM_PER_NM), 'NM')})`;
}

function formatAltitude(feet) {
  return feet >= 18_000
    ? `FL${String(Math.round(feet / 100)).padStart(3, '0')}`
    : formatQuantity(Math.round(feet), 'ft', { useGrouping: true });
}

/** A band's altitudes in words: "Below 5,000 ft", "5,000–15,000 ft". */
function bandName({ minFt, maxFt }) {
  const feet = (value) => formatQuantity(value, 'ft', { useGrouping: true });
  if (minFt === -Infinity)
    return t('Below {altitude}', { altitude: feet(maxFt) });
  if (maxFt === Infinity)
    return t('{altitude} and above', { altitude: feet(minFt) });
  return isolate(`${formatNumber(minFt)}–${feet(maxFt)}`);
}

/** A band's legend name: "<5k ft", "5–15k". */
function bandLabel({ shortLabel, shortUnit }) {
  return isolate(
    shortUnit ? `${shortLabel}\u00a0${unitLabel(shortUnit)}` : shortLabel,
  );
}

function antennaLabel(antenna) {
  if (!antenna) return null;
  if (antenna.source === 'feed' && antenna.feedLabel)
    return `${antenna.feedLabel} receiver.json`;
  const key = ANTENNA_SOURCE_LABELS[antenna.source];
  return key ? t(key) : antenna.source;
}

/**
 * The row's one-line readout, in the active language. Pure, for tests.
 * @param {object} snapshot Horizon snapshot.
 * @param {object|null} antenna Resolved antenna.
 * @param {object} [state] `{ armed, verticalScale }`.
 * @returns {string}
 */
export function receptionHorizonInfo(
  snapshot,
  antenna,
  { armed = false, verticalScale = 1 } = {},
) {
  if (armed) return t('Click your antenna on the globe (Esc cancels).');
  if (!antenna) {
    const ask = t(
      "Needs your antenna position: LOCATE in the Radio card, a location in your decoder's receiver.json, or SET ANTENNA.",
    );
    if (!snapshot.pending) return ask;
    const waiting = tn(
      snapshot.pending,
      '{count} position waiting.',
      '{count} positions waiting.',
      countValue(snapshot.pending),
    );
    return `${ask} ${waiting}`;
  }
  const parts = [t('Antenna: {source}', { source: antennaLabel(antenna) })];
  if (!snapshot.counted) parts.push(t('waiting for aircraft from Local ADS-B'));
  else
    parts.push(
      t('{positions} from {aircraft}', {
        positions: tn(
          snapshot.counted,
          '{count} position',
          '{count} positions',
          countValue(snapshot.counted),
        ),
        aircraft: tn(
          snapshot.aircraft,
          '{count} aircraft',
          '{count} aircraft',
          countValue(snapshot.aircraft),
        ),
      }),
    );
  const far = snapshot.farthest;
  if (far)
    parts.push(
      t('farthest {range} at {bearing}°, {altitude}', {
        range: formatRange(far.rangeKm),
        bearing: formatNumber(Math.round(far.bearingDeg) % 360),
        altitude: formatAltitude(far.altitudeFt),
      }),
    );
  if (snapshot.implausible)
    parts.push(
      tn(
        snapshot.implausible,
        '{count} position beyond line of sight ignored',
        '{count} positions beyond line of sight ignored',
        countValue(snapshot.implausible),
      ),
    );
  if (verticalScale !== 1)
    parts.push(t('heights ×{scale} for display', { scale: verticalScale }));
  return parts.join(' · ');
}

/**
 * Reception Horizon layer: what the user's own antenna can hear from where it
 * stands. Per altitude band, the farthest position heard in each direction,
 * drawn as a stepped 3D shell around the antenna.
 *
 * Built only from this page session's Local ADS-B positions (only fixes that
 * passed the speed check against the aircraft's previous accepted fix), kept
 * in memory and never shared, stored or sent anywhere. Positions are taken
 * from the moment the page loads, whether or not this layer is on.
 *
 * The antenna position comes from, in order: a spot the user clicks after
 * SET ANTENNA (memory only), the decoder's `receiver.json` through
 * `/api/local-receivers/receiver`, or the Radio card's LOCATE.
 * @param {object} options
 * @param {object} options.localAdsb The Local ADS-B layer module
 *   (`subscribeHeardFixes`, optional `receiver` session).
 * @param {object} [options.positions] Receiver position source
 *   (`createReceiverPositionSource`).
 * @param {object} options.services `render` (`governorRequestRender`) and
 *   `input` (pointer ownership, `src/data/inputOwnership.js`).
 * @param {object} [options.model] Horizon model, injectable for tests.
 * @param {(viewer: object) => object} [options.createRenderer]
 * @param {Document|null} [options.document] For the Escape key.
 * @returns {object} Data-layer module.
 */
export function createReceptionHorizonLayer({
  localAdsb,
  positions = null,
  services,
  model = createHorizonModel(),
  createRenderer = createHorizonRenderer,
  document: doc = typeof document === 'undefined' ? null : document,
}) {
  if (typeof localAdsb?.subscribeHeardFixes !== 'function')
    throw new TypeError('Reception Horizon requires the Local ADS-B layer');
  const { governorRequestRender } = services.render;
  const input = services.input;

  let viewer = null;
  let renderer = null;
  let enabled = false;
  let manual = null;
  let antenna = null;
  let verticalScale = 1;
  let armed = false;
  /** What `claimPointer` handed back for the claim held, or null. */
  let lease = null;
  let releaseTimer = null;
  let offClick = null;
  let redrawTimer = null;
  /** @type {{invalidate: () => void}|null} The panel's handle, from init. */
  let panel = null;
  let unsubscribeFixes = null;
  let unsubscribePositions = null;
  let unsubscribeReceiver = null;

  function notifyRow() {
    panel?.invalidate();
  }

  function redraw() {
    clearTimeout(redrawTimer);
    redrawTimer = null;
    if (!enabled || !renderer) return;
    if (renderer.draw(model.snapshot(), { verticalScale }))
      governorRequestRender('reception-horizon');
    notifyRow();
  }

  /** Coalesce bursts of positions into one redraw per interval. */
  function scheduleRedraw() {
    if (!enabled || redrawTimer) return;
    redrawTimer = setTimeout(redraw, HORIZON_REDRAW_MS);
  }

  function refreshAntenna() {
    const next = resolveAntenna({
      manual,
      receivers: positions?.getState?.()?.receivers || [],
      browserLocation:
        localAdsb.receiver?.getState?.()?.receiverLocation || null,
    });
    const moved = model.setAntenna(next);
    const relabelled =
      next?.source !== antenna?.source ||
      next?.feedLabel !== antenna?.feedLabel;
    antenna = next;
    if (moved) redraw();
    else if (relabelled) notifyRow();
  }

  function onFix(fix) {
    model.ingest(fix);
    scheduleRedraw();
  }

  // ── Antenna placement ───────────────────────────────────────────────────

  function onKeyDown(event) {
    if (event.key === 'Escape' && armed) disarm();
  }

  function installPlacement() {
    if (offClick || !viewer) return;
    // Acts only while this layer holds the pointer: the lease, not a flag,
    // says whose click it is.
    offClick = inputFor(viewer).onPointer(
      'click',
      (event) => {
        if (!enabled || !armed) return;
        const ground = event.ground?.();
        const point = ground ? toLonLatH(ground) : null;
        if (point) placeAntenna({ lat: point.lat, lon: point.lon });
      },
      { lease: () => lease },
    );
    doc?.addEventListener?.('keydown', onKeyDown);
  }

  function removePlacement() {
    offClick?.();
    offClick = null;
    doc?.removeEventListener?.('keydown', onKeyDown);
  }

  function releaseClaim() {
    clearTimeout(releaseTimer);
    releaseTimer = null;
    if (lease) input.releasePointer(lease);
    lease = null;
  }

  function disarm() {
    const wasArmed = armed;
    armed = false;
    releaseClaim();
    if (wasArmed) notifyRow();
  }

  /**
   * Arm (or cancel) a globe click that places the antenna. Placement is a
   * tool: it takes the pointer so no layer also selects what is under the
   * click. The newest claim takes over, so a tool holding the pointer turns
   * itself off, and a newer one disarms this layer as Escape would.
   * @returns {boolean} Whether a click is now armed.
   */
  function arm() {
    if (!enabled) return false;
    if (armed) {
      disarm();
      return false;
    }
    // A claim still held for the last placement's click is given back first.
    releaseClaim();
    const claimed = input.claimPointer(LAYER_ID, {
      onLost: () => {
        if (lease !== claimed) return;
        lease = null;
        disarm();
      },
    });
    if (!claimed) return false;
    lease = claimed;
    armed = true;
    notifyRow();
    return true;
  }

  function placeAntenna(point) {
    manual = point;
    armed = false;
    // Hold the pointer until this click has finished dispatching: DOM click
    // listeners on the canvas ask `isPointerFree()` later in the same event
    // and must not take it as theirs (as Directions does).
    clearTimeout(releaseTimer);
    releaseTimer = lease ? setTimeout(releaseClaim, 0) : null;
    refreshAntenna();
    notifyRow();
  }

  function useAutomaticAntenna() {
    if (!manual) return false;
    manual = null;
    refreshAntenna();
    notifyRow();
    return true;
  }

  function reset() {
    model.reset();
    redraw();
  }

  function toggleHeightScale() {
    verticalScale = verticalScale === 1 ? HORIZON_HEIGHT_EXAGGERATION : 1;
    redraw();
    return verticalScale;
  }

  return {
    id: LAYER_ID,
    name: LAYER_NAME,
    icon: '📶',
    source: LAYER_SOURCE,
    updateInterval: 0,
    statsRefreshInterval: HORIZON_REDRAW_MS,

    init(nextViewer, { panel: handle = null } = {}) {
      viewer = nextViewer;
      panel = handle;
      renderer = createRenderer(viewer);
      // The horizon covers the whole page session, not only the time it is
      // shown: positions are buffered from the start.
      unsubscribeFixes = localAdsb.subscribeHeardFixes(onFix);
      return true;
    },

    async enable() {
      enabled = true;
      positions?.start?.();
      unsubscribePositions = positions?.subscribe?.(refreshAntenna) || null;
      unsubscribeReceiver =
        localAdsb.receiver?.subscribe?.(refreshAntenna) || null;
      installPlacement();
      refreshAntenna();
      renderer?.setVisible(true);
      redraw();
      return true;
    },

    async disable() {
      enabled = false;
      disarm();
      removePlacement();
      positions?.stop?.();
      unsubscribePositions?.();
      unsubscribePositions = null;
      unsubscribeReceiver?.();
      unsubscribeReceiver = null;
      clearTimeout(redrawTimer);
      redrawTimer = null;
      renderer?.setVisible(false);
      governorRequestRender('reception-horizon');
      return true;
    },

    async update() {
      return true;
    },

    destroy() {
      enabled = false;
      disarm();
      removePlacement();
      clearTimeout(redrawTimer);
      redrawTimer = null;
      unsubscribeFixes?.();
      unsubscribeFixes = null;
      unsubscribePositions?.();
      unsubscribePositions = null;
      unsubscribeReceiver?.();
      unsubscribeReceiver = null;
      positions?.destroy?.();
      renderer?.destroy();
      renderer = null;
      viewer = null;
      panel = null;
    },

    getStats() {
      const snapshot = model.snapshot();
      const far = snapshot.farthest;
      const waiting = !antenna || !snapshot.counted;
      return {
        count: snapshot.counted,
        ...(far ? { countLabel: formatKm(far.rangeKm) } : {}),
        lastUpdate: snapshot.lastFixAt,
        // English data: the Layers panel translates source and statusMessage.
        source: LAYER_SOURCE,
        ...(waiting
          ? {
              status: 'idle',
              statusMessage: antenna
                ? msg('Waiting for aircraft heard by Local ADS-B')
                : msg('Needs your antenna position'),
            }
          : {}),
      };
    },

    getRowControls() {
      const snapshot = model.snapshot();
      const chips = [
        {
          id: 'antenna-set',
          label: armed ? t('CLICK MAP') : t('SET ANTENNA'),
          active: armed,
          state: armed ? 'active' : 'idle',
          title: armed
            ? t(
                'Click your antenna on the globe (click again or Esc to cancel)',
              )
            : t('Then click the globe where your antenna is'),
          onClick: arm,
        },
      ];
      if (manual)
        chips.push({
          id: 'antenna-auto',
          label: t('AUTO'),
          state: 'idle',
          title: t(
            "Use the decoder's receiver.json or the Radio card LOCATE again",
          ),
          onClick: useAutomaticAntenna,
        });
      const stretched = verticalScale !== 1;
      chips.push({
        id: 'height',
        label: t('HEIGHT ×{scale}', { scale: HORIZON_HEIGHT_EXAGGERATION }),
        active: stretched,
        state: stretched ? 'active' : 'idle',
        title: stretched
          ? t('Draw heights at true scale again')
          : t(
              "Stretch heights ×{scale} so the shell's steps read in 3D (ranges are unchanged)",
              { scale: HORIZON_HEIGHT_EXAGGERATION },
            ),
        onClick: toggleHeightScale,
      });
      chips.push({
        id: 'reset',
        label: t('RESET'),
        state: 'idle',
        disabled: snapshot.buffered === 0,
        title: t('Forget every position heard so far'),
        onClick: reset,
      });
      return {
        chips,
        legend: snapshot.bands.map((band) => ({
          label: band.maxRangeKm
            ? `${bandLabel(band)} ${formatKm(band.maxRangeKm)}`
            : bandLabel(band),
          color: band.color,
          blurb: band.directions
            ? t('{band}: heard in {percent}% of directions, out to {range}.', {
                band: bandName(band),
                percent: formatNumber(Math.round(band.coverage * 100)),
                range: formatRange(band.maxRangeKm),
              })
            : t('{band}: nothing heard yet.', { band: bandName(band) }),
        })),
        info: receptionHorizonInfo(snapshot, antenna, {
          armed,
          verticalScale,
        }),
      };
    },

    /** Arm the next globe click to place the antenna (the SET ANTENNA chip). */
    armAntennaPlacement: arm,
    /** Place the antenna at a position directly, as a click would. */
    setAntennaPosition(position) {
      const point = validAntennaPosition(position);
      if (!enabled || !point) return false;
      disarm();
      placeAntenna(point);
      return true;
    },
    useAutomaticAntenna,
    resetHorizon: reset,
    /** Toggle the display-only height stretch; returns the new scale. */
    toggleHeightScale,
    /** Current horizon and antenna, for QA and readouts. */
    getHorizon() {
      return { antenna, armed, verticalScale, horizon: model.snapshot() };
    },
  };
}
