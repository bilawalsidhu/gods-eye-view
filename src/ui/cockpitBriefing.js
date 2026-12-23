/** Regional briefing requests, pages and rotation for the Cockpit controller. */
import { isRecentDmhObservation } from '../data/regionalModel.js';
import {
  formatDate,
  formatNumber,
  getLocale,
  t,
  tn,
  msg,
} from '../i18n/index.js';
import {
  COCKPIT_BRIEF_ROTATE_MS,
  COCKPIT_REGIONAL_REFRESH_MS,
  COCKPIT_REGIONAL_REFRESH_DISTANCE_M,
  formatCockpitBriefAge,
  formatCockpitCoordinate,
  formatCockpitWindDirection,
} from './cockpitPresentation.js';
import {
  CYCLE_HELP_KEYS,
  briefCycleTarget,
  cockpitBriefPages,
  createBriefState,
  newsWindowFooter,
} from './cockpitBriefPages.js';
import {
  recentRegionalArticles,
  regionalNewsWindowHours,
} from '../data/regionalNewsWindow.js';
import { worldClock } from '../time/worldClock.js';

const NEWS_ROWS = 4;

function localWeatherFooter(weather, observation) {
  const base =
    weather?.source === 'smn'
      ? t('NATURAL EARTH · SMN STATION OBSERVATION')
      : weather
        ? t('NATURAL EARTH · OPEN-METEO · UTC')
        : t('NATURAL EARTH · WEATHER UNAVAILABLE');
  return usableDmhObservation(observation)
    ? `${base} · ${t('DMH / DINAC · STATION OBSERVATION')}`
    : base;
}

function usableDmhObservation(observation) {
  return (
    isRecentDmhObservation(observation) &&
    Number.isFinite(observation?.distanceM) &&
    observation.distanceM >= 0 &&
    observation.distanceM <= 50_000
  );
}
// regionalModel.weatherCodeLabel is shared with node code and returns
// English; translate it here.
const WEATHER_CONDITION_KEYS = Object.freeze({
  'CONDITIONS UNKNOWN': msg('CONDITIONS UNKNOWN'),
  CLEAR: msg('CLEAR'),
  'PARTLY CLOUDY': msg('PARTLY CLOUDY'),
  OVERCAST: msg('OVERCAST'),
  FOG: msg('FOG'),
  DRIZZLE: msg('DRIZZLE'),
  RAIN: msg('RAIN'),
  SNOW: msg('SNOW'),
  'RAIN SHOWERS': msg('RAIN SHOWERS'),
  'SNOW SHOWERS': msg('SNOW SHOWERS'),
  THUNDERSTORM: msg('THUNDERSTORM'),
  'MIXED CONDITIONS': msg('MIXED CONDITIONS'),
});

/** Hand a fresh copy of the briefing to the view. */
export function publishBriefView() {
  const brief = this.brief;
  this.publishBrief({
    ...brief,
    news: { ...brief.news },
    local: { ...brief.local },
  });
}

/** The pages on offer now: three, or four with LIVE while a stream is. */
function briefPages() {
  return cockpitBriefPages(this.briefLiveOffered === true);
}

export function showBriefPage(index, { manual = false } = {}) {
  if (this.destroyed) return;
  const pages = briefPages.call(this);
  const count = pages.length;
  this.briefPageIndex = ((Number(index) % count) + count) % count;
  const page = pages[this.briefPageIndex];
  Object.assign(this.brief, {
    pageIndex: this.briefPageIndex,
    pageId: page.id,
    kicker: t(page.kickerKey),
    subtitle: t(page.subtitleKey),
    position: `${this.briefPageIndex + 1} / ${count}`,
    // The news footer follows the news state, so it survives page changes.
    source:
      page.id === 'news'
        ? this.brief.news.footer
        : page.id === 'local'
          ? localWeatherFooter(
              this.regionalBrief?.weather,
              this.regionalBrief?.stationObservation,
            )
          : page.sourceKey
            ? t(page.sourceKey)
            : page.source,
  });
  this.publishBriefView();
  if (manual && this.briefAutoRotateEnabled)
    this.startBriefRotation({ reset: true });
  this.scheduleContextLayout();
}

// The state is the accessible name; the help is the tooltip.
function cycleWords(enabled) {
  return {
    autoRotate: enabled,
    autoLabel: enabled ? t('CYCLE ON') : t('CYCLE OFF'),
    autoHelp: t(CYCLE_HELP_KEYS[enabled ? 'on' : 'off']),
  };
}

