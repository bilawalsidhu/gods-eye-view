/**
 * The Cockpit briefing's pages and the state it starts in. It needs only the
 * i18n module and the regional-news window, so the controller and the view
 * can both read it.
 */
import { REGIONAL_NEWS_WINDOW_HOURS } from '../data/regionalNewsWindow.js';
import { msg, t } from '../i18n/index.js';

// i18n-ignore: provider name
/** The news feed named before any briefing has answered. */
export const DEFAULT_NEWS_SOURCE = 'GOOGLE NEWS RSS';

/**
 * The Regional News footer for a fresh, empty or unavailable list: the feed
 * and the window its articles are held to.
 * @param {string} [source]
 * @param {number} [hours]
 * @returns {string}
 */
export function newsWindowFooter(
  source = DEFAULT_NEWS_SOURCE,
  hours = REGIONAL_NEWS_WINDOW_HOURS,
) {
  return t('{source} · LAST {hours} H', { source, hours });
}

export const COCKPIT_BRIEF_PAGES = [
  {
    id: 'signals',
    kickerKey: msg('LIVE SIGNALS'),
    subtitleKey: msg('OBSERVED / MAPPED PINGS'),
    sourceKey: msg('SOURCE-BACKED EVENTS · NO SYNTHETIC NEWS'),
  },
  {
    id: 'news',
    kickerKey: msg('REGIONAL NEWS'),
    subtitleKey: msg('LATEST LOCATION-MATCHED REPORTING'),
    // The news footer comes from the news state (`news.footer`), not here.
  },
  {
    id: 'local',
    kickerKey: msg('LOCAL INFO'),
    subtitleKey: msg('PLACE / CONDITIONS / POSITION'),
    // Attribution stays English.
    source: 'NATURAL EARTH · OPEN-METEO · UTC',
  },
];

/**
 * The fourth page, LIVE: the ridden subject's live video, the LIVE section
 * of Context in the card. Offered only while a stream is on offer (the
 * `gev-live` store's view is not null); the automatic cycle never turns to it.
 */
export const COCKPIT_LIVE_BRIEF_PAGE = Object.freeze({
  id: 'live',
  kickerKey: msg('LIVE VIDEO'),
  subtitleKey: msg('STREAM ATTACHED TO THE SUBJECT'),
  // Attribution stays English; the page itself credits the stream's owner.
  source: 'YOUTUBE EMBEDDED PLAYER · MUTED',
});

/**
 * The instrument page: in a short window (cockpitLayout.js) the view's
 * instrument, which otherwise stands in its own box under the card, is
 * shown on a page of the card instead. One per instrument, keyed by kind.
 * The instrument names its own source, so the page's footer is left empty.
 */
export const COCKPIT_INSTRUMENT_BRIEF_PAGES = Object.freeze({
  radar: Object.freeze({
    id: 'instrument',
    kickerKey: msg('RADAR'),
    subtitleKey: msg('AIS CONTACTS · HEADING UP'),
    tabKey: msg('RADAR'),
    tabLabelKey: msg('Show the radar'),
    source: '',
  }),
  orbit: Object.freeze({
    id: 'instrument',
    kickerKey: msg('SATELLITE'),
    subtitleKey: msg('IDENTITY · ORBIT · ELEMENTS'),
    tabKey: msg('SATELLITE'),
    tabLabelKey: msg('Show the satellite card'),
    source: '',
  }),
  contact: Object.freeze({
    id: 'instrument',
    kickerKey: msg('CONTACT'),
    subtitleKey: msg('NEARBY COHORTS · CONTEXT ONLY'),
    tabKey: msg('CONTACT'),
    tabLabelKey: msg('Show the Contact card'),
    source: '',
  }),
});

/**
 * The instrument page for a kind, or null for none or an unknown kind.
 * @param {?string} instrument
 * @returns {?object}
 */
