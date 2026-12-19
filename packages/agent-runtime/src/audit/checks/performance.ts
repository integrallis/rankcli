import { httpPost } from '../../utils/http.js';
import type { AuditIssue } from '../types.js';
import { ISSUE_DEFINITIONS } from '../types.js';

export interface PerformanceData {
  loadTime: number; // ms
  ttfb: number; // ms
  htmlSize: number; // bytes
  compressed: boolean;
  cacheControl?: string;
  contentEncoding?: string;
}

const SLOW_TTFB_MS = 600;
const SLOW_PAGE_MS = 3000;
/** Extra samples taken only when the first one crosses a threshold. */
const RESAMPLES = 2;
const RESAMPLE_DELAY_MS = 300;

interface TimedResponse {
  /** Time until the response headers arrived (fetch resolves at headers). */
  ttfb: number;
  /** Time until the whole body was read. */
  loadTime: number;
  body: string;
  headers: Record<string, string>;
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

async function timedGet(url: string, timeout: number): Promise<TimedResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const start = now();
    const response = await fetch(url, {
      headers: { 'User-Agent': 'RankCLI/1.0 (+https://rankcli.dev)', 'Accept-Encoding': 'gzip, deflate, br' },
      redirect: 'follow',
      signal: controller.signal,
    });
    const ttfb = now() - start;
    const body = await response.text();
    const loadTime = now() - start;
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => { headers[key.toLowerCase()] = value; });
    return { ttfb, loadTime, body, headers };
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw new Error(`Request timeout after ${timeout}ms`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Timing findings are only as good as the measurement. The audit runs dozens of checks against
 * the page at once (and a site audit several pages at once), so one sample can include time
 * spent waiting on the auditor's own network and event loop: rankcli.dev's pages answered in
 * 70 to 120 ms one at a time and were reported at 640 ms and 1378 ms from inside a crawl
 * (rankcli #34, item 6). TTFB is now the time to the response headers, not a fraction of the
 * download, and a sample over a threshold is re-measured before it is reported; the fastest
 * sample counts, since contention only ever adds time.
 */
export async function analyzePerformance(url: string): Promise<{ issues: AuditIssue[]; data: PerformanceData }> {
  const issues: AuditIssue[] = [];

  try {
    const first = await timedGet(url, 30000);
    let ttfb = first.ttfb;
    let loadTime = first.loadTime;
    let samples = 1;
    for (let i = 0; i < RESAMPLES && (ttfb > SLOW_TTFB_MS || loadTime > SLOW_PAGE_MS); i++) {
      await new Promise((resolve) => setTimeout(resolve, RESAMPLE_DELAY_MS));
      try {
        const next = await timedGet(url, 30000);
        ttfb = Math.min(ttfb, next.ttfb);
        loadTime = Math.min(loadTime, next.loadTime);
        samples++;
      } catch {
        break;
      }
    }
    ttfb = Math.round(ttfb);
    loadTime = Math.round(loadTime);

    const htmlSize = first.body.length;
    const contentEncoding = first.headers['content-encoding'];
    const cacheControl = first.headers['cache-control'];
    const compressed = !!contentEncoding && ['gzip', 'deflate', 'br'].some(e => contentEncoding.includes(e));

    const data: PerformanceData = {
      loadTime,
      ttfb,
      htmlSize,
      compressed,
      cacheControl,
      contentEncoding,
    };
    const measured = samples > 1 ? `fastest of ${samples} samples` : '1 sample';

    // Check load time
    if (loadTime > SLOW_PAGE_MS) {
      issues.push({
        ...ISSUE_DEFINITIONS.SLOW_PAGE,
        affectedUrls: [url],
        details: { loadTime: `${(loadTime / 1000).toFixed(1)}s`, measured },
      });
    }

    // Check TTFB
    if (ttfb > SLOW_TTFB_MS) {
      issues.push({
        ...ISSUE_DEFINITIONS.SLOW_TTFB,
        affectedUrls: [url],
        details: { ttfb: `${ttfb}ms`, measured },
      });
    }

    // Check HTML size
    if (htmlSize > 300 * 1024) { // > 300KB: 100 flagged most modern homepages
      issues.push({
        ...ISSUE_DEFINITIONS.HTML_TOO_LARGE,
        affectedUrls: [url],
        details: { size: `${(htmlSize / 1024).toFixed(0)}KB` },
      });
    }

    // Check compression
    if (!compressed && htmlSize > 1024) {
      issues.push({
        ...ISSUE_DEFINITIONS.UNCOMPRESSED,
        affectedUrls: [url],
        details: { htmlSize: `${(htmlSize / 1024).toFixed(0)}KB` },
      });
    }

    // Check cache headers
    if (!cacheControl) {
      issues.push({
        ...ISSUE_DEFINITIONS.NO_CACHE,
        affectedUrls: [url],
      });
    }

    return { issues, data };
  } catch (error) {
    return {
      issues: [{
        ...ISSUE_DEFINITIONS.SLOW_PAGE,
        affectedUrls: [url],
        details: { error: error instanceof Error ? error.message : 'Request failed' },
      }],
      data: {
        loadTime: 0,
        ttfb: 0,
        htmlSize: 0,
        compressed: false,
      }
    };
  }
}

// Fetch Core Web Vitals from CrUX API (requires API key)
export async function fetchCoreWebVitals(url: string, apiKey?: string): Promise<{
  lcp?: { value: number; rating: 'good' | 'needs-improvement' | 'poor' };
  fid?: { value: number; rating: 'good' | 'needs-improvement' | 'poor' };
  cls?: { value: number; rating: 'good' | 'needs-improvement' | 'poor' };
  inp?: { value: number; rating: 'good' | 'needs-improvement' | 'poor' };
} | null> {
  if (!apiKey) return null;

  try {
    const response = await httpPost<{ record?: { metrics?: Record<string, { percentiles?: { p75?: number } }> } }>(
      `https://chromeuxreport.googleapis.com/v1/records:queryRecord?key=${apiKey}`,
      { url },
      { timeout: 10000 }
    );

    const metrics = response.data?.record?.metrics;
    if (!metrics) return null;

    const getRating = (value: number, thresholds: [number, number]): 'good' | 'needs-improvement' | 'poor' => {
      if (value <= thresholds[0]) return 'good';
      if (value <= thresholds[1]) return 'needs-improvement';
      return 'poor';
    };

    return {
      lcp: metrics.largest_contentful_paint?.percentiles?.p75 ? {
        value: metrics.largest_contentful_paint.percentiles.p75,
        rating: getRating(metrics.largest_contentful_paint.percentiles.p75, [2500, 4000]),
      } : undefined,
      fid: metrics.first_input_delay?.percentiles?.p75 ? {
        value: metrics.first_input_delay.percentiles.p75,
        rating: getRating(metrics.first_input_delay.percentiles.p75, [100, 300]),
      } : undefined,
      cls: metrics.cumulative_layout_shift?.percentiles?.p75 ? {
        value: metrics.cumulative_layout_shift.percentiles.p75,
        rating: getRating(metrics.cumulative_layout_shift.percentiles.p75, [0.1, 0.25]),
      } : undefined,
      inp: metrics.interaction_to_next_paint?.percentiles?.p75 ? {
        value: metrics.interaction_to_next_paint.percentiles.p75,
        rating: getRating(metrics.interaction_to_next_paint.percentiles.p75, [200, 500]),
      } : undefined,
    };
  } catch {
    return null;
  }
}
