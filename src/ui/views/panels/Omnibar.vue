<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, onUpdated, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { getLocale, t, tn, translateKnown } from '../../../i18n/index.js';
import { exclusiveSurfaceActive } from '../../../exclusiveSurfaces.js';
import { airportCanLead, createOmnibar, drawAsked, escapeRegExp, readLine, VILLAGES } from '../../omnibarRows.js';
import { CALLSIGN, RETIRED_PANEL_TARGETS } from '../../omnibarIntent.js';
import { announcePlacePick } from '../../placePick.js';
import { placeIdentity } from '../../placeCard.js';
import { startPanelsCovered, uncoverStartPanels } from '../../coveredStartPanels.js';
import {
  CONTEXT_SHOW_VIEW_EVENT,
  isVisibleDialogElement,
} from '../../contextEvents.js';
import { findAirportByCode, isAirportCode } from '../../../data/airports.js';
import { findMilitaryNames } from '../../../data/militaryNames.js';
import { lookupMatches } from '../../entityLookup.js';
import { FEATURE_GUIDES, layerGuide, layerSettingsGuide, startGuide } from '../../omnibarGuide.js';
import { citiesInRegion, createPlaceSuggester, inExtent, minPlaceChars } from '../../../search/placeSuggestions.js';
import { greatCircleKm } from '../../../geoDistance.js';
import { PHOTON_SETTING } from '../../../search/photonSetting.js';
import { citiesAround, countryName, findPlace, nearestCity, placesNear } from '../../../data/wikidataCities.js';
import { CITY_POIS } from '../../../cityPois.js';
import { useDisplayStore } from '../../stores/display.js';
import { sayWords, useEntityCardStore } from '../../stores/entityCard.js';
import { useGlobeActionsStore } from '../../stores/globeActions.js';
import { useLocationStore } from '../../stores/location.js';
import { useOmnibarStore } from '../../stores/omnibar.js';
import { usePanelChromeStore } from '../../stores/panelChrome.js';
import { useRunsStore } from '../../stores/runs.js';
import { defaultParams } from '../../../workflows/registry.js';
import { workflowRefusal } from '../../omnibarWorkflows.js';
import { namedPlaceScope } from '../../../workflows/placeOutline.js';
import { drawnOption, namedAreaOption, runnableScope, typedCoordinates } from '../../../workflows/placeScope.js';
import UiCloseButton from '../../kit/UiCloseButton.vue';
import { useVoiceStore } from '../../stores/voice.js';
import { worldClock } from '../../../time/worldClock.js';
import {
  clearSpotlight,
  getSpotlightState,
  subscribeSpotlight,
} from '../../../data/spotlight.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import UiKbd from '../../kit/UiKbd.vue';
import { vRootClass } from '../../rail/rootClass.js';

// One field for places, layers and questions. Places run through the location
// controls, layers through the shell's omnibar actions, and anything else can
// go to GEV's typed chat. The mic starts voice, as the dock's button does.
const { controls, runner } = storeToRefs(useOmnibarStore());
// Analysis workflows a line may ask for at a place (omnibarWorkflows.js).
const runsStore = useRunsStore();
const { workflows } = storeToRefs(runsStore);
const entityTitle = (item) => sayWords(item.titleWords, item.title);

// A bundled city in the shape the place chips use, keyed by its Wikidata id
// (namesakes are common). Showing one credits the Wikidata packs (once; the
// shell makes it idempotent).
const asPlace = (city) => {
  controls.value?.creditPlaces?.();
  return { id: city.wikidata, name: city.name, latitude: city.latitude, longitude: city.longitude, state: null, country: countryName(city.country) };
};
/** A chip key for a place: its Wikidata id, else its name and spot. */
const placeKey = (place) => place.id || `${place.name}@${Number(place.latitude).toFixed(3)},${Number(place.longitude).toFixed(3)}`;
const globeActions = useGlobeActionsStore();
const locationStore = useLocationStore();
// The current city's landmarks, its lookup error and who ran the lookup, as
// LocationControls presents them.
const { view: locationView } = storeToRefs(locationStore);
// "here", "this spot": the selected item, else the view.
const HERE = /\b(here|there|this (spot|point|place|location|area)|around it|nearby)\b/i;
const PRESET_CITIES = Object.entries(CITY_POIS).map(([id, city]) => ({
  id,
  name: city.name,
  pois: city.pois,
}));
const voice = useVoiceStore();
const entityCard = useEntityCardStore();

const input = ref(null);
const results = ref(null);
const dismissed = ref(false);
const error = ref('');
const busy = ref(false);
let generation = 0;
// The choice still running (a looked-up item being found in its layer):
// aborted as soon as anything newer happens, so nothing it was waiting for
// takes the selection or the camera afterwards.
let running = null;
let pendingNearSelection = null;
// The key of a row whose layer is still turning on: it says Loading.
const loadingRow = ref(null);
/** Supersede whatever the field was still running. */
function supersede() {
  generation++;
  pendingNearSelection = null;
  loadingRow.value = null;
  running?.abort();
  running = null;
}
let stopGuide;
// A search's error shows under the line it was for: one that fails after
// the line was edited says nothing under the new text.
const searchedFor = ref(null);
const searchError = computed(() =>
  locationView.value?.searchOrigin === 'omnibar' && searchedFor.value === query.value ? locationView.value.searchError : '',
);
const feedback = computed(() => error.value || searchError.value);
const voiceOn = computed(() => voice.view?.root?.assistantMode === 'voice');
// Voice taking over supersedes whatever the field was still running: a plan
// waiting on its flight changes nothing afterwards.
watch(voiceOn, (active) => {
  if (!active) return;
  supersede();
  busy.value = false;
});
const assistantOpen = computed(() => voice.view?.root?.chatOpen || voice.view?.voicePanel?.hidden === false);
watch(feedback, (message) => {
  if (message && results.value) results.value.scrollTop = 0;
}, { flush: 'post' });
const query = ref('');
const focused = ref(false);
// The row Enter picks. Until the arrow keys choose one it is the default
// (see defaultRow), so it follows the list as suggestions arrive. A chosen
// row is kept by its key, so rows arriving above it do not move the choice;
// if it goes away, the default comes back. The pointer never chooses one.
const navigated = ref(false);
const chosenKey = ref(null);
const active = computed({
  get() {
    if (navigated.value && chosenKey.value !== null) {
      const index = items.value.findIndex((item) => item.key === chosenKey.value);
      if (index !== -1) return index;
    }
    return defaultRow.value;
  },
  set(index) {
    chosenKey.value = items.value[index]?.key ?? null;
    navigated.value = chosenKey.value !== null;
  },
});
// The arrow keys can also walk the first row: Up from the top suggestion
// (or Down past the last) moves into the strip, Left and Right step through
// its chips, Enter picks one, and Down goes back to the list.
const inStrip = ref(false);
const chipIndex = ref(0);
const stripChips = ref(null);
// The layers are read again when the field gains focus and after a choice
// (which may switch one), not on every keystroke.
const layerRevision = ref(0);


// Real places as you type, from the same keyless geocoder the place search
// uses (Photon); PHOTON_URL set empty turns it off here too.
const suggester = createPlaceSuggester(
  PHOTON_SETTING === undefined ? {} : { endpoint: PHOTON_SETTING || null },
);

// The one reader of typed lines (src/ui/omnibarRows.js), built afresh when
// the layers are read again: rows, the Enter default, what may go to the
// place service and count requests all come from it.
const reader = computed(() => {
  void layerRevision.value;
  return createOmnibar({ layers: controls.value?.layers() || [], isEntity, entityTitle });
});

/** Whether the text names something loaded on the map ("ISS"), to follow. */
function isEntity(text) {
  const wanted = String(text || '').toLowerCase();
  return Boolean(wanted) && entityCard.search(text, { limit: 3 }).some((found) => found.title.toLowerCase() === wanted);
}

