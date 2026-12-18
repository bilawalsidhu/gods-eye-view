<script setup>
import { computed, ref, useId, watch } from 'vue';
import { formatNumber, t, tn } from '../../../i18n/index.js';
import { FEET_PER_METRE, METRES_PER_MILE, usesImperial } from '../../../units.js';

// A figure as a filled graph (an aircraft's altitude, the camera's height, a
// satellite's altitude and speed):
// each reading since it opened, left to right. The scale fits the readings (never less than about
// 2,000 ft tall), so a climb or descent shows as a slope, and the fill
// fades from the line down to the baseline. An aircraft on the ground reads
// "On the ground", drawn at 0, as the Cockpit reads 0 ft.
const props = defineProps({
  /** The current altitude in metres, or null when unknown. */
  altitudeM: { type: Number, default: null },
  /** An aircraft that reports being on the ground. */
  onGround: { type: Boolean, default: false },
  /** Bumped on each card refresh; a reading is taken on every bump. */
  tick: { type: Number, default: 0 },
  /** The caption; 'Altitude' when not given. */
  label: { type: String, default: '' },
  /**
   * 'feet' for aircraft; 'metric' reads in metres and kilometres on a log
   * scale (the camera); 'km' is a height in kilometres and 'km/s' a speed
   * (given in m/s), both on a straight scale (a satellite).
   */
  unit: { type: String, default: 'feet' },
  /**
   * One slim row: the caption and current figure beside a short line, with
   * no scale or change. It shows only once the readings have moved by
   * a 100 ft step: a level figure is already on the card's tiles.
   */
  compact: { type: Boolean, default: false },
});

const MAX_READINGS = 450;
const MIN_RANGE_M = 600;
const WIDTH = 100;
const HEIGHT = 36;

const graphId = useId();
const readings = ref([]);
watch(
  () => props.tick,
  () => {
    const reading = props.onGround ? { m: 0, ground: true } : Number.isFinite(props.altitudeM) ? { m: Math.max(0, props.altitudeM) } : null;
    if (!reading) return;
    const next = [...readings.value, { at: Date.now(), ...reading }];
    readings.value = next.length > MAX_READINGS ? next.slice(-MAX_READINGS) : next;
  },
  { immediate: true },
);

