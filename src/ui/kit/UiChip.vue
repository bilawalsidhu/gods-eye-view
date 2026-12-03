<script setup>
// Core's chip: a label that says what something is, never a control. It
// wears Core's read-only chip (chip.css: a pill of small sentence-case mono
// text, written as it reads), and `selected` its accent; a feature class the
// caller passes places or colours it. A chip that presses is a UiButton with
// variant="chip".
defineProps({
  selected: { type: Boolean, default: false },
  mono: { type: Boolean, default: false },
});
</script>

<template>
  <span
    class="ui-chip"
    :class="{ 'ui-chip--selected': selected, 'ui-mono': mono }"
  >
    <slot />
  </span>
</template>
