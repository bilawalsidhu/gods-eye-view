import { airportsWithin } from '../data/airports.js';
import { t } from '../i18n/index.js';

// Initial presentation thresholds, pending live-airport tuning.
const PARKED_RADIUS_KM = 4;
const TRANSITION_RADIUS_KM = 8;
const MAX_AIRFIELD_HEIGHT_M = 6_000;
const TRANSITION_HEIGHT_M = 900;
const TRANSITION_RATE_MPS = 1.8;

export function mightHaveAirportState(record) {
  return (
    record?.onGround === true ||
    (record?.onGround === false &&
      Number.isFinite(record.altitudeM) &&
      record.altitudeM <= MAX_AIRFIELD_HEIGHT_M &&
      Number.isFinite(record.verticalRateMps) &&
      Math.abs(record.verticalRateMps) >= TRANSITION_RATE_MPS)
  );
}

export function flightRowState(record, airports) {
  if (!mightHaveAirportState(record)) return '';
  const ground = record.onGround === true;
  const airport = airportsWithin(
    airports,
    record.lat,
    record.lon,
    ground ? PARKED_RADIUS_KM : TRANSITION_RADIUS_KM,
  ).find(
    ({ iata, elevationFt }) => iata && (ground || Number.isFinite(elevationFt)),
  );
  if (!airport) return '';
  if (ground) return t('At {airport}', { airport: airport.iata });
  const above = record.altitudeM - airport.elevationFt * 0.3048;
  if (above < 0 || above > TRANSITION_HEIGHT_M) return '';
  return record.verticalRateMps > 0 ? t('Departing') : t('Arriving');
}
