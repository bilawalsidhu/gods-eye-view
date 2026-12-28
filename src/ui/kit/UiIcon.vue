<script setup>
/**
 * A Material Symbols glyph; the name must be in index.html's `icon_names`.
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
    :class="{ 'ui-icon--directional': directional }"
    :style="size == null ? undefined : { fontSize: `${size}px` }"
    aria-hidden="true"
    >{{ name }}</span
  >
</template>
