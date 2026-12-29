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
// starts with its own. A workflow placed by its own place fields
// (Directions' From and To) has no Runs on: its first place waits for a pick
// on the globe as Setup opens, the next one after it, and with `runWhenSet`
// it runs once both are set, unless another field was changed first.
import { computed, inject, markRaw, nextTick, onBeforeUnmount, ref, toRaw, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useContextConfirmation } from '../../openDialogs.js';
import { formatNumber, msg, t, translateKnown } from '../../../i18n/index.js';
import { drawHint } from '../../../annotations/drawMode.js';
import { BUFFER_LIMITS, bufferable, bufferProblem, bufferStart, bufferStops } from '../../../workflows/bufferRules.js';
import { cleanControlValue, controlShown, placeIsSet } from '../../../workflows/registry.js';
import { runnableScope } from '../../../workflows/placeScope.js';
import { formatCoordinateLabel } from '../../../search/coordinateParser.js';
import { PLACE_SUGGESTER, defaultPlaceSuggester, placeOfSuggestion } from '../../setupPlace.js';
import { runName } from '../../../workflows/runText.js';
import { useAreasStore } from '../../stores/areas.js';
import { useDisplayStore } from '../../stores/display.js';
import { useRunsStore } from '../../stores/runs.js';
import RowSlider from '../../layerPanel/RowSlider.vue';
import RowSwitch from '../../layerPanel/RowSwitch.vue';
import RailChips from '../../rail/RailChips.vue';
import UiCloseButton from '../../kit/UiCloseButton.vue';
import UiButton from '../../kit/UiButton.vue';
import UiSwitch from '../../kit/UiSwitch.vue';
import UiIcon from '../../kit/UiIcon.vue';
import UiSearchField from '../../kit/UiSearchField.vue';
import UiSelect from '../../kit/UiSelect.js';
import SetupPicks from './SetupPicks.vue';
import SetupPlace from './SetupPlace.vue';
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
// Placed by its own fields: no Runs on, no New area, no Buffer.
const placed = computed(() => Boolean(def.value?.placedByFields));
const placeControls = computed(() => (def.value?.controls ?? []).filter((control) => control.kind === 'place' && controlShown(control, values.value)));
const hasText = (value) => Boolean(value?.label?.trim());
const suggester = inject(PLACE_SUGGESTER, null) ?? defaultPlaceSuggester();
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
// The place field waiting for a click on the globe, or null. A newer pick,
// Cancel, typing in a place, another workflow or closing Setup ends it.
const pickingParam = ref(null);
async function startPick(param) {
  pickingParam.value = param;
  const point = await display.act('pickGroundPoint');
  if (pickingParam.value !== param) return;
  pickingParam.value = null;
  if (!point) return;
  values.value[param] = { label: formatCoordinateLabel(point.lat, point.lon), lat: point.lat, lon: point.lon };
  placeSet(param, true);
}
function cancelPick() {
  if (!pickingParam.value) return;
  pickingParam.value = null;
  display.act('cancelGroundPick');
}
onBeforeUnmount(cancelPick);
// A place field that another choice hides stops waiting for its pick.
watch(placeControls, (shown) => {
  if (!shown.some((control) => control.param === pickingParam.value)) cancelPick();
});
// The other fields as Setup opened: changing one holds the run for Run.
const openedWith = ref('');
const otherFields = () => JSON.stringify((def.value?.controls ?? []).filter((control) => control.kind !== 'place').map((control) => values.value[control.param]));
watch(
  [setupWorkflowId, editingRunId],
  () => {
    cancelPick();
    openedWith.value = otherFields();
    if (!placed.value || editingRunId.value) return;
    const first = placeControls.value.find((control) => control.pickOnOpen && !hasText(values.value[control.param]));
    if (first) void startPick(first.param);
  },
  { immediate: true },
);
// A place set: after a pick the next empty place waits for its own; with
// every place set, a workflow that runs when set runs.
function placeSet(param, byPick) {
  if (byPick) {
    const next = placeControls.value.find((control) => control.param !== param && !hasText(values.value[control.param]));
    if (next) {
      void startPick(next.param);
      return;
    }
  }
  if (def.value?.runWhenSet && !editing.value && otherFields() === openedWith.value && placeControls.value.every((control) => placeIsSet(values.value[control.param]))) run();
}
function typedIn() {
  cancelPick();
}
// A control with `when` shows only while the control it names holds that value.
// A control for unbuffered runs only (a point's radius) hides while a Buffer
// is set: the buffered outline is the area then.
const shownControls = computed(() =>
  (def.value?.controls ?? []).filter((control) => controlShown(control, values.value) && !(control.unbuffered && bufferKind.value && bufferKm.value !== 0)),
);
const choicesOf = (control) => control.options.map((option) => ({ value: option.value, label: translateKnown(option.label ?? option.value) }));
const labelOf = (control) => (control.labelContext ? t(control.label ?? control.param, { context: control.labelContext }) : translateKnown(control.label ?? control.param));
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
// One the workflow cannot run on gives way to one it can, a new one first: a
// fire outline just picked, a line just drawn.
watch(
  scopeOptions,
  (options, before = []) => {
    if (!options.some((option) => option.key === setupScopeKey.value)) setupScopeKey.value = options[0]?.key ?? '';
    const workflow = def.value;
    if (!workflow || placed.value) return;
    const places = store.setupScopes();
    const now = places.find((option) => option.key === setupScopeKey.value);
    if (!now || runnableScope(workflow, now.scope)) return;
    const fits = places.filter((option) => runnableScope(workflow, option.scope));
    const isNew = (option) => !before.some(({ key, label }) => key === option.key && label === option.label);
    const place = fits.find(isNew) ?? fits[0];
    if (place) setupScopeKey.value = place.key;
  },
  { immediate: true },
);
// What was said of the place before is not true of the next one.
watch(setupScopeKey, () => (message.value = ''));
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

