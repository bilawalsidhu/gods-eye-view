import { BlockList, isIP } from 'node:net';
import { admitSameSiteRequest } from '../../../src/localRequestGate.mjs';

/** The address as an integer; IPv6 goes through URL so an embedded IPv4 folds to hex. */
function addressValue(address, family) {
  if (family === 4)
    return address
      .split('.')
      .reduce((n, octet) => (n << 8n) | BigInt(octet), 0n);
  const host = new URL(`http://[${address}]`).hostname.slice(1, -1);
  const [head, tail = ''] = host.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const hextets = [
    ...left,
    ...Array(8 - left.length - right.length).fill('0'),
    ...right,
  ];
  return hextets.reduce((n, hextet) => (n << 16n) | BigInt(`0x${hextet}`), 0n);
}

/**
 * Parse comma- or space-separated IPv4 and IPv6 addresses and CIDR blocks
 * from GEV_TRUSTED_PROXY_IPS. A CIDR block must start at its network address.
 * Ignore every other entry so a typo cannot widen trust, including an IPv6
 * zone id (fe80::1%eth0): BlockList drops the zone, so the entry would match
 * the address on every interface.
 * @param {string|undefined} envValue
 * @returns {BlockList}
 */
export function parseTrustedProxyIps(envValue) {
  const list = new BlockList();
  for (const token of String(envValue || '').split(/[\s,]+/)) {
    const [address, prefix, extra] = token.split('/');
    const family = isIP(address);
    if (!family || extra !== undefined || address.includes('%')) continue;
    const type = family === 6 ? 'ipv6' : 'ipv4';
    try {
      if (prefix === undefined) list.addAddress(address, type);
      else {
        const bits = family === 6 ? 128 : 32;
        if (!/^(?:0|[1-9]\d{0,2})$/.test(prefix)) continue;
        const length = Number(prefix);
        if (length > bits) continue;
        const value = addressValue(address, family);
        if (value & ((1n << BigInt(bits - length)) - 1n)) continue; // host bits set
        list.addSubnet(address, length, type);
      }
    } catch {
      // Skip only an entry node:net refuses, so one bad entry cannot fail the list.
    }
  }
  return list;
}

let trustedProxies = { source: undefined, list: undefined };

function configuredTrustedProxies() {
  const source = process.env.GEV_TRUSTED_PROXY_IPS || '';
  if (trustedProxies.source !== source)
    trustedProxies = { source, list: parseTrustedProxyIps(source) };
  return trustedProxies.list;
}

/** An IPv4-mapped socket peer also matches its IPv4 entry in the list. */
export function isTrustedProxyPeer(
  remoteAddress,
  list = configuredTrustedProxies(),
) {
  const address = String(remoteAddress || '');
  const family = isIP(address);
  if (!family) return false;
  return list.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

/**
 * Build the pure gate's input from the socket peer and request headers.
 * A trusted peer can supply the scheme in X-Forwarded-Proto.
 * @param {import('node:http').IncomingMessage} req
 */
export function sameSiteGateInput(req) {
  const isTrustedProxy = isTrustedProxyPeer(req.socket?.remoteAddress);
  return {
    hostHeader: req.headers?.host,
    protocol: isTrustedProxy
      ? forwardedProtocol(req)
      : req.socket?.encrypted
        ? 'https:'
        : 'http:',
    origin: req.headers?.origin,
    secFetchSite: req.headers?.['sec-fetch-site'],
    proxyHeaders: req.headers || {},
    isTrustedProxy,
  };
}

/**
 * Cross-site request gate for cost-bearing and log endpoints. Feeds the
 * request to the pure, unit-tested `admitSameSiteRequest` and answers 403
 * itself when the request is refused. Returns true when it has already
 * responded (the caller returns); false when the handler should continue.
 * Refuses cross-site browser requests (foreign or opaque Origin, a
 * Sec-Fetch-Site other than same-origin/none, or reverse-proxy headers) while
 * keeping loopback non-browser tools and the HOST=0.0.0.0 LAN opt-in working.
 * A peer listed in GEV_TRUSTED_PROXY_IPS (read per request) may forward one hop.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @returns {boolean} True when a 403 was sent.
 */
export function admitSameSite(req, res) {
  const verdict = admitSameSiteRequest(sameSiteGateInput(req));
  if (verdict.ok) return false;
  res.statusCode = verdict.status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify({ error: verdict.error }));
  return true;
}

