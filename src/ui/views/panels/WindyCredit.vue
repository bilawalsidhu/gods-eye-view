<script setup>
import { t } from '../../../i18n/index.js';

// The attribution Windy's terms require wherever a Windy Webcams picture
// shows, worded as the terms give it (so it is not translated), then the
// camera's own page and its embeddable timelapse player when known.
defineProps({
  webcamUrl: { type: String, default: '' },
  playerUrl: { type: String, default: '' },
  linkClass: { type: String, default: '' },
});
</script>

<template>
  <span class="windy-credit"><span translate="no">Webcams provided by <a :class="linkClass" href="https://www.windy.com/" target="_blank" rel="noopener">windy.com</a> &mdash; <a :class="linkClass" href="https://www.windy.com/webcams/add" target="_blank" rel="noopener">add a webcam</a></span><template v-if="webcamUrl"> · <a :class="linkClass" :href="webcamUrl" target="_blank" rel="noopener" :title="t('Open this image on the provider\'s site')">{{ t('Source') }}</a></template><template v-if="playerUrl"> · <a :class="linkClass" :href="playerUrl" target="_blank" rel="noopener">{{ t('Open {name}', { name: 'Windy player' }) }}</a></template></span>
</template>
