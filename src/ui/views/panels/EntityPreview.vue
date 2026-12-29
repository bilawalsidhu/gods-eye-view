<script setup>
import { STREET_LEVEL_LAYER } from '../../streetLevelEvents.js';
import { computed, inject, nextTick, onBeforeUnmount, onBeforeUpdate, onMounted, onUpdated, reactive, ref, unref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import { sayWords, useEntityCardStore } from '../../stores/entityCard.js';
import { useDisplayStore } from '../../stores/display.js';
import { useCockpitStore } from '../../stores/cockpit.js';
import { useDockedStore } from '../../stores/docked.js';
import AircraftModelHero from './AircraftModelHero.vue';
import CctvPreview from './CctvPreview.vue';
import { onTileMap } from '../../mapTiles.js';
import StreetViewHero from './StreetViewHero.vue';
import CloseUpMap from './CloseUpMap.vue';
import FlightCockpitView from './FlightCockpitView.vue';
import FeedDot from './FeedDot.vue';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import RouteGlobe from './RouteGlobe.vue';
import SatelliteGroundView from './SatelliteGroundView.vue';
import { PLACE_LAYER } from '../../placeCard.js';
import { streetPhotoCredit } from '../../streetPhotoCredit.js';
import { greatCircleKm } from '../../../geoDistance.js';
import { fleetModelSet, fleetModelSetLoading } from '../../../data/fleetModels.js';
import {
  HERO_AUTOPLAY_MS,
  HERO_READY_WAIT_MS,
  heroKindOf,
  heroModelReady,
  heroViews,
  nextHeroView,
  shownHeroView,
} from '../../entityHeroViews.js';

const props = defineProps({
  card: { type: Object, default: null },
  title: { type: String, default: '' },
  positionWithheld: Boolean,
  /** A satellite's swath width, drawn on its ground view. */
  swathKm: { type: Number, default: null },
});
const card = computed(() => props.card);
const cards = useEntityCardStore();
// A satellite's ground track for its ground view, keyed by its NORAD id
// and the instant it is for (the satellites layer's `groundTrack`).
const satelliteNoradId = computed(() => (heroKind.value === 'satellite' ? String(card.value?.identity?.id ?? '') || null : null));
function satelliteGroundTrack() {
  const id = satelliteNoradId.value;
  if (!id) return null;
  try {
    return cards.layerModule?.('satellites')?.groundTrack?.(id) ?? null;
  } catch {
    return null;
  }
}

const callouts = computed(() =>
  (card.value?.insights || []).map((item) => ({ label: t(item.label), value: sayWords(item.words, item.value) })),
);

// Play cycles through the available views (entityHeroViews.js). Picking a
// view or pressing Pause stops playback. Items without a precise position,
// including obscured wildlife sightings, use a placeholder if they lack
// imagery.
const mapsAllowed = inject('contextMapsAllowed', ref(true));
const routeFailed = ref(false);
const routeKnown = computed(() => mapsAllowed.value && !props.positionWithheld && Boolean(card.value?.route?.fromAt && card.value?.route?.toAt) && !routeFailed.value);
const modelFailed = ref(false);
const cockpitFailed = ref(false);
const hasPosition = computed(() => !props.positionWithheld && !card.value?.obscured && Number.isFinite(card.value?.lat) && Number.isFinite(card.value?.lon));
const mapPosition = computed(() => mapsAllowed.value && hasPosition.value && onTileMap(card.value.lat));

const docked = useDockedStore();
const cockpitKnown = computed(
  () => mapsAllowed.value && card.value?.kind === 'aircraft' && hasPosition.value && !cockpitFailed.value,
);
// A model shows for any item drawn with a fleet model (card.modelSubject)
// whose bytes the set holds, or while the set is still loading, and for one
// that brings a model of its own; it is read again as the card refreshes.
const ownModel = computed(() => cards.contactModel(card.value?.layerId, card.value?.modelSubject?.model));
const modelKnown = computed(
  () =>
    !modelFailed.value &&
    heroModelReady(card.value?.modelSubject, { set: fleetModelSet(), loading: fleetModelSetLoading(), own: ownModel.value }),
);
// The view picked, or reached by the turns; null shows the first.
const chosen = ref(null);
// The photo the item's layer looked up (Planespotters for an airliner,
// Wikimedia Commons for a vessel), with its credit.
const failedPhoto = ref('');
const photo = computed(() => {
  const found = card.value?.photo;
  if (!found?.src || found.src === failedPhoto.value) return null;
  const { photographer, licence } = found;
  const credit = licence
    ? photographer
      ? t('Photo: {photographer} · {licence}', { photographer, licence })
      : t('Photo · {licence}', { licence })
    : photographer
      ? t('Photo © {photographer}', { photographer })
      : '';
  return { ...found, credit };
});
const photoAvailable = computed(() => Boolean(photo.value));
// Without a photo, the photo view says why: its lookup is running
// ('pending'), or it answered without one ('missing'). A photo whose image
// failed to load has no view.
const photoNotice = computed(() => {
  if (photoAvailable.value) return null;
  const status = card.value?.photoStatus;
  return status === 'pending' || status === 'missing' ? status : null;
});
const photoView = computed(() => photoAvailable.value || Boolean(photoNotice.value));
const onPhotoError = (event) => (failedPhoto.value = event.currentTarget.getAttribute('src'));
/** Set by a switch asked for within one item: the next change of view holds the last one. */
let holdNext = false;
// A lookup without a photo adds its photo view only to a 'flight' or
// 'model' top image; it never changes the kind or the view it opens on.
const views = computed(() =>
  heroKind.value === 'flight' || heroKind.value === 'model'
    ? heroViews({
        photo: photoView.value,
        route: heroKind.value === 'flight' && routeKnown.value,
        model: modelKnown.value,
        cockpit: heroKind.value === 'flight' && cockpitKnown.value,
        position: mapPosition.value,
      })
    : [],
);
const activeFlightPreview = computed(() => shownHeroView(views.value, chosen.value, { photoFound: photoAvailable.value }));
// The views shown so far for this item; only these are mounted.
const made = reactive(new Set());

// A place: a street-level photo on top where Street Level has a photo a
// short walk away, one the layer remembers from this session (nothing is
// looked up for it); otherwise the close-up map. Never an icon.
const PLACE_PHOTO_KM = 0.15;
const failedPlaceStills = reactive(new Set());
function rejectPlaceStill(event) {
  failedPlaceStills.add(event.currentTarget.getAttribute('src'));
}
watch(() => card.value?.key, () => failedPlaceStills.clear(), { flush: 'sync' });
const placePhoto = computed(() => {
  const current = card.value;
  if (current?.layerId !== PLACE_LAYER || !hasPosition.value) return null;
  void cards.tick;
  if (cards.layerOff(STREET_LEVEL_LAYER)) return null;
  let photos = [];
  try {
    photos = cards.layerModule(STREET_LEVEL_LAYER)?.getAnalystRecords?.() || [];
  } catch {
    photos = [];
  }
  let best = null;
  for (const photo of photos) {
    if (!photo?.still || failedPlaceStills.has(photo.still) || !Number.isFinite(photo.lat) || !Number.isFinite(photo.lon)) continue;
    const km = greatCircleKm(current, photo);
    if (km <= PLACE_PHOTO_KM && (!best || km < best.km)) best = { ...photo, km };
  }
  return best;
});
const placePhotoCredit = computed(() => (placePhoto.value ? streetPhotoCredit(cards.layerModule(STREET_LEVEL_LAYER), placePhoto.value.id) : ''));
function openPlacePhoto() {
  const photo = placePhoto.value;
  if (photo) cards.open({ layerId: STREET_LEVEL_LAYER, id: photo.id, lat: photo.lat, lon: photo.lon }, { fromCard: true });
}

const heroKind = computed(() =>
  heroKindOf({
    kind: card.value?.kind,
    layerId: card.value?.layerId,
    placeStreet: Boolean(placePhoto.value),
    photo: photoAvailable.value,
    photoNotice: Boolean(photoNotice.value),
    route: routeKnown.value,
    model: modelKnown.value,
    position: mapsAllowed.value && hasPosition.value,
    mapped: mapPosition.value,
  }),
);

// Switching views goes straight to the next one: the view that was showing
// stays behind the next one during the crossfade.
const behind = ref(null);
const waiting = ref(false);
let revealTimer = 0;
let behindTimer = 0;
// The 3D and Route views are see-through round their model or globe: the
// view they replace goes as they show, or it shows through them.
const SEE_THROUGH = new Set(['model', 'route']);
function reveal() {
  clearTimeout(revealTimer);
  waiting.value = false;
  clearTimeout(behindTimer);
  if (SEE_THROUGH.has(activeFlightPreview.value)) behind.value = null;
  else behindTimer = setTimeout(() => (behind.value = null), 260);
}
// Only a switch asked for within one item (a pick of a view, or the views'
// own turns) holds the last view; a new pick starts clean.
watch(activeFlightPreview, (now, was) => {
  clearTimeout(revealTimer);
  clearTimeout(behindTimer);
  const asked = holdNext;
  holdNext = false;
  if (!now || !was || now === was || !asked) {
    behind.value = null;
    waiting.value = false;
    return;
  }
  behind.value = was;
  waiting.value = true;
  if (isDrawn(now)) reveal();
  else revealTimer = setTimeout(reveal, now === 'cockpit' ? 2500 : 350);
});
const layerClass = (name) => ({
  'is-shown': activeFlightPreview.value === name || behind.value === name,
  'is-behind': behind.value === name && activeFlightPreview.value !== name,
  'is-waiting': activeFlightPreview.value === name && waiting.value,
});
// Only the view on show takes the keyboard: the one fading out under it, the
// one still drawing over it and those kept mounted out of sight are inert,
// so their links (a photo's, a map's credits) are not reached by Tab.
const layerInert = (name) => (activeFlightPreview.value !== name || waiting.value ? true : undefined);

// Keyboard focus inside the view on show (its photo link, its map credits, the
// 3D model option) holds the turns. If a preview update removes a focused
// control or makes it inert, recovery goes to the selected switch or tile.
const focusHeld = ref(false);
const inView = (node) => Boolean(node?.closest?.('.entity-hero__layer, .entity-hero__ufo'));
const onFocusIn = (event) => (focusHeld.value = inView(event.target));
const onFocusOut = (event) => (focusHeld.value = inView(event.relatedTarget));
let heldFocus = null;
onBeforeUpdate(() => {
  const hero = heroElement.value;
  const active = hero?.ownerDocument.activeElement;
  heldFocus = hero?.contains(active) ? active : null;
});
onUpdated(() => {
  const previous = heldFocus;
  heldFocus = null;
  const hero = heroElement.value;
  if (!previous || !hero) return;
  const doc = hero.ownerDocument;
  const active = doc.activeElement;
  if (active && active !== doc.body && !(active === previous && active.closest('[inert]'))) return;

  focusHeld.value = false;
  const selected = hero.querySelector('.entity-card__preview-switch [aria-pressed="true"]');
  selected?.focus();
  if (!selected || doc.activeElement !== selected) hero.focus();
});
function onDrawn(view, ready = true) {
  if (!ready) {
    drawn.delete(view);
    return;
  }
  drawn.add(view);
  if (activeFlightPreview.value === view && waiting.value) reveal();
}

// The TR-3B Easter egg is available with the 3D preview options,
// for a followed aircraft only (it swaps the followed craft, cockpit.js).
const cockpitStore = useCockpitStore();
const { presence: cockpit } = storeToRefs(cockpitStore);
const tr3b = computed(() =>
  heroKind.value === 'flight' && activeFlightPreview.value === 'model' && cards.isFollowing() ? cockpit.value?.tr3b ?? null : null,
);
const toggleTr3b = () => cockpitStore.act('toggleTr3b');

// A docked camera or photo shows in the dock only: its card has a slim
// Docked bar instead of the same feed again, and Show here undocks it.
const dockedHere = computed(() => ['camera', 'street'].includes(heroKind.value) && docked.isDocked(card.value?.key));
// The docked bar shows the dock's own state and wording (stores/docked.js):
// never live over a stalled or failed stream. Until the dock has shown its
// feed, it is loading.
const dockFeed = computed(() => docked.feedOf(card.value?.key) || { dot: 'loading', text: '' });
// Each turn starts with the current image or renderer frame. A view that
// never draws hands over after HERO_READY_WAIT_MS.
const drawn = reactive(new Set());
// The photo view's text needs no drawing.
const isDrawn = (view) => drawn.has(view) || (view === 'photo' && Boolean(photoNotice.value));
const onPhotoLoad = () => onDrawn('photo');
watch(
  () => photo.value?.src,
  () => drawn.delete('photo'),
);
function onMapState(state) {
  if (state === 'ready') onDrawn('map');
}

function onMapEntered(state) {
  onDrawn('map', state === 'ready');
}
// Flight view picks start motion. Automatic switching is a separate opt-in.
const playing = ref(false);
const cycling = ref(false);
const autoSwitching = computed(() => heroKind.value === 'flight' ? cycling.value : playing.value);
function stopPreview() {
  playing.value = false;
  cycling.value = false;
}
const display = useDisplayStore();
watch(() => display.phoneShell?.enabled, (phone) => {
  if (!phone) return;
  stopPreview();
  chosen.value = null;
});
const motionQuery = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
const reducedMotion = ref(Boolean(motionQuery?.matches));
const onMotionChange = (event) => {
  reducedMotion.value = Boolean(event.matches);
  if (event.matches) stopPreview();
};
const turns = computed(() => views.value.length > 1);
const currentDrawn = computed(() => isDrawn(activeFlightPreview.value));
function choosePreview(which) {
  holdNext = activeFlightPreview.value !== which;
  chosen.value = which;
  playing.value = heroKind.value === 'flight' && !reducedMotion.value;
}
function togglePreviewSwitching() {
  if (reducedMotion.value) return;
  if (heroKind.value !== 'flight') {
    togglePlaying();
    return;
  }
  cycling.value = !cycling.value;
  if (cycling.value) playing.value = true;
}
function togglePlaying() {
  if (!reducedMotion.value) playing.value = !playing.value;
}

// No turns while the tile is off screen or the page is hidden.
const heroElement = ref(null);
const contextViewShown = inject('contextViewShown', true);
const onScreen = ref(true);
const pageShown = ref(globalThis.document?.visibilityState !== 'hidden');
const previewVisible = computed(() => unref(contextViewShown) && onScreen.value && pageShown.value);
// Satellite ground tracks refresh only while their preview is visible.
const onVisibility = () => (pageShown.value = globalThis.document?.visibilityState !== 'hidden');
let observer = null;
watch(heroElement, (element) => {
  observer?.disconnect();
  observer = null;
  onScreen.value = true;
  if (!element || typeof globalThis.IntersectionObserver !== 'function') return;
  observer = new globalThis.IntersectionObserver((entries) => {
    const last = entries[entries.length - 1];
    if (last) onScreen.value = last.isIntersecting;
  });
  observer.observe(element);
});
onMounted(() => {
  globalThis.document?.addEventListener('visibilitychange', onVisibility);
  motionQuery?.addEventListener?.('change', onMotionChange);
});
// Show here takes the Docked bar (and its button) away: focus goes to the
// view that replaces it, so it does not fall back to the page.
async function showHere() {
  docked.close();
  await nextTick();
  const hero = heroElement.value;
  const control = hero?.querySelector('button:not([disabled]), a[href]');
  (control || hero)?.focus?.();
}

watch(activeFlightPreview, (view) => view && made.add(view), { immediate: true });
watch(
  () => card.value?.key,
  () => {
    holdNext = false;
    behind.value = null;
    waiting.value = false;
    chosen.value = null;
    stopPreview();
    routeFailed.value = false;
    modelFailed.value = false;
    cockpitFailed.value = false;
    focusHeld.value = false;
    made.clear();
    drawn.clear();
    if (activeFlightPreview.value) made.add(activeFlightPreview.value);
  },
);

// One timer: the view showing hands over HERO_AUTOPLAY_MS after it has
// drawn. It is set again whenever the view, its drawing, the turns or the
// tile's visibility change, and for a new item.
let turnTimer = 0;
function nextTurn() {
  turnTimer = 0;
  const next = nextHeroView(views.value, activeFlightPreview.value);
  if (!next || next === activeFlightPreview.value) return;
  holdNext = true;
  chosen.value = next;
}
watch(
  [autoSwitching, turns, activeFlightPreview, currentDrawn, previewVisible, focusHeld, () => card.value?.key],
  () => {
    clearTimeout(turnTimer);
    turnTimer = 0;
    if (!autoSwitching.value || !turns.value || !previewVisible.value || focusHeld.value) return;
    turnTimer = setTimeout(nextTurn, currentDrawn.value ? HERO_AUTOPLAY_MS : HERO_READY_WAIT_MS);
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  clearTimeout(turnTimer);
  clearTimeout(revealTimer);
  clearTimeout(behindTimer);
  observer?.disconnect();
  globalThis.document?.removeEventListener('visibilitychange', onVisibility);
  motionQuery?.removeEventListener?.('change', onMotionChange);
});
</script>

<template>
  <div v-if="dockedHere" class="entity-hero entity-hero--docked" data-hero="docked">
    <FeedDot :state="dockFeed.dot" :label="dockFeed.text" />
    <span>{{ dockFeed.dot === 'live' ? t('Docked · bottom right') : dockFeed.text || t('Docked · bottom right') }}</span>
    <UiButton class="entity-hero__docked-show" :title="t('Show it here instead of docked')" @click="showHere">
      <UiIcon name="open_in_full" :size="null" />{{ t('Show here') }}
    </UiButton>
  </div>
  <div v-else-if="heroKind !== 'none' || $slots.placeholder" ref="heroElement" class="entity-hero" :data-hero="heroKind" tabindex="-1" @focusin="onFocusIn" @focusout="onFocusOut">
    <template v-if="heroKind === 'flight' || heroKind === 'model'">
      <a
        v-if="photoAvailable && made.has('photo')"
        :key="photo.src"
        class="entity-hero__layer entity-hero__photo"
        :class="layerClass('photo')"
        :inert="layerInert('photo')"
        :href="photo.link || undefined"
        target="_blank"
        rel="noopener"
      >
        <img :src="photo.src" :alt="t('Photo of {name}', { name: title })" v-on="{ error: onPhotoError, load: onPhotoLoad }" />
        <small v-if="photo.credit">{{ photo.credit }}</small>
      </a>
      <p v-else-if="photoNotice && made.has('photo')" class="entity-hero__layer entity-hero__photo-state" :class="layerClass('photo')" :inert="layerInert('photo')">
        {{ photoNotice === 'pending' ? t('Looking for a photo…') : t('No photo available') }}
      </p>
      <RouteGlobe v-if="views.includes('route') && made.has('route')" :key="`route-${card.key}`" class="entity-hero__layer" :class="layerClass('route')" :inert="layerInert('route')" :shown="activeFlightPreview === 'route' && previewVisible" :active="activeFlightPreview === 'route' && playing && previewVisible" :from="card.route.fromAt" :to="card.route.toAt" :at="{ lat: card.lat, lon: card.lon }" @ready="onDrawn('route')" @failed="routeFailed = true" />
      <AircraftModelHero v-if="modelKnown && made.has('model')" :key="card.key" class="entity-hero__layer" :class="layerClass('model')" :inert="layerInert('model')" :active="activeFlightPreview === 'model' && playing && previewVisible" :subject="card.modelSubject" :layer-id="card.layerId" :heading="card.heading || 0" :callouts="callouts" @pending="drawn.delete('model')" @ready="onDrawn('model')" @failed="modelFailed = true" />
      <FlightCockpitView v-if="views.includes('cockpit') && made.has('cockpit')" :key="`cockpit-${card.key}`" class="entity-hero__layer" :class="layerClass('cockpit')" :inert="layerInert('cockpit')" :shown="activeFlightPreview === 'cockpit' && previewVisible" :active="activeFlightPreview === 'cockpit' && playing && previewVisible" :lat="card.lat" :lon="card.lon" :altitude-m="card.altitudeM" :on-ground="card.onGround === true" :render-altitude-m="card.renderAltitudeM" :heading="card.heading" :speed-mps="card.speedMps" @failed="cockpitFailed = true" @ready="onDrawn('cockpit')" />
      <CloseUpMap v-if="views.includes('map') && made.has('map')" :key="`map-${card.key}`" class="entity-hero__layer" :class="layerClass('map')" :inert="layerInert('map')" :active="activeFlightPreview === 'map' && previewVisible" :lat="card.lat" :lon="card.lon" :card="card" @state="onMapState" @entered="onMapEntered" />
      <div v-if="turns || views.includes('model')" class="entity-card__preview-switch" role="group" :aria-label="t('Preview')">
        <UiButton v-if="views.includes('photo')" :pressed="activeFlightPreview === 'photo'" pressed-class="active" :label="t('Photos')" @click="choosePreview('photo')"><UiIcon name="photo_camera" :size="null" /></UiButton>
        <UiButton v-if="views.includes('route')" :pressed="activeFlightPreview === 'route'" pressed-class="active" :label="t('Route')" @click="choosePreview('route')"><UiIcon name="timeline" :size="null" /></UiButton>
        <UiButton v-if="views.includes('model')" :pressed="activeFlightPreview === 'model'" pressed-class="active" :title="t('3D model')" @click="choosePreview('model')">{{ t('3D') }}</UiButton>
        <UiButton v-if="views.includes('cockpit')" :pressed="activeFlightPreview === 'cockpit'" pressed-class="active" :label="t('Cockpit view')" @click="choosePreview('cockpit')"><UiIcon name="visibility" :size="null" /></UiButton>
        <UiButton v-if="views.includes('map')" :pressed="activeFlightPreview === 'map'" pressed-class="active" :label="t('Map')" @click="choosePreview('map')"><UiIcon name="map" :size="null" /></UiButton>
        <UiButton v-if="tr3b" class="entity-hero__ufo" :pressed="!!tr3b.converted" pressed-class="is-on" :label="t('Reclassify the followed aircraft as TR-3B')" :title="tr3b.converted ? t('Restore real aircraft') : t('Reclassify as TR-3B')" @click="toggleTr3b"><UiIcon name="change_history" :size="16" /></UiButton>
      </div>
      <!-- Play/Pause sits on its own in the opposite corner, apart from the views. -->
      <div v-if="turns || heroKind === 'model'" class="entity-card__preview-switch entity-hero__play">
        <UiButton class="entity-card__preview-play" :disabled="reducedMotion" :label="autoSwitching ? t('Pause preview') : t('Play preview')" @click="togglePreviewSwitching"><UiIcon :name="autoSwitching ? 'pause' : 'play_arrow'" :size="null" /></UiButton>
      </div>
    </template>
    <a v-else-if="heroKind === 'photo' && photoAvailable" :key="photo.src" class="entity-hero__layer entity-hero__photo is-shown" :href="photo.link || undefined" target="_blank" rel="noopener">
      <img :src="photo.src" :alt="t('Photo of {name}', { name: title })" v-on="{ error: onPhotoError }" />
      <small v-if="photo.credit">{{ photo.credit }}</small>
    </a>
    <p v-else-if="heroKind === 'photo'" class="entity-hero__layer entity-hero__photo-state is-shown">
      {{ photoNotice === 'pending' ? t('Looking for a photo…') : t('No photo available') }}
    </p>
    <SatelliteGroundView v-else-if="heroKind === 'satellite'" :key="`ground-${card.key}`" class="entity-hero__layer is-shown" :active="previewVisible" :lat="card.lat" :lon="card.lon" :swath-km="swathKm" :norad-id="satelliteNoradId" :ground-track="satelliteGroundTrack" />
    <CctvPreview v-else-if="heroKind === 'camera'" :camera-id="card.identity?.id || ''" :shown="contextViewShown && onScreen" :page-shown="pageShown" />
    <StreetViewHero v-else-if="heroKind === 'street'" :card="card" />
    <UiButton v-else-if="heroKind === 'place-street'" :key="`place-street-${placePhoto.id}`" class="entity-hero__layer entity-hero__photo entity-hero__place-street is-shown" :title="t('Street-level photo')" :label="t('Open street-level photo')" :aria-describedby="placePhotoCredit ? 'place-street-credit' : undefined" @click="openPlacePhoto">
      <img crossorigin="anonymous" :src="placePhoto.still" alt="" referrerpolicy="no-referrer" v-on="{ error: rejectPlaceStill }" />
      <small v-if="placePhotoCredit" id="place-street-credit">{{ placePhotoCredit }}</small>
    </UiButton>
    <CloseUpMap v-else-if="heroKind === 'map'" :key="`map-${card.key}`" class="entity-hero__layer is-shown" :active="previewVisible" :lat="card.lat" :lon="card.lon" :card="card" />
    <slot v-else name="placeholder" />
  </div>
  <slot />
</template>
