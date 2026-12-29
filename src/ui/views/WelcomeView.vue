<script setup>
import { storeToRefs } from 'pinia';
import { onBeforeUnmount, onMounted } from 'vue';
import { t } from '../../i18n/index.js';
import UiButton from '../kit/UiButton.vue';
import UiCheckbox from '../kit/UiCheckbox.vue';
import UiIcon from '../kit/UiIcon.vue';
import { followSelectorRootClass } from '../rail/rootClass.js';
import { useFirstRunStore } from '../stores/firstRun.js';

// While the launcher is on the page, `launcher-shown` is on the page root
// (src/ui/rail/rootClass.js; first-run.css reads it). It follows the element
// itself, so a launcher removed by anything, not only this view, clears it.
let stopLauncherClass = null;
onMounted(() => {
  stopLauncherClass = followSelectorRootClass(
    document,
    'launcher-shown',
    '#first-run-launcher',
    '#first-run-launcher',
  );
});
onBeforeUnmount(() => stopLauncherClass?.());

// The launcher initFirstRunExperience presents, and the controls it connects.
const { launcher, controls } = storeToRefs(useFirstRunStore());

// The suppress box's hook, as one object, so the box is not rendered again
// with every render of the welcome.
const suppressBoxAttrs = { 'data-first-run-suppress': '' };

function onPrimary(event) {
  if (launcher.value?.busy === 'true' || launcher.value?.closing) return;
  if (event?.detail > 1) return;
  controls.value?.choose('explore');
}

function onPrimaryKeydown(event) {
  if (event.repeat) event.preventDefault();
}

// A refused save puts the box back where the stored preference is.
function onSuppress(event) {
  const box = event.currentTarget;
  if (controls.value?.suppress(box.checked) === false) box.checked = !box.checked;
}
</script>

