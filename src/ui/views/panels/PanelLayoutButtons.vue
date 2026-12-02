<script setup>
import { t } from '../../../i18n/index.js';
import UiCollapseButton from '../../kit/UiCollapseButton.vue';

// Minimize or expand the assistant panel: the kit's collapse button, which
// the panel's header draws in its collapse slot.
const props = defineProps({
  minimized: { type: Boolean, default: false },
});
defineEmits(['minimize']);
</script>

<template>
  <UiCollapseButton class="gev-panel-layout" data-layout-minimize :expanded="!props.minimized" :label="props.minimized ? t('Expand panel') : t('Minimize panel')" @click="$emit('minimize')" />
</template>