const places = ref([]);
const placesFor = ref('');
// True when the last lookup failed (place service down), not when it found nothing.
const placesFailed = ref(false);
const nearRequest = computed(() => reader.value.countNearRequest(query.value));
const nearSelection = ref(null);
let placesAbort = null;
let placesTimer = null;
watch([query, voiceOn], ([value]) => {
  const text = value.trim();
  clearTimeout(placesTimer);
  placesAbort?.abort();
  // Only text that may name a place goes to the place service, and only the
  // part that names it: never a question, a sentence, a command, a
  // switch, coordinates or an aircraft code (see placeQuery); a count
  // question sends its place, never coordinates, a callsign or "me".
  // Nothing is looked up for a field hidden under voice.
  const near = nearRequest.value;
  const asked = !voiceOn.value && (suggester.enabled || near) ? reader.value.placeQuery(text) : null;
  if (!asked) {
    places.value = [];
    placesFor.value = '';
    placesFailed.value = false;
    return;
  }
  placesTimer = setTimeout(async () => {
    const controller = new AbortController();
    placesAbort = controller;
    try {
      const found = await suggester.suggest(asked, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      // When Photon gives nothing (off, paused or no match), the bundled place
      // index tries the name. It ignores some comma qualifiers, so a comma name
      // is Photon's alone.
      const local = near && !found.length && !asked.includes(',')
        ? await findPlace(asked).catch(() => null) : null;
      if (controller.signal.aborted) return;
      places.value = local ? [{ ...asPlace(local), types: ['locality'] }] : found.slice(0, 3);
      placesFailed.value = !local && !found.length && Boolean(near) && suggester.paused();
      placesFor.value = text;
    } catch {
      if (!controller.signal.aborted) {
        places.value = [];
        placesFailed.value = true;
        placesFor.value = text;
      }
    }
  }, 220);
});
onBeforeUnmount(() => {
  clearTimeout(placesTimer);
  placesAbort?.abort();
});

// The airport a line is exactly the code of ("SFO"), from the bundled pack:
// nothing leaves the app for it.
const codeAirport = ref({ for: '', airport: null });
// The lookup still running for the line, if any: the first code of a
// session waits on the pack, and Enter waits for it rather than taking the
// row that was the default before the airport's row arrived.
let codeLookup = null;
let pendingAirportEnter = null;
// Give a cold bundled lookup a short head start before using the visible default.
const AIRPORT_ENTER_WAIT_MS = 250;
watch(query, async (value) => {
  const text = value.trim();
  if (!isAirportCode(text)) {
    codeAirport.value = { for: '', airport: null };
    codeLookup = null;
    return;
  }
  const lookup = findAirportByCode(text).catch(() => null);
  codeLookup = lookup;
  const airport = await lookup;
  if (codeLookup === lookup) codeLookup = null;
  if (query.value.trim() === text) codeAirport.value = { for: text, airport };
});

// Bundled named mapped installations (osm_military_names/names.json), looked
// up locally with no network API calls whenever the layer is registered.
const bundledInstallations = ref({ for: '', items: [] });
let installationsLookup = null;
const INSTALLATION_ENTER_WAIT_MS = 250;
watch([query, voiceOn], async ([value]) => {
  const text = value.trim();
  const hasLayer = Boolean(
    controls.value?.layers?.().some((layer) => layer.id === 'military-installations'),
  );
  const needle = !voiceOn.value && hasLayer ? reader.value.lookupQuery(text) : null;
  if (!needle || needle.length < 3) {
    bundledInstallations.value = { for: '', items: [] };
    installationsLookup = null;
    return;
  }
  const lookup = findMilitaryNames(needle, { limit: 4 })
    .then((hits) =>
      hits.map((record) => ({
        kind: 'installation',
        id: record.id,
        name: record.name,
        lat: record.latitude,
        lon: record.longitude,
        bbox: record.bbox,
        layerId: 'military-installations',
        distinct: record.distinct,
      })),
    )
    .catch(() => []);
  installationsLookup = lookup;
  const items = await lookup;
  if (installationsLookup === lookup) installationsLookup = null;
  if (query.value.trim() === text)
    bundledInstallations.value = { for: text, items: lookupMatches(items) };
});

// Things anywhere, from the host's lookup when it gives one (the
// `entityLookup` option, src/app/controls.js), asked with the typed line once
// typing pauses: only a bare name, code or number (lookupQuery in
// omnibarRows.js), never while voice has the field. An edit or closing the
// field aborts the request.
const found = ref([]);
const foundFor = ref('');
let foundAbort = null;
let foundTimer = null;
// Settles when the lookup of the line typed answers, fails or gives way to
// an edit: what Enter waits on for a code (see enterAfterLookup).
let foundPending = null;
let foundSettle = null;
/** Whether the line goes to the host's lookup. */
const asksHost = (text) => typeof controls.value?.lookupEntities === 'function' && !voiceOn.value && Boolean(reader.value.lookupQuery(text));
watch(query, (value) => {
  const text = value.trim();
  clearTimeout(foundTimer);
  foundAbort?.abort();
  foundAbort = null;
  foundSettle?.();
  foundSettle = null;
  foundPending = null;
  if (!asksHost(text)) {
    found.value = [];
    foundFor.value = '';
    return;
  }
  let settle;
  foundPending = new Promise((resolve) => (settle = resolve));
  foundSettle = settle;
  foundTimer = setTimeout(async () => {
    const controller = new AbortController();
    foundAbort = controller;
    try {
      // A clock held in the past asks for things as they were then.
      const at = worldClock.isLive() ? undefined : Math.round(worldClock.now());
      const answer = await controls.value.lookupEntities({ text, at, signal: controller.signal });
      if (controller.signal.aborted) return;
      found.value = lookupMatches(answer);
      foundFor.value = text;
    } catch {
      if (!controller.signal.aborted) found.value = [];
    } finally {
      settle();
    }
  }, 250);
});
onBeforeUnmount(() => {
  clearTimeout(foundTimer);
  foundAbort?.abort();
  foundSettle?.();
});

/** The longest Enter waits for the lookup of a code typed (see enterAfterLookup). */
const LOOKUP_ENTER_WAIT_MS = 3000;
/**
 * Whether Enter waits for the host's lookup before running a row: the line
 * is a callsign, flight number or tail number ("BA117", "N26909") whose
 * lookup has yet to answer, and no row was chosen with the keyboard. Only
 * the lookup can say what such a line is.
 */
function waitsForLookup() {
  const text = query.value.trim();
  return (
    !navigated.value &&
    foundPending !== null &&
    foundFor.value !== text &&
    CALLSIGN.test(text.replace(/\s+/g, ''))
  );
}
/** Enter on a code: runs the default row once the lookup answers (or after
 *  LOOKUP_ENTER_WAIT_MS), unless the line changed meanwhile. */
async function enterAfterLookup() {
  const text = query.value.trim();
  const pending = foundPending;
  busy.value = true;
  let timer;
  await Promise.race([pending, new Promise((resolve) => (timer = setTimeout(resolve, LOOKUP_ENTER_WAIT_MS)))]);
  clearTimeout(timer);
  // An edit cleared busy and stands; a closed field runs nothing.
  if (query.value.trim() !== text) return;
  busy.value = false;
  if (!open.value) return;
  await nextTick();
  if (query.value.trim() === text && !navigated.value) choose(items.value[active.value], { viaKey: true });
}

// ── Place strip ──────────────────────────────────────────────────────
// When the text names a place, a row of chips under the field offers
// somewhere in it: a preset city's landmarks, the cities of a state or
// country, and places you picked there before. The rows below keep the rest
// of the line ("tokyo traffic") for layers and GEV.
const RECENT_KEY = 'gev:omnibar:recent-places';
const REGION_TYPES = new Set(['state', 'country', 'province', 'region', 'state_district', 'county']);
const recentRevision = ref(0);

function readRecent() {
  void recentRevision.value;
  try {
    const list = JSON.parse(globalThis.localStorage?.getItem(RECENT_KEY) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/**
 * What frames a looked-up place at its own scale when flown to: its kind and
 * extent, as fly_to_location reads them. Typed coordinates have neither.
 */
function framingOf({ types, extent } = {}) {
  if (!Array.isArray(types)) return {};
  return { placeTypes: types, ...(Array.isArray(extent) && { extent }) };
}

/**
 * Keep a place you went to, newest first, for the strip, with where its
 * name came from (`photon`: OpenStreetMap data, `wikidata`: the bundled
 * packs), so its chip later shows that credit.
 */
function rememberPlace({ id, name, latitude, longitude, placeTypes, extent, source, airport }) {
  if (!name || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
  try {
    const list = readRecent().filter((place) => placeKey(place) !== placeKey({ id, name, latitude, longitude }));
    list.unshift({ ...(id && { id }), name, latitude, longitude, ...framingOf({ types: placeTypes, extent }), ...(source && { source }), ...(typeof airport === 'string' && airport && { airport }) });
    globalThis.localStorage?.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 20)));
    recentRevision.value++;
  } catch {
    // Without storage the strip simply has no recent places.
  }
}

/** A preset city named in the text, or begun as its only word ("tok"). */
function presetCityIn(text) {
  const low = text.toLowerCase();
  const single = /^\p{L}{3,}$/u.test(low);
  return (
    PRESET_CITIES.find((city) =>
      new RegExp(`(^|[^\\p{L}])${escapeRegExp(city.name.toLowerCase())}($|[^\\p{L}])`, 'u').test(low),
    ) ||
    (single ? PRESET_CITIES.find((city) => city.name.toLowerCase().startsWith(low)) : null)
  );
}

const inside = (extent, place) => Array.isArray(extent) && inExtent(extent, place);

const kmBetween = (a, b) =>
  greatCircleKm({ lat: a.latitude, lon: a.longitude }, { lat: b.latitude, lon: b.longitude });

/** The place the text is about: a preset city, or the best looked-up place. */
const stripPlace = computed(() => {
  const text = readLine(query.value);
  if (nearRequest.value || text.length < minPlaceChars(text) || text.startsWith('>')) return null;
  const preset = presetCityIn(text);
  if (preset) {
    const [first] = preset.pois;
    return { kind: 'preset', name: preset.name, city: preset, latitude: first.lat, longitude: first.lon };
  }
  const [best] = placesFor.value === query.value.trim() ? places.value : [];
  if (!best) return null;
  return {
    kind: REGION_TYPES.has(best.type) ? 'region' : 'place',
    type: best.type,
    name: best.name,
    latitude: best.latitude,
    longitude: best.longitude,
    extent: best.extent,
    countryCode: best.countryCode,
  };
});

// The cities of a state or country, looked up once it is the strip's place.
const regionCities = ref([]);
const regionCitiesFor = ref('');
watch(stripPlace, async (place) => {
  if (place?.kind !== 'region') return;
  const key = `${place.name}|${place.latitude}|${place.longitude}`;
  if (regionCitiesFor.value === key) return;
  regionCitiesFor.value = key;
  regionCities.value = [];
  const span = Array.isArray(place.extent)
    ? kmBetween(
        { latitude: place.extent[1], longitude: place.extent[0] },
        { latitude: place.extent[3], longitude: place.extent[2] },
      ) / 2
    : 300;
  try {
    // The most populous cities from the bundled pack that lie inside the
    // region's extent and in its country (by ISO code): Texas lists no
    // Mexican city, however close.
    const around = await citiesAround({
      latitude: place.latitude,
      longitude: place.longitude,
      radiusKm: Math.round(Math.min(2500, Math.max(50, span))),
      limit: 400,
    });
    if (regionCitiesFor.value !== key) return;
    regionCities.value = citiesInRegion(around, place).slice(0, 12).map(asPlace);
  } catch {
    // No cities, no chips for them.
  }
});

// The list is read only while it can show: a blurred or dismissed field
// keeps its text but builds no rows, strip or counts, so a layer that bumps
// layerRevision (a Radio volume drag, a feed poll) searches nothing. Voice
// is left out on purpose: noCommand reads the rows while voice is on.
const listActive = computed(() => focused.value && !dismissed.value);

const strip = computed(() => {
  if (!listActive.value) return null;
  const asked = query.value.trim();
  if (asked && countQuery.value) {
    const counted = countQuery.value;
    return {
      title: tn(counted.count, '{what} in {place}: {count} item', '{what} in {place}: {count} items', { what: counted.what, place: counted.placeName }),
      chips: counted.items.map((item) => ({ key: `count:${item.key}`, kind: 'entity', icon: item.icon, identity: item.identity, name: entityTitle(item) })),
    };
  }
  if (!asked && !selected.value) {
    const groups = entityCard.inView({ perLayer: 2, viewport: true });
    const chips = groups
      .flatMap((group) => group.items.map((item) => ({ ...item, icon: group.icon })))
      .sort((a, b) => a.distanceKm - b.distanceKm)
      .slice(0, 6)
      .map((item) => ({ key: `inview:${item.key}`, kind: 'entity', icon: item.icon, identity: item.identity, name: entityTitle(item) }));
    const total = groups.reduce((sum, group) => sum + group.count, 0);
    return chips.length ? { title: tn(total, '{count} item in view', '{count} items in view'), chips } : null;
  }
  if (!asked && selected.value) {
    // The selection itself leads, highlighted; what is near it follows.
    const current = selected.value;
    const { same = [], other = [] } = selectedNearby.value || {};
    const chips = [
      { key: `sel:${current.key}`, kind: 'entity', icon: current.icon, identity: current.identity, name: entityTitle(current), pressed: true },
      ...[...same.slice(0, 5), ...other].map((item) => ({
        key: `sel-near:${item.key}`,
        kind: 'entity',
        icon: item.icon,
        identity: item.identity,
        name: entityTitle(item),
      })),
      ...selectedPlaces.value.map((place) => ({ key: `sel-place:${placeKey(place)}`, kind: 'place', icon: 'location_city', ...place })),
    ];
    return { title: t('Selected · near {name}', { name: entityTitle(current) }), chips };
  }
  if (villagesAsked.value && villages.value?.asked === villagesAsked.value && villages.value.places.length) {
    return {
      title: t('Near {name}', { name: villages.value.name }),
      chips: villages.value.places.map((place) => ({ key: `village:${placeKey(place)}`, kind: 'place', icon: 'location_city', ...place })),
    };
  }
  if (drawAsked(asked)) {
    const on = drawView.value?.active;
    const shape = drawView.value?.shape;
    return {
      title: t('Draw'),
      chips: [
        { key: 'draw:area', kind: 'draw', shape: 'area', icon: 'pentagon', name: t('Area'), pressed: on && shape === 'area' },
        { key: 'draw:line', kind: 'draw', shape: 'line', icon: 'timeline', name: t('Line'), pressed: on && shape === 'line' },
        { key: 'draw:pin', kind: 'draw', shape: 'pin', icon: 'location_on', name: t('Point'), pressed: on && shape === 'pin' },
        ...(on ? [{ key: 'draw:stop', kind: 'draw-stop', icon: 'close', name: t('Stop drawing') }] : []),
      ],
    };
  }
  const place = stripPlace.value;
  if (!place) return null;
  const near = (item) =>
    place.extent ? inside(place.extent, item) : kmBetween(place, item) < 40;
  const recent = readRecent()
    .filter(near)
    .slice(0, 4)
    // A place kept before sources were recorded: a Wikidata id means the
    // bundled packs, anything else may be OpenStreetMap data from Photon.
    .map((item) => ({ key: `recent:${placeKey(item)}`, kind: 'place', icon: 'history', ...item, source: item.source || (item.id ? 'wikidata' : 'photon') }));
  let chips = [];
  let title = '';
  if (place.kind === 'preset') {
    title = t('{place} · landmarks', { place: place.name });
    chips = place.city.pois.map((poi, index) => ({
      key: `landmark:${place.city.id}:${index}`,
      kind: 'landmark',
      icon: 'location_on',
      cityId: place.city.id,
      index,
      name: poi.name,
      latitude: poi.lat,
      longitude: poi.lon,
    }));
  } else if (place.kind === 'region') {
    title = t('In {place}', { place: place.name });
    const presets = PRESET_CITIES.filter((city) => inside(place.extent, { latitude: city.pois[0].lat, longitude: city.pois[0].lon }))
      .map((city) => ({ key: `city:${city.id}`, kind: 'city', icon: 'star', cityId: city.id, name: city.name, latitude: city.pois[0].lat, longitude: city.pois[0].lon }));
    chips = [
      ...presets,
      ...regionCities.value
        .filter((city) => !presets.some((preset) => preset.name === city.name))
        .slice(0, 10)
        .map((city) => ({ key: `around:${placeKey(city)}`, kind: 'place', icon: 'location_city', ...city })),
    ];
  } else {
    title = t('Near {place}', { place: place.name });
  }
  // One chip per place: a recent pick and the same city from the pack are
  // one place, two namesakes are two.
  const seen = new Set();
  const all = [...recent, ...chips].filter((chip) => {
    const same = chip.kind === 'place' || chip.kind === 'city' ? `${chip.name}@${Math.round(chip.latitude * 20)},${Math.round(chip.longitude * 20)}` : chip.key;
    if (seen.has(same)) return false;
    seen.add(same);
    return true;
  });
  return all.length ? { title, chips: all } : null;
});

/**
 * Fly to a place by its coordinates, as a looked-up place row does. Only the
 * coordinates go: with its name, "Paris, Texas" would fly to the city
 * preset Paris.
 */
async function goTo({ latitude, longitude, placeTypes, extent }) {
  if (runner.value) return settled(await runner.value('fly_to_location', { latitude, longitude, ...framingOf({ types: placeTypes, extent }) }));
  const location = locationStore.controls;
  if (!location || location.destroyed) throw new Error();
  searchedFor.value = query.value;
  return (await location.search(`${latitude}, ${longitude}`)) === true;
}

function ownsPlaceChoice(current, selection) {
  return current === generation && entityCard.selectionGeneration() === selection;
}

function publishPlaceChoice(place, current, selection) {
  announcePlacePick({ ...place, isCurrent: () => ownsPlaceChoice(current, selection) });
}

function openEntityChoice(identity) {
  if (identity.layerId === 'cctv' || identity.layerId === 'street-level')
    return entityCard.open(identity);
  return entityCard.select(identity, { fly: true });
}

function chooseChip(chip, { viaKey = false } = {}) {
  if (exclusiveSurfaceActive()) return;
  supersede();
  busy.value = false;
  // A chip is a new request: the last one's error goes.
  error.value = '';
  locationStore.controls?.editSearch();
  if (chip.kind === 'entity') {
    openEntityChoice(chip.identity);
    reset({ blur: !keepsFocus(viaKey) });
    return;
  }
  if (chip.kind === 'draw') {
    // Turn drawing on with that shape; the hint in Tools explains the rest.
    if (!drawView.value?.active) display.act('toggleDraw');
    display.act('setDrawShape', chip.shape);
    reset();
    return;
  }
  if (chip.kind === 'draw-stop') {
    if (drawView.value?.active) display.act('toggleDraw');
    reset();
    return;
  }
  let deferredPoi = false;
  // The city whose landmarks are open would only fold them: it is flown to.
  if (chip.kind === 'city' && locationView.value?.poiCity === chip.cityId && runner.value)
    // This chip announces the card itself.
    void runner.value('fly_to_location', { locationId: chip.cityId, waitForArrival: true });
  else if (chip.kind === 'city') locationStore.controls?.chooseCity(chip.cityId);
  else if (chip.kind === 'landmark') {
    if (locationView.value?.poiCity === chip.cityId) locationStore.controls?.choosePoi(chip.index);
    else {
      locationStore.controls?.chooseCity(chip.cityId);
      deferredPoi = chip.index > 0;
    }
  }
  // Preset cities and landmarks are the app's own data, not Photon's.
  rememberPlace(chip.kind === 'city' || chip.kind === 'landmark' ? { ...chip, source: 'preset' } : chip);
  reset({ blur: !keepsFocus(viaKey) });
  // A place picked opens its card in Context (placePick.js).
  const picked = { name: chip.name, latitude: chip.latitude, longitude: chip.longitude, ...(chip.airport && { airport: chip.airport }) };
  const current = generation;
  const selection = entityCard.selectionGeneration();
  if (deferredPoi) {
    setTimeout(() => {
      if (!ownsPlaceChoice(current, selection) || locationView.value?.poiCity !== chip.cityId) return;
      locationStore.controls?.choosePoi(chip.index);
      publishPlaceChoice(picked, current, selection);
    }, 0);
    return;
  }
  if (chip.kind === 'city' || chip.kind === 'landmark') return publishPlaceChoice(picked, current, selection);
  // A refused flight shows its error under the field, as a row's does.
  goTo(chip).then((ok) => {
    if (ok && ownsPlaceChoice(current, selection)) publishPlaceChoice({ ...picked, framed: true }, current, selection);
  }).catch((failure) => {
    if (current === generation)
      error.value = failure?.reason
        ? t('Unable to complete this action: {reason}', { reason: failure.reason })
        : t('Unable to complete this action. Please try again.');
  });
}

/** A vertical wheel scrolls the strip sideways. */
function onStripWheel(event) {
  if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
  event.currentTarget.scrollLeft += event.deltaY;
  event.preventDefault();
}

// ── Tools by name ────────────────────────────────────────────────────
// "draw" (or the start of it) offers the draw shapes in the strip and a row
// that opens Draw's options in Tools.
const display = useDisplayStore();
const { draw: drawView } = storeToRefs(display);

// What is selected in Context, which an empty field offers actions for.
const { card: selected } = storeToRefs(entityCard);
const selectedNearby = computed(() => !query.value.trim() && focused.value ? entityCard.nearbySelected() : null);

// ── Count and filter ─────────────────────────────────────────────────
// A count over an area ("flights over Texas"): a country, state or city beats
// a building that merely has the name in it.
const AREA_TYPES = ['country', 'state', 'province', 'region', 'county', 'city', 'town'];
// Places whose own name labels a count; any other result (a building, a
// shop) is labelled with the words typed.
const NAMED_PLACE_TYPES = [...AREA_TYPES, 'village', 'hamlet', 'suburb', 'neighbourhood', 'quarter', 'district', 'borough', 'locality', 'island'];
function bestAreaPlace(text) {
  const found = placesFor.value === text ? places.value : [];
  return found.find((place) => AREA_TYPES.includes(place.type)) || found[0];
}
// Joining words a result's name may share with any typed tail.
const JOINING_WORDS = new Set(['the', 'a', 'an', 'in', 'on', 'at', 'of', 'to', 'from', 'with', 'and', 'or', 'for', 'by', 'near', 'over', 'around', 'above', 'during']);
// Short forms a typed name and a place's name may spell either way.
const SAME_WORD = { mt: 'mount', st: 'saint', ft: 'fort' };
// Articles that open a foreign name ("La Sagrada Familia"): never its head word.
const LEADING_ARTICLES = new Set(['la', 'le', 'les', 'el', 'al', 'il', 'der', 'die', 'das']);
const nameWords = (name) =>
  String(name || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
    .split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 2 && !JOINING_WORDS.has(word))
    .map((word) => SAME_WORD[word] || word);
/** The first result that is a place, or whose name has the typed place's first word other than a joining word: a restaurant "Rush Hour" for "Austin at rush hour", an artwork "Garden of Eden" for "Isle of Wight" is not the place. Mt/St/Ft match Mount/Saint/Fort, and a leading foreign article ("La", "Les") is not the head. */
function nearPlace(text, typed) {
  const found = placesFor.value === text ? places.value : [];
  const head = nameWords(typed).find((word) => !LEADING_ARTICLES.has(word));
  return found.find((place) => {
    if (!place.type || NAMED_PLACE_TYPES.includes(place.type)) return true;
    return Boolean(head) && nameWords(place.name).includes(head);
  });
}

// "how many X near Y": 'ready' until Enter selects Y in Context, then the count around it.
const nearCount = computed(() => {
  const request = nearRequest.value;
  if (!request?.place) return null;
  const text = query.value.trim();
  const found = request.point
    ? { name: request.place, latitude: request.point.lat, longitude: request.point.lon }
    : nearPlace(text, request.place);
  if (!found)
    return { state: placesFor.value === text ? (placesFailed.value ? 'unavailable' : 'missing') : 'loading' };
  const place = found.type && !NAMED_PLACE_TYPES.includes(found.type) ? { ...found, name: request.place } : found;
  const selection = nearSelection.value;
  if (selection?.text !== text || selection.generation !== entityCard.selectionGeneration())
    return { state: 'ready', place };
  // Counted only while the list can show it (the watch below reads only the
  // states above, and chooses only from an open list).
  if (!listActive.value) return null;
  void entityCard.layerRevision;
  void layerRevision.value;
  const records = entityCard.allLayers();
  const read = (layer) => records.find(({ id }) => id === layer.id)?.enabled === false
    ? { state: 'off' }
    : entityCard.countNear(layer.id, { minFrpExclusive: request.minFrp });
  if (request.layers) return {
    place,
    results: request.layers.map((layer) => ({ layer, result: read(layer) })),
  };
  return { ...read(request.layer), place };
});

// "flights over Texas", "quakes above M5 in Japan": with that layer on, how
// many of its items are in the place (and pass the filter), the nearest of
// them in the strip, and a row that goes there.
// A magnitude floor ("above M5") is read for earthquakes only.
const countQuery = computed(() => {
  if (!listActive.value) return null;
  const text = query.value.trim();
  const asked = reader.value.countRequest(text);
  if (!asked) return null;
  const { layer, minMagnitude: minMag } = asked;
  const best = bestAreaPlace(text);
  if (!best) return null;
  const rect = Array.isArray(best.extent)
    ? { west: best.extent[0], north: best.extent[1], east: best.extent[2], south: best.extent[3] }
    : null;
  const found = entityCard.matchesIn(layer.id, {
    center: { lat: best.latitude, lon: best.longitude },
    rect,
    radiusKm: 60,
    test: minMag === null ? undefined : (record) => Number(record.magnitude ?? record.mag) >= minMag,
    limit: 8,
  });
  if (!found) return null;
  const what = minMag === null ? layer.shown : t('{layer} M{mag}+', { layer: layer.shown, mag: minMag });
  return { ...found, what, placeName: best.name, place: { ...best, source: 'photon' }, layer };
});

// ── Empty field ──────────────────────────────────────────────────────
// With nothing typed or selected: what the view shows. "What's here?" asks
// GEV about it, the strip lists the nearest things in view, and the most
// used layers that are off can be turned on here.
const viewPlace = ref(null);
let viewPlaceFor = '';
watch(
  () => (focused.value && !query.value.trim() ? entityCard.view : null),
  async (view) => {
    if (!view) return;
    const key = `${view.center.lat.toFixed(2)},${view.center.lon.toFixed(2)}`;
    if (key === viewPlaceFor) return;
    viewPlaceFor = key;
    try {
      const city = await nearestCity(view.center.lat, view.center.lon);
      if (viewPlaceFor === key) viewPlace.value = city ? asPlace(city) : null;
    } catch {
      if (viewPlaceFor === key) viewPlace.value = null;
    }
  },
);

// The rows for what is typed, and the one Enter runs before any is chosen
// with the keyboard (-1 for none): one call into the reader.
const built = computed(() => {
  if (!listActive.value) return { rows: [], defaultIndex: -1 };
  const text = query.value.trim();
  const card = selected.value;
  void entityCard.layerRevision;
  const hostFound = foundFor.value === text ? found.value : [];
  const installationFound =
    bundledInstallations.value.for === text ? bundledInstallations.value.items : [];
  return reader.value.rows(text, {
    places: placesFor.value === text ? places.value : [],
    airport: codeAirport.value.for === text ? codeAirport.value.airport : null,
    found:
      hostFound.length && installationFound.length
        ? [...hostFound, ...installationFound]
        : hostFound.length
          ? hostFound
          : installationFound,
    entities: (needle, options) => entityCard.search(needle, options),
    selection: card
      ? { title: card.title, layerName: card.layerName, canFollow: entityCard.canFollow(), canCockpit: entityCard.canCockpit() }
      : null,
    viewPlace: viewPlace.value,
    counted: text ? countQuery.value : null,
    nearCount: nearCount.value,
    newsReport: () => entityCard.layerModule('news')?.getSelectedFeedCard?.(),
    hasHotspot: (id) => entityCard.layerModule('news')?.hasHotspot?.(id) ?? null,
    workflows: workflows.value,
  });
});
const items = computed(() => built.value.rows);
// The count answer, read out once per change of what it says: the rows
// themselves change their label on every feed poll.
const countAnnouncement = ref('');
let countAnnounced = '';
watch(items, (rows) => {
  // A closed list keeps what was said, so focusing again says nothing new.
  if (!listActive.value) return;
  const counts = rows.filter((item) => item.key.startsWith('count-near'));
  const key = counts
    .map((item) => `${item.kind === 'count-near-open' && !item.needsCoverage ? `${item.key}:count` : `${item.key}:${item.label}`}:${item.where?.name ?? ''}`)
    .join('|');
  if (key === countAnnounced) return;
  countAnnounced = key;
  countAnnouncement.value = counts.map((item) => item.label).join('. ');
});
watch(nearCount, (answer) => {
  if (!pendingNearSelection || answer?.state === 'loading') return;
  const selection = pendingNearSelection;
  pendingNearSelection = null;
  if (answer?.state === 'ready' && entityCard.selectionGeneration() === selection.generation &&
      open.value && !exclusiveSurfaceActive())
    void choose(items.value[0], { viaKey: selection.viaKey });
});

// Named places under the selected item, for its strip. The spot is rounded
// (about 10 km) so a moving aircraft asks again only once it has moved on.
const selectedPlaces = ref([]);
let selectedPlacesFor = '';
watch(
  () => (focused.value && !query.value.trim() ? selected.value : null),
  async (current) => {
    if (!current || !Number.isFinite(current.lat) || !Number.isFinite(current.lon)) {
      if (!current) return;
      selectedPlacesFor = '';
      selectedPlaces.value = [];
      return;
    }
    const key = `${current.key}|${current.lat.toFixed(1)},${current.lon.toFixed(1)}`;
    if (selectedPlacesFor === key) return;
    if (!selectedPlacesFor.startsWith(`${current.key}|`)) selectedPlaces.value = [];
    selectedPlacesFor = key;
    try {
      const found = await placesNear({ latitude: current.lat, longitude: current.lon, radiusKm: 12, limit: 4 });
      if (selectedPlacesFor === key) selectedPlaces.value = found.map(asPlace);
    } catch {
      // No places nearby, no chips for them.
    }
  },
);

// "villages near Manor", "towns around here": the named places around a
// city from the bundled pack (or a smaller place near the view), the selected
// item or the view.
const villagesAsked = computed(() => VILLAGES.exec(readLine(query.value))?.[1]?.trim() || '');
const villages = ref(null);
async function villagesOrigin(where) {
  if (HERE.test(where) || /^(me|it|this|that)$/i.test(where)) {
    const current = selected.value;
    if (Number.isFinite(current?.lat) && Number.isFinite(current?.lon)) return { name: current.title, latitude: current.lat, longitude: current.lon };
    const center = entityCard.view?.center;
    return center ? { name: viewPlace.value?.name || t('This view'), latitude: center.lat, longitude: center.lon } : null;
  }
  const center = entityCard.view?.center;
  return findPlace(where, { includeSmallPlaces: true, near: center ? { latitude: center.lat, longitude: center.lon } : null });
}
// Looked up once typing pauses, not on every keystroke.
let villagesTimer = null;
onBeforeUnmount(() => clearTimeout(villagesTimer));
watch(
  () => (focused.value ? villagesAsked.value : ''),
  (asked) => {
    clearTimeout(villagesTimer);
    // "around here" and "near it" move with the view and the selection, so
    // they are looked up again; a named place is the same place.
    const relative = HERE.test(asked) || /^(me|it|this|that)$/i.test(asked);
    if (!asked || (villages.value?.asked === asked && !relative)) return;
    villagesTimer = setTimeout(() => void findVillages(asked), 250);
  },
);
async function findVillages(asked) {
    if (villagesAsked.value !== asked) return;
    try {
      const origin = await villagesOrigin(asked);
      if (!origin || villagesAsked.value !== asked) return;
      const found = await placesNear({ latitude: origin.latitude, longitude: origin.longitude, radiusKm: 20, limit: 11 });
      if (villagesAsked.value !== asked) return;
      villages.value = {
        asked,
        name: origin.name,
        places: found.filter((place) => (origin.wikidata ? place.wikidata !== origin.wikidata : place.name !== origin.name)).slice(0, 10).map(asPlace),
      };
    } catch {
      // No places found, no strip for them.
    }
}

/** Open Tools and bring Draw's options into view. */
function openDrawOptions() {
  if (!togglePanel({ action: 'open', side: 'left', item: 'utilities-panel' })) throw new ActionFailed();
  setTimeout(() => {
    globalThis.document
      ?.getElementById('draw-group')
      ?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, 250);
}

/** The row Enter picks before any is chosen with the keyboard, or -1. */
const defaultRow = computed(() => built.value.defaultIndex);

// While voice is on the list gives way to the waveform: it is not open, and
// Enter runs nothing.
const open = computed(() => listActive.value && !voiceOn.value && (items.value.length > 0 || Boolean(strip.value)));

// Recent chips from the bundled packs credit Wikidata.
watch(
  () => open.value && Boolean(strip.value?.chips.some((chip) => chip.source === 'wikidata')),
  (shown) => {
    if (shown) controls.value?.creditPlaces?.();
  },
);
const noCommand = computed(() => listActive.value && query.value.trim().startsWith('>') && !items.value.length);
// An error stays in view while voice is on, even with the voice panel open.
const showFeedback = computed(() => feedback.value && (focused.value || !assistantOpen.value || voiceOn.value));
const showResults = computed(() => open.value || showFeedback.value || noCommand.value);

function onInput(event) {
  // Text an input method is still composing is read when it is committed
  // (compositionend), not sent to the place service half-written.
  if (event.isComposing) return;
  query.value = event.target.value;
  nearSelection.value = null;
  supersede();
  busy.value = false;
  dismissed.value = false;
  locationStore.controls?.editSearch();
  error.value = '';
  navigated.value = false;
  chosenKey.value = null;
  inStrip.value = false;
  chipIndex.value = 0;
}

/**
 * Empty and close the field. Whatever was still running for it (a plan
 * waiting on a flight) is superseded, so none of its later steps run.
 */
function reset({ blur = true } = {}) {
  supersede();
  busy.value = false;
  dismissed.value = true;
  query.value = '';
  nearSelection.value = null;
  navigated.value = false;
  chosenKey.value = null;
  inStrip.value = false;
  if (blur) input.value?.blur();
}

function askGev(text) {
  if (!voice.controls) throw new Error();
  voice.controls.emit('chat-restore');
  // Keep the original field until the chat session accepts this question.
  let submission = false;
  voice.controls.emit('chat-ask', text, result => { submission = result; });
  return submission;
}

/**
 * Open or close side panels through their rail buttons, as a click would.
 * Returns false when a panel to open has no button (the layout has no such
 * rail item), so the action fails rather than passing for done; closing a
 * panel that is not open is already done.
 */
function togglePanel({ action, side, item }) {
  const doc = globalThis.document;
  const sides = side === 'all' ? ['left', 'right'] : [side];
  for (const where of sides) {
    const rail = `.ui-rail--${where} .ui-rail__item`;
    if (action === 'open') {
      const button = doc.querySelector(`${rail}[data-rail-item="${item}"]`);
      if (!button) return false;
      if (button.getAttribute('aria-pressed') !== 'true') button.click();
      else if (where === 'left') uncoverStartPanels();
    } else {
      const open = doc.querySelector(`${rail}[aria-pressed="true"]`);
      // Under chat the rail shows no panel as open, and its buttons only open.
      const covered = where === 'left' && startPanelsCovered.value
        ? doc.querySelector('#left-panel-stack > [data-panel-id]:not(.collapsed, [hidden])')?.id
        : null;
      if (covered && (!item || covered === item)) usePanelChromeStore().act('close', covered);
      else if (open && (!item || open.dataset.railItem === item)) open.click();
    }
  }
  return true;
}

/**
 * An action's result: a refusal or failure throws, so the plan stops and the
 * field shows the error as a single action does; a cancellation (another
 * flight took over) stops the plan quietly. Returns whether to go on.
 */
function settled(result) {
  if (result === false || (result?.ok === false && !result.cancelled)) throw new ActionFailed(result?.say);
  return !result?.cancelled;
}

/**
 * A refused action, with the runner's own sentence for people when it gave a
 * short single-line one (its `say`); internal `error` text is never shown.
 * The runner speaks English, so its sentence is shown only in English; other
 * languages get the translated message alone.
 */
class ActionFailed extends Error {
  // `translated`: the reason is in the page language already, not an
  // action's English answer.
  constructor(say, { translated = false } = {}) {
    const english = translated || /^en\b/i.test(getLocale() || 'en');
    const reason = english && typeof say === 'string' && say.length <= 160 && !/[\r\n<>]/.test(say) ? say.trim() : '';
    super(reason);
    this.reason = reason;
  }
}

/**
 * Start a workflow row's run on the place it names (one of your areas named
 * so, else typed coordinates, the place service, the bundled cities), on the
 * view when the line
 * asked for it, or else on the first place TOOLS ▸ Workflows offers that the
 * workflow takes: the selected item, the newest drawn shape or the view. A
 * named place is flown to, so the run's marks are in sight.
 */
async function runWorkflowRow(item, signal, current) {
  const def = workflows.value.find((entry) => entry.workflowId === item.workflowId);
  const name = translateKnown(def?.title ?? '');
  const refuse = (text) => new ActionFailed(text, { translated: true });
  if (item.setup) {
    // A phrase that sets params ("next iss pass") sets them in Setup too.
    const params = def?.phraseParams?.[item.phrase] ? defaultParams(def, item.phrase) : undefined;
    if (!runsStore.openSetup(item.workflowId, { params })) throw refuse(workflowRefusal('not_started', { name }));
    return;
  }
  let place = null;
  let scope = null;
  const yours = item.place && !typedCoordinates(item.place) ? namedAreaOption(runsStore.scopes(), item.place) : null;
  if (yours) {
    // An area the person named so comes before the map's place.
    scope = yours.scope;
  } else if (item.place) {
    place = typedCoordinates(item.place);
    if (!place && suggester.enabled) {
      const [suggested] = await suggester.suggest(item.place, { signal }).catch(() => []);
      place = suggested ?? null;
    }
    if (!place) {
      const center = entityCard.view?.center;
      place = await findPlace(item.place, { includeSmallPlaces: true, near: center ? { latitude: center.lat, longitude: center.lon } : null }).catch(() => null);
    }
    if (current !== generation || signal.aborted) return;
    if (!place) throw refuse(workflowRefusal('no_place', { place: item.place }));
    const findArea = async (ask) => {
      let record = null;
      await runner.value('resolve_area', { ...ask, draw: false }, { signal, onArea: (area) => (record = area) });
      return record;
    };
    ({ scope } = await namedPlaceScope(def, { ...place, name: place.name || item.place }, runner.value && findArea));
    if (current !== generation || signal.aborted) return;
  } else {
    const options = runsStore.scopes();
    const chosen = item.where === 'view' ? options.find((option) => option.key === 'view') : item.where === 'drawn' ? drawnOption(options) : options.find((option) => runnableScope(def, option.scope));
    scope = chosen?.scope ?? null;
  }
  // A view runs as its rectangle where the workflow takes areas alone.
  scope = runnableScope(def, scope) ?? scope;
  if (!scope) throw refuse(workflowRefusal(item.where === 'drawn' ? 'no_drawn' : 'nowhere'));
  const { error } = runsStore.start({ workflowId: item.workflowId, params: defaultParams(def, item.phrase), scope, origin: 'omnibar' });
  if (error) throw refuse(workflowRefusal(error.code === 'busy' ? 'busy' : 'not_started', { name }));
  if (place && runner.value) await runner.value('fly_to_location', { latitude: place.latitude, longitude: place.longitude, ...framingOf(place) });
}

/** Run a plan's steps in order; the camera travels before layers load. */
async function runPlan(steps, current) {
  const run = runner.value;
  const needsRunner = steps.some((step) =>
    ['style', 'stack', 'hud', 'radio', 'cockpit', 'nearest', 'follow', 'spotlight'].includes(step.kind) ||
    (step.kind === 'camera' && step.name),
  );
  if (needsRunner && !run) throw new Error();
  const place = steps.find((step) => step.kind === 'place')?.place;
  // Radio on and the nearest aircraft go to the place themselves; turning
  // the radio off goes there first like any other step.
  const placeOwned = steps.some(
    (step) => (step.kind === 'radio' && step.action !== 'disable') || step.kind === 'nearest',
  );
  for (const step of steps) {
    if (current !== generation) return;
    let result;
    switch (step.kind) {
      case 'place': {
        if (placeOwned) break;
        // Wait for arrival, so a camera move later in the plan does not cut
        // the flight short.
        if (run) result = await run('fly_to_location', { query: step.place, waitForArrival: true });
        else {
          // The location search shows its own error under the field.
          // Only a search that found the place and is still current lets
          // the plan go on; a cancelled, missing or failed one stops it.
          const location = locationStore.controls;
          if (!location || location.destroyed) throw new Error();
          searchedFor.value = query.value;
          const flight = await location.search(step.place);
          if (flight !== true) return;
        }
        break;
      }
      case 'layer': {
        // The layer as it is now, not as it was when the line was read.
        if (!controls.value) throw new Error();
        const live = controls.value.layers().find((layer) => layer.id === step.layer.id);
        if (!live) throw new Error();
        if (Boolean(live.enabled) !== step.enabled)
          result = await controls.value.setLayer(step.layer.id, step.enabled);
        break;
      }
      case 'style':
        result = await run('set_visual_style', { style: step.style });
        break;
      case 'stack':
        result = await run('set_map_stack', { stack: step.stack });
        break;
      case 'camera':
        // An action nobody answers fails rather than passing for done.
        if (step.act && !globeActions.answers(step.act)) throw new Error();
        result = step.act ? await globeActions.act(step.act) : await run(step.name, step.args);
        break;
      case 'hud':
        result = await run('set_hud', { visible: step.visible });
        break;
      case 'panel':
        // Retired panels (Street Level, Space Missions): the runner routes them.
        if (RETIRED_PANEL_TARGETS[step.item]) result = await run('set_panel_open', { panelId: RETIRED_PANEL_TARGETS[step.item], open: step.action === 'open' });
        else if (!togglePanel(step)) throw new ActionFailed();
        break;
      case 'radio':
        result = await run(
          'control_radio',
          step.action === 'disable'
            ? { action: 'disable' }
            : { action: 'enable', ...(place && { locationQuery: place }) },
        );
        break;
      case 'cockpit':
        result = await run('control_cockpit', { action: 'enter' });
        break;
      case 'nearest':
        result = await run('select_nearest_aircraft', {
          layerId: 'flights',
          ...(place && { locationQuery: place }),
        });
        break;
      case 'follow':
        result = await run('track_entity', { query: step.query });
        break;
      case 'spotlight':
        result =
          step.action === 'clear'
            ? await run('clear_spotlight', {})
            : await run('spotlight_entities', {
                ...(step.layer && { layer: step.layer }),
                ...(step.operator && { operator: step.operator }),
                ...(step.callsignPrefixes?.length && {
                  callsignPrefix: step.callsignPrefixes[0],
                }),
                ...(step.query && { query: step.query }),
              });
        break;
    }
    // A superseded plan neither reports nor goes on.
    if (current !== generation) return;
    if (!settled(result)) return;
  }
}

/**
 * Whether the field keeps focus after a row or chip runs: only when it was
 * run with Enter (a tap or click lets go, so the phone's keyboard does not
 * stay up over the map), and never while drawing, whose Enter, Backspace and
 * Esc the field would otherwise take.
 */
const keepsFocus = (viaKey) =>
  viaKey &&
  !drawView.value?.active &&
  // A phone's Go key is an Enter too: there the field always lets go.
  !globalThis.document?.body.classList.contains('mobile-shell');

/** Switch layer `id` to `enabled` unless it is; throws when it cannot be. */
async function ensureLayer(id, enabled = true) {
  if (!controls.value) throw new Error();
  const live = controls.value.layers().find((layer) => layer.id === id);
  if (!live) throw new Error();
  if (Boolean(live.enabled) !== enabled && (await controls.value.setLayer(id, enabled)) === false) throw new Error();
}

async function choose(item, { viaKey = false } = {}) {
  if (!item || item.kind === 'none' || item.inert || exclusiveSurfaceActive()) return;
  supersede();
  const current = generation;
  const controller = new AbortController();
  running = controller;
  const { signal } = controller;
  busy.value = true;
  error.value = '';
  try {
    if (item.kind === 'view-ask') entityCard.askAboutView(entityCard.inView({ viewport: true }));
    else if (item.kind === 'sel-fly') entityCard.flyTo();
    else if (item.kind === 'sel-follow') entityCard.follow();
    else if (item.kind === 'sel-cockpit') entityCard.cockpit();
    else if (item.kind === 'sel-ask') entityCard.ask();
    else if (item.kind === 'sel-close') entityCard.clear({ dismiss: true });
    else if (item.kind === 'news-hormuz') {
      const wasOn = Boolean(controls.value?.layers().find((layer) => layer.id === 'news')?.enabled);
      await ensureLayer('news');
      if (current !== generation || signal.aborted) return;
      if (entityCard.layerModule('news')?.openHotspot?.(item.hotspot) === false) {
        // The server lists no such hotspot: a failed request leaves no layer on.
        if (!wasOn) {
          await ensureLayer('news', false);
          if (current !== generation || signal.aborted) return;
        }
        error.value = `${t('Iran–Hormuz')} · ${t('Unavailable')}`;
        return;
      }
      globalThis.dispatchEvent(new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, { detail: { list: 'news' } }));
    }
    else if (item.kind === 'count-near-resolve') {
      pendingNearSelection = { generation: entityCard.selectionGeneration(), viaKey };
      return;
    } else if (item.kind === 'count-near-select') {
      const request = nearRequest.value;
      const { name, latitude: lat, longitude: lon } = item.where;
      if (request.cameraList) {
        // The row says Loading while Cameras turns on; the list opens once the
        // layer is on, so a refused switch scopes nothing.
        loadingRow.value = item.key;
        await ensureLayer('cctv');
        if (current !== generation || signal.aborted) return;
        globalThis.dispatchEvent(new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, { detail: { camerasNear: { name, lat, lon } } }));
      } else {
        // On phones, revealing Context opens a sheet that takes focus from the Omnibar; select without it so the answer row stays tappable.
        const reveal = !globalThis.document?.body.classList.contains('mobile-shell');
        if (!entityCard.select(placeIdentity({ name, lat, lon }), { fly: false, reveal })) throw new Error();
        nearSelection.value = { text: query.value.trim(), generation: entityCard.selectionGeneration() };
        if (request.enable) {
          for (const layer of request.layers ?? [request.layer]) {
            await ensureLayer(layer.id);
            if (current !== generation || signal.aborted) return;
          }
        }
        if (request.minFrp !== undefined) entityCard.setLayerParams('local-firms', { confidence: 'high', minFrp: request.minFrp });
        return;
      }
    } else if (item.kind === 'count-near-enable') {
      await ensureLayer(item.id);
      return;
    } else if (item.kind === 'count-near-open') {
      // To load coverage the camera centres on the place itself; an extent can
      // centre far from it.
      const { latitude, longitude, types, extent } = item.where;
      if (!await goTo({ latitude, longitude, placeTypes: types, ...(!item.needsCoverage && { extent }) })) return;
      if (item.needsCoverage) return;
    } else if (item.kind === 'count-show' || item.kind === 'place') {
      const { coords, place } = item;
      const selection = entityCard.selectionGeneration();
      if (coords && runner.value) {
        // The coordinates alone: a name would win over them (see goTo). A
        // looked-up place's kind and extent frame it at its own scale.
        if (!settled(await runner.value('fly_to_location', { ...coords, ...framingOf(item) }))) return;
      } else {
        const location = locationStore.controls;
        if (!location || location.destroyed) throw new Error();
        searchedFor.value = query.value;
        const result = await location.search(coords ? `${coords.latitude}, ${coords.longitude}` : place);
        // Only a search that found the place counts: a refused or cancelled
        // one (undefined) keeps the line, as the plan path does.
        if (result !== true || locationView.value?.searchOrigin !== 'omnibar' || searchError.value) return;
      }
      if (!ownsPlaceChoice(current, selection)) return;
      // A typed spot is the user's own; a looked-up place keeps its source.
      if (coords && item.kind === 'place') rememberPlace({ name: place, ...coords, ...framingOf(item), source: item.source || 'typed', airport: item.airport });
      if (item.kind === 'place') {
        reset({ blur: !keepsFocus(viaKey) });
        const picked = coords
          ? { name: place, ...coords, framed: true, ...(item.airport && { airport: item.airport }) }
          : { name: place, query: place };
        publishPlaceChoice(picked, generation, selection);
        return;
      }
    } else if (item.kind === 'layer') {
      // A layer already as asked ("show flights" with Flights on) is left alone.
      // A layer that is no longer there cannot be switched.
      await ensureLayer(item.id, item.enabled);
    } else if (item.kind === 'entity') openEntityChoice(item.identity);
    else if (item.kind === 'found') {
      // Found in its layer (switched on if need be), then opened as a
      // Context row opens it; one the layer had yet to load is picked there
      // already, with the camera centred on it, and only its card opens.
      if (!controls.value?.findLookedUp) throw new Error();
      const found = await controls.value.findLookedUp(item.match, { signal });
      if (current !== generation || signal.aborted || found?.reason === 'cancelled') return;
      // Nothing to pick at this time: the host's line says why, under the field.
      if (found?.reason === 'unplaced' && item.match.detail) {
        error.value = `${item.match.name || item.match.id} · ${item.match.detail}`;
        return;
      }
      if (!found?.ok) throw new Error();
      const shown = found.picked ? entityCard.select(found.identity) : openEntityChoice(found.identity);
      if (!shown && !found.picked) throw new Error();
    }
    else if (item.kind === 'plan') await runPlan(item.steps, current);
    else if (item.kind === 'workflow') await runWorkflowRow(item, signal, current);
    else if (item.kind === 'mic') {
      // No voice connected: the row fails rather than passing for done.
      if (!voice.controls) throw new Error();
      onMic();
    }
    else if (item.kind === 'open-draw') openDrawOptions();
    else if (item.kind === 'guide') {
      const steps = item.guide.settings
        ? layerSettingsGuide(item.guide.settings)
        : item.guide.layer
          ? layerGuide(item.guide.layer, (id) =>
              Boolean(controls.value?.layers().find((layer) => layer.id === id)?.enabled),
              { readAltitude: () => entityCard.view?.heightM },
            )
          : FEATURE_GUIDES[item.guide.feature]();
      // Closing the field supersedes this choice too; the walk starts unless
      // something newer happens before the next tick.
      reset();
      const mine = generation;
      await nextTick();
      if (mine === generation) {
        stopGuide?.();
        stopGuide = startGuide(steps, { title: item.guide.title });
      }
      return;
    } else if (item.kind === 'ask' && !await askGev(item.query)) throw new Error();
    // Run with Enter, the field keeps focus, ready for the next line. Rows
    // that hand the keyboard to something else let it go: chat, voice, the
    // cockpit, following and drawing.
    const handsOff =
      ['ask', 'sel-ask', 'view-ask', 'mic', 'open-draw', 'sel-cockpit', 'sel-follow'].includes(item.kind) ||
      (item.kind === 'plan' && item.steps.some((step) => step.kind === 'cockpit' || step.kind === 'follow'));
    if (current === generation) reset({ blur: handsOff || !keepsFocus(viaKey) });
  } catch (failure) {
    if (current === generation)
      error.value = failure?.reason
        ? t('Unable to complete this action: {reason}', { reason: failure.reason })
        : t('Unable to complete this action. Please try again.');
  } finally {
    if (current === generation) {
      busy.value = false;
      loadingRow.value = null;
    }
    layerRevision.value++;
  }
}

function enterStrip() {
  navigated.value = true;
  if (pendingAirportEnter === generation) {
    supersede();
    busy.value = false;
  }
  inStrip.value = true;
  chipIndex.value = Math.min(chipIndex.value, strip.value.chips.length - 1);
  showChip();
}
function showChip() {
  nextTick(() =>
    stripChips.value?.children[chipIndex.value]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }),
  );
}

