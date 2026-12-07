// Kept apart from src/data/aircraftCountry.js: Microsoft Defender's
// ObfusScript.A!ml heuristic flagged that file while it held both the hex
// address-block table and this code-point arithmetic, and quarantined it on
// Windows checkouts (#2217). Either one alone passes.

/** The flag emoji for an ISO 3166-1 alpha-2 code ('' for anything else). */
export function flagEmoji(code) {
  const value = String(code ?? '').toUpperCase();
  if (!/^[A-Z]{2}$/.test(value)) return '';
  return String.fromCodePoint(
    ...[...value].map((letter) => 0x1f1e6 + letter.charCodeAt(0) - 65),
  );
}
