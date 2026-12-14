<script setup>
import { storeToRefs } from 'pinia';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { formatNumber, t, tn } from '../../../i18n/index.js';
import { createChartPainter } from '../../cockpitChartPainter.js';
import { useCockpitStore } from '../../stores/cockpit.js';
import UiToggle from '../../kit/UiToggle.vue';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';

// The bridge radar: a heading-up scope of nearby AIS vessels over a chart
// of water and land, with a line where the bridge view looks when it is
// turned off the bow. The Cockpit controller presents them as positions on
// the range circle, says when the chart must be painted again and keeps
// the range, CHART and NAMES listeners; this view draws them. The sweep
// and each contact's afterglow are compositor animations sharing one clock,
// so a contact brightens as the sweep crosses its bearing without a frame
// loop.

/** One sweep turn, in milliseconds. */
const SWEEP_MS = 4000;
/** Relative bearings of the rim ticks. */
const RIM_TICKS = Array.from({ length: 12 }, (_, index) => index * 30);
const SWEEP_FRAMES = [
  { transform: 'rotate(0turn)' },
  { transform: 'rotate(1turn)' },
];
const GLOW_FRAMES = [
  { opacity: 1, offset: 0 },
  { opacity: 0.6, offset: 0.2 },
  { opacity: 0.25, offset: 1 },
];

const cockpit = useCockpitStore();
const { radar, instruments } = storeToRefs(cockpit);
const previousButton = ref(null);
const nextButton = ref(null);
const navRow = ref(null);

// Before a focused button turns off, hand focus to its neighbour or to the
// navigation row, which stays shown in the compact layout.
function handFocus(from, to) {
  if (!from?.$el || document.activeElement !== from.$el) return;
  nextTick(() =>
    (to()?.$el ?? navRow.value)?.focus({ preventScroll: true }),
  );
}
watch(
  () => radar.value?.navigation?.next,
  (next) => !next && handFocus(nextButton.value, () =>
    radar.value?.navigation?.previous ? previousButton.value : null),
  { flush: 'pre' },
);
watch(
  () => radar.value?.navigation?.previous,
  (previous) => !previous && handFocus(previousButton.value, () =>
    radar.value?.navigation?.next ? nextButton.value : null),
  { flush: 'pre' },
);

// The bridge view's look line: the yaw the view is turned to off the bow,
// kept unwrapped so its turn eases the short way across astern. Unwrapping
// needs the last angle shown, so it is state a watch keeps, not a computed.
const lookDeg = ref(null);
watch(
  () => {
    const look = instruments.value?.look;
    return look?.offset && look.yawDeg !== 0 ? look.yawDeg : null;
  },
  (yawDeg) => {
    if (yawDeg === null) {
      lookDeg.value = null;
      return;
    }
    const from = lookDeg.value ?? 0;
    lookDeg.value = from + ((((yawDeg - from) % 360) + 540) % 360) - 180;
  },
  { immediate: true },
);

const motionQuery =
  typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;
const reducedMotion = ref(Boolean(motionQuery?.matches));
const onMotionChange = (event) => {
  reducedMotion.value = event.matches;
};
motionQuery?.addEventListener?.('change', onMotionChange);
onBeforeUnmount(() =>
  motionQuery?.removeEventListener?.('change', onMotionChange),
);

/**
 * Run an element's sweep-phased animation, or stop it (`phaseMs` null).
 * Each animation starts on the document timeline at its phase, so every
 * one keeps time with the sweep however late it was created.
 */
function phase(el, frames, phaseMs) {
  if (phaseMs === null || typeof el.animate !== 'function') {
    el._radarAnimation?.cancel();
    el._radarAnimation = null;
    return;
  }
  if (!el._radarAnimation) {
    el._radarAnimation = el.animate(frames, {
      duration: SWEEP_MS,
      iterations: Infinity,
      easing: 'linear',
    });
    // Cancelling on unmount rejects `finished`; nothing waits on it.
    el._radarAnimation.finished?.catch(() => {});
  }
  // Before zero, so the animation is already running at page start.
  const startTime = phaseMs - SWEEP_MS;
  if (el._radarAnimation.startTime !== startTime)
    el._radarAnimation.startTime = startTime;
}

const vSweep = {
  mounted: (el) => phase(el, SWEEP_FRAMES, 0),
  unmounted: (el) => phase(el, SWEEP_FRAMES, null),
};

