<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { t } from '../../../i18n/index.js';
import { vPanelState } from '../../rail/panelState.js';
import { vClassToggle } from '../../rail/classToggle.js';
import PanelCollapseButton from '../../rail/PanelCollapseButton.vue';
import UiPanelEdge from '../../kit/UiPanelEdge.vue';
import UiSegmented from '../../kit/UiSegmented.vue';
import UiSlider from '../../kit/UiSlider.js';
import { useDisplayStore } from '../../stores/display.js';
import UiButton from '../../kit/UiButton.vue';
import UiCheckbox from '../../kit/UiCheckbox.vue';
import UiIcon from '../../kit/UiIcon.vue';
import UiSelect from '../../kit/UiSelect.js';
import { StyleParameterRows } from '../../styleParameters.js';
import { canonicalizeDensity } from '../../../data/detectionPolicy.js';
import VisualPresets from './VisualPresets.vue';

// The Display panel. VisualSettings presents the HUD, Sonar, Scope,
// Celestial, detection, bloom and sharpen and AircraftDisplay the 3D group,
// and each publishes them; until they do, the panel shows its initial markup.
// Draw and Import live in TOOLS (LayerPanelsView).
const display = useDisplayStore();
const { view, models3d, parameters, cockpitPortal, groups, sky, frameRate, quality } = storeToRefs(display);
// Cockpit borrows these controls while it is open; otherwise they stay here.
const detectionTarget = computed(() => cockpitPortal.value?.detection ?? null);
const modelsTarget = computed(() => cockpitPortal.value?.models3d ?? null);
// A control's change goes to its owner (DisplayBindings).
const act = (name, ...args) => display.act(name, ...args);
const pct = (value) => `${value}%`;
// The Frame rate row's value: the rate, or Unlimited at its last stop.
const fpsText = (row) => (row.fps === 0 ? t('Unlimited') : t('{fps} fps', { fps: row.fps }));
// The words of the on/off pill each card header draws (visual-panel.css), as
// CSS strings.
const pillWords = computed(() => ({
  '--pp-pill-on': JSON.stringify(t('ON')),
  '--pp-pill-off': JSON.stringify(t('OFF')),
}));
const hud = computed(() => view.value?.hud ?? null);
const sonar = computed(() => view.value?.sonar ?? null);
const sonarOn = computed(() => sonar.value?.enabled ?? false);
const detection = computed(() => view.value?.detection ?? null);
const detectButton = computed(() => detection.value?.button ?? null);
const allocation = computed(() => detection.value?.allocation ?? 'WEIGHTED');
const densityStopText = (value) => {
  const stop = canonicalizeDensity(value);
  if (stop === 0) return t('Min');
  if (stop === 25) return t('Sparse');
  if (stop === 50) return t('Balanced');
  if (stop === 75) return t('Dense');
  return t('Max');
};
const scopeOn = computed(() => view.value?.scope.enabled ?? true);
const scopeFeather = computed(() => view.value?.scope.featherPct ?? 100);
const scopeOpacity = computed(() => view.value?.scope.opacityPct ?? 100);
const celestial = computed(() => view.value?.celestial ?? null);
const celestialTitle = computed(() =>
  celestial.value && !celestial.value.supported
    ? t('Celestial ring — available in Normal style')
    : t('Celestial ring — reveal the full globe'),
);
const skyRows = computed(() => [
  { key: 'atmosphere', label: t('Atmosphere'), icon: 'public' },
  { key: 'lighting', label: t('Day and night'), icon: 'adjust' },
  { key: 'sun', label: t('Sun'), icon: 'light_mode' },
  { key: 'moon', label: t('Moon'), icon: 'dark_mode' },
  { key: 'stars', label: t('Stars'), icon: 'flare' },
]);
const qualityOptions = computed(() => [
  { value: 'auto', label: t('Auto') },
  { value: 'low', label: t('Low', { context: 'Display quality' }) },
  { value: 'balanced', label: t('Balanced') },
  { value: 'high', label: t('High', { context: 'Display quality' }) },
  { value: 'ultra', label: t('Ultra', { context: 'Display quality' }) },
]);
const autoTier = computed(() =>
  quality.value?.resolved === 'high'
    ? t('High', { context: 'Display quality' })
    : quality.value?.resolved === 'low'
      ? t('Low', { context: 'Display quality' })
      : t('Balanced'),
);
const models3dOn = computed(() => models3d.value?.pressed ?? true);
const modelsMode = computed(() => models3d.value?.mode ?? 'proximity');
const modelsOptions = computed(() => [
  { value: 'proximity', label: t('Proximity'), attrs: { id: 'models3d-mode-proximity', 'data-mode': 'proximity' } },
  { value: 'all', label: t('All'), attrs: { id: 'models3d-mode-all', 'data-mode': 'all' } },
]);
const allocationOptions = computed(() => [
  {
    value: 'ELASTIC',
    label: t('Elastic'),
    attrs: {
      id: 'detection-allocation-elastic',
      'data-allocation': 'ELASTIC',
      title: t('Every layer gets an equal share of boxes and labels'),
    },
  },
  {
    value: 'WEIGHTED',
    label: t('Weighted'),
    attrs: {
      id: 'detection-allocation-weighted',
      'data-allocation': 'WEIGHTED',
      title: t('Layers that matter most at this altitude get more'),
    },
  },
]);
</script>

<template>
<!-- Post-processing toggles (top-right) -->
<div id="pp-toggles" v-panel-state="'pp-toggles'" class="panel-collapsible collapsed ui-scroll" data-panel-id="pp-toggles">
  <div class="compact pp-header-row">
    <span class="pp-header-label">{{ t('VISUAL', { context: 'panel' }) }}</span>
    <span class="panel-divider" aria-hidden="true"></span>
    <UiPanelEdge />
    <PanelCollapseButton class="pp-collapse-btn" target="pp-toggles" :name="t('VISUAL', { context: 'panel' })" sideways start-collapsed />
  </div>
  <div class="pp-panel-body ui-scroll" data-rail-scroller :style="pillWords">
  <VisualPresets />
  <!-- Cockpit shows these four groups in its Display popover: each teleports to the slot the Cockpit display portal publishes. While disabled a Teleport stays in place; its 'body' target only keeps server rendering from dropping it. -->
  <p class="pp-section-heading">{{ t('Overlay') }}</p>
  <Teleport :to="cockpitPortal?.hud ?? 'body'" :disabled="!cockpitPortal?.hud">
  <div class="pp-toggle-group">
    <UiButton size="large" class="pp-toggle-btn" :pressed="Boolean(hud?.visible)" pressed-class="active" id="hud-toggle" @click="act('toggleHud')" :title="t('Intelligence HUD (H)')">
      <UiIcon class="pp-icon" name="dashboard" :size="null" />
      <span class="pp-label" translate="no">HUD</span>
    </UiButton>
    <output id="hud-short-window-note" class="pp-hud-short-note" v-if="hud?.visible">{{ t('Hidden in windows 640px tall or less') }}</output>
    <div class="pp-slider-row" :class="{ visible: hud?.visible }" id="hud-layout-row">
      <span class="pp-slider-mini-label">{{ t('Layout') }}</span>
      <UiSelect id="hud-layout-select" class="pp-select gev-field gev-field--compact" :model-value="hud?.variant ?? 'tactical'" @update:model-value="act('setHudLayout', $event)" :aria-label="t('HUD layout')">
        <option value="tactical">{{ t('Tactical') }}</option>
        <option value="minimal">{{ t('Minimal') }}</option>
      </UiSelect>
    </div>
    <div class="pp-slider-row" :class="{ visible: hud?.visible && (hud?.variant ?? 'tactical') === 'tactical' }" id="hud-style-row">
      <span class="pp-slider-mini-label">{{ t('Style') }}</span>
      <UiSelect id="hud-style-select" class="pp-select gev-field gev-field--compact" :model-value="hud?.style ?? 'dual-reg'" @update:model-value="act('setHudStyle', $event)" :aria-label="t('HUD style')">
        <option value="dual-reg">{{ t('Dual Reg') }}</option>
        <option value="vault">{{ t('Vault') }}</option>
        <option value="dual-bezel">{{ t('Dual Bezel') }}</option>
        <option value="classic">{{ t('Classic') }}</option>
      </UiSelect>
    </div>
    <div class="pp-slider-row cyber-sonar-control cyber-sonar-toggle-row" :class="{ visible: hud?.visible }" id="cyber-sonar-row">
      <span class="pp-slider-mini-label">{{ t('Sonar') }}</span>
      <UiButton size="small" class="pp-mode-btn" :pressed="sonarOn" pressed-class="active" id="cyber-sonar-toggle" @click="act('toggleSonar')" :title="t('Sonar contact scanner')" :aria-label="t('Sonar contact scanner')">{{ sonarOn ? t('ON') : t('OFF') }}</UiButton>
    </div>
    <output id="cyber-sonar-status" class="cyber-sonar-control" role="status" :hidden="!(hud?.visible && sonarOn)"></output>
    <div class="pp-slider-row cyber-sonar-control cyber-sonar-setting" :class="{ visible: hud?.visible && sonarOn }" id="cyber-sonar-rings-row">
      <label class="pp-slider-mini-label" for="cyber-sonar-rings">{{ t('Rings') }}</label>
      <UiSlider class="pp-slider" id="cyber-sonar-rings" @update:model-value="act('setSonarRings', $event)" min="3" max="12" step="1" :model-value="sonar?.rings ?? 8" :aria-label="t('Sonar ring count')" />
      <span class="pp-slider-value" id="cyber-sonar-rings-value">{{ sonar?.rings ?? 8 }}</span>
    </div>
    <div class="pp-slider-row cyber-sonar-control cyber-sonar-setting" :class="{ visible: hud?.visible && sonarOn }" id="cyber-sonar-range-row">
      <label class="pp-slider-mini-label" for="cyber-sonar-range">{{ t('Range') }}</label>
      <UiSlider class="pp-slider" id="cyber-sonar-range" @update:model-value="act('setSonarRange', $event)" min="60" max="120" step="1" :model-value="sonar?.range ?? 100" :aria-label="t('Sonar ring range')" />
      <span class="pp-slider-value" id="cyber-sonar-range-value">{{ pct(sonar?.range ?? 100) }}</span>
    </div>
    <div class="pp-slider-row cyber-sonar-control cyber-sonar-setting" :class="{ visible: hud?.visible && sonarOn }" id="cyber-sonar-intensity-row">
      <label class="pp-slider-mini-label" for="cyber-sonar-intensity">{{ t('Power') }}</label>
      <UiSlider class="pp-slider" id="cyber-sonar-intensity" @update:model-value="act('setSonarIntensity', $event)" min="0" max="100" step="1" :model-value="sonar?.intensity ?? 70" :aria-label="t('Sonar intensity')" />
      <span class="pp-slider-value" id="cyber-sonar-intensity-value">{{ pct(sonar?.intensity ?? 70) }}</span>
    </div>
    <div class="pp-slider-row cyber-sonar-control cyber-sonar-setting" :class="{ visible: hud?.visible && sonarOn }" id="cyber-sonar-opacity-row">
      <label class="pp-slider-mini-label" for="cyber-sonar-opacity">{{ t('Opacity') }}</label>
      <UiSlider class="pp-slider" id="cyber-sonar-opacity" @update:model-value="act('setSonarOpacity', $event)" min="35" max="100" step="1" :model-value="sonar?.opacity ?? 84" :aria-label="t('Sonar contact and label opacity')" :title="t('Minimum opacity for map dots, icons, models, brackets, and labels between sonar passes')" />
      <span class="pp-slider-value" id="cyber-sonar-opacity-value">{{ pct(sonar?.opacity ?? 84) }}</span>
    </div>
    <div class="pp-slider-row cyber-sonar-control cyber-sonar-setting" :class="{ visible: hud?.visible && sonarOn }" id="cyber-sonar-sector-row">
      <label class="pp-slider-mini-label" for="cyber-sonar-sector">{{ t('Sector') }}</label>
      <UiSlider class="pp-slider" id="cyber-sonar-sector" @update:model-value="act('setSonarSector', $event)" min="8" max="60" step="1" :model-value="sonar?.sector ?? 24" :aria-label="t('Sonar sector width')" />
      <span class="pp-slider-value" id="cyber-sonar-sector-value">{{ `${sonar?.sector ?? 24}°` }}</span>
    </div>
  </div>
  </Teleport>
  <Teleport :to="detectionTarget ?? 'body'" :disabled="!detectionTarget">
  <div class="pp-toggle-group">
    <UiButton size="large" class="pp-toggle-btn" :class="{ active: detectButton?.active, panoptic: detectButton?.panoptic }" :pressed="detectButton?.pressed ?? false" id="detection-toggle" @click="act('cycleDetection')" :title="t('Detection Overlay (D)')" :aria-label="detectButton?.ariaLabel ?? t('Detection overlay')">
      <UiIcon class="pp-icon" name="crop_free" :size="null" />
      <span class="pp-label">{{ detectButton?.label ?? t('DETECT') }}</span>
    </UiButton>
    <div class="pp-slider-row detection-slider-row" :class="{ visible: detection?.rowsVisible }" id="detection-slider-row">
      <label class="pp-slider-mini-label" for="detection-density-slider">{{ t('Density') }}</label>
      <UiSlider class="pp-slider" id="detection-density-slider" @update:model-value="act('setDensity', $event)" min="0" max="100" step="25" :model-value="detection?.densityPct ?? 50" :aria-label="t('Detection density')" :aria-valuetext="densityStopText(detection?.densityPct ?? 50)" :title="t('How many contacts get a box, and how many of those get a label')" />
      <span class="pp-slider-value" id="detection-density-value">{{ pct(detection?.densityPct ?? 50) }}</span>
    </div>
    <div class="pp-slider-row detection-allocation-row" :class="{ visible: detection?.rowsVisible }" id="detection-allocation-row">
      <span class="pp-slider-mini-label">{{ t('Allocation') }}</span>
      <UiSegmented class="pp-mode-seg detection-allocation-seg" item-class="pp-mode-btn" keyboard="none" :label="t('Detection allocation')" :options="allocationOptions" :model-value="allocation" @update:model-value="act('setAllocation', $event)" />
    </div>
    <div class="pp-slider-row detection-fade-row" :class="{ visible: detection?.rowsVisible }" id="detection-fade-row">
      <label class="pp-slider-mini-label" for="detection-fade-slider">{{ t('Fade') }}</label>
      <UiSlider class="pp-slider" id="detection-fade-slider" @update:model-value="act('setFade', $event)" min="0" max="40" step="1" :model-value="detection?.fadePct ?? 7" :aria-label="t('Detection fade distance')" :title="t('World-overlay fade distance outside the keyhole as a percentage of its radius')" />
      <span class="pp-slider-value" id="detection-fade-value">{{ pct(detection?.fadePct ?? 7) }}</span>
    </div>
    <div class="pp-slider-row detection-opacity-row" :class="{ visible: detection?.rowsVisible }" id="detection-opacity-row">
      <label class="pp-slider-mini-label" for="detection-opacity-slider">{{ t('Outside') }}</label>
      <UiSlider class="pp-slider" id="detection-opacity-slider" @update:model-value="act('setOutsideOpacity', $event)" min="0" max="100" step="1" :model-value="detection?.outsideOpacityPct ?? 1" :aria-label="t('Detection opacity outside the keyhole')" :title="t('World-overlay label and card opacity beyond the fade distance')" />
      <span class="pp-slider-value" id="detection-opacity-value">{{ pct(detection?.outsideOpacityPct ?? 1) }}</span>
    </div>
  </div>
  </Teleport>
  <!-- The one shared preset-parameter surface: the active style's parameters, as VisualSettings publishes them. -->
  <Teleport :to="cockpitPortal?.parameters ?? 'body'" :disabled="!cockpitPortal?.parameters">
  <div id="param-slider-panel" v-panel-state="'param-slider-panel'" v-class-toggle="{ active: !!parameters }">
    <div class="param-panel-header">
      <span class="param-panel-title">{{ t('PARAMETERS') }}</span>
      <span class="param-panel-divider"></span>
      <PanelCollapseButton id="param-panel-collapse-btn" target="param-slider-panel" />
    </div>
    <div id="param-sliders"><StyleParameterRows v-if="parameters" :key="parameters.style" :rows="parameters.rows" :on-input="(name, value) => act('setStyleParameter', name, value)" /></div>
  </div>
  </Teleport>
  <Teleport :to="modelsTarget ?? 'body'" :disabled="!modelsTarget">
  <div class="pp-toggle-group">
    <!-- 3D aircraft is DEFAULT-ON in Proximity (owner directive 2026-08-22), so the
         button ships lit and the mode row ships open — the same markup-carries-the-default
         convention as #scope-toggle. ui.js re-syncs both from durable layer state, which
         is what flips them back for a share link or a stored session carrying 3D off. -->
    <UiButton size="large" class="pp-toggle-btn" :pressed="models3dOn" pressed-class="active" id="models3d-toggle" @click="act('toggleModels')" :title="t('3D aircraft — flat icons zoomed out, 3D models up close')">
      <UiIcon class="pp-icon" name="view_in_ar" :size="null" />
      <span class="pp-label">3D</span>
    </UiButton>
    <div class="pp-slider-row" :class="{ visible: models3dOn }" id="models3d-mode-row">
      <span class="pp-slider-mini-label">{{ t('Models') }}</span>
      <UiSegmented class="pp-mode-seg" item-class="pp-mode-btn" keyboard="none" :label="t('3D model coverage')" :options="modelsOptions" :model-value="modelsMode" @update:model-value="act('setModelsMode', $event)" />
    </div>
  </div>
  </Teleport>
  <div class="pp-toggle-group">
    <UiCheckbox class="pp-toggle-btn pp-scope-toggle" :title="t('Scope — the circular viewport mask')" input-id="scope-toggle" trailing :model-value="scopeOn" @update:model-value="act('setScopeEnabled', $event)">
      <UiIcon class="pp-icon" name="adjust" :size="null" />
      <span class="pp-label">{{ t('Scope') }}</span>
    </UiCheckbox>
    <div class="pp-slider-row visible" id="scope-slider-row">
      <span class="pp-slider-mini-label">{{ t('Feather') }}</span>
      <UiSlider class="pp-slider" id="scope-feather-slider" @update:model-value="act('setScopeFeather', $event)" min="0" max="200" :model-value="scopeFeather" :disabled="!scopeOn" :aria-label="t('Scope edge feather')" :title="t('Scope edge feather as a percentage of the keyhole radius')" />
      <span class="pp-slider-value" id="scope-feather-value">{{ pct(scopeFeather) }}</span>
    </div>
    <div class="pp-slider-row visible" id="scope-opacity-row">
      <span class="pp-slider-mini-label">{{ t('Opacity') }}</span>
      <UiSlider class="pp-slider" id="scope-opacity-slider" @update:model-value="act('setScopeOpacity', $event)" min="50" max="100" :model-value="scopeOpacity" :disabled="!scopeOn" :aria-label="t('Scope opacity')" :title="t('How dark the scope shades the view outside the keyhole')" />
      <span class="pp-slider-value" id="scope-opacity-value">{{ pct(scopeOpacity) }}</span>
    </div>
  </div>
  <UiButton size="large" class="pp-toggle-btn" id="clean-view-toggle" @click="act('toggleCleanView')" :title="t('Hide UI chrome')">
    <UiIcon class="pp-icon" name="fullscreen" :size="null" />
    <span class="pp-label">{{ t('Clean UI') }}</span>
  </UiButton>
  <p class="pp-section-heading">{{ t('Effects') }}</p>
  <div class="pp-toggle-group">
    <UiButton size="large" class="pp-toggle-btn" :pressed="celestial?.active ?? false" pressed-class="active" id="celestial-toggle" @click="act('toggleCelestial')" :title="celestialTitle" :disabled="celestial ? !celestial.supported : undefined" :aria-disabled="celestial ? String(!celestial.supported) : undefined">
      <UiIcon class="pp-icon" name="flare" :size="null" />
      <span class="pp-label">{{ t('Celestial') }}</span>
    </UiButton>
  </div>
  <!-- Sky: only where the renderer has a sky to set. -->
  <div v-if="sky" class="pp-toggle-group" id="sky-group">
    <UiCheckbox v-for="row in skyRows" :key="row.key" class="pp-toggle-btn pp-scope-toggle" :id="`sky-${row.key}-row`" :input-id="`sky-${row.key}-toggle`" trailing :model-value="sky.switches[row.key]" @update:model-value="act('setSkySwitch', row.key, $event)">
      <UiIcon class="pp-icon" :name="row.icon" :size="null" />
      <span class="pp-label">{{ row.label }}</span>
    </UiCheckbox>
    <div class="pp-slider-row visible" id="sky-milkyway-row">
      <span class="pp-slider-mini-label">{{ t('Milky Way') }}</span>
      <UiSlider class="pp-slider" id="sky-milkyway-slider" @update:model-value="act('setSkyMilkyWay', $event)" min="0" max="100" :model-value="sky.milkyWay" :aria-label="t('Milky Way')" />
      <span class="pp-slider-value">{{ pct(sky.milkyWay) }}</span>
    </div>
  </div>
  <div v-if="quality" class="pp-toggle-group" id="quality-group">
    <div class="pp-slider-row visible">
      <span class="pp-slider-mini-label">{{ t('Quality') }}</span>
      <span id="quality-hint" class="pp-slider-value" role="status">
        <template v-if="!quality.available">{{ t('Unavailable') }}</template>
        <template v-else-if="quality.preset === 'auto'">{{ t('Auto') }} · {{ autoTier }}</template>
      </span>
    </div>
    <div class="pp-slider-row visible">
      <UiSegmented class="pp-mode-seg" item-class="pp-mode-btn" keyboard="radio" :label="t('Quality')" aria-describedby="quality-hint" :options="qualityOptions" :model-value="quality.preset" :disabled="!quality.available" @update:model-value="act('setQualityPreset', $event)" />
    </div>
  </div>
  <!-- Frame rate: the most frames a second the globe draws. -->
  <div v-if="frameRate" class="pp-toggle-group" id="frame-rate-group">
    <div class="pp-slider-row visible" id="frame-rate-row">
      <span class="pp-slider-mini-label">{{ t('Frame rate') }}</span>
      <UiSlider class="pp-slider" id="frame-rate-slider" @update:model-value="act('setFrameRate', $event)" :min="frameRate.min" :max="frameRate.max" :step="frameRate.step" :model-value="frameRate.stop" :aria-label="t('Frame rate')" :aria-valuetext="fpsText(frameRate)" :title="t('The most frames a second the globe draws; Unlimited draws at your display\'s rate')" />
      <span class="pp-slider-value" id="frame-rate-value">{{ fpsText(frameRate) }}</span>
    </div>
  </div>
  <!-- Groups the application adds (store `publishGroup`). -->
  <div v-for="group in groups" :key="group.id" class="pp-toggle-group" :id="`${group.id}-group`">
    <template v-for="row in group.rows" :key="row.id">
      <UiCheckbox v-if="row.kind === 'toggle'" class="pp-toggle-btn pp-scope-toggle" :title="row.title" :input-id="`${group.id}-${row.id}-toggle`" trailing :model-value="row.checked" @update:model-value="row.onChange?.($event)">
        <UiIcon v-if="row.icon" class="pp-icon" :name="row.icon" :size="null" />
        <span class="pp-label">{{ row.label }}</span>
      </UiCheckbox>
      <div v-else-if="row.kind === 'note'" class="pp-slider-row visible" :id="`${group.id}-${row.id}`">
        <span class="pp-slider-mini-label">{{ row.text }}</span>
      </div>
      <div v-else-if="row.kind === 'slider'" class="pp-slider-row visible" :id="`${group.id}-${row.id}-row`">
        <span class="pp-slider-mini-label">{{ row.label }}</span>
        <UiSlider class="pp-slider" :id="`${group.id}-${row.id}-slider`" @update:model-value="row.onChange?.($event)" :min="String(row.min)" :max="String(row.max)" :model-value="row.value" :aria-label="row.label" />
        <span class="pp-slider-value" :id="`${group.id}-${row.id}-value`">{{ pct(row.value) }}</span>
      </div>
    </template>
  </div>
  <div class="pp-toggle-group">
    <UiButton size="large" class="pp-toggle-btn" :pressed="Boolean(view?.bloom.active)" pressed-class="active" id="bloom-toggle" @click="act('toggleBloom')" :title="t('Bloom / Glow')">
      <UiIcon class="pp-icon" name="auto_awesome" :size="null" />
      <span class="pp-label">{{ t('Bloom') }}</span>
    </UiButton>
    <div class="pp-slider-row" :class="{ visible: view?.bloom.active }" id="bloom-slider-row">
      <UiSlider class="pp-slider" id="bloom-intensity-slider" @update:model-value="act('setBloomIntensity', $event)" min="0" max="200" :model-value="view?.bloom.intensity ?? 0" :aria-label="t('Bloom intensity')" />
      <span class="pp-slider-value" id="bloom-intensity-value">{{ pct(view?.bloom.intensity ?? 0) }}</span>
    </div>
  </div>
  <div class="pp-toggle-group">
    <UiButton size="large" class="pp-toggle-btn" :pressed="Boolean(view?.sharpen.active)" pressed-class="active" id="sharpen-toggle" @click="act('toggleSharpen')" :title="t('Sharpening')">
      <UiIcon class="pp-icon" name="deblur" :size="null" />
      <span class="pp-label">{{ t('Sharpen') }}</span>
    </UiButton>
    <div class="pp-slider-row" :class="{ visible: view?.sharpen.active }" id="sharpen-slider-row">
      <UiSlider class="pp-slider" id="sharpen-intensity-slider" @update:model-value="act('setSharpenIntensity', $event)" min="0" max="100" :model-value="view?.sharpen.intensity ?? 49" :aria-label="t('Sharpen intensity')" />
      <span class="pp-slider-value" id="sharpen-intensity-value">{{ pct(view?.sharpen.intensity ?? 49) }}</span>
    </div>
  </div>
  <UiButton size="regular" class="pp-reset-btn" :title="t('Reset Visual to its defaults: Normal look, HUD, Sonar, quality, frame rate, sky, scope, labels and effects')" @click="act('resetVisual')">
    <UiIcon name="restart_alt" :size="null" />{{ t('Reset to default') }}
  </UiButton>
</div>
</div>
</template>
