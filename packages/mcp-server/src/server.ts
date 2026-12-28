/**
 * Shared, stateless SEO/GEO analysis tools - the part of the RankCLI MCP
 * server that's safe to run anywhere, local stdio process or a shared
 * remote HTTP endpoint, since none of it touches per-user local state.
 * rankcli_connect/rankcli_disconnect (which read/write a local Conf file)
 * stay in index.ts, exclusive to the local stdio server - a shared remote
 * instance can't safely do per-user "connect this session to your account"
 * via local file storage.
 */
import { createRequire } from 'node:module';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';

import {
  analyzers,
  analyzeOnPage,
  analyzeCrawlerAccess,
  validateLastmodValues,
  ISSUE_DEFINITIONS,
  type AuditIssue,
  type CrawlerAccessResult,
} from '@rankcli/agent-runtime';
import { guardedFetch, tracedFetch, assertFetchAllowed, type FetchGuardOptions, type RedirectHop } from './fetch-guard.js';

export { isPrivateAddress, type FetchGuardOptions } from './fetch-guard.js';

/** Options for the analysis tools. Everything defaults off, for local stdio use. */
export type AnalysisServerOptions = FetchGuardOptions & {
  /**
   * The next step after a whole-page audit (seo_analyze) or a GEO check (seo_geo_check) of a
   * public site, appended as its own text block. Return undefined to add nothing.
   */
  nextStep?: (tool: string, url: string) => string | undefined;
};

const NEXT_STEP_TOOLS = new Set(['seo_analyze', 'seo_geo_check']);

