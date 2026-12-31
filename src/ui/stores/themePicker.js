import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

/**
 * Whether the Visual panel shows the color themes. The shell shows them; a
 * host that offers the themes elsewhere (`themePicker: false`) never does.
 */
export const useThemePickerStore = defineStore('gev-theme-picker', () => {
  const shown = shallowRef(false);
  return { shown };
});
