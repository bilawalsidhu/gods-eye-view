/** Historical era chips for UFO / UAP encounters, oldest first. */
export const UFO_ERAS = Object.freeze([
  '1940s-1960s',
  '1970s-1980s',
  '1990s-2000s',
  '2010s-present',
]);

export const ERA_COLORS = Object.freeze({
  '1940s-1960s': '#ffd200',
  '1970s-1980s': '#ff7a59',
  '1990s-2000s': '#4fc3f7',
  '2010s-present': '#7ef29d',
});

/**
 * Map an incident year to its historical era chip.
 * @param {{ year?: number | null }} record
 * @returns {string}
 */
export function eraOf(record) {
  const year = Number.isInteger(record?.year) ? record.year : null;
  if (year === null || year < 1970) return '1940s-1960s';
  if (year < 1990) return '1970s-1980s';
  if (year < 2010) return '1990s-2000s';
  return '2010s-present';
}
