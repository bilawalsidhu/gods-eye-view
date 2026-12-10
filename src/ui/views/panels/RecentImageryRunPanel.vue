<script setup>
// Recent Imagery's run in Context ▸ Runs: the layer's readout, which
// ContextView moves here while this shows (src/ui/imageryHost.js). Passes
// lead, then the compare modes and opacity; the hint and details fold under
// one button at the foot. Shown only while the run holds the map or is starting: the readout
// is the layer's, so a run that let go of the map has nothing of its own.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import { runImageryHost } from '../../imageryHost.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';

const props = defineProps({
  run: { type: Object, required: true },
  place: { type: Object, default: null },
});

const host = ref(null);
const more = ref(false);
const holds = computed(
  () =>
    props.run.liveOn ||
    props.run.status === 'queued' ||
    props.run.status === 'running',
);

watch(host, (element, previous) => {
  if (element) runImageryHost.value = element;
  else if (previous && runImageryHost.value === previous)
    runImageryHost.value = null;
});
onBeforeUnmount(() => {
  if (host.value && runImageryHost.value === host.value)
    runImageryHost.value = null;
});
</script>

<template>
  <section
    v-if="holds"
    class="view-context__imagery run-imagery"
    data-context-section="recent-imagery"
    :class="{ 'is-open': more }"
    :aria-label="t('Recent imagery')"
  >
    <div ref="host" class="view-context__imagery-host"></div>
    <UiButton
      class="view-context__imagery-more context-fold-button"
      :aria-expanded="String(more)"
      @click="more = !more"
      >{{ t('Details') }}<UiIcon name="chevron_right" :size="null"
    /></UiButton>
  </section>
</template>
