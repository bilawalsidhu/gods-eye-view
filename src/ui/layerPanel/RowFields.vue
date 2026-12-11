<script setup>
import { ref, watch } from 'vue';

// Date and storm-name fields for a layer row. Text commits on Enter or when
// the field loses focus, so a refresh while typing does not send each letter.
const props = defineProps({
  fields: { type: Array, default: () => [] },
  onField: { type: Function, default: () => {} },
});

const drafts = ref({});

watch(
  () => props.fields,
  (fields) => {
    const active = globalThis.document?.activeElement?.dataset?.fieldId;
    for (const field of fields || []) {
      if (active === field.id) continue;
      drafts.value[field.id] = field.value ?? '';
    }
  },
  { immediate: true, deep: true },
);

function commit(field) {
  const value = drafts.value[field.id] ?? '';
  if (value === (field.value ?? '')) return;
  props.onField(field.id, value);
}

function onKey(field, event) {
  if (event.key === 'Enter') {
    event.preventDefault();
    commit(field);
  }
}
</script>

<template>
  <div v-if="fields?.length" class="data-toggle-fields">
    <label v-for="field in fields" :key="field.id" class="data-toggle-field">
      <span class="data-toggle-field-label">{{ field.label }}</span>
      <input
        v-model="drafts[field.id]"
        class="data-toggle-field-input"
        :type="field.type === 'date' ? 'date' : 'text'"
        :data-field-id="field.id"
        :min="field.min || undefined"
        :max="field.max || undefined"
        :placeholder="field.placeholder || undefined"
        :aria-label="field.label"
        spellcheck="false"
        autocomplete="off"
        @change="commit(field)"
        @keydown="onKey(field, $event)"
      />
    </label>
  </div>
</template>
