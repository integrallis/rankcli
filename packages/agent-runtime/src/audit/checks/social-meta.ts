import * as cheerio from 'cheerio';
import type { AuditIssue } from '../types.js';
import { ISSUE_DEFINITIONS } from '../types.js';

export interface SocialMetaData {
  openGraph: {
    title?: string;
    description?: string;
    image?: string;
    images?: string[];
    url?: string;
    type?: string;
    siteName?: string;
  };
  twitter: {
    card?: string;
    title?: string;
    description?: string;
    image?: string;
    site?: string;
    creator?: string;
  };
  /** Every occurrence (in document order) for singleton meta/social tags that appeared >1 time. */
  duplicates?: Record<string, string[]>;
  hasFavicon: boolean;
  langAttribute?: string;
}

export interface ImageDimensions {
  width: number;
  height: number;
  format: 'png' | 'jpeg' | 'gif' | 'webp';
}

export interface SocialImageProbeResult {
  tag: 'og:image' | 'twitter:image';
  rawUrl: string;
  resolvedUrl: string;
  ok: boolean;
  status?: number;
  contentType?: string;
  byteLength?: number;
  dimensions?: ImageDimensions;
  reason?: string;
}

export interface SocialImageCheckData {
  images: SocialImageProbeResult[];
}

/**
 * Meta/social tags that must appear at most once in a document. When a static
 * HTML shell emits homepage tags and a per-page head manager (react-helmet-async,
 * next/head, etc.) appends page-specific tags, social crawlers and search parsers
 * typically honor only the first matching tag in document order.
 */
const SINGLETON_META_KEYS = [
  'description',
  'og:title',
  'og:description',
  'og:url',
  'og:type',
  'og:image',
  'twitter:card',
  'twitter:title',
  'twitter:description',
  'twitter:image',
] as const;

const TRACKED_KEYS = new Set<string>([
  ...SINGLETON_META_KEYS,
  'og:site_name',
  'twitter:site',
  'twitter:creator',
]);

function collectMetaTagValues($: cheerio.CheerioAPI): Record<string, string[]> {
  const values: Record<string, string[]> = {};
  $('meta').each((_, el) => {
    const rawKey = $(el).attr('property') || $(el).attr('name');
    if (!rawKey) return;
    const key = rawKey.trim().toLowerCase();
    if (!TRACKED_KEYS.has(key)) return;
    const content = $(el).attr('content');
    if (content === undefined) return;
    if (!values[key]) values[key] = [];
    values[key].push(content);
  });
  return values;
}

