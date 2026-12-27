/**
 * URL Safety Check (local known-malware list)
 *
 * Google Safe Browsing-style, fully offline:
 * 1. The engine ships a table of 64-bit hashes of known malware URLs and malware hosts,
 *    generated from URLhaus (abuse.ch, CC0) by scripts/generate-threat-data.ts and refreshed
 *    weekly (threat-data.generated.ts).
 * 2. The audited URL and the page's outbound links are hashed and looked up locally.
 *    No network calls during an audit.
 * 3. Callers can add more entries at run time through urlSafetyDatabase.
 *
 * Precision comes first: a false "malware" finding on a customer's report is worse than a
 * miss. Exact URLs are matched everywhere; a whole host is matched only when the generator
 * listed it (several distinct malware URLs, online, not an IP, not a shared or popular
 * platform), and shared or popular hosts are never matched at host level at run time either.
 * Hashes are 64-bit, so collisions across ~35k entries and hundreds of links per audit are
 * not a practical concern (the old 32-bit table would have produced them).
 */

import * as cheerio from 'cheerio';
import type { AuditIssue } from '../types.js';
import {
  canonicalizeThreatUrl,
  decodeHashTable,
  fnv1a32Hex,
  fnv1a64,
  fnv1a64Hex,
  hashTableHas,
  hostAndParents,
  isSharedOrPopularHost,
  parseUrlhausCsv,
  selectThreatEntries,
  threatHostOf,
} from './threat-hash.js';
import {
  THREAT_DATA_EXPORT_UPDATED,
  THREAT_DATA_GENERATED,
  THREAT_HOST_HASHES,
  THREAT_URL_HASHES,
} from './threat-data.generated.js';

// ============================================================================
// TYPES
// ============================================================================

export interface UrlSafetyData {
  checkedUrls: number;
  matchedUrls: UrlMatch[];
  databaseInfo: {
    prefixCount: number;
    lastUpdated?: string;
    sources: string[];
  };
  patternMatches: PatternMatch[];
}

interface UrlMatch {
  url: string;
  hashPrefix: string;
  matchType: 'exact' | 'domain' | 'pattern';
  threatType?: string;
}

interface PatternMatch {
  url: string;
  reasons: string[];
  riskLevel: 'low' | 'medium' | 'high';
}

export interface UrlSafetyOptions {
  /**
   * Also run the heuristic pattern checks (typosquat, suspicious TLD, shortener, IP host...)
   * on the external links, not only on the audited URL. Off by default: those heuristics
   * are too noisy for third-party links (a link to x.com reads as a typosquat of "aws").
   */
  checkExternalPatterns?: boolean;
}

// ============================================================================
// HASH DATABASE
// ============================================================================

const HEX64 = /^[0-9a-f]{16}$/;
const HEX32 = /^[0-9a-f]{8}$/;

function splitHex64(hex: string): [number, number] {
  return [parseInt(hex.slice(0, 8), 16) >>> 0, parseInt(hex.slice(8), 16) >>> 0];
}

/** The pre-0.0.57 canonical form (scheme kept), used only for legacy 32-bit prefixes. */
function legacyCanonicalUrl(urlString: string): string | null {
  try {
    const url = new URL(urlString);
    let canonical = url.protocol + '//' + url.hostname.toLowerCase();
    if (url.port && !((url.protocol === 'http:' && url.port === '80') ||
                      (url.protocol === 'https:' && url.port === '443'))) {
      canonical += ':' + url.port;
    }
    canonical += url.pathname === '/' ? '/' : url.pathname.replace(/\/+/g, '/');
    if (url.search) canonical += url.search;
    return canonical;
  } catch {
    return null;
  }
}

class ThreatDatabase {
  /** Bundled tables, decoded on first use. */
  private bundledUrls: Uint32Array | null = null;
  private bundledHosts: Uint32Array | null = null;
  private bundledEnabled = true;
  /** Entries added at run time: 16-hex-character FNV-1a 64. */
  private extraUrls = new Set<string>();
  private extraHosts = new Set<string>();
  /** Legacy 8-hex-character FNV-1a 32 entries (loadHashPrefixes from old data). */
  private legacyUrls = new Set<string>();
  private legacyHosts = new Set<string>();
  private lastUpdated: string = THREAT_DATA_GENERATED;
  private sources: string[] = [`urlhaus (bundled, export of ${THREAT_DATA_EXPORT_UPDATED} UTC)`];

