<script setup>
import { computed } from 'vue';
import { msg, t } from '../../i18n/index.js';
import UiCollapseButton from './UiCollapseButton.vue';

// A panel's collapse button, internal to the kit: UiPanel draws it in its
// header, and so does PanelCollapseButton for the panels not built on
// UiPanel. It is the kit's collapse button (UiCollapseButton), the same on
// every panel; its words follow `collapsed`, and a click asks for the other
// state.
const props = defineProps({
  /** The panel's id, which PanelChrome finds the button by. */
  target: { type: String, required: true },
  /** The panel's name in "Expand {name}", already translated; "panel" when unset. */
  name: { type: String, default: null },
  collapsed: { type: Boolean, required: true },
  /** Words that replace "Expand/Collapse {name}" (Radio's own wording). */
  words: { type: Object, default: null },
});
const emit = defineEmits(['update:collapsed']);

const label = computed(() => {
  if (props.words)
    return props.collapsed
      ? props.words.expandLabel
      : props.words.collapseLabel;
  const key = props.collapsed ? msg('Expand {name}') : msg('Collapse {name}');
  return t(key, { name: props.name ?? t('panel') });
});
const title = computed(() => {
  if (props.words)
    return props.collapsed
      ? props.words.expandTitle
      : props.words.collapseTitle;
  return label.value;
});
</script>

<template>
  <UiCollapseButton
    class="panel-collapse-btn"
    :data-collapse-target="target"
    :label="label"
    :title="title"
    :expanded="!collapsed"
    :controls="target"
    @click="emit('update:collapsed', !collapsed)"
  />
</template>
