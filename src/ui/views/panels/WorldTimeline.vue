<script setup>
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { formatDate, t } from '../../../i18n/index.js';
import { useWorldTimeStore } from '../../stores/worldTime.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import { vRootClass } from '../../rail/rootClass.js';
import UiSelect from '../../kit/UiSelect.js';

// The world timeline: play and pause and the speed on the left, a track
// across the stretch the layers on can show (each mark, a launch or a strong
// earthquake, a tick, its label shown over it on hover) with a handle to
// scrub and the time in a bubble over it, and the way back to live on the
// right, lit while live. Scrolling or pinching the track zooms it around the
// handle, dragging it moves along it, a tap on or by a tick goes to its
// mark's time exactly, and a double-click shows it all again. It shows
// while a layer with a time of its own (weather, satellites, launches,
// or one a host follows) is on with time to show; with only live feeds such
// as flights on, the bar stays hidden.
const props = defineProps({
  // Hide Core's own controls while keeping the #world-timeline sizing shell
  // intact (e.g. when a host renders its own timeline over the box).
  hidden: { type: Boolean, default: false },
});

const store = useWorldTimeStore();
const { time, speed } = storeToRefs(store);
const speeds = computed(() => [
  { value: 'real', label: t('Real-time') },
  { value: 'minute', label: t('1 min/s') },
  { value: 'hour', label: t('1 h/s') },
  { value: 'day', label: t('1 d/s') },
  { value: 'week', label: t('1 wk/s') },
]);

