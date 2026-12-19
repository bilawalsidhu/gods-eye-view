import http from 'node:http';
import https from 'node:https';

/**
 * An agent that opens a `ws` socket to `target` through the HTTP proxy the
 * environment names, or `undefined` when none is named for its scheme.
 *
 * `ws` dials with its own connection function unless it is given an agent,
 * so it takes no proxy from the environment, and NODE_USE_ENV_PROXY does
 * not reach it either: on a host that reaches the internet only through a
 * proxy, a `ws` feed cannot resolve its host while every fetch works. Node's
 * own agent reads HTTPS_PROXY (wss:) or HTTP_PROXY (ws:), their lower-case
 * forms and NO_PROXY from `proxyEnv`, and tunnels with CONNECT; once a proxy
 * applies the socket never goes around it.
 *
 * @param {string} target The socket's URL.
 * @param {Record<string, string|undefined>} [env]
 * @returns {http.Agent|undefined}
 */
export function envProxyAgent(target, env = process.env) {
  const secure = /^(wss|https):/i.test(String(target));
  const proxy = secure
    ? env.HTTPS_PROXY || env.https_proxy
    : env.HTTP_PROXY || env.http_proxy;
  if (!proxy) return undefined;
  const Agent = secure ? https.Agent : http.Agent;
  return new Agent({ proxyEnv: { ...env } });
}