/**
 * Word the briefing again in the current locale: its page, cycle toggle and
 * whatever the regional card shows.
 */
export function relocalizeBrief() {
  if (this.destroyed) return;
  if (this.brief.news.state === null) {
    const { news, local } = createBriefState();
    this.brief.news = news;
    this.brief.local = { ...local, coordinates: this.brief.local.coordinates };
  }
  Object.assign(this.brief, cycleWords(this.briefAutoRotateEnabled));
  // The place is named in the language it was asked in: drop a request
  // still out in the old one and ask again on the next update, keeping
  // this brief until the new one arrives.
  this.regionalBriefAbort?.abort();
  this.regionalBriefAbort = null;
  this.regionalBriefRequestToken += 1;
  this.regionalBriefFetchedAt = 0;
  this.showBriefPage(this.briefPageIndex);
  if (this.regionalBrief)
    this.renderRegionalBrief(this.regionalBrief, this.lastSubjectInfo);
  else if (this.brief.news.state)
    this.renderRegionalBriefStatus(this.brief.news.state, this.lastSubjectInfo);
}

/**
 * Offer or withdraw the LIVE page, as the ridden subject's stream comes and
 * goes. A LIVE page shown as its stream goes falls back to Live Signals;
 * otherwise the shown page stays and its position counts the pages anew.
 */
export function setBriefLiveOffered(offered) {
  if (this.destroyed) return;
  const next = offered === true;
  if (next === this.briefLiveOffered) return;
  this.briefLiveOffered = next;
  const count = cockpitBriefPages(next).length;
  this.showBriefPage(this.briefPageIndex < count ? this.briefPageIndex : 0);
}

export function setBriefAutoRotate(enabled) {
  if (this.destroyed) return;
  this.briefAutoRotateEnabled = Boolean(enabled);
  Object.assign(this.brief, cycleWords(this.briefAutoRotateEnabled));
  this.publishBriefView();
  if (this.briefAutoRotateEnabled) this.startBriefRotation({ reset: true });
  else this.stopBriefRotation();
}

export function startBriefRotation({ reset = false } = {}) {
  if (this.destroyed) return;
  if (reset) this.stopBriefRotation();
  if (
    !this.briefAutoRotateEnabled ||
    this.briefTimer ||
    !this.active ||
    this.signalCollapsed ||
    document.hidden
  )
    return;
  this.briefTimer = window.setTimeout(() => {
    this.briefTimer = null;
    if (this.destroyed) return;
    const hasPointer = this.signalStream?.matches(':hover') === true;
    const hasFocus =
      this.signalStream?.contains(document.activeElement) === true;
    const isInteracting = hasPointer || hasFocus;
    if (!isInteracting) {
      // The cycle never turns to the LIVE page, and waits while it is shown:
      // video starts and stops on request only.
      const target = briefCycleTarget(
        briefPages.call(this),
        this.briefPageIndex,
      );
      if (target !== null) this.showBriefPage(target);
    }
    this.startBriefRotation();
  }, COCKPIT_BRIEF_ROTATE_MS);
}

export function stopBriefRotation() {
  if (this.briefTimer) window.clearTimeout(this.briefTimer);
  this.briefTimer = null;
}

/** @returns {string} The position line for the Local page. */
function localCoordinates(info) {
  if (!Number.isFinite(info.latitude) || !Number.isFinite(info.longitude))
    return t('POSITION UNAVAILABLE');
  const lat = formatCockpitCoordinate(info.latitude, 'N', 'S');
  const lon = formatCockpitCoordinate(info.longitude, 'E', 'W');
  return `${lat} · ${lon}`;
}

export function updateLocalPosition(info) {
  const coordinates = localCoordinates(info);
  if (coordinates === this.brief.local.coordinates) return;
  this.brief.local.coordinates = coordinates;
  this.publishBriefView();
}

