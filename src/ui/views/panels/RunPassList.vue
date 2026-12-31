<script setup>
// A passes run laid out as a list (`layout: 'passList'`), under the run's
// head: a card with one pass in full (the next not yet over, or the one a
// row picked): its countdown, Rises, Highest, Sets, Lasts, Visible (or, for
// a pass judged by what it can image, Images it, Ground track, Sun, Highest,
// Sensor), then Path, Image and Open. Below it the searched window: a bar
// with a tick per pass, its scale, and the rows, whose click puts that pass
// in the card and shows its path. Satellite overhead pass has a row per pass by
// day; Imaging passes a row per satellite, its name first, coming up and
// recent, 20 at a time, which Group by can gather by constellation, operator
// or sensor type, each group a line that folds open. Text sizes and edges are Context's: labels as a
// card's section head, boxes as Context blocks, the countdown as a card's
// figures, the facts as a card's rows, the buttons as a card's Fly to and
// Pin, and the rows as a layer list's, on one grid so each column lines up
// on every row.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { formatNumber, t, tn } from '../../../i18n/index.js';
import { listedUntil, runText } from '../../../workflows/runText.js';
import { useRunsStore } from '../../stores/runs.js';
import { countdownText } from '../../contextTime.js';
import {
  barTicks,
  cardPassIndex,
  groupLabel as groupHeading,
  groupPasses,
  nowLabelLeft,
  imagesIt,
  passClock,
  passDays,
  passEntries,
  passFacts,
  passFigure,
  passCountText,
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
// It, Group by, the open groups and the rows shown are the store's, by run,
// so Back to the run after a pass's Open finds them as they were.
const view = computed(() =>
  store.listView(props.run.runId, () => ({
    picked: null,
    groupBy: null,
    opened: { upcoming: new Set(), recent: new Set() },
    shownIn: {},
    shown: { upcoming: PAGE, recent: PAGE },
  })),
);
const picked = computed({
  get: () => view.value.picked,
  set: (index) => {
    view.value.picked = index;
  },
});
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
// tn(), not t(): "Last"/"Next" agree with the hour count in some languages (as the news footer).
const nextH = (h) => tn(h, 'Next {hours} h', 'Next {hours} h', { hours: formatNumber(h) });
const windowLabel = computed(() => {
  const n = entries.value.length;
  if (bySatellite.value) {
    const back = Math.round((runMs.value - Date.parse(searched.value.from)) / 3_600_000);
    const ahead = Math.round((Date.parse(searched.value.to) - runMs.value) / 3_600_000);
    const last = tn(back, 'Last {hours} h', 'Last {hours} h', { hours: formatNumber(back) });
    if (back > 0 && ahead > 0) return t('{last} · {next}', { last, next: nextH(ahead) });
    return back > 0 ? last : nextH(ahead);
  }
  return capped.value
    ? tn(n, 'First {count} pass · until {time}', 'First {count} passes · until {time}', {
        count: formatNumber(n),
        time: listedUntil(entries.value.at(-1)?.item.window.from, searched.value.from),
      })
    : t('{window} · {passes}', { window: nextH(hours.value), passes: passCountText(n) });
});
const ticks = computed(() => barTicks(entries.value, bounds.value));
const past = computed(() => {
  const { fromMs, toMs } = bounds.value;
  return Math.min(100, Math.max(0, ((now.value - fromMs) / (toMs - fromMs)) * 100));
});
// Start, middle and end of the bar: the start's clock time and hours from it,
// or clock times when a capped list ends the bar early; with a row per
// satellite, hours from the run's time ("-24 h", "7:32 PM", "+24 h"), the
// middle then "now 7:32 PM" on the now line while the clock is in the window.
const scale = computed(() => {
  const { fromMs, toMs } = bounds.value;
  if (bySatellite.value) return [fromMs, (fromMs + toMs) / 2, toMs].map((ms) => scaleMark(ms, runMs.value));
  const start = passClock(isoAt(fromMs));
  if (capped.value) return [start, passClock(isoAt((fromMs + toMs) / 2)), passClock(isoAt(toMs))];
  return [start, t('+{n} h', { n: formatNumber(hours.value / 2) }), t('+{n} h', { n: formatNumber(hours.value) })];
});
// "now" moves with the clock, its label kept clear of the two ends' labels
// by their measured widths (before they are measured, centred no further out
// than 22% from either end); past the window the middle is the run's time
// again.
const scaleEl = ref(null);
const scaleSize = ref(null);
function measureScale() {
  const spans = scaleEl.value?.children;
  if (spans?.length !== 3) return;
  const width = (node) => node.getBoundingClientRect().width;
  const size = { width: width(scaleEl.value), start: width(spans[0]), label: width(spans[1]), end: width(spans[2]) };
  const was = scaleSize.value;
  if (!was || Object.keys(size).some((key) => size[key] !== was[key])) scaleSize.value = size;
}
const nowText = computed(() => t('now {time}', { time: passClock(isoAt(now.value)) }));
const nowMark = computed(() => {
  if (!(bySatellite.value && past.value > 0 && past.value < 100)) return null;
  const left = nowLabelLeft(past.value, scaleSize.value);
  return {
    text: nowText.value,
    at: left == null ? `${Math.round(Math.min(78, Math.max(22, past.value)) * 10) / 10}%` : `${Math.round(left)}px`,
  };
});
let scaleObserver = null;
watch(scaleEl, (el, old) => {
  if (old) scaleObserver?.unobserve(old);
  if (!el) return;
  if (!scaleObserver && typeof ResizeObserver === 'function') scaleObserver = new ResizeObserver(measureScale);
  scaleObserver?.observe(el);
});
// The labels' words change with the clock and the language.
watch(() => `${nowText.value} ${scale.value.join(' ')}`, measureScale, { flush: 'post' });
onBeforeUnmount(() => scaleObserver?.disconnect());
const days = computed(() => passDays(entries.value));
const several = computed(() => new Set(entries.value.map(({ item }) => runText(item.label))).size > 1);

// A row per satellite: coming up and recent, each 20 at a time by day, or,
// grouped, each group 20 at a time by day under its line.
const sectionLabel = (key, n) => {
  const values = { count: formatNumber(n) };
  return key === 'upcoming'
    ? tn(n, 'Coming up · {count} satellite', 'Coming up · {count} satellites', values)
    : tn(n, 'Recent · {count} satellite', 'Recent · {count} satellites', values);
};
const moreText = (count, total) => {
  const next = Math.min(PAGE, total - count);
  return next > 0
    ? tn(next, 'Show {count} more · {shown} of {total}', 'Show {count} more · {shown} of {total}', {
        count: formatNumber(next),
        shown: formatNumber(count),
        total: formatNumber(total),
      })
    : null;
};

// Group by: one choice for both sections (null: no groups). A group's line
// opens and folds it; on choosing, each section's soonest group is open.
const groupBy = computed({
  get: () => view.value.groupBy,
  set: (value) => {
    view.value.groupBy = value;
  },
});
const groupOptions = computed(() => [
  { value: null, label: t('None') },
  { value: 'constellation', label: t('Constellation') },
  { value: 'operator', label: t('Operator') },
  { value: 'type', label: t('Sensor type') },
]);
const groupLabel = computed(() => groupOptions.value.find((option) => option.value === groupBy.value).label);
const groupKey = (section, name) => `${section}\u0000${name ?? ''}`;
const groupsOf = (key, list) => groupPasses(list, groupBy.value, now.value);
// "12 · next in 2:16": the count, then when the group's lead pass comes (or
// came, in Recent or once all its passes are over), that time picked out.
function groupMeta(section, group) {
  const { item } = group.lead;
  const past = section === 'recent' || group.over;
  const when = past || !isUp(item) ? countdownText(now.value, ...span(item), { lead: false }) : t('up now');
  const values = { count: formatNumber(group.entries.length), when: '\u0000' };
  const [before, after = ''] = (past ? t('{count} · last {when}', values) : t('{count} · next {when}', values)).split('\u0000');
  return { before, when, after };
}
const sections = computed(() =>
  [
    ['upcoming', coming.value],
    ['recent', recent.value],
  ]
    .filter(([, list]) => list.length)
    .map(([key, list]) => {
      // Ungrouped, the section is one block with no line of its own.
      const count = Math.min(list.length, view.value.shown[key]);
      const blocks = groupBy.value
        ? groupsOf(key, list).map((group) => {
            const id = groupKey(key, group.name);
            const open = view.value.opened[key].has(id);
            const inGroup = Math.min(group.entries.length, view.value.shownIn[id] ?? PAGE);
            return {
              id,
              head: true,
              name: group.name ?? '',
              label: group.name == null ? t('Others') : groupHeading(groupBy.value, group.name),
              meta: groupMeta(key, group),
              open,
              days: open ? passDays(group.entries.slice(0, inGroup), { when: satelliteTime }) : [],
              more: open ? moreText(inGroup, group.entries.length) : null,
            };
          })
        : [
            {
              id: groupKey(key, null),
              head: false,
              open: true,
              days: passDays(list.slice(0, count), { when: satelliteTime }),
              more: moreText(count, list.length),
            },
          ];
      return { key, label: sectionLabel(key, list.length), blocks };
    }),
);
function showMore(section, block) {
  const { shownIn, shown } = view.value;
  if (block.head) shownIn[block.id] = (shownIn[block.id] ?? PAGE) + PAGE;
  else shown[section] += PAGE;
}
function toggleGroup(section, id) {
  const { opened } = view.value;
  if (opened[section].has(id)) opened[section].delete(id);
  else opened[section].add(id);
}

// The menu: under the section's Group by, shut by a choice, Escape or a
// click elsewhere. By keyboard, ArrowDown or ArrowUp on the pill opens it on
// the ticked option, arrows, Home and End move through it, and a choice or
// Escape takes focus back to the pill. Escape stops here, so the run's
// detail behind stays open.
const menuFor = ref(null);
const pillOf = (node) => node?.closest?.('.run-passes__group-by')?.querySelector?.('[data-run-group-by]');
function choose(value, event) {
  pillOf(event?.currentTarget)?.focus?.();
  menuFor.value = null;
  if (value === groupBy.value) return;
  groupBy.value = value;
  const { opened, shownIn } = view.value;
  for (const key of Object.keys(shownIn)) delete shownIn[key];
  if (!value) return;
  for (const [key, list] of [
    ['upcoming', coming.value],
    ['recent', recent.value],
  ]) {
    const first = list.length ? groupsOf(key, list)[0] : null;
    opened[key] = new Set(first ? [groupKey(key, first.name)] : []);
  }
}
const MENU_KEYS = new Set(['ArrowDown', 'ArrowUp', 'Home', 'End']);
async function onMenuKey(event, section) {
  const wrap = event.currentTarget;
  if (event.key === 'Escape') {
    if (menuFor.value !== section) return;
    event.preventDefault();
    event.stopPropagation();
    pillOf(wrap.firstElementChild)?.focus?.();
    menuFor.value = null;
    return;
  }
  if (!MENU_KEYS.has(event.key)) return;
  event.preventDefault();
  const options = () => [...wrap.querySelectorAll('[role="menuitemradio"]')];
  if (menuFor.value !== section) {
    menuFor.value = section;
    await nextTick();
    (options().find((el) => el.getAttribute('aria-checked') === 'true') ?? options()[0])?.focus?.();
    return;
  }
  const list = options();
  const at = list.indexOf(document.activeElement);
  const next =
    event.key === 'Home' ? 0 : event.key === 'End' ? list.length - 1 : (at + (event.key === 'ArrowUp' ? -1 : 1) + list.length) % list.length;
  list[at < 0 && event.key === 'ArrowUp' ? list.length - 1 : next]?.focus?.();
}
// Escape with focus elsewhere (a click that left it on the page) shuts it too.
function onDocKey(event) {
  if (event.key === 'Escape') menuFor.value = null;
}
function onDocPointer(event) {
  if (!event.target?.closest?.('[data-run-group-by], [data-run-group-menu]')) menuFor.value = null;
}
watch(menuFor, (open) => {
  const method = open ? 'addEventListener' : 'removeEventListener';
  document[method]('keydown', onDocKey);
  document[method]('pointerdown', onDocPointer);
});
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onDocKey);
  document.removeEventListener('pointerdown', onDocPointer);
});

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
            <dt>{{ fact.zone ? `${fact.label} · ${fact.zone}` : fact.label }}</dt>
            <dd dir="auto" :title="fact.key === 'visible' ? fact.value : null">{{ fact.value }}</dd>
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
            @click="store.open(card.open, run.runId)"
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
      <p ref="scaleEl" class="run-passes__scale">
        <span><bdi dir="ltr">{{ scale[0] }}</bdi></span
        ><span v-if="nowMark" class="run-passes__scale-now" data-run-scale-now :style="{ '--at': nowMark.at }"
          ><bdi dir="ltr">{{ nowMark.text }}</bdi></span
        ><span v-else><bdi dir="ltr">{{ scale[1] }}</bdi></span><span><bdi dir="ltr">{{ scale[2] }}</bdi></span>
      </p>
      <div v-if="bySatellite" class="nearby-lists run-passes__days">
        <div v-for="(part, sectionIndex) in sections" :key="part.key" class="run-passes__section" :data-run-section="part.key">
          <div class="run-passes__section-head">
            <p class="nearby-lists__head run-passes__section-label" data-run-section-label :title="part.label">{{ part.label }}</p>
            <div class="run-passes__group-by" @keydown="onMenuKey($event, part.key)">
              <UiButton
                variant="chip"
                size="compact"
                class="run-passes__group-pill"
                :class="{ 'ui-chip--selected': Boolean(groupBy) }"
                data-run-group-by
                aria-haspopup="menu"
                :aria-expanded="String(menuFor === part.key)"
                :aria-controls="menuFor === part.key ? `run-group-menu-${sectionIndex}` : undefined"
                :title="t('Group the satellites by')"
                @click="menuFor = menuFor === part.key ? null : part.key"
                >{{ groupBy ? groupLabel : t('Group by') }}<UiIcon name="arrow_drop_down" :size="null"
              /></UiButton>
              <div v-if="menuFor === part.key" :id="`run-group-menu-${sectionIndex}`" class="run-passes__group-menu" role="menu" data-run-group-menu data-owns-escape :aria-label="t('Group the satellites by')">
                <UiButton
                  v-for="option in groupOptions"
                  :key="option.value ?? 'none'"
                  class="run-passes__group-option"
                  role="menuitemradio"
                  :aria-checked="String(option.value === groupBy)"
                  @click="choose(option.value, $event)"
                  >{{ option.label }}<UiIcon v-if="option.value === groupBy" name="check_circle" :size="null"
                /></UiButton>
              </div>
            </div>
          </div>
          <template v-for="(block, blockIndex) in part.blocks" :key="block.id">
            <UiButton v-if="block.head" class="run-passes__group" :data-run-group="block.name" :aria-expanded="String(block.open)" :aria-controls="block.open ? `run-rows-${sectionIndex}-${blockIndex}` : undefined" @click="toggleGroup(part.key, block.id)">
              <span class="run-passes__group-name" dir="auto">{{ block.label }}</span>
              <span class="run-passes__group-meta"
                ><span>{{ block.meta.before }}<span class="run-passes__group-when">{{ block.meta.when }}</span>{{ block.meta.after }}</span
                ><UiIcon :name="block.open ? 'arrow_drop_down' : 'arrow_right'" :size="null"
              /></span>
            </UiButton>
            <div v-if="block.open" :id="`run-rows-${sectionIndex}-${blockIndex}`" class="run-passes__group-rows" :data-run-group-rows="block.head ? block.name : undefined">
              <div v-for="day in block.days" :key="day.key" class="nearby-lists__layer run-passes__day">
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
              <UiButton v-if="block.more" class="entity-card__action run-passes__more" data-run-more @click="showMore(part.key, block)">{{
                block.more
              }}</UiButton>
            </div>
          </template>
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
