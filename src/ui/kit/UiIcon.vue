<script setup>
import { DRAWN_ICONS } from './drawnIcons.js';

/**
 * A Material Symbols glyph; the name must be in index.html's `icon_names`,
 * or in drawnIcons.js for a shape the font lacks.
 * `size` is its font size in pixels; null leaves the size to the stylesheet.
 * `directional` is for a back or forward arrow: it points the other way in a
 * right-to-left page.
 */
defineProps({
  name: { type: String, required: true },
  size: { type: Number, default: 18 },
  directional: { type: Boolean, default: false },
});
</script>

<template>
  <span
    class="ui-icon material-symbols-outlined"
    :class="{
      'ui-icon--directional': directional,
      'ui-icon--drawn': DRAWN_ICONS[name],
    }"
    :style="size == null ? undefined : { fontSize: `${size}px` }"
    aria-hidden="true"
    ><svg v-if="DRAWN_ICONS[name]" viewBox="0 0 24 24">
      <path :d="DRAWN_ICONS[name]" /></svg
    ><template v-else>{{ name }}</template></span
  >
</template>
