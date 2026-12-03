<script setup>
import { computed } from 'vue';
import { t } from '../../../i18n/index.js';
import { useStoriesStore } from '../../stores/stories.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';

/**
 * The right rail over the story map (prototype `.ov-rail`): Open in GEV (it
 * opens the scene in GEV's Scenes panel) and Share.
 */
const store = useStoriesStore();
// A scene saved on this device only: a link to it opens nothing elsewhere.
const localOnly = computed(() => !!store.byId(store.storyId)?.mine);

async function share() {
  const url = store.controller.shareLink();
  try {
    await navigator.clipboard.writeText(url);
    store.flashHint(t('Story link copied'), 1800);
  } catch {
    store.flashHint(url, 2600);
  }
}
</script>

<template>
  <div id="ovRail" class="ov ov-rail">
    <!-- The scene opens in GEV's Scenes panel. -->
    <UiButton
      id="railGev"
      class="rail-btn rail-gev"
      :aria-label="t('Open this moment in GEV')"
      @click="store.controller.openInGev()"
    >
      <span class="ic"
        ><svg class="eye" viewBox="0 0 775 520" aria-hidden="true">
          <use href="#gevLogo" /></svg></span
      >{{ t('Open') }}
    </UiButton>
    <UiButton
      v-if="!localOnly"
      id="railShare"
      class="rail-btn"
      :aria-label="t('Share this story')"
      @click="share"
    >
      <span class="ic"
        ><UiIcon class="share-icon" name="link" :size="null" /></span
      >{{ t('Share') }}
    </UiButton>
  </div>
</template>