export function instrumentBriefPage(instrument) {
  return typeof instrument === 'string' &&
    Object.hasOwn(COCKPIT_INSTRUMENT_BRIEF_PAGES, instrument)
    ? COCKPIT_INSTRUMENT_BRIEF_PAGES[instrument]
    : null;
}

/**
 * The pages on offer: the three fixed ones, then the instrument page while
 * the instrument is shown in the card, then LIVE while the ridden subject
 * has a stream.
 * @param {boolean} liveOffered
 * @param {?('radar'|'orbit'|'contact')} [instrument] The instrument shown
 *   on a page of the card, or null.
 * @returns {readonly object[]}
 */
export function cockpitBriefPages(liveOffered, instrument = null) {
  const extra = instrumentBriefPage(instrument);
  if (!liveOffered && !extra) return COCKPIT_BRIEF_PAGES;
  return [
    ...COCKPIT_BRIEF_PAGES,
    ...(extra ? [extra] : []),
    ...(liveOffered ? [COCKPIT_LIVE_BRIEF_PAGE] : []),
  ];
}

/** Pages the automatic cycle never turns to, and waits on while shown. */
const HELD_BRIEF_PAGES = new Set(['live', 'instrument']);

/**
 * Where the automatic cycle goes from the page at `index`: the next page
 * it may turn to, wrapping; null while a page it never turns to is shown,
 * where the cycle waits as it does under the pointer. It never turns to
 * LIVE (video is never started by the cycle) nor to the instrument, which
 * the reader picked by hand.
 * @param {readonly object[]} pages
 * @param {number} index
 * @returns {number|null}
 */
export function briefCycleTarget(pages, index) {
  if (HELD_BRIEF_PAGES.has(pages[index]?.id)) return null;
  const count = pages.length;
  let next = (index + 1) % count;
  while (HELD_BRIEF_PAGES.has(pages[next]?.id)) next = (next + 1) % count;
  return next;
}

// The cycle toggle's tooltip, as literal keys for the extractor.
export const CYCLE_HELP_KEYS = Object.freeze({
  on: msg(
    'Stop automatic page cycling. Previous, Next, and the SIG/NEWS/LOCAL tabs stay available.',
  ),
  off: msg(
    'Cycle briefing pages automatically every 9 seconds (Signals → News → Local). Pauses while you hover or focus the panel. Live signal data refreshes continuously either way.',
  ),
});

/**
 * The briefing as it first renders: the Live Signals page, cycling off, news
 * still loading and no region yet. The controller keeps it, changes it in
 * place and publishes a copy; `CockpitBriefing` renders it.
 * @returns {object}
 */
export function createBriefState() {
  const page = COCKPIT_BRIEF_PAGES[0];
  return {
    pageIndex: 0,
    pageId: page.id,
    kicker: t(page.kickerKey),
    subtitle: t(page.subtitleKey),
    position: `1 / ${COCKPIT_BRIEF_PAGES.length}`,
    source: t(page.sourceKey),
    autoRotate: false,
    autoLabel: t('CYCLE OFF'),
    autoHelp: t(CYCLE_HELP_KEYS.off),
    regionalStatus: null,
    news: {
      statusHidden: false,
      state: null,
      status: t('ACQUIRING REGIONAL NEWS'),
      footer: newsWindowFooter(),
      articles: [],
    },
    local: {
      place: t('RESOLVING REGION'),
      coordinates: '--',
      temperature: '—',
      wind: '—',
      windDirection: '—',
      condition: t('UNKNOWN'),
      cloud: '—',
      precipitation: '—',
    },
    // The Local page's field layer readings at the subject (wind, air
    // quality): `[{id, name, value, detail}]`, kept apart from `local`,
    // which each regional answer replaces.
    fields: [],
    // The instrument page's tab, `{label, ariaLabel}`, while the card offers
    // one (see COCKPIT_INSTRUMENT_BRIEF_PAGES); null otherwise.
    instrumentTab: null,
  };
}
