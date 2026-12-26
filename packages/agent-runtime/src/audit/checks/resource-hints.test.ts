import { describe, it, expect } from 'vitest';
import { detectThirdPartyDomains, analyzeResourceHints, checkPreloadTargets, findHeroImage } from './resource-hints.js';

const URL = 'https://example.com/';

describe('third-party origins for preconnect', () => {
  it('ignores an origin used only by a lazy-loaded image (rankcli.dev #30)', () => {
    const html = `<html><head></head><body><footer><img src="https://badge.example/b.png" loading="lazy" alt=""></footer></body></html>`;
    expect(detectThirdPartyDomains(html, URL)).toEqual([]);
    expect(analyzeResourceHints(html, URL).issues.map((i) => i.code)).not.toContain('MISSING_PRECONNECT');
  });
  it('keeps an origin used by an eager image or a script', () => {
    const html = `<html><head><script src="https://cdn.example/a.js"></script></head><body><img src="https://img.example/hero.png" alt=""></body></html>`;
    expect(detectThirdPartyDomains(html, URL).sort()).toEqual(['https://cdn.example', 'https://img.example']);
  });
});

describe('checkPreloadTargets (rankcli #31)', () => {
  it('reports PRELOAD_UNREACHABLE on 404 or HTML fallback for an image preload', async () => {
    const html = `
      <html><head>
        <link rel="preload" href="/images/missing-hero.png" as="image" />
        <link rel="preload" href="/images/spa-catchall.png" as="image" />
        <link rel="preload" href="/fonts/inter.woff2" as="font" />
      </head></html>
    `;
    const mockFetch = (async (input: string | URL | Request) => {
      const target = String(input);
      if (target.includes('missing-hero')) return new Response('', { status: 404 });
      if (target.includes('spa-catchall')) {
        return new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } });
      }
      return new Response('', { status: 200, headers: { 'content-type': 'font/woff2' } });
    }) as unknown as typeof fetch;

    const { issues, data } = await checkPreloadTargets(html, URL, { fetchFn: mockFetch });
    const issue = issues.find((i) => i.code === 'PRELOAD_UNREACHABLE');
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('warning');
    expect((issue?.details?.unreachable as unknown[]).length).toBe(2);
    expect(data.checked.filter((c) => c.ok)).toHaveLength(1);
  });

  it('falls back to GET when HEAD returns 405', async () => {
    const html = `<html><head><link rel="preload" href="/hero.webp" as="image" /></head></html>`;
    const methods: string[] = [];
    const mockFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      methods.push(init?.method || 'GET');
      if (init?.method === 'HEAD') return new Response('', { status: 405 });
      return new Response('', { status: 200, headers: { 'content-type': 'image/webp' } });
    }) as unknown as typeof fetch;

    const { issues } = await checkPreloadTargets(html, URL, { fetchFn: mockFetch });
    expect(issues).toHaveLength(0);
    expect(methods).toEqual(['HEAD', 'GET']);
  });
});

describe('HERO_IMAGE_NOT_PRELOADED (rankcli #42)', () => {
  const codes = (html: string) => analyzeResourceHints(html, URL).issues.map((i) => i.code);
  const SOCIAL = `<meta property="og:image" content="https://example.com/og-image.png"><meta name="twitter:image" content="https://example.com/og-image.png">`;

  it('does not fire on a page with only an SVG logo and a lazy badge', () => {
    const html = `<html><head>${SOCIAL}</head><body>
<header><a href="/"><img src="/logo.svg" alt="Example" width="32" height="32"></a></header>
<main><h1>Ship code</h1><p>Text only.</p></main>
<footer><img src="https://img.shields.io/badge/seo-92-green" alt="SEO score badge" loading="lazy"></footer>
</body></html>`;
    expect(findHeroImage(html, URL)).toBeNull();
    expect(codes(html)).not.toContain('HERO_IMAGE_NOT_PRELOADED');
  });

  it('does not take tracking pixels or tiny images for the hero', () => {
    const html = `<html><head>${SOCIAL}</head><body>
<img src="https://www.facebook.com/tr?id=1&ev=PageView" width="1" height="1" style="display:none" alt="">
<img src="/thumb.png" width="48" height="48" alt="Thumbnail">
<main><h1>Hello</h1></main></body></html>`;
    expect(findHeroImage(html, URL)).toBeNull();
    expect(codes(html)).not.toContain('HERO_IMAGE_NOT_PRELOADED');
  });

  it('fires for a large hero <img> that is not preloaded, and names that image', () => {
    const html = `<html><head>${SOCIAL}</head><body>
<header><img src="/logo.svg" alt="Example"></header>
<section class="hero"><h1>Big</h1><img src="/images/hero.webp" alt="Product screenshot" width="1200" height="630"></section>
</body></html>`;
    const issue = analyzeResourceHints(html, URL).issues.find((i) => i.code === 'HERO_IMAGE_NOT_PRELOADED');
    expect(issue).toBeDefined();
    expect(issue!.details).toMatchObject({ heroImage: 'https://example.com/images/hero.webp', kind: 'img' });
    expect(issue!.howToFix).toContain('/images/hero.webp');
    expect(issue!.howToFix).not.toContain('og-image');
  });

  it('fires for a CSS background on a hero element', () => {
    const html = `<html><body><div class="hero" style="background-image: url('/img/cover.jpg')"><h1>Hi</h1></div></body></html>`;
    expect(findHeroImage(html, URL)).toMatchObject({ kind: 'background', url: 'https://example.com/img/cover.jpg' });
    expect(codes(html)).toContain('HERO_IMAGE_NOT_PRELOADED');
  });

  it('does not fire when the hero image is preloaded', () => {
    const html = `<html><head><link rel="preload" href="https://example.com/images/hero.webp" as="image"></head><body>
<section class="hero"><img src="/images/hero.webp" alt="Product" width="1200" height="630"></section></body></html>`;
    expect(codes(html)).not.toContain('HERO_IMAGE_NOT_PRELOADED');
  });

  it('does not fire when the hero image has fetchpriority="high"', () => {
    const html = `<html><body><main><img src="/images/hero.webp" alt="Product" width="1200" height="630" fetchpriority="high"></main></body></html>`;
    expect(codes(html)).not.toContain('HERO_IMAGE_NOT_PRELOADED');
  });

  it('still fires when a different image is preloaded (e.g. the og:image)', () => {
    const html = `<html><head><link rel="preload" href="/og-image.png" as="image">${SOCIAL}</head><body>
<main><img src="/images/hero.webp" alt="Product" width="1200" height="630"></main></body></html>`;
    expect(codes(html)).toContain('HERO_IMAGE_NOT_PRELOADED');
  });
});
