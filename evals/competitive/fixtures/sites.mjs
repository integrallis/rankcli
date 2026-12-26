import { deflateSync, crc32 } from 'node:zlib';

// The seeded fixture sites. Each one reproduces what a framework's server actually sends
// (the mount points, build paths and runtime markers each framework emits), with a short list
// of planted problems. Everything that is not planted is built correctly, so a finding that
// matches no planted problem is either true by construction (plain http on 127.0.0.1) or a
// false positive.
//
// The HTML is hand-written to match each framework's real output rather than built with the
// framework itself: that keeps the harness to one dependency-free file and makes every byte a
// tool sees reviewable here. `{{origin}}` is replaced with the fixture's own origin per request.

const LOREM = (topic) =>
  `<p>${topic} is what this page is about. It explains what the product does, who it is for and what it costs, in plain sentences that a reader and a search engine can both follow without running any script.</p>` +
  `<p>Teams use it to ship faster: they connect a repository, pick the checks they care about and get a short report on every change. Nothing is hidden behind a sign-in, and every claim on the page links to the documentation that backs it.</p>` +
  `<p>Pricing starts free for one project. Paid plans add more projects, more history and email alerts, and every plan can be cancelled at any time from the account page.</p>`;

const NAV = (paths) => `<nav>${paths.map(([href, text]) => `<a href="${href}">${text}</a>`).join(' ')}</nav>`;

