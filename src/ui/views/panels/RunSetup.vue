<script setup>
// Context ▸ Runs ▸ Setup: the workflow chosen in TOOLS, where it runs (the
// selected item, any drawn pin or shape with its size, the view), its
// options, and Run at the card's foot, in view however long the options are.
// A run takes the place's state as it is when Run is pressed.
import { computed, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { t, translateKnown } from '../../../i18n/index.js';
import { cleanControlValue, scopeFits } from '../../../workflows/registry.js';
import { useRunsStore } from '../../stores/runs.js';
import RowSlider from '../../layerPanel/RowSlider.vue';
import RowSwitch from '../../layerPanel/RowSwitch.vue';
import RailChips from '../../rail/RailChips.vue';
import UiButton from '../../kit/UiButton.vue';
import UiCheckbox from '../../kit/UiCheckbox.vue';
import UiCloseButton from '../../kit/UiCloseButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import UiSelect from '../../kit/UiSelect.js';

const store = useRunsStore();
const { workflows, runs, scopeOptions, setupWorkflowId, setupScopeKey } = storeToRefs(store);
const message = ref('');

const def = computed(() => workflows.value.find((item) => item.workflowId === setupWorkflowId.value) ?? null);
const values = computed(() => (def.value ? store.settingsOf(def.value) : {}));
const chosen = computed(() => scopeOptions.value.find((option) => option.key === setupScopeKey.value) ?? scopeOptions.value[0] ?? null);
const placeChoices = computed(() => scopeOptions.value.map((option) => ({ value: option.key, label: option.label })));
const running = computed(() => runs.value.some((run) => run.workflowId === setupWorkflowId.value && (run.status === 'queued' || run.status === 'running')));
// A control with `when` shows only while the control it names holds that value.
const shownControls = computed(() => (def.value?.controls ?? []).filter((control) => !control.when || values.value[control.when.param] === control.when.value));
const choicesOf = (control) => control.options.map((option) => ({ value: option.value, label: translateKnown(option.label ?? option.value) }));
const labelOf = (control) => translateKnown(control.label ?? control.param);
// Chips, segmented and slider controls wear the Data Layers rows' look.
const ROW_KINDS = ['chips', 'segmented', 'slider'];

// Chips pick any number of options, kept in the options' order; they wrap
// onto new lines rather than scroll sideways.
function chipsOf(control) {
  const picked = values.value[control.param] ?? [];
  const group = labelOf(control);
  return choicesOf(control).map((option) => ({ id: option.value, label: option.label, active: picked.includes(option.value), group }));
}
function toggleChip(control, value) {
  const picked = new Set(values.value[control.param] ?? []);
  if (picked.has(value)) picked.delete(value);
  else picked.add(value);
  values.value[control.param] = control.options.map((option) => option.value).filter((v) => picked.has(v));
}
function segmentedOf(control) {
  const label = labelOf(control);
  return { id: control.param, label, ariaLabel: label, options: choicesOf(control).map((option) => ({ id: option.value, label: option.label, active: values.value[control.param] === option.value })) };
}
// A slider steps through its options; the value shown is the chosen option's.
function sliderOf(control) {
  const choices = choicesOf(control);
  const last = choices.length - 1;
  let index = choices.findIndex((option) => option.value === values.value[control.param]);
  if (index < 0) index = Math.max(0, choices.findIndex((option) => option.value === control.default));
  const label = labelOf(control);
  return {
    id: control.param,
    label,
    ariaLabel: label,
    valueText: choices[index]?.label ?? '',
    min: 0,
    max: last,
    step: 1,
    value: index,
    ticks: choices.map((option, at) => ({ at: at / last, label: option.label })),
  };
}

// The select shows the place a run uses: when the chosen one goes, the first.
watch(
  scopeOptions,
  (options) => {
    if (!options.some((option) => option.key === setupScopeKey.value)) setupScopeKey.value = options[0]?.key ?? '';
  },
  { immediate: true },
);
watch(setupWorkflowId, () => {
  message.value = '';
});

function run() {
  const workflow = def.value;
  if (!workflow) return;
  message.value = '';
  const shown = chosen.value;
  // The place as it is now, and only the one the select shows.
  const now = shown ? store.setupScopes().find((option) => option.key === shown.key && option.label === shown.label) : null;
  const scope = now?.scope;
  if (!scopeFits(workflow, scope)) {
    message.value = t('{name} cannot run on {place}.', { name: translateKnown(workflow.title), place: shown?.label ?? t('this place') });
    return;
  }
  const params = values.value;
  const clean = Object.fromEntries(workflow.controls.filter((c) => params[c.param] !== undefined).map((c) => [c.param, cleanControlValue(c, params[c.param])]));
  const { error } = store.runFromSetup({ workflowId: workflow.workflowId, params: clean, scope, origin: 'ui' });
  if (error?.code === 'busy') message.value = t('{name} is already running.', { name: translateKnown(workflow.title) });
  else if (error) message.value = t('{name} could not start.', { name: translateKnown(workflow.title) });
}
</script>

<template>
  <section v-if="def" class="view-context__block run-setup" :data-workflow="def.workflowId" :aria-labelledby="`run-setup-head-${def.workflowId}`">
    <h4 :id="`run-setup-head-${def.workflowId}`" class="view-context__block-head run-setup__head">
      <UiIcon class="entity-mark entity-mark--glyph" :name="def.icon ?? 'play_circle'" :size="null" />
      <span class="view-context__block-name">{{ translateKnown(def.title) }}</span>
      <UiCloseButton class="run-setup__close" glyph="icon" data-owns-escape :label="t('Close setup')" :title="t('Close setup')" @click="store.closeSetup()" />
    </h4>
    <p v-if="def.summary" class="run-setup__summary">{{ translateKnown(def.summary) }}</p>
    <form :id="`workflow-setup-${def.workflowId}`" class="run-setup__form" @submit.prevent="run">
      <div class="run-setup__fields">
        <label v-if="scopeOptions.length" class="run-setup__field run-setup__field--place" data-param="scope">
          <span>{{ t('Runs on') }}</span>
          <UiSelect v-model="setupScopeKey" class="workflow-scope__select" :options="placeChoices" />
        </label>
        <p v-if="chosen?.detail" class="run-setup__place-detail">{{ chosen.detail }}</p>
        <p v-if="!scopeOptions.length" class="run-setup__hint">{{ t('Select something on the map, draw a shape, or move the view to run a workflow.') }}</p>
        <template v-for="control in shownControls" :key="control.param">
          <UiCheckbox v-if="control.kind === 'toggle'" v-model="values[control.param]" class="run-setup__field" :data-param="control.param" trailing>
            <span>{{ translateKnown(control.label ?? control.param) }}</span>
          </UiCheckbox>
          <div v-else-if="ROW_KINDS.includes(control.kind)" class="data-toggle-controls run-setup__options" :data-param="control.param" :data-control-kind="control.kind">
            <RailChips v-if="control.kind === 'chips'" :chips="chipsOf(control)" :on-select="(chip) => toggleChip(control, chip.id)" />
            <RowSwitch v-else-if="control.kind === 'segmented'" :segmented="segmentedOf(control)" :on-select="(value) => (values[control.param] = value)" />
            <RowSlider v-else :slider="sliderOf(control)" :on-input="(index) => (values[control.param] = control.options[index]?.value ?? control.default)" />
          </div>
          <label v-else class="run-setup__field" :data-param="control.param">
            <span>{{ translateKnown(control.label ?? control.param) }}</span>
            <input v-if="control.kind === 'number'" v-model.number="values[control.param]" type="number" :min="control.min" :max="control.max" :step="control.step ?? 'any'" />
            <UiSelect v-else-if="control.kind === 'select'" v-model="values[control.param]" :options="choicesOf(control)" />
            <input v-else-if="control.kind === 'date'" v-model="values[control.param]" type="date" />
            <input v-else v-model="values[control.param]" type="text" spellcheck="false" />
          </label>
        </template>
        <p v-if="message" class="workflow-message" role="alert">{{ message }}</p>
      </div>
      <div class="run-setup__foot">
        <UiButton type="submit" variant="primary" class="run-setup__run" data-workflow-action="run" :disabled="!scopeOptions.length || running">
          <UiIcon name="play_arrow" :size="null" /><span>{{ running ? t('Running') : t('Run') }}</span>
        </UiButton>
      </div>
    </form>
  </section>
</template>
