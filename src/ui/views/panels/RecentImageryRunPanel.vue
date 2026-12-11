<script setup>
// Recent Imagery's run in Context ▸ Runs: the layer's readout, which
// ContextView moves here while this shows (src/ui/imageryHost.js). Passes
// lead, then the compare modes and opacity; the hint and details fold under
// Details at the foot (the readout's own button, RecentImageryReadout.vue).
// Shown only while the run holds the map or is starting: the readout is the
// layer's, so a run that let go of the map has nothing of its own.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import { runImageryHost } from '../../imageryHost.js';

const props = defineProps({
  run: { type: Object, required: true },
  place: { type: Object, default: null },
});

const host = ref(null);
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
    tabindex="-1"
    :aria-label="t('Recent imagery')"
  >
    <div ref="host" class="view-context__imagery-host"></div>
  </section>
</template>