const DATE_TIME = Object.freeze({
  dateStyle: 'medium',
  timeStyle: 'medium',
  timeZone: 'UTC',
});
// The bubble over the handle: the date and the minute, kept short.
const BUBBLE_DATE = Object.freeze({
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const BUBBLE_TIME = Object.freeze({
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'UTC',
});
// The keyboard's fallback step, as a share of the track, with no mark to go to.
const KEY_STEP = 0.01;
const PAGE_STEP = 0.1;
// Zooming: the shortest stretch the track narrows to, the step a key or a
// notch of the wheel takes, and how far a wheel's pixel of scroll zooms.
const MIN_VIEW_MS = 5 * 60_000;
const ZOOM_STEP = 1.5;
const WHEEL_ZOOM = 0.0025;
// Two presses this close are a double-click.
const DOUBLE_PRESS_MS = 500;
// A tap or a hover this near a tick, in pixels, is on its mark.
const MARK_HIT_PX = 6;

const readout = computed(() =>
  Number.isFinite(time.value.timeMs)
    ? `${formatDate(time.value.timeMs, DATE_TIME)} UTC`
    : '',
);
const bubble = computed(() =>
  Number.isFinite(time.value.timeMs)
    ? `${formatDate(time.value.timeMs, BUBBLE_DATE)} · ${formatDate(time.value.timeMs, BUBBLE_TIME)} UTC`
    : '',
);
// Play held while a layer loads the time's data shows a spinner by the time,
// once the hold lasts long enough to notice, so a quick frame does not flash
// it, and until play has run a while, so a run of slow frames keeps it still.
const WAIT_SHOWN_MS = 300;
const WAIT_HIDDEN_MS = 500;
const waiting = shallowRef(false);
let waitTimer = null;
const root = shallowRef(null);
const probe = shallowRef(null);
const cssHidden = shallowRef(false);

const span = computed(() => time.value.span);
// Whether the bar shows. The template reads this rather than `time`, which is
// a new value at every clock tick: hidden, the bar is not drawn again for one.
const visible = computed(() => Boolean(time.value.supported && span.value));
// Whether Core's own controls should render and react to ticks inside the
// #world-timeline shell. When Hosted hides `#world-timeline > *` via CSS (or
// clean-view/cockpit hides `#world-timeline` or a host passes `:hidden`), the
// sizing shell stays mounted while tick/DOM recomputation is skipped.
const controlsActive = computed(
  () => visible.value && !props.hidden && !cssHidden.value,
);

function syncCssHidden() {
  const el = root.value;
  if (!el || !el.isConnected) {
    cssHidden.value = false;
    return;
  }
  if (el.hidden) {
    cssHidden.value = true;
    return;
  }
  const viewRef = el.ownerDocument?.defaultView;
  const readStyle = viewRef?.getComputedStyle;
  if (typeof readStyle !== 'function') {
    cssHidden.value = false;
    return;
  }
  const rootStyle = readStyle.call(viewRef, el);
  if (rootStyle?.display === 'none' || rootStyle?.visibility === 'hidden') {
    cssHidden.value = true;
    return;
  }
  const child = probe.value;
  if (child) {
    const childStyle = readStyle.call(viewRef, child);
    if (
      childStyle?.display === 'none' ||
      childStyle?.visibility === 'hidden'
    ) {
      cssHidden.value = true;
      return;
    }
  }
  cssHidden.value = false;
}

let visibilityMutationObserver = null;
let visibilityHeadObserver = null;
let visibilityResizeObserver = null;

function stopVisibilityObservers() {
  visibilityMutationObserver?.disconnect();
  visibilityMutationObserver = null;
  visibilityHeadObserver?.disconnect();
  visibilityHeadObserver = null;
  visibilityResizeObserver?.disconnect();
  visibilityResizeObserver = null;
}

watch(
  root,
  (el) => {
    stopVisibilityObservers();
    if (!el) {
      cssHidden.value = false;
      return;
    }
    syncCssHidden();
    const doc = el.ownerDocument;
    const viewRef = doc?.defaultView;
    const MutationObs =
      viewRef?.MutationObserver ?? globalThis.MutationObserver;
    if (typeof MutationObs === 'function') {
      visibilityMutationObserver = new MutationObs(syncCssHidden);
      for (const target of [doc?.documentElement, doc?.body, el]) {
        if (target) {
          visibilityMutationObserver.observe(target, {
            attributes: true,
            attributeFilter: ['class', 'style', 'hidden'],
          });
        }
      }
      if (doc?.head) {
        visibilityHeadObserver = new MutationObs(syncCssHidden);
        visibilityHeadObserver.observe(doc.head, { childList: true });
      }
    }
    const ResizeObs = viewRef?.ResizeObserver ?? globalThis.ResizeObserver;
    if (typeof ResizeObs === 'function') {
      visibilityResizeObserver = new ResizeObs(syncCssHidden);
      visibilityResizeObserver.observe(el);
    }
  },
  { flush: 'post' },
);

watch(
  () => (controlsActive.value ? time.value.buffering : false),
  (buffering) => {
    clearTimeout(waitTimer);
    waitTimer = null;
    if (buffering === waiting.value) return;
    waitTimer = setTimeout(
      () => {
        waitTimer = null;
        waiting.value = buffering;
      },
      buffering ? WAIT_SHOWN_MS : WAIT_HIDDEN_MS,
    );
  },
);
onBeforeUnmount(() => {
  clearTimeout(waitTimer);
  stopVisibilityObservers();
});
// Where the handle is, or null with no track.
const at = computed(() => {
  if (!span.value) return null;
  const { start, end } = span.value;
  return Math.min(end, Math.max(start, time.value.timeMs));
});

// The track shows the whole span, or zoomed, a stretch of it: `length` long,
// ending at `end`, or at the span's end (and so at now) while `end` is null.
// Everything still plays together; zooming only changes what the track shows.
const zoom = shallowRef(null);
const view = computed(() => {
  if (!span.value) return null;
  const { start, end } = span.value;
  const length = zoom.value?.length;
  if (!length || length >= end - start) return { start, end };
  const viewEnd = Math.min(end, Math.max(start + length, zoom.value.end ?? end));
  return { start: viewEnd - length, end: viewEnd };
});
const zoomed = computed(() => zoom.value !== null);
const viewLength = () => view.value.end - view.value.start;
// Show `length` of the span ending at `viewEnd`, held to the span. A zoom
// or a pan moves the ticks from under the pointer, so its label goes.
function showView(length, viewEnd) {
  hovered.value = null;
  const { start, end } = span.value;
  if (length >= end - start) {
    showWhole();
    return;
  }
  const clamped = Math.min(end, Math.max(start + length, viewEnd));
  zoom.value = { length, end: clamped >= end ? null : clamped };
}
// Narrow or widen the view to `length`, keeping the handle where it is on it,
// or with the handle off it, the middle.
function zoomTo(length) {
  const { start: from, end: to } = view.value;
  const pivot = offView(at.value) ? (from + to) / 2 : at.value;
  const share = (pivot - from) / (to - from);
  const next = Math.max(MIN_VIEW_MS, length);
  showView(next, pivot + (1 - share) * next);
}
const zoomBy = (factor) => zoomTo(viewLength() * factor);
// A view dragged off the handle stays where it was put while the handle only
// creeps on with now; playing or a move of the handle takes it back.
let panned = false;
const follow = (ms) => {
  panned = false;
  showView(zoom.value.length, ms + zoom.value.length / 2);
};
const offView = (ms) => ms < view.value.start || ms > view.value.end;
const showWhole = () => {
  hovered.value = null;
  zoom.value = null;
  panned = false;
};
// The span narrowing to the zoom or less, or going, lets go of the zoom.
watch(span, (next) => {
  if (zoom.value && (!next || zoom.value.length >= next.end - next.start))
    showWhole();
});
watch(
  () => (controlsActive.value && zoom.value ? at.value : null),
  (ms) => {
    if (!zoom.value || ms === null || !offView(ms)) return;
    if (panned && time.value.live && !time.value.playing) return;
    follow(ms);
  },
);
// Left behind as now moves the view on, the handle takes the view back.
watch(
  () => (controlsActive.value && zoom.value ? view.value : null),
  () => {
    if (zoom.value && !panned && at.value !== null && offView(at.value))
      follow(at.value);
  },
);
const pan = (ms) => {
  panned = true;
  showView(zoom.value.length, view.value.end + ms);
};
// A wheel's lines and pages, in pixels.
const WHEEL_UNITS = [1, 16, 400];
const onWheel = (event) => {
  const unit = WHEEL_UNITS[event.deltaMode] ?? 1;
  const sideways = Math.abs(event.deltaX) > Math.abs(event.deltaY);
  // A sideways swipe, or a wheel with shift, drags; a wheel zooms.
  if (sideways || event.shiftKey) {
    if (!zoom.value) return;
    event.preventDefault();
    const width = event.currentTarget.clientWidth;
    const pixels = (sideways ? event.deltaX : event.deltaY) * unit;
    if (width > 0) pan((pixels / width) * viewLength());
    return;
  }
  event.preventDefault();
  zoomBy(Math.exp(event.deltaY * unit * WHEEL_ZOOM));
};
// A double-click starts with presses that move the time, so it puts back the
// time from before its first; so does a pinch, which may start on the handle.
let before = null;
let pressedAt = -Infinity;
const onPress = (event) => {
  if (event.timeStamp - pressedAt > DOUBLE_PRESS_MS)
    before = { live: time.value.live, timeMs: time.value.timeMs };
  pressedAt = event.timeStamp;
};
const restore = () => {
  if (!before) return;
  if (before.live) store.goLive();
  else store.scrub(before.timeMs, 0);
};
const showAll = () => {
  restore();
  showWhole();
};

// The handle drags the time. The rest of the track takes the pointer: a tap
// goes to the time under it, a drag drags a zoomed track along (or the time,
// with all of it shown), and two fingers pinch it.
const DRAG_PX = 4;
const pointers = new Map();
let gesture = null;
const timeAt = (clientX, track) => {
  const { left, width } = track.getBoundingClientRect();
  const share = width > 0 ? Math.min(1, Math.max(0, (clientX - left) / width)) : 1;
  return view.value.start + share * viewLength();
};
// Whether the first finger has moved the time, for a pinch to put it back.
let movedTime = false;
const onPointerDown = (event) => {
  // Only the main button: a right-click is for the menu.
  if (event.button > 0) return;
  hovered.value = null;
  const onHandle = event.target instanceof HTMLInputElement;
  pointers.set(event.pointerId, { x: event.clientX, onHandle });
  if (pointers.size === 1) {
    onPress(event);
    movedTime = onHandle;
    // The keys zoom and step the track as soon as it is touched.
    if (!onHandle)
      event.currentTarget.querySelector('input')?.focus({ preventScroll: true });
  }
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    if (movedTime) restore();
    gesture = {
      kind: 'pinch',
      spread: Math.abs(a.x - b.x),
      length: viewLength(),
    };
    return;
  }
  if (onHandle || pointers.size !== 1) return;
  // The drag goes on past the track's ends; without the capture, to them.
  try {
    event.currentTarget.setPointerCapture?.(event.pointerId);
  } catch {
    // A pointer the page no longer knows of drags no further than the track.
  }
  gesture = { kind: 'press', x: event.clientX, end: view.value.end };
};
const onPointerMove = (event) => {
  // A pointer hovering, none pressed, shows the label of the tick under it.
  hovered.value = pointers.size
    ? null
    : (markNear(event.clientX, event.currentTarget)?.time ?? null);
  const pointer = pointers.get(event.pointerId);
  if (!pointer) return;
  pointer.x = event.clientX;
  if (!gesture) return;
  const track = event.currentTarget;
  if (gesture.kind === 'pinch') {
    const [a, b] = [...pointers.values()];
    const spreadNow = Math.abs(a.x - b.x);
    if (spreadNow > 0) zoomTo((gesture.length * gesture.spread) / spreadNow);
    return;
  }
  if (gesture.kind === 'press') {
    if (Math.abs(event.clientX - gesture.x) < DRAG_PX) return;
    gesture.kind = zoom.value ? 'pan' : 'scrub';
    movedTime = gesture.kind === 'scrub';
  }
  if (gesture.kind === 'pan') {
    if (!track.clientWidth) return;
    panned = true;
    const moved = ((gesture.x - event.clientX) / track.clientWidth) * viewLength();
    showView(zoom.value.length, gesture.end + moved);
  } else store.scrub(timeAt(event.clientX, track), viewLength());
};
const onPointerUp = (event) => {
  if (!pointers.delete(event.pointerId)) return;
  // A tap on or by a tick goes to its mark exactly; elsewhere, to the time
  // under it.
  if (gesture?.kind === 'press' && event.type === 'pointerup')
    store.scrub(
      markNear(event.clientX, event.currentTarget)?.time ??
        timeAt(event.clientX, event.currentTarget),
      viewLength(),
    );
  // A finger lifted from a pinch ends it; the other one moves nothing.
  gesture = null;
};

const place = (ms) => {
  const { start, end } = view.value;
  return end > start ? ((ms - start) / (end - start)) * 100 : 100;
};
// The labels of the marks at each time marked; a time may have none.
// Keyed on the cached markDetails array reference so moving endpoints alone
// do not rebuild the lookup map on every tick.
const markDetails = computed(() => span.value?.markDetails ?? null);
const markLabels = computed(() => {
  const labels = new Map();
  for (const mark of markDetails.value ?? []) {
    if (!labels.has(mark.time)) labels.set(mark.time, []);
    if (mark.label) labels.get(mark.time).push(mark.label);
  }
  return labels;
});
// A tick for each time marked in view: where it sits, as a share of the
// track, and its marks' labels.
const ticks = computed(() => {
  const { start, end } = view.value;
  return span.value.marks
    .filter((mark) => mark >= start && mark <= end)
    .map((mark) => ({
      time: mark,
      share: place(mark) / 100,
      labels: markLabels.value.get(mark) ?? [],
    }));
});
// The tick nearest `clientX` within MARK_HIT_PX of it, or null.
function markNear(clientX, track) {
  if (!view.value) return null;
  const { left, width } = track.getBoundingClientRect();
  if (!(width > 0)) return null;
  let near = null;
  let nearest = MARK_HIT_PX;
  for (const tick of ticks.value) {
    const off = Math.abs(left + tick.share * width - clientX);
    if (off <= nearest) {
      near = tick;
      nearest = off;
    }
  }
  return near;
}
// The time of the tick the pointer hovers, and whether the handle has focus.
const hovered = shallowRef(null);
const focused = shallowRef(false);
// The labels shown over the track: the hovered tick's, or with the handle
// focused and paused on a mark (an arrow key or a tap took it there), that
// mark's. Nothing for a mark with no label.
const markTip = computed(() => {
  if (!view.value) return null;
  const onMark = !time.value.live && focused.value ? time.value.timeMs : null;
  const over = ticks.value.find((each) => each.time === hovered.value);
  const tick = over ?? ticks.value.find((each) => each.time === onMark);
  return tick?.labels.length
    ? { share: tick.share, text: tick.labels.join('\n'), hover: Boolean(over) }
    : null;
});
// The time as the handle tells it, with the labels of the mark it is on.
const valueText = computed(() => {
  const labels = time.value.live
    ? null
    : markLabels.value.get(time.value.timeMs);
  return labels?.length
    ? `${readout.value} · ${labels.join('; ')}`
    : readout.value;
});
const shown = computed(() =>
  Math.min(view.value.end, Math.max(view.value.start, at.value)),
);
const handleOff = computed(() => at.value !== shown.value);
const scrub = (event) => {
  // A pinch only zooms; the input goes back to the handle.
  if (gesture?.kind === 'pinch') {
    event.target.value = shown.value;
    return;
  }
  store.scrub(Number(event.target.value), viewLength());
};
// Arrows go to the previous or next mark (a launch, a strong earthquake),
// whose label the handle then tells with the time, or a step along the track
// as shown where there is none; Page keys take a tenth
// of it; Home and End go to the ends of all of it. Plus and minus zoom, and
// zero shows it all; with a modifier they are the browser's own zoom.
const ZOOM_KEYS = ['+', '=', '-', '0'];
const onKey = (event) => {
  if (ZOOM_KEYS.includes(event.key)) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    if (event.key === '-') zoomBy(ZOOM_STEP);
    else if (event.key === '0') showWhole();
    else zoomBy(1 / ZOOM_STEP);
    return;
  }
  const { start, end, marks } = span.value;
  const now = at.value;
  const length = viewLength();
  let to = null;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowDown')
    to = marks.findLast((mark) => mark < now) ?? now - length * KEY_STEP;
  else if (event.key === 'ArrowRight' || event.key === 'ArrowUp')
    to = marks.find((mark) => mark > now) ?? now + length * KEY_STEP;
  else if (event.key === 'PageDown') to = now - length * PAGE_STEP;
  else if (event.key === 'PageUp') to = now + length * PAGE_STEP;
  else if (event.key === 'Home') to = start;
  else if (event.key === 'End') to = end;
  if (to === null) return;
  event.preventDefault();
  store.scrub(Math.min(end, Math.max(start, to)), length);
};
</script>

