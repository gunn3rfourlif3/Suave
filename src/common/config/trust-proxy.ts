/**
 * Express's "trust proxy", from TRUST_PROXY.
 *
 * Behind Caddy every request reaches the API from Caddy's address, so without
 * this req.ip is the proxy's and every guest in the country shares one
 * rate-limit bucket: six booking attempts a minute for everyone. With it,
 * Express reads the client from X-Forwarded-For, but only through hops it
 * trusts, so a client cannot claim another address by sending the header.
 *
 *   unset in production  -> loopback, linklocal, uniquelocal (Caddy and the
 *                           web container on the Docker network)
 *   unset elsewhere      -> false (dev talks to the API directly)
 *   "false" / "0"        -> false
 *   a number             -> that many hops
 *   anything else        -> passed through (addresses, CIDRs, preset names)
 */
export function trustProxySetting(env: Record<string, string | undefined> = process.env): boolean | number | string {
  const raw = env.TRUST_PROXY?.trim();
  if (!raw) return env.NODE_ENV === 'production' ? 'loopback, linklocal, uniquelocal' : false;
  if (/^(false|0|no|off)$/i.test(raw)) return false;
  // "true" trusts every hop, which lets any client pick its own IP.
  if (/^(true|yes|on)$/i.test(raw)) return 'loopback, linklocal, uniquelocal';
  if (/^\d+$/.test(raw)) return Number(raw);
  return raw;
}
