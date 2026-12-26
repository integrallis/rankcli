import { describe, it, expect } from 'vitest';
import { analyzeOnPage } from './on-page.js';

const page = (head: string) => `<!doctype html><html lang="en"><head><title>Harbor Bakery: sourdough baked daily</title>${head}</head><body><h1>Harbor Bakery</h1></body></html>`;
const noindex = (html: string) => analyzeOnPage(html, 'https://example.com/').issues.find((i) => i.code === 'NOINDEX_TAG');
const WP = '<meta name="generator" content="WordPress 6.7.1" /><link rel="stylesheet" href="/wp-includes/css/dist/block-library/style.min.css">';

describe('NOINDEX_TAG on WordPress (rankcli #53)', () => {
  it('names the "Discourage search engines" setting for WordPress\'s own noindex, nofollow', () => {
    expect(noindex(page(`<meta name='robots' content='noindex, nofollow' />${WP}`))?.howToFix).toContain('Discourage search engines');
  });

  it('keeps the generic fix for a WordPress page with another noindex, and for other sites', () => {
    expect(noindex(page(`<meta name="robots" content="noindex, follow">${WP}`))?.howToFix).not.toContain('Discourage');
    expect(noindex(page('<meta name="robots" content="noindex, nofollow">'))?.howToFix).not.toContain('Discourage');
  });
});
