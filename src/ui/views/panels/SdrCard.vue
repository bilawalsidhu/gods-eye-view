<script setup>
import { storeToRefs } from 'pinia';
import { ref, watch } from 'vue';
import { retainRowPanel } from '../../layerPanel/rowPanelPlacement.js';
import { formatNumber, t } from '../../../i18n/index.js';
import { AIRSPY_GAIN_STEPS, HACKRF_GAIN_STEPS_DB, R820T_GAIN_STEPS_DB } from '../../../sdr/gain.js';
import { localSdrGainOptionLabel } from '../../localSdrPresentation.js';
import { vClassToggle } from '../../rail/classToggle.js';
import { vFieldValue } from '../../rail/fieldValue.js';
import UiSlider from '../../kit/UiSlider.js';
import { useRadioStore } from '../../stores/radio.js';
import UiButton from '../../kit/UiButton.vue';
import UiSelect from '../../kit/UiSelect.js';

// The local SDR card, shown on Radio's Data Layers row while the local
// receiver is chosen (it lives in a hidden home in Context and the row
// borrows it, RowPanel.vue). LocalSdrControls presents it and
// publishes it; until it does, the card shows its initial markup. Its
// controls call LocalSdrControls through the store. The numeric gain
// options read in the page language; their values stay numeric.
const radio = useRadioStore();
const { sdr } = storeToRefs(radio);
const { act } = radio;
// Disconnect stays on the Radio row even when the layer is off.
const receiverCard = ref(null);
watch([receiverCard, () => Boolean(sdr.value?.connectionActive)], ([element, connected], _, onCleanup) => {
  if (element && connected) onCleanup(retainRowPanel('radio', element));
});
const frequency = ref(null);
const GAINS = R820T_GAIN_STEPS_DB.map((gain) => gain.toFixed(1));
const AIRSPY_MANUAL_STAGES = ['lna', 'mixer', 'vga'];
const tune = () => act('tuneSdr', frequency.value.value);
</script>

