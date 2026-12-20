import { fromDegrees, toLonLatH } from '../../geo/ellipsoid.js';
import { formatNumber, t } from '../../i18n/index.js';
import { inputFor } from '../../input/dispatcher.js';
import { hexColor } from '../../render/color.js';
import { frameLabel, readingText } from './labels.js';
import { SAMPLE_MARKER_COLOR } from './policy.js';

export const TEMPERATURE_OVERLAY_SOURCE_ID = 'surface-temperature';

/** Readout marker size; the card's gap and leader clear it. */
const READOUT_MARKER_PX = 11;

/**
 * Overlay card for a sample: the reading (or why there is none) as the title,
 * its qualifiers below.
 * @param {string} title Card title.
 * @param {Array<string>} lines Card body lines.
 * @param {{x:number, y:number, z:number}} position Readout anchor (ECEF).
 * @returns {object} World-overlay entry.
 */
export function readoutEntry(title, lines, position) {
  const gapPx = READOUT_MARKER_PX + 8;
  return {
    id: 'readout',
    position,
    variant: 'selected',
    title,
    details: lines,
    accent: SAMPLE_MARKER_COLOR,
    selected: true,
    protected: true,
    priority: Number.MAX_SAFE_INTEGER,
    gapPx,
    leaderOffsetPx: gapPx - 6,
    horizonCull: true,
    terrainOcclusion: false,
  };
}

/**
 * Click-to-read for the temperature overlay.
 *
 * The overlay is imagery, so there is no entity to pick and nothing on screen
 * says what a colour means at a given spot. This turns a click into a reading
 * of the published product at that point.
 */
export function createSampling({ state: layerState, services, parts, source }) {
  const { governorRequestRender } = services.render;
  const overlay = services.overlay;

  function clearReadout() {
    layerState.sampleSet?.clear();
    overlay?.clearSource(TEMPERATURE_OVERLAY_SOURCE_ID);
    layerState.sample = null;
    parts.playback?.refreshPanel();
    governorRequestRender('temperature-sample-clear');
  }

  /**
   * The headline for a sample: the reading itself, or why there is none.
   * @param {object} sample Sample outcome.
   * @returns {string} Card title.
   */
  function readoutTitle(sample) {
    if (sample.outcome === 'measured') return readingText(sample.stop);
    if (sample.outcome === 'no-value') return t('No clear-sky value');
    if (sample.outcome === 'no-tile') return t('No tile for this point');
    if (sample.outcome === 'outside-projection')
      return t('Outside the projection');
    return t('Sample unavailable');
  }

  /**
   * Context under the headline — never the reading again.
   *
   * Every line qualifies the number rather than repeating it: what quantity it
   * is, how coarse the source grid is, and which month it came from. A reader who
   * takes the figure without those three has the wrong idea of it.
   * @param {object} sample Sample outcome.
   * @returns {Array<string>} Card body lines.
   */
  function readoutLines(sample) {
    const lines = [];
    // The month itself is named on the frame line below; this line only
    // has to say which quantity the number is, because land surface temperature
    // and air temperature differ by tens of degrees in sun.
    if (sample.outcome === 'measured')
      lines.push(t('land surface temperature'));
    // Cloud, water, or outside the retrieval. Saying so is the whole point: a
    // gap here is not a mild temperature.
    else if (sample.outcome === 'no-value')
      lines.push(t('cloud, water or unretrieved'));
    // The measurement grid, not the finer display tile it was drawn on.
    if (sample.sourceGrid)
      lines.push(
        t('{degrees}° grid, ~{km} km nominal', {
          degrees: formatNumber(sample.sourceGrid.degrees),
          km: formatNumber(sample.sourceGrid.nominalKm),
        }),
      );
    lines.push(frameLabel(layerState.date));
    return lines;
  }

  function renderReadout(sample) {
    if (!layerState.sampleSet) return;
    const position = fromDegrees(sample.longitude, sample.latitude);
    layerState.sampleSet.set([
      {
        id: 'temperature-sample',
        pos: position,
        pixelSize: READOUT_MARKER_PX,
        color: hexColor(SAMPLE_MARKER_COLOR),
        outlineColor: [0, 0, 0, 0.85],
        outlineWidth: 2,
        disableDepthTest: Number.POSITIVE_INFINITY,
      },
    ]);
    overlay?.setVisible(TEMPERATURE_OVERLAY_SOURCE_ID, true);
    overlay?.setEntries(
      TEMPERATURE_OVERLAY_SOURCE_ID,
      [readoutEntry(readoutTitle(sample), readoutLines(sample), position)],
      { cohortLimit: 1, collisionCapacity: 1, moving: false },
    );
    parts.playback?.refreshPanel();
    governorRequestRender('temperature-sample');
  }

  /**
   * Read the shown frame at a geographic point and show the result.
   *
   * A newer read supersedes an older one, and a result that lands after the
   * frame changed is dropped: the card must describe the imagery under it.
   * @param {number} latitude Degrees north.
   * @param {number} longitude Degrees east.
   * @returns {Promise<void>} Resolves once the readout settles.
   */
  async function readPoint(latitude, longitude) {
    const date = layerState.date;
    layerState.sampleAbort?.abort();
    const requestAbort = new AbortController();
    layerState.sampleAbort = requestAbort;
    layerState.sampling = true;
    governorRequestRender('temperature-sampling');
    const current = () =>
      !requestAbort.signal.aborted &&
      layerState.sampleAbort === requestAbort &&
      layerState.enabled &&
      layerState.date === date;
    try {
      const sample = await source.sample({
        latitude,
        longitude,
        date,
        signal: requestAbort.signal,
      });
      if (!current()) return;
      // Outcomes without a reading (no tile, outside the projection) carry no
      // coordinates of their own; the card still belongs at the clicked point.
      layerState.sample = { latitude, longitude, ...sample };
      renderReadout(layerState.sample);
    } catch (error) {
      if (!current() || error?.name === 'AbortError') return;
      layerState.sample = { outcome: 'error', latitude, longitude };
      renderReadout(layerState.sample);
    } finally {
      if (layerState.sampleAbort === requestAbort) {
        layerState.sampleAbort = null;
        layerState.sampling = false;
      }
    }
  }

  /**
   * Sample the shown frame at the ground under a click.
   * @param {{x:number, y:number, z:number}|null} ground Clicked point (ECEF).
   * @returns {Promise<void>} Resolves once the readout settles.
   */
  async function sampleAt(ground) {
    if (!layerState.viewer || !layerState.enabled || !layerState.date) return;
    if (!ground) return;
    const { lat, lon } = toLonLatH(ground);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    return readPoint(lat, lon);
  }

  /**
   * Re-read the pinned point against the frame now shown, if one is pinned.
   * @returns {Promise<void>|void} Resolves once the readout settles.
   */
  function refreshReadout() {
    const sample = layerState.sample;
    if (!sample || !Number.isFinite(sample.latitude)) return;
    if (!Number.isFinite(sample.longitude)) return;
    return readPoint(sample.latitude, sample.longitude);
  }

  function installInteraction(viewer) {
    if (layerState.offClick) return;
    // The dispatcher holds clicks back while a tool has the pointer.
    layerState.offClick = inputFor(viewer).onClick((event) => {
      if (!layerState.enabled || event.overlay) return;
      // Read the ground, not what was hit: a click on another layer's marker
      // still names this point on the map.
      void sampleAt(event.ground());
    });
  }

  return {
    installInteraction,
    sampleAt,
    refreshReadout,
    clearReadout,
    readoutTitle,
    readoutLines,
  };
}
