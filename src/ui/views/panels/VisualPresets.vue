<script setup>
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import UiButton from '../../kit/UiButton.vue';
import UiCheckbox from '../../kit/UiCheckbox.vue';
import UiSelect from '../../kit/UiSelect.js';
import { useDisplayStore } from '../../stores/display.js';
import { STYLE_PRESET_BUTTONS } from '../../visualPresets.js';

// The visual presets and map source at the top of the Visual panel. The same
// choices the command dock's tray offers, through the same Display store
// actions, so either surface stays in step with the other.
const display = useDisplayStore();
const { style, mapSource, mapSourceControls, mapLayers, globeSaver } = storeToRefs(display);

// The buttons and their 1-6 keys come in the one mode order
// (`STYLE_ORDER`), which the keys and Cockpit's vision selector follow too.
const STYLES = STYLE_PRESET_BUTTONS;

function selectMapSource(chip) {
  if (!chip.available) return;
  void mapSourceControls.value?.select(chip.id).catch(() => {});
}
</script>

<template>
  <section class="visual-presets" :aria-label="t('VISUAL PRESETS')">
    <p class="visual-presets__heading">{{ t('Look') }}</p>
    <div class="visual-presets__grid">
      <UiButton
        v-for="preset in STYLES"
        :key="preset.name"
        class="visual-presets__style"
        :pressed="(style?.name ?? 'normal') === preset.name"
        pressed-class="active"
        :data-style="preset.name"
        :title="t(preset.title)"
        @click="display.act('setStyle', preset.name)"
      >
        <span class="visual-presets__icon" aria-hidden="true">{{ preset.icon }}</span>
        <span class="visual-presets__label">{{ t(preset.label) }}</span>
        <kbd class="visual-presets__key">{{ preset.key }}</kbd>
      </UiButton>
    </div>
    <div class="visual-presets__heading visual-presets__heading--row">
      <span>{{ t('MAP SOURCE') }}</span>
      <span class="visual-presets__status" :class="{ warn: !!mapSource?.status.warn }">{{ mapSource ? mapSource.status.text : '3D' }}</span>
    </div>
    <div class="visual-presets__chips" role="group" :aria-label="t('Map source')">
      <UiButton
        v-for="chip in mapSource?.chips"
        :key="chip.id"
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
    <!-- Saver mode, kept for the next start: only where it saves something (viewGlobeSaver.js). -->
    <div v-if="globeSaver" class="pp-toggle-group" id="globe-saver-group">
      <UiCheckbox
        class="pp-toggle-btn pp-scope-toggle"
        id="globe-saver-row"
        input-id="globe-saver-toggle"
        :input-attrs="{ 'aria-describedby': 'globe-saver-hint' }"
        trailing
        restore
        :model-value="globeSaver.on"
        @update:model-value="display.act('setGlobeSaver', $event)"
      >
        <span class="pp-label">{{ t('Start without Google 3D') }}</span>
      </UiCheckbox>
      <div class="pp-slider-row visible">
        <span class="draw-hint" id="globe-saver-hint">{{ t('Applies from the next start; picking Google 3D still loads it.') }}</span>
      </div>
    </div>
    <template v-for="layer in mapLayers" :key="layer.id">
      <div class="visual-presets__heading visual-presets__heading--row">
        <span>{{ layer.label }}</span>
      </div>
      <UiSelect
        class="visual-presets__layer pp-select gev-field gev-field--compact"
        :data-map-layer="layer.id"
        :options="layer.options"
        :model-value="layer.value"
        :aria-label="layer.label"
        @update:model-value="layer.onChange($event)"
      />
    </template>
  </section>
</template>
