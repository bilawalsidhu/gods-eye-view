import {
  canvasOf,
  findCamera,
  findFrame,
  findQuery,
} from '../render/rendererOf.js';
import { dot, sub } from '../geo/vector.js';
import { loadYouTubeApi } from './youtubeApi.js';
import { t, msg, onLocaleChange } from '../i18n/index.js';
import { h, render as renderVue } from 'vue';
import BhoteKoshiMediaCards from '../ui/bhoteKoshi/BhoteKoshiMediaCards.vue';
import { prefersReducedMotion } from '../reducedMotion.js';
import {
  externalMediaAllowed,
  externalMediaProviderName,
  onExternalMediaChange,
} from '../privacy/externalMedia.js';

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
  'youtu.be',
]);
const FACEBOOK_HOSTS = new Set([
  'facebook.com',
  'www.facebook.com',
  'm.facebook.com',
  'web.facebook.com',
  'fb.watch',
  'www.fb.watch',
]);
const X_HOSTS = new Set([
  'x.com',
  'www.x.com',
  'mobile.x.com',
  'twitter.com',
  'www.twitter.com',
  'mobile.twitter.com',
]);
const X_WIDGET_URL = 'https://platform.twitter.com/widgets.js';
const FACEBOOK_SDK_ID = 'facebook-jssdk';
const FACEBOOK_SDK_URL =
  'https://connect.facebook.net/en_US/sdk.js#xfbml=0&version=v24.0';
const EMBED_TIMEOUT_MS = 15000;
const CARD_EXIT_DURATION_MS = 620;
const MEDIA_PRECONNECT_ORIGINS = Object.freeze({
  youtube: Object.freeze([
    'https://www.youtube-nocookie.com',
    'https://www.youtube.com',
    'https://i.ytimg.com',
  ]),
  facebook: Object.freeze(['https://www.facebook.com']),
});

/**
 * The provider whose server `url` is on (one a preconnect reaches), or null.
 */
export function mediaProviderOfUrl(url) {
  let origin;
  try {
    origin = new URL(url).origin;
  } catch {
    return null;
  }
  for (const [provider, origins] of Object.entries(MEDIA_PRECONNECT_ORIGINS))
    if (origins.includes(origin)) return provider;
  return null;
}

// Known English from public/events/bhote-koshi-2026/event.json, translated at
// display (whole or by " · " parts). Anything else shows as authored.
const EVENT_PACK_TEXT = new Set([
  // Field reports: our labels (credits after " · " stay) and their statuses.
  msg('Rasuwagadhi witness video'),
  msg('Bhote Koshi valley footage'),
  msg('Flood footage'),
  msg('Compilation and casualty claims'),
  msg('SOURCE GEOCONFIRMED · WORLD-PINNED'),
  msg('SOURCE CREDITED · LOCATION UNRESOLVED'),
  msg('REFERENCE ONLY · CLAIMS UNVERIFIED'),
  msg('SOURCE GEOCONFIRMED'),
  // Reconstruction caveat.
  msg(
    '2021 historical reference versus 2026 post-event imagery; changes are cumulative and include the July 2025 Rasuwagadhi flood. Schematic downstream progression, not modeled arrival time; not an official hazard model.',
  ),
  // Evidence titles that are more than a place name.
  msg('Immediate collapse viewpoint'),
  msg('Collapse viewpoint'),
  msg('Debris-dammed lake'),
  msg('Dammed lake'),
  msg('Second landslide'),
  msg('Gyirong border gate'),
  msg('Border gate'),
  msg('Timure evidence cluster'),
  msg('Mailung / Upper Trishuli bridge'),
  msg('Dandagaun viewpoint restaurant'),
  msg('Dandagaun viewpoint'),
  msg('Bidur - Trishuli bridge'),
  msg('Bidur bridge'),
  msg('Devighat / Taadi Khola Bridge'),
  msg('Devighat bridge'),
]);

/**
 * Display text for an authored event-pack string.
 * @param {unknown} value
 * @returns {string}
 */
export function bhoteEventText(value) {
  const text = value == null ? '' : String(value);
  if (EVENT_PACK_TEXT.has(text)) return t(text);
  if (!text.includes(' · ')) return text;
  return text
    .split(' · ')
    .map((part) => (EVENT_PACK_TEXT.has(part) ? t(part) : part))
    .join(' · ');
}

let _xWidgetsPromise = null;
let _facebookSdkPromise = null;
let _facebookEmbedSequence = 0;
let _cardSequence = 0;

