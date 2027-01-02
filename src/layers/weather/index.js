import { createWeatherRendering } from './rendering.js';
import { globeImageryHost } from './shellPlacement.js';
import { weatherFrameSource } from './source.js';
import { imageryHostStatus } from '../../maps/imageryHost.js';
import { weatherDisplay, weatherSourceName, insideExtent } from './display.js';
import {
  RADAR_MAX_GAP_MS,
  REGIONAL_INFRARED_MAX_GAP_MS,
  GLOBAL_INFRARED_MAX_GAP_MS,
  LIGHTNING_MAX_GAP_MS,
  atLeastFrameSpacing,
  createWeatherClock,
} from './clock.js';
import { worldClock } from '../../time/worldClock.js';
import { formatUtcDayMonth, t, msg } from '../../i18n/index.js';
import { formatScaleLabel } from '../../ui/unitLabels.js';
import { translateFeedError } from '../../ui/statusText.js';
import { cameraOf, findCamera } from '../../render/rendererOf.js';
import { groundAtViewCentre } from '../../render/viewCentre.js';
import {
  VIEW_BAND_BOUNDS_M,
  VIEW_BAND_HYSTERESIS,
} from '../../data/viewBands.js';

const STOPS = [
  [10, '#00ecec'],
  [20, '#0000f6'],
  [30, '#00c800'],
  [40, '#ffff00'],
  [50, '#ff9000'],
  [60, '#dc0000'],
  [70, '#ff00ff'],
  [80, '#05ede0'],
];
const LIGHTNING_STOPS = [
  ['0.1', '#FFFFCC'],
  ['1', '#FFA400'],
  ['5', '#FF4500'],
  ['10', '#FF0000'],
  ['50', '#FF00FF'],
  ['100', '#4000C0'],
  ['200', '#00C7FF'],
  ['300+', '#00FF00'],
];
/**
 * Altitude envelope (metres) for rain radar opacity, set by the view bands
 * Smart Layers has it on in (`LAYER_POLICY` in `smartLayers/policy.js`), so
 * the radar is never switched on and yet not drawn: full across Country and
 * Regional (2,400 km down to 120 km); fading above Country up to the height
 * Smart Layers lets go of it on the way up (2,688 km), and across Metro down
 * to the height it lets go of it on the way down (39.6 km).
 */
export const RADAR_ALTITUDE_TOP_FULL_M = VIEW_BAND_BOUNDS_M[1];
export const RADAR_ALTITUDE_TOP_GONE_M = Math.round(
  VIEW_BAND_BOUNDS_M[1] * (1 + VIEW_BAND_HYSTERESIS),
);
export const RADAR_ALTITUDE_BOTTOM_FULL_M = VIEW_BAND_BOUNDS_M[3];
export const RADAR_ALTITUDE_BOTTOM_GONE_M = Math.round(
  VIEW_BAND_BOUNDS_M[4] * (1 - VIEW_BAND_HYSTERESIS),
);
/**
 * Floor factor kept outside the auto altitude window when radar is manually
 * enabled or pinned, so an explicit user toggle never looks invisible.
 */
export const RADAR_MANUAL_ALTITUDE_FLOOR = 0.55;

/**
 * Lightning density is full down to 350 km and fades across Regional, where
 * Smart Layers only keeps it, to the height it lets go of it (105.6 km).
 */
export const LIGHTNING_ALTITUDE_BOTTOM_FULL_M = 350_000;
export const LIGHTNING_ALTITUDE_BOTTOM_GONE_M = Math.round(
  VIEW_BAND_BOUNDS_M[3] * (1 - VIEW_BAND_HYSTERESIS),
);

function logSmoothstep(lo, hi, value) {
  if (!(value > lo)) return 0;
  if (value >= hi) return 1;
  const t = Math.log(value / lo) / Math.log(hi / lo);
  return t * t * (3 - 2 * t);
}

/**
 * Pure altitude-driven opacity factor (0–1) for lightning density. Full at and
 * above 350 km (Country/Regional), fading smoothly to 0 by 105.6 km when
 * auto-managed, or holding `manualFloor` when manually enabled.
 */
export function lightningAltitudeOpacityFactor(
  altitudeM,
  { manualFloor = RADAR_MANUAL_ALTITUDE_FLOOR } = {},
) {
  if (!Number.isFinite(altitudeM) || altitudeM <= 0) return 1;
  const floor = Number.isFinite(manualFloor)
    ? Math.max(0, Math.min(1, manualFloor))
    : 0;
  const lower = logSmoothstep(
    LIGHTNING_ALTITUDE_BOTTOM_GONE_M,
    LIGHTNING_ALTITUDE_BOTTOM_FULL_M,
    altitudeM,
  );
  return Math.max(floor, lower);
}