export function maybeRefreshRegionalBrief(info) {
  if (this.destroyed) return;
  if (
    !this.active ||
    !Number.isFinite(info.latitude) ||
    !Number.isFinite(info.longitude)
  )
    return;
  const subjectId = `${info.layerId || 'aircraft'}:${info.icao24 || (info.kind === 'vessel' || info.generic === true ? info.id : '') || info.noradId || info.registration || info.callsign || 'unknown'}`;
  if (subjectId !== this.regionalBriefSubjectId) {
    this.regionalBriefAbort?.abort();
    this.regionalBriefAbort = null;
    this.regionalBriefRequestToken += 1;
    this.regionalBriefSubjectId = subjectId;
    this.regionalBrief = null;
    this.regionalBriefAnchor = null;
    this.regionalBriefFetchedAt = 0;
    this.regionalBriefNewsAt = undefined;
  }
  const point = { latitude: info.latitude, longitude: info.longitude };
  const ageMs = Date.now() - this.regionalBriefFetchedAt;
  const distanceM = this.services.regionalDistanceM(
    this.regionalBriefAnchor,
    point,
  );
  // The world's time the brief is asked at: its headlines are the news then.
  // A seek, or the time moving on by more than a refresh's interval, asks
  // again whatever the age and distance, dropping an answer on its way.
  const newsAt = worldClock.now();
  const { jumps } = worldClock.getState();
  const sameTime = (at, atJumps) =>
    atJumps === jumps &&
    Number.isFinite(at) &&
    Math.abs(newsAt - at) <= COCKPIT_REGIONAL_REFRESH_MS;
  const timeMoved =
    this.regionalBriefNewsAt !== undefined &&
    !sameTime(this.regionalBriefNewsAt, this.regionalBriefJumps);
  if (timeMoved) {
    this.regionalBriefAbort?.abort();
    this.regionalBriefAbort = null;
    this.regionalBriefRequestToken += 1;
    // Another time's headlines: cleared at once, loading until the new brief.
    this.regionalBrief = null;
  } else if (
    this.regionalBriefAbort ||
    (ageMs < COCKPIT_REGIONAL_REFRESH_MS &&
      distanceM < COCKPIT_REGIONAL_REFRESH_DISTANCE_M)
  )
    return;

  // The brief held stands in after a failed refresh only near where, and at
  // the world time when, its news was read; otherwise it is another's.
  const previous =
    this.services.regionalDistanceM(this.regionalBriefPoint, point) <
      COCKPIT_REGIONAL_REFRESH_DISTANCE_M && !timeMoved
      ? this.regionalBrief
      : null;
  this.regionalBriefAnchor = point;
  this.regionalBriefFetchedAt = Date.now();
  this.regionalBriefNewsAt = newsAt;
  this.regionalBriefJumps = jumps;
  // An answer for a world time no longer the one shown is dropped; the next
  // refresh asks for the time now.
  const movedOn = () => {
    const moved =
      worldClock.getState().jumps !== jumps ||
      Math.abs(worldClock.now() - newsAt) > COCKPIT_REGIONAL_REFRESH_MS;
    if (moved) this.regionalBriefFetchedAt = 0;
    return moved;
  };
  const controller = new AbortController();
  const requestToken = ++this.regionalBriefRequestToken;
  this.regionalBriefAbort = controller;
  if (!this.regionalBrief) this.renderRegionalBriefStatus('loading', info);
  this.services
    .fetchRegionalBrief(point.latitude, point.longitude, {
      signal: controller.signal,
      language: getLocale(),
    })
    .then((payload) => {
      if (
        !this.active ||
        requestToken !== this.regionalBriefRequestToken ||
        subjectId !== this.regionalBriefSubjectId
      )
        return;
      if (movedOn()) return;
      const asked = payload ? { ...payload, newsAt } : payload;
      this.regionalBrief = withCachedNews(asked, previous);
      if (this.regionalBrief === asked) this.regionalBriefPoint = point;
      this.renderRegionalBrief(this.regionalBrief, info);
    })
    .catch((error) => {
      if (
        error?.name !== 'AbortError' &&
        this.active &&
        requestToken === this.regionalBriefRequestToken &&
        subjectId === this.regionalBriefSubjectId &&
        !movedOn()
      ) {
        if (previous) {
          this.regionalBrief = cachedNews(previous, previous);
          this.renderRegionalBrief(this.regionalBrief, info);
        } else {
          // Another place's brief: not to come back with a language change.
          this.regionalBrief = null;
          this.renderRegionalBriefStatus('unavailable', info);
        }
      }
    })
    .finally(() => {
      if (this.regionalBriefAbort === controller)
        this.regionalBriefAbort = null;
    });
}

/**
 * A brief whose news comes from `previous` after a refresh that brought none:
 * the earlier articles stay, marked `cached` so they are labelled as such.
 * @param {object} payload The brief to keep everything else from.
 * @param {object} previous The last brief rendered for this subject.
 */
