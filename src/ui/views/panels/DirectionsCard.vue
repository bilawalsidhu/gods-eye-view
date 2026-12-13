<script setup>
// Directions' settings, at the top of Context ▸ Inspect while TOOLS ▸
// Directions is on: the travel mode and swap, A and B with their buttons,
// the hint or the route's summary, its numbered turns, FLY and CLEAR. The
// layer publishes what it shows (directionsCardView) and answers it through
// the display store.
import { storeToRefs } from 'pinia';
import { computed, nextTick, onMounted, onUpdated, ref, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import UiSegmented from '../../kit/UiSegmented.vue';
import { useDisplayStore } from '../../stores/display.js';

const display = useDisplayStore();
const { directions: view } = storeToRefs(display);
const set = (params) => display.act('setDirectionsParams', params);

const modeOptions = computed(() =>
  (view.value?.modes ?? []).map((mode) => ({
    value: mode.id,
    label: mode.label,
    icon: mode.icon,
    attrs: { 'data-directions-mode': mode.id, title: mode.title },
  })),
);
const mode = computed(() => view.value?.modes.find((entry) => entry.pressed)?.id);

// While A or B waits for a globe click, Escape cancels just that: the card
// owns the key, so Context keeps its pick and the panel stays open.
const armed = computed(() => view.value?.ends.find((end) => end.action.pressed));
function onEscape(event) {
  if (!armed.value || event.defaultPrevented || event.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  set(armed.value.action.params);
}

// Turning Directions on brings the card into view once; later changes
// leave the reader's scroll alone.
const card = ref(null);
const reveal = () => card.value?.scrollIntoView?.({ block: 'nearest' });
onMounted(() => view.value && reveal());
watch(
  () => Boolean(view.value),
  (shown) => shown && nextTick(reveal),
);

// The turns scroll in their own box and follow the flight, but only when
// the current turn changes, so a scroll the reader makes stays.
const steps = ref(null);
function followCurrent() {
  const list = steps.value;
  const index = view.value?.steps?.items.findIndex((step) => step.current) ?? -1;
  if (!list || index < 0) {
    if (list) delete list.dataset.currentStep;
    return;
  }
  if (list.dataset.currentStep === String(index)) return;
  list.dataset.currentStep = String(index);
  list.children[index]?.firstElementChild?.scrollIntoView?.({ block: 'nearest' });
}
onMounted(followCurrent);
onUpdated(followCurrent);
</script>

<template>
  <section v-if="view" ref="card" class="directions-card" data-directions-card data-context-section="directions" :data-owns-escape="armed ? '' : undefined" :aria-label="t('Directions')" @keydown.esc="onEscape">
    <h4 class="view-context__label">{{ t('Directions') }}</h4>
    <div class="directions-card__modes">
      <UiSegmented class="pp-mode-seg directions-card__mode-seg" item-class="pp-mode-btn" keyboard="none" :label="t('Travel mode')" :options="modeOptions" :model-value="mode" @update:model-value="set({ mode: $event })" />
      <UiButton class="directions-card__swap" variant="icon" data-directions-swap :label="view.swap.title" :disabled="view.swap.disabled" @click="set(view.swap.params)">
        <UiIcon name="swap_vert" :size="null" />
      </UiButton>
    </div>
    <ul class="directions-card__ends">
      <li v-for="end in view.ends" :key="end.id" class="directions-card__end" :class="{ 'is-placed': end.placed }" :data-directions-end="end.id">
        <span class="directions-card__letter" :data-letter="end.id" aria-hidden="true">{{ end.letter }}</span>
        <span class="directions-card__name"><bdi v-if="end.placed" dir="ltr">{{ end.name }}</bdi><template v-else>{{ end.name }}</template></span>
        <UiButton variant="action" size="compact" :pressed="end.action.pressed" pressed-class="active" :title="end.action.title" @click="set(end.action.params)">{{ end.action.label }}</UiButton>
      </li>
    </ul>
    <p v-if="view.hint" class="directions-card__hint">{{ view.hint }}</p>
    <p v-if="view.status" class="directions-card__status" :class="{ 'is-error': view.error }" aria-live="polite">{{ view.status }}</p>
    <template v-if="view.summary">
      <p class="directions-card__summary">{{ view.summary }}</p>
      <ol v-if="view.steps" ref="steps" class="directions-card__steps ui-scroll" :aria-label="view.steps.ariaLabel">
        <li v-for="step in view.steps.items" :key="step.id" :class="{ 'is-active': step.active, 'is-current': step.current }">
          <UiButton v-if="!step.disabled" class="directions-card__step" :pressed="step.active" :aria-current="step.current ? 'step' : undefined" @click="set(step.params)">{{ step.text }}</UiButton>
          <span v-else class="directions-card__step is-note">{{ step.text }}</span>
        </li>
      </ol>
      <div class="directions-card__actions">
        <UiButton variant="action" size="compact" data-directions-fly :title="view.fly.title" :disabled="view.fly.disabled" :pressed="view.fly.busy" pressed-class="active" @click="set(view.fly.params)">{{ view.fly.label }}</UiButton>
        <UiButton variant="action" size="compact" data-directions-clear :title="view.clear.title" :disabled="view.clear.disabled" @click="set(view.clear.params)">{{ view.clear.label }}</UiButton>
      </div>
    </template>
  </section>
</template>