  private tables(): { urls: Uint32Array; hosts: Uint32Array } {
    if (!this.bundledEnabled) return { urls: new Uint32Array(0), hosts: new Uint32Array(0) };
    if (!this.bundledUrls) this.bundledUrls = decodeHashTable(THREAT_URL_HASHES);
    if (!this.bundledHosts) this.bundledHosts = decodeHashTable(THREAT_HOST_HASHES);
    return { urls: this.bundledUrls, hosts: this.bundledHosts };
  }

  /**
   * Check a URL: exact URL first, then its host and parent domains (never for shared or
   * popular hosts, whatever the data says).
   */
  checkUrl(urlString: string): { matched: boolean; prefix?: string; matchType?: 'exact' | 'domain' } {
    const canonical = canonicalizeThreatUrl(urlString);
    const host = threatHostOf(urlString);
    if (!canonical || !host) return { matched: false };
    const { urls, hosts } = this.tables();

    const [hi, lo] = fnv1a64(canonical);
    const hex = fnv1a64Hex(canonical);
    if (hashTableHas(urls, hi, lo) || this.extraUrls.has(hex)) {
      return { matched: true, prefix: hex, matchType: 'exact' };
    }
    if (this.legacyUrls.size > 0) {
      const legacy = legacyCanonicalUrl(urlString);
      const legacyHex = legacy ? fnv1a32Hex(legacy) : null;
      if (legacyHex && this.legacyUrls.has(legacyHex)) {
        return { matched: true, prefix: legacyHex, matchType: 'exact' };
      }
    }

    if (isSharedOrPopularHost(host)) return { matched: false };
    for (const candidate of hostAndParents(host)) {
      const [dhi, dlo] = fnv1a64(candidate);
      const dhex = fnv1a64Hex(candidate);
      if (hashTableHas(hosts, dhi, dlo) || this.extraHosts.has(dhex)) {
        return { matched: true, prefix: dhex, matchType: 'domain' };
      }
      if (this.legacyHosts.size > 0 && this.legacyHosts.has(fnv1a32Hex(candidate))) {
        return { matched: true, prefix: fnv1a32Hex(candidate), matchType: 'domain' };
      }
    }
    return { matched: false };
  }

  private markLoaded(source: string): void {
    this.lastUpdated = new Date().toISOString();
    if (!this.sources.includes(source)) this.sources.push(source);
  }

  /**
   * Add entries from a URLhaus CSV export, with the same rules as the bundled table
   * (exact URLs, plus whole hosts only when they qualify). Returns the URL count added.
   */
  loadFromUrlhausCsv(csvData: string): number {
    const selection = selectThreatEntries(parseUrlhausCsv(csvData));
    let added = 0;
    for (const [hi, lo] of selection.urlPairs) {
      const hex = hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0');
      if (!this.extraUrls.has(hex)) { this.extraUrls.add(hex); added++; }
    }
    for (const domain of selection.domains) this.extraHosts.add(fnv1a64Hex(domain));
    this.markLoaded('urlhaus');
    return added;
  }

  addUrls(urls: string[]): number {
    let added = 0;
    for (const url of urls) {
      const canonical = canonicalizeThreatUrl(url);
      if (!canonical) continue;
      const hex = fnv1a64Hex(canonical);
      if (!this.extraUrls.has(hex)) { this.extraUrls.add(hex); added++; }
    }
    return added;
  }

  /** Hosts added here are still never matched when they are shared or popular platforms. */
  addDomains(domains: string[]): number {
    let added = 0;
    for (const domain of domains) {
      const hex = fnv1a64Hex(domain.toLowerCase().replace(/\.$/, ''));
      if (!this.extraHosts.has(hex)) { this.extraHosts.add(hex); added++; }
    }
    return added;
  }

