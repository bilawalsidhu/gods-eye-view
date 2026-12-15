import { formatNumber, msg, t } from '../../i18n/index.js';
import { NO_IMAGERY_HOST } from '../../maps/imageryHost.js';
import { findDraw, findFrame } from '../../render/rendererOf.js';
import { translateFeedError } from '../../ui/statusText.js';
import { WEATHER_IMAGERY_Z } from '../weather/imageryOrder.js';
import {
  followShellLift,
  globeImageryHost,
  WEATHER_SHELL_HEIGHTS,
} from '../weather/shellPlacement.js';
import {
  SEA_STATE_BANDS,
  createSeaStateRaster,
  sampleSeaState,
} from './model.js';
export * from './model.js';
export { createSeaStateSource } from './source.js';

const WORLD = Object.freeze({ west: -180, south: -90, east: 180, north: 90 });
let shells = 0;

/**
 * Band names as marine terms. Moderate and High already name air-quality
 * bands, so each takes the `sea state` context and its own translation.
 */
const BAND_NAMES = Object.freeze({
  1: () => t('Calm', { context: 'sea state' }),
  2: () => t('Smooth', { context: 'sea state' }),
  3: () => t('Slight', { context: 'sea state' }),
  4: () => t('Moderate', { context: 'sea state' }),
  5: () => t('Rough', { context: 'sea state' }),
  6: () => t('Very rough', { context: 'sea state' }),
  7: () => t('High', { context: 'sea state' }),
  8: () => t('Very high', { context: 'sea state' }),
  9: () => t('Phenomenal', { context: 'sea state' }),
});

/** `YYYY-MM-DD HH:MM UTC`, or null for an unreadable time. */
function utcMinute(iso) {
  const ms = Date.parse(iso);
  return Number.isFinite(ms)
    ? `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`
    : null;
}

/**
 * Own one significant-wave-height display: a global ECMWF IFS forecast field
 * drawn as one texture in WMO sea-state bands, on the globe or, over 3D
 * tiles, on a raised shell. The field is global, so the camera never causes
 * a request; it refreshes hourly like wind.
 */
