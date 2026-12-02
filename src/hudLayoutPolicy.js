/** Browser-free layout vocabulary shared by UI and server-side voice tools. */
export const HUD_LAYOUTS = Object.freeze(['tactical', 'minimal']);

/**
 * Canonical HUD visual themes selectable under Visual → Overlay → HUD → Style.
 * Ordered with the default Keyhole registration theme first.
 */
export const HUD_STYLES = Object.freeze([
  'dual-reg',
  'vault',
  'dual-bezel',
  'classic',
]);

/**
 * Removed layouts that old share links, scenes and saved views may still
 * name. Cyber became the Sonar visual style: it opens in Tactical with
 * Sonar on.
 */
export const LEGACY_SONAR_HUD_LAYOUTS = Object.freeze(['cyber']);
