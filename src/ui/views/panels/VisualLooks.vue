<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { STYLE_PRESET_BUTTONS } from '../../visualPresets.js';
import { t } from '../../../i18n/index.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import UiKbd from '../../kit/UiKbd.vue';
import { useCockpitStore } from '../../stores/cockpit.js';
import { useDisplayStore } from '../../stores/display.js';

// The one look picker: six tiles, each with its key (1–6) in a key box. It
// sits at the top of the Visual panel, and Cockpit shows the same tiles in
// its Visual panel: they teleport to the slot the Cockpit display portal
// publishes, as the panel's other shared groups do.
// A pick goes to the Display store's owner, which sets the map's look, or in
// Cockpit the Cockpit's own look (VisualSettings.pickLook); the tiles show
// whichever is on the screen.
const display = useDisplayStore();
const { style, cockpitPortal } = storeToRefs(display);
const { presence, vision } = storeToRefs(useCockpitStore());
const target = computed(() => cockpitPortal.value?.look ?? null);
const current = computed(() =>
  presence.value?.active && vision.value
    ? vision.value.style
    : (style.value?.name ?? 'normal'),
);

</script>

<template>
  <!-- While disabled a Teleport stays in place; its 'body' target only keeps server rendering from dropping it. -->
  <Teleport :to="target ?? 'body'" :disabled="!target">
    <div class="visual-looks">
      <p class="visual-presets__heading">{{ t('Look') }}</p>
      <div class="visual-presets__grid" role="group" :aria-label="t('Look')">
        <UiButton size="large"
          v-for="preset in STYLE_PRESET_BUTTONS"
          :key="preset.name"
          class="visual-presets__style"
          :pressed="current === preset.name"
          pressed-class="active"
          :data-style="preset.name"
          :title="t(preset.title)"
          :aria-keyshortcuts="preset.key"
          @click="display.act('setStyle', preset.name)"
        >
          <UiIcon class="visual-presets__icon" :name="preset.icon" :size="null" />
          <span class="visual-presets__label">{{ t(preset.label) }}</span>
          <UiKbd class="visual-presets__key" aria-hidden="true">{{ preset.key }}</UiKbd>
        </UiButton>
      </div>
    </div>
  </Teleport>
</template>