/**
 * Pure altitude-driven opacity factor (0–1) for rain radar. Non-finite or
 * non-positive heights return 1 so headless harnesses without camera poses keep
 * base alpha.
 */
export function radarAltitudeOpacityFactor(
  altitudeM,
  { manualFloor = RADAR_MANUAL_ALTITUDE_FLOOR } = {},
) {
  if (!Number.isFinite(altitudeM) || altitudeM <= 0) return 1;
  const floor = Number.isFinite(manualFloor)
    ? Math.max(0, Math.min(1, manualFloor))
    : 0;
  const upper =
    1 -
    logSmoothstep(
      RADAR_ALTITUDE_TOP_FULL_M,
      RADAR_ALTITUDE_TOP_GONE_M,
      altitudeM,
    );
  const lower = logSmoothstep(
    RADAR_ALTITUDE_BOTTOM_GONE_M,
    RADAR_ALTITUDE_BOTTOM_FULL_M,
    altitudeM,
  );
  return Math.max(floor, upper * lower);
}

// What each product names, paces and says. Text is a thunk so it is
// translated when the row is built.
const SATELLITE = {
  feedKind: 'satellite',
  name: 'Satellite clouds',
  icon: 'cloud',
  updateInterval: 120_000,
  alpha: 0.7,
  lightAlpha: 0.4,
  label: () => t('Satellite clouds'),
  units: () => '',
  stops: [],
  viewCoverage: () => t('View coverage'),
  infoTitle: () =>
    t(
      'GOES-19/18 longwave infrared Band 14 regional; NESDIS global longwave mosaic. Clouds only dims everything but bright, cold cloud tops; a brightness filter, not a cloud mask. Coverage and freshness differ by region.',
    ),
};
const KINDS = Object.freeze({
  radar: Object.freeze({
    feedKind: 'radar',
    name: 'Rain radar',
    icon: 'radar',
    updateInterval: 120_000,
    alpha: 0.48,
    lightAlpha: 0.28,
    gapMs: RADAR_MAX_GAP_MS,
    delayMs: 20 * 60_000,
    label: () => t('Rain radar · US'),
    heading: () => t('RADAR REFLECTIVITY · dBZ'),
    coverage: () => t('Contiguous US · gaps ≠ no rain'),
    region: () => 'CONUS',
    units: () => 'dBZ',
    stops: STOPS,
    blurb: (value) => t('{value} dBZ radar reflectivity', { value }),
    viewCoverage: () => t('View US radar'),
    infoTitle: () =>
      t(
        'NOAA MRMS radar echoes indicate precipitation patterns, not rain rate, a storm warning or a future forecast. Native source approximately 1 km; display is limited to level 6. Frames use exact advertised observation times.',
      ),
  }),
  lightning: Object.freeze({
    feedKind: 'lightning',
    name: 'Lightning density',
    icon: 'thunderstorm',
    updateInterval: 600_000,
    alpha: 0.8,
    lightAlpha: 0.4,
    gapMs: LIGHTNING_MAX_GAP_MS,
    delayMs: 45 * 60_000,
    label: () => t('Lightning density · 15 min'),
    heading: () => t('LIGHTNING DENSITY · 15 min accumulation'),
    coverage: () => t('Americas + Pacific · not individual strikes'),
    region: () => t('Americas + Pacific'),
    units: () => t('strikes/km²/min ×10³'),
    stops: LIGHTNING_STOPS,
    blurb: (value) =>
      t('{value} strikes/km²/min ×10³ (15-minute density)', { value }),
    viewCoverage: () => t('View Americas & Pacific'),
    infoTitle: () =>
      t(
        'NOAA/NWS 15-minute lightning density derived from Vaisala NLDN/GLD360. Coverage 110°E across the Pacific/Americas to 0°, 25°S–80°N. Not a live strike count, global coverage or a safety warning.',
      ),
  }),
  'clouds-regional': Object.freeze({
    ...SATELLITE,
    gapMs: REGIONAL_INFRARED_MAX_GAP_MS,
    delayMs: 20 * 60_000,
    heading: () => t('GOES INFRARED · ~5 min'),
    coverage: () => t('North America · infrared imagery'),
    region: () => t('North America'),
    chip: () => t('N. America'),
    chipTitle: () => t('GOES regional clouds; approximately 5-minute updates'),
  }),
  clouds: Object.freeze({
    ...SATELLITE,
    gapMs: GLOBAL_INFRARED_MAX_GAP_MS,
    delayMs: 240 * 60_000,
    heading: () => t('GLOBAL INFRARED · hourly'),
    coverage: () => t('60°S–60°N · typically 2–3 h delayed'),
    region: () => t('Global · 60°S–60°N'),
    chip: () => t('Global'),
    chipTitle: () => t('Hourly global mosaic; usually 2–3 hours delayed'),
  }),
});
const utc = (value) =>
  value
    ? `${formatUtcDayMonth(value)} ${value.slice(11, 16)} UTC`
    : t('Unavailable');

