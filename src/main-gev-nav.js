import { t } from './i18n/index.js';
import { describeError } from './standalone/errors.js';
import { createGEVNAV } from './standalone/gev-nav.js';

// Create the GEV-NAV application
const gevNavApp = createGEVNAV({
  googleApiKey: import.meta.env.GOOGLE_MAPS_API_KEY,
  cesiumToken: import.meta.env.CESIUM_ION_TOKEN,
});

// Start the application
gevNavApp.start().catch((error) => {
  console.error("GEV-NAV initialization failed:", error);
  const loaderStatus = document
    .getElementById('loading-screen')
    ?.querySelector('.loader-status');
  if (!loaderStatus) return;
  // The same key the main entry shows, so a failure on the cover reads in the
  // operator's language instead of an English prefix glued to a raw message.
  loaderStatus.textContent = t('Error: {message}', {
    message: describeError(error),
  });
});