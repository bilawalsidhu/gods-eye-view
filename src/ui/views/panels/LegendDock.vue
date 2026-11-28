<script setup>
import { computed, ref } from 'vue';
import { storeToRefs } from 'pinia';
import { formatNumber, t } from '../../../i18n/index.js';
import { shownLayerName } from '../../layerNames.js';
import { useEntityCardStore } from '../../stores/entityCard.js';
import { useWorldTimeStore } from '../../stores/worldTime.js';
import UiButton from '../../kit/UiButton.vue';
import UiCloseButton from '../../kit/UiCloseButton.vue';
import UiIcon from '../../kit/UiIcon.vue';

/**
 * Compact floating Legend Dock.
 *
 * Reads active layers generically via `layer.getLegend?.()`, falling back to
 * normalizing `layer.getRowControls?.()` (`legend` stops or `slider.track`
 * ramps such as Active Fires). Stays collapsed to a single pill until opened,
 * hides completely when no active layer carries a legend, and lets the user
 * pin a temporal layer onto the World Timeline activity sparkline.
 */

const SPARKLINE_ELIGIBLE = new Set([
  'flights',
  'military',
  'ais-live-vessels',
  'vessels',
  'local-firms',
  'firms',
  'gnss-integrity',
  'earthquakes',
  'weather-cyclones',
]);

const cards = useEntityCardStore();
const worldTime = useWorldTimeStore();
const { inspectorRows, layerRevision, managerVersion } = storeToRefs(cards);
const { time, pinnedSparklineLayer } = storeToRefs(worldTime);
const open = ref(false);

function normalizeLegend(row, layer) {
  const custom = layer?.getLegend?.();
  if (custom && (custom.entries?.length || custom.gradient)) {
    return {
      id: row.id,
      name: custom.title || shownLayerName(row.name, row.id),
      entries: custom.entries ?? [],
      gradient: custom.gradient ?? null,
      ticks: custom.ticks ?? [],
      categorical: custom.categorical !== false,
      info: custom.info ?? '',
      blurb: custom.blurb ?? '',
      count: Number.isFinite(row.stats?.count) ? row.stats.count : null,
      pinnable: SPARKLINE_ELIGIBLE.has(row.id) && Boolean(time.value.span),
    };
  }
  const controls = layer?.getRowControls?.();
  if (!controls) return null;
  if (Array.isArray(controls.legend) && controls.legend.length > 0) {
    const blurb = controls.legend.find((entry) => entry?.blurb)?.blurb ?? '';
    return {
      id: row.id,
      name: shownLayerName(row.name, row.id),
      entries: controls.legend.map((entry) => ({
        label: entry.label,
        color: entry.color,
        count: Number.isFinite(entry.count) ? entry.count : null,
      })),
      gradient: null,
      ticks: [],
      categorical: controls.legendCategorical !== false,
      info: controls.info || '',
      blurb,
      count: Number.isFinite(row.stats?.count) ? row.stats.count : null,
      pinnable: SPARKLINE_ELIGIBLE.has(row.id) && Boolean(time.value.span),
    };
  }
  if (controls.slider?.track) {
    return {
      id: row.id,
      name: shownLayerName(row.name, row.id),
      entries: [],
      gradient: controls.slider.track,
      ticks: controls.slider.ticks ?? [],
      categorical: false,
      info: controls.info || '',
      blurb: controls.slider.label || '',
      count: Number.isFinite(row.stats?.count) ? row.stats.count : null,
      pinnable: SPARKLINE_ELIGIBLE.has(row.id) && Boolean(time.value.span),
    };
  }
  return null;
}

const legends = computed(() => {
  void layerRevision.value;
  void managerVersion.value;
  void inspectorRows.value;
  void time.value.timeMs;
  const rows = cards.allLayers?.() ?? inspectorRows.value ?? [];
  const list = [];
  for (const row of rows) {
    if (!row?.enabled) continue;
    const layer = cards.layerModule(row.id);
    if (!layer) continue;
    const stats = layer.getStats?.() ?? row.stats ?? null;
    const item = normalizeLegend({ ...row, stats }, layer);
    if (item) list.push(item);
  }
  return list;
});

