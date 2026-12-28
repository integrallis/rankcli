import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { analyzeWordPress, detectSeoPlugin, plainPermalinkLinks } from './wordpress.js';
import { detectFramework, getFrameworkIssues } from '../../frameworks/index.js';

type Route = { status: number; body?: string; type?: string; headers?: Record<string, string> };

function serve(routes: (base: string) => Record<string, Route>): Promise<{ server: Server; base: string }> {
  return new Promise((resolve) => {
    let base = '';
    const server = createServer((req, res) => {
      const path = req.url || '/';
      const table = routes(base);
      const r = table[path] ?? table[path.split('?')[0]] ?? { status: 404, body: '<!doctype html><html><body>Not found</body></html>', type: 'text/html' };
      res.writeHead(r.status, { 'Content-Type': r.type ?? 'text/html; charset=UTF-8', ...r.headers });
      res.end(r.body ?? '');
    });
    server.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve({ server, base });
    });
  });
}

const WP_HEAD = `<meta name="generator" content="WordPress 6.7.1" /><link rel="stylesheet" href="/wp-includes/css/dist/block-library/style.min.css"><link rel='shortlink' href='/?p=12' />`;
const YOAST = '<!-- This site is optimized with the Yoast SEO plugin v24.1 - https://yoast.com/wordpress/plugins/seo/ --><script type="application/ld+json" class="yoast-schema-graph">{}</script>';
const RANK_MATH = '<!-- Search Engine Optimization by Rank Math PRO - https://rankmath.com/ --><script type="application/ld+json" class="rank-math-schema-pro">{}</script>';
const home = (extra: string, body = '<a href="/about/">About</a> <a href="/blog/hello-world/">Hello</a>') =>
  `<!doctype html><html lang="en"><head><title>Harbor Bakery</title>${WP_HEAD}${extra}</head><body><h1>Harbor Bakery</h1>${body}</body></html>`;
const sitemapIndex = (base: string) => `<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>${base}/post-sitemap.xml</loc></sitemap></sitemapindex>`;
const coreIndex = (base: string) => `<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>${base}/wp-sitemap-posts-post-1.xml</loc></sitemap></sitemapindex>`;
const codes = (issues: { code: string }[]) => issues.map((i) => i.code).sort();

// A WordPress site set up the way the fixes say: Yoast with its defaults, attachment pages
// redirected, the user list closed, XML-RPC denied. Nothing here may be reported.
describe('a well-configured WordPress site is not reported', () => {
  let server: Server;
  let base: string;
  beforeAll(async () => {
    ({ server, base } = await serve((b) => ({
      '/sitemap_index.xml': { status: 200, type: 'text/xml', body: sitemapIndex(b) },
      // Yoast redirects core's sitemap to its own.
      '/wp-sitemap.xml': { status: 301, headers: { Location: `${b}/sitemap_index.xml` } },
      '/wp-json/wp/v2/users': { status: 401, type: 'application/json', body: '{"code":"rest_cannot_access"}' },
      '/xmlrpc.php': { status: 403, body: 'Forbidden' },
      '/wp-json/wp/v2/media': { status: 200, type: 'application/json', body: JSON.stringify([{ link: `${b}/bread/sourdough-2/`, source_url: `${b}/wp-content/uploads/sourdough.jpg` }]) },
      '/bread/sourdough-2/': { status: 301, headers: { Location: `${b}/wp-content/uploads/sourdough.jpg` } },
    })));
  });
  afterAll(() => {
    server.close();
  });

  it('reports nothing', async () => {
    const { issues, data } = await analyzeWordPress(home(YOAST), `${base}/`);
    expect(codes(issues)).toEqual([]);
    expect(data).toMatchObject({ seoPlugin: 'yoast', usersExposed: false, xmlrpcEnabled: false, attachmentPageIndexable: false, pluginSitemapOk: true, coreSitemapAlsoServed: false });
  });

  it('keeps an attachment page that is noindex out of the findings too', async () => {
    const { server: s2, base: b2 } = await serve((b) => ({
      '/wp-json/wp/v2/media': { status: 200, type: 'application/json', body: JSON.stringify([{ link: `${b}/?attachment_id=7`, source_url: `${b}/wp-content/uploads/a.jpg` }]) },
      '/': { status: 200, body: `<!doctype html><html><head><meta name='robots' content='noindex, follow' /></head><body><img src="/wp-content/uploads/a.jpg"></body></html>` },
    }));
    try {
      const { data } = await analyzeWordPress(home(''), `${b2}/`);
      expect(data.attachmentPageIndexable).toBe(false);
    } finally {
      s2.close();
    }
  });
});

