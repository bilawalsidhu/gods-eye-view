import { msg } from '../i18n/index.js';

/** Class of the element each side stack hosts its rail in. */
export const PANEL_RAIL_HOST_CLASS = 'gev-panel-rail';

/** Glyph for a panel without a catalog entry, such as one a host adds. */
export const PANEL_RAIL_FALLBACK_ICON = 'more_horiz';

/**
 * How each side panel appears on its rail. Labels are the panels' own titles;
 * `context` is the label's translation context.
 */
export const PANEL_RAIL_ITEMS = Object.freeze({
  'data-panel': { icon: 'layers', label: msg('DATA LAYERS') },
  'utilities-panel': { icon: 'handyman', label: msg('UTILITIES') },
  'scene-panel': { icon: 'movie', label: msg('AUTHORING') },
  // `context` keeps the panel's name apart from the satellite class of the
  // same English word.
  'pp-toggles': { icon: 'palette', label: msg('VISUAL'), context: 'panel' },
  // Weather, News and Recent Imagery have list tabs in Context.
  // Space Missions shows its list in Inspect.
  'replay-panel': { icon: 'timeline', label: msg('REPLAY') },
  'global-context-panel': { icon: 'radar', label: msg('CONTEXT') },
});

/**
 * Whether a mutation happened inside a panel rail, which no stack layout or
 * panel state depends on.
 * @param {MutationRecord} record Observed mutation.
 */
export function isPanelRailMutation(record) {
  const target =
    record.target.nodeType === 1 ? record.target : record.target.parentElement;
  return Boolean(target?.closest?.(`.${PANEL_RAIL_HOST_CLASS}`));
}
