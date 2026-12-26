import { describe, it, expect } from 'vitest';
import { analyzeOnPage } from './on-page.js';

const page = (head: string) => `<!doctype html><html lang="en"><head><title>Pricing for teams and companies</title>${head}</head><body><h1>Pricing</h1><p>Plans.</p></body></html>`;
const relative = (html: string) => analyzeOnPage(html, 'https://example.com/pricing/').issues.find((i) => i.code === 'CANONICAL_RELATIVE');

describe('CANONICAL_RELATIVE (rankcli #48)', () => {
  it('reports a relative canonical with the generic fix', () => {
    const issue = relative(page('<link rel="canonical" href="/pricing/">'));
    expect(issue?.severity).toBe('warning');
    expect(issue?.howToFix).toContain('full URL');
  });

  it('names astro.config site on an Astro page', () => {
    const issue = relative(page('<meta name="generator" content="Astro v5.1.0"><link rel="canonical" href="/pricing/">'));
    expect(issue?.howToFix).toContain('astro.config');
    expect(issue?.howToFix).toContain('@astrojs/sitemap');
  });

  it('does not report absolute or protocol-relative canonicals, or a missing one', () => {
    expect(relative(page('<link rel="canonical" href="https://example.com/pricing/">'))).toBeUndefined();
    expect(relative(page('<link rel="canonical" href="//example.com/pricing/">'))).toBeUndefined();
    expect(relative(page(''))).toBeUndefined();
  });
});
