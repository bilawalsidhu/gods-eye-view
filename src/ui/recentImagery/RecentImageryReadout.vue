<script setup>
import { computed, ref } from 'vue';
import { formatNumber, t } from '../../i18n/index.js';
import ContextListCard from '../kit/ContextListCard.vue';
import CityFilterChips from '../views/panels/CityFilterChips.vue';
import UiButton from '../kit/UiButton.vue';
import UiIcon from '../kit/UiIcon.vue';
import UiCloseButton from '../kit/UiCloseButton.vue';
import UiSegmented from '../kit/UiSegmented.vue';
import RailCardBlocks from '../rail/RailCardBlocks.vue';
import RailCards from '../rail/RailCards.vue';
import RecentImageryCard from './RecentImageryCard.vue';
import ShowPicker from './ShowPicker.vue';
import RecentImageryTimeStrip from './RecentImageryTimeStrip.vue';
import { RI_BUTTON_LABELS } from './buttonLabels.js';
import UiSlider from '../kit/UiSlider.js';

// Every block exists from the start, in its final order. The owner computes
// the view and listens on the root; a mode choice calls `onSetMode`.
const props = defineProps({
  view: { type: Object, required: true },
  modes: { type: Array, required: true },
  onOpenDetails: { type: Function, default: () => {} },
  onDrawArea: { type: Function, default: () => {} },
  onSetMode: { type: Function, default: () => {} },
  // A satellite chip, by its name; '' is All.
  onSetSatellite: { type: Function, default: () => {} },
  // The kind switch (Optical and any registered kind), by kind id.
  onSetKind: { type: Function, default: () => {} },
  // A SHOW preset, by id.
  onSetShow: { type: Function, default: () => {} },
  // The time strip of an hour of frames: a step (hour key, minute), play.
  onSetFrame: { type: Function, default: () => {} },
  onSetPlaying: { type: Function, default: () => {} },
});
// Days as pictures or as a list, as a file browser's views; remembered.
const DAY_VIEW_KEY = 'gev.recentImagery.dayView';
function storedDayView() {
  try {
    return globalThis.localStorage?.getItem(DAY_VIEW_KEY) === 'list'
      ? 'list'
      : 'pictures';
  } catch {
    return 'pictures';
  }
}
const dayView = ref(storedDayView());
// In a run, the hint and details fold under Details, after On the map.
const detailsOpen = ref(false);
// "What am I seeing" under SHOW starts closed.
const seeingOpen = ref(false);
function setDayView(value) {
  dayView.value = value;
  try {
    globalThis.localStorage?.setItem(DAY_VIEW_KEY, value);
  } catch {
    // Storage off: the choice lasts as long as the page.
  }
}
const dayViewOptions = computed(() => [
  {
    value: 'pictures',
    label: t('Pictures'),
    icon: 'grid_view',
    attrs: { 'data-view': 'pictures' },
  },
  {
    value: 'list',
    label: t('List'),
    icon: 'view_list',
    attrs: { 'data-view': 'list' },
  },
]);
// While Max cloud hides whole days, the heading says how many of how many.
const cloudHidden = computed(() => {
  const strip = props.view.strip;
  if (strip.state !== 'ready' && strip.state !== 'empty') return null;
  if (strip.maxCloud == null) return null;
  if (!(strip.cloudHiddenDays > 0)) return null;
  // Its own line under DAYS and the switch; each part stays whole.
  return [
    t('{shown} of {total} shown', {
      shown: formatNumber(strip.days),
      total: formatNumber(strip.days + strip.cloudHiddenDays),
    }),
    t('Max cloud {max}%', { max: formatNumber(Number(strip.maxCloud)) }),
  ];
});
const daysLabel = computed(() =>
  props.view.strip.state === 'ready' && !cloudHidden.value
    ? (props.view.strip.heading ??
      t('Days · {n}', { n: formatNumber(props.view.strip.days) }))
    : (props.view.strip.headingIdle ?? t('Days')),
);
// The page of days, after the count: '1–6' when every picture is its own
// day, '1–6 of 15' when two satellites share a day and the totals differ.
function pageWords({ from, to, total }) {
  const words = { from: formatNumber(from), to: formatNumber(to) };
  return total === props.view.strip.days
    ? t('{from}–{to}', words)
    : t('{from}–{to} of {total}', { ...words, total: formatNumber(total) });
}
const modeOptions = computed(() =>
  props.modes.map(([mode, label]) => ({
    value: mode,
    label: t(label),
    attrs: { 'data-mode': mode },
  })),
);
</script>