<template>
  <!-- Compact, non-modal first launch for open-source Core. Live feeds are not
       auto-enabled until the visitor asks; shared links skip this surface
       entirely. It returns every session until "Don't show this again" is
       ticked — see src/firstRunExperience.js for the full show policy. -->
  <!-- Tints the globe behind the card; click-through, so the card stays non-modal. -->
  <div v-if="!launcher?.removed && launcher?.shown" class="first-run-backdrop" :class="{ visible: launcher?.visible }" aria-hidden="true"></div>
  <aside
    v-if="!launcher?.removed"
    id="first-run-launcher"
    role="dialog"
    aria-labelledby="first-run-title"
    aria-describedby="first-run-description"
    tabindex="-1"
    :class="{ visible: launcher?.visible }"
    :hidden="!launcher?.shown"
    :aria-hidden="launcher?.closing ? 'true' : undefined"
    :aria-busy="launcher?.busy ?? undefined"
    :data-state="launcher?.state ?? undefined"
  >
    <div class="first-run-scanline" aria-hidden="true"></div>
    <header class="first-run-header">
      <span class="first-run-kicker">{{ t('MISSION CONTROL · FIRST LAUNCH') }}</span>
      <!-- A button, not just a hint: phones and tablets have no ESC key. It
           closes exactly as ESC does, for this session only. Touch screens
           see SKIP; a keyboard sees SKIP · ESC (first-run.css). -->
      <UiButton class="first-run-dismiss" data-first-run-dismiss @click="controls?.dismiss()">
        <span class="first-run-dismiss-key">{{ t('SKIP · ESC') }}</span>
        <span class="first-run-dismiss-touch">{{ t('SKIP') }}</span>
      </UiButton>
    </header>
    <h2 id="first-run-title">{{ t('Your window to the world') }}</h2>
    <p id="first-run-description">{{ t('It feels like a forbidden cockpit—then you realize the sources are public and the data is real.') }}</p>
    <div class="first-run-choices ui-scroll" :data-scrollable="launcher?.scrollable ?? undefined">
      <div class="first-run-hero" data-first-run-mode="god">
        <div class="first-run-preview first-run-preview--god" aria-hidden="true">
          <i>
            <svg class="first-run-globe" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="1">
              <circle cx="32" cy="32" r="26" />
              <path d="M6 32h52M10 19h44M10 45h44" />
              <g class="first-run-meridians">
                <ellipse cx="32" cy="32" rx="26" ry="26" style="--m: 0" />
                <ellipse cx="32" cy="32" rx="26" ry="26" style="--m: 0.38" />
                <ellipse cx="32" cy="32" rx="26" ry="26" style="--m: 0.71" />
                <ellipse cx="32" cy="32" rx="26" ry="26" style="--m: 0.92" />
              </g>
            </svg>
          </i>
          <svg class="first-run-callouts" viewBox="0 0 360 150" preserveAspectRatio="xMidYMid meet" fill="none" stroke="currentColor" stroke-width="1">
            <path class="first-run-brackets" d="M12 24V12h12M336 12h12v12M348 126v12h-12M24 138H12v-12" />
            <circle class="first-run-orbit" cx="180" cy="68" r="46" />
            <g class="first-run-callout first-run-callout--a">
              <circle class="first-run-blip" cx="198" cy="52" r="2" />
              <circle class="first-run-ping" cx="198" cy="52" r="2" />
              <polyline class="first-run-leader" points="198,52 224,28 290,28" pathLength="1" />
              <path class="first-run-label" d="M228 23h36M228 33h22" />
            </g>
            <g class="first-run-callout first-run-callout--b">
              <circle class="first-run-blip" cx="162" cy="84" r="2" />
              <circle class="first-run-ping" cx="162" cy="84" r="2" />
              <polyline class="first-run-leader" points="162,84 136,106 70,106" pathLength="1" />
              <path class="first-run-label" d="M76 101h36M76 111h22" />
            </g>
            <g class="first-run-time">
              <line class="first-run-time-track" x1="112" y1="132" x2="248" y2="132" />
              <path class="first-run-time-ticks" d="M112 130v4 M129 131v2 M146 130v4 M163 131v2 M180 130v4 M197 131v2 M214 130v4 M231 131v2 M248 130v4" />
              <line class="first-run-time-played" x1="112" y1="132" x2="248" y2="132" />
              <g class="first-run-time-head">
                <line x1="112" y1="127" x2="112" y2="137" />
                <path d="M110 126h4l-2 2.5z" />
              </g>
            </g>
          </svg>
        </div>
        <div class="first-run-hero-caption">
          <p class="first-run-mode-title">
            <strong>{{ t('KEYHOLE') }}</strong>
            <span class="first-run-tag">{{ t('CINEMATIC') }}</span>
          </p>
          <p class="first-run-hero-meta">{{ t('spy-satellite scope, tactical HUD, FLIR · NVG · CRT') }}</p>
        </div>
      </div>

      <ul class="first-run-tips">
        <li class="first-run-tip first-run-tip--search">
          <span class="first-run-tip-art" aria-hidden="true"><UiIcon name="search" :size="null" /><i class="first-run-tip-caret"></i></span>
          <span class="first-run-tip-copy">
            <strong>{{ t('Fly anywhere') }}</strong>
            <small>{{ t('Press / to search places, live flights, ships or > commands.') }}</small>
          </span>
        </li>
        <li class="first-run-tip first-run-tip--layers">
          <span class="first-run-tip-art" aria-hidden="true"><UiIcon name="layers" :size="null" /><i class="first-run-tip-dot"></i></span>
          <span class="first-run-tip-copy">
            <strong>{{ t('Smart layers') }}</strong>
            <small>{{ t('AUTO adapts feeds as you zoom. Pin or toggle any feed in DATA LAYERS.') }}</small>
          </span>
        </li>
        <li class="first-run-tip first-run-tip--context">
          <span class="first-run-tip-art" aria-hidden="true"><UiIcon name="my_location" :size="null" /><i class="first-run-tip-ring"></i></span>
          <span class="first-run-tip-copy">
            <strong>{{ t('Inspect & looks') }}</strong>
            <small>{{ t('Click anything for details, or press 1–6 for CRT, NVG and FLIR looks.') }}</small>
          </span>
        </li>
      </ul>
    </div>
    <div class="first-run-footer">
      <UiCheckbox class="first-run-suppress" :input-attrs="suppressBoxAttrs" @change="onSuppress">
        <span>{{ t("Don't show this again") }}</span>
      </UiCheckbox>
      <!-- The status line: empty until a mission or storage refusal reports a
           note. It sits in the footer row, so it never changes the card's
           height. -->
      <p class="first-run-note" data-first-run-status role="status" aria-live="polite">{{ launcher?.status ?? '' }}</p>
      <UiButton
        variant="primary"
        size="regular"
        class="first-run-enter"
        data-first-run-choice="explore"
        data-first-run-primary
        aria-describedby="first-run-title first-run-description"
        :aria-disabled="String(launcher?.busy === 'true')"
        @keydown.enter="onPrimaryKeydown"
        @click="onPrimary"
      >
        {{ t('ENTER KEYHOLE') }} <UiIcon name="arrow_forward" :size="null" />
      </UiButton>
    </div>
  </aside>
</template>