describe('a WordPress site left on its defaults is reported', () => {
  let server: Server;
  let base: string;
  beforeAll(async () => {
    ({ server, base } = await serve((b) => ({
      // Rank Math is active and its sitemap answers the theme's 404 page.
      '/sitemap_index.xml': { status: 404, body: '<!doctype html><html><body>Page not found</body></html>' },
      '/wp-json/wp/v2/users': { status: 200, type: 'application/json', body: JSON.stringify([{ id: 1, name: 'A', slug: 'zq-first-author' }, { id: 2, name: 'B', slug: 'zq-second-author' }]) },
      '/xmlrpc.php': { status: 405, type: 'text/plain', body: 'XML-RPC server accepts POST requests only.' },
      '/wp-json/wp/v2/media': { status: 200, type: 'application/json', body: JSON.stringify([{ link: `${b}/bread/sourdough-2/`, source_url: `${b}/wp-content/uploads/sourdough.jpg` }]) },
      '/bread/sourdough-2/': { status: 200, body: '<!doctype html><html><head><title>sourdough-2</title></head><body><img src="/wp-content/uploads/sourdough.jpg"></body></html>' },
    })));
  });
  afterAll(() => {
    server.close();
  });

  it('with each finding, its fix taken from the recipe', async () => {
    const { issues } = await analyzeWordPress(home(RANK_MATH, '<a href="/?p=12">Hello</a> <a href="/?page_id=2">About</a>'), `${base}/`);
    expect(codes(issues)).toEqual(['WP_ATTACHMENT_PAGES_INDEXABLE', 'WP_PLAIN_PERMALINKS', 'WP_SEO_PLUGIN_SITEMAP_BROKEN', 'WP_USERS_EXPOSED', 'WP_XMLRPC_ENABLED']);
    for (const issue of issues) expect(issue.howToFix.length).toBeGreaterThan(40);
    const users = issues.find((i) => i.code === 'WP_USERS_EXPOSED')!;
    expect(users.details).toEqual({ userCount: 2 });
    // The usernames themselves never go into a report.
    expect(JSON.stringify(users)).not.toContain('zq-');
  });

  it('asks nothing of the site when network checks are off (a built directory)', async () => {
    const { issues, data } = await analyzeWordPress(home(RANK_MATH, '<a href="/?p=12">a</a> <a href="/?page_id=2">b</a>'), `${base}/`, { network: false });
    expect(codes(issues)).toEqual(['WP_PLAIN_PERMALINKS']);
    expect(data.usersExposed).toBeNull();
  });
});

