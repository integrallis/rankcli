import { describe, it, expect } from 'vitest';
import { applyFrameworkAdvice } from './framework-advice.js';
import { ISSUE_DEFINITIONS, type AuditIssue } from './types.js';

const issue = (code: string): AuditIssue => ({ ...ISSUE_DEFINITIONS[code], code, affectedUrls: ['https://example.com/'] } as AuditIssue);

describe('applyFrameworkAdvice (rankcli #66)', () => {
  it('tells an Astro site with no sitemap to set `site` and add @astrojs/sitemap', () => {
    const [sitemap] = applyFrameworkAdvice([issue('SITEMAP_MISSING')], 'astro');
    expect(sitemap.code).toBe('SITEMAP_MISSING');
    expect(sitemap.howToFix).toContain('astro.config');
    expect(sitemap.howToFix).toContain('site:');
    expect(sitemap.howToFix).toContain('@astrojs/sitemap');
  });

  it('points TITLE_MISSING and META_DESC_MISSING at ssr = false on a client-rendered SvelteKit page', () => {
    const out = applyFrameworkAdvice([issue('CLIENT_SIDE_RENDERING'), issue('TITLE_MISSING'), issue('META_DESC_MISSING')], 'sveltekit');
    const fix = (code: string) => out.find((i) => i.code === code)!.howToFix;
    expect(fix('TITLE_MISSING')).toContain('export const ssr = false');
    expect(fix('TITLE_MISSING')).toContain('<svelte:head>');
    expect(fix('META_DESC_MISSING')).toContain('meta description');
    expect(fix('CLIENT_SIDE_RENDERING')).toBe(issue('CLIENT_SIDE_RENDERING').howToFix);
  });

  it('leaves a server-rendered SvelteKit page with no title alone: the title is really missing', () => {
    const out = applyFrameworkAdvice([issue('TITLE_MISSING')], 'sveltekit');
    expect(out[0].howToFix).toBe(ISSUE_DEFINITIONS.TITLE_MISSING.howToFix);
  });

  it('leaves other frameworks and unknown pages alone', () => {
    for (const fw of ['nextjs', 'unknown', null]) {
      const out = applyFrameworkAdvice([issue('SITEMAP_MISSING'), issue('CLIENT_SIDE_RENDERING'), issue('TITLE_MISSING')], fw);
      expect(out[0].howToFix).toBe(ISSUE_DEFINITIONS.SITEMAP_MISSING.howToFix);
      expect(out[2].howToFix).toBe(ISSUE_DEFINITIONS.TITLE_MISSING.howToFix);
    }
  });
});
