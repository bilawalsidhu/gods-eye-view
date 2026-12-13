<script setup>
import { computed, ref, shallowRef, watch } from 'vue';
import { greatCircleKm } from '../../../geoDistance.js';
import { createPlaceTracker } from '../../../data/placeBelow.js';
import { worldClock } from '../../../time/worldClock.js';
import { groundTrackPaths, swathPath, worldLandPath } from '../../satelliteSwath.js';

const props = defineProps({
  lat: { type: Number, default: null },
  lon: { type: Number, default: null },
  active: Boolean,
  swathKm: { type: Number, default: null },
  noradId: { type: [String, Number], default: null },
  groundTrack: { type: Function, default: null },
});

const land = ref('');
const track = shallowRef(null);
const near = ref('');
const places = createPlaceTracker({
  onPlace(place) {
    near.value = place?.near || place?.division || place?.name || '';
  },
});
const marker = computed(() => track.value?.centre ?? (
  Number.isFinite(props.lat) && Number.isFinite(props.lon) ? { lat: props.lat, lon: props.lon } : null
));
const swath = computed(() => marker.value && swathPath(marker.value.lat, marker.value.lon, props.swathKm));
const coordinates = computed(() => {
  if (!marker.value) return '';
  const { lat, lon } = marker.value;
  return `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`;
});
const satelliteTime = worldClock.timeFor('satellites');
let lastSample = null;

function refresh() {
  lastSample = satelliteTime();
  let sample;
  try {
    sample = props.groundTrack?.();
  } catch {
    sample = null;
  }
  const own = props.noradId != null && String(sample?.noradId) === String(props.noradId);
  const paths = own && Array.isArray(sample?.points) && groundTrackPaths(sample.points, sample.atMs);
  track.value = paths ? { ...paths, noradId: sample.noradId, atMs: sample.atMs } : null;
  if (marker.value) places.update(marker.value.lat, marker.value.lon, Date.now(), 15);
}

watch(
  () => [props.active, props.noradId, props.groundTrack],
  ([active], _, onCleanup) => {
    places.reset();
    near.value = '';
    if (!active) {
      if (String(track.value?.noradId) !== String(props.noradId)) track.value = null;
      return;
    }
    let current = true;
    worldLandPath().then(
      path => { if (current) land.value = path; },
      () => {}, // The marker and track remain usable while land is unavailable.
    );
    refresh();
    let jumps = worldClock.getState().jumps;
    const off = worldClock.subscribe(state => {
      if (state.jumps === jumps) return;
      jumps = state.jumps;
      places.reset();
      near.value = '';
      refresh();
    });
    const isHidden = () =>
      Boolean(
        globalThis.document?.hidden ||
          globalThis.document?.visibilityState === 'hidden',
      );
    // While visible, sample once a second of wall time. A paused clock needs
    // no new propagation. Scrubs above refresh even at the same ground point.
    const timer = setInterval(() => {
      if (!isHidden() && satelliteTime() !== lastSample) refresh();
    }, 1000);
    const onVisibility = () => {
      if (!isHidden() && satelliteTime() !== lastSample) refresh();
    };
    globalThis.document?.addEventListener?.('visibilitychange', onVisibility);
    onCleanup(() => {
      current = false;
      places.reset();
      clearInterval(timer);
      globalThis.document?.removeEventListener?.(
        'visibilitychange',
        onVisibility,
      );
      off();
    });
  },
  { immediate: true },
);
// A host may replace its satellite clock independently of the page's clock.
watch(() => [props.lat, props.lon], ([lat, lon], [wasLat, wasLon]) => {
  if (!props.active || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
  if (!track.value || greatCircleKm({ lat: wasLat, lon: wasLon }, { lat, lon }) > 25) refresh();
});
</script>

<template>
  <div class="satellite-ground">
    <div class="satellite-ground__label">
      <span>{{ near }}</span><strong dir="ltr">{{ coordinates }}</strong>
    </div>
    <svg class="satellite-ground__map" viewBox="-180 -90 360 180" aria-hidden="true">
      <svg x="-180" y="-90" width="360" height="180" viewBox="-180 -90 360 180" overflow="hidden">
        <path class="satellite-ground__land" :d="land" />
        <path class="satellite-ground__grid" d="M-180 -60H180M-180 -30H180M-180 0H180M-180 30H180M-180 60H180M0 -90V90" />
        <g v-if="track" class="satellite-ground__track" :data-norad-id="track.noradId" :data-at-ms="track.atMs">
          <path class="satellite-ground__past" :d="track.past" />
          <path class="satellite-ground__future" :d="track.future" />
          <path class="satellite-ground__arrows" :d="track.arrows" />
        </g>
        <path v-if="swath" class="satellite-ground__swath" :d="swath" />
        <g v-if="marker" :transform="`translate(${marker.lon} ${-marker.lat})`">
          <circle class="satellite-ground__halo" r="4.5" />
          <circle class="satellite-ground__point" r="2" />
        </g>
      </svg>
    </svg>
    <small v-if="land" class="satellite-ground__credit" translate="no">Natural Earth</small>
  </div>
</template>
