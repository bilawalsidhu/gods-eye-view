<script setup>
import { computed } from 'vue';
import { storeToRefs } from 'pinia';
import ExternalMediaNotice from '../../privacy/ExternalMediaNotice.vue';
import { useStreetLevelStore } from '../../stores/streetLevel.js';

// A Street Level source waiting for the viewer's permission, as the Data
// Layers row presents it (`consent`). An embedded page hides that row, so
// embed.css shows this notice over the globe there, and only there.
const { view } = storeToRefs(useStreetLevelStore());
const consent = computed(() => view.value?.consent ?? null);
</script>

<template>
  <div v-if="consent" class="sl-embed-consent">
    <ExternalMediaNotice :provider="consent.provider" id-prefix="sl-embed-consent" />
  </div>
</template>
