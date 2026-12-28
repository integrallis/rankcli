import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { handleAnalysisTool, fetchRobotsTxt, isPrivateAddress, watchSiteNextStep, withNextStep } from './server.js';
import { guardedFetch } from './fetch-guard.js';

const PAGE = '<!doctype html><html><head><title>Test page for GEO</title></head><body><h1>Hello</h1><p>Some content.</p></body></html>';

function startSite(routes: Record<string, { status: number; body: string; headers?: Record<string, string> }>): Promise<{ server: Server; base: string }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const route = routes[req.url || '/'] ?? { status: 404, body: 'not found' };
      res.writeHead(route.status, { 'content-type': 'text/html', ...route.headers });
      res.end(route.body);
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
    });
  });
}

const textOf = (result: Awaited<ReturnType<typeof handleAnalysisTool>>) =>
  (result!.content[0] as { text: string }).text;

describe('seo_geo_check reads the real robots.txt', () => {
  let site: { server: Server; base: string };
  let down: { server: Server; base: string };

  beforeAll(async () => {
    site = await startSite({
      '/': { status: 200, body: PAGE },
      '/robots.txt': { status: 200, body: 'User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nAllow: /\n' },
    });
    down = await startSite({
      '/': { status: 200, body: PAGE },
      '/robots.txt': { status: 503, body: 'unavailable' },
    });
  });

  afterAll(async () => {
    await new Promise<void>((r) => site.server.close(() => r()));
    await new Promise<void>((r) => down.server.close(() => r()));
  });

  it('reports a crawler the site blocks as blocked (it used to say every crawler was allowed)', async () => {
    const text = textOf(await handleAnalysisTool('seo_geo_check', { url: `${site.base}/` }));
    // GPTBot is a training crawler: listed as disallowed by policy, not as a visibility loss.
    const trainingRow = text.split('\n').find(l => l.includes('training only'))!;
    expect(trainingRow).toContain('GPTBot');
    expect(text.split('\n').find(l => l.includes('AI answers draw from them'))).toContain('None');
    expect(text).toContain('robots.txt fetched from');
  });

  it('uses caller-provided robots.txt without fetching', async () => {
    const text = textOf(await handleAnalysisTool('seo_geo_check', { url: `${site.base}/`, html: PAGE, robotsTxt: 'User-agent: *\nAllow: /\n' }));
    const disallowedRows = text.split('\n').filter(l => l.includes('Disallowed'));
    expect(disallowedRows.length).toBe(3);
    for (const row of disallowedRows) expect(row).toContain('None');
    expect(text).toContain('robots.txt as provided');
  });

  it('says crawler access is unknown when robots.txt answers 5xx', async () => {
    const text = textOf(await handleAnalysisTool('seo_geo_check', { url: `${down.base}/` }));
    expect(text).toContain('Unknown');
    expect(text).toContain('HTTP 503');
    expect(text).not.toContain('✅ Allowed');
  });

  it('seo_analyze fetches robots.txt too', async () => {
    const text = textOf(await handleAnalysisTool('seo_analyze', { url: `${site.base}/` }));
    expect(text).toContain('robots.txt fetched from');
  });

  it('treats a missing robots.txt (404) as allow-all, not unknown', async () => {
    const bare = await startSite({ '/': { status: 200, body: PAGE } });
    const r = await fetchRobotsTxt(`${bare.base}/some/page`);
    await new Promise<void>((resolve) => bare.server.close(() => resolve()));
    expect(r.unknown).toBeFalsy();
    expect(r.content).toBeUndefined();
    expect(r.note).toContain('allowed by default');
  });
});

