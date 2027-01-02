<script setup>
import { storeToRefs } from 'pinia';
import { computed, shallowRef } from 'vue';
import { t } from '../../i18n/index.js';
import { vClassToggle } from '../rail/classToggle.js';
import { vFieldValue } from '../rail/fieldValue.js';
import { vStatusText } from '../rail/statusText.js';
import { useLocaleStore } from '../stores/locale.js';
import { useProviderSettingsStore } from '../stores/providerSettings.js';
import { useThemePickerStore } from '../stores/themePicker.js';
import LocalePicker from './panels/LocalePicker.vue';
import ThemePicker from './panels/ThemePicker.vue';
import UiButton from '../kit/UiButton.vue';
import UiChip from '../kit/UiChip.vue';
import UiDialogHeader from '../kit/UiDialogHeader.vue';
import UiIcon from '../kit/UiIcon.vue';
import UiKbd from '../kit/UiKbd.vue';

const { picker } = storeToRefs(useLocaleStore());
const { shown: themePickerShown } = storeToRefs(useThemePickerStore());
// Which corner picker is open: one at a time, the other closing first.
const openPicker = shallowRef(null);
const pickerOpened = (name, open) => {
  if (open) openPicker.value = name;
  else if (openPicker.value === name) openPicker.value = null;
};
// The key setup owner (src/keySetup.js) presents the chip, the dialog and its
// rows; until it does, the chip stays hidden and the dialog closed. When the
// setup endpoint is not there, the owner reports it unavailable and both go.
const { view, controls } = storeToRefs(useProviderSettingsStore());
const available = computed(() => view.value?.available !== false);
const chip = computed(() => view.value?.chip ?? null);
const dialog = computed(() => view.value?.dialog ?? { hidden: true, visible: false });

// The status line is a live region; vStatusText re-announces repeats.
const statusText = computed(() => ({
  text:
    view.value?.status ??
    t('The Google Maps key buys the photorealistic planet — everything else stacks on top.'),
  seq: view.value?.statusSeq ?? 0,
}));
// The close button's hook, as one object, so it is not bound again with every
// render.
const closeAttrs = { 'data-key-setup-close': '' };
const removeTitle = (title) =>
  t("Remove {title} from this app's saved keys", { title });
</script>

