<script setup>
import UiIcon from '../../kit/UiIcon.vue';
import UiSwitch from '../../kit/UiSwitch.vue';
import UiToggle from '../../kit/UiToggle.vue';

// A row of the Visual or Utilities panel that switches something on or off:
// its icon and name, and at its end the kit's toggle, which shows the state
// (ON or OFF) and is the one control in the row. The row is the toggle's
// `<label>`, so a click anywhere on it presses the toggle, as a click on a
// checkbox's label does. `toggleId` is the toggle's id and `name` its
// accessible name where the row's text is not enough. Classes and other
// attributes go to the row. The default slot replaces the name's text.
// `asSwitch` ends the row in the kit's sliding switch instead, for a setting
// that changes how the app behaves (Draw) rather than showing something.
defineOptions({ inheritAttrs: false });

const props = defineProps({
  toggleAttrs: { type: Object, default: undefined },
  toggleId: { type: String, default: undefined },
  icon: { type: String, default: undefined },
  label: { type: String, default: '' },
  /** The toggle's accessible name; the label when not given. */
  name: { type: String, default: undefined },
  title: { type: String, default: undefined },
  pressed: { type: Boolean, default: false },
  pressedClass: { type: String, default: 'active' },
  disabled: { type: Boolean, default: false },
  asSwitch: { type: Boolean, default: false },
});
const emit = defineEmits(['click', 'change']);
</script>

<template>
  <label class="pp-row" :title="props.title" v-bind="$attrs">
    <UiIcon
      v-if="props.icon"
      class="pp-icon"
      :name="props.icon"
      :size="null"
    />
    <span class="pp-label"
      ><slot>{{ props.label }}</slot></span
    >
    <UiSwitch
      v-if="props.asSwitch"
      v-bind="props.toggleAttrs"
      :id="props.toggleId"
      :class="props.pressed && props.pressedClass"
      :checked="props.pressed"
      :label="props.name ?? props.label"
      :title="props.title"
      :disabled="props.disabled"
      @click="emit('click', $event)"
      @change="emit('change', $event)"
    />
    <UiToggle
      v-else
      v-bind="props.toggleAttrs"
      :id="props.toggleId"
      :pressed="props.pressed"
      :pressed-class="props.pressedClass"
      :label="props.name ?? props.label"
      :title="props.title"
      :disabled="props.disabled"
      @click="emit('click', $event)"
      @change="emit('change', $event)"
    />
  </label>
</template>
