import { readFileSync, existsSync, writeFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import type { SEOIssue, Fix, FrameworkInfo } from './types.js';
import { detectFramework, findHtmlEntry, readFile } from './tools/files.js';
import { generateH1Fix } from './tools/h1-fixer.js';
import { getFrameworkSpecificFix } from './fixer/framework-fixes.js';
import { pageSchemaGraph } from './fixer/schemas.js';
import { detectWordPressLayout, generateWordPressFix, type WordPressLayout } from './fixer/wordpress-fixes.js';
import { llmsTxt } from './fixer/deterministic.js';
import { assessReplacement, describeConcerns, isSharedShell, type ReplacementConcern } from './fixer/safety.js';
import {
  attr,
  headChildIndent,
  hintedOrigins,
  insertAfterHeadEssentials,
  insertAfterTag,
  insertBeforeHeadClose,
  lastMetaWithPrefix,
  metaContent,
  preconnectTag,
  thirdPartyOrigins,
  titleOf,
  type HeadEdit,
} from './fixer/head-edit.js';
import {
  absoluteUrl,
  discoverStaticRoutes,
  findSocialImage,
  missingImports,
  prerenderTool,
  readPackageDeps,
  servedDirFor,
  type FetchLike,
} from './fixer/spa-project.js';

export interface FixGeneratorOptions {
  cwd: string;
  url?: string;
  framework?: FrameworkInfo;
  /**
   * Used to ask the live site whether a share image exists when the repository has none.
   * Null or absent: no network, only files on disk count. The CLI passes globalThis.fetch.
   */
  fetch?: FetchLike | null;
}

export interface GeneratedFix extends Fix {
  applied?: boolean;
  skipped?: boolean;
  skipReason?: string;
}

const PER_PAGE_HEAD_PACKAGES = [
  'react-helmet-async',
  'react-helmet',
  '@unhead/react',
  '@unhead/vue',
  '@unhead/solid-js',
  '@unhead/svelte',
  '@vueuse/head',
  'vue-meta',
  'next',
  'nuxt',
  'astro',
  '@sveltejs/kit',
  '@remix-run/react',
  '@tanstack/react-start',
  'gatsby',
  'solid-meta',
  '@solidjs/meta',
];

/**
 * Detect whether a project manages per-page <head> metadata in application code
 * (either via a framework with non-html-head metadata APIs, or a head-manager
 * library like react-helmet-async in a Vite/CRA SPA). Splicing static per-page
 * tags (description, canonical, og:*, twitter:*, JSON-LD) into a shared
 * index.html shell causes every inner route to emit duplicated tags, and social
 * crawlers honor only the first tag in document order.
 */
export function detectPerPageHeadManager(
  cwd: string,
  framework: FrameworkInfo,
  htmlContent: string = '',
): { managed: boolean; manager?: string; reason?: string } {
  if (framework.metaPattern !== 'html-head') {
    return {
      managed: true,
      manager: framework.name,
      reason: `${framework.name} manages per-page metadata via ${framework.metaPattern}; do not splice static per-page tags into index.html`,
    };
  }

  try {
    const pkgPath = join(cwd, 'package.json');
    if (existsSync(pkgPath)) {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
      for (const dep of PER_PAGE_HEAD_PACKAGES) {
        if (dep in allDeps) {
          return {
            managed: true,
            manager: dep,
            reason: `Project uses ${dep} for per-page <head> management; splicing static tags into index.html would duplicate tags on every route`,
          };
        }
      }
    }
  } catch {
    // Unreadable package.json; fall through to HTML marker check
  }

  if (/data-rh=["']true["']|data-react-helmet|data-head-ssr/i.test(htmlContent)) {
    return {
      managed: true,
      manager: 'runtime-head-manager',
      reason: 'HTML already contains runtime head-manager markers (data-rh / data-react-helmet); update the per-page head component instead of index.html',
    };
  }

  return { managed: false };
}

// ---------------------------------------------------------------------------------------
// Issue codes and the fix that answers each
// ---------------------------------------------------------------------------------------

/**
 * Each fix, by the code it reports in its output, with every audit code it answers. The audit
 * reports SITEMAP_MISSING, the dry run prints MISSING_SITEMAP; `--only` has to accept both.
 */
export const FIX_FAMILIES: Readonly<Record<string, readonly string[]>> = {
  MISSING_TITLE: ['MISSING_TITLE', 'TITLE_MISSING', 'TITLE_KEYWORD_MISMATCH', 'TITLE_H1_KEYWORD_MISMATCH', 'OUTDATED_YEAR_IN_TITLE'],
  MISSING_META_DESC: ['MISSING_META_DESC', 'META_DESC_MISSING'],
  MISSING_CANONICAL: ['MISSING_CANONICAL', 'CANONICAL_MISSING', 'CANONICAL_NO_HTTPS_REDIRECT'],
  MISSING_VIEWPORT: ['MISSING_VIEWPORT', 'HTML_NO_VIEWPORT', 'RESPONSIVE_NO_VIEWPORT', 'VIEWPORT_MISSING'],
  MISSING_OG_TAGS: ['MISSING_OG_TAGS', 'OG_TITLE_MISSING', 'OG_DESC_MISSING', 'OG_DESCRIPTION_MISSING', 'OG_IMAGE_MISSING', 'OG_URL_MISSING', 'OG_TYPE_MISSING'],
  MISSING_TWITTER_CARD: ['MISSING_TWITTER_CARD', 'TWITTER_CARD_MISSING', 'TWITTER_TITLE_MISSING', 'TWITTER_DESC_MISSING', 'TWITTER_DESCRIPTION_MISSING', 'TWITTER_IMAGE_MISSING'],
  MISSING_SCHEMA: ['MISSING_SCHEMA', 'SCHEMA_MISSING', 'SCHEMA_ORG_MISSING', 'NO_ORGANIZATION_SCHEMA', 'NO_ENTITY_SCHEMA'],
  MISSING_ROBOTS: ['MISSING_ROBOTS', 'ROBOTS_TXT_MISSING', 'ROBOTS_TXT_WARNINGS', 'ROBOTS_TXT_INVALID_SYNTAX'],
  MISSING_SITEMAP: ['MISSING_SITEMAP', 'SITEMAP_MISSING', 'BING_SITEMAP_MISSING'],
  SITEMAP_NOT_IN_ROBOTS: ['SITEMAP_NOT_IN_ROBOTS'],
  MISSING_H1: ['MISSING_H1', 'H1_MISSING', 'NO_VISIBLE_HEADLINE', 'H1_MISSING_KEYWORD'],
  SPA_NO_META_MANAGEMENT: ['SPA_NO_META_MANAGEMENT', 'SPA_WITHOUT_SSR', 'CLIENT_SIDE_RENDERING'],
  NO_INTERNAL_LINKS: ['NO_INTERNAL_LINKS', 'LINKS_NO_INTERNAL', 'NO_CONTENT_INTERNAL_LINKS'],
  MISSING_PRECONNECT: ['MISSING_PRECONNECT', 'GOOGLE_FONTS_NO_PRECONNECT'],
  HTML_NO_FAVICON: ['HTML_NO_FAVICON', 'HTML_NO_APPLE_TOUCH_ICON', 'FAVICON_MISSING'],
  HTML_NO_CHARSET: ['HTML_NO_CHARSET', 'HTML_NOT_UTF8'],
  HTML_NO_LANG: ['HTML_NO_LANG', 'LANG_ATTR_MISSING'],
  AI_NO_LLMS_TXT: ['AI_NO_LLMS_TXT', 'LLMS_TXT_MISSING', 'LLMS_TXT_SERVES_HTML', 'LLMS_TXT_REDIRECTS'],
};

const FIX_CODE_BY_ISSUE = new Map<string, string>(
  Object.entries(FIX_FAMILIES).flatMap(([fixCode, codes]) => codes.map((code) => [code, fixCode] as [string, string])),
);

/** The fix code an audit or fix code belongs to, or undefined when no fix answers it. */
export function fixCodeFor(code: string): string | undefined {
  return FIX_CODE_BY_ISSUE.get(code.toUpperCase());
}

/**
 * Every code that names the same fix as `code` (audit and fix names alike), or just the
 * code itself when no fix answers it.
 */
export function fixCodeAliases(code: string): string[] {
  const upper = code.toUpperCase();
  const fix = fixCodeFor(upper);
  return fix ? [...FIX_FAMILIES[fix]] : [upper];
}

// ---------------------------------------------------------------------------------------
// Generation
// ---------------------------------------------------------------------------------------

/** Concerns that mean a generated edit must not be written. */
const BLOCKING_CONCERNS = new Set<ReplacementConcern['code']>([
  'placeholder_content',
  'invented_business_fact',
  'canonical_in_shared_shell',
  'missing_local_asset',
  'invented_search_action',
  'duplicate_head_tags',
  'invalid_json',
  'invalid_xml',
  'invalid_json_ld',
  'lost_closing_tag',
  'lost_script',
  'lost_stylesheet',
  'lost_verification',
  'lost_import',
]);

function listFiles(dir: string, prefix: string, out: string[], depth = 0): void {
  if (depth > 4 || out.length > 5000 || !existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry.startsWith('.')) continue;
    const full = join(dir, entry);
    try {
      if (statSync(full).isDirectory()) listFiles(full, `${prefix}${entry}/`, out, depth + 1);
      else out.push(`${prefix}${entry}`);
    } catch {
      // unreadable entry
    }
  }
}

// Generate fixes for SEO issues based on framework
export async function generateFixes(
  issues: SEOIssue[],
  options: FixGeneratorOptions
): Promise<GeneratedFix[]> {
  const { cwd, url } = options;

  // Detect framework if not provided
  let framework = options.framework;
  if (!framework) {
    const result = await detectFramework({ cwd });
    framework = result.success ? (result.data as FrameworkInfo) : { name: 'Unknown', metaPattern: 'html-head' as const };
  }

  const fixes: GeneratedFix[] = [];
  // Many distinct issue codes (e.g. OG_IMAGE_MISSING, OG_URL_MISSING,
  // OG_TITLE_MISSING) map to the same fix generator, which inserts the
  // whole block (all OG tags, the whole Twitter Card, etc). Without this,
  // a site missing several sub-tags in one family gets that block
  // re-inserted once per matching issue.
  const seenFixCodes = new Set<string>();

  // Find the HTML entry point for Vite/React apps
  const htmlEntry = await findHtmlEntry({ cwd });
  const htmlPath = htmlEntry.success ? (htmlEntry.data as { path: string; content: string }).path : 'index.html';
  const originalHtml = htmlEntry.success ? (htmlEntry.data as { path: string; content: string }).content : '';
  const headManager = detectPerPageHeadManager(cwd, framework, originalHtml);
  const wordpress = framework.name === 'WordPress' ? detectWordPressLayout(cwd) ?? { kind: 'theme' as const } : null;
  const servedDir = servedDirFor(cwd, htmlPath);
  // A prerender step renders every route from this same file, so it stays a shared template.
  const sharedShell = framework.metaPattern === 'html-head' && isSharedShell(originalHtml);
  const fullUrl = url || 'https://example.com';
  const socialImage = await findSocialImage(cwd, servedDir, url, options.fetch ?? null);

  // Fixes to one file are applied in order, so each is generated against the file as the
  // fixes before it leave it. Generating every fix against the original is how a second
  // twitter:card or a duplicate preconnect got in.
  const contents = new Map<string, string | null>();
  const current = (file: string): string | null => {
    if (contents.has(file)) return contents.get(file) ?? null;
    const full = join(cwd, file);
    const text = existsSync(full) ? readFileSync(full, 'utf-8') : null;
    contents.set(file, text);
    return text;
  };
  const repoFiles: string[] = [];
  listFiles(join(cwd, servedDir), servedDir, repoFiles);
  // An image the live site serves counts as present even though it is not in the repository.
  if (socialImage?.source === 'live') repoFiles.push(`${servedDir}${new URL(socialImage.url).pathname.slice(1)}`);
  let siteOrigin: string | undefined;
  try {
    siteOrigin = url ? new URL(url).origin : undefined;
  } catch {
    siteOrigin = undefined;
  }

  for (const issue of issues) {
    const context: FixContext = {
      cwd,
      url,
      fullUrl,
      framework,
      htmlPath,
      htmlContent: current(htmlPath) ?? '',
      headManager,
      servedDir,
      sharedShell,
      socialImage: socialImage?.url ?? null,
      readFile: current,
    };
    const generated = await generateFixForIssue(issue, context);
    const list: (GeneratedFix | null)[] = generated === null ? [] : Array.isArray(generated) ? generated : [generated];
    // WordPress has fixes of its own for codes the generic fixer does not know.
    if (wordpress && list.length === 0) list.push(null);

    for (const candidate of list) {
      const fix = wordpress ? wordpressFix(issue, wordpress, candidate) : candidate;
      if (!fix || seenFixCodes.has(fix.issue.code)) continue;
      seenFixCodes.add(fix.issue.code);

      if (!fix.skipped) {
        const original = current(fix.file);
        let next: string | null = null;
        if (fix.before === null) {
          if (original !== null) {
            fix.skipped = true;
            fix.skipReason = `${fix.file} already exists. RankCLI does not overwrite it; edit it by hand.`;
          } else {
            next = fix.after;
          }
        } else if (original === null) {
          fix.skipped = true;
          fix.skipReason = `${fix.file} not found`;
        } else if (!original.includes(fix.before)) {
          fix.skipped = true;
          fix.skipReason = `The text this fix edits was not found in ${fix.file}`;
        } else {
          next = original.replace(fix.before, fix.after);
        }

        if (next !== null) {
          const concerns = assessReplacement(fix.file, original, next, {
            hasPerPageHeadManager: headManager.managed,
            repoFiles,
            servedRoot: servedDir,
            siteOrigin,
          }).filter((c) => BLOCKING_CONCERNS.has(c.code));
          if (concerns.length > 0) {
            fix.skipped = true;
            fix.skipReason = `Not written, the result failed a safety check: ${describeConcerns(concerns)}`;
          } else {
            contents.set(fix.file, next);
          }
        }
      }
      fixes.push(fix);
    }
  }

  return fixes;
}

/**
 * WordPress first; then the generic fix, kept only when it edits a file the repository really
 * has. index.html, public/robots.txt and public/sitemap.xml are not served by WordPress, so a
 * fix that would create one is returned skipped instead of written.
 */
function wordpressFix(issue: SEOIssue, layout: WordPressLayout, generic: GeneratedFix | null): GeneratedFix | null {
  const wp = generateWordPressFix(issue.code, issue.message, layout);
  if (wp) return wp;
  if (!generic || generic.skipped) return generic;
  if (generic.before === null || /(^|\/)index\.html$|^public\//.test(generic.file)) {
    return {
      ...generic,
      skipped: true,
      skipReason: `WordPress does not serve ${generic.file} from the repository; make this change in the theme or with the SEO plugin.`,
    };
  }
  return generic;
}

interface FixContext {
  cwd: string;
  url?: string;
  /** url, or a stand-in when none was given. */
  fullUrl: string;
  framework: FrameworkInfo;
  htmlPath: string;
  /** index.html as the fixes generated so far leave it. */
  htmlContent: string;
  headManager: { managed: boolean; manager?: string; reason?: string };
  /** Directory served at the site root, relative to cwd ('public/' or ''). */
  servedDir: string;
  /** index.html is a client-rendered shell that every route serves. */
  sharedShell: boolean;
  /** Absolute URL of a share image that exists, or null. */
  socialImage: string | null;
  /** A file's current content (after earlier fixes), null when absent. */
  readFile: (file: string) => string | null;
}

const SHELL_REASON =
  'index.html is the single-page app shell that every route serves, so a tag here would apply to every route.';

function noImageReason(servedDir: string): string {
  return `No share image found. Add a 1200x630 image at ${servedDir}og-image.png and re-run rankcli fix.`;
}

function siteOriginOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url.replace(/\/$/, '');
  }
}

