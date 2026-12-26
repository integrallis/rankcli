/**
 * SITEMAP_MISSING fired on Astro sites: @astrojs/sitemap writes /sitemap-index.xml, and with no
 * Sitemap line in robots.txt the check only tried /sitemap.xml and /sitemap_index.xml
 * (rankcli #64, found on starlight.astro.build and docs.astro.build by the competitive benchmark).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { checkSitemap } from './crawlability.js';

const INDEX = '<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/sitemap-0.xml</loc></sitemap></sitemapindex>';
let server: Server;
let base: string;
let served: Record<string, string> = {};

beforeAll(async () => {
  server = createServer((req, res) => {
    const body = served[(req.url || '/').split('?')[0]];
    if (body === undefined) {
      res.writeHead(404, { 'content-type': 'text/html' });
      return res.end('<!doctype html><title>Not found</title>');
    }
    res.writeHead(200, { 'content-type': 'application/xml' });
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const noRobotsSitemap = { exists: true, blocksAll: false, hasSitemap: false, sitemapUrls: [] } as Parameters<typeof checkSitemap>[1];

describe('sitemap locations tried when robots.txt names none (rankcli #64)', () => {
  it('finds the /sitemap-index.xml that @astrojs/sitemap writes', async () => {
    served = { '/sitemap-index.xml': INDEX };
    const { issues, data } = await checkSitemap(`${base}/`, noRobotsSitemap);
    expect(issues.map((i) => i.code)).not.toContain('SITEMAP_MISSING');
    expect(data.exists).toBe(true);
    expect(data.url).toBe(`${base}/sitemap-index.xml`);
  });

  it('still reports a site with no sitemap at any of the usual paths', async () => {
    served = {};
    const { issues } = await checkSitemap(`${base}/`, noRobotsSitemap);
    expect(issues.map((i) => i.code)).toContain('SITEMAP_MISSING');
  });
});
