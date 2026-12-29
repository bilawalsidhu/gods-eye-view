<script setup>
import UiButton from './UiButton.vue';
import UiIcon from './UiIcon.vue';

// The one close button: every close, dismiss, clear and remove in a panel,
// card, popover or dialog. It is the kit's small square glyph button
// (UiButton variant="icon": 24px, 6px corners, a hairline box) with the
// Material `close` symbol at 16px, and a required accessible name. It has one
// size and one look: no stylesheet outside the kit sizes, boxes or colours
// it, and a feature class only places it (a corner, a margin, hidden on a
// phone) (headers.test.mjs). Attributes and classes pass through to the
// button, so each site keeps its id and hooks; a `title` passed in is its
// tip, and without one it has none.
const props = defineProps({
  /** The accessible name (aria-label). */
  label: { type: String, required: true },
  /**
   * Retired, and ignored: they once picked a glyph size and a bare look. The
   * props remain declared so legacy callers cannot leak them onto the DOM.
   */
  glyph: { type: String, default: undefined },
  bare: { type: Boolean, default: false },
});
const emit = defineEmits(['click']);
</script>

<template>
  <UiButton
    variant="icon"
    class="ui-close-button"
    :label="props.label"
    :native-title="false"
    @click="emit('click', $event)"
    ><UiIcon name="close" :size="16"
  /></UiButton>
</template>
