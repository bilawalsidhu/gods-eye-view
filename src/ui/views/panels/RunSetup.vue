<script setup>
// Context ▸ Runs ▸ Setup: the workflow chosen in TOOLS, where it runs (the
// selected item, any drawn pin or shape with its size, the view, or "+ New
// area…", which starts drawing a Box at once, the other shapes that fit a
// click away, and comes back with the shape picked), its options, and Run at
// the card's foot, in view however long
// the options are. A run takes the place's state as it is when Run is
// pressed. An Edit's Setup says what it edits; Update this run changes that
// run, and Back to the results and Cancel leave it as it was. A drawn,
// imported or found area, line or point takes a Buffer in km, a slider like
// Max cloud's: the run grows (or shrinks) the shape by that much. The Buffer
// belongs to the place picked, not to the workflow's settings, so a new place
// starts with its own.
import { computed, markRaw, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useContextConfirmation } from '../../openDialogs.js';
import { formatNumber, msg, t, translateKnown } from '../../../i18n/index.js';
import { drawHint } from '../../../annotations/drawMode.js';
import { BUFFER_LIMITS, bufferable, bufferProblem, bufferStart, bufferStops } from '../../../workflows/bufferRules.js';
import { cleanControlValue, scopeFits } from '../../../workflows/registry.js';
import { runName } from '../../../workflows/runText.js';
import { useAreasStore } from '../../stores/areas.js';
import { useDisplayStore } from '../../stores/display.js';
import { useRunsStore } from '../../stores/runs.js';
import RowSlider from '../../layerPanel/RowSlider.vue';
import RowSwitch from '../../layerPanel/RowSwitch.vue';
import RailChips from '../../rail/RailChips.vue';
import UiCloseButton from '../../kit/UiCloseButton.vue';
import UiButton from '../../kit/UiButton.vue';
import UiToggle from '../../kit/UiToggle.vue';
import UiIcon from '../../kit/UiIcon.vue';
import UiSearchField from '../../kit/UiSearchField.vue';
import UiSelect from '../../kit/UiSelect.js';
import SetupPicks from './SetupPicks.vue';
import ColorBubble from './ColorBubble.vue';

const store = useRunsStore();
const display = useDisplayStore();
const areas = useAreasStore();
const { workflows, runs, scopeOptions, setupWorkflowId, setupScopeKey, editingRunId, drawing, justDrawnMarkId } = storeToRefs(store);
const message = ref('');
/** The select's entry that opens New area's shapes; never a place. */
const NEW_AREA = '__new_area';
/** With more than one area, the entry that picks one in Context ▸ Areas. */
const SELECT_AREA = '__select_area';
const areaCount = computed(
  () =>
    (display.draw?.marks?.length ?? 0) +
    (display.geoImport?.files ?? []).reduce((n, file) => n + (file.features?.length ?? 0), 0),
);
const newAreaOpen = ref(false);

