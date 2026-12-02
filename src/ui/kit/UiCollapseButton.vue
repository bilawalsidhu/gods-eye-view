<script setup>
import UiButton from './UiButton.vue';
import UiIcon from './UiIcon.vue';

// The kit's collapse button: the one control that collapses a panel or a
// card and opens it again. It is the small square glyph button (UiButton
// variant="icon", 24px) with a minus while the content shows, and a plus
// where a layout still shows what is collapsed, to open it.
// `expanded` is the state, in `aria-expanded`; `controls` the id of what it
// collapses, in `aria-controls`; `label` the accessible name and tip,
// already translated. The owner applies the change: a click only emits
// `click`. Attributes and classes pass through to the button.
const props = defineProps({
  expanded: { type: Boolean, required: true },
  /** The accessible name and tip, already translated. */
  label: { type: String, required: true },
  /** The id of the element it collapses. */
  controls: { type: String, default: undefined },
});
const emit = defineEmits(['click']);
</script>

<template>
  <UiButton
    variant="icon"
    class="ui-collapse-button"
    :label="props.label"
    :aria-expanded="String(props.expanded)"
    :aria-controls="props.controls"
    @click="emit('click', $event)"
    ><UiIcon :name="props.expanded ? 'remove' : 'add'" :size="16"
  /></UiButton>
</template>
