<script setup>
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue';
import { storeToRefs } from 'pinia';
import { t } from '../../i18n/index.js';
import { useStoriesStore } from '../stores/stories.js';
import { GEV_LOGO_SYMBOL } from '../../stories/gevLogo.js';
import {
  cornerControls,
  creditPlacement,
  entryPlacement,
  popPlacement,
} from '../../stories/format.js';
import { guardStoriesKeyboard, modalOutsideStories } from '../../stories/keyboard.js';
import UiButton from '../kit/UiButton.vue';
import { dialogOpen, followOpenDialogs, OPEN_DIALOG } from '../openDialogs.js';
import { followSelectorRootClass } from '../rail/rootClass.js';

// The screens, their styles and the story data load with Stories (see
// src/stories/boot.js); only the button, popup and toast load with GEV.
const ExploreScreen = defineAsyncComponent(
  () => import('./stories/ExploreScreen.vue'),
);
const StoryScreen = defineAsyncComponent(
  () => import('./stories/StoryScreen.vue'),
);

/**
 * GEV Stories, as the Stories prototype lays it out: a Stories button in
 * GEV's top-right row, Explore (the globe beside the story feed) and the
 * Story page. Both show GEV's own Cesium globe through their map areas.
 */
const store = useStoriesStore();
const { mode, storyId, toast, openedToast } = storeToRefs(store);
const story = computed(() => (storyId.value ? store.byId(storyId.value) : null));
const reduceMotion = () =>
  globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// ── Entry: in GEV's top-right row, left of what sits in the corner ──
// GEV has its ACTIVE STYLE readout there; an element marked with
// data-stories-corner (with or beside the readout) can come after Stories
// mounts (cornerControls).
// GEV's phone layout shows neither; the button then sits under this column.
const COLUMN = 'corner-actions';
// The HUD's top-right readout (the clock): the first-visit card keeps clear.
const HUD_READOUT = '#intel-hud .hud-top-right';
const entry = ref({ top: 14, right: 14 });
const pop = ref({ top: 14, right: 14 });
// On narrow desktops the rails and Share can occupy the last gap beside a drawer.
const POP_OBSTACLES = [
  '#left-panel-stack > [data-panel-id]',
  '#right-context-rail > [data-panel-id]',
  '.gev-panel-rail .ui-rail__item',
  '.gev-panel-rail .ui-rail__label',
  '#top-center-actions',
].join(', ');
// Right to left the corner is the top left one: boxes are mirrored, and the
// placement counts from the line's end (`inset-inline-end`) either way.
function boxOf(el) {
  const box = el?.getBoundingClientRect();
  if (!box || document.documentElement.dir !== 'rtl') return box ?? null;
  const { top, bottom, width, height } = box;
  return { top, bottom, width, height, left: innerWidth - box.right, right: innerWidth - box.left };
}
function placeEntry() {
  const buttonWidth = rootEl.value?.querySelector('#hStories')?.getBoundingClientRect().width || 110;
  entry.value = entryPlacement(
    cornerControls(document).map(boxOf),
    innerWidth,
    boxOf(document.getElementById(COLUMN)),
    buttonWidth,
  );
  const card = rootEl.value?.querySelector('#hPop');
  if (!card) return;
  const box = card.getBoundingClientRect();
  if (document.body.classList.contains('mobile-shell')) {
    const button = rootEl.value.querySelector('#hStories')?.getBoundingClientRect();
    const blocked = button && box.height && (box.top < 56 ||
      (box.top < button.bottom + 8 && box.left < button.right && box.right > button.left));
    pop.value = {top: 0, right: 12, blocked: Boolean(blocked)};
    return;
  }
  const clock = document.querySelector(HUD_READOUT);
  const obstacles = [...document.querySelectorAll(POP_OBSTACLES)]
    .filter(el => !el.classList.contains('collapsed') &&
      el.checkVisibility?.({ visibilityProperty: true }) !== false);
  if (clock) obstacles.push(clock);
  pop.value = popPlacement(
    entry.value,
    buttonWidth,
    boxOf(clock),
    innerWidth,
    { size: box.width || 300, height: box.height, obstacles: obstacles.map(boxOf) },
  );
}
let entryTries = 0;
let entryTimer = 0;
let cornerObserver = null;
const observed = new Set();
// A body class can move the corner without resizing it, which a
// ResizeObserver does not see.
let bodyObserver = null;
function watchCorner() {
  placeEntry();
  if (!bodyObserver && globalThis.MutationObserver) {
    bodyObserver = new MutationObserver(placeEntry);
    bodyObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['dir', 'lang', 'class'] });
    bodyObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['class', 'data-mobile-sheet'],
    });
  }
  if (globalThis.ResizeObserver) cornerObserver ??= new ResizeObserver(placeEntry);
  for (const el of [
    ...cornerControls(document),
    ...document.querySelectorAll(POP_OBSTACLES),
    document.getElementById(COLUMN),
    document.querySelector(HUD_READOUT),
  ]) {
    if (el && cornerObserver && !observed.has(el)) {
      cornerObserver.observe(el);
      observed.add(el);
    }
  }
  // Keep looking for a while for a control that mounts late.
  if (++entryTries < 20)
    entryTimer = setTimeout(watchCorner, 1000);
}

