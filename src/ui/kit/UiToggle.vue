<script setup>
import { t } from '../../i18n/index.js';
import UiButton from './UiButton.vue';

// The kit's on/off button, for something the map or the screen shows, or that
// plays: a compact text button that reads ON or OFF and nothing else, with the
// state in `aria-pressed`. A setting that changes how the app behaves is a
// UiSwitch. It is a UiButton at the
// `compact` size (20px, button-size.css) wearing `ui-toggle` (toggle.css),
// which draws its three looks: on (the accent), off (a bright border and
// label, so it reads as pressable) and disabled (dimmed, a not-allowed
// cursor). `label` is the accessible name, already translated: what the
// toggle switches, never its state. A click emits `click` and `change` with
// the state asked for; the toggle keeps showing `pressed` until its owner
// passes the new one, so a refused change never shows. Attributes and classes
// pass through to the button, so a site keeps its id, data hooks and tooltip;
// a class places the toggle, it does not restyle it (toggles.test.mjs).
// `disabled` is the native attribute. A toggle that must keep keyboard focus
// while it cannot be pressed (a layer that is starting, a source that is
// unavailable) passes `aria-disabled="true"`, and `aria-busy="true"` while it
// works; both dim it as `disabled` does, and an `aria-disabled` toggle emits
// nothing when it is clicked. Health and progress (STALE, UNAVAILABLE,
// ENABLING) are never the toggle's text: they go beside it.
defineOptions({ inheritAttrs: false });

const props = defineProps({
  pressed: { type: Boolean, default: false },
  /** The accessible name, already translated. */
  label: { type: String, default: undefined },
  /** Core's class on the toggle while it is on (state hooks, not styles). */
  pressedClass: { type: String, default: undefined },
  disabled: { type: Boolean, default: false },
});
const emit = defineEmits(['click', 'change']);

function press(event) {
  if (event.currentTarget?.getAttribute('aria-disabled') === 'true') return;
  emit('click', event);
  emit('change', !props.pressed);
}
</script>

<template>
  <UiButton
    class="ui-toggle"
    :pressed="props.pressed"
    :pressed-class="props.pressedClass"
    :label="props.label"
    :native-title="false"
    :disabled="props.disabled"
    v-bind="$attrs"
    size="compact"
    @click="press"
    >{{ props.pressed ? t('ON') : t('OFF') }}</UiButton
  >
</template>
