<script setup>
// A bare text, date or number input for panels built in script: the caller
// sets its class, attributes and value. Attributes pass through to the input.
defineProps({
  type: { type: String, default: 'text' },
});
</script>

<template>
  <input :type="type" />
</template>
