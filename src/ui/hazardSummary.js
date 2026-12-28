import { upperFirst } from '../data/sentenceCase.js';
import { formatNumber, formatUtcStamp, t } from '../i18n/index.js';
import { contextAgeText, frpNumber } from './contextTime.js';
import { cardFactText, factLabel, factValue } from './stores/entityCard.js';

const joined = (...parts) => parts.filter(Boolean).join(' · ');
const fact = (card, field) => card.facts?.find((item) => item.field === field);
const number = (value) => (Number.isFinite(value) ? value : null);
const keptNumber = (card, field) => number(fact(card, field)?.words?.values?.n);
const ago = (ms) =>
  ms === null ? '' : contextAgeText(Math.max(0, Date.now() - ms));

/** A hazard card's own values: the live record's, else the facts kept on its card; null without either. */
export function hazardFacts(module, card) {
  if (card?.layerId !== 'earthquakes' && card?.layerId !== 'local-firms')
    return null;
  const record = module?.getContextRecord?.(card.identity?.id) ?? null;
  const presentation = record?.presentation ?? {};
  if (card.layerId === 'earthquakes') {
    const values = {
      kind: 'quake',
      record,
      presentation,
      magnitude: record
        ? number(record.magnitude)
        : keptNumber(card, 'magnitude'),
      depthKm: record ? number(record.depthKm) : keptNumber(card, 'depthKm'),
      timeMs: number(record ? record.timeMs : card.observedAtMs),
    };
    return record ||
      values.magnitude !== null ||
      values.depthKm !== null ||
      values.timeMs !== null
      ? values
      : null;
  }
  const values = {
    kind: 'fire',
    record,
    presentation,
    frpMw: record ? number(record.frp) : keptNumber(card, 'frp'),
    confidence: number(presentation.numericConfidence),
    confidenceWord:
      presentation.confidenceWord || cardFactText(card, 'confidence') || '',
    satellite: record ? record.satellite : cardFactText(card, 'satellite'),
    sensor: record ? record.sensor : cardFactText(card, 'sensor'),
    detectedAtMs: number(record ? record.acqTime : card.observedAtMs),
  };
  return record ||
    values.frpMw !== null ||
    values.confidence !== null ||
    values.confidenceWord ||
    values.satellite ||
    values.sensor ||
    values.detectedAtMs !== null
    ? values
    : null;
}

function quakeSummary(card, facts) {
  const { magnitude, depthKm: depth, timeMs: at } = facts;
  const shown = facts.presentation;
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
      at !== null && { label: t('Time'), value: formatUtcStamp(at) },
      magnitude !== null && {
        label: t('Magnitude'),
        value: joined(t('M {n}', { n: mag }), severity),
        fields: ['magnitude'],
      },
      depth !== null && {
        label: t('Depth'),
        value: joined(km, band),
        fields: ['depthKm'],
      },
      link && { label: t('Source'), value: link.text, link },
    ].filter(Boolean),
  };
}

function fireSummary(card, facts, module) {
  const { record, presentation: shown, frpMw: power } = facts;
  const value = power === null ? '—' : frpNumber(power);
  const confidence =
    facts.confidence === null ? null : Math.round(facts.confidence * 100);
  const confidenceText = joined(
    confidence === null ? '' : `${formatNumber(confidence)} %`,
    facts.confidenceWord,
  );
  const { satellite, sensor, detectedAtMs: at } = facts;
  const source = joined(satellite, sensor !== satellite && sensor);
  const slider = record && module?.getRowControls?.()?.slider;
  const mw = t('{n} MW', { n: value });
  return {
    layer: card.layerId,
    lead: {
      value,
      unit: 'MW',
      // Alone on a chip the word starts a sentence; in the row it follows one.
      chip: shown.confidenceWord && upperFirst(shown.confidenceWord),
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
      confidenceText && {
        label: t('Confidence'),
        value: confidenceText,
        fields: ['confidence'],
      },
      source && {
        label: t('Satellite'),
        value: source,
        fields: ['satellite', 'sensor'],
      },
      at !== null && { label: t('Detected'), value: formatUtcStamp(at) },
    ].filter(Boolean),
  };
}

/**
 * What a summary row is found by under a search: its own label and value,
 * and the label and both value forms of each card fact it stands for
 * (Sensor; 5.4 beside M 5,4).
 */
export function hazardRowSearchFields(row, card) {
  return [
    row.label,
    row.value,
    ...(row.fields ?? []).flatMap((field) => {
      const fact = card?.facts?.find((item) => item.field === field);
      return fact ? [factLabel(fact), factValue(fact), fact.value] : [];
    }),
  ];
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
  const facts = hazardFacts(module, card);
  if (!facts) return null;
  return facts.kind === 'quake'
    ? quakeSummary(card, facts)
    : fireSummary(card, facts, module);
}
