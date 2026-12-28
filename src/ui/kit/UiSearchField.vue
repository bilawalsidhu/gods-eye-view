<script setup>
import { getCurrentInstance, ref } from 'vue';
import UiCloseButton from './UiCloseButton.vue';

// Core's search field, and its one look (search-field.css): a framed row of
// the Material `search` glyph, an `<input type="search">` in the app's sans
// face, and, when `clearLabel` is set (every field sets it), a UiCloseButton
// (the `close` symbol, its label as its tip) shown while text is typed, which
// empties the field and focuses the input again. The frame is the regular
// button height (32px) or, with `size="small"`, the small one (24px).
// `shortcut` is the key that focuses the field (`/`, `⌘K`), shown as a key
// cap (`.ui-kbd`) at the end while the field is empty and unfocused; the
// caller owns the shortcut itself. The default slot follows, for a button that belongs in the
// field. `tag` is the frame: a `div` (give it role="search") or a `label`,
// which names the input by wrapping it. Attributes and classes pass through
// to the frame, so each site keeps its feature class, which places the field
// and does not restyle it (fields.test.mjs); the input takes `inputId`,
// `inputClass`, `autocomplete`, `spellcheck` and `inputAttrs` (what else it
// needs: a combobox's role and aria state, a key handler), and the clear
// button `clearClass`. Escape, pressed in the input, is emitted with its
// event and, where the caller listens for it, stops there. Where none does,
// it empties a field with text and stops, and goes on from an empty one to
// whatever closes around it. `focus()` focuses the input.
const props = defineProps({
  modelValue: { type: String, default: '' },
  /** The input's accessible name (aria-label). */
  label: { type: String, required: true },
  placeholder: { type: String, default: undefined },
  tag: {
    type: String,
    default: 'div',
    validator: (value) => ['div', 'label'].includes(value),
  },
  /** `small` for the 24px height of a dense row; 32px otherwise. */
  size: {
    type: String,
    default: 'regular',
    validator: (value) => ['regular', 'small'].includes(value),
  },
  /** The key that focuses the field, as its key cap reads. */
  shortcut: { type: String, default: undefined },
  inputId: { type: String, default: undefined },
  inputClass: { type: String, default: undefined },
  inputAttrs: { type: Object, default: undefined },
  autocomplete: { type: String, default: undefined },
  spellcheck: { type: String, default: undefined },
  /** The clear button's accessible name and tip; none without it. */
  clearLabel: { type: String, default: undefined },
  clearClass: { type: String, default: undefined },
});
const emit = defineEmits(['update:modelValue', 'escape']);
const instance = getCurrentInstance();
const input = ref(null);
// Every input event, not v-model, which waits for a composition to end: a
// list filters as Japanese, or a word on a phone keyboard, is being typed.
function onInput(event) {
  emit('update:modelValue', event.target.value);
}

function focus(options) {
  input.value?.focus(options);
}

function clear() {
  emit('update:modelValue', '');
  focus();
}

function onEscape(event) {
  if (instance?.vnode.props?.onEscape) event.stopPropagation();
  // A composition's Escape drops what is being composed, no more.
  else if (event.isComposing) event.stopPropagation();
  // One a key handler in `inputAttrs` took (preventDefault) is left to it.
  else if (event.target.value && !event.defaultPrevented) {
    event.stopPropagation();
    event.preventDefault();
    emit('update:modelValue', '');
  }
  emit('escape', event);
}

defineExpose({ focus });
</script>

<template>
  <component
    :is="props.tag"
    class="ui-search-field"
    :class="{ 'ui-search-field--small': props.size === 'small' }"
  >
    <span class="material-symbols-outlined" aria-hidden="true">search</span>
    <input
      :id="props.inputId"
      ref="input"
      :value="props.modelValue"
      type="search"
      class="ui-search-field__input"
      :class="props.inputClass"
      :placeholder="props.placeholder"
      :aria-label="props.label"
      :autocomplete="props.autocomplete"
      :spellcheck="props.spellcheck"
      v-bind="props.inputAttrs"
      @input="onInput"
      @keydown.esc="onEscape"
    />
    <UiCloseButton
      v-if="props.clearLabel && props.modelValue"
      class="ui-search-field__clear"
      :class="props.clearClass"
      glyph="icon"
      :label="props.clearLabel"
      :title="props.clearLabel"
      @click="clear"
    />
    <kbd
      v-if="props.shortcut && !props.modelValue"
      class="ui-kbd"
      aria-hidden="true"
      >{{ props.shortcut }}</kbd
    >
    <slot />
  </component>
</template>
