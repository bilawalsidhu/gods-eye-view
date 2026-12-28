<script setup>
import { onBeforeUpdate } from 'vue';
import { retainedRowPanelId } from './rowPanelPlacement.js';
import RailChips from '../rail/RailChips.vue';
import RailRowList from '../rail/RailRowList.vue';
import RowPanel from './RowPanel.vue';
import RowRange from './RowRange.vue';
import RowSlider from './RowSlider.vue';
import RowSwitch from './RowSwitch.vue';
import RowText from './RowText.vue';
import UiChip from '../kit/UiChip.vue';
import UiIcon from '../kit/UiIcon.vue';
import UiButton from '../kit/UiButton.vue';
import UiToggle from '../kit/UiToggle.vue';
import { vClassToggle } from '../rail/classToggle.js';

// The data layer rows under their group headings. LayerPanel presents every
// value; clicks reach it with the layer id, and it re-reads the live
// descriptor before acting. A row's toggle reads ON or OFF; what its feed or
// lifecycle is doing (Stale, Unavailable, Enabling) is the chip before it.
const props = defineProps({
  items: { type: Array, required: true },
  filtered: Set,
  onToggle: { type: Function, default: () => {} },
  onPin: { type: Function, default: () => {} },
  onChip: { type: Function, default: () => {} },
  onListItem: { type: Function, default: () => {} },
  onSlider: { type: Function, default: () => {} },
  onRange: { type: Function, default: () => {} },
});

function rowPanel(item) {
  return (
    retainedRowPanelId(item.id) ||
    (item.controls?.hidden ? null : item.controls?.panel)
  );
}

// Turning off a layer or losing a provider key can remove the focused control.
onBeforeUpdate(() => {
  const focused = globalThis.document?.activeElement;
  const row = focused?.closest('.data-toggle-controls')?.parentElement;
  if (!row) return;
  const item = props.items.find((entry) => entry.id === row.dataset.layerId);
  const sliderId = focused.dataset.sliderId;
  // A chip that goes (Clear reading) hands focus to the first chip that stays.
  const chipId = focused.dataset.chipId;
  const kept = new Set([
    ...(item?.controls?.chips || []).map((chip) => chip.id),
    ...(item?.controls?.segmented?.options || []).map((option) => option.id),
  ]);
  if (
    item &&
    !props.filtered?.has(item.key) &&
    chipId &&
    !item.controls?.hidden &&
    !kept.has(chipId)
  ) {
    const next = [
      ...row.querySelectorAll('.data-toggle-controls [data-chip-id]'),
    ].find((node) => node !== focused && kept.has(node.dataset.chipId));
    (next || row.querySelector('.data-toggle-btn'))?.focus({
      preventScroll: true,
    });
    return;
  }
  if (
    item &&
    !props.filtered?.has(item.key) &&
    (!item.controls ||
      item.controls.hidden ||
      (sliderId && sliderId !== item.controls.slider?.id))
  )
    row.querySelector('.data-toggle-btn')?.focus({ preventScroll: true });
});
</script>

<template>
  <template v-for="item in items" :key="item.key"
    ><h3
      v-if="item.heading"
      class="data-layer-group-heading"
      v-class-toggle="{ 'is-filtered': filtered?.has(item.key) }"
      :data-group="item.key"
      >{{ item.heading }}</h3
    ><div
      v-else
      class="data-toggle-row"
      v-class-toggle="{
        'data-toggle-row--count-line': item.count?.countLine,
        'is-filtered': filtered?.has(item.key),
      }"
      :data-layer-id="item.id"
      :data-layer-name="item.englishName"
      :data-library-entry="item.libraryEntry || undefined"
      ><div class="data-toggle-head"
        ><UiIcon
          class="data-icon"
          :name="item.icon || 'layers'"
          :size="null" /><div class="data-toggle-top"
          ><div class="data-toggle-left"
            ><RowText class="data-name" :text="item.name" /></div
          ><div class="data-toggle-right"
            ><UiButton
              v-if="item.auto"
              class="data-auto-chip"
              :title="item.auto.title"
              :aria-label="item.auto.title"
              @click="onPin(item.id)"
              >{{ item.auto.text }}</UiButton
            ><RowText
              v-if="item.count"
              :class="[
                'data-count',
                {
                  'data-count-empty': item.count.empty,
                  'data-count-cap': item.count.cap,
                },
              ]"
              :text="item.count.text" /><UiChip
              v-if="item.toggle.status"
              class="data-toggle-status"
              :data-status="item.toggle.status.state"
              >{{ item.toggle.status.text }}</UiChip
            ><UiToggle
              :class="['data-toggle-btn', item.toggle.classes]"
              :pressed="item.toggle.pressed"
              :data-feed-state="item.toggle.feedState"
              :aria-disabled="String(item.toggle.ariaDisabled)"
              :aria-busy="String(item.toggle.ariaBusy)"
              :title="item.toggle.title"
              :aria-label="item.toggle.ariaLabel"
              @click="onToggle(item.id)" /></div></div
        ><div class="data-toggle-meta"
          ><span
            v-if="item.swatch"
            class="data-swatch"
            :role="item.swatch.label ? 'img' : undefined"
            :aria-label="item.swatch.label || undefined"
            :aria-hidden="item.swatch.label ? undefined : 'true'"
            ><span
              v-for="(dot, index) in item.swatch.dots"
              :key="index"
              class="data-swatch-dot"
              :title="dot.title || undefined"
              :style="
                dot.hollow
                  ? {
                      background: 'transparent',
                      boxShadow: `inset 0 0 0 1.5px ${dot.color}`,
                    }
                  : { background: dot.color }
              "
            ></span></span
          ><RowText :text="item.meta" /></div></div
      ><template v-if="item.controls"
        ><div class="data-toggle-controls" :hidden="item.controls.hidden"
          ><RailChips
            :chips="item.controls.chips"
            :on-select="(chip) => onChip(item.id, chip.id)"
          /><RowSwitch
            v-if="item.controls.segmented"
            :segmented="item.controls.segmented"
            :on-select="(optionId) => onChip(item.id, optionId)"
          /><RowSlider
            v-if="item.controls.slider"
            :key="item.controls.slider.id"
            :slider="item.controls.slider"
            :on-input="
              (value) => onSlider(item.id, item.controls.slider.id, value)
            "
          /><RowRange
            v-if="item.controls.range"
            :range="item.controls.range"
            :on-select="
              (end, value) =>
                onRange(item.id, item.controls.range.id, end, value)
            "
          /><span
            v-for="(entry, index) in item.controls.legend"
            :key="index"
            class="data-toggle-legend-item"
            :title="entry.blurb || undefined"
            ><span
              class="data-toggle-legend-swatch"
              :style="{ background: entry.color }"
            ></span
            ><span>{{ entry.text }}</span></span
          ><div
            v-if="item.controls.info"
            class="data-toggle-controls-info"
            :title="item.controls.info.title"
            :hidden="!item.controls.info.text"
            >{{ item.controls.info.text }}</div
          ><div
            v-if="item.controls.alert != null"
            class="data-toggle-controls-info data-toggle-controls-alert"
            role="status"
            >{{ item.controls.alert }}</div
          ></div
        ></template
      ><RowPanel
        v-if="rowPanel(item)"
        :key="`${item.id}:${rowPanel(item)}`"
        :element-id="rowPanel(item)" /><RailRowList
        v-if="item.controls"
        :list="item.controls.list"
        :on-select="(entry) => onListItem(item.id, entry.id)" /></div
  ></template>
</template>
