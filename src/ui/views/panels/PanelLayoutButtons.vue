<script setup>
import { t } from '../../../i18n/index.js';
import UiButton from '../../kit/UiButton.vue';

// Undock or dock, and minimize or expand, the assistant panel. Phones keep
// the docked sheet, so the dock button shows from 721px (ai-chat.css).
const props = defineProps({
  minimized: { type: Boolean, default: false },
  floating: { type: Boolean, default: false },
});
defineEmits(['minimize', 'dock']);
</script>

<template>
  <div class="gev-panel-layout">
    <UiButton data-layout-undock :label="props.floating ? t('Dock panel') : t('Undock panel')" @click="$emit('dock')"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path :d="props.floating ? 'M5 5v14h14M5 19l8-8M5 13v6h6' : 'M5 5v14h14M19 5l-8 8M13 5h6v6'"></path></svg></UiButton>
    <UiButton data-layout-minimize :label="props.minimized ? t('Expand panel') : t('Minimize panel')" @click="$emit('minimize')"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path :d="props.minimized ? 'M6 6h12v12H6Z' : 'M6 12h12'"></path></svg></UiButton>
  </div>
</template>
