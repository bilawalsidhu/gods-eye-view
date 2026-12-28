<script setup>
import UiCloseButton from './UiCloseButton.vue';
import UiPanelEdge from './UiPanelEdge.vue';

// The one header of a panel: every side panel, floating panel and cockpit
// card draws this, so they share a height, a title style, one button size
// and one order (panel-header.css):
//   title · badge · rule · the panel's own actions · placement · collapse · close
// - `title` is the heading, already translated (`hint` its tip); the `title`
//   slot replaces it, and `lead` goes before it (a status dot, a back button).
// - `actions` holds the panel's own buttons: kit icon buttons (UiButton
//   variant="icon"), which the header sizes like its own.
// - `placement` adds the edge switch (UiPanelEdge), for a panel in a side
//   column.
// - `collapse` holds the panel's collapse button: UiPanelToggle for a panel
//   PanelChrome owns, else a UiCollapseButton its own owner answers.
// - `closeLabel` adds the kit's close button (UiCloseButton), which emits
//   `close`; the `close` slot takes a UiCloseButton that carries a site's id.
//   A panel a rail opens and closes has none.
// Attributes and classes pass through to the header.
const props = defineProps({
  title: { type: String, default: undefined },
  /** The title's element: a heading where the panel is a document section. */
  titleTag: { type: String, default: 'span' },
  hint: { type: String, default: undefined },
  /** The header element: `header` inside a card that is a landmark of its own. */
  tag: { type: String, default: 'div' },
  placement: { type: Boolean, default: false },
  /** The close button's accessible name, already translated; none without it. */
  closeLabel: { type: String, default: undefined },
});
const emit = defineEmits(['close']);
</script>

<template>
  <component :is="props.tag" class="ui-panel-header panel-header">
    <slot name="lead" />
    <slot name="title">
      <component
        :is="props.titleTag"
        class="ui-panel__title panel-title"
        :title="props.hint"
        >{{ props.title }}</component
      >
    </slot>
    <slot name="badge" />
    <span class="ui-panel-header__rule panel-divider" aria-hidden="true"></span>
    <slot name="actions" />
    <UiPanelEdge v-if="props.placement" />
    <slot name="collapse" />
    <slot name="close">
      <UiCloseButton
        v-if="props.closeLabel"
        :label="props.closeLabel"
        :title="props.closeLabel"
        @click="emit('close', $event)"
      />
    </slot>
  </component>
</template>
