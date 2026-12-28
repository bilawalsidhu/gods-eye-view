<script setup>
import { STREET_LEVEL_LAYER } from '../../streetLevelEvents.js';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { greatCircleKm } from '../../../geoDistance.js';
import { formatCockpitCoordinatePair } from '../../cockpitPresentation.js';
import { prefersReducedMotion } from '../../../reducedMotion.js';
import { formatDate, formatNumber, getLocale, msg, t, translateKnown } from '../../../i18n/index.js';
import { contextAgeText, durationText } from '../../contextTime.js';
import { approximatePosition } from '../../distanceText.js';
import { factFigure, factLabel, factValue, isCoverageLineCard, missionCardKey, sayWords, useEntityCardStore } from '../../stores/entityCard.js';
import EntityPreview from './EntityPreview.vue';
import ViewWeather from './ViewWeather.vue';
import AltitudeGraph from './AltitudeGraph.vue';
import RouteProfile from './RouteProfile.vue';
import RouteLine from './RouteLine.vue';
import LocalConditions from './LocalConditions.vue';
import { contextNeedle, contextSearchText, matchesContextSearch } from '../../contextSearch.js';
import { useStreetLevelStore } from '../../stores/streetLevel.js';
import { useCctvStore } from '../../stores/cctv.js';
import { useDockedStore } from '../../stores/docked.js';
import SpotConditions from './SpotConditions.vue';
import HazardSummary from './HazardSummary.vue';
import { hazardRowSearchFields, hazardSummary } from '../../hazardSummary.js';
import ReadingHero from './ReadingHero.vue';
import { PANEL_LABEL_KEYS, shownLayerName } from '../../layerNames.js';
import { countryName, nearestCity } from '../../../data/wikidataCities.js';
import { reportingProviderCredit } from '../../../layers/wildlifeSightings/photoText.js';
import { airspaceCardFields, cameraCardFields, satelliteCardFacts, streetPhotoFacts, streetPhotoFields } from '../../entityCardFacts.js';
import OwnerFlag, { useShownOwnerMark } from './OwnerFlag.vue';
import ItemCharts from './ItemCharts.vue';
import EntityMark from './EntityMark.vue';
import { markKind } from '../../entityMark.js';
import { cardNonVesselKind, markLabel } from '../../../data/vesselFacts.js';
import { usePinnedStore } from '../../stores/pinned.js';
import { useAreasStore } from '../../stores/areas.js';
import { useOmnibarStore } from '../../stores/omnibar.js';
import { revealDataLayers, usePanelChromeStore } from '../../stores/panelChrome.js';
import { useLayerFinderStore } from '../../stores/layerFinder.js';
import SuggestedLayers from './SuggestedLayers.vue';
import { PLACE_LAYER, placePin, spotCoordinates } from '../../placeCard.js';
import { pinMap } from '../../mapTiles.js';
import StreetLevelCardControls from './StreetLevelCardControls.vue';
import PlaceDetails from './PlaceDetails.vue';
import { _contextCardSections, _onContextCardSections } from '../../contextCard.js';
import { useDisplayStore } from '../../stores/display.js';
import CardBack from './CardBack.vue';
import { applyCardView, readCardView } from '../../cardView.js';
import { SUGGESTED_LAYERS_SHOWN } from '../../layerSuggestions.js';
import { captureCameraPin } from '../../frameStill.js';
import { savedPhotoCredit } from '../../streetPhotoCredit.js';
import { cameraSource } from '../../cameraCredit.js';
import UiButton from '../../kit/UiButton.vue';
import UiCloseButton from '../../kit/UiCloseButton.vue';
import UiEmpty from '../../kit/UiEmpty.vue';
import UiIcon from '../../kit/UiIcon.vue';
import { useCockpitStore } from '../../stores/cockpit.js';
import { useRunsStore } from '../../stores/runs.js';
import { rideFaceFor } from '../../rideFace.js';
import { IMAGERY_LAYER, offersImageryHere } from '../../imageryHere.js';
import { clearDayNote, localizeNotice } from '../../recentImagery/notices.js';

// The Context panel's card for one thing on the map. Every card is the same
// card, in one order: its top image, then its name with one small line on
// where the data comes from and how old it is, the buttons, its key live
// numbers, how it is changing, what is nearby, and the facts folded under
// More details. It reads from the entity card store, which the globe click,
// the omnibar and the nearby lists all fill.
const props = defineProps({
  embedded: Boolean,
  embeddedClose: { type: Function, default: null },
});
const store = useEntityCardStore();
const display = useDisplayStore();

function closeCard() {
  if (props.embeddedClose) props.embeddedClose();
  else store.clear({ dismiss: true });
}

const { card, lost, locationWithheld, tick, fromPin, away, finding, located, lastSeen, restoreView } = storeToRefs(store);
// A place or an airport: its own card parts.
const hazard = computed(() => hazardSummary(store, card.value));
const airspace = computed(() => airspaceCardFields(card.value));
// The card facts a hazard's rows read with their class (Magnitude, Depth).
const hazardFields = computed(() => new Set((hazard.value?.rows ?? []).flatMap((row) => row.fields ?? [])));
const isPlace = computed(() => card.value?.layerId === PLACE_LAYER);
watch(() => card.value?.key, () => store.airportSpeeds.clear(), { flush: 'sync' });
const omnibar = useOmnibarStore();
const cardRoot = ref(null);
// Back restores More details and scroll for a card in Context, including
// a camera embedded in the Cameras list.
const saveView = () => readCardView(cardRoot.value);
store.setViewSaver(saveView);
onBeforeUnmount(() => store.dropViewSaver(saveView));

// The host's own sections (ui/context/card's addContextCardSection), with
// the item they are on: no position the card withholds or blurs.
const hostSections = shallowRef(_contextCardSections());
onBeforeUnmount(_onContextCardSections((list) => (hostSections.value = list)));
const hostSectionsAt = (place) =>
  card.value?.place?.drawn || contextNeedle.value || props.embedded
    ? []
    : hostSections.value.filter((section) => section.place === place);
const hostItem = computed(() => {
  if (!card.value) return null;
  const exact = !locationWithheld.value && !card.value.obscured;
  return {
    layerId: card.value.layerId,
    id: card.value.identity?.id ?? null,
    label: shownTitle.value ?? '',
    lat: exact ? card.value.lat : null,
    lon: exact ? card.value.lon : null,
  };
});
watch(
  [restoreView, cardRoot],
  ([view, root]) => {
    if (!view || view.key !== card.value?.key || !root) return;
    store.restoreView = null;
    void applyCardView(() => cardRoot.value, view);
  },
  { flush: 'post' },
);
function readPinnedLayer() {
  const current = card.value;
  if (!fromPin.value || !current) return null;
  // A pinned place names a layer only when it was saved from one (a launch site).
  const id = isPlace.value ? current.place?.layer : current.layerId;
  if (!id) return null;
  const off = store.layerOff(id);
  const module = store.layerModule(id);
  if (module && !off) return null;
  const row = omnibar.controls?.layers?.().find(layer => layer.id === id)
    ?? store.inspectorRows.find(layer => layer.id === id);
  const panelName = Object.hasOwn(PANEL_LABEL_KEYS, id) ? PANEL_LABEL_KEYS[id] : null;
  const canSuggest = Boolean(module && row && row.showInTogglePanel !== false);
  return {
    id,
    name: panelName ? t(panelName) : shownLayerName(row?.name || current.layerName, id),
    icon: row?.icon || current.icon,
    available: canSuggest && row.stats?.sourceUnavailable !== true,
  };
}
const pinnedLayer = computed(readPinnedLayer);
// A pinned item never switches its layer on: a pinned item's layer that is off is
// suggested, and Open shows it picked out in Data Layers.
const finder = useLayerFinderStore();
const chrome = usePanelChromeStore();
function openPinnedLayer() {
  const layer = pinnedLayer.value;
  if (!layer) return;
  revealDataLayers(chrome);
  finder.pick([layer.id]);
}

