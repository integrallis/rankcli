/**
 * WordPress-specific checks.
 *
 * The recipe in frameworks/recipes/wordpress.yaml covers what the home page HTML shows. These
 * are the WordPress problems you only see by asking the site: the REST API listing usernames,
 * attachment pages left indexable, an SEO plugin's sitemap that no longer answers, two sitemap
 * generators running at once. Each one is a default or a leftover setting that site owners do
 * not know about, and each has a one-setting fix in Yoast, Rank Math or core.
 *
 * Only run on a site detected as WordPress, and only on the audit root: these are site-wide
 * facts, and asking them once per audited page would multiply the requests for no new answer.
 */

import { httpGet, looksLikeHtmlFallback, type HttpResponse } from '../../utils/http.js';
import type { AuditIssue, IssueCategory } from '../types.js';
import { loadRecipe, type FrameworkCheck } from '../../frameworks/suggestion-engine.js';

export interface WordPressData {
  seoPlugin: SeoPlugin | null;
  plainPermalinks: boolean;
  usersExposed: boolean | null;
  xmlrpcEnabled: boolean | null;
  attachmentPageIndexable: boolean | null;
  pluginSitemapOk: boolean | null;
  coreSitemapAlsoServed: boolean | null;
}

export type SeoPlugin = 'yoast' | 'rank-math' | 'aioseo' | 'seopress' | 'the-seo-framework' | 'slim-seo' | 'squirrly';

