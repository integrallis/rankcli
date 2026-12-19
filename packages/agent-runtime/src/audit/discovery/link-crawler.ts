/**
 * Link Crawler Module
 *
 * Discovers pages from a website by following internal links from the homepage.
 * Prioritizes important pages like /pricing, /about, /features, etc.
 */

export interface DiscoveredPage {
  url: string;
  source: 'homepage' | 'sitemap' | 'internal-link';
  priority: number; // 1-10, higher = more important
}

// Priority patterns - pages we want to audit first
const HIGH_PRIORITY_PATTERNS = [
  /^\/(pricing|about|features|contact|demo|signup|login|blog)\/?$/i,
  /^\/(products?|services?|solutions?|plans?)\/?$/i,
  /^\/(docs?|documentation|help|support|faq)\/?$/i,
  /^\/(careers?|jobs?|team|company)\/?$/i,
];

const MEDIUM_PRIORITY_PATTERNS = [
  /^\/(privacy|terms|legal|security)\/?$/i,
  /^\/[a-z0-9-]+\/?$/i, // Top-level pages
];

// Patterns to exclude
const EXCLUDE_PATTERNS = [
  /\.(png|jpg|jpeg|gif|svg|webp|avif|bmp|ico|pdf|zip|tar|gz)(?:[?#]|$)/i, // Images & archives
  /\.(woff|woff2|ttf|otf|eot|css|js|mjs|cjs|map|mp4|webm|mp3|wav|ogg)(?:[?#]|$)/i, // Fonts, scripts, styles, media
  /\.(json|xml|txt|webmanifest|rss|atom)(?:[?#]|$)/i, // Data files (not HTML)
  /^(mailto:|tel:|javascript:|#)/i, // Non-HTTP
  /\/(api|_next|static|assets|cdn|cdn-cgi)\//i, // Technical & Cloudflare runtime paths
  /[?&](utm_|ref=|source=)/i, // Tracking params
  // Feeds and APIs with no file extension: WordPress serves RSS at /feed/ and JSON at /wp-json/,
  // and auditing them as pages produced "missing H1/title/viewport" errors (rankcli #34, item 1).
  /\/(feed|rss|atom)\/?(?:[?#]|$)/i,
  /\/wp-json(?:[/?#]|$)/i,
  /\/wp-admin\//i,
  /\/(xmlrpc|wp-login|wp-cron|wp-comments-post)\.php/i,
  /[?&](feed|rest_route)=/i,
];

/**
 * Extract all internal links from HTML content
 */
export function extractLinks(html: string, baseUrl: string): string[] {
  const base = new URL(baseUrl);
  const links: Set<string> = new Set();

  // Match href attributes on anchor tags only (never <link rel="preload">, stylesheets, or favicons)
  const hrefRegex = /<a\b[^>]*?\bhref=["']([^"']+)["']/gi;
  let match;

  while ((match = hrefRegex.exec(html)) !== null) {
    try {
      const href = match[1];

      // A whitespace-only href is not a link. Before relative hrefs were resolved it fell
      // through the skip below; now it would resolve to the page itself and add a self-link.
      if (!href.trim()) {
        continue;
      }

      // Skip excluded patterns
      if (EXCLUDE_PATTERNS.some(pattern => pattern.test(href))) {
        continue;
      }

      // Resolve against the page URL, not the origin: a document-relative href such as
      // "research.html" is how a flat static site links between pages, and skipping those
      // left the whole link graph empty for such sites (rankcli #23). mailto:, tel:,
      // javascript: and fragments are already gone via EXCLUDE_PATTERNS, and the
      // same-hostname check below still drops anything off-site.
      const url = new URL(href, baseUrl);

      // Only include same-domain links
      if (url.hostname !== base.hostname) {
        continue;
      }

      // Normalize the URL
      const normalized = normalizeUrl(url);
      if (normalized) {
        links.add(normalized);
      }
    } catch {
      // Invalid URL, skip
    }
  }

  return Array.from(links);
}

/** The same-site links in a page's HTML, before any JavaScript runs, one spelling per page. */
export const extractInternalLinks = extractLinks;

/**
 * Normalize a URL for deduplication
 */
function normalizeUrl(url: URL): string | null {
  // Remove hash
  url.hash = '';

  // Remove common tracking parameters
  const paramsToRemove = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'ref', 'source'];
  for (const param of paramsToRemove) {
    url.searchParams.delete(param);
  }

  // Remove trailing slash for consistency
  let pathname = url.pathname;
  if (pathname.length > 1 && pathname.endsWith('/')) {
    pathname = pathname.slice(0, -1);
  }

  // Skip root (we already have it)
  if (pathname === '' || pathname === '/') {
    return null;
  }

  return `${url.protocol}//${url.host}${pathname}${url.search}`;
}

/**
 * Calculate priority score for a URL
 */
function calculatePriority(url: string): number {
  try {
    const pathname = new URL(url).pathname;

    // High priority pages (8-10)
    for (const pattern of HIGH_PRIORITY_PATTERNS) {
      if (pattern.test(pathname)) {
        return 9;
      }
    }

    // Medium priority pages (5-7)
    for (const pattern of MEDIUM_PRIORITY_PATTERNS) {
      if (pattern.test(pathname)) {
        return 6;
      }
    }

    // Lower priority for deep paths (2-4)
    const depth = (pathname.match(/\//g) || []).length;
    if (depth >= 3) {
      return 2;
    }
    if (depth === 2) {
      return 4;
    }

    // Default priority for other pages
    return 5;
  } catch {
    return 1;
  }
}

/**
 * Discover pages from HTML content
 *
 * @param baseUrl - The base URL of the site
 * @param html - The HTML content of the homepage
 * @param maxPages - Maximum number of pages to return
 * @returns Array of discovered pages sorted by priority
 */
export function discoverPagesFromLinks(
  baseUrl: string,
  html: string,
  maxPages: number = 5
): DiscoveredPage[] {
  const links = extractLinks(html, baseUrl);

  // Score and sort links
  const pages: DiscoveredPage[] = links.map(url => ({
    url,
    source: 'internal-link' as const,
    priority: calculatePriority(url),
  }));

  // Sort by priority (descending) and take top N
  pages.sort((a, b) => b.priority - a.priority);

  return pages.slice(0, maxPages);
}

/**
 * Parse sitemap XML to extract URLs
 */
export function parseSitemap(xml: string, baseUrl: string): DiscoveredPage[] {
  const pages: DiscoveredPage[] = [];
  const base = new URL(baseUrl);

  // Simple regex-based XML parsing for <loc> tags
  const locRegex = /<loc>([^<]+)<\/loc>/gi;
  let match;

  while ((match = locRegex.exec(xml)) !== null) {
    try {
      const url = new URL(match[1]);

      // Only include same-domain URLs
      if (url.hostname !== base.hostname) {
        continue;
      }

      // Skip excluded patterns
      if (EXCLUDE_PATTERNS.some(pattern => pattern.test(url.pathname))) {
        continue;
      }

      pages.push({
        url: url.href,
        source: 'sitemap',
        priority: calculatePriority(url.href),
      });
    } catch {
      // Invalid URL, skip
    }
  }

  return pages;
}

/**
 * Merge pages from multiple sources, deduplicating by URL
 */
export function mergePages(
  ...pageSets: DiscoveredPage[][]
): DiscoveredPage[] {
  const seen = new Map<string, DiscoveredPage>();

  for (const pages of pageSets) {
    for (const page of pages) {
      const existing = seen.get(page.url);
      if (!existing || page.priority > existing.priority) {
        seen.set(page.url, page);
      }
    }
  }

  return Array.from(seen.values())
    .sort((a, b) => b.priority - a.priority);
}
