<script setup>
import { storeToRefs } from 'pinia';
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { missionCardFacts } from '../../entityCardFacts.js';
import { t } from '../../../i18n/index.js';
import { matchesContextSearch } from '../../contextSearch.js';
import UiSlider from '../../kit/UiSlider.js';
import { missionSitePin } from '../../placeCard.js';
import { readCardView, applyCardView, scrollerOf } from '../../cardView.js';
import { useEntityCardStore } from '../../stores/entityCard.js';
import { usePinnedStore } from '../../stores/pinned.js';
import { useSpaceMissionsStore } from '../../stores/spaceMissions.js';
import UiButton from '../../kit/UiButton.vue';
import UiCloseButton from '../../kit/UiCloseButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import CloseUpMap from './CloseUpMap.vue';
import SpotConditions from './SpotConditions.vue';

// Inspect replaces the mission roster with these details. The header close
// button in NearbyMissions.vue returns to the roster. The launches layer
// handles replay and site focus. Pin saves the launch site, and the Data
// Layers row handles stepping between missions.
// Standalone, it fills Inspect as a selected item does, with its own close.
const props = defineProps({
  standalone: Boolean,
  /** The card the mission was opened over, for Back. */
  backName: { type: String, default: '' },
});
const emit = defineEmits(['back']);
const { mission: m, layer } = storeToRefs(useSpaceMissionsStore());
const pinned = usePinnedStore();
const root = ref(null);
const cards = useEntityCardStore();
const saveView = () => readCardView(root.value);
cards.setViewSaver(saveView);
onBeforeUnmount(() => cards.dropViewSaver(saveView));
const mapsAllowed = inject('contextMapsAllowed', ref(true));
const contextViewShown = inject('contextViewShown', true);

const hasSite = computed(() => Number.isFinite(m.value?.lat) && Number.isFinite(m.value?.lon));
const replaying = computed(() => Boolean(m.value?.replay.active));
const hero = computed(() => (replaying.value ? 'replay' : mapsAllowed.value && hasSite.value ? 'map' : 'none'));
// The map's caption names the launch site, as a place card names its place.
const mapCard = computed(() => (m.value?.site ? { layerId: 'place', kind: 'launch site', title: m.value.site } : null));

const factAttributes = {
  launchTime: 'data-mission-time', site: 'data-mission-site',
  distance: 'data-mission-distance', speed: 'data-mission-speed',
  ascent: 'data-mission-ascent-source',
};
const facts = computed(() => missionCardFacts(m.value).filter(
  ({ label, value }) => value && matchesContextSearch(label, value),
));

const sitePin = computed(() => missionSitePin(m.value));
const isPinned = computed(() => Boolean(sitePin.value && pinned.isPinned(sitePin.value.key)));
function togglePin() {
  if (sitePin.value) pinned.toggle(sitePin.value);
}

// Each newly presented selection returns Context, which holds the Missions
// list, to the top.
watch(
  () => m.value?.scrollRequest,
  async (request) => {
    if (request === undefined) return;
    await nextTick();
    const view = cards.restoreView;
    if (view?.key === `rocket-launches:${m.value?.id}`) {
      cards.restoreView = null;
      await applyCardView(() => root.value, view);
      return;
    }
    const scroller = scrollerOf(root.value);
    if (scroller) scroller.scrollTop = 0;
  },
  { immediate: true },
);
</script>

