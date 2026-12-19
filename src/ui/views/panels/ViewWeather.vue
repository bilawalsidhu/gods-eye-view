<script setup>
import { computed } from 'vue';
import { t } from '../../../i18n/index.js';
import UiIcon from '../../kit/UiIcon.vue';
import CamsCredit from './CamsCredit.vue';

const props = defineProps({
  pointWeather: Boolean,
  weatherRows: { type: Array, default: () => [] },
  weatherNow: { type: Object, default: null },
  weatherFailed: Boolean,
  weatherIcon: { type: String, default: '' },
});
const live = computed(() => props.pointWeather && !props.weatherFailed);
</script>

<template>
      <div v-if="live || weatherRows.length" class="spot-conditions__weather view-context__weather" data-context-section="weather" :class="{ 'view-context__weather--globe': !live }" :aria-busy="String(live && !weatherNow)">
        <h4 v-if="!live" class="view-context__label view-context__weather-title">{{ t('Weather') }}</h4>
        <template v-if="live && weatherNow">
          <div class="spot-conditions__weather-now">
            <div class="view-context__temperature">
              <UiIcon class="spot-conditions__weather-icon" :name="weatherIcon" :size="null" />
              <strong>{{ weatherNow.temperature }}</strong>
            </div>
            <span :title="[weatherNow.conditions, weatherNow.stale].filter(Boolean).join(' · ')">{{ weatherNow.conditions }}<template v-if="weatherNow.stale"> · {{ weatherNow.stale }}</template></span>
            <a v-if="weatherNow.weatherCredit" class="ui-chip view-context__weather-source" href="https://open-meteo.com/" target="_blank" rel="noopener" :aria-label="t('Weather data by Open-Meteo.com')" translate="no">Open-Meteo</a>
          </div>
          <dl v-if="weatherNow.facts.length" class="spot-conditions__weather-facts" :style="{ gridTemplateColumns: `repeat(${weatherNow.facts.length}, minmax(0, 1fr))` }">
            <div v-for="fact in weatherNow.facts" :key="fact.label" :title="`${fact.label} · ${fact.value}`">
              <dt>{{ fact.label }}</dt>
              <dd>{{ fact.value }}</dd>
            </div>
          </dl>
        </template>
        <p v-else-if="live" class="spot-conditions__loading spot-conditions__weather-wait">{{ t('Reading conditions here…') }}</p>
        <ul v-if="weatherRows.length" class="view-context__weather-layers" :aria-label="t('At the centre of the view')">
          <li v-for="tile in weatherRows" :key="tile.id" :data-layer="tile.id" :title="tile.detail || undefined">
            <i class="view-context__dot" :class="`view-context__dot--${tile.tone}`" role="img" :aria-label="tile.toneText" :title="tile.toneText"></i>
            <UiIcon :name="tile.icon" :size="null" />
            <span class="view-context__weather-layer-name">{{ tile.name }}</span>
            <strong class="view-context__weather-layer-value" :data-reading="tile.reading ? '' : undefined" :title="tile.short ? tile.value : undefined"><i v-if="tile.color" class="view-context__weather-layer-swatch" :style="{ '--field-band': tile.color }" aria-hidden="true"></i>{{ tile.short || tile.value }}</strong>
            <!-- A model estimate says so, and names its source beside it. -->
            <small v-if="tile.detail || tile.age || tile.measure" class="view-context__weather-layer-note">{{ [tile.measure, tile.credit === 'open-meteo' ? t('Model estimate') : tile.detail, tile.age].filter(Boolean).join(' · ') }}</small>
            <span v-if="tile.scale || tile.credit === 'open-meteo'" class="view-context__weather-scale">
              <i v-if="tile.scale" :style="{ background: tile.scale.gradient }" aria-hidden="true"></i>
              <span class="view-context__weather-scale-foot">
                <CamsCredit v-if="tile.credit === 'open-meteo'" link-class="view-context__weather-layer-credit" />
                <small v-if="tile.scale">{{ [tile.scale.label, tile.scale.range].filter(Boolean).join(' · ') }}</small>
              </span>
            </span>
          </li>
        </ul>
      </div>
</template>