// A site with an outline offers Recent Imagery over all of it; a fire's
// perimeter says how old it is, as the imagery may be newer.
const imageryHereLabel = computed(() => {
  const current = card.value;
  if (!current?.outline) return '';
  // The published rows first: the card refreshes often, and a full read of
  // the layers costs more.
  const row = store.inspectorRows.find(layer => layer.id === IMAGERY_LAYER)
    ?? omnibar.controls?.layers?.().find(layer => layer.id === IMAGERY_LAYER);
  if (!offersImageryHere(current, store.layerModule(IMAGERY_LAYER), row)) return '';
  const at = current.outline.at;
  // A feed's time outside the Date range is no date either.
  if (!Number.isFinite(new Date(at ?? NaN).getTime())) return t('Recent imagery here');
  const otherYear = new Date(at).getUTCFullYear() !== new Date().getUTCFullYear();
  const date = formatDate(at, { day: 'numeric', month: 'short', ...(otherYear ? { year: 'numeric' } : {}), timeZone: 'UTC' });
  return t('Recent imagery here · perimeter {date}', { date });
});
// Why a site gets only its centre, or no box: Inspect, which would say so,
// stays hidden while the card is open.
const SITE_CENTRED = 'Site is larger than one box covers · showing its centre';
function openImageryHere() {
  // The box is chosen before the first await, so the layer's answer is in
  // its snapshot now, before turning the layer on can replace it.
  void store.imageryHere();
  const snapshot = store.layerModule(IMAGERY_LAYER)?.getSnapshot?.();
  const said = snapshot?.boxError || (snapshot?.notice === SITE_CENTRED ? SITE_CENTRED : '');
  setFlyNote(said ? { text: localizeNotice(said) } : '');
  stopClearDay?.();
  clearDayText.value = '';
  // A refused site has no box of its own: the layer still holds the last one.
  if (snapshot?.box && !snapshot.boxError) watchClearDay(store.layerModule(IMAGERY_LAYER), snapshot.box);
}

// Once the site's search settles, the card says when no clear day was found
// (or how old the clear one is), for as long as the site's box is the one
// shown. It shows whenever no passing fly note does, so Fly to keeps it.
const clearDayText = ref('');
let stopClearDay = null;
function watchClearDay(layer, box) {
  if (typeof layer?.subscribe !== 'function') return;
  const site = JSON.stringify(box);
  const check = (snapshot) => {
    if (JSON.stringify(snapshot?.box ?? null) !== site) {
      stopClearDay?.();
      clearDayText.value = '';
      return;
    }
    clearDayText.value = clearDayNote(snapshot);
  };
  const unsubscribe = layer.subscribe((snapshot) => check(snapshot ?? layer.getSnapshot()));
  stopClearDay = () => {
    unsubscribe();
    stopClearDay = null;
  };
  check(layer.getSnapshot());
}

// A matching frame can supply a label for the camera card.
const cctv = useCctvStore();
const { frame: cctvFrame } = storeToRefs(cctv);
// The codes have their own line. Back, pins and Ask use the title with codes in brackets.
const airportCodes = computed(() => card.value?.place?.airport
  ? card.value.facts?.find((fact) => fact.field === 'codes')?.value || ''
  : '');
const placeAfterEl = ref(null);
const headTitle = computed(() => card.value?.place?.airport?.name || shownTitle.value || '');
const shownTitle = computed(() => {
  const current = card.value;
  if (current?.titleWords) return sayWords(current.titleWords, current.title);
  if (current?.layerId !== 'cctv') return current?.title;
  const f = cctvFrame.value;
  if (!f || f.cameraId !== current.identity?.id) return current.title;
  try {
    return new URL(f.src || f.currentSrc, location.origin).searchParams.get('label') || current.title;
  } catch {
    return current.title;
  }
});

// Tracking or Cockpit can hold the camera, so Fly to on a camera does not
// move it: the card says why for a few seconds, until the next Fly to or pick.
const FLY_HELD = { 'tracking-holds-view': msg('Tracking holds the view'), 'cockpit-active': msg('Cockpit is active') };
const FLY_NOTE_MS = 4000;
const flyNote = ref('');
let flyNoteTimer = 0;
function setFlyNote(text) {
  clearTimeout(flyNoteTimer);
  flyNoteTimer = text ? setTimeout(() => setFlyNote(''), FLY_NOTE_MS) : 0;
  flyNote.value = text;
}
// A drawn shape's Fly to frames the whole shape, as Draw's row does.
const drawnMarkId = computed(() => card.value?.place?.drawn?.markId ?? null);
const flyTo = () => {
  const markId = drawnMarkId.value;
  if (markId) display.act('flyToDrawMark', markId);
  else setFlyNote(FLY_HELD[store.flyTo()] || '');
};
watch(
  () => card.value?.key,
  () => {
    stopClearDay?.();
    clearDayText.value = '';
    setFlyNote('');
  },
);
onBeforeUnmount(() => {
  stopClearDay?.();
  clearTimeout(flyNoteTimer);
});

