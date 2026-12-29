<script setup>
// A Directions run in Context ▸ Runs: its numbered turns (a turn shows its
// dot on the route) and FLY, presented from the Directions layer
// (directionsRunView) while the run holds the map. The run's head line says
// the distance, time and travel mode; Setup holds From, To and Travel.
// A run of the area within a time has its time and Travel here instead, each
// change a run in place of this one, and adds its area to Areas.
import { storeToRefs } from 'pinia';
import { computed, onMounted, onUpdated, ref } from 'vue';
import { t, translateKnown } from '../../../i18n/index.js';
import { directionsStepList } from '../../../layers/directions/index.js';
import UiButton from '../../kit/UiButton.vue';
import UiSegmented from '../../kit/UiSegmented.vue';
import { useDisplayStore } from '../../stores/display.js';
import { useRunsStore } from '../../stores/runs.js';
import { TRAVEL_MODES, WITHIN_DEFAULT, WITHIN_NOTE, WITHIN_TIMES } from '../../withinText.js';

const props = defineProps({
  run: { type: Object, required: true },
  place: { type: Object, default: null },
});

const display = useDisplayStore();
const { directions: view } = storeToRefs(display);
const set = (params) => display.act('setDirectionsParams', params);
// The layer's route is this run's only while the run holds the map.
const holds = computed(() => props.run.liveOn && Boolean(view.value?.summary));

// A kept run (restored after a reload, or one that has let go of the map) lists the turns
// it kept, read-only: no FLY, and nothing asks the router or the layer.
const kept = computed(() =>
  !props.run.liveOn && props.run.kept && props.run.keptView?.turns
    ? props.run.keptView
    : null,
);
const keptSteps = computed(() =>
  kept.value
    ? directionsStepList({
        route: {
          steps: kept.value.turns,
          stepsTruncated: kept.value.stepsTruncated === true,
        },
      })
    : null,
);

const store = useRunsStore();
const area = computed(() => {
  const params = props.run.resolvedInput?.params;
  return params?.find === 'area' ? params : null;
});
// One Directions run goes at a time.
const busy = computed(() =>
  store.runs.some((run) => run.workflowId === props.run.workflowId && (run.status === 'queued' || run.status === 'running')),
);
const choices = (options) => options.map(({ value, label }) => ({ value, label: translateKnown(label) }));
const rerun = (change) =>
  store.start({
    workflowId: props.run.workflowId,
    params: { ...area.value, ...change },
    scope: props.run.resolvedInput.scope,
    origin: 'ui',
    replaces: props.run.runId,
  });
// Another time or Travel is another run in this same panel, not yet added.
const addedRun = ref(null);
const added = computed(() => addedRun.value === props.run.runId);
async function addToAreas() {
  const { runId } = props.run;
  addedRun.value = runId;
  if (!(await display.act('addDirectionsArea', runId)) && addedRun.value === runId) addedRun.value = null;
}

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
  <section v-if="area" class="directions-card directions-run" data-directions-area data-context-section="directions" tabindex="-1" :aria-label="t('Area within')">
    <div class="directions-area__field">
      <span class="area-page__field-name" aria-hidden="true">{{ t('Within') }}</span>
      <UiSegmented data-directions-area-minutes :model-value="area.minutes ?? WITHIN_DEFAULT" :options="choices(WITHIN_TIMES)" :label="t('Within')" :disabled="busy" @update:model-value="rerun({ minutes: $event })" />
    </div>
    <div class="directions-area__field">
      <span class="area-page__field-name" aria-hidden="true">{{ t('Travel') }}</span>
      <UiSegmented data-directions-area-travel :model-value="area.mode ?? 'car'" :options="choices(TRAVEL_MODES)" :label="t('Travel')" :disabled="busy" @update:model-value="rerun({ mode: $event })" />
    </div>
    <p class="area-page__note" data-directions-area-note>{{ t(WITHIN_NOTE) }}</p>
    <div v-if="run.mapArtifacts?.length" class="directions-card__actions">
      <UiButton variant="action" size="compact" data-directions-area-add :disabled="added" @click="addToAreas">{{ added ? t('Added to Areas') : t('Add to Areas') }}</UiButton>
    </div>
  </section>
  <section v-else-if="holds" class="directions-card directions-run" data-directions-run data-context-section="directions" tabindex="-1" :aria-label="t('Directions')">
    <ol v-if="view.steps" ref="steps" class="directions-card__steps ui-scroll" :aria-label="view.steps.ariaLabel">
      <li v-for="step in view.steps.items" :key="step.id" :class="{ 'is-active': step.active, 'is-current': step.current }">
        <UiButton v-if="!step.disabled" class="directions-card__step" :pressed="step.active" :aria-current="step.current ? 'step' : undefined" @click="set(step.params)">{{ step.text }}</UiButton>
        <span v-else class="directions-card__step is-note">{{ step.text }}</span>
      </li>
    </ol>
    <div class="directions-card__actions">
      <UiButton variant="action" size="compact" data-directions-fly :title="view.fly.title" :disabled="view.fly.disabled" :pressed="view.fly.busy" pressed-class="active" @click="set(view.fly.params)">{{ view.fly.label }}</UiButton>
    </div>
  </section>
  <section v-else-if="keptSteps" class="directions-card directions-run directions-run--kept" data-directions-run data-context-section="directions" tabindex="-1" :aria-label="t('Directions')">
    <ol class="directions-card__steps ui-scroll" :aria-label="keptSteps.ariaLabel">
      <li v-for="step in keptSteps.items" :key="step.id">
        <span class="directions-card__step is-note">{{ step.text }}</span>
      </li>
    </ol>
  </section>
</template>
