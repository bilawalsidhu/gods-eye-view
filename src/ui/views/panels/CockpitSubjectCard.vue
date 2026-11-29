<script setup>
import { storeToRefs } from 'pinia';
import { computed, ref, watch } from 'vue';
import { formatNumber, getLocale, t } from '../../../i18n/index.js';
import {
  formatCockpitCoordinate,
  formatTleEpochUtc,
  tleAgeParts,
} from '../../cockpitPresentation.js';
import {
  ownerMark,
  preloadOwnerFlags,
  regionName,
  shownOwnerMark,
} from '../../ownerFlag.js';
import { useCockpitStore } from '../../stores/cockpit.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';

// Generic Cockpit subject info card sitting directly above Contact in the
// left column. Built around a generic `{ kind, ariaLabel, kicker, kickerBadge,
// mark, title, lines[], identRows[], data[], controls }` view-model; populated
// for orbital (satellite), aircraft and vessel views when rich metadata exists.
const { presence, orbital, subject } = storeToRefs(useCockpitStore());
const collapsed = computed(() => Boolean(presence.value?.subjectCardCollapsed));

const finite = (value) => typeof value === 'number' && Number.isFinite(value);

// The owner's flag, or a text badge for an owner without one (satellite or vessel).
const activeOwner = computed(
  () => orbital.value?.owner ?? subject.value?.owner ?? null,
);
const activeOwnerKey = computed(
  () => orbital.value?.noradId ?? subject.value?.id ?? '',
);
const mark = computed(() =>
  ownerMark(activeOwner.value, { locale: getLocale() }),
);
const flagsReady = ref(false);
const flagsFailed = ref(false);
watch(
  () =>
    mark.value?.kind === 'flag'
      ? `${mark.value.code}:${activeOwnerKey.value}`
      : null,
  async (key) => {
    if (!key || flagsReady.value) return;
    const ready = await preloadOwnerFlags();
    flagsReady.value = ready;
    flagsFailed.value = !ready;
  },
  { immediate: true },
);
const shownMark = computed(() =>
  shownOwnerMark(mark.value, {
    ready: flagsReady.value,
    failed: flagsFailed.value,
  }),
);

const tleOpen = ref(false);
watch(
  () => orbital.value?.noradId ?? null,
  () => {
    tleOpen.value = false;
  },
);

const EMPTY_CONTROLS = Object.freeze({
  tleText: '',
  mount: null,
  mountViews: 0,
  lookOffset: false,
  lookReadout: '',
  lookHasFocus: false,
  focusText: '',
});

/** Build the card view-model for a ridden aircraft when rich metadata exists. */
function buildAircraftCard(s) {
  const typeTag = s.typeCode || s.typeName || null;
  const hasRoute = Boolean(s.origin || s.destination);
  const hasVs = finite(s.verticalRateMps);
  const hasRich = Boolean(
    s.operator || typeTag || s.registration || s.squawk || hasRoute || hasVs,
  );
  if (!hasRich) return null;

  const isMilitary = s.layerId === 'military';
  const kicker = isMilitary
    ? typeTag
      ? t('MILITARY · {type}', { type: typeTag })
      : t('MILITARY')
    : typeTag
      ? t('AIRCRAFT · {type}', { type: typeTag })
      : t('AIRCRAFT');

  const lines = [];
  if (s.operator) {
    lines.push({
      id: 'operator',
      className: 'cockpit-orbital-operator',
      text: s.operator,
    });
  }
  if (s.typeCode && s.typeName && s.typeName !== s.typeCode) {
    lines.push({
      id: 'type-name',
      className: 'cockpit-orbital-class',
      text: s.typeName,
    });
  }

  const primaryIdent = [];
  if (s.registration) {
    primaryIdent.push({ part: 'reg', text: s.registration });
  }
  if (s.icao24) {
    primaryIdent.push({ part: 'icao24', text: s.icao24.toUpperCase() });
  }
  if (s.squawk) {
    primaryIdent.push({
      part: 'squawk',
      text: t('SQK {code}', { code: s.squawk }),
    });
  }

  const data = [];
  if (hasRoute) {
    const routeText =
      s.origin && s.destination
        ? `${s.origin} → ${s.destination}`
        : s.origin || s.destination;
    data.push({
      id: 'route',
      label: t('ROUTE'),
      value: routeText,
      className: 'cockpit-subject-route',
    });
  }
  if (hasVs) {
    const fpm = Math.round(s.verticalRateMps * 196.850394);
    const sign = fpm > 0 ? '+' : fpm < 0 ? '−' : '';
    data.push({
      id: 'vspeed',
      label: t('V/S'),
      value: t('{value} FPM', { value: `${sign}${formatNumber(Math.abs(fpm))}` }),
      className: 'cockpit-subject-vspeed',
    });
  }

  return {
    kind: 'aircraft',
    ariaLabel: t('Aircraft info'),
    kicker,
    kickerBadge: null,
    mark: null,
    title: s.callsign,
    lines,
    identRows: primaryIdent.length
      ? [{ id: 'primary', meta: false, parts: primaryIdent }]
      : [],
    data,
    controls: EMPTY_CONTROLS,
  };
}