/** The page's own title and description, from its tags; never made up. */
function pageText(html: string): { title: string | null; description: string | null } {
  return {
    title: titleOf(html) || metaContent(html, 'og:title') || metaContent(html, 'twitter:title') || null,
    description:
      metaContent(html, 'description') || metaContent(html, 'og:description') || metaContent(html, 'twitter:description') || null,
  };
}

function skip(
  code: string,
  message: string,
  severity: string,
  file: string,
  reason: string,
  explanation = reason,
  after = '',
): GeneratedFix {
  return { issue: { code, message, severity }, file, before: null, after, explanation, skipped: true, skipReason: reason };
}

function edit(code: string, message: string, severity: string, file: string, change: HeadEdit, explanation: string): GeneratedFix {
  return { issue: { code, message, severity }, file, before: change.before, after: change.after, explanation };
}

async function generateFixForIssue(
  issue: SEOIssue,
  context: FixContext
): Promise<GeneratedFix | GeneratedFix[] | null> {
  const { cwd, framework, fullUrl } = context;
  const siteName = new URL(fullUrl).hostname.replace('www.', '');

  switch (fixCodeFor(issue.code)) {
    case 'MISSING_TITLE':
      return generateTitleFix(context, issue.code);
    case 'MISSING_META_DESC':
      return generateMetaDescFix(context);
    case 'MISSING_CANONICAL':
      return generateCanonicalFix(context, fullUrl);
    case 'MISSING_VIEWPORT':
      return generateViewportFix(context);
    case 'MISSING_OG_TAGS':
      return generateOGFix(context, siteName, fullUrl);
    case 'MISSING_TWITTER_CARD':
      return generateTwitterFix(context, siteName);
    case 'MISSING_SCHEMA':
      return generateSchemaFix(context, siteName, fullUrl);
    case 'MISSING_ROBOTS':
      return generateRobotsFix(context, fullUrl);
    case 'MISSING_SITEMAP':
      return generateSitemapFix(context, fullUrl);
    case 'SITEMAP_NOT_IN_ROBOTS':
      return generateRobotsSitemapLineFix(context, fullUrl, true);
    case 'MISSING_H1':
      return await generateH1Fix({ cwd });
    case 'SPA_NO_META_MANAGEMENT':
      return generateSPAMetaFix(context, framework, siteName);
    case 'NO_INTERNAL_LINKS':
      return {
        issue: { code: issue.code, message: 'No internal links found', severity: 'warning' },
        file: 'src/components/Footer.tsx',
        before: null,
        after: `// Add internal navigation links to your footer or content
// Example: <Link to="/about">About</Link>`,
        explanation: 'Add internal links to help search engines discover your content',
        skipped: true,
        skipReason: 'Requires manual content updates - add links to your navigation and content',
      };
    case 'MISSING_PRECONNECT':
      return generatePreconnectFix(context);
    case 'HTML_NO_FAVICON':
      return generateFaviconFix(context);
    case 'HTML_NO_CHARSET':
      return generateCharsetFix(context);
    case 'HTML_NO_LANG':
      return generateLangFix(context);
    case 'AI_NO_LLMS_TXT':
      return generateLlmsTxtFix(context, siteName, fullUrl);
    default:
      return null;
  }
}

