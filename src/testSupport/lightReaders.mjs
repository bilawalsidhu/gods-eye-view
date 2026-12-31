import assert from 'node:assert/strict';

const KINDS = new Set(['7500', '7600', '7700']);

/**
 * That a layer's light readers agree with its analyst records: a point and
 * the same record for each with a position, in the same order, and every
 * record whose transponder reports an emergency or priority status.
 * @returns {{placed: Array<object>, warning: Array<object>}}
 */
export function assertLightReaders(layer) {
  const records = layer.getAnalystRecords(100_000);
  const placed = records.filter(
    ({ lat, lon }) => Number.isFinite(lat) && Number.isFinite(lon),
  );
  const { source, points } = layer.getNearbyRecords();
  const read = [];
  for (const point of points) {
    const { lat, lon } = point;
    read.push({ lat, lon, record: source.recordForPoint(point) });
  }
  assert.deepEqual(
    read,
    placed.map((record) => ({ lat: record.lat, lon: record.lon, record })),
  );
  const warning = records.filter(
    ({ emergency, emergencyKind, squawk }) =>
      emergency || emergencyKind || KINDS.has(squawk),
  );
  if (layer.getWarningRecords)
    assert.deepEqual(layer.getWarningRecords(), warning);
  return { placed, warning };
}