// What each plugin prints into every page it handles. A comment or a schema class, never a
// script path alone: an inactive plugin can leave assets behind, and caching plugins strip
// comments, which is why each has a second marker.
const SEO_PLUGIN_MARKERS: Array<{ plugin: SeoPlugin; patterns: RegExp[] }> = [
  { plugin: 'yoast', patterns: [/optimized with the Yoast SEO/i, /class=["']yoast-schema-graph/i] },
  { plugin: 'rank-math', patterns: [/Search Engine Optimization by Rank Math/i, /class=["']rank-math-schema/i] },
  { plugin: 'aioseo', patterns: [/All in One SEO/i, /class=["']aioseo-schema/i] },
  { plugin: 'seopress', patterns: [/name=["']generator["'][^>]*SEOPress/i, /<!--[^>]*SEOPress/i] },
  { plugin: 'the-seo-framework', patterns: [/The SEO Framework by Sybre Waaijer/i, /<!--\s*The SEO Framework/i] },
  { plugin: 'slim-seo', patterns: [/Slim SEO/] },
  { plugin: 'squirrly', patterns: [/Squirrly SEO/i] },
];

export function detectSeoPlugin(html: string): SeoPlugin | null {
  for (const { plugin, patterns } of SEO_PLUGIN_MARKERS) {
    if (patterns.some((p) => p.test(html))) return plugin;
  }
  return null;
}

const PLUGIN_NAMES: Record<SeoPlugin, string> = {
  yoast: 'Yoast SEO',
  'rank-math': 'Rank Math',
  aioseo: 'All in One SEO',
  seopress: 'SEOPress',
  'the-seo-framework': 'The SEO Framework',
  'slim-seo': 'Slim SEO',
  squirrly: 'Squirrly SEO',
};

/**
 * Same-site links that use WordPress's plain permalinks (?p=123, ?page_id=45). The
 * <link rel="shortlink"> every WordPress page prints is ?p= on purpose and is not counted;
 * only links people and crawlers follow are.
 */
export function plainPermalinkLinks(html: string, url: string): string[] {
  const origin = new URL(url).origin;
  const found = new Set<string>();
  const anchor = /<a\b[^>]*\bhref=["']([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = anchor.exec(html)) !== null) {
    let href: URL;
    try {
      href = new URL(m[1].replace(/&amp;/g, '&'), url);
    } catch {
      continue;
    }
    if (href.origin !== origin) continue;
    if (/^\/(index\.php)?$/.test(href.pathname) && /(?:^|&)(p|page_id)=\d+(?:&|$)/.test(href.search.slice(1))) {
      found.add(href.href);
    }
  }
  return [...found];
}

async function get(url: string, maxRedirects = 5): Promise<HttpResponse<unknown> | null> {
  try {
    return await httpGet<unknown>(url, {
      timeout: 10000,
      maxRedirects,
      maxBytes: 200_000,
      validateStatus: () => true,
    });
  } catch {
    return null;
  }
}

const isXmlSitemap = (r: HttpResponse<unknown> | null): boolean =>
  !!r && r.status === 200 && typeof r.data === 'string' &&
  !looksLikeHtmlFallback(r.data, r.headers['content-type']) &&
  /<(urlset|sitemapindex)\b/i.test(r.data);

/** WordPress core's own sitemap index, answered at /wp-sitemap.xml without a redirect. */
function isCoreSitemap(r: HttpResponse<unknown> | null, origin: string): boolean {
  if (!isXmlSitemap(r)) return false;
  let path = '';
  try { path = new URL(r!.url ?? `${origin}/wp-sitemap.xml`).pathname; } catch { return false; }
  return path === '/wp-sitemap.xml' && /wp-sitemap-/.test(r!.data as string);
}

const hasNoindex = (r: HttpResponse<unknown>): boolean =>
  /noindex/i.test(r.headers['x-robots-tag'] ?? '') ||
  (typeof r.data === 'string' && /<meta[^>]+name=["']robots["'][^>]*content=["'][^"']*noindex/i.test(r.data));

/** A REST user list that names accounts: an array of objects carrying a slug. */
function listsUsers(r: HttpResponse<unknown> | null): number {
  if (!r || r.status !== 200) return 0;
  let data = r.data;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { return 0; }
  }
  if (!Array.isArray(data)) return 0;
  return data.filter((u) => u && typeof u === 'object' && typeof (u as { slug?: unknown }).slug === 'string').length;
}

/**
 * An issue whose title, severity and fix come from the WordPress recipe, so the /seo/wordpress
 * page and the auto-fix prompt say what the audit says. The description is this site's facts.
 */
function fromRecipe(
  checks: FrameworkCheck[],
  code: string,
  category: IssueCategory,
  site: Pick<AuditIssue, 'description' | 'impact' | 'affectedUrls' | 'details'>,
): AuditIssue | null {
  const check = checks.find((c) => c.code === code);
  if (!check) return null;
  return { code, severity: check.severity, category, title: check.title, howToFix: check.howToFix.trim(), ...site };
}

/**
 * Whether a broken sitemap_index.xml matters: robots.txt names it, or the site has no other
 * sitemap (robots.txt's Sitemap lines, then /sitemap.xml).
 */
async function pluginSitemapStillNeeded(origin: string): Promise<boolean> {
  const robots = await get(`${origin}/robots.txt`);
  const declared = robots && robots.status === 200 && typeof robots.data === 'string' &&
    !looksLikeHtmlFallback(robots.data, robots.headers['content-type'])
    ? [...robots.data.matchAll(/^\s*sitemap\s*:\s*(\S+)/gim)].map((m) => m[1])
    : [];
  if (declared.some((u) => /\/sitemap_index\.xml$/i.test(u))) return true;
  for (const u of declared.slice(0, 3)) {
    if (isXmlSitemap(await get(u))) return false;
  }
  return !isXmlSitemap(await get(`${origin}/sitemap.xml`));
}

export async function analyzeWordPress(
  html: string,
  url: string,
  options: { network?: boolean } = {},
): Promise<{ issues: AuditIssue[]; data: WordPressData }> {
  const issues: AuditIssue[] = [];
  const checks = (await loadRecipe('wordpress'))?.checks ?? [];
  const add = (code: string, category: IssueCategory, site: Parameters<typeof fromRecipe>[3]) => {
    const issue = fromRecipe(checks, code, category, site);
    if (issue) issues.push(issue);
  };
  const origin = new URL(url).origin;
  const seoPlugin = detectSeoPlugin(html);
  const data: WordPressData = {
    seoPlugin,
    plainPermalinks: false,
    usersExposed: null,
    xmlrpcEnabled: null,
    attachmentPageIndexable: null,
    pluginSitemapOk: null,
    coreSitemapAlsoServed: null,
  };

  const plain = plainPermalinkLinks(html, url);
  if (plain.length >= 2) {
    data.plainPermalinks = true;
    const first = new URL(plain[0]);
    add('WP_PLAIN_PERMALINKS', 'crawlability', {
      description: `${plain.length} links on this page point at URLs like ${first.pathname}${first.search}. That is WordPress's "Plain" permalink setting: every URL is the same path with an ID in the query string, so neither people nor search engines can tell from the address what a page is about.`,
      impact: 'Query-string URLs carry no words, are easy to duplicate with extra parameters, and changing them later means redirecting every one.',
      affectedUrls: plain.slice(0, 10),
    });
  }

  if (options.network === false) return { issues, data };

  const [users, xmlrpc, media, sitemapIndex, coreSitemap] = await Promise.all([
    get(`${origin}/wp-json/wp/v2/users`),
    get(`${origin}/xmlrpc.php`, 0),
    get(`${origin}/wp-json/wp/v2/media?per_page=1&_fields=link,source_url`),
    seoPlugin === 'yoast' || seoPlugin === 'rank-math' ? get(`${origin}/sitemap_index.xml`) : Promise.resolve(null),
    get(`${origin}/wp-sitemap.xml`),
  ]);

  // ----- usernames through the REST API -----
  const userCount = listsUsers(users);
  data.usersExposed = users ? userCount > 0 : null;
  if (userCount > 0) {
    add('WP_USERS_EXPOSED', 'security', {
      description: `${origin}/wp-json/wp/v2/users answers anyone with ${userCount} account${userCount === 1 ? '' : 's'} and each one's login slug. That is core's default for every user who has published a post.`,
      impact: 'A list of valid usernames is half of a password-guessing attack, and it is the first thing automated WordPress scanners fetch.',
      affectedUrls: [`${origin}/wp-json/wp/v2/users`],
      details: { userCount },
    });
  }

  // ----- XML-RPC -----
  const xmlrpcOn = !!xmlrpc && (xmlrpc.status === 405 || xmlrpc.status === 200) &&
    typeof xmlrpc.data === 'string' && /XML-RPC server accepts POST requests only/i.test(xmlrpc.data);
  data.xmlrpcEnabled = xmlrpc ? xmlrpcOn : null;
  if (xmlrpcOn) {
    add('WP_XMLRPC_ENABLED', 'security', {
      description: `${origin}/xmlrpc.php accepts requests. Few sites still use XML-RPC (Jetpack and some old publishing apps), and it lets a client try many passwords in one request.`,
      impact: 'A common target for password-guessing and pingback abuse. Blocking it costs nothing unless you use Jetpack or an old publishing client.',
      affectedUrls: [`${origin}/xmlrpc.php`],
    });
  }

  // ----- attachment pages -----
  let attachmentLink: string | null = null;
  if (media && media.status === 200) {
    let list = media.data;
    if (typeof list === 'string') {
      try { list = JSON.parse(list); } catch { list = null; }
    }
    if (Array.isArray(list) && list[0] && typeof list[0].link === 'string') {
      const item = list[0] as { link: string; source_url?: string };
      if (item.link !== item.source_url) attachmentLink = item.link;
    }
  }
  if (attachmentLink) {
    let sameSite = false;
    try { sameSite = new URL(attachmentLink).origin === origin; } catch { /* not a URL */ }
    // Not following redirects: a redirect to the file is the fix, so it must not count as a page.
    const page = sameSite ? await get(attachmentLink, 0) : null;
    const indexable = !!page && page.status === 200 && typeof page.data === 'string' &&
      looksLikeHtmlFallback(page.data, page.headers['content-type']) && !hasNoindex(page);
    data.attachmentPageIndexable = page ? indexable : null;
    if (indexable) {
      add('WP_ATTACHMENT_PAGES_INDEXABLE', 'indexability', {
        description: `Every image or file uploaded to WordPress gets its own page, like ${attachmentLink}, holding the file and little else. On this site those pages answer 200 and do not ask to be left out of search.`,
        impact: 'One thin page per upload, often thousands, competing with the posts the files belong to and spending crawl budget on pages nobody should land on.',
        affectedUrls: [attachmentLink],
      });
    }
  }

  // ----- sitemaps -----
  if (seoPlugin === 'yoast' || seoPlugin === 'rank-math') {
    const name = PLUGIN_NAMES[seoPlugin];
    data.pluginSitemapOk = isXmlSitemap(sitemapIndex);
    // A 404 here is usually a deliberate choice: in the 2026-12 study of 661 WordPress sites,
    // 27 of the 33 Yoast or Rank Math sites without a working sitemap_index.xml had turned the
    // plugin's sitemap off and served another one. So it is a finding when robots.txt still
    // points crawlers at sitemap_index.xml, or when no sitemap answers anywhere.
    if (!data.pluginSitemapOk && !isXmlSitemap(coreSitemap) && await pluginSitemapStillNeeded(origin)) {
      const html404 = !!sitemapIndex && typeof sitemapIndex.data === 'string' &&
        looksLikeHtmlFallback(sitemapIndex.data, sitemapIndex.headers['content-type']);
      add('WP_SEO_PLUGIN_SITEMAP_BROKEN', 'crawlability', {
        description: `${name} serves its sitemap at ${origin}/sitemap_index.xml, and that address ${sitemapIndex ? `answers ${sitemapIndex.status}${html404 ? ' with an HTML page' : ''}` : 'did not answer'} instead of a sitemap. Core's /wp-sitemap.xml does not answer with one either, because ${name} turns it off.`,
        impact: 'Search engines that read the sitemap from robots.txt or Search Console get nothing, so new and updated posts are found more slowly.',
        affectedUrls: [`${origin}/sitemap_index.xml`],
        details: { plugin: seoPlugin },
      });
    }
    // Both plugins turn core's sitemap off (Yoast redirects it to its own). It counts as live
    // only when /wp-sitemap.xml answers on its own address with core's own index: a redirect to
    // another sitemap (techcrunch.com sends it to a /sitemap.xml it lists in robots.txt) is a
    // site choosing one sitemap, which is the fix, not the problem.
    data.coreSitemapAlsoServed = !!data.pluginSitemapOk && isCoreSitemap(coreSitemap, origin);
    if (data.coreSitemapAlsoServed) {
      add('WP_DUPLICATE_SITEMAPS', 'crawlability', {
        description: `Both ${origin}/sitemap_index.xml (${name}) and ${origin}/wp-sitemap.xml (WordPress core) answer with a sitemap. ${name} normally switches core's off, so something turned it back on.`,
        impact: 'Two lists of the same site that can disagree: core lists pages the SEO plugin set to noindex, so search engines are asked to crawl pages you excluded.',
        affectedUrls: [`${origin}/wp-sitemap.xml`, `${origin}/sitemap_index.xml`],
        details: { plugin: seoPlugin },
      });
    }
  }

  return { issues, data };
}
