<script setup>
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import UiButton from '../../kit/UiButton.vue';
import UiSelect from '../../kit/UiSelect.js';
import { useDisplayStore } from '../../stores/display.js';
import { useThemePickerStore } from '../../stores/themePicker.js';
import ThemePicker from './ThemePicker.vue';
import VisualLooks from './VisualLooks.vue';

// The looks (VisualLooks), the map source and the color theme (ThemePicker) at
// the top of the Visual panel. The first two are the choices the command dock's
// tray offers, through the same Display store actions, so either surface stays
// in step with the other.
const display = useDisplayStore();
const { mapSource, mapSourceControls, mapLayers } = storeToRefs(display);
const { shown: themesShown } = storeToRefs(useThemePickerStore());

function selectMapSource(chip) {
  if (!chip.available) return;
  void mapSourceControls.value?.select(chip.id).catch(() => {});
}
</script>

<template>
  <section class="visual-presets" :aria-label="t('VISUAL PRESETS')">
    <VisualLooks />
    <div class="visual-presets__heading visual-presets__heading--row">
      <span>{{ t('MAP SOURCE') }}</span>
      <span class="visual-presets__status" :class="{ warn: !!mapSource?.status.warn }">{{ mapSource ? mapSource.status.text : '3D' }}</span>
    </div>
    <div class="visual-presets__chips" role="group" :aria-label="t('Map source')">
      <UiButton
        v-for="chip in mapSource?.chips"
        :key="chip.id"
        variant="chip"
        class="visual-presets__chip"
        :class="{ unavailable: !chip.available }"
        :pressed="Boolean(chip.active)"
        pressed-class="active"
        :title="chip.title"
        :aria-disabled="String(!chip.available)"
        :aria-label="chip.ariaLabel"
        @click="selectMapSource(chip)"
        >{{ chip.label }}<small v-if="chip.requirement">{{ chip.requirement }}</small></UiButton
      >
    </div>
    <template v-for="layer in mapLayers" :key="layer.id">
      <div class="visual-presets__heading visual-presets__heading--row">
        <span>{{ layer.label }}</span>
      </div>
      <UiSelect
        class="visual-presets__layer pp-select"
        size="small"
        :data-map-layer="layer.id"
        :options="layer.options"
        :model-value="layer.value"
        :aria-label="layer.label"
        @update:model-value="layer.onChange($event)"
      />
    </template>
    <ThemePicker v-if="themesShown" />
  </section>
</template>
