import { createStandaloneApplication } from './standalone/application.js';
import { startPageLocale } from './i18n/page.js';
import { describeError } from './standalone/errors.js';
import { fetchServerKeyStatus } from './sources/serverKeys.js';
import { createMapillarySource } from './layers/streetLevel/providers/mapillary/source.js';
import { t } from './i18n/index.js';
import { PHOTON_SETTING as photonSetting } from './search/photonSetting.js';

/** Say on the loading screen why the application did not start. */
function showStartupError(error) {
  console.error("God's Eye View initialization failed:", error);
  const loaderStatus = document.querySelector(
    '#loading-screen .loader-status',
  );
  // A page without the loading screen must still report the original error.
  if (!loaderStatus) return;
  loaderStatus.textContent = t('Error: {message}', {
    message: describeError(error),
  });
  loaderStatus.style.color = '#ff4444';
}

// The page's language loads before any view renders: its catalog, then the
// application that renders in it. The Cesium ion and Mapillary tokens stay on
// the server (server/providers/keyIsolation); before it starts, the browser
// only learns what the server holds, asked together: for ion a marker
// ('server-managed', or '' when the server holds no token; not a credential),
// for Mapillary a boolean. Street Level picks its first source from the
// Mapillary answer when it is built. No top-level await: the production build
// targets es2020, which rejects it.
const application = startPageLocale(document)
  .then(() => fetchServerKeyStatus())
  .then(({ cesiumToken, mapillaryConfigured }) =>
    createStandaloneApplication({
      googleApiKey: import.meta.env.GOOGLE_MAPS_API_KEY,
      cesiumToken,
      sources: {
        mapillary: createMapillarySource({ configured: mapillaryConfigured }),
      },
      geospatial:
        photonSetting === undefined
          ? {}
          : { endpoints: { photon: photonSetting } },
      allowQaRegistration: import.meta.env.DEV,
    }),
  );

application.then((app) => app.start()).catch(showStartupError);

export { application }