describe('two sitemaps', () => {
  it('are reported when core answers on its own address next to Yoast', async () => {
    const { server, base } = await serve((b) => ({
      '/sitemap_index.xml': { status: 200, type: 'text/xml', body: sitemapIndex(b) },
      '/wp-sitemap.xml': { status: 200, type: 'application/xml', body: coreIndex(b) },
    }));
    try {
      const { issues } = await analyzeWordPress(home(YOAST), `${base}/`);
      expect(codes(issues)).toEqual(['WP_DUPLICATE_SITEMAPS']);
    } finally {
      server.close();
    }
  });

  // techcrunch.com: Yoast's sitemap_index.xml answers, and /wp-sitemap.xml redirects to the
  // /sitemap.xml the site lists in robots.txt. One sitemap chosen on purpose.
  it('are not reported when wp-sitemap.xml redirects to another sitemap', async () => {
    const { server, base } = await serve((b) => ({
      '/sitemap_index.xml': { status: 200, type: 'text/xml', body: sitemapIndex(b) },
      '/wp-sitemap.xml': { status: 301, headers: { Location: `${b}/sitemap.xml` } },
      '/sitemap.xml': { status: 200, type: 'application/xml', body: sitemapIndex(b) },
    }));
    try {
      const { issues } = await analyzeWordPress(home(YOAST), `${base}/`);
      expect(codes(issues)).toEqual([]);
    } finally {
      server.close();
    }
  });

  // Most Yoast/Rank Math sites without sitemap_index.xml turned it off and serve another one.
  it('a missing plugin sitemap is not reported while robots.txt names a working sitemap', async () => {
    const { server, base } = await serve((b) => ({
      '/robots.txt': { status: 200, type: 'text/plain', body: `User-agent: *\nDisallow:\nSitemap: ${b}/sitemaps/main.xml\n` },
      '/sitemaps/main.xml': { status: 200, type: 'application/xml', body: sitemapIndex(b) },
    }));
    try {
      const { issues } = await analyzeWordPress(home(YOAST), `${base}/`);
      expect(codes(issues)).toEqual([]);
    } finally {
      server.close();
    }
  });

  it('a missing plugin sitemap is reported when robots.txt still points at it', async () => {
    const { server, base } = await serve((b) => ({
      '/robots.txt': { status: 200, type: 'text/plain', body: `User-agent: *\nDisallow:\nSitemap: ${b}/sitemap_index.xml\n` },
      '/sitemap.xml': { status: 200, type: 'application/xml', body: sitemapIndex(b) },
    }));
    try {
      const { issues } = await analyzeWordPress(home(YOAST), `${base}/`);
      expect(codes(issues)).toEqual(['WP_SEO_PLUGIN_SITEMAP_BROKEN']);
    } finally {
      server.close();
    }
  });

  it('a missing plugin sitemap is not reported while core serves one', async () => {
    const { server, base } = await serve((b) => ({
      '/wp-sitemap.xml': { status: 200, type: 'application/xml', body: sitemapIndex(b) },
    }));
    try {
      const { issues } = await analyzeWordPress(home(YOAST), `${base}/`);
      expect(codes(issues)).toEqual([]);
    } finally {
      server.close();
    }
  });
});

describe('plain permalinks', () => {
  it('ignores the shortlink every WordPress page prints, and other sites\' ?p= links', () => {
    const html = `<link rel='shortlink' href='https://example.com/?p=12' /><a href="https://other.example/?p=1">x</a><a href="https://example.com/?p=3&amp;utm=x">y</a>`;
    expect(plainPermalinkLinks(html, 'https://example.com/')).toEqual(['https://example.com/?p=3&utm=x']);
  });

  it('needs two links before reporting, so one hand-made menu link is not enough', async () => {
    const { issues } = await analyzeWordPress(home(YOAST, '<a href="/?page_id=2">About</a>'), 'https://example.com/', { network: false });
    expect(issues).toEqual([]);
  });
});

describe('SEO plugin detection', () => {
  it.each([
    [YOAST, 'yoast'],
    ['<script class="yoast-schema-graph" type="application/ld+json">{}</script>', 'yoast'],
    [RANK_MATH, 'rank-math'],
    ['<!-- All in One SEO 4.7.6 - aioseo.com -->', 'aioseo'],
    ['<meta name="generator" content="SEOPress 8.4" />', 'seopress'],
    ['<!-- The SEO Framework by Sybre Waaijer -->', 'the-seo-framework'],
  ])('finds %#', (html, plugin) => {
    expect(detectSeoPlugin(html)).toBe(plugin);
  });

  // rankcli: the recipe looked for 'seo-by-rank-math', an asset path Rank Math does not print
  // on most pages, so every Rank Math site was told to install an SEO plugin.
  it('does not tell a Rank Math site to install an SEO plugin', async () => {
    const html = home(RANK_MATH);
    const issues = await getFrameworkIssues(detectFramework({ html }), html, 'https://example.com/');
    expect(codes(issues)).not.toContain('WORDPRESS_NO_SEO_PLUGIN');
  });

  it('still tells a WordPress site with none', async () => {
    const html = home('');
    const issues = await getFrameworkIssues(detectFramework({ html }), html, 'https://example.com/');
    expect(codes(issues)).toContain('WORDPRESS_NO_SEO_PLUGIN');
  });

  it('a page that only writes about WordPress and Yoast is not detected as WordPress', () => {
    const html = '<!doctype html><html><head><title>Guides</title></head><body><p>We migrate WordPress sites running Yoast SEO or Rank Math to Astro.</p></body></html>';
    expect(detectFramework({ html }).framework).not.toBe('wordpress');
  });
});
