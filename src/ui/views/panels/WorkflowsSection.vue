<script setup>
// TOOLS ▸ Workflows: the registered analysis workflows by group, each with
// Run and Setup (its controls; Run uses what Setup shows), on the place
// chosen under "Runs on": the selected item, the newest drawn shape or the
// view. A run opens in Context ▸ Runs.
import { computed, reactive, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { msg, t, translateKnown } from '../../../i18n/index.js';
import { defaultParams, scopeFits, WORKFLOW_GROUPS } from '../../../workflows/registry.js';
import { useRunsStore } from '../../stores/runs.js';
import UiButton from '../../kit/UiButton.vue';
import UiCheckbox from '../../kit/UiCheckbox.vue';
import UiIcon from '../../kit/UiIcon.vue';
import UiSelect from '../../kit/UiSelect.js';

const OPEN_KEY = 'gevWorkflowsOpen';
const GROUP_NAMES = { verify: msg('Verify'), detect: msg('Detect'), monitor: msg('Monitor') };

const store = useRunsStore();
const { workflows, runs, scopeOptions } = storeToRefs(store);
const readOpen = () => {
  try {
    return globalThis.localStorage?.getItem(OPEN_KEY) === '1';
  } catch {
    return false;
  }
};
const open = ref(readOpen());
const scopeKey = ref('');
const setupId = ref(null);
// Each workflow's settings as Setup last showed them, for the page's life.
const settings = reactive({});
const settingsOf = (def) => (settings[def.workflowId] ??= defaultParams(def));
const message = ref('');

const groups = computed(() =>
  WORKFLOW_GROUPS.map((group) => ({
    group,
    items: workflows.value.filter((def) => def.group === group),
  })).filter(({ items }) => items.length),
);
const chosen = computed(() => scopeOptions.value.find((option) => option.key === scopeKey.value) ?? scopeOptions.value[0] ?? null);
const placeChoices = computed(() => scopeOptions.value.map((option) => ({ value: option.key, label: option.label })));
// The select shows the place a run uses: when the chosen one goes, the first.
watch(
  scopeOptions,
  (options) => {
    if (!options.some((option) => option.key === scopeKey.value)) scopeKey.value = options[0]?.key ?? '';
  },
  { immediate: true },
);

function toggle() {
  open.value = !open.value;
  try {
    globalThis.localStorage?.setItem(OPEN_KEY, open.value ? '1' : '0');
  } catch {
    // Private mode: the fold is for this page only.
  }
}

const running = (def) => runs.value.some((run) => run.workflowId === def.workflowId && (run.status === 'queued' || run.status === 'running'));
const choicesOf = (control) => control.options.map((option) => ({ value: option.value, label: translateKnown(option.label ?? option.value) }));

function toggleSetup(def) {
  if (setupId.value === def.workflowId) {
    setupId.value = null;
    return;
  }
  settingsOf(def);
  setupId.value = def.workflowId;
}
function clamp(control, value) {
  if (control.kind !== 'number') return value;
  // An emptied field asks for nothing: the control's default.
  if (value === '' || value == null) return control.default;
  let number = Number(value);
  if (!Number.isFinite(number)) return control.default;
  if (control.min !== undefined) number = Math.max(control.min, number);
  if (control.max !== undefined) number = Math.min(control.max, number);
  return number;
}
function run(def, params = settingsOf(def)) {
  message.value = '';
  const shown = chosen.value;
  // The place as it is now, and only the one the select shows.
  const now = shown ? store.scopes().find((option) => option.key === shown.key && option.label === shown.label) : null;
  const scope = now?.scope;
  if (!scopeFits(def, scope)) {
    message.value = t('{name} cannot run on {place}.', { name: translateKnown(def.title), place: shown?.label ?? t('this place') });
    return;
  }
  const clean = Object.fromEntries(def.controls.filter((c) => params[c.param] !== undefined).map((c) => [c.param, clamp(c, params[c.param])]));
  const { error } = store.start({ workflowId: def.workflowId, params: clean, scope, origin: 'ui' });
  if (error?.code === 'busy') message.value = t('{name} is already running.', { name: translateKnown(def.title) });
  else if (error) message.value = t('{name} could not start.', { name: translateKnown(def.title) });
}
</script>

<template>
  <!-- The class change, unlike v-show's style, has the left panel fit its new height. -->
  <div class="pp-toggle-group workflow-section" :class="{ 'workflow-section--open': open }" id="workflow-group">
    <UiButton class="pp-toggle-btn" id="workflow-toggle" :aria-expanded="String(open)" aria-controls="workflow-body" :title="t('Run an analysis on the selected item, a drawn shape or the view')" @click="toggle">
      <UiIcon class="pp-icon" name="play_circle" :size="null" />
      <span class="pp-label">{{ t('Workflows') }}</span>
    </UiButton>
    <div v-show="open" id="workflow-body" class="workflow-body">
      <label v-if="scopeOptions.length" class="workflow-scope">
        <span>{{ t('Runs on') }}</span>
        <UiSelect v-model="scopeKey" class="workflow-scope__select" :options="placeChoices" />
      </label>
      <p v-else class="workflow-hint">{{ t('Select something on the map, draw a shape, or move the view to run a workflow.') }}</p>
      <section v-for="{ group, items } in groups" :key="group" class="workflow-group" :data-group="group">
        <h5 class="workflow-group__name">{{ translateKnown(GROUP_NAMES[group]) }}</h5>
        <div v-for="def in items" :key="def.workflowId" class="workflow-row" :data-workflow="def.workflowId">
          <span class="workflow-row__name">{{ translateKnown(def.title) }}</span>
          <UiButton class="pp-mode-btn" data-workflow-action="run" :disabled="!scopeOptions.length || running(def)" :title="t('Run {name} on {place}', { name: translateKnown(def.title), place: chosen?.label ?? '' })" @click="run(def)">{{ running(def) ? t('Running') : t('Run') }}</UiButton>
          <UiButton v-if="def.controls.length" class="pp-mode-btn" data-workflow-action="setup" :aria-expanded="String(setupId === def.workflowId)" :aria-controls="`workflow-setup-${def.workflowId}`" @click="toggleSetup(def)">{{ t('Setup') }}</UiButton>
          <form v-if="setupId === def.workflowId" :id="`workflow-setup-${def.workflowId}`" class="workflow-setup" @submit.prevent="run(def)">
            <template v-for="control in def.controls" :key="control.param">
              <UiCheckbox v-if="control.kind === 'toggle'" v-model="settings[def.workflowId][control.param]" class="workflow-setup__field" :data-param="control.param" trailing>
                <span>{{ translateKnown(control.label ?? control.param) }}</span>
              </UiCheckbox>
              <label v-else class="workflow-setup__field" :data-param="control.param">
                <span>{{ translateKnown(control.label ?? control.param) }}</span>
                <input v-if="control.kind === 'number'" v-model.number="settings[def.workflowId][control.param]" type="number" :min="control.min" :max="control.max" :step="control.step ?? 'any'" />
                <UiSelect v-else-if="control.kind === 'select'" v-model="settings[def.workflowId][control.param]" :options="choicesOf(control)" />
                <input v-else-if="control.kind === 'date'" v-model="settings[def.workflowId][control.param]" type="date" />
                <input v-else v-model="settings[def.workflowId][control.param]" type="text" spellcheck="false" />
              </label>
            </template>
            <UiButton type="submit" class="pp-mode-btn" data-workflow-action="run-setup" :disabled="!scopeOptions.length || running(def)">{{ t('Run') }}</UiButton>
          </form>
        </div>
      </section>
      <p v-if="message" class="workflow-message" role="alert">{{ message }}</p>
    </div>
  </div>
</template>
