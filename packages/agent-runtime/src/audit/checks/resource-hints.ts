// Resource Hints Optimization Checks
// Analyzes dns-prefetch, preconnect, prefetch, preload, modulepreload, and early hints
// Based on advanced performance SEO research

import * as cheerio from 'cheerio';
import { httpGet } from '../../utils/http.js';
import type { AuditIssue } from '../types.js';
import { ISSUE_DEFINITIONS } from '../types.js';

export interface ResourceHint {
  type: 'dns-prefetch' | 'preconnect' | 'prefetch' | 'preload' | 'modulepreload';
  href: string;
  as?: string;
  crossorigin?: string;
}

export interface ResourceHintsData {
  dnsPrefetch: string[];
  preconnect: string[];
  prefetch: string[];
  preload: ResourceHint[];
  modulepreload: string[];
  thirdPartyDomains: string[];
  missingPreconnects: string[];
  earlyHints: boolean;
  http2Push: boolean;
}

/**
 * Extract all resource hints from HTML
 */
export function extractResourceHints(html: string): ResourceHint[] {
  const $ = cheerio.load(html);
  const hints: ResourceHint[] = [];

  // dns-prefetch
  $('link[rel="dns-prefetch"]').each((_, el) => {
    const href = $(el).attr('href');
    if (href) {
      hints.push({ type: 'dns-prefetch', href });
    }
  });

  // preconnect
  $('link[rel="preconnect"]').each((_, el) => {
    const href = $(el).attr('href');
    if (href) {
      hints.push({
        type: 'preconnect',
        href,
        crossorigin: $(el).attr('crossorigin'),
      });
    }
  });

  // prefetch
  $('link[rel="prefetch"]').each((_, el) => {
    const href = $(el).attr('href');
    if (href) {
      hints.push({
        type: 'prefetch',
        href,
        as: $(el).attr('as'),
      });
    }
  });

  // preload
  $('link[rel="preload"]').each((_, el) => {
    const href = $(el).attr('href');
    if (href) {
      hints.push({
        type: 'preload',
        href,
        as: $(el).attr('as'),
        crossorigin: $(el).attr('crossorigin'),
      });
    }
  });

  // modulepreload
  $('link[rel="modulepreload"]').each((_, el) => {
    const href = $(el).attr('href');
    if (href) {
      hints.push({ type: 'modulepreload', href });
    }
  });

  return hints;
}

/**
 * Detect third-party domains used on the page
 */
