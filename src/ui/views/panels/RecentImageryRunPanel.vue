<script setup>
// Recent Imagery's run in Context ▸ Runs: the layer's readout, which
// ContextView moves here while this shows (src/ui/imageryHost.js). Passes
// lead, then the compare modes and opacity; the hint and details fold under
// Details at the foot (the readout's own button, RecentImageryReadout.vue).
// While the run holds the map or is starting, the readout is the layer's. A
// kept run (restored after a reload, or let go of the map) shows the days it
// kept instead, read-only: it makes no search, and the only network calls are
// the day pictures, asked for the page on screen the way the layer asks.
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { formatNumber, t } from '../../../i18n/index.js';
import { displayDay } from '../../../layers/recentImagery/display.js';
import { createThumbnailLoader } from '../../../layers/recentImagery/thumbnails.js';
import { keptThumbnailRequest, runImageryHost } from '../../imageryHost.js';
import ContextListCard, {
  listCardMemory,
} from '../../kit/ContextListCard.vue';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import RecentImageryCard from '../../recentImagery/RecentImageryCard.vue';
import { sensorLine } from '../../recentImagery.js';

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

// Day pictures: the layer's loader over the layer's own request. Its object
// URLs are revoked when the panel goes.
const PAGE_SIZE = 6;
const page = listCardMemory('recent-imagery-kept', PAGE_SIZE);
const pictures = reactive({});
let loader = null;
function loadPage() {
  const view = kept.value;
  const request = keptThumbnailRequest.value;
  if (!view?.scene || typeof request !== 'function') return;
  if (!loader) {
    loader = createThumbnailLoader({ requestThumbnail: request });
    loader.subscribe((key) => {
      pictures[key] = loader.get(key);
    });
  }
  const last = Math.max(0, Math.ceil(view.days.length / PAGE_SIZE) - 1);
  const first = Math.min(page.page, last) * PAGE_SIZE;
  for (const day of view.days.slice(first, first + PAGE_SIZE))
    if (day.candidate) loader.request(day.candidate, view.scene, 0);
}
watch([kept, () => page.page, keptThumbnailRequest], loadPage, {
  immediate: true,
});
onBeforeUnmount(() => {
  loader?.destroy();
  loader = null;
});

const PLACEHOLDERS = { empty: 'No imagery', error: 'Unavailable' };
// The days as the readout's cards, with no chips: nothing here changes the layer.
const cards = computed(() =>
  (kept.value?.days ?? []).map((day) => {
    const pct = Number.isFinite(day.cloud)
      ? Math.min(100, Math.max(0, Math.round(day.cloud)))
      : null;
    const picture = pictures[day.id];
    const shown = picture?.status === 'present' && Boolean(picture.objectUrl);
    const status = picture?.status ?? 'unknown';
    const onMap = day.id === kept.value.shownDayId;
    return {
      key: day.id,
      focused: false,
      pinned: onMap,
      preview: false,
      onMap,
      status,
      image: shown ? { src: picture.objectUrl, hidden: false } : null,
      placeholder: PLACEHOLDERS[status]
        ? t(PLACEHOLDERS[status])
        : t('Checking'),
      flag: '',
      start: '',
      date: displayDay(day.date),
      sensor: day.candidate ? sensorLine(day.candidate, { short: true }) : '',
      sensorFull: day.candidate ? sensorLine(day.candidate) : '',
      cloud:
        pct === null
          ? t('cloud unknown')
          : t('{percent}% cloud', { percent: formatNumber(pct) }),
      cloudPct: pct,
      cloudFigure: pct === null ? '?' : `${pct}%`,
      chips: [],
      ariaLabel: displayDay(day.date),
    };
  }),
);
// The kind and look the run was left on, as plain text.
const lookText = computed(() =>
  [kept.value?.kind, kept.value?.preset].filter(Boolean).join(' · '),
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
    <div class="recent-imagery-readout" data-day-view="pictures">
      <ContextListCard
        id="recent-imagery-kept"
        class="ri-block ri-strip"
        :title="t('Recent imagery')"
        icon="satellite_alt"
        :items="cards"
        :item-key="(card) => card.key"
        state="ready"
        :row-button="false"
        :page-size="PAGE_SIZE"
        hide-head
        pager-in-filter
        ><template #filter="{ pager, turn }"
          ><p v-if="lookText" class="ri-label ri-kept-look">{{ lookText }}</p
          ><div class="ri-days-head"
            ><p class="ri-label">{{
              t('Days · {n}', { n: formatNumber(cards.length) })
            }}</p
            ><nav
              v-if="pager.paged"
              class="context-list-card__pager ri-days-pager"
              :aria-label="t('Pages')"
              ><UiButton
                class="context-list-card__page-button"
                data-list-previous
                :label="t('Previous')"
                :aria-disabled="String(pager.atStart)"
                @click="turn(-1)"
                ><UiIcon name="chevron_left" :size="null" /></UiButton
              ><UiButton
                class="context-list-card__page-button"
                data-list-next
                :label="t('Next')"
                :aria-disabled="String(pager.atEnd)"
                @click="turn(1)"
                ><UiIcon name="chevron_right" :size="null" /></UiButton></nav></div></template
        ><template #row="{ item }"
          ><RecentImageryCard :card="item" /></template
        ></ContextListCard>
    </div>
  </section>
</template>
