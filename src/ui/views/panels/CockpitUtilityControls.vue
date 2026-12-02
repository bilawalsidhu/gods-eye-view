<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { formatList, t } from '../../../i18n/index.js';
import { PANEL_RAIL_ITEMS } from '../../panelRailCatalog.js';
import { vClassToggle } from '../../rail/classToggle.js';
import UiSlider from '../../kit/UiSlider.js';
import { useRadioStore } from '../../stores/radio.js';
import { useCockpitStore } from '../../stores/cockpit.js';
import { useDisplayStore } from '../../stores/display.js';
import UiButton from '../../kit/UiButton.vue';
import UiChip from '../../kit/UiChip.vue';
import UiIcon from '../../kit/UiIcon.vue';
import UiToggle from '../../kit/UiToggle.vue';

// The Cockpit's Visual and Radio launchers and their popovers, and the
// desktop look's rail, whose icons stay at the edge and open one panel at a
// time as the main page's rails do. RadioControls presents which popover is
// open and the compact Radio controls; until it does, both are closed and the
// controls show their initial state. The controls call RadioControls through
// the store. Visual is the main page's Visual panel under the same name and
// rail icon: its slots are static, and the Visual panel (DisplayPanel)
// teleports its real controls into them, the look tiles first, while the
// Cockpit display portal publishes them. In code the popover keeps its
// `display` name.
const store = useRadioStore();
const { act } = store;
const { view: radio, utility } = storeToRefs(store);
const open = computed(() => utility.value ?? { display: false, radio: false });
const cockpit = computed(() => radio.value?.cockpit ?? null);
// The Cockpit's layout pass measures which controls fit; until it runs, the
// controls carry no aria-hidden.
const { utilityLayout: layout } = storeToRefs(useCockpitStore());
// The Visual panel's groups sit in the popover's slots while the Cockpit
// display portal publishes them.
const { cockpitPortal } = storeToRefs(useDisplayStore());
const ariaHidden = (expanded) =>
  layout.value
    ? String(
        layout.value.hideCollapsed &&
          !expanded &&
          (open.value.display || open.value.radio),
      )
    : undefined;
// The panel's name and rail icon are the main page's Visual panel's.
const VISUAL = PANEL_RAIL_ITEMS['pp-toggles'];
const visual = computed(() => t(VISUAL.label, { context: VISUAL.context }));
const displayLabel = computed(() =>
  open.value.display
    ? t('Collapse {name}', { name: visual.value })
    : t('Expand {name}', { name: visual.value }),
);
const radioLabel = computed(() =>
  open.value.radio
    ? t('Collapse Cockpit Radio controls')
    : t('Expand Cockpit Radio controls'),
);
</script>