<template>
<div ref="receiverCard" id="sdr-radio-card" class="sdr-radio-card" role="group" :aria-label="t('Local SDR receiver')">
  <div class="sdr-radio-heading">
    <strong>{{ t('LOCAL SDR') }}</strong>
    <span id="sdr-connection-state" v-class-toggle="{ active: sdr?.connectionActive }">{{ sdr ? sdr.connectionLabel : 'NO USB' }}</span>
  </div>
  <p>{{ t('Chrome/Edge · WebUSB · one local tuner shared by FM and the Local ADS-B layer.') }}</p>
  <div class="sdr-gain-row">
    <label for="sdr-receiver-select">{{ t('Receiver') }}</label>
    <UiSelect class="gev-field" id="sdr-receiver-select" hold :model-value="sdr?.receiverKind ?? 'rtl'" @update:model-value="act('selectSdrReceiver', $event)" :disabled="sdr?.receiverDisabled ?? true">
      <option value="rtl" translate="no">RTL-SDR</option>
      <option value="hackrf" translate="no">HackRF One</option>
      <option value="airspy" translate="no">Airspy R2</option>
    </UiSelect>
  </div>
  <div class="sdr-radio-actions">
    <UiButton id="sdr-connect-btn" @click="act('toggleSdrConnection')" class="panel-layer-toggle" :pressed="sdr?.connectPressed ?? false" pressed-class="active" :disabled="sdr?.connectDisabled">{{ sdr ? sdr.connectLabel : t('CONNECT') }}</UiButton>
    <UiButton id="sdr-locate-btn" @click="act('locateSdr')" v-class-toggle="{ active: sdr?.locateActive }" :title="t('Use your location for faster ADS-B position decoding')" :disabled="sdr?.locateDisabled">{{ sdr ? sdr.locateLabel : t('LOCATE') }}</UiButton>
    <UiButton id="sdr-change-device-btn" @click="act('changeSdrDevice')" :title="t('Choose a different SDR or receiver channel')" :disabled="sdr?.changeDeviceDisabled">{{ t('CHANGE DEVICE') }}</UiButton>
  </div>
  <div class="sdr-mode-row" role="group" :aria-label="t('SDR receiver mode')">
    <UiButton id="sdr-mode-fm-btn" @click="act('setSdrMode', 'fm')" :pressed="sdr ? sdr.fmActive : true" pressed-class="active" :disabled="sdr?.modeDisabled" translate="no">FM</UiButton>
    <UiButton id="sdr-mode-adsb-btn" @click="act('setSdrMode', 'adsb')" :pressed="sdr?.adsbActive ?? false" pressed-class="active" :disabled="sdr?.modeDisabled" translate="no">ADS-B · 1090</UiButton>
  </div>
  <div v-if="(sdr?.receiverKind ?? 'rtl') === 'rtl'" class="sdr-gain-row">
    <label for="sdr-gain-select">{{ t('GAIN') }}</label>
    <UiSelect class="gev-field" id="sdr-gain-select" hold :model-value="sdr ? sdr.gain : 'auto'" @update:model-value="act('setSdrGain', $event)" :aria-label="t('RTL-SDR tuner gain for the current mode')" :disabled="sdr?.gainDisabled">
      <option value="auto">{{ t('AUTO') }}</option>
      <option v-for="gain in GAINS" :key="gain" :value="gain" translate="no">{{ localSdrGainOptionLabel(gain) }}</option>
    </UiSelect>
  </div>
  <template v-else-if="sdr.receiverKind === 'hackrf'">
    <div v-for="(steps, stage) in HACKRF_GAIN_STEPS_DB" :key="stage" class="sdr-gain-row">
      <label :for="'sdr-hackrf-' + stage" translate="no">{{ stage.toUpperCase() }}</label>
      <UiSelect class="gev-field" :id="'sdr-hackrf-' + stage" hold :model-value="sdr.hackrfGain?.[stage]" @update:model-value="act('setHackrfGain', stage, $event)" :disabled="sdr.gainDisabled">
        <option v-for="gain in steps" :key="gain" :value="gain" translate="no">{{ localSdrGainOptionLabel(gain) }}</option>
      </UiSelect>
    </div>
    <div class="sdr-gain-row">
      <label for="sdr-hackrf-amp" translate="no">AMP</label>
      <UiSelect class="gev-field" id="sdr-hackrf-amp" hold :model-value="sdr.hackrfGain?.amp ? 'on' : 'off'" @update:model-value="act('setHackrfGain', 'amp', $event === 'on')" :disabled="sdr.gainDisabled">
        <option value="off">{{ t('OFF') }}</option>
        <option value="on">{{ t('ON') }}</option>
      </UiSelect>
    </div>
  </template>
  <template v-else>
    <div class="sdr-gain-row">
      <label for="sdr-airspy-profile">{{ t('Gain profile') }}</label>
      <UiSelect class="gev-field" id="sdr-airspy-profile" hold :model-value="sdr.airspyGain.mode" @update:model-value="act('setAirspyGain', 'mode', $event)" :disabled="sdr.gainDisabled">
        <option value="linearity">{{ t('Linearity') }}</option>
        <option value="sensitivity">{{ t('Sensitivity') }}</option>
        <option value="free">{{ t('Free') }}</option>
      </UiSelect>
    </div>
    <template v-if="sdr.airspyGain.mode === 'free'">
      <div v-for="stage in AIRSPY_MANUAL_STAGES" :key="stage" class="sdr-gain-row">
        <label :for="'sdr-airspy-' + stage"><template v-if="stage === 'mixer'">{{ t('Mixer') }}</template><span v-else translate="no">{{ stage.toUpperCase() }}</span></label>
        <UiSelect class="gev-field" :id="'sdr-airspy-' + stage" hold :model-value="sdr.airspyGain[stage]" @update:model-value="act('setAirspyGain', stage, $event)" :disabled="sdr.gainDisabled || sdr.airspyGain[stage + 'Agc']">
          <option v-for="index in AIRSPY_GAIN_STEPS[stage] + 1" :key="index" :value="index - 1">{{ formatNumber(index - 1) }}</option>
        </UiSelect>
      </div>
      <div v-for="stage in ['lna', 'mixer']" :key="stage" class="sdr-gain-row">
        <label :for="'sdr-airspy-' + stage + '-agc'">{{ stage === 'lna' ? t('LNA AGC') : t('Mixer AGC') }}</label>
        <UiSelect class="gev-field" :id="'sdr-airspy-' + stage + '-agc'" hold :model-value="sdr.airspyGain[stage + 'Agc'] ? 'on' : 'off'" @update:model-value="act('setAirspyGain', stage + 'Agc', $event === 'on')" :disabled="sdr.gainDisabled">
          <option value="off">{{ t('OFF') }}</option>
          <option value="on">{{ t('ON') }}</option>
        </UiSelect>
      </div>
    </template>
    <div v-else class="sdr-gain-row">
      <label for="sdr-airspy-step">{{ t('Gain step') }}</label>
      <UiSelect class="gev-field" id="sdr-airspy-step" hold :model-value="sdr.airspyGain.step" @update:model-value="act('setAirspyGain', 'step', $event)" :disabled="sdr.gainDisabled">
        <option v-for="index in AIRSPY_GAIN_STEPS.step + 1" :key="index" :value="index - 1">{{ formatNumber(index - 1) }}</option>
      </UiSelect>
    </div>
  </template>
  <div id="sdr-adsb-stats" class="sdr-adsb-stats" role="status" aria-live="off" :hidden="sdr ? sdr.statsHidden : true">
    <span><output id="sdr-stat-rate">{{ sdr ? sdr.stats.rate : '--' }}</output> <span>{{ t('MSG/S') }}</span></span>
    <span><output id="sdr-stat-heard">{{ sdr ? sdr.stats.heard : '0' }}</output> <span>{{ t('HEARD') }}</span></span>
    <span><output id="sdr-stat-positioned">{{ sdr ? sdr.stats.positioned : '0' }}</output> <span>{{ t('POSITIONED') }}</span></span>
    <span translate="no">IQ <output id="sdr-stat-iq">{{ sdr ? sdr.stats.iq : '--' }}</output></span>
  </div>
  <div class="sdr-frequency-row">
    <label for="sdr-frequency-input">{{ t('FM MHZ') }}</label>
    <input ref="frequency" class="gev-field" id="sdr-frequency-input" @keydown.enter.prevent="tune" type="number" min="87.5" max="108" step="0.1" value="98.5" inputmode="decimal" :disabled="sdr?.frequencyDisabled" v-field-value="sdr ? sdr.frequency : '98.5'" />
    <UiButton id="sdr-tune-btn" @click="tune" :disabled="sdr?.tuneDisabled">{{ t('TUNE') }}</UiButton>
  </div>
  <div class="sdr-seek-row" role="group" :aria-label="t('Seek broadcast FM stations')">
    <UiButton id="sdr-seek-back-btn" @click="act('seekSdr', -1)" :disabled="sdr ? sdr.seekDisabled : true">{{ t('◀ SEEK') }}</UiButton>
    <UiButton id="sdr-seek-forward-btn" @click="act('seekSdr', 1)" :disabled="sdr ? sdr.seekDisabled : true">{{ t('SEEK ▶') }}</UiButton>
  </div>
  <label class="radio-volume-row" for="sdr-volume">
    <span>{{ t('SDR VOL') }}</span>
    <UiSlider id="sdr-volume" hold @update:model-value="act('setSdrVolume', $event)" min="0" max="100" :aria-label="t('Local SDR volume')" :disabled="sdr?.volumeDisabled" :model-value="sdr ? sdr.volume : 80" />
    <output id="sdr-volume-value" class="gev-slider-value" for="sdr-volume">{{ sdr ? sdr.volumeText : '80%' }}</output>
  </label>
  <div id="sdr-status" class="radio-playback-state" :class="{ error: sdr?.statusError }" role="status" aria-live="polite">{{ sdr ? sdr.statusText : t('Connect an SDR receiver to begin.') }}</div>
  <div id="sdr-feed-status" class="sdr-feed-status" role="status" aria-live="off" :hidden="sdr ? sdr.feedLine === null : true">{{ sdr?.feedLine ?? '' }}</div>
</div>
</template>