// The place Runs on shows, as Run takes it, for the workflow's own Setup panel.
const panelPlace = computed(() => {
  const shown = chosen.value;
  const scope = shown ? (store.setupScopes().find((option) => option.key === shown.key && option.label === shown.label)?.scope ?? null) : null;
  return runnableScope(def.value, scope) ?? scope;
});
// What the workflow's own Setup panel picked for the place shown; another
// place has its own picks.
const panelPicks = computed(() => (def.value && chosen.value ? store.panelPicksOf(def.value.workflowId, chosen.value) : {}));
const panelValues = computed(() => ({ ...values.value, ...panelPicks.value }));
// Only the params it names, as plain values.
function panelParams(workflow) {
  const picks = panelPicks.value;
  return Object.fromEntries((workflow.setupPanel?.params ?? []).filter((name) => Object.hasOwn(picks, name) && picks[name] !== undefined).map((name) => [name, toRaw(picks[name])]));
}
function setPanelParam(name, value) {
  if (def.value?.setupPanel?.params.includes(name) && chosen.value) store.setPanelPick(def.value.workflowId, chosen.value, name, value);
}

function run() {
  const workflow = def.value;
  if (!workflow) return;
  message.value = '';
  if (placed.value) {
    void runPlaced(workflow);
    return;
  }
  const shown = chosen.value;
  // The place as it is now, and only the one the select shows.
  const now = shown ? store.setupScopes().find((option) => option.key === shown.key && option.label === shown.label) : null;
  const scope = runnableScope(workflow, now?.scope);
  if (!scope) {
    const refusal = t('{name} cannot run on {place}.', { name: translateKnown(workflow.title), place: shown?.label ?? t('this place') });
    message.value = workflow.needs ? `${refusal} ${translateKnown(workflow.needs)}` : refusal;
    return;
  }
  const params = values.value;
  const clean = Object.fromEntries(workflow.controls.filter((c) => params[c.param] !== undefined).map((c) => [c.param, cleanControlValue(c, params[c.param])]));
  Object.assign(clean, panelParams(workflow));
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
  proceed(workflow, clean, scope);
}
// Run on the fields' places: each set or typed, a typed one looked up now
// (the place search's first answer); the run's place is their names.
let lookingUp = false;
async function runPlaced(workflow) {
  const places = placeControls.value;
  const empty = places.find((control) => !hasText(values.value[control.param]));
  if (empty) {
    message.value = t('Set {name} first.', { name: labelOf(empty) });
    return;
  }
  // A second Run while the first looks its places up adds nothing.
  if (lookingUp) return;
  cancelPick();
  for (const control of places) {
    const value = values.value[control.param];
    if (placeIsSet(value)) continue;
    const text = value.label.trim();
    lookingUp = true;
    const found = (await suggester.suggest(text).catch(() => [])) ?? [];
    lookingUp = false;
    const hit = found.find((each) => Number.isFinite(each?.latitude) && Number.isFinite(each?.longitude));
    // The field changed meanwhile: what it holds now waits for its own Run.
    if (def.value !== workflow || values.value[control.param]?.label?.trim() !== text) return;
    if (!hit) {
      message.value = t('No place found for “{text}”.', { text });
      return;
    }
    values.value[control.param] = placeOfSuggestion(hit);
  }
  const params = values.value;
  // A place typed and then hidden by another choice is not the run's.
  const taken = (c) => params[c.param] !== undefined && (c.kind !== 'place' || places.includes(c));
  const clean = Object.fromEntries(workflow.controls.filter(taken).map((c) => [c.param, cleanControlValue(c, params[c.param])]));
  Object.assign(clean, panelParams(workflow));
  const name = places.map((control) => clean[control.param].label).join(' → ');
  // Its places' points box the run, for the camera to frame it.
  const positions = places.map((control) => ({ lat: clean[control.param].lat, lon: clean[control.param].lon }));
  proceed(workflow, clean, { kind: 'global', name, positions });
}
function proceed(workflow, clean, scope) {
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
    // The question covers Context only: the search, Chat and the rest of the
    // page still take focus, as does a dialog opened above it.
    if (!dialog.closest('#global-context-panel')?.contains(event.target)) return;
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
    <UiButton v-if="editing" class="run-detail__back run-setup__back" data-setup-action="back" @click="store.backToResults()"><UiIcon name="chevron_left" :size="null" />{{ t('Back to the results') }}</UiButton>
    <h4 :id="`run-setup-head-${def.workflowId}`" class="view-context__block-head run-setup__head">
      <UiIcon class="entity-mark entity-mark--glyph" :name="def.icon ?? 'play_circle'" :size="null" />
      <span class="view-context__block-name">{{ heading }}</span>
      <UiCloseButton v-if="!editing" class="run-setup__close" data-setup-action="close" data-owns-escape :label="t('Close setup')" :title="t('Close setup')" @click="store.closeSetup()" />
    </h4>
    <p v-if="def.summary && !editing" class="run-setup__summary">{{ translateKnown(def.summary) }}</p>
    <form :id="`workflow-setup-${def.workflowId}`" class="run-setup__form" @submit.prevent="run">
      <div class="run-setup__fields" :inert="confirming ? true : undefined">
        <UiSearchField v-if="filteringPlaces" v-model="placeFilter" class="run-setup__place-filter" data-setup-place-filter @keydown.enter.prevent :label="t('Filter places')" :placeholder="t('Filter places')" autocomplete="off" spellcheck="false" :clear-label="t('Clear search')" />
        <label v-if="scopeOptions.length && !placed" class="run-setup__field run-setup__field--place" data-param="scope">
          <span>{{ t('Runs on') }}</span>
          <UiSelect :model-value="drawing ? NEW_AREA : setupScopeKey" class="workflow-scope__select" :options="placeChoices" @update:model-value="pickPlace" />
        </label>
        <!-- With nowhere listed to run, New area's shapes show at once. -->
        <div v-if="!placed && shapes.length && (newAreaOpen || drawing || !scopeOptions.length)" class="run-setup__new-area" data-new-area>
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
        <p v-if="chosen?.detail && !placed" class="run-setup__place-detail">{{ chosen.detail }}</p>
        <div v-if="bufferKind && !placed" class="data-toggle-controls run-setup__options" data-param="buffer_km" data-control-kind="slider">
          <RowSlider :slider="bufferSlider" :on-input="(index) => (bufferKm = bufferChoices[index] ?? bufferKm)" />
        </div>
        <p v-if="!scopeOptions.length && !placed" class="run-setup__hint">{{ t('Select something on the map, draw a shape, or move the view to run a workflow.') }}</p>
        <template v-for="control in shownControls" :key="control.param">
          <p v-if="control.heading" class="run-setup__heading" :data-heading-for="control.param">{{ translateKnown(control.heading) }}</p>
          <label v-if="control.kind === 'toggle'" class="run-setup__field" :data-param="control.param">
            <span>{{ translateKnown(control.label ?? control.param) }}</span>
            <UiSwitch :label="translateKnown(control.label ?? control.param)" :checked="Boolean(values[control.param])" @change="values[control.param] = $event" />
          </label>
          <SetupPlace
            v-else-if="control.kind === 'place'"
            :id="`run-setup-place-${def.workflowId}-${control.param}`"
            :key="`${def.workflowId}:${control.param}`"
            v-model="values[control.param]"
            :param="control.param"
            :label="labelOf(control)"
            :picking="pickingParam === control.param"
            @pick="startPick(control.param)"
            @cancel-pick="cancelPick()"
            @typing="typedIn()"
            @chosen="placeSet(control.param, false)"
          />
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
        <div v-if="def.setupPanel && !placed" class="run-setup__panel" data-setup-panel>
          <component :is="def.setupPanel.component" :place="panelPlace" :params="panelValues" :set-param="setPanelParam" />
        </div>
        <p v-if="message" class="workflow-message" role="alert">{{ message }}</p>
        </template>
      </div>
      <div v-if="!drawing" class="run-setup__foot" :class="{ 'run-setup__foot--edit': editing }" :inert="confirming ? true : undefined">
        <UiButton type="submit" size="regular" :variant="confirming ? 'action' : 'primary'" class="run-setup__run" ref="confirmTrigger" data-workflow-action="run" :disabled="(placed ? !placeControls.some((control) => hasText(values[control.param])) : !scopeOptions.length) || running">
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