  /**
   * Bulk load precomputed hashes. hash_prefix is either 16 hex characters (FNV-1a 64 of
   * canonicalizeThreatUrl(url) or of the lowercase host; the current format) or 8 hex
   * characters (legacy FNV-1a 32 of the scheme-included canonical URL or host; still
   * accepted, but 32 bits collide across large tables, so prefer the 64-bit form).
   */
  loadHashPrefixes(hashes: Array<{ hash_prefix: string; hash_type: 'url' | 'domain' }>): number {
    let added = 0;
    for (const { hash_prefix, hash_type } of hashes) {
      const prefix = hash_prefix.toLowerCase();
      const target = HEX64.test(prefix)
        ? (hash_type === 'url' ? this.extraUrls : hash_type === 'domain' ? this.extraHosts : null)
        : HEX32.test(prefix)
          ? (hash_type === 'url' ? this.legacyUrls : hash_type === 'domain' ? this.legacyHosts : null)
          : null;
      if (target && !target.has(prefix)) { target.add(prefix); added++; }
    }
    this.markLoaded('hash-prefixes');
    return added;
  }

  /** Clear everything, the bundled table included (useful before loading other data). */
  clear(): void {
    this.bundledEnabled = false;
    this.extraUrls.clear();
    this.extraHosts.clear();
    this.legacyUrls.clear();
    this.legacyHosts.clear();
    this.sources = [];
  }

  /** Bring the bundled table back after clear(). */
  restoreBundled(): void {
    this.bundledEnabled = true;
    const bundled = `urlhaus (bundled, export of ${THREAT_DATA_EXPORT_UPDATED} UTC)`;
    if (!this.sources.includes(bundled)) this.sources.unshift(bundled);
  }

  isPopulated(): boolean {
    return this.getStats().prefixCount > 0;
  }

  getStats(): { prefixCount: number; lastUpdated: string; sources: string[] } {
    const { urls, hosts } = this.tables();
    return {
      prefixCount: urls.length / 2 + hosts.length / 2 + this.extraUrls.size + this.extraHosts.size +
        this.legacyUrls.size + this.legacyHosts.size,
      lastUpdated: this.lastUpdated,
      sources: this.sources,
    };
  }
}

// Global database instance
const threatDb = new ThreatDatabase();

/** Most links checked per page; the rest are ignored. */
export const MAX_LINKS_CHECKED = 500;

/**
 * Absolute http(s) URLs the page points at on other hosts: a[href], area[href],
 * iframe[src], script[src]. Relative URLs are resolved against the page URL. Deduped and
 * capped at MAX_LINKS_CHECKED.
 */
export function collectOutboundLinks(html: string, pageUrl: string, max = MAX_LINKS_CHECKED): string[] {
  let pageHost: string;
  try {
    pageHost = new URL(pageUrl).hostname.toLowerCase();
  } catch {
    return [];
  }
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (value: string | undefined) => {
    if (!value || out.length >= max) return;
    let resolved: URL;
    try {
      resolved = new URL(value.trim(), pageUrl);
    } catch {
      return;
    }
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return;
    if (resolved.hostname.toLowerCase() === pageHost) return;
    resolved.hash = '';
    const href = resolved.href;
    if (!seen.has(href)) { seen.add(href); out.push(href); }
  };
  $('a[href], area[href]').each((_, el) => add($(el).attr('href')));
  $('iframe[src], script[src]').each((_, el) => add($(el).attr('src')));
  return out;
}


// ============================================================================
// PATTERN-BASED DETECTION (Local, no external calls)
// ============================================================================

// Popular domains that are commonly typosquatted
const POPULAR_DOMAINS = [
  'google', 'facebook', 'amazon', 'apple', 'microsoft', 'paypal',
  'netflix', 'instagram', 'twitter', 'linkedin', 'youtube', 'github',
  'dropbox', 'adobe', 'salesforce', 'stripe', 'shopify', 'wordpress',
  'cloudflare', 'aws', 'azure', 'slack', 'zoom', 'docusign',
];

// Suspicious TLDs often used in phishing/malware
const SUSPICIOUS_TLDS = [
  '.tk', '.ml', '.ga', '.cf', '.gq', // Free TLDs abused for phishing
  '.xyz', '.top', '.work', '.click', '.link', '.download',
  '.zip', '.mov', // New TLDs that can be confusing
];

