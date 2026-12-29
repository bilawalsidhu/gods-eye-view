<script setup>
import { storeToRefs } from 'pinia';
import { computed, ref, watch } from 'vue';
import { t } from '../../i18n/index.js';
import {
  createInstrumentState,
  createRouteState,
} from '../cockpitInstrumentState.js';
import { vClassToggle } from '../rail/classToggle.js';
import { useCockpitStore } from '../stores/cockpit.js';
import { STYLE_PRESET_BUTTONS } from '../visualPresets.js';
import { useGlobeActionsStore } from '../stores/globeActions.js';
import CockpitBriefing from './panels/CockpitBriefing.vue';
import CockpitContext from './panels/CockpitContext.vue';
import CockpitOrbital from './panels/CockpitOrbital.vue';
import CockpitProgress from './panels/CockpitProgress.vue';
import CockpitRadar from './panels/CockpitRadar.vue';
import CockpitRollingValue from './panels/CockpitRollingValue.vue';
import CockpitUtilityControls from './panels/CockpitUtilityControls.vue';
import UiButton from '../kit/UiButton.vue';
import UiIcon from '../kit/UiIcon.vue';
import UiKbd from '../kit/UiKbd.vue';

// The Cockpit HUD. The Cockpit controller presents the instruments and the
// destination arrow on every HUD update; until it does, they show the state
// they start in. Its look is picked in its Visual panel
// (CockpitUtilityControls), with the same tiles as the main page's. The controller also publishes
// which surfaces are shown and the utility strip's measured layout; the
// layout pass stays with it, and the controls keep its listeners.
const {
  presence,
  instruments,
  route,
  utilityLayout,
  vision,
  orbital: orbitalView,
} = storeToRefs(useCockpitStore());
const active = computed(() => Boolean(presence.value?.active));
// Says the look's name when it changes during a view (the keys 1–6 work with
// the Visual panel closed); entering one says nothing.
const lookStatus = ref('');
watch([active, () => vision.value?.style], ([on, style], [was, previous]) => {
  if (!on || !was) lookStatus.value = '';
  else if (style !== previous) {
    const look = STYLE_PRESET_BUTTONS.find(({ name }) => name === style);
    lookStatus.value = look ? t(look.label) : '';
  }
});
// A vessel subject swaps the aviation readouts for bridge ones.
const bridge = computed(() => presence.value?.subjectKind === 'vessel');
// A satellite subject keeps only its orbital HUD over the nadir picture.
const orbital = computed(() => presence.value?.subjectKind === 'satellite');
// An application provider's subject (src/cockpitSubjectProviders.js): a
// window view whose readouts, labels and texts the provider words.
const generic = computed(() => presence.value?.subjectGeneric === true);
const labels = computed(() => presence.value?.subjectLabels ?? null);
// The station is ridden from a mount on its 3D model: the arrows look about
// it and Home returns to it, where the nadir picture tilts and returns to nadir.
const stationView = computed(() => (orbitalView.value?.mount ?? null) !== null);
// The arrows tilt the nadir picture and Home returns it to nadir; any other
// view they look about, and Home resets.
const tilts = computed(() => orbital.value && !stationView.value);
const subject = computed(() =>
  generic.value
    ? presence.value.subjectKind
    : bridge.value
      ? 'vessel'
      : orbital.value
        ? 'satellite'
        : 'aircraft',
);
const hudLabel = computed(() =>
  generic.value
    ? labels.value?.view
    : bridge.value
      ? t('Ship bridge view')
      : orbital.value
        ? t('Satellite orbital view')
        : t('Aircraft cockpit view'),
);
const exitLabel = computed(() =>
  generic.value
    ? labels.value?.exit
    : bridge.value
      ? t('Exit bridge view')
      : orbital.value
        ? t('Exit orbital view')
        : t('Exit cockpit view'),
);
const exitText = computed(() =>
  generic.value
    ? labels.value?.exitText
    : bridge.value
      ? t('EXIT BRIDGE')
      : orbital.value
        ? t('EXIT ORBIT')
        : t('EXIT COCKPIT'),
);
// Look-around: on a bridge, or in a provider's view that has it.
const looks = computed(
  () => bridge.value || (generic.value && Boolean(presence.value?.subjectLook)),
);
const aheadLabel = computed(() =>
  generic.value
    ? presence.value?.subjectLook?.aheadLabel
    : t('Look ahead: turn the bridge view back to the bow'),
);
const veilStyle = computed(() => ({
  opacity: String(hud.value.veil?.level ?? 0),
}));
const globe = useGlobeActionsStore();
const { resetBusy } = storeToRefs(globe);
const initialInstruments = createInstrumentState();
const initialRoute = createRouteState();
const hud = computed(() => instruments.value ?? initialInstruments);
// The bridge tape scrolls continuously: its minor ticks shift with the
// division nearest the caret.
const tapeShift = computed(
  () => hud.value.compass?.find((division) => division.active)?.slot ?? 0,
);
const direction = computed(() => (route.value ?? initialRoute).direction);
// Where a bridge view is turned; an aircraft's always rests.
const look = computed(() => hud.value.look ?? initialInstruments.look);
// The utility strip's measured anchor and height limits; a null value leaves
// the stylesheet's fallback.
const utilityStyle = computed(() => ({
  '--cockpit-utility-top': utilityLayout.value?.top ?? null,
  '--cockpit-utility-max-height': utilityLayout.value?.maxHeight ?? null,
  '--cockpit-utility-expanded-max-height':
    utilityLayout.value?.expandedMaxHeight ?? null,
}));
const tickStyle = (tick) =>
  tick.slot === null
    ? undefined
    : { '--slot': tick.slot, '--depth': tick.depth, '--curve': tick.curve };
