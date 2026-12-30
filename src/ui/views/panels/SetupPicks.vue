<script setup>
// A dropdown of ticks (Setup's `picks` control, Recent Imagery's
// satellites): the field reads the one ticked option's name, "Selected: N"
// for several, and "Any" for all or none (none runs like all); with a single
// option it reads that option's name. It opens a list of ticks floating over
// the fields beneath; it stays open while ticking, and a press elsewhere or
// Escape closes it. While open, a row stays listed even when the options
// drop it, so the row under the pointer or the focus never vanishes. `groups`
// heads runs of options with a tick of their own that ticks or unticks the
// whole group; `footer` adds Clear and Done.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import UiButton from '../../kit/UiButton.vue';
import UiCheckbox from '../../kit/UiCheckbox.vue';
import UiIcon from '../../kit/UiIcon.vue';

const props = defineProps({
  /** [{ value, label }], labels already translated. */
  options: { type: Array, required: true },
  modelValue: { type: Array, default: () => [] },
  /** The list's id, for the field's aria-controls. */
  id: { type: String, required: true },
  /** The field's accessible name, already translated. */
  label: { type: String, required: true },
  /**
   * [{ key?, label, note?, values }] in option order; a group with no label
   * has no head. `key` (the label by default) keeps a group's rows in place
   * when its label changes; `note` follows the label in plain case.
   */
  groups: { type: Array, default: null },
  /** Clear and Done at the list's foot. */
  footer: { type: Boolean, default: false },
});
const emit = defineEmits(['update:modelValue']);
const open = ref(false);
const root = ref(null);
const field = ref(null);
const list = ref(null);

const keyOf = (group) => group.key ?? group.label;
/** `now` plus the items of `before` it lacks, each back after the item it followed. */
function union(before, now, id) {
  const out = [...now];
  before.forEach((item, index) => {
    if (out.some((kept) => id(kept) === id(item))) return;
    let at = 0;
    for (let i = index - 1; i >= 0; i -= 1) {
      const prev = out.findIndex((kept) => id(kept) === id(before[i]));
      if (prev >= 0) {
        at = prev + 1;
        break;
      }
    }
    out.splice(at, 0, item);
  });
  return out;
}
/** The rows listed before, kept in place where the options now leave them out. */
function keep(before, now) {
  const values = new Set(now.options.map((option) => option.value));
  const options = union(before.options, now.options, (option) => option.value);
  if (!now.groups) return { options, groups: null };
  const gone = (value) => !values.has(value);
  const groups = now.groups.map((group) => {
    const old = before.groups?.find((g) => keyOf(g) === keyOf(group));
    const kept = old?.values.filter((value) => gone(value) || group.values.includes(value)) ?? [];
    return { ...group, values: union(kept, group.values, (value) => value) };
  });
  const left = (before.groups ?? []).map((group) => ({ ...group, values: group.values.filter(gone) }));
  const current = new Set(groups.map(keyOf));
  return {
    options,
    groups: union(left, groups, keyOf).filter((group) => current.has(keyOf(group)) || group.values.length),
  };
}
const listed = ref(null);
const current = () => ({ options: props.options, groups: props.groups });
watch(open, (now) => {
  listed.value = now ? current() : null;
});
watch(
  () => [props.options, props.groups],
  () => {
    if (listed.value) listed.value = keep(listed.value, current());
  },
);
const rows = computed(() => listed.value ?? current());