<template>
  <!-- POWER UP — in-app key setup. Dev-server only: src/keySetup.js reports
       it unavailable, removing both the chip and this dialog, when
       /api/setup/status is not there to answer (prod builds, LAN visitors).
       Rows are rendered from that payload, so the key registry lives in
       src/keySetupCore.mjs alone. -->
  <!-- Bottom-right HUD row: the POWER UP chip (while keys are missing), the
       color theme picker and the language picker, once the shell shows them. -->
  <div id="corner-actions" :data-picker-open="openPicker ?? undefined">
    <UiButton v-if="available" id="key-setup-chip" :hidden="!chip || chip.hidden" aria-haspopup="dialog" aria-controls="key-setup" :title="chip?.title" :aria-label="chip?.title" @click="controls?.open()">
      <UiIcon name="bolt" :size="null" />
      <span data-key-setup-chip-label>{{ chip ? chip.label : t('POWER UP') }}</span>
    </UiButton>
    <ThemePicker v-if="themePickerShown" @open-change="pickerOpened('theme', $event)" />
    <LocalePicker v-if="picker" :key="picker.current" :current="picker.current" :on-select="picker.onSelect" :focus="picker.focus" @open-change="pickerOpened('locale', $event)" />
  </div>
  <aside v-if="available" id="key-setup" class="ui-dialog-frame" role="dialog" aria-labelledby="key-setup-title" aria-describedby="key-setup-description" :hidden="dialog.hidden" v-class-toggle="{ visible: dialog.visible }" :data-ready="view?.ready ? 'true' : undefined" @transitionend="controls?.transitionEnd()">
    <div class="key-setup-scanline" aria-hidden="true"></div>
    <UiDialogHeader title-id="key-setup-title" :close-label="t('Close key setup')" :close-attrs="closeAttrs" @close="controls?.close()">{{ t('Power up the globe') }}</UiDialogHeader>
    <p id="key-setup-description">{{ t('The globe already flies keyless. Every key below switches on another real feed — paste one and it\'s saved into this app\'s local configuration, then the server restarts itself. Server-side keys stay on this machine; Google Maps and Cesium ion run in the browser and must be provider-restricted. Keys you configured elsewhere are shown but never touched.') }}</p>
    <div class="key-setup-rows ui-scroll" data-key-setup-rows>
      <section v-for="key in view?.rows ?? []" :key="`${key.id}:${view.generation}`" class="key-setup-row" :data-key-id="key.id" :data-set="String(key.set)" :data-managed="key.managed || undefined">
        <div class="key-setup-row-head">
          <span class="key-setup-led" aria-hidden="true"></span>
          <strong>{{ key.title }}</strong>
          <span v-if="key.tier" class="key-setup-tier" :data-tier="key.tier" role="img" :aria-label="key.tierTitle" :title="key.tierTitle"></span>
          <UiChip v-if="key.clientExposed" class="key-setup-exposed" :title="t('This key runs in the browser by design — restrict it at the provider (see SECURITY.md)')">{{ t('browser-side') }}</UiChip>
          <UiChip v-if="key.external" class="key-setup-external" :title="t('Supplied by your environment, Keychain, or launcher — change it where it was set')">{{ t('configured externally') }}</UiChip>
        </div>
        <a v-if="key.getUrl" class="ui-chip key-setup-get" :href="key.getUrl" target="_blank" rel="noopener noreferrer">{{ key.set ? t('MANAGE') : t('GET KEY') }} <UiIcon name="arrow_outward" :size="14" /></a>
        <p class="key-setup-unlocks">{{ key.unlocks }}</p>
        <div v-if="!key.external" class="key-setup-fields">
          <input v-for="envVar in key.envVars" :key="envVar" class="gev-field" type="password" autocomplete="off" spellcheck="false" :data-env-var="envVar" :aria-label="envVar" :placeholder="key.set ? t('{envVar} saved — paste to replace', { envVar }) : t('paste {envVar}', { envVar })" v-field-value="view.fields[envVar] ?? ''" @input="controls?.setField(envVar, $event.target.value)" />
        </div>
        <UiButton v-if="!key.external && key.managed === 'file'" variant="action" tone="danger" size="small" class="key-setup-remove" :data-key-setup-remove="JSON.stringify(key.envVars)" :title="removeTitle(key.title)" @click="controls?.remove(key.envVars)">{{ t('REMOVE') }}</UiButton>
        <div v-if="key.id === 'openai'" class="key-setup-cloud-auth">
          <span class="key-setup-cloud-auth-state">{{ view.auth.mode === 'oauth' ? t('VOICE AUTH · CHATGPT OAUTH') : t('VOICE AUTH · API KEY') }}</span>
          <UiButton variant="action" size="small" class="key-setup-cloud-auth-toggle" data-cloud-voice-auth-toggle="true" :title="view.auth.mode === 'oauth' ? t('Use OPENAI_API_KEY for the next cloud voice session') : t('Use the signed-in local ChatGPT/Codex OAuth session for the next cloud voice session')" :aria-disabled="String(view.auth.busy)" @click="controls?.toggleAuth()">{{ view.auth.mode === 'oauth' ? t('USE API KEY') : t('USE CHATGPT OAUTH') }}</UiButton>
        </div>
      </section>
    </div>
    <div class="ui-dialog-footer key-setup-footer">
      <!-- Esc closes it; a touch screen has no Esc and hides the hint. -->
      <span class="key-setup-hint"><UiKbd translate="no">Esc</UiKbd><span>{{ t('Close') }}</span></span>
      <UiButton variant="primary" size="regular" data-key-setup-apply :aria-disabled="view?.saving == null ? undefined : String(view.saving)" @click="controls?.apply()">{{ t('SAVE KEYS') }}</UiButton>
    </div>
    <p class="key-setup-note" data-key-setup-status role="status" aria-live="polite" v-status-text="statusText"></p>
  </aside>
</template>
