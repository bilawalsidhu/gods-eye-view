<script setup>
import { storeToRefs } from 'pinia';
import { computed, nextTick, ref, watch } from 'vue';
import { formatNumber, getLocale, t } from '../../../i18n/index.js';
import {
  formatCockpitCoordinate,
  formatTleEpochUtc,
  tleAgeParts,
} from '../../cockpitPresentation.js';
import OwnerFlag, { useShownOwnerMark } from './OwnerFlag.vue';
import { countryName } from '../../../data/wikidataCities.js';
import { useCockpitStore } from '../../stores/cockpit.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';

// The orbital view's HUD: a nadir reticle over the picture, the satellite's
// identity and orbit, and the optical zoom. The Cockpit controller presents
// it, drives the zoom step's blur and lock tick, and keeps the zoom buttons'
// listeners; this view only reflects the store.

const cockpit = useCockpitStore();
const { orbital } = storeToRefs(cockpit);
const previousSatellite = computed(() => orbital.value?.navigation?.previous);
const nextSatellite = computed(() => orbital.value?.navigation?.next);

const navigationPending = computed(() => orbital.value?.navigation?.pending === true);
const previousOff = computed(() => !previousSatellite.value && !navigationPending.value);
const nextOff = computed(() => !nextSatellite.value && !navigationPending.value);

function rideSatellite(target) {
  if (target) cockpit.act('rideOrbitalSatellite', target.id);
}

// A moved Closest satellites row regains focus. Riding or removing the row
// hands focus to the readout's panel toggle.
const previousButton = ref(null);
const nextButton = ref(null);
const readoutToggle = ref(null);
function rideContact(target, event) {
  const row = event?.currentTarget;
  if (row) handFocus({ $el: row }, () => readoutToggle.value);
  rideSatellite(target);
}
watch(
  () => orbital.value?.navigation?.closest?.map(({ id }) => id).join(),
  () => {
    const row = document.activeElement?.closest?.('.cockpit-orbital-contact');
    if (row)
      nextTick(() => {
        // Preserve focus if another hand-off already moved it.
        const active = document.activeElement;
        if (active && active !== document.body) return;
        (row.isConnected ? row : readoutToggle.value?.$el)?.focus({
          preventScroll: true,
        });
      });
  },
  { flush: 'pre' },
);

const finite = (value) => typeof value === 'number' && Number.isFinite(value);

const altitudeText = computed(() => {
  const altitudeM = orbital.value?.altitudeM;
  return finite(altitudeM)
    ? t('{value} KM', {
        value: formatNumber(Math.round(altitudeM / 1000)),
      })
    : '—';
});

const velocityText = computed(() => {
  const velocityMps = orbital.value?.velocityMps;
  return finite(velocityMps)
    ? t('{value} KM/S', {
        value: formatNumber(velocityMps / 1000, {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }),
      })
    : null;
});

const subPointText = computed(() => {
  const { latitude, longitude } = orbital.value || {};
  if (!finite(latitude) || !finite(longitude)) return '—';
  return `${formatCockpitCoordinate(latitude, 'N', 'S')} ${formatCockpitCoordinate(longitude, 'E', 'W')}`;
});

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

// The imaging sensor's Swath and Reach, drawn on the ground by the Cockpit:
// their widths as readouts (~ where no source confirmed them), and the SENSOR
// step that zooms the view to its narrowest swath. Off nadir the readouts
// stay as they are, since the bands on the ground do not move with the
// view, and the SENSOR step, a nadir framing, is hidden.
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

