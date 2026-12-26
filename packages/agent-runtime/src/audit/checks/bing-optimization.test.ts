/**
 * BING_SITEMAP_MISSING used to build the base URL without the port and to look only at
 * /sitemap.xml, so a dev server on :3000 and a WordPress site with /wp-sitemap.xml in
 * robots.txt were both told they had no sitemap (rankcli #50).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { analyzeBingOptimization } from './bing-optimization.js';

type Routes = Record<string, { type: string; body: string }>;
const SHELL = '<!doctype html><html><head><title>App</title></head><body><div id="root"></div></body></html>';
const SITEMAP = (base: string) => `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${base}/</loc></url></urlset>`;

async function serve(routes: (base: string) => Routes, spa = false): Promise<{ server: Server; base: string }> {
  let base = '';
  const server = createServer((req, res) => {
    const route = routes(base)[(req.url || '/').split('?')[0]];
    if (route) {
      res.writeHead(200, { 'content-type': route.type });
      res.end(route.body);
    } else if (spa) {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(SHELL);
    } else {
      res.writeHead(404, { 'content-type': 'text/html' });
      res.end('not found');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { server, base };
}

const servers: Server[] = [];
const codes = async (base: string) => (await analyzeBingOptimization('<html><head></head><body></body></html>', `${base}/`)).issues.map((i) => i.code);

beforeAll(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterAll(async () => {
  vi.restoreAllMocks();
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
});

describe('BING_SITEMAP_MISSING', () => {
  it('finds /sitemap.xml on a non-default port', async () => {
    const { server, base } = await serve((b) => ({ '/sitemap.xml': { type: 'application/xml', body: SITEMAP(b) } }));
    servers.push(server);
    expect(await codes(base)).not.toContain('BING_SITEMAP_MISSING');
  }, 30_000);

  it('finds a sitemap named in robots.txt', async () => {
    const { server, base } = await serve((b) => ({
      '/robots.txt': { type: 'text/plain', body: `User-agent: *\nAllow: /\nSitemap: ${b}/wp-sitemap.xml\n` },
      '/wp-sitemap.xml': { type: 'application/xml', body: SITEMAP(b) },
    }));
    servers.push(server);
    expect(await codes(base)).not.toContain('BING_SITEMAP_MISSING');
  }, 30_000);

  it('still reports a site with no sitemap, including an SPA that answers /sitemap.xml with its shell', async () => {
    const none = await serve(() => ({}));
    const spa = await serve(() => ({}), true);
    servers.push(none.server, spa.server);
    expect(await codes(none.base)).toContain('BING_SITEMAP_MISSING');
    expect(await codes(spa.base)).toContain('BING_SITEMAP_MISSING');
  }, 30_000);
});
