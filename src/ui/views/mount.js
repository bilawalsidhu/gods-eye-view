import { createApp } from 'vue';
import { applicationPinia } from '../vueRuntime.js';
import { applicationI18n } from '../i18n.js';
import WelcomeView from './WelcomeView.vue';
import ContextView from './ContextView.vue';
import LayerPanelsView from './LayerPanelsView.vue';
import CommandDockView from './CommandDockView.vue';
import DisplayControlsView from './DisplayControlsView.vue';
import CockpitView from './CockpitView.vue';
import SceneChromeBase from './SceneChromeBase.vue';
import ProviderSettingsView from './ProviderSettingsView.vue';
import IntelHudView from './IntelHudView.vue';
import StoriesView from './StoriesView.vue';

/**
 * Base application views by name without the default Omnibar bound into
 * `scene-chrome`, so callers supplying their own search-bar component via
 * `props['scene-chrome'].omnibar` (or overriding any view via `views`) do not
 * pull the default Omnibar into their bundle.
 */
export const CORE_APPLICATION_VIEWS = Object.freeze({
  'provider-settings': ProviderSettingsView,
  'scene-chrome': SceneChromeBase,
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
 * them; omit views before any control code is wired to them. Call before
 * anything reads or translates the page; repeated calls are harmless.
 * @param {Document} [doc] Page document.
 * @param {{omit?: string[], props?: Object<string, object>, views?: Object<string, object>, provide?: Record<PropertyKey, unknown>|null}} [options]
 *   `omit`: views this page leaves out; their hosts are removed, unmounting a
 *   view an earlier call rendered. `props`: a view's props by its name, given
 *   when it first renders (`{'scene-chrome': {worldTimelineControls: false}}`).
 *   `views`: optional view-component overrides or additions merged onto
 *   `CORE_APPLICATION_VIEWS`. `provide`: optional key/value pairs (string or
 *   Symbol keys) provided to every mounted view via Vue's `app.provide`.
 */
export function mountApplicationViews(
  doc = globalThis.document,
  { omit = [], props = {}, views = null, provide = null } = {},
) {
  const registry = views
    ? Object.assign(Object.create(null), CORE_APPLICATION_VIEWS, views)
    : CORE_APPLICATION_VIEWS;
  for (const name of [...omit, ...Object.keys(props)]) {
    if (!Object.hasOwn(registry, name))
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
    if (!Object.hasOwn(registry, name))
      throw new Error(`Unknown application view: ${name}`);
    const app = createApp(registry[name], props[name])
      .use(applicationPinia())
      .use(applicationI18n());
    if (provide) {
      for (const key of Reflect.ownKeys(provide))
        app.provide(key, provide[key]);
    }
    app.mount(host);
    mounted.set(host, app);
  }
}
