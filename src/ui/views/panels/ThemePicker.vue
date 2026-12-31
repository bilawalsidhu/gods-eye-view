<script setup>
import { computed, onBeforeUnmount, onMounted, shallowRef } from 'vue';
import { t } from '../../../i18n/index.js';
import {
  PAGE_THEMES,
  PAGE_THEME_NAMES,
  getPageTheme,
  setPageTheme,
} from '../../pageTheme.js';
import UiButton from '../../kit/UiButton.vue';

// The color theme in the Visual panel, under Map source: the page's own look
// and every theme, each a tile like the looks above with the theme's surface
// and accent on it. A choice shows at once and is kept for the next visit.

/** The page's own look has no name of its own; its tile needs one. */
const OWN_LOOK = 'classic';

const theme = shallowRef(getPageTheme());
// The application or a reset may set the theme itself (`setPageTheme`).
const sync = () => {
  theme.value = getPageTheme();
};
const watcher = new MutationObserver(sync);
onMounted(() => {
  sync();
  watcher.observe(document.documentElement, { attributeFilter: ['data-theme'] });
});
onBeforeUnmount(() => watcher.disconnect());
const tiles = computed(() =>
  ['', ...PAGE_THEMES].map((name) => ({
    name,
    id: name || OWN_LOOK,
    label: PAGE_THEME_NAMES[name] ?? t('Classic'),
  })),
);

const choose = (name) => {
  theme.value = setPageTheme(name);
};
</script>

<template>
  <p class="visual-presets__heading">{{ t('Color theme') }}</p>
  <div id="theme-picker" class="visual-presets__themes" role="group" :aria-label="t('Color theme')">
    <UiButton size="large"
      v-for="tile in tiles"
      :key="tile.id"
      class="visual-presets__style"
      :pressed="theme === tile.name"
      pressed-class="active"
      :data-theme-option="tile.id"
      @click="choose(tile.name)"
    >
      <span class="visual-presets__swatch" aria-hidden="true"></span>
      <span class="visual-presets__label" :title="tile.label">{{ tile.label }}</span>
    </UiButton>
  </div>
</template>
