<script setup>
import { storeToRefs } from 'pinia';
import { computed, onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue';
import { formatNumber, msg, t } from '../../../i18n/index.js';
import { useArStore } from '../../stores/ar.js';
import UiButton from '../../kit/UiButton.vue';
import UiSlider from '../../kit/UiSlider.js';

// The AR view's own screen (src/arView.js): the camera's video under the
// globe's canvas, one line saying what it waits for or why it could not
// start, the compass correction and the way out.
const ar = useArStore();
const { view } = storeToRefs(ar);
const active = computed(() => (view.value?.phase ?? 'off') !== 'off');
const open = computed(() => active.value || Boolean(view.value?.problem));
const TEXTS = {
  starting: msg('Allow the camera, motion sensors and location to look around'),
  compass: msg('Tip the phone towards the ground for a moment to find north'),
  motion: msg(
    'No motion sensors answered. Allow motion access for this site and try again.',
  ),
  camera: msg(
    'The camera is off or blocked. Allow camera access for this site and try again.',
  ),
  location: msg(
    'Your location is off or blocked. Allow location access for this site and try again.',
  ),
  empty: msg(
    'No layers are on. Exit and turn on flights or satellites to see them here.',
  ),
  failed: msg('The AR view could not start. Try again.'),
};
const text = computed(() => {
  const { problem, phase, empty } = view.value ?? {};
  const key = problem ?? (phase === 'on' && empty ? 'empty' : phase);
  return TEXTS[key] ? t(TEXTS[key]) : '';
});
// The stream is an object, not a URL, so it is set as a property.
const vStream = {
  mounted: (el, { value }) => (el.srcObject = value),
  updated(el, { value }) {
    if (el.srcObject !== value) el.srcObject = value;
  },
};
function onKeydown(event) {
  if (event.key !== 'Escape' || event.defaultPrevented || !open.value) return;
  event.preventDefault();
  ar.act('stop');
}
// The view hides the button that opened it, so focus goes in and back out.
const exit = useTemplateRef('exit');
watch(open, (shown) => {
  if (shown) exit.value?.$el.focus({ preventScroll: true });
  else if (document.activeElement === document.body)
    document.getElementById('ar-view-btn')?.focus({ preventScroll: true });
}, { flush: 'post' });
onMounted(() => document.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => document.removeEventListener('keydown', onKeydown));
</script>

<template>
  <video v-if="active && view.stream" id="ar-camera" v-stream="view.stream" autoplay muted playsinline aria-hidden="true"></video>
  <section v-if="open" id="ar-view" :aria-label="t('AR view')">
    <p role="status">{{ text }}</p>
    <label v-if="view.phase === 'on'">
      <span>{{ t('Line up with the compass') }}</span>
      <UiSlider min="-180" max="180" step="1" :model-value="view.correction" :aria-label="t('Line up with the compass')" @update:model-value="ar.act('correct', $event)" />
      <output>{{ formatNumber(Math.round(view.correction)) }}°</output>
    </label>
    <div>
      <UiButton v-if="view.problem" variant="action" size="large" @click="ar.act('start')">{{ t('Try again') }}</UiButton>
      <UiButton ref="exit" variant="action" size="large" @click="ar.act('stop')">{{ active ? t('Exit AR') : t('Close') }}</UiButton>
    </div>
  </section>
</template>
