<script setup>
import { ref } from 'vue';
import { t } from '../../../i18n/index.js';
import { CONTEXT_SHOW_VIEW_EVENT } from '../../contextEvents.js';
import { useEntityCardStore } from '../../stores/entityCard.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';

const cards = useEntityCardStore();
const opening = ref(false);
const error = ref('');

async function openCameraBrowse() {
  if (opening.value) return;
  opening.value = true;
  error.value = '';
  try {
    await cards.setLayerEnabled('cctv', true);
    globalThis.dispatchEvent?.(
      new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
        detail: { inspect: true, overview: true, reveal: true },
      }),
    );
  } catch (cause) {
    error.value = t('Live Camera could not be opened.');
    console.warn('[Live Camera] Could not open camera browse:', cause);
  } finally {
    opening.value = false;
  }
}
</script>

<template>
  <div class="utilities-tools__entry">
    <UiButton
      id="live-camera-entry"
      class="pp-toggle-btn"
      :disabled="opening"
      :title="t('Browse available cameras by country and location')"
      @click="openCameraBrowse"
    >
      <UiIcon class="pp-icon" name="videocam" :size="null" />
      <span class="pp-label">{{ t('Live Camera') }}</span>
      <span v-if="opening" class="workflow-row__state">{{ t('Loading') }}</span>
    </UiButton>
    <p v-if="error" class="live-camera-entry__error" role="status">{{ error }}</p>
  </div>
</template>

<style scoped>
.utilities-tools__entry {
  min-inline-size: 0;
}

.live-camera-entry__error {
  margin: 0.35rem 0.6rem;
  color: var(--warning, #ffd27a);
  font-size: 0.72rem;
}
</style>
