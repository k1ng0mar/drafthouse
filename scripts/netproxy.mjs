/*
 * Guard proxy for headless Chromium. Every request the browser makes goes
 * through here (http directly, https as CONNECT tunnels), including redirect
 * hops, which page.route() never sees. Each destination is resolved here and
 * refused if it is loopback, private, link-local or otherwise internal; the
 * connection then goes to the address that was checked, so a DNS answer
 * cannot change between the check and the connect.
 *
 * Chromium sends loopback traffic around a proxy by default; the launch flags
 * from guardedArgs() turn that off.
 */
import http from 'node:http';
import net from 'node:net';
import dns from 'node:dns';
import { createRequire } from 'node:module';

const { isPrivateAddress } = createRequire(import.meta.url)('../lib/netguard.js');

/** Resolve a host to one public address, or null when it is (or resolves to) an internal one. */
async function publicAddress(host) {
  const h = String(host || '').replace(/^\[|\]$/g, '');
  if (!h || /^localhost$|\.localhost$|\.local$|\.internal$/i.test(h)) return null;
  if (net.isIP(h)) return isPrivateAddress(h) ? null : h;
  try {
    const addrs = await dns.promises.lookup(h, { all: true });
    if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) return null;
    return addrs[0].address;
  } catch { return null; }
}

/**
 * Start the proxy on a free loopback port. allowHttp: plain http is allowed
 * too (site imports); renders allow https only.
 * Returns { port, close(), blocked: [] }.
 */
export async function startGuardProxy({ allowHttp = false } = {}) {
  const blocked = [];
  const server = http.createServer(async (req, res) => {
    // Plain http through a proxy arrives with an absolute URL.
    let u;
    try { u = new URL(req.url); } catch { res.writeHead(400); return res.end(); }
    if (!allowHttp || u.protocol !== 'http:') { blocked.push(u.host); res.writeHead(403); return res.end(); }
    const ip = await publicAddress(u.hostname);
    if (!ip) { blocked.push(u.host); res.writeHead(403); return res.end(); }
    const upstream = http.request({ host: ip, port: u.port || 80, method: req.method, path: u.pathname + u.search, headers: { ...req.headers, host: u.host }, timeout: 20000 }, (up) => {
      res.writeHead(up.statusCode, up.headers);
      up.pipe(res);
    });
    upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    upstream.on('timeout', () => upstream.destroy());
    req.pipe(upstream);
  });
  // CONNECT tunnels leave the HTTP server's books, so close() tracks them here.
  const tunnels = new Set();
  server.on('connect', async (req, client, head) => {
    tunnels.add(client);
    client.on('close', () => tunnels.delete(client));
    const [host, portStr] = String(req.url).split(/:(?=\d+$)/);
    const port = Number(portStr) || 443;
    const ip = port === 443 ? await publicAddress(host) : null;
    if (!ip) { blocked.push(req.url); client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    const upstream = net.connect(port, ip, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.setTimeout(30000, () => upstream.destroy());
    const end = () => { upstream.destroy(); client.destroy(); };
    upstream.on('error', end);
    upstream.on('close', end);
    client.on('error', end);
    client.on('close', end);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    blocked,
    close: () => new Promise((resolve) => {
      for (const sock of tunnels) sock.destroy();
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}

/** Chromium flags that send everything, loopback included, through the proxy. */
export function guardedArgs(port) {
  return [
    `--proxy-server=http://127.0.0.1:${port}`,
    '--proxy-bypass-list=<-loopback>',
    // WebRTC can open UDP connections that a proxy never sees.
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  ];
}