function cachedNews(payload, previous) {
  return {
    ...payload,
    newsStatus: 'cached',
    newsSource: previous.newsSource,
    newsWindowHours: previous.newsWindowHours,
    newsFetchedAt: previous.newsFetchedAt ?? previous.retrievedAt ?? null,
    newsAt: previous.newsAt,
    articles: previous.articles,
  };
}

// A refresh whose news read failed keeps the articles from before it.
function withCachedNews(payload, previous) {
  return previous && payload?.newsStatus === 'unavailable'
    ? cachedNews(payload, previous)
    : payload;
}

/**
 * The Regional News state a brief presents. `ready` and `cached` have rows
 * inside the window; `cached` is a refresh that failed (a client-side failure,
 * or the local proxy's `stale` answer). `empty` is a source that answered with
 * nothing in the window; anything else is `unavailable`. The window ends at the
 * world's time the brief was asked at (`newsAt`), else now.
 * @returns {{state: string, status: string, footer: string, articles: object[]}}
 */
function regionalNewsView(payload) {
  const hours = regionalNewsWindowHours(payload?.newsWindowHours);
  // Old caches and the local path are held to the window here too.
  const articles = recentRegionalArticles(payload?.articles, {
    now: Number.isFinite(payload?.newsAt) ? payload.newsAt : Date.now(),
    windowHours: hours,
    limit: NEWS_ROWS,
  });
  const source = String(
    payload?.newsSource || t('REGIONAL NEWS'),
  ).toUpperCase();
  const refreshFailed =
    payload?.newsStatus === 'cached' || payload?.status === 'stale';
  if (articles.length && refreshFailed)
    return {
      state: 'cached',
      status: t('CACHED · REFRESH FAILED'),
      footer: t('{source} · CACHED {age}', {
        source,
        age: formatCockpitBriefAge(
          payload?.newsFetchedAt ?? payload?.retrievedAt,
        ),
      }),
      articles,
    };
  const answered =
    !refreshFailed && ['ready', 'empty'].includes(payload?.newsStatus);
  return {
    state: articles.length ? 'ready' : answered ? 'empty' : 'unavailable',
    status: articles.length
      ? ''
      : answered
        ? tn(
            hours,
            'NO NEWS IN THE LAST {hours} H',
            'NO NEWS IN THE LAST {hours} H',
            { hours },
          )
        : t('REGIONAL NEWS UNAVAILABLE'),
    footer: newsWindowFooter(source, hours),
    articles,
  };
}

export function renderRegionalBriefStatus(status, info) {
  this.regionalBrief = null;
  this.brief.local = { ...createBriefState().local };
  renderLocalWeather.call(this, null);
  const { news, local } = this.brief;
  news.statusHidden = false;
  news.state = status;
  news.status =
    status === 'loading'
      ? t('ACQUIRING REGIONAL NEWS')
      : t('REGIONAL NEWS UNAVAILABLE');
  news.footer = newsWindowFooter();
  // Only called with no brief for this subject: any rows are another's.
  news.articles = [];
  if (this.briefPageIndex === 1) this.brief.source = news.footer;
  if (status === 'loading') local.place = t('RESOLVING REGION');
  if (status === 'unavailable') local.place = t('REGION UNAVAILABLE');
  local.coordinates = localCoordinates(info);
  this.publishBriefView();
}

export function renderRegionalBrief(payload, info) {
  const { state, status, footer, articles } = regionalNewsView(payload);
  const seen = new Map();
  const storyKey = (url) => {
    const count = seen.get(url) ?? 0;
    seen.set(url, count + 1);
    return count ? `${url}#${count}` : String(url);
  };
  const weather = payload?.weather;
  const placeLabel =
    payload?.place?.label || payload?.place?.country || t('REGION UNAVAILABLE');
  // Headlines' ages from the world's time the brief is for; the cache's from the wall clock.
  const newsAt = Number.isFinite(payload?.newsAt) ? payload.newsAt : Date.now();
  this.brief.news = {
    statusHidden: state === 'ready',
    state,
    status,
    footer,
    articles: articles.map((article) => ({
      // A row keeps its node, and so its focus, only for the same story.
      key: storyKey(article.url),
      url: article.url,
      title: article.title,
      meta: t('{domain} · {age}', {
        domain: article.domain || t('SOURCE'),
        age: formatCockpitBriefAge(article.publishedAt, newsAt),
      }),
    })),
  };
  this.brief.local = {
    place: placeLabel.toUpperCase(),
    coordinates: localCoordinates(info),
  };
  this.regionalBrief = payload;
  renderLocalWeather.call(this, weather, payload?.stationObservation);
  this.brief.regionalStatus = payload?.status || 'partial';
  if (this.briefPageIndex === 1) this.brief.source = footer;
  this.publishBriefView();
  this.scheduleContextLayout();
}