const sensorText = computed(() => {
  const km = sensor.value?.swathKm;
  if (!finite(km)) return '';
  // As published, the width of the Swath drawn on the ground: 13.1 km,
  // 185 km. Tilting the view does not change where the sensor images.
  return t('SENSOR SWATH {value} KM', {
    value: `${sensor.value.swathApprox ? '~' : ''}${formatNumber(km, { maximumFractionDigits: 1 })}`,
  });
});
// Where it can point: either side of the track, or to one side for a radar.
const REACH_SIDES = { right: 'RIGHT', left: 'LEFT' };
const reachText = computed(() => {
  const km = sensor.value?.reachKm;
  if (!finite(km)) return '';
  const value = `${sensor.value.reachApprox ? '~' : ''}${formatNumber(Math.round(km))}`;
  const side = REACH_SIDES[sensor.value.reachSide];
  return side
    ? t('REACH {side} {value} KM', { side: t(side), value })
    : t('REACH ±{value} KM', { value });
});
// The Swath of a satellite that images only where it is tasked is where its
// sensor would look straight down, not where it is imaging.
const swathTitle = computed(() =>
  [
    t('Swath: what the sensor sees in its standard mode (straight down for optical)'),
    sensor.value?.tasked ? t('Not where it is imaging now') : '',
  ]
    .filter(Boolean)
    .join('\n'),
);
const sensorStepLabel = computed(() =>
  sensor.value?.zoomMode
    ? t('Zoom to the imaging sensor swath ({mode})', {
        mode: sensor.value.zoomMode,
      })
    : t('Zoom to the imaging sensor swath'),
);
const sensorStepShown = computed(
  () =>
    finite(sensor.value?.zoom) &&
    finite(orbital.value?.footprintKm) &&
    orbital.value?.look?.offset !== true,
);

// A focused control that turns off (a zoom button at the end of its range,
// SENSOR as the view tilts away) hands focus on instead of dropping it to the
// page. The watchers run before the re-render, while it still has focus.
// Each ref holds a UiButton, whose element is its `$el`.
const zoomInButton = ref(null);
const zoomOutButton = ref(null);
const sensorButton = ref(null);
const nadirButton = ref(null);
const handFocus = (from, to) => {
  if (!from?.$el || document.activeElement !== from.$el) return;
  nextTick(() =>
    (to()?.$el ?? document.getElementById('map-view-switch'))?.focus({
      preventScroll: true,
    }),
  );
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
  // NADIR sits in the details, hidden while they are collapsed.
  (shown) =>
    !shown &&
    handFocus(sensorButton.value, () =>
      readoutCollapsed.value ? null : nadirButton.value,
    ),
  { flush: 'pre' },
);

// While a hop is under way the buttons wait (aria-disabled) and keep focus.
// One that turns off for good hands focus to the panel toggle.
watch(nextOff, (off) => off && handFocus(nextButton.value, () => readoutToggle.value), { flush: 'pre' });
watch(previousOff, (off) => off && handFocus(previousButton.value, () => readoutToggle.value), { flush: 'pre' });

// At nadir the footprint; tilted, the approximate width at the view's
// centre, marked ≈.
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

// What the sub-satellite point is over: nothing until the first lookup
// lands; on land the division as Natural Earth names it and the country in
// the reader's language, with the populated place in view from 8x; at sea
// the Natural Earth name.
const placeText = computed(() => {
  const place = orbital.value?.place;
  if (place === undefined) return '';
  // No feature holds the point (a gap at a simplified coastline): say
  // nothing rather than call land open ocean.
  if (!place) return '';
  if (place.kind !== 'country') return place.name || '';
  const country =
    (place.countryCode && countryName(place.countryCode, getLocale(), null)) ||
    place.name ||
    '';
  const region = place.division
    ? t('{division}, {country}', { division: place.division, country })
    : country;
  return place.near
    ? t('{region} · near {place}', { region, place: place.near })
    : region;
});

