import { describe, expect, it } from 'vitest';
import { analyzeClientRendering } from './client-rendering.js';

describe('AI_KEY_CONTENT_NOT_IN_HTML', () => {
  it('is satisfied by any substantial paragraph, not only the first <p> (sive.rs opens with a one-liner)', () => {
    const html = `<html><head><title>Derek Sivers</title></head><body><h1>Derek Sivers</h1>
      <p>Hi.</p><p>${'A long paragraph of real server-rendered text about writing and music. '.repeat(6)}</p></body></html>`;
    const { issues, data } = analyzeClientRendering(html, 'https://sive.rs/');
    expect(data.aiAccessibility.keyContentInHTML).toBe(true);
    expect(issues.map((i) => i.code)).not.toContain('AI_KEY_CONTENT_NOT_IN_HTML');
  });
});

describe('CLIENT_SIDE_RENDERING', () => {
  const codes = (html: string) => analyzeClientRendering(html, 'https://example.com/').issues.map((i) => i.code);

  it('does not call a short static page client-rendered (example.com, 2026-12-20)', () => {
    // example.com as served on 2026-12-20: one paragraph, no H1, one analytics script.
    const html = `<!doctype html><html lang=en><head><meta charset=utf-8><title>Example Domain</title></head><body><p>This domain is for use in documentation examples without needing permission. This is not a service; avoid relying on it for testing and monitoring purposes.</p><script src=/s.js></script></body></html>`;
    const { issues, data } = analyzeClientRendering(html, 'https://example.com/');
    expect(data.jsDependence).toBe(false);
    expect(data.renderingMethod).not.toBe('csr');
    expect(issues.map((i) => i.code)).not.toContain('CLIENT_SIDE_RENDERING');
    expect(issues.map((i) => i.code)).not.toContain('EMPTY_BODY_CONTENT');
    expect(data.recommendations.join(' ')).not.toMatch(/Very little content/);
  });

  it('still catches an empty Vite or CRA mount point', () => {
    const html = `<html><head><title>App</title></head><body><noscript>You need to enable JavaScript to run this app.</noscript><div id="root"></div><script type="module" src="/assets/index.js"></script></body></html>`;
    expect(codes(html)).toContain('CLIENT_SIDE_RENDERING');
  });

  it('still catches a shell with an unnamed mount point and almost no text', () => {
    const html = `<html><head><title>App</title></head><body><div class="shell"><span>Loading</span></div><script src="/bundle.js"></script></body></html>`;
    const { issues, data } = analyzeClientRendering(html, 'https://app.example/');
    expect(data.jsDependence).toBe(true);
    expect(issues.map((i) => i.code)).toContain('CLIENT_SIDE_RENDERING');
  });
});

describe('AI_LOW_HTML_READABILITY', () => {
  it('is not raised for a short static page, whose low score only restates THIN_CONTENT', () => {
    const html = `<html><head><title>Example Domain</title></head><body><p>This domain is for use in documentation examples without needing permission.</p><script src=/s.js></script></body></html>`;
    expect(analyzeClientRendering(html, 'https://example.com/').issues.map((i) => i.code)).not.toContain('AI_LOW_HTML_READABILITY');
  });

  it('is still raised for an app shell', () => {
    const html = `<html><head><title>App</title></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>`;
    expect(analyzeClientRendering(html, 'https://app.example/').issues.map((i) => i.code)).toContain('AI_LOW_HTML_READABILITY');
  });
});