/** Build the card view-model for a ridden vessel when rich metadata exists. */
function buildVesselCard(s, vesselMark) {
  const rawType = s.typeLabel || null;
  const genericTypes = new Set(['VESSEL', 'UNKNOWN', 'OTHER']);
  const hasType = Boolean(rawType && !genericTypes.has(rawType.toUpperCase()));
  const hasLength = finite(s.lengthM) && s.lengthM > 0;
  const hasRich = Boolean(
    vesselMark ||
      hasType ||
      s.destination ||
      s.navStatus ||
      hasLength ||
      s.callsign ||
      s.mmsi,
  );
  if (!hasRich) return null;

  const kicker = hasType
    ? t('VESSEL · {type}', { type: rawType })
    : t('BRIDGE VIEW');

  const primaryIdent = [];
  if (s.mmsi) {
    primaryIdent.push({ part: 'mmsi', text: t('MMSI {id}', { id: s.mmsi }) });
  }
  if (s.callsign) {
    primaryIdent.push({ part: 'callsign', text: s.callsign });
  }

  const data = [];
  if (s.destination) {
    data.push({
      id: 'destination',
      label: t('DESTINATION'),
      value: s.destination,
      className: 'cockpit-subject-destination',
    });
  }
  if (s.navStatus) {
    data.push({
      id: 'nav-status',
      label: t('NAV STATUS'),
      value: s.navStatus,
      className: 'cockpit-subject-nav-status',
    });
  }
  if (hasLength) {
    data.push({
      id: 'length',
      label: t('LENGTH'),
      value: t('{value} M', { value: formatNumber(Math.round(s.lengthM)) }),
      className: 'cockpit-subject-length',
    });
  }

  return {
    kind: 'vessel',
    ariaLabel: t('Vessel info'),
    kicker,
    kickerBadge: null,
    mark: vesselMark,
    title: s.name,
    lines: [],
    identRows: primaryIdent.length
      ? [{ id: 'primary', meta: false, parts: primaryIdent }]
      : [],
    data,
    controls: EMPTY_CONTROLS,
  };
}

