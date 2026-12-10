<script setup>
// A passes run laid out as a list (`layout: 'passList'`), under the run's
// head: a card with one pass in full (the next not yet over, or the one a
// row picked): its countdown, Rises, Highest, Sets, Lasts, Visible (or, for
// a pass judged by what it can image, Images it, Ground track, Sun, Highest,
// Sensor), then Path, Image and Open. Below it the searched window: a bar
// with a tick per pass, its scale, and the rows, whose click puts that pass
// in the card and shows its path. Next pass of a satellite has a row per pass by
// day; Imaging passes a row per satellite, its name first, coming up and
// recent, 20 at a time. Text sizes and edges are Context's: labels as a
// card's section head, boxes as Context blocks, the countdown as a card's
// figures, the facts as a card's rows, the buttons as a card's Fly to and
// Pin, and the rows as a layer list's, on one grid so each column lines up
// on every row.
import { computed, reactive, ref } from 'vue';
import { formatNumber, t, tn } from '../../../i18n/index.js';
import { listedUntil, runText } from '../../../workflows/runText.js';
import { useRunsStore } from '../../stores/runs.js';
import { countdownText } from '../../contextTime.js';
import {
  barTicks,
  cardPassIndex,
  imagesIt,
  passClock,
  passDays,
  passEntries,
  passFacts,
  passFigure,
  perSatellite,
  satelliteLine,
  satelliteTime,
  scaleMark,
  windowSpan,
} from '../../passList.js';
import { useNow } from '../../useNow.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import EntityMark from './EntityMark.vue';

const props = defineProps({ run: { type: Object, required: true } });
const store = useRunsStore();

// Satellites a section shows at first, and how many more each click adds.
const PAGE = 20;

const coming = computed(() => passEntries(props.run, 'upcoming'));
const recent = computed(() => passEntries(props.run, 'recent'));
const entries = computed(() => [...coming.value, ...recent.value]);
// A row per satellite (Imaging passes) rather than per pass.
const bySatellite = computed(() => perSatellite(entries.value));
const now = useNow(1000, () => entries.value.length > 0);
// The searched window, `{from, to}` (ISO; `now` too with hours back), from
// the tool's answer.
const searched = computed(() => props.run.data?.window ?? { from: null, to: null });

// The pass in the card: a row's pick, else the next not over, else, with
// nothing coming at all, the newest recent one.
const picked = ref(null);
const cardIndex = computed(
  () =>
    cardPassIndex(entries.value, now.value, picked.value) ??
    (coming.value.length ? null : (recent.value[0]?.index ?? null)),
);
const card = computed(() => (cardIndex.value == null ? null : props.run.evidence[cardIndex.value]));
const position = computed(() => entries.value.findIndex((entry) => entry.index === cardIndex.value));
const name = computed(() => runText(card.value?.label));
const span = (item) => [Date.parse(item.window.from), Date.parse(item.window.to)];
const isUp = (item) => {
  const [from, to] = span(item);
  return from <= now.value && now.value <= to;
};
const isOver = (item) => span(item)[1] < now.value;
const wholeWindow = computed(() => Boolean(card.value?.pass.before && card.value?.pass.after));
const cardUp = computed(() => Boolean(card.value) && isUp(card.value));
const label = computed(() => {
  if (card.value?.section === 'recent') return t('Recent pass · {name}', { name: name.value });
  // A row picked: its place in the list (with a row per satellite, among
  // those coming up), whether or not it is the next.
  if (picked.value != null && picked.value === cardIndex.value)
    return t('Pass {i} of {n} · {name}', {
      i: formatNumber(position.value + 1),
      n: formatNumber((bySatellite.value ? coming.value : entries.value).length),
      name: name.value,
    });
  if (cardUp.value) return t('Pass under way · {name}', { name: name.value });
  return imagesIt(card.value)
    ? t('Next pass that can image it · {name}', { name: name.value })
    : t('Next pass · {name}', { name: name.value });
});
const countdown = computed(() =>
  wholeWindow.value ? t('In view the whole window') : countdownText(now.value, ...span(card.value)),
);
const facts = computed(() => (card.value ? passFacts(card.value, searched.value) : []));
const hasPath = (item) => Array.isArray(item?.track) && item.track.length > 1;

