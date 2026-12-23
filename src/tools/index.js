/**
 * Tools that answer questions from God's Eye View data, independent of the
 * surface that exposes them. See docs/TOOLS.md.
 */

import {
  aircraftInArea,
  findAircraft,
  getAircraftInfo,
  getAircraftTrack,
  getFlightRestrictions,
} from './queries/aviation.js';
import { getAirQuality } from './queries/airQuality.js';
import { getWeatherMap, getWind } from './queries/atmosphere.js';
import { findSubmarineCables } from './queries/cables.js';
import { militaryAwareness, situationBrief } from './queries/brief.js';
import {
  findMilitaryInstallations,
  getCyclones,
  getFirePerimeters,
  getMapFeatures,
  getRegionalBrief,
  getTerrainHeight,
  getWeather,
} from './queries/environment.js';
import { getBhoteKoshiFlood } from './queries/events.js';
import { getGnssIntegrity } from './queries/gnss.js';
import {
  getActiveFires,
  getEarthquakes,
  getFloodGauges,
  getTsunamiBulletins,
  getVolcanoes,
} from './queries/hazards.js';
import { getRecentImagery } from './queries/imagery.js';
import {
  findInfrastructure,
  getPowerOutages,
} from './queries/infrastructure.js';
import {
  findVessel,
  getVesselTrack,
  vesselsInArea,
} from './queries/maritime.js';
import {
  getBikeShare,
  getTrafficFlow,
  getTransitVehicles,
} from './queries/mobility.js';
import { placesNearby, planRoute, searchPlaces } from './queries/places.js';
import { panelRequest } from './queries/panelRequest.js';
import { showInGodsEyeView } from './queries/share.js';
import { findAlprCameras } from './queries/surveillance.js';
import {
  findCctvCameras,
  findRadioStations,
  getCctvSnapshot,
} from './queries/media.js';
import {
  getRecentLaunches,
  nextSatellitePass,
  satellitePasses,
  satellitesOverhead,
} from './queries/space.js';

export {
  defineTool,
  composeCatalog,
  ToolError,
  TOOL_ERROR_CODES,
} from './catalog.js';
export {
  AREA_SCHEMA,
  resolveArea,
  areaCenter,
  areaContains,
  distanceKm,
} from './area.js';
export { LIMIT_SCHEMA, DEFAULT_LIMIT, MAX_LIMIT, capRows } from './results.js';
export { toFunctionOutput, toFunctionTools } from './functions.js';
// The pass maths and satellite lookup Core's pass tools use, for a host that
// judges passes its own way (a workflow of its own on the same orbits).
export {
  candidatesFor as satelliteCandidates,
  LEO_MIN_REVS_PER_DAY,
} from './queries/space.js';
export {
  DAYLIGHT_SUN_DEG,
  compassOf,
  coverageOf,
  elevationAtGroundKm,
  findPasses,
  meanAltitudeKm,
  offNadirAtGroundKm,
  passTrack,
  sensorField,
} from '../data/satellitePasses.js';
export { observerSolarElevation } from '../data/satellitePass.js';
export { loadImagingSensors } from '../data/imagingSensors.js';
export { matchImagingSensor } from '../layers/satellites/sensors.js';
export {
  SURFACES,
  TOOL_SURFACES,
  catalogForSurface,
  toolsForSurface,
} from './surfaces.js';
export {
  createGeocodePlaceService,
  createPlaceSearchService,
  createRouteService,
  placeFromGeocodeResult,
} from './places.js';

/** Every query Core defines, in a stable order. */
export const coreTools = Object.freeze([
  getEarthquakes,
  getVolcanoes,
  getTsunamiBulletins,
  getFloodGauges,
  getFlightRestrictions,
  getActiveFires,
  getRecentLaunches,
  aircraftInArea,
  findAircraft,
  getAircraftTrack,
  getAircraftInfo,
  vesselsInArea,
  findVessel,
  getVesselTrack,
  nextSatellitePass,
  satellitePasses,
  satellitesOverhead,
  findCctvCameras,
  getCctvSnapshot,
  findAlprCameras,
  findRadioStations,
  searchPlaces,
  placesNearby,
  planRoute,
  getBikeShare,
  getTransitVehicles,
  getTrafficFlow,
  getWeather,
  getAirQuality,
  getWeatherMap,
  getWind,
  getGnssIntegrity,
  getRecentImagery,
  findSubmarineCables,
  findInfrastructure,
  getPowerOutages,
  getBhoteKoshiFlood,
  getRegionalBrief,
  getCyclones,
  getFirePerimeters,
  getTerrainHeight,
  findMilitaryInstallations,
  getMapFeatures,
  situationBrief,
  militaryAwareness,
  showInGodsEyeView,
  panelRequest,
]);
