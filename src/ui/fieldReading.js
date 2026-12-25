import { t } from '../i18n/index.js';
import { contextAgeText } from './contextTime.js';
import {
  CONTEXT_EXEMPT,
  inspectorFeedLabel,
  presentLayerRow,
} from './layerRowState.js';

// Field layers have no item kind of their own, so no icon of their own.
export const FIELD_ICONS = Object.freeze({
  wind: 'air',
  'ocean-currents': 'water_drop',
  'gnss-integrity': 'my_location',
  'recent-imagery': 'satellite_alt',
  'air-quality': 'eco',
});

// Readings that are observations, whose age is worth showing.
const OBSERVED = new Set(['air-quality', 'gnss-integrity']);

// A layer's own band colour (its legend's), as a plain hex colour.
export const LEGEND_COLOR = /^#[0-9a-f]{3,8}$/i;

/**
 * A field layer's reading at a point (`store.valueAt`), worded as the
 * Context panel shows it: `{value, detail, age}`, plus `{level, color}` for a
 * value in one of the layer's legend bands, `{short, measure}` when the layer
 * words it in short too, `credit` for a source to credit beside the value,
 * `offLegend` for a reading on another scale,
 * and `empty` for no value (`…` while the layer is still asking), or null
 * for a layer that is not a field. A read that failed shows the layer's feed
 * state, never a value. With `omitOutsideCoverage`, a point the layer says is
 * outside its coverage (`outsideCoverage`) has no reading either.
 * @param {object|null|undefined} found What `valueAt` returned.
 * @param {{id: string, tone: string, toneText: string}} layer
 * @param {{emptyValue?: string, emptyDetail?: string, now?: number,
 *   omitOutsideCoverage?: boolean}} [words]
 */
export function fieldReading(
  found,
  layer,
  {
    emptyValue = '—',
    emptyDetail = '',
    now = Date.now(),
    omitOutsideCoverage = false,
  } = {},
) {
  if (found === undefined) return null;
  if (omitOutsideCoverage && found?.outsideCoverage === true) return null;
  // Still loading, or the layer still asking for this point (`pending`): no
  // reading yet, which is not "no value".
  if ((found === null && layer.tone === 'loading') || found?.pending === true)
    return { value: '…', detail: '', age: '', empty: true, pending: true };
  if (
    found?.readFailed ||
    (found === null && ['unavailable', 'degraded'].includes(layer.tone))
  ) {
    const healthy = layer.tone === 'nominal' || layer.tone === 'loading';
    return {
      value: healthy ? inspectorFeedLabel('unavailable') : layer.toneText,
      detail: '',
      age: '',
      failed: true,
      failedTone: healthy ? 'unavailable' : layer.tone,
    };
  }
  // An observed product, or a reading that stopped updating, says when it
  // was last updated.
  const stale = Boolean(
    found?.value && found.stale && layer.tone === 'nominal',
  );
  const age =
    (OBSERVED.has(layer.id) || stale) && Number.isFinite(found?.at)
      ? t('Updated {age}', { age: contextAgeText(Math.max(0, now - found.at)) })
      : '';
  const band =
    found?.value &&
    typeof found.level === 'string' &&
    LEGEND_COLOR.test(found.color)
      ? { level: found.level, color: found.color }
      : {};
  // A band in short (`short`, "< 2%") and the name of what it measures
  // (`measure`), for a place too narrow for the whole value; the source the
  // value must be credited to beside it (`credit`, 'open-meteo').
  const words = Object.fromEntries(
    ['short', 'measure', 'credit']
      .filter(
        (key) => found?.value && typeof found[key] === 'string' && found[key],
      )
      .map((key) => [key, found[key]]),
  );
  return {
    value: found?.value || (found?.reason ? '—' : emptyValue),
    detail: found?.reason || found?.detail || (found?.value ? '' : emptyDetail),
    // A reading that stopped updating carries its age as its feed state,
    // beside the state's dot, in the usual colour.
    age: stale ? '' : age,
    ...(stale ? { tone: 'stale', toneText: age || t('Cached') } : {}),
    ...words,
    ...(found?.value && found.offLegend === true && { offLegend: true }),
    ...(found?.value ? band : { empty: true }),
  };
}

/**
 * Each field layer that is on, read at a point as a card's Conditions here
 * reads it: the row, its feed state, what valueAt gave and its reading; a
 * layer with no reading is left out.
 */
export function fieldReadingsAt(
  store,
  lat,
  lon,
  { ownLayer = '', omitOutsideCoverage = true } = {},
) {
  return store
    .liveLayers()
    .filter((row) => !CONTEXT_EXEMPT.includes(row.id) && row.id !== ownLayer)
    .flatMap((row) => {
      let found;
      try {
        found = store.valueAt(row.id, lat, lon);
      } catch {
        found = { readFailed: true };
      }
      const presented = presentLayerRow(row);
      const { tone } = presented;
      const layer = {
        id: row.id,
        tone,
        toneText: inspectorFeedLabel(tone, presented),
      };
      const reading = fieldReading(found, layer, {
        emptyValue: t('No reading here'),
        omitOutsideCoverage,
      });
      return reading ? [{ row, layer, found, reading }] : [];
    });
}
