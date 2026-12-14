<script setup>
// Setup's dropdown of ticks (a `picks` control): the field reads the one
// ticked option's name, "Selected: N" for several, and "Any" for all or none
// (none runs like all). It opens a list of ticks floating over the fields
// beneath; it stays open while ticking, and a press elsewhere or Escape
// closes it.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import UiButton from '../../kit/UiButton.vue';
import UiCheckbox from '../../kit/UiCheckbox.vue';
import UiIcon from '../../kit/UiIcon.vue';

const props = defineProps({
  /** [{ value, label }], labels already translated. */
  options: { type: Array, required: true },
  modelValue: { type: Array, default: () => [] },
  /** The list's id, for the field's aria-controls. */
  id: { type: String, required: true },
  /** The field's accessible name, already translated. */
  label: { type: String, required: true },
});
const emit = defineEmits(['update:modelValue']);
const open = ref(false);
const root = ref(null);
const field = ref(null);
const list = ref(null);

const shown = computed(() => {
  const picked = props.options.filter((option) => props.modelValue.includes(option.value));
  if (!picked.length || picked.length === props.options.length) return t('Any');
  if (picked.length === 1) return picked[0].label;
  return t('Selected: {count}', { count: picked.length });
});
function tick(value, on) {
  const picked = new Set(props.modelValue);
  if (on) picked.add(value);
  else picked.delete(value);
  emit('update:modelValue', props.options.map((option) => option.value).filter((v) => picked.has(v)));
}
async function close() {
  open.value = false;
  await nextTick();
  field.value?.$el?.focus?.();
}
function onKey(event) {
  if (event.key !== 'Escape' || !open.value) return;
  event.preventDefault();
  event.stopPropagation();
  void close();
}
// Tabbing on past the list closes it, leaving focus where it went.
function onFocusOut(event) {
  const to = event.relatedTarget;
  if (open.value && to && !root.value?.contains?.(to)) open.value = false;
}
function closeOutside(event) {
  if (root.value?.contains?.(event.target)) return;
  open.value = false;
}
watch(open, (shownNow) => {
  if (shownNow) {
    document.addEventListener('pointerdown', closeOutside, true);
    void nextTick(() => list.value?.scrollIntoView?.({ block: 'nearest' }));
  } else document.removeEventListener('pointerdown', closeOutside, true);
});
onBeforeUnmount(() => document.removeEventListener('pointerdown', closeOutside, true));
</script>

<template>
  <div ref="root" class="run-setup__picks-wrap" @keydown="onKey" @focusout="onFocusOut">
    <UiButton ref="field" class="run-setup__picks" :label="`${props.label}: ${shown}`" :native-title="false" :aria-expanded="String(open)" :aria-controls="props.id" @click="open = !open"><span class="run-setup__picks-text">{{ shown }}</span><UiIcon class="run-setup__picks-caret" name="arrow_drop_down" :size="null" /></UiButton>
    <div v-if="open" ref="list" :id="props.id" class="run-setup__picks-list" role="group" :aria-label="props.label" data-owns-escape>
      <UiCheckbox v-for="option in props.options" :key="option.value" class="run-setup__pick" :data-value="option.value" :model-value="props.modelValue.includes(option.value)" @update:model-value="tick(option.value, $event)">
        <span>{{ option.label }}</span>
      </UiCheckbox>
    </div>
  </div>
</template>
