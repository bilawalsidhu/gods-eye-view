<script setup>
import { computed } from 'vue';
import { t } from '../../i18n/index.js';
import { partitionInlineCredits } from '../creditsView.js';
import UiButton from '../kit/UiButton.vue';
import UiDialog from '../kit/UiDialog.vue';
import UiDialogHeader from '../kit/UiDialogHeader.vue';
import CreditItem from './CreditItem.vue';

// The quiet single-line attribution strip at the bottom left (`#gev-credits`),
// its hover/focus popover for clipped supplier lists, and the bottom-left
// native modal "Map & Data Sources" dialog (`#gev-credits-panel`). The owner
// (`src/ui/creditsView.js`) tracks the credits shown, modal/popover state,
// backdrop dismissal, and focus restoration.
const props = defineProps({
  to: { type: Object, required: true },
  panelId: { type: String, required: true },
  /** The credits on the inline strip, once each. */
  inline: { type: Array, required: true },
  /** Non-inline credits (active non-inline + catalog), once each. */
  listed: { type: Array, required: true },
  /** Active non-inline credits for the current view (e.g. terrain, dynamic overlays). */
  active: { type: Array, default: () => [] },
  /** Always-registered startup catalog sources (CesiumJS + layer directory). */
  catalog: { type: Array, default: () => [] },
  open: { type: Boolean, default: false },
  popoverOpen: { type: Boolean, default: false },
  /** A locale change redraws the view and dialog because `t()` is not reactive. */
  locale: { type: String, default: '' },
  elements: { type: Object, required: true },
  onExpand: { type: Function, default: () => {} },
  onClose: { type: Function, default: () => {} },
  onPopoverChange: { type: Function, default: () => {} },
});

/** Between pinned credits and before the Data attribution trigger. */
const SEPARATOR = ' · ';
/** A credit's key: the same text and link are one credit. */
const key = (credit) => `${credit.text}\u0000${credit.href ?? ''}`;
// Re-evaluate `t()` inside slotted UiButton whenever the view re-renders.
const redrawWithView = true;
/** Keep `name`'s element for the owner. */
const keep = (name) => (element) => {
  props.elements[name] = element?.$el ?? element;
};
/** Keep the header's close button, which the owner focuses. */
const keepClose = (header) => {
  props.elements.close = header?.closeElement ?? null;
};

const partitioned = computed(() => partitionInlineCredits(props.inline));
const pinnedCredits = computed(() => partitioned.value.pinned);
const supplierText = computed(() => partitioned.value.suppliers.join(', '));
const lastPinnedIsLogo = computed(() =>
  Boolean(pinnedCredits.value.at(-1)?.logoUrl),
);
const hasLineContent = computed(
  () => pinnedCredits.value.length > 0 || supplierText.value.length > 0,
);
const fullInlineText = computed(() => {
  const lead = pinnedCredits.value
    .filter((credit) => !credit.logoUrl)
    .map((credit) => credit.text)
    .join(' · ');
  if (lead && supplierText.value) return `${lead} — ${supplierText.value}`;
  return supplierText.value || lead;
});
const hasActiveInDrawer = computed(
  () => hasLineContent.value || props.active.length > 0,
);
const hasSplitSections = computed(() => props.catalog.length > 0);

const EXPAND_DRAG_THRESHOLD_PX = 10;
const canHover =
  typeof window === 'undefined' ||
  typeof window.matchMedia !== 'function' ||
  !window.matchMedia('(hover: none)').matches;
let expandPress = null;

function isSupplierTruncated() {
  const el = props.elements.suppliers;
  if (!el) return false;
  if (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1) return true;
  // In headless / jsdom test environments without layout metrics, fall back to
  // a conservative character threshold so focus/hover tests remain deterministic.
  return el.clientWidth === 0 && supplierText.value.length > 36;
}

function handleSuppliersEnter() {
  if (isSupplierTruncated()) props.onPopoverChange(true);
}

function handleSuppliersLeave() {
  props.onPopoverChange(false);
}

function handleExpandPointerDown(event) {
  expandPress = {
    x: event.clientX,
    y: event.clientY,
    dragged: false,
  };
}

function handleExpandPointerMove(event) {
  if (!expandPress || expandPress.dragged) return;
  if (
    Math.hypot(event.clientX - expandPress.x, event.clientY - expandPress.y) >
    EXPAND_DRAG_THRESHOLD_PX
  ) {
    expandPress.dragged = true;
  }
}

function handleExpandPointerCancel() {
  expandPress = null;
}

function handleExpandClick(event) {
  const press = expandPress;
  expandPress = null;
  // Pointer clicks (detail > 0) must originate on Data attribution and stay still so a
  // globe pan/pinch ending on the button never triggers the Data attribution sheet.
  // Keyboard activation and programmatic clicks (detail === 0) pass through.
  if (event?.detail > 0) {
    if (!press || press.dragged) return;
    if (
      Math.hypot(event.clientX - press.x, event.clientY - press.y) >
      EXPAND_DRAG_THRESHOLD_PX
    ) {
      return;
    }
  }
  props.onExpand();
}
</script>