/**
 * Move `world`, the world clock, as its timeline does: `play` toggles play at
 * the world clock's rate (the speed the timeline chose), from the start of the
 * covered time when live or at its end, unless `canPlay` is false or there
 * is no covered time (no timeline to play); `latest` goes live. `step` (-1 or 1) goes to the previous or next of `frames`, the
 * weather frames; the timeline does not mark them, so this is the row's own
 * way to step through them.
 */
function moveWorldTime(world, frames, { play, latest, step }, canPlay) {
  if (!world) return;
  if (play === true) {
    const state = world.getState();
    if (state.playing) world.pause();
    else {
      // With no time to show there is no timeline, and nothing to play.
      const covered = canPlay && state.supported ? world.coverage() : null;
      if (covered) {
        // The covered time reaches to now, as the timeline's track does.
        const end = Math.max(covered.end, world.wallNow());
        if (state.live || state.timeMs >= end)
          world.seek(Math.min(covered.start, state.timeMs));
        world.play({ continuous: true });
      }
    }
  }
  if (latest === true) world.goLive();
  if (step === -1 || step === 1) {
    const at = world.getState().timeMs;
    const times = frames
      .map((time) => Date.parse(time))
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    const to =
      step < 0
        ? times.findLast((frame) => frame < at)
        : times.find((frame) => frame > at);
    if (to === undefined) return;
    world.pause();
    world.seek(to);
  }
}

// What a layer that has not built its own clock yet reads: live, no frames.
const IDLE_CLOCK = Object.freeze({
  mode: 'latest',
  target: null,
  advancing: false,
  timeline: [],
  products: [],
});

/** A per-application observation layer, using the existing layer lifecycle and
 * row controls. Its time is the world clock's, so a link made away from live
 * opens its imagery at that time; one made live opens the latest. Its frames
 * follow `clock`, a weather clock several layers share; without one the layer
 * builds its own on the page's world clock when first enabled and keeps it
 * for its lifetime; that clock never sends the world live. The feed may also
 * name its source with `sourceName(kind)`, `kind` being 'radar', 'lightning'
 * or 'satellite'; NOAA nowCOAST is named otherwise. */