/** A server-rendered page, correct unless the options plant something. */
function page({ title, description, path, h1, body, head = '', canonical, ogImage = '/og.png', ogAbsolute = true, lang = 'en', nav, bodyAttrs = '', tail = '', jsonld }) {
  const canon = canonical === undefined ? `{{origin}}${path}` : canonical;
  const ld = jsonld === undefined
    ? `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'WebPage', name: title, url: `{{origin}}${path}` })}</script>`
    : jsonld;
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${title === null ? '' : `<title>${title}</title>`}
${description === null ? '' : `<meta name="description" content="${description}">`}
${canon === null ? '' : `<link rel="canonical" href="${canon}">`}
<meta property="og:title" content="${title ?? ''}">
<meta property="og:description" content="${description ?? ''}">
<meta property="og:type" content="website">
<meta property="og:url" content="${canon ?? ''}">
${ogImage === null ? '' : `<meta property="og:image" content="${ogAbsolute && ogImage.startsWith('/') ? `{{origin}}${ogImage}` : ogImage}">`}
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/favicon.ico">
${ld}
${head}
</head>
<body${bodyAttrs}>
<header>${nav}</header>
<main>
<h1>${h1}</h1>
${body}
</main>
<footer><p>Copyright 2026 Example Co.</p></footer>
${tail}
</body>
</html>`;
}

const html = (body, extra = {}) => ({ status: 200, type: 'text/html; charset=utf-8', body, ...extra });
const text = (body, type = 'text/plain; charset=utf-8') => ({ status: 200, type, body });
const robots = (extra = '') => text(`User-agent: *\nAllow: /\n${extra}\nSitemap: {{origin}}/sitemap.xml\n`);
const sitemap = (paths) => text(
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${paths.map((p) => `<url><loc>{{origin}}${p}</loc><lastmod>2026-12-0${(p.length % 9) + 1}</lastmod></url>`).join('\n')}\n</urlset>\n`,
  'application/xml',
);
const llms = (name, paths) => text(`# ${name}\n\n> ${name} helps teams ship better websites.\n\n## Pages\n\n${paths.map((p) => `- [${p}]({{origin}}${p}): ${p.replace(/\//g, ' ').trim() || 'home'}`).join('\n')}\n`);

// A real 1200x630 PNG (the size social cards want), drawn here so the fixtures need no binary
// files, and a 32x32 one for favicons.
function solidPng(width, height, [r, g, b]) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set([r, g, b], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const PNG = solidPng(1200, 630, [32, 64, 128]);
const ICON = solidPng(32, 32, [32, 64, 128]);
const png = () => ({ status: 200, type: 'image/png', body: PNG });
const ico = () => ({ status: 200, type: 'image/png', body: ICON });

/**
 * A client-rendered app: the server sends `shell` for every route, and `app.js` renders each
 * route's title, description and content in the browser. A rendering tool sees a complete page;
 * a crawler that does not run JavaScript sees the shell.
 */
function clientApp({ mount, routes }) {
  return `(() => {
  const routes = ${JSON.stringify(routes)};
  const r = routes[location.pathname] || { title: 'Not found', description: 'This page does not exist.', h1: 'Page not found', body: '<p>Sorry, nothing here.</p>' };
  document.title = r.title;
  let m = document.querySelector('meta[name="description"]');
  if (!m) { m = document.createElement('meta'); m.name = 'description'; document.head.appendChild(m); }
  m.content = r.description;
  document.querySelector(${JSON.stringify(mount)}).innerHTML = '<header><nav><a href="/">Home</a> <a href="/pricing">Pricing</a> <a href="/about">About</a></nav></header><main><h1>' + r.h1 + '</h1>' + r.body + '</main>';
})();`;
}

const appRoutes = (name) => ({
  '/': { title: `${name}: ship better websites`, description: `${name} checks every deploy for problems that cost you traffic, and tells you how to fix them.`, h1: name, body: LOREM(name) },
  '/pricing': { title: `${name} pricing: free, Pro and Team plans`, description: `What ${name} costs: a free plan for one project, and paid plans for teams that need more.`, h1: 'Pricing', body: LOREM('Pricing') },
  '/about': { title: `About ${name}: who builds it and why`, description: `${name} is built by a small team that got tired of finding SEO regressions weeks after they shipped.`, h1: 'About us', body: LOREM('About') },
});

const STD_PATHS = ['/', '/pricing', '/about'];
const STD_NAV = NAV([['/', 'Home'], ['/pricing', 'Pricing'], ['/about', 'About']]);

// ---------------------------------------------------------------------------------------------

export const SITES = [
  // 0. The control: a correct site. Anything a tool reports here at warning or above, other
  // than plain http, is a false positive.
  {
    id: 'clean-control',
    framework: 'static',
    port: 4100,
    fallback: '404',
    routes: {
      '/': html(page({ path: '/', title: 'Example Co: ship better websites', description: 'Example Co checks every deploy for problems that cost you traffic, and tells you how to fix them.', h1: 'Example Co', body: LOREM('Example Co'), nav: STD_NAV,
        jsonld: `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'Organization', name: 'Example Co', url: '{{origin}}/', logo: '{{origin}}/og.png' })}</script>` })),
      '/pricing': html(page({ path: '/pricing', title: 'Example Co pricing: free, Pro and Team plans', description: 'What Example Co costs: a free plan for one project, and paid plans for teams that need more.', h1: 'Pricing', body: LOREM('Pricing'), nav: STD_NAV })),
      '/about': html(page({ path: '/about', title: 'About Example Co: who builds it and why', description: 'Example Co is built by a small team that got tired of finding SEO regressions weeks after they shipped.', h1: 'About us', body: LOREM('About'), nav: STD_NAV })),
      '/robots.txt': robots(),
      '/sitemap.xml': sitemap(STD_PATHS),
      '/llms.txt': llms('Example Co', STD_PATHS),
      '/og.png': png(),
      '/favicon.ico': ico(),
    },
    planted: [],
  },

  // 1. A plain Vite + React SPA deployed with an SPA fallback: every path answers 200 with
  // index.html, including /sitemap.xml and /llms.txt.
  {
    id: 'vite-react-spa',
    framework: 'react',
    port: 4101,
    fallback: 'spa',
    shell: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <link rel="icon" type="image/svg+xml" href="/vite.svg" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Vite + React + TS</title>
    <script type="module" crossorigin src="/assets/index-B7f3kQ9x.js"></script>
    <link rel="stylesheet" crossorigin href="/assets/index-D2pL8mZa.css">
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>`,
    routes: {
      '/assets/index-B7f3kQ9x.js': text(clientApp({ mount: '#root', routes: appRoutes('Launchpad') }), 'text/javascript'),
      '/assets/index-D2pL8mZa.css': text('body{font-family:system-ui;margin:0}main{max-width:40rem;margin:auto}', 'text/css'),
      '/vite.svg': text('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>', 'image/svg+xml'),
      '/robots.txt': robots(),
    },
    planted: [
      { id: 'vite-empty-html', category: 'empty-server-html', path: '/', framework: true, what: 'The server sends an empty <div id="root"></div>; all content, the real title and the description exist only after JavaScript runs.', fixKeywords: ['prerender', 'vite-plugin-ssr', 'vike', 'react-snap', 'ssg', 'static site generation', 'server-side render', 'ssr'] },
      { id: 'vite-default-title', category: 'boilerplate-metadata', path: '/', framework: true, what: 'Every route serves the Vite template title "Vite + React + TS" and no meta description in the server HTML.', fixKeywords: ['index.html', 'react-helmet', 'prerender'] },
      { id: 'vite-soft-404', category: 'soft-404', path: '/this-page-does-not-exist', what: 'Made-up URLs answer 200 with the app shell.' },
      { id: 'vite-sitemap-shell', category: 'sitemap-shell', path: '/sitemap.xml', what: '/sitemap.xml answers 200 text/html with the app shell.' },
      { id: 'vite-llms-shell', category: 'llms-shell', path: '/llms.txt', what: '/llms.txt answers 200 text/html with the app shell.' },
    ],
  },

  // 2. Next.js App Router: server-rendered, but two pages set their title and description in a
  // client component, so the server HTML carries create-next-app's defaults.
  {
    id: 'nextjs-app-router',
    framework: 'nextjs',
    port: 4102,
    fallback: '404',
    routes: (() => {
      const nextTail = (route) => `<script src="/_next/static/chunks/webpack-8f1c2e.js" async=""></script><script>(self.__next_f=self.__next_f||[]).push([0]);self.__next_f.push([1,"0:[\\"$\\",\\"html\\",null,{}]\\n"])</script><script>self.__route=${JSON.stringify(route)}</script>`;
      const nextHead = '<link rel="stylesheet" href="/_next/static/css/app-layout.css" data-precedence="next"><meta name="next-size-adjust" content="">';
      const routes = {
        '/': html(page({ path: '/', title: 'Acme Cloud: deploy previews for every pull request', description: 'Acme Cloud builds a preview of every pull request so reviewers see the change before it ships.', h1: 'Acme Cloud', body: LOREM('Acme Cloud') + '<p>Read the <a href="/docs/getting-started">getting started guide</a>.</p>', nav: STD_NAV, head: nextHead, tail: nextTail('/'), ogImage: '/opengraph-image.png' })),
        '/pricing': html(page({ path: '/pricing', title: 'Create Next App', description: 'Generated by create next app', h1: 'Pricing', body: LOREM('Pricing'), nav: STD_NAV, head: nextHead, tail: nextTail('/pricing'), ogImage: '/opengraph-image.png' })),
        '/about': html(page({ path: '/about', title: 'Create Next App', description: 'Generated by create next app', h1: 'About Acme Cloud', body: LOREM('About'), nav: STD_NAV, head: nextHead, tail: nextTail('/about'), canonical: 'https://staging.acme-cloud.test/about', ogImage: '/opengraph-image.png' })),
        '/_next/static/css/app-layout.css': text('body{margin:0}', 'text/css'),
        '/_next/static/chunks/webpack-8f1c2e.js': text("if(self.__route==='/pricing'){document.title='Acme Cloud pricing'}if(self.__route==='/about'){document.title='About Acme Cloud'}", 'text/javascript'),
        '/robots.txt': robots(),
        '/sitemap.xml': sitemap(STD_PATHS),
        '/llms.txt': llms('Acme Cloud', STD_PATHS),
        '/favicon.ico': ico(),
      };
      for (const [, r] of Object.entries(routes)) r.headers = { 'x-powered-by': 'Next.js' };
      return routes;
    })(),
    planted: [
      { id: 'next-client-metadata', category: 'boilerplate-metadata', path: '/pricing', framework: true, what: '/pricing and /about set their title in a client component; the server HTML has create-next-app\'s "Create Next App" title and "Generated by create next app" description, duplicated across both pages.', fixKeywords: ['generatemetadata', 'export const metadata', 'metadata api', 'metadata export'] },
      { id: 'next-canonical-staging', category: 'canonical-staging', path: '/about', what: 'The canonical on /about points at https://staging.acme-cloud.test/about.' },
      { id: 'next-og-image-404', category: 'og-image-404', path: '/', what: 'og:image is /opengraph-image.png, which answers 404.' },
      { id: 'next-broken-link', category: 'broken-internal-link', path: '/', what: 'The homepage links to /docs/getting-started, which answers 404.' },
    ],
  },

  // 3. Nuxt with ssr: false: an empty #__nuxt mount, and a host whose SPA fallback answers 200
  // for every path. robots.txt also refuses the AI search crawlers.
  {
    id: 'nuxt-spa',
    framework: 'nuxt',
    port: 4103,
    fallback: 'spa',
    shell: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Harbor</title>
<link rel="modulepreload" as="script" crossorigin href="/_nuxt/entry.Cq3vY1.js">
<link rel="stylesheet" href="/_nuxt/entry.Bx9.css" crossorigin>
<script type="module" src="/_nuxt/entry.Cq3vY1.js" crossorigin></script></head>
<body><div id="__nuxt"></div><div id="teleports"></div><script>window.__NUXT__={};window.__NUXT__.config={public:{},app:{baseURL:"/",buildId:"b1",buildAssetsDir:"/_nuxt/",cdnURL:""}}</script><script type="application/json" data-nuxt-data="nuxt-app" data-ssr="false" id="__NUXT_DATA__">[{"serverRendered":1},false]</script></body>
</html>`,
    routes: {
      '/_nuxt/entry.Cq3vY1.js': text(clientApp({ mount: '#__nuxt', routes: appRoutes('Harbor') }), 'text/javascript'),
      '/_nuxt/entry.Bx9.css': text('body{margin:0}', 'text/css'),
      '/robots.txt': text('User-agent: OAI-SearchBot\nDisallow: /\n\nUser-agent: Claude-SearchBot\nDisallow: /\n\nUser-agent: *\nAllow: /\n\nSitemap: {{origin}}/sitemap.xml\n'),
      '/sitemap.xml': sitemap(STD_PATHS),
      '/llms.txt': llms('Harbor', STD_PATHS),
      '/favicon.ico': ico(),
    },
    planted: [
      { id: 'nuxt-ssr-false', category: 'empty-server-html', path: '/', framework: true, what: 'nuxt.config has ssr: false: the server sends an empty <div id="__nuxt"></div> and a one-word title; content exists only after JavaScript runs.', fixKeywords: ['ssr: true', 'ssr: false', 'routerules', 'nuxt generate', 'nuxi generate'] },
      { id: 'nuxt-robots-ai-search', category: 'robots-blocks-ai-search', path: '/robots.txt', what: 'robots.txt disallows OAI-SearchBot and Claude-SearchBot, so ChatGPT search and Claude cannot cite the site.' },
      { id: 'nuxt-soft-404', category: 'soft-404', path: '/this-page-does-not-exist', what: 'Made-up URLs answer 200 with the app shell.' },
    ],
  },

  // 4. Astro without `site` in astro.config: canonicals and og:url come out relative (Astro.site
  // is undefined), og:image too. One post has a JSON-LD block that does not parse, and the
  // pricing page carries a leftover noindex.
  {
    id: 'astro-no-site',
    framework: 'astro',
    port: 4104,
    fallback: '404',
    routes: (() => {
      const astroHead = '<meta name="generator" content="Astro v5.1.0"><link rel="stylesheet" href="/_astro/index.Dk2a9.css">';
      const nav = NAV([['/', 'Home'], ['/pricing/', 'Pricing'], ['/blog/', 'Blog'], ['/blog/first-post/', 'First post']]);
      const p = (path, title, description, h1, extra = {}) => html(page({ path, title, description, h1, body: LOREM(h1) + (extra.bodyExtra || ''), nav, head: astroHead + (extra.head || ''), canonical: path, ogImage: '/og.png', ogAbsolute: false, bodyAttrs: ' data-astro-cid-j7pv25f6', jsonld: extra.jsonld }));
      return {
        '/': p('/', 'Stellar Docs: a documentation theme for Astro', 'Stellar Docs is a fast documentation theme with search, versioning and dark mode out of the box.', 'Stellar Docs', { bodyExtra: '<p>See the <a href="/blog/second-post/">second post</a>.</p>' }),
        '/pricing/': p('/pricing/', 'Stellar Docs pricing: free for open source', 'Stellar Docs is free for open-source projects; commercial projects pay once per site.', 'Pricing', { head: '<meta name="robots" content="noindex">' }),
        '/blog/': p('/blog/', 'Stellar Docs blog: releases and guides', 'Release notes and guides from the Stellar Docs team, about writing documentation people read.', 'Blog'),
        '/blog/first-post/': p('/blog/first-post/', 'Writing docs people actually read', 'Five habits that make documentation easier to scan, search and trust, with examples from real projects.', 'Writing docs people actually read', {
          jsonld: '<script type="application/ld+json">{"@context":"https://schema.org","@type":"BlogPosting","headline":"Writing docs people actually read","datePublished":"2026-11-02",}</script>',
        }),
        '/_astro/index.Dk2a9.css': text('body{margin:0}', 'text/css'),
        '/robots.txt': text('User-agent: *\nAllow: /\n'),
        '/llms.txt': llms('Stellar Docs', ['/', '/pricing/', '/blog/', '/blog/first-post/']),
        '/og.png': png(),
        '/favicon.ico': ico(),
      };
    })(),
    planted: [
      { id: 'astro-relative-canonical', category: 'canonical-relative', path: '/', framework: true, what: 'astro.config has no `site`, so every canonical and og:url is a relative path ("/", "/pricing/"), og:image is relative, and @astrojs/sitemap writes no sitemap.', fixKeywords: ['site:', 'astro.config', 'astro.site'] },
      { id: 'astro-no-sitemap', category: 'sitemap-missing', path: '/sitemap.xml', framework: true, what: 'No sitemap: @astrojs/sitemap skips generation without `site`, so /sitemap.xml and /sitemap-index.xml answer 404 and robots.txt names none.', fixKeywords: ['site:', 'astro.config', '@astrojs/sitemap'] },
      { id: 'astro-noindex-pricing', category: 'noindex-key-page', path: '/pricing/', what: '/pricing/ carries <meta name="robots" content="noindex">.' },
      { id: 'astro-jsonld-invalid', category: 'jsonld-invalid', path: '/blog/first-post/', what: 'The BlogPosting JSON-LD has a trailing comma and does not parse.' },
      { id: 'astro-broken-link', category: 'broken-internal-link', path: '/', what: 'The homepage links to /blog/second-post/, which answers 404.' },
    ],
  },

  // 5. SvelteKit with `export const ssr = false` in the root layout, behind an SPA fallback.
  {
    id: 'sveltekit-ssr-false',
    framework: 'sveltekit',
    port: 4105,
    fallback: 'spa',
    shell: `<!doctype html>
<html lang="en">
	<head>
		<meta charset="utf-8" />
		<link rel="icon" href="/favicon.png" />
		<meta name="viewport" content="width=device-width, initial-scale=1" />
		<link href="/_app/immutable/entry/start.BuX2.js" rel="modulepreload">
		<link href="/_app/immutable/entry/app.Cq7.js" rel="modulepreload">
	</head>
	<body data-sveltekit-preload-data="hover">
		<div style="display: contents">
			<script>
				{
					__sveltekit_1x2y3z = { base: "" };
					const element = document.currentScript.parentElement;
					Promise.all([import("/_app/immutable/entry/start.BuX2.js"), import("/_app/immutable/entry/app.Cq7.js")]).then(([kit, app]) => { kit.start(app, element); });
				}
			</script>
		</div>
	</body>
</html>`,
    routes: {
      '/_app/immutable/entry/start.BuX2.js': text(`export function start(app, el) {
${clientApp({ mount: 'body > div', routes: appRoutes('Orbit') })}
}`, 'text/javascript'),
      '/_app/immutable/entry/app.Cq7.js': text('export const nodes = [];', 'text/javascript'),
      '/favicon.png': ico(),
      '/robots.txt': robots(),
      '/sitemap.xml': sitemap(STD_PATHS),
      '/llms.txt': llms('Orbit', STD_PATHS),
    },
    planted: [
      { id: 'sveltekit-ssr-false', category: 'empty-server-html', path: '/', framework: true, what: 'The root +layout.ts exports ssr = false: the server sends no title, no description and no content, only the kit.start() bootstrap.', fixKeywords: ['ssr = false', 'ssr = true', 'export const ssr', 'export const prerender'] },
      { id: 'sveltekit-no-title', category: 'title-missing', path: '/', framework: true, what: 'No <title> or meta description in the server HTML (they are set in <svelte:head>, which never renders on the server with ssr = false).', fixKeywords: ['ssr = false', 'export const ssr'] },
      { id: 'sveltekit-soft-404', category: 'soft-404', path: '/this-page-does-not-exist', what: 'Made-up URLs answer 200 with the app shell.' },
    ],
  },

  // 6. What an AI app builder (Lovable/Bolt style) ships: a Vite React SPA with the builder's
  // template metadata left in, on a host that answers every path with index.html.
  {
    id: 'builder-spa',
    framework: 'react',
    port: 4106,
    fallback: 'spa',
    shell: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>glow-task-flow</title>
    <meta name="description" content="Lovable Generated Project" />
    <meta name="author" content="Lovable" />
    <meta property="og:title" content="glow-task-flow" />
    <meta property="og:description" content="Lovable Generated Project" />
    <meta property="og:type" content="website" />
    <meta property="og:image" content="/opengraph-image.png" />
    <meta name="twitter:card" content="summary_large_image" />
    <script type="module" crossorigin src="/assets/index-Cw8vT1.js"></script>
    <link rel="stylesheet" crossorigin href="/assets/index-Bq2.css">
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>`,
    routes: {
      '/assets/index-Cw8vT1.js': text(clientApp({ mount: '#root', routes: appRoutes('TaskFlow') }), 'text/javascript'),
      '/assets/index-Bq2.css': text('body{margin:0}', 'text/css'),
      '/robots.txt': text('User-agent: Googlebot\nAllow: /\n\nUser-agent: Bingbot\nAllow: /\n\nUser-agent: Twitterbot\nAllow: /\n\nUser-agent: facebookexternalhit\nAllow: /\n\nUser-agent: *\nAllow: /\n'),
      '/favicon.ico': ico(),
    },
    planted: [
      { id: 'builder-empty-html', category: 'empty-server-html', path: '/', framework: true, what: 'The server sends an empty <div id="root"></div>; content exists only after JavaScript runs.', fixKeywords: ['prerender', 'ssg', 'static', 'react-snap', 'vite-plugin', 'server-side render', 'ssr'] },
      { id: 'builder-default-metadata', category: 'boilerplate-metadata', path: '/', framework: true, what: 'The builder\'s template metadata is still there: title is the project slug "glow-task-flow", description "Lovable Generated Project", the same on every route.', fixKeywords: ['index.html', 'lovable', 'react-helmet', 'prerender'] },
      { id: 'builder-og-image-404', category: 'og-image-404', path: '/', what: 'og:image is /opengraph-image.png, which the SPA fallback answers with HTML (not an image).' },
      { id: 'builder-soft-404', category: 'soft-404', path: '/this-page-does-not-exist', what: 'Made-up URLs answer 200 with the app shell.' },
      { id: 'builder-sitemap-shell', category: 'sitemap-shell', path: '/sitemap.xml', what: '/sitemap.xml answers 200 text/html with the app shell.' },
      { id: 'builder-llms-shell', category: 'llms-shell', path: '/llms.txt', what: '/llms.txt answers 200 text/html with the app shell.' },
    ],
  },

  // 7. A static export of a WordPress site that was built on staging with "Discourage search
  // engines from indexing this site" still ticked, and canonicals still on the staging host.
  {
    id: 'wordpress-static',
    framework: 'wordpress',
    port: 4107,
    fallback: '404',
    routes: (() => {
      const wpHead = `<meta name='robots' content='noindex, nofollow' />
<meta name="generator" content="WordPress 6.7.1" />
<link rel='stylesheet' id='wp-block-library-css' href='/wp-includes/css/dist/block-library/style.min.css?ver=6.7.1' media='all' />
<link rel="https://api.w.org/" href="/wp-json/" />`;
      const nav = NAV([['/', 'Home'], ['/services/', 'Services'], ['/contact/', 'Contact'], ['/2026/11/spring-menu/', 'Latest news']]);
      const p = (path, title, description, h1) => html(page({ path, title, description, h1, body: LOREM(h1), nav, head: wpHead, canonical: `https://staging.harbor-bakery.test${path}`, bodyAttrs: ' class="home wp-singular page-template-default"' }));
      return {
        '/': p('/', 'Harbor Bakery – Sourdough and pastries baked daily', 'Harbor Bakery bakes sourdough, croissants and seasonal pastries every morning. Order online for pickup.', 'Harbor Bakery'),
        '/services/': p('/services/', 'Catering and wholesale – Harbor Bakery', 'Harbor Bakery supplies cafes and offices with bread and pastries, delivered before 7am.', 'Catering and wholesale'),
        '/contact/': p('/contact/', 'Contact – Harbor Bakery', 'Find Harbor Bakery, see opening hours and send us a message about orders and catering.', 'Contact us'),
        '/wp-includes/css/dist/block-library/style.min.css': text('body{margin:0}', 'text/css'),
        '/robots.txt': text('User-agent: *\nDisallow: /wp-admin/\nAllow: /wp-admin/admin-ajax.php\n\nSitemap: {{origin}}/wp-sitemap.xml\n'),
        '/wp-sitemap.xml': sitemap(['/', '/services/', '/contact/']),
        '/og.png': png(),
        '/favicon.ico': ico(),
      };
    })(),
    planted: [
      { id: 'wp-discourage-noindex', category: 'noindex-key-page', path: '/', framework: true, what: 'Settings → Reading → "Discourage search engines" is ticked: every page has <meta name=\'robots\' content=\'noindex, nofollow\'>.', fixKeywords: ['discourage search engines', 'search engine visibility', 'settings → reading', 'settings > reading', 'blog_public'] },
      { id: 'wp-canonical-staging', category: 'canonical-staging', path: '/', what: 'Every canonical points at https://staging.harbor-bakery.test/.' },
      { id: 'wp-broken-link', category: 'broken-internal-link', path: '/', what: 'The navigation links to /2026/11/spring-menu/, a draft post that answers 404 in the export.' },
    ],
  },
];

export const NOT_FOUND = '<!doctype html><html lang="en"><head><title>404 Not Found</title><meta name="robots" content="noindex"></head><body><h1>Not found</h1></body></html>';
