/**
 * A site built the way the audit recommends, audited end to end. Every finding below was
 * reported on a real site that had done nothing wrong (rankcli #34); each one now has a page
 * here that reproduces it, so a change that brings one back fails CI instead of reaching a
 * user's weekly report. When a user reports a new false positive, add the page that
 * reproduces it here first, then fix the check.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { auditSite, type SiteAuditResult } from './site-audit.js';
import { resetCrawlerAccessMemo } from './checks/crawler-access.js';
import { checkLlmsTxt } from './checks/ai-readiness.js';
import { analyzeLlmsTxt } from './checks/llms-txt.js';
import { dedupeIssues } from './dedupe.js';
import { analyzeCanonicalAdvanced } from './checks/canonical-advanced.js';
import { analyzeCrawlerAccess } from './checks/crawler-access.js';
import { analyzeLocalSEO } from './checks/local-seo.js';
import * as http from '../utils/http.js';

const head = (title: string, extra = '') => `<head><meta charset="utf-8">
<title>${title}</title>
<meta name="description" content="Licensed plumbers for drain cleaning, leak repair and water heaters, available every day of the week.">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{margin:0;font-family:system-ui}</style>
<link rel="stylesheet" href="/assets/index.css" media="print" onload="this.media='all'">
<noscript><link rel="stylesheet" href="/assets/index.css"></noscript>
${Array.from({ length: 64 }, (_, i) => `<meta name="x-meta-${i}" content="${i}">`).join('')}
${extra}</head>`;

const BODY_TEXT = '<p>We fix leaks, clear drains and install water heaters for homes and small businesses. Every job comes with a written quote before work starts.</p>'.repeat(6);

const site = (base: string, thirdParty: string): Record<string, { status: number; body: string; type?: string; headers?: Record<string, string> }> => ({
  '/': {
    status: 200,
    body: `<!doctype html><html lang="en">${head('Example Plumbing: drain cleaning and leak repair',
      `<meta property="og:image" content="${base}/og-image.png"><script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'Plumber', '@id': `${base}/#organization`, name: 'Example Plumbing', url: `${base}/` })}</script>`)}
<body><header><a href="/"><img src="/logo.svg" alt="Example Plumbing" width="32" height="32"></a></header>
<h1>Example Plumbing</h1>${BODY_TEXT}
<footer><img src="/badge.png" alt="Score badge" loading="lazy" width="120" height="20"></footer>
<a href="/services">Services</a> <a href="/contact">Contact</a> <a href="/login">Sign in</a>
<a href="/feed/">RSS</a> <a href="/wp-json/">API</a></body></html>`,
  },
  '/services': {
    status: 200,
    body: `<!doctype html><html lang="en">${head('Plumbing services: drains, leaks and water heaters',
      `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'Service', name: 'Drain cleaning', provider: { '@id': `${base}/#organization` } })}</script>`)}
<body><h1>Services</h1>${BODY_TEXT}<a href="/">Home</a> <a href="/contact">Contact</a></body></html>`,
  },
  '/contact': {
    status: 200,
    body: `<!doctype html><html lang="en">${head('Contact Example Plumbing for a free written quote')}
<body><h1>Contact</h1>${BODY_TEXT}
<a href="/cdn-cgi/l/email-protection#33404643435c414773">Email us</a> <a href="/">Home</a> <a href="/services">Services</a></body></html>`,
  },
  '/login': {
    status: 200,
    body: `<!doctype html><html lang="en"><head><title>Sign in</title><meta name="robots" content="noindex">
<meta name="viewport" content="width=device-width, initial-scale=1"></head><body><form><label>Email <input name="email"></label></form></body></html>`,
  },
  '/feed/': { status: 200, type: 'application/rss+xml; charset=UTF-8', body: '<?xml version="1.0"?><rss version="2.0"><channel><title>x</title></channel></rss>' },
  '/wp-json/': { status: 200, type: 'application/json', headers: { 'X-Robots-Tag': 'noindex' }, body: '{"name":"Example Plumbing"}' },
  '/robots.txt': { status: 200, type: 'text/plain', body: `User-agent: *\nAllow: /\nSitemap: ${base}/sitemap.xml\n` },
  '/sitemap.xml': {
    status: 200,
    type: 'application/xml',
    body: `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${['/', '/services', '/contact', '/feed/', '/wp-json/'].map((p) => `<url><loc>${base}${p}</loc></url>`).join('')}</urlset>`,
  },
  '/llms.txt': {
    status: 200,
    type: 'text/plain',
    body: `# Example Plumbing\n\n> Drain cleaning and leak repair.\n\n## Pages\n\n- [Services](${base}/services): what we do\n- [Package](${thirdParty}/package): refuses non-browser clients\n- [Article API](${base}/api/article): page text as JSON, called as /api/article?pathname=/services\n`,
  },
  // Like docs.github.com/api/article: an endpoint that answers 400 without its query parameter.
  '/api/article': { status: 400, type: 'application/json', body: '{"error":"Missing pathname"}' },
  '/assets/index.css': { status: 200, type: 'text/css', body: 'body{color:#111}' },
  '/logo.svg': { status: 200, type: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>' },
  '/badge.png': { status: 200, type: 'image/png', body: 'png' },
  '/og-image.png': { status: 200, type: 'image/png', body: 'png' },
});

let server: Server;
let base: string;
let result: SiteAuditResult;

beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  resetCrawlerAccessMemo();
  server = createServer((req, res) => {
    const host = req.headers.host || '';
    const path = (req.url || '/').split('?')[0];
    // The same server answers as a "third party" under localhost: like npm, it refuses non-browsers.
    if (host.startsWith('localhost')) {
      const browser = /Mozilla/.test(req.headers['user-agent'] || '');
      res.writeHead(browser ? 200 : 403, { 'content-type': 'text/html' });
      res.end(req.method === 'HEAD' ? undefined : 'x');
      return;
    }
    const routes = site(base, base.replace('127.0.0.1', 'localhost'));
    const route = routes[path] ?? { status: 404, body: 'not found' };
    res.writeHead(route.status, { 'content-type': route.type ?? 'text/html; charset=utf-8', 'cache-control': 'max-age=300', ...route.headers });
    res.end(req.method === 'HEAD' ? undefined : route.body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const audited = await auditSite({ url: `${base}/`, maxPages: 8, checksLimit: 280, checkLinks: true });
  if (!audited) throw new Error('the fixture site could not be audited');
  result = audited;
}, 120_000);

afterAll(async () => {
  vi.restoreAllMocks();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const findings = (code: string) => result.issues.filter((i) => i.code === code);
const onPath = (code: string, path: string) =>
  findings(code).some((i) => (i.affectedUrls || []).some((u) => new URL(u).pathname === path));

describe('a correctly built site is not reported for (rankcli #34)', () => {
  it('any error, and every page is audited at the address it was linked at', () => {
    // NOT_HTTPS is true of this fixture: it is served over plain http on 127.0.0.1.
    const errors = result.issues.filter((i) => (i.severity === 'error' || i.severity === 'critical') && i.code !== 'NOT_HTTPS');
    expect(errors.map((i) => i.code)).toEqual([]);
    // Links found on a page used to lose the port, so a dev server on :3000 was crawled on :80.
    for (const page of result.pages) expect(new URL(page.url).origin).toBe(base);
  });

  it('feeds and JSON APIs audited as pages (item 1)', () => {
    const paths = result.pages.map((p) => new URL(p.url).pathname);
    expect(paths).not.toContain('/feed/');
    expect(paths).not.toContain('/wp-json/');
    for (const code of ['H1_MISSING', 'TITLE_MISSING', 'VIEWPORT_MISSING', 'NOINDEX_HEADER']) {
      expect(onPath(code, '/feed/') || onPath(code, '/wp-json/')).toBe(false);
    }
  });

  it('an llms.txt link to a host that refuses bots (item 2), or to an endpoint that answers 400 without its parameters (rankcli #74)', () => {
    expect(findings('AI_LLMS_TXT_BROKEN_LINKS')).toEqual([]);
  });

  it('search-only findings on a noindex sign-in page (item 3)', () => {
    expect(result.pages.map((p) => new URL(p.url).pathname)).toContain('/login');
    expect(findings('NOINDEX_TAG').length).toBeGreaterThan(0);
    expect(findings('NOINDEX_TAG').every((i) => i.severity === 'notice')).toBe(true);
    for (const code of ['META_DESC_MISSING', 'CANONICAL_MISSING', 'OG_TITLE_MISSING', 'OG_IMAGE_MISSING', 'THIN_CONTENT', 'H1_MISSING']) {
      expect(onPath(code, '/login')).toBe(false);
    }
  });

  it('a Cloudflare email-protection link (item 4)', () => {
    expect(findings('BROKEN_INTERNAL_LINK')).toEqual([]);
  });

  it('missing entity schema on a Plumber site (item 5)', () => {
    expect(findings('NO_ENTITY_SCHEMA')).toEqual([]);
  });

  it('a slow server, when the server answers in milliseconds (item 6)', () => {
    expect(findings('SLOW_TTFB')).toEqual([]);
    expect(findings('SLOW_PAGE')).toEqual([]);
  });

  it('render-blocking CSS, when critical CSS is inlined and the rest loads async (item 7)', () => {
    expect(findings('RENDER_BLOCKING_RESOURCES')).toEqual([]);
  });

  it('too many children, when the many children are <head> tags (item 8)', () => {
    expect(findings('DOM_CHILDREN_EXCESSIVE')).toEqual([]);
  });

  it('an unpreloaded hero image, when the only images are an SVG logo and a lazy badge (rankcli #42)', () => {
    expect(findings('HERO_IMAGE_NOT_PRELOADED')).toEqual([]);
  });

  it('made-up URLs answering 200, when unknown paths answer 404 (rankcli #45)', () => {
    expect(findings('SOFT_404_CATCH_ALL')).toEqual([]);
  });
});

// /llms.txt answering 200 is not an llms.txt (rankcli #44). In a 500-site study a JSON reply
// and a 1x1 GIF both passed as published llms.txt files; an empty 200, an HTML page served as
// text/plain and a redirect to the home page fooled the check the same way.
describe('an /llms.txt that is not the file is not reported as published (rankcli #44)', () => {
  const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
  const HOME = '<!doctype html><html lang="en"><head><title>Home</title></head><body><h1>Home</h1></body></html>';
  const cases: Array<{ name: string; route: { status: number; type?: string; body: string | Buffer; location?: string }; code: string }> = [
    { name: 'a JSON body', route: { status: 200, type: 'application/json', body: '{"error":"not found","status":404}' }, code: 'LLMS_TXT_NOT_TEXT' },
    { name: 'JSON served as text/plain', route: { status: 200, type: 'text/plain', body: '{"title":"Example","links":[]}' }, code: 'LLMS_TXT_NOT_TEXT' },
    { name: 'an image', route: { status: 200, type: 'image/gif', body: GIF }, code: 'LLMS_TXT_NOT_TEXT' },
    { name: 'an image with no content type', route: { status: 200, body: GIF }, code: 'LLMS_TXT_NOT_TEXT' },
    { name: 'an empty 200', route: { status: 200, type: 'text/plain', body: '' }, code: 'LLMS_TXT_MISSING' },
    { name: 'an HTML page served as text/plain', route: { status: 200, type: 'text/plain; charset=utf-8', body: HOME }, code: 'LLMS_TXT_SERVES_HTML' },
    { name: 'a redirect to /', route: { status: 302, location: '/', body: '' }, code: 'LLMS_TXT_REDIRECTS' },
  ];

  for (const { name, route, code } of cases) {
    it(name, async () => {
      const srv = createServer((req, res) => {
        const path = (req.url || '/').split('?')[0];
        if (path === '/llms.txt') {
          const headers: Record<string, string> = {};
          if (route.type) headers['content-type'] = route.type;
          if (route.location) headers.location = route.location;
          res.writeHead(route.status, headers);
          res.end(route.body);
          return;
        }
        if (path === '/') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(HOME);
          return;
        }
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('not found');
      });
      await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
      const origin = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
      try {
        const readiness = await checkLlmsTxt(origin);
        const analysis = await analyzeLlmsTxt(origin);
        expect(readiness.data.exists).toBe(false);
        expect(analysis.data.exists).toBe(false);
        const codes = dedupeIssues([...readiness.issues, ...analysis.issues]).map((i) => i.code);
        expect(codes).toEqual([code]);
      } finally {
        await new Promise<void>((resolve) => srv.close(() => resolve()));
      }
    });
  }

  it('while the fixture site\'s real llms.txt is published and valid', async () => {
    const readiness = await checkLlmsTxt(base);
    const analysis = await analyzeLlmsTxt(base);
    expect(readiness.data).toMatchObject({ exists: true, valid: true });
    expect(analysis.data.exists).toBe(true);
    const codes = [...readiness.issues, ...analysis.issues].map((i) => i.code);
    for (const c of ['LLMS_TXT_MISSING', 'LLMS_TXT_INVALID', 'LLMS_TXT_SERVES_HTML', 'LLMS_TXT_REDIRECTS', 'LLMS_TXT_NOT_TEXT', 'AI_NO_LLMS_TXT', 'AI_LLMS_TXT_NO_TITLE']) {
      expect(codes).not.toContain(c);
    }
  });
});

// Found on the home pages of big public sites with CLI 0.0.66 (rankcli #73-#76).
describe('a big site\'s home page is not reported for', () => {
  it('a cross-domain canonical, when the canonical is the www (or https) form of the same host (rankcli #73)', async () => {
    const page = (canonical: string) => `<html><head><link rel="canonical" href="${canonical}"></head><body></body></html>`;
    for (const [url, canonical] of [
      ['https://example.com/', 'https://www.example.com/'],
      ['https://www.example.com/', 'https://example.com/'],
      ['http://example.com/', 'https://www.example.com/'],
    ]) {
      const { issues } = await analyzeCanonicalAdvanced(page(canonical), url);
      expect(issues.map((i) => i.code)).not.toContain('CANONICAL_CROSS_DOMAIN');
    }
    // A canonical on another site is still reported.
    const other = await analyzeCanonicalAdvanced(page('https://example.org/'), 'https://example.com/');
    expect(other.issues.map((i) => i.code)).toContain('CANONICAL_CROSS_DOMAIN');
    const sub = await analyzeCanonicalAdvanced(page('https://blog.example.com/'), 'https://example.com/');
    expect(sub.issues.map((i) => i.code)).toContain('CANONICAL_CROSS_DOMAIN');
  });

  it('broken llms.txt links, when the only failure is a 400; a 404 still counts (rankcli #74)', async () => {
    const srv = createServer((req, res) => {
      const path = (req.url || '/').split('?')[0];
      if (path === '/llms.txt') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('# Example\n\n> An example site.\n\n## Docs\n\n- [API](/api/article): needs ?pathname=\n- [Gone](/gone): removed\n- [Home](/): the home page\n');
        return;
      }
      const status = path === '/api/article' ? 400 : path === '/' ? 200 : 404;
      res.writeHead(status, { 'content-type': 'text/html' });
      res.end(req.method === 'HEAD' ? undefined : 'x');
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const origin = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      const { data } = await analyzeLlmsTxt(origin);
      expect(data.brokenLinks).toEqual([`${origin}/gone`]);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('an error, when a spoofed Googlebot gets 403 and a browser gets 200 (rankcli #75)', async () => {
    resetCrawlerAccessMemo();
    const spy = vi.spyOn(http, 'httpGet').mockImplementation(async (_url, config) => {
      const ua = (config?.headers?.['User-Agent'] as string) ?? '';
      return { data: '', status: /Googlebot/.test(ua) ? 403 : 200, statusText: '', headers: {} } as never;
    });
    try {
      const { issues } = await analyzeCrawlerAccess('https://example.com/');
      const edge = issues.find((i) => i.code === 'SEARCH_CRAWLER_BLOCKED_AT_EDGE');
      expect(edge).toBeDefined();
      expect(edge?.severity).toBe('warning');
      expect(String(edge?.details?.note)).toMatch(/verified by IP/);
    } finally {
      spy.mockRestore();
      resetCrawlerAccessMemo();
    }
  });

  it('missing LocalBusiness schema on a global SaaS or media home page (rankcli #76)', () => {
    // What tripped it on github.com, stripe.com, shopify.com, cnn.com and nextjs.org: digit runs
    // in inline scripts, test card numbers, a toll-free sales line, SVG coordinates and a head
    // office address in Organization schema.
    const html = `<html><head><script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org', '@type': 'Organization', name: 'Example Inc.',
      address: { '@type': 'PostalAddress', streetAddress: '440 N Example Ave #4133', addressLocality: 'Covina', addressRegion: 'CA', postalCode: '91723', addressCountry: 'US' },
    })}</script></head><body><h1>Payments for the internet</h1>
<script>window.__ids={a:8427164043,b:7276899016,c:"026-0605632",max:1.7976931348623157e308}</script>
<p>Try card 4242 4242 4242 4242. Talk to sales: +1 888 926 2289.</p>
<svg viewBox="0 0 600 200"><text x="482.703 135.795">.</text></svg>
<a href="https://github.com/example">GitHub</a></body></html>`;
    const codes = analyzeLocalSEO(html, 'https://example.com/').issues.map((i) => i.code);
    expect(codes).not.toContain('LOCAL_BUSINESS_SCHEMA_MISSING');
  });
});
