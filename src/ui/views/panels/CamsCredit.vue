<script setup>
import { t } from '../../../i18n/index.js';

// The credit for Open-Meteo's CAMS air-quality model: its source link, then
// its licence link. `separator` goes between them where no gap does.
defineProps({
  linkClass: { type: String, default: '' },
  separator: { type: String, default: '' },
});
</script>

<template>
  <a :class="linkClass" href="https://open-meteo.com/" target="_blank" rel="noopener" title="CC BY 4.0" :aria-label="t('Air quality data by Open-Meteo.com')" translate="no">Open-Meteo (CAMS)</a>{{ separator }}<a :class="linkClass" href="https://open-meteo.com/en/licence" target="_blank" rel="noopener" translate="no">CC BY 4.0</a>
</template>