function generateTitleFix(context: FixContext, code: string): GeneratedFix {
  const { htmlPath, htmlContent, framework } = context;
  const message = 'Missing or weak title tag';
  const title = titleOf(htmlContent);
  if (title) {
    return skip(
      'MISSING_TITLE', message, 'critical', htmlPath,
      `The page already has a title ("${title}"). Rewording it is a copy decision, so RankCLI leaves it to you.`,
    );
  }
  const source = metaContent(htmlContent, 'og:title');
  if (framework.metaPattern !== 'html-head' || !source || code !== 'MISSING_TITLE' && code !== 'TITLE_MISSING') {
    return skip(
      'MISSING_TITLE', message, 'critical', htmlPath,
      'Add a <title> that names the product and what it does. RankCLI does not write titles it has no text for.',
    );
  }
  const change = insertAfterHeadEssentials(htmlContent, [`<title>${attr(source)}</title>`]);
  if (!change) return skip('MISSING_TITLE', message, 'critical', htmlPath, `${htmlPath} has no <head>`);
  return edit('MISSING_TITLE', 'Missing title tag', 'critical', htmlPath, change, 'Added a <title> using the page\'s og:title');
}

function generateMetaDescFix(context: FixContext): GeneratedFix {
  const { htmlPath, htmlContent, framework, headManager } = context;
  const message = 'Missing meta description';

  if (headManager.managed) {
    return skip(
      'MISSING_META_DESC', message, 'critical', htmlPath, headManager.reason ?? '',
      `Add the meta description in your per-page ${headManager.manager || framework.name} head component instead of ${htmlPath}`,
    );
  }
  if (metaContent(htmlContent, 'description')) {
    return skip('MISSING_META_DESC', message, 'critical', htmlPath, 'The page already has a meta description.');
  }
  const source = metaContent(htmlContent, 'og:description') || metaContent(htmlContent, 'twitter:description');
  if (framework.metaPattern !== 'html-head' || !source) {
    return skip(
      'MISSING_META_DESC', message, 'critical', htmlPath,
      'Write a meta description of 120 to 160 characters that says what the page offers. RankCLI does not invent page copy.',
    );
  }
  const tag = `<meta name="description" content="${attr(source)}" />`;
  const titleTag = htmlContent.match(/<title\b[^>]*>[\s\S]*?<\/title>/i)?.[0];
  const change = (titleTag && insertAfterTag(htmlContent, titleTag, [tag])) || insertBeforeHeadClose(htmlContent, [tag]);
  if (!change) return skip('MISSING_META_DESC', message, 'critical', htmlPath, `${htmlPath} has no <head>`);
  return edit('MISSING_META_DESC', message, 'critical', htmlPath, change, 'Added a meta description using the page\'s own Open Graph description');
}

