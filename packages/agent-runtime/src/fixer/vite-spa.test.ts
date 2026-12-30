// `rankcli fix` on a client-rendered React + Vite app: index.html is one shell for every
// route, public/ is served at the root, react-router declares the routes in src/App.tsx and
// the host rewrites /* to /index.html. A run on a real app shaped like the fixture wrote
// placeholder Twitter copy, an og:image that did not exist, duplicate preconnects above
// <meta charset>, a homepage canonical into the shell, a component importing a package that
// was not installed, and a sitemap with the homepage alone.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { applyFixes, fixCodeAliases, fixCodeFor, generateFixes, type GeneratedFix } from '../fixer.js';
import type { SEOIssue } from '../types.js';
import { discoverStaticRoutes, missingImports } from './spa-project.js';
import { insertAfterHeadEssentials, insertBeforeHeadClose } from './head-edit.js';

const FIXTURE = join(__dirname, '../../test-fixtures/vite-spa');
const URL = 'https://animerm.ai';

/** What the audit reported for the real app. */
const AUDIT_CODES = [
  'SITEMAP_MISSING',
  'CANONICAL_MISSING',
  'SCHEMA_MISSING',
  'OG_IMAGE_MISSING',
  'OG_URL_MISSING',
  'TWITTER_IMAGE_MISSING',
  'MISSING_PRECONNECT',
  'CLIENT_SIDE_RENDERING',
  'LLMS_TXT_SERVES_HTML',
];

function issues(codes: string[]): SEOIssue[] {
  return codes.map((code) => ({ severity: 'warning', category: 'meta', code, message: code, impact: '' }));
}

