import { describe, it, expect } from 'vitest';
import { assessReplacement, describeConcerns } from './safety.js';

const codes = (path: string, original: string | null, replacement: string) =>
  assessReplacement(path, original, replacement).map((c) => c.code);

const PAGE = `<!DOCTYPE html>
<html lang="en">
  <head>
    <title>Integrallis — Independent AI research</title>
    <meta name="google-site-verification" content="abc123">
    <link rel="stylesheet" href="assets/css/styles.css">
    <script type="module" src="/src/main.tsx"></script>
  </head>
  <body><h1>Hello</h1></body>
</html>`;

describe('assessReplacement', () => {
  it('passes a change that only adds', () => {
    const improved = PAGE.replace('</head>', '  <meta name="description" content="x">\n  </head>');
    expect(codes('index.html', PAGE, improved)).toEqual([]);
  });

  it('refuses to lose the app entry point', () => {
    const broken = PAGE.replace('<script type="module" src="/src/main.tsx"></script>', '');
    expect(codes('index.html', PAGE, broken)).toContain('lost_script');
  });

  it('refuses to lose a stylesheet', () => {
    const broken = PAGE.replace('<link rel="stylesheet" href="assets/css/styles.css">', '');
    expect(codes('index.html', PAGE, broken)).toContain('lost_stylesheet');
  });

  // Dropping this can un-verify a Search Console property, and the page can't tell you it's gone.
  it('refuses to lose a site-verification tag', () => {
    const broken = PAGE.replace('<meta name="google-site-verification" content="abc123">', '');
    expect(codes('index.html', PAGE, broken)).toContain('lost_verification');
  });

  it('refuses a truncated page', () => {
    expect(codes('index.html', PAGE, '<html><head><title>x</title></head>')).toEqual(
      expect.arrayContaining(['shrunk', 'lost_closing_tag'])
    );
  });

  it('refuses invalid JSON-LD, even in a file being created', () => {
    const bad = '<head><script type="application/ld+json">{"@type": }</script></head>';
    expect(codes('index.html', null, bad)).toContain('invalid_json_ld');
  });

  it('accepts valid JSON-LD', () => {
    const good = '<head><script type="application/ld+json">{"@type":"WebSite"}</script></head>';
    expect(codes('index.html', null, good)).toEqual([]);
  });

  it('refuses malformed JSON in a config file', () => {
    expect(codes('vercel.json', '{"a":1}', '{"a":1,}')).toContain('invalid_json');
    expect(codes('site.webmanifest', null, '{"name":"ok"}')).toEqual([]);
  });

  it('refuses malformed XML', () => {
    expect(codes('sitemap.xml', null, '<urlset><url><loc>x</loc></urlset>')).toContain('invalid_xml');
    expect(codes('sitemap.xml', null, '<?xml version="1.0"?><urlset><url><loc>x</loc></url></urlset>')).toEqual([]);
  });

  it('refuses to lose an import from a source file', () => {
    const before = "import { x } from './x.js';\nimport y from 'y';\nexport const a = 1;";
    const after = "import { x } from './x.js';\nexport const a = 2;";
    expect(codes('src/page.tsx', before, after)).toContain('lost_import');
  });

  describe('sitemaps', () => {
    const before = `<?xml version="1.0"?><urlset>
      <url><loc>https://x.com/</loc><lastmod>2026-09-15</lastmod></url>
      <url><loc>https://x.com/a</loc><lastmod>2026-09-15</lastmod></url>
    </urlset>`;

    it('refuses to drop URLs', () => {
      const fewer = `<?xml version="1.0"?><urlset>
        <url><loc>https://x.com/</loc><lastmod>2026-09-15</lastmod></url>
      </urlset>`;
      expect(codes('sitemap.xml', before, fewer)).toContain('fewer_sitemap_urls');
    });

    // The real regression a model produced: lastmod rewritten two years into the past.
    it('refuses a lastmod moved backwards', () => {
      const stale = before.replace(/2026-09-15/g, '2024-07-26');
      expect(codes('sitemap.xml', before, stale)).toContain('lastmod_moved_backwards');
    });

    it('accepts a lastmod moved forward', () => {
      const fresher = before.replace(/2026-09-15/g, '2026-09-27');
      expect(codes('sitemap.xml', before, fresher)).toEqual([]);
    });

    it('accepts added URLs', () => {
      const more = before.replace(
        '</urlset>',
        '<url><loc>https://x.com/b</loc><lastmod>2026-09-15</lastmod></url></urlset>'
      );
      expect(codes('sitemap.xml', before, more)).toEqual([]);
    });
  });

  it('has nothing to say about a new plain file', () => {
    expect(codes('robots.txt', null, 'User-agent: *\nAllow: /')).toEqual([]);
  });

  it('describes concerns for a log line', () => {
    const concerns = assessReplacement('index.html', PAGE, '<html><head></head>');
    expect(describeConcerns(concerns)).toMatch(/shrunk|lost_closing_tag/);
  });
});

