#!/usr/bin/env node
// Serves every fixture site on its own 127.0.0.1 port. `node serve.mjs` runs until killed;
// `startFixtures()` is what the harness uses.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SITES, NOT_FOUND } from './sites.mjs';

// Headers a correctly configured host sends, so tools that grade response headers do not
// report the fixtures for things nobody planted. HSTS is left out: it means nothing over http.
const GOOD_HEADERS = {
  'cache-control': 'public, max-age=300',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'SAMEORIGIN',
  'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:",
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

const LAST_MODIFIED = 'Tue, 01 Dec 2026 00:00:00 GMT';

function respond(site, req, res) {
  const origin = `http://${req.headers.host}`;
  const path = decodeURIComponent((req.url || '/').split('?')[0]);
  let route = site.routes[path];
  if (!route && path.endsWith('/') === false && site.routes[`${path}/`]) {
    res.writeHead(301, { location: `${path}/`, ...GOOD_HEADERS });
    return res.end();
  }
  if (!route && site.fallback === 'spa') route = { status: 200, type: 'text/html; charset=utf-8', body: site.shell };
  if (!route) route = { status: 404, type: 'text/html; charset=utf-8', body: NOT_FOUND };
  let body = Buffer.isBuffer(route.body) ? route.body : Buffer.from(route.body.replaceAll('{{origin}}', origin));
  const headers = { 'content-type': route.type, ...GOOD_HEADERS, 'last-modified': LAST_MODIFIED, etag: `"${createHash('sha1').update(body).digest('hex').slice(0, 16)}"`, ...(route.headers || {}) };
  // Hashed build assets are immutable; everything else keeps the short default.
  if (/\/(assets|_next\/static|_nuxt|_astro|_app\/immutable|wp-includes)\//.test(path)) headers['cache-control'] = 'public, max-age=31536000, immutable';
  if (/gzip/.test(req.headers['accept-encoding'] || '') && /text|javascript|json|xml|svg/.test(route.type)) {
    body = gzipSync(body);
    headers['content-encoding'] = 'gzip';
    headers.vary = 'Accept-Encoding';
  }
  headers['content-length'] = body.length;
  res.writeHead(route.status, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

export async function startFixtures({ only } = {}) {
  const servers = [];
  for (const site of SITES) {
    if (only && !only.includes(site.id)) continue;
    const server = createServer((req, res) => respond(site, req, res));
    await new Promise((resolve, reject) => server.once('error', reject).listen(site.port, '127.0.0.1', resolve));
    servers.push(server);
  }
  return {
    sites: SITES.filter((s) => !only || only.includes(s.id)).map((s) => ({ ...s, url: `http://127.0.0.1:${s.port}/` })),
    close: () => Promise.all(servers.map((s) => new Promise((r) => s.close(r)))),
  };
}

/** The planted problems as plain JSON, for readers and for other tools. */
export function plantedJson() {
  return SITES.map(({ id, framework, port, fallback, planted }) => ({ id, framework, url: `http://127.0.0.1:${port}/`, fallback, planted }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--write-planted')) {
    writeFileSync(new URL('./planted.json', import.meta.url), JSON.stringify(plantedJson(), null, 2) + '\n');
    console.log('wrote fixtures/planted.json');
    process.exit(0);
  }
  const { sites } = await startFixtures();
  for (const s of sites) console.log(`${s.id.padEnd(22)} ${s.url}`);
}
