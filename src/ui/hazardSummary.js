import { formatNumber, t } from '../i18n/index.js';
import { contextAgeText, frpNumber, utcStamp } from './contextTime.js';
import { factValue } from './stores/entityCard.js';

const joined = (...parts) => parts.filter(Boolean).join(' · ');
const fact = (card, field) => card.facts?.find((item) => item.field === field);
const number = (value) => (Number.isFinite(value) ? value : null);
const keptNumber = (card, field) => number(fact(card, field)?.words?.values?.n);
const ago = (ms) =>
  ms === null ? '' : contextAgeText(Math.max(0, Date.now() - ms));

function quakeSummary(card, record) {
  const magnitude = record
    ? number(record.magnitude)
    : keptNumber(card, 'magnitude');
  const depth = record ? number(record.depthKm) : keptNumber(card, 'depthKm');
  const at = number(record ? record.timeMs : card.observedAtMs);
  if (!record && magnitude === null && depth === null && at === null)
    return null;
  const shown = record?.presentation ?? {};
  const severity =
    shown.severity && t(shown.severity, { context: 'earthquake' });
  const band = shown.depthBand && t(shown.depthBand, { context: 'earthquake' });
  const link = shown.link && { href: shown.link, text: 'USGS ↗' };
  const mag =
    magnitude === null
      ? '—'
      : formatNumber(magnitude, {
          minimumFractionDigits: 1,
          maximumFractionDigits: 1,
        });
  const km =
    depth !== null &&
    t('{n} km', { n: formatNumber(depth, { maximumFractionDigits: 1 }) });
  return {
    layer: card.layerId,
    lead: { value: mag, chip: severity, meta: { text: ago(at), link } },
    bar:
      depth === null
        ? null
        : {
            label: joined(t('Depth'), km, band),
            ariaLabel: [`${t('Depth')} ${km}`, band].filter(Boolean).join(', '),
            fill: {
              pct: Math.min(100, Math.max(2, (depth / 700) * 100)),
              color: shown.depthColor,
            },
            marks: [10, 42.86],
            ticks: [
              { label: '0', left: 0 },
              { label: '70', left: 10 },
              { label: '300', left: 42.86 },
              { label: t('{n} km', { n: formatNumber(700) }), right: 0 },
            ],
          },
    rows: [
      at !== null && { label: t('Time'), value: utcStamp(at) },
      magnitude !== null && {
        label: t('Magnitude'),
        value: joined(t('M {n}', { n: mag }), severity),
      },
      depth !== null && { label: t('Depth'), value: joined(km, band) },
      link && { label: t('Source'), value: link.text, link },
    ].filter(Boolean),
  };
}

function fireSummary(card, record, module) {
  const shown = record?.presentation ?? {};
  const power = record ? number(record.frp) : keptNumber(card, 'frp');
  const value = power === null ? '—' : frpNumber(power);
  const numeric =
    shown.numericConfidence === undefined && record?.sensor === 'MODIS'
      ? record.confidence
      : shown.numericConfidence;
  const confidence = Number.isFinite(numeric)
    ? Math.round(numeric * 100)
    : null;
  const confidenceText = joined(
    confidence === null ? '' : `${formatNumber(confidence)} %`,
    shown.confidenceWord || factValue(fact(card, 'confidence')),
  );
  const satellite = record
    ? record.satellite
    : factValue(fact(card, 'satellite'));
  const sensor = record ? record.sensor : factValue(fact(card, 'sensor'));
  const source = joined(satellite, sensor !== satellite && sensor);
  const at = number(record ? record.acqTime : card.observedAtMs);
  if (!record && power === null && !confidenceText && !source && at === null)
    return null;
  const slider = record && module?.getRowControls?.()?.slider;
  const mw = t('{n} MW', { n: value });
  return {
    layer: card.layerId,
    lead: {
      value,
      unit: 'MW',
      chip: shown.confidenceWord,
      meta: { text: joined(ago(at), source) },
    },
    bar: Number.isFinite(shown.frpAt)
      ? {
          label: joined(t('Fire power'), mw),
          ariaLabel: `${t('Fire power')} ${mw}`,
          mark: Math.min(100, Math.max(1.5, shown.frpAt * 100)),
          track: slider?.track,
          ticks: (slider?.ticks ?? []).map((tick) => ({
            label: tick.label,
            left: tick.at * 100,
          })),
        }
      : null,
    rows: [
      confidenceText && { label: t('Confidence'), value: confidenceText },
      source && { label: t('Satellite'), value: source },
      at !== null && { label: t('Detected'), value: utcStamp(at) },
    ].filter(Boolean),
  };
}

/** Live hazard reading or the last facts retained on its card. */
export function hazardSummary(store, card) {
  if (
    !card ||
    (card.layerId !== 'earthquakes' && card.layerId !== 'local-firms')
  )
    return null;
  void store.layerRevision;
  void store.tick;
  const module = store.layerModule(card.layerId);
  const record = module?.getContextRecord?.(card.identity?.id);
  return card.layerId === 'earthquakes'
    ? quakeSummary(card, record)
    : fireSummary(card, record, module);
}