export function createWeatherLayer({
  feed,
  clock: sharedClock,
  id = 'weather-radar',
  createRendering = createWeatherRendering,
  documentRef = globalThis.document,
  eventTarget = globalThis.window,
  matchMedia = globalThis.matchMedia?.bind(globalThis),
} = {}) {
  if (typeof feed?.getSnapshot !== 'function')
    throw new TypeError('Weather requires a snapshot source');
  // Without a shared clock the layer builds its own when first enabled, so a
  // layer never turned on leaves the world clock alone.
  let ownClock = null;
  let clock = sharedClock ?? null;
  // A feed may also supply decoded frames; see weatherFrameSource.
  const radar = id === 'weather-radar';
  const lightning = id === 'weather-lightning';
  const satellite = !radar && !lightning;
  let product = radar ? 'radar' : lightning ? 'lightning' : 'clouds-regional';
  const kind = () => KINDS[product];
  // A feed may name the source behind each product ('radar', 'lightning' or
  // 'satellite'); its row then says so before a manifest names it. A name
  // that fails, like a manifest's, leaves the built-in one.
  let sourceName = null;
  try {
    sourceName = weatherSourceName(feed.sourceName?.(kind().feedKind)) ?? null;
  } catch (cause) {
    console.warn('[weather] source name unavailable:', cause);
  }
  let opacity = 'strong';
  let infrared = 100;
  let layerOpacity = 1;
  let autoManaged = false;
  let lastAppliedAlpha = null;
  let viewer = null,
    rendering = null,
    manifest = null,
    request = null,
    listener = null;
  let destroyed = false;
  let enabled = false,
    loading = false;
  let generation = 0,
    error = null,
    removeCamera = null,
    removeCameraChanged = null;
  let motion = null;
  let runNavigation = null;
  let imageryHost = null;
  let hostCollection;
  let hostHidden = false;
  let hostStatus = null;
  let unregisterClock = null;
  let frameRequest = null;
  let noFrame = false;
  const baseAlpha = () =>
    opacity === 'light' ? (kind().lightAlpha ?? 0.4) : kind().alpha;
  const currentAltitudeM = () => {
    const height = findCamera(viewer)?.pose?.()?.height;
    return Number.isFinite(height) ? height : NaN;
  };
  const effectiveAlpha = () => {
    const base = baseAlpha();
    const floor = autoManaged ? 0 : RADAR_MANUAL_ALTITUDE_FLOOR;
    const alt = radar
      ? radarAltitudeOpacityFactor(currentAltitudeM(), { manualFloor: floor })
      : product === 'lightning'
        ? lightningAltitudeOpacityFactor(currentAltitudeM(), {
            manualFloor: floor,
          })
        : 1;
    return base * alt * layerOpacity;
  };
  const syncAlpha = ({ force = false } = {}) => {
    if (!rendering) return;
    const next = effectiveAlpha();
    if (
      !force &&
      lastAppliedAlpha !== null &&
      Math.abs(next - lastAppliedAlpha) <= 1e-4
    )
      return;
    lastAppliedAlpha = next;
    rendering.setAlpha(next);
  };
  // A product's own gap, and the delay after which its latest frame reads
  // late. A feed whose frames come further apart holds each frame, and waits
  // for the next, as long as its frames are apart (see atLeastFrameSpacing).
  const maxGap = () => atLeastFrameSpacing(kind().gapMs, manifest?.times ?? []);
  const clockState = () => clock?.getState() ?? IDLE_CLOCK;
  // Its mode and target alone (a host's own clock may offer only the whole
  // state).
  const clockMoment = () =>
    (clock?.getMoment ? clock.getMoment() : clock?.getState()) ?? IDLE_CLOCK;
  const isLatest = () => clockMoment().mode === 'latest';
  const getHost = () => imageryHost?.() ?? globeImageryHost(viewer);
  const notify = () => listener?.();
  const shownTime = () => (noFrame ? null : rendering?.getDiagnostics().time);
  // The row and readout follow the time through the panel
  // (`panelFollowsTime`); the clock only steers prefetching here.
  const onClock = () => {
    if (!clock.getState().advancing || suspended()) rendering?.cancelPrefetch();
  };
  let unsubscribeClock = clock?.subscribe(onClock) ?? null;
  const ensureClock = () => {
    if (clock) return;
    ownClock = createWeatherClock({ world: worldClock, shared: false });
    clock = ownClock;
    unsubscribeClock = clock.subscribe(onClock);
  };
  // Ages and delays are measured from the time the layer shows: the world
  // clock's time at a past time, the wall clock while live.
  const worldNow = () => {
    const shared = clockMoment();
    return shared.mode === 'history' && shared.target
      ? Date.parse(shared.target)
      : Date.now();
  };
  const observationDelayed = () => {
    if (!manifest?.latest) return false;
    const age = worldNow() - Date.parse(manifest.latest);
    const { delayMs } = kind();
    // Within the product's own delay it is on time however far apart its
    // frames come, so their times are not read.
    if (age <= delayMs) return false;
    return age > atLeastFrameSpacing(delayMs, manifest.times ?? []);
  };
  const suspended = () => hostHidden || documentRef?.hidden || motion?.matches;
  /** Forget the frames: abort their requests and drop the shown imagery and the manifest. */
  const dropFrames = () => {
    ++generation;
    frameRequest?.abort();
    frameRequest = null;
    noFrame = false;
    request?.abort();
    request = null;
    rendering?.cancelPrefetch();
    rendering?.clear();
    manifest = null;
    loading = false;
    error = null;
  };
  const onVisibility = () => {
    if (suspended()) rendering?.cancelPrefetch();
    void clock?.refresh();
    notify();
  };

  function checkHost(resume = true) {
    const host = getHost();
    const status = imageryHostStatus(host);
    const changed = host.collection !== hostCollection || hostStatus !== status;
    hostCollection = host.collection;
    hostStatus = status;
    hostHidden = status !== null;
    // Keep playback intent and the displayed time while the host is unavailable.
    if (!changed || !rendering) return;
    ++generation;
    rendering.rehome();
    loading = Boolean(request && !request.signal.aborted);
    if (enabled && resume) {
      void clock.refresh();
      if (!hostHidden && manifest && isLatest()) void show(manifest.latest);
    }
    notify();
  }
  const onMapStackChanged = () => checkHost();

  async function applyClockTime(time, { signal }) {
    if (!enabled || signal.aborted) return false;
    if (time !== null) return show(time, signal);
    ++generation;
    frameRequest?.abort();
    frameRequest = null;
    noFrame = true;
    rendering?.setHidden(true);
    loading = Boolean(request && !request.signal.aborted);
    notify();
    return true;
  }
  function registerClock() {
    if (unregisterClock || !rendering || !enabled || !clock) return;
    unregisterClock = clock.register({
      id,
      get maxGapMs() {
        return maxGap();
      },
      getTimes: () => manifest?.times ?? [],
      getShownTime: shownTime,
      apply: applyClockTime,
      isSuspended: suspended,
    });
  }
  async function warmNext(time) {
    if (!enabled || suspended() || !clockState().advancing) return;
    // The world plays on past the newest frame, never round to the first.
    const times = manifest?.times ?? [];
    const next = times[times.indexOf(time) + 1];
    if (!next) return;
    try {
      await rendering.prefetch(manifest, next, { infrared });
    } catch {
      // Speculative work must not change the displayed frame or playback state.
    }
  }
  async function show(time, signal) {
    checkHost(false);
    if (!enabled || hostHidden || !manifest?.times?.includes(time))
      return false;
    signal?.throwIfAborted();
    frameRequest?.abort();
    const controller = new AbortController();
    frameRequest = controller;
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const owner = ++generation;
    loading = true;
    notify();
    try {
      const ok = await rendering.setFrame(manifest, time, {
        signal: controller.signal,
        infrared,
      });
      if (owner !== generation || !enabled || controller.signal.aborted)
        return false;
      if (ok) {
        noFrame = false;
        rendering.setHidden(false);
        void warmNext(time);
      }
      error = ok
        ? null
        : msg('Frame unavailable; previous observation retained');
      return ok;
    } catch {
      if (owner === generation && !controller.signal.aborted)
        error = msg('Weather imagery unavailable');
      return false;
    } finally {
      signal?.removeEventListener('abort', abort);
      if (frameRequest === controller) frameRequest = null;
      if (owner === generation) {
        loading = Boolean(request && !request.signal.aborted);
        notify();
        if (isLatest()) void clock?.refresh();
      }
    }
  }
  const layer = {
    id,
    name: kind().name,
    icon: kind().icon,
    source: sourceName ?? 'NOAA nowCOAST · OBSERVED',
    updateInterval: kind().updateInterval,
    // The row and the Weather readout read the scene time; the panel reads
    // them again when it moves.
    panelFollowsTime: true,
    /** `disable` drops the frames and the manifest: nothing is held while off. */
    releasesMemoryOnDisable: true,
    init(nextViewer, { panel = null } = {}) {
      // The panels' handle: invalidated when the row or readout changed.
      listener = panel ? () => panel.invalidate() : null;
      viewer = nextViewer;
      rendering = createRendering({
        viewer,
        getHost,
        onChange: notify,
        frameSource: weatherFrameSource(feed),
      });
      checkHost(false);
      eventTarget?.addEventListener?.(
        'gev:map-stack-changed',
        onMapStackChanged,
      );
      syncAlpha({ force: true });
      motion = matchMedia?.('(prefers-reduced-motion: reduce)');
      motion?.addEventListener?.('change', onVisibility);
      documentRef?.addEventListener?.('visibilitychange', onVisibility);
      registerClock();
    },
    attachShellServices(services) {
      imageryHost =
        typeof services?.imageryHost === 'function'
          ? services.imageryHost
          : null;
      checkHost();
      runNavigation =
        typeof services?.runNavigation === 'function'
          ? services.runNavigation
          : null;
      notify();
    },
    enable() {
      // Destroyed, the layer stays off: no clock is built for it again.
      if (destroyed) return;
      enabled = true;
      ensureClock();
      syncAlpha();
      if (!removeCamera) {
        removeCamera =
          findCamera(viewer)?.on('moveEnd', () => {
            checkHost();
            syncAlpha();
            notify();
          }) ?? null;
      }
      if ((radar || product === 'lightning') && !removeCameraChanged) {
        removeCameraChanged =
          findCamera(viewer)?.on(
            'changed',
            () => {
              syncAlpha();
            },
            { threshold: 0.005 },
          ) ?? null;
      }
      registerClock();
    },
    disable() {
      // Who switched the layer on is Smart Layers' to say (`setAutoManaged`),
      // and stays as it said across a disable and the enable that follows.
      enabled = false;
      removeCamera?.();
      removeCamera = null;
      removeCameraChanged?.();
      removeCameraChanged = null;
      unregisterClock?.();
      unregisterClock = null;
      dropFrames();
    },
    async update(_viewer, { signal } = {}) {
      if (!enabled) return false;
      checkHost(false);
      request?.abort();
      const controller = new AbortController();
      if (signal?.aborted) controller.abort(signal.reason);
      request = controller;
      const abort = () => controller.abort(signal.reason);
      signal?.addEventListener('abort', abort, { once: true });
      loading = true;
      notify();
      try {
        signal?.throwIfAborted();
        const snapshot = await feed.getSnapshot({
          product,
          signal: controller.signal,
        });
        if (!enabled || controller.signal.aborted || request !== controller)
          return enabled && !signal?.aborted && request !== controller;
        if (snapshot.unavailable) {
          error = msg(
            'Weather source unavailable; previous observation retained',
          );
          return true;
        }
        manifest = snapshot;
        error = null;
        // The shown frame may stay; its credit follows the refreshed manifest.
        rendering?.updateSnapshot(snapshot);
        await clock.refresh();
        if (isLatest() && request === controller && !controller.signal.aborted)
          await show(snapshot.latest, controller.signal);
        return (
          enabled &&
          !signal?.aborted &&
          (!controller.signal.aborted || request !== controller)
        );
      } catch (cause) {
        if (controller.signal.aborted || request !== controller)
          return enabled && !signal?.aborted && request !== controller;
        error = cause?.message || msg('Weather unavailable');
        return true;
      } finally {
        signal?.removeEventListener('abort', abort);
        if (request === controller) {
          request = null;
          loading = Boolean(rendering?.getDiagnostics().loading);
          notify();
        }
      }
    },
    setParams(params = {}) {
      const nextInfrared = satellite
        ? params.infrared === 'full'
          ? 0
          : params.infrared === 'filtered'
            ? 100
            : params.infrared
        : null;
      const infraredChanged =
        satellite &&
        Number.isInteger(nextInfrared) &&
        nextInfrared >= 0 &&
        nextInfrared <= 100 &&
        nextInfrared !== infrared;
      if (infraredChanged) infrared = nextInfrared;
      if (['light', 'strong'].includes(params.opacity)) {
        opacity = params.opacity;
        syncAlpha({ force: true });
      }
      if (
        satellite &&
        ['clouds', 'clouds-regional'].includes(params.product) &&
        params.product !== product
      ) {
        product = params.product;
        dropFrames();
        void clock?.refresh();
        if (enabled) void layer.update(viewer);
      }
      if (infraredChanged && enabled && manifest) {
        if (!isLatest()) void clock.refresh();
        else void show(shownTime() || manifest.latest);
      }
      if (
        params.focus === true &&
        enabled &&
        manifest?.bounds &&
        runNavigation
      ) {
        const b =
          weatherDisplay(manifest).extent ??
          (lightning
            ? { west: 110, south: -25, east: 0, north: 80 }
            : manifest.bounds);
        runNavigation(() => {
          cameraOf(viewer).flyTo(
            {
              rect: {
                west: b.west,
                south: b.south,
                east: b.east,
                north: b.north,
              },
            },
            { durationS: motion?.matches ? 0 : 1.4 },
          );
        });
      }
      // Time is the world's: these move the world clock as its timeline
      // does, and every layer that follows it moves along. A step goes
      // through every shown observation's frames, and this row's own even
      // while it is suspended.
      // Play does nothing while every observation it would show is suspended
      // (reduced motion, a hidden page, no imagery host), as the row says.
      if (enabled)
        moveWorldTime(
          clock.world,
          [...clock.getTimeline(), ...(manifest?.times ?? [])],
          params,
          clock.getState().products.some(({ suspended }) => !suspended),
        );
      notify();
    },
    getParams() {
      return radar
        ? { opacity }
        : satellite
          ? { product, opacity, infrared }
          : { product, opacity };
    },
    getRowControls() {
      const shared = clockState();
      const followLatest = isLatest();
      // Source-described text is data: shown as is, never translated.
      const display = weatherDisplay(manifest);
      const missing =
        noFrame &&
        shared.mode === 'history' &&
        shared.products.find((entry) => entry.id === id)?.selected === null
          ? maxGap() / 60_000 < 60
            ? t('No frame within {gap} min of {time}', {
                gap: Math.round(maxGap() / 60_000),
                time: utc(shared.target),
              })
            : t('No frame within {gap} h of {time}', {
                gap: Math.round(maxGap() / 360_000) / 10,
                time: utc(shared.target),
              })
          : null;
      const time = shownTime();
      const relation =
        shared?.mode === 'history' && time
          ? Date.parse(time) === Date.parse(shared.target)
            ? 'synced'
            : Date.parse(time) < Date.parse(shared.target)
              ? 'nearest'
              : ''
          : '';
      const times = manifest?.times || [];
      const index = times.indexOf(time);
      const current = index >= 0;
      const age = time
        ? Math.max(0, Math.floor((worldNow() - Date.parse(time)) / 60000))
        : null;
      const lag =
        age === null
          ? ''
          : age >= 60
            ? t('{hours}h {minutes}m ago', {
                hours: Math.floor(age / 60),
                minutes: age % 60,
              })
            : t('{minutes}m ago', { minutes: age });
      const diagnostic = rendering?.getDiagnostics();
      // Errors are stored in English (stats, diagnostics); shown translated.
      const problem = error || diagnostic?.error;
      const shownProblem = problem ? translateFeedError(problem) : null;
      const shownHost = hostStatus ? t(hostStatus) : null;
      const b = manifest?.bounds;
      const camera = groundAtViewCentre(viewer);
      const lon = camera ? camera.lon : 0;
      const lat = camera ? camera.lat : 0;
      const outside =
        b &&
        camera &&
        (lon < b.west ||
          lon > b.east ||
          lat < b.south ||
          lat > b.north ||
          (display.extent
            ? !insideExtent(display.extent, lon, lat)
            : lightning && lon > 0 && lon < 110));
      let detail = time
        ? t('{state} · {time} · {lag}', {
            state: followLatest ? t('Observed') : t('History'),
            time: utc(time),
            lag,
          })
        : missing
          ? t('Observation unavailable')
          : t('Waiting for observation');
      if (relation === 'synced') detail = t('{detail} · synced', { detail });
      else if (relation === 'nearest')
        detail = t('{detail} · nearest', { detail });
      const infoHeading =
        radar && display.units !== undefined
          ? t('RADAR · {units}', { units: display.units })
          : kind().heading();
      const infoTime = time
        ? `${t('{state}: {time}', {
            state: followLatest ? t('Latest observation') : t('History'),
            time: utc(time),
          })}\n${[
            lag,
            current && !followLatest
              ? t('frame {index}/{total}', {
                  index: index + 1,
                  total: times.length,
                })
              : '',
            loading ? t('loading') : '',
          ]
            .filter(Boolean)
            .join(' · ')}`
        : [t('Observation: unavailable'), loading ? t('loading') : '']
            .filter(Boolean)
            .join(' · ');
      const coverageLine = display.coverage ?? kind().coverage();
      const infoCoverage = lightning
        ? `${coverageLine}\n${
            display.units === undefined
              ? t('Color: strikes/km²/min ×10³')
              : t('Color: {units}', { units: display.units })
          }`
        : coverageLine;
      const stops = display.legend ?? kind().stops;
      const infoMotion = motion?.matches
        ? t('Reduced motion · history playback unavailable')
        : '';
      const controls = {
        readout: true,
        summary: {
          label: kind().label(),
          coverage: display.coverage ?? kind().region(),
          shownTime: time,
          maxGapMinutes: Math.round(maxGap() / 60_000),
          detail,
          status:
            missing ||
            shownHost ||
            shownProblem ||
            (observationDelayed()
              ? t('Source observations delayed')
              : manifest?.stale
                ? t('Cached source')
                : loading
                  ? t('Loading next frame…')
                  : outside
                    ? t('Map center outside coverage')
                    : null),
          units: display.units ?? kind().units(),
          // Source units are data: the panel shows them untranslated.
          ...(display.units !== undefined ? { unitsVerbatim: true } : {}),
        },
        chips: [
          ...(satellite
            ? ['clouds-regional', 'clouds'].map((value) => ({
                id: value,
                label: KINDS[value].chip(),
                active: product === value,
                params: { product: value },
                title: KINDS[value].chipTitle(),
              }))
            : []),
          ...(satellite
            ? [
                {
                  id: 'filtered',
                  label: t('Clouds only'),
                  active: infrared === 100,
                  params: { infrared: 100 },
                  title: t(
                    'Apply the full cloud brightness key; 100% filter strength',
                  ),
                },
                {
                  id: 'full',
                  label: t('Full'),
                  active: infrared === 0,
                  params: { infrared: 0 },
                  title: t(
                    'Show the complete infrared image; 0% filter strength',
                  ),
                },
              ]
            : []),
          ...['light', 'strong'].map((value) => ({
            id: `opacity-${value}`,
            label: value === 'light' ? t('Soft') : t('Vivid'),
            active: opacity === value,
            params: { opacity: value },
            title: t('Image opacity; does not alter the observed values'),
          })),
          {
            id: 'coverage',
            label:
              display.coverage !== undefined || display.extent !== undefined
                ? t('View coverage')
                : kind().viewCoverage(),
            disabled: !manifest || !runNavigation,
            params: { focus: true },
          },
        ],
        legend: stops.map(([label, color]) => ({
          label: String(label),
          color,
          blurb: display.legend
            ? `${formatScaleLabel(label)} ${display.units}`
            : kind().blurb(formatScaleLabel(label)),
        })),
        info: hostHidden
          ? shownHost
          : `${infoHeading}\n${infoTime}${missing ? `\n${missing}` : ''}${manifest?.stale ? `\n${t('Cached source metadata')}` : ''}${shownProblem ? `\n${shownProblem}` : ''}\n${infoCoverage}${outside ? `\n${t('Map center is outside source coverage')}` : ''}${infoMotion ? `\n${infoMotion}` : ''}`,
        infoTitle: display.info ?? kind().infoTitle(),
      };
      controls.summary.settings = [
        ...(satellite
          ? [
              {
                id: 'region',
                label: t('REGION'),
                chips: controls.chips.filter(({ params }) => params.product),
              },
              {
                id: 'image',
                label: t('IMAGE'),
                chips: controls.chips.filter(
                  ({ params }) => params.infrared !== undefined,
                ),
                range: {
                  id: 'cloud-filter',
                  param: 'infrared',
                  min: 0,
                  max: 100,
                  step: 1,
                  value: infrared,
                  label: t('FILTER'),
                  unit: '%',
                  ariaLabel: t('Cloud filter strength'),
                  commitOnChange: true,
                },
              },
            ]
          : []),
        {
          id: 'opacity',
          label: t('OPACITY'),
          chips: controls.chips.filter(({ params }) => params.opacity),
        },
      ];
      controls.summary.actions = controls.chips.filter(
        ({ id }) => id === 'coverage',
      );
      return controls;
    },
    getStats() {
      const { source } = weatherDisplay(manifest);
      return {
        count: shownTime() ? 1 : 0,
        countLabel: isLatest() ? t('Observed') : t('History'),
        lastUpdate: shownTime() ? Date.parse(shownTime()) : null,
        // At a past time the frame's age counts from that time, as the
        // layer's own readout does, not from the wall clock.
        ...(clockMoment().mode === 'history' ? { atMs: worldNow() } : {}),
        loading,
        error: error || rendering?.getDiagnostics().error || null,
        stale: Boolean(manifest?.stale || observationDelayed()),
        ...(source === undefined && sourceName === null
          ? { source: 'NOAA nowCOAST' }
          : // Source text is data: the panel shows it untranslated.
            { source: source ?? sourceName, sourceVerbatim: true }),
        observedAt: shownTime(),
      };
    },
    setLayerOpacity(value) {
      const clamped = Number.isFinite(value)
        ? Math.max(0, Math.min(1, value))
        : 1;
      if (clamped === layerOpacity) return;
      layerOpacity = clamped;
      syncAlpha();
    },
    setAutoManaged(value) {
      const next = Boolean(value);
      if (next === autoManaged) return;
      autoManaged = next;
      syncAlpha();
    },
    getDiagnostics() {
      const shared = clockState();
      return {
        ...rendering?.getDiagnostics(),
        effectiveAlpha: lastAppliedAlpha,
        autoManaged,
        playing: shared.advancing,
        followLatest: isLatest(),
        clock: {
          mode: shared.mode,
          target: shared.target,
          playing: shared.advancing,
        },
        historyFrames: manifest?.times?.length || 0,
      };
    },
    destroy() {
      destroyed = true;
      layer.disable();
      unsubscribeClock?.();
      unsubscribeClock = null;
      ownClock?.destroy();
      if (ownClock) clock = ownClock = null;
      removeCamera?.();
      removeCamera = null;
      removeCameraChanged?.();
      removeCameraChanged = null;
      motion?.removeEventListener?.('change', onVisibility);
      documentRef?.removeEventListener?.('visibilitychange', onVisibility);
      eventTarget?.removeEventListener?.(
        'gev:map-stack-changed',
        onMapStackChanged,
      );
      runNavigation = null;
      imageryHost = null;
      viewer = null;
      rendering = null;
      listener = null;
    },
  };
  return layer;
}