export function analyzeSocialMeta(html: string, url: string): { issues: AuditIssue[]; data: SocialMetaData } {
  const issues: AuditIssue[] = [];
  const $ = cheerio.load(html);

  const values = collectMetaTagValues($);
  const first = (key: string): string | undefined => values[key]?.[0];

  // Extract Open Graph data (first occurrence kept for scalar backward-compatibility)
  const openGraph = {
    title: first('og:title'),
    description: first('og:description'),
    image: first('og:image'),
    images: values['og:image'] ? [...values['og:image']] : undefined,
    url: first('og:url'),
    type: first('og:type'),
    siteName: first('og:site_name'),
  };

  // Extract Twitter Card data
  const twitter = {
    card: first('twitter:card'),
    title: first('twitter:title'),
    description: first('twitter:description'),
    image: first('twitter:image'),
    site: first('twitter:site'),
    creator: first('twitter:creator'),
  };

  // Detect duplicate singleton meta/social tags in document order
  const duplicates: Record<string, string[]> = {};
  for (const key of SINGLETON_META_KEYS) {
    const list = values[key];
    if (list && list.length > 1) {
      duplicates[key] = list;
    }
  }

  // Check favicon
  const hasFavicon = $('link[rel="icon"]').length > 0 ||
                     $('link[rel="shortcut icon"]').length > 0 ||
                     $('link[rel="apple-touch-icon"]').length > 0;

  // Check lang attribute
  const langAttribute = $('html').attr('lang');

  const data: SocialMetaData = {
    openGraph,
    twitter,
    ...(Object.keys(duplicates).length > 0 ? { duplicates } : {}),
    hasFavicon,
    langAttribute,
  };

  // ==================== Duplicate Meta / Social Tags ====================
  const duplicateKeys = Object.keys(duplicates);
  if (duplicateKeys.length > 0) {
    const summary = duplicateKeys.map(k => `${k} (${duplicates[k].length})`).join(', ');
    issues.push({
      ...ISSUE_DEFINITIONS.SOCIAL_TAG_DUPLICATED,
      description: `Found duplicate meta/social tags in document order: ${summary}. Social crawlers (Facebook, LinkedIn, X) and search parsers typically honor only the first matching tag, silently overriding page-specific values emitted later in <head>.`,
      affectedUrls: [url],
      details: {
        tags: duplicateKeys,
        duplicateCount: duplicateKeys.length,
        duplicates,
      },
    });
  }

  // ==================== Open Graph Checks ====================
  if (!openGraph.title) {
    issues.push({
      ...ISSUE_DEFINITIONS.OG_TITLE_MISSING,
      affectedUrls: [url],
    });
  }

  if (!openGraph.description) {
    issues.push({
      ...ISSUE_DEFINITIONS.OG_DESCRIPTION_MISSING,
      affectedUrls: [url],
    });
  }

  if (!openGraph.image) {
    issues.push({
      ...ISSUE_DEFINITIONS.OG_IMAGE_MISSING,
      affectedUrls: [url],
    });
  }

  if (!openGraph.url) {
    issues.push({
      ...ISSUE_DEFINITIONS.OG_URL_MISSING,
      affectedUrls: [url],
    });
  }

  if (!openGraph.type) {
    issues.push({
      ...ISSUE_DEFINITIONS.OG_TYPE_MISSING,
      affectedUrls: [url],
    });
  }

  // ==================== Twitter Card Checks ====================
  if (!twitter.card) {
    issues.push({
      ...ISSUE_DEFINITIONS.TWITTER_CARD_MISSING,
      affectedUrls: [url],
    });
  }

  if (!twitter.image && !openGraph.image) {
    // Only flag if no OG image either (Twitter falls back to OG)
    issues.push({
      ...ISSUE_DEFINITIONS.TWITTER_IMAGE_MISSING,
      affectedUrls: [url],
    });
  }

  // ==================== Favicon Check ====================
  if (!hasFavicon) {
    issues.push({
      ...ISSUE_DEFINITIONS.FAVICON_MISSING,
      affectedUrls: [url],
    });
  }

  // ==================== Lang Attribute Check ====================
  if (!langAttribute) {
    issues.push({
      ...ISSUE_DEFINITIONS.LANG_ATTR_MISSING,
      affectedUrls: [url],
    });
  }

  return { issues, data };
}

/**
 * Parse pixel dimensions from the leading bytes of PNG, JPEG, GIF, or WebP
 * without any external dependencies.
 */
export function parseImageDimensions(buf: Uint8Array): ImageDimensions | null {
  if (buf.length < 10) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR width/height at bytes 16..23
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    if (width > 0 && height > 0) return { width, height, format: 'png' };
    return null;
  }

  // GIF: "GIF87a" or "GIF89a", little-endian uint16 width/height at bytes 6..9
  if (
    buf.length >= 10 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const width = view.getUint16(6, true);
    const height = view.getUint16(8, true);
    if (width > 0 && height > 0) return { width, height, format: 'gif' };
    return null;
  }

  // WebP: "RIFF" <len> "WEBP"
  if (
    buf.length >= 30 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    const chunk = String.fromCharCode(buf[12], buf[13], buf[14], buf[15]);
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    if (chunk === 'VP8 ' && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
      const width = view.getUint16(26, true) & 0x3fff;
      const height = view.getUint16(28, true) & 0x3fff;
      if (width > 0 && height > 0) return { width, height, format: 'webp' };
    } else if (chunk === 'VP8L' && buf[20] === 0x2f) {
      const bits = view.getUint32(21, true);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      if (width > 0 && height > 0) return { width, height, format: 'webp' };
    } else if (chunk === 'VP8X') {
      const width = (buf[24] | (buf[25] << 8) | (buf[26] << 16)) + 1;
      const height = (buf[27] | (buf[28] << 8) | (buf[29] << 16)) + 1;
      if (width > 0 && height > 0) return { width, height, format: 'webp' };
    }
    return null;
  }

  // JPEG: FF D8 ... walk markers until Start Of Frame (SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15)
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let offset = 2;
    while (offset + 4 <= buf.length) {
      if (buf[offset] !== 0xff) {
        offset++;
        continue;
      }
      while (offset < buf.length && buf[offset] === 0xff) offset++;
      if (offset >= buf.length) break;
      const marker = buf[offset++];

      // Standalone markers without length
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue;
      }
      if (marker === 0xda) break; // SOS - compressed scan data begins
      if (offset + 2 > buf.length) break;

      const segmentLen = view.getUint16(offset, false);
      if (segmentLen < 2) break;

      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && offset + 7 <= buf.length) {
        const height = view.getUint16(offset + 3, false);
        const width = view.getUint16(offset + 5, false);
        if (width > 0 && height > 0) return { width, height, format: 'jpeg' };
        return null;
      }
      offset += segmentLen;
    }
  }

  return null;
}