// File extensions that are suspicious in URLs
const SUSPICIOUS_EXTENSIONS = [
  '.exe', '.msi', '.bat', '.cmd', '.ps1', '.vbs',
  '.jar', '.scr', '.pif', '.application',
  '.hta', '.cpl', '.msc', '.wsf',
];

// Homograph characters (look-alike Unicode)
const HOMOGRAPH_CHARS: Record<string, string[]> = {
  'a': ['а', 'ɑ', 'α'], // Cyrillic а, Latin alpha
  'c': ['с', 'ϲ'],      // Cyrillic с
  'e': ['е', 'ё'],      // Cyrillic е
  'o': ['о', 'ο'],      // Cyrillic о, Greek omicron
  'p': ['р'],           // Cyrillic р
  'x': ['х'],           // Cyrillic х
  'y': ['у'],           // Cyrillic у
};

/**
 * Check if a string contains homograph characters
 */
function containsHomographs(str: string): boolean {
  for (const [_, lookalikes] of Object.entries(HOMOGRAPH_CHARS)) {
    for (const char of lookalikes) {
      if (str.includes(char)) return true;
    }
  }
  return false;
}

/**
 * Calculate Levenshtein distance
 */
function levenshteinDistance(a: string, b: string): number {
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  const matrix: number[][] = [];
  for (let i = 0; i <= b.length; i++) matrix[i] = [i];
  for (let j = 0; j <= a.length; j++) matrix[0][j] = j;

  for (let i = 1; i <= b.length; i++) {
    for (let j = 1; j <= a.length; j++) {
      if (b.charAt(i - 1) === a.charAt(j - 1)) {
        matrix[i][j] = matrix[i - 1][j - 1];
      } else {
        matrix[i][j] = Math.min(
          matrix[i - 1][j - 1] + 1,
          matrix[i][j - 1] + 1,
          matrix[i - 1][j] + 1
        );
      }
    }
  }
  return matrix[b.length][a.length];
}

/**
 * Check for typosquatting of popular domains
 */
function checkTyposquatting(hostname: string): string | null {
  const parts = hostname.toLowerCase().split('.');
  const mainDomain = parts.length >= 2 ? parts[parts.length - 2] : parts[0];

  for (const popular of POPULAR_DOMAINS) {
    if (mainDomain === popular) continue;

    // Levenshtein distance check
    const distance = levenshteinDistance(mainDomain, popular);
    if (distance > 0 && distance <= 2) {
      return `Possible typosquat of "${popular}"`;
    }

    // Suspicious variations
    if (mainDomain.includes(popular) && mainDomain !== popular) {
      if (mainDomain.includes('-') || mainDomain.includes('secure') ||
          mainDomain.includes('login') || mainDomain.includes('account')) {
        return `Suspicious variation of "${popular}"`;
      }
    }
  }
  return null;
}

/**
 * Analyze URL for suspicious patterns (local analysis only)
 */
function analyzeUrlPatterns(urlString: string): PatternMatch | null {
  const reasons: string[] = [];

  try {
    const url = new URL(urlString);
    const hostname = url.hostname.toLowerCase();
    const pathname = url.pathname.toLowerCase();

    // IP address instead of domain
    if (/^(\d{1,3}\.){3}\d{1,3}$/.test(hostname)) {
      reasons.push('Uses IP address instead of domain');
    }

    // Suspicious TLDs
    for (const tld of SUSPICIOUS_TLDS) {
      if (hostname.endsWith(tld)) {
        reasons.push(`Suspicious TLD: ${tld}`);
        break;
      }
    }

    // Excessive subdomains
    if (hostname.split('.').length > 4) {
      reasons.push('Excessive subdomains');
    }

    // Typosquatting
    const typosquat = checkTyposquatting(hostname);
    if (typosquat) reasons.push(typosquat);

    // Homograph attack
    if (containsHomographs(hostname)) {
      reasons.push('Contains look-alike Unicode characters');
    }

    // Suspicious file extensions
    for (const ext of SUSPICIOUS_EXTENSIONS) {
      if (pathname.endsWith(ext)) {
        reasons.push(`Dangerous file type: ${ext}`);
        break;
      }
    }

    // @ symbol in URL
    if (urlString.includes('@')) {
      reasons.push('Contains @ symbol (may obscure destination)');
    }

    // URL shorteners
    const shorteners = ['bit.ly', 'tinyurl.com', 't.co', 'goo.gl', 'ow.ly', 'is.gd'];
    if (shorteners.some(s => hostname === s || hostname.endsWith('.' + s))) {
      reasons.push('URL shortener (destination hidden)');
    }

  } catch {
    reasons.push('Malformed URL');
  }

  if (reasons.length === 0) return null;

  // Determine risk level
  let riskLevel: 'low' | 'medium' | 'high' = 'medium';
  const highRisk = ['homograph', 'IP address', 'typosquat', 'Dangerous file'];
  if (reasons.some(r => highRisk.some(h => r.toLowerCase().includes(h.toLowerCase())))) {
    riskLevel = 'high';
  }
  if (reasons.length >= 3) riskLevel = 'high';

  return { url: urlString, reasons, riskLevel };
}