</script>

<template>
  <!-- Aircraft first-person view, a vessel's bridge or a satellite's nadir view. It can be entered from the visible view switcher. -->
  <section id="cockpit-hud" :aria-label="hudLabel" :hidden="!active" :data-subject="subject" :data-generic="generic ? '' : undefined" :data-progress="generic && hud.progress ? '' : undefined" :style="utilityStyle" v-class-toggle="{ 'signals-active': active, 'context-active': Boolean(presence?.context) }" :data-layer="orbital ? 'satellites' : hud.layer ?? undefined">
    <!-- A provider's view may darken the picture (a veil), the HUD above it. -->
    <div v-if="generic && hud.veil" class="cockpit-veil" :class="{ streaks: hud.veil.streaks }" :style="veilStyle" aria-hidden="true"></div>
    <!-- In orbit the picture keeps only the nadir reticle, readout and zoom. -->
    <CockpitOrbital v-if="orbital" />
    <div v-if="!orbital" class="cockpit-visor-shell" aria-hidden="true">
      <!-- A ship's bridge keeps no roll arc or pitch ladder. -->
      <div v-if="!bridge && !generic" class="cockpit-roll-arc">
        <span style="--slot:-3;--depth:3">−30</span>
        <span style="--slot:-2;--depth:2">−20</span>
        <span style="--slot:-1;--depth:1">−10</span>
        <span class="active" style="--slot:0;--depth:0">0</span>
        <span style="--slot:1;--depth:1">+10</span>
        <span style="--slot:2;--depth:2">+20</span>
        <span style="--slot:3;--depth:3">+30</span>
      </div>
      <div v-if="!bridge && !generic" class="cockpit-pitch-rail cockpit-pitch-rail-left">
        <span>+20</span><span>+10</span><span class="active">00</span><span>−10</span><span>−20</span>
      </div>
      <div v-if="!bridge && !generic" class="cockpit-pitch-rail cockpit-pitch-rail-right">
        <span>+20</span><span>+10</span><span class="active">00</span><span>−10</span><span>−20</span>
      </div>
      <div class="cockpit-horizon-guide">
        <span></span><small>{{ t('LEVEL') }}</small><span></span>
      </div>
      <div id="cockpit-route-direction" class="cockpit-route-direction" :hidden="!direction.visible" :aria-label="t('Estimated destination direction')" :style="direction.angle === null ? undefined : { '--route-angle': direction.angle }">
        <svg class="cockpit-route-chevron" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M12 2 4.58 19.93c-.34.83.51 1.63 1.31 1.27L12 18.47l6.11 2.73c.8.36 1.65-.44 1.31-1.27L12 2Z" />
        </svg>
        <small id="cockpit-route-direction-label">{{ direction.label }}</small>
      </div>
      <div v-if="!generic && !bridge" class="cockpit-visor-status cockpit-visor-status-left">{{ t('OPTICAL PLANE · 01') }}</div>
      <div v-if="!generic" class="cockpit-visor-status cockpit-visor-status-right">{{ bridge ? (hud.trackSource === 'course' ? t('COURSE HOLD · AIS') : hud.trackSource === 'heading' ? t('HEADING HOLD · AIS') : t('NO HEADING · AIS')) : t('VISOR LOCK · ACTIVE') }}</div>
    </div>
    <div v-if="!orbital && !generic" id="cockpit-speed-rim" class="cockpit-altitude-rim cockpit-speed-rim" v-class-toggle="{ unavailable: hud.speedRim.unavailable }">
      <span class="cockpit-altitude-rim-label">{{ bridge ? t('SPEED OVER GROUND · KTS') : t('GROUND SPEED · KTS') }}</span>
      <div class="cockpit-altitude-rim-rail"></div>
      <div class="cockpit-altitude-rim-scale">
        <span v-for="(tick, index) in hud.speedRim.ticks" :key="index" data-speed-rim-tick :hidden="tick.hidden" :class="{ major: tick.major }" :style="tickStyle(tick)"><b>{{ tick.label }}</b><i></i></span>
      </div>
      <div class="cockpit-altitude-rim-pointer">
        <UiIcon name="arrow_right" :size="null" />
        <strong id="cockpit-speed-rim-value">{{ hud.speedRim.value }}</strong>
      </div>
    </div>
    <div v-if="!orbital && !generic" id="cockpit-altitude-rim" class="cockpit-altitude-rim" :hidden="bridge" v-class-toggle="{ unavailable: hud.altitudeRim.unavailable }">
      <span class="cockpit-altitude-rim-label">{{ t('ALTITUDE · FT') }}</span>
      <div class="cockpit-altitude-rim-rail"></div>
      <div class="cockpit-altitude-rim-scale">
        <span v-for="(tick, index) in hud.altitudeRim.ticks" :key="index" data-altitude-rim-tick :hidden="tick.hidden" :class="{ major: tick.major }" :style="tickStyle(tick)"><b>{{ tick.label }}</b><i></i></span>
      </div>
      <div class="cockpit-altitude-rim-pointer">
        <strong id="cockpit-altitude-rim-value">{{ hud.altitudeRim.value }}</strong>
        <UiIcon name="arrow_left" :size="null" />
      </div>
    </div>
    <div class="cockpit-topline">
      <div>
        <span class="cockpit-kicker">{{ generic ? hud.kicker : bridge ? t('BRIDGE VIEW') : t('FIRST PERSON') }}</span>
        <strong id="cockpit-callsign">{{ hud.callsign }}</strong>
        <span id="cockpit-aircraft-meta" v-class-toggle="{ emergency: hud.meta.emergency }" class="cockpit-aircraft-meta" :data-tone="generic ? hud.meta.tone : undefined">{{ hud.meta.text }}</span>
      </div>
    </div>
    <UiIcon v-if="!orbital && !generic" name="my_location" class="cockpit-reticle" :size="null" />
    <!-- A provider's banner: a status that names where the subject is. -->
    <div v-if="generic && hud.banner" class="cockpit-banner" role="status" :data-tone="hud.banner.tone">
      <strong>{{ hud.banner.title }}</strong>
      <small v-if="hud.banner.detail">{{ hud.banner.detail }}</small>
    </div>
    <!-- A view turned off its rest says where it looks and offers the way back. -->
    <div v-if="looks" class="cockpit-look" :hidden="!look.offset">
      <span id="cockpit-look-readout" class="cockpit-look-readout" aria-live="polite">{{ look.readout }}</span>
      <UiButton id="cockpit-look-ahead" class="cockpit-look-ahead" :aria-label="aheadLabel" :title="t('Look ahead (Home or 0)')" aria-keyshortcuts="Home 0">
        <span>{{ t('LOOK AHEAD') }}</span>
      </UiButton>
    </div>
    <div v-if="!orbital" class="cockpit-compass" :aria-label="generic ? hudLabel : bridge ? t('Current vessel heading') : t('Current aircraft heading')">
      <div class="cockpit-instrument-row">
        <!-- A provider's HUD view without a speed has no speed readout. -->
        <div v-if="!generic || hud.speed" class="cockpit-readout cockpit-speed">
          <span v-if="!generic" class="cockpit-readout-label">{{ bridge ? t('SPEED OVER GROUND') : t('GROUND SPEED') }}</span>
          <span v-else-if="hud.speedTag" class="cockpit-readout-label cockpit-speed-tag" :data-tone="hud.speedTone">{{ hud.speedTag }}</span>
          <CockpitRollingValue id="cockpit-speed-value" tag="strong" :reading="hud.speed" placeholder="---" />
          <span class="cockpit-readout-unit">{{ generic ? hud.speedUnit : t('KTS') }}</span>
        </div>
        <div class="cockpit-heading-value"><CockpitRollingValue id="cockpit-heading-value" :reading="hud.heading" placeholder="---" :circular-range="360" /><small>°</small></div>
        <div v-if="bridge" class="cockpit-readout cockpit-altitude cockpit-course">
          <span class="cockpit-readout-label">{{ t('COURSE OVER GROUND') }}</span>
          <CockpitRollingValue id="cockpit-course-value" tag="strong" :reading="hud.course" placeholder="---" :circular-range="360" />
          <span class="cockpit-readout-unit">°</span>
        </div>
        <div v-else-if="!generic" class="cockpit-readout cockpit-altitude">
          <span class="cockpit-readout-label">{{ t('ALTITUDE') }}</span>
          <CockpitRollingValue id="cockpit-altitude-value" tag="strong" :reading="hud.altitude" placeholder="-----" />
          <span class="cockpit-readout-unit">{{ t('FT') }}</span>
        </div>
      </div>
      <UiIcon name="arrow_drop_down" class="cockpit-heading-caret" :size="null" />
      <div class="cockpit-compass-tape" id="cockpit-compass-tape" aria-hidden="true" :style="bridge ? { '--tape-shift': tapeShift } : undefined"><span v-for="division in hud.compass" :key="division.heading ?? division.slot" :class="(division.active ?? division.slot === 0) ? 'active' : ''" :style="{ '--slot': division.slot, '--depth': Math.abs(division.slot) }">{{ division.label }}</span><template v-if="bridge"><i v-if="hud.compassMarkers?.prograde != null" class="cockpit-compass-marker cockpit-compass-prograde" aria-hidden="true" :style="{ '--slot': hud.compassMarkers.prograde }"></i><i v-if="hud.compassMarkers?.retrograde != null" class="cockpit-compass-marker cockpit-compass-retrograde" aria-hidden="true" :style="{ '--slot': hud.compassMarkers.retrograde }"></i></template></div>
    </div>
    <div v-if="!orbital" class="cockpit-position-readout">
      <span id="cockpit-clock">{{ hud.clock }}</span>
      <span id="cockpit-position">{{ hud.position }}</span>
    </div>
    <!-- A provider's board: its readout cards, then the sources of what they show. -->
    <div v-if="generic && (hud.readouts.length || hud.sources.length)" class="cockpit-board">
      <div v-for="row in hud.readouts" :key="row.id" class="cockpit-board-card" :data-readout="row.id" :data-tone="row.tone">
        <small v-if="row.label">{{ row.label }}</small>
        <strong v-if="row.value">{{ row.value }}</strong>
        <span v-if="row.detail">{{ row.detail }}</span>
      </div>
      <dl v-if="hud.sources.length" class="cockpit-sources">
        <div v-for="row in hud.sources" :key="row.id" :data-source="row.id" :data-tone="row.tone">
          <dt v-if="row.label">{{ row.label }}</dt>
          <dd>{{ row.text }}</dd>
        </div>
      </dl>
    </div>
    <CockpitProgress v-if="generic && hud.progress" :progress="hud.progress" />
    <CockpitContext />
    <CockpitBriefing />
    <!-- The bridge radar's console: bottom right, below the briefing card. -->
    <div v-if="bridge" class="cockpit-radar-console">
      <CockpitRadar />
    </div>
    <CockpitUtilityControls />
    <span class="cockpit-look-status" role="status">{{ lookStatus }}</span>
    <!-- The keys of the view, each in a key box. A ride with no keys of its own shows none (Esc is on the exit button). -->
    <div class="cockpit-help">
      <span v-if="orbital" class="cockpit-help__hint"><span class="cockpit-help__keys" dir="ltr"><UiKbd translate="no">+</UiKbd><UiKbd translate="no">−</UiKbd></span><bdi>{{ t('ZOOM', { context: 'key hint' }) }}</bdi></span>
      <template v-if="looks || orbital">
        <span class="cockpit-help__hint"><span class="cockpit-help__keys" dir="ltr"><UiKbd translate="no">←</UiKbd><UiKbd translate="no">↑</UiKbd><UiKbd translate="no">↓</UiKbd><UiKbd translate="no">→</UiKbd></span><bdi>{{ tilts ? t('TILT', { context: 'key hint' }) : t('LOOK', { context: 'key hint' }) }}</bdi></span>
        <span class="cockpit-help__hint"><UiKbd>{{ t('Home', { context: 'key' }) }}</UiKbd><bdi>{{ tilts ? t('NADIR', { context: 'key hint' }) : t('RESET', { context: 'key hint' }) }}</bdi></span>
      </template>
    </div>
  </section>

  <nav id="view-switcher" :aria-label="t('View switcher')">
    <UiButton id="cockpit-reset-globe" :aria-label="resetBusy ? t('Resetting cockpit to full globe view') : t('Reset cockpit to full globe view')" :title="t('Exit cockpit and return to full globe view')" :hidden="!active" @click="globe.act('reset')">
      <UiIcon name="public" :size="null" />
      <span>{{ t('RESET') }}</span>
    </UiButton>
    <UiButton id="map-view-switch" :aria-label="exitLabel" aria-keyshortcuts="Escape" :title="exitLabel" :hidden="!active">
      <UiIcon name="close_fullscreen" :size="null" />
      <span>{{ exitText }}</span>
      <UiKbd translate="no" aria-hidden="true">Esc</UiKbd>
    </UiButton>
  </nav>
</template>