function generateCanonicalFix(context: FixContext, url: string): GeneratedFix {
  const { htmlPath, htmlContent, framework, headManager, sharedShell } = context;
  const canonicalTag = `<link rel="canonical" href="${attr(url)}" />`;
  const code = 'MISSING_CANONICAL';
  const message = 'No canonical URL specified';

  if (headManager.managed) {
    return skip(
      code, message, 'warning', htmlPath, headManager.reason ?? '',
      `Set per-page canonical URLs in your ${headManager.manager || framework.name} head component instead of ${htmlPath}`,
      canonicalTag,
    );
  }

  if (/<link\b[^>]*rel=["']canonical["']/i.test(htmlContent)) {
    return skip(code, message, 'warning', htmlPath, 'Canonical tag already present');
  }

  if (sharedShell) {
    const prerender = prerenderTool(context.cwd);
    return skip(
      code, message, 'warning', htmlPath,
      prerender
        ? `${htmlPath} is the template ${prerender} renders every route from, so a canonical here would be copied into every route and mark each one a copy of the homepage. Set the canonical per route in the head tags each route renders.`
        : `${SHELL_REASON} A canonical in it would mark every route as a copy of the homepage. Set a canonical for each route instead: from a head manager such as react-helmet-async or @unhead, or by prerendering each route to its own HTML file.`,
      'Set a per-route canonical from a head manager or prerendered HTML',
    );
  }

  if (framework.metaPattern === 'html-head') {
    const change = insertBeforeHeadClose(htmlContent, [canonicalTag]);
    if (change) return edit(code, message, 'warning', htmlPath, change, 'Added a canonical URL to prevent duplicate content issues');
  }

  return skip(
    code, message, 'warning', htmlPath,
    `Requires framework-specific head update for ${framework.name}`,
    `Add canonical URL using ${framework.name} patterns`,
    canonicalTag,
  );
}

function generateViewportFix(context: FixContext): GeneratedFix {
  const { htmlPath, htmlContent, framework } = context;
  const viewportTag = '<meta name="viewport" content="width=device-width, initial-scale=1.0" />';
  const message = 'Missing viewport meta tag';

  if (/<meta\b[^>]*name=["']viewport["']/i.test(htmlContent)) {
    return skip('MISSING_VIEWPORT', message, 'critical', htmlPath, 'The page already has a viewport meta tag.');
  }
  if (framework.metaPattern === 'html-head') {
    const change = insertAfterHeadEssentials(htmlContent, [viewportTag]);
    if (change) return edit('MISSING_VIEWPORT', message, 'critical', htmlPath, change, 'Added viewport meta tag for mobile responsiveness');
  }
  return skip(
    'MISSING_VIEWPORT', message, 'critical', htmlPath,
    `Add the viewport meta tag using ${framework.name} patterns`, 'Add viewport meta tag for mobile-first indexing', viewportTag,
  );
}

/** Where to put new social tags: after the last tag of the same family, else at the end of <head>. */
function socialInsert(html: string, prefixes: string[], lines: string[]): HeadEdit | null {
  for (const prefix of prefixes) {
    const anchor = lastMetaWithPrefix(html, prefix);
    if (anchor) {
      const change = insertAfterTag(html, anchor, lines);
      if (change) return change;
    }
  }
  return insertBeforeHeadClose(html, lines);
}

function frameworkSuggestion(context: FixContext, siteName: string) {
  const { htmlContent, fullUrl, framework, socialImage } = context;
  const text = pageText(htmlContent);
  return getFrameworkSpecificFix(framework, {
    siteName,
    siteUrl: siteOriginOf(fullUrl),
    title: text.title ?? siteName,
    description: text.description ?? undefined,
    image: socialImage ?? undefined,
  });
}

function generateOGFix(context: FixContext, siteName: string, url: string): GeneratedFix {
  const { htmlPath, htmlContent, framework, headManager, sharedShell, socialImage, servedDir } = context;
  const code = 'MISSING_OG_TAGS';
  const message = 'Missing Open Graph tags';

  if (headManager.managed) {
    const fwFix = frameworkSuggestion(context, siteName);
    return {
      ...skip(
        code, message, 'warning', fwFix.file, headManager.reason ?? '',
        `Add Open Graph tags in your per-page ${headManager.manager || framework.name} head component instead of splicing static tags into ${htmlPath}`,
        fwFix.code,
      ),
    };
  }

  const text = pageText(htmlContent);
  const tags: string[] = [];
  const notes: string[] = [];
  const has = (key: string) => metaContent(htmlContent, key) !== null;

  if (!has('og:title')) {
    if (text.title) tags.push(`<meta property="og:title" content="${attr(text.title)}" />`);
    else notes.push('og:title left out: the page has no title to use.');
  }
  if (!has('og:description')) {
    if (text.description) tags.push(`<meta property="og:description" content="${attr(text.description)}" />`);
    else notes.push('og:description left out: the page has no description to use.');
  }
  if (!has('og:type')) tags.push('<meta property="og:type" content="website" />');
  if (!has('og:image')) {
    if (socialImage) tags.push(`<meta property="og:image" content="${attr(socialImage)}" />`);
    else notes.push(noImageReason(servedDir));
  }
  if (!has('og:url')) {
    if (sharedShell) notes.push(`og:url left out: ${SHELL_REASON}`);
    else tags.push(`<meta property="og:url" content="${attr(url)}" />`);
  }

  if (tags.length === 0) {
    const reason = notes.length ? notes.join(' ') : 'OG tags already exist';
    return skip(code, message, 'warning', htmlPath, reason);
  }
  const change = socialInsert(htmlContent, ['og:'], tags);
  if (!change) return skip(code, message, 'warning', htmlPath, `${htmlPath} has no <head>`);
  return edit(
    code, message, 'warning', htmlPath, change,
    [`Added ${tags.length} Open Graph tag(s) using the page's own title and description.`, ...notes].join(' '),
  );
}

function generateTwitterFix(context: FixContext, siteName: string): GeneratedFix {
  const { htmlPath, htmlContent, framework, headManager, socialImage, servedDir, url } = context;
  const code = 'MISSING_TWITTER_CARD';
  const message = 'Missing Twitter Card meta tags';

  if (headManager.managed) {
    const fwFix = frameworkSuggestion(context, siteName);
    return skip(
      code, message, 'info', fwFix.file, headManager.reason ?? '',
      `Add Twitter Card tags in your per-page ${headManager.manager || framework.name} head component instead of splicing static tags into ${htmlPath}`,
      fwFix.code,
    );
  }

  const has = (key: string) => metaContent(htmlContent, key) !== null;
  const existingImage = metaContent(htmlContent, 'twitter:image') || metaContent(htmlContent, 'og:image');
  const image = (existingImage && absoluteUrl(existingImage, url)) || socialImage;
  const title = metaContent(htmlContent, 'og:title') || titleOf(htmlContent);
  const description = metaContent(htmlContent, 'og:description') || metaContent(htmlContent, 'description');
  const tags: string[] = [];
  const notes: string[] = [];

  // Tags already on the page are the site's own choice and stay as they are; only the
  // missing ones are added, next to them.
  if (!has('twitter:card')) tags.push(`<meta name="twitter:card" content="${image ? 'summary_large_image' : 'summary'}" />`);
  if (!has('twitter:title')) {
    if (title) tags.push(`<meta name="twitter:title" content="${attr(title)}" />`);
    else notes.push('twitter:title left out: the page has no title to use.');
  }
  if (!has('twitter:description')) {
    if (description) tags.push(`<meta name="twitter:description" content="${attr(description)}" />`);
    else notes.push('twitter:description left out: the page has no description to use.');
  }
  if (!has('twitter:image')) {
    if (image) tags.push(`<meta name="twitter:image" content="${attr(image)}" />`);
    else notes.push(noImageReason(servedDir));
  }

  if (tags.length === 0) {
    return skip(code, message, 'info', htmlPath, notes.length ? notes.join(' ') : 'Twitter Card tags already exist');
  }
  const change = socialInsert(htmlContent, ['twitter:', 'og:'], tags);
  if (!change) return skip(code, message, 'info', htmlPath, `${htmlPath} has no <head>`);
  return edit(
    code, message, 'info', htmlPath, change,
    [`Added ${tags.length} Twitter Card tag(s) using the page's own title and description; existing tags are unchanged.`, ...notes].join(' '),
  );
}

function generateSchemaFix(context: FixContext, siteName: string, url: string): GeneratedFix {
  const { htmlPath, htmlContent, framework, headManager, sharedShell } = context;
  const code = 'MISSING_SCHEMA';
  const message = 'No JSON-LD structured data found';

  // Shared with the deterministic fixer via pageSchemaGraph so both paths emit the same
  // thing (rankcli #20). The Organization matters: NO_ORGANIZATION_SCHEMA and
  // NO_ENTITY_SCHEMA are dispatched here, and neither is satisfied by a WebSite or
  // WebPage alone.
  const text = pageText(htmlContent);
  const origin = siteOriginOf(url);
  const graph = pageSchemaGraph({
    siteName,
    siteUrl: origin,
    // A shell serves every route, so it can only describe the site, not one page.
    pageUrl: sharedShell ? origin : url,
    pageTitle: titleOf(htmlContent),
    description: text.description,
  });
  const types = graph.map(node => node['@type']).join(' + ');
  const json = JSON.stringify(graph, null, 2).split('\n');

  if (headManager.managed) {
    return skip(
      code, message, 'warning', htmlPath, headManager.reason ?? '',
      `Emit ${types} JSON-LD from your per-page ${headManager.manager || framework.name} head component instead of splicing static JSON-LD into ${htmlPath}`,
      ['<script type="application/ld+json">', ...json, '</script>'].join('\n'),
    );
  }
  if (htmlContent.includes('application/ld+json')) {
    return skip(code, message, 'warning', htmlPath, 'The page already has JSON-LD. Merging structured data is left to you.');
  }

  const step = headChildIndent(htmlContent).includes('\t') ? '\t' : '  ';
  const change = insertBeforeHeadClose(htmlContent, [
    '<script type="application/ld+json">',
    ...json.map((line) => `${step}${line}`),
    '</script>',
  ]);
  if (!change) return skip(code, message, 'warning', htmlPath, `${htmlPath} has no <head>`);
  return edit(code, message, 'warning', htmlPath, change, `Added ${types} JSON-LD built from the page's own title and description`);
}

function generateRobotsFix(context: FixContext, url: string): GeneratedFix {
  const file = `${context.servedDir}robots.txt`;
  const origin = siteOriginOf(url);
  if (context.readFile(file) !== null) {
    return skip(
      'MISSING_ROBOTS', 'robots.txt needs attention', 'warning', file,
      `${file} already exists. RankCLI does not overwrite it; fix the rules the audit names by hand.`,
    );
  }
  const robotsTxt = `# robots.txt for ${new URL(url).hostname}
User-agent: *
Allow: /

# Sitemap
Sitemap: ${origin}/sitemap.xml
`;

  return {
    issue: { code: 'MISSING_ROBOTS', message: 'No robots.txt file found', severity: 'warning' },
    file,
    before: null,
    after: robotsTxt,
    explanation: 'Created robots.txt to provide crawling instructions to search engines',
  };
}

/** Add a Sitemap: line to an existing robots.txt that has none. */
function generateRobotsSitemapLineFix(context: FixContext, url: string, standalone: boolean): GeneratedFix | null {
  const file = `${context.servedDir}robots.txt`;
  const robots = context.readFile(file);
  const code = 'SITEMAP_NOT_IN_ROBOTS';
  const message = 'robots.txt does not list the sitemap';
  if (robots === null) {
    return standalone ? skip(code, message, 'info', file, `${file} does not exist yet.`) : null;
  }
  if (/^\s*sitemap\s*:/im.test(robots)) {
    return standalone ? skip(code, message, 'info', file, `${file} already has a Sitemap line.`) : null;
  }
  const line = `Sitemap: ${siteOriginOf(url)}/sitemap.xml`;
  const trimmed = robots.replace(/\s+$/, '');
  return {
    issue: { code, message, severity: 'info' },
    file,
    before: robots,
    after: `${trimmed}${trimmed ? '\n\n' : ''}${line}\n`,
    explanation: `Added "${line}" to ${file} so crawlers find the sitemap`,
  };
}

function generateSitemapFix(context: FixContext, url: string): GeneratedFix[] {
  const file = `${context.servedDir}sitemap.xml`;
  const code = 'MISSING_SITEMAP';
  const message = 'No sitemap.xml found';
  if (context.readFile(file) !== null) {
    return [skip(code, message, 'warning', file, `${file} already exists. RankCLI does not overwrite it.`)];
  }
  const origin = siteOriginOf(url);
  const routes = discoverStaticRoutes(context.cwd);
  const today = new Date().toISOString().split('T')[0];
  const entries = routes
    .map((route) => `  <url>
    <loc>${route === '/' ? `${origin}/` : `${origin}${route}`}</loc>
    <lastmod>${today}</lastmod>
  </url>`)
    .join('\n');
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries}
</urlset>
`;

  const fixes: GeneratedFix[] = [{
    issue: { code, message, severity: 'warning' },
    file,
    before: null,
    after: sitemap,
    explanation: routes.length > 1
      ? `Created sitemap.xml with ${routes.length} public routes found in the app's router. It leaves out routes with parameters and every login, signup or account page.`
      : 'Created sitemap.xml with the homepage. Add your other public pages to it.',
  }];
  const robotsLine = generateRobotsSitemapLineFix(context, url, false);
  if (robotsLine) fixes.push(robotsLine);
  return fixes;
}

