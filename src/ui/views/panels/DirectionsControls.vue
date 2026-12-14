<script setup>
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import { CONTEXT_SHOW_VIEW_EVENT } from '../../contextEvents.js';
import { useDisplayStore } from '../../stores/display.js';

// TOOLS ▸ Directions: the switch, pressed like Draw. The travel mode, A and
// B, the route and its turns are the card at the top of Context ▸ Inspect
// (DirectionsCard), which turning it on brings forward. Without a
// Directions tool (installDirectionsTool) there is no switch: the layer's
// own row stands.
const display = useDisplayStore();
const { directions } = storeToRefs(display);

function toggle() {
  const starting = !directions.value;
  display.act('toggleDirections');
  if (starting)
    globalThis.dispatchEvent?.(
      new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
        detail: { inspect: true, reveal: true },
      }),
    );
}
</script>

<template>
  <div v-if="directions !== undefined" class="pp-toggle-group" id="directions-group">
    <UiButton size="regular" class="pp-toggle-btn" :pressed="Boolean(directions)" pressed-class="active" id="directions-toggle" data-tool-layer="directions" data-layer-name="Directions" @click="toggle" :title="t('Street directions from A to B, with turn-by-turn steps (OSM routing)')">
      <UiIcon class="pp-icon" name="directions" :size="null" />
      <span class="pp-label">{{ t('Directions') }}</span>
    </UiButton>
  </div>
</template>