// ============================================================================
// MAIN EXPORT
// ============================================================================

/**
 * Analyze URL safety using the local known-malware table and pattern matching.
 *
 * 1. Hash lookup of the audited URL and every external link against the table.
 * 2. Pattern heuristics on the audited URL (and on external links only with
 *    options.checkExternalPatterns).
 *
 * No external API calls are made - all checks are local.
 */
export function analyzeUrlSafety(
  url: string,
  externalLinks: string[] = [],
  options: UrlSafetyOptions = {}
): { issues: AuditIssue[]; data: UrlSafetyData } {
  const issues: AuditIssue[] = [];
  const matchedUrls: UrlMatch[] = [];
  const patternMatches: PatternMatch[] = [];
  const allUrls = [url, ...externalLinks.filter(l => l !== url).slice(0, MAX_LINKS_CHECKED)];

  // Check each URL against the hash database
  for (const checkUrl of allUrls) {
    // Hash-based check
    const hashResult = threatDb.checkUrl(checkUrl);
    if (hashResult.matched) {
      matchedUrls.push({
        url: checkUrl,
        hashPrefix: hashResult.prefix!,
        matchType: hashResult.matchType!,
      });
    }

    // Pattern-based check
    if (checkUrl !== url && !options.checkExternalPatterns) continue;
    const patternResult = analyzeUrlPatterns(checkUrl);
    if (patternResult) {
      patternMatches.push(patternResult);
    }
  }

  // Generate issues for hash matches (known threats)
  if (matchedUrls.length > 0) {
    const mainSiteMatched = matchedUrls.some(m => m.url === url);

    if (mainSiteMatched) {
      issues.push({
        code: 'URL_SAFETY_KNOWN_THREAT',
        severity: 'error',
        category: 'security',
        title: 'Website URL is on a known-malware list',
        description: matchedUrls.find(m => m.url === url)?.matchType === 'domain'
          ? 'Your site\'s host is listed in URLhaus (abuse.ch) for serving malware. This usually means the site was compromised.'
          : 'This URL is listed in URLhaus (abuse.ch) as serving malware. This usually means the site was compromised.',
        impact: 'Browsers and security tools will block access to your site. Search engines will remove you from results.',
        howToFix: 'Scan your site for malware, remove any malicious content, and request removal from threat databases.',
        affectedUrls: [url],
        details: {
          matchedHash: matchedUrls.find(m => m.url === url)?.hashPrefix,
          matchType: matchedUrls.find(m => m.url === url)?.matchType,
          source: 'URLhaus (abuse.ch)',
          lookup: `https://urlhaus.abuse.ch/browse.php?search=${encodeURIComponent(url)}`,
        },
      });
    }

    const externalMatches = matchedUrls.filter(m => m.url !== url);
    if (externalMatches.length > 0) {
      issues.push({
        code: 'URL_SAFETY_EXTERNAL_THREAT',
        severity: 'error',
        category: 'security',
        title: 'Links to known malware',
        description: `${externalMatches.length} link(s) on this page point to URLs or hosts listed in URLhaus (abuse.ch) for serving malware.`,
        impact: 'Linking to malicious sites harms visitors and damages your reputation and rankings.',
        howToFix: 'Remove these links. If one is yours, check it at urlhaus.abuse.ch and request removal once it is clean.',
        affectedUrls: externalMatches.map(m => m.url),
        details: {
          source: 'URLhaus (abuse.ch)',
          matches: externalMatches.map(m => ({ url: m.url, matchType: m.matchType })),
        },
      });
    }
  }

  // Generate issues for pattern matches (suspicious characteristics)
  const highRiskPatterns = patternMatches.filter(p => p.riskLevel === 'high');

  if (highRiskPatterns.some(p => p.url === url)) {
    const mainPattern = highRiskPatterns.find(p => p.url === url)!;
    issues.push({
      code: 'URL_SAFETY_SUSPICIOUS_DOMAIN',
      severity: 'warning',
      category: 'security',
      title: 'Website URL has suspicious characteristics',
      description: `Your URL shows patterns associated with malicious sites: ${mainPattern.reasons.join('; ')}`,
      impact: 'Users and security tools may distrust your site.',
      howToFix: 'Use a trustworthy domain structure. Avoid patterns that mimic other brands.',
      affectedUrls: [url],
      details: { reasons: mainPattern.reasons },
    });
  }

  const suspiciousExternal = highRiskPatterns.filter(p => p.url !== url);
  if (suspiciousExternal.length > 0) {
    issues.push({
      code: 'URL_SAFETY_SUSPICIOUS_EXTERNAL',
      severity: 'warning',
      category: 'security',
      title: 'External links with suspicious characteristics',
      description: `${suspiciousExternal.length} external link(s) show suspicious patterns.`,
      impact: 'Linking to suspicious sites can harm visitors and rankings.',
      howToFix: 'Review and remove or replace suspicious external links.',
      affectedUrls: suspiciousExternal.map(p => p.url),
      details: {
        suspiciousLinks: suspiciousExternal.map(p => ({
          url: p.url,
          reasons: p.reasons,
        })),
      },
    });
  }

  // URL shortener notice
  const shortenerMatches = patternMatches.filter(p =>
    p.reasons.some(r => r.includes('shortener'))
  );
  if (shortenerMatches.length > 0) {
    issues.push({
      code: 'URL_SAFETY_SHORTENERS',
      severity: 'notice',
      category: 'security',
      title: 'External links use URL shorteners',
      description: `${shortenerMatches.length} link(s) use URL shorteners, hiding destinations.`,
      impact: 'URL shorteners reduce trust and SEO link value.',
      howToFix: 'Replace shortened URLs with direct links.',
      affectedUrls: shortenerMatches.map(p => p.url),
    });
  }

  return {
    issues,
    data: {
      checkedUrls: allUrls.length,
      matchedUrls,
      databaseInfo: threatDb.getStats(),
      patternMatches,
    },
  };
}