const PLACEHOLDER = /your (product )?tagline|compelling description|\[add your|^- feature \d|lorem ipsum|example\.com/im;

function headTagKeys(html: string): string[] {
  const head = html.slice(html.indexOf('<head'), html.indexOf('</head>'));
  const keys: string[] = [];
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const name = m[0].match(/\b(?:name|property|charset)\s*=\s*["']?([^"'\s>]+)/i)?.[1];
    if (name) keys.push(`meta:${name.toLowerCase()}`);
  }
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const rel = m[0].match(/\brel=["']([^"']+)["']/i)?.[1];
    const href = m[0].match(/\bhref=["']([^"']+)["']/i)?.[1];
    if (rel && /preconnect|dns-prefetch|canonical|icon|manifest/.test(rel)) keys.push(`link:${rel}:${href}`);
  }
  if (/<title\b/i.test(head)) keys.push('title');
  return keys;
}

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rankcli-vite-spa-'));
  cpSync(FIXTURE, dir, { recursive: true });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function run(fetchImpl: Parameters<typeof generateFixes>[1]['fetch'] = null): Promise<GeneratedFix[]> {
  const fixes = await generateFixes(issues(AUDIT_CODES), { cwd: dir, url: URL, fetch: fetchImpl });
  await applyFixes(fixes, { cwd: dir });
  return fixes;
}

const read = (file: string) => readFileSync(join(dir, file), 'utf-8');
const byCode = (fixes: GeneratedFix[], code: string) => fixes.find((f) => f.issue.code === code);

describe('rankcli fix on a client-rendered Vite SPA', () => {
  it('writes no placeholder text anywhere', async () => {
    const fixes = await run();
    for (const fix of fixes.filter((f) => !f.skipped)) {
      expect(fix.after, fix.issue.code).not.toMatch(PLACEHOLDER);
    }
    for (const file of ['index.html', 'public/sitemap.xml', 'public/robots.txt', 'public/llms.txt']) {
      expect(read(file), file).not.toMatch(PLACEHOLDER);
    }
  });

  it('adds no head tag that is already there', async () => {
    await run();
    const keys = headTagKeys(read('index.html'));
    const counts = new Map<string, number>();
    for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
    const repeated = [...counts].filter(([, n]) => n > 1).map(([key]) => key);
    expect(repeated).toEqual([]);
    expect(keys.filter((k) => k === 'meta:twitter:card')).toHaveLength(1);
  });

  it('keeps <meta charset> first and preconnects only the origin that lacked a hint', async () => {
    const fixes = await run();
    const html = read('index.html');
    const head = html.slice(html.indexOf('<head>') + '<head>'.length).trimStart();
    expect(head.startsWith('<meta charset="UTF-8" />')).toBe(true);
    expect(html).toContain('<link rel="preconnect" href="https://cdnjs.cloudflare.com" />');
    expect(html.match(/rel="preconnect" href="https:\/\/fonts\.googleapis\.com"/g)).toHaveLength(1);
    expect(html.match(/href="https:\/\/fonts\.gstatic\.com"/g)).toHaveLength(1);
    expect(html.indexOf('cdnjs.cloudflare.com" />')).toBeGreaterThan(html.indexOf('name="viewport"'));
    expect(byCode(fixes, 'MISSING_PRECONNECT')?.explanation).toBe('Added preconnect hints for https://cdnjs.cloudflare.com');
  });

  it('puts no canonical in the shared shell and says why', async () => {
    const fixes = await run();
    expect(read('index.html')).not.toMatch(/rel=["']canonical["']/);
    const canonical = byCode(fixes, 'MISSING_CANONICAL');
    expect(canonical?.skipped).toBe(true);
    expect(canonical?.skipReason).toMatch(/every route/);
    expect(canonical?.skipReason).toMatch(/prerender/);
  });

  it('writes no component that imports a package the project does not have', async () => {
    const fixes = await run();
    expect(existsSync(join(dir, 'src/components/SEOHead.tsx'))).toBe(false);
    const spa = byCode(fixes, 'SPA_NO_META_MANAGEMENT');
    expect(spa?.skipped).toBe(true);
    expect(spa?.skipReason).toContain('react-helmet-async');
    expect(spa?.skipReason).toContain('npm install react-helmet-async');
  });

  it('lists the public static routes from the router in the sitemap and links it from robots.txt', async () => {
    await run();
    const sitemap = read('public/sitemap.xml');
    const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(locs).toEqual([
      'https://animerm.ai/',
      'https://animerm.ai/pricing',
      'https://animerm.ai/privacy',
      'https://animerm.ai/terms',
      'https://animerm.ai/blog',
      'https://animerm.ai/mcp',
    ]);
    expect(read('public/robots.txt')).toBe('User-agent: *\nAllow: /\n\nSitemap: https://animerm.ai/sitemap.xml\n');
  });

  it('takes Twitter Card text from the page, keeps the existing card and sets no image that does not exist', async () => {
    const fixes = await run();
    const html = read('index.html');
    expect(html).toContain('<meta name="twitter:card" content="summary" />');
    expect(html).toContain('<meta name="twitter:title" content="animerm.ai" />');
    expect(html).toContain('<meta name="twitter:description" content="Create animated Mermaid diagrams" />');
    expect(html).not.toMatch(/twitter:image|og:image/);
    expect(byCode(fixes, 'MISSING_TWITTER_CARD')?.explanation).toContain('public/og-image.png');
  });

  it('skips og:image with a clear reason when no image exists, and leaves og:url out of the shell', async () => {
    const fixes = await run();
    const og = byCode(fixes, 'MISSING_OG_TAGS');
    expect(og?.skipped).toBe(true);
    expect(og?.skipReason).toContain('Add a 1200x630 image at public/og-image.png and re-run');
    expect(og?.skipReason).toContain('og:url left out');
  });

  it('does not count an SPA catch-all answering 200 with HTML as an image', async () => {
    const asked: string[] = [];
    await run(async (url) => {
      asked.push(url);
      return { ok: true, headers: { get: () => 'text/html; charset=utf-8' } };
    });
    expect(asked[0]).toBe('https://animerm.ai/og-image.png');
    expect(read('index.html')).not.toMatch(/og:image|twitter:image/);
  });

  it('uses an image the live site really serves, as an absolute URL', async () => {
    await run(async () => ({ ok: true, headers: { get: () => 'image/png' } }));
    const html = read('index.html');
    expect(html).toContain('<meta property="og:image" content="https://animerm.ai/og-image.png" />');
    expect(html).toContain('<meta name="twitter:image" content="https://animerm.ai/og-image.png" />');
  });

  it('uses an image in public/', async () => {
    writeFileSync(join(dir, 'public/og-image.png'), 'png');
    await run();
    expect(read('index.html')).toContain('<meta property="og:image" content="https://animerm.ai/og-image.png" />');
  });

  it('indents inserted tags like the rest of the head', async () => {
    await run();
    const html = read('index.html');
    const head = html.slice(html.indexOf('<head>') + 6, html.indexOf('</head>'));
    for (const line of head.split('\n').filter((l) => /^\s*<(meta|link|script|title)\b/.test(l))) {
      expect(line, line).toMatch(/^ {4}</);
    }
    expect(html).toContain('\n  </head>');
  });

  it('writes llms.txt from the page description and the routes, nothing invented', async () => {
    await run();
    const llms = read('public/llms.txt');
    expect(llms).toContain('> Create animated Mermaid diagrams with Keynote-style animation controls');
    expect(llms).toContain('- [/pricing](https://animerm.ai/pricing)');
    expect(llms).not.toMatch(/\/dashboard|\/editor|:slug|\/login|\/signup|\/auth/);
  });

  it('says what is wrong instead of writing when a head manager is installed', async () => {
    const pkg = JSON.parse(read('package.json'));
    pkg.dependencies['react-helmet-async'] = '^2.0.5';
    writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
    const fixes = await run();
    expect(byCode(fixes, 'SPA_NO_META_MANAGEMENT')?.skipReason).toContain('already uses react-helmet-async');
    expect(existsSync(join(dir, 'src/components/SEOHead.tsx'))).toBe(false);
  });

  it('still keeps the canonical out of index.html when a prerender renders every route from it', async () => {
    const pkg = JSON.parse(read('package.json'));
    pkg.devDependencies['vite-react-ssg'] = '^0.8.0';
    writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
    const fixes = await run();
    expect(byCode(fixes, 'MISSING_CANONICAL')?.skipReason).toContain('the template vite-react-ssg renders every route from');
    expect(read('index.html')).not.toMatch(/rel=["']canonical["']/);
  });

  it('adds a canonical to a page that is not an app shell', async () => {
    writeFileSync(join(dir, 'index.html'), read('index.html').replace('<div id="root"></div>', '<main><h1>Home</h1></main>'));
    const fixes = await run();
    expect(byCode(fixes, 'MISSING_CANONICAL')?.skipped).toBeUndefined();
    expect(read('index.html')).toMatch(/\n    <link rel="canonical" href="https:\/\/animerm\.ai" \/>\n/);
  });
});

describe('fix codes and audit codes', () => {
  it('maps both names to one fix', () => {
    expect(fixCodeFor('SITEMAP_MISSING')).toBe('MISSING_SITEMAP');
    expect(fixCodeFor('missing_sitemap')).toBe('MISSING_SITEMAP');
    expect(fixCodeFor('OG_IMAGE_MISSING')).toBe('MISSING_OG_TAGS');
    expect(fixCodeAliases('MISSING_TWITTER_CARD')).toContain('TWITTER_IMAGE_MISSING');
    expect(fixCodeAliases('MISSING_CANONICAL')).toContain('CANONICAL_MISSING');
    expect(fixCodeAliases('NOT_A_CODE')).toEqual(['NOT_A_CODE']);
  });
});

describe('applyFixes', () => {
  it('never replaces a file that exists when a fix would create it', async () => {
    const fixes = await generateFixes(issues(['ROBOTS_TXT_WARNINGS']), { cwd: dir, url: URL });
    expect(fixes[0].skipped).toBe(true);
    const forced = await applyFixes([{ ...fixes[0], skipped: false, before: null, after: 'User-agent: *\nDisallow: /\n' }], { cwd: dir });
    expect(forced.applied).toHaveLength(0);
    expect(read('public/robots.txt')).toBe('User-agent: *\nAllow: /\n');
  });
});

describe('discoverStaticRoutes', () => {
  it('joins nested relative routes, keeps index routes and reads object configs', () => {
    writeFileSync(
      join(dir, 'src/App.tsx'),
      `import { Routes, Route } from 'react-router-dom';
export const App = () => (
  <Routes>
    <Route path="/" element={<Layout />}>
      <Route index element={<Home />} />
      <Route path="about" element={<About />} />
      <Route path="docs" element={<Docs />}>
        <Route path="getting-started" element={<Start />} />
        <Route path=":page" element={<Page />} />
      </Route>
      <Route path="settings/profile" element={<Settings />} />
      <Route path="login" element={<Login />} />
      <Route path="sign-up" element={<SignUp />} />
      <Route element={<RequireAuth><Outlet /></RequireAuth>}>
        <Route path="billing-history" element={<History />} />
      </Route>
    </Route>
  </Routes>
);`,
    );
    writeFileSync(
      join(dir, 'src/router.ts'),
      `import { createBrowserRouter } from 'react-router-dom';
export const router = createBrowserRouter([{ path: '/changelog' }, { path: '/posts/:id' }, { path: '/admin' }, { path: '/sign-in' }, { path: '/register' }, { path: '/auth/verify' }]);`,
    );
    expect(discoverStaticRoutes(dir).sort()).toEqual(['/', '/about', '/changelog', '/docs', '/docs/getting-started']);
  });
});

describe('missingImports', () => {
  it('names bare packages package.json does not list', () => {
    const code = `import { Helmet } from 'react-helmet-async';\nimport x from '@scope/pkg/sub';\nimport y from './y';\nimport z from '@/lib/z';\nimport fs from 'node:fs';\nimport React from 'react';`;
    expect(missingImports(code, { react: '^18' })).toEqual(['react-helmet-async', '@scope/pkg']);
  });
});

describe('head edits', () => {
  it('follow a two-space head', () => {
    const html = '<html>\n<head>\n  <meta charset="utf-8">\n  <title>T</title>\n</head>\n</html>';
    const close = insertBeforeHeadClose(html, ['<meta name="a" content="b" />'])!;
    expect(html.replace(close.before, close.after)).toBe(
      '<html>\n<head>\n  <meta charset="utf-8">\n  <title>T</title>\n  <meta name="a" content="b" />\n</head>\n</html>',
    );
    const top = insertAfterHeadEssentials(html, ['<link rel="preconnect" href="https://x.test" />'])!;
    expect(html.replace(top.before, top.after)).toContain('<meta charset="utf-8">\n  <link rel="preconnect" href="https://x.test" />\n  <title>');
  });

  it('keep a minified head on one line', () => {
    const html = '<html><head><title>T</title></head><body></body></html>';
    const close = insertBeforeHeadClose(html, ['<meta name="a" content="b" />'])!;
    expect(html.replace(close.before, close.after)).toBe('<html><head><title>T</title><meta name="a" content="b" /></head><body></body></html>');
  });
});