const shown = computed(() => {
  const picked = props.options.filter((option) => props.modelValue.includes(option.value));
  if (props.options.length === 1) return props.options[0].label;
  if (!picked.length || picked.length === props.options.length) return t('Any');
  if (picked.length === 1) return picked[0].label;
  return t('Selected: {count}', { count: picked.length });
});
const sections = computed(() => {
  const { options, groups } = rows.value;
  const byValue = new Map(options.map((option) => [option.value, option]));
  return (groups ?? [{ label: '', values: options.map((option) => option.value) }]).map((group, index) => ({
    key: keyOf(group) || `#${index}`,
    label: group.label,
    note: group.note,
    values: group.values,
    options: group.values.map((value) => byValue.get(value)).filter(Boolean),
  }));
});
function set(values, on) {
  const picked = new Set(props.modelValue);
  for (const value of values) {
    if (on) picked.add(value);
    else picked.delete(value);
  }
  emit('update:modelValue', rows.value.options.map((option) => option.value).filter((v) => picked.has(v)));
}
const allTicked = (values) => values.every((value) => props.modelValue.includes(value));
const partlyTicked = (values) => !allTicked(values) && values.some((value) => props.modelValue.includes(value));
async function close() {
  open.value = false;
  await nextTick();
  field.value?.$el?.focus?.();
}
function onKey(event) {
  if (event.key !== 'Escape' || !open.value) return;
  event.preventDefault();
  event.stopPropagation();
  void close();
}
// Tabbing on past the list closes it, leaving focus where it went. A press
// on a tick's label hands focus to a focusable ancestor (a run's panel), and
// a re-rendered row drops it: either way it comes back into the list, so the
// keys (Escape) still reach it.
function onFocusOut(event) {
  if (!open.value) return;
  const to = event.relatedTarget;
  if (to && root.value?.contains?.(to)) return;
  if (to && !to.contains?.(root.value)) {
    open.value = false;
    return;
  }
  const from = event.target;
  void nextTick(() => {
    const active = document.activeElement;
    if (!open.value || (active && active !== document.body && !active.contains?.(root.value))) return;
    const back = from?.isConnected && root.value?.contains?.(from) ? from : root.value?.querySelector?.('input') ?? field.value?.$el;
    back?.focus?.();
  });
}
function closeOutside(event) {
  if (root.value?.contains?.(event.target)) return;
  open.value = false;
}
watch(open, (shownNow) => {
  if (shownNow) {
    document.addEventListener('pointerdown', closeOutside, true);
    void nextTick(() => list.value?.scrollIntoView?.({ block: 'nearest' }));
  } else document.removeEventListener('pointerdown', closeOutside, true);
});
onBeforeUnmount(() => document.removeEventListener('pointerdown', closeOutside, true));
</script>

<template>
  <div ref="root" class="run-setup__picks-wrap" :data-owns-escape="open ? '' : null" @keydown="onKey" @focusout="onFocusOut">
    <UiButton ref="field" class="run-setup__picks" :label="`${props.label}: ${shown}`" :native-title="false" :aria-expanded="String(open)" :aria-controls="props.id" @click="open = !open"><span class="run-setup__picks-text">{{ shown }}</span><UiIcon class="run-setup__picks-caret" name="arrow_drop_down" :size="null" /></UiButton>
    <div v-if="open" ref="list" :id="props.id" class="run-setup__picks-list" role="group" :aria-label="props.label">
      <template v-for="section in sections" :key="section.key">
        <UiCheckbox v-if="section.label" class="run-setup__picks-group" trailing :model-value="allTicked(section.values)" :indeterminate="partlyTicked(section.values)" @update:model-value="set(section.values, $event)">
          <span>{{ section.label }}<span v-if="section.note" class="run-setup__picks-note"> · {{ section.note }}</span></span>
        </UiCheckbox>
        <UiCheckbox v-for="option in section.options" :key="option.value" class="run-setup__pick" :data-value="option.value" :model-value="props.modelValue.includes(option.value)" @update:model-value="set([option.value], $event)">
          <span>{{ option.label }}</span>
        </UiCheckbox>
      </template>
      <div v-if="props.footer" class="run-setup__picks-foot">
        <UiButton class="run-setup__picks-clear" :label="t('Clear')" @click="set(rows.options.map((option) => option.value), false)">{{ t('Clear') }}</UiButton>
        <UiButton class="run-setup__picks-done" :label="t('Done', { context: 'action' })" @click="close">{{ t('Done', { context: 'action' }) }}</UiButton>
      </div>
    </div>
  </div>
</template>