function onKeydown(event) {
  if (event.isComposing || event.keyCode === 229 || exclusiveSurfaceActive()) return;
  const chips = strip.value?.chips || [];
  if (inStrip.value && !chips.length) inStrip.value = false;
  if (inStrip.value && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
    event.preventDefault();
    const rtl = getComputedStyle(input.value).direction === 'rtl';
    const step = (event.key === 'ArrowRight') !== rtl ? 1 : -1;
    chipIndex.value = (chipIndex.value + step + chips.length) % chips.length;
    showChip();
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    // A dismissed list built nothing: read it as it would show, and leave it
    // dismissed when it has nothing to show.
    const wasDismissed = dismissed.value;
    dismissed.value = false;
    const listChips = strip.value?.chips || [];
    if (!items.value.length && !listChips.length) {
      dismissed.value = wasDismissed;
      return;
    }
    event.preventDefault();
    const down = event.key === 'ArrowDown';
    if (inStrip.value) {
      inStrip.value = false;
      active.value = down ? 0 : items.value.length - 1;
    } else if (listChips.length && (!items.value.length || (!down && active.value === 0) || (down && active.value === items.value.length - 1))) {
      enterStrip();
    } else if (active.value < 0) {
      // Nothing picked yet (an empty field): start at either end.
      active.value = down ? 0 : items.value.length - 1;
    } else {
      active.value = (active.value + (down ? 1 : -1) + items.value.length) % items.value.length;
    }
    if (!inStrip.value) nextTick(() => document.getElementById(`gev-omnibar-item-${active.value}`)?.scrollIntoView?.({ block: 'nearest' }));
  } else if (event.key === 'Enter') {
    if (!open.value) return;
    event.preventDefault();
    // A held or repeated Enter does not start the same line again over its
    // flight; an edited line (which clears busy) runs.
    if (event.repeat || busy.value) return;
    if (inStrip.value && chips[chipIndex.value]) chooseChip(chips[chipIndex.value], { viaKey: true });
    else if (codeLookup && !navigated.value && airportCanLead(readLine(query.value))) {
      // A code line whose airport is still being looked up: Enter picks
      // once the rows settle. Hold this Enter while it still owns the field
      // and the user has not picked anything else.
      supersede();
      const current = generation;
      pendingAirportEnter = current;
      const selection = entityCard.selectionGeneration();
      busy.value = true;
      let timer;
      const deadline = new Promise((resolve) => { timer = setTimeout(resolve, AIRPORT_ENTER_WAIT_MS); });
      void Promise.race([codeLookup, deadline])
        .finally(() => clearTimeout(timer))
        .then(() => nextTick())
        .then(() => {
          if (current === generation && open.value && !navigated.value && entityCard.selectionGeneration() === selection) {
            return choose(items.value[active.value], { viaKey: true });
          }
        })
        .finally(() => {
          if (pendingAirportEnter === current) pendingAirportEnter = null;
          if (current === generation) busy.value = false;
        });
    } else if (waitsForLookup()) {
      enterAfterLookup();
    } else if (installationsLookup && !navigated.value) {
      supersede();
      const current = generation;
      const selection = entityCard.selectionGeneration();
      busy.value = true;
      let timer;
      const deadline = new Promise((resolve) => { timer = setTimeout(resolve, INSTALLATION_ENTER_WAIT_MS); });
      void Promise.race([installationsLookup, deadline])
        .finally(() => clearTimeout(timer))
        .then(() => nextTick())
        .then(() => {
          if (current === generation && open.value && !navigated.value && entityCard.selectionGeneration() === selection) {
            if (waitsForLookup()) {
              busy.value = false;
              return enterAfterLookup();
            }
            return choose(items.value[active.value], { viaKey: true });
          }
        })
        .finally(() => {
          if (current === generation && !waitsForLookup()) busy.value = false;
        });
    } else choose(items.value[active.value], { viaKey: true });
  } else if (event.key === 'Escape' && !showResults.value && !query.value.trim()) {
    // An empty, closed field lets go, so the app's own keys work again.
    input.value?.blur();
  } else if (event.key === 'Escape' && showResults.value) {
    // Closes the field and supersedes anything still running from it: a
    // plan waiting on its flight changes no layer afterwards.
    event.preventDefault();
    event.stopPropagation();
    locationStore.controls?.editSearch();
    error.value = '';
    reset({ blur: false });
  }
}

