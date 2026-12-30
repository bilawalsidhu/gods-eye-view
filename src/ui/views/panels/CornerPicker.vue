<script setup>
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  useTemplateRef,
  watch,
} from 'vue';
import { t } from '../../../i18n/index.js';
import { CORNER_PICKER_ICONS } from '../../cornerPicker.js';
import { vRootClass } from '../../rail/rootClass.js';
import { vClassToggle } from '../../rail/classToggle.js';
import UiButton from '../../kit/UiButton.vue';
import UiSearchField from '../../kit/UiSearchField.vue';

// A picker of the bottom-right corner row: its button, and the list it opens.
// The model (cornerPicker.js) holds the list, search, active option and
// keyboard rules; this renders it and wires the listbox pattern. The picker
// over it words it, draws the button and decides what a choice does.
const props = defineProps({
  /** The root's id; the popup, list and options take theirs from it. */
  id: { type: String, required: true },
  /** From createCornerPickerModel. */
  model: { type: Object, required: true },
  buttonLabel: { type: String, required: true },
  title: { type: String, required: true },
  heading: { type: String, required: true },
  onSelect: { type: Function, required: true },
  /** Focus the button once drawn: a picker may be drawn again after a choice. */
  focus: { type: Boolean, default: false },
  /** Each option's code is the language its name is in. */
  optionLang: { type: Boolean, default: false },
  searchLabel: { type: String, default: undefined },
  emptyText: { type: String, default: undefined },
});

const emit = defineEmits(['open-change']);

const ids = {
  popup: `${props.id}-popup`,
  heading: `${props.id}-heading`,
  listbox: `${props.id}-listbox`,
  option: (code) => `${props.id}-option-${code}`,
};

// The model is plain state; each change bumps this so the template rereads it.
const revision = shallowRef(0);
const view = computed(() => {
  void revision.value;
  return {
    open: props.model.open,
    visible: props.model.visible,
    active: props.model.activeOption?.code ?? null,
  };
});
// Each render keeps the active option in view, as the list opens too.
const render = () => {
  revision.value += 1;
  nextTick(() => {
    const code = props.model.open ? props.model.activeOption?.code : null;
    if (!code) return;
    root.value
      ?.querySelector(`#${CSS.escape(ids.option(code))}`)
      ?.scrollIntoView?.({ block: 'nearest' });
  });
};

const root = useTemplateRef('root');
const button = useTemplateRef('button');
const listbox = useTemplateRef('listbox');
const search = useTemplateRef('search');
// What the search field holds; the model filters by it.
const query = ref('');
const focusTarget = () => search.value || listbox.value;
const activeDescendant = computed(() =>
  view.value.active ? ids.option(view.value.active) : undefined,
);
// The search field is the list's combobox.
const searchAttrs = computed(() => ({
  role: 'combobox',
  'aria-autocomplete': 'list',
  'aria-expanded': 'true',
  'aria-controls': ids.listbox,
  'aria-activedescendant': activeDescendant.value,
}));
let swallowSpaceKeyup = false;

function close({ restoreFocus = false, model = props.model } = {}) {
  if (!model.open) return;
  model.closeList();
  emit('open-change', false);
  render();
  globalThis.removeEventListener('keydown', onWindowKeyDown, true);
  document.removeEventListener('pointerdown', onDocumentPointerDown, true);
  if (restoreFocus) button.value?.$el.focus({ preventScroll: true });
}

// New options (another language's words, a theme chosen elsewhere) come as a
// new model, closed: an open list closes with the one it was opened on.
watch(
  () => props.model,
  (_model, last) =>
    close({ model: last, restoreFocus: root.value?.contains(document.activeElement) }),
);

// The list is closed on screen before the choice goes out. Choosing the option
// in use goes out too: for a language it cancels another still loading.
async function choose(code) {
  close({ restoreFocus: true });
  await nextTick();
  props.onSelect(code);
}

async function open() {
  if (props.model.open) return;
  props.model.openList();
  emit('open-change', true);
  query.value = '';
  render();
  // Window capture runs before the document-level shortcut handlers
  // (cockpit, hotkeys, push-to-talk), so keys typed in the list stay here.
  globalThis.addEventListener('keydown', onWindowKeyDown, true);
  document.addEventListener('pointerdown', onDocumentPointerDown, true);
  // The popup shows when Vue renders it; focus it after.
  await nextTick();
  if (props.model.open) focusTarget()?.focus({ preventScroll: true });
}

