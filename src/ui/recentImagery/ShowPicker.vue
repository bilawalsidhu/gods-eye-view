<script setup>
// The run's SHOW field: one field as tall as the run's other fields, showing
// the chosen preset with its swatch and two-word hint. It opens a list of the
// presets in their groups, each row the same size. Arrows move, Enter or
// Space picks, Escape or a press elsewhere closes; a disabled preset says why
// in a few words in place of its hint (the full sentence for screen readers
// and on hover) and cannot be picked.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import UiButton from '../kit/UiButton.vue';
import UiIcon from '../kit/UiIcon.vue';

const props = defineProps({
  /** showView() from ../recentImagery.js: groups, chosen, picture. */
  show: { type: Object, required: true },
  /** The field's accessible name, already translated. */
  label: { type: String, required: true },
});
const emit = defineEmits(['pick']);

const open = ref(false);
const active = ref('');
const root = ref(null);
const field = ref(null);
const list = ref(null);

const options = computed(() =>
  props.show.groups.flatMap((group) => group.options),
);
const optionId = (value) => `ri-show-option-${value}`;
const reasonId = (value) => `ri-show-reason-${value}`;
/** Why a disabled preset cannot be picked: the full sentence. */
const reason = (option) => (option.disabled && option.title) || '';
const swatchStyle = (option) => ({
  '--ri-swatch': option?.swatch || '',
  ...(props.show.picture
    ? { backgroundImage: `url("${props.show.picture}")` }
    : {}),
});

async function openList() {
  active.value = props.show.value ?? options.value[0]?.value ?? '';
  open.value = true;
  await nextTick();
  // Keep the field where it is; scroll the panel only as far as the list needs.
  list.value?.focus({ preventScroll: true });
  list.value?.scrollIntoView?.({ block: 'nearest' });
}
async function close() {
  open.value = false;
  await nextTick();
  field.value?.$el?.focus();
}
function pick(option) {
  if (!option || option.disabled) return;
  // The checked row may be a stand-in for a pick this day cannot make:
  // choosing it again keeps the pick.
  if (option.value !== props.show.value) emit('pick', option.value);
  void close();
}
function move(step) {
  const all = options.value;
  if (!all.length) return;
  const at = all.findIndex((option) => option.value === active.value);
  const next =
    step === 'first'
      ? 0
      : step === 'last'
        ? all.length - 1
        : Math.min(all.length - 1, Math.max(0, at + step));
  active.value = all[next].value;
  void nextTick(() =>
    list.value
      ?.querySelector(`#${CSS.escape(optionId(active.value))}`)
      ?.scrollIntoView?.({ block: 'nearest' }),
  );
}
const MOVES = { ArrowDown: 1, ArrowUp: -1, Home: 'first', End: 'last' };
function onFieldKey(event) {
  if (!['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) return;
  event.preventDefault();
  void openList();
}
function onListKey(event) {
  if (event.key in MOVES) {
    event.preventDefault();
    move(MOVES[event.key]);
  } else if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    pick(options.value.find((option) => option.value === active.value));
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    void close();
  } else if (event.key === 'Tab') {
    open.value = false;
  }
}
function closeOutside(event) {
  if (root.value?.contains?.(event.target)) return;
  open.value = false;
}
watch(open, (shownNow) => {
  if (shownNow) document.addEventListener('pointerdown', closeOutside, true);
  else document.removeEventListener('pointerdown', closeOutside, true);
});
onBeforeUnmount(() =>
  document.removeEventListener('pointerdown', closeOutside, true),
);
</script>

<template>
  <div ref="root" class="ri-show-picker"
    ><UiButton
      id="ri-show-field"
      ref="field"
      class="ri-show-field"
      aria-haspopup="listbox"
      aria-controls="ri-show-list"
      :aria-expanded="String(open)"
      :label="`${props.label}: ${props.show.chosen?.label ?? ''}`"
      :native-title="false"
      @click="open ? close() : openList()"
      @keydown="onFieldKey"
      ><span
        class="ri-show-swatch"
        aria-hidden="true"
        :style="swatchStyle(props.show.chosen)" /><span class="ri-show-name">{{
        props.show.chosen?.label
      }}</span
      ><span class="ri-show-hint">{{ props.show.chosen?.hint }}</span
      ><UiIcon
        class="ri-show-caret"
        name="arrow_drop_down"
        :size="null" /></UiButton
    ><div
      v-if="open"
      id="ri-show-list"
      ref="list"
      class="ri-show-list ui-scroll"
      role="listbox"
      tabindex="-1"
      data-owns-escape
      :aria-label="props.label"
      :aria-activedescendant="active ? optionId(active) : undefined"
      @keydown="onListKey"
      ><div
        v-for="(group, index) in props.show.groups"
        :key="group.name || index"
        role="group"
        :aria-labelledby="group.name ? `ri-show-group-${index}` : undefined"
        ><p
          v-if="group.name"
          :id="`ri-show-group-${index}`"
          class="ri-show-group"
          >{{ group.name }}</p
        ><div
          v-for="option in group.options"
          :id="optionId(option.value)"
          :key="option.value"
          role="option"
          :class="[
            'ri-show-option',
            {
              'is-active': option.value === active,
              'is-chosen': option.value === props.show.value,
            },
          ]"
          :data-show="option.value"
          :aria-selected="String(option.value === props.show.value)"
          :aria-disabled="String(option.disabled)"
          :aria-describedby="
            reason(option) ? reasonId(option.value) : undefined
          "
          :title="option.title"
          @pointermove="option.disabled || (active = option.value)"
          @click="pick(option)"
          ><span
            class="ri-show-swatch"
            aria-hidden="true"
            :style="swatchStyle(option)"
          /><span class="ri-show-name">{{ option.label }}</span
          ><span class="ri-show-hint">{{
            (reason(option) && option.reason) || reason(option) || option.hint
          }}</span
          ><span
            v-if="reason(option)"
            :id="reasonId(option.value)"
            class="ri-show-reason-full"
            >{{ reason(option) }}</span
          ></div
        ></div
      ></div
    ></div
  >
</template>
