/* Who is asking: the client's address, worked out once per request from things the client cannot forge.
   With TRUST_PROXY_HOPS = 0 it is the connection's own address and X-Forwarded-For is ignored. With N proxies in
   front (Coolify's Traefik: 1), each proxy appends the address it saw, so the client's real address is the N-th
   entry from the right; anything left of it was written by the client and is ignored.
   The result travels to Better Auth in CLIENT_IP_HEADER, which is removed from every incoming request first. */
import { isIP } from 'node:net';

export const CLIENT_IP_HEADER = 'x-openpixel-client-ip';

export function clientIp(remoteAddress: string | undefined, forwardedFor: string | null, trustProxyHops: number): string | undefined {
  const socket = normalizeIp(remoteAddress);
  if (trustProxyHops <= 0) return socket;
  const hops = (forwardedFor ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  // Fewer entries than proxies: the request skipped a proxy (or the setting is wrong); fall back to the socket.
  if (hops.length < trustProxyHops) return socket;
  return normalizeIp(hops[hops.length - trustProxyHops]) ?? socket;
}

function normalizeIp(value: string | undefined): string | undefined {
  if (!value) return undefined;
  let v = value.trim();
  if (v.startsWith('[')) v = v.slice(1, v.indexOf(']'));
  if (v.startsWith('::ffff:') && isIP(v.slice(7)) === 4) v = v.slice(7);
  return isIP(v) ? v : undefined;
}