const card = computed(() => {
  const o = orbital.value;
  if (!o) {
    const s = subject.value;
    if (!s) return null;
    if (s.kind === 'aircraft') return buildAircraftCard(s);
    if (s.kind === 'vessel') return buildVesselCard(s, shownMark.value);
    return null;
  }

  const look = o.look || { offset: false };
  const mount = o.mount ?? null;
  const mountViews = o.mountViews ?? 0;
  const trackUp = o.trackUp === true;

  const kicker =
    mount !== null
      ? t('STATION VIEW · {name}', { name: mount })
      : look.offset
        ? t('ORBITAL VIEW · OFF-NADIR')
        : t('ORBITAL VIEW · NADIR');

  const kickerBadge =
    mount === null ? (trackUp ? t('TRACK UP') : t('NORTH UP')) : null;

  const lines = [];
  if (o.operator) {
    lines.push({
      id: 'operator',
      className: 'cockpit-orbital-operator',
      text: o.operator,
    });
  }
  if (o.classLabel) {
    lines.push({
      id: 'class',
      className: 'cockpit-orbital-class',
      text: o.classLabel,
    });
  }

  const primaryIdent = [];
  const metaIdent = [];
  if (Array.isArray(o.facts) && o.facts.length) {
    o.facts.forEach((fact, index) => {
      primaryIdent.push({ part: `fact-${index}`, text: fact });
    });
  } else {
    if (o.noradId !== null && o.noradId !== undefined && o.noradId !== '') {
      primaryIdent.push({
        part: 'norad',
        text: t('NORAD {id}', { id: String(o.noradId) }),
      });
    }
    if (o.cosparId) {
      primaryIdent.push({ part: 'cospar', text: o.cosparId });
    }
    const epoch = formatTleEpochUtc(o.tle?.epochMs);
    if (epoch) {
      metaIdent.push({ part: 'epoch', text: t('EPOCH {time}', { time: epoch }) });
    }
    const age = tleAgeParts(o.tleAgeMs);
    if (age?.unit === 'under-hour') {
      metaIdent.push({ part: 'age', text: t('<1 H OLD') });
    } else if (age?.unit === 'hours') {
      metaIdent.push({
        part: 'age',
        text: t('{value} H OLD', { value: formatNumber(age.value) }),
      });
    } else if (age?.unit === 'days') {
      metaIdent.push({
        part: 'age',
        text: t('{value} D OLD', { value: formatNumber(age.value) }),
      });
    }
  }
  const identRows = [];
  if (primaryIdent.length) {
    identRows.push({ id: 'primary', meta: false, parts: primaryIdent });
  }
  if (metaIdent.length) {
    identRows.push({
      id: 'meta',
      meta: primaryIdent.length > 0,
      parts: metaIdent,
    });
  }

  const altitudeText = finite(o.altitudeM)
    ? t('{value} KM', { value: formatNumber(Math.round(o.altitudeM / 1000)) })
    : '—';
  const velocityText = finite(o.velocityMps)
    ? t('{value} KM/S', {
        value: formatNumber(o.velocityMps / 1000, {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }),
      })
    : null;
  const subPointText =
    finite(o.latitude) && finite(o.longitude)
      ? `${formatCockpitCoordinate(o.latitude, 'N', 'S')} ${formatCockpitCoordinate(o.longitude, 'E', 'W')}`
      : '—';

  const data = [
    {
      id: 'altitude',
      label: t('ALTITUDE'),
      value: altitudeText,
      className: 'cockpit-orbital-altitude',
    },
  ];
  if (velocityText) {
    data.push({
      id: 'velocity',
      label: t('ORBITAL VELOCITY'),
      value: velocityText,
      className: 'cockpit-orbital-velocity',
    });
  }
  data.push({
    id: 'subpoint',
    label: t('GROUND POINT'),
    value: subPointText,
    className: 'cockpit-orbital-subpoint',
  });

  const tle = o.tle;
  const tleText = tle?.line1 && tle?.line2 ? `${tle.line1}\n${tle.line2}` : '';
  const focusLabel = look.focus?.label;
  const focusText = focusLabel ? t('FOCUS · {name}', { name: focusLabel }) : '';

  return {
    kind: 'satellite',
    ariaLabel: t('Orbital view'),
    kicker,
    kickerBadge,
    mark: shownMark.value,
    title: o.name,
    lines,
    identRows,
    data,
    controls: {
      tleText,
      mount,
      mountViews,
      lookOffset: Boolean(look.offset),
      lookReadout: look.readout || '',
      lookHasFocus: Boolean(look.focus),
      focusText,
    },
  };
});

// Touch regionName import only to keep parity if future subjects use it.
void regionName;
</script>

