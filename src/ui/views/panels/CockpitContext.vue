<script setup>
import { storeToRefs } from 'pinia';
import { computed, nextTick, useTemplateRef, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import { createContextState } from '../../cockpitContextState.js';
import { vClassToggle } from '../../rail/classToggle.js';
import { vFocusSafeChildren } from '../../rail/focusSafeChildren.js';
import { useCockpitStore } from '../../stores/cockpit.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';

// The Cockpit Contact card. The Cockpit controller presents its domain,
// subject, ring pager, radius pill, cohort tiles, next-up preview and
// weather toggle; until it does, the card shows the state it starts in. Its
// visibility and collapse render from the presence; its layout stays with
// the controller, and the controls keep its listeners.
const { presence, context } = storeToRefs(useCockpitStore());
const initial = createContextState();
const c = computed(() => context.value ?? initial);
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
const nearestButtonLabel = computed(() =>
  c.value.nearest.ariaLabel
    ? t('Next in range: {label}', { label: c.value.nearest.ariaLabel })
    : t('Next contact in range (])'),
);
const roster = computed(() => c.value.roster ?? []);
const uncertaintyParts = computed(() =>
  String(c.value.uncertainty || '')
    .split(' · ')
    .filter(Boolean),
);
const contextCard = useTemplateRef('contextCard');

/** Keep keyboard focus inside Contact when a focused roster row leaves or Next/Prev disables. */
function restoreContactFocus() {
  const card = contextCard.value;
  if (!card) return;
  const nearest = card.querySelector('#cockpit-context-nearest-btn');
  if (c.value.canNext && nearest && !nearest.disabled) {
    nearest.focus({ preventScroll: true });
    return;
  }
  const firstRoster = card.querySelector(
    '.cockpit-context-roster-row:not(:disabled)',
  );
  if (roster.value.length > 0 && firstRoster) {
    firstRoster.focus({ preventScroll: true });
    return;
  }
  const nextBtn = card.querySelector('#cockpit-context-next');
  if (c.value.canNext && nextBtn && !nextBtn.disabled) {
    nextBtn.focus({ preventScroll: true });
    return;
  }
  const prevBtn = card.querySelector('#cockpit-context-previous');
  if (c.value.canPrevious && prevBtn && !prevBtn.disabled) {
    prevBtn.focus({ preventScroll: true });
    return;
  }
  card.querySelector('#cockpit-context-toggle')?.focus({ preventScroll: true });
}

watch(
  () => roster.value.length,
  (length) => {
    if (length > 0) return;
    const rosterEl = contextCard.value?.querySelector('#cockpit-context-roster');
    if (rosterEl && rosterEl.contains(document.activeElement)) {
      restoreContactFocus();
      nextTick(() => {
        if (!contextCard.value?.contains(document.activeElement)) {
          restoreContactFocus();
        }
      });
    }
  },
  { flush: 'pre' },
);

watch(
  () => c.value.canNext,
  (canNext) => {
    const activeId = document.activeElement?.id;
    if (
      !canNext &&
      (activeId === 'cockpit-context-nearest-btn' ||
        activeId === 'cockpit-context-next')
    ) {
      restoreContactFocus();
      nextTick(() => {
        if (
          !contextCard.value?.contains(document.activeElement) ||
          document.activeElement?.disabled
        ) {
          restoreContactFocus();
        }
      });
    }
  },
  { flush: 'pre' },
);

watch(
  () => c.value.canPrevious,
  (canPrevious) => {
    if (
      !canPrevious &&
      document.activeElement?.id === 'cockpit-context-previous'
    ) {
      restoreContactFocus();
      nextTick(() => {
        if (
          !contextCard.value?.contains(document.activeElement) ||
          document.activeElement?.disabled
        ) {
          restoreContactFocus();
        }
      });
    }
  },
  { flush: 'pre' },
);

function tileAriaLabel(tile) {
  if (!tile.filterable) return undefined;
  return tile.active
    ? t('Clear {label} filter', { label: tile.label })
    : t('Filter nearby contacts to {label}', { label: tile.label });
}
function onTileKeyDown(tile, event) {
  if (!tile.filterable) return;
  event.preventDefault();
  event.currentTarget?.click?.();
}
</script>

<template>
  <aside
    id="cockpit-context"
    ref="contextCard"
    class="cockpit-context-window"
    :aria-label="t('Contact cockpit summary')"
    :hidden="!presence?.context"
    :data-domain="c.domain ?? undefined"
    :data-state="c.state ?? undefined"
    :data-collapsed="presence ? String(collapsed) : undefined"
    :data-has-roster="roster.length ? 'true' : undefined"
  >
    <header class="cockpit-card-header cockpit-context-header">
      <div class="cockpit-context-row-top">
        <span class="cockpit-card-kicker cockpit-context-kicker">{{ t('CONTACT') }}</span>
        <nav class="cockpit-card-actions cockpit-context-actions" :aria-label="t('Contact navigation')">
          <UiButton
            id="cockpit-context-previous"
            :disabled="!c.canPrevious"
            :aria-label="t('Previous contact in range ([)')"
            :title="t('Previous contact in range ([)')"
            aria-keyshortcuts="["
          >
            <UiIcon name="skip_previous" :size="null" />
          </UiButton>
          <span id="cockpit-context-position" aria-live="polite">{{ c.position }}</span>
          <UiButton
            id="cockpit-context-next"
            :disabled="!c.canNext"
            :aria-label="t('Next contact in range (])')"
            :title="t('Next contact in range (])')"
            aria-keyshortcuts="]"
          >
            <UiIcon name="skip_next" :size="null" />
          </UiButton>
          <UiButton
            id="cockpit-context-toggle"
            :aria-label="collapsed ? t('Expand Contact panel') : t('Collapse Contact panel')"
            :aria-expanded="String(!collapsed)"
            :title="collapsed ? t('Expand contact panel') : t('Collapse contact panel')"
          >
            <UiIcon :name="collapsed ? 'left_panel_open' : 'left_panel_close'" :size="null" />
          </UiButton>
        </nav>
      </div>
      <div class="cockpit-context-row-subject">
        <strong id="cockpit-context-subject">{{ c.subject }}</strong>
        <UiButton
          id="cockpit-context-radius"
          class="cockpit-context-radius"
          :aria-label="c.radius.ariaLabel ?? undefined"
          :title="c.radius.ariaLabel ?? undefined"
        >{{ c.radius.label }}</UiButton>
      </div>
      <span class="cockpit-context-qualifier">{{ t('CONTEXT ONLY') }}</span>
    </header>
    <div class="cockpit-context-cohorts" role="list" :aria-label="t('Nearby cohort counts')">
      <div
        v-for="tile in c.tiles"
        :key="tile.id"
        v-class-toggle="{
          unknown: tile.unknown,
          off: tile.off,
          filterable: Boolean(tile.filterable),
          'is-filtered': Boolean(tile.active),
        }"
        :role="tile.filterable ? 'button' : 'listitem'"
        :tabindex="tile.filterable ? 0 : undefined"
        :aria-pressed="tile.filterable ? String(Boolean(tile.active)) : undefined"
        :aria-label="tileAriaLabel(tile)"
        :data-context-cohort="tile.id"
        :title="tile.source"
        @keydown.enter="onTileKeyDown(tile, $event)"
        @keydown.space="onTileKeyDown(tile, $event)"
      >
        <span :translate="tile.translateLabel ? undefined : 'no'">{{ tile.label }}</span>
        <strong>{{ tile.count }}</strong>
        <small translate="no" :title="tile.source">{{ tile.source }}</small>
      </div>
    </div>
    <UiButton
      id="cockpit-context-nearest-btn"
      class="cockpit-context-nearest"
      :disabled="!c.canNext"
      :aria-label="nearestButtonLabel"
      :title="t('Next contact in range (])')"
      aria-keyshortcuts="]"
    >
      <UiIcon id="cockpit-context-direction" v-class-toggle="{ unknown: c.direction.unknown }" name="navigation" :size="null" :style="directionStyle" />
      <span class="cockpit-context-nearest-body">
        <span class="cockpit-context-nearest-head">
          <small>{{ t('NEXT IN RANGE') }}</small>
          <kbd class="cockpit-context-keycap" aria-hidden="true">]</kbd>
        </span>
        <strong id="cockpit-context-nearest-label" :aria-label="c.nearest.ariaLabel ?? undefined">{{ c.nearest.label }}</strong>
      </span>
      <span id="cockpit-context-bearing">{{ c.bearing }}</span>
      <span id="cockpit-context-distance" :aria-label="c.distance.ariaLabel ?? undefined">{{ c.distance.text }}</span>
    </UiButton>
    <ul
      v-if="roster.length"
      id="cockpit-context-roster"
      v-focus-safe-children="restoreContactFocus"
      class="cockpit-context-roster"
      :aria-label="t('Quick-hop contacts')"
    >
      <li
        v-for="item in roster"
        :key="item.key"
        class="cockpit-context-roster-item"
      >
        <UiButton
          class="cockpit-context-roster-row"
          :data-nearby-hop-layer="item.layerId"
          :data-nearby-hop-id="item.id"
          :aria-label="t('Hop to {label}', { label: item.label })"
          :title="t('Hop to {label}', { label: item.label })"
        >
          <UiIcon
            name="navigation"
            class="cockpit-context-roster-arrow"
            v-class-toggle="{ unknown: item.direction.unknown }"
            :size="null"
            :style="item.direction.angle === null ? undefined : { transform: `rotate(${item.direction.angle}deg)` }"
          />
          <strong class="cockpit-context-roster-label">{{ item.label }}</strong>
          <span class="cockpit-context-roster-bearing">{{ item.bearing }}</span>
          <span class="cockpit-context-roster-distance">{{ item.distance }}</span>
        </UiButton>
      </li>
    </ul>
    <footer class="cockpit-context-footer">
      <span id="cockpit-context-uncertainty" :title="c.uncertainty || undefined"
        ><template v-for="(part, idx) in uncertaintyParts" :key="idx"
          ><span v-if="idx > 0" class="cockpit-context-uncertainty-sep"> · </span><span class="cockpit-context-uncertainty-line">{{ part }}</span></template
        ></span
      >
      <UiButton
        id="cockpit-weather-toggle"
        class="cockpit-context-weather"
        :hidden="c.domain !== 'aircraft'"
        :aria-label="weatherLabel"
        :pressed="Boolean(c.weather)"
        :title="weatherLabel"
      >
        <span>{{ t('WX') }}</span>
        <strong id="cockpit-weather-state">{{ c.weather ? t('ON') : t('OFF') }}</strong>
      </UiButton>
      <time id="cockpit-context-updated">{{ c.updated }}</time>
    </footer>
  </aside>
</template>
