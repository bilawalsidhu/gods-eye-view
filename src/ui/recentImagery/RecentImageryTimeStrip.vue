<script setup>
// The time strip of an hour of frames (weather satellites): every step of
// the hours listed, oldest left; a long tick at each UTC midnight, a short
// one at each hour; the open step marked. A step opens its hour at that
// minute; PLAY walks the steps once a second.
import { computed, ref } from 'vue';
import { t } from '../../i18n/index.js';
import UiButton from '../kit/UiButton.vue';
import UiIcon from '../kit/UiIcon.vue';

const props = defineProps({
  // { label, playing, steps: [{ key, minute, label, tick, current }] }
  time: { type: Object, required: true },
  onSetFrame: { type: Function, default: () => {} },
  onSetPlaying: { type: Function, default: () => {} },
});
const strip = ref(null);
// The open step, else the newest: the slider always has a value.
const current = computed(() => {
  const at = props.time.steps.findIndex((step) => step.current);
  return at < 0 ? props.time.steps.length - 1 : at;
});
function open(index) {
  const step = props.time.steps[index];
  if (step) props.onSetFrame(step.key, step.minute);
}
// The steps are the slider's marks, not buttons: a click opens one and puts
// focus on the slider, so the keys go on from the step clicked.
function pick(index) {
  open(index);
  strip.value?.focus();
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
      ><UiButton
        class="ri-label ri-time-play"
        @click="onSetPlaying(!time.playing)"
        ><UiIcon :name="time.playing ? 'pause' : 'play_arrow'" :size="14" />{{
          time.playing ? t('Pause') : t('Play')
        }}</UiButton
      ></div
    ><div
      ref="strip"
      class="ri-time-strip"
      role="slider"
      tabindex="0"
      :aria-label="t('Time of the picture')"
      aria-valuemin="0"
      :aria-valuemax="time.steps.length - 1"
      :aria-valuenow="current"
      :aria-valuetext="time.steps[current].label"
      @keydown="onKey"
      ><span
        v-for="(step, index) in time.steps"
        :key="`${step.key}:${step.minute}`"
        class="ri-time-step"
        :class="{ 'is-current': step.current }"
        :data-tick="step.tick || undefined"
        :title="step.label"
        @click="pick(index)"
      ></span></div
  ></section>
</template>
