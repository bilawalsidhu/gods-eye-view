import {
  allocatePanelStackHeights,
  panelStackAutoCollapseIndices,
  resolveLeftStackBottomBoundary,
  resolvePanelStackCorridor,
} from '../panelStackLayout.js';
import { measurePanelNaturalHeight } from './panelMeasurement.js';
import {
  bandBesideMidpointObstacles,
  preferredFirst,
  visibleObstacles,
} from './panelRailGeometry.js';
import { settleSideAccordion } from './panelAccordion.js';

/**
 * Whether the desktop Omnibar dock is laid out, by the condition
 * omnibar-dock.css lays it out by: the bar and the voice control in the
 * dock, outside the phone layout, the cockpit, playback, clean view and
 * recording.
 */
const DOCK_OFF = [
  'mobile-shell',
  'cockpit-mode',
  'scene-playback-mode',
  'ui-clean-view',
  'recording-mode',
];
function desktopOmnibarDock(documentRef) {
  if (!documentRef?.getElementById?.('gev-omnibar')) return false;
  const body = documentRef.body;
  if (DOCK_OFF.some((name) => body?.classList?.contains?.(name))) return false;
  const voice = documentRef.getElementById('gev-voice-control');
  return Boolean(voice) && voice.parentElement?.id === 'command-dock';
}

/**
 * Measure and place the left panel rail for one synchronous layout pass.
 * The caller owns scheduling, obstacle selection, disclosure preferences and
 * persistence. Auto-collapse is presentation only and reports through callbacks.
 * @param {object} options Live DOM and caller policy.
 * @param {HTMLElement} options.stack Rail element.
 * @param {Iterable<HTMLElement>} options.obstacles Caller-selected obstacle nodes.
 * @param {Window} options.windowRef Viewport and style reader.
 * @param {{visible: boolean, variant: string}} options.hud Current HUD presentation.
 * @param {string} options.preferredPanelId Most recently opened panel.
 * @param {Function} options.onCollapse Present a panel's collapse:
 *   `(panel, {collapsed, auto})`.
 * @param {Function} options.onRetry Request another pass after automatic collapse.
 * @param {Function} [options.getComputedStyle] Optional DOM style reader override.
 * @param {Map<string, number>} options.collapsedHeights Caller-owned measurement cache.
 * @param {Function} options.onAligned Notify the caller after the left rail moves.
 * @param {Document} [options.documentRef] Document supplying current keyboard focus.
 */
