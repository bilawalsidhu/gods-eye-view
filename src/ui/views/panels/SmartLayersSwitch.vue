<script setup>
import { computed } from 'vue';
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import UiIcon from '../../kit/UiIcon.vue';
import UiSwitch from '../../kit/UiSwitch.vue';
import { useSmartLayersStore } from '../../stores/smartLayers.js';

const store = useSmartLayersStore();
const { available, enabled } = storeToRefs(store);

const label = computed(() => t('Smart layers'));
const hint = computed(() =>
  t('Turns layers on and off to suit the view. Your own choices always stay.'),
);
</script>

<template>
  <div v-if="available" id="smart-layers-row" :title="hint">
    <UiIcon name="auto_awesome" :size="null" />
    <label for="smart-layers-switch">{{ label }}</label>
    <UiSwitch
      id="smart-layers-switch"
      :checked="enabled"
      :label="label"
      @change="store.setEnabled($event)"
    />
  </div>
</template>
