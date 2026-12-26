import type { AuditIssue } from './types.js';
import type { Framework } from '../frameworks/detector.js';

/**
 * Generic findings whose cause is a framework setting, re-told with that setting (rankcli #66).
 *
 * The finding codes stay the same - SITEMAP_MISSING is still SITEMAP_MISSING, so ignore lists,
 * fixers and scores keep working - but the fix names the framework's switch instead of "create
 * a sitemap": on Astro a missing sitemap is almost always a missing `site` or a missing
 * @astrojs/sitemap integration, and on a SvelteKit page with server rendering off the <title>
 * set in <svelte:head> never reaches the server HTML.
 */
const ASTRO_SITEMAP_FIX = [
  'Astro writes the sitemap with the @astrojs/sitemap integration, and only when `site` is set in astro.config.mjs (without it the integration skips generation, and canonical URLs built from Astro.site are relative too).',
  '1. Add the integration if it is not there: `npx astro add sitemap`.',
  "2. Set the production URL in astro.config.mjs: `export default defineConfig({ site: 'https://example.com', integrations: [sitemap()] })`.",
  '3. Rebuild: the build writes /sitemap-index.xml and /sitemap-0.xml. Add `Sitemap: https://example.com/sitemap-index.xml` to robots.txt and submit it in Google Search Console.',
].join('\n');

const sveltekitHeadFix = (what: string) =>
  `The page sets its ${what} in <svelte:head>, but server rendering is turned off (\`export const ssr = false\` in src/routes/+layout.ts or a +page.ts), so the server HTML has none and crawlers that do not run JavaScript see none. Remove \`export const ssr = false\`, or prerender the page with \`export const prerender = true\`; keep browser-only code in onMount or behind \`browser\` from $app/environment. The ${what} in <svelte:head> then reaches the HTML as is.`;

/** Codes that say a SvelteKit page renders on the client (CLIENT_SIDE_RENDERING, the recipe's own). */
const SVELTEKIT_CSR = new Set(['CLIENT_SIDE_RENDERING', 'SVELTEKIT_SSR_DISABLED']);

export function applyFrameworkAdvice(issues: AuditIssue[], framework: Framework | string | null | undefined): AuditIssue[] {
  if (!framework || framework === 'unknown') return issues;
  const codes = new Set(issues.map((i) => i.code));

  if (framework === 'astro') {
    return issues.map((issue) =>
      issue.code === 'SITEMAP_MISSING'
        ? { ...issue, howToFix: ASTRO_SITEMAP_FIX, details: { ...issue.details, framework: 'astro' } }
        : issue
    );
  }

  if (framework === 'sveltekit' && [...SVELTEKIT_CSR].some((c) => codes.has(c))) {
    const what: Record<string, string> = { TITLE_MISSING: '<title>', META_DESC_MISSING: 'meta description' };
    return issues.map((issue) =>
      what[issue.code]
        ? { ...issue, howToFix: sveltekitHeadFix(what[issue.code]), details: { ...issue.details, framework: 'sveltekit', cause: 'ssr-disabled' } }
        : issue
    );
  }

  return issues;
}