// ── GEV's required credit line: bottom left of the map, at every size ──
// A playing GEV scene turns on GEV's recording mode, whose rule drops the
// credit to the window's bottom edge, under the Stories timeline. Measure
// the map instead and pin the credit just inside it, playing or not.
let creditSlot = null;
let creditObserver = null;
let creditFrame = 0;
let creditTries = 0;
function placeCredit() {
  const root = document.documentElement.style;
  const at = creditPlacement({
    map: creditSlot?.getBoundingClientRect(),
    feed: document.querySelector('#gev-stories .ex-feed')?.getBoundingClientRect(),
    width: innerWidth,
    height: innerHeight,
  });
  if (!at) {
    root.removeProperty('--gs-credit-bottom');
    root.removeProperty('--gs-credit-left');
    return;
  }
  root.setProperty('--gs-credit-bottom', `${at.bottom}px`);
  root.setProperty('--gs-credit-left', `${at.left}px`);
}
function watchCredit() {
  cancelAnimationFrame(creditFrame);
  creditObserver?.disconnect();
  creditSlot = null;
  if (mode.value === 'closed') {
    creditTries = 0;
    placeCredit();
    return;
  }
  creditSlot = document.querySelector('#gev-stories .map-slot');
  if (!creditSlot) {
    if (++creditTries < 120) creditFrame = requestAnimationFrame(watchCredit);
    return;
  }
  creditTries = 0;
  placeCredit();
  if (globalThis.ResizeObserver) {
    creditObserver = new ResizeObserver(placeCredit);
    creditObserver.observe(creditSlot);
    const feed = document.querySelector('#gev-stories .ex-feed');
    if (feed) creditObserver.observe(feed);
  }
}

// ── One onboarding popup in GEV ──
const POP_KEY = 'gevStoriesPopSeen';
const popOpen = ref(false);
// The announcement gives way to any dialog (src/ui/openDialogs.js).
// - Until a person has seen it, it waits: it does not open while a dialog is
//   open (the welcome too) and appears once none is.
// - Once seen, a dialog that opens closes it for the rest of this visit: it
//   does not come back when the dialog closes. It is not marked read, so the
//   next visit shows it again.
const popShown = computed(() => popOpen.value && !dialogOpen.value);
// Whether a person has seen it this visit: drawn, and not hidden by a
// stylesheet (behind the welcome before it shows, the loading screen,
// Cockpit).
let popSeen = false;
function notePopSeen() {
  const el = rootEl.value?.querySelector('#hPop');
  if (!el || pop.value.blocked) return;
  const style = getComputedStyle(el);
  if (style.display !== 'none' && style.visibility !== 'hidden') popSeen = true;
}
watch(popShown, async (shown, _, onCleanup) => {
  if (!shown) return;
  await nextTick();
  const card = rootEl.value?.querySelector('#hPop');
  if (card && cornerObserver) {
    cornerObserver.observe(card);
    onCleanup(() => cornerObserver?.unobserve(card));
  }
  placeEntry();
  await nextTick();
  notePopSeen();
});
// Sync, so the card is still drawn: a card a stylesheet has since revealed
// counts as seen too.
watch(
  dialogOpen,
  (open) => {
    if (!open) return;
    notePopSeen();
    if (popSeen) popOpen.value = false;
  },
  { flush: 'sync' },
);
function readPopSeen() {
  try {
    return localStorage.getItem(POP_KEY) === '1';
  } catch {
    return store.popSeen;
  }
}
function markPopSeen() {
  store.popSeen = true;
  popOpen.value = false;
  try {
    localStorage.setItem(POP_KEY, '1');
  } catch {
    /* storage off: the popup comes back next visit */
  }
}
// Give way when keyboard focus reaches a control under the card.
// While onboarding hides the card it keeps its unseen state (first-run.css).
function onFocusIn(event) {
  if (!popOpen.value) return;
  const pop = rootEl.value?.querySelector('#hPop');
  const target = event.target;
  if (!pop || !(target instanceof Element) || pop.contains(target)) return;
  if (target.closest('#first-run-launcher')) return;
  // A dialog taking focus closes the card for this visit only (dialogOpen).
  if (target.closest(OPEN_DIALOG)) return;
  const shown = pop.checkVisibility
    ? pop.checkVisibility({ visibilityProperty: true })
    : getComputedStyle(pop).visibility !== 'hidden';
  if (!shown) return;
  const a = pop.getBoundingClientRect();
  const b = target.getBoundingClientRect();
  if (
    b.left < a.right &&
    b.right > a.left &&
    b.top < a.bottom &&
    b.bottom > a.top
  )
    markPopSeen();
}
function dismissPop() {
  markPopSeen();
  rootEl.value?.querySelector('#hStories')?.focus({ preventScroll: true });
}
async function openExplore() {
  // A refused open (Cockpit) leaves the announcement unread.
  if (await store.controller.open()) markPopSeen();
}

