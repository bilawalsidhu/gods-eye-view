<script setup>
import UiButton from './UiButton.vue';
import UiIcon from './UiIcon.vue';

// Core's close, dismiss and clear button: a UiButton with a fixed glyph, the
// Material `close` symbol, and a required accessible name. `glyph` says who
// sizes it: `times` (the default) follows the button's own font size, as the
// × character it replaced did; `icon` leaves it to the caller's stylesheet.
// Attributes
// and classes pass through to the button, so each site keeps its id, its
// feature class and its look; a `title` passed in is its tip, and without
// one it has none. The kit class `ui-close-button` (close-button.css) is
// Core's common look, a bare glyph: no padding, border or background of its
// own, and a pointer. Its rule selects one class and loads before the
// feature stylesheets, so a feature rule still sets the size, colour, hover
// and any surface. `bare` leaves the kit look off, for a button whose own
// skin sets its padding and border.
const props = defineProps({
  /** The accessible name (aria-label). */
  label: { type: String, required: true },
  glyph: {
    type: String,
    default: 'times',
    validator: (value) => ['times', 'icon'].includes(value),
  },
  bare: { type: Boolean, default: false },
});
const emit = defineEmits(['click']);
</script>

<template>
  <UiButton
    :class="{ 'ui-close-button': !props.bare }"
    :label="props.label"
    :native-title="false"
    @click="emit('click', $event)"
    ><UiIcon
      name="close"
      :size="null"
      :class="{ 'ui-close-button__glyph': props.glyph === 'times' }"
  /></UiButton>
</template>
