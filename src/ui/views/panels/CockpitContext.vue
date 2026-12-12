<script setup>
import { storeToRefs } from 'pinia';
import { computed, ref } from 'vue';
import { t } from '../../../i18n/index.js';
import { createContextState } from '../../cockpitContextState.js';
import { vClassToggle } from '../../rail/classToggle.js';
import { useCockpitStore } from '../../stores/cockpit.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';

// The Cockpit Contact card. The Cockpit controller presents its scope,
// navigation, cohort counts, nearest contact and weather toggle; until it
// does, the card shows the state it starts in. Its visibility and collapse
// render from the presence; its layout stays with the controller, and the
// controls keep its listeners. It has three states: the contact view (scope,
// cohorts, nearest contact and weather) while a contact snapshot is loaded;
// without one, Airline flights (a Live Flights subject's nearby airliners,
// with Previous and Next) or Contact data unavailable (a Military Flights
// subject).
const cockpit = useCockpitStore();
const { presence, context } = storeToRefs(cockpit);
const initial = createContextState();
const c = computed(() => context.value ?? initial);
const airlineView = computed(() => ['civilian', 'standby'].includes(c.value.state));
const contactUnavailable = computed(() => c.value.state === 'contact-standby');
const showContactDetails = computed(() => !airlineView.value && !contactUnavailable.value);
const directionStyle = computed(() =>
  c.value.direction.angle === null
    ? undefined
    : { transform: `rotate(${c.value.direction.angle}deg)` },
);
const collapsed = computed(() => !!presence.value?.contextCollapsed);
const weatherLabel = computed(() =>
  c.value.weather
    ? t('Disable cockpit weather effects')
    : t('Enable cockpit weather effects'),
);
// A flight row rides that flight; its row goes away, so focus moves to the
// panel toggle, which stays.
const contextToggle = ref(null);
function rideFlight(id) {
  if (cockpit.act('rideAirline', id)) contextToggle.value?.$el?.focus({ preventScroll: true });
}
</script>

<template>
  <aside id="cockpit-context" class="cockpit-context-window" :aria-label="t('Contact cockpit summary')" :hidden="!presence?.context" :data-state="c.state ?? undefined" :data-collapsed="presence ? String(collapsed) : undefined">
    <header class="cockpit-card-header cockpit-context-header">
      <div>
        <span class="cockpit-card-kicker cockpit-context-kicker">{{ airlineView ? t('Airline flights') : t('CONTACT') }}</span>
        <strong id="cockpit-context-subject">{{ c.subject }}</strong>
      </div>
      <nav class="cockpit-card-actions cockpit-context-actions" :aria-label="t('Contact navigation')">
        <UiButton v-show="!contactUnavailable" id="cockpit-context-previous" :disabled="!c.canPrevious" :label="airlineView ? t('Previous') : t('Previous — prior visited contact in the 250 km window')">
          <UiIcon name="skip_previous" :size="null" />
        </UiButton>
        <UiButton v-show="!contactUnavailable" id="cockpit-context-next" :disabled="!c.canNext" :label="airlineView ? t('Next') : t('Next — nearest unvisited contact in the 250 km window')">
          <UiIcon name="skip_next" :size="null" />
        </UiButton>
        <UiButton id="cockpit-context-toggle" ref="contextToggle" :aria-label="collapsed ? t('Expand Contact panel') : t('Collapse Contact panel')" :aria-expanded="String(!collapsed)" :title="collapsed ? t('Expand contact panel') : t('Collapse contact panel')">
          <UiIcon :name="collapsed ? 'chevron_right' : 'chevron_left'" :size="null" />
        </UiButton>
      </nav>
      <span v-if="!contactUnavailable" class="cockpit-context-qualifier">{{ t('CONTEXT ONLY') }}</span>
    </header>
    <div v-show="!collapsed" id="cockpit-contact-route"></div>
    <section v-if="airlineView" class="cockpit-context-airlines" :aria-label="t('Airline flights')">
      <ol v-if="c.airlines?.length">
        <li v-for="(flight, index) in c.airlines" :key="flight.id">
          <p v-if="flight.beyond && !c.airlines[index - 1]?.beyond" class="cockpit-context-range-label">
            {{ c.airlineBeyondLabel }}
          </p>
          <UiButton class="cockpit-context-flight" :data-cockpit-flight-id="flight.id" @click="rideFlight(flight.id)">
            <span>{{ flight.name }}</span>
            <span>{{ flight.distance }}</span>
          </UiButton>
        </li>
      </ol>
      <p v-else-if="c.state === 'civilian'">{{ t('No nearby aircraft') }}</p>
    </section>
    <template v-else-if="showContactDetails">
      <div class="cockpit-context-cohorts" role="list" :aria-label="t('Nearby cohort counts')">
        <div v-class-toggle="{ unknown: c.cohorts.flights.unknown }" role="listitem" data-context-cohort="flights"><span>{{ t('FLT') }}</span><strong>{{ c.cohorts.flights.count }}</strong><small translate="no" :title="c.cohorts.flights.source">{{ c.cohorts.flights.source }}</small></div>
        <div v-class-toggle="{ unknown: c.cohorts.military.unknown }" role="listitem" data-context-cohort="military"><span>{{ t('MIL') }}</span><strong>{{ c.cohorts.military.count }}</strong><small translate="no" :title="c.cohorts.military.source">{{ c.cohorts.military.source }}</small></div>
        <div v-class-toggle="{ unknown: c.cohorts['ais-live-vessels'].unknown }" role="listitem" data-context-cohort="ais-live-vessels"><span translate="no">AIS</span><strong>{{ c.cohorts['ais-live-vessels'].count }}</strong><small translate="no" :title="c.cohorts['ais-live-vessels'].source">{{ c.cohorts['ais-live-vessels'].source }}</small></div>
        <div v-class-toggle="{ unknown: c.cohorts['military-installations'].unknown }" role="listitem" data-context-cohort="military-installations"><span>{{ t('SITE') }}</span><strong>{{ c.cohorts['military-installations'].count }}</strong><small translate="no" :title="c.cohorts['military-installations'].source">{{ c.cohorts['military-installations'].source }}</small></div>
      </div>
      <div class="cockpit-context-nearest">
        <UiIcon id="cockpit-context-direction" v-class-toggle="{ unknown: c.direction.unknown }" name="navigation" :size="null" :style="directionStyle" />
        <div>
          <small>{{ t('NEAREST OBSERVED / MAPPED') }}</small>
          <strong id="cockpit-context-nearest-label" :aria-label="c.nearest.ariaLabel ?? undefined">{{ c.nearest.label }}</strong>
        </div>
        <span id="cockpit-context-bearing">{{ c.bearing }}</span>
        <span id="cockpit-context-distance" :aria-label="c.distance.ariaLabel ?? undefined">{{ c.distance.text }}</span>
      </div>
    </template>
    <footer class="cockpit-context-footer">
      <span v-if="showContactDetails" id="cockpit-context-uncertainty">{{ c.uncertainty }}</span>
      <UiButton id="cockpit-weather-toggle" class="cockpit-context-weather" :aria-label="weatherLabel" :pressed="Boolean(c.weather)" :title="weatherLabel">
        <span>{{ t('WX') }}</span>
        <strong id="cockpit-weather-state">{{ c.weather ? t('ON') : t('OFF') }}</strong>
      </UiButton>
      <time v-if="showContactDetails" id="cockpit-context-updated">{{ c.updated }}</time>
    </footer>
  </aside>
</template>