/** A trimmed clip follows provider time, never time spent loading its iframe. */
export function createTrimmedYouTubePlayback({
  iframe,
  endAtSec,
  startAtSec = 0,
  loadApi,
  globalRef = globalThis,
  isCurrent = () => true,
  onStatus = () => {},
}) {
  let player = null;
  let phase = 'starting';
  let active = true;
  let started = false;
  let currentTime = startAtSec;
  let poll = null;
  let deadline = null;
  const live = () =>
    active && isCurrent() && ['starting', 'playing'].includes(phase);
  const clear = () => {
    globalRef.clearTimeout(deadline);
    globalRef.clearTimeout(poll);
    deadline = poll = null;
  };
  const finish = (outcome) => {
    if (!live()) return;
    phase = outcome;
    clear();
    try {
      player?.pauseVideo?.();
    } catch {
      /* Removed provider frame. */
    }
    onStatus(outcome);
  };
  const sample = (stateHint) => {
    if (!live()) return;
    globalRef.clearTimeout(poll);
    poll = null;
    try {
      const previousTime = currentTime;
      const time = player?.getCurrentTime?.();
      if (Number.isFinite(time)) currentTime = time;
      const state = stateHint ?? player?.getPlayerState?.();
      if (
        currentTime >= endAtSec ||
        (state === 0 && currentTime >= endAtSec - 0.1)
      ) {
        finish('completed');
        return;
      }
      if (state === 0) {
        finish('unavailable');
        return;
      }
      // Autoplay can begin before the API attaches, without a new PLAYING edge.
      if (!started && (state === 1 || currentTime > previousTime)) {
        started = true;
        phase = 'playing';
        globalRef.clearTimeout(deadline);
        deadline = globalRef.setTimeout(
          () => finish('timeout'),
          (endAtSec - startAtSec) * 1000 + 5000,
        );
      }
    } catch {
      finish('unavailable');
      return;
    }
    poll = globalRef.setTimeout(() => sample(), 100);
  };
  deadline = globalRef.setTimeout(() => finish('timeout'), 5000);
  Promise.resolve()
    .then(loadApi)
    .then((api) => {
      if (!live()) return;
      player = new api.Player(iframe, {
        events: {
          onReady(event) {
            if (!live()) return;
            player = event.target;
            sample();
            if (!live()) return;
            try {
              event.target.mute();
              event.target.playVideo();
            } catch {
              finish('unavailable');
            }
          },
          onStateChange(event) {
            if (!live()) return;
            if (event.target) player = event.target;
            sample(event.data);
          },
          onError: () => finish('unavailable'),
          onAutoplayBlocked: () => finish('blocked'),
        },
      });
    })
    .catch(() => finish('unavailable'));
  return {
    getState: () => ({ phase, currentTime }),
    destroy() {
      active = false;
      phase = 'cancelled';
      clear();
      try {
        player?.destroy?.();
      } catch {
        /* Detached frame already released. */
      }
      player = null;
    },
  };
}

function facebookSdkReady(api) {
  return (
    typeof api?.XFBML?.parse === 'function' &&
    typeof api?.Event?.subscribe === 'function'
  );
}

function loadFacebookSdk(documentRef, globalRef = globalThis) {
  if (facebookSdkReady(globalRef.FB)) return Promise.resolve(globalRef.FB);
  if (_facebookSdkPromise) return _facebookSdkPromise;
  _facebookSdkPromise = new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const prior = globalRef.fbAsyncInit;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      globalRef.clearTimeout?.(timer);
      if (globalRef.fbAsyncInit === ready) globalRef.fbAsyncInit = prior;
      if (error) reject(error);
      else resolve(globalRef.FB);
    };
    const ready = () => {
      try {
        prior?.();
      } finally {
        if (facebookSdkReady(globalRef.FB)) finish();
        else finish(new Error(msg('Facebook player API did not initialize.')));
      }
    };
    globalRef.fbAsyncInit = ready;
    let script = documentRef.getElementById?.(FACEBOOK_SDK_ID);
    if (!script) {
      script = documentRef.createElement('script');
      script.id = FACEBOOK_SDK_ID;
      script.async = true;
      script.defer = true;
      script.crossOrigin = 'anonymous';
      script.src = FACEBOOK_SDK_URL;
      documentRef.head?.append(script);
    }
    script.addEventListener?.(
      'error',
      () => finish(new Error(msg('Facebook player API could not load.'))),
      { once: true },
    );
    timer =
      globalRef.setTimeout?.(
        () => finish(new Error(msg('Facebook player API timed out.'))),
        EMBED_TIMEOUT_MS,
      ) ?? null;
  }).catch((error) => {
    _facebookSdkPromise = null;
    throw error;
  });
  return _facebookSdkPromise;
}

/** Accept a public HTTPS media URL without allowing iframe markup or credentials. */
export function publicEmbeddedMediaUrl(value) {
  if (typeof value !== 'string' || value.length > 4096) return null;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    (url.port && url.port !== '443') ||
    !host.includes('.') ||
    host.includes(':') ||
    /^\d+(\.\d+){3}$/.test(host) ||
    /(^|\.)(localhost|local|internal|test|invalid)$/.test(host)
  )
    return null;
  return url;
}

function youtubeVideoId(url) {
  const host = url.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) return null;
  if (host === 'youtu.be')
    return /^\/([\w-]{11})\/?$/.exec(url.pathname)?.[1] || null;
  if (url.pathname === '/watch') return url.searchParams.get('v');
  return /^\/(?:embed|shorts)\/([\w-]{11})\/?$/.exec(url.pathname)?.[1] || null;
}

