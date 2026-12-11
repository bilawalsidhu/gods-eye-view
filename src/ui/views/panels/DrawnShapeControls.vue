<script setup>
// A drawn shape's own controls on its card, where all of a shape's controls
// live: its colour (the swatch opens the five colours), its name typed in
// place, Hide on map or Show on map, Remove, then the application's own
// actions on it (Hosted counts vessels or aircraft in an area) with what
// the last one said. The draw tool publishes the shape and answers them; a
// removed shape's card closes (drawnShapeCards.js). Card's Fly to frames
// the whole shape (EntityCard.vue).
import { computed, nextTick, ref } from 'vue';
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import { DRAW_COLOR_CSS } from '../../../annotations/drawMarks.js';
import { drawMarkNaming } from '../../drawMarkNaming.js';
import { vFieldValue } from '../../rail/fieldValue.js';
import DrawSwatches from './DrawSwatches.vue';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import { useDisplayStore } from '../../stores/display.js';

const props = defineProps({ markId: { type: String, required: true } });
const display = useDisplayStore();
const { draw } = storeToRefs(display);
const rowOf = (id) => (draw.value?.marks ?? []).find((entry) => entry.id === id);
const row = computed(() => rowOf(props.markId));
const naming = drawMarkNaming(display, rowOf);
const picking = ref(false);
const swatch = ref(null);

/** A colour from the picker: the arrows try it, a click also closes. */
function recolor(color) {
  if (row.value && color !== row.value.color)
    display.act('recolorDrawMark', props.markId, color);
}

async function closePicker() {
  picking.value = false;
  await nextTick();
  swatch.value?.$el?.focus?.();
}

// Escape in an open picker closes it, not the card (data-owns-escape keeps
// Context's own Escape away from it and from the name field).
function onKey(event) {
  if (event.key !== 'Escape' || !picking.value) return;
  event.preventDefault();
  event.stopPropagation();
  void closePicker();
}
</script>

<template>
  <section v-if="row" class="drawn-shape-controls" :class="{ 'drawn-shape-controls--hidden': row.hidden }" :data-mark-id="row.id" @keydown="onKey">
    <div class="drawn-shape-controls__name-row">
      <UiButton ref="swatch" class="draw-mark-swatch drawn-shape-controls__swatch" data-control="swatch" :style="{ background: DRAW_COLOR_CSS[row.color] }" :label="row.labels.swatch" :aria-expanded="String(picking)" :aria-controls="`drawn-shape-colors-${row.id}`" @click="picking = !picking" />
      <input type="text" class="draw-mark-name drawn-shape-controls__name" data-control="name" data-owns-escape maxlength="120" autocomplete="off" spellcheck="false" v-field-value="row.name" :placeholder="row.placeholder" :aria-label="row.labels.name" @keydown="naming.onKey(row, $event)" @focusout="naming.commit(row, $event.currentTarget)">
    </div>
    <DrawSwatches v-if="picking" :id="`drawn-shape-colors-${row.id}`" class="drawn-shape-controls__colors" data-control="picker" data-owns-escape autofocus :label="row.labels.colors" :model-value="row.color" @update:model-value="recolor" @choose="closePicker" />
    <div class="entity-card__action-row">
      <UiButton class="entity-card__action" data-control="toggle" :title="row.labels.toggle" @click="display.act('toggleDrawMark', row.id)">
        <UiIcon :name="row.hidden ? 'visibility' : 'visibility_off'" :size="null" />{{ row.hidden ? t('Show on map') : t('Hide on map') }}
      </UiButton>
      <UiButton class="entity-card__action" data-control="remove" :title="row.labels.remove" @click="display.act('removeDrawMark', row.id)">
        <UiIcon name="delete" :size="null" />{{ t('Remove') }}
      </UiButton>
    </div>
    <template v-if="row.actions.length">
      <!-- Busy, but focusable: disabling the pressed button would drop focus. -->
      <UiButton v-for="action in row.actions" :key="action.id" class="entity-card__action draw-mark-action drawn-shape-controls__action" :data-control="`action-${action.id}`" :data-action="action.id" :aria-disabled="String(row.busy)" @click="display.act('runDrawMarkAction', row.id, action.id)">
        <UiIcon :name="action.icon" :size="null" />{{ action.label }}
      </UiButton>
      <p class="draw-mark-note drawn-shape-controls__note" role="status" :aria-busy="String(row.busy)">{{ row.busy ? '…' : row.note }}</p>
    </template>
  </section>
</template>
