<script setup>
// Recent Imagery's run in Context ▸ Runs: the layer's readout, which
// ContextView moves here while this shows (src/ui/imageryHost.js). Passes
// lead, then the compare modes and opacity; the hint and details fold under
// Details at the foot (the readout's own button, RecentImageryReadout.vue).
// While the run holds the map or is starting, the readout is the layer's. A
// kept run (restored after a reload, or one that has let go of the map) shows
// the days it kept instead, read-only: it makes no search, and the only
// network calls are the day pictures, asked for the page on screen the way
// the layer asks.
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { formatNumber, msg, t } from '../../../i18n/index.js';
import { imageryExtensions } from '../../../data/imageryExtensions.js';
import { displayDay } from '../../../layers/recentImagery/display.js';
import {
  defaultDisplay,
  displayFor,
  displaysFor,
} from '../../../layers/recentImagery/displays.js';
import { withinMaxCloud } from '../../../layers/recentImagery/model.js';
import { createThumbnailLoader } from '../../../layers/recentImagery/thumbnails.js';
import { keptThumbnailRequest, runImageryHost } from '../../imageryHost.js';
import ContextListCard, {
  listCardMemory,
} from '../../kit/ContextListCard.vue';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import UiSegmented from '../../kit/UiSegmented.vue';
import RecentImageryCard from '../../recentImagery/RecentImageryCard.vue';
import {
  cloudHiddenWords,
  dayView,
  dayViewOptions,
  pageWords as pageRange,
  setDayView,
} from '../../recentImagery/dayView.js';
import {
  PLACEHOLDERS,
  dayCardCloud,
  dayCardLabel,
  satelliteName,
  sensorLine,
} from '../../recentImagery.js';
import CityFilterChips from './CityFilterChips.vue';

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
// URLs are revoked when the panel goes, and a panel reused for another run
// starts over: one run never shows another's pictures.
const OPTICAL = msg('Optical');
const PAGE_SIZE = 6;
const page = computed(() =>
  listCardMemory(`recent-imagery-kept-${props.run.runId}`, PAGE_SIZE),
);
// The satellite chip chosen ('' is All) filters the kept days here only: the
// layer is not involved. Chips show when the days came from two or more.
const satelliteIds = computed(() => [
  ...new Set((kept.value?.days ?? []).flatMap((day) => day.candidate?.satellites ?? [])),
]);
const satelliteNames = computed(() => satelliteIds.value.map(satelliteName));
// It starts on the satellite the run's list was filtered by, where it has a chip.
const keptSatellite = () => {
  const id = kept.value?.satellite;
  return satelliteNames.value.length > 1 && satelliteIds.value.includes(id)
    ? satelliteName(id)
    : '';
};
const satellite = ref(keptSatellite());
const satelliteDays = computed(() => {
  const days = kept.value?.days ?? [];
  if (!satellite.value) return days;
  return days.filter((day) =>
    (day.candidate?.satellites ?? []).some(
      (id) => satelliteName(id) === satellite.value,
    ),
  );
});
// The run's Max cloud then hides days as the live list does: the day that
// was shown stays, as a pin does there.
const shownDays = computed(() =>
  satelliteDays.value.filter(
    (day) =>
      day.id === kept.value.shownDayId ||
      withinMaxCloud(day.candidate, kept.value.maxCloud),
  ),
);
// The Days heading as the live readout words it: calendar days (two
// products on one day are one), and the days Max cloud hides whole.
const dayCount = computed(
  () => new Set(shownDays.value.map((day) => day.date)).size,
);
const cloudHidden = computed(() => {
  const listed = new Set(shownDays.value.map((day) => day.date));
  const hidden = new Set(
    satelliteDays.value
      .map((day) => day.date)
      .filter((date) => !listed.has(date)),
  );
  return cloudHiddenWords({
    days: dayCount.value,
    cloudHiddenDays: hidden.size,
    maxCloud: kept.value?.maxCloud,
  });
});
const daysLabel = computed(() =>
  cloudHidden.value
    ? t('Days')
    : t('Days · {n}', { n: formatNumber(dayCount.value) }),
);
const pageWords = (pager) => pageRange(pager, dayCount.value);
function chooseSatellite(name) {
  satellite.value = name;
  page.value.page = 0;
}
const dayViewChoices = computed(dayViewOptions);
const pictures = reactive({});
let loader = null;
function dropPictures() {
  loader?.destroy();
  loader = null;
  for (const key of Object.keys(pictures)) delete pictures[key];
}
function loadPage() {
  const view = kept.value;
  const request = keptThumbnailRequest.value;
  if (!view?.scene || typeof request !== 'function') return;
  if (!loader) {
    const mine = createThumbnailLoader({ requestThumbnail: request });
    mine.subscribe((key) => {
      if (loader === mine) pictures[key] = mine.get(key);
    });
    loader = mine;
  }
  const last = Math.max(0, Math.ceil(shownDays.value.length / PAGE_SIZE) - 1);
  const first = Math.min(page.value.page, last) * PAGE_SIZE;
  const visible = shownDays.value
    .slice(first, first + PAGE_SIZE)
    .filter((day) => day.candidate);
  // Pages left behind give up their requests first, as the layer's do.
  loader.retain(visible.map((day) => day.candidate.key));
  for (const day of visible) loader.request(day.candidate, view.scene, 0);
}
// The area as words: every record update (Show, Hide, a rename) brings a new
// copy of the same kept view, which must not start the pictures over.
const sceneKey = computed(() => {
  const scene = kept.value?.scene;
  return scene
    ? [scene.west, scene.south, scene.east, scene.north].join(',')
    : '';
});
// Another run, another area or another request starts the pictures over and
// asks for the page on screen again; no kept readout at all drops them. The
// request is read in a getter: Vue calls back for a shallow ref given as a
// source on every record update, even with nothing changed.
watch(
  [() => props.run.runId, sceneKey, () => keptThumbnailRequest.value],
  () => {
    satellite.value = keptSatellite();
    dropPictures();
    if (kept.value) loadPage();
  },
  { flush: 'sync' },
);
watch(
  [kept, shownDays, () => page.value.page, keptThumbnailRequest],
  () => {
    if (!kept.value) dropPictures();
    else loadPage();
  },
  { immediate: true },
);
onBeforeUnmount(dropPictures);