/**
 * Export the threat database for external updates
 */
export const urlSafetyDatabase = {
  /**
   * Load URLs from URLhaus CSV format
   */
  loadFromUrlhausCsv: (csv: string) => threatDb.loadFromUrlhausCsv(csv),

  /**
   * Add URLs to the blocklist
   */
  addUrls: (urls: string[]) => threatDb.addUrls(urls),

  /**
   * Add domains to the blocklist
   */
  addDomains: (domains: string[]) => threatDb.addDomains(domains),

  /**
   * Bulk load precomputed hashes: 16 hex characters (FNV-1a 64, current) or 8 (legacy
   * FNV-1a 32, collision-prone on large tables). See ThreatDatabase.loadHashPrefixes.
   */
  loadHashPrefixes: (hashes: Array<{ hash_prefix: string; hash_type: 'url' | 'domain' }>) =>
    threatDb.loadHashPrefixes(hashes),

  /**
   * Clear all hashes, the bundled table included (useful before loading other data)
   */
  clear: () => threatDb.clear(),

  /**
   * Bring the bundled URLhaus table back after clear()
   */
  restoreBundled: () => threatDb.restoreBundled(),

  /**
   * Check if database has been populated with threat data
   */
  isPopulated: () => threatDb.isPopulated(),

  /**
   * Get database statistics
   */
  getStats: () => threatDb.getStats(),
};
