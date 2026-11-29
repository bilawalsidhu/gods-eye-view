/** Measure Cockpit panels against visible HUD and viewport obstacles. */
import {
  resolveCockpitUtilityAnchor,
  resolveCockpitUtilityLayout,
} from '../cockpitUtilityLayout.js';
import {
  COCKPIT_UTILITY_REC_GAP_PX,
  COCKPIT_UTILITY_SIGNAL_GAP_PX,
  COCKPIT_UTILITY_MIN_TOP_PX,
  COCKPIT_UTILITY_MIN_TOP_RATIO,
  COCKPIT_UTILITY_LAUNCHER_MIN_HEIGHT_PX,
  isRenderedOnScreen,
} from './cockpitPresentation.js';

/**
 * Desktop windows this short show the view's instrument (the bridge radar,
 * the orbital card, the Contact card) on a page of the briefing card rather
 * than in its own box under it, so the right column is not crushed. Phones
 * keep their own layout.
 */
export const COCKPIT_SHORT_WINDOW_QUERY =
  '(min-width: 761px) and (max-height: 820px)';

/**
 * The instrument under the briefing card in the right column: the radar on
 * a bridge, the orbital card in orbit, and the Contact card in an aircraft
 * while Global Context shows it; null for a provider's view or none.
 * @param {{subjectKind: ?string, generic?: boolean, context?: boolean}} view
 * @returns {?('radar'|'orbit'|'contact')}
 */
export function cockpitInstrumentKind({ subjectKind, generic, context }) {
  if (generic) return null;
  if (subjectKind === 'vessel') return 'radar';
  if (subjectKind === 'satellite') return 'orbit';
  if (subjectKind === 'aircraft' && context) return 'contact';
  return null;
}

/**
 * Put the instrument in its box under the briefing card, or on the card's
 * instrument page in a short window (COCKPIT_SHORT_WINDOW_QUERY). The view
 * moves it where `presence.instrumentInCard` says.
 */
export function syncInstrumentPlacement() {
  const short = window.matchMedia(COCKPIT_SHORT_WINDOW_QUERY).matches;
  const kind =
    short && this.active
      ? cockpitInstrumentKind({
          subjectKind: this.subjectKind,
          generic: this.presence.subjectGeneric,
          context: this.presence.context,
        })
      : null;
  const inCard = kind !== null;
  if (this.presence.instrumentInCard !== inCard) {
    this.presence.instrumentInCard = inCard;
    this.publishPresenceView();
  }
  this.setBriefInstrument(kind);
}

export function scheduleContextLayout() {
  if (this.destroyed) return false;
  // The published presence shows the cards on Vue's next flush, before this
  // frame runs, so it counts as visible already.
  const contextVisible =
    this.context && (this.presence?.context || !this.context.hidden);
  const signalVisible =
    this.signalStream && (this.presence?.active || !this.signalStream.hidden);
  if ((!contextVisible && !signalVisible) || this.contextLayoutFrame !== null)
    return;
  this.contextLayoutFrame = requestAnimationFrame(() => {
    this.contextLayoutFrame = null;
    if (this.destroyed) return;
    this.syncInstrumentPlacement();
    this.syncContextLayout();
    this.syncSignalLayout();
  });
}

export function setContextCollapsed(collapsed) {
  const wasCollapsed = this.contextCollapsed;
  this.contextCollapsed = Boolean(collapsed);
  // The Contact card and its toggle render the collapse from the presence.
  if (this.presence.contextCollapsed !== this.contextCollapsed) {
    this.presence.contextCollapsed = this.contextCollapsed;
    this.publishPresenceView();
  }
  if (this.active && wasCollapsed && !this.contextCollapsed) {
    window.dispatchEvent(new CustomEvent('gev:cockpit-context-expanded'));
  }
  this.scheduleContextLayout();
}

export function setSignalCollapsed(collapsed, { user = false } = {}) {
  const wasCollapsed = this.signalCollapsed;
  this.signalCollapsed = Boolean(collapsed);
  if (user) this.signalUserCollapsed = this.signalCollapsed;
  // The briefing card and its toggle render the collapse from the presence.
  if (this.presence.signalCollapsed !== this.signalCollapsed) {
    this.presence.signalCollapsed = this.signalCollapsed;
    this.publishPresenceView();
  }
  if (this.signalCollapsed) this.stopBriefRotation();
  else this.startBriefRotation({ reset: true });
  if (this.active && wasCollapsed && !this.signalCollapsed) {
    window.dispatchEvent(new CustomEvent('gev:cockpit-signal-expanded'));
  }
  this.scheduleContextLayout();
}

