import { GlobalRegistrator } from '@happy-dom/global-registrator';

/**
 * Give a component test a browser document; returns the teardown.
 * Call it from `before`/`after`, since other suites assert there is no DOM.
 */
export function installVueDom() {
  GlobalRegistrator.register({
    url: 'http://localhost/',
    // A test never reaches the network: markup that links a stylesheet or
    // script (index.html links Google Fonts) loads nothing, and the load
    // reports success. Fetching them held a test's process open until the
    // connection gave up, over two minutes where the network drops it.
    settings: {
      disableCSSFileLoading: true,
      disableJavaScriptFileLoading: true,
      handleDisabledFileLoadingAsSuccess: true,
    },
  });
  return () => GlobalRegistrator.unregister();
}
