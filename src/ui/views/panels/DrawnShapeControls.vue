<script setup>
// A drawn shape's own controls on its card, where all of a shape's controls
// live: its colour (one round circle; the five colours pop up from it), its name typed in
// place, Hide on map or Show on map, Remove, then the application's own
// actions on it (Hosted counts vessels or aircraft in an area) with what
// the last one said. The draw tool publishes the shape and answers them; a
// removed shape's card closes (drawnShapeCards.js). Card's Fly to frames
// the whole shape (EntityCard.vue).
import { computed } from 'vue';
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import { drawMarkNaming } from '../../drawMarkNaming.js';
import { vFieldValue } from '../../rail/fieldValue.js';
import ColorBubble from './ColorBubble.vue';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import { useDisplayStore } from '../../stores/display.js';

const props = defineProps({
  markId: { type: String, required: true },
  // Areas' page carries the colour, the name, Hide and Remove in its own
  // name row.
  hideToggle: { type: Boolean, default: true },
  nameRow: { type: Boolean, default: true },
  removeButton: { type: Boolean, default: true },
});
const display = useDisplayStore();
const { draw } = storeToRefs(display);
const rowOf = (id) => (draw.value?.marks ?? []).find((entry) => entry.id === id);
const row = computed(() => rowOf(props.markId));
const naming = drawMarkNaming(display, rowOf);

/** A colour from the picker: the arrows try it, a click also closes. */
function recolor(color) {
  if (row.value && color !== row.value.color)
    display.act('recolorDrawMark', props.markId, color);
}
</script>

<template>
  <section v-if="row" class="drawn-shape-controls" :class="{ 'drawn-shape-controls--hidden': row.hidden }" :data-mark-id="row.id">
    <div v-if="nameRow" class="drawn-shape-controls__name-row">
      <ColorBubble :id="`drawn-shape-colors-${row.id}`" class="drawn-shape-controls__swatch" data-control="swatch" align="start" :label="row.labels.swatch" :colors-label="row.labels.colors" :model-value="row.color" @update:model-value="recolor" />
      <input type="text" class="draw-mark-name drawn-shape-controls__name" data-control="name" data-owns-escape maxlength="120" autocomplete="off" spellcheck="false" v-field-value="row.name" :placeholder="row.placeholder" :aria-label="row.labels.name" @keydown="naming.onKey(row, $event)" @focusout="naming.commit(row, $event.currentTarget)">
    </div>
    <div v-if="hideToggle || removeButton" class="entity-card__action-row">
      <UiButton v-if="hideToggle" class="entity-card__action" data-control="toggle" :title="row.labels.toggle" @click="display.act('toggleDrawMark', row.id)">
        <UiIcon :name="row.hidden ? 'visibility' : 'visibility_off'" :size="null" />{{ row.hidden ? t('Show on map') : t('Hide on map') }}
      </UiButton>
      <UiButton v-if="removeButton" class="entity-card__action" data-control="remove" :title="row.labels.remove" @click="display.act('removeDrawMark', row.id)">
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