// The window: its label, bar, scale and rows.
const capped = computed(() => Boolean(props.run.data?.capped));
const bounds = computed(() => windowSpan(props.run, entries.value));
const hours = computed(() => Math.round((Date.parse(searched.value.to) - Date.parse(searched.value.from)) / 3_600_000));
// When the run was, for a window that also looks back (Imaging passes).
const runMs = computed(() => Date.parse(searched.value.now ?? searched.value.from));
const isoAt = (ms) => new Date(ms).toISOString();
const windowLabel = computed(() => {
  const n = entries.value.length;
  if (bySatellite.value) {
    const back = Math.round((runMs.value - Date.parse(searched.value.from)) / 3_600_000);
    const ahead = Math.round((Date.parse(searched.value.to) - runMs.value) / 3_600_000);
    if (back > 0 && ahead > 0)
      return t('Last {back} h and next {ahead} h', { back: formatNumber(back), ahead: formatNumber(ahead) });
    // As the news feed's window: every hour count a plural.
    return back > 0
      ? tn(back, 'Last {hours} h', 'Last {hours} h', { hours: formatNumber(back) })
      : tn(ahead, 'Next {hours} h', 'Next {hours} h', { hours: formatNumber(ahead) });
  }
  return capped.value
    ? tn(n, 'First {count} pass · until {time}', 'First {count} passes · until {time}', {
        count: formatNumber(n),
        time: listedUntil(entries.value.at(-1)?.item.window.from, searched.value.from),
      })
    : tn(n, 'Next {hours} hours · {count} pass', 'Next {hours} hours · {count} passes', {
        count: formatNumber(n),
        hours: formatNumber(hours.value),
      });
});
const ticks = computed(() => barTicks(entries.value, bounds.value));
const past = computed(() => {
  const { fromMs, toMs } = bounds.value;
  return Math.min(100, Math.max(0, ((now.value - fromMs) / (toMs - fromMs)) * 100));
});
// Start, middle and end of the bar: the start's clock time and hours from it,
// or clock times when a capped list ends the bar early; with a row per
// satellite, hours from the run's time ("-24 h", "7:32 PM", "+24 h").
const scale = computed(() => {
  const { fromMs, toMs } = bounds.value;
  if (bySatellite.value) return [fromMs, (fromMs + toMs) / 2, toMs].map((ms) => scaleMark(ms, runMs.value));
  const start = passClock(isoAt(fromMs));
  if (capped.value) return [start, passClock(isoAt((fromMs + toMs) / 2)), passClock(isoAt(toMs))];
  return [start, t('+{n} h', { n: formatNumber(hours.value / 2) }), t('+{n} h', { n: formatNumber(hours.value) })];
});
const days = computed(() => passDays(entries.value));
const several = computed(() => new Set(entries.value.map(({ item }) => runText(item.label))).size > 1);

// A row per satellite: coming up and recent, each 20 at a time by day.
const shown = reactive({ upcoming: PAGE, recent: PAGE });
const sectionLabel = (key, n) => {
  const values = { count: formatNumber(n) };
  return key === 'upcoming'
    ? tn(n, 'Coming up · {count} satellite', 'Coming up · {count} satellites', values)
    : tn(n, 'Recent · {count} satellite', 'Recent · {count} satellites', values);
};
const sections = computed(() =>
  [
    ['upcoming', coming.value],
    ['recent', recent.value],
  ]
    .filter(([, list]) => list.length)
    .map(([key, list]) => {
      const count = Math.min(list.length, shown[key]);
      const next = Math.min(PAGE, list.length - count);
      return {
        key,
        label: sectionLabel(key, list.length),
        days: passDays(list.slice(0, count), { when: satelliteTime }),
        more:
          next > 0
            ? tn(next, 'Show {count} more · {shown} of {total}', 'Show {count} more · {shown} of {total}', {
                count: formatNumber(next),
                shown: formatNumber(count),
                total: formatNumber(list.length),
              })
            : null,
      };
    }),
);
const showMore = (key) => {
  shown[key] += PAGE;
};

// A row's click puts its pass in the card and shows its path; a path that
// is already on the map stays (showPath on the shown one would hide it),
// and one Hide on map took off is drawn again.
function pick(index) {
  picked.value = index;
  if (!(props.run.pathShown === index && props.run.artifactsShown) && hasPath(props.run.evidence[index])) store.showPath(props.run.runId, index);
}
</script>