function isFacebookVideoUrl(url) {
  const host = url.hostname.toLowerCase();
  if (!FACEBOOK_HOSTS.has(host)) return false;
  if (host === 'fb.watch' || host === 'www.fb.watch')
    return /^\/[\w.-]+\/?$/.test(url.pathname);
  return (
    /^\/reel\/[\w.-]+\/?$/.test(url.pathname) ||
    (url.pathname === '/watch/' && Boolean(url.searchParams.get('v'))) ||
    /\/videos\/[\w.-]+\/?$/.test(url.pathname) ||
    /^\/share\/(?:v|r)\/[\w.-]+\/?$/.test(url.pathname)
  );
}

function xPostId(url) {
  if (!X_HOSTS.has(url.hostname.toLowerCase())) return null;
  return (
    /^\/[A-Za-z0-9_]{1,15}\/status\/(\d+)\/?$/.exec(url.pathname)?.[1] || null
  );
}

/** Resolve only providers that can render inside a Bhote Koshi callout. */
export function resolveEmbeddedMediaSource(value) {
  const url = publicEmbeddedMediaUrl(value);
  if (!url) return null;
  const youtubeId = youtubeVideoId(url);
  if (youtubeId && /^[\w-]{11}$/.test(youtubeId)) {
    return {
      provider: 'youtube',
      id: youtubeId,
      url: `https://www.youtube.com/watch?v=${youtubeId}`,
    };
  }
  if (isFacebookVideoUrl(url)) {
    return { provider: 'facebook', url: url.href };
  }
  const postId = xPostId(url);
  if (postId) {
    return { provider: 'x', id: postId, url: url.href };
  }
  return null;
}

/** Provider-owned iframe URL for YouTube or Facebook callouts. */
export function embeddedMediaFrameUrl(
  source,
  { autoplay = false, startAtSec = 0, endAtSec = null } = {},
) {
  if (source?.provider === 'youtube') {
    const url = new URL(`https://www.youtube-nocookie.com/embed/${source.id}`);
    url.searchParams.set('playsinline', '1');
    url.searchParams.set('rel', '0');
    const startSeconds = Math.max(0, Math.floor(Number(startAtSec) || 0));
    if (startSeconds > 0) url.searchParams.set('start', String(startSeconds));
    const endSeconds = Math.floor(Number(endAtSec));
    if (Number.isFinite(endSeconds) && endSeconds > startSeconds) {
      url.searchParams.set('end', String(endSeconds));
    }
    if (autoplay) {
      url.searchParams.set('autoplay', '1');
      url.searchParams.set('mute', '1');
    }
    return url.href;
  }
  if (source?.provider === 'facebook') {
    const url = new URL('https://www.facebook.com/plugins/video.php');
    url.searchParams.set('href', source.url);
    url.searchParams.set('show_text', 'false');
    url.searchParams.set('width', '500');
    url.searchParams.set('autoplay', autoplay ? 'true' : 'false');
    url.searchParams.set('mute', autoplay ? 'true' : 'false');
    return url.href;
  }
  return null;
}

function xWidgetsReady(api) {
  return typeof api?.widgets?.createTweet === 'function';
}

function loadXWidgets(documentRef, globalRef = globalThis) {
  if (xWidgetsReady(globalRef.twttr)) return Promise.resolve(globalRef.twttr);
  if (_xWidgetsPromise) return _xWidgetsPromise;
  _xWidgetsPromise = new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(globalRef.twttr);
    };
    const ready = () => {
      if (xWidgetsReady(globalRef.twttr)) finish();
      else finish(new Error(msg('X embed API did not initialize.')));
    };
    let script = documentRef.querySelector?.(`script[src="${X_WIDGET_URL}"]`);
    if (!script) {
      script = documentRef.createElement('script');
      script.src = X_WIDGET_URL;
      script.async = true;
      script.charset = 'utf-8';
      script.dataset.gevXWidgets = 'true';
      documentRef.head?.append(script);
    }
    script.addEventListener?.(
      'error',
      () => finish(new Error(msg('X embed could not load.'))),
      {
        once: true,
      },
    );
    const waitForApi = () => {
      if (xWidgetsReady(globalRef.twttr)) {
        finish();
        return;
      }
      if (typeof globalRef.twttr?.ready === 'function')
        globalRef.twttr.ready(ready);
      else ready();
    };
    script.addEventListener?.('load', waitForApi, { once: true });
    if (typeof globalRef.twttr?.ready === 'function')
      globalRef.twttr.ready(ready);
    if (script.dataset?.gevXLoaded === 'true') waitForApi();
    else
      script.addEventListener?.(
        'load',
        () => {
          script.dataset.gevXLoaded = 'true';
        },
        {
          once: true,
        },
      );
    timer = setTimeout(
      () => finish(new Error(msg('X embed timed out.'))),
      EMBED_TIMEOUT_MS,
    );
  }).catch((error) => {
    _xWidgetsPromise = null;
    throw error;
  });
  return _xWidgetsPromise;
}

