/**
 * Fleet contacts as the Flights and Vessels layers draw them: the procedural
 * fleet model set and its loader, which model and size an aircraft or a
 * vessel draws with, the icon-to-model handover distances, how a model is
 * lit, tinted and turned, the moving parts it is posed with, the vessel
 * hull sprites, and the view sheets aircraft, transit vehicles and
 * satellites draw from on a renderer with `viewSheets`. Every name here is
 * the layers' own; nothing is redefined.
 *
 * Portable: no engine, DOM or layer state.
 */

export {
  FLEET_MODEL_BASE,
  aircraftModelSpec,
  fleetModelSet,
  fleetModelSetLoading,
  fleetModelSpec,
  fleetPartTable,
  loadFleetModelSet,
  resolveAircraft,
  resolveTransit,
  resolveVessel,
  transitModelSpec,
  vesselModelSpec,
} from '../data/fleetModels.js';
export {
  UNLOADED_AIRCRAFT_MODEL_SPEC,
  aircraftLayerModelSpec,
  aircraftModelSpecCacheKey,
} from '../layers/flights/modelSpec.js';
export {
  EMERGENCY_TINT,
  FLEET_MODEL_POLICY,
  MODEL_ADD_M,
  MODEL_ALT_CEIL_M,
  MODEL_HEADING_OFFSET_DEG,
  MODEL_KEEP_M,
  MODEL_MAX,
  MODEL_MAX_ALL,
  MODEL_WHITE,
} from '../layers/flights/policy.js';
export {
  AIRCRAFT_ENVIRONMENT_MAP_OPTIONS,
  AIRCRAFT_MODEL_TINT_MIX,
  aircraftModelBlend,
} from '../data/aircraftModelLighting.js';
export {
  aircraftLayerPartState,
  aircraftPartState,
  groundVehiclePartState,
  vesselPartState,
} from '../data/modelPartDrivers.js';
export { selectModelEligible } from '../data/modelEligibility.js';
export {
  FLEET_HEADING_OFFSET_DEG,
  fleetAxisScale,
  fleetColor,
} from '../data/fleetModelDraw.js';
export {
  VESSEL_SPRITE_PX,
  aidSprite,
  nonVesselAircraftGlyph,
  nonVesselSprite,
  vesselSprite,
} from '../data/vesselSprites.js';
export {
  DEFAULT_VESSEL_CATEGORY_VISIBILITY,
  VESSEL_CATEGORIES,
  VESSEL_KINDS,
  VESSEL_KIND_STYLES,
  isAidToNavigation,
  isVessel,
  nonVesselKind,
  normalizeMmsi,
  normalizeVesselType,
  VESSEL_SHAPES,
  vesselCategory,
  vesselKind,
  vesselShape,
} from '../data/vesselTypes.js';
export {
  AIRCRAFT_VIEWS,
  aircraftViewQuadDiameterM,
  aircraftViewRef,
  registerAircraftViews,
} from '../data/aircraftViews.js';
export {
  CAR_VIEW_MODELS,
  TRANSIT_VIEWS,
  registerTransitViews,
  transitViewQuadDiameterM,
  transitViewRef,
} from '../data/transitViews.js';
export {
  SATELLITE_VIEWS,
  registerSatelliteViews,
  satelliteViewMeta,
  satelliteViewRef,
  satelliteViewSubject,
} from '../data/satelliteViews.js';
export {
  VESSEL_VIEWS,
  VESSEL_VIEW_FILL,
  registerVesselViews,
  vesselViewQuadDiameterM,
  vesselViewRef,
} from '../data/vesselViews.js';