describe('blockPrivateNetworks', () => {
  let site: { server: Server; base: string };

  beforeAll(async () => {
    site = await startSite({
      '/': { status: 200, body: PAGE },
      '/robots.txt': { status: 200, body: 'User-agent: *\nAllow: /\n' },
    });
  });

  afterAll(async () => {
    await new Promise<void>((r) => site.server.close(() => r()));
  });

  it('classifies private and public addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '172.32.0.1']) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
  });

  it('is off by default - a local server can audit localhost', async () => {
    const text = textOf(await handleAnalysisTool('seo_geo_check', { url: `${site.base}/` }));
    expect(text).toContain('GEO Analysis');
  });

  it('refuses private addresses when enabled', async () => {
    await expect(handleAnalysisTool('seo_geo_check', { url: `${site.base}/` }, { blockPrivateNetworks: true }))
      .rejects.toThrow(/private network/);
    await expect(guardedFetch('http://localhost:1/', { blockPrivateNetworks: true })).rejects.toThrow(/private network/);
  });

  it('refuses non-http(s) URLs either way', async () => {
    await expect(guardedFetch('file:///etc/passwd')).rejects.toThrow(/only http/);
  });
});

describe('tool annotations', () => {
  it('declares every tool read-only and non-destructive, open-world only when it can fetch a URL', async () => {
    const { ANALYSIS_TOOLS } = await import('./server.js');
    expect(ANALYSIS_TOOLS.length).toBe(14);
    for (const tool of ANALYSIS_TOOLS) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
      expect(tool.annotations?.destructiveHint, tool.name).toBe(false);
      expect(tool.annotations?.idempotentHint, tool.name).toBe(true);
    }
    const open = ANALYSIS_TOOLS.filter((t) => t.annotations?.openWorldHint).map((t) => t.name).sort();
    expect(open).toEqual([
      'seo_ai_crawlers', 'seo_analyze', 'seo_core_web_vitals', 'seo_geo_check', 'seo_images', 'seo_internal_links',
      'seo_mobile', 'seo_onpage', 'seo_security_headers', 'seo_sitemap', 'seo_structured_data',
    ]);
    const closed = ANALYSIS_TOOLS.filter((t) => !t.annotations?.openWorldHint).map((t) => t.name).sort();
    expect(closed).toEqual(['seo_generate_robots', 'seo_generate_schema', 'seo_generate_security_headers']);
  });

  it('describes every parameter and says what each tool returns', async () => {
    const { ANALYSIS_TOOLS } = await import('./server.js');
    for (const tool of ANALYSIS_TOOLS) {
      expect(tool.description, tool.name).toMatch(/Returns /);
      const props = (tool.inputSchema.properties ?? {}) as Record<string, { description?: string }>;
      for (const [name, prop] of Object.entries(props)) {
        expect(prop.description?.length ?? 0, `${tool.name}.${name}`).toBeGreaterThan(30);
      }
    }
  });

  it('no longer lists seo_robots_ai but still answers it', async () => {
    const { ANALYSIS_TOOLS } = await import('./server.js');
    expect(ANALYSIS_TOOLS.map((t) => t.name)).not.toContain('seo_robots_ai');
    const text = textOf(await handleAnalysisTool('seo_robots_ai', { robotsTxt: 'User-agent: GPTBot\nDisallow: /\n' }));
    expect(text.split('\n').find((l) => l.startsWith('| Training'))).toContain('GPTBot');
  });
});

describe('page tools fetch the URL when html is omitted', () => {
  let site: { server: Server; base: string };
  const page = '<!doctype html><html><head><title>Pricing</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><h1>Plans</h1><img src="/a.png"><a href="/docs">Read the docs</a></body></html>';

  beforeAll(async () => {
    site = await startSite({ '/': { status: 200, body: page, headers: { 'x-frame-options': 'DENY' } } });
  });
  afterAll(async () => {
    await new Promise<void>((r) => site.server.close(() => r()));
  });

  it.each([
    ['seo_core_web_vitals', 'Core Web Vitals Estimate'],
    ['seo_structured_data', 'Structured Data Analysis'],
    ['seo_images', 'Total Images:** 1'],
    ['seo_internal_links', 'Internal Linking Analysis'],
    ['seo_mobile', 'Has Viewport: ✅'],
  ])('%s', async (tool, expected) => {
    expect(textOf(await handleAnalysisTool(tool, { url: `${site.base}/` }))).toContain(expected);
  });

  it('seo_security_headers reads the response headers itself', async () => {
    const text = textOf(await handleAnalysisTool('seo_security_headers', { url: `${site.base}/` }));
    expect(text.split('\n').find((l) => l.startsWith('| X-Frame-Options'))).toContain('✅');
  });

  it('still uses caller-provided html and headers without fetching', async () => {
    const text = textOf(await handleAnalysisTool('seo_images', { url: 'http://127.0.0.1:1/', html: page }));
    expect(text).toContain('Total Images:** 1');
    const sec = textOf(await handleAnalysisTool('seo_security_headers', { url: 'https://127.0.0.1:1/', headers: { 'Strict-Transport-Security': 'max-age=31536000' } }));
    expect(sec.split('\n').find((l) => l.startsWith('| HSTS'))).toContain('✅');
  });
});

