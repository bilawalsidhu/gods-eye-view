import { createGEVNAV } from './standalone/gev-nav.js';

// Create the GEV-NAV application
const gevNavApp = createGEVNAV({
  googleApiKey: import.meta.env.GOOGLE_MAPS_API_KEY,
  cesiumToken: import.meta.env.CESIUM_ION_TOKEN,
});

// Start the application
gevNavApp.start().catch((error) => {
  console.error("GEV-NAV initialization failed:", error);
  document.getElementById('loading-screen')?.querySelector('.loader-status')?.textContent = 'Error: ' + error.message;
});