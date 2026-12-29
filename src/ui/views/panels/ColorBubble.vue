<script setup>
// One round colour circle for a shape's colour. A click pops Draw's five
// colours over what is beneath, as a reaction picker does, never as a row
// of their own; the arrows try a colour, a click picks it and closes the
// bubble, and the circle takes the colour. Escape or a press anywhere else
// closes it without picking; while open, the bubble owns its Escape
// (data-owns-escape), so Draw keeps an unfinished shape. Class and data
// attributes go to the circle;
// `id` names the colours, which the circle controls.
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { DRAW_COLOR_CSS } from '../../../annotations/drawMarks.js';
import UiButton from '../../kit/UiButton.vue';
import DrawSwatches from './DrawSwatches.vue';

defineOptions({ inheritAttrs: false });
const props = defineProps({
  modelValue: { type: String, default: 'primary' },
  /** The circle's accessible name, already translated. */
  label: { type: String, required: true },
  /** The colours' accessible name, if not the circle's. */
  colorsLabel: { type: String, default: '' },
  /** The colours' id, for the circle's aria-controls. */
  id: { type: String, required: true },
  /** Where the bubble sits over the circle: centred, or from its start or end. */
  align: { type: String, default: 'center', validator: (value) => ['center', 'start', 'end'].includes(value) },
  /** A class for the bubble itself. */
  bubbleClass: { type: [String, Array, Object], default: '' },
});
const emit = defineEmits(['update:modelValue']);
const open = ref(false);
const root = ref(null);
const circle = ref(null);

async function close() {
  open.value = false;
  await nextTick();
  circle.value?.$el?.focus?.();
}
function onKey(event) {
  if (event.key !== 'Escape' || !open.value) return;
  event.preventDefault();
  event.stopPropagation();
  void close();
}
function closeOutside(event) {
  if (root.value?.contains?.(event.target)) return;
  open.value = false;
}
watch(open, (shown) => {
  if (shown) document.addEventListener('pointerdown', closeOutside, true);
  else document.removeEventListener('pointerdown', closeOutside, true);
});
onBeforeUnmount(() => document.removeEventListener('pointerdown', closeOutside, true));
</script>

<template>
  <span ref="root" class="color-bubble" :data-owns-escape="open || undefined" @keydown="onKey"><UiButton ref="circle" v-bind="$attrs" class="color-bubble__circle" :data-color="props.modelValue" :style="{ background: DRAW_COLOR_CSS[props.modelValue] }" :label="props.label" :aria-expanded="String(open)" :aria-controls="props.id" @click="open = !open" /><DrawSwatches v-if="open" :id="props.id" class="color-bubble__colors" :class="[`color-bubble__colors--${props.align}`, props.bubbleClass]" data-owns-escape autofocus :label="props.colorsLabel || props.label" :model-value="props.modelValue" @update:model-value="emit('update:modelValue', $event)" @choose="close" /></span>
</template>
