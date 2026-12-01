<script setup>
import { t } from '../../../i18n/index.js';
import UiButton from '../../kit/UiButton.vue';
import UiChip from '../../kit/UiChip.vue';
import UiIcon from '../../kit/UiIcon.vue';

// Suggested layers: their names, then one Open that shows
// them in Data Layers picked out.
// A name switches nothing on.
defineProps({
  /** `[{id, name, icon}]`, from suggestLayers. */
  layers: { type: Array, required: true },
  heading: { type: String, default: '' },
  actionLabel: { type: String, default: '' },
});
defineEmits(['open']);
</script>

<template>
  <section v-if="layers.length" class="view-context__suggest" :aria-label="heading || t('Suggested layers')">
    <h4 class="view-context__suggest-heading">{{ heading || t('Suggested layers') }}</h4>
    <ul class="view-context__suggest-row">
      <li v-for="layer in layers" :key="layer.id">
        <UiChip class="view-context__suggest-item" :data-layer="layer.id">
          <UiIcon v-if="layer.icon" :name="layer.icon" :size="null" />{{ layer.name }}
        </UiChip>
      </li>
    </ul>
    <UiButton class="view-context__suggest-open" @click="$emit('open')">
      <span>{{ actionLabel || t('See them in Data Layers') }}</span>
      <span class="view-context__suggest-go">{{ t('Open') }} ›</span>
    </UiButton>
  </section>
</template>