// ── Opened in GEV: a toast that leads back to the story ──
let openedTimer = 0;
watch(openedToast, (v) => {
  clearTimeout(openedTimer);
  if (v) openedTimer = setTimeout(() => (openedToast.value = null), 6000);
});
function backToStory() {
  const v = openedToast.value;
  openedToast.value = null;
  if (v) store.controller.openStory(v.id, { atMs: v.atMs });
}
const openedWhen = computed(() => openedToast.value?.when ?? '');

// ── Card-to-map morph: Play grows the card into the story; Back folds it home ──
const appEl = ref(null);
const rootEl = ref(null);
let unguardKeys = null;
function ghost(id, rect) {
  const g = document.createElement('div');
  g.className = 'morph';
  // Without a picture the ghost keeps the cards' placeholder look (CSS).
  const thumb = store.thumbs?.[id] || '';
  if (thumb) g.style.background = `var(--gs-morph-bg) url("${thumb}") center / cover no-repeat`;
  Object.assign(g.style, rect);
  appEl.value?.appendChild(g);
  return g;
}
const rectOf = (el) => {
  const r = el.getBoundingClientRect();
  return { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` };
};
async function playFromExplore({ id, from }) {
  if (reduceMotion() || !from?.offsetWidth) {
    store.controller.openStory(id, { autoplay: true });
    return;
  }
  const a = rectOf(from);
  const g = ghost(id, a);
  store.controller.openStory(id, { autoplay: true });
  await nextTick();
  const map = document.getElementById('stMap');
  if (!map) {
    g.remove();
    return;
  }
  const b = rectOf(map);
  g.animate(
    [
      { ...a, borderRadius: 'calc(9px * var(--corner-scale))', opacity: 1 },
      { ...b, borderRadius: '0px', opacity: 1, offset: 0.8 },
      { ...b, borderRadius: '0px', opacity: 0 },
    ],
    { duration: 640, easing: 'cubic-bezier(.2,.9,.2,1)' },
  ).onfinish = () => g.remove();
}
async function backFromStory() {
  const id = storyId.value;
  const map = document.getElementById('stMap');
  if (reduceMotion() || !map?.offsetWidth) {
    store.controller.backToExplore();
    return;
  }
  const a = rectOf(map);
  const g = ghost(id, a);
  store.picked = id;
  store.controller.backToExplore();
  await nextTick();
  await new Promise((r) => requestAnimationFrame(r));
  const card = document.querySelector(`#gev-stories .card[data-id="${CSS.escape(id)}"]`);
  card?.scrollIntoView({ block: 'nearest' });
  const dst = card?.querySelector('.thumb');
  if (!dst?.offsetWidth) {
    g.remove();
    return;
  }
  g.animate(
    [
      { ...a, borderRadius: '0px', opacity: 1 },
      { ...rectOf(dst), borderRadius: 'calc(9px * var(--corner-scale))', opacity: 1 },
    ],
    { duration: 560, easing: 'cubic-bezier(.2,.9,.2,1)' },
  ).onfinish = () => {
    g.remove();
    card.classList.remove('flash');
    void card.offsetWidth;
    card.classList.add('flash');
  };
}

// ── Escape closes the topmost open layer, then steps back ──
function onKey(e) {
  if (e.key !== 'Escape' || mode.value === 'closed' || e.defaultPrevented) return;
  // An open dialog outside Stories (the map credits' list) closes first.
  if (modalOutsideStories(rootEl.value)) return;
  const target = e.target;
  if (target?.type === 'search' && target.value) return;
  const q = (sel) => document.querySelector(`#gev-stories ${sel}`);
  e.preventDefault();
  if (q('#exFilter')) q('#exFilterBtn')?.click();
  else if (store.ctxOpen) store.ctxOpen = false;
  else if (store.expanded) {
    store.expanded = false;
    store.controller.reframe();
  } else if (mode.value === 'story') backFromStory();
  else store.controller.close();
}

// The entry and its popup wait while the page's loading screen shows
// (stories-entry.css), through a class on the page root
// (src/ui/rail/rootClass.js). The page owns the loading screen, so it is
// followed wherever and whenever it comes and goes.
let stopLoadingClass = null;
let stopDialogs = null;
onMounted(() => {
  stopDialogs = followOpenDialogs(document);
  stopLoadingClass = followSelectorRootClass(
    document,
    'loading-screen-shown',
    '#loading-screen:not(.hidden)',
    '#loading-screen',
  );
  watchCorner();
  addEventListener('resize', placeEntry);
  addEventListener('gev:timeline-layout', placeEntry);
  addEventListener('resize', placeCredit);
  addEventListener('keydown', onKey, true);
  addEventListener('focusin', onFocusIn, true);
  unguardKeys = guardStoriesKeyboard({
    root: rootEl.value,
    // Until Close has put the view back, too (stories-mode stays till then).
    isOpen: () =>
      mode.value !== 'closed' ||
      document.body.classList.contains('stories-mode'),
  });
  popOpen.value = !readPopSeen();
  watchCredit();
});
onBeforeUnmount(() => {
  stopLoadingClass?.();
  stopDialogs?.();
  clearTimeout(entryTimer);
  clearTimeout(openedTimer);
  cancelAnimationFrame(creditFrame);
  cornerObserver?.disconnect();
  bodyObserver?.disconnect();
  creditObserver?.disconnect();
  creditSlot = null;
  placeCredit();
  removeEventListener('resize', placeEntry);
  removeEventListener('gev:timeline-layout', placeEntry);
  removeEventListener('resize', placeCredit);
  removeEventListener('keydown', onKey, true);
  removeEventListener('focusin', onFocusIn, true);
  unguardKeys?.();
});
let returnFocus = null;
watch(mode, (m, previous) => {
  if (m === 'closed') {
    requestAnimationFrame(placeEntry);
    nextTick(() => {
      if (mode.value !== 'closed') return;
      const entry = rootEl.value?.querySelector('#hStories');
      const target = returnFocus?.isConnected && returnFocus !== document.body
        ? returnFocus
        : entry;
      target?.focus({ preventScroll: true });
      returnFocus = null;
    });
  } else {
    if (previous === 'closed') returnFocus = document.activeElement;
    popOpen.value = false;
  }
});
// Each screen (and each story, keyed) mounts its own map slot.
watch([mode, storyId], () => nextTick(watchCredit));
</script>

<template>
  <div id="gev-stories" ref="rootEl">
    <svg width="0" height="0" style="position: absolute" aria-hidden="true" v-html="GEV_LOGO_SYMBOL"></svg>

    <!-- GEV: the Stories entry, its first-visit popup and the Opened-in-GEV toast -->
    <template v-if="mode === 'closed' && store.available">
      <UiButton
        id="hStories"
        class="tbtn gs-entry"
        :class="{ 'gs-entry-compact': entry.compact }"
        :aria-label="entry.compact ? t('Stories') : undefined"
        :style="{ top: `${entry.top}px`, insetInlineEnd: `${entry.right}px` }"
        @click="openExplore"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="3" /><path d="M10 9.5v5l4.5-2.5z" fill="currentColor" /></svg>
        <span>{{ t('Stories') }}</span>
      </UiButton>
      <div
        v-if="popShown"
        id="hPop"
        class="h-pop gs-pop"
        :class="{ 'gs-pop-blocked': pop.blocked }"
        role="region"
        aria-labelledby="hPopT"
        :style="{ top: `${pop.top}px`, insetInlineEnd: `${pop.right}px` }"
        @keydown.esc.stop.prevent="dismissPop"
      >
        <span class="k">{{ t('NEW') }}</span>
        <h2 id="hPopT">{{ t('GEV Stories') }}</h2>
        <p>{{ t('Curated, interactive views of what is happening on Earth. Play one, take over the map whenever you like, then pick the story back up.') }}</p>
        <div class="row">
          <UiButton variant="primary" class="tbtn" @click="openExplore">{{ t('Browse stories') }}</UiButton>
          <UiButton class="tbtn" @click="dismissPop">{{ t('Not now') }}</UiButton>
        </div>
      </div>
      <div v-if="openedToast" id="hToast" class="h-toast glass gs-opened-toast" role="status">
        <b>{{ t('Opened in GEV') }}</b>
        <span>{{ openedToast.title }} · {{ openedWhen }}</span>
        <UiButton class="tbtn" @click="backToStory">{{ t('Back to story') }}</UiButton>
      </div>
    </template>

    <div v-if="mode !== 'closed'" ref="appEl" class="app">
      <ExploreScreen v-if="mode === 'explore'" @play="playFromExplore" />
      <StoryScreen v-if="mode === 'story' && story" :key="story.id" :story="story" @back="backFromStory" />
      <div v-if="toast" id="uxToast" class="ux-toast" role="status" aria-live="polite">{{ toast }}</div>
    </div>
  </div>
</template>
