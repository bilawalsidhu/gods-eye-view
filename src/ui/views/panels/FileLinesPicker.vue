<script setup>
// Choose lines for this file: a list of the file's own fields as ticks,
// floating under what opened it, with SetupPicks' look. Up to three may be
// ticked, in the order ticked; once three are, the rest wait. It stays open
// while ticking; Done, Escape or a press elsewhere closes it.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { formatNumber, t } from '../../../i18n/index.js';
import { MAX_FILE_LINES } from '../../../data/geoImportShared.js';
import UiButton from '../../kit/UiButton.vue';
import UiCheckbox from '../../kit/UiCheckbox.vue';

const props = defineProps({
  /** The file's field names, in the order to list them. */
  names: { type: Array, required: true },
  /** The names chosen, in their order. */
  modelValue: { type: Array, default: () => [] },
  /** The list's id, for the opener's aria-controls. */
  id: { type: String, required: true },
  /** The list's accessible name, already translated. */
  label: { type: String, required: true },
});
const emit = defineEmits(['update:modelValue', 'close']);
const root = ref(null);

const full = computed(() => props.modelValue.length >= MAX_FILE_LINES);
function set(name, on) {
  const rest = props.modelValue.filter((chosen) => chosen !== name);
  emit('update:modelValue', on ? [...rest, name].slice(0, MAX_FILE_LINES) : rest);
}
function onKey(event) {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  emit('close');
}
function closeOutside(event) {
  if (root.value?.contains?.(event.target)) return;
  // The opener toggles it itself.
  if (event.target?.closest?.(`[aria-controls="${props.id}"]`)) return;
  emit('close');
}
onMounted(() => document.addEventListener('pointerdown', closeOutside, true));
onBeforeUnmount(() => document.removeEventListener('pointerdown', closeOutside, true));
</script>

<template>
  <div ref="root" class="area-lines-picker" data-owns-escape @keydown="onKey">
    <div :id="props.id" class="run-setup__picks-list area-lines-picker__list" role="group" :aria-label="props.label" data-lines-picker>
      <p class="drawn-shape-workflows__head area-lines-picker__head">{{ t('Lines: up to {count}', { count: formatNumber(MAX_FILE_LINES) }) }}</p>
      <UiCheckbox v-for="name in props.names" :key="name" class="run-setup__pick" :model-value="props.modelValue.includes(name)" :input-attrs="{ 'data-line-field': name, disabled: full && !props.modelValue.includes(name) }" @update:model-value="set(name, $event)">
        <span>{{ name }}</span>
      </UiCheckbox>
      <div class="run-setup__picks-foot">
        <UiButton class="run-setup__picks-clear" :label="t('Clear')" @click="emit('update:modelValue', [])">{{ t('Clear') }}</UiButton>
        <UiButton class="run-setup__picks-done" data-lines-picker-done :label="t('Done', { context: 'action' })" @click="emit('close')">{{ t('Done', { context: 'action' }) }}</UiButton>
      </div>
    </div>
  </div>
</template>
