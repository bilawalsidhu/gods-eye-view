<script setup>
// The time strip of an hour of frames (weather satellites): every step of
// the hours listed, oldest left; a long tick at each UTC midnight, a short
// one at each hour; the open step marked. A step opens its hour at that
// minute; PLAY walks the steps once a second.
import { computed } from 'vue';
import { t } from '../../i18n/index.js';

const props = defineProps({
  // { label, playing, steps: [{ key, minute, label, tick, current }] }
  time: { type: Object, required: true },
  onSetFrame: { type: Function, default: () => {} },
  onSetPlaying: { type: Function, default: () => {} },
});
const current = computed(() =>
  props.time.steps.findIndex((step) => step.current),
);
function open(index) {
  const step = props.time.steps[index];
  if (step) props.onSetFrame(step.key, step.minute);
}
function onKey(event) {
  const moves = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 };
  const last = props.time.steps.length - 1;
  let next = null;
  if (event.key in moves)
    next = Math.min(last, Math.max(0, current.value + moves[event.key]));
  else if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = last;
  if (next === null) return;
  event.preventDefault();
  open(next);
}
</script>

<template>
  <section class="ri-block ri-time" :aria-label="t('Time of the picture')"
    ><div class="ri-time-head"
      ><p class="ri-label">{{ time.label }}</p
      ><button
        type="button"
        class="ri-label ri-time-play"
        :aria-pressed="time.playing ? 'true' : 'false'"
        @click="onSetPlaying(!time.playing)"
        >{{ time.playing ? `❚❚ ${t('Pause')}` : `▶ ${t('Play')}` }}</button
      ></div
    ><div
      class="ri-time-strip"
      role="slider"
      tabindex="0"
      :aria-label="t('Time of the picture')"
      aria-valuemin="0"
      :aria-valuemax="time.steps.length - 1"
      :aria-valuenow="current < 0 ? undefined : current"
      :aria-valuetext="current < 0 ? undefined : time.steps[current].label"
      @keydown="onKey"
      ><button
        v-for="(step, index) in time.steps"
        :key="`${step.key}:${step.minute}`"
        type="button"
        tabindex="-1"
        class="ri-time-step"
        :class="{ 'is-current': step.current }"
        :data-tick="step.tick || undefined"
        :aria-label="step.label"
        :title="step.label"
        @click="open(index)"
      ></button></div
  ></section>
</template>