function generateSPAMetaFix(context: FixContext, framework: FrameworkInfo, siteName: string): GeneratedFix {
  const { cwd, headManager } = context;
  const code = 'SPA_NO_META_MANAGEMENT';
  const message = 'SPA without dynamic meta tag management';
  const generatedCode = frameworkSuggestion(context, siteName);
  const prerender = prerenderTool(cwd);
  const install = generatedCode.installCommands?.join(' && ');

  if (headManager.managed) {
    return skip(
      code, message, 'warning', generatedCode.file,
      `The project already uses ${headManager.manager} for per-page tags.${prerender ? '' : ' Crawlers that do not run JavaScript still see only index.html; prerendering each route fixes that.'}`,
    );
  }

  const missing = missingImports(generatedCode.code, readPackageDeps(cwd));
  if (missing.length > 0) {
    return skip(
      code, message, 'warning', generatedCode.file,
      `Not written: ${generatedCode.file} would import ${missing.join(', ')}, which package.json does not list, so it would not compile. Install it first${install ? ` (${install})` : ''}, then re-run rankcli fix.`,
      generatedCode.explanation,
      generatedCode.code,
    );
  }

  return {
    issue: { code, message, severity: 'warning' },
    file: generatedCode.file,
    before: null,
    after: generatedCode.code,
    explanation: generatedCode.explanation,
  };
}