// `/` from anywhere outside a text input, or ⌘K on a Mac (Ctrl+K elsewhere),
// focuses the field. Ctrl+K on a Mac is left to the text field it is in.
const isMac = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform || '');

function onGlobalKeydown(event) {
  // With voice on the field is hidden: the shortcut does not focus it.
  if (event.defaultPrevented || event.isComposing || voiceOn.value || exclusiveSurfaceActive() || !input.value?.getClientRects().length) return;
  // An open modal dialog, or focus inside any dialog (the guide), keeps its
  // keys: the shortcut does not pull focus out of it. A modal counts only
  // while it is shown: one kept in a hidden container is closed.
  const doc = globalThis.document;
  const modals = doc.querySelectorAll('[aria-modal="true"], dialog[open]');
  if ([...modals].some(isVisibleDialogElement) || doc.activeElement?.closest?.('[role="dialog"], dialog')) return;
  const typing = event.target?.closest?.('input, textarea, select, [contenteditable]');
  const commandK =
    (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
    !event.altKey &&
    event.key.toLowerCase() === 'k';
  if (commandK || (event.key === '/' && !typing && !event.altKey && !event.ctrlKey && !event.metaKey)) {
    event.preventDefault();
    input.value?.focus();
  }
}

const spotlightState = ref(getSpotlightState());
let unsubSpotlight = null;

function onClearSpotlight() {
  clearSpotlight();
}

onMounted(() => {
  document.addEventListener('keydown', onGlobalKeydown);
  unsubSpotlight = subscribeSpotlight((next) => {
    spotlightState.value = next;
  });
});
onBeforeUnmount(() => {
  supersede();
  stopGuide?.();
  unsubSpotlight?.();
  unsubSpotlight = null;
  document.removeEventListener('keydown', onGlobalKeydown);
});

/** The mic button; pressing it supersedes a plan still running. */
function onMic(stopRunning = false) {
  if (exclusiveSurfaceActive()) return;
  if (stopRunning) {
    supersede();
    busy.value = false;
  }
  voice.controls?.emit('button');
}

const shortcut = computed(() => (isMac ? '⌘K' : 'Ctrl K'));

// The dock's stylesheet selects on the field being on the page, on its
// results and on focus inside it through classes on the page root
// (src/ui/rail/rootClass.js). Removing a focused row sends no focusout, so
// every render checks the focus again.
const root = ref(null);
const focusWithin = ref(false);
function followFocus(event) {
  const el = root.value;
  if (!el) return;
  if (event?.type === 'focusin') focusWithin.value = true;
  else if (event?.type === 'focusout') focusWithin.value = el.contains(event.relatedTarget);
  else focusWithin.value = el.matches(':focus-within');
}
onUpdated(() => followFocus());


// Chips come and go as the text changes; the arrow keys stay on one that is
// there, and leave the strip when it empties.
watch(
  () => strip.value?.chips.length || 0,
  (count) => {
    // A closed list keeps the chip it was on.
    if (!listActive.value) return;
    if (!count) {
      inStrip.value = false;
      chipIndex.value = 0;
    } else if (chipIndex.value >= count) chipIndex.value = count - 1;
  },
);
</script>

<template>
  <section id="gev-omnibar" ref="root" :class="{ 'has-results': showResults }" v-root-class="{ 'has-omnibar': true, 'omnibar-has-results': showResults, 'omnibar-focus-within': focusWithin }" :aria-label="t('Search')" @focusin="followFocus" @focusout="followFocus">
    <div v-if="spotlightState?.active" id="gev-spotlight-pill" class="omnibar-spotlight-pill" role="status" aria-live="polite">
      <span class="omnibar-spotlight-pill__dot" aria-hidden="true"></span>
      <span class="omnibar-spotlight-pill__label">{{ sayWords(spotlightState.labelWords, spotlightState.label) }}</span>
      <span v-if="Number.isFinite(spotlightState.matchCount)" class="omnibar-spotlight-pill__count">{{ spotlightState.matchCount }}</span>
      <UiCloseButton class="omnibar-spotlight-pill__clear" :label="t('Clear spotlight')" :title="t('Clear spotlight')" @click="onClearSpotlight" />
    </div>
    <div class="omnibar-field">
      <span class="omnibar-edge" aria-hidden="true"></span>
      <UiIcon class="omnibar-search-icon" name="search" :size="16" />
      <input
        ref="input"
        id="gev-omnibar-input"
        class="ui-search-field__input"
        type="text"
        maxlength="300"
        role="combobox"
        autocomplete="off"
        spellcheck="false"
        aria-autocomplete="list"
        :aria-controls="open ? 'gev-omnibar-list' : undefined"
        :aria-keyshortcuts="isMac ? '/ Meta+K' : '/ Control+K'"
        :aria-expanded="String(open)"
        :aria-activedescendant="open ? (inStrip ? `gev-omnibar-chip-${chipIndex}` : items[active] ? `gev-omnibar-item-${active}` : undefined) : undefined"
        :aria-busy="String(busy)"
        :aria-invalid="showFeedback ? 'true' : undefined"
        :aria-describedby="showFeedback ? 'omnibar-error' : undefined"
        :aria-label="t('Search places, layers and things on the map, or ask GEV')"
        :placeholder="t('Search places, layers, flights… or ask GEV  ·  > for commands')"
        :value="query"
        @input="onInput"
        @compositionend="onInput"
        @keydown="onKeydown"
        @focus="focused = true; dismissed = false; navigated = false; inStrip = false; layerRevision++"
        @blur="focused = false"
      />
      <UiKbd class="omnibar-kbd" aria-hidden="true">{{ shortcut }}</UiKbd>
      <UiButton class="omnibar-mic" :pressed="voiceOn" pressed-class="active" :disabled="!voice.controls" :label="t('Talk to GEV')" @click="onMic(true)">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></svg>
      </UiButton>
    </div>
    <div v-show="showResults" ref="results" class="omnibar-results" :class="{ 'has-feedback': showFeedback }">
      <p id="omnibar-error" v-show="showFeedback" role="alert">{{ feedback }}</p>
    <ul v-if="open" id="gev-omnibar-list" class="omnibar-list" role="listbox" :aria-label="t('Suggestions')">
      <li v-if="strip" class="omnibar-strip" role="group" :aria-label="strip.title">
        <span class="omnibar-strip__title" aria-hidden="true">{{ strip.title }}</span>
        <div ref="stripChips" class="omnibar-strip__chips" role="presentation" @wheel="onStripWheel">
          <UiButton
            v-for="(chip, index) in strip.chips"
            :id="`gev-omnibar-chip-${index}`"
            :key="chip.key"
            tabindex="-1"
            class="omnibar-strip__chip"
            :class="{ active: chip.pressed, focused: inStrip && index === chipIndex }"
            role="option"
            :aria-selected="String(inStrip && index === chipIndex)"
            :aria-current="chip.pressed ? 'true' : undefined"
            @mousedown.prevent
            @click="chooseChip(chip)"
          >
            <UiIcon :name="chip.icon" :size="null" />{{ chip.name }}
          </UiButton>
        </div>
      </li>
      <li
        v-for="(item, index) in items"
        :id="`gev-omnibar-item-${index}`"
        :key="item.key"
        role="option"
        class="omnibar-item"
        :class="[`omnibar-item--${item.kind}`, { active: !inStrip && index === active }]"
        :aria-selected="String(!inStrip && index === active)"
        :aria-disabled="item.inert ? 'true' : undefined"
        :aria-busy="item.key === loadingRow ? 'true' : undefined"
        @mousedown.prevent
        @click="choose(item)"
        @mousemove="inStrip = false"
      >
        <UiIcon v-if="item.icon" class="omnibar-item-icon" :name="item.icon" :size="null" />
        <svg v-else class="omnibar-item-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" /></svg>
        <span class="omnibar-item-label">{{ item.label }}</span>
        <small>{{ item.key === loadingRow ? t('Loading') : item.hint }}</small>
      </li>
    </ul>
      <p v-show="noCommand" role="status">{{ t('No matching command') }}</p>
    </div>
    <p class="omnibar-count-status" role="status">{{ countAnnouncement }}</p>
  </section>
</template>

<style scoped>
#gev-omnibar {
  --omnibar-top: 78px;
  --omnibar-credit-bottom: calc(2vh + 5rem + var(--world-timeline-lift, 0px));
  position: fixed;
  top: var(--omnibar-top);
  left: 50%;
  transform: translateX(-50%);
  z-index: 150;
  width: clamp(20rem, calc(100vw - 56rem), 34rem);
  color: var(--text-primary, var(--color-text-tint));
  font-family: var(--font-mono);
  font-size: 13px;
}
.omnibar-spotlight-pill {
  position: absolute;
  bottom: calc(100% + 8px);
  left: 50%;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  max-width: min(92vw, 340px);
  padding: 0.24rem 0.5rem 0.24rem 0.62rem;
  border-radius: 999px;
  background: rgb(var(--color-surface-blue-rgb) / 0.88);
  border: 1px solid rgb(var(--color-accent-bright-rgb) / 0.55);
  box-shadow: 0 6px 20px rgb(var(--color-black-rgb) / 0.45);
  backdrop-filter: blur(18px);
  color: var(--color-text-tint);
  font: 600 0.7rem var(--font-mono, monospace);
  letter-spacing: 0.03em;
  white-space: nowrap;
  z-index: 4;
}
.omnibar-spotlight-pill__dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--color-accent-bright);
  box-shadow: 0 0 8px rgb(var(--color-accent-bright-rgb) / 0.85);
  flex: none;
}
.omnibar-spotlight-pill__label {
  overflow: hidden;
  text-overflow: ellipsis;
}
.omnibar-spotlight-pill__count {
  padding: 0.05rem 0.36rem;
  border-radius: 999px;
  background: rgb(var(--color-accent-bright-rgb) / 0.22);
  color: var(--color-accent-pale);
  font-size: 0.66rem;
}
/* The kit's close button (close-button.css); the pill only places it. */
.omnibar-spotlight-pill__clear {
  flex: none;
}
.omnibar-field {
  position: relative;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  box-sizing: border-box;
  height: var(--omnibar-field-height, 2.5rem);
  padding-inline: 0.75rem 0.3rem;
  background: var(--glass-bg);
  border: 1px solid var(--glass-border);
  border-radius: calc(10px * var(--corner-scale));
  box-shadow: 0 8px 28px rgb(var(--color-black-rgb) / 0.4);
  backdrop-filter: blur(24px) saturate(1.4);
}
.omnibar-field:focus-within {
  border-color: rgb(var(--color-accent-bright-rgb) / 0.6);
  box-shadow: 0 8px 28px rgb(var(--color-black-rgb) / 0.4), 0 0 0 3px rgb(var(--color-accent-bright-rgb) / 0.16);
}
.has-results .omnibar-field { border-end-start-radius: 0; border-end-end-radius: 0; }
/* The input, its glyph and its key cap are the kit search box's
   (search-field.css): the frame around them is the Omnibar's own. */
