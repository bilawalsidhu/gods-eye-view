import { t } from '../../i18n/index.js';
import {
  TRANSIT_CATEGORIES,
  TRANSIT_CATEGORY_SWATCH,
  normalizeTransitCategories,
  transitCategoryOfMode,
} from './categories.js';

/**
 * A category's chip words, in a context of their own, so a mode word ("Bus",
 * "Tram", "Ferry") is not the card's: the chip names the category.
 * @param {string} category
 * @returns {string}
 */
function categoryLabel(category) {
  switch (category) {
    case 'bus':
      return t('Bus', { context: 'transit category' });
    case 'tram':
      return t('Tram', { context: 'transit category' });
    case 'metro':
      return t('Metro', { context: 'transit category' });
    case 'rail':
      return t('Rail', { context: 'transit category' });
    case 'ferry':
      return t('Ferry', { context: 'transit category' });
    case 'cable':
      return t('Cable', { context: 'transit category' });
    default:
      return t('Other', { context: 'transit category' });
  }
}

/**
 * The category toggles of the Transit row: one chip per category with its
 * live count, and the params a share link keeps. A vehicle of a hidden
 * category is not drawn, labelled, listed or counted (rendering.js
 * `categoryShown`); the selected vehicle and the one a first-person view
 * holds stay.
 * @param {object} context
 * @returns {{methods: object, categoryCounts: () => Map<string, number>,
 *   shownCounts: () => {total: number, byFeed: Map<string, number>}}}
 */
export function createControls({ state, parts }) {
  /** Vehicles per category, shown or not. */
  function categoryCounts() {
    const activity = parts.activity?.counts();
    if (activity) return activity;
    const counts = new Map();
    for (const entry of state._vehicles.values()) {
      const category = transitCategoryOfMode(entry.mode);
      counts.set(category, (counts.get(category) || 0) + 1);
    }
    return counts;
  }

  /** The vehicles the map shows, in all and per feed. */
  function shownCounts() {
    const byFeed = new Map();
    let total = 0;
    for (const entry of state._vehicles.values()) {
      if (!parts.rendering.categoryShown(entry)) continue;
      total += 1;
      byFeed.set(entry.feedId, (byFeed.get(entry.feedId) || 0) + 1);
    }
    return { total, byFeed };
  }

  const methods = {
    /** Coverage markers fly over a feed; only a vehicle opens a card. */
    recordIdForPick(pickId) {
      return state._coverage?.feedOf(pickId) ? null : pickId;
    },

    /** The category toggles, for share links and restoration. */
    getParams() {
      return { ...state._categories };
    },

    /** Show or hide categories; unknown keys and non-booleans change nothing. */
    setParams(params = {}) {
      const next = normalizeTransitCategories(params, state._categories);
      if (
        TRANSIT_CATEGORIES.every((key) => next[key] === state._categories[key])
      )
        return true;
      state._categories = next;
      // Held vehicles stay; the rest are hidden or shown again at once, from
      // what the layer holds: nothing is fetched again.
      parts.rendering.applyCategoryVisibility();
      parts.activity?.restyle();
      state._panel?.invalidate();
      return true;
    },

    /**
     * One chip per category; a shown one carries its colour dot
     * (`TRANSIT_CATEGORY_SWATCH`) and its count of vehicles.
     */
    getRowControls() {
      const counts = categoryCounts();
      const chips = TRANSIT_CATEGORIES.map((category) => {
        const on = state._categories[category] !== false;
        const label = categoryLabel(category);
        const chip = {
          id: `transit-${category}`,
          label: label.toUpperCase(),
          title: on
            ? t('Hide {category}', { category: label })
            : t('Show {category}', { category: label }),
          active: on,
          busy: false,
          disabled: false,
          state: on ? 'active' : 'idle',
          params: { [category]: !on },
        };
        if (!on) return chip;
        chip.swatch = TRANSIT_CATEGORY_SWATCH[category];
        if (counts.get(category) > 0) chip.count = counts.get(category);
        return chip;
      });
      return { chips };
    },
  };

  return { methods, categoryCounts, shownCounts };
}