function onWindowKeyDown(event) {
  if (!props.model.open || event.isComposing) return;
  const inside = root.value?.contains(event.target);
  if (!inside && event.key !== 'Escape') return;
  // The search's clear button and the picker's own take their press; neither
  // chooses an option.
  if (
    (event.key === 'Enter' || event.key === ' ') &&
    event.target.closest?.('.ui-search-field__clear, .corner-picker-button')
  ) {
    event.stopImmediatePropagation();
    return;
  }
  const result = props.model.keydown(event);
  if (!result.handled) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (result.close) close({ restoreFocus: true });
  else if (result.choose) {
    if (event.key === ' ') swallowSpaceKeyup = true;
    choose(result.choose);
  } else render();
}

function onDocumentPointerDown(event) {
  if (!root.value?.contains(event.target)) close();
}

function onButtonClick() {
  if (props.model.open) close({ restoreFocus: true });
  else open();
}

function onButtonKeyDown(event) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  event.preventDefault();
  event.stopPropagation();
  open();
}

// Space chose an option and moved focus here; its keyup must not click.
function onButtonKeyUp(event) {
  if (event.key !== ' ' || !swallowSpaceKeyup) return;
  swallowSpaceKeyup = false;
  event.preventDefault();
}

const optionFromEvent = (event) =>
  event.target?.closest?.('[role="option"]')?.dataset.option || null;

function onListClick(event) {
  const code = optionFromEvent(event);
  if (code) choose(code);
}

function onListPointerMove(event) {
  const code = optionFromEvent(event);
  if (!code || props.model.activeOption?.code === code) return;
  props.model.setActive(props.model.visible.findIndex((option) => option.code === code));
  render();
}

function onSearchInput(text) {
  query.value = text;
  props.model.setQuery(text);
  render();
}

function onFocusOut(event) {
  const next = event.relatedTarget;
  if (props.model.open && next && !root.value?.contains(next)) close();
}

onMounted(() => {
  if (props.focus) button.value?.$el.focus({ preventScroll: true });
});
onBeforeUnmount(() => close());

defineExpose({ open, close, isOpen: () => props.model.open });
</script>

<template>
  <div :id="id" ref="root" class="corner-picker" v-root-class="{ 'corner-picker-open': view.open }" v-class-toggle="{ 'is-open': view.open }" @focusout="onFocusOut">
    <UiButton ref="button" class="corner-picker-button" aria-haspopup="listbox" :aria-expanded="String(view.open)" :aria-controls="ids.popup" :aria-label="buttonLabel" :title="title" @click="onButtonClick" @keydown="onButtonKeyDown" @keyup="onButtonKeyUp">
      <slot name="button" />
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" class="corner-picker-caret"><path :d="CORNER_PICKER_ICONS.caret" fill="currentColor" /></svg>
    </UiButton>
    <div :id="ids.popup" class="corner-picker-popup" :hidden="!view.open">
      <div :id="ids.heading" class="corner-picker-heading">{{ heading }}</div>
      <UiSearchField v-if="model.searchable" ref="search" class="corner-picker-search-field" input-class="corner-picker-search" autocomplete="off" spellcheck="false" :label="searchLabel" :placeholder="searchLabel" :clear-label="t('Clear search')" :model-value="query" :input-attrs="searchAttrs" @update:model-value="onSearchInput" />
      <ul ref="listbox" :id="ids.listbox" class="corner-picker-list ui-scroll" role="listbox" :aria-labelledby="ids.heading" tabindex="-1" :aria-activedescendant="model.searchable ? undefined : activeDescendant" @mousedown.prevent @click="onListClick" @pointermove="onListPointerMove">
        <li v-for="option in view.visible" :key="option.code" :id="ids.option(option.code)" class="corner-picker-option" v-class-toggle="{ 'is-active': view.active === option.code }" role="option" :aria-selected="String(option.selected)" :lang="optionLang ? option.code : undefined" :data-option="option.code">
          <span class="corner-picker-text"><span class="corner-picker-name">{{ option.nativeName }}</span><slot name="option" :option="option" /></span>
          <svg v-if="option.selected" viewBox="0 0 24 24" aria-hidden="true" focusable="false" class="corner-picker-check"><path :d="CORNER_PICKER_ICONS.check" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </li>
      </ul>
      <p v-if="model.searchable" class="corner-picker-empty" role="status" :hidden="view.visible.length > 0">{{ emptyText }}</p>
    </div>
  </div>
</template>