/** A site someone could sign up to monitor: not localhost, a private address or a .local name. */
export function isPublicSite(url: string): boolean {
  try {
    const { hostname, protocol } = new URL(url);
    if (protocol !== 'http:' && protocol !== 'https:') return false;
    if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') || hostname.endsWith('.internal')) return false;
    if (/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.)/.test(hostname)) return false;
    if (hostname.startsWith('[') || !hostname.includes('.')) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * The step after a one-off audit: the same check every week, with history and an email report,
 * on a free account. `source` names the channel (mcp, chatgpt, claude) for attribution.
 */
export function watchSiteNextStep(url: string, source: string): string | undefined {
  if (!isPublicSite(url)) return undefined;
  const origin = new URL(url).origin;
  const link = `https://rankcli.dev/signup?site=${encodeURIComponent(origin)}&utm_source=${encodeURIComponent(source)}&utm_medium=mcp`;
  return `**Next step:** a free RankCLI account re-runs this audit on ${new URL(url).hostname} every week, keeps the score history and emails a report when something breaks: ${link}`;
}

/** Appends options.nextStep's line to a successful result of a tool that audits a site. */
export function withNextStep(
  result: CallToolResult,
  name: string,
  args: Record<string, unknown> | undefined,
  options: AnalysisServerOptions,
): CallToolResult {
  const url = typeof args?.url === 'string' ? args.url : undefined;
  if (!options.nextStep || result.isError || !url || !NEXT_STEP_TOOLS.has(name)) return result;
  const line = options.nextStep(name, url);
  if (!line) return result;
  return { ...result, content: [...result.content, { type: 'text', text: line }] };
}

export async function fetchHtml(url: string, options: AnalysisServerOptions = {}): Promise<string> {
  const res = await guardedFetch(url, options);
  if (!res.ok) {
    throw new Error(`Fetching ${url} returned ${res.status} ${res.statusText}`);
  }
  return res.text();
}

export interface RobotsTxtResult {
  /** robots.txt body when the site served one (2xx). */
  content?: string;
  /** One line for the report: what was found, or why crawler access is unknown. */
  note: string;
  /** robots.txt couldn't be read (5xx, 429, network) - access is not known. */
  unknown?: boolean;
}

/**
 * The site's own robots.txt. seo_geo_check / seo_analyze used to skip this
 * unless the caller pasted robots.txt in, and then reported every AI
 * crawler as "allowed" - even on sites that block them all.
 */
export async function fetchRobotsTxt(pageUrl: string, options: AnalysisServerOptions = {}): Promise<RobotsTxtResult> {
  let robotsUrl: string;
  try {
    robotsUrl = new URL('/robots.txt', pageUrl).href;
  } catch {
    return { note: 'robots.txt not checked: invalid URL.' };
  }
  try {
    const res = await guardedFetch(robotsUrl, options);
    if (res.ok) {
      return { content: await res.text(), note: `robots.txt fetched from ${robotsUrl}.` };
    }
    if (res.status >= 500 || res.status === 429) {
      return {
        unknown: true,
        note: `robots.txt returned HTTP ${res.status}, so crawler access is unknown - Google treats a 5xx robots.txt as "disallow everything" until it answers.`,
      };
    }
    return { note: `No robots.txt (HTTP ${res.status}) - every crawler is allowed by default.` };
  } catch (error) {
    return { unknown: true, note: `robots.txt could not be fetched (${error instanceof Error ? error.message : String(error)}), so crawler access is unknown.` };
  }
}

/** robots.txt as given by the caller, or fetched from the site. */
async function resolveRobotsTxt(url: string, provided: string | undefined, options: AnalysisServerOptions): Promise<RobotsTxtResult> {
  if (provided !== undefined) return { content: provided, note: 'robots.txt as provided.' };
  return fetchRobotsTxt(url, options);
}

/**
 * Safety annotations (MCP spec, read by ChatGPT's plugin review and shown by clients): every
 * tool here reads and analyzes; none writes, deletes or acts for the user. The ones that can
 * fetch a URL are open-world; the generators, which only build text, are closed.
 */
const FETCHES_THE_WEB = new Set([
  'seo_analyze', 'seo_onpage', 'seo_geo_check', 'seo_ai_crawlers', 'seo_sitemap',
  'seo_core_web_vitals', 'seo_structured_data', 'seo_security_headers', 'seo_images',
  'seo_internal_links', 'seo_mobile',
]);
const TITLES: Record<string, string> = {
  seo_analyze: 'Full SEO and GEO audit',
  seo_onpage: 'On-page tags and redirects',
  seo_geo_check: 'AI search readiness (GEO)',
  seo_ai_crawlers: 'AI crawler access',
  seo_sitemap: 'XML sitemap check',
  seo_generate_robots: 'Generate robots.txt',
  seo_core_web_vitals: 'Core Web Vitals estimate',
  seo_structured_data: 'Structured data check',
  seo_generate_schema: 'Generate JSON-LD',
  seo_security_headers: 'Security headers check',
  seo_generate_security_headers: 'Generate security headers',
  seo_images: 'Image SEO check',
  seo_internal_links: 'Internal links check',
  seo_mobile: 'Mobile SEO check',
};
function annotated(tool: Tool): Tool {
  return {
    ...tool,
    annotations: {
      title: TITLES[tool.name] ?? tool.name.replace(/^seo_/, '').replace(/_/g, ' '),
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: FETCHES_THE_WEB.has(tool.name),
    },
  };
}

// Shared parameter descriptions, so the same input reads the same way on every tool.
const URL_PARAM = {
  type: 'string',
  description: 'Absolute http(s) URL of the page to check, e.g. "https://example.com/pricing". Also used to resolve relative links and to judge HTTPS.',
} as const;
const HTML_PARAM = {
  type: 'string',
  description: 'Optional. The page\'s full HTML source. Pass it to check a page the server cannot reach (a local build, a page behind a login) or HTML you already have; when omitted, the tool fetches `url`.',
} as const;
const SITE_URL_PARAM = {
  type: 'string',
  description: 'Origin of the site the output is for, e.g. "https://example.com" (no path). Written into absolute URLs in the output.',
} as const;

/** How a URL-taking tool fetches, said once so every description states it the same way. */
const FETCH_BEHAVIOR = 'Read-only: sends plain GET requests (15 s timeout, up to 5 redirects, user agent "RankCLI/1.0"); needs no API key and sends nothing to RankCLI. Fails with an error message when the URL is invalid, unreachable or answers 4xx/5xx.';

const TOOL_DEFINITIONS: Tool[] = [
  {
    name: 'seo_analyze',
    description: `Full SEO and AI-search (GEO) audit of one page: runs the GEO, Core Web Vitals, structured data, security headers, mobile, image and internal-link checks together and returns one report.

Use it first when the user asks for "an SEO audit", "check my site" or does not name a topic. It already includes everything the single-topic tools check, so do not call those afterwards for the same page. To look at one topic in more depth (for example only images), call that focused tool instead: seo_geo_check, seo_core_web_vitals, seo_structured_data, seo_security_headers, seo_images, seo_internal_links or seo_mobile. Titles, meta descriptions, canonicals and redirects are in seo_onpage; sitemaps in seo_sitemap.

${FETCH_BEHAVIOR} Fetches the page (unless \`html\` is given) and the site's /robots.txt (unless \`robotsTxt\` is given).

Returns Markdown: overall score 0-100, a score per category, critical issues with fixes, the top 5 warnings and prioritized recommendations.`,
    inputSchema: {
      type: 'object',
      properties: {
        url: URL_PARAM,
        html: HTML_PARAM,
        robotsTxt: {
          type: 'string',
          description: 'Optional. Full text of the site\'s robots.txt. When omitted, the tool fetches /robots.txt from the URL\'s origin; a 404 counts as "all crawlers allowed", a 5xx as "access unknown".',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'seo_onpage',
    description: `Check a page's on-page basics: HTTP status and redirect chain, <title> and meta description (presence, length, placeholder text), canonical link, H1 and heading order, noindex in meta robots or the X-Robots-Tag header, and word count.

Use it when the user asks about titles, meta descriptions, headings, canonicals, redirects, noindex or "why is this page not indexed". Use seo_analyze for a full audit across all categories, and seo_sitemap for the XML sitemap.

${FETCH_BEHAVIOR} Follows redirects one hop at a time to record the chain. When \`html\` is given, nothing is fetched and status, redirects and headers are not reported.

Returns Markdown: status and final URL, each redirect hop, a table of the tag values found with their lengths, the heading outline (first 20), and each issue with its severity and fix.`,
    inputSchema: {
      type: 'object',
      properties: {
        url: URL_PARAM,
        html: HTML_PARAM,
      },
      required: ['url'],
    },
  },
  {
    name: 'seo_geo_check',
    description: `Score how ready a page is to be found and cited by AI assistants (ChatGPT, Claude, Perplexity, Gemini): which crawler classes robots.txt allows, whether the content is in the server HTML or needs JavaScript, content clarity, fact density, heading structure, FAQ/Article schema and trust signals.

Use it for questions like "will ChatGPT cite my site" or "is my site AI-ready". For only the per-crawler robots.txt rules and a live fetch as each AI bot, use seo_ai_crawlers. For a full audit that also covers performance, security and images, use seo_analyze (it includes this score).

${FETCH_BEHAVIOR} Fetches the page (unless \`html\` is given) and /robots.txt (unless \`robotsTxt\` is given). It reads robots.txt rules; it does not request the page as each AI bot.

Returns Markdown: GEO score 0-100, allowed and disallowed crawlers by class, rendering mode, four LLM signal scores 0-100, schema presence, trust signals and recommendations.`,
    inputSchema: {
      type: 'object',
      properties: {
        url: URL_PARAM,
        html: HTML_PARAM,
        robotsTxt: {
          type: 'string',
          description: 'Optional. Full text of the site\'s robots.txt. When omitted, the tool fetches /robots.txt from the URL\'s origin; if that answers 5xx, crawler access is reported as unknown instead of allowed.',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'seo_ai_crawlers',
    description: `Report which search and AI crawlers can reach a site, per crawler: the robots.txt rule for each (Googlebot, bingbot, OAI-SearchBot, Claude-SearchBot, PerplexityBot, ChatGPT-User, Claude-User, GPTBot, ClaudeBot, CCBot, Google-Extended and others), and the HTTP status each one gets when the page is requested with its user agent, which catches CDN or firewall blocks that robots.txt does not show.

Use it for "is GPTBot / ClaudeBot blocked", "why does Perplexity not see my site" or Cloudflare 403 questions. For a wider AI-readiness score (content structure, schema, trust signals), use seo_geo_check. To write a new robots.txt, use seo_generate_robots.

Three modes: with \`url\`, fetches /robots.txt and, unless \`live\` is false, requests the page once as a browser and once per crawler that has a published user agent (about 12 requests, two at a time, results cached per site for 10 minutes); with only \`robotsTxt\`, analyzes that text and fetches nothing; with no arguments, returns the reference list of crawlers, who runs each and what blocking it costs. Read-only, no API key. A crawler is only reported as blocked when the browser request succeeds and the crawler's does not, and a 429 for every crawler is reported as rate limiting. Real crawlers are also verified by IP, which this cannot imitate.

Returns Markdown: a table per crawler class with allowed and disallowed crawlers, a live-fetch table (crawler, class, status, blocked), what each blocked class costs, and recommendations.`,
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Optional. Absolute http(s) URL of a page on the site, e.g. "https://example.com/". Its origin\'s /robots.txt is read and the page itself is requested as each crawler.',
        },
        robotsTxt: {
          type: 'string',
          description: 'Optional. Full text of a robots.txt to analyze instead of fetching one, e.g. "User-agent: GPTBot\\nDisallow: /". With no `url`, nothing is fetched.',
        },
        live: {
          type: 'boolean',
          description: 'Optional, default true. Set false to read robots.txt only and skip the per-crawler page requests. Ignored without `url`.',
          default: true,
        },
      },
    },
  },
  {
    name: 'seo_sitemap',
    description: `Find and validate a site's XML sitemap. Looks for Sitemap: lines in robots.txt, then /sitemap.xml, /sitemap_index.xml and /sitemap-index.xml, and checks the first one that is real XML: urlset or sitemap index, URL count against the 50,000 limit, URLs on another host or protocol, lastmod dates (missing, invalid or all the same day), and whether robots.txt references it. A sitemap path that returns the app's HTML page (a single-page-app fallback) is reported as missing, not as a sitemap.

Use it when the user asks about the sitemap, indexing coverage or "is my sitemap valid". For page tags and redirects use seo_onpage; for a full page audit use seo_analyze.

${FETCH_BEHAVIOR} Makes at most 5 requests: robots.txt and up to 3 sitemap candidates (or \`sitemapUrl\` alone). It does not fetch child sitemaps of an index or the listed pages.

Returns Markdown: where the sitemap was found (or every location tried), its type, counts, child sitemaps of an index (first 10), sample URLs, and each issue with a fix.`,
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Absolute http(s) URL of any page on the site, e.g. "https://example.com". Only its origin is used.',
        },
        sitemapUrl: {
          type: 'string',
          description: 'Optional. Absolute URL of a specific sitemap to check, e.g. "https://example.com/sitemaps/pages.xml". When given, robots.txt is still read to see whether it lists this sitemap, but no other location is tried.',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'seo_generate_robots',
    description: `Generate a robots.txt that allows every crawler class, with one User-agent group per class (search, AI search, user-triggered fetchers, training) so the site owner can later disallow training crawlers alone without losing search or AI-answer visibility. Ends with a Sitemap line for the site.

Use it when the user wants a new or replacement robots.txt. To check an existing robots.txt or a live site, use seo_ai_crawlers first.

Builds text only: no network request, no side effects, same output for the same input.

Returns Markdown with the robots.txt in a code block, ready to save at the site root.`,
    inputSchema: {
      type: 'object',
      properties: {
        siteUrl: SITE_URL_PARAM,
      },
      required: ['siteUrl'],
    },
  },
  {
    name: 'seo_core_web_vitals',
    description: `Estimate Core Web Vitals (LCP, CLS, INP, TTFB) from a page's HTML by finding the usual causes: render-blocking scripts and stylesheets, a hero image that is lazy-loaded, not preloaded or missing width/height, many JavaScript bundles, large inline CSS or JavaScript, and web fonts or external origins without preconnect hints.

Use it when the user asks about page speed, LCP, layout shift or Core Web Vitals for one page. These are estimates from markup, not field data from Chrome users and not a Lighthouse run, so say so when reporting them. For all categories at once use seo_analyze, which includes this estimate.

${FETCH_BEHAVIOR} Fetches \`url\` once unless \`html\` is given; does not load the page in a browser or download its scripts.

Returns Markdown: overall score 0-100, a good / needs-improvement / poor rating and issue count per metric, and each issue with its fix.`,
    inputSchema: {
      type: 'object',
      properties: {
        url: URL_PARAM,
        html: HTML_PARAM,
      },
      required: ['url'],
    },
  },
  {
    name: 'seo_structured_data',
    description: `Validate the JSON-LD (schema.org) blocks on a page: lists every schema type found, checks each for required and recommended properties (Organization, WebSite, BreadcrumbList, Article, Product, FAQPage, HowTo, LocalBusiness and others), reports JSON parse errors, and says which Google rich results the page can qualify for.

Use it when the user asks about schema markup, rich results or JSON-LD errors on one page. Microdata and RDFa are not read. To write new markup, use seo_generate_schema. For a full audit use seo_analyze, which includes this check.

${FETCH_BEHAVIOR} Fetches \`url\` once unless \`html\` is given.

Returns Markdown: score 0-100, a table of schema types with valid / invalid and the errors for each, rich-result eligibility per type, and recommendations.`,
    inputSchema: {
      type: 'object',
      properties: {
        url: URL_PARAM,
        html: HTML_PARAM,
      },
      required: ['url'],
    },
  },
  {
    name: 'seo_generate_schema',
    description: `Generate a schema.org JSON-LD template for one page type: article (Article), product (Product with Offer), faq (FAQPage), local-business (LocalBusiness) or website (WebSite with SearchAction). Fields it cannot know are left as {{placeholders}} for the user or agent to fill in.

Use it when a page has no structured data or the user wants to add a type. To check markup that already exists, use seo_structured_data.

Builds text only: no network request, no side effects, same output for the same input.

Returns Markdown with the JSON-LD in a code block, to place inside <script type="application/ld+json"> in the page head.`,
    inputSchema: {
      type: 'object',
      properties: {
        pageType: {
          type: 'string',
          enum: ['article', 'product', 'faq', 'local-business', 'website'],
          description: 'Which template to build. Pick the type that matches the page\'s main content: "article" for blog posts and news, "product" for a single product page, "faq" for a page of questions and answers, "local-business" for a physical business, "website" for the home page.',
        },
        siteName: {
          type: 'string',
          description: 'Public name of the site or brand, e.g. "Acme". Used as the publisher and WebSite name.',
        },
        siteUrl: SITE_URL_PARAM,
        authorName: {
          type: 'string',
          description: 'Optional. Author shown on article templates, e.g. "Jane Doe". Ignored for other types; left as a placeholder when omitted.',
        },
        organizationName: {
          type: 'string',
          description: 'Optional. Legal or organization name when it differs from siteName, e.g. "Acme Inc.". Defaults to siteName.',
        },
      },
      required: ['pageType', 'siteName', 'siteUrl'],
    },
  },
  {
    name: 'seo_security_headers',
    description: `Grade a page's HTTPS and security response headers from A+ to F: HTTPS, Strict-Transport-Security, Content-Security-Policy, X-Frame-Options, X-Content-Type-Options, Referrer-Policy and Permissions-Policy.

Use it when the user asks about security headers, HSTS, CSP or clickjacking protection. To get header values to add, use seo_generate_security_headers. For a full audit use seo_analyze, which includes this grade.

${FETCH_BEHAVIOR} When \`headers\` is omitted, fetches \`url\` once and grades the headers of the final response; when \`headers\` is given, nothing is fetched.

Returns Markdown: grade, score 0-100, present / missing per header, and each issue with its fix.`,
    inputSchema: {
      type: 'object',
      properties: {
        url: URL_PARAM,
        headers: {
          type: 'object',
          description: 'Optional. The page\'s HTTP response headers as name/value pairs, e.g. {"strict-transport-security": "max-age=31536000", "content-security-policy": "default-src \'self\'"}. Names are case-insensitive. When omitted, the tool fetches `url` and reads them.',
          additionalProperties: { type: 'string' },
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'seo_generate_security_headers',
    description: `Generate a recommended set of security headers for a site: Strict-Transport-Security, a starter Content-Security-Policy, X-Frame-Options, X-Content-Type-Options, Referrer-Policy and Permissions-Policy and X-XSS-Protection, with a value for each.

Use it after seo_security_headers reports missing headers, or when the user asks what headers to add. The CSP is a starting point and usually needs the site's own script and image origins added before it is enforced.

Builds text only: no network request, no side effects, same output for the same input.

Returns Markdown: each header name with its value, ready to copy into a server, CDN or framework config.`,
    inputSchema: {
      type: 'object',
      properties: {
        siteUrl: SITE_URL_PARAM,
      },
      required: ['siteUrl'],
    },
  },
  {
    name: 'seo_images',
    description: `Check the images on a page for SEO and speed: missing alt text, missing width/height, no WebP or AVIF images, images much larger than their display size, and a lazy-loaded first image (which delays LCP).

Use it when the user asks about image alt text, image formats or image weight on one page. It reads the HTML only and does not download image files, so it cannot report file sizes. For all categories at once use seo_analyze, which includes this check.

${FETCH_BEHAVIOR} Fetches \`url\` once unless \`html\` is given.

Returns Markdown: score 0-100, total images, counts with alt text, dimensions, lazy loading, modern and legacy formats, each issue with its fix, and recommendations.`,
    inputSchema: {
      type: 'object',
      properties: {
        url: URL_PARAM,
        html: HTML_PARAM,
      },
      required: ['url'],
    },
  },
  {
    name: 'seo_internal_links',
    description: `Check the links on one page: internal vs external counts, navigation vs in-content links, how many distinct internal pages it links to, and anchor text quality (descriptive, generic like "click here", or empty).

Use it when the user asks about internal linking or anchor text on a page. It sees one page only, so it cannot find orphan pages across the site or check whether links are broken. For all categories at once use seo_analyze, which includes this check.

${FETCH_BEHAVIOR} Fetches \`url\` once unless \`html\` is given; does not follow the links.

Returns Markdown: score 0-100, a table of link counts, anchor text counts, each issue with its fix, and recommendations.`,
    inputSchema: {
      type: 'object',
      properties: {
        url: URL_PARAM,
        html: HTML_PARAM,
      },
      required: ['url'],
    },
  },
  {
    name: 'seo_mobile',
    description: `Check a page's mobile readiness from its HTML and CSS: the viewport meta tag (present, responsive, zoom not disabled), touch targets that look too small, font sizes, fixed widths that cause horizontal scrolling, and mobile extras (apple-touch-icon, theme-color, web app manifest, responsive images).

Use it when the user asks about mobile SEO, the viewport or mobile-friendliness. It reads markup and inline styles only; it does not render the page at a phone size. For all categories at once use seo_analyze, which includes this check.

${FETCH_BEHAVIOR} Fetches \`url\` once unless \`html\` is given.

Returns Markdown: score 0-100, viewport findings, small vs proper touch-target counts, which mobile extras are present, each issue with its fix, and recommendations.`,
    inputSchema: {
      type: 'object',
      properties: {
        url: URL_PARAM,
        html: HTML_PARAM,
      },
      required: ['url'],
    },
  },
];

export const ANALYSIS_TOOLS: Tool[] = TOOL_DEFINITIONS.map(annotated);

// Every real MCP call is a moment someone found genuine value from this
// free tool with zero signup - the one place that value can turn into an
// account. Kept to the two "full audit" tools (not the narrow generators/
// utilities) so it reads as a relevant next step, not an ad on every call.
// Transport-neutral wording deliberately - this file is shared between the
// local stdio server (where rankcli_connect exists) and the remote HTTP
// endpoint (where it doesn't).
const BRIDGE_FOOTER = `
---
*This ran with no signup. For GitHub auto-fix PRs, scheduled monitoring, and a dashboard with history across audits, connect via the RankCLI CLI (\`rankcli login\`) or create a free account at [rankcli.dev](https://rankcli.dev).*`;

function formatComprehensiveResult(result: Awaited<ReturnType<typeof analyzers.analyzeComprehensive>>): string {
  const criticalIssues = result.allIssues.filter(i => i.severity === 'critical');
  const warnings = result.allIssues.filter(i => i.severity === 'warning');

  return `# SEO Analysis Report

**URL:** ${result.url}
**Overall Score:** ${result.overallScore}/100
**Analyzed:** ${result.timestamp}

## Scores

| Category | Score |
|----------|-------|
| GEO (AI Search) | ${result.grades.geo}/100 |
| Core Web Vitals | ${result.grades.coreWebVitals}/100 |
| Security | ${result.grades.security} |
| Structured Data | ${result.grades.structuredData}/100 |
| Images | ${result.grades.images}/100 |
| Internal Links | ${result.grades.internalLinking}/100 |
| Mobile SEO | ${result.grades.mobile}/100 |

## Critical Issues (${criticalIssues.length})

${criticalIssues.map(i => `### ❌ ${i.title}\n${i.description}\n\n**Fix:** ${i.howToFix}`).join('\n\n') || 'None!'}

## Warnings (${warnings.length})

${warnings.slice(0, 5).map(i => `- **${i.title}:** ${i.description}`).join('\n') || 'None!'}

## Priority Recommendations

${result.prioritizedRecommendations.map((r, i) => `${i + 1}. ${r}`).join('\n')}
${BRIDGE_FOOTER}
`;
}

function formatGEOResult(result: Awaited<ReturnType<typeof analyzers.analyzeGEO>>, robots: RobotsTxtResult): string {
  // Without robots.txt the analyzer defaults every crawler to "allowed";
  // when we couldn't read it, say unknown instead of claiming access.
  const access = robots.unknown
    ? `| ❔ Unknown | ${robots.note} |`
    : `| ✅ Allowed | ${result.aiCrawlerAccess.allowedCrawlers.join(', ') || 'None'} |
| ❌ Disallowed, AI answers draw from them | ${[...result.aiCrawlerAccess.byClass.search.blocked, ...result.aiCrawlerAccess.byClass['ai-search'].blocked].join(', ') || 'None'} |
| ⚠️ Disallowed, user-triggered fetchers | ${result.aiCrawlerAccess.byClass.user.blocked.join(', ') || 'None'} |
| ○ Disallowed, training only (no visibility cost) | ${result.aiCrawlerAccess.byClass.training.blocked.join(', ') || 'None'} |`;
  return `# GEO Analysis (AI Search Optimization)

**Score:** ${result.score}/100

## AI Crawler Access

| Status | Crawlers |
|--------|----------|
${access}

_${robots.note}_

**Server-Side Rendered:** ${result.aiCrawlerAccess.serverSideRendered ? '✅ Yes' : '❌ No'}
**JS Rendering Required:** ${result.aiCrawlerAccess.jsRenderingRequired ? '⚠️ Yes (AI crawlers may not see content)' : '✅ No'}

## LLM Friendliness Scores

| Signal | Score |
|--------|-------|
| Content Clarity | ${result.llmSignals.contentClarity}/100 |
| Fact Density | ${result.llmSignals.factDensity}/100 |
| Structure Quality | ${result.llmSignals.structureQuality}/100 |
| Citation Quality | ${result.llmSignals.citationQuality}/100 |

## Content Structure

- Structured Data: ${result.contentStructure.hasStructuredData ? '✅' : '❌'}
- FAQ Schema: ${result.contentStructure.hasFAQSchema ? '✅' : '❌'}
- Article Schema: ${result.contentStructure.hasArticleSchema ? '✅' : '❌'}
- Heading Hierarchy: ${result.contentStructure.headingHierarchy}

## Citation Readiness

Trust Signals: ${result.citationReadiness.trustSignals.join(', ') || 'None detected'}

## Recommendations

${result.recommendations.map(r => `- ${r}`).join('\n')}
${BRIDGE_FOOTER}
`;
}

function formatCWVResult(result: ReturnType<typeof analyzers.analyzeCoreWebVitals>): string {
  const emoji = (est: string) => est === 'good' ? '🟢' : est === 'needs-improvement' ? '🟡' : '🔴';

  return `# Core Web Vitals Estimate

**Overall Score:** ${result.overallScore}/100

| Metric | Estimate | Issues |
|--------|----------|--------|
| LCP (Largest Contentful Paint) | ${emoji(result.lcp.estimate)} ${result.lcp.estimate} | ${result.lcp.issues.length} |
| CLS (Cumulative Layout Shift) | ${emoji(result.cls.estimate)} ${result.cls.estimate} | ${result.cls.issues.length} |
| INP (Interaction to Next Paint) | ${emoji(result.inp.estimate)} ${result.inp.estimate} | ${result.inp.issues.length} |
| TTFB (Time to First Byte) | ${emoji(result.ttfb.estimate)} ${result.ttfb.estimate} | ${result.ttfb.issues.length} |

## Issues

${result.issues.map(i => `- **${i.title}:** ${i.howToFix}`).join('\n') || 'No critical issues!'}
`;
}

function formatStructuredDataResult(result: ReturnType<typeof analyzers.analyzeStructuredData>): string {
  return `# Structured Data Analysis

**Score:** ${result.score}/100
**Schemas Found:** ${result.schemas.length}

## Schema Types

| Type | Valid | Errors |
|------|-------|--------|
${result.schemas.map(s => `| ${s.type} | ${s.isValid ? '✅' : '❌'} | ${s.errors.join('; ') || '-'} |`).join('\n') || '| None found | - | - |'}

## Rich Result Eligibility

- Organization: ${result.hasOrganization ? '✅' : '❌'}
- WebSite: ${result.hasWebSite ? '✅' : '❌'}
- Breadcrumb: ${result.hasBreadcrumb ? '✅' : '❌'}
- Article: ${result.hasArticle ? '✅' : '❌'}
- Product: ${result.hasProduct ? '✅' : '❌'}
- FAQ: ${result.hasFAQ ? '✅' : '❌'}
- HowTo: ${result.hasHowTo ? '✅' : '❌'}

## Recommendations

${result.recommendations.map(r => `- ${r}`).join('\n')}
`;
}

function formatSecurityResult(result: ReturnType<typeof analyzers.analyzeSecurityHeaders>): string {
  return `# Security Headers Analysis

**Grade:** ${result.grade}
**Score:** ${result.score}/100

## Headers

| Header | Status |
|--------|--------|
| HTTPS | ${result.https.enabled ? '✅' : '❌'} |
| HSTS | ${result.https.hasHSTS ? '✅' : '❌'} |
| CSP | ${result.contentSecurity.hasCSP ? '✅' : '❌'} |
| X-Frame-Options | ${result.frameOptions.hasXFrameOptions ? '✅' : '❌'} |
| X-Content-Type-Options | ${result.contentTypeOptions.hasXContentTypeOptions ? '✅' : '❌'} |
| Referrer-Policy | ${result.referrerPolicy.hasReferrerPolicy ? '✅' : '❌'} |
| Permissions-Policy | ${result.permissionsPolicy.hasPermissionsPolicy ? '✅' : '❌'} |

## Issues

${result.issues.map(i => `- **${i.title}:** ${i.howToFix}`).join('\n') || 'No issues!'}
`;
}

function formatImagesResult(result: ReturnType<typeof analyzers.analyzeImages>): string {
  return `# Image Analysis

**Score:** ${result.score}/100
**Total Images:** ${result.totalImages}

## Stats

| Metric | Count |
|--------|-------|
| With Alt Text | ${result.imagesWithAlt} |
| With Dimensions | ${result.imagesWithDimensions} |
| Lazy Loading | ${result.imagesWithLazyLoading} |
| Modern Formats | ${result.modernFormats} |
| Legacy Formats | ${result.legacyFormats} |

## Issues

${result.issues.map(i => `- **${i.title}:** ${i.howToFix}`).join('\n') || 'No issues!'}

## Recommendations

${result.recommendations.map(r => `- ${r}`).join('\n')}
`;
}

function formatInternalLinksResult(result: ReturnType<typeof analyzers.analyzeInternalLinking>): string {
  return `# Internal Linking Analysis

**Score:** ${result.score}/100

## Stats

| Metric | Count |
|--------|-------|
| Total Links | ${result.totalLinks} |
| Internal Links | ${result.internalLinks} |
| External Links | ${result.externalLinks} |
| Navigation Links | ${result.navigationLinks} |
| Content Links | ${result.contentLinks} |
| Unique Internal Targets | ${result.uniqueInternalTargets} |

## Anchor Text Quality

- Descriptive: ${result.anchorTextAnalysis.descriptive}
- Generic: ${result.anchorTextAnalysis.generic}
- Empty: ${result.anchorTextAnalysis.empty}

## Issues

${result.issues.map(i => `- **${i.title}:** ${i.howToFix}`).join('\n') || 'No issues!'}

## Recommendations

${result.recommendations.map(r => `- ${r}`).join('\n')}
`;
}

function formatMobileResult(result: ReturnType<typeof analyzers.analyzeMobileSEO>): string {
  return `# Mobile SEO Analysis

**Score:** ${result.score}/100

## Viewport

- Has Viewport: ${result.viewport.hasViewport ? '✅' : '❌'}
- Responsive: ${result.viewport.isResponsive ? '✅' : '❌'}
${result.viewport.viewportContent ? `- Content: \`${result.viewport.viewportContent}\`` : ''}

## Touch Targets

- Small Targets: ${result.touchTargets.smallTargets}
- Proper Targets: ${result.touchTargets.properTargets}

## Mobile Features

- Apple Touch Icon: ${result.mobileSpecific.hasAppleTouchIcon ? '✅' : '❌'}
- Theme Color: ${result.mobileSpecific.hasThemeColor ? '✅' : '❌'}
- Web App Manifest: ${result.mobileSpecific.hasManifest ? '✅' : '❌'}
- Responsive Images: ${result.mobileSpecific.hasMobileOptimizedImages ? '✅' : '❌'}

## Issues

${result.issues.map(i => `- **${i.title}:** ${i.howToFix}`).join('\n') || 'No issues!'}

## Recommendations

${result.recommendations.map(r => `- ${r}`).join('\n')}
`;
}

function formatAICrawlersInfo(): string {
  const classes: Array<[string, string, string]> = [
    ['search', 'Search crawlers', 'Blocking one costs the index that most AI answers draw from.'],
    ['ai-search', 'AI search crawlers', "Blocking one takes the site out of that assistant's answers."],
    ['user', 'User-triggered fetchers', 'Blocking one means the assistant cannot read a page a user pastes.'],
    ['training', 'Training crawlers', 'Blocking one costs nothing a user sees; a policy choice.'],
  ];
  const crawlers = Object.entries(analyzers.AI_CRAWLERS_INFO);
  return `# Known AI crawlers, by what they are for

${classes.map(([cls, label, consequence]) => `## ${label}

${consequence}

${crawlers.filter(([, info]) => info.class === cls).map(([name, info]) => `- **${name}** (${info.company}): blocking it costs ${info.loses}`).join('\n')}
`).join('\n')}
## robots.txt example

An Allow in a bot's own group wins over a wildcard Disallow. Keep the training crawlers disallowed if that is the policy and allow the rest explicitly:

\`\`\`
User-agent: OAI-SearchBot
User-agent: Claude-SearchBot
User-agent: PerplexityBot
User-agent: ChatGPT-User
User-agent: Claude-User
User-agent: Perplexity-User
Allow: /
\`\`\`

robots.txt cannot lift a block at the CDN edge; \`rankcli audit\` fetches as each bot to find those.
`;
}

/** The final response's headers for a URL (seo_security_headers without `headers`). */
export async function fetchHeaders(url: string, options: AnalysisServerOptions = {}): Promise<Record<string, string>> {
  const res = await guardedFetch(url, options);
  await res.body?.cancel();
  if (!res.ok) {
    throw new Error(`Fetching ${url} returned ${res.status} ${res.statusText}`);
  }
  return Object.fromEntries(res.headers.entries());
}

const CLASS_ROWS: Array<[keyof ReturnType<typeof analyzers.analyzeRobotsTxtForAI>['byClass'], string]> = [
  ['search', 'Search crawlers (the index most AI answers draw from)'],
  ['ai-search', "AI search crawlers (each assistant's own index)"],
  ['user', 'User-triggered fetchers (one page, because a user asked)'],
  ['training', 'Training crawlers (model training only)'],
];

/** robots.txt verdicts per crawler class (seo_ai_crawlers, and the seo_robots_ai alias). */
function formatRobotsByClass(robots: RobotsTxtResult): string {
  if (robots.unknown) {
    return `## AI crawler access in robots.txt\n\nUnknown: ${robots.note}`;
  }
  const result = analyzers.analyzeRobotsTxtForAI(robots.content ?? '');
  const rows = CLASS_ROWS.map(([cls, label]) =>
    `| ${label} | ${result.byClass[cls].allowed.join(', ') || '-'} | ${result.byClass[cls].blocked.join(', ') || '-'} |`);
  return `## AI crawler access in robots.txt, by class

| Class | Allowed | Disallowed |
|---|---|---|
${rows.join('\n')}

_${robots.note}_

${result.recommendations.map(r => `- ${r}`).join('\n')}`;
}

const CLASS_LABEL: Record<string, string> = {
  search: 'search',
  'ai-search': 'AI search',
  user: 'user-triggered',
  training: 'training',
};

/** What each crawler got when it asked for the page itself (seo_ai_crawlers with a url). */
function formatCrawlerAccess(result: CrawlerAccessResult): string {
  const { baselineStatus, rateLimited, crawlers } = result.data;
  if (baselineStatus === null || baselineStatus >= 400 || crawlers.length === 0) {
    return `## Live requests as each crawler\n\nA browser request got ${baselineStatus ?? 'no answer'}${crawlers.length === 0 && baselineStatus !== null && baselineStatus < 400 ? ' (or a challenge page)' : ''}, so the crawlers were not compared: nothing here is specific to crawlers.`;
  }
  const rows = crawlers.map(c =>
    `| ${c.name} | ${CLASS_LABEL[c.class] ?? c.class} | ${c.status ?? 'no answer'}${c.challenge ? ' (challenge page)' : ''} | ${c.blocked ? '❌ refused' : '✅ served'} |`);
  return `## Live requests as each crawler

A browser request got ${baselineStatus}. Each crawler below asked for the same page with its own user agent.${rateLimited ? ' Every crawler got 429: that is the site rate-limiting this burst of requests, not a rule, so nothing is reported as blocked.' : ''}

| Crawler | Class | Status | Result |
|---|---|---|---|
${rows.join('\n')}

${result.issues.map(i => `- **${i.title}:** ${i.howToFix}`).join('\n') || 'No crawler was refused where a browser was served.'}`;
}

interface OnPageFetch {
  requestedUrl: string;
  status: number;
  hops: RedirectHop[];
  headers: Record<string, string>;
}

const SEVERITY_ICON: Record<string, string> = { error: '❌', critical: '❌', warning: '⚠️', notice: 'ℹ️', info: 'ℹ️' };

function issueLines(issues: Array<Pick<AuditIssue, 'severity' | 'title' | 'howToFix'>>): string {
  return issues.map(i => `- ${SEVERITY_ICON[i.severity] ?? '-'} **${i.title}** (${i.severity}): ${i.howToFix}`).join('\n') || 'No issues found.';
}

/** seo_onpage's report: status and redirects (when fetched), tags, headings, issues. */
function formatOnPage(url: string, html: string, fetched?: OnPageFetch): string {
  const { issues, data } = analyzeOnPage(html, url, fetched?.headers);
  const extra: Array<Pick<AuditIssue, 'severity' | 'title' | 'howToFix'>> = [];
  const lines: string[] = ['# On-page check', ''];

  if (fetched) {
    lines.push(`**Requested:** ${fetched.requestedUrl}`, `**Final URL:** ${url}`, `**Status:** ${fetched.status}`);
    if (fetched.hops.length > 0) {
      lines.push('', '## Redirects', '', ...fetched.hops.map((h, i) => `${i + 1}. ${h.status} ${h.url} -> ${h.location}`));
      if (fetched.hops.length > 1) {
        extra.push({ severity: 'warning', title: `Redirect chain of ${fetched.hops.length} hops`, howToFix: `Point links and the first redirect straight at ${url}; each extra hop slows the page and can lose link signals.` });
      }
      const temporary = fetched.hops.filter(h => h.status === 302 || h.status === 307);
      if (temporary.length > 0) {
        extra.push({ severity: 'notice', title: 'Temporary redirect (302/307) in the chain', howToFix: 'Use 301 or 308 for a move that is permanent, so search engines index the destination.' });
      }
    }
    if (fetched.status >= 400) {
      extra.push({ severity: 'error', title: `Page answers HTTP ${fetched.status}`, howToFix: 'Search engines drop pages that answer 4xx/5xx. Serve the page with 200, or redirect it with 301 if it moved.' });
    }
  } else {
    lines.push(`**URL:** ${url}`, '_HTML was provided, so status, redirects and response headers were not checked._');
  }

  if (data.canonical) {
    try {
      const canonical = new URL(data.canonical, url);
      const final = new URL(url);
      const norm = (u: URL) => `${u.protocol}//${u.host}${u.pathname.replace(/\/$/, '')}`;
      if (norm(canonical) !== norm(final)) {
        extra.push({ severity: 'notice', title: 'Canonical points at a different URL', howToFix: `The canonical is ${canonical.href}, so search engines are asked to index that URL instead of ${url}. Fine for a duplicate page; a mistake on the main version.` });
      }
    } catch {
      // An unparseable canonical is reported by analyzeOnPage.
    }
  }

  const robots = [data.metaRobots && `meta robots "${data.metaRobots}"`, data.xRobotsTag && `X-Robots-Tag "${data.xRobotsTag}"`].filter(Boolean).join(', ');
  lines.push(
    '',
    '## Tags',
    '',
    '| Tag | Value | Length |',
    '|---|---|---|',
    `| Title | ${data.title ? data.title.replace(/\|/g, '\\|') : '(missing)'} | ${data.titleLength} |`,
    `| Meta description | ${data.description ? data.description.replace(/\|/g, '\\|') : '(missing)'} | ${data.descriptionLength} |`,
    `| Canonical | ${data.canonicalUrls && data.canonicalUrls.length > 1 ? data.canonicalUrls.join(', ') : data.canonical ?? '(missing)'} | - |`,
    `| H1 | ${data.h1s.length ? data.h1s.map(h => h.replace(/\|/g, '\\|')).join(' / ') : '(missing)'} | ${data.h1s.length} found |`,
    `| Indexing | ${data.hasNoindex ? `noindex (${robots})` : robots ? `indexable (${robots})` : 'indexable'} | - |`,
    `| Words | ${data.wordCount} | - |`,
    '',
    '## Heading outline',
    '',
    data.headings.slice(0, 20).map(h => `${'  '.repeat(Math.max(0, h.level - 1))}- H${h.level}: ${h.text || '(empty)'}`).join('\n') || 'No headings.',
    data.headings.length > 20 ? `\n_${data.headings.length - 20} more headings not shown._` : '',
    '',
    `## Issues`,
    '',
    issueLines([...extra, ...issues]),
  );
  return lines.join('\n');
}

const SITEMAP_LIMIT_URLS = 50_000;
const SITEMAP_LIMIT_BYTES = 50 * 1024 * 1024;

function sitemapLinesFromRobots(content: string | undefined): string[] {
  if (!content) return [];
  return content.split('\n')
    .map(l => l.trim())
    .filter(l => /^sitemap\s*:/i.test(l))
    .map(l => l.replace(/^sitemap\s*:/i, '').trim())
    .filter(Boolean);
}

function defIssue(code: string): Pick<AuditIssue, 'severity' | 'title' | 'howToFix'> {
  const def = ISSUE_DEFINITIONS[code];
  return { severity: def.severity, title: def.title, howToFix: def.howToFix };
}

/** seo_sitemap: find the sitemap the way crawlers do and check the one found. */
export async function checkSitemapTool(url: string, sitemapUrl: string | undefined, options: AnalysisServerOptions = {}): Promise<string> {
  let origin: URL;
  try {
    origin = new URL(url);
  } catch {
    throw new Error(`Invalid URL: ${url}`);
  }
  const robots = await fetchRobotsTxt(origin.origin + '/', options);
  const listed = sitemapLinesFromRobots(robots.content);
  const candidates = sitemapUrl
    ? [new URL(sitemapUrl, origin).href]
    : listed.length > 0
      ? listed.slice(0, 3)
      : ['/sitemap.xml', '/sitemap_index.xml', '/sitemap-index.xml'].map(p => new URL(p, origin).href);

  const tried: string[] = [];
  let found: { url: string; body: string } | undefined;
  for (const candidate of candidates) {
    if (/\.gz($|\?)/i.test(candidate)) {
      tried.push(`${candidate}: gzip-compressed, not read by this tool`);
      continue;
    }
    try {
      const res = await guardedFetch(candidate, options);
      const body = await res.text();
      const type = res.headers.get('content-type') ?? '';
      const head = body.trimStart().slice(0, 200).toLowerCase();
      if (!res.ok) tried.push(`${candidate}: HTTP ${res.status}`);
      else if (/text\/html/i.test(type) || head.startsWith('<!doctype html') || head.startsWith('<html')) {
        tried.push(`${candidate}: answered 200 with an HTML page (a single-page-app fallback), not a sitemap`);
      } else if (!/<urlset[\s>]|<sitemapindex[\s>]/i.test(body)) {
        tried.push(`${candidate}: no <urlset> or <sitemapindex> element`);
      } else {
        found = { url: candidate, body };
        break;
      }
    } catch (error) {
      tried.push(`${candidate}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const lines: string[] = ['# Sitemap check', '', `**Site:** ${origin.origin}`, `**robots.txt:** ${robots.note}${listed.length ? ` It lists ${listed.length} sitemap${listed.length === 1 ? '' : 's'}: ${listed.slice(0, 5).join(', ')}${listed.length > 5 ? ', ...' : ''}` : robots.content !== undefined ? ' It has no Sitemap line.' : ''}`];

  if (!found) {
    lines.push('', '**Sitemap:** not found', '', '## Locations tried', '', ...tried.map(t => `- ${t}`), '', '## Issues', '', issueLines([defIssue('SITEMAP_MISSING')]));
    return lines.join('\n');
  }

  const { body } = found;
  const isIndex = /<sitemapindex[\s>]/i.test(body);
  const locs = [...body.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)].map(m => m[1].replace(/&amp;/g, '&'));
  const bytes = Buffer.byteLength(body);
  const issues: Array<Pick<AuditIssue, 'severity' | 'title' | 'howToFix'>> = [];

  if (locs.length === 0) {
    issues.push({ severity: 'warning', title: 'Sitemap lists no URLs', howToFix: 'Add a <url><loc> entry (or <sitemap><loc> in an index) for each page that should be indexed.' });
  }
  if (locs.length > SITEMAP_LIMIT_URLS || bytes > SITEMAP_LIMIT_BYTES) {
    issues.push({ severity: 'error', title: `Sitemap over the protocol limit (${locs.length} URLs, ${(bytes / 1024 / 1024).toFixed(1)} MB)`, howToFix: 'Split it into files of at most 50,000 URLs and 50 MB each, listed in a sitemap index.' });
  }
  const parsed = locs.flatMap(l => { try { return [new URL(l)]; } catch { return []; } });
  if (parsed.length < locs.length) {
    issues.push({ severity: 'warning', title: `${locs.length - parsed.length} <loc> values are not absolute URLs`, howToFix: 'Every <loc> must be a full URL including https:// and the host.' });
  }
  const offHost = parsed.filter(u => u.host !== origin.host);
  if (offHost.length > 0) {
    issues.push({ severity: 'warning', title: `${offHost.length} URLs on another host (e.g. ${offHost[0].href})`, howToFix: `A sitemap may only list URLs on its own host (${origin.host}); www and the bare domain count as different hosts. Use the host you want indexed.` });
  }
  const insecure = origin.protocol === 'https:' ? parsed.filter(u => u.protocol === 'http:') : [];
  if (insecure.length > 0) {
    issues.push({ severity: 'warning', title: `${insecure.length} URLs use http:// on an https site`, howToFix: 'List the https:// version of each URL, the one that should be indexed.' });
  }
  const lastmod = validateLastmodValues(body);
  if (!isIndex && locs.length > 0) {
    if (lastmod.count === 0) issues.push(defIssue('SITEMAP_LASTMOD_MISSING'));
    else if (lastmod.invalidCount > 0) issues.push({ ...defIssue('SITEMAP_LASTMOD_INVALID'), title: `${ISSUE_DEFINITIONS.SITEMAP_LASTMOD_INVALID.title} (${lastmod.invalidCount} of ${lastmod.count})` });
    else if (lastmod.uniform && lastmod.count > 1) issues.push(defIssue('SITEMAP_LASTMOD_UNIFORM'));
  }
  if (robots.content !== undefined && !listed.includes(found.url)) {
    issues.push(defIssue('SITEMAP_NOT_IN_ROBOTS'));
  }

  lines.push(
    `**Sitemap:** ${found.url}`,
    `**Type:** ${isIndex ? 'sitemap index (lists other sitemaps)' : 'urlset (lists pages)'}`,
    `**${isIndex ? 'Child sitemaps' : 'URLs'}:** ${locs.length}`,
    `**Size:** ${(bytes / 1024).toFixed(1)} KB`,
    ...(isIndex ? [] : [`**lastmod:** ${lastmod.count} of ${locs.length} entries${lastmod.invalidCount ? `, ${lastmod.invalidCount} invalid` : ''}`]),
  );
  if (tried.length > 0) lines.push('', '## Locations tried first', '', ...tried.map(t => `- ${t}`));
  lines.push(
    '',
    isIndex ? '## Child sitemaps (first 10, not fetched)' : '## Sample URLs (first 10)',
    '',
    ...locs.slice(0, 10).map(l => `- ${l}`),
    '',
    '## Issues',
    '',
    issueLines(issues),
  );
  return lines.join('\n');
}

/**
 * Handles a single analysis tool call. Returns undefined if `name` isn't
 * one of ANALYSIS_TOOLS, so callers (index.ts's stdio server) can fall
 * through to their own additional tools.
 */
export async function handleAnalysisTool(
  name: string,
  args: Record<string, unknown> | undefined,
  options: AnalysisServerOptions = {},
): Promise<CallToolResult | undefined> {
  switch (name) {
    case 'seo_analyze': {
      const { url, html: providedHtml, robotsTxt } = args as { url: string; html?: string; robotsTxt?: string };
      const [html, robots] = await Promise.all([
        providedHtml ?? fetchHtml(url, options),
        resolveRobotsTxt(url, robotsTxt, options),
      ]);
      const result = await analyzers.analyzeComprehensive(html, url, { robotsTxt: robots.content });
      return { content: [{ type: 'text', text: `${formatComprehensiveResult(result)}\n_${robots.note}_\n` }] };
    }

    case 'seo_geo_check': {
      const { url, html: providedHtml, robotsTxt } = args as { url: string; html?: string; robotsTxt?: string };
      const [html, robots] = await Promise.all([
        providedHtml ?? fetchHtml(url, options),
        resolveRobotsTxt(url, robotsTxt, options),
      ]);
      const result = await analyzers.analyzeGEO(html, url, robots.content);
      return { content: [{ type: 'text', text: formatGEOResult(result, robots) }] };
    }

    case 'seo_ai_crawlers': {
      const { url, robotsTxt, live = true } = (args ?? {}) as { url?: string; robotsTxt?: string; live?: boolean };
      if (!url && robotsTxt === undefined) {
        return { content: [{ type: 'text', text: formatAICrawlersInfo() }] };
      }
      const robots: RobotsTxtResult = robotsTxt !== undefined
        ? { content: robotsTxt, note: 'robots.txt as provided.' }
        : await fetchRobotsTxt(url!, options);
      const sections = [formatRobotsByClass(robots)];
      if (url && live) {
        await assertFetchAllowed(url, options);
        sections.push(formatCrawlerAccess(await analyzeCrawlerAccess(url)));
      } else if (url) {
        sections.push('Live per-crawler requests skipped (`live: false`): robots.txt is necessary but not sufficient, since a CDN or firewall can refuse a crawler in front of the origin.');
      } else {
        sections.push('Only robots.txt was analyzed. Pass `url` to also request the page as each crawler: a CDN or firewall can refuse a crawler that robots.txt allows.');
      }
      return { content: [{ type: 'text', text: sections.join('\n\n') }] };
    }

    // Folded into seo_ai_crawlers in mcp-server 0.0.45 and no longer listed, but still answered
    // so existing prompts and configs that name it keep working.
    case 'seo_robots_ai': {
      const { robotsTxt } = args as { robotsTxt: string };
      return { content: [{ type: 'text', text: formatRobotsByClass({ content: robotsTxt, note: 'robots.txt as provided.' }) }] };
    }

    case 'seo_onpage': {
      const { url, html: providedHtml } = args as { url: string; html?: string };
      if (providedHtml !== undefined) {
        return { content: [{ type: 'text', text: formatOnPage(url, providedHtml) }] };
      }
      const { response, hops, finalUrl } = await tracedFetch(url, options);
      const headers = Object.fromEntries(response.headers.entries());
      const html = await response.text();
      return { content: [{ type: 'text', text: formatOnPage(finalUrl, html, { requestedUrl: url, status: response.status, hops, headers }) }] };
    }

    case 'seo_sitemap': {
      const { url, sitemapUrl } = args as { url: string; sitemapUrl?: string };
      return { content: [{ type: 'text', text: await checkSitemapTool(url, sitemapUrl, options) }] };
    }

    case 'seo_generate_robots': {
      const { siteUrl } = args as { siteUrl: string };
      const robotsTxt = analyzers.generateAIFriendlyRobotsTxt(siteUrl);
      return {
        content: [{ type: 'text', text: `## AI-Friendly robots.txt\n\n\`\`\`\n${robotsTxt}\`\`\`` }],
      };
    }

    case 'seo_core_web_vitals': {
      const { url, html: providedHtml } = args as { url: string; html?: string };
      const html = providedHtml ?? await fetchHtml(url, options);
      const result = analyzers.analyzeCoreWebVitals(html, url);
      return { content: [{ type: 'text', text: formatCWVResult(result) }] };
    }

    case 'seo_structured_data': {
      const { url, html: providedHtml } = args as { url: string; html?: string };
      const html = providedHtml ?? await fetchHtml(url, options);
      const result = analyzers.analyzeStructuredData(html, url);
      return { content: [{ type: 'text', text: formatStructuredDataResult(result) }] };
    }

    case 'seo_generate_schema': {
      const { pageType, siteName, siteUrl, authorName, organizationName } = args as {
        pageType: 'article' | 'product' | 'faq' | 'local-business' | 'website';
        siteName: string;
        siteUrl: string;
        authorName?: string;
        organizationName?: string;
      };
      const schema = analyzers.generateSchemaTemplate(pageType, { siteName, siteUrl, authorName, organizationName });
      return {
        content: [
          {
            type: 'text',
            text: `## ${pageType} Schema Template\n\n\`\`\`json\n${schema}\n\`\`\`\n\nReplace {{placeholders}} with actual values.`,
          },
        ],
      };
    }

    case 'seo_security_headers': {
      const { url, headers: providedHeaders } = args as { url: string; headers?: Record<string, string> };
      const headers = providedHeaders ?? await fetchHeaders(url, options);
      const result = analyzers.analyzeSecurityHeaders(headers, url);
      return { content: [{ type: 'text', text: formatSecurityResult(result) }] };
    }

    case 'seo_generate_security_headers': {
      const { siteUrl } = args as { siteUrl: string };
      const headers = analyzers.generateSecurityHeaders(siteUrl);
      return {
        content: [
          {
            type: 'text',
            text: `## Recommended Security Headers\n\n${Object.entries(headers).map(([k, v]) => `**${k}:**\n\`${v}\``).join('\n\n')}`,
          },
        ],
      };
    }

    case 'seo_images': {
      const { url, html: providedHtml } = args as { url: string; html?: string };
      const html = providedHtml ?? await fetchHtml(url, options);
      const result = analyzers.analyzeImages(html, url);
      return { content: [{ type: 'text', text: formatImagesResult(result) }] };
    }

    case 'seo_internal_links': {
      const { url, html: providedHtml } = args as { url: string; html?: string };
      const html = providedHtml ?? await fetchHtml(url, options);
      const result = analyzers.analyzeInternalLinking(html, url);
      return { content: [{ type: 'text', text: formatInternalLinksResult(result) }] };
    }

    case 'seo_mobile': {
      const { url, html: providedHtml } = args as { url: string; html?: string };
      const html = providedHtml ?? await fetchHtml(url, options);
      const result = analyzers.analyzeMobileSEO(html, url);
      return { content: [{ type: 'text', text: formatMobileResult(result) }] };
    }

    default:
      return undefined;
  }
}

/** The published package version, reported to MCP clients (it was hard-coded as 0.0.1). */
export const SERVER_VERSION: string = (() => {
  try {
    return createRequire(import.meta.url)('../package.json').version;
  } catch {
    return '0.0.0';
  }
})();

/**
 * A fresh Server exposing only the stateless analysis tools - used by the
 * remote HTTP endpoint, one instance per request (see packages/audit-worker),
 * matching the MCP SDK's own stateless-server example.
 *
 * A shared deployment should pass { blockPrivateNetworks: true } so callers
 * can't point the fetching tools at internal addresses. Off by default: the
 * local stdio server auditing http://localhost:3000 is a feature.
 */
export function createAnalysisServer(options: AnalysisServerOptions = {}): Server {
  const server = new Server(
    { name: 'rankcli', version: SERVER_VERSION },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return { tools: ANALYSIS_TOOLS };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    try {
      const result = await handleAnalysisTool(name, args, options);
      if (result) return withNextStep(result, name, args, options);
      return { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Error: ${error instanceof Error ? error.message : String(error)}` }],
        isError: true,
      };
    }
  });

  return server;
}