// Over water, the first land along the ground track: its country in the
// reader's language (an island it names first), how far and how soon.
const landfallText = computed(() => {
  const landfall = orbital.value?.landfall;
  if (!landfall || !finite(landfall.distanceKm)) return '';
  const country =
    (landfall.countryCode &&
      countryName(landfall.countryCode, getLocale(), null)) ||
    landfall.name ||
    '';
  const where = landfall.island
    ? t('{division}, {country}', { division: landfall.island, country })
    : country;
  return [
    where,
    t('{value} KM', {
      value: formatNumber(Math.round(landfall.distanceKm)),
    }),
    landfall.eta || '',
  ]
    .filter(Boolean)
    .join(' · ');
});

const shownMark = useShownOwnerMark(() => orbital.value?.owner, () => orbital.value?.noradId);

// NORAD · COSPAR · TLE epoch, and the two element lines on request.
const identParts = computed(() => {
  const o = orbital.value;
  if (!o) return [];
  // A module with no catalog entry (the Cupola) shows its facts instead.
  if (Array.isArray(o.facts) && o.facts.length) return [...o.facts];
  const parts = [];
  if (o.noradId !== null && o.noradId !== undefined && o.noradId !== '')
    parts.push(t('NORAD {id}', { id: String(o.noradId) }));
  if (o.cosparId) parts.push(o.cosparId);
  const epoch = formatTleEpochUtc(o.tle?.epochMs);
  if (epoch) parts.push(t('EPOCH {time}', { time: epoch }));
  const age = tleAgeParts(o.tleAgeMs);
  if (age?.unit === 'under-hour') parts.push(t('<1 H OLD'));
  else if (age?.unit === 'hours')
    parts.push(t('{value} H OLD', { value: formatNumber(age.value) }));
  else if (age?.unit === 'days')
    parts.push(t('{value} D OLD', { value: formatNumber(age.value) }));
  return parts;
});
const identText = computed(() => identParts.value.join(' · '));
const tleText = computed(() => {
  const tle = orbital.value?.tle;
  return tle?.line1 && tle?.line2 ? `${tle.line1}\n${tle.line2}` : '';
});
const tleOpen = ref(false);
const readoutCollapsed = ref(false);
// Another satellite starts with its element set folded.
watch(
  () => orbital.value?.noradId ?? null,
  () => {
    tleOpen.value = false;
  },
);

