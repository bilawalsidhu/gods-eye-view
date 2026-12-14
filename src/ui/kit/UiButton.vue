<script setup>
import { computed } from 'vue';
import { vClassToggle } from '../rail/classToggle.js';

// Core's button and its attribute contract: the button is always the root,
// attributes passed in win over its own (a `title` replaces the label's), and
// `pressed` renders aria-pressed only when it is passed. The variant picks
// the look:
// - `ghost` (the default) carries no style; the caller's classes style it.
// - `action` wears Core's action surface (action-button.css), with
//   `tone="danger"` for a red hover.
// - `primary` is a view's one main action: that surface filled with the
//   accent (action-button.css; a view has at most one, looks.test.mjs).
// - `icon` is the 24px square glyph button of a panel's collapse toggle
//   (controls.css, button-size.css).
// - `chip` is the chip that presses (chip.css): a 24px pill of sentence-case
//   text, 20px with `size="compact"`, which wears a cyan outline and tint while it
//   is pressed or, as a tab, selected. The caller's classes place it; they do
//   not restyle it.
// A pressed action button wears the selected look (selected.css), a pressed
// icon button looks as a hovered one does (a compact action's quieter hover is
// for an unpressed button); a disabled one dims and ignores hover and press.
// `size` names the button's height, corners and label type
// (button-size.css): `compact` 20px, `small` 24px, `regular` 32px and `large`
// 40px, on any variant. A chip has its own two sizes (24px, `compact` 20px).
// With no `size` a button keeps its variant's or its caller's own size; a
// button in the four side panels always names one (buttons.test.mjs). Each
// resting rule selects one kit class, so a feature class loaded later still
// wins. Core adds `pressedClass`, its class on a pressed button (most
// toggles use `active`). The pressed classes toggle through `classList`, so
// classes other code adds to the button (a voice highlight) survive a press.
// Not mirrored yet: icon, loading, disabledReason and the missing-label
// warning.
defineOptions({ inheritAttrs: false });

const props = defineProps({
  variant: {
    type: String,
    default: 'ghost',
    validator: (value) =>
      ['ghost', 'action', 'primary', 'icon', 'chip'].includes(value),
  },
  /** `accent`, or `danger` for an action that destroys or stops. */
  tone: {
    type: String,
    default: 'accent',
    validator: (value) => ['accent', 'danger'].includes(value),
  },
  /** A named size: `compact`, `small`, `regular` or `large`. */
  size: {
    type: String,
    default: undefined,
    validator: (value) =>
      ['compact', 'small', 'regular', 'large'].includes(value),
  },
  /** The accessible name (aria-label) and, with nativeTitle, the tip. */
  label: { type: String, default: undefined },
  pressed: { type: Boolean, default: undefined },
  /** Core's class on the button while it is pressed. */
  pressedClass: { type: String, default: undefined },
  disabled: { type: Boolean, default: false },
  type: { type: String, default: 'button' },
  /** The id of the form a submit button belongs to, where it sits outside it. */
  form: { type: String, default: undefined },
  nativeTitle: { type: Boolean, default: true },
});
const emit = defineEmits(['click']);

// A pressedClass that changes keeps its old name, switched off, so the class
// leaves the button with it.
const pressedClasses = computed((previous) => {
  const on = Boolean(props.pressed);
  const classes = { 'ui-button--pressed': on };
  for (const name of Object.keys(previous || {}))
    if (name !== 'ui-button--pressed') classes[name] = false;
  if (props.pressedClass) classes[props.pressedClass] = on;
  return classes;
});
// Server-rendered markup carries the pressed classes in its class attribute.
const vPressedClasses = {
  ...vClassToggle,
  getSSRProps: ({ value }) => ({
    class: Object.keys(value).filter((name) => value[name]),
  }),
};
</script>

<template>
  <button
    :type="props.type"
    :form="props.form"
    class="ui-button ui-focus"
    :class="[
      `ui-button--${props.variant}`,
      `ui-button--${props.tone}`,
      props.size ? `ui-button--${props.size}` : null,
    ]"
    :aria-label="props.label"
    :title="props.nativeTitle ? props.label : undefined"
    :aria-pressed="
      props.pressed === undefined ? undefined : props.pressed ? 'true' : 'false'
    "
    :disabled="props.disabled"
    v-bind="$attrs"
    v-pressed-classes="pressedClasses"
    @click="emit('click', $event)"
  >
    <slot />
  </button>
</template>