<template>
  <section
    class="recent-imagery-readout"
    :aria-label="t('Recent imagery')"
    :hidden="view.hidden"
    :data-mode="view.mode"
    :data-day-view="dayView"
    :data-days="view.days ?? undefined"
    :data-day-pick="view.dayPick"
    :data-day-pick-shown="view.dayPickShown || undefined"
    :data-owns-escape="view.ownsEscape || undefined"
    ><div
      id="ri-actions"
      class="ri-block ri-actions-row"
      :hidden="!view.actions.length || undefined"
      ><RailCardBlocks :blocks="view.actions" card-id="recent-imagery" /></div
    ><div
      id="ri-notice"
      :class="[
        'ri-block ri-line ri-notice',
        {
          warn: view.notice.warn,
          info: view.notice.info,
          'has-action': view.notice.fit,
        },
      ]"
      ><span
        id="ri-notice-text"
        class="ri-notice-text"
        role="status"
        aria-live="polite"
        :title="view.notice.text"
        >{{ view.notice.text }}</span
      ><UiButton
        id="ri-zoom-in"
        :class="[
          'data-toggle-chip ri-zoom-in',
          { 'is-reserved': !view.notice.fit },
        ]"
        :title="t('Fly in until the view fits the 1,000 km limit')"
        :disabled="!view.notice.fit"
        :aria-hidden="String(!view.notice.fit)"
        >{{ t(RI_BUTTON_LABELS.zoomIn) }}</UiButton
      ></div
    ><ContextListCard
      id="recent-imagery"
      class="ri-block ri-strip"
      :title="t('Recent imagery')"
      icon="satellite_alt"
      :tone="view.strip.tone"
      :items="view.strip.cards"
      :item-key="(card) => card.key"
      :state="view.strip.state"
      :aria-keyshortcuts="
        view.strip.state === 'ready' && view.strip.cards.length
          ? view.mode === 'ab'
            ? 'A B'
            : 'A S'
          : undefined
      "
      :row-button="false"
      :page-size="6"
      :hide-head="view.inRun"
      :pager-in-filter="view.inRun"
      ><template #filter="{ pager, turn }"
        ><UiSegmented
          v-if="view.kinds.length > 1"
          class="ri-kind"
          item-class="ri-kind-btn"
          keyboard="arrows"
          :label="t('Imagery kind')"
          :options="view.kinds"
          :model-value="view.kind"
          @update:model-value="onSetKind"
        /><p v-if="view.inRun && view.satellite" class="ri-label">{{
          t('Satellites')
        }}</p
        ><CityFilterChips
          v-if="view.satellite"
          class="ri-satellites ri-satellites--wrap"
          wrap
          :cities="view.satellite.names"
          :model-value="view.satellite.chosen"
          :label="t('Satellite')"
          @update:model-value="onSetSatellite"
        /><div v-if="view.inRun" class="ri-days-head"
          ><p class="ri-label"
            >{{ daysLabel
            }}<template v-if="pager.paged">
              · <span data-list-range>{{ pageWords(pager) }}</span></template
            ></p
          ><UiSegmented
            class="ri-day-view"
            keyboard="arrows"
            :label="t('Show days as')"
            :options="dayViewOptions"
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
              ><UiIcon
                name="chevron_right"
                :size="null" /></UiButton></nav></div
        ><p
          v-if="view.inRun && cloudHidden"
          class="ri-label ri-label__filtered ri-days-hidden"
          ><span class="ri-label__part">{{ cloudHidden[0] }}</span> ·
          <span class="ri-label__part">{{ cloudHidden[1] }}</span></p
        ></template
      ><template #row="{ item }"
        ><RecentImageryCard :card="item" :list="dayView === 'list'" /></template
      ><template #loading>{{ t('Searching') }}</template
      ><template #empty
        ><UiButton
          v-if="view.strip.draw"
          id="ri-draw-area"
          class="data-toggle-chip ri-draw-area"
          :disabled="Boolean(view.strip.draw.disabled)"
          @click="onDrawArea"
          >{{ view.strip.draw.label }}</UiButton
        ><template v-else>{{ view.strip.empty }}</template></template
      ><template #footer
        ><div
          v-if="view.strip.narrow"
          class="ri-narrow-row"
          aria-disabled="true"
          :title="view.strip.narrow"
          >{{ view.strip.narrow }}</div
        ></template
      ></ContextListCard
    ><RecentImageryTimeStrip
      v-if="view.time"
      :time="view.time"
      :on-set-frame="onSetFrame"
      :on-set-playing="onSetPlaying" /><section
      v-if="view.show"
      id="ri-show"
      class="ri-block ri-show"
      :aria-label="t('Show')"
      ><div class="ri-show-head"
        ><p class="ri-label">{{ t('Show') }}</p
        ><p v-if="view.show.day" class="ri-label ri-show-day">{{
          view.show.day
        }}</p></div
      ><ShowPicker
        :show="view.show"
        :label="t('Show')"
        @pick="onSetShow"
      /><UiButton
        id="ri-seeing-fold"
        class="view-context__imagery-more context-fold-button ri-seeing-fold"
        aria-controls="ri-seeing"
        :aria-expanded="String(seeingOpen)"
        @click="seeingOpen = !seeingOpen"
        >{{ t('What am I seeing')
        }}<UiIcon name="chevron_right" :size="null" /></UiButton
      ><div
        v-if="view.show.notes"
        v-show="seeingOpen"
        id="ri-seeing"
        class="ri-seeing"
        ><p class="ri-seeing-text">{{ view.show.notes.text }}</p
        ><p v-if="view.show.notes.fallback" class="ri-seeing-text is-muted">{{
          view.show.notes.fallback
        }}</p
        ><div v-if="view.show.notes.ramp" class="ri-seeing-ramp"
          ><span
            v-for="stop in view.show.notes.ramp"
            :key="stop.label"
            class="ri-seeing-stop"
            :style="{ '--ri-stop': stop.colour }"
            >{{ stop.label }}</span
          ></div
        ></div
      ></section
    ><div
      v-if="!view.inRun"
      id="ri-hint"
      class="ri-block ri-line ri-hint"
      :title="view.hint"
      >{{ view.hint }}</div
    ><section
      id="ri-selection"
      class="ri-block ri-selection"
      :aria-label="t('On the map')"
      :data-mode="view.mode"
      ><p v-if="view.inRun" class="ri-label">{{ t('Compare') }}</p
      ><UiSegmented
        id="ri-mode"
        class="ri-mode"
        item-class="ri-mode-btn"
        keyboard="arrows"
        :label="t('Mode')"
        :options="modeOptions"
        :model-value="view.mode"
        @update:model-value="onSetMode" /><div
        v-for="slot in view.slots"
        :id="`ri-slot-${slot.id}`"
        :key="slot.id"
        :class="['ri-slot', { lit: slot.lit }]"
        :data-state="slot.state"
        ><span class="ri-slot-tag">{{ slot.tag }}</span
        ><span class="ri-slot-value" :title="slot.text">{{ slot.text }}</span
        ><UiCloseButton
          :id="`ri-unpin-${slot.id}`"
          :class="[
            'data-toggle-chip ri-unpin',
            { 'is-reserved': !slot.pinned },
          ]"
          :data-unpin="slot.id"
          :disabled="!slot.pinned"
          :aria-hidden="String(!slot.pinned)"
          :label="slot.unpinLabel"
          :title="slot.unpinLabel" /></div></section
    ><div id="ri-controls" class="ri-block ri-controls"
      ><p v-if="view.inRun" class="ri-label">{{ t('On the map') }}</p
      ><label class="ri-opacity-label" for="ri-opacity"
        ><span>{{ t('OPACITY') }}</span
        ><span class="ri-opacity-value">{{ view.alpha }}%</span></label
      ><UiSlider
        id="ri-opacity"
        :model-value="view.alpha"
        class="ri-opacity"
        min="0"
        max="100"
        step="1"
        :aria-label="t('Imagery opacity')"
        :disabled="!view.opacityEnabled" /><UiButton
        v-if="view.inRun && !view.clouds.hidden"
        id="ri-clouds"
        class="data-toggle-chip ri-clouds"
        :pressed="view.clouds.shown"
        pressed-class="active"
        :label="view.clouds.label"
        :aria-disabled="String(!view.clouds.available)"
        ><UiIcon
          :name="view.clouds.shown ? 'cloud' : 'cloud_off'"
          :size="null" /></UiButton
      ><UiButton
        id="ri-swap"
        :class="[
          'data-toggle-chip ri-swap',
          { 'is-reserved': !view.swap.live },
        ]"
        :title="t('Trade the two sides of the divider')"
        :disabled="!view.swap.live"
        :aria-hidden="String(!view.swap.live)"
        :pressed="Boolean(view.swap.pressed)"
        pressed-class="active"
        >{{ t('SWAP') }}</UiButton
      ><div class="ri-exports"
        ><RailCardBlocks
          :blocks="view.exports"
          card-id="recent-imagery" /></div></div
    ><UiButton
      v-if="view.inRun"
      id="ri-details-fold"
      class="view-context__imagery-more context-fold-button"
      aria-controls="ri-details"
      :aria-expanded="String(detailsOpen)"
      @click="detailsOpen = !detailsOpen"
      >{{ t('Details') }}<UiIcon name="chevron_right" :size="null" /></UiButton
    ><div
      v-if="view.inRun"
      v-show="detailsOpen"
      id="ri-hint"
      class="ri-block ri-line ri-hint"
      :title="view.hint"
      >{{ view.hint }}</div
    ><div v-show="!view.inRun || detailsOpen" id="ri-details" class="ri-details"
      ><RailCards
        :cards="view.details"
        card-class-name="ri-details-card"
        :on-open="onOpenDetails" /></div
  ></section>
</template>