// The days as the readout's cards, with no SHOW chips: nothing here changes
// the layer. Words come from the helpers the live card uses.
const cards = computed(() =>
  shownDays.value.map((day) => {
    const picture = pictures[day.id];
    const candidate = { ...(day.candidate ?? {}), thumbnail: picture };
    const shown = picture?.status === 'present' && Boolean(picture.objectUrl);
    const status = picture?.status ?? 'unknown';
    // Only the area's outline is on the map: the day shown is history.
    const shownLastVisit = day.id === kept.value.shownDayId;
    const figures = dayCardCloud(candidate);
    const date = displayDay(day.date);
    return {
      key: day.id,
      focused: false,
      pinned: shownLastVisit,
      preview: false,
      onMap: false,
      shownLastVisit,
      status,
      image: shown ? { src: picture.objectUrl, hidden: false } : null,
      placeholder: PLACEHOLDERS[status]
        ? t(PLACEHOLDERS[status])
        : t('Checking'),
      flag: '',
      start: '',
      date,
      sensor: sensorLine(candidate, { short: true }),
      sensorFull: sensorLine(candidate),
      cloud: figures.cloud,
      cloudPct: figures.cloudPct,
      cloudFigure: figures.cloudFigure,
      chips: [],
      ariaLabel: dayCardLabel(candidate, date, figures, [
        shownLastVisit ? t('shown last visit') : '',
      ]),
    };
  }),
);
// The kind and look the run was left on, as the live readout names them:
// the kind only where kinds are registered, the look where the kind has any.
const lookText = computed(() => {
  const view = kept.value;
  if (!view) return '';
  const kind = view.kind ?? 'optical';
  const labels = imageryExtensions().kindLabels;
  const kindName = imageryExtensions().kinds.length
    ? t(kind === 'optical' ? OPTICAL : (labels[kind] ?? kind))
    : '';
  const look = displaysFor(kind).length
    ? (displayFor(view.preset) ?? defaultDisplay(kind))
    : null;
  return [kindName, look ? t(look.label) : ''].filter(Boolean).join(' · ');
});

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
    <div class="recent-imagery-readout" :data-day-view="dayView">
      <ContextListCard
        :id="`recent-imagery-kept-${run.runId}`"
        :key="run.runId"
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
          ><p v-if="satelliteNames.length > 1" class="ri-label">{{
            t('Satellites')
          }}</p
          ><CityFilterChips
            v-if="satelliteNames.length > 1"
            class="ri-satellites ri-satellites--wrap"
            wrap
            :cities="satelliteNames"
            :model-value="satellite"
            :label="t('Satellite')"
            @update:model-value="chooseSatellite"
          /><div class="ri-days-head"
            ><p class="ri-label"
              >{{ daysLabel
              }}<template v-if="pager.paged">
                · <span data-list-range>{{ pageWords(pager) }}</span></template
              ></p
            ><UiSegmented
              class="ri-day-view"
              keyboard="arrows"
              :label="t('Show days as')"
              :options="dayViewChoices"
              :model-value="dayView"
              @update:model-value="setDayView" /><nav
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
                ><UiIcon name="chevron_right" :size="null" /></UiButton></nav></div
          ><p v-if="cloudHidden" class="ri-label ri-label__filtered ri-days-hidden"
            ><span class="ri-label__part">{{ cloudHidden[0] }}</span> ·
            <span class="ri-label__part">{{ cloudHidden[1] }}</span></p
          ></template
        ><template #row="{ item }"
          ><RecentImageryCard
            :card="item"
            :list="dayView === 'list'"
            read-only /></template
        ></ContextListCard>
    </div>
  </section>
</template>
