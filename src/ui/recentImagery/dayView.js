import { t } from '../../i18n/index.js';

// Days as pictures or as a list, as a file browser's views; remembered. The
// live readout and a kept run's panel share the choice.
const DAY_VIEW_KEY = 'gev.recentImagery.dayView';

/** The stored choice: 'list', or 'pictures' when none or storage is off. */
export function storedDayView() {
  try {
    return globalThis.localStorage?.getItem(DAY_VIEW_KEY) === 'list'
      ? 'list'
      : 'pictures';
  } catch {
    return 'pictures';
  }
}

/** Remember the choice; with storage off it lasts as long as the page. */
export function storeDayView(value) {
  try {
    globalThis.localStorage?.setItem(DAY_VIEW_KEY, value);
  } catch {
    // Storage off.
  }
}

/** The switch's options, as UiSegmented takes them. */
export function dayViewOptions() {
  return [
    {
      value: 'pictures',
      label: t('Pictures'),
      icon: 'grid_view',
      attrs: { 'data-view': 'pictures' },
    },
    {
      value: 'list',
      label: t('List'),
      icon: 'view_list',
      attrs: { 'data-view': 'list' },
    },
  ];
}