describe('seo_onpage', () => {
  let site: { server: Server; base: string };
  beforeAll(async () => {
    site = await startSite({
      '/old': { status: 301, body: '', headers: { location: '/older' } },
      '/older': { status: 302, body: '', headers: { location: '/page' } },
      '/page': {
        status: 200,
        body: '<!doctype html><html><head><title>A page about widgets and gadgets</title><link rel="canonical" href="https://example.com/elsewhere"></head><body><h1>Widgets</h1><h3>Skipped</h3></body></html>',
        headers: { 'x-robots-tag': 'noindex' },
      },
    });
  });
  afterAll(async () => {
    await new Promise<void>((r) => site.server.close(() => r()));
  });

  it('reports the redirect chain, tags, noindex header and canonical', async () => {
    const text = textOf(await handleAnalysisTool('seo_onpage', { url: `${site.base}/old` }));
    expect(text).toContain(`**Final URL:** ${site.base}/page`);
    expect(text).toContain('Redirect chain of 2 hops');
    expect(text).toContain('Temporary redirect');
    expect(text).toContain('| Title | A page about widgets and gadgets |');
    expect(text).toMatch(/Meta description \| \(missing\)/);
    expect(text).toContain('noindex');
    expect(text).toContain('Canonical points at a different URL');
  });

  it('works on provided html without fetching', async () => {
    const text = textOf(await handleAnalysisTool('seo_onpage', { url: 'https://example.com/', html: PAGE }));
    expect(text).toContain('HTML was provided');
    expect(text).toContain('| H1 | Hello |');
  });
});

describe('seo_sitemap', () => {
  const urlset = (base: string) => `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${base}/</loc><lastmod>2026-12-01</lastmod></url><url><loc>https://other.example/x</loc><lastmod>someday</lastmod></url></urlset>`;

  it('finds the sitemap robots.txt lists and checks it', async () => {
    // A real site: robots.txt points at /maps/main.xml.
    const real = await new Promise<{ server: Server; base: string }>((resolve) => {
      const server = createServer((req, res) => {
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        if (req.url === '/robots.txt') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(`User-agent: *\nAllow: /\nSitemap: ${base}/maps/main.xml\n`); return; }
        if (req.url === '/maps/main.xml') { res.writeHead(200, { 'content-type': 'application/xml' }); res.end(urlset(base)); return; }
        res.writeHead(404); res.end();
      });
      server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }));
    });
    const text = textOf(await handleAnalysisTool('seo_sitemap', { url: `${real.base}/pricing` }));
    await new Promise<void>((r) => real.server.close(() => r()));
    expect(text).toContain(`**Sitemap:** ${real.base}/maps/main.xml`);
    expect(text).toContain('urlset');
    expect(text).toContain('**URLs:** 2');
    expect(text).toContain('1 URLs on another host');
    expect(text).toContain('Sitemap has invalid lastmod dates (1 of 2)');
    expect(text).not.toContain('Sitemap not referenced in robots.txt');
  });

  it('treats an SPA fallback page at /sitemap.xml as missing', async () => {
    const spa = await startSite({ '/sitemap.xml': { status: 200, body: PAGE }, '/sitemap_index.xml': { status: 200, body: PAGE }, '/sitemap-index.xml': { status: 200, body: PAGE } });
    const text = textOf(await handleAnalysisTool('seo_sitemap', { url: spa.base }));
    await new Promise<void>((r) => spa.server.close(() => r()));
    expect(text).toContain('not found');
    expect(text).toContain('single-page-app fallback');
    expect(text).toContain('Missing XML sitemap');
  });
});