// The off-nadir tilt; an untilted view shows no readout or reset.
const look = computed(() => orbital.value?.look || { offset: false });
// Riding the station from a mount on its 3D model: the view's name, or null
// for the straight-down picture every other satellite has.
const mount = computed(() => orbital.value?.mount ?? null);
// The station offers several views; with two or more, the arrows step through them.
const mountViews = computed(() => orbital.value?.mountViews ?? 0);
// A ground focus names its target in a polite live region; the angle,
// which changes every update, is left out of it.
const focusText = computed(() => {
  const label = look.value.focus?.label;
  return label ? t('FOCUS · {name}', { name: label }) : '';
});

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
      <!-- The map overlay: outlines and callouts the Cockpit paints after each frame (src/ui/cockpitOrbitalGeoOverlay.js). -->
      <canvas v-if="mount === null" id="cockpit-orbital-geo" class="cockpit-orbital-geo" aria-hidden="true"></canvas>
      <div v-if="mount === null" id="cockpit-orbital-geo-labels" class="cockpit-orbital-geo-labels" aria-hidden="true"></div>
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
      <!-- Under the vision selector: where the ground track is. -->
      <p v-if="placeText || landfallText" id="cockpit-orbital-over" class="cockpit-orbital-over"><template v-if="placeText"><span>{{ t('CURRENTLY OVER') }}</span> <strong>{{ placeText }}</strong></template> <span v-if="landfallText" class="cockpit-orbital-landfall"><span>{{ t('LAND AHEAD') }}</span> <em>{{ landfallText }}</em></span></p>
      <aside id="cockpit-orbital-readout" class="cockpit-orbital-readout cockpit-context-window" :aria-label="t('Satellite')" :data-collapsed="String(readoutCollapsed)">
        <header class="cockpit-card-header cockpit-orbital-summary">
          <p class="cockpit-orbital-kicker">{{ mount !== null ? t('STATION VIEW · {name}', { name: mount }) : look.offset ? t('ORBITAL VIEW · OFF-NADIR') : t('ORBITAL VIEW · NADIR') }}</p>
          <nav class="cockpit-card-actions" :aria-label="t('Step between satellites')">
            <UiButton ref="previousButton" :label="t('Previous')" :title="previousSatellite?.label" :disabled="previousOff" :aria-disabled="navigationPending && !previousSatellite ? 'true' : undefined" @click="rideSatellite(previousSatellite)">
              <UiIcon name="skip_previous" :size="null" />
            </UiButton>
            <UiButton ref="nextButton" :label="t('Next')" :title="nextSatellite?.label" :disabled="nextOff" :aria-disabled="navigationPending && !nextSatellite ? 'true' : undefined" @click="rideSatellite(nextSatellite)">
              <UiIcon name="skip_next" :size="null" />
            </UiButton>
            <UiButton ref="readoutToggle" :label="readoutCollapsed ? t('Expand panel') : t('Collapse panel')" :aria-expanded="String(!readoutCollapsed)" aria-controls="cockpit-orbital-details" @click="readoutCollapsed = !readoutCollapsed">
              <UiIcon :name="readoutCollapsed ? 'chevron_right' : 'chevron_left'" :size="null" />
            </UiButton>
          </nav>
        </header>
        <div v-show="!readoutCollapsed" id="cockpit-orbital-details">
          <div class="cockpit-orbital-title">
            <OwnerFlag :mark="shownMark" picture-class="cockpit-orbital-flag" badge-class="cockpit-orbital-owner-badge" :badge-as-image="false" />
            <p class="cockpit-orbital-name">{{ orbital.name }}</p>
          </div>
          <p v-if="orbital.operator" class="cockpit-orbital-operator">{{ orbital.operator }}</p>
          <p v-if="orbital.classLabel" class="cockpit-orbital-class">{{ orbital.classLabel }}</p>
          <div v-if="identText" class="cockpit-orbital-ident">
            <!-- Wraps between parts, never inside a date. -->
            <span class="cockpit-orbital-ident-text"><template v-for="(part, index) in identParts" :key="index"><template v-if="index"> · </template><span class="cockpit-orbital-ident-part">{{ part }}</span></template></span>
            <UiButton v-if="tleText" id="cockpit-orbital-tle-toggle" class="cockpit-orbital-tle-toggle" :aria-expanded="String(tleOpen)" aria-controls="cockpit-orbital-tle" :aria-label="tleOpen ? t('Hide the two-line element set') : t('Show the two-line element set')" :title="tleOpen ? t('Hide the two-line element set') : t('Show the two-line element set')" @click="tleOpen = !tleOpen">{{ t('TLE') }}</UiButton>
          </div>
          <pre v-if="tleText" v-show="tleOpen" id="cockpit-orbital-tle" class="cockpit-orbital-tle" :aria-label="t('Two-line element set')">{{ tleText }}</pre>
          <dl class="cockpit-orbital-data">
            <div class="cockpit-orbital-datum">
              <dt>{{ t('ALTITUDE') }}</dt>
              <dd class="cockpit-orbital-altitude">{{ altitudeText }}</dd>
            </div>
            <div v-if="velocityText" class="cockpit-orbital-datum">
              <dt>{{ t('ORBITAL VELOCITY') }}</dt>
              <dd class="cockpit-orbital-velocity">{{ velocityText }}</dd>
            </div>
            <div class="cockpit-orbital-datum">
              <dt>{{ t('SUB-SATELLITE POINT') }}</dt>
              <dd class="cockpit-orbital-subpoint">{{ subPointText }}</dd>
            </div>
          </dl>
          <p v-if="mount === null" class="cockpit-orbital-north">{{ trackUp ? t('TRACK UP') : t('NORTH UP') }}</p>
          <!-- A station view: which one it is, and the step to the next. -->
          <div v-if="mount !== null && mountViews > 1" class="cockpit-orbital-look cockpit-orbital-views">
            <UiButton id="cockpit-orbital-view-previous" class="cockpit-orbital-nadir cockpit-orbital-view-step" :aria-label="t('Previous station view')" :title="t('Previous station view')"><UiIcon name="chevron_left" :size="null" /></UiButton>
            <span id="cockpit-orbital-view-name" class="cockpit-orbital-look-readout" aria-live="polite">{{ mount }}</span>
            <UiButton id="cockpit-orbital-view-next" class="cockpit-orbital-nadir cockpit-orbital-view-step" :aria-label="t('Next station view')" :title="t('Next station view')"><UiIcon name="chevron_right" :size="null" /></UiButton>
          </div>
          <!-- Shown only while the view is tilted off nadir: where it looks and the way back. -->
          <div v-if="look.offset" class="cockpit-orbital-look">
            <span id="cockpit-orbital-look-readout" class="cockpit-orbital-look-readout" :aria-live="look.focus ? 'off' : 'polite'">{{ look.readout }}</span>
            <UiButton id="cockpit-orbital-nadir" ref="nadirButton" class="cockpit-orbital-nadir" :aria-label="mount !== null ? t('Return to the default view') : t('Return the view to nadir')" :title="mount !== null ? t('Return to the default view') : t('Return to nadir (Home or 0)')" aria-keyshortcuts="Home 0">{{ mount !== null ? t('RESET') : t('NADIR') }}</UiButton>
          </div>
          <p id="cockpit-orbital-focus" class="cockpit-orbital-focus" aria-live="polite">{{ focusText }}</p>
          <section v-if="orbital.navigation?.closest?.length" class="cockpit-orbital-contacts" :aria-label="t('Closest satellites')">
            <h3>{{ t('Closest satellites') }}</h3>
            <ol>
              <li v-for="satellite in orbital.navigation.closest" :key="satellite.id">
                <UiButton class="cockpit-orbital-contact" @click="rideContact(satellite, $event)">
                  <span :title="satellite.label">{{ satellite.label }}</span>
                  <span>{{ satellite.distance }}</span>
                </UiButton>
              </li>
            </ol>
          </section>
        </div>
      </aside>
      <div class="cockpit-orbital-optics">
        <UiButton id="cockpit-orbital-zoom-out" ref="zoomOutButton" class="cockpit-orbital-zoom-button" :disabled="atWidest" :aria-label="t('Zoom out')" :title="t('Zoom out (−)')" aria-keyshortcuts="- _"><UiIcon name="remove" :size="16" /></UiButton>
        <span class="cockpit-orbital-zoom" aria-live="polite">{{ zoomText }}</span>
        <UiButton id="cockpit-orbital-zoom-in" ref="zoomInButton" class="cockpit-orbital-zoom-button" :disabled="atTightest" :aria-label="t('Zoom in')" :title="t('Zoom in (+)')" aria-keyshortcuts="+ ="><UiIcon name="add" :size="16" /></UiButton>
        <span v-if="swathText" class="cockpit-orbital-swath">{{ swathText }}</span>
        <span v-if="sensorText" class="cockpit-orbital-swath cockpit-orbital-sensor-swath" :title="swathTitle">{{ sensorText }}</span>
        <span v-if="reachText" class="cockpit-orbital-swath cockpit-orbital-sensor-reach" :title="t('Reach: where it can point')">{{ reachText }}</span>
        <UiButton v-if="sensorStepShown" id="cockpit-orbital-sensor" ref="sensorButton" class="cockpit-orbital-sensor-step" :aria-label="sensorStepLabel" :title="sensorStepLabel">{{ t('SENSOR') }}</UiButton>
      </div>
    </template>
  </section>
</template>