<template>
  <section v-if="entries.length" class="run-passes" data-run-passes :aria-label="t('Passes')">
    <template v-if="card">
      <h5 class="drawn-shape-workflows__head run-passes__label" data-run-pass-label>{{ label }}</h5>
      <div class="view-context__block run-passes__box" data-run-pass-card>
        <p class="run-passes__figure" :class="{ 'run-passes__figure--now': cardUp }" data-run-pass-countdown>{{ countdown }}</p>
        <dl class="mission-card__rows run-passes__facts">
          <div v-for="fact in facts" :key="fact.key" class="mission-card__row" :data-fact="fact.key">
            <dt>{{ fact.label }}</dt>
            <dd dir="auto">{{ fact.value }}</dd>
          </div>
        </dl>
        <div class="run-passes__actions">
          <UiButton
            v-if="hasPath(card)"
            class="entity-card__action"
            data-run-action="path"
            :pressed="run.pathShown === cardIndex && Boolean(run.artifactsShown)"
            :title="t('Show the path of {name}', { name })"
            @click="store.showPath(run.runId, cardIndex)"
            ><UiIcon name="timeline" :size="14" />{{ t('Path') }}</UiButton
          >
          <UiButton
            v-if="card.imagery"
            class="entity-card__action"
            data-run-action="image"
            :title="t('Show the image {name} took on {day} in Recent Imagery', { name, day: card.imagery.day })"
            @click="store.showImagery(run.runId, cardIndex)"
            ><UiIcon name="photo_camera" :size="14" />{{ t('Image') }}</UiButton
          >
          <UiButton
            v-if="card.open"
            class="entity-card__action"
            data-run-action="open"
            :title="t('Open {name}', { name })"
            @click="store.open(card.open)"
            ><UiIcon name="open_in_new" :size="14" />{{ t('Open') }}</UiButton
          >
        </div>
      </div>
    </template>
    <p v-else class="view-context__block run-passes__over" data-run-passes-over>
      {{ capped ? t('All listed passes are over') : t('All passes in this window are over') }}
    </p>
    <h5 class="drawn-shape-workflows__head run-passes__label" data-run-window-label>{{ windowLabel }}</h5>
    <div class="view-context__block run-passes__box" data-run-window>
      <div class="run-passes__bar" aria-hidden="true">
        <span class="run-passes__past" :style="{ width: `${past}%` }"></span>
        <span
          v-for="tick in ticks"
          :key="tick.index"
          class="run-passes__tick"
          :class="{ 'run-passes__tick--now': isUp(run.evidence[tick.index]) }"
          :style="{ insetInlineStart: `${tick.start}%`, width: `${tick.width}%` }"
        ></span>
        <span v-if="bySatellite && past > 0 && past < 100" class="run-passes__now" :style="{ insetInlineStart: `${past}%` }"></span>
      </div>
      <p class="run-passes__scale">
        <span><bdi dir="ltr">{{ scale[0] }}</bdi></span><span><bdi dir="ltr">{{ scale[1] }}</bdi></span
        ><span><bdi dir="ltr">{{ scale[2] }}</bdi></span>
      </p>
      <div v-if="bySatellite" class="nearby-lists run-passes__days">
        <div v-for="part in sections" :key="part.key" class="run-passes__section" :data-run-section="part.key">
          <p class="nearby-lists__head run-passes__section-label" data-run-section-label>{{ part.label }}</p>
          <div v-for="day in part.days" :key="day.key" class="nearby-lists__layer run-passes__day">
            <p class="nearby-lists__head run-passes__day-label">{{ day.label }}</p>
            <ul class="run-passes__rows">
              <li v-for="{ item, index } in day.entries" :key="index" :class="{ 'nearby-lists__row--nearest': index === cardIndex }">
                <UiButton
                  class="run-passes__row run-passes__row--satellite"
                  :data-run-pass-row="index"
                  :aria-current="index === cardIndex ? 'true' : undefined"
                  @click="pick(index)"
                >
                  <EntityMark class="nearby-lists__mark" layer="satellites" icon="satellite_alt" :size="16" />
                  <span class="nearby-lists__name run-passes__name" dir="auto">{{ runText(item.label) }}</span>
                  <span
                    class="nearby-lists__estimate run-passes__left"
                    :class="{ 'run-passes__left--now': isUp(item), 'run-passes__left--past': isOver(item) }"
                    >{{ countdownText(now, ...span(item), { lead: false }) }}</span
                  >
                  <span class="run-passes__satellite run-passes__line" dir="auto"
                    >{{ satelliteLine(item)
                    }}<span
                      v-if="item.imagery"
                      class="run-passes__image"
                      data-run-pass-image
                      role="img"
                      :aria-label="t('Recent Imagery has its picture of that day')"
                      :title="t('Recent Imagery has its picture of that day')"
                      ><UiIcon name="photo_camera" :size="11" /></span
                  ></span>
                </UiButton>
              </li>
            </ul>
          </div>
          <UiButton v-if="part.more" class="entity-card__action run-passes__more" data-run-more @click="showMore(part.key)">{{
            part.more
          }}</UiButton>
        </div>
      </div>
      <div v-else class="nearby-lists run-passes__days">
        <div v-for="day in days" :key="day.key" class="nearby-lists__layer run-passes__day">
          <p class="nearby-lists__head run-passes__day-label">{{ day.label }}</p>
          <ul class="run-passes__rows">
            <li v-for="{ item, index } in day.entries" :key="index" :class="{ 'nearby-lists__row--nearest': index === cardIndex }">
              <UiButton
                class="run-passes__row"
                :data-run-pass-row="index"
                :aria-current="index === cardIndex ? 'true' : undefined"
                @click="pick(index)"
              >
                <EntityMark class="nearby-lists__mark" layer="satellites" icon="satellite_alt" :size="16" />
                <span class="nearby-lists__name run-passes__time" dir="auto">{{ passClock(item.window.from) }}</span>
                <span class="nearby-lists__meta">{{ passFigure(item) }}</span>
                <span
                  class="nearby-lists__estimate run-passes__left"
                  :class="{ 'run-passes__left--now': isUp(item), 'run-passes__left--past': isOver(item) }"
                  >{{ countdownText(now, ...span(item), { lead: false }) }}</span
                >
                <span v-if="several" class="run-passes__satellite" dir="auto">{{ runText(item.label) }}</span>
              </UiButton>
            </li>
          </ul>
        </div>
      </div>
    </div>
  </section>
</template>
