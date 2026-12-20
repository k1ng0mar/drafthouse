'use strict';
/*
 * Outbound-request guard for imports that fetch user-supplied URLs (a website
 * to measure, a repository to clone). Those must reach the public internet
 * only: never this machine, the local network, or cloud metadata services.
 *
 * Checks the resolved addresses, so a public-looking name that points at
 * 127.0.0.1 is refused too. A model endpoint is not checked here: the legacy
 * direct endpoint is chosen by the operator in data/config.json, and an
 * installed harness manages its own outbound calls.
 */

const dns = require('dns').promises;
const net = require('net');

/** An IPv6 literal as eight 16-bit numbers (handles :: and an embedded IPv4 tail), or null. */
function expand6(ip) {
  let x = String(ip).toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const tail = x.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (tail) {
    const [a, b, c, d] = tail[1].split('.').map(Number);
    x = x.slice(0, -tail[1].length) + ((a << 8) | b).toString(16) + ':' + ((c << 8) | d).toString(16);
  }
  const halves = x.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  const parts = [...head, ...Array(Math.max(0, fill)).fill('0'), ...rest];
  if (parts.length !== 8) return null;
  const nums = parts.map((p) => parseInt(p, 16));
  return nums.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? nums : null;
}

/** Is this IP literal loopback, private, link-local, CGNAT, multicast or reserved? */
function isPrivateAddress(ip) {
  const v = net.isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 192 && b === 0)
      || (a === 198 && (b === 18 || b === 19));
  }
  if (v === 6) {
    const h = expand6(ip);
    if (!h) return true;
    const all0 = (from, to) => h.slice(from, to).every((x) => x === 0);
    const v4 = (i) => `${h[i] >> 8}.${h[i] & 255}.${h[i + 1] >> 8}.${h[i + 1] & 255}`;
    if (all0(0, 8)) return true;                                   // ::
    if (all0(0, 7) && h[7] === 1) return true;                     // ::1
    if (all0(0, 5) && h[5] === 0xffff) return isPrivateAddress(v4(6)); // ::ffff:a.b.c.d (any spelling)
    if (all0(0, 6)) return isPrivateAddress(v4(6));                // ::a.b.c.d (IPv4-compatible)
    if (h[0] === 0x64 && h[1] === 0xff9b) return isPrivateAddress(v4(6)); // NAT64
    if (h[0] === 0x2002) return isPrivateAddress(v4(1));           // 6to4 embeds an IPv4
    if (h[0] === 0x2001 && h[1] === 0) return true;                // Teredo
    return (h[0] & 0xfe00) === 0xfc00 || (h[0] & 0xffc0) === 0xfe80 || (h[0] & 0xff00) === 0xff00; // ULA, link-local, multicast
  }
  return true; // not an IP at all: treat as unsafe
}

/**
 * Throw unless `hostname` resolves only to public addresses.
 * Set DRAFTHOUSE_ALLOW_PRIVATE_IMPORTS=1 to import from an intranet site.
 */
async function assertPublicHost(hostname) {
  if (process.env.DRAFTHOUSE_ALLOW_PRIVATE_IMPORTS === '1') return;
  const host = String(hostname || '').replace(/^\[|\]$/g, '');
  if (!host || /^localhost$|\.localhost$|\.local$|\.internal$/i.test(host)) {
    throw new Error(`Refusing to import from ${host || 'an empty host'}: only public addresses are allowed`);
  }
  let addrs;
  if (net.isIP(host)) addrs = [{ address: host }];
  else {
    try { addrs = await dns.lookup(host, { all: true }); } catch (e) { throw new Error(`Could not resolve ${host}: ${e.code || e.message}`); }
  }
  const bad = addrs.find((a) => isPrivateAddress(a.address));
  if (bad) throw new Error(`Refusing to import from ${host}: it resolves to a private address (${bad.address}). Set DRAFTHOUSE_ALLOW_PRIVATE_IMPORTS=1 to allow intranet imports.`);
}

module.exports = { isPrivateAddress, assertPublicHost };
