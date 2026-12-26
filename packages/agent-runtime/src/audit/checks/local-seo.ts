// Local SEO Checks
// Checks for LocalBusiness schema, NAP consistency, address/phone detection

import * as cheerio from 'cheerio';
import { isLocalBusinessType, schemaTypes } from './schema-types.js';
import type { AuditIssue } from '../types.js';
import { ISSUE_DEFINITIONS } from '../types.js';

// Phone number patterns
const PHONE_PATTERNS = [
  /\+?1?[-.\s]?\(?[0-9]{3}\)?[-.\s]?[0-9]{3}[-.\s]?[0-9]{4}/g, // US/Canada
  /\+?[0-9]{1,3}[-.\s]?[0-9]{2,4}[-.\s]?[0-9]{3,4}[-.\s]?[0-9]{3,4}/g, // International
  /\b[0-9]{3}[-.\s][0-9]{3}[-.\s][0-9]{4}\b/g, // Simple US format
];

// Address patterns (simplified)
const ADDRESS_PATTERNS = [
  /\d+\s+[\w\s]+(?:street|st|avenue|ave|road|rd|boulevard|blvd|drive|dr|lane|ln|way|court|ct|circle|cir|place|pl)[\s,]+[\w\s]+,?\s*(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)\s*\d{5}/gi,
  /\d+\s+[\w\s]+,\s*[\w\s]+,\s*[A-Z]{2}\s*\d{5}/gi, // Generic US address
];

export interface LocalSEOData {
  hasLocalBusinessSchema: boolean;
  hasOrganizationSchema: boolean;
  detectedPhones: string[];
  detectedAddresses: string[];
  schemaData: {
    name?: string;
    address?: string;
    phone?: string;
    hours?: string[];
    geo?: { lat: number; lng: number };
  } | null;
  socialProfiles: string[];
}

/**
 * Extract and validate LocalBusiness/Organization schema
 */
function extractSchema(html: string): {
  hasLocalBusiness: boolean;
  hasOrganization: boolean;
  schemaData: LocalSEOData['schemaData'];
} {
  const $ = cheerio.load(html);
  let hasLocalBusiness = false;
  let hasOrganization = false;
  let schemaData: LocalSEOData['schemaData'] = null;

  // Find JSON-LD scripts
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const content = $(el).html();
      if (!content) return;

      const jsonData = JSON.parse(content);
      const schemas = Array.isArray(jsonData) ? jsonData : [jsonData];

      for (const schema of schemas) {
        // Handle @graph structure
        const items = schema['@graph'] || [schema];

        for (const item of items) {
          const type = item['@type'];

          // LocalBusiness and every subtype (Plumber, Dentist, HVACBusiness...), as a single type,
          // a @type array or a schema.org URL (rankcli #34, item 5).
          if (schemaTypes(item).some(isLocalBusinessType)) {
            hasLocalBusiness = true;
            schemaData = {
              name: item.name,
              address: formatAddress(item.address),
              phone: item.telephone,
              hours: item.openingHours,
              geo: item.geo ? { lat: item.geo.latitude, lng: item.geo.longitude } : undefined,
            };
          }

          if (type === 'Organization' || type === 'Corporation' || type === 'Person') {
            hasOrganization = true;
            if (!schemaData) {
              schemaData = {
                name: item.name,
                address: formatAddress(item.address),
                phone: item.telephone,
              };
            }
          }
        }
      }
    } catch {
      // Invalid JSON-LD, skip
    }
  });

  return { hasLocalBusiness, hasOrganization, schemaData };
}

/**
 * Format address from schema
 */
function formatAddress(address: unknown): string | undefined {
  if (!address) return undefined;
  if (typeof address === 'string') return address;
  if (typeof address === 'object' && address !== null) {
    const a = address as Record<string, string>;
    return [a.streetAddress, a.addressLocality, a.addressRegion, a.postalCode, a.addressCountry].filter(Boolean).join(', ');
  }
  return undefined;
}

/**
 * Detect phone numbers in page content
 */
export function detectPhones(html: string): string[] {
  const $ = cheerio.load(html);
  const text = $('body').text();
  const phones = new Set<string>();

  // Find tel: links
  $('a[href^="tel:"]').each((_, el) => {
    const href = $(el).attr('href');
    if (href) {
      phones.add(href.replace('tel:', '').trim());
    }
  });

  // Find phone patterns in text
  for (const pattern of PHONE_PATTERNS) {
    const matches = text.match(pattern);
    if (matches) {
      matches.forEach((m) => phones.add(m.trim()));
    }
  }

  // Filter out obviously invalid numbers
  return Array.from(phones).filter((phone) => {
    const digits = phone.replace(/\D/g, '');
    return digits.length >= 10 && digits.length <= 15;
  });
}

/**
 * Detect addresses in page content
 */
export function detectAddresses(html: string): string[] {
  const $ = cheerio.load(html);
  const text = $('body').text();
  const addresses = new Set<string>();

  // Find address patterns
  for (const pattern of ADDRESS_PATTERNS) {
    const matches = text.match(pattern);
    if (matches) {
      matches.forEach((m) => addresses.add(m.trim()));
    }
  }

  // Check for schema addresses
  $('[itemprop="address"]').each((_, el) => {
    const addr = $(el).text().trim();
    if (addr) addresses.add(addr);
  });

  return Array.from(addresses);
}

