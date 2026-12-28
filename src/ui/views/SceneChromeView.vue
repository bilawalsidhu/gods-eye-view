<script setup>
import SceneChromeBase from './SceneChromeBase.vue';
import Omnibar from './panels/Omnibar.vue';

defineProps({
  // false: the page draws its own world-time controls over the world
  // timeline's bar (see WorldTimeline's `controls`).
  worldTimelineControls: { type: Boolean, default: true },
  // Optional search-bar component overriding the default Omnibar.
  omnibar: { type: [Object, Function], default: null },
});
</script>

<template>
  <SceneChromeBase
    :worldTimelineControls="worldTimelineControls"
    :omnibar="omnibar ?? Omnibar"
  />
</template>
