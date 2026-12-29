<script setup>
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import PanelToggleRow from './PanelToggleRow.vue';
import { useAreasStore } from '../../stores/areas.js';
import { useDisplayStore } from '../../stores/display.js';

// TOOLS ▸ Draw: the toggle. Everything else about drawing lives in Context ▸
// Areas: the shape and colour for the next shape (DrawSettings), which
// turning Draw on shows, the drawn shapes' list (AreasPanel) and each
// shape's page (AreaPage, with DrawnShapeControls).
const display = useDisplayStore();
const areas = useAreasStore();
const { draw } = storeToRefs(display);

function toggle() {
  const starting = !draw.value?.active;
  display.act('toggleDraw');
  if (starting) areas.reveal();
}
</script>

<template>
  <div class="pp-toggle-group" id="draw-group">
    <PanelToggleRow as-switch icon="draw" :label="t('Draw')" :pressed="draw?.active ?? false" toggle-id="draw-toggle" @click="toggle" :title="t('Draw on the world: click points (double-click or Enter finishes), or drag a rectangle or a freehand outline; Esc cancels')" />
  </div>
</template>