// NANP toll-free prefixes: a sales line, not a place.
const TOLL_FREE = /^(800|833|844|855|866|877|888)$/;
// A North American number written the way people write one: (415) 555-1234, 415-555-1234,
// +1 415 555 1234. Separators required, so IDs, prices and card numbers do not match.
const NANP_PHONE = /(?:\+?1[\s.-]?)?(?<!\d)\(?([2-9]\d{2})\)?[\s.-]\d{3}[\s.-]\d{4}(?!\d)/g;
// An international number written with its country code and separators: +44 20 7946 0958.
const INTL_PHONE = /\+(?!1[\s.-])\d{1,3}[\s.-]\(?\d{1,4}\)?[\s.-]\d{2,4}[\s.-]\d{2,4}(?:[\s.-]\d{2,4})?(?!\d)/;
const OPENING_HOURS = [
  /\b(?:opening hours|business hours|hours of operation|store hours|office hours|open (?:daily|today|now|7 days))\b/i,
  /\b(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?\s*(?:-|–|to|through)\s*(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s*:?\s*\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?\s*(?:-|–|to)\s*\d{1,2}/i,
];
const MAPS = /(?:google\.[a-z.]+\/maps|maps\.google\.|goo\.gl\/maps|maps\.app\.goo\.gl|openstreetmap\.org|maps\.apple\.com|bing\.com\/maps)/i;

/**
 * Does the page show a business with a place? A street address in the text, opening hours,
 * a map, or a local phone number (a tel: link or a formatted number that is not toll-free).
 * Only visible text counts: digit runs in inline scripts, SVG coordinates and test card
 * numbers made the old phone patterns match on github.com, stripe.com, shopify.com and cnn.com,
 * and a head-office address in Organization schema is not a storefront (nextjs.org), so
 * LocalBusiness was suggested to global SaaS and media sites (rankcli #76).
 */
export function hasLocalSignals(html: string): boolean {
  const $ = cheerio.load(html);
  const mapEmbed = $('iframe[src], a[href]').toArray().some((el) => MAPS.test($(el).attr('src') || $(el).attr('href') || ''));
  if (mapEmbed) return true;
  const localTel = $('a[href^="tel:"]').toArray().some((el) => {
    const digits = ($(el).attr('href') || '').replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) return false;
    const nanp = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits.length === 10 ? digits : null;
    return !(nanp && TOLL_FREE.test(nanp.slice(0, 3)));
  });
  if (localTel) return true;
  $('script, style, noscript, template, svg').remove();
  const text = $('body').text().replace(/\s+/g, ' ');
  if (ADDRESS_PATTERNS.some((p) => new RegExp(p.source, p.flags).test(text))) return true;
  if ($('[itemprop="address"]').length > 0) return true;
  if (OPENING_HOURS.some((p) => p.test(text))) return true;
  for (const m of text.matchAll(NANP_PHONE)) if (!TOLL_FREE.test(m[1])) return true;
  return INTL_PHONE.test(text);
}

/**
 * Detect linked social profiles
 */
function detectSocialProfiles(html: string): string[] {
  const $ = cheerio.load(html);
  const profiles: string[] = [];

  const socialDomains = [
    'facebook.com',
    'twitter.com',
    'x.com',
    'linkedin.com',
    'instagram.com',
    'youtube.com',
    'tiktok.com',
    'pinterest.com',
    'github.com',
  ];

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    if (!href) return;

    for (const domain of socialDomains) {
      if (href.includes(domain)) {
        // Normalize the URL
        try {
          const url = new URL(href);
          if (!profiles.includes(url.href)) {
            profiles.push(url.href);
          }
        } catch {
          // Invalid URL, skip
        }
        break;
      }
    }
  });

  return profiles;
}

/**
 * Analyze local SEO elements
 */
export function analyzeLocalSEO(html: string, url: string): { issues: AuditIssue[]; data: LocalSEOData } {
  const issues: AuditIssue[] = [];

  // Extract schema
  const { hasLocalBusiness, hasOrganization, schemaData } = extractSchema(html);

  // Detect phones and addresses
  const detectedPhones = detectPhones(html);
  const detectedAddresses = detectAddresses(html);

  // Detect social profiles
  const socialProfiles = detectSocialProfiles(html);

  // Generate issues. LocalBusiness schema is for a business with a place: only a page that
  // shows one is missing it (it used to fire on every site; rankcli #76).
  if (!hasLocalBusiness && hasLocalSignals(html)) {
    issues.push({
      ...ISSUE_DEFINITIONS.LOCAL_BUSINESS_SCHEMA_MISSING,
      affectedUrls: [url],
    });
  }

  if (!hasOrganization && !hasLocalBusiness) {
    issues.push({
      ...ISSUE_DEFINITIONS.ORGANIZATION_SCHEMA_MISSING,
      affectedUrls: [url],
    });
  }

  // Only flag missing address/phone for pages that appear to be business pages
  const $ = cheerio.load(html);
  const isBusinessPage =
    $('a[href^="tel:"]').length > 0 ||
    $('a[href^="mailto:"]').length > 0 ||
    html.toLowerCase().includes('contact') ||
    html.toLowerCase().includes('about us');

  if (isBusinessPage) {
    if (detectedAddresses.length === 0 && !schemaData?.address) {
      issues.push({
        ...ISSUE_DEFINITIONS.ADDRESS_NOT_DETECTED,
        affectedUrls: [url],
      });
    }

    if (detectedPhones.length === 0 && !schemaData?.phone) {
      issues.push({
        ...ISSUE_DEFINITIONS.PHONE_NOT_DETECTED,
        affectedUrls: [url],
      });
    }
  }

  // Check for social profiles
  if (socialProfiles.length === 0) {
    issues.push({
      ...ISSUE_DEFINITIONS.SOCIAL_PROFILES_NOT_LINKED,
      affectedUrls: [url],
    });
  }

  return {
    issues,
    data: {
      hasLocalBusinessSchema: hasLocalBusiness,
      hasOrganizationSchema: hasOrganization,
      detectedPhones,
      detectedAddresses,
      schemaData,
      socialProfiles,
    },
  };
}
