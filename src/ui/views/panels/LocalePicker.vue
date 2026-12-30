<script setup>
import { computed, useTemplateRef } from 'vue';
import { t } from '../../../i18n/index.js';
import { LOCALES, LOCALE_NAMES } from '../../../i18n/locale.js';
import {
  LOCALE_PICKER_ICONS,
  LOCALE_SEARCH_THRESHOLD,
  createLocalNameReader,
  createLocalePickerModel,
  localeOptionCode,
} from '../../localePicker.js';
import CornerPicker from './CornerPicker.vue';

// The interface language picker: the shipped languages in the corner row's
// picker. The shell decides what a choice does.
const props = defineProps({
  current: { type: String, required: true },
  onSelect: { type: Function, required: true },
  /** Focus the button once drawn: the picker is drawn again after a choice. */
  focus: { type: Boolean, default: false },
  locales: { type: Array, default: () => LOCALES },
  nativeNames: { type: Object, default: () => LOCALE_NAMES },
  searchThreshold: { type: Number, default: LOCALE_SEARCH_THRESHOLD },
});

const emit = defineEmits(['open-change']);

const model = createLocalePickerModel({
  locales: props.locales,
  current: props.current,
  nativeNames: props.nativeNames,
  localName: createLocalNameReader(props.current),
  searchThreshold: props.searchThreshold,
});
const buttonLabel = computed(() =>
  t('Language: {language}', {
    language: props.nativeNames[props.current] || props.current,
  }),
);

const picker = useTemplateRef('picker');
defineExpose({
  open: () => picker.value?.open(),
  close: (options) => picker.value?.close(options),
  isOpen: () => picker.value?.isOpen() ?? false,
});
</script>

<template>
  <CornerPicker id="locale-picker" ref="picker" :model="model" :button-label="buttonLabel" :title="t('Change the interface language')" :heading="t('Interface language')" :search-label="t('Search languages')" :empty-text="t('No matching languages')" option-lang :on-select="onSelect" :focus="focus" @open-change="emit('open-change', $event)">
    <template #button>
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" class="corner-picker-icon"><path v-for="d in LOCALE_PICKER_ICONS.globe.stroke" :key="d" :d="d" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" /></svg>
      <span class="locale-picker-code" translate="no" aria-hidden="true">{{ current.toUpperCase() }}</span>
    </template>
    <template #option="{ option }">
      <span class="locale-picker-meta"><span class="locale-picker-option-code" translate="no" :lang="localeOptionCode(option.code).lang">{{ localeOptionCode(option.code).text }}</span></span>
    </template>
  </CornerPicker>
</template>
