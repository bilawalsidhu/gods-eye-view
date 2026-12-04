import {
  ACARTIA_PRECISION_DEG,
  OBSCURED_CELL_DEG,
} from '../layers/wildlifeSightings/records.js';

/** The position a card can share with the assistant, at its public precision. */
export function assistantLocation(card) {
  if (!Number.isFinite(card?.lat) || !Number.isFinite(card?.lon)) return null;
  const rounded = card.source === 'Acartia';
  const digits = rounded ? 2 : 3;
  const coordinates = {
    lat: Number(card.lat.toFixed(digits)),
    lon: Number(card.lon.toFixed(digits)),
    ...(rounded && { roundedToDegrees: ACARTIA_PRECISION_DEG }),
  };
  return card.obscured
    ? {
        approximateCellCenter: {
          ...coordinates,
          cellSizeDegrees: OBSCURED_CELL_DEG,
        },
      }
    : coordinates;
}