<template>
  <div v-if="visible" id="world-timeline" ref="root" v-root-class="{ 'has-world-timeline': true }" role="group" :aria-label="t('World time')"
    ><span ref="probe" class="world-timeline-probe" aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden;pointer-events:none"></span
    ><template v-if="controlsActive"
      ><UiButton class="world-timeline-play" :label="time.playing ? t('Pause') : t('Play')" @click="store.togglePlay()"
        ><UiIcon :name="time.playing ? 'pause' : 'play_arrow'" :size="20" /></UiButton
      ><UiSelect class="gev-field gev-field--compact world-timeline-speed" :aria-label="t('Play speed')" :title="t('Play speed')" :options="speeds" :model-value="speed" @update:model-value="store.setSpeed($event)"
      /><div class="world-timeline-track" :class="{ 'is-zoomed': zoomed }" :title="markTip?.hover ? undefined : t('Scroll or pinch to zoom, drag to move along · double-click to see it all')" @wheel="onWheel" @dblclick="showAll" @pointerdown="onPointerDown" @pointermove="onPointerMove" @pointerup="onPointerUp" @pointercancel="onPointerUp" @pointerleave="hovered = null"
        ><time class="world-timeline-time" :class="{ 'is-waiting': waiting }" :style="{ '--at': place(shown) / 100 }" :datetime="new Date(time.timeMs).toISOString()" aria-live="off"
          ><span v-if="waiting" class="world-timeline-spinner" aria-hidden="true"></span>{{ bubble }}</time
        ><span v-if="markTip" class="world-timeline-mark-label" :style="{ '--at': markTip.share }" aria-hidden="true">{{ markTip.text }}</span
        ><span v-for="tick in ticks" :key="tick.time" class="world-timeline-tick" :style="{ left: `${tick.share * 100}%` }" aria-hidden="true"></span
        ><span class="world-timeline-fill" :style="{ width: `${place(shown)}%` }" aria-hidden="true"></span
        ><input
          class="world-timeline-scrub"
          :class="{ 'is-off-view': handleOff }"
          type="range"
          :aria-label="t('World time')"
          :aria-valuetext="valueText"
          :min="view.start"
          :max="view.end"
          step="any"
          :value="shown"
          @input="scrub"
          aria-keyshortcuts="+ - 0"
          @keydown="onKey"
          @focus="focused = true"
          @blur="focused = false"
      /></div
      ><UiButton class="world-timeline-live" :label="time.live ? t('Live') : t('Back to live')" :pressed="time.live" pressed-class="is-live" :disabled="time.live" @click="store.goLive()">{{ t('Live') }}</UiButton
    ></template
  ></div>
</template>