const vAfterglow = {
  mounted: (el, { value }) => phase(el, GLOW_FRAMES, value),
  updated: (el, { value }) => phase(el, GLOW_FRAMES, value),
  unmounted: (el) => phase(el, GLOW_FRAMES, null),
};

/** When in the sweep's turn a bearing is crossed, or null when steady. */
function glowPhase(relativeBearingDeg) {
  if (reducedMotion.value) return null;
  const clockwise = (((relativeBearingDeg % 360) + 360) % 360) / 360;
  return Math.round(clockwise * SWEEP_MS);
}

const percent = (fraction) => `${(fraction * 100).toFixed(2)}%`;
const contactStyle = (contact) => ({
  left: percent(0.5 + contact.x / 2),
  top: percent(0.5 - contact.y / 2),
  '--radar-contact-color': contact.color || undefined,
});
const rotate = (deg) => ({ transform: `rotate(${deg}deg)` });

// The chart canvas is painted when it mounts, when the controller presents
// a new chart (see src/ui/cockpitRadarChart.js) and when the scope resizes;
// not while it has no size.
const chartCanvas = ref(null);
const paintChart = createChartPainter();
function paintChartCanvas() {
  const canvas = chartCanvas.value;
  if (!canvas) return;
  const pixelRatio = window.devicePixelRatio || 1;
  const size = Math.round((canvas.clientWidth || 0) * pixelRatio);
  if (!size) return;
  const ctx = canvas.getContext?.('2d');
  if (!ctx) return;
  if (canvas.width !== size) canvas.width = size;
  if (canvas.height !== size) canvas.height = size;
  paintChart(ctx, { size, pixelRatio, chart: radar.value?.chart ?? null });
}
watch(() => radar.value?.chart ?? null, paintChartCanvas, { flush: 'post' });
const resizeObserver =
  typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => paintChartCanvas())
    : null;
onMounted(() => {
  if (chartCanvas.value) resizeObserver?.observe(chartCanvas.value);
  paintChartCanvas();
});
onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  paintChart.clear();
});

// The named contacts, as the controller chose them (nearest, not crowded,
// inside the scope), each with the side of its echo the label is on.
const namedContacts = computed(() => {
  const sides = new Map(
    (radar.value?.names ?? []).map((name) => [name.id, name.side]),
  );
  return sides.size
    ? radar.value.contacts
        .filter((contact) => sides.has(contact.id))
        .map((contact) => ({ ...contact, side: sides.get(contact.id) }))
    : [];
});
const nameStyle = (contact) => ({
  left: percent(0.5 + contact.x / 2),
  top: percent(0.5 - contact.y / 2),
});
const creditLabel = computed(() =>
  radar.value?.credit?.length ? `© ${radar.value.credit.join(' · ')}` : '',
);

const rangeLabel = computed(() => radar.value?.rangeLabel ?? '');
const ringFractions = computed(() =>
  radar.value
    ? radar.value.ringsNm.map((ring) => ring / radar.value.rangeNm)
    : [],
);
// The spacing is a fraction at the shorter ranges (0.75, 1.5 NM), which
// Intl.PluralRules gives a form of its own: ru «0,75 МОР. МИЛИ».
const ringLabel = computed(() =>
  radar.value?.ringsNm.length
    ? tn(radar.value.ringsNm[0], 'RINGS {spacing} NM', 'RINGS {spacing} NM', {
        spacing: formatNumber(radar.value.ringsNm[0]),
      })
    : '',
);
const countLabel = computed(() => {
  const count = radar.value?.contacts.length ?? 0;
  return tn(count, '{count} CONTACT', '{count} CONTACTS', {
    count: formatNumber(count),
  });
});
const rangeAction = computed(() =>
  t('Radar range {range}. Select for the next range.', {
    range: rangeLabel.value,
  }),
);
</script>

