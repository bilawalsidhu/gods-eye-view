<script setup>
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import { CONTEXT_SHOW_VIEW_EVENT } from '../../contextEvents.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import { useDisplayStore } from '../../stores/display.js';

// TOOLS ▸ Draw: the toggle. Everything else about drawing lives in Context:
// the shape and colour for the next shape (Inspect ▸ Drawn shapes,
// DrawSettings), which turning Draw on shows, the drawn shapes' list
// (DrawnObjects) and each shape's card (DrawnShapeControls).
const display = useDisplayStore();
const { draw } = storeToRefs(display);

function toggle() {
  const starting = !draw.value?.active;
  display.act('toggleDraw');
  if (starting)
    globalThis.dispatchEvent?.(
      new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
        detail: { inspect: true, overview: true, reveal: true, section: 'drawn' },
      }),
    );
}
</script>

<template>
  <div class="pp-toggle-group" id="draw-group">
    <UiButton class="pp-toggle-btn" :pressed="draw?.active ?? false" pressed-class="active" id="draw-toggle" @click="toggle" :title="t('Draw on the world: click points (double-click or Enter finishes), or drag a rectangle or a freehand outline; Esc cancels')">
      <UiIcon class="pp-icon" name="draw" :size="null" />
      <span class="pp-label">{{ t('Draw') }}</span>
    </UiButton>
  </div>
</template>
