<script setup>
// Recent Imagery's run in Context ▸ Runs: the layer's readout, which
// ContextView moves here while this shows (src/ui/imageryHost.js). Passes
// lead, then the compare modes and opacity; the hint and details fold under
// Details at the foot (the readout's own button, RecentImageryReadout.vue).
// While the run holds the map or is starting, the readout is the layer's. A
// kept run (restored after a reload, or let go of the map) shows the days it
// kept instead, read-only: it makes no search, and only a picture thumbnail
// is ever fetched.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { formatNumber, t } from '../../../i18n/index.js';
import { displayDay } from '../../../layers/recentImagery/display.js';
import { runImageryHost } from '../../imageryHost.js';
import RecentImageryCard from '../../recentImagery/RecentImageryCard.vue';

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

const kept = computed(() =>
  !holds.value && props.run.kept && props.run.keptView
    ? props.run.keptView
    : null,
);
// The days as the readout's cards, with no chips: nothing here changes the layer.
const cards = computed(() =>
  (kept.value?.days ?? []).map((day) => {
    const pct = Number.isFinite(day.cloud)
      ? Math.min(100, Math.max(0, Math.round(day.cloud)))
      : null;
    return {
      key: day.id,
      focused: false,
      pinned: day.id === kept.value.shownDayId,
      preview: false,
      onMap: day.id === kept.value.shownDayId,
      status: day.thumb ? 'present' : 'unknown',
      image: day.thumb ? { src: day.thumb, hidden: false } : null,
      placeholder: t('Checking'),
      flag: '',
      start: '',
      date: displayDay(day.date),
      sensor: '',
      sensorFull: '',
      cloud: pct === null ? t('cloud unknown') : t('{percent}% cloud', { percent: formatNumber(pct) }),
      cloudPct: pct,
      cloudFigure: pct === null ? '?' : `${pct}%`,
      chips: [],
      ariaLabel: displayDay(day.date),
    };
  }),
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
  <section
    v-else-if="kept"
    class="view-context__imagery run-imagery run-imagery--kept"
    data-context-section="recent-imagery"
    tabindex="-1"
    :aria-label="t('Recent imagery')"
  >
    <div class="ri-strip ri-kept-days">
      <RecentImageryCard v-for="card in cards" :key="card.key" :card="card" list />
    </div>
  </section>
</template>
