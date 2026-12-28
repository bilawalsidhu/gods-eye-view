<script setup>
import { computed } from 'vue';
import { rowTextRuns, saysWord } from '../layerRowText.js';

// Row text that wraps well in every language: hyphenated codes and the
// space before a " · " separator never break (see rowTextRuns). `status`
// ({state, text}) colours the part of the text that says it (radio.css).
const props = defineProps({
  tag: { type: String, default: 'span' },
  text: { type: String, default: '' },
  status: { type: Object, default: null },
});
const runs = computed(
  () =>
    rowTextRuns(props.text) ??
    (props.status ? [{ text: props.text, keep: false }] : null),
);
function runAttrs(run) {
  if (run.keep) return { class: 'data-keep' };
  return props.status && saysWord(run.text, props.status.text)
    ? { class: 'data-toggle-status', 'data-status': props.status.state }
    : {};
}
</script>

<template>
  <component :is="tag"
    ><template v-if="runs"
      ><span v-for="(run, index) in runs" :key="index" v-bind="runAttrs(run)">{{
        run.text
      }}</span></template
    ><template v-else>{{ text }}</template></component
  >
</template>
