<script setup>
// Draw's settings, in Context (Inspect ▸ Drawn shapes) while Draw is on: the
// shape to draw, the colour of the next shape (one circle; its colours pop
// up from it), and the hint for the next
// click. TOOLS ▸ Draw keeps its toggle and the shapes' rows. The draw tool
// publishes what they show and answers them through the display store.
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { t } from '../../../i18n/index.js';
import UiSegmented from '../../kit/UiSegmented.vue';
import { useDisplayStore } from '../../stores/display.js';
import ColorBubble from './ColorBubble.vue';

const display = useDisplayStore();
const { draw } = storeToRefs(display);
const act = (name, ...args) => display.act(name, ...args);
const drawShape = computed(() => draw.value?.shape ?? 'area');

// Icons, named for screen readers and tooltips.
const shapeOptions = computed(() => [
  { value: 'area', label: t('Area'), icon: 'pentagon', attrs: { 'data-shape': 'area' } },
  { value: 'rect', label: t('Box'), icon: 'crop_square', attrs: { 'data-shape': 'rect' } },
  { value: 'free', label: t('Freehand'), icon: 'gesture', attrs: { 'data-shape': 'free' } },
  { value: 'line', label: t('Line'), icon: 'timeline', attrs: { 'data-shape': 'line' } },
  { value: 'pin', label: t('Point'), icon: 'location_on', attrs: { 'data-shape': 'pin' } },
]);
</script>

<template>
  <div id="draw-mode-row" class="draw-settings">
    <UiSegmented class="pp-mode-seg draw-shape-seg" item-class="pp-mode-btn" keyboard="none" :label="t('Shape to draw')" :options="shapeOptions" :model-value="drawShape" @update:model-value="act('setDrawShape', $event)" />
    <ColorBubble id="draw-colors" data-control="draw-color" :label="t('Colour of the next shape')" :model-value="draw?.color ?? 'primary'" @update:model-value="act('setDrawColor', $event)" />
    <p id="draw-hint" class="draw-hint" aria-live="polite">{{ draw?.hint ?? '' }}</p>
  </div>
</template>
