<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { msg, t } from '../../../i18n/index.js';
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

const STYLES = [
  {
    name: 'normal',
    icon: 'circle',
    label: msg('Normal'),
    key: '1',
    title: msg('Show the globe without a visual filter.'),
  },
  {
    name: 'retro',
    icon: 'tv',
    label: msg('CRT'),
    key: '2',
    title: msg('Emulate a green phosphor CRT with scanlines and screen curvature.'),
  },
  {
    name: 'surveillance',
    icon: 'nightlight',
    label: msg('NVG'),
    key: '3',
    title: msg('Simulate night-vision goggles with green intensification and a tube vignette.'),
  },
  {
    name: 'thermal',
    icon: 'thermostat',
    label: msg('FLIR'),
    key: '4',
    title: msg('Simulate FLIR-style thermal contrast. Turn up Ironbow for color.'),
  },
  {
    name: 'anime',
    icon: 'brush',
    label: msg('Anime'),
    key: '5',
    title: msg('Apply bright cel-shaded color and illustrated outlines.'),
  },
  {
    name: 'noir',
    icon: 'contrast',
    label: msg('Noir'),
    key: '6',
    title: msg('Apply high-contrast monochrome film-noir grading.'),
  },
];
</script>

<template>
  <!-- While disabled a Teleport stays in place; its 'body' target only keeps server rendering from dropping it. -->
  <Teleport :to="target ?? 'body'" :disabled="!target">
    <div class="visual-looks">
      <p class="visual-presets__heading">{{ t('Look') }}</p>
      <div class="visual-presets__grid" role="group" :aria-label="t('Look')">
        <UiButton size="large"
          v-for="preset in STYLES"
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
