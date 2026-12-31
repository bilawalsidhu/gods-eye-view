<script setup>
import { computed, onBeforeUnmount, onMounted, shallowRef } from 'vue';
import { t } from '../../../i18n/index.js';
import { createCornerPickerModel } from '../../cornerPicker.js';
import {
  PAGE_THEMES,
  PAGE_THEME_NAMES,
  getPageTheme,
  setPageTheme,
} from '../../pageTheme.js';
import UiIcon from '../../kit/UiIcon.vue';
import CornerPicker from './CornerPicker.vue';

// The color theme picker: the page's own look and every theme, in the corner
// row's picker. A choice shows at once and is kept for the next visit.
const emit = defineEmits(['open-change']);

/** The page's own look has no name of its own; an option needs a code. */
const OWN_LOOK = 'classic';

const theme = shallowRef(getPageTheme());
// An application may set the theme itself (`setPageTheme`).
const watcher = new MutationObserver(() => {
  theme.value = getPageTheme();
});
onMounted(() =>
  watcher.observe(document.documentElement, { attributeFilter: ['data-theme'] }),
);
onBeforeUnmount(() => watcher.disconnect());
const nameOf = (name) => PAGE_THEME_NAMES[name] ?? t('Classic');
const model = computed(() =>
  createCornerPickerModel({
    options: ['', ...PAGE_THEMES].map((name) => ({
      code: name || OWN_LOOK,
      nativeName: nameOf(name),
      localName: '',
      selected: name === theme.value,
    })),
  }),
);

const choose = (code) => {
  theme.value = setPageTheme(code === OWN_LOOK ? '' : code);
};
</script>

<template>
  <CornerPicker id="theme-picker" :model="model" :button-label="t('Color theme: {theme}', { theme: nameOf(theme) })" :title="t('Change the color theme')" :heading="t('Color theme')" :on-select="choose" @open-change="emit('open-change', $event)">
    <template #button><UiIcon name="palette" class="corner-picker-icon" :size="null" /></template>
  </CornerPicker>
</template>
