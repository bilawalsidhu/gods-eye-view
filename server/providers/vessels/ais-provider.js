// Which AIS feed Live Vessels reads.
//
// AISStream closed on 31 Dec 2026, so the vessel proxy takes its feed from the
// AIS_PROVIDER setting:
//
//   openwaters   the area in view, from many receivers; no key needed
//                (the default), a free token allows a larger area
//   digitraffic  Finland and the Baltic, no key needed
//   aisstream    any AISStream-compatible server AISSTREAM_URL names
//
// Pure: it reads the environment it is given and returns the decision, so a
// bad setting is reported as a configuration error rather than guessed at.

/** Square degrees Open Waters answers for at once, without a token and with one. */
export const OPENWATERS_ANONYMOUS_AREA_SQ_DEG = 100;
export const OPENWATERS_TOKEN_AREA_SQ_DEG = 400;

const PROVIDER_IDS = ['openwaters', 'digitraffic', 'aisstream'];

/**
 * Decide the provider from the environment.
 * @param {Record<string, string|undefined>} [env]
 * @returns {{id: 'openwaters'|'digitraffic'|'aisstream'|null, label: string,
 *   regional: boolean, configError: string|null, token?: string,
 *   maxAreaSqDeg?: number}} `id` is null only when AIS_PROVIDER names nothing
 *   known; `configError` says why nothing connects.
 */
export function resolveAisProvider(env = process.env) {
  const chosen = String(env.AIS_PROVIDER ?? '')
    .trim()
    .toLowerCase();
  const id = !chosen || chosen === 'auto' ? 'openwaters' : chosen;
  if (id === 'openwaters') {
    const token = String(env.OPENWATERS_API_TOKEN ?? '').trim();
    return {
      id,
      label: 'Open Waters',
      regional: false,
      configError: /^[\x21-\x7e]*$/.test(token)
        ? null
        : 'OPENWATERS_API_TOKEN holds a space or a character no token has.',
      token,
      maxAreaSqDeg: token
        ? OPENWATERS_TOKEN_AREA_SQ_DEG
        : OPENWATERS_ANONYMOUS_AREA_SQ_DEG,
    };
  }
  if (id === 'digitraffic')
    return { id, label: 'Digitraffic', regional: true, configError: null };
  if (id === 'aisstream') {
    return {
      id,
      label: 'AISStream',
      regional: false,
      // Its own server is gone: connecting would only retry a dead address.
      configError: String(env.AISSTREAM_URL ?? '').trim()
        ? null
        : 'AISStream closed on 31 Dec 2026. Remove AIS_PROVIDER to read Open Waters, or set AISSTREAM_URL to a compatible server.',
    };
  }
  return {
    id: null,
    label: 'AIS',
    regional: false,
    configError: `AIS_PROVIDER "${env.AIS_PROVIDER}" is not one of ${PROVIDER_IDS.join(', ')}.`,
  };
}
