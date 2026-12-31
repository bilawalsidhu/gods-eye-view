<script setup>
import { computed } from 'vue';
import { t } from '../../i18n/index.js';
import {
  allowExternalMedia,
  externalMediaProviderName,
  externalMediaRemembers,
} from '../../privacy/externalMedia.js';
import UiButton from '../kit/UiButton.vue';

// Shown in an embed's place while its provider waits
// (src/privacy/externalMedia.js). Load allows the provider on this page;
// Always allow, offered when the host can remember it, asks the host to
// remember it.
const props = defineProps({
  /** `youtube`, `facebook`, `x` or `google` (Street View). */
  provider: { type: String, required: true },
  /** Prefix for the buttons' ids, unique on the page; none gives no ids. */
  idPrefix: { type: String, default: '' },
});

const text = computed(() => {
  const provider = externalMediaProviderName(props.provider);
  if (props.provider === 'google')
    return t(
      'Street View is from {provider}. Loading it lets {provider} set cookies.',
      { provider },
    );
  if (props.provider === 'x')
    return t(
      'This post is from {provider}. Loading it lets {provider} set cookies.',
      { provider },
    );
  return t(
    'This video is from {provider}. Loading it lets {provider} set cookies.',
    { provider },
  );
});
const remembers = externalMediaRemembers();
const allow = (always) => void allowExternalMedia(props.provider, { always });
</script>

<template>
  <div class="external-media-notice" :data-provider="provider">
    <p class="external-media-notice__text">{{ text }}</p>
    <div class="external-media-notice__actions">
      <UiButton
        size="regular"
        :id="idPrefix ? `${idPrefix}-load` : undefined"
        variant="primary"
        class="external-media-notice__load"
        @click="allow(false)"
        >{{ t('Load') }}</UiButton
      >
      <UiButton
        size="regular"
        v-if="remembers"
        :id="idPrefix ? `${idPrefix}-always` : undefined"
        variant="action"
        class="external-media-notice__always"
        @click="allow(true)"
        >{{ t('Always allow') }}</UiButton
      >
    </div>
  </div>
</template>
