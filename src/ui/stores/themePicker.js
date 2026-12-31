import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

/**
 * Whether the corner row shows the color theme picker. The shell shows it; a
 * host that offers the themes elsewhere (`themePicker: false`) never does.
 */
export const useThemePickerStore = defineStore('gev-theme-picker', () => {
  const shown = shallowRef(false);
  return { shown };
});