function togglePin(id) {
  worldTime.setPinnedSparklineLayer(
    pinnedSparklineLayer.value === id ? null : id,
  );
}
</script>

<template>
  <aside
    v-if="legends.length > 0"
    id="legend-dock"
    class="legend-dock"
    :class="{ 'is-open': open, 'is-replay': !time.live }"
    aria-label="Map legend"
  >
    <UiButton
      v-if="!open"
      class="legend-dock__pill"
      :pressed="false"
      aria-label="Show map legend"
      title="Show map legend"
      @click="open = true"
    >
      <span class="legend-dock__swatches" aria-hidden="true">
        <template v-for="item in legends.slice(0, 3)" :key="item.id">
          <span
            v-if="item.gradient"
            class="legend-dock__dot is-ramp"
            :style="{ background: item.gradient }"
          ></span>
          <span
            v-else-if="item.entries[0]?.color"
            class="legend-dock__dot"
            :style="{ background: item.entries[0].color }"
          ></span>
        </template>
      </span>
      <span class="legend-dock__pill-label">Legend</span>
      <span class="legend-dock__pill-count">{{ legends.length }}</span>
    </UiButton>

    <div v-else class="legend-dock__panel" role="region" aria-label="Map legend">
      <header class="legend-dock__head">
        <span class="legend-dock__title">
          <UiIcon name="palette" />
          <span>Legend</span>
          <span v-if="!time.live" class="legend-dock__badge">REPLAY</span>
        </span>
        <UiCloseButton
          class="legend-dock__close"
          aria-label="Hide map legend"
          @click="open = false"
        />
      </header>

      <div class="legend-dock__list">
        <section v-for="item in legends" :key="item.id" class="legend-dock__group">
          <div class="legend-dock__group-head">
            <span class="legend-dock__group-name">{{ item.name }}</span>
            <span class="legend-dock__group-meta">
              <span v-if="item.count !== null" class="legend-dock__group-count">
                {{ formatNumber(item.count) }}
              </span>
              <UiButton
                v-if="item.pinnable"
                class="legend-dock__pin"
                :pressed="pinnedSparklineLayer === item.id"
                :title="
                  pinnedSparklineLayer === item.id
                    ? 'Unpin from timeline sparkline'
                    : 'Pin on timeline sparkline'
                "
                :aria-label="
                  pinnedSparklineLayer === item.id
                    ? 'Unpin from timeline sparkline'
                    : 'Pin on timeline sparkline'
                "
                @click="togglePin(item.id)"
              >
                <UiIcon name="show_chart" />
              </UiButton>
            </span>
          </div>

          <div v-if="item.gradient" class="legend-dock__ramp">
            <div
              class="legend-dock__ramp-bar"
              :style="{ background: item.gradient }"
            ></div>
            <div v-if="item.ticks.length" class="legend-dock__ramp-ticks">
              <span v-for="tick in item.ticks" :key="tick.label">{{ tick.label }}</span>
            </div>
          </div>

          <ul v-else-if="item.entries.length" class="legend-dock__entries">
            <li
              v-for="(entry, index) in item.entries"
              :key="`${item.id}:${index}`"
              class="legend-dock__entry"
            >
              <span
                class="legend-dock__swatch"
                :style="{ background: entry.color }"
                aria-hidden="true"
              ></span>
              <span class="legend-dock__entry-label">{{ entry.label }}</span>
              <span
                v-if="entry.count !== null"
                class="legend-dock__entry-count"
              >
                {{ formatNumber(entry.count) }}
              </span>
            </li>
          </ul>

          <p v-if="item.info" class="legend-dock__info">{{ item.info }}</p>
        </section>
      </div>
    </div>
  </aside>
</template>