export function syncContextLayout() {
  if (!this.context || this.context.hidden) return;
  // On desktop the card is the aircraft's instrument in the right column
  // (cockpitColumn.css), under the briefing card or on its page.
  this.context.dataset.layoutMode = window.matchMedia('(max-width: 760px)')
    .matches
    ? 'compact-bottom'
    : 'column';
}

export function syncSignalLayout() {
  if (!this.signalStream || this.signalStream.hidden) return;
  const utilityControls = document.getElementById('cockpit-utility-controls');
  if (window.matchMedia('(max-width: 760px)').matches) {
    this.signalStream.dataset.layoutMode = 'compact-top';
    // The compact strip shows only an expanded control.
    this.publishUtilityLayout(utilityLayoutView({ hideCollapsed: true }));
    return;
  }

  // The right column (cockpitColumn.css) places the card, its instrument
  // under it; the utility strip hangs above the card.
  this.signalStream.dataset.layoutMode = 'column';
  const signalBounds = this.signalStream.getBoundingClientRect();
  const utilityBounds = utilityControls?.getBoundingClientRect();
  if (utilityBounds) {
    const expandedControl = utilityControls?.querySelector(
      '.cockpit-utility-control.is-expanded',
    );
    const collapsedControl = utilityControls?.querySelector(
      '.cockpit-utility-control:not(.is-expanded)',
    );
    const collapsedLauncher = collapsedControl?.querySelector(
      '.cockpit-utility-launcher',
    );
    const expandedHeight = expandedControl
      ? Math.max(
          expandedControl.scrollHeight,
          expandedControl.getBoundingClientRect().height,
        )
      : 0;
    const collapsedHeight = collapsedLauncher
      ? Math.max(
          COCKPIT_UTILITY_LAUNCHER_MIN_HEIGHT_PX,
          collapsedLauncher.scrollHeight,
        )
      : 0;
    // The REC readout and the briefing card bound the utility corridor.
    // The readout only anchors the strip while it is genuinely on screen:
    // the Minimal variant drops it with `display:none`, but HUD Off hides the
    // whole Intel HUD with `visibility`/`opacity`, which keeps its rect.
    const recReadout = document.querySelector('#intel-hud .hud-top-right');
    const recBounds = isRenderedOnScreen(recReadout)
      ? recReadout.getBoundingClientRect()
      : null;
    const utilityAnchor = resolveCockpitUtilityAnchor({
      recBottom: recBounds ? recBounds.bottom : 0,
      signalTop: signalBounds.top,
      stripHeight: utilityBounds.height,
      viewportHeight: window.innerHeight,
      collapsedHeight,
      recGap: COCKPIT_UTILITY_REC_GAP_PX,
      signalGap: COCKPIT_UTILITY_SIGNAL_GAP_PX,
      minTopFloor: COCKPIT_UTILITY_MIN_TOP_PX,
      minTopRatio: COCKPIT_UTILITY_MIN_TOP_RATIO,
    });
    const availableHeight = utilityAnchor.maxHeight;
    const utilityLayout =
      expandedControl && collapsedControl
        ? resolveCockpitUtilityLayout({
            availableHeight,
            expandedHeight,
            collapsedHeight,
          })
        : { primaryOnly: false, expandedMaxHeight: availableHeight };
    this.publishUtilityLayout(
      utilityLayoutView({
        top: `${utilityAnchor.top.toFixed(1)}px`,
        maxHeight: `${availableHeight.toFixed(2)}px`,
        expandedMaxHeight: `${utilityLayout.expandedMaxHeight.toFixed(2)}px`,
        primaryOnly: utilityLayout.primaryOnly,
        hideCollapsed: utilityLayout.primaryOnly,
      }),
    );
    // Focus leaves a control the strip is about to hide.
    if (
      utilityLayout.primaryOnly &&
      collapsedControl?.contains(document.activeElement)
    ) {
      expandedControl
        ?.querySelector('.cockpit-utility-glyph')
        ?.focus({ preventScroll: true });
    }
  }
}

/**
 * The utility strip's layout as CockpitView and CockpitUtilityControls
 * render it: its anchor and height limits on the HUD, and which controls fit.
 */
function utilityLayoutView({
  top = null,
  maxHeight = null,
  expandedMaxHeight = null,
  primaryOnly = false,
  hideCollapsed = false,
} = {}) {
  return { top, maxHeight, expandedMaxHeight, primaryOnly, hideCollapsed };
}
