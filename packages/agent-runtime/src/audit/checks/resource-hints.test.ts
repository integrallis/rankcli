import { describe, it, expect } from 'vitest';
import { detectThirdPartyDomains, analyzeResourceHints, checkPreloadTargets } from './resource-hints.js';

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
