'use strict';
/**
 * The real visitor IP, used for rate limiting and login-abuse protection.
 *
 * Behind a CDN/load balancer, the TCP peer is a proxy, not the visitor. Keying limits on it means
 * every visitor behind that proxy shares one counter (one attacker can lock out everyone) and an
 * attacker's requests spread over many counters. Two ways to get the real address:
 *   - CLIENT_IP_HEADER: a header that your edge proxy *overwrites* with the visitor IP
 *     (e.g. `cf-connecting-ip` behind Cloudflare). Only set this when every request is guaranteed
 *     to pass through that proxy, otherwise clients could spoof it.
 *   - Otherwise Express's req.ip, which honours TRUST_PROXY (number of proxy hops to trust).
 */
const net = require('net');
const config = require('../config');

function expandV6(ip) {
  const [head, tail = ''] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const fill = ip.includes('::') ? Array(8 - h.length - t.length).fill('0') : [];
  return [...h, ...fill, ...t].map((x) => x.padStart(4, '0'));
}

function clientIp(req) {
  if (req._clientIp) return req._clientIp;
  let ip = null;
  if (config.clientIpHeader) {
    const raw = req.get(config.clientIpHeader);
    const first = raw && raw.split(',')[0].trim();
    if (first && net.isIP(first)) ip = first;
  }
  if (!ip) ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  req._clientIp = ip;
  return ip;
}

/** Rate-limit key: IPv4 as-is; IPv6 grouped by /64 so one host can't rotate through its block. */
function clientKey(req) {
  const ip = clientIp(req);
  if (net.isIPv6(ip)) return `${expandV6(ip).slice(0, 4).join(':')}::/64`;
  return ip;
}

module.exports = { clientIp, clientKey };
