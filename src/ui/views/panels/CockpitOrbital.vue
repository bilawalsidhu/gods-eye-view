<script setup>
import { storeToRefs } from 'pinia';
import { computed, nextTick, ref, watch } from 'vue';
import { formatNumber, getLocale, t } from '../../../i18n/index.js';
import { regionName } from '../../ownerFlag.js';
import { useCockpitStore } from '../../stores/cockpit.js';
import UiButton from '../../kit/UiButton.vue';

// The orbital view's picture HUD: the nadir reticle, sensor swath strip,
// CURRENTLY OVER pill and bottom optical zoom bar. The satellite identity
// readout lives in CockpitSubjectCard in the left column above Contact.
const { orbital } = storeToRefs(useCockpitStore());

const finite = (value) => typeof value === 'number' && Number.isFinite(value);

const zoomSteps = computed(() => orbital.value?.zoomSteps || [1]);
const zoom = computed(() => orbital.value?.zoom ?? zoomSteps.value[0]);
// The SENSOR step lands between ladder steps, e.g. 5.7×.
const zoomText = computed(() =>
  t('ZOOM {zoom}×', {
    zoom: formatNumber(zoom.value, { maximumFractionDigits: 1 }),
  }),
);
const maxZoom = computed(
  () => orbital.value?.maxZoom ?? Math.max(...zoomSteps.value),
);
const atWidest = computed(() => zoom.value <= Math.min(...zoomSteps.value));
const atTightest = computed(() => zoom.value >= maxZoom.value);

const sensor = computed(() => orbital.value?.sensor || null);
// Track-up turns the frame to the ground track; north's pointer turns back.
const trackUp = computed(() => orbital.value?.trackUp === true);
const northPointerStyle = computed(() => {
  const northDeg = orbital.value?.northDeg;
  return finite(northDeg) && northDeg !== 0
    ? { transform: `rotate(${northDeg.toFixed(1)}deg)` }
    : null;
});
// The N itself stays upright as its pointer turns.
const northLetterStyle = computed(() => {
  const northDeg = orbital.value?.northDeg;
  return finite(northDeg) && northDeg !== 0
    ? { transform: `translateX(-50%) rotate(${(-northDeg).toFixed(1)}deg)` }
    : null;
});

const sensorStripStyle = computed(() => {
  const fraction = sensor.value?.stripFraction;
  return finite(fraction) && fraction > 0
    ? { width: `${(fraction * 100).toFixed(3)}%` }
    : null;
});
const sensorText = computed(() => {
  const km = sensor.value?.swathKm;
  if (!finite(km)) return '';
  const look = orbital.value?.look;
  if (look?.offset === true) {
    const scale = look.swathScale;
    if (!finite(scale)) return '';
    return t('SENSOR SWATH ≈ {value} KM', {
      value: formatNumber(km * scale, { maximumFractionDigits: 1 }),
    });
  }
  return t('SENSOR SWATH {value} KM', {
    value: formatNumber(km, { maximumFractionDigits: 1 }),
  });
});
const sensorStepShown = computed(
  () =>
    finite(sensor.value?.zoom) &&
    finite(orbital.value?.footprintKm) &&
    orbital.value?.look?.offset !== true,
);

// A focused control that turns off hands focus on instead of dropping it to
// the page. The nadir reset button lives in CockpitSubjectCard, so fall back
// to querying it by id.
const zoomInButton = ref(null);
const zoomOutButton = ref(null);
const sensorButton = ref(null);
const handFocus = (from, to) => {
  if (!from?.$el || document.activeElement !== from.$el) return;
  nextTick(() => {
    const target = to();
    const el = target?.$el ?? target ?? document.getElementById('map-view-switch');
    el?.focus?.({ preventScroll: true });
  });
};
watch(
  atTightest,
  (now) => now && handFocus(zoomInButton.value, () => zoomOutButton.value),
  { flush: 'pre' },
);
watch(
  atWidest,
  (now) => now && handFocus(zoomOutButton.value, () => zoomInButton.value),
  { flush: 'pre' },
);
watch(
  sensorStepShown,
  (shown) =>
    !shown &&
    handFocus(sensorButton.value, () => {
      const nadir = document.getElementById('cockpit-orbital-nadir');
      const card = nadir?.closest?.('#cockpit-subject-card');
      if (nadir && !nadir.hidden && card?.dataset.collapsed !== 'true')
        return nadir;
      return (
        document.getElementById('cockpit-subject-toggle') ??
        document.getElementById('map-view-switch')
      );
    }),
  { flush: 'pre' },
);

