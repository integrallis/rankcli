#!/usr/bin/env node
// Scores results/fixtures-findings.json against fixtures/planted.json and writes
// results/fixtures-scores.json and results/fixtures-scores.csv.
//
// Three hand-made tables decide everything, and they are the part to review:
//   DETECTS       which of a tool's finding codes report which planted problem category. A code
//                 counts only on a fixture where that category is planted; a vague finding
//                 that would not lead a developer to the problem (e.g. "title too short" for a
//                 framework's placeholder title) does not count.
//   FALSE         findings whose claim is untrue of the fixture, each with the reason.
//   CONSTRUCTION  findings that are true only because the fixtures are served over plain http
//                 on 127.0.0.1 with repeated filler text; left out of every count.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITES } from './fixtures/sites.mjs';
import { TOOL_ORDER } from './tools.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const input = process.argv[2] || join(HERE, 'results', 'fixtures-findings.json');
const outBase = process.argv[3] || join(HERE, 'results', 'fixtures-scores');

export const DETECTS = {
  rankcli: {
    'empty-server-html': ['CLIENT_SIDE_RENDERING', 'EMPTY_BODY_CONTENT', 'NUXT_SPA_MODE', 'SPA_WITHOUT_SSR', 'AI_KEY_CONTENT_NOT_IN_HTML', 'HIGH_JS_RENDERING_RATIO', 'REACT_CSR_DETECTED', 'SVELTEKIT_SSR_DISABLED'],
    'boilerplate-metadata': ['TITLE_DUPLICATE', 'META_DESC_DUPLICATE', 'TITLE_PLACEHOLDER', 'META_DESC_PLACEHOLDER'],
    'soft-404': ['SOFT_404', 'SOFT_404_CATCH_ALL'],
    'sitemap-shell': ['SITEMAP_MISSING', 'SITEMAP_INVALID'],
    'sitemap-missing': ['SITEMAP_MISSING', 'ASTRO_NO_SITEMAP'],
    'llms-shell': ['LLMS_TXT_MISSING', 'LLMS_TXT_SERVES_HTML', 'LLMS_TXT_INVALID'],
    'canonical-staging': ['CANONICAL_CROSS_DOMAIN'],
    'canonical-relative': ['CANONICAL_RELATIVE', 'ASTRO_NO_SITE_CONFIG'],
    'og-image-404': ['SOCIAL_IMAGE_UNREACHABLE'],
    'broken-internal-link': ['BROKEN_INTERNAL_LINK'],
    'robots-blocks-ai-search': ['AI_SEARCH_BOTS_DISALLOWED'],
    'noindex-key-page': ['NOINDEX_TAG'],
    'jsonld-invalid': ['SCHEMA_INVALID', 'SCHEMA_ORG_INVALID'],
    'title-missing': ['TITLE_MISSING'],
  },
  lighthouse: {
    'canonical-relative': ['canonical'],
    'canonical-staging': ['canonical'],
    'noindex-key-page': ['is-crawlable'],
    'title-missing': ['document-title'],
    'llms-shell': ['llms-txt'],
    'robots-blocks-ai-search': ['robots-txt'],
  },
  squirrelscan: {
    'canonical-relative': ['core/canonical'],
    'noindex-key-page': ['core/robots-meta'],
    'robots-blocks-ai-search': ['ax/ai-crawlers'],
    'llms-shell': ['ax/llms-txt'],
    'boilerplate-metadata': ['content/duplicate-title', 'core/title-unique', 'content/duplicate-description'],
    'sitemap-shell': ['crawl/sitemap-exists', 'crawl/sitemap-valid'],
    'sitemap-missing': ['crawl/sitemap-exists'],
    'jsonld-invalid': ['schema/json-ld-valid'],
    'broken-internal-link': ['links/broken-links'],
    'title-missing': ['core/meta-title'],
  },
  seomator: {
    'empty-server-html': ['js-ssr-check'],
    'sitemap-shell': ['technical-sitemap-valid', 'technical-sitemap-exists', 'crawl-sitemap-domain'],
    'sitemap-missing': ['technical-sitemap-exists'],
    'canonical-staging': ['core-canonical-loop', 'crawl-sitemap-non-canonical', 'core-canonical-to-noindex'],
    'canonical-relative': ['core-canonical-valid'],
    'og-image-404': ['social-og-image-reachable'],
    'broken-internal-link': ['links-broken-internal'],
    'robots-blocks-ai-search': ['geo-ai-bot-access'],
    'noindex-key-page': ['core-robots-meta'],
    'jsonld-invalid': ['schema-valid'],
    'title-missing': ['core-title-present'],
  },
  seoskill: {
    'empty-server-html': ['near_empty_content'],
    'boilerplate-metadata': ['title_duplicate', 'meta_description_duplicate'],
    'soft-404': ['soft_404', 'site:soft404'],
    'llms-shell': ['llms_txt_missing'],
    'canonical-staging': ['canonical_mismatch', 'canonicalized_page'],
    'canonical-relative': ['canonical_non_absolute'],
    'broken-internal-link': ['broken_internal_link', 'client_error'],
    'robots-blocks-ai-search': ['ai_search_bot_blocked'],
    'noindex-key-page': ['noindex'],
    'jsonld-invalid': ['jsonld_invalid'],
    'title-missing': ['missing_title'],
  },
};