const feet = (m) => Math.round((m * 3.28084) / 100) * 100;
const number = (value) => formatNumber(value, { maximumFractionDigits: 1 });
const metric = (m) =>
  m >= 100_000
    ? t('{n} km', { n: number(Math.round(m / 1000)) })
    : m >= 1000
      ? t('{n} km', { n: formatNumber(m / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })
      : t('{n} m', { n: number(Math.round(m)) });
const SHOW = {
  metric,
  km: (m) => t('{n} km', { n: number(Math.round(m / 100) / 10) }),
  'km/s': (m) => t('{n} km/s', { n: formatNumber(m / 1000, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }),
};
// The imperial system (src/units.js): the camera reads in feet and miles, a
// satellite's height in miles and its speed in mph. Aircraft read in feet in
// both systems.
const miles = (m) => m / METRES_PER_MILE;
const IMPERIAL = {
  metric: (m) =>
    m * FEET_PER_METRE < 1000
      ? t('{n} ft', { n: number(Math.round(m * FEET_PER_METRE)) })
      : miles(m) >= 100
        ? t('{n} mi', { n: number(Math.round(miles(m))) })
        : t('{n} mi', { n: formatNumber(miles(m), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) }),
  km: (m) => t('{n} mi', { n: number(Math.round(miles(m) * 10) / 10) }),
  'km/s': (m) => t('{n} mph', { n: formatNumber(Math.round(miles(m) * 3600)) }),
};
const shown = (m) =>
  ((usesImperial() && IMPERIAL[props.unit]) || SHOW[props.unit] || ((value) => t('{n} ft', { n: number(feet(value)) })))(m);
/** The least each scale spans, so a steady figure still reads as a line. */
const LEAST = { feet: MIN_RANGE_M, km: 2000, 'km/s': 20 };

function buildGraph(list) {
  const unit = props.unit;
  if (!list.length) return null;
  const last = list[list.length - 1];
  const first = list[0];
  const start = first.at;
  const end = last.at;
  const span = Math.max(1, end - start);
  // The camera ranges from metres to the whole globe, so its heights are
  // drawn on a log scale: each zoom step is a similar rise or fall.
  const log = unit === 'metric';
  const scaled = (m) => (log ? Math.log10(Math.max(1, m)) : m);
  const heights = list.map((item) => scaled(item.m));
  const high = Math.max(...heights);
  const low = Math.min(...heights);
  // The least the scale spans: about 2,000 ft for aircraft, half a decade
  // for the camera.
  const least = log ? 0.5 : LEAST[unit] || MIN_RANGE_M;
  const pad = Math.max((least - (high - low)) / 2, (high - low) * 0.15);
  const bottom = Math.max(0, low - pad);
  const top = Math.max(high + pad, bottom + least);
  const x = (at) => WIDTH - ((end - at) / span) * WIDTH;
  const y = (m) => HEIGHT - ((scaled(m) - bottom) / (top - bottom)) * (HEIGHT - 2) - 1;
  // The readings span the full width; a single reading (a card that has
  // just opened) draws as a level line instead of a dot.
  const points = list.length > 1
    ? list.map((item) => [x(item.at), y(item.m)])
    : [[0, y(first.m)], [WIDTH, y(first.m)]];
  const line = points.map(([px, py], index) => `${index ? 'L' : 'M'}${px.toFixed(2)} ${py.toFixed(2)}`).join(' ');
  const moved = last.m - first.m;
  const feetScale = !SHOW[unit];
  const change = feetScale ? feet(last.m) - feet(first.m) : Math.abs(moved) >= Math.max(1, last.m * (unit === 'metric' ? 0.005 : 0.0005)) ? moved : 0;
  const changeText = feetScale ? t('{n} ft', { n: number(Math.abs(change)) }) : shown(Math.abs(moved));
  const minutes = Math.floor((last.at - first.at) / 60_000);
  return {
    line,
    area: `${line} L${WIDTH} ${HEIGHT} L0 ${HEIGHT} Z`,
    headY: y(last.m),
    now: last.ground ? t('On the ground') : shown(last.m),
    top: shown(log ? 10 ** top : top),
    bottom: shown(log ? 10 ** bottom : bottom),
    trend: change > 0 ? 'up' : change < 0 ? 'down' : 'level',
    change: change ? `${change > 0 ? '+' : '−'}${changeText}` : t('Level', { context: 'altitude' }),
    since: minutes >= 1 ? tn(minutes, 'Last {n} min', 'Last {n} min', { n: minutes }) : unit === 'metric' ? t('Just now') : t('Since selected'),
  };
}
/** Whether the readings have moved by a 100 ft step: a history worth drawing. */
const moved = computed(() => {
  const list = readings.value;
  const first = list.length ? feet(list[0].m) : 0;
  return list.some((item) => feet(item.m) !== first);
});
// A compact flight figure waits for a change worth drawing (a level altitude
// is on the card's tiles); the camera's height strip always shows.
const graph = computed(() => (props.compact && props.unit === 'feet' && !moved.value ? null : buildGraph(readings.value)));
</script>

<template>
  <figure v-if="graph" class="altitude-graph" :class="{ 'altitude-graph--compact': compact }" :data-trend="graph.trend">
    <figcaption class="altitude-graph__head">
      <span class="altitude-graph__label">{{ label || t('Altitude') }}</span>
      <strong class="altitude-graph__now">{{ graph.now }}</strong>
    </figcaption>
    <div class="altitude-graph__plot">
      <svg :viewBox="`0 0 ${WIDTH} ${HEIGHT}`" preserveAspectRatio="none" role="img" :aria-label="`${label || t('Altitude')} ${graph.now}, ${graph.change}`">
        <defs>
          <linearGradient :id="`${graphId}-fill`" gradientUnits="userSpaceOnUse" x1="0" :y1="0" x2="0" :y2="HEIGHT">
            <stop offset="0" class="altitude-graph__stop altitude-graph__stop--high" />
            <stop offset="0.5" class="altitude-graph__stop altitude-graph__stop--mid" />
            <stop offset="1" class="altitude-graph__stop altitude-graph__stop--low" />
          </linearGradient>
        </defs>
        <path class="altitude-graph__area" :d="graph.area" :fill="`url(#${graphId}-fill)`" />
        <path class="altitude-graph__line" :d="graph.line" />
      </svg>
      <span class="altitude-graph__head-dot" :style="{ top: `${(graph.headY / HEIGHT) * 100}%` }" aria-hidden="true"></span>
      <template v-if="!compact">
        <span class="altitude-graph__scale" aria-hidden="true">{{ graph.top }}</span>
        <span class="altitude-graph__scale altitude-graph__scale--low" aria-hidden="true">{{ graph.bottom }}</span>
      </template>
    </div>
    <p v-if="!compact" class="altitude-graph__foot">
      <span>{{ graph.since }}</span>
      <span class="altitude-graph__change">{{ graph.change }}</span>
    </p>
  </figure>
</template>
