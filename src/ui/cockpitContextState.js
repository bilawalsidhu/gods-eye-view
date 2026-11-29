/**
 * The Cockpit Contact card's state as it first renders. It needs only the
 * i18n module, so the controller and the view can both read it.
 */
import { t } from '../i18n/index.js';

/** Default cohort tiles for aircraft and vessel domains, in display order. */
const DEFAULT_CONTEXT_TILES = Object.freeze([
  { id: 'flights', labelKey: 'FLT', translateLabel: true },
  { id: 'military', labelKey: 'MIL', translateLabel: true },
  { id: 'ais-live-vessels', labelKey: 'AIS', translateLabel: false },
  { id: 'military-installations', labelKey: 'SITE', translateLabel: true },
]);

/**
 * The card before any update: navigation on, counts and readouts empty,
 * weather off. The controller keeps it, changes it in place and publishes a
 * copy; `CockpitContext` renders it.
 * @returns {object}
 */
export function createContextState() {
  const tiles = DEFAULT_CONTEXT_TILES.map((spec) => ({
    id: spec.id,
    label: spec.translateLabel ? t(spec.labelKey) : spec.labelKey,
    translateLabel: spec.translateLabel,
    count: '—',
    unknown: false,
    off: false,
    filterable: spec.id === 'flights' || spec.id === 'military',
    active: false,
    source: '—',
  }));
  return {
    domain: 'aircraft',
    state: null,
    subject: '—',
    position: '1 / 1',
    ringCount: 1,
    layerFilter: null,
    radius: { label: '—', ariaLabel: null },
    canPrevious: true,
    canNext: true,
    tiles,
    cohorts: Object.fromEntries(
      tiles.map((tile) => [
        tile.id,
        { count: tile.count, unknown: tile.unknown, source: tile.source },
      ]),
    ),
    nearest: { label: '—', ariaLabel: null },
    distance: { text: '—', ariaLabel: null },
    direction: { angle: null, unknown: false },
    bearing: '—',
    roster: [],
    uncertainty: t('AVAILABLE INPUTS ONLY · NOT AN ALL-CLEAR'),
    updated: '--:--:--Z',
    weather: false,
  };
}