<template>
  <section id="cockpit-radar" class="cockpit-radar" :class="{ 'cockpit-radar--with-beyond': radar?.beyond?.length }" :style="{ '--radar-beyond-rows': radar?.beyond?.length }" :aria-label="t('Bridge radar')" :hidden="!radar">
    <header class="cockpit-card-header cockpit-radar-header">
      <span class="cockpit-card-kicker">{{ t('Bridge radar') }}</span>
      <nav ref="navRow" class="cockpit-card-actions" tabindex="-1" :aria-label="t('Step between vessels')">
        <UiButton variant="icon" ref="previousButton" :label="t('Previous')" :title="radar?.navigation?.previous" :disabled="!radar?.navigation?.previous" @click="cockpit.act('navigateBridge', -1)">
          <UiIcon name="skip_previous" :size="16" />
        </UiButton>
        <UiButton variant="icon" ref="nextButton" :label="t('Next')" :title="radar?.navigation?.next" :disabled="!radar?.navigation?.next" @click="cockpit.act('navigateBridge', 1)">
          <UiIcon name="skip_next" :size="16" />
        </UiButton>
      </nav>
    </header>
    <div class="cockpit-radar-scope" aria-hidden="true">
      <canvas ref="chartCanvas" class="cockpit-radar-chart-canvas"></canvas>
      <template v-if="radar">
        <span v-for="fraction in ringFractions" :key="fraction" class="cockpit-radar-ring" :style="{ width: percent(fraction), height: percent(fraction) }"></span>
        <span v-for="tick in RIM_TICKS" :key="tick" class="cockpit-radar-tick" :class="{ 'cockpit-radar-tick-major': tick % 90 === 0 }" :style="rotate(tick)"></span>
        <span v-if="!reducedMotion" v-sweep class="cockpit-radar-sweep"></span>
        <span class="cockpit-radar-heading-line"></span>
        <span v-if="lookDeg !== null" class="cockpit-radar-look" :style="rotate(lookDeg)"></span>
        <span v-for="contact in radar.contacts" :key="contact.id" v-afterglow="glowPhase(contact.relativeBearingDeg)" class="cockpit-radar-contact" :class="{ 'cockpit-radar-contact-stale': contact.stale }" :style="contactStyle(contact)" :title="contact.name">
          <span v-if="contact.relativeCourseDeg !== null" class="cockpit-radar-vector" :style="rotate(contact.relativeCourseDeg)"></span>
        </span>
        <span class="cockpit-radar-own">
          <span v-if="radar.ownRelativeCourseDeg !== null && radar.ownRelativeCourseDeg !== undefined" class="cockpit-radar-vector cockpit-radar-own-vector" :style="rotate(radar.ownRelativeCourseDeg)"></span>
        </span>
        <span v-for="contact in namedContacts" :key="contact.id" class="cockpit-radar-name" :class="{ 'cockpit-radar-name-left': contact.side === 'left' }" :style="nameStyle(contact)">{{ contact.name }}</span>
      </template>
    </div>
    <div class="cockpit-radar-readout">
      <UiButton id="cockpit-radar-range" class="cockpit-radar-range" :aria-label="rangeAction" :title="rangeAction">{{ rangeLabel }}</UiButton>
      <span class="cockpit-radar-count">{{ countLabel }}</span>
      <div class="cockpit-radar-settings">
        <label class="cockpit-radar-setting">{{ t('CHART') }} <UiToggle id="cockpit-radar-chart" :pressed="Boolean(radar?.chartOn ?? true)" :aria-label="t('Chart under the radar')" :title="t('Water and land under the radar, with Sea Marks and Submarine Cables while those layers are on')" /></label>
        <label class="cockpit-radar-setting">{{ t('NAMES') }} <UiToggle id="cockpit-radar-names" :pressed="Boolean(radar?.namesOn)" :aria-label="t('Contact names on the radar')" :title="t('Names of the nearest contacts on the radar; hover an echo for its name')" /></label>
      </div>
    </div>
    <div class="cockpit-radar-footer">
      <span class="cockpit-radar-rings">{{ ringLabel }}</span>
      <span v-if="creditLabel" class="cockpit-radar-credit" :title="creditLabel">{{ creditLabel }}</span>
    </div>
    <section v-if="radar?.beyond?.length" class="cockpit-radar-beyond" :aria-label="t('Beyond radar range')">
      <h3>{{ t('Beyond radar range') }}</h3>
      <ol>
        <li v-for="vessel in radar.beyond" :key="vessel.id">
          <span :title="vessel.name">{{ vessel.name }}</span>
          <small v-if="vessel.stale">{{ t('Stale') }}</small>
          <span>{{ vessel.distance }}</span>
        </li>
      </ol>
    </section>
  </section>
</template>
