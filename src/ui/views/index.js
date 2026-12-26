import { createApp } from 'vue';
import { applicationPinia } from '../vueRuntime.js';
import { applicationI18n } from '../i18n.js';
import AgentConsoleView from './AgentConsoleView.vue';
import WelcomeView from './WelcomeView.vue';
import ContextView from './ContextView.vue';
import LayerPanelsView from './LayerPanelsView.vue';
import CommandDockView from './CommandDockView.vue';
import DisplayControlsView from './DisplayControlsView.vue';
import CockpitView from './CockpitView.vue';
import SceneChromeView from './SceneChromeView.vue';
import ProviderSettingsView from './ProviderSettingsView.vue';
import IntelHudView from './IntelHudView.vue';
import StoriesView from './StoriesView.vue';

/**
 * Application views by name. A page places each one with a host element,
 * `<div class="gev-view" data-gev-view="NAME"></div>` (`display: contents`),
 * where the view's markup belongs.
 */
export const APPLICATION_VIEWS = Object.freeze({
  'agent-console': AgentConsoleView,
  'provider-settings': ProviderSettingsView,
  'scene-chrome': SceneChromeView,
  cockpit: CockpitView,
  'display-controls': DisplayControlsView,
  'command-dock': CommandDockView,
  'layer-panels': LayerPanelsView,
  context: ContextView,
  welcome: WelcomeView,
  'intel-hud': IntelHudView,
  stories: StoriesView,
});

const mounted = new WeakMap();

/**
 * Render every application view into its host. Views belong to the page, as
 * their static markup did, so they are unmounted only when a later call omits
 * them; omit views before any control code is wired to them. Call before anything
 * reads or translates the page; repeated calls are harmless.
 * @param {Document} [doc] Page document.
 * @param {{omit?: string[], props?: Object<string, object>}} [options]
 *   `omit`: views this page leaves out; their hosts are removed, unmounting a
 *   view an earlier call rendered. `props`: a view's props by its name, given
 *   when it first renders (`{'scene-chrome': {worldTimelineControls: false}}`).
 */
export function mountApplicationViews(
  doc = globalThis.document,
  { omit = [], props = {} } = {},
) {
  for (const name of [...omit, ...Object.keys(props)]) {
    if (!Object.hasOwn(APPLICATION_VIEWS, name))
      throw new Error(`Unknown application view: ${name}`);
  }
  for (const host of doc?.querySelectorAll?.('[data-gev-view]') ?? []) {
    const name = host.getAttribute('data-gev-view');
    if (omit.includes(name)) {
      mounted.get(host)?.unmount();
      mounted.delete(host);
      host.remove();
      continue;
    }
    if (mounted.has(host)) continue;
    if (!Object.hasOwn(APPLICATION_VIEWS, name))
      throw new Error(`Unknown application view: ${name}`);
    const app = createApp(APPLICATION_VIEWS[name], props[name])
      .use(applicationPinia())
      .use(applicationI18n());
    app.mount(host);
    mounted.set(host, app);
  }
}