const swathText = computed(() => {
  const tilted = orbital.value?.look?.offset === true;
  const km = tilted ? orbital.value?.look?.swathKm : orbital.value?.footprintKm;
  if (!finite(km)) return '';
  const digits = km < 10 ? 1 : 0;
  const value = formatNumber(km, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return tilted
    ? t('SWATH ≈ {value} KM', { value })
    : t('SWATH {value} KM', { value });
});

const placeText = computed(() => {
  const place = orbital.value?.place;
  if (place === undefined) return '';
  if (!place) return '';
  if (place.kind !== 'country') return place.name || '';
  const country =
    (place.countryCode && regionName(place.countryCode, getLocale())) ||
    place.name ||
    '';
  const region = place.division
    ? t('{division}, {country}', { division: place.division, country })
    : country;
  return place.near
    ? t('{region} · near {place}', { region, place: place.near })
    : region;
});

const mount = computed(() => orbital.value?.mount ?? null);
const transition = computed(() => orbital.value?.transition || {});
const lensStyle = computed(() => {
  const blurPx = transition.value.blurPx;
  return {
    '--cockpit-orbital-blur': `${finite(blurPx) && blurPx > 0 ? blurPx.toFixed(2) : 0}px`,
  };
});
</script>

<template>
  <section id="cockpit-orbital" class="cockpit-orbital" :class="{ 'cockpit-orbital-focusing': transition.active }" :style="lensStyle" :aria-label="t('Orbital view')" :hidden="!orbital">
    <template v-if="orbital">
      <div class="cockpit-orbital-lens" aria-hidden="true"></div>
      <!-- The nadir reticle and its north pointer; a view from the station has no ground point at its centre. -->
      <div v-if="mount === null" class="cockpit-orbital-reticle" :class="{ 'cockpit-orbital-reticle-lock': transition.lockTick }" aria-hidden="true">
        <span class="cockpit-orbital-bracket cockpit-orbital-bracket-tl"></span>
        <span class="cockpit-orbital-bracket cockpit-orbital-bracket-tr"></span>
        <span class="cockpit-orbital-bracket cockpit-orbital-bracket-bl"></span>
        <span class="cockpit-orbital-bracket cockpit-orbital-bracket-br"></span>
        <span class="cockpit-orbital-cross"></span>
        <!-- North on the frame: at the top while north-up, turned with the ground track while track-up. -->
        <span class="cockpit-orbital-north-pointer" :style="northPointerStyle">
          <span class="cockpit-orbital-north-tick"></span>
          <span v-if="trackUp" class="cockpit-orbital-north-letter" :style="northLetterStyle">{{ t('N') }}</span>
        </span>
      </div>
      <!-- The imaging sensor's swath, to scale across the view. -->
      <div v-if="sensorStripStyle" class="cockpit-orbital-sensor-strip" :style="sensorStripStyle" aria-hidden="true"></div>
      <!-- Under the vision selector: where the ground track is. -->
      <p v-if="placeText" id="cockpit-orbital-over" class="cockpit-orbital-over"><span>{{ t('CURRENTLY OVER') }}</span> <strong>{{ placeText }}</strong></p>
      <div id="cockpit-orbital-optics" class="cockpit-orbital-optics">
        <UiButton id="cockpit-orbital-zoom-out" ref="zoomOutButton" class="cockpit-orbital-zoom-button" :disabled="atWidest" :aria-label="t('Zoom out')" :title="t('Zoom out (−)')" aria-keyshortcuts="- _">−</UiButton>
        <span class="cockpit-orbital-zoom" aria-live="polite">{{ zoomText }}</span>
        <UiButton id="cockpit-orbital-zoom-in" ref="zoomInButton" class="cockpit-orbital-zoom-button" :disabled="atTightest" :aria-label="t('Zoom in')" :title="t('Zoom in (+)')" aria-keyshortcuts="+ =">+</UiButton>
        <span v-if="swathText" class="cockpit-orbital-swath">{{ swathText }}</span>
        <span v-if="sensorText" class="cockpit-orbital-swath cockpit-orbital-sensor-swath">{{ sensorText }}</span>
        <UiButton v-if="sensorStepShown" id="cockpit-orbital-sensor" ref="sensorButton" class="cockpit-orbital-sensor-step" :aria-label="t('Zoom to the imaging sensor swath')" :title="t('Zoom to the imaging sensor swath')">{{ t('SENSOR') }}</UiButton>
      </div>
    </template>
  </section>
</template>
