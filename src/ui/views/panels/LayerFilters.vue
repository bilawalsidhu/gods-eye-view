<script setup>
import { computed } from 'vue';
import { useSliderDraft } from '../../layerPanel/RowSlider.vue';
import UiSegmented from '../../kit/UiSegmented.vue';
import UiSlider from '../../kit/UiSlider.js';
import { useEntityCardStore } from '../../stores/entityCard.js';

// The layer's filters on its Context cards. Active Fires shows its filters only here.
const props = defineProps({
  layerId: { type: String, required: true },
  revision: { type: null, default: null },
});
const store = useEntityCardStore();

const controls = computed(() => {
  void store.layerRevision;
  void props.revision;
  return store.layerModule(props.layerId)?.getRowControls?.() ?? null;
});
const segmented = computed(() => controls.value?.segmented ?? null);
const slider = computed(() => controls.value?.slider ?? null);
const options = computed(() =>
  (segmented.value?.options ?? []).map((option) => ({ value: option.id, label: option.label, disabled: Boolean(option.disabled), attrs: { title: option.title || undefined } })),
);
const active = computed(() => segmented.value?.options.find((option) => option.active));
const choose = (id) => {
  const option = segmented.value?.options.find((item) => item.id === id);
  if (option?.params) store.setLayerParams(props.layerId, option.params);
};
// Each colour band in the descriptor forms one step on the ramp.
const steps = computed(() => {
  const edges = (slider.value?.bands ?? []).map(([from, to]) => [from * 100, to * 100]);
  if (!edges.length) return '';
  const points = ['0% 100%'];
  edges.forEach(([from, to], index) => {
    const top = 100 - Math.round(((index + 1) / edges.length) * 100 * 0.75 + 25);
    points.push(`${from}% 100%`, `${from}% ${top}%`, `${to}% ${top}%`, `${to}% 100%`);
  });
  return `polygon(${points.join(', ')})`;
});
const move = (value) => {
  if (slider.value) store.setLayerParams(props.layerId, slider.value.params(Number(value)));
};

const { draft, valueText, update, commit, focus, blur } = useSliderDraft(() => slider.value ?? {}, move);
const sliderBindings = computed(() => ({
  class: 'street-card-controls__since',
  min: slider.value.min,
  max: slider.value.max,
  step: slider.value.step,
  modelValue: draft.value ?? slider.value.value,
  hold: true,
  'aria-label': slider.value.ariaLabel || slider.value.label,
  'aria-valuetext': valueText.value || undefined,
  'onUpdate:modelValue': update,
  onChange: commit,
  onFocus: focus,
  onBlur: blur,
}));
const shown = computed(() => Boolean(segmented.value || slider.value || controls.value?.info));
</script>

<template>
  <section v-if="shown" class="layer-filters" :data-layer-filters="layerId">
      <div v-if="segmented" class="street-card-controls__row">
        <span class="street-card-controls__label">{{ segmented.label }}</span>
        <UiSegmented class="street-card-controls__pano" :model-value="active?.id" :options="options" :label="segmented.ariaLabel" keyboard="radio" @update:model-value="choose" />
      </div>
      <div v-if="slider" class="street-card-controls__row layer-filters__slider">
        <span class="street-card-controls__label">{{ slider.label }}</span>
        <span class="street-card-controls__value">{{ valueText }}</span>
        <!-- The track's ramp rises with intensity in steps, behind a clear slider. -->
        <div v-if="slider.track" class="layer-filters__ramp" :style="{ '--layer-filter-track': slider.track, '--layer-filter-steps': steps || undefined }">
          <UiSlider v-bind="sliderBindings" />
        </div>
        <UiSlider v-else v-bind="sliderBindings" />
        <div v-if="slider.ticks?.length" class="data-toggle-slider-ticks layer-filters__ticks">
          <span v-for="tick in slider.ticks" :key="tick.at" class="data-toggle-slider-tick" :style="{ '--at': `${(tick.at * 100).toFixed(2)}%` }">{{ tick.label }}</span>
        </div>
      </div>
      <p v-if="controls?.info" class="street-card-controls__info">{{ controls.info }}</p>
  </section>
</template>