<template>
  <aside
    v-if="card"
    id="cockpit-subject-card"
    class="cockpit-subject-card"
    :aria-label="card.ariaLabel"
    :data-subject-kind="card.kind"
    :data-collapsed="String(collapsed)"
  >
    <header class="cockpit-subject-header">
      <div class="cockpit-subject-kicker-row">
        <p class="cockpit-orbital-kicker">{{ card.kicker }}</p>
        <p v-if="card.kickerBadge" class="cockpit-orbital-north">
          {{ card.kickerBadge }}
        </p>
      </div>
      <div class="cockpit-orbital-title">
        <span
          v-if="card.mark?.kind === 'flag'"
          class="cockpit-orbital-flag"
          role="img"
          :aria-label="card.mark.label"
          :title="card.mark.label"
          :style="card.mark.style"
        ></span>
        <span
          v-else-if="card.mark?.kind === 'badge'"
          class="cockpit-orbital-owner-badge"
          :title="card.mark.title"
          >{{ card.mark.label }}</span
        >
        <p class="cockpit-orbital-name">{{ card.title }}</p>
      </div>
      <UiButton
        id="cockpit-subject-toggle"
        class="cockpit-subject-toggle"
        :aria-label="
          collapsed ? t('Expand subject card') : t('Collapse subject card')
        "
        :aria-expanded="String(!collapsed)"
        :title="
          collapsed ? t('Expand subject card') : t('Collapse subject card')
        "
      >
        <UiIcon
          :name="collapsed ? 'left_panel_open' : 'left_panel_close'"
          :size="null"
        />
      </UiButton>
    </header>
    <div class="cockpit-subject-body">
      <p
        v-for="line in card.lines"
        :key="line.id"
        :class="line.className"
      >
        {{ line.text }}
      </p>
      <div
        v-if="card.identRows.length || card.controls.tleText"
        class="cockpit-orbital-ident"
      >
        <!-- Split into tidy rows (NORAD · COSPAR, then EPOCH · AGE) so wrapping never strands a leading middot. -->
        <span class="cockpit-orbital-ident-text"
          ><span
            v-for="row in card.identRows"
            :key="row.id"
            class="cockpit-orbital-ident-row"
            :class="{ 'cockpit-orbital-ident-row--meta': row.meta }"
            ><span
              v-for="(item, index) in row.parts"
              :key="index"
              class="cockpit-orbital-ident-part"
              :data-part="item.part"
              >{{ item.text }}</span
            ></span
          ></span
        >
        <UiButton
          v-if="card.controls.tleText"
          id="cockpit-orbital-tle-toggle"
          class="cockpit-orbital-tle-toggle"
          :aria-expanded="String(tleOpen)"
          aria-controls="cockpit-orbital-tle"
          :aria-label="
            tleOpen
              ? t('Hide the two-line element set')
              : t('Show the two-line element set')
          "
          :title="
            tleOpen
              ? t('Hide the two-line element set')
              : t('Show the two-line element set')
          "
          @click="tleOpen = !tleOpen"
          >{{ t('TLE') }}</UiButton
        >
      </div>
      <pre
        v-if="card.controls.tleText"
        v-show="tleOpen"
        id="cockpit-orbital-tle"
        class="cockpit-orbital-tle"
        :aria-label="t('Two-line element set')"
        >{{ card.controls.tleText }}</pre
      >
      <dl v-if="card.data.length" class="cockpit-orbital-data">
        <div
          v-for="row in card.data"
          :key="row.id"
          class="cockpit-orbital-datum"
        >
          <dt>{{ row.label }}</dt>
          <dd :class="row.className">{{ row.value }}</dd>
        </div>
      </dl>
      <!-- A station view: which one it is, and the step to the next. -->
      <div
        v-if="card.controls.mount !== null && card.controls.mountViews > 1"
        class="cockpit-orbital-look cockpit-orbital-views"
      >
        <UiButton
          id="cockpit-orbital-view-previous"
          class="cockpit-orbital-nadir cockpit-orbital-view-step"
          :aria-label="t('Previous station view')"
          :title="t('Previous station view')"
          ><UiIcon name="chevron_left" :size="null"
        /></UiButton>
        <span
          id="cockpit-orbital-view-name"
          class="cockpit-orbital-look-readout"
          aria-live="polite"
          >{{ card.controls.mount }}</span
        >
        <UiButton
          id="cockpit-orbital-view-next"
          class="cockpit-orbital-nadir cockpit-orbital-view-step"
          :aria-label="t('Next station view')"
          :title="t('Next station view')"
          ><UiIcon name="chevron_right" :size="null"
        /></UiButton>
      </div>
      <!-- Shown only while the view is tilted off nadir: where it looks and the way back. -->
      <div v-if="card.controls.lookOffset" class="cockpit-orbital-look">
        <span
          id="cockpit-orbital-look-readout"
          class="cockpit-orbital-look-readout"
          :aria-live="card.controls.lookHasFocus ? 'off' : 'polite'"
          >{{ card.controls.lookReadout }}</span
        >
        <UiButton
          id="cockpit-orbital-nadir"
          class="cockpit-orbital-nadir"
          :aria-label="
            card.controls.mount !== null
              ? t('Return to the default view')
              : t('Return the view to nadir')
          "
          :title="
            card.controls.mount !== null
              ? t('Return to the default view')
              : t('Return to nadir (Home or 0)')
          "
          aria-keyshortcuts="Home 0"
          >{{ card.controls.mount !== null ? t('RESET') : t('NADIR') }}</UiButton
        >
      </div>
      <p
        v-if="card.kind === 'satellite'"
        id="cockpit-orbital-focus"
        class="cockpit-orbital-focus"
        aria-live="polite"
      >
        {{ card.controls.focusText }}
      </p>
    </div>
  </aside>
</template>