<template>
  <aside id="cockpit-utility-controls" class="cockpit-utility-controls" v-class-toggle="{ 'layout-primary-only': !!layout?.primaryOnly }" :aria-label="formatList([visual, t('RADIO')])">
    <div class="cockpit-utility-control ui-scroll" v-class-toggle="{ 'is-expanded': open.display }" :aria-hidden="ariaHidden(open.display)">
      <div class="cockpit-utility-launcher" data-cockpit-launcher="display">
        <span>{{ visual }}</span>
        <span class="cockpit-utility-divider" aria-hidden="true"></span>
        <UiButton v-if="open.display" class="cockpit-utility-collapse" :aria-label="t('Collapse panel')" :title="t('Collapse panel')" @click="act('toggleCockpitUtility', 'display', { returnFocus: true })"><UiIcon name="remove" :size="16" /></UiButton>
        <UiButton id="cockpit-display-toggle-btn" class="cockpit-utility-glyph" :aria-expanded="String(open.display)" aria-controls="cockpit-display-panel" :aria-label="displayLabel" :title="displayLabel"><UiIcon :name="open.display ? 'arrow_right' : 'arrow_left'" :size="16" /></UiButton>
      </div>
      <div id="cockpit-display-panel" class="cockpit-utility-popover ui-scroll" v-class-toggle="{ 'uses-shared-display-controls': !!cockpitPortal }" role="group" :aria-label="visual" :hidden="!open.display">
        <div class="cockpit-display-slot" data-cockpit-display-slot="look"></div>
        <div class="cockpit-display-slot" data-cockpit-display-slot="hud"></div>
        <div class="cockpit-display-slot" data-cockpit-display-slot="detection"></div>
        <div class="cockpit-display-slot" data-cockpit-display-slot="parameters"></div>
        <div class="cockpit-display-slot" data-cockpit-display-slot="models3d"></div>
      </div>
    </div>
    <div class="cockpit-utility-control ui-scroll" v-class-toggle="{ 'is-expanded': open.radio }" :aria-hidden="ariaHidden(open.radio)">
      <div class="cockpit-utility-launcher" data-cockpit-launcher="radio">
        <span>{{ t('RADIO') }}</span>
        <span class="cockpit-utility-divider" aria-hidden="true"></span>
        <UiButton v-if="open.radio" class="cockpit-utility-collapse" :aria-label="t('Collapse panel')" :title="t('Collapse panel')" @click="act('toggleCockpitUtility', 'radio', { returnFocus: true })"><UiIcon name="remove" :size="16" /></UiButton>
        <UiButton id="cockpit-radio-toggle-btn" @click="act('toggleCockpitRadio')" class="cockpit-utility-glyph" :aria-expanded="String(open.radio)" aria-controls="cockpit-radio-panel" :aria-label="radioLabel" :title="radioLabel"><UiIcon :name="open.radio ? 'arrow_right' : 'arrow_left'" :size="16" /></UiButton>
      </div>
      <div id="cockpit-radio-panel" class="cockpit-utility-popover cockpit-radio-compact" role="group" :aria-label="t('Cockpit compact Radio controls')" :hidden="!open.radio">
        <div class="cockpit-radio-power">
          <strong id="cockpit-radio-station" class="cockpit-radio-station">{{ cockpit ? cockpit.station : t('READY') }}</strong>
          <UiChip v-if="cockpit?.enable.status" id="cockpit-radio-status">{{ cockpit.enable.status }}</UiChip>
          <UiToggle id="cockpit-radio-enable-btn" @click="act('toggleRadio', 'cockpit')" :pressed="Boolean(cockpit?.enable.active)" pressed-class="active" :label="cockpit ? cockpit.enable.label : t('Enable Radio')" :title="cockpit ? cockpit.enable.label : t('Enable Radio')" :aria-disabled="cockpit ? String(cockpit.enable.busy) : undefined" :aria-busy="cockpit ? String(cockpit.enable.busy) : undefined" />
        </div>
        <div class="cockpit-radio-transport">
          <UiButton id="cockpit-radio-prev-btn" @click="act('cycleRadio', -1, { rotate: false })" :aria-label="t('Previous filtered radio station')" :disabled="radio ? radio.transport.stepDisabled : true"><UiIcon name="skip_previous" :size="16" /></UiButton>
          <UiButton id="cockpit-radio-play-btn" @click="act('toggleRadioPlayback')" v-class-toggle="{ active: radio?.transport.play.active }" :aria-label="radio ? radio.transport.play.label : t('Play selected radio station')" :title="cockpit?.play.title" :disabled="radio ? radio.transport.play.disabled : true"><UiIcon :name="cockpit ? cockpit.play.icon : 'play_arrow'" :size="16" /></UiButton>
          <UiButton id="cockpit-radio-next-btn" @click="act('cycleRadio', 1, { rotate: false })" :aria-label="t('Next filtered radio station')" :disabled="radio ? radio.transport.stepDisabled : true"><UiIcon name="skip_next" :size="16" /></UiButton>
        </div>
        <label class="cockpit-radio-volume" for="cockpit-radio-volume">
          <span>{{ t('VOLUME') }}</span>
          <UiSlider id="cockpit-radio-volume" hold @update:model-value="act('setRadioVolume', $event)" min="0" max="100" :aria-label="t('Cockpit Radio volume')" :disabled="cockpit ? cockpit.volume.disabled : true" :model-value="cockpit ? cockpit.volume.value : 80" />
          <output id="cockpit-radio-volume-value" class="gev-slider-value" for="cockpit-radio-volume">{{ cockpit ? `${cockpit.volume.value}%` : '80%' }}</output>
        </label>
      </div>
    </div>
    <div class="cockpit-utility-rail" :class="{ 'is-open': open.display || open.radio }">
      <span class="cockpit-utility-rail__labels" aria-hidden="true">
        <span>{{ visual }}</span>
        <span>{{ t('RADIO') }}</span>
      </span>
      <span class="cockpit-utility-rail__icons">
        <UiButton class="cockpit-utility-rail__item" data-cockpit-rail-item="display" :class="{ 'is-on': open.display }" :aria-expanded="String(open.display)" aria-controls="cockpit-display-panel" :aria-label="displayLabel" :title="displayLabel" @click="act('toggleCockpitUtility', 'display')"><UiIcon :name="VISUAL.icon" :size="null" /></UiButton>
        <UiButton class="cockpit-utility-rail__item" data-cockpit-rail-item="radio" :class="{ 'is-on': open.radio }" :aria-expanded="String(open.radio)" aria-controls="cockpit-radio-panel" :aria-label="radioLabel" :title="radioLabel" @click="act('toggleCockpitUtility', 'radio')"><UiIcon name="radio" :size="null" /></UiButton>
      </span>
    </div>
  </aside>
</template>