// Both of these come from a real generated PR against rankcli.dev (#11), reviewed before it
// was merged. It would have deindexed the site and published a phone number and street
// address that do not exist.
describe('invented content', () => {
  const SHELL = '<html><head><title>x</title></head><body><div id="root"></div></body></html>';

  it('flags a fabricated phone number and address', () => {
    const ld = `<script type="application/ld+json">{"@type":"Organization","telephone":"+1-800-555-0199","address":{"streetAddress":"123 Main Street","addressLocality":"Anytown"}}</script>`;
    const codes = assessReplacement('index.html', SHELL, SHELL.replace('</head>', `${ld}</head>`)).map((c) => c.code);
    expect(codes).toContain('placeholder_content');
  });

  it('flags an unfilled your_... placeholder', () => {
    const codes = assessReplacement(
      'index.html',
      SHELL,
      SHELL.replace('</head>', '<link rel="me" href="https://youtube.com/channel/your_youtube_channel"></head>')
    ).map((c) => c.code);
    expect(codes).toContain('placeholder_content');
  });

  it('does not blame us for a placeholder that was already there', () => {
    const withPlaceholder = SHELL.replace('</head>', '<meta name="x" content="Anytown"></head>');
    const codes = assessReplacement('index.html', withPlaceholder, withPlaceholder + '<!-- edited -->').map((c) => c.code);
    expect(codes).not.toContain('placeholder_content');
  });

  it('flags a canonical added to a single-page-app shell', () => {
    const codes = assessReplacement(
      'index.html',
      SHELL,
      SHELL.replace('</head>', '<link rel="canonical" href="https://example.dev/"></head>')
    ).map((c) => c.code);
    expect(codes).toContain('canonical_in_shared_shell');
  });

  it('allows a canonical on a real single page', () => {
    const page = '<html><head><title>x</title></head><body><h1>About</h1></body></html>';
    const codes = assessReplacement(
      'about.html',
      page,
      page.replace('</head>', '<link rel="canonical" href="https://example.dev/about"></head>')
    ).map((c) => c.code);
    expect(codes).not.toContain('canonical_in_shared_shell');
  });

  it('leaves ordinary real content alone', () => {
    const page = '<html><head><title>x</title></head><body><p>Call +1-480-463-4962</p></body></html>';
    expect(assessReplacement('about.html', page, page + '<!-- ok -->').map((c) => c.code)).toEqual([]);
  });

  describe('business facts only the owner can supply', () => {
    const page = (ld: object) =>
      `<html><head><script type="application/ld+json">${JSON.stringify(ld)}</script></head><body><div id="root"></div></body></html>`;
    const codesOf = (o: string | null, r: string) => assessReplacement('index.html', o, r).map((c) => c.code);

    it('refuses a believable phone number the site never published', () => {
      const r = page({ '@type': 'Organization', name: 'Acme', telephone: '+1-415-867-2231' });
      expect(codesOf('<html><head></head><body><div id="root"></div></body></html>', r)).toContain('invented_business_fact');
    });

    it('refuses an invented address and social profile', () => {
      const r = page({ '@type': 'LocalBusiness', name: 'Acme', address: { streetAddress: '42 Harbor Road', postalCode: '94110' }, sameAs: ['https://x.com/acme'] });
      const found = assessReplacement('index.html', null, r).filter((c) => c.code === 'invented_business_fact');
      expect(found.map((c) => c.detail).join(' ')).toMatch(/streetAddress.*postalCode.*sameAs|42 Harbor Road/s);
    });

    it('refuses a new tel: or mailto: link', () => {
      const r = '<html><body><a href="tel:+14158672231">Call</a><a href="mailto:hi@acme.io">Mail</a></body></html>';
      expect(assessReplacement('index.html', '<html><body></body></html>', r).filter((c) => c.code === 'invented_business_fact')).toHaveLength(2);
    });

    it('accepts facts the site already states, moved into structured data', () => {
      const o = '<html><body><footer>Call +1-415-867-2231</footer><div id="root"></div></body></html>';
      const r = o.replace('<body>', `<body><script type="application/ld+json">${JSON.stringify({ '@type': 'Organization', name: 'Acme', telephone: '+1-415-867-2231' })}</script>`);
      expect(codesOf(o, r)).not.toContain('invented_business_fact');
    });

    it('accepts structured data that carries no business facts', () => {
      expect(codesOf(null, page({ '@type': 'WebSite', name: 'Acme', url: 'https://acme.io' }))).not.toContain('invented_business_fact');
    });
  });

  describe('broken auto-fix PR regressions (rankcli.dev #68 and #70)', () => {
    const HELMET_SHELL = `<!DOCTYPE html>
<html>
  <head>
    <!-- Fallback title only. Don't add those tags here: Helmet owns per-page metadata. -->
    <title>RankCLI</title>
    <link rel="preload" href="/fonts/MonaSansVF-latin.woff2" as="font" type="font/woff2" crossorigin />
  </head>
  <body><div id="root"></div><footer style="border-top: 1px solid #27272a;"></footer></body>
</html>`;

    it('blocks per-page tags, missing assets, SearchAction, Google Fonts, placeholder CSS, and broken hex colors (PR #70)', () => {
      const broken = HELMET_SHELL
        .replace(
          '<title>RankCLI</title>',
          `<title>RankCLI</title>
    <meta name="description" content="Static desc" />
    <meta property="og:title" content="Static OG" />
    <meta property="twitter:image" content="https://rankcli.dev/twitter-image.png" />
    <script type="application/ld+json">{"@type":"WebSite","potentialAction":{"@type":"SearchAction","target":"https://rankcli.dev/search?q={q}"}}</script>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter&display=swap" />
    <style>/* Critical CSS would go here if identified */</style>`
        )
        .replace('#27272a', '#272727a');

      const found = assessReplacement('packages/saas/index.html', HELMET_SHELL, broken, {
        hasPerPageHeadManager: true,
        repoFiles: ['packages/saas/public/og-image.png', 'packages/saas/public/fonts/MonaSansVF-latin.woff2'],
        appRoot: 'packages/saas/',
        servedRoot: 'packages/saas/public/',
        siteOrigin: 'https://rankcli.dev',
      }).map((c) => c.code);

      expect(found).toContain('per_page_meta_in_shared_shell');
      expect(found).toContain('missing_local_asset');
      expect(found).toContain('invented_search_action');
      expect(found).toContain('unrequested_external_fonts');
      expect(found).toContain('placeholder_style');
      expect(found).toContain('invalid_hex_color');
    });

    it('blocks destructive global img aspect-ratio CSS (PR #68)', () => {
      const broken = HELMET_SHELL.replace('</head>', '<style>img { aspect-ratio: 16/9; width: 100%; }</style></head>');
      const found = assessReplacement('packages/saas/index.html', HELMET_SHELL, broken).map((c) => c.code);
      expect(found).toContain('destructive_global_css');
    });

    it('blocks /og-image.png preloads and duplicated icon/theme head tags (PRs #85, #87)', () => {
      const base = HELMET_SHELL.replace(
        '</head>',
        `    <meta name="theme-color" content="#0a0a0a" />\n    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />\n    <link rel="manifest" href="/site.webmanifest" />\n  </head>`,
      );
      const broken = base.replace(
        '</head>',
        `    <meta name="theme-color" content="#0a0a0a" />\n    <link rel="manifest" href="/site.webmanifest" />\n    <link rel="preload" href="/og-image.png" as="image" />\n  </head>`,
      );
      const found = assessReplacement('packages/saas/index.html', base, broken).map((c) => c.code);
      expect(found).toContain('non_rendered_social_image_preload');
      expect(found).toContain('duplicate_head_tags');
    });
  });
});

