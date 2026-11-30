<script setup>
defineProps({
  /** The model or cockpit preview. */
  variant: { type: String, default: 'model' },
  running: { type: Boolean, default: true },
});
</script>

<template>
  <div class="preview-hud" :class="[`preview-hud--${variant}`, { 'is-paused': !running }]" aria-hidden="true">
    <i class="preview-hud__corner preview-hud__corner--tl"></i>
    <i class="preview-hud__corner preview-hud__corner--tr"></i>
    <i class="preview-hud__corner preview-hud__corner--bl"></i>
    <i class="preview-hud__corner preview-hud__corner--br"></i>
    <span class="preview-hud__ruler"><i></i></span>
    <span class="preview-hud__scale"></span>
    <span class="preview-hud__meter"><i></i><i></i><i></i><i></i><b></b></span>
    <svg class="preview-hud__ring" viewBox="-100 -100 200 200">
      <circle r="92" class="preview-hud__dash" />
      <path d="M0 -100 V-90 M0 90 V100 M-100 0 H-90 M90 0 H100" class="preview-hud__ticks" />
    </svg>
  </div>
</template>