describe('seo_ai_crawlers', () => {
  it('returns the reference list with no arguments', async () => {
    const text = textOf(await handleAnalysisTool('seo_ai_crawlers', {}));
    expect(text).toContain('Known AI crawlers');
  });

  it('analyzes provided robots.txt without fetching', async () => {
    const text = textOf(await handleAnalysisTool('seo_ai_crawlers', { robotsTxt: 'User-agent: OAI-SearchBot\nDisallow: /\n' }));
    expect(text.split('\n').find((l) => l.startsWith('| AI search'))).toContain('OAI-SearchBot');
    expect(text).toContain('Pass `url`');
  });

  it('with a url, reads robots.txt and requests the page as each crawler', async () => {
    const { resetCrawlerAccessMemo } = await import('@rankcli/agent-runtime');
    resetCrawlerAccessMemo();
    const site = await new Promise<{ server: Server; base: string }>((resolve) => {
      const server = createServer((req, res) => {
        if (req.url === '/robots.txt') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('User-agent: *\nAllow: /\n'); return; }
        const blocked = /GPTBot/.test(String(req.headers['user-agent']));
        res.writeHead(blocked ? 403 : 200, { 'content-type': 'text/html' });
        res.end(blocked ? 'forbidden' : PAGE);
      });
      server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }));
    });
    const text = textOf(await handleAnalysisTool('seo_ai_crawlers', { url: `${site.base}/` }));
    await new Promise<void>((r) => site.server.close(() => r()));
    expect(text).toContain('robots.txt fetched from');
    expect(text.split('\n').find((l) => l.startsWith('| GPTBot'))).toContain('403');
    expect(text.split('\n').find((l) => l.startsWith('| GPTBot'))).toContain('refused');
    expect(text.split('\n').find((l) => l.startsWith('| OAI-SearchBot'))).toContain('served');
  });

  it('skips the live requests when live is false', async () => {
    const site = await startSite({ '/robots.txt': { status: 200, body: 'User-agent: *\nAllow: /\n' } });
    const text = textOf(await handleAnalysisTool('seo_ai_crawlers', { url: `${site.base}/`, live: false }));
    await new Promise<void>((r) => site.server.close(() => r()));
    expect(text).toContain('skipped');
    expect(text).not.toContain('Live requests as each crawler');
  });

  it('refuses a private address when blockPrivateNetworks is on', async () => {
    await expect(handleAnalysisTool('seo_ai_crawlers', { url: 'http://127.0.0.1:1/' }, { blockPrivateNetworks: true }))
      .rejects.toThrow(/private network/);
  });
});

describe('next step after an audit (adoption)', () => {
  const ok = { content: [{ type: 'text' as const, text: 'report' }] };
  const next = (_tool: string, url: string) => watchSiteNextStep(url, 'chatgpt');

  it('links a public site to a free account, with the site and channel in the URL', () => {
    const out = withNextStep(ok, 'seo_analyze', { url: 'https://example.com/pricing' }, { nextStep: next });
    expect(out.content).toHaveLength(2);
    const text = (out.content[1] as { text: string }).text;
    expect(text).toContain('https://rankcli.dev/signup?site=https%3A%2F%2Fexample.com&utm_source=chatgpt&utm_medium=mcp');
    expect(text).toContain('example.com');
  });

  it('adds nothing for a dev server, a private address, an error or a tool that audits no site', () => {
    for (const url of ['http://localhost:3000', 'http://127.0.0.1:8080', 'http://192.168.1.5', 'http://myapp.local', 'http://intranet']) {
      expect(withNextStep(ok, 'seo_analyze', { url }, { nextStep: next }).content).toHaveLength(1);
    }
    expect(withNextStep({ ...ok, isError: true }, 'seo_analyze', { url: 'https://example.com' }, { nextStep: next }).content).toHaveLength(1);
    expect(withNextStep(ok, 'seo_ai_crawlers', { robotsTxt: 'x' }, { nextStep: next }).content).toHaveLength(1);
    expect(withNextStep(ok, 'seo_analyze', { url: 'https://example.com' }, {}).content).toHaveLength(1);
  });
});