export function detectThirdPartyDomains(html: string, pageUrl: string): string[] {
  const $ = cheerio.load(html);
  const baseDomain = new URL(pageUrl).hostname;
  const domains = new Set<string>();

  // Check scripts
  $('script[src]').each((_, el) => {
    try {
      const src = $(el).attr('src')!;
      const url = new URL(src, pageUrl);
      if (url.hostname !== baseDomain) {
        domains.add(url.origin);
      }
    } catch {
      // Invalid URL
    }
  });

  // Check stylesheets
  $('link[rel="stylesheet"][href]').each((_, el) => {
    try {
      const href = $(el).attr('href')!;
      const url = new URL(href, pageUrl);
      if (url.hostname !== baseDomain) {
        domains.add(url.origin);
      }
    } catch {
      // Invalid URL
    }
  });

  // Check images. A lazy-loaded or low-priority image is fetched after the critical path,
  // so its origin gains nothing from a preconnect (rankcli.dev #30: a lazy footer badge).
  $('img[src]').not('[loading="lazy"], [fetchpriority="low"]').each((_, el) => {
    try {
      const src = $(el).attr('src')!;
      const url = new URL(src, pageUrl);
      if (url.hostname !== baseDomain) {
        domains.add(url.origin);
      }
    } catch {
      // Invalid URL
    }
  });

  // Check fonts (from @font-face in style tags - simplified)
  const styleContent = $('style').text();
  const fontUrlMatches = styleContent.match(/url\(['"]?(https?:\/\/[^'")\s]+)/g) || [];
  for (const match of fontUrlMatches) {
    try {
      const url = match.replace(/url\(['"]?/, '');
      const parsed = new URL(url);
      if (parsed.hostname !== baseDomain) {
        domains.add(parsed.origin);
      }
    } catch {
      // Invalid URL
    }
  }

  return [...domains];
}

/**
 * Common third-party services that should have preconnect
 */
const CRITICAL_THIRD_PARTIES: Record<string, string[]> = {
  'fonts.googleapis.com': ['https://fonts.googleapis.com', 'https://fonts.gstatic.com'],
  'fonts.gstatic.com': ['https://fonts.googleapis.com', 'https://fonts.gstatic.com'],
  'www.google-analytics.com': ['https://www.google-analytics.com'],
  'www.googletagmanager.com': ['https://www.googletagmanager.com'],
  'cdn.jsdelivr.net': ['https://cdn.jsdelivr.net'],
  'unpkg.com': ['https://unpkg.com'],
  'cdnjs.cloudflare.com': ['https://cdnjs.cloudflare.com'],
  'ajax.googleapis.com': ['https://ajax.googleapis.com'],
  'connect.facebook.net': ['https://connect.facebook.net'],
  'platform.twitter.com': ['https://platform.twitter.com'],
  'www.youtube.com': ['https://www.youtube.com', 'https://i.ytimg.com'],
  'player.vimeo.com': ['https://player.vimeo.com'],
  'js.stripe.com': ['https://js.stripe.com'],
};

/**
 * Find missing preconnects for critical third-party resources
 */
export function findMissingPreconnects(
  thirdPartyDomains: string[],
  existingHints: ResourceHint[]
): string[] {
  const preconnected = new Set(
    existingHints
      .filter((h) => h.type === 'preconnect' || h.type === 'dns-prefetch')
      .map((h) => {
        try {
          return new URL(h.href).origin;
        } catch {
          return h.href;
        }
      })
  );

  const missing: string[] = [];

  for (const domain of thirdPartyDomains) {
    try {
      const hostname = new URL(domain).hostname;
      const recommended = CRITICAL_THIRD_PARTIES[hostname] || [domain];

      for (const rec of recommended) {
        if (!preconnected.has(rec)) {
          missing.push(rec);
        }
      }
    } catch {
      // Invalid URL
    }
  }

  return [...new Set(missing)];
}

/**
 * Check for HTTP/2 Server Push and 103 Early Hints
 */
export async function checkAdvancedHints(
  url: string
): Promise<{ earlyHints: boolean; http2Push: boolean; linkHeaders: string[] }> {
  try {
    const response = await httpGet<string>(url, {
      
      timeout: 10000,
      validateStatus: () => true,
      // Note: fetch doesn't expose HTTP/2 details natively, this is simplified
    });

    const linkHeader = response.headers['link'] || '';
    const linkHeaders = Array.isArray(linkHeader) ? linkHeader : [linkHeader];

    // Check for preload hints in Link header
    const hasPreloadLinks = linkHeaders.some(
      (h) => h.includes('rel=preload') || h.includes("rel='preload'") || h.includes('rel="preload"')
    );

    return {
      earlyHints: false, // Would need special handling to detect 103
      http2Push: hasPreloadLinks,
      linkHeaders: linkHeaders.filter(Boolean),
    };
  } catch {
    return { earlyHints: false, http2Push: false, linkHeaders: [] };
  }
}

/**
 * Analyze preload usage for critical resources
 */
export function analyzePreloads(
  html: string,
  preloads: ResourceHint[]
): { missing: string[]; unused: string[] } {
  const $ = cheerio.load(html);
  const criticalResources: string[] = [];

  // The LCP image candidate, if the page renders one (rankcli #42)
  const hero = findHeroImage(html, 'https://example.invalid/');
  if (hero && !hero.prioritized) criticalResources.push(hero.src);

  // Critical fonts
  $('link[rel="stylesheet"][href*="font"]').each((_, el) => {
    const href = $(el).attr('href');
    if (href) criticalResources.push(href);
  });

  // Check for missing preloads
  const preloadedUrls = new Set(preloads.map((p) => p.href));
  const missing = criticalResources.filter((r) => !preloadedUrls.has(r));

  // Check for unused preloads (preloaded but not used)
  // This would need runtime analysis, so we'll do a basic check
  const pageContent = $.html();
  const unused = preloads
    .map((p) => p.href)
    .filter((href) => !pageContent.includes(href.split('/').pop() || ''));

  return { missing: missing.slice(0, 3), unused };
}

export interface HeroImage {
  /** The image URL as written in the page (src, or the url() of a background). */
  src: string;
  /** The same URL resolved against the page URL. */
  url: string;
  kind: 'img' | 'background';
  /** Why this element was taken for the hero. */
  reason: string;
  /** Already preloaded or fetchpriority="high". */
  prioritized: boolean;
}

const HERO_CONTAINER = /\b(hero|banner|masthead|jumbotron|splash|cover|showcase|lead-image|featured-image)\b/i;
const NOT_HERO = /(logo|icon|avatar|badge|sprite|pixel|spacer|tracking|emoji|favicon|shields\.io)/i;
const TRACKING_HOST = /(facebook\.com\/tr|google-analytics\.com|googletagmanager\.com|doubleclick\.net|bat\.bing\.com|pixel\.|analytics\.)/i;

function numAttr(v: string | undefined): number | null {
  if (!v) return null;
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
}

function resolve(src: string, pageUrl: string): string {
  try {
    return new URL(src, pageUrl).href;
  } catch {
    return src;
  }
}

function firstSrcsetUrl(srcset: string | undefined): string | undefined {
  return srcset?.split(',')[0]?.trim().split(/\s+/)[0] || undefined;
}

function srcsetUrls(srcset: string | undefined): string[] {
  return (srcset || '').split(',').map((c) => c.trim().split(/\s+/)[0]).filter(Boolean);
}

function isSvg(src: string): boolean {
  return /\.svg(\?|#|$)/i.test(src) || /^data:image\/svg/i.test(src);
}

/**
 * Find the image a browser would most likely paint as the LCP element, from the HTML alone.
 * Returns null when the page renders no such image: SVG logos, small images, lazy images,
 * tracking pixels and badges do not count, and neither do og:image / twitter:image, which
 * are never rendered (rankcli #42).
 */
export function findHeroImage(html: string, pageUrl: string): HeroImage | null {
  const $ = cheerio.load(html);

  // Image URLs the page already prioritizes with a preload.
  const preloaded = new Set<string>();
  $('link[rel~="preload"][as="image"]').each((_, el) => {
    const href = $(el).attr('href');
    if (href) preloaded.add(resolve(href, pageUrl));
    for (const u of srcsetUrls($(el).attr('imagesrcset'))) preloaded.add(resolve(u, pageUrl));
  });
  const isPreloaded = (urls: string[]) => urls.some((u) => preloaded.has(resolve(u, pageUrl)));

  const hasHeroAncestor = (el: Parameters<typeof $>[0]) =>
    $(el)
      .parents()
      .toArray()
      .some((p) => HERO_CONTAINER.test(`${$(p).attr('class') || ''} ${$(p).attr('id') || ''}`));

  let firstUndimensioned: HeroImage | null = null;

  const imgs = $('body img').toArray();
  for (const el of imgs) {
    const $el = $(el);
    const srcset = $el.attr('srcset') || $el.closest('picture').find('source').first().attr('srcset');
    const src = $el.attr('src') || firstSrcsetUrl(srcset);
    if (!src || src.startsWith('data:')) continue;
    if ((($el.attr('loading') || '').toLowerCase()) === 'lazy') continue;
    if (isSvg(src)) continue;
    if (TRACKING_HOST.test(src)) continue;
    const label = `${src} ${$el.attr('class') || ''} ${$el.attr('id') || ''} ${$el.attr('alt') || ''}`;
    if (NOT_HERO.test(label)) continue;
    if ($el.closest('header, nav, footer, aside').length > 0 && !hasHeroAncestor(el)) continue;
    const w = numAttr($el.attr('width'));
    const h = numAttr($el.attr('height'));
    if ((w !== null && w < 200) || (h !== null && h < 100)) continue;
    const style = ($el.attr('style') || '').replace(/\s/g, '');
    if (/display:none|visibility:hidden/.test(style) || $el.attr('hidden') !== undefined) continue;

    const prioritized =
      (($el.attr('fetchpriority') || '').toLowerCase()) === 'high' ||
      isPreloaded([src, ...srcsetUrls(srcset)]);
    const make = (reason: string): HeroImage => ({ src, url: resolve(src, pageUrl), kind: 'img', reason, prioritized });

    if (prioritized) return make('fetchpriority-or-preloaded');
    if (hasHeroAncestor(el)) return make('hero-container');
    if ((($el.attr('loading') || '').toLowerCase()) === 'eager') return make('loading-eager');
    if ((w !== null && w >= 400) || (h !== null && h >= 300)) return make('large-dimensions');
    if (w === null && h === null && !firstUndimensioned) firstUndimensioned = make('first-content-image');
  }

  // A CSS background on a hero element.
  for (const el of $('body [style*="background"]').toArray()) {
    const $el = $(el);
    if (!HERO_CONTAINER.test(`${$el.attr('class') || ''} ${$el.attr('id') || ''}`)) continue;
    const m = /url\(\s*['"]?([^'")]+)['"]?\s*\)/i.exec($el.attr('style') || '');
    if (!m || m[1].startsWith('data:') || isSvg(m[1])) continue;
    return {
      src: m[1],
      url: resolve(m[1], pageUrl),
      kind: 'background',
      reason: 'hero-background',
      prioritized: isPreloaded([m[1]]),
    };
  }

  return firstUndimensioned;
}

/**
 * Main function: Analyze resource hints optimization
 */
export function analyzeResourceHints(
  html: string,
  url: string
): { issues: AuditIssue[]; data: ResourceHintsData } {
  const issues: AuditIssue[] = [];

  const hints = extractResourceHints(html);
  const thirdPartyDomains = detectThirdPartyDomains(html, url);
  const missingPreconnects = findMissingPreconnects(thirdPartyDomains, hints);

  const dnsPrefetch = hints.filter((h) => h.type === 'dns-prefetch').map((h) => h.href);
  const preconnect = hints.filter((h) => h.type === 'preconnect').map((h) => h.href);
  const prefetch = hints.filter((h) => h.type === 'prefetch').map((h) => h.href);
  const preload = hints.filter((h) => h.type === 'preload');
  const modulepreload = hints.filter((h) => h.type === 'modulepreload').map((h) => h.href);

  // Check for missing preconnects
  if (missingPreconnects.length > 0) {
    issues.push({
      code: 'MISSING_PRECONNECT',
      severity: 'warning',
      category: 'performance',
      title: 'Missing preconnect hints for third-party origins',
      description: `${missingPreconnects.length} third-party origins used without preconnect hints.`,
      impact: 'Connection setup to third-party origins adds latency to resource loading.',
      howToFix: `Add preconnect hints: ${missingPreconnects.slice(0, 3).map((d) => `<link rel="preconnect" href="${d}">`).join(' ')}`,
      affectedUrls: [url],
      details: { missingPreconnects: missingPreconnects.slice(0, 5) },
    });
  }

  // Check if Google Fonts are used without proper hints
  const usesGoogleFonts = thirdPartyDomains.some(
    (d) => d.includes('fonts.googleapis.com') || d.includes('fonts.gstatic.com')
  );
  const hasGoogleFontsPreconnect =
    preconnect.some((h) => h.includes('fonts.googleapis.com')) &&
    preconnect.some((h) => h.includes('fonts.gstatic.com'));

  if (usesGoogleFonts && !hasGoogleFontsPreconnect) {
    issues.push({
      code: 'GOOGLE_FONTS_NO_PRECONNECT',
      severity: 'warning',
      category: 'performance',
      title: 'Google Fonts without preconnect',
      description: 'Google Fonts are used but preconnect hints are missing.',
      impact: 'Adds significant latency to font loading, affecting LCP.',
      howToFix:
        'Add: <link rel="preconnect" href="https://fonts.googleapis.com"> and <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>',
      affectedUrls: [url],
    });
  }

  // Check for LCP image preload: only when the page renders a likely hero image (rankcli #42)
  const $ = cheerio.load(html);
  const hero = findHeroImage(html, url);

  if (hero && !hero.prioritized) {
    issues.push({
      code: 'HERO_IMAGE_NOT_PRELOADED',
      severity: 'notice',
      category: 'performance',
      title: 'Hero image not preloaded',
      description: `The likely LCP image ${hero.url} is neither preloaded nor marked fetchpriority="high".`,
      impact: 'Preloading LCP images can improve Largest Contentful Paint.',
      howToFix: hero.kind === 'img'
        ? `Add fetchpriority="high" to the hero <img>, or <link rel="preload" href="${hero.src}" as="image" fetchpriority="high"> on this page only. Preload only this image: it is the one the page renders.`
        : `Add <link rel="preload" href="${hero.src}" as="image" fetchpriority="high"> on this page only. Preload only this image: it is the one the page renders.`,
      affectedUrls: [url],
      details: { heroImage: hero.url, heroSrc: hero.src, kind: hero.kind, reason: hero.reason },
    });
  }

  // Check for critical CSS preload
  const hasRenderBlockingCSS =
    $('link[rel="stylesheet"]').filter((_, el) => !$(el).attr('media') || $(el).attr('media') === 'all').length > 0;
  const hasCSSPreload = preload.some((p) => p.as === 'style');

  if (hasRenderBlockingCSS && !hasCSSPreload && preload.length === 0) {
    issues.push({
      code: 'NO_CRITICAL_RESOURCE_PRELOAD',
      severity: 'notice',
      category: 'performance',
      title: 'No critical resources preloaded',
      description: 'Page has render-blocking resources but no preload hints.',
      impact: 'Preloading critical resources can improve initial render time.',
      howToFix: 'Consider preloading critical CSS, fonts, or hero images.',
      affectedUrls: [url],
    });
  }

  // Check for excessive preloads (can hurt performance)
  if (preload.length > 10) {
    issues.push({
      code: 'EXCESSIVE_PRELOADS',
      severity: 'warning',
      category: 'performance',
      title: 'Too many preload hints',
      description: `Page has ${preload.length} preload hints, which can degrade performance.`,
      impact: 'Preloading too many resources competes for bandwidth and can delay critical resources.',
      howToFix: 'Limit preloads to truly critical resources (2-5 maximum).',
      affectedUrls: [url],
    });
  }

  // Check for modulepreload for ES modules
  const hasESModules = $('script[type="module"]').length > 0;
  if (hasESModules && modulepreload.length === 0) {
    issues.push({
      code: 'ES_MODULES_NO_MODULEPRELOAD',
      severity: 'notice',
      category: 'performance',
      title: 'ES modules without modulepreload',
      description: 'Page uses ES modules but no modulepreload hints are present.',
      impact: 'Modulepreload can parallelize module loading for faster execution.',
      howToFix: 'Add <link rel="modulepreload" href="critical-module.js"> for critical modules.',
      affectedUrls: [url],
    });
  }

  return {
    issues,
    data: {
      dnsPrefetch,
      preconnect,
      prefetch,
      preload,
      modulepreload,
      thirdPartyDomains,
      missingPreconnects,
      earlyHints: false,
      http2Push: false,
    },
  };
}

export interface PreloadProbeResult {
  href: string;
  resolvedUrl: string;
  as?: string;
  status?: number;
  contentType?: string;
  ok: boolean;
  reason?: string;
}

export interface PreloadCheckOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Verify that <link rel="preload"> targets actually exist and do not answer
 * with HTTP errors or an SPA HTML fallback for non-document assets.
 */
export async function checkPreloadTargets(
  html: string,
  pageUrl: string,
  options: PreloadCheckOptions = {},
): Promise<{ issues: AuditIssue[]; data: { checked: PreloadProbeResult[] } }> {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 8000;
  const preloads = extractResourceHints(html).filter(h => h.type === 'preload');

  const candidates: Array<{ href: string; resolvedUrl: string; as?: string }> = [];
  const seen = new Set<string>();
  for (const hint of preloads) {
    let resolved: URL;
    try {
      resolved = new URL(hint.href, pageUrl);
    } catch {
      continue;
    }
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue;
    if (seen.has(resolved.href)) continue;
    seen.add(resolved.href);
    candidates.push({ href: hint.href, resolvedUrl: resolved.href, as: hint.as });
    if (candidates.length >= 10) break;
  }

  if (candidates.length === 0) {
    return { issues: [], data: { checked: [] } };
  }

  const checked = await Promise.all(
    candidates.map(async (cand): Promise<PreloadProbeResult> => {
      try {
        let res = await fetchFn(cand.resolvedUrl, {
          method: 'HEAD',
          headers: { 'User-Agent': 'RankCLI-Bot/1.0 (+https://rankcli.dev)' },
          redirect: 'follow',
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (res.status === 405 || res.status === 501) {
          res = await fetchFn(cand.resolvedUrl, {
            method: 'GET',
            headers: { 'User-Agent': 'RankCLI-Bot/1.0 (+https://rankcli.dev)' },
            redirect: 'follow',
            signal: AbortSignal.timeout(timeoutMs),
          });
          await res.body?.cancel().catch(() => {});
        }

        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        if (res.status >= 400) {
          return {
            ...cand,
            status: res.status,
            contentType: contentType || undefined,
            ok: false,
            reason: `HTTP ${res.status}`,
          };
        }

        const isDocumentPreload = (cand.as || '').toLowerCase() === 'document';
        if (!isDocumentPreload && (contentType.includes('text/html') || contentType.includes('application/xhtml+xml'))) {
          return {
            ...cand,
            status: res.status,
            contentType,
            ok: false,
            reason: `Returned ${contentType.split(';')[0]} for preload as="${cand.as || 'unknown'}" (likely SPA fallback)`,
          };
        }

        return {
          ...cand,
          status: res.status,
          contentType: contentType || undefined,
          ok: true,
        };
      } catch (err) {
        return {
          ...cand,
          ok: false,
          reason: err instanceof Error ? err.message : 'Request failed',
        };
      }
    }),
  );

  const unreachable = checked.filter(c => !c.ok);
  const issues: AuditIssue[] = [];
  if (unreachable.length > 0) {
    const summary = unreachable.map(c => `${c.href} (${c.reason})`).join('; ');
    issues.push({
      ...ISSUE_DEFINITIONS.PRELOAD_UNREACHABLE,
      description: `Preloaded asset is unreachable: ${summary}.`,
      affectedUrls: [pageUrl],
      details: { unreachable },
    });
  }

  return { issues, data: { checked } };
}
