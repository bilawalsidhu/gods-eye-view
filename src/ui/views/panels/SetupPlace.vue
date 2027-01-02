<script setup>
// A Setup place field (Directions' From and To): a place typed, with up to
// four suggestions from the place search as you type, or picked on the
// globe with the button beside it. Typing drops the point a pick or a
// suggestion gave; Run looks a typed name up (RunSetup.vue). The pick itself
// is RunSetup's: this field says when it starts or ends, and shows
// "Click the globe…" with Cancel while it waits.
import { computed, inject, onBeforeUnmount, ref } from 'vue';
import { t } from '../../../i18n/index.js';
import { PLACE_SUGGESTER, defaultPlaceSuggester, placeOfSuggestion } from '../../setupPlace.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';

const props = defineProps({
  id: { type: String, required: true },
  param: { type: String, required: true },
  label: { type: String, required: true },
  modelValue: { type: Object, default: null },
  picking: { type: Boolean, default: false },
});
const emit = defineEmits(['update:modelValue', 'chosen', 'pick', 'cancel-pick', 'typing']);

const suggester = inject(PLACE_SUGGESTER, null) ?? defaultPlaceSuggester();
const SUGGEST_AFTER_MS = 250;
const SUGGESTIONS_MAX = 4;
const suggestions = ref([]);
const open = ref(false);
const active = ref(-1);
let timer = null;
let asking = null;

const listId = computed(() => `${props.id}-list`);
const optionId = (index) => `${props.id}-option-${index}`;

function stopAsking() {
  clearTimeout(timer);
  timer = null;
  asking?.abort();
  asking = null;
}
onBeforeUnmount(stopAsking);

function onInput(event) {
  const text = event.target.value;
  emit('typing');
  emit('update:modelValue', text.trim() ? { label: text } : null);
  stopAsking();
  active.value = -1;
  if (!suggester?.enabled || !text.trim()) {
    suggestions.value = [];
    open.value = false;
    return;
  }
  timer = setTimeout(async () => {
    const controller = new AbortController();
    asking = controller;
    try {
      const found = await suggester.suggest(text, { signal: controller.signal });
      if (controller.signal.aborted) return;
      suggestions.value = found
        .filter((each) => Number.isFinite(each?.latitude) && Number.isFinite(each?.longitude))
        .slice(0, SUGGESTIONS_MAX);
      open.value = suggestions.value.length > 0;
    } catch {
      if (!controller.signal.aborted) suggestions.value = [];
    }
  }, SUGGEST_AFTER_MS);
}

function choose(found) {
  stopAsking();
  open.value = false;
  suggestions.value = [];
  active.value = -1;
  emit('update:modelValue', placeOfSuggestion(found));
  emit('chosen');
}

function onKeydown(event) {
  if (!open.value || !suggestions.value.length) return;
  const last = suggestions.value.length - 1;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    active.value = active.value < 0 ? (step > 0 ? 0 : last) : (active.value + step + last + 1) % (last + 1);
  } else if (event.key === 'Enter') {
    // Enter takes the suggestion in hand, else the first; the form waits.
    event.preventDefault();
    choose(suggestions.value[Math.max(0, active.value)]);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    open.value = false;
  }
}

const pickLabel = computed(() => t('Pick {name} on the globe', { name: props.label }));
// A touch screen has no clicks: there the waiting pick says what the pick button says.
const touchOnly = globalThis.matchMedia?.('(hover: none) and (pointer: coarse)')?.matches === true;
const pickingHint = computed(() =>
  touchOnly ? pickLabel.value : t('Click the globe to place {name}.', { name: props.label }),
);
</script>

<template>
  <div class="run-setup__field run-setup__place" :data-param="param" data-control-kind="place">
    <span :id="`${id}-label`">{{ label }}</span>
    <div class="run-setup__place-row">
      <input
        :id="id"
        class="gev-field"
        type="text"
        role="combobox"
        autocomplete="off"
        spellcheck="false"
        :value="modelValue?.label ?? ''"
        :aria-labelledby="`${id}-label`"
        aria-autocomplete="list"
        :aria-expanded="open ? 'true' : 'false'"
        :aria-controls="listId"
        :aria-activedescendant="open && active >= 0 ? optionId(active) : undefined"
        @input="onInput"
        @keydown="onKeydown"
        @blur="open = false"
      />
      <UiButton variant="icon" class="run-setup__place-pick" data-place-pick :label="pickLabel" :pressed="picking" pressed-class="active" @click="emit(picking ? 'cancel-pick' : 'pick')">
        <UiIcon name="my_location" :size="null" />
      </UiButton>
      <ul v-show="open" :id="listId" class="run-setup__place-list" role="listbox" :aria-labelledby="`${id}-label`">
        <li
          v-for="(found, index) in suggestions"
          :id="optionId(index)"
          :key="`${found.name}:${found.latitude}:${found.longitude}`"
          role="option"
          data-place-suggestion
          :aria-selected="index === active ? 'true' : 'false'"
          @mousedown.prevent
          @click="choose(found)"
        >
          <span class="run-setup__place-name">{{ found.name }}</span>
          <span v-if="found.detail" class="run-setup__place-where">{{ found.detail }}</span>
        </li>
      </ul>
    </div>
  </div>
  <p v-if="picking" class="run-setup__drawing" role="status" data-place-picking>
    {{ pickingHint }}
    <UiButton class="run-setup__cancel-drawing" data-setup-action="cancel-pick" @click="emit('cancel-pick')">{{ t('Cancel') }}</UiButton>
  </p>
</template>
