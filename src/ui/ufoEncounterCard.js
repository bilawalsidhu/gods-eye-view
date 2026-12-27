import { h, nextTick, shallowRef } from 'vue';
import { findCamera, findFrame } from '../render/rendererOf.js';
import UfoEncounterCard from './views/panels/UfoEncounterCard.vue';
import {
  placeWildlifeSightingCard,
  projectWildlifeSighting,
  readWildlifeCardSafeArea,
} from './wildlifeSightingPlacement.js';

const UFO_CARD_WIDTH = 318;

/** Anchor the selected UFO / UAP encounter flyout card clear of map chrome. */
export function createUfoEncounterCard({
  layer,
  ui,
  viewer = null,
  documentRef = globalThis.document,
  windowRef = globalThis.window,
  project = projectWildlifeSighting,
}) {
  const selected = shallowRef(null);
  const host = documentRef.createElement('div');
  host.dataset.ufoEncounterCardHost = '';
  Object.assign(host.style, {
    position: 'fixed',
    zIndex: '89',
    display: 'none',
    width: `${UFO_CARD_WIDTH}px`,
  });
  documentRef.body.append(host);

  let destroyed = false;
  let removeFrame = null;
  const removers = [];

  function position() {
    if (destroyed || !selected.value || !host.firstElementChild) return;
    const point = project(viewer, selected.value, layer);
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      host.style.display = 'none';
      return;
    }
    const safe = readWildlifeCardSafeArea({ documentRef, viewer, windowRef });
    host.style.display = 'block';
    host.style.maxHeight = `${Math.max(220, safe.height)}px`;
    const rect = host.getBoundingClientRect();
    const result = placeWildlifeSightingCard(
      point,
      { width: rect.width || UFO_CARD_WIDTH, height: rect.height || 340 },
      safe,
    );
    host.style.left = `${Math.round(result.left)}px`;
    host.style.top = `${Math.round(result.top)}px`;
  }

  function onKeydown(event) {
    if (event.key === 'Escape' && selected.value) {
      layer.clearSelection?.();
    }
  }
  windowRef?.addEventListener?.('keydown', onKeydown);
  removers.push(() => windowRef?.removeEventListener?.('keydown', onKeydown));

  const camera = findCamera(viewer);
  if (camera?.changed?.addEventListener) {
    const off = camera.changed.addEventListener(() => position());
    removers.push(() => (typeof off === 'function' ? off() : camera.changed.removeEventListener?.(position)));
  }
  const frame = findFrame(viewer);
  if (frame?.addPostRender) {
    removeFrame = frame.addPostRender(() => {
      if (selected.value) position();
    });
  }

  const unmount = ui.mount(host, () =>
    selected.value
      ? h(UfoEncounterCard, {
          encounter: selected.value,
          onClose: () => layer.clearSelection?.(),
          onResize: () => position(),
        })
      : null,
  );

  const unsubscribe = layer.subscribeSelection?.((record) => {
    selected.value = record || null;
    if (!record) {
      host.style.display = 'none';
      return;
    }
    nextTick(() => position());
  });

  return {
    host,
    position,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      unsubscribe?.();
      removeFrame?.();
      for (const remove of removers) remove?.();
      unmount?.();
      host.remove();
    },
  };
}