// Outcomes a trimmed YouTube clip reports to the card status.
const YOUTUBE_PHASE_LABELS = Object.freeze({
  unavailable: msg('UNAVAILABLE'),
  timeout: msg('TIMEOUT'),
  blocked: msg('BLOCKED'),
});

function providerLabel(provider) {
  return externalMediaProviderName(provider)?.toUpperCase() || t('SOURCE');
}

function isPortraitMedia(media = {}) {
  const width = Number(media.width);
  const height = Number(media.height);
  return (
    String(media.orientation || '').toLowerCase() === 'portrait' ||
    (Number.isFinite(width) && Number.isFinite(height) && height > width)
  );
}

function ensureProviderConnections(documentRef, provider) {
  for (const origin of MEDIA_PRECONNECT_ORIGINS[provider] || []) {
    if (
      documentRef.querySelector?.(`link[data-gev-media-preconnect="${origin}"]`)
    )
      continue;
    const link = documentRef.createElement('link');
    link.rel = 'preconnect';
    link.href = origin;
    link.crossOrigin = 'anonymous';
    link.dataset.gevMediaPreconnect = origin;
    documentRef.head?.append(link);
  }
}

/**
 * Where an anchor (ECEF) is in the card root, through the renderer's camera
 * and query ports; null behind the eye, off the root, or with no renderer.
 */
function anchorOnScreen(viewer, anchor, { canvasBounds, rootBounds }) {
  if (!anchor || !canvasBounds || !rootBounds) return null;
  const camera = findCamera(viewer);
  const query = findQuery(viewer);
  if (!camera || !query) return null;
  const pose = camera.pose();
  if (dot(sub(anchor, pose.position), pose.direction) <= 0) return null;
  const pixel = query.project(anchor);
  if (!pixel) return null;
  const x = pixel.x + canvasBounds.left - rootBounds.left;
  const y = pixel.y + canvasBounds.top - rootBounds.top;
  if (
    x < -40 ||
    y < -40 ||
    x > rootBounds.width + 40 ||
    y > rootBounds.height + 40
  )
    return null;
  return { x, y, width: rootBounds.width, height: rootBounds.height };
}

function measureLayout(card, canvas, observer) {
  const root = card.parentElement;
  const bounds = (element) => {
    if (!element) return null;
    observer?.observe(element);
    return element.getBoundingClientRect?.();
  };
  const panel = (selector) =>
    bounds(card.ownerDocument?.querySelector?.(selector));
  observer?.observe(card);
  return {
    canvasBounds: bounds(canvas),
    rootBounds: bounds(root),
    commandDock: panel('#command-dock'),
    panels: [panel('#scene-panel'), panel('#right-context-rail')],
    width: card.offsetWidth || 392,
    height: card.offsetHeight || 360,
  };
}

/** Place a media card beside its map anchor, in the lane between the panels. */
export function placeCard(card, leader, anchor, layout = measureLayout(card)) {
  const margin = 18;
  const gap = 42;
  const { width, height, rootBounds, commandDock, panels } = layout;
  let laneLeft = margin;
  let laneRight = anchor.width - margin;
  let laneBottom = anchor.height - margin;
  if (rootBounds) {
    // The scene panel and the context rail swap sides in right-to-left
    // languages: each narrows the lane from the side it sits on.
    for (const panel of panels) {
      if (!(panel?.width > 0)) continue;
      const start = panel.left - rootBounds.left;
      const end = panel.right - rootBounds.left;
      if (start + end < rootBounds.width)
        laneLeft = Math.max(laneLeft, end + margin);
      else laneRight = Math.min(laneRight, start - margin);
    }
    if (commandDock?.height > 0)
      laneBottom = Math.min(
        laneBottom,
        commandDock.top - rootBounds.top - margin,
      );
    if (laneRight - laneLeft < width) {
      laneLeft = margin;
      laneRight = anchor.width - margin;
    }
  }
  let left = anchor.x + gap;
  if (left + width > laneRight) left = anchor.x - width - gap;
  left = Math.max(laneLeft, Math.min(laneRight - width, left));
  const belowAnchor = anchor.y + gap;
  const prefersBelow =
    card.classList.contains('is-youtube') ||
    card.classList.contains('is-portrait');
  const desiredTop =
    prefersBelow && belowAnchor + height <= laneBottom
      ? belowAnchor
      : anchor.y - height * 0.42;
  const top = Math.max(margin, Math.min(laneBottom - height, desiredTop));
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
  const localX = anchor.x - left;
  const localY = anchor.y - top;
  const edgeX = localX < 0 ? 0 : width;
  const edgeY = Math.max(16, Math.min(height - 16, localY));
  leader
    .querySelector('path')
    ?.setAttribute('d', `M ${localX} ${localY} L ${edgeX} ${edgeY}`);
  const dot = leader.querySelector('circle');
  dot?.setAttribute('cx', String(localX));
  dot?.setAttribute('cy', String(localY));
}

