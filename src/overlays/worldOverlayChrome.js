// Solid chrome that card placement should avoid. It composites above the
// overlay; the host needs no paint mask. Cockpit line art is intentionally
// excluded so its large bounds cannot suppress world-space content.
// The wrapper is display: contents with Scope enabled; its child owns the text box.
export const HUD_TEXT_SELECTOR = '#intel-hud .hud-readout > *';
export const HOST_OCCLUDER_SELECTOR = '[data-world-overlay-occluder]';
export const WORLD_OVERLAY_OCCLUDER_SELECTORS = Object.freeze([
  '#title-bar',
  '#hStories',
  '#account-control',
  HOST_OCCLUDER_SELECTOR,
  '#style-indicator',
  '#top-center-actions',
  '#traffic-sync-chip',
  '#cctv-sync-chip',
  '#left-panel-stack',
  '.gev-panel-rail--left',
  '.gev-panel-rail--right',
  '.ui-rail--expanded',
  '.panel-collapsible:not(.collapsed)',
  '#left-panel-stack > .collapsed',
  '#right-context-rail > .collapsed',
  '#right-context-rail',
  // The floating dock and Radio player fill this corner. An expanded
  // Context puts the player inside the measured right rail instead.
  '.context-corner',
  '.weather-summary',
  '#pp-toggles',
  '#command-dock',
  '#gev-omnibar',
  '#gev-spotlight-pill',
  '#world-timeline',
  '#corner-actions',
  '#key-setup-chip',
  '#global-loading-status',
  '#toast.visible',
  '#gev-voice-control',
  '#gev-voice-control [data-beside-dock]',
  '#cesium-credits',
  '#gev-credits',
  '.hud-top-left',
  '.hud-top-right',
  '.hud-bottom-left',
  '.hud-bottom-right',
  '.hud-bottom-bar',
  HUD_TEXT_SELECTOR,
  '#space-mission-panel',
  '#space-mission-panel-host',
  '#bhote-koshi-event-panel',
  '#view-switcher',
  // Only the cockpit's solid windows and chrome bars obstruct readable cards.
  '#cockpit-context',
  '#cockpit-signal-stream',
  '#cockpit-orbital-over',
  '#cockpit-orbital-optics',
]);
