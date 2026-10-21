import { createStandaloneApplication } from './standalone/application.js';
import { startPageLocale } from './i18n/page.js';
import { describeError } from './standalone/errors.js';
import { fetchIonCredential } from './sources/serverKeys.js';
import { t } from './i18n/index.js';
import { PHOTON_SETTING as photonSetting } from './search/photonSetting.js';

// The page's language loads before any view renders: its catalog, then the
// application that renders in it. The Cesium ion and Mapillary tokens stay on
// the server (server/providers/keyIsolation); the browser only learns whether
// the server holds an ion token. No top-level await: the production build
// targets es2020, which rejects it.
const application = startPageLocale(document)
  .then(() => fetchIonCredential())
  .then((cesiumToken) =>
    createStandaloneApplication({
      googleApiKey: import.meta.env.GOOGLE_MAPS_API_KEY,
      cesiumToken,
      geospatial:
        photonSetting === undefined
          ? {}
          : { endpoints: { photon: photonSetting } },
      allowQaRegistration: import.meta.env.DEV,
    }),
  );

application
  .then((app) => app.start())
  .catch((error) => {
    console.error("God's Eye View initialization failed:", error);
    const loaderStatus = document.querySelector(
      '#loading-screen .loader-status',
    );
    loaderStatus.textContent = t('Error: {message}', {
      message: describeError(error),
    });
    loaderStatus.style.color = '#ff4444';
  });

export { application }