const def = computed(() => workflows.value.find((item) => item.workflowId === setupWorkflowId.value) ?? null);
const values = computed(() => (def.value ? store.settingsOf(def.value) : {}));
const chosen = computed(() => scopeOptions.value.find((option) => option.key === setupScopeKey.value) ?? scopeOptions.value[0] ?? null);
const shapes = computed(() => store.newAreaShapes(def.value));
// Over this many places, a filter above Runs on narrows them by name; the
// place picked stays listed so the choice never goes blank.
const PLACE_FILTER_AFTER = 10;
const placeFilter = ref('');
const filteringPlaces = computed(() => scopeOptions.value.length > PLACE_FILTER_AFTER);
watch(setupWorkflowId, () => (placeFilter.value = ''));
const listedPlaces = computed(() => {
  const needle = filteringPlaces.value ? placeFilter.value.trim().toLowerCase() : '';
  if (!needle) return scopeOptions.value;
  return scopeOptions.value.filter((option) => option.key === setupScopeKey.value || String(option.label ?? '').toLowerCase().includes(needle));
});
const placeChoices = computed(() => [
  ...listedPlaces.value.map((option) => ({
    value: option.key,
    label: option.markId && option.markId === justDrawnMarkId.value ? t('{place} · just drawn', { place: option.label }) : option.label,
  })),
  ...(areaCount.value > 1 ? [{ value: SELECT_AREA, label: t('Select area…') }] : []),
  ...(shapes.value.length ? [{ value: NEW_AREA, label: t('+ New area…') }] : []),
]);
function pickPlace(value) {
  if (value === SELECT_AREA) {
    // A New area still drawing would replace the area picked.
    store.cancelDrawing();
    newAreaOpen.value = false;
    areas.startPick({ workflowId: setupWorkflowId.value, editRunId: editingRunId.value, label: translateKnown(def.value?.title ?? '') });
    store.leave();
    return;
  }
  if (value === NEW_AREA) {
    newAreaOpen.value = true;
    // The first shape that fits starts at once: a Box where areas fit.
    if (shapes.value.length && !drawing.value) void drawArea(shapes.value[0].shape);
    return;
  }
  // A place picked while New area draws ends that drawing.
  store.cancelDrawing();
  newAreaOpen.value = false;
  setupScopeKey.value = value;
}
// A shape pressed while one is drawn switches to it; otherwise it starts.
async function drawArea(shape) {
  if (drawing.value) {
    store.switchDrawingShape(shape);
    return;
  }
  newAreaOpen.value = true;
  await store.drawNewArea(shape);
  newAreaOpen.value = false;
}
// What New area's banner says: how to start the shape, then Draw's own
// hint once the first point is down.
const DRAWING_START = {
  rect: msg('Drawing a box: drag on the map.'),
  area: msg('Drawing an area: click its corners on the map.'),
  free: msg('Drawing freehand: press and drag round the area.'),
  line: msg('Drawing a line: click its points on the map.'),
  pin: msg('Drawing a point: click where it goes.'),
};
const drawingText = computed(() => {
  const shape = drawing.value?.shape;
  const hint = display.draw?.hint;
  const started = Boolean(hint) && display.draw?.shape === shape && hint !== drawHint({ shape, vertices: [] });
  return started ? hint : t(DRAWING_START[shape] ?? DRAWING_START.rect);
});
// The run an Edit's Setup changes, while it is listed.
const editing = computed(() => (editingRunId.value ? runs.value.find((run) => run.runId === editingRunId.value) ?? null : null));
const heading = computed(() => (editing.value ? t('Edit · {name}', { name: runName(editing.value) }) : t('Setup · {name}', { name: translateKnown(def.value?.title ?? '') })));
const running = computed(() => runs.value.some((run) => run.workflowId === setupWorkflowId.value && (run.status === 'queued' || run.status === 'running')));
// A control with `when` shows only while the control it names holds that value.
// A control for unbuffered runs only (a point's radius) hides while a Buffer
// is set: the buffered outline is the area then.
const shownControls = computed(() =>
  (def.value?.controls ?? []).filter((control) => (!control.when || values.value[control.when.param] === control.when.value) && !(control.unbuffered && bufferKind.value && bufferKm.value !== 0)),
);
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

// The shape a Buffer would grow here ('polygon', 'line' or 'point'), or null.
const bufferKind = computed(() => bufferable(def.value, chosen.value?.geometry ? { kind: 'aoi', geometry: chosen.value.geometry } : null));
const bufferKm = ref(0);
// A new place, or Setup on another workflow, starts with the place's own
// buffer: the one a run being edited (None when it had none) or a typed
// command took, else none for an area and +1 km for a line or a point. The
// open Setup's own Buffer comes back with its panel (another Context tab and
// back).
const bufferPlace = computed(() => [setupWorkflowId.value, chosen.value?.key, chosen.value?.label, chosen.value?.bufferKm ?? '', bufferKind.value].join('\0'));
watch(
  bufferPlace,
  (place) => {
    const kept = store.setupBuffer;
    bufferKm.value = kept?.place === place ? kept.km : (chosen.value?.bufferKm ?? (bufferKind.value ? bufferStart(bufferKind.value) : 0));
  },
  { immediate: true },
);
watch(bufferKm, (km) => store.keepSetupBuffer(bufferPlace.value, km));
// The slider's stops: the shape's, plus the place's own buffer when it is
// not among them (a typed half kilometre, or None for a line or pin run
// being edited).
const bufferChoices = computed(() => {
  if (!bufferKind.value) return [];
  const stops = bufferStops(bufferKind.value);
  const given = chosen.value?.bufferKm;
  return Number.isFinite(given) && !stops.includes(given) ? [...stops, given].sort((a, b) => a - b) : stops;
});
const signedKm = (km) => `${km < 0 ? '−' : '+'}${formatNumber(Math.abs(km))}`;
const bufferText = (km) => (km === 0 ? t('None') : `${signedKm(km)} ${t('km')}`);
// Ticks name the ends, None and +5, as Max cloud's name a few of its stops.
const bufferSlider = computed(() => {
  const stops = bufferChoices.value;
  const last = stops.length - 1;
  const index = Math.max(0, stops.indexOf(bufferKm.value));
  const named = [...new Set([0, stops.indexOf(0), stops.indexOf(5), last])].filter((at) => at >= 0).sort((a, b) => a - b);
  const tickText = (km, at) => (at === last ? bufferText(km) : km === 0 ? t('None') : signedKm(km));
  const label = t('Buffer');
  return {
    id: 'buffer_km',
    label,
    ariaLabel: label,
    valueText: bufferText(stops[index] ?? 0),
    min: 0,
    max: last,
    step: 1,
    value: index,
    ticks: named.map((at) => ({ at: last ? at / last : 0, label: tickText(stops[at], at) })),
  };
});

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
  newAreaOpen.value = false;
});

