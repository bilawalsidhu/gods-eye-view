<script setup>
import { computed } from 'vue';
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import { useScreenAnnotationsStore } from '../../stores/screenAnnotations.js';

// The screen-space annotation board over the page, as the screen annotation
// renderer (src/annotations/screenAnnotationRenderer.js) presents it.
const { board, controls, hud, hudActions } = storeToRefs(
  useScreenAnnotationsStore(),
);

const showHud = computed(
  () =>
    Boolean(hud.value) &&
    ((hud.value.totalCount ?? 0) > 0 || (hud.value.undoCount ?? 0) > 0),
);

// Each element goes to the renderer it was rendered for, which measures it.
const vAnnoElement = {
  mounted(el, { value }) {
    controls.value?.attach(value.owner, value.key, value.kind, el);
  },
  beforeUnmount(el, { value }) {
    controls.value?.attach(value.owner, value.key, value.kind, null);
  },
};
// The draw-on stroke reads solid once its dashoffset transition ends.
const onTransitionEnd = (owner, key) => (event) => {
  if (event.propertyName === 'stroke-dashoffset')
    controls.value?.drawn(owner, key);
};
const display = (value) => (value ? { display: value } : undefined);
const drawStyle = (mark, child) =>
  mark.drawn && child.attrs.class?.includes('gev-draw')
    ? { strokeDasharray: 'none', ...display(child.display) }
    : display(child.display);
const cardStyle = (child) =>
  child.selected ? { stroke: child.fill } : undefined;
</script>

<template>
  <Teleport v-if="board" to="body">
    <div class="gev-screen-whiteboard" :style="board.themeVars">
      <svg
        class="gev-screen-whiteboard-svg"
        preserveAspectRatio="none"
        :viewBox="board.viewBox ?? undefined"
      >
        <defs>
          <marker
            v-for="marker in board.markers"
            :id="`gev-arrow-${marker.key}`"
            :key="marker.key"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6.5"
            markerHeight="6.5"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" :fill="marker.fill" />
          </marker>
        </defs>
        <g
          v-for="mark in board.marks"
          :key="mark.key"
          v-anno-element="{ owner: board.owner, key: mark.key, kind: 'group' }"
          :class="mark.className"
          :opacity="mark.opacity"
          :style="display(mark.display)"
          :onTransitionend="onTransitionEnd(board.owner, mark.key)"
        >
          <template v-for="child in mark.children" :key="child.key">
            <path
              v-if="child.tag === 'path'"
              v-bind="child.attrs"
              :style="drawStyle(mark, child)"
            />
            <circle
              v-else-if="child.tag === 'circle'"
              v-bind="child.attrs"
              :style="display(child.display)"
            />
            <line
              v-else-if="child.tag === 'line'"
              v-bind="child.attrs"
              :style="display(child.display)"
            />
            <g
              v-else-if="child.tag === 'callout'"
              class="gev-anno-callout"
              :class="{
                'is-selected': child.selected,
                'is-transient': child.transient,
              }"
              :transform="child.transform ?? undefined"
            >
              <rect
                rx="2.5"
                class="gev-anno-card"
                :style="cardStyle(child)"
                v-bind="child.card"
              />
              <circle
                v-if="child.transient"
                class="gev-anno-transient-dot"
                cx="7.5"
                :cy="child.midY"
                r="2.8"
                fill="none"
                :stroke="child.fill"
                stroke-width="1.35"
              />
              <rect
                v-else
                class="gev-anno-accent"
                width="2.5"
                rx="1"
                :fill="child.fill"
                v-bind="child.accent"
              />
              <text
                v-anno-element="{
                  owner: board.owner,
                  key: mark.key,
                  kind: 'text',
                }"
                class="gev-anno-text"
                :x="child.textX"
                y="14.5"
              >
                {{ child.text }}
              </text>
            </g>
          </template>
        </g>
      </svg>
    </div>
    <div
      v-if="showHud"
      class="gev-anno-hud-bar"
      :style="board.themeVars"
      data-world-overlay-occluder
      role="status"
      aria-live="polite"
      @mouseenter="hudActions?.pauseUndoTimer?.()"
      @mouseleave="hudActions?.resumeUndoTimer?.()"
      @focusin="hudActions?.pauseUndoTimer?.()"
      @focusout="hudActions?.resumeUndoTimer?.()"
    >
      <template v-if="hud.totalCount === 0 && hud.undoCount > 0">
        <span class="gev-anno-hud-seg">
          <span>{{
            t('Cleared {count}', { count: hud.undoCount })
          }}</span>
          <span class="gev-anno-hud-div" aria-hidden="true" />
          <button
            type="button"
            class="gev-anno-hud-btn is-primary"
            id="gev-anno-undo"
            @click="hudActions?.undoClear?.()"
          >
            {{ t('Undo') }}
          </button>
        </span>
      </template>
      <template v-else>
        <span v-if="hud.transientMark" class="gev-anno-hud-seg">
          <span
            class="gev-anno-hud-cue is-transient"
            :style="{ color: hud.transientMark.colorCss }"
            aria-hidden="true"
          />
          <span class="gev-anno-hud-label">{{
            hud.transientMark.label || t('Search outline')
          }}</span>
          <span class="gev-anno-hud-div" aria-hidden="true" />
          <button
            type="button"
            class="gev-anno-hud-btn is-primary"
            id="gev-anno-keep"
            :title="t('Keep this outline on the board (K)')"
            @click="hudActions?.keep?.(hud.transientMark.id)"
          >
            {{ t('Keep') }}
          </button>
          <button
            v-if="hud.keptCount === 0"
            type="button"
            class="gev-anno-hud-btn is-danger"
            id="gev-anno-dismiss"
            :aria-label="t('Dismiss')"
            :title="t('Clear outline (Shift+Esc)')"
            @click="hudActions?.dismissTransient?.(hud.transientMark.id)"
          >
            ×
          </button>
        </span>
        <span
          v-if="hud.transientMark && hud.keptCount > 0"
          class="gev-anno-hud-sep"
          aria-hidden="true"
        />
        <span v-if="hud.keptCount > 0" class="gev-anno-hud-seg">
          <span
            class="gev-anno-hud-cue is-kept"
            :style="{ color: hud.keptColorCss }"
            aria-hidden="true"
          />
          <span>{{ hud.keptCount }}</span>
          <span class="gev-anno-hud-div" aria-hidden="true" />
          <button
            type="button"
            class="gev-anno-hud-btn is-danger"
            id="gev-anno-clear"
            :title="t('Clear all annotations (Shift+Esc)')"
            @click="hudActions?.clearAll?.()"
          >
            {{ t('Clear') }}
          </button>
        </span>
      </template>
    </div>
  </Teleport>
</template>