/**
 * Wrap a middleware handler so cross-site requests are refused with 403
 * before the handler runs. Loopback tools and same-origin browser requests
 * pass straight through.
 * @param {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, next?: Function) => unknown} handler
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, next?: Function) => unknown}
 */
export function sameSiteGated(handler) {
  return (req, res, next) => {
    if (admitSameSite(req, res)) return undefined;
    return handler(req, res, next);
  };
}

/**
 * Proxy header values arrive client-controlled; read one only when it is a
 * single scheme token, never a comma-separated chain.
 * @param {import('node:http').IncomingMessage} req
 * @returns {'http:'|'https:'}
 */
function forwardedProtocol(req) {
  if (req.socket?.encrypted) return 'https:';
  const proto = String(req.headers?.['x-forwarded-proto'] || '')
    .trim()
    .toLowerCase();
  return proto === 'https' ? 'https:' : 'http:';
}

/**
 * Cross-site gate for routes the map needs in order to render and that may be
 * reached through the reverse proxy the README documents. It refuses the same
 * cross-site browser shapes as `admitSameSite` (a `Sec-Fetch-Site` other than
 * same-origin/none, a foreign or opaque `Origin`) but does not refuse
 * reverse-proxy forwarding headers: refusing them would break rendering for
 * an instance served behind a proxy. A single `X-Forwarded-Proto` supplies
 * the scheme an `Origin` is compared against. It only picks which scheme of
 * the request's own `Host` that comparison uses; a page on another origin is
 * refused by `Sec-Fetch-Site` (a cross-site or same-site fetch) and by the
 * `Origin` comparison (a foreign host matches under neither scheme) whatever
 * the header says. A client that is not a browser can send any header, and is
 * not what this gate defends against.
 *
 * Use it for keyless routes (`admitSameSiteKeyless` is the same gate under
 * the name those routes use: they hold no credential and spend nothing, which
 * is what the forwarding-header refusal protects) and for the one keyed
 * exception, `/api/ion/*`: Cesium ion has to answer for the page to render.
 * What that route hands out is ion's endpoint document for an allow-listed
 * asset (see server/providers/keyIsolation/ionEndpoint.js for what each
 * holds), never the account token.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @returns {boolean} True when a 403 was sent.
 */
export function admitSameSiteBehindProxy(req, res) {
  const verdict = admitSameSiteRequest({
    hostHeader: req.headers?.host,
    protocol: forwardedProtocol(req),
    origin: req.headers?.origin,
    secFetchSite: req.headers?.['sec-fetch-site'],
    proxyHeaders: {},
  });
  if (verdict.ok) return false;
  res.statusCode = verdict.status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify({ error: verdict.error }));
  return true;
}

/**
 * Gate for keyless routes the map needs in order to render
 * (`/api/terrain/heights`, `/api/overpass`, ...). Forwarding headers are not
 * refused because those protect credentials and spend, which a keyless route
 * has neither of. See `admitSameSiteBehindProxy` for the checks that remain.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @returns {boolean} True when a 403 was sent.
 */
export function admitSameSiteKeyless(req, res) {
  return admitSameSiteBehindProxy(req, res);
}

/**
 * Wrap a middleware handler with `admitSameSiteBehindProxy`: cross-site
 * browser requests get a 403, requests carrying forwarding headers do not.
 * For a route that holds a key only when what it returns cannot be used
 * outside the page (see `admitSameSiteBehindProxy`); everything else keeps
 * `sameSiteGated`.
 * @param {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, next?: Function) => unknown} handler
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, next?: Function) => unknown}
 */
export function sameSiteGatedBehindProxy(handler) {
  return (req, res, next) => {
    if (admitSameSiteBehindProxy(req, res)) return undefined;
    return handler(req, res, next);
  };
}
