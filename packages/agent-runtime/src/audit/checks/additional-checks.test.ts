import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { checkAMP, checkAdsTxt } from './additional-checks.js';

describe('checkAMP', () => {
  it('reports no AMP_MISSING finding: AMP has had no ranking role since 2021', () => {
    const article = '<html><head><meta property="og:type" content="article"></head><body><article><p>News and blog.</p></article></body></html>';
    const { issues, data } = checkAMP(article, 'https://acme.dev/post');
    expect(issues).toEqual([]);
    expect(data.hasAmpLink).toBe(false);
  });

  it('still reports an amphtml link as data', () => {
    const { data } = checkAMP('<html><head><link rel="amphtml" href="https://acme.dev/amp/post"></head></html>', 'https://acme.dev/post');
    expect(data).toMatchObject({ hasAmpLink: true, ampUrl: 'https://acme.dev/amp/post' });
  });
});

// rankcli #51: an SPA's catch-all answers /ads.txt with its HTML shell, whose inline scripts
// have enough commas to pass as records, and the site was told its ads.txt was broken.
describe('checkAdsTxt', () => {
  const NUXT_SHELL = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Harbor</title></head>
<body><div id="__nuxt"></div><script>window.__NUXT__={};window.__NUXT__.config={public:{},app:{baseURL:"/",buildId:"b1",buildAssetsDir:"/_nuxt/",cdnURL:""}}</script></body>
</html>`;
  let body = '';
  let type = 'text/plain';
  let server: Server;
  let base: string;
  beforeAll(async () => {
    server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': type });
      res.end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it('treats an HTML shell at /ads.txt as no ads.txt', async () => {
    body = NUXT_SHELL;
    type = 'text/html; charset=utf-8';
    const { issues, data } = await checkAdsTxt(base);
    expect(issues.map((i) => i.code)).not.toContain('ADS_TXT_INVALID');
    expect(data.exists).toBe(false);
    // Same when the host mislabels it as text/plain.
    type = 'text/plain';
    expect((await checkAdsTxt(base)).issues.map((i) => i.code)).not.toContain('ADS_TXT_INVALID');
  });

  it('still reports a real ads.txt with a broken line', async () => {
    body = 'google.com, pub-0000000000000000, DIRECT, f08c47fec0942fa0\nthis line is broken\n';
    type = 'text/plain';
    const { issues } = await checkAdsTxt(base);
    expect(issues.map((i) => i.code)).toContain('ADS_TXT_INVALID');
  });
});