const MAX_PROBE_BYTES = 65536;
const MAX_OG_IMAGE_BYTES = 5 * 1024 * 1024;
const MIN_OG_WIDTH = 1200;
const MIN_OG_HEIGHT = 630;
const MIN_OG_ASPECT = 1.5;
const MAX_OG_ASPECT = 2.2;

async function readUpTo(res: Response, maxBytes: number): Promise<Uint8Array> {
  if (!res.body) {
    const ab = await res.arrayBuffer();
    return new Uint8Array(ab.slice(0, maxBytes));
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const needed = maxBytes - total;
      const slice = value.byteLength > needed ? value.subarray(0, needed) : value;
      chunks.push(slice);
      total += slice.byteLength;
      if (total >= maxBytes) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    merged.set(c, pos);
    pos += c.byteLength;
  }
  return merged;
}

function parseTotalByteLength(headers: Headers, fallbackLen: number): number | undefined {
  const contentRange = headers.get('content-range');
  if (contentRange) {
    const match = contentRange.match(/\/(\d+)$/);
    if (match) return parseInt(match[1], 10);
  }
  const contentLength = headers.get('content-length');
  if (contentLength) {
    const parsed = parseInt(contentLength, 10);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return fallbackLen > 0 ? fallbackLen : undefined;
}

export interface SocialImageCheckOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Fetch and verify every og:image and twitter:image URL referenced by the page:
 * - HTTP >= 400, network failure, or text/html SPA fallback -> SOCIAL_IMAGE_UNREACHABLE
 * - File size > 5 MB -> OG_IMAGE_TOO_LARGE
 * - Pixel dimensions < 1200x630 -> OG_IMAGE_TOO_SMALL
 * - Aspect ratio outside 1.5..2.2 (recommended 1.91:1) -> OG_IMAGE_WRONG_DIMENSIONS
 */
export async function checkSocialImages(
  html: string,
  pageUrl: string,
  options: SocialImageCheckOptions = {},
): Promise<{ issues: AuditIssue[]; data: SocialImageCheckData }> {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 8000;
  const $ = cheerio.load(html);
  const values = collectMetaTagValues($);

  const candidates: Array<{ tag: 'og:image' | 'twitter:image'; rawUrl: string; resolvedUrl: string }> = [];
  const seen = new Set<string>();

  for (const tag of ['og:image', 'twitter:image'] as const) {
    for (const raw of values[tag] || []) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      let resolved: URL;
      try {
        resolved = new URL(trimmed, pageUrl);
      } catch {
        continue;
      }
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue;
      const href = resolved.href;
      if (seen.has(href)) continue;
      seen.add(href);
      candidates.push({ tag, rawUrl: trimmed, resolvedUrl: href });
      if (candidates.length >= 6) break;
    }
    if (candidates.length >= 6) break;
  }

  if (candidates.length === 0) {
    return { issues: [], data: { images: [] } };
  }

  const results = await Promise.all(
    candidates.map(async (cand): Promise<SocialImageProbeResult> => {
      try {
        let res = await fetchFn(cand.resolvedUrl, {
          method: 'GET',
          headers: {
            Range: `bytes=0-${MAX_PROBE_BYTES - 1}`,
            Accept: 'image/*,*/*;q=0.8',
            'User-Agent': 'RankCLI-Bot/1.0 (+https://rankcli.dev)',
          },
          redirect: 'follow',
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (res.status === 416 || res.status === 405) {
          res = await fetchFn(cand.resolvedUrl, {
            method: 'GET',
            headers: {
              Accept: 'image/*,*/*;q=0.8',
              'User-Agent': 'RankCLI-Bot/1.0 (+https://rankcli.dev)',
            },
            redirect: 'follow',
            signal: AbortSignal.timeout(timeoutMs),
          });
        }

        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        if (res.status >= 400) {
          return {
            ...cand,
            ok: false,
            status: res.status,
            contentType: contentType || undefined,
            reason: `HTTP ${res.status}`,
          };
        }

        if (contentType.includes('text/html') || contentType.includes('application/xhtml+xml')) {
          return {
            ...cand,
            ok: false,
            status: res.status,
            contentType,
            reason: `Returned ${contentType.split(';')[0]} instead of an image (likely SPA catch-all fallback)`,
          };
        }

        const bytes = await readUpTo(res, MAX_PROBE_BYTES);
        const byteLength = parseTotalByteLength(res.headers, bytes.byteLength);
        const dimensions = contentType.includes('image/svg') ? undefined : (parseImageDimensions(bytes) ?? undefined);

        return {
          ...cand,
          ok: true,
          status: res.status,
          contentType: contentType || undefined,
          byteLength,
          dimensions,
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

  const issues: AuditIssue[] = [];

  const unreachable = results.filter(r => !r.ok);
  if (unreachable.length > 0) {
    const summary = unreachable.map(r => `${r.tag} (${r.resolvedUrl}: ${r.reason})`).join('; ');
    issues.push({
      ...ISSUE_DEFINITIONS.SOCIAL_IMAGE_UNREACHABLE,
      description: `Social preview image failed to load: ${summary}.`,
      affectedUrls: [pageUrl],
      details: {
        unreachable: unreachable.map(r => ({
          tag: r.tag,
          url: r.resolvedUrl,
          status: r.status,
          contentType: r.contentType,
          reason: r.reason,
        })),
      },
    });
  }

  const tooLarge = results.filter(r => r.ok && r.byteLength !== undefined && r.byteLength > MAX_OG_IMAGE_BYTES);
  if (tooLarge.length > 0) {
    issues.push({
      ...ISSUE_DEFINITIONS.OG_IMAGE_TOO_LARGE,
      description: `Social image exceeds 5MB limit: ${tooLarge.map(r => `${r.resolvedUrl} (${(r.byteLength! / (1024 * 1024)).toFixed(1)}MB)`).join(', ')}.`,
      affectedUrls: [pageUrl],
      details: {
        images: tooLarge.map(r => ({ tag: r.tag, url: r.resolvedUrl, byteLength: r.byteLength })),
      },
    });
  }

  const tooSmall = results.filter(
    r => r.ok && r.dimensions && (r.dimensions.width < MIN_OG_WIDTH || r.dimensions.height < MIN_OG_HEIGHT),
  );
  if (tooSmall.length > 0) {
    issues.push({
      ...ISSUE_DEFINITIONS.OG_IMAGE_TOO_SMALL,
      description: `Social image is smaller than the recommended 1200x630px: ${tooSmall.map(r => `${r.resolvedUrl} (${r.dimensions!.width}x${r.dimensions!.height})`).join(', ')}.`,
      affectedUrls: [pageUrl],
      details: {
        images: tooSmall.map(r => ({
          tag: r.tag,
          url: r.resolvedUrl,
          width: r.dimensions!.width,
          height: r.dimensions!.height,
        })),
      },
    });
  }

  const wrongAspect = results.filter(r => {
    if (!r.ok || !r.dimensions) return false;
    const ratio = r.dimensions.width / r.dimensions.height;
    return ratio < MIN_OG_ASPECT || ratio > MAX_OG_ASPECT;
  });
  if (wrongAspect.length > 0) {
    issues.push({
      ...ISSUE_DEFINITIONS.OG_IMAGE_WRONG_DIMENSIONS,
      description: `Social image aspect ratio is outside the recommended 1.91:1 range (1.5–2.2): ${wrongAspect.map(r => `${r.resolvedUrl} (${r.dimensions!.width}x${r.dimensions!.height}, ${(r.dimensions!.width / r.dimensions!.height).toFixed(2)}:1)`).join(', ')}.`,
      affectedUrls: [pageUrl],
      details: {
        images: wrongAspect.map(r => ({
          tag: r.tag,
          url: r.resolvedUrl,
          width: r.dimensions!.width,
          height: r.dimensions!.height,
          aspectRatio: Number((r.dimensions!.width / r.dimensions!.height).toFixed(2)),
        })),
      },
    });
  }

  return { issues, data: { images: results } };
}