function generatePreconnectFix(context: FixContext): GeneratedFix {
  const { htmlPath, htmlContent, url } = context;
  const code = 'MISSING_PRECONNECT';
  const message = 'Missing preconnect hints';
  const hinted = hintedOrigins(htmlContent);
  const origins = thirdPartyOrigins(htmlContent, url ? siteOriginOf(url) : undefined).filter((o) => !hinted.has(o));

  if (origins.length === 0) {
    return skip(code, message, 'info', htmlPath, `Every third-party origin ${htmlPath} loads from already has a preconnect hint.`);
  }
  const change = insertAfterHeadEssentials(htmlContent, origins.map(preconnectTag));
  if (!change) return skip(code, message, 'info', htmlPath, `${htmlPath} has no <head>`);
  return edit(code, message, 'info', htmlPath, change, `Added preconnect hints for ${origins.join(', ')}`);
}

function generateFaviconFix(context: FixContext): GeneratedFix {
  const { htmlPath, htmlContent, servedDir, readFile, cwd } = context;
  const code = 'HTML_NO_FAVICON';
  const message = 'Missing favicon';
  const exists = (name: string) => readFile(`${servedDir}${name}`) !== null || existsSync(join(cwd, servedDir, name));
  const tags: string[] = [];
  if (!/<link\b[^>]*rel=["'](?:shortcut )?icon["']/i.test(htmlContent)) {
    if (exists('favicon.svg')) tags.push('<link rel="icon" type="image/svg+xml" href="/favicon.svg" />');
    else if (exists('favicon.ico')) tags.push('<link rel="icon" href="/favicon.ico" sizes="any" />');
    else if (exists('favicon.png')) tags.push('<link rel="icon" type="image/png" href="/favicon.png" />');
  }
  if (!/<link\b[^>]*rel=["']apple-touch-icon["']/i.test(htmlContent) && exists('apple-touch-icon.png')) {
    tags.push('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />');
  }
  if (tags.length === 0) {
    return skip(
      code, message, 'info', htmlPath,
      `No icon file to link. Add ${servedDir}favicon.svg (or favicon.ico) and ${servedDir}apple-touch-icon.png (180x180), then re-run rankcli fix.`,
    );
  }
  const change = insertBeforeHeadClose(htmlContent, tags);
  if (!change) return skip(code, message, 'info', htmlPath, `${htmlPath} has no <head>`);
  return edit(code, message, 'info', htmlPath, change, 'Linked the icon files already in the served directory');
}

function generateCharsetFix(context: FixContext): GeneratedFix {
  const { htmlPath, htmlContent } = context;

  if (/<meta\b[^>]*charset/i.test(htmlContent)) {
    return skip('HTML_NO_CHARSET', 'Missing charset', 'warning', htmlPath, 'Charset already defined', 'Charset is already present');
  }
  const open = htmlContent.match(/<head\b[^>]*>/i)?.[0];
  const change = open ? insertAfterTag(htmlContent, open, ['<meta charset="UTF-8" />']) : null;
  if (!change) return skip('HTML_NO_CHARSET', 'Missing charset declaration', 'warning', htmlPath, `${htmlPath} has no <head>`);
  return edit('HTML_NO_CHARSET', 'Missing charset declaration', 'warning', htmlPath, change, 'Added UTF-8 charset declaration as first element in head');
}

function generateLangFix(context: FixContext): GeneratedFix {
  const { htmlPath, htmlContent } = context;
  const htmlTag = htmlContent.match(/<html\b[^>]*>/i)?.[0];
  if (!htmlTag || /\blang\s*=/i.test(htmlTag)) {
    return skip('HTML_NO_LANG', 'Missing lang attribute', 'warning', htmlPath, htmlTag ? 'The <html> tag already has a lang attribute.' : `${htmlPath} has no <html> tag`);
  }
  return {
    issue: { code: 'HTML_NO_LANG', message: 'Missing lang attribute', severity: 'warning' },
    file: htmlPath,
    before: htmlTag,
    after: htmlTag.replace(/^<html\b/i, '<html lang="en"'),
    explanation: 'Added lang="en" to the <html> tag. Change it if the site is not in English.',
  };
}

function generateLlmsTxtFix(context: FixContext, siteName: string, url: string): GeneratedFix {
  const file = `${context.servedDir}llms.txt`;
  const code = 'AI_NO_LLMS_TXT';
  const message = 'No llms.txt file for AI crawlers';
  if (context.readFile(file) !== null) {
    return skip(code, message, 'info', file, `${file} already exists. RankCLI does not overwrite it.`);
  }
  const origin = siteOriginOf(url);
  const pages = discoverStaticRoutes(context.cwd).map((route) => (route === '/' ? `${origin}/` : `${origin}${route}`));
  const description = pageText(context.htmlContent).description;
  return {
    issue: { code, message, severity: 'info' },
    file,
    before: null,
    after: llmsTxt(siteName, origin, description, pages),
    explanation: 'Created llms.txt from the page\'s own description and the public routes in the app\'s router. Add a line on what each page covers.',
  };
}

// Apply fixes to the codebase
export async function applyFixes(
  fixes: GeneratedFix[],
  options: { cwd: string; dryRun?: boolean }
): Promise<{ applied: GeneratedFix[]; skipped: GeneratedFix[] }> {
  const { cwd, dryRun = false } = options;
  const applied: GeneratedFix[] = [];
  const skipped: GeneratedFix[] = [];

  for (const fix of fixes) {
    if (fix.skipped) {
      skipped.push(fix);
      continue;
    }

    try {
      const filePath = join(cwd, fix.file);

      if (dryRun) {
        applied.push({ ...fix, applied: false });
        continue;
      }

      if (fix.before === null && existsSync(filePath)) {
        // A fix that creates a file never replaces one: robots.txt, sitemap.xml and
        // components are the site's own once they exist.
        skipped.push({ ...fix, skipped: true, skipReason: `${fix.file} already exists` });
      } else if (fix.before === null) {
        // Create new file
        const dir = join(cwd, fix.file.split('/').slice(0, -1).join('/'));
        if (dir !== cwd && !existsSync(dir)) {
          const { mkdirSync } = await import('fs');
          mkdirSync(dir, { recursive: true });
        }
        writeFileSync(filePath, fix.after, 'utf-8');
        applied.push({ ...fix, applied: true });
      } else if (existsSync(filePath)) {
        // Modify existing file
        let content = readFileSync(filePath, 'utf-8');
        if (content.includes(fix.before)) {
          content = content.replace(fix.before, fix.after);
          writeFileSync(filePath, content, 'utf-8');
          applied.push({ ...fix, applied: true });
        } else {
          skipped.push({ ...fix, skipped: true, skipReason: 'Pattern not found in file' });
        }
      } else {
        skipped.push({ ...fix, skipped: true, skipReason: 'File not found' });
      }
    } catch (error) {
      skipped.push({
        ...fix,
        skipped: true,
        skipReason: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  return { applied, skipped };
}
