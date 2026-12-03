<script setup>
import { computed, useTemplateRef } from 'vue';
import UiCloseButton from './UiCloseButton.vue';

// The header every Core dialog shares (dialog.css): the title, an `<h2>` with
// `titleId` for the dialog's aria-labelledby, then the close button, a
// UiCloseButton named by `closeLabel`, over a divider. The default slot is
// the title; the `extra` slot sits between the title and the close button
// (the welcome's step dots). The close button is the kit's one close, at its
// one size (close-button.css): `closeAttrs` carries the hooks a site needs on
// it (a data attribute), not classes. A click on it emits `close`; the owner closes the dialog.
// Attributes and classes pass through to the header. `closeElement` is the
// close button's element, for an owner that moves focus to it.
const props = defineProps({
  titleId: { type: String, required: true },
  /** The close button's accessible name (aria-label). */
  closeLabel: { type: String, required: true },
  closeAttrs: { type: Object, default: undefined },
});
const emit = defineEmits(['close']);
const close = useTemplateRef('close');
const closeElement = computed(() => close.value?.$el ?? null);

defineExpose({ closeElement });
</script>

<template>
  <header class="ui-dialog-header">
    <h2 :id="props.titleId" class="ui-dialog-title"><slot /></h2>
    <slot name="extra" />
    <UiCloseButton
      ref="close"
      class="ui-dialog-close"
      :label="props.closeLabel"
      v-bind="props.closeAttrs"
      @click="emit('close')"
    />
  </header>
</template>