// [code, fixture or '*', reason, optional RegExp the message must match for the claim to be false]
export const FALSE = {
  rankcli: [
    ['BING_SITEMAP_MISSING', '*', 'The sitemap is there (/sitemap.xml, or /wp-sitemap.xml named in robots.txt); the check drops the port and ignores robots.txt.'],
    ['ADS_TXT_INVALID', '*', 'There is no ads.txt: the SPA fallback answers /ads.txt with the HTML shell, which the check parses as a broken ads.txt.'],
    ['HIGH_ORPHAN_RISK', '*', 'Says the page "may be an orphan"; every page is linked from the navigation of every other page. The check counts links out of the page, not links in.', /orphan/i],
  ],
  lighthouse: [],
  squirrelscan: [],
  seomator: [
    ['geo-llms-txt', 'clean-control', 'Says no llms.txt reference was found; /llms.txt exists and is valid.'],
    ['geo-llms-txt', 'nextjs-app-router', 'Says no llms.txt reference was found; /llms.txt exists and is valid.'],
    ['geo-llms-txt', 'nuxt-spa', 'Says no llms.txt reference was found; /llms.txt exists and is valid.'],
    ['geo-llms-txt', 'astro-no-site', 'Says no llms.txt reference was found; /llms.txt exists and is valid.'],
    ['geo-llms-txt', 'sveltekit-ssr-false', 'Says no llms.txt reference was found; /llms.txt exists and is valid.'],
    ['technical-www-redirect', '*', 'Says www and non-www are both accessible; an IP address has no www host.'],
    ['technical-404-page', '*', 'Says the 404 page is a default server error page and flags it on every page; the fixtures serve a styled 404 page with a title and noindex.'],
    ['schema-website-search', '*', 'Fails the homepage for missing WebSite schema; WebSite/SearchAction is optional and Google retired the sitelinks search box in 2024.'],
  ],
  seoskill: [],
};

export const CONSTRUCTION = {
  rankcli: /^(NOT_HTTPS|URL_SAFETY_SUSPICIOUS_DOMAIN|DMARC_MISSING|SPF_MISSING|JS_NOT_MINIFIED)$/,
  lighthouse: /^(is-on-https|redirects-http)$/,
  squirrelscan: /^(security\/https|security\/hsts)$/,
  seomator: /^(security-https|security-https-redirect|security-hsts|security-ssl-expiry|security-ssl-protocol|links-localhost|perf-http2|content-duplicate-near)$/,
  seoskill: /^(insecure_http)$/,
};

const sevRank = { error: 3, warning: 2, notice: 1 };
const isFalse = (tool, code, fixture, message = '') => (FALSE[tool] || []).find(([c, f, , re]) => c === code && (f === '*' || f === fixture) && (!re || re.test(message)));