// Plays the store's controls cue, also when the card mounts after it.
const actions = ref(null);
const controlsCued = ref(false);
let cueTimer = 0;
async function playCue() {
  if (!store.card || !store.takeControlsCue()) return;
  clearTimeout(cueTimer);
  controlsCued.value = false;
  await nextTick();
  actions.value?.scrollIntoView?.({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  controlsCued.value = true;
  cueTimer = setTimeout(() => (controlsCued.value = false), 1400);
}
watch(() => store.controlsCue, playCue);
onMounted(playCue);
onBeforeUnmount(() => clearTimeout(cueTimer));

// One small line on every card: where the data comes from and how old it
// is, "ADS-B · 4 s ago". A moving item that dropped out of its feed says so.
const source = computed(() => {
  void tick.value;
  return translateKnown(store.sourceOf(card.value));
});
// More details names a camera's provider plainly as its source, not the
// layer's own source wording.
const shownSource = computed(() => camera.value?.provider || source.value);
const sourceLine = computed(() => {
  void tick.value;
  const current = card.value;
  if (!current) return null;
  // A street-level photo: whose imagery it is and its known date.
  if (isCoverageLineCard(current))
    return { tone: 'aged', text: translateKnown(current.title) };
  if (streetPhoto.value) {
    const text = [streetPhoto.value.provider, streetPhoto.value.sourceDate].filter(Boolean).join(' · ');
    return text ? { tone: 'aged', text } : null;
  }
  // Airspace: whose data it is, and that it is not for planning, as its
  // map label warns.
  if (current.usageNote) return { tone: 'aged', text: [shownSource.value, t(current.usageNote)].filter(Boolean).join(' · ') };
  // A decoded still can be a cached frame or a fallback without a capture time.
  if (camera.value) {
    const owner = camera.value.credit !== shownSource.value ? camera.value.credit : '';
    const text = [shownSource.value, owner].filter(Boolean).join(' · ');
    return text ? { tone: 'aged', text } : null;
  }
  // Finding it again (Find it): the lookup under way, its miss, or the
  // reading it found on the item's own track and how old that is.
  if (finding.value === 'finding') return { tone: 'aged', text: [source.value, t('Finding it…')].filter(Boolean).join(' · ') };
  if (finding.value === 'none') return { tone: 'lost', text: [source.value, t('No reading at this time')].filter(Boolean).join(' · ') };
  if (lost.value && located.value) {
    const found = t('Last reading · {age}', { age: contextAgeText(located.value.atMs - located.value.observedAtMs) });
    return { tone: 'aged', text: [source.value, found].filter(Boolean).join(' · ') };
  }
  const age = Number.isFinite(current.observedAgeMs) ? contextAgeText(current.observedAgeMs) : '';
  const seen = lastSeen.value;
  if (lost.value && seen?.key === current.key) {
    const minutes = formatNumber(Math.max(0, Math.round((Date.now() - seen.atMs) / 60_000)));
    const place = spotCoordinates(current.lat, current.lon);
    const text = place ? t('Last seen {minutes} min ago near {place}', { minutes, place }) : t('Last seen {minutes} min ago', { minutes });
    return { tone: 'lost', text: [source.value, text].filter(Boolean).join(' · ') };
  }
  if (lost.value) return { tone: 'lost', text: [source.value, t('out of feed · last reading')].filter(Boolean).join(' · ') };
  const fresh = current.moving && Number.isFinite(current.observedAgeMs) && current.observedAgeMs < 120_000;
  const text = [source.value, age].filter(Boolean).join(' · ');
  return text ? { tone: fresh ? 'live' : 'aged', text } : null;
});

const position = computed(() => {
  const current = card.value;
  if (!Number.isFinite(current?.lat) || !Number.isFinite(current?.lon)) return '';
  // An unconfirmed aircraft position is still shown, marked as such.
  if (locationWithheld.value && !(current.kind === 'aircraft' && current.positionUnconfirmed)) return '';
  if (current.obscured) return t('Location obscured to a 0.2° cell');
  const text = formatCockpitCoordinatePair(current.lat, current.lon);
  // An aircraft whose reported position may be a misdecoded one.
  if (current.kind === 'aircraft' && current.positionUnconfirmed) return `${text} (${t('position unconfirmed')})`;
  return approximatePosition(current) ? `${text} (${t('approximate')})` : text;
});

// A satellite: its orbit as a figure, the swath it sees, and who launched
// it, when and what it is, from the layer's catalog records.
const satellite = computed(() => {
  void tick.value;
  const current = card.value;
  return current?.kind === 'satellite' && current.identity?.id ? store.satellite(current.identity.id) : null;
});
const acartiaCredit = computed(() => reportingProviderCredit(card.value?.acartiaProvider));
// Its inclination is a tile of its own; its orbit class (LEO, GEO) goes
// under More details, so the row keeps three tiles that each fit one line.
const orbitTiles = computed(() => {
  const orbit = satellite.value;
  if (!Number.isFinite(orbit?.inclinationDeg)) return [];
  return [{ field: 'inclination', label: t('Inclination'), number: `${formatNumber(orbit.inclinationDeg, { maximumFractionDigits: 1 })}°`, unit: '' }];
});
// Only report a swath width when the sensor actually has a drawable ground
// swath at this altitude (geostationary imagers fall back to Context radius).
const swathKm = computed(() => {
  const sensor = satellite.value?.sensor;
  if (!sensor?.swathKm) return null;
  if (sensor.imaging) {
    const altM = Number.isFinite(card.value?.altitudeM)
      ? card.value.altitudeM
      : Number(sensor.imaging.altitudeKm) * 1000;
    if (!store.hasDrawableSwath(sensor.imaging, altM)) return null;
  }
  return sensor.swathKm;
});
const launchFacts = computed(() => satelliteCardFacts(satellite.value));

// A street-level photo: its source and capture date on the
// source line; source, date, heading and whether it is flat or 360° under
// More details. Its record is the layer's (layers/streetLevel/photos.js),
// kept while its layer is off so a pinned photo still describes itself.
const streetPhoto = computed(() => {
  void tick.value;
  const current = card.value;
  if (current?.layerId !== STREET_LEVEL_LAYER || !current.identity?.id) return null;
  const record = store.layerModule(STREET_LEVEL_LAYER)?.photo?.(current.identity.id) ||
    pinned.pinFor(current.key)?.photo;
  return streetPhotoFields(record);
});
const streetFacts = computed(() => streetPhotoFacts(streetPhoto.value));

// A camera: where it is and what it sees (city, field of view, range) as
// figures; which way it faces, how often its frame refreshes and who runs it
// stand in for any of those it lacks. The rest goes under More details, with
// a way to its calibration and projection settings.
const camera = computed(() => {
  void tick.value;
  const current = card.value;
  return current?.layerId === 'cctv' && current.identity?.id ? store.cameraDetails(current.identity.id) : null;
});
const docked = useDockedStore();
const pinned = usePinnedStore();
const areas = useAreasStore();
// Every figure a camera can show, each either in the row of figures or under
// More details, never both. The row has city, field of view and range; a
// missing one's place goes to facing, refresh, then provider. A row of fewer
// than two figures is left out, its figure going under More details. The
// provider is More details' Data source, which a provider in the row hides.
const cameraFields = computed(() => cameraCardFields(camera.value));
const cameraTiles = computed(() => cameraFields.value.tiles);
// A search keeps the description when it holds the text.
const descriptionShown = computed(() =>
  Boolean(card.value?.description) &&
  (!contextNeedle.value || matchesContextSearch(card.value.description)),
);
const extraFacts = computed(() => {
  const facts = [...streetFacts.value, ...launchFacts.value, ...cameraFields.value.facts];
  if (!contextNeedle.value) return facts;
  for (const tile of cameraFields.value.tiles) facts.push({ label: tile.label, value: tile.number });
  // A hazard row is found by the facts it stands for too (Sensor; 5.4, not only M 5,4).
  for (const row of hazard.value?.rows ?? [])
    facts.push({ label: row.label, value: row.value, link: row.link, search: hazardRowSearchFields(row, card.value) });
  return facts.filter((fact) => matchesContextSearch(fact.label, fact.value, ...(fact.search ?? [])));
});
// The card's Dock button keeps a camera or street photo in the
// bottom-right dock while inspecting other items. Pressing it again
// undocks.
const DOCK_KINDS = { cctv: 'camera', 'street-level': 'street' };
// Browser-only cameras use an inline overlay that the dock cannot play.
const browserOnlyCamera = computed(() => {
  const current = card.value;
  if (current?.layerId !== 'cctv') return false;
  if (typeof camera.value?.browserOnly === 'boolean') return camera.value.browserOnly;
  const view = cctv.view;
  return (
    (view?.activeCameraId === current.identity?.id && view?.stillSuppressed === true) ||
    pinned.pins.some((pin) => pin.key === current.key && pin.browserOnly === true)
  );
});
const streetLevel = useStreetLevelStore();
const cameraDockKey = computed(() => {
  const current = card.value;
  if (!DOCK_KINDS[current?.layerId] || browserOnlyCamera.value) return '';
  if (current.layerId === STREET_LEVEL_LAYER && !docked.isDocked(current.key)) {
    const street = streetLevel.view;
    if (!street?.enabled || store.layerOff(STREET_LEVEL_LAYER) || street.dockPhotoUnavailable ||
      !street.viewer?.open || street.viewer.photo?.id !== current.identity?.id) return '';
  }
  return current.key;
});
const cameraDocked = computed(() => Boolean(cameraDockKey.value && docked.isDocked(cameraDockKey.value)));
function toggleCameraDock() {
  const current = card.value;
  const kind = DOCK_KINDS[current?.layerId];
  if (!current?.identity?.id || !cameraDockKey.value) return;
  // Keep the name and location so the dock can reopen either card with its layer off.
  const identity = { layerId: current.layerId, id: current.identity.id, label: shownTitle.value, lat: current.lat, lon: current.lon };
  // A camera's dock keeps who its feed is from, to credit it with Cameras off.
  const source = kind === 'camera' ? cameraSource(store.cameraDetails(current.identity.id)) : null;
  docked.toggle({ key: current.key, kind, title: shownTitle.value, identity, ...(source && { source }) });
}

// Pin: the item goes to the Pinned tab as a still: a camera's
// frame as it is now, a photo's picture, a place's map, or the map where a
// moving item is now. Nothing on Pinned refreshes it. The card stays on
// Inspect.
const isPinned = computed(() => Boolean(card.value && pinned.isPinned(card.value.key)));
// A card a pass's Open showed (Runs): the way back to that run, beside the
// lead button.
const runsStore = useRunsStore();
const backRunId = computed(() => (card.value ? runsStore.openedFromRun(card.value.layerId, card.value.identity?.id) : null));
// Back to the run takes the card away with Inspect: focus that was on it
// moves to the run's pass card (its Open, else the run's first control)
// rather than fall to the page.
async function backToRun(event) {
  const hadFocus = Boolean(event?.currentTarget?.contains?.(document.activeElement));
  if (!runsStore.backToRun() || !hadFocus) return;
  for (let turn = 0; turn < 10; turn += 1) {
    await nextTick();
    const detail = document.querySelector('.run-detail');
    const target = detail?.querySelector('[data-run-passes] [data-run-action="open"]') ?? detail?.querySelector('button');
    if (target) return void target.focus();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}
// A drawn line's card names a point, not a photo: Pin waits for the photo it
// opens, which moves the card on to that photo (entityContextBridge advance).
const pinWaits = computed(() => !isPinned.value && isCoverageLineCard(card.value));
function pinImage(current, photo) {
  if (current.layerId === 'wildlife-sightings' || locationWithheld.value || current.obscured || current.layerId === 'cctv') return {};
  if (current.layerId === STREET_LEVEL_LAYER) return { still: photo?.still || '' };
  return { map: pinMap(current.lat, current.lon) };
}
function togglePin() {
  const current = card.value;
  if (!current || pinWaits.value) return;
  if (pinned.isPinned(current.key)) return pinned.unpin(current.key);
  if (current.layerId === PLACE_LAYER) return pinned.pin(placePin(current.identity, shownTitle.value));
  const streetLevel = current.layerId === STREET_LEVEL_LAYER ? store.layerModule(STREET_LEVEL_LAYER) : null;
  const photo = streetLevel?.photo?.(current.identity?.id) ?? null;
  pinned.pin({
    key: current.key,
    kind: DOCK_KINDS[current.layerId] || 'item',
    title: shownTitle.value,
    icon: current.icon,
    // The sprite its tile wears (EntityMark.vue), as the map draws it now.
    mark: markKind(current.layerId, current),
    ...pinImage(current, photo),
    ...(current.layerId === STREET_LEVEL_LAYER && {
      photoCredit: savedPhotoCredit(streetLevel, current.identity.id, photo),
      // Its record (provider, capture date, heading, credit), for the card while the layer is off.
      photo: photo || null,
    }),
    // Keep the credit and browser-only capability when the feed record is gone.
    ...(current.layerId === 'cctv' && {
      source: cameraSource(camera.value),
      ...(browserOnlyCamera.value && { browserOnly: true }),
    }),
    identity: {
      layerId: current.layerId,
      id: current.identity?.id,
      label: shownTitle.value,
      ...(current.layerId !== 'wildlife-sightings' && !locationWithheld.value && !current.obscured && { lat: current.lat, lon: current.lon }),
    },
  });
  // A camera's pin keeps the frame as it is now, saved once, small: it never
  // changes or asks the camera again. Use a drawn video canvas or a single
  // image response that identifies its own source.
  if (current.layerId === 'cctv') void saveCameraPin(current);
}

async function saveCameraPin(current) {
  const pin = pinned.pinFor(current.key);
  if (!pin) return;
  const controller = new AbortController();
  const stop = watch(() => pinned.pinFor(current.key), (next) => {
    if (next !== pin) controller.abort();
  }, { flush: 'sync' });
  try {
    const id = current.identity?.id;
    const shown = await cameraVideoCanvas(current.key, String(id || ''), controller.signal);
    if (controller.signal.aborted) return;
    const still = await captureCameraPin(shown, store.cameraFrame(id), controller.signal);
    if (still) pinned.setStill(pin, still);
  } finally {
    stop();
  }
}

// What the card's top image shows of a camera: its frame, or its live
// video's canvas once that has drawn a frame. A pin made while the video is
// still connecting waits a moment for its first frame, never saving a black
// still; past that, the camera's frame is read once instead. Another camera
// picked meanwhile draws on the same canvas, so its picture is never saved
// under this pin: the frame is read instead.
const PIN_FRAME_WAIT_MS = 6000;
const drawn = () => cctv.liveState === 'playing' || cctv.liveState === 'stalled';
const stillShowing = (key, cameraId) => card.value?.key === key && String(cctv.view?.activeCameraId || '') === cameraId;
async function cameraVideoCanvas(key, cameraId, signal) {
  const find = (selector) => globalThis.document?.querySelector?.(`#entity-card ${selector}`) || null;
  if (!find('.cctv-preview__video canvas')) return null;
  if (!drawn() && cctv.liveState === 'waiting') {
    await new Promise((resolve) => {
      let stop = null;
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        stop?.();
        resolve();
      };
      const timer = setTimeout(done, PIN_FRAME_WAIT_MS);
      signal.addEventListener('abort', done, { once: true });
      stop = watch(() => cctv.liveState, (next) => next !== 'waiting' && done());
    });
  }
  return drawn() && stillShowing(key, cameraId) ? find('.cctv-preview__video canvas') : null;
}

const flag = useShownOwnerMark(
  () => ({ countryCode: card.value?.countryCode || satellite.value?.ownerCountryCode }),
  () => card.value?.key,
);

// The key numbers: the live figures the item's kind leads with (how high,
// how fast and which way for an aircraft; a quake's
// magnitude and depth; a fire's power), four at most, updated in place.
const tiles = computed(() => {
  const facts = card.value?.facts || [];
  // A reading on its layer's scale leads instead (ReadingHero).
  const figures = (card.value?.reading ? [] : card.value?.headline || [])
    .map((field) => facts.find((fact) => fact.field === field))
    .filter(Boolean)
    .map((fact) => ({ field: fact.field, label: factLabel(fact), ...factFigure(fact) }));
  return [...figures, ...orbitTiles.value, ...cameraTiles.value].slice(0, 4);
});

// A vessel's head says its flag state and IMO number, and the port it reports
// it is bound for has its own line (a dash alone names none).
const vesselFact = (field) => (card.value?.kind === 'vessel' && card.value.facts?.find((fact) => fact.field === field)?.value) || '';
const flagState = computed(() => (card.value?.kind === 'vessel' ? countryName(card.value.countryCode, getLocale(), null) || '' : ''));
const imo = computed(() => vesselFact('imo'));
const destination = computed(() => {
  const reported = vesselFact('destination');
  return !card.value?.route && /[\p{L}\p{N}]/u.test(reported) ? reported : '';
});

// The line under the name: who runs it and what it is. The layer is already
// named on the line above the title.
const subtitle = computed(() => {
  const current = card.value;
  if (!current) return '';
  // A street-level photo: where it was taken (its road is its name).
  if (current.layerId === STREET_LEVEL_LAYER)
    return spotCoordinates(current.lat, current.lon, (n) => formatNumber(n, { maximumFractionDigits: 5 }));
  // A camera: where it is, then its position.
  if (camera.value) {
    const at = Number.isFinite(current.lat) && Number.isFinite(current.lon) ? `${formatNumber(current.lat, { maximumFractionDigits: 4 })}, ${formatNumber(current.lon, { maximumFractionDigits: 4 })}` : '';
    return [camera.value.city, at].filter(Boolean).join(' · ');
  }
  // Airspace: what it is and who controls it, as its map label reads.
  if (airspace.value) return airspace.value.subtitle;
  // A vessel: its flag state and IMO number, which stays on one line.
  if (current.kind === 'vessel') return [flagState.value, imo.value && `IMO\u00a0${imo.value}`].filter(Boolean).join(' · ');
  // An aircraft's type as its source names it, else its class.
  if (current.typeName) return [current.operator, current.typeName].filter(Boolean).join(' · ');
  const cls = current.aircraftClass;
  const clsName =
    cls === 'unknown'
      ? t('Aircraft', { context: 'aircraft class' })
      : current.aircraftClassName
        ? t(current.aircraftClassName)
        : cls && cls[0].toUpperCase() + cls.slice(1);
  return [current.operator, clsName].filter(Boolean).join(' · ');
});
// More details: the facts the figures and the header do not already show.
// The Context search narrows them to the ones whose name or value holds its
// text, and looks through every fact, the figures included.
// A value longer than half the card fits takes the card's full width, on
// as many lines as it needs, so none is cut short.
const HALF_WIDTH_CHARS = 18;
const wideFact = (fact) => String(factValue(fact) ?? '').length > HALF_WIDTH_CHARS;

// A perimeter's facts show as open rows under the actions, not folded (outside a search).
const factRows = computed(() => card.value?.layerId === 'fire-perimeters' && !contextNeedle.value);
const gridFacts = computed(() => {
  // A street-level photo's record fields are its own facts (streetFacts).
  if (card.value?.layerId === STREET_LEVEL_LAYER) return [];
  const facts = card.value?.facts || [];
  // A hazard's rows read its figures with their class (M 5.4 · Moderate); the
  // search reads them in place of the facts they name.
  if (contextNeedle.value) return facts.filter((fact) => !hazardFields.value.has(fact.field) && matchesContextSearch(factLabel(fact), factValue(fact), fact.value));
  const shown = new Set([...tiles.value.map((tile) => tile.field), ...(card.value?.reading ? card.value.headline || [] : [])]);
  return facts.filter(
    (fact) =>
      !shown.has(fact.field) &&
      !(card.value?.operator && fact.field === 'operator') &&
      // The head names an aircraft's type, else its class.
      !(card.value?.typeName ? fact.field === 'typeName' : card.value?.aircraftClass && fact.field === 'aircraftClass') &&
      !(imo.value && fact.field === 'imo') &&
      !(flagState.value && fact.field === 'flag') &&
      !(destination.value && fact.field === 'destination') &&
      // Airspace reads its type and agency under its title.
      !airspace.value?.fields.includes(fact.field),
  );
});
// Things that stay put also get the weather there and its local time.
// A place shows its weather and local time on top already.
const showLocal = computed(() => !locationWithheld.value && !isPlace.value && !card.value?.moving && Number.isFinite(card.value?.lat) && Number.isFinite(card.value?.lon));
const hasMore = computed(
  () => (!factRows.value && gridFacts.value.length) || extraFacts.value.length || showLocal.value || (!card.value?.obscured && position.value) || card.value?.links?.length,
);

// How far along its route the flight is, when both airports are known: the
// share flown (distance from the origin over that plus the distance still to
// go), and the time to go at its current speed.
const routeProgress = computed(() => {
  const current = card.value;
  const route = current?.route;
  // A position in doubt or withheld places nothing on the route, and a flight
  // back to where it started has no share to show.
  if (!route?.verified || !route.fromAt || !route.toAt || locationWithheld.value) return null;
  if (!(greatCircleKm(route.fromAt, route.toAt) > 1)) return null;
  const flown = greatCircleKm(route.fromAt, current);
  const left = greatCircleKm(current, route.toAt);
  if (!Number.isFinite(flown + left)) return null;
  const share = flown + left > 0 ? flown / (flown + left) : 0;
  const speedKmh = Number.isFinite(current.speedMps) ? current.speedMps * 3.6 : null;
  const hours = speedKmh && speedKmh > 80 ? left / speedKmh : null;
  const eta = hours === null ? '' : durationText(Math.max(1, hours * 60));
  return { share: Math.min(1, Math.max(0, share)), eta };
});

const routeChart = computed(() => (card.value?.kind === 'aircraft' ? routeProgress.value : null));
// What the route line says of the craft's place on it.
const routeShareLabel = computed(() => (routeChart.value ? t('{n}% flown', { n: formatNumber(Math.round(routeChart.value.share * 100)) }) : ''));
// With no route to show, an aircraft's line says that its lookup runs or that
// it found none; a failed lookup, or none, says nothing. What never flies a
// route (an airport vehicle, a ground station) and a simulated contact have no
// line.
const ROUTELESS = new Set(['vehicle', 'station', 'testtransmitter']);
const routeLookup = computed(() => {
  const current = card.value;
  if (!current || current.route || current.simulated || ROUTELESS.has(current.aircraftClass)) return '';
  if (current.routeStatus === 'pending') return lost.value ? '' : 'pending';
  return current.routeStatus === 'missing' ? 'missing' : '';
});

// Each airport's city and state (or country), from its position, for the
// ends of the route.
const routePlaces = ref({ from: '', to: '' });
async function airportPlace(airport) {
  if (!airport) return '';
  try {
    const found = await nearestCity(airport.lat, airport.lon);
    const city = airport.name || found?.name || '';
    const region = countryName(found?.country);
    return [city, region].filter(Boolean).join(', ');
  } catch {
    return airport.name || '';
  }
}
watch(
  () => `${card.value?.route?.fromAt?.code}|${card.value?.route?.toAt?.code}`,
  async () => {
    const route = card.value?.route;
    routePlaces.value = { from: route?.fromAt?.name || '', to: route?.toAt?.name || '' };
    if (!route?.fromAt || !route?.toAt) return;
    const [from, to] = await Promise.all([airportPlace(route.fromAt), airportPlace(route.toAt)]);
    // Only for the same route still: another flight from the same airport
    // may have taken the card meanwhile.
    const now = card.value?.route;
    if (now?.fromAt?.code === route.fromAt.code && now?.toAt?.code === route.toAt.code) routePlaces.value = { from, to };
  },
  { immediate: true },
);
// Without a route to draw along, an aircraft keeps its altitude trace.
const altitudeTrace = computed(() => card.value?.kind === 'aircraft' && (Number.isFinite(card.value?.altitudeM) || card.value?.onGround === true) && !routeChart.value);
// The strip leaves out what the graphs below always show with their trend:
// a satellite's altitude and speed. An aircraft keeps its altitude here, as
// its graph waits until the aircraft moves. Out of its feed (lost) the graphs
// take no reading, so the strip keeps the last known figures.
const SATELLITE_GRAPH_FIELDS = new Set(['altitudeM', 'speedMps']);
const stripTiles = computed(() => card.value?.kind === 'satellite' && !lost.value
  ? tiles.value.filter((tile) => !SATELLITE_GRAPH_FIELDS.has(tile.field)) : tiles.value);

// What a vessel layer's item that is not a vessel is (an aid to navigation,
// a coast station, a platform, a SAR aircraft or a distress beacon), as its
// map callout names it; null for a vessel and every other layer's item.
const nonVesselMark = computed(() => cardNonVesselKind(card.value));
const kindLabel = computed(() => {
  if (!card.value) return '';
  const mark = nonVesselMark.value;
  return mark ? markLabel({ mark, mmsi: card.value.modelSubject?.mmsi }, t) : t(card.value.kind);
});
// The mark before the kind line: the sprite the map draws the item with.
const cardMark = computed(() => (card.value ? markKind(card.value.layerId, card.value) : ''));
// What it is, then the layer it came from, unless the layer's name already
// says what it is ("fire perimeter · Fire Perimeters").
const kindLine = computed(() => {
  const current = card.value;
  if (!current) return '';
  if (current.layerId === PLACE_LAYER && current.place?.drawn) {
    const kind = current.place.drawn.kind;
    return kind === 'line' ? t('Drawn line') : kind === 'point' ? t('Drawn point') : t('Drawn area');
  }
  if (current.layerId === PLACE_LAYER)
    return current.place?.airport ? t('Place · airport') : current.place?.from === 'spot' ? t('Place · spot') : t('Place · from search');
  // Not a vessel: its own kind alone, never the vessels layer's name.
  if (nonVesselMark.value) return kindLabel.value;
  const layer = current.layerName || '';
  const plain = (words) => words.toLowerCase().replace(/s\b/g, '');
  const shown = shownLayerName(layer, current.layerId);
  return plain(layer).includes(plain(current.kind)) ? shown : `${kindLabel.value} · ${shown}`;
});

// Every card shows its figures first in one strip, then the buttons. The
// item's first-person view leads when available; the action row offers
// Follow or Fly to, Pin, Dock for supported cameras and street photos, and
// Ask with this item attached.
const leadAction = computed(() => (store.canCockpit() ? 'cockpit' : store.canFollow() ? 'follow' : 'fly'));
// The lead names the view it enters: an aircraft's cockpit, a satellite's
// orbital view, a vessel's bridge, a subject provider's own face, or a
// train's or a bus's cab (rideFace.js).
const cockpitStore = useCockpitStore();
const rideFace = computed(() => rideFaceFor(card.value, cockpitStore.presence));

// Reset the expanded details when a deliberate pick opens a different item.
const detailsKey = ref(card.value?.key);
watch(
  [() => card.value?.key, () => store.selectionGeneration()],
  ([key, generation], [previous, priorGeneration]) => {
    if (key && key !== previous && generation !== priorGeneration) detailsKey.value = key;
  },
);
</script>


<template>
  <Transition name="entity-card">
    <section v-if="card" ref="cardRoot" id="entity-card" class="entity-card" :aria-label="t('Selected on the map')" :data-layer="card.layerId" :data-kind="card.kind">
      <!-- The hero leads: what the item looks like, then what it does. -->
      <EntityPreview :card="card" :title="shownTitle" :swath-km="swathKm" :position-withheld="locationWithheld">
        <template #placeholder>
          <div class="entity-hero__placeholder" :class="{ 'entity-hero__placeholder--bare': !tiles.length }">
            <UiIcon class="entity-hero__glyph" :name="card.icon" :size="null" />
            <span class="entity-hero__kind">{{ kindLabel }}</span>
          </div>
        </template>
        <template #default>
          <header class="entity-card__head">
            <div class="entity-card__name">
              <CardBack :card="card" />
              <span class="entity-card__kind"><EntityMark :layer="card.layerId" :kind="cardMark" :icon="card.icon" :size="14" /> {{ kindLine }}</span>
              <h3 class="entity-card__title">{{ headTitle }}</h3>
              <span v-if="airportCodes" class="entity-card__codes">{{ airportCodes }}</span>
              <span v-if="subtitle || card.countryCode" class="entity-card__subtitle" :title="subtitle || undefined">
                <OwnerFlag v-if="card.countryCode" :mark="flag" class="entity-card__flag" picture-class="entity-card__flag--picture" />{{ subtitle }}
              </span>
              <!-- A simulated contact's card always says so, in the line's own type, never hidden. -->
              <span v-if="card.simulated" class="entity-card__source-line entity-card__simulated">{{ t('SIM TRACK') }}</span>
              <span v-if="sourceLine" class="entity-card__source-line" :class="`entity-card__source-line--${sourceLine.tone}`">{{ sourceLine.text }}</span>
              <span v-if="card.obscured && position" class="entity-card__source-line entity-card__where">{{ position }}</span>
            </div>
            <UiButton v-if="away && card.moving" class="entity-card__find" data-entity-find :label="t('Find it')" :title="t('Find it')" :disabled="finding === 'finding'" @click="store.locate()"><UiIcon name="my_location" :size="null" /></UiButton>
            <UiCloseButton v-if="!embedded || embeddedClose" class="entity-card__close" glyph="icon" :data-list-back="embeddedClose ? '' : undefined" :label="t('Close card')" :title="t('Close card')" @click="closeCard" />
          </header>

          <div v-if="card.warnings?.length" class="entity-card__warning" role="alert">
            <UiIcon name="warning" :size="null" />
            <span>{{ card.warnings.map((warning, index) => sayWords(card.warningWords?.[index], warning)).join(' · ') }}</span>
          </div>

          <component :is="section.component" v-for="section in hostSectionsAt('head')" :key="section.key" :item="hostItem" />
          <PlaceDetails v-if="isPlace && !contextNeedle" :key="`place:${card.key}`" :card="card" :after="placeAfterEl" />
          <HazardSummary v-if="hazard && !contextNeedle" :model="hazard" part="head" />
          <div v-if="stripTiles.length && !contextNeedle && !hazard" class="entity-card__tiles entity-card__tiles--strip" :style="{ gridTemplateColumns: `repeat(${stripTiles.length}, minmax(0, 1fr))` }">
            <div v-for="tile in stripTiles" :key="tile.field" class="entity-card__tile" :title="[tile.number, tile.unit].filter(Boolean).join(' ')">
              <span>{{ tile.label }}</span>
              <strong>{{ tile.number }}<small v-if="tile.unit">{{ tile.unit }}</small></strong>
            </div>
          </div>
          <!-- Where it goes, above the buttons. With the route chart below, a wide
               card leaves this line to the chart (entity-card.css). -->
          <template v-if="card.route && !contextNeedle">
            <RouteLine
              :class="{ 'entity-card__route--unverified': !card.route.verified, 'entity-card__route--charted': routeChart }"
              :from="card.route.from"
              :to="card.route.to"
              :from-place="card.route.fromAt?.name || ''"
              :to-place="card.route.toAt?.name || ''"
              :share="routeProgress?.share ?? null"
              :label="routeShareLabel"
              :icon="card.icon"
            />
            <p
              v-if="!card.route.verified"
              class="entity-card__route-note"
              :title="t('The scheduled route for this flight number does not match where the plane is; it may be another leg of the same flight.')"
            >
              <UiIcon name="warning" :size="null" />{{ t('Scheduled · unverified: does not match where the plane is') }}
            </p>
          </template>
          <p v-else-if="routeLookup && !contextNeedle" class="entity-card__route" :class="`entity-card__route--${routeLookup}`">
            <span v-if="routeLookup === 'pending'" role="img" :aria-label="t('Loading')">…</span>
            <template v-else>{{ t('Route unknown') }}</template>
          </p>
          <p v-if="destination && !contextNeedle" class="entity-card__destination" :title="destination">
            <strong><UiIcon class="entity-card__destination-arrow" name="arrow_forward" :size="null" /><bdi>{{ destination }}</bdi></strong>
            <small>{{ t('Destination (as reported)') }}</small>
          </p>
          <div ref="actions" class="entity-card__actions" :class="{ 'entity-card__actions--cued': controlsCued }">
            <div :class="backRunId ? 'entity-card__action-row entity-card__action-row--lead' : 'entity-card__lead-slot'">
              <UiButton v-if="leadAction === 'cockpit'" class="entity-card__action entity-card__action--primary entity-card__action--lead" :data-entity-cockpit-entry="card.key" @click="store.cockpit()">
                <UiIcon class="entity-card__ride-badge" :name="rideFace.icon" :size="null" />{{ rideFace.label }}<UiIcon class="entity-card__ride-arrow" name="arrow_forward" :size="null" />
              </UiButton>
              <UiButton v-if="backRunId" class="entity-card__action" data-entity-action="back-to-run" @click="backToRun"><span aria-hidden="true">‹</span> {{ t('Back to the run') }}</UiButton>
            </div>
            <div class="entity-card__action-row entity-card__action-row--joined">
              <UiButton v-if="store.canFollow()" class="entity-card__action" :class="{ 'entity-card__action--primary': leadAction === 'follow' && !store.isFollowing() }" :pressed="Boolean(store.isFollowing())" pressed-class="entity-card__action--on" @click="store.toggleFollow()">
                <UiIcon name="navigation" :size="null" />{{ store.isFollowing() ? t('Following') : t('Follow') }}
              </UiButton>
              <UiButton v-else class="entity-card__action" :class="{ 'entity-card__action--primary': leadAction === 'fly' }" @click="flyTo">
                <UiIcon name="my_location" :size="null" />{{ t('Fly to') }}
              </UiButton>
              <!-- A drawn shape lives in Areas, not Pinned: Edit opens its page there,
                   the one home of its name, colour, Hide, Remove and workflows. -->
              <UiButton v-if="drawnMarkId" class="entity-card__action" data-entity-action="areas" :title="t('Open {name}', { name: shownTitle })" @click="areas.openArea(`drawn:${drawnMarkId}`)">
                <UiIcon name="pentagon" :size="null" />{{ t('Edit') }}
              </UiButton>
              <UiButton v-else class="entity-card__action entity-card__action--pin" :pressed="isPinned" :disabled="pinWaits" pressed-class="entity-card__action--on" :title="isPinned ? t('Unpin from the Pinned tab') : t('Pin to the Pinned tab')" @click="togglePin">
                <UiIcon name="keep" :size="null" />{{ isPinned ? t('Pinned') : t('Pin') }}
              </UiButton>
              <UiButton v-if="cameraDockKey" class="entity-card__action entity-card__action--dock" :pressed="cameraDocked" pressed-class="entity-card__action--on" :title="t('Dock this view bottom right')" @click="toggleCameraDock">
                <UiIcon name="picture_in_picture_alt" :size="null" />{{ cameraDocked ? t('Docked') : t('Dock') }}
              </UiButton>
              <!-- The chat bubble is no Material symbol the page loads, so it stays drawn. -->
              <UiButton class="entity-card__action entity-card__action--ask-icon" :label="t('Ask GEV about {name}', { name: shownTitle })" @click="store.ask(shownTitle)">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" /></svg>
              </UiButton>
            </div>
            <UiButton v-if="imageryHereLabel" class="entity-card__action entity-card__action--imagery" data-imagery-here @click="openImageryHere">
              <UiIcon name="satellite_alt" :size="null" />{{ imageryHereLabel }}
            </UiButton>
            <UiButton v-if="store.canStreetLevel()" class="entity-card__action entity-card__action--street" data-street-photo @click="store.streetLevel()">
              <UiIcon name="streetview" :size="null" />{{ t('Street photo') }}
            </UiButton>
            <!-- A Street photo that opened nothing says why (no key, no imagery near). -->
            <p v-if="store.streetLevelNotice()" class="entity-card__action-notice" role="status">{{ store.streetLevelNotice() }}</p>
          </div>
          <p class="entity-card__fly-note" role="status">{{ flyNote ? flyNote.text ?? t(flyNote) : clearDayText }}</p>
          <div v-if="isPlace && !contextNeedle" ref="placeAfterEl" class="place-details place-details--ordered place-details__after"></div>
          <component :is="section.component" v-for="section in hostSectionsAt('actions')" :key="section.key" :item="hostItem" />
          <HazardSummary v-if="hazard && !contextNeedle" :model="hazard" part="rows" />
          <!-- A wildfire incident's record reads as rows under the actions. -->
          <dl v-if="factRows && gridFacts.length" class="mission-card__rows quake-summary__rows" data-fact-rows>
            <div v-for="fact in gridFacts" :key="fact.field" class="mission-card__row"><dt>{{ factLabel(fact) }}</dt><dd>{{ factValue(fact) }}</dd></div>
          </dl>
          <!-- A camera opened in the view shares Inspect's weather. -->
          <div v-if="embedded && store.inlineWeather" class="entity-card__weather" data-card-weather>
            <ViewWeather v-bind="store.inlineWeather" />
          </div>
          <!-- The rest of the record, folded, right under the actions. -->
          <details v-if="contextNeedle ? gridFacts.length || extraFacts.length : hasMore" :key="`more:${detailsKey}`" class="entity-card__section entity-card__more" :open="!!contextNeedle">
            <summary class="entity-card__more-title">{{ contextNeedle ? t('Matching details') : t('More details') }}</summary>
            <dl class="entity-card__facts">
              <div v-for="fact in (factRows ? [] : gridFacts)" :key="fact.field" class="entity-card__fact" :class="{ 'entity-card__fact--wide': wideFact(fact) }">
                <dt>{{ factLabel(fact) }}</dt>
                <!-- A name as mapped is isolated in its own script's direction. -->
                <dd :title="fact.full ?? factValue(fact)"><bdi v-if="fact.field === 'originalName'">{{ factValue(fact) }}</bdi><template v-else>{{ factValue(fact) }}</template></dd>
              </div>
              <div v-for="fact in extraFacts" :key="`extra:${fact.label}`" class="entity-card__fact">
                <dt>{{ fact.label }}</dt>
                <dd :title="fact.ownerLabel ?? fact.value">
                  <span
                    v-if="fact.ownerLabel && flag?.kind === 'flag'"
                    class="entity-card__flag entity-card__flag--picture"
                    :style="flag.style"
                    aria-hidden="true"
                  ></span><a v-if="fact.link" :href="fact.link.href" target="_blank" rel="noopener noreferrer">{{ fact.value }}</a><template v-else>{{ fact.ownerLabel ?? fact.value }}</template>
                </dd>
              </div>
              <template v-if="!contextNeedle">
                <LocalConditions v-if="showLocal" :lat="card.lat" :lon="card.lon" />
                <div v-if="position && !card.obscured" class="entity-card__fact">
                  <dt>{{ t('Position') }}</dt>
                  <dd :title="position">{{ position }}</dd>
                </div>
                <div v-if="shownSource && !cameraFields.providerInRow" class="entity-card__fact">
                  <dt>{{ t('Data source') }}</dt>
                  <dd :title="shownSource">{{ shownSource }}</dd>
                </div>
              </template>
            </dl>
            <div v-if="!contextNeedle && card.links.length" class="entity-card__links">
              <a v-for="link in card.links" :key="link.kind" :href="link.href" target="_blank" rel="noopener noreferrer">{{ t(link.label) }} ↗</a>
            </div>
          </details>
          <StreetLevelCardControls :photo-id="card.identity?.id || ''" v-if="card.layerId === 'street-level' && !contextNeedle" :provider-id="streetPhoto?.providerId || ''" />

          <template v-if="pinnedLayer">
            <p class="view-context__hint" data-pinned-layer-hint>{{ pinnedLayer.available
              ? t('Turn on {layer} for more context.', { layer: pinnedLayer.name })
              : t('{layer} is unavailable. Showing the saved item.', { layer: pinnedLayer.name }) }}</p>
            <SuggestedLayers v-if="SUGGESTED_LAYERS_SHOWN && pinnedLayer.available && finder.controlsMounted" :layers="[pinnedLayer]" @open="openPinnedLayer" />
            <!-- With suggestions off, the hint still leads to its layer in Data Layers. -->
            <UiButton v-else-if="pinnedLayer.available && finder.controlsMounted" class="view-context__pointer" data-pinned-layer-open @click="openPinnedLayer">
              <UiIcon name="layers" :size="null" />
              <span class="view-context__pointer-text">{{ t('Open Data Layers') }}</span>
            </UiButton>
          </template>


          <ReadingHero v-if="card.reading && !contextNeedle" :reading="card.reading" />

          <p v-if="descriptionShown" class="entity-card__description">{{ card.description }}</p>

          <p v-if="acartiaCredit" class="entity-card__source">
            {{ acartiaCredit }} · {{ t('CC BY 4.0') }}
          </p>
          <div v-if="acartiaCredit || card.observationHref || card.wildlifeViewingGuidance" class="entity-card__attribution-links">
            <a v-if="acartiaCredit" href="https://acartia.io/" target="_blank" rel="noopener noreferrer">{{ t('Acartia') }} ↗</a>
            <a v-if="card.observationHref" :href="card.observationHref" target="_blank" rel="noopener noreferrer">{{ t('iNaturalist') }} ↗</a>
            <a v-if="card.wildlifeViewingGuidance" href="https://www.bewhalewise.org" target="_blank" rel="noopener noreferrer">{{ t('Be Whale Wise') }} ↗</a>
          </div>

          <RouteProfile
            v-if="routeChart && !contextNeedle"
            :from="card.route.from"
            :to="card.route.to"
            :from-place="routePlaces.from"
            :to-place="routePlaces.to"
            :share="routeChart.share"
            :altitude-m="lost ? null : card.altitudeM"
            :eta="routeChart.eta"
          />
          <AltitudeGraph v-if="altitudeTrace" v-show="!contextNeedle" :key="`altitude:${card.key}`" :altitude-m="lost || contextNeedle ? null : card.altitudeM" :on-ground="!lost && !contextNeedle && card.onGround === true" :tick="tick" compact />
          <template v-if="card.kind === 'satellite'">
            <AltitudeGraph v-show="!contextNeedle" :key="`orbit-altitude:${card.key}`" :altitude-m="lost || contextNeedle ? null : card.altitudeM" :tick="tick" unit="km" />
            <AltitudeGraph v-show="!contextNeedle" :key="`orbit-speed:${card.key}`" :altitude-m="lost || contextNeedle ? null : card.speedMps" :tick="tick" unit="km/s" :label="t('Speed')" />
          </template>

          <ItemCharts :active="!contextNeedle" :key="`charts:${card.key}`" :card="card" :tick="tick" :lead="hazard?.lead.value ?? ''" />

          <!-- Satellite cards use the imaging swath when known, or the Nearby radius. -->
          <SpotConditions
            v-if="!locationWithheld && Number.isFinite(card.lat) && Number.isFinite(card.lon) && !(isPlace && fromPin && !card.place?.layer)"
            :key="card.key"
            :lat="card.lat"
            :lon="card.lon"
            :exclude-key="card.key"
            :row-exclude-key="card.place?.missionId ? missionCardKey(card.place.missionId) : ''"
            :own-layer="card.place?.layer || card.layerId"
            :embedded="embedded"
            :approximate="approximatePosition(card)"
            :swath-km="swathKm"
            :settle-km="card.moving ? 25 : 1"
          />

          <!-- Facts only, folded; a search opens it to show what matches.
               Keyed by the item, so every new pick starts folded. -->
          <UiEmpty v-if="contextNeedle && !gridFacts.length && !extraFacts.length && !descriptionShown" class="entity-card__no-match" :title="t('Nothing in this item’s details matches “{text}”.', { text: contextSearchText.trim() })" />
        </template>
      </EntityPreview>
    </section>
  </Transition>
</template>
