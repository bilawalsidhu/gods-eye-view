<script setup>
import { computed, ref } from 'vue';
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import LayerFilters from './LayerFilters.vue';
import { useEntityCardStore } from '../../stores/entityCard.js';
import { useStreetLevelStore } from '../../stores/streetLevel.js';
import { useStreetLevelPhotoStore } from '../../stores/streetLevelPhoto.js';

// A street photo's card: step along its sequence, then the layer's imagery
// filters and coverage status folded under one line; an alert stays in sight.
const props = defineProps({
  /** The photo's provider ('mapillary', 'kartaview', …). */
  providerId: { type: String, default: '' },
  photoId: { type: String, default: '' },
});
const streetLevel = useStreetLevelStore();
const cards = useEntityCardStore();
const layer = () => cards.layerModule('street-level');
const { photo } = storeToRefs(useStreetLevelPhotoStore());

// The layer's own row controls (its filters and status), read again each
// time Street Level publishes.
const controls = computed(() => {
  void streetLevel.view;
  return layer()?.getRowControls?.() ?? null;
});
const segmented = computed(() => controls.value?.segmented ?? null);
const slider = computed(() => controls.value?.slider ?? null);

// KartaView and Panoramax step in the app's photo viewer; Mapillary's own
// viewer steps along its sequence and plays it.
const ownViewer = computed(() =>
  props.providerId === 'mapillary' && photo.value?.providerId !== 'mapillary'
);
const viewerHere = computed(() => {
  const shown = streetLevel.view?.viewer;
  return ownViewer.value && Boolean(props.photoId) && shown?.open && shown.photo?.id === props.photoId && Boolean(layer()?.canPlay?.());
});
const appViewerHere = computed(() => {
  const shown = streetLevel.view?.viewer;
  return !ownViewer.value && Boolean(props.photoId && photo.value) && shown?.open === true && shown.photo?.id === props.photoId;
});
const playing = computed(() => {
  void streetLevel.view;
  return viewerHere.value && Boolean(layer()?.isPlaying?.());
});
const step = (delta, event) => {
  if (!ownViewer.value) return appViewerHere.value ? photo.value.actions.step(delta, event) : undefined;
  if (viewerHere.value) return layer()?.stepPhoto?.(delta);
};
const togglePlay = () => {
  if (viewerHere.value) layer()?.togglePlayback?.();
};
const canStep = (delta) => {
  void streetLevel.view;
  return viewerHere.value && layer()?.canStep?.(delta) !== false;
};
const prevDisabled = computed(() => ownViewer.value ? !canStep(-1) : !appViewerHere.value || photo.value.prevDisabled);
const nextDisabled = computed(() => ownViewer.value ? !canStep(1) : !appViewerHere.value || photo.value.nextDisabled);

// The filters fold under one line that says what they are set to.
const filtersOpen = ref(false);
const filterSummary = computed(() =>
  [
    t('Filters'),
    segmented.value?.options.find((option) => option.active)?.label,
    slider.value?.valueText,
  ]
    .filter(Boolean)
    .join(' · '),
);
const hasFilters = computed(() => Boolean(segmented.value || slider.value || controls.value?.info));
</script>

<template>
  <section class="street-card-controls" :aria-label="t('Street Level')">
    <div class="street-card-controls__step entity-card__action-row entity-card__action-row--joined">
      <UiButton class="entity-card__action" data-street-step="previous" :disabled="prevDisabled" :title="photo?.prevLabel || undefined" @click="step(-1, $event)">
        <UiIcon name="chevron_left" :size="null" />{{ t('Previous') }}
      </UiButton>
      <UiButton v-if="ownViewer" variant="action" class="entity-card__action" data-street-play :disabled="!viewerHere" :pressed="playing" @click="togglePlay">
        <UiIcon :name="playing ? 'pause' : 'play_arrow'" :size="null" />{{ playing ? t('Pause') : t('Play') }}
      </UiButton>
      <UiButton class="entity-card__action" data-street-step="next" :disabled="nextDisabled" :title="photo?.nextLabel || undefined" @click="step(1, $event)">
        {{ t('Next') }}<UiIcon name="chevron_right" :size="null" />
      </UiButton>
    </div>
    <UiButton v-if="hasFilters" class="street-card-controls__fold context-fold-button" :aria-expanded="String(filtersOpen)" :aria-controls="filtersOpen ? 'street-level-filters' : undefined" @click="filtersOpen = !filtersOpen">
      <span>{{ filterSummary }}</span><UiIcon name="chevron_right" :size="null" />
    </UiButton>
    <LayerFilters v-if="filtersOpen" id="street-level-filters" layer-id="street-level" :revision="streetLevel.view" />
    <p v-if="controls?.alert" class="street-card-controls__alert" role="status">{{ controls.alert }}</p>
  </section>
</template>