function renderLocalWeather(weather, observation) {
  const local = this.brief.local;

  const usable = usableDmhObservation(observation);
  local.observationHidden = !usable;
  const values = [];
  if (Number.isFinite(observation?.temperatureC))
    values.push(
      `${formatNumber(observation.temperatureC, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}°C`,
    );
  if (Number.isFinite(observation?.humidityPct))
    values.push(
      t('RH {percent}%', {
        percent: formatNumber(Math.round(observation.humidityPct)),
      }),
    );
  if (Number.isFinite(observation?.windKph))
    values.push(
      t('WIND {speed} KM/H {direction}', {
        speed: formatNumber(Math.round(observation.windKph)),
        direction: formatCockpitWindDirection(observation.windDirectionDeg),
      }),
    );
  local.observation = usable
    ? [
        t('DMH / DINAC · STATION OBSERVATION'),
        t('{station} · {distance} KM FROM LOCATION', {
          station: observation.stationName,
          distance: formatNumber(observation.distanceM / 1000, {
            minimumFractionDigits: 1,
            maximumFractionDigits: 1,
          }),
        }),
        values.join(' · '),
        `${formatDate(new Date(observation.observedAt), { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC · ${formatCockpitBriefAge(observation.observedAt)}`,
      ].join('\n')
    : '';

  local.temperature = Number.isFinite(weather?.temperatureC)
    ? `${Math.round(weather.temperatureC)}°C`
    : '—';

  local.wind = Number.isFinite(weather?.windKph)
    ? t('{value} KM/H', { value: Math.round(weather.windKph) })
    : '—';

  local.windDirection = formatCockpitWindDirection(weather?.windDirectionDeg);

  const condition =
    weather?.conditionText ||
    (weather
      ? this.services.weatherCodeLabel(weather.weatherCode)
      : 'CONDITIONS UNKNOWN');
  const conditionKey = WEATHER_CONDITION_KEYS[condition];
  local.condition = conditionKey ? t(conditionKey) : condition;

  local.cloud = Number.isFinite(weather?.cloudCoverPct)
    ? t('CLOUD {pct}%', {
        pct: Math.round(weather.cloudCoverPct),
      })
    : t('CLOUD UNKNOWN');

  local.precipitation = Number.isFinite(weather?.precipitationMm)
    ? formatNumber(weather.precipitationMm, {
        useGrouping: false,
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      })
    : '—';

  const isSmn = weather?.source === 'smn';
  // i18n-ignore: OPEN-METEO is the provider brand; other branches use t().
  local.weatherSource = isSmn
    ? t('SMN OBS')
    : weather
      ? 'OPEN-METEO'
      : t('UNAVAILABLE');

  local.weatherStationHidden = !isSmn;
  const station = weather?.station;
  const distance = Number.isFinite(station?.distanceKm)
    ? t('{distance} KM FROM QUERY', {
        distance: formatNumber(station.distanceKm, {
          minimumFractionDigits: 1,
          maximumFractionDigits: 1,
        }),
      })
    : t('DISTANCE UNKNOWN');
  local.weatherStation = isSmn
    ? t('SMN · {station} · {distance}', {
        station: station?.name || t('UNKNOWN STATION'),
        distance,
      })
    : '';
  local.weatherStationTitle = isSmn
    ? t(
        'Ground station {id}; conditions may differ at the selected position and flight altitude.',
        { id: station?.id || '' },
      )
    : '';

  local.weatherTimeHidden = !weather;
  local.weatherTime = isSmn
    ? t('REPORTED {time} · TIME ZONE UNSPECIFIED', {
        time: weather.reportedAt?.replace('T', ' ') || t('UNKNOWN'),
      })
    : weather?.observedAt
      ? t('MODEL {time} UTC', {
          time: weather.observedAt
            .replace('T', ' ')
            .replace(/:00(?:\.000)?Z$/, ''),
        })
      : t('TIME UNKNOWN');

  local.weatherCredit = isSmn
    ? t('Atmospheric model by Open-Meteo.com')
    : t('Weather data by Open-Meteo.com');
  if (this.briefPageIndex === 2)
    this.brief.source = localWeatherFooter(weather, observation);
}
