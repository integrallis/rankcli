// DOM Analysis Checks
// Checks for DOM size, depth, and render-blocking resources

import * as cheerio from 'cheerio';
import type { AuditIssue } from '../types.js';
import { ISSUE_DEFINITIONS } from '../types.js';

const DOM_SIZE_WARNING = 1500;
const DOM_SIZE_ERROR = 3000;
const DOM_DEPTH_WARNING = 32;

export interface DOMAnalysisData {
  nodeCount: number;
  maxDepth: number;
  renderBlockingResources: {
    css: string[];
    js: string[];
  };
  totalRenderBlockingSize: number;
  criticalPathLength: number;
}

/**
 * Count DOM elements.
 *
 * Elements only - not text, whitespace or comment nodes. This used to count every node cheerio
 * hands back, while the thresholds it feeds (1500 / 3000) are taken from Lighthouse, which
 * counts elements. Measured on tailwindcss.com: 3,231 nodes against 2,230 elements, the
 * difference being 796 whitespace nodes and 205 comments. That pushed a page with a
 * warning-sized DOM over the error line, and `--fail-on error` exits 1 - so re-indenting a
 * template or leaving comments in the output could fail a build.
 */
function countNodes($: cheerio.CheerioAPI): number {
  let count = 0;

  function traverse(node: unknown): void {
    const el = node as { type?: string; children?: unknown[] };
    if (el.type === 'tag') count++;
    if (el.children) {
      for (const child of el.children) traverse(child);
    }
  }

  $.root().each((_, el) => traverse(el));

  return count;
}

/**
 * Calculate maximum DOM depth
 */
function calculateMaxDepth($: cheerio.CheerioAPI): number {
  let maxDepth = 0;

  function traverse(element: unknown, depth: number): void {
    maxDepth = Math.max(maxDepth, depth);
    const el = element as { children?: unknown[] };
    if (el.children) {
      for (const child of el.children) {
        traverse(child, depth + 1);
      }
    }
  }

  const root = $.root();
  root.each((_, el) => traverse(el, 0));

  return maxDepth;
}

/**
 * Find render-blocking resources
 */
/**
 * Whether a stylesheet's media attribute blocks the first render on a screen. Media that never
 * matches a screen (print, speech) does not; neither does a media query list made only of such
 * types. Anything else (all, screen, width queries) is treated as blocking.
 */
function mediaBlocksScreenRender(media: string | undefined): boolean {
  if (!media || !media.trim()) return true;
  return media
    .toLowerCase()
    .split(',')
    .map((q) => q.trim())
    .some((q) => !/^(only\s+)?(print|speech|aural|braille|embossed|handheld|projection|tty|tv)\b/.test(q) && !/^not\s+(all|screen)\b/.test(q));
}

function findRenderBlockingResources($: cheerio.CheerioAPI): { css: string[]; js: string[] } {
  const css: string[] = [];
  const js: string[] = [];

  // Find render-blocking CSS: a stylesheet in <head> whose media applies to the screen when the
  // page first renders. A <noscript> copy is the fallback for the media="print" onload pattern
  // this check recommends; browsers with JavaScript never load it (rankcli #34, item 7).
  // The engine strips <noscript> wrappers before the checks run, so the fallback copy also
  // arrives as a plain link: a stylesheet the page loads asynchronously elsewhere is not blocking.
  const loadedAsync = new Set<string>();
  $('head link[onload][href]').each((_, el) => {
    const $el = $(el);
    const rel = ($el.attr('rel') || '').toLowerCase();
    const asyncStylesheet = rel.includes('stylesheet') && !mediaBlocksScreenRender($el.attr('media'));
    const preloadedStyle = rel.includes('preload') && ($el.attr('as') || '').toLowerCase() === 'style';
    if (asyncStylesheet || preloadedStyle) loadedAsync.add($el.attr('href') as string);
  });

  $('head link[rel="stylesheet"]').each((_, el) => {
    const $el = $(el);
    const href = $el.attr('href');
    const disabled = $el.attr('disabled') !== undefined;

    if (!href || disabled || $el.closest('noscript').length > 0) return;
    if (!mediaBlocksScreenRender($el.attr('media')) || loadedAsync.has(href)) return;
    if (!css.includes(href)) css.push(href);
  });

  // An inline <style> is parser-blocking but costs no network round-trip before first
  // paint; inlining critical CSS is the remedy this check recommends, so it is not counted
  // (rankcli #19: counting it made the finding impossible to clear).

  // Find render-blocking JS (in head, without async/defer)
  $('head script[src]').each((_, el) => {
    const src = $(el).attr('src');
    const async = $(el).attr('async');
    const defer = $(el).attr('defer');
    const type = $(el).attr('type');

    // Skip module scripts (they're deferred by default) and non-JS
    if (type === 'module' || (type && !type.includes('javascript'))) {
      return;
    }

    if (src && !async && !defer) {
      js.push(src);
    }
  });

  return { css, js };
}

/**
 * Analyze DOM structure and render-blocking resources
 */
export function analyzeDOMStructure(html: string, url: string): { issues: AuditIssue[]; data: DOMAnalysisData } {
  const issues: AuditIssue[] = [];
  const $ = cheerio.load(html);

  // Count nodes
  const nodeCount = countNodes($);

  // Calculate depth
  const maxDepth = calculateMaxDepth($);

  // Find render-blocking resources
  const renderBlockingResources = findRenderBlockingResources($);
  const criticalPathLength = renderBlockingResources.css.length + renderBlockingResources.js.length;

  // Generate issues
  if (nodeCount > DOM_SIZE_ERROR) {
    issues.push({
      ...ISSUE_DEFINITIONS.DOM_SIZE_EXCESSIVE,
      severity: 'error',
      affectedUrls: [url],
      details: {
        nodeCount,
        threshold: DOM_SIZE_WARNING,
        recommendation: 'Reduce DOM size to under 1500 nodes',
      },
    });
  } else if (nodeCount > DOM_SIZE_WARNING) {
    issues.push({
      ...ISSUE_DEFINITIONS.DOM_SIZE_EXCESSIVE,
      affectedUrls: [url],
      details: {
        nodeCount,
        threshold: DOM_SIZE_WARNING,
        recommendation: 'Consider simplifying page structure',
      },
    });
  }

  if (maxDepth > DOM_DEPTH_WARNING) {
    issues.push({
      ...ISSUE_DEFINITIONS.DOM_DEPTH_EXCESSIVE,
      affectedUrls: [url],
      details: {
        maxDepth,
        threshold: DOM_DEPTH_WARNING,
      },
    });
  }

  if (criticalPathLength > 0) {
    issues.push({
      ...ISSUE_DEFINITIONS.RENDER_BLOCKING_RESOURCES,
      affectedUrls: [url],
      details: {
        cssFiles: renderBlockingResources.css,
        jsFiles: renderBlockingResources.js,
        totalCount: criticalPathLength,
        recommendation:
          renderBlockingResources.css.length > 0
            ? 'Inline the critical CSS and load the rest with media="print" onload, or preload it; add async or defer to the scripts'
            : 'Add async or defer to the scripts',
      },
    });
  }

  return {
    issues,
    data: {
      nodeCount,
      maxDepth,
      renderBlockingResources,
      totalRenderBlockingSize: 0, // Would need to fetch resources to calculate
      criticalPathLength,
    },
  };
}