<template>
  <aside id="space-mission-panel" ref="root" class="entity-card context-space-mission-detail" :aria-label="t('Selected Space Mission')" :hidden="!m">
    <div v-if="m && hero !== 'none'" class="entity-hero" :data-hero="hero">
      <div v-if="hero === 'replay'" class="entity-hero__layer is-shown mission-card__replay" data-mission-replay-hero>
        <UiIcon name="rocket_launch" :size="null" />
        <strong>{{ m.replay.transportLabel || t('Ascent replay') }}</strong>
        <span v-if="m.distance || m.speed" class="mission-card__telemetry">{{ [m.distance, m.speed].filter(Boolean).join(' · ') }}</span>
      </div>
      <CloseUpMap v-else :key="`map-${m.id}`" class="entity-hero__layer is-shown" :active="contextViewShown" :lat="m.lat" :lon="m.lon" :card="mapCard" />
    </div>

    <header class="entity-card__head">
      <div class="entity-card__name">
        <UiButton v-if="props.backName" class="entity-card__back" data-missions-back :label="t('Back to {name}', { name: props.backName })" :title="t('Back to {name}', { name: props.backName })" @click="emit('back')">
          <UiIcon name="chevron_left" :size="null" /><span class="entity-card__back-name">{{ props.backName }}</span>
        </UiButton>
        <span class="entity-card__kind">{{ t('Space Missions') }}<template v-if="m?.provider"> · <span data-mission-provider>{{ m.provider }}</span></template></span>
        <h3 class="entity-card__title" data-mission-title>{{ m?.title }}</h3>
        <span v-if="m?.status" class="mission-card__status" data-mission-status>{{ m.status }}</span>
      </div>
      <UiCloseButton v-if="props.standalone" class="entity-card__close" glyph="icon" data-missions-close :label="t('Close card')" :title="t('Close card')" @click="layer?.deselectMission()" />
    </header>

    <div v-if="m" class="entity-card__actions mission-card__actions">
      <div class="entity-card__action-row entity-card__action-row--joined">
        <UiButton v-if="m?.replay.available && !replaying" class="entity-card__action" data-mission-replay :title="t('Replay the estimated ascent with a following camera')" @click="layer?.startSelectedReplay()">
          <UiIcon name="replay" :size="null" />{{ t('Replay') }}
        </UiButton>
        <div v-if="replaying" class="mission-replay-transport" :class="{ 'is-paused': m.replay.paused }" data-mission-replay-transport role="group" :aria-label="m.replay.transportLabel || t('Ascent replay')">
          <UiButton class="entity-card__action" data-mission-replay-toggle :label="m.replay.toggleLabel" @click="layer?.toggleReplayPause()">{{ m.replay.toggleText }}</UiButton>
          <UiCloseButton class="entity-card__action" data-mission-replay-cancel glyph="icon" bare :title="t('Cancel replay')" :label="t('Cancel replay')" @click="layer?.cancelReplay()" />
        </div>
        <UiButton class="entity-card__action" data-mission-focus @click="layer?.focusSelectedLaunchSite()">
          <UiIcon name="my_location" :size="null" />{{ t('Fly to') }}
        </UiButton>
        <UiButton v-if="sitePin" class="entity-card__action entity-card__action--pin" data-mission-pin :pressed="isPinned" pressed-class="entity-card__action--on" :title="isPinned ? t('Unpin from the Pinned tab') : t('Pin to the Pinned tab')" @click="togglePin">
          <UiIcon name="keep" :size="null" />{{ isPinned ? t('Pinned') : t('Pin') }}
        </UiButton>
      </div>
    </div>

    <div class="mission-replay-speed-control" :hidden="!replaying">
      <div class="mission-replay-speed-header"><label for="space-mission-replay-speed">{{ t('REPLAY SPEED') }}</label><output class="gev-slider-value" for="space-mission-replay-speed" data-mission-replay-speed-output>{{ m ? m.replay.speedText : '1×' }}</output></div>
      <UiSlider id="space-mission-replay-speed" hold min="0.25" max="4" step="0.25" data-mission-replay-speed :aria-label="t('Replay speed multiplier')" :model-value="m ? m.replay.speed : 1" :style="m && { '--replay-speed-progress': m.replay.speedProgress }" @update:model-value="layer?.setReplaySpeed($event)" />
      <div class="mission-replay-speed-scale" aria-hidden="true"><span>0.25×</span><span>1×</span><span>4×</span></div>
    </div>

    <!-- Search matches each fact by its label and value. -->
    <dl v-if="m" :key="`rows:${m.id}`" class="mission-card__rows" data-mission-more>
      <div v-for="fact in facts" :key="fact.field" class="mission-card__row">
        <dt>{{ fact.label }}</dt><dd v-bind="factAttributes[fact.field] ? { [factAttributes[fact.field]]: '' } : {}" :title="fact.title">{{ fact.value }}</dd>
      </div>
      <template v-for="(stage, index) in m.stages" :key="`stage-${index}`">
        <div v-if="matchesContextSearch(t('STAGE'), stage.name, stage.status, stage.detail, stage.destination, stage.position)" class="mission-card__row" data-mission-stage><dt>{{ t('STAGE') }}</dt><dd>{{ [stage.name, stage.status].filter(Boolean).join(' · ') }}<small v-if="stage.detail || stage.destination || stage.position">{{ [stage.detail, stage.destination, stage.position].filter(Boolean).join(' · ') }}</small></dd></div>
      </template>
      <template v-for="(payload, index) in m.payloads" :key="`payload-${index}`">
        <div v-if="matchesContextSearch(t('PAYLOAD'), payload.name, payload.type, payload.detail, payload.destination)" class="mission-card__row" data-mission-payload><dt>{{ t('PAYLOAD') }}</dt><dd>{{ [payload.name, payload.type].filter(Boolean).join(' · ') }}<small v-if="payload.detail || payload.destination">{{ [payload.detail, payload.destination].filter(Boolean).join(' · ') }}</small></dd></div>
      </template>
      <div v-if="!m.payloads.length && matchesContextSearch(t('PAYLOAD'), t('PAYLOAD DATA UNAVAILABLE'))" class="mission-card__row"><dt>{{ t('PAYLOAD') }}</dt><dd class="mission-card__none">{{ t('PAYLOAD DATA UNAVAILABLE') }}</dd></div>
      <div v-if="m.payloadsMore && matchesContextSearch(m.payloadsMore)" class="mission-card__row"><dt></dt><dd>{{ m.payloadsMore }}</dd></div>
    </dl>
    <!-- The other missions and layers' items round the launch site, as under a picked flight. -->
    <SpotConditions v-if="props.standalone && hasSite" :key="`spot:${m.id}`" :lat="m.lat" :lon="m.lon" :exclude-key="`rocket-launches:${m.id}`" own-layer="rocket-launches" :name="m.title" />
  </aside>
</template>