.omnibar-search-icon {
  flex: none;
  width: 16px;
  overflow: hidden;
  color: rgb(var(--color-text-cool-rgb) / 0.65);
  pointer-events: none;
}
button:where(:not(.ui-button--icon)) { color: inherit; background: transparent; border: 0; cursor: pointer; padding: 6px; }
button:disabled { opacity: .4; cursor: default; }
button:focus-visible { outline: 2px solid var(--color-accent-bright); outline-offset: -2px; }
.omnibar-mic {
  display: grid;
  flex: none;
  place-items: center;
  width: var(--omnibar-mic-size, 2rem);
  height: var(--omnibar-mic-size, 2rem);
  padding: 0;
  color: var(--color-accent-mid);
  background: rgb(var(--color-accent-deep-rgb) / 0.25);
  border: 1px solid rgb(var(--color-accent-mid-rgb) / 0.4);
  border-radius: calc(8px * var(--corner-scale));
}
.omnibar-mic:not(:disabled):is(:hover, :focus-visible) {
  color: var(--color-accent-bright);
  background: rgb(var(--color-accent-muted-rgb) / 0.2);
  border-color: var(--color-accent-bright);
}
.omnibar-mic.active {
  color: var(--selected-text);
  background: var(--selected-fill);
  border-color: var(--selected-border);
}
.omnibar-edge {
  display: none;
  position: absolute;
  inset: -1px;
  padding: 1.5px;
  border-radius: inherit;
  pointer-events: none;
  background: conic-gradient(from var(--gev-edge-angle), transparent, rgb(var(--color-accent-bright-rgb) / 0.701960784314) 25%, var(--color-accent-pale) 29%, transparent 41%, transparent 61%, rgb(var(--color-accent-bright-rgb) / 0.439215686275) 75%, transparent 86%);
  mask: linear-gradient(var(--color-white) 0 0) content-box, linear-gradient(var(--color-white) 0 0);
  mask-composite: exclude;
}
@media (prefers-reduced-motion: no-preference) and (pointer: fine) {
  .omnibar-field:focus-within .omnibar-edge { display: block; animation: gev-border-orbit 4s linear infinite; }
}
.omnibar-count-status {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.omnibar-results {
  /* Suggestions and feedback share the space below the field and above credits. */
  max-height: min(
    360px,
    45dvh,
    max(0px, calc(
      100dvh - var(--omnibar-top) - var(--omnibar-field-room, 50px) - var(--omnibar-credit-bottom) - var(--omnibar-credit-room, 48px)
    ))
  );
  overflow: auto;
  background: rgb(var(--color-text-steel-rgb) / 0.86);
  border: 1px solid rgb(var(--color-white-rgb) / 0.1);
  border-top: 0;
  border-radius: 0 0 calc(10px * var(--corner-scale)) calc(10px * var(--corner-scale));
  box-shadow: 0 14px 32px rgb(var(--color-black-rgb) / 0.45);
  backdrop-filter: blur(26px) saturate(1.2);
}
ul, p { margin: 0; }
ul { padding: var(--omnibar-result-padding, 0.3rem); list-style: none; }
p { padding: var(--omnibar-message-padding, 0.55rem) 0.7rem; }
.omnibar-item {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  padding: var(--omnibar-item-padding, 0.45rem) 0.55rem;
  color: rgb(var(--color-text-cool-rgb) / 0.92);
  font-size: 0.74rem;
  text-shadow: 0 1px 0 rgb(var(--color-black-rgb) / 0.45);
  border-radius: calc(6px * var(--corner-scale));
  cursor: pointer;
}
.omnibar-item[aria-selected=true] { color: var(--selected-text); background: var(--selected-fill); box-shadow: inset 0 0 0 1px var(--selected-border); }
/* Hover is a lighter mark than the row Enter runs. */
@media (hover: hover) {
  .omnibar-item:hover:not([aria-selected=true]) { color: var(--color-text-primary); background: rgb(var(--color-white-rgb) / 0.04); }
}
.omnibar-item-icon {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 20px;
  height: 20px;
  overflow: hidden;
  font-size: 19px;
  font-style: normal;
  line-height: 1;
  pointer-events: none;
}
.omnibar-item-label { flex: 1; min-width: 0; font-family: var(--font-sans, sans-serif); overflow-wrap: anywhere; }
small {
  flex: 0 1 auto;
  max-width: 45%;
  overflow: hidden;
  color: rgb(var(--color-text-cool-rgb) / 0.8);
  font-size: 0.58rem;
  letter-spacing: 0.06em;
  text-overflow: ellipsis;
  text-transform: uppercase;
  white-space: nowrap;
}
.omnibar-strip {
  display: grid;
  gap: 6px;
  padding: 0.45rem 0.55rem 0.55rem;
  margin-bottom: 0.25rem;
  border-bottom: 1px solid rgb(var(--color-white-rgb) / 0.07);
}

.omnibar-strip__title {
  /* At least 4.5:1 on the results panel. */
  color: rgb(var(--color-text-cool-rgb) / 0.88);
  font-size: 0.58rem;
  letter-spacing: 0.06rem;
  text-transform: uppercase;
}

.omnibar-strip__chips {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
  mask-image: linear-gradient(to right, var(--color-black) calc(100% - 24px), transparent);
}

.omnibar-strip__chips::-webkit-scrollbar {
  display: none;
}

.omnibar-strip__chip {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 5px;
  padding: 5px 10px 5px 7px;
  color: rgb(var(--color-text-primary-rgb) / 0.88);
  font: 500 0.72rem/1.2 var(--font-sans, inherit);
  white-space: nowrap;
  background: rgb(var(--color-white-rgb) / 0.06);
  border: 1px solid rgb(var(--color-white-rgb) / 0.1);
  border-radius: 999px;
  cursor: pointer;
}

.omnibar-strip__chip .material-symbols-outlined {
  color: rgb(var(--color-text-cool-rgb) / 0.7);
  font-size: 0.95rem;
}

.omnibar-strip__chip:hover {
  color: var(--color-white);
  background: rgb(var(--color-white-rgb) / 0.12);
  border-color: rgb(var(--color-white-rgb) / 0.18);
}

.omnibar-strip__chip.active {
  color: var(--selected-text);
  background: var(--selected-fill);
  border-color: var(--selected-border);
}

/* The chip the arrow keys are on. */
.omnibar-strip__chip.focused {
  color: var(--color-white);
  background: rgb(var(--color-white-rgb) / 0.14);
  border-color: rgb(var(--color-accent-bright-rgb) / 0.7);
  box-shadow: 0 0 0 1px rgb(var(--color-accent-bright-rgb) / 0.35);
}


@media (max-width: 900px) {
  #gev-omnibar { width: min(26rem, calc(100vw - 16rem)); }
}
@media (pointer: coarse) {
  .omnibar-kbd { display: none; }
}
:global(body.ui-clean-view #gev-omnibar),
:global(body.recording-mode #gev-omnibar),
:global(body.scene-playback-mode #gev-omnibar),
:global(body.cockpit-mode #gev-omnibar) { display: none; }
</style>
