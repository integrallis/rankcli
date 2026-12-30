import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { generateFixes, applyFixes, detectPerPageHeadManager } from './fixer.js';
import { buildDeterministicFixes } from './fixer/deterministic.js';
import type { SEOIssue } from './types.js';

function issue(code: string, message: string): SEOIssue {
  return { severity: 'warning', category: 'social', code, message, impact: 'medium' };
}

describe('generateFixes', () => {
  it('collapses multiple sub-issue codes in the same family into a single fix', async () => {
    // A real audit reports OG sub-tags as separate issues (og:image, og:url,
    // og:title, etc), but they all map to the same "insert the OG block"
    // fix. Without dedup, applyFixes() would insert that block once per
    // matching issue, corrupting the file with repeated tags.
    const issues: SEOIssue[] = [
      issue('OG_IMAGE_MISSING', 'Missing og:image'),
      issue('OG_URL_MISSING', 'Missing og:url'),
      issue('OG_TITLE_MISSING', 'Missing og:title'),
      issue('MISSING_VIEWPORT', 'Missing viewport meta tag'),
      issue('HTML_NO_VIEWPORT', 'Missing viewport meta tag'),
    ];

    const fixes = await generateFixes(issues, { cwd: process.cwd() });

    const codes = fixes.map((f) => f.issue.code);
    expect(codes).toEqual([...new Set(codes)]);
    expect(codes.filter((c) => c === 'MISSING_OG_TAGS')).toHaveLength(1);
    expect(codes.filter((c) => c === 'MISSING_VIEWPORT')).toHaveLength(1);
  });

  it('refuses to splice static per-page tags into index.html when react-helmet-async is installed (rankcli #31)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rankcli-fixer-helmet-'));
    try {
      const originalHtml = '<!doctype html><html><head><title>App</title></head><body><div id="root"></div></body></html>';
      writeFileSync(join(dir, 'index.html'), originalHtml, 'utf-8');
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ name: 'spa', dependencies: { react: '^18.3.0', 'react-helmet-async': '^2.0.5' } }),
        'utf-8',
      );
      writeFileSync(join(dir, 'vite.config.ts'), 'export default {};', 'utf-8');

      const detection = detectPerPageHeadManager(dir, { name: 'Vite', metaPattern: 'html-head' }, originalHtml);
      expect(detection.managed).toBe(true);
      expect(detection.manager).toBe('react-helmet-async');

      const fixes = await generateFixes(
        [
          issue('OG_IMAGE_MISSING', 'Missing og:image'),
          issue('TWITTER_CARD_MISSING', 'Missing twitter:card'),
          issue('META_DESC_MISSING', 'Missing description'),
          issue('CANONICAL_MISSING', 'Missing canonical'),
          issue('SCHEMA_MISSING', 'Missing schema'),
        ],
        { cwd: dir, url: 'https://example.com' },
      );

      expect(fixes.every((f) => f.skipped === true)).toBe(true);

      const { applied, skipped } = await applyFixes(fixes, { cwd: dir });
      expect(applied).toHaveLength(0);
      expect(skipped).toHaveLength(5);
      expect(readFileSync(join(dir, 'index.html'), 'utf-8')).toBe(originalHtml);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('still splices static tags into index.html for a plain HTML/Vite site without a head manager', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rankcli-fixer-plain-'));
    try {
      const originalHtml = '<!doctype html><html><head><title>Plain</title></head><body></body></html>';
      writeFileSync(join(dir, 'index.html'), originalHtml, 'utf-8');
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'plain', dependencies: {} }), 'utf-8');

      const fixes = await generateFixes([issue('OG_IMAGE_MISSING', 'Missing og:image')], {
        cwd: dir,
        // Not example.com: the safety check refuses a placeholder domain in written tags.
        url: 'https://plain-site.dev',
        framework: { name: 'Static HTML', metaPattern: 'html-head' },
      });

      expect(fixes).toHaveLength(1);
      expect(fixes[0]?.skipped).toBeUndefined();
      expect(fixes[0]?.file).toBe('index.html');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('skips splicing JSON-LD into index.html in buildDeterministicFixes when hasPerPageHeadManager is true', () => {
    const result = buildDeterministicFixes({
      siteUrl: 'https://example.com',
      siteName: 'Example',
      appRoot: '',
      issueCodes: ['SCHEMA_MISSING'],
      existing: { indexHtml: '<html><head><title>App</title></head><body></body></html>' },
      hasPerPageHeadManager: true,
    });
    expect(result.files).toHaveLength(0);
  });
});