function createRoot(documentRef, viewer) {
  const root = documentRef.createElement('div');
  root.id = 'bhote-koshi-embedded-media-root';
  // Drawn over the globe for the scene: Stories keeps it while one plays.
  root.setAttribute('data-globe-overlay', '');
  root.setAttribute('aria-live', 'polite');
  (viewer?.container || documentRef.body)?.append(root);
  return root;
}

/**
 * Render one provider-owned player/post in a geographically anchored DOM card.
 * YouTube and Facebook sources use their provider player; approved local clips
 * remain available to bhoteKoshiEvent as a fallback when no embed is supported.
 * Where the host asks first (src/privacy/externalMedia.js), a provider not yet
 * allowed is neither preloaded nor preconnected: its card shows the permission
 * notice and loads the provider once the viewer allows it.
 */
export function createBhoteKoshiEmbeddedMedia({
  viewer,
  documentRef = globalThis.document,
  globalRef = globalThis,
  xLoader = loadXWidgets,
  facebookLoader = loadFacebookSdk,
  youtubeLoader = loadYouTubeApi,
} = {}) {
  // Pinokio externalizes HTTPS iframe navigation, including hidden preloads.
  // Use the existing source-card/local-clip fallback before allocating provider
  // resources. Browsers visiting the same Pinokio-launched server keep embeds.
  const pinokioShell = /(?:^|\s)Pinokio\/[^\s]+/i.test(
    globalRef.navigator?.userAgent || '',
  );
  if (pinokioShell || !documentRef?.createElement || !viewer) {
    return {
      supportsPlayback: false,
      warm: () => false,
      show: () => false,
      play: () => false,
      pause: () => false,
      hide: () => {},
      destroy: () => {},
    };
  }
  const root = createRoot(documentRef, viewer);
  let record = null;
  let warmRecord = null;
  let generation = 0;
  let destroyed = false;
  // The cards in the root, in the order they were shown: the current one and
  // any still leaving. Their text is kept as the calls that word it, so a
  // locale change words it again.
  const cards = [];

  /** Render the cards and the YouTube preload into the root, synchronously. */
  function render() {
    if (destroyed) return;
    const warmFrame = warmRecord?.frame;
    renderVue(
      h(BhoteKoshiMediaCards, {
        warm: warmFrame
          ? {
              key: warmRecord.key,
              src: warmFrame.src,
              title: warmFrame.title(),
            }
          : null,
        cards: cards.map((current) => ({
          id: current.id,
          provider: current.source.provider,
          portrait: current.portrait,
          entering: current.entering,
          leaving: current.leaving,
          unavailable: current.unavailable,
          consent: current.consent,
          label: current.label(),
          title: current.title(),
          status: current.status(),
          url: current.source.url,
          frame: current.frame && {
            src: current.frame.src,
            title: current.frame.title(),
            onLoad: current.frame.onLoad,
          },
          bind: current.bind,
        })),
      }),
      root,
    );
  }
  const offLocale = onLocaleChange(() => {
    render();
    resize();
  });
  // Permission flipped: drop a refused warmed player, and show the current
  // card again (notice or player).
  const offExternalMedia = onExternalMediaChange(() => {
    if (warmRecord && !externalMediaAllowed(warmRecord.provider)) clearWarm();
    const current = record;
    if (!current) return;
    if (current.consent === externalMediaAllowed(current.source.provider)) {
      hide({ immediate: true, preserveWarm: true });
      show(current.showArgs);
    }
  });
  const leavingRecords = new Set();

  /** Word a card's status and draw it. */
  function setStatus(current, text) {
    current.status = text;
    render();
  }
  /** Mark a card unavailable or not and draw it. */
  function setUnavailable(current, unavailable) {
    current.unavailable = unavailable;
    render();
  }

  const scheduleFrame = (callback) => {
    if (typeof globalRef.requestAnimationFrame === 'function') {
      return { kind: 'frame', id: globalRef.requestAnimationFrame(callback) };
    }
    if (typeof globalRef.setTimeout === 'function') {
      return { kind: 'timer', id: globalRef.setTimeout(callback, 0) };
    }
    callback();
    return null;
  };
  const cancelScheduledFrame = (scheduled) => {
    if (!scheduled) return;
    if (scheduled.kind === 'frame')
      globalRef.cancelAnimationFrame?.(scheduled.id);
    else globalRef.clearTimeout?.(scheduled.id);
  };

  function unsubscribeFacebook(session) {
    if (!session?.readyListener) return;
    try {
      session.api?.Event?.unsubscribe?.('xfbml.ready', session.readyListener);
    } catch {
      // Provider teardown is best effort.
    }
    session.readyListener = null;
  }

  function setFacebookSessionPlayback(session, playing) {
    if (!session?.active) return false;
    session.shouldPlay = playing === true;
    if (!session.player) return false;
    try {
      if (session.shouldPlay) {
        session.player.mute?.();
        const result = session.player.play?.();
        result?.catch?.(() => {
          if (!session.active || !session.shouldPlay) return;
          session.onPlaybackBlocked?.();
        });
      } else {
        session.player.pause?.();
      }
      return true;
    } catch {
      if (session.shouldPlay) session.onPlaybackBlocked?.();
      return false;
    }
  }

  function destroyFacebookSession(session) {
    if (!session) return;
    session.shouldPlay = false;
    globalRef.clearTimeout?.(session.timer);
    session.timer = null;
    try {
      session.player?.pause?.();
    } catch {
      // Provider teardown is best effort.
    }
    session.active = false;
    unsubscribeFacebook(session);
    session.host?.remove?.();
    session.player = null;
  }

  function createFacebookSession(source, host) {
    const session = {
      active: true,
      api: null,
      embed: null,
      host,
      player: null,
      ready: false,
      error: null,
      readyListener: null,
      shouldPlay: false,
      timer: null,
      onReady: null,
      onError: null,
      onPlaybackBlocked: null,
    };
    const embed = documentRef.createElement('div');
    embed.id = `bhote-koshi-facebook-${++_facebookEmbedSequence}`;
    embed.className = 'fb-video';
    embed.dataset.href = source.url;
    embed.dataset.width = '500';
    embed.dataset.showText = 'false';
    embed.dataset.allowfullscreen = 'true';
    embed.dataset.autoplay = 'false';
    session.embed = embed;
    host.append(embed);
    void facebookLoader(documentRef, globalRef)
      .then((api) => {
        if (!session.active) return;
        session.api = api;
        session.readyListener = (message) => {
          if (
            !session.active ||
            message?.type !== 'video' ||
            (message.id && message.id !== embed.id)
          )
            return;
          globalRef.clearTimeout?.(session.timer);
          session.timer = null;
          session.player = message.instance;
          session.ready = true;
          session.error = null;
          session.onReady?.();
          setFacebookSessionPlayback(session, session.shouldPlay);
        };
        api.Event.subscribe('xfbml.ready', session.readyListener);
        api.XFBML.parse(session.host);
        session.timer =
          globalRef.setTimeout?.(() => {
            if (!session.active || session.ready) return;
            session.error = new Error(
              msg(
                'Facebook embed unavailable. The post may be private, removed, region-restricted, or blocked.',
              ),
            );
            session.onError?.(session.error);
          }, EMBED_TIMEOUT_MS) ?? null;
      })
      .catch((error) => {
        if (!session.active) return;
        session.error = error;
        session.onError?.(error);
      });
    return session;
  }

  function removeRecord(current) {
    if (!current) return;
    cancelScheduledFrame(current.enterFrame);
    if (current.exitTimer != null) globalRef.clearTimeout?.(current.exitTimer);
    destroyFacebookSession(current.facebookSession);
    current.youtubeSession?.destroy();
    const at = cards.indexOf(current);
    if (at !== -1) cards.splice(at, 1);
    leavingRecords.delete(current);
    render();
  }

  // The layout object doubles as the placement revision. Camera motion
  // only changes the projected pixel, never the lane measurements.
  let layout = null;
  function resize() {
    if (!record) return;
    // Observe only on show. Re-observing inside a ResizeObserver callback
    // can itself queue another initial size notification.
    layout = measureLayout(record.card, canvasOf(viewer));
    position();
  }
  const observer = globalRef.ResizeObserver
    ? new globalRef.ResizeObserver(resize)
    : null;
  globalRef.addEventListener?.('resize', resize);
  function position() {
    if (!record) return;
    layout ??= measureLayout(record.card, canvasOf(viewer), observer);
    const projected = anchorOnScreen(viewer, record.anchor, layout);
    if (record.card.hidden !== !projected) record.card.hidden = !projected;
    if (projected) {
      if (
        record.layout === layout &&
        record.x === projected.x &&
        record.y === projected.y
      )
        return;
      placeCard(record.card, record.leader, projected, layout);
      record.layout = layout;
      record.x = projected.x;
      record.y = projected.y;
      if (!record.entered) {
        record.entered = true;
        const current = record;
        const token = generation;
        current.enterFrame = scheduleFrame(() => {
          current.enterFrame = null;
          if (token !== generation || record !== current) return;
          current.entering = true;
          render();
        });
      }
    }
  }
  const removePostRender =
    findFrame(viewer)?.on('postRender', position) ?? null;

  function hide({ immediate = false, preserveWarm = false } = {}) {
    if (!preserveWarm) clearWarm();
    generation += 1;
    const current = record;
    record = null;
    observer?.disconnect();
    layout = null;
    if (!current) return;
    current.youtubeSession?.destroy();
    setFacebookSessionPlayback(current.facebookSession, false);
    cancelScheduledFrame(current.enterFrame);
    current.enterFrame = null;
    if (immediate || current.card.hidden || prefersReducedMotion(globalRef)) {
      removeRecord(current);
      return;
    }
    current.entering = false;
    current.leaving = true;
    leavingRecords.add(current);
    render();
    current.exitTimer =
      globalRef.setTimeout?.(
        () => removeRecord(current),
        CARD_EXIT_DURATION_MS,
      ) ?? null;
  }

  function clearWarm(key = null) {
    if (!warmRecord || (key && warmRecord.key !== key)) return;
    const facebookSession = warmRecord.facebookSession;
    warmRecord = null;
    if (facebookSession) destroyFacebookSession(facebookSession);
    else render();
  }

  function takeWarmFacebook(key, host) {
    if (warmRecord?.key !== key || !warmRecord.facebookSession) return null;
    const session = warmRecord.facebookSession;
    warmRecord = null;
    const warmHost = session.host;
    warmHost.classList.remove('bhote-embedded-media-warmup');
    warmHost.classList.add('bhote-facebook-player-host');
    warmHost.removeAttribute?.('aria-hidden');
    host.append(warmHost);
    return session;
  }

  function warm({ observation, sourceUrl } = {}) {
    const media = observation?.media || {};
    const source = resolveEmbeddedMediaSource(sourceUrl || media.sourceUrl);
    if (
      !source ||
      source.provider === 'x' ||
      !externalMediaAllowed(source.provider)
    ) {
      clearWarm();
      return false;
    }
    const startAtSec =
      source.provider === 'youtube'
        ? Math.max(0, Number(media.embedStartAtSec ?? media.clipInSec) || 0)
        : 0;
    ensureProviderConnections(documentRef, source.provider);
    const endAtSec = media.embedEndAtSec;
    const key = `${source.provider}:${source.id || source.url}:${startAtSec}:${endAtSec ?? ''}`;
    if (warmRecord?.key === key) return true;
    clearWarm();
    if (source.provider === 'facebook') {
      const host = documentRef.createElement('div');
      host.className = 'bhote-embedded-media-warmup';
      host.setAttribute('aria-hidden', 'true');
      root.append(host);
      const facebookSession = createFacebookSession(source, host);
      warmRecord = { key, provider: source.provider, facebookSession };
      return true;
    }
    warmRecord = {
      key,
      provider: source.provider,
      frame: {
        src: embeddedMediaFrameUrl(source, {
          autoplay: false,
          startAtSec,
          endAtSec,
        }),
        title: () =>
          t('Preloading {provider} media', {
            provider: providerLabel(source.provider),
          }),
      },
    };
    render();
    return true;
  }

  async function mountX(current, token) {
    setStatus(current, () => t('LOADING X POST…'));
    try {
      const api = await xLoader(documentRef, globalRef);
      if (token !== generation || record !== current) return;
      const widget = await api.widgets.createTweet(
        current.source.id,
        current.player,
        {
          align: 'center',
          conversation: 'none',
          dnt: true,
          theme: 'dark',
          width: 390,
        },
      );
      if (token !== generation || record !== current) return;
      if (!widget)
        throw new Error(
          msg('The X post is unavailable or cannot be embedded.'),
        );
      setStatus(current, () => t('X POST · PROVIDER CONTROLS'));
      position();
    } catch (error) {
      if (token !== generation || record !== current) return;
      current.unavailable = true;
      setStatus(current, () =>
        t('{reason} OPEN ORIGINAL.', {
          reason: t(String(error?.message || msg('X embed unavailable'))),
        }),
      );
      position();
    }
  }

  function bindFacebook(current, token, warmKey, autoplay) {
    const session =
      takeWarmFacebook(warmKey, current.player) ||
      createFacebookSession(current.source, current.player);
    current.facebookSession = session;
    session.shouldPlay = autoplay === true;
    session.onReady = () => {
      if (token !== generation || record !== current) return;
      current.status = () => t('FACEBOOK · PROVIDER CONTROLS');
      setUnavailable(current, false);
      position();
    };
    session.onError = (error) => {
      if (token !== generation || record !== current) return;
      current.unavailable = true;
      setStatus(current, () =>
        t('{reason} OPEN ORIGINAL.', {
          reason: t(
            String(error?.message || msg('Facebook embed unavailable')),
          ),
        }),
      );
      position();
    };
    session.onPlaybackBlocked = () => {
      if (token !== generation || record !== current) return;
      setStatus(current, () => t('AUTOPLAY BLOCKED · USE PROVIDER CONTROLS'));
    };
    if (session.ready) session.onReady();
    else if (session.error) session.onError(session.error);
    setFacebookSessionPlayback(session, autoplay);
  }

  function setPlayback(playing) {
    if (!playing) clearWarm();
    // A notice plays nothing; the card shown once its provider is allowed
    // follows the latest play or pause.
    if (record?.consent) {
      record.showArgs.autoplay = playing;
      return false;
    }
    // Removing an uncontrolled provider frame also cancels delayed autoplay.
    // Provider commands alone cannot stop a frame that has not loaded yet.
    if (!playing && record && !record.facebookSession) {
      hide({ immediate: true });
      return true;
    }
    if (!record?.facebookSession) return false;
    return setFacebookSessionPlayback(record.facebookSession, playing);
  }

  function show({ observation, anchor, autoplay = false, sourceUrl } = {}) {
    const media = observation?.media || {};
    const source = resolveEmbeddedMediaSource(sourceUrl || media.sourceUrl);
    if (!source || !anchor) {
      hide();
      return false;
    }
    const startAtSec =
      source.provider === 'youtube'
        ? Math.max(0, Number(media.embedStartAtSec ?? media.clipInSec) || 0)
        : 0;
    // Nothing reaches a provider the viewer has not allowed: not even a
    // preconnect.
    const consent = !externalMediaAllowed(source.provider);
    if (!consent) ensureProviderConnections(documentRef, source.provider);
    const endAtSec = media.embedEndAtSec;
    const warmKey = `${source.provider}:${source.id || source.url}:${startAtSec}:${endAtSec ?? ''}`;
    const key = `${
      source.provider === 'facebook'
        ? warmKey
        : `${warmKey}:${autoplay ? 1 : 0}`
    }${consent ? ':consent' : ''}`;
    if (record?.key === key) {
      record.anchor = anchor;
      record.showArgs = { observation, anchor, autoplay, sourceUrl };
      if (source.provider === 'facebook') setPlayback(autoplay);
      observer?.disconnect();
      layout = null;
      position();
      return true;
    }
    if (warmRecord && warmRecord.key !== warmKey) clearWarm();
    hide({ preserveWarm: true });
    const token = ++generation;
    const providerName = () => providerLabel(source.provider);
    const sourceName = () =>
      observation?.title
        ? bhoteEventText(observation.title)
        : t('witness source');
    const current = {
      id: ++_cardSequence,
      key,
      source,
      anchor,
      portrait: isPortraitMedia(media),
      entering: false,
      leaving: false,
      unavailable: false,
      consent,
      // What show() was given, to show the card again when its permission
      // flips.
      showArgs: { observation, anchor, autoplay, sourceUrl },
      label: () =>
        t('Embedded {provider} media for {source}', {
          provider: providerName(),
          source: sourceName(),
        }),
      title: () =>
        bhoteEventText(
          observation?.shortTitle || observation?.title || t('Witness source'),
        ).toUpperCase(),
      status: () =>
        t('{provider} · EMBEDDED SOURCE', { provider: providerName() }),
      frame: null,
      frameElement: null,
      card: null,
      leader: null,
      player: null,
      entered: false,
    };
    // The elements the card's view draws: placed after each frame, filled by
    // the provider.
    current.bind = (name, element) => {
      if (element) current[name] = element;
    };
    let controlled = false;
    if (!consent && source.provider === 'youtube') {
      const url = new URL(
        embeddedMediaFrameUrl(source, {
          autoplay,
          startAtSec,
          endAtSec,
        }),
      );
      controlled =
        autoplay &&
        Number.isFinite(Number(endAtSec)) &&
        Number(endAtSec) > startAtSec;
      if (controlled) {
        url.searchParams.set('enablejsapi', '1');
        if (globalRef.location?.origin)
          url.searchParams.set('origin', globalRef.location.origin);
      }
      current.frame = {
        src: url.href,
        title: () =>
          t('{provider} media: {source}', {
            provider: providerName(),
            source: sourceName(),
          }),
        onLoad: () => {
          if (token !== generation || record?.key !== key) return;
          clearWarm(warmKey);
          if (
            !record.youtubeSession ||
            ['starting', 'playing'].includes(
              record.youtubeSession.getState().phase,
            )
          ) {
            setStatus(current, () =>
              t('{provider} · PROVIDER CONTROLS', { provider: providerName() }),
            );
          }
          position();
        },
      };
    }
    record = current;
    cards.push(current);
    render();

    if (!consent) {
      if (source.provider === 'x') {
        void mountX(current, token);
      } else if (source.provider === 'facebook') {
        bindFacebook(current, token, warmKey, autoplay);
      } else if (controlled) {
        current.youtubeSession = createTrimmedYouTubePlayback({
          iframe: current.frameElement,
          endAtSec: Number(endAtSec),
          startAtSec,
          globalRef,
          loadApi: () => youtubeLoader(documentRef, globalRef),
          isCurrent: () => token === generation && record === current,
          onStatus: (phase) => {
            if (phase !== 'completed')
              setStatus(current, () =>
                t('YOUTUBE {state} · OPEN ORIGINAL', {
                  state: YOUTUBE_PHASE_LABELS[phase]
                    ? t(YOUTUBE_PHASE_LABELS[phase])
                    : phase.toUpperCase(),
                }),
              );
          },
        });
      }
    }
    position();
    return true;
  }

  function destroy() {
    offLocale();
    offExternalMedia();
    hide({ immediate: true });
    for (const current of [...leavingRecords]) removeRecord(current);
    clearWarm();
    removePostRender?.();
    globalRef.removeEventListener?.('resize', resize);
    destroyed = true;
    renderVue(null, root);
    root.remove();
  }

  return {
    supportsPlayback: true,
    warm,
    show,
    getPlaybackState: () => record?.youtubeSession?.getState() || null,
    /** The current card shows the permission notice instead of its player. */
    waitsForConsent: () => record?.consent === true,
    play: () => setPlayback(true),
    pause: () => setPlayback(false),
    hide,
    destroy,
  };
}