export function score(data) {
  const out = { tools: {}, perFixture: {}, planted: [] };
  const planted = SITES.flatMap((s) => s.planted.map((p) => ({ ...p, fixture: s.id, siteFramework: s.framework })));
  for (const tool of TOOL_ORDER) {
    if (!data.tools[tool]) continue;
    const t = { label: data.tools[tool].label, version: data.tools[tool].version, found: 0, total: planted.length, frameworkFound: 0, frameworkTotal: 0, frameworkFixRight: 0, falsePositives: 0, falsePositivesAllSeverities: 0, falseList: [], cleanControlWarnings: 0, cleanControlList: [], findingsWarningPlus: 0 };
    for (const site of SITES) {
      const run = data.runs[`${tool}/${site.id}`];
      if (!run) continue;
      const codes = new Map();
      for (const f of run.findings) {
        const prev = codes.get(f.code);
        if (!prev || sevRank[f.severity] > sevRank[prev.severity]) codes.set(f.code, { ...f, fixes: [...(prev?.fixes || []), f.fix || ''] });
        else prev.fixes.push(f.fix || '');
      }
      for (const [code, f] of codes) {
        if (CONSTRUCTION[tool]?.test(code)) continue;
        if (sevRank[f.severity] >= 2) t.findingsWarningPlus++;
        const bad = isFalse(tool, code, site.id, f.message);
        if (bad) {
          t.falsePositivesAllSeverities++;
          if (sevRank[f.severity] >= 2) {
            t.falsePositives++;
            t.falseList.push({ fixture: site.id, code, severity: f.severity, reason: bad[2] });
          }
        }
        if (site.id === 'clean-control' && sevRank[f.severity] >= 2) {
          t.cleanControlWarnings++;
          t.cleanControlList.push(`${code}${bad ? ' (false)' : ''}`);
        }
      }
      for (const p of site.planted) {
        const hits = (DETECTS[tool]?.[p.category] || []).filter((c) => codes.has(c));
        const found = hits.length > 0;
        const fixText = hits.flatMap((c) => codes.get(c).fixes).join(' ').toLowerCase();
        const fixRight = found && p.framework && (p.fixKeywords || []).some((k) => fixText.includes(k));
        if (found) t.found++;
        if (p.framework) {
          t.frameworkTotal++;
          if (found) t.frameworkFound++;
          if (fixRight) t.frameworkFixRight++;
        }
        out.planted.push({ tool, fixture: site.id, id: p.id, category: p.category, framework: !!p.framework, found, by: hits, frameworkFix: p.framework ? !!fixRight : null });
      }
    }
    t.recall = Math.round((t.found / t.total) * 100);
    out.tools[tool] = t;
  }
  return out;
}

const result = score(JSON.parse(readFileSync(input, 'utf8')));
writeFileSync(`${outBase}.json`, JSON.stringify(result, null, 1) + '\n');
const rows = [['tool', 'version', 'planted_found', 'planted_total', 'recall_pct', 'framework_found', 'framework_total', 'framework_fix_named', 'false_positives_warning_plus', 'false_positives_any_severity', 'clean_control_warnings']];
for (const [id, t] of Object.entries(result.tools)) rows.push([id, t.version, t.found, t.total, t.recall, t.frameworkFound, t.frameworkTotal, t.frameworkFixRight, t.falsePositives, t.falsePositivesAllSeverities, t.cleanControlWarnings]);
writeFileSync(`${outBase}.csv`, rows.map((r) => r.join(',')).join('\n') + '\n');
const detail = [['tool', 'fixture', 'planted_id', 'category', 'framework_specific', 'found', 'by', 'framework_fix_named']];
for (const p of result.planted) detail.push([p.tool, p.fixture, p.id, p.category, p.framework, p.found, p.by.join(' '), p.frameworkFix ?? '']);
writeFileSync(`${outBase}-planted.csv`, detail.map((r) => r.join(',')).join('\n') + '\n');
for (const r of rows) console.log(r.join('\t'));