export function layoutLeftPanelRail({
  stack,
  obstacles,
  windowRef,
  hud,
  preferredPanelId,
  onCollapse,
  onRetry,
  collapsedHeights,
  onAligned,
  obstacleCache = null,
  documentRef = stack?.ownerDocument,
  getComputedStyle = (element) => windowRef.getComputedStyle(element),
}) {
  if (!stack) return;

  const panels = [...stack.querySelectorAll(':scope > [data-panel-id]')];
  if (!panels.length) return;
  if (!hud.visible || hud.variant !== 'tactical') {
    for (const panel of panels.filter((item) =>
      item.classList.contains('layout-auto-collapsed'),
    )) {
      onCollapse(panel, { collapsed: false, auto: null });
    }
  }

  // The existing narrow-screen composition has its own full-width stack.
  // Keep this desktop lane engine from fighting those dedicated rules.
  const isMobile = windowRef.matchMedia('(max-width: 720px)').matches;
  if (isMobile) {
    // toggle(…, false) writes only on a change; remove() rewrites the class
    // every time, and the controller lays the rail out again on any class
    // write in it, so it would run on every frame.
    stack.classList.toggle('layout-focus', false);
    stack.classList.toggle('layout-tail', false);
    for (const property of [
      '--left-stack-safe-top',
      '--left-stack-safe-bottom',
      '--left-stack-centered-height',
      '--panel-rail-offset',
      '--panel-rail-lift',
    ]) {
      if (stack.style.getPropertyValue(property)) {
        stack.style.removeProperty(property);
      }
    }
    stack.classList.toggle('layout-exclusive', false);
    if (stack.dataset.layoutMode !== 'mobile') {
      stack.dataset.layoutMode = 'mobile';
    }
    settleSideAccordion({ panels, enabled: false, onCollapse });
    for (const panel of panels) {
      panel.removeAttribute('aria-hidden');
      if (panel.style.getPropertyValue('--left-panel-allocated-height')) {
        panel.style.removeProperty('--left-panel-allocated-height');
      }
    }
    return;
  }

  // One panel is open per desktop side, and the panel rail lists the others,
  // so collapsed panels are hidden. Cockpit keeps its collapsed Data Layers
  // strip, which its layout aligns to, and shows no rail.
  settleSideAccordion({
    panels,
    enabled: true,
    preferredPanelId,
    documentRef,
    onCollapse,
  });
  const exclusive = !documentRef?.body?.classList?.contains('cockpit-mode');
  stack.classList.toggle('layout-exclusive', exclusive);
  const laidOutPanels = panels.filter(
    (panel) => !exclusive || !panel.classList.contains('collapsed'),
  );

  const viewportHeight = Math.max(1, windowRef.innerHeight);
  const stackRect = stack.getBoundingClientRect();
  const baseTop = viewportHeight * 0.26;
  const baseBottomInset = viewportHeight * 0.04;
  const safeGap = viewportHeight * 0.012;
  const topInset = viewportHeight * 0.04;
  let obstacleSafeTop = topInset;
  let safeTop = baseTop;
  let safeBottom = viewportHeight - baseBottomInset;
  const bottomObstacles = [];
  const inLane = [];
  let laidOutPanelRects = null;

  for (const { element: obstacle, rect } of visibleObstacles(
    obstacles,
    stack,
    getComputedStyle,
    obstacleCache,
  )) {
    // The centered controls can enter the stack's transparent outer gutter.
    // Only constrain the lane if they reach an expanded panel itself, whose
    // actual bounds also include the edge-rail offset.
    const lanes = ['world-timeline', 'gev-voice-control'].includes(obstacle.id)
      ? (laidOutPanelRects ??= laidOutPanels.map((panel) =>
          panel.getBoundingClientRect(),
        ))
      : [stackRect];
    const overlapsHorizontally = lanes.some(
      (lane) => rect.right > lane.left && rect.left < lane.right,
    );
    if (!overlapsHorizontally) continue;

    inLane.push(rect);
    if (rect.top < baseTop && rect.bottom <= viewportHeight * 0.5) {
      const obstacleBottom = rect.bottom + safeGap;
      obstacleSafeTop = Math.max(obstacleSafeTop, obstacleBottom);
      safeTop = Math.max(safeTop, obstacleBottom);
    } else if (rect.top >= baseTop) {
      bottomObstacles.push({ top: rect.top });
    }
  }
  // Obstacles across the midpoint (common in short windows) put the panels
  // on whichever side of them has more room, and the panels may use all of
  // it, above the corridor's usual top too; with no room on either side the
  // obstacles are read as before.
  const beside = bandBesideMidpointObstacles({
    midpoint: viewportHeight * 0.5,
    top: topInset,
    bottom: safeBottom,
    obstacles: inLane,
    gap: safeGap,
    // A side thinner than this holds no usable panel.
    minimum: viewportHeight * 0.08,
  });
  if (beside) {
    obstacleSafeTop = beside.top;
    safeTop = beside.top;
    bottomObstacles.length = 0;
    bottomObstacles.push({ top: beside.bottom + safeGap });
  }
  safeBottom = resolveLeftStackBottomBoundary({
    baseBottom: safeBottom,
    obstacles: bottomObstacles,
    safeGap,
  });

  const obstacleSafeBottom = safeBottom;

  // Keep the accordion visually centered when the balanced corridor remains
  // useful. During live viewport-height changes, retain the aligned lane
  // instead of extending a tiny midpoint corridor through a lower obstacle.
  const minimumLaneHeight = viewportHeight * 0.16;
  ({ safeTop, safeBottom } = resolvePanelStackCorridor({
    viewportHeight,
    safeTop,
    safeBottom,
    obstacleSafeTop,
    obstacleSafeBottom,
    minimumHeight: minimumLaneHeight,
  }));
  const viewportMidpoint = viewportHeight * 0.5;
  for (const panel of panels) {
    if (!panel.classList.contains('collapsed')) continue;
    const rect = panel.getBoundingClientRect();
    if (rect.height > 0) {
      collapsedHeights.set(panel.id, rect.height);
    }
  }
  const rowGap = parseFloat(getComputedStyle(stack).rowGap) || 0;

  const expandedPanelsInDomOrder = panels.filter(
    (panel) => !panel.classList.contains('collapsed'),
  );
  const preferredExpandedPanel = expandedPanelsInDomOrder.find(
    (panel) => panel.id === preferredPanelId,
  );
  // Auto-collapse is a presentation fallback, not permission to undo the
  // user's newest disclosure. Measure and allocate that explicitly opened
  // panel first so an older expanded sibling yields when the corridor cannot
  // usefully present both (for example Map Stack followed by Scenes).
  const expandedPanels = preferredFirst(
    expandedPanelsInDomOrder,
    preferredExpandedPanel,
  );
  // Clear the prior pass before reading intrinsic heights. The allocated
  // outer height and the inner scroller otherwise feed their constrained
  // size back into the next HUD-mode calculation.
  for (const panel of expandedPanels) {
    if (panel.style.getPropertyValue('--left-panel-allocated-height')) {
      panel.style.removeProperty('--left-panel-allocated-height');
    }
  }
  const availableHeight = Math.max(0, safeBottom - safeTop);
  const naturalExpandedHeights = expandedPanels.map((panel) =>
    measurePanelNaturalHeight(panel, getComputedStyle),
  );
  const naturalExpandedHeight = naturalExpandedHeights.reduce(
    (sum, height) => sum + height,
    0,
  );
  const siblingHeight = laidOutPanels.reduce((total, panel) => {
    if (!panel.classList.contains('collapsed')) return total;
    const measured = collapsedHeights.get(panel.id);
    return total + (measured || panel.getBoundingClientRect().height || 0);
  }, 0);
  let requiredHeight = siblingHeight;

  if (expandedPanels.length) requiredHeight += naturalExpandedHeight;
  requiredHeight += rowGap * Math.max(0, laidOutPanels.length - 1);

  const wasFocused = stack.classList.contains('layout-focus');
  const wasTail = stack.classList.contains('layout-tail');
  const wasConstrained = wasFocused || wasTail;
  const stabilityBand = viewportHeight * 0.01;
  const exceedsCenteredCorridor =
    expandedPanels.length > 0 &&
    (wasConstrained
      ? requiredHeight > availableHeight - stabilityBand * 2
      : requiredHeight > availableHeight - stabilityBand);
  const tailRequiredHeight =
    naturalExpandedHeight +
    siblingHeight +
    rowGap * Math.max(0, laidOutPanels.length - 1);
  // A compact expansion should not make the whole control stack jump down
  // merely to center a few short rows. Preserve the normal top anchor when
  // the centered stack would begin below it; tall stacks can still grow
  // upward around the viewport midpoint as their content requires.
  const centeredTailTop = viewportMidpoint - tailRequiredHeight * 0.5;
  const tailLayoutTop = Math.min(centeredTailTop, safeTop);
  const tailLayoutBottom = tailLayoutTop + tailRequiredHeight;
  const tailTolerance = wasTail ? stabilityBand : -stabilityBand;
  // Data Layers has a scrollable list and a fixed footer. Give it the full
  // desktop lane while short control panels keep their natural height.
  const fillDataLayers =
    exclusive &&
    expandedPanels.length === 1 &&
    expandedPanels[0].id === 'data-panel' &&
    desktopOmnibarDock(documentRef);
  const shouldTail =
    !fillDataLayers &&
    expandedPanels.length > 0 &&
    tailLayoutTop >= obstacleSafeTop - tailTolerance &&
    tailLayoutBottom <= obstacleSafeBottom + tailTolerance;
  const shouldFocus =
    fillDataLayers || (exceedsCenteredCorridor && !shouldTail);
  // Focus mode owns the lane, so let every expanded panel share the full
  // obstacle-safe corridor. Tail/normal layouts keep the balanced
  // viewport centering used for compact accordion stacks.
  const layoutTop = shouldFocus
    ? obstacleSafeTop
    : shouldTail
      ? tailLayoutTop
      : safeTop;
  const layoutBottom = shouldFocus
    ? obstacleSafeBottom
    : shouldTail
      ? tailLayoutBottom
      : safeBottom;
  const topPct = (layoutTop / viewportHeight) * 100;
  const bottomPct = ((viewportHeight - layoutBottom) / viewportHeight) * 100;
  const topValue = `${topPct.toFixed(3)}vh`;
  const bottomValue = `${bottomPct.toFixed(3)}vh`;
  const expandedAvailableHeight = shouldFocus
    ? Math.max(
        0,
        layoutBottom -
          layoutTop -
          rowGap * Math.max(0, expandedPanels.length - 1),
      )
    : naturalExpandedHeight;
  const allocatedExpandedHeights = fillDataLayers
    ? [expandedAvailableHeight]
    : allocatePanelStackHeights({
        naturalHeights: naturalExpandedHeights,
        availableHeight: expandedAvailableHeight,
      });
  const autoCollapseIndices = hud.visible
    ? panelStackAutoCollapseIndices({
        naturalHeights: naturalExpandedHeights,
        allocatedHeights: allocatedExpandedHeights,
        collapseLaterPanels: shouldFocus && hud.variant === 'tactical',
      })
    : [];
  if (autoCollapseIndices.length) {
    for (const index of autoCollapseIndices) {
      const panel = expandedPanels[index];
      onCollapse(panel, { collapsed: true, auto: 'layout' });
    }
    onRetry();
    return;
  }
  let alignmentChanged = false;
  if (stack.style.getPropertyValue('--left-stack-safe-top') !== topValue) {
    stack.style.setProperty('--left-stack-safe-top', topValue);
    alignmentChanged = true;
  }
  if (
    stack.style.getPropertyValue('--left-stack-safe-bottom') !== bottomValue
  ) {
    stack.style.setProperty('--left-stack-safe-bottom', bottomValue);
  }
  // The rail stays where the resting stack puts it; only the panels move.
  // The stack itself rises by the lift below, by a different amount for a
  // tall panel than at rest; the rail takes up the difference.
  const lift = (top) => Math.min(0, obstacleSafeTop - top);
  const railOffset = `${(safeTop + lift(safeTop) - layoutTop - lift(layoutTop)).toFixed(1)}px`;
  if (stack.style.getPropertyValue('--panel-rail-offset') !== railOffset) {
    stack.style.setProperty('--panel-rail-offset', railOffset);
    alignmentChanged = true;
  }
  // How far the column can rise before it meets the HUD readout, so the rail
  // and any open panel sit just under it, whether or not a panel is open.
  const railLift = `${lift(layoutTop).toFixed(1)}px`;
  if (stack.style.getPropertyValue('--panel-rail-lift') !== railLift) {
    stack.style.setProperty('--panel-rail-lift', railLift);
    alignmentChanged = true;
  }
  if (stack.style.getPropertyValue('--left-stack-centered-height')) {
    stack.style.removeProperty('--left-stack-centered-height');
  }
  for (const panel of panels) {
    if (expandedPanels.includes(panel)) continue;
    if (panel.style.getPropertyValue('--left-panel-allocated-height')) {
      panel.style.removeProperty('--left-panel-allocated-height');
    }
  }
  expandedPanels.forEach((panel, index) => {
    const next = `${allocatedExpandedHeights[index].toFixed(1)}px`;
    if (
      panel.style.getPropertyValue('--left-panel-allocated-height') !== next
    ) {
      panel.style.setProperty('--left-panel-allocated-height', next);
    }
  });

  stack.classList.toggle('layout-focus', shouldFocus);
  stack.classList.toggle('layout-tail', shouldTail);
  const nextLayoutMode = shouldFocus ? 'focus' : shouldTail ? 'tail' : 'normal';
  if (stack.dataset.layoutMode !== nextLayoutMode) {
    stack.dataset.layoutMode = nextLayoutMode;
    alignmentChanged = true;
  }
  const nextSafeTopPct = topPct.toFixed(2);
  if (stack.dataset.safeTopPct !== nextSafeTopPct) {
    stack.dataset.safeTopPct = nextSafeTopPct;
    alignmentChanged = true;
  }
  const nextSafeBottomPct = (100 - bottomPct).toFixed(2);
  if (stack.dataset.safeBottomPct !== nextSafeBottomPct) {
    stack.dataset.safeBottomPct = nextSafeBottomPct;
  }
  const nextExpandedCount = String(expandedPanels.length);
  if (stack.dataset.expandedCount !== nextExpandedCount) {
    stack.dataset.expandedCount = nextExpandedCount;
  }

  for (const panel of panels) {
    if (exclusive && panel.classList.contains('collapsed'))
      panel.setAttribute('aria-hidden', 'true');
    else panel.removeAttribute('aria-hidden');
  }
  // The right controls share this top baseline; update them only after the
  // left accordion commits an HUD-variant or obstacle-driven position change.
  if (alignmentChanged) onAligned();
}
