<script setup>
import { computed } from 'vue';
import { t } from '../../i18n/index.js';
import { externalMediaProviderName } from '../../privacy/externalMedia.js';
import UiButton from '../kit/UiButton.vue';

// What an embed shows in its place while its provider waits for the
// viewer's permission (src/privacy/externalMedia.js): where the media is
// from, that loading it lets the provider set cookies, and Load (this page)
// and Always allow (remembered by the host). The owner answers both.
const props = defineProps({
  /** A key of EXTERNAL_MEDIA_PROVIDERS: youtube, facebook, x or google. */
  provider: { type: String, required: true },
  /** What waits: `video`, `post` or `street-view`. */
  kind: { type: String, default: 'video' },
  /** Prefix for the buttons' ids, unique on the page; none gives no ids. */
  idPrefix: { type: String, default: '' },
});
const emit = defineEmits(['load', 'always']);

const text = computed(() => {
  const provider = externalMediaProviderName(props.provider);
  if (props.kind === 'post')
    return t(
      'This post is from {provider}. Loading it lets {provider} set cookies.',
      { provider },
    );
  if (props.kind === 'street-view')
    return t(
      'Street View is from {provider}. Loading it lets {provider} set cookies.',
      { provider },
    );
  return t(
    'This video is from {provider}. Loading it lets {provider} set cookies.',
    { provider },
  );
});
const ids = computed(() =>
  props.idPrefix
    ? { load: `${props.idPrefix}-load`, always: `${props.idPrefix}-always` }
    : { load: undefined, always: undefined },
);
</script>

<template>
  <div
    class="external-media-notice"
    :data-provider="provider"
    data-overlay-input
  >
    <p class="external-media-notice__text">{{ text }}</p>
    <div class="external-media-notice__actions">
      <UiButton
        :id="ids.load"
        variant="action"
        size="compact"
        class="external-media-notice__load"
        @click="emit('load')"
        >{{ t('Load') }}</UiButton
      >
      <UiButton
        :id="ids.always"
        variant="action"
        size="compact"
        class="external-media-notice__always"
        @click="emit('always')"
        >{{ t('Always allow') }}</UiButton
      >
    </div>
  </div>
</template>