// The run takes Setup's place: focus that was on Setup goes on into the run,
// to its section (Recent imagery's), else its first shown button. It waits up
// to a second for the run to show, and stops if the user moves focus.
const RUN_FOCUS_WAIT_MS = 1_000;
async function focusRun(runId, from) {
  const doc = globalThis.document;
  const until = Date.now() + RUN_FOCUS_WAIT_MS;
  await nextTick();
  for (;;) {
    const active = doc.activeElement;
    if (active && active !== doc.body && active.isConnected && active !== from) return;
    const detail = [...doc.querySelectorAll('.run-detail')].find((el) => el.dataset.run === runId);
    const section = detail?.querySelector('[data-context-section][tabindex]');
    const target = section ?? [...(detail?.querySelectorAll('button') ?? [])].find((el) => el.getClientRects().length && !el.disabled);
    target?.focus({ preventScroll: true });
    if ((target && doc.activeElement === target) || Date.now() > until) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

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
  const kind = bufferable(workflow, scope);
  const km = bufferKm.value;
  if (kind && km !== 0) {
    if (bufferProblem(km, kind)) {
      const [min, max] = BUFFER_LIMITS[kind];
      message.value = t('Buffer: {min} to {max} km, in steps of {step} km', { min: formatNumber(min), max: formatNumber(max), step: formatNumber(BUFFER_LIMITS.step) });
      return;
    }
    clean.buffer_km = km;
  }
  const doc = globalThis.document;
  const from = doc?.activeElement;
  const held = Boolean(doc?.getElementById(`workflow-setup-${workflow.workflowId}`)?.contains(from));
  const go = () => startRun(workflow, clean, scope, held ? from : null);
  // A slow run asks first: a card over Setup, Cancel or Run anyway.
  const warning = workflow.warning?.(clean) ?? null;
  if (!warning) return go();
  const { exact, ...words } = warning;
  const counting = typeof exact === 'function' ? markRaw(new AbortController()) : null;
  const card = { ...words, go, counting };
  confirming.value = card;
  // A count read while the card is open replaces its words; one that comes
  // after it closed shows nowhere.
  if (counting)
    void Promise.resolve()
      .then(() => exact(counting.signal))
      .then((better) => {
        if (better && !counting.signal.aborted && confirming.value?.counting === counting)
          confirming.value = { ...confirming.value, ...better };
      })
      .catch(() => {});
}
function startRun(workflow, params, scope, from) {
  const { run: started, error } = store.runFromSetup({ workflowId: workflow.workflowId, params, scope, origin: 'ui' });
  if (started && from) void focusRun(started.runId, from);
  if (error?.code === 'busy') message.value = t('{name} is already running.', { name: translateKnown(workflow.title) });
  else if (error) message.value = t('{name} could not start.', { name: translateKnown(workflow.title) });
}
// The card a slow run shows before it starts: { title, detail, go, counting }.
const confirming = ref(null);
const { confirmTrigger, cancelButton, cancelConfirm } = useContextConfirmation(() => {
  confirming.value = null;
});
// Closing the card stops its count.
watch(confirming, (now, before) => {
  if (before?.counting && now?.counting !== before.counting) before.counting.abort();
});
// So does closing Setup, which takes this panel away before watchers run.
onBeforeUnmount(() => confirming.value?.counting?.abort());
const confirmDialog = ref(null);
watch(confirmDialog, (dialog, _, onCleanup) => {
  if (!dialog) return;
  const doc = dialog.ownerDocument;
  function keepFocus(event) {
    if (!confirming.value || dialog.contains(event.target)) return;
    // A second dialog (e.g. the native Library) can open above Setup.
    if (event.target.closest?.('dialog[open], [role="dialog"], [role="alertdialog"]')) return;
    cancelButton.value?.$el.focus();
  }
  doc.addEventListener('focusin', keepFocus);
  onCleanup(() => doc.removeEventListener('focusin', keepFocus));
}, { flush: 'post' });
function confirmRun() {
  const pending = confirming.value;
  confirming.value = null;
  pending?.go();
}
function onConfirmKey(event) {
  if (event.isComposing) return;
  if (event.key === 'Tab') {
    const buttons = [...confirmDialog.value.querySelectorAll('[data-confirm-action]:not([disabled])')];
    const index = buttons.indexOf(event.target);
    event.preventDefault();
    event.stopPropagation();
    buttons[(index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus();
    return;
  }
  if (event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  cancelConfirm();
}
// Asked for one workflow on one place: another of either drops it.
watch([setupWorkflowId, setupScopeKey], () => (confirming.value = null));
</script>

<template>
  <section v-if="def" class="view-context__block run-setup" :data-workflow="def.workflowId" :data-editing="editing ? '' : undefined" :aria-labelledby="`run-setup-head-${def.workflowId}`">
    <UiButton v-if="editing" class="run-detail__back run-setup__back" data-setup-action="back" @click="store.backToResults()"><UiIcon name="chevron_left" :size="16" /> {{ t('Back to the results') }}</UiButton>
    <h4 :id="`run-setup-head-${def.workflowId}`" class="view-context__block-head run-setup__head">
      <UiIcon class="entity-mark entity-mark--glyph" :name="def.icon ?? 'play_circle'" :size="null" />
      <span class="view-context__block-name">{{ heading }}</span>
      <UiCloseButton v-if="!editing" class="run-setup__close" data-setup-action="close" data-owns-escape :label="t('Close setup')" :title="t('Close setup')" @click="store.closeSetup()" />
    </h4>
    <p v-if="def.summary && !editing" class="run-setup__summary">{{ translateKnown(def.summary) }}</p>
    <form :id="`workflow-setup-${def.workflowId}`" class="run-setup__form" @submit.prevent="run">
      <div class="run-setup__fields" :inert="confirming ? true : undefined">
        <UiSearchField v-if="filteringPlaces" v-model="placeFilter" class="run-setup__place-filter" data-setup-place-filter @keydown.enter.prevent :label="t('Filter places')" :placeholder="t('Filter places')" autocomplete="off" spellcheck="false" :clear-label="t('Clear search')" />
        <label v-if="scopeOptions.length" class="run-setup__field run-setup__field--place" data-param="scope">
          <span>{{ t('Runs on') }}</span>
          <UiSelect :model-value="drawing ? NEW_AREA : setupScopeKey" class="workflow-scope__select" :options="placeChoices" @update:model-value="pickPlace" />
        </label>
        <!-- With nowhere listed to run, New area's shapes show at once. -->
        <div v-if="shapes.length && (newAreaOpen || drawing || !scopeOptions.length)" class="run-setup__new-area" data-new-area>
          <span class="run-setup__new-area-label">{{ t('New area as') }}</span>
          <div class="run-setup__new-area-shapes">
            <UiButton v-for="entry in shapes" :key="entry.shape" variant="action" :label="translateKnown(entry.label)" :data-new-area-shape="entry.shape" :pressed="drawing?.shape === entry.shape" @click="drawArea(entry.shape)"><UiIcon :name="entry.icon" :size="null" /></UiButton>
            <ColorBubble :id="`run-setup-colors-${def.workflowId}`" class="run-setup__color" data-new-area-color align="end" bubble-class="run-setup__colors" :label="t('Colour of the new area')" :model-value="store.newAreaColor" @update:model-value="store.setNewAreaColor" />
          </div>
        </div>
        <!-- New area: Draw takes one shape; Setup comes back when it is done. -->
        <p v-if="drawing" class="run-setup__drawing" role="status" data-setup-drawing>
          {{ drawingText }} <UiButton class="run-setup__cancel-drawing" data-setup-action="cancel-drawing" @click="store.cancelDrawing()">{{ t('Cancel') }}</UiButton>
        </p>
        <template v-else>
        <p v-if="chosen?.detail" class="run-setup__place-detail">{{ chosen.detail }}</p>
        <div v-if="bufferKind" class="data-toggle-controls run-setup__options" data-param="buffer_km" data-control-kind="slider">
          <RowSlider :slider="bufferSlider" :on-input="(index) => (bufferKm = bufferChoices[index] ?? bufferKm)" />
        </div>
        <p v-if="!scopeOptions.length" class="run-setup__hint">{{ t('Select something on the map, draw a shape, or move the view to run a workflow.') }}</p>
        <template v-for="control in shownControls" :key="control.param">
          <label v-if="control.kind === 'toggle'" class="run-setup__field" :data-param="control.param">
            <span>{{ translateKnown(control.label ?? control.param) }}</span>
            <UiToggle :label="translateKnown(control.label ?? control.param)" :pressed="Boolean(values[control.param])" @change="values[control.param] = $event" />
          </label>
          <div v-else-if="ROW_KINDS.includes(control.kind)" class="data-toggle-controls run-setup__options" :data-param="control.param" :data-control-kind="control.kind">
            <RailChips v-if="control.kind === 'chips'" :chips="chipsOf(control)" :on-select="(chip) => toggleChip(control, chip.id)" />
            <RowSwitch v-else-if="control.kind === 'segmented'" :segmented="segmentedOf(control)" :on-select="(value) => (values[control.param] = value)" />
            <RowSlider v-else :slider="sliderOf(control)" :on-input="(index) => (values[control.param] = control.options[index]?.value ?? control.default)" />
          </div>
          <div v-else-if="control.kind === 'picks'" class="run-setup__field" :data-param="control.param">
            <span aria-hidden="true">{{ labelOf(control) }}</span>
            <SetupPicks :id="`run-setup-picks-${def.workflowId}-${control.param}`" v-model="values[control.param]" :options="choicesOf(control)" :label="labelOf(control)" />
          </div>
          <label v-else class="run-setup__field" :data-param="control.param">
            <span>{{ translateKnown(control.label ?? control.param) }}</span>
            <input v-if="control.kind === 'number'" v-model.number="values[control.param]" class="gev-field" type="number" :min="control.min" :max="control.max" :step="control.step ?? 'any'" />
            <UiSelect v-else-if="control.kind === 'select'" v-model="values[control.param]" :options="choicesOf(control)" />
            <input v-else-if="control.kind === 'date'" v-model="values[control.param]" class="gev-field" type="date" />
            <input v-else v-model="values[control.param]" class="gev-field" type="text" spellcheck="false" :placeholder="control.placeholder" />
          </label>
        </template>
        <p v-if="message" class="workflow-message" role="alert">{{ message }}</p>
        </template>
      </div>
      <div v-if="!drawing" class="run-setup__foot" :class="{ 'run-setup__foot--edit': editing }" :inert="confirming ? true : undefined">
        <UiButton type="submit" size="regular" :variant="confirming ? 'action' : 'primary'" class="run-setup__run" ref="confirmTrigger" data-workflow-action="run" :disabled="!scopeOptions.length || running">
          <UiIcon name="play_arrow" :size="null" /><span class="run-setup__run-label">{{ running ? t('Running') : editing ? t('Update this run') : t('Run') }}</span>
        </UiButton>
        <UiButton v-if="editing" variant="action" size="regular" class="run-setup__cancel" data-setup-action="cancel" @click="store.backToResults()">{{ t('Cancel') }}</UiButton>
      </div>
      <div v-if="confirming" class="run-setup__veil" @keydown="onConfirmKey">
        <div ref="confirmDialog" class="run-setup__confirm" role="alertdialog" aria-modal="true" data-owns-escape :aria-labelledby="`run-setup-confirm-${def.workflowId}`" :aria-describedby="`run-setup-confirm-detail-${def.workflowId}`">
          <p :id="`run-setup-confirm-${def.workflowId}`" class="run-setup__confirm-title">{{ confirming.title }}</p>
          <p :id="`run-setup-confirm-detail-${def.workflowId}`" class="run-setup__confirm-detail">{{ confirming.detail }}</p>
          <div class="run-setup__confirm-actions">
            <UiButton variant="action" ref="cancelButton" size="regular" data-confirm-action="cancel" @click="cancelConfirm">{{ t('Cancel') }}</UiButton>
            <UiButton variant="primary" size="regular" data-confirm-action="run" @click="confirmRun">{{ t('Run anyway') }}</UiButton>
          </div>
        </div>
      </div>
    </form>
  </section>
</template>
