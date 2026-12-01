import { airportsWithin } from '../data/airports.js';
import { t } from '../i18n/index.js';
import {
  AIRPORT_GROUND_KM,
  AIRPORT_GUESS_KM,
  CLIMB_MPS,
  guessTraffic,
} from './placeCard.js';

/** Whether a flight could be at, leaving or coming into an airport. */
export function mightHaveAirportState(record) {
  return (
    record?.onGround === true ||
    (record?.onGround === false &&
      Number.isFinite(record.altitudeM) &&
      Number.isFinite(record.verticalRateMps) &&
      Math.abs(record.verticalRateMps) >= CLIMB_MPS)
  );
}

/**
 * A flight row's note, judged the way the airport card judges its routeless
 * traffic: "At {airport}" on the ground, "Departing" or "Arriving" near the
 * nearest airport, or '' when neither.
 */
export function flightRowState(record, airports) {
  if (!mightHaveAirportState(record)) return '';
  const ground = record.onGround === true;
  const airport = airportsWithin(
    airports,
    record.lat,
    record.lon,
    ground ? AIRPORT_GROUND_KM : AIRPORT_GUESS_KM,
  ).find(({ iata }) => iata);
  if (!airport) return '';
  if (ground) return t('At {airport}', { airport: airport.iata });
  const guess = guessTraffic(
    { record, km: airport.distanceKm },
    airport,
    () => false,
  );
  if (guess === 'departing') return t('Departing', { context: 'flight' });
  if (guess === 'arriving') return t('Arriving', { context: 'flight' });
  return '';
}
