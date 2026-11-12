import { createStandaloneApplication } from './standalone/application.js';
import { startPageLocale } from './i18n/page.js';
import { describeError } from './standalone/errors.js';
import { fetchServerKeyStatus } from './sources/serverKeys.js';
import { createMapillarySource } from './layers/streetLevel/providers/mapillary/source.js';
import { t } from './i18n/index.js';
import { PHOTON_SETTING as photonSetting } from './search/photonSetting.js';

// The page's language loads before any view renders: its catalog, then the
// application that renders in it. The Cesium ion and Mapillary tokens stay on
// the server (server/providers/keyIsolation); before it starts, the browser
// only learns whether the server holds each of them (two booleans, asked
// together). Street Level picks its first source from the Mapillary one when
// it is built. No top-level await: the production build targets es2020, which
// rejects it.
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