<template>
  <Teleport :to="props.to"
    ><div id="gev-credits" :ref="keep('bar')" class="gev-credits" tabindex="-1"
      ><span :ref="keep('line')" class="gev-credits-line"
        ><template v-for="(credit, i) in pinnedCredits" :key="key(credit)"
          ><span v-if="i" class="gev-credits-sep" aria-hidden="true">{{
            SEPARATOR
          }}</span
          ><CreditItem
            :credit="credit"
            :class="{ 'gev-credit--pinned': credit.pinned }" /></template
        ><span
          v-if="pinnedCredits.length && supplierText && !lastPinnedIsLogo"
          class="gev-credits-sep"
          aria-hidden="true"
          >{{ SEPARATOR }}</span
        ><span
          v-if="supplierText"
          :ref="keep('suppliers')"
          class="gev-credits-suppliers"
          :title="fullInlineText"
          :tabindex="canHover ? 0 : undefined"
          :aria-describedby="
            props.popoverOpen ? `${props.panelId}-popover` : undefined
          "
          @mouseenter="handleSuppliersEnter"
          @mouseleave="handleSuppliersLeave"
          @focus="handleSuppliersEnter"
          @blur="handleSuppliersLeave"
          >{{ supplierText }}</span
        ><span
          v-if="hasLineContent && props.listed.length > 0"
          class="gev-credits-sep"
          aria-hidden="true"
          >{{ SEPARATOR }}</span
        ></span
      ><UiButton
        :ref="keep('expand')"
        class="gev-credits-expand"
        aria-haspopup="dialog"
        :aria-controls="props.panelId"
        :aria-expanded="String(props.open)"
        :hidden="props.listed.length === 0"
        @pointerdown="handleExpandPointerDown"
        @pointermove="handleExpandPointerMove"
        @pointercancel="handleExpandPointerCancel"
        @click="handleExpandClick"
        ><template v-if="redrawWithView" #default>{{
          t('Data attribution')
        }}</template></UiButton
      ><div
        v-if="props.popoverOpen && supplierText"
        :id="`${props.panelId}-popover`"
        class="gev-credits-popover"
        role="tooltip"
        ><div class="gev-credits-popover-kicker">{{ t('On the map now') }}</div
        ><div class="gev-credits-popover-text">{{ fullInlineText }}</div></div
      ></div
    ><UiDialog
      :id="props.panelId"
      :ref="keep('panel')"
      :lang="props.locale"
      :open="props.open"
      @dismiss="props.onClose()"
      @browser-close="props.onClose()"
      class="ui-dialog-frame gev-credits-panel"
      role="dialog"
      :aria-modal="props.open ? 'true' : undefined"
      tabindex="-1"
      :aria-labelledby="`${props.panelId}-title`"
      :hidden="!props.open"
      ><UiDialogHeader
        :ref="keepClose"
        class="gev-credits-header"
        :title-id="`${props.panelId}-title`"
        :close-label="t('Close data attribution')"
        @close="props.onClose()"
        >{{ t('Map & Data Sources') }}</UiDialogHeader
      ><div class="gev-credits-body"
        ><section
          v-if="hasActiveInDrawer || hasSplitSections"
          class="gev-credits-section"
          data-section="active"
          ><div v-if="hasSplitSections" class="gev-credits-section-head"
            ><span class="gev-credits-section-label">{{
              t('On the map now')
            }}</span></div
          ><div v-if="hasLineContent" class="gev-credits-active-card"
            ><div v-if="pinnedCredits.length" class="gev-credits-active-marks"
              ><template v-for="(credit, i) in pinnedCredits" :key="key(credit)"
                >{{ i ? SEPARATOR : ''
                }}<CreditItem :credit="credit" /></template></div
            ><div v-if="supplierText" class="gev-credits-active-suppliers">{{
              supplierText
            }}</div></div
          ><ul v-if="props.active.length" class="gev-credits-list"
            ><li v-for="credit in props.active" :key="key(credit)"
              ><CreditItem :credit="credit" /></li></ul
          ><p
            v-else-if="!hasLineContent && hasSplitSections"
            class="gev-credits-empty"
            >{{ t('No active map or layer sources in this view.') }}</p
          ></section
        ><section
          v-if="props.catalog.length"
          class="gev-credits-section"
          data-section="catalog"
          ><div class="gev-credits-section-head"
            ><span
              class="gev-credits-section-label gev-credits-section-label--muted"
              >{{ t('All sources') }}</span
            ><span class="gev-credits-count">{{
              props.catalog.length
            }}</span></div
          ><ul class="gev-credits-list"
            ><li v-for="credit in props.catalog" :key="key(credit)"
              ><CreditItem
                :credit="credit" /></li></ul></section></div></UiDialog
  ></Teleport>
</template>