export function createSeaStateLayer({
  source,
  createCanvas = () => document.createElement('canvas'),
} = {}) {
  if (typeof source?.getSnapshot !== 'function')
    throw new TypeError('Sea state layer requires a snapshot source');
  let viewer = null;
  let enabled = false;
  let request = null;
  let field = null;
  let error = null;
  let imageryError = null;
  let loading = false;
  let imageryHost = null;
  let removeDrawn = null;
  let installedKind = null;
  /** @type {{ invalidate: () => void } | null} the panels' handle, from init */
  let panel = null;
  const notify = () => panel?.invalidate();

  const host = () => imageryHost?.() ?? globeImageryHost(viewer);

  function removeImagery() {
    removeDrawn?.();
    removeDrawn = null;
    installedKind = null;
  }

  function install() {
    removeImagery();
    imageryError = null;
    if (!enabled || !field || !viewer) return;
    const { collection, kind } = host();
    if (kind === 'none') {
      imageryError = NO_IMAGERY_HOST;
      return;
    }
    const raster = createSeaStateRaster(field);
    if (!raster) return; // a flat-calm world draws nothing, which is correct
    const draw = kind === 'tileset' ? findDraw(viewer) : null;
    if (kind === 'tileset' ? !draw?.field : !collection?.add) {
      imageryError = msg('Globe imagery unavailable');
      return;
    }
    try {
      const texture = createCanvas();
      texture.width = raster.width;
      texture.height = raster.height;
      const ctx = texture.getContext('2d');
      const pixels = ctx.createImageData(raster.width, raster.height);
      pixels.data.set(raster.rgba);
      ctx.putImageData(pixels, 0, 0);
      if (kind === 'tileset') {
        const id = `sea-state-shell:${(shells += 1)}`;
        const raised = draw.field({
          kind: 'rasterShell',
          id,
          image: { canvas: texture, key: id },
          rectangle: WORLD,
          heightM: WEATHER_SHELL_HEIGHTS['sea-state'],
          alpha: 1,
        });
        const offLift = followShellLift(viewer, (liftM) =>
          raised.update({ liftM }),
        );
        removeDrawn = () => {
          offLift();
          raised.dispose();
        };
      } else {
        const imagery = collection.add({
          kind: 'single-image',
          image: texture,
          rectangle: WORLD,
          zOrder: WEATHER_IMAGERY_Z['sea-state'],
        });
        imagery.drapeOn = 'surface';
        removeDrawn = () => imagery.remove();
      }
      installedKind = kind;
      findFrame(viewer)?.requestRender?.('sea-state');
    } catch {
      removeImagery();
      imageryError = msg('Globe field image unavailable');
    }
  }

  const layer = {
    id: 'sea-state',
    name: 'Sea state',
    icon: '🌊',
    source: 'ECMWF IFS · WAVE FORECAST',
    updateInterval: 3600_000,
    init(nextViewer, { panel: panels = null } = {}) {
      panel = panels;
      viewer = nextViewer;
    },
    attachShellServices(services) {
      imageryHost =
        typeof services?.imageryHost === 'function'
          ? services.imageryHost
          : null;
      layer.rehome();
    },
    /** Move the texture when the map source changes between globe and tiles. */
    rehome() {
      if (!enabled || !field) return;
      if (host().kind !== installedKind) install();
    },
    enable() {
      enabled = true;
      if (field) install();
    },
    disable() {
      enabled = false;
      request?.abort();
      request = null;
      loading = false;
      field = null;
      error = null;
      imageryError = null;
      removeImagery();
    },
    async update(nextViewer, { signal } = {}) {
      if (!enabled) return false;
      if (nextViewer) viewer = nextViewer;
      request?.abort();
      const controller = new AbortController();
      const abort = () => controller.abort(signal.reason);
      if (signal?.aborted) controller.abort(signal.reason);
      signal?.addEventListener('abort', abort, { once: true });
      request = controller;
      loading = true;
      notify();
      try {
        const snapshot = await source.getSnapshot({
          signal: controller.signal,
        });
        // A newer update, disable and the caller's own signal each abort this
        // controller, so it says whether the answer is still wanted, even
        // from a source that ignores the signal.
        if (controller.signal.aborted) return false;
        field = snapshot;
        error = null;
        install();
        return true;
      } catch (cause) {
        if (controller.signal.aborted) return false;
        // A failed refresh keeps the field already on the globe.
        error = cause?.message || msg('Sea state unavailable');
        return true;
      } finally {
        signal?.removeEventListener('abort', abort);
        if (request === controller) {
          request = null;
          loading = false;
          notify();
        }
      }
    },
    destroy() {
      layer.disable();
      viewer = null;
      imageryHost = null;
      panel = null;
    },
    /** Significant wave height under a point, in metres, or null. */
    sampleAt(lon, lat) {
      return field ? sampleSeaState(field, lon, lat) : null;
    },
    getStats() {
      const run = Date.parse(field?.runIso);
      return {
        count: field ? 1 : 0,
        countLabel:
          field && Number.isFinite(field.maxValue)
            ? t('Max {height} m', {
                height: formatNumber(field.maxValue, {
                  maximumFractionDigits: 1,
                }),
              })
            : undefined,
        loading,
        lastUpdate: Number.isFinite(run) ? run : null,
        validTime: field ? utcMinute(field.validIso) : null,
        stale: Boolean(field?.stale),
        error: error || imageryError,
        source: 'ECMWF IFS',
        fallback: false,
      };
    },
    getRowControls() {
      if (!enabled) return null;
      const valid = field ? utcMinute(field.validIso) : null;
      return {
        info:
          (valid ? t('Forecast valid {time}', { time: valid }) : '') +
          (error ? `${valid ? ' · ' : ''}${translateFeedError(error)}` : ''),
        infoTitle: t(
          'Significant wave height, the mean of the highest third of waves, from the ECMWF IFS wave model at 0.25°, shown at 0.5°. A model forecast, not an observation. Bands follow the WMO sea-state scale. Land and calm water are left clear.',
        ),
        // Named bands, not a graded scale: Inspect draws no gradient for them.
        legendCategorical: true,
        legend: SEA_STATE_BANDS.filter(({ alpha }) => alpha > 0)
          .reverse()
          .map((band) => ({
            label: BAND_NAMES[band.code]?.() ?? band.name,
            color: band.color,
            blurb: t('Above {height} m', {
              height: formatNumber(band.min),
            }),
          })),
      };
    },
  };
  return layer;
}
