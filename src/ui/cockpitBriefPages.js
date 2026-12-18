/**
 * The Cockpit briefing's pages and the state it starts in. It needs only the
 * i18n module and the regional-news window, so the controller and the view
 * can both read it.
 */
import { REGIONAL_NEWS_WINDOW_HOURS } from '../data/regionalNewsWindow.js';
import { msg, t, tn } from '../i18n/index.js';

// i18n-ignore: provider name
/** The news feed named before any briefing has answered. */
const DEFAULT_NEWS_SOURCE = 'GOOGLE NEWS RSS';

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
  return tn(hours, '{source} · LAST {hours} H', '{source} · LAST {hours} H', {
    source,
    hours,
  });
}

const COCKPIT_BRIEF_PAGES = [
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
const COCKPIT_LIVE_BRIEF_PAGE = Object.freeze({
  id: 'live',
  kickerKey: msg('LIVE VIDEO'),
  subtitleKey: msg('STREAM ATTACHED TO THE SUBJECT'),
  // Attribution stays English; the page itself credits the stream's owner.
  source: 'YOUTUBE EMBEDDED PLAYER · MUTED',
});

/**
 * The pages on offer: the three fixed ones, and LIVE after them while the
 * ridden subject has a stream.
 * @param {boolean} liveOffered
 * @returns {readonly object[]}
 */
export function cockpitBriefPages(liveOffered) {
  return liveOffered
    ? [...COCKPIT_BRIEF_PAGES, COCKPIT_LIVE_BRIEF_PAGE]
    : COCKPIT_BRIEF_PAGES;
}

/**
 * Where the automatic cycle goes from the page at `index`: the next page
 * that is not LIVE (video is never started by the cycle), wrapping; null
 * while LIVE is the shown page, where the cycle waits as it does under the
 * pointer.
 * @param {readonly object[]} pages
 * @param {number} index
 * @returns {number|null}
 */
export function briefCycleTarget(pages, index) {
  if (pages[index]?.id === 'live') return null;
  const count = pages.length;
  let next = (index + 1) % count;
  if (pages[next]?.id === 'live') next = (next + 1) % count;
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
      weatherSource: t('UNAVAILABLE'),
      weatherStation: '',
      weatherStationTitle: '',
      weatherStationHidden: true,
      weatherTime: '',
      weatherTimeHidden: true,
      weatherCredit: t('Weather data by Open-Meteo.com'),
      observation: '',
      observationHidden: true,
    },
  };
}
