#!/usr/bin/env node
// Compares the tools on the real sites, where there is no planted truth.
//
// 1. Each tool's findings are reduced to a fixed set of yes/no facts per site ("the homepage
//    has no meta description", "robots.txt blocks an AI search crawler"), using the FACTS table.
//    A tool only votes on a fact it has a check for.
// 2. Where the tools that vote disagree, the fact is checked directly with plain HTTP requests
//    (what curl would show) and the disagreement is classified from RankCLI's side:
//      rankcli-right, rankcli-missed, rankcli-false-positive, or judgement (the evidence does
//      not settle it: the request was refused, the fact depends on the user agent, or the tools
//      measure different pages).
// Writes results/real-facts.json, results/real-disagreements.csv, results/real-summary.json.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOL_ORDER } from './tools.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const data = JSON.parse(readFileSync(join(HERE, 'results', 'real-findings.json'), 'utf8'));
const sites = JSON.parse(readFileSync(join(HERE, 'real-sites.json'), 'utf8')).sites;
const overrides = JSON.parse(readFileSync(join(HERE, 'real-verified.json'), 'utf8')).overrides;
const override = (host, fact) => overrides.find((o) => o.site === host && o.facts.includes(fact));

// fact -> tool -> { codes, msg?: RegExp the message must match, home?: only findings on the start page }
const FACTS = {
  'noindex-home': {
    home: true,
    rankcli: { codes: ['NOINDEX_TAG', 'NOINDEX_HEADER'] },
    lighthouse: { codes: ['is-crawlable'] },
    squirrelscan: { codes: ['core/robots-meta'] },
    seomator: { codes: ['core-robots-meta'], msg: /noindex/i },
    seoskill: { codes: ['noindex'] },
  },
  'title-missing-home': {
    home: true,
    rankcli: { codes: ['TITLE_MISSING'] },
    lighthouse: { codes: ['document-title'] },
    squirrelscan: { codes: ['core/meta-title'], msg: /missing|no title/i },
    seomator: { codes: ['core-title-present'] },
    seoskill: { codes: ['missing_title'] },
  },
  'description-missing-home': {
    home: true,
    rankcli: { codes: ['META_DESC_MISSING'] },
    lighthouse: { codes: ['meta-description'] },
    squirrelscan: { codes: ['core/meta-description'], msg: /missing|no (meta )?description/i },
    seomator: { codes: ['core-description-present'] },
    seoskill: { codes: ['missing_meta_description'] },
  },
  'h1-missing-home': {
    home: true,
    rankcli: { codes: ['H1_MISSING'] },
    squirrelscan: { codes: ['core/h1'], msg: /no h1|missing/i },
    seomator: { codes: ['core-h1-present'] },
    seoskill: { codes: ['h1_missing'] },
  },
  'canonical-missing-home': {
    home: true,
    rankcli: { codes: ['CANONICAL_MISSING'] },
    squirrelscan: { codes: ['core/canonical'], msg: /missing/i },
    seomator: { codes: ['core-canonical-present'] },
    seoskill: { codes: ['canonical_missing'] },
  },
  'og-image-missing-home': {
    home: true,
    rankcli: { codes: ['OG_IMAGE_MISSING'] },
    squirrelscan: { codes: ['core/og-tags'], msg: /og:image/i },
    seomator: { codes: ['social-og-image'] },
    seoskill: { codes: ['og_image_missing'] },
  },
  'og-image-unreachable-home': {
    home: true,
    rankcli: { codes: ['SOCIAL_IMAGE_UNREACHABLE'] },
    seomator: { codes: ['social-og-image-reachable'], msg: /cannot be loaded|HTTP [45]\d\d|not an image/i },
  },
  'jsonld-invalid-home': {
    home: true,
    rankcli: { codes: ['SCHEMA_INVALID', 'SCHEMA_ORG_INVALID'] },
    squirrelscan: { codes: ['schema/json-ld-valid'] },
    seomator: { codes: ['schema-valid'] },
    seoskill: { codes: ['jsonld_invalid'] },
  },
  'ai-search-crawler-blocked': {
    rankcli: { codes: ['AI_SEARCH_BOTS_DISALLOWED'] },
    squirrelscan: { codes: ['ax/ai-crawlers'], msg: /search/i },
    seomator: { codes: ['geo-ai-bot-access'] },
    seoskill: { codes: ['ai_search_bot_blocked'] },
  },
  'llms-txt-missing': {
    // Lighthouse's llms-txt audit judges a file that exists; a missing one is not a failure, so
    // Lighthouse does not vote on this fact.
    rankcli: { codes: ['LLMS_TXT_MISSING', 'LLMS_TXT_SERVES_HTML', 'LLMS_TXT_REDIRECTS', 'LLMS_TXT_NOT_TEXT'] },
    squirrelscan: { codes: ['ax/llms-txt'], msg: /no |not |missing|html/i },
    seoskill: { codes: ['llms_txt_missing'] },
  },
  'sitemap-missing': {
    rankcli: { codes: ['SITEMAP_MISSING'] },
    squirrelscan: { codes: ['crawl/sitemap-exists'] },
    seomator: { codes: ['technical-sitemap-exists'] },
  },
  'soft-404': {
    rankcli: { codes: ['SOFT_404', 'SOFT_404_CATCH_ALL'] },
    seoskill: { codes: ['soft_404', 'site:soft404'] },
  },
  'client-rendered-home': {
    home: true,
    rankcli: { codes: ['CLIENT_SIDE_RENDERING', 'EMPTY_BODY_CONTENT', 'NUXT_SPA_MODE'] },
    seomator: { codes: ['js-ssr-check'] },
    seoskill: { codes: ['near_empty_content'] },
  },
};

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
async function get(url, { method = 'GET', ua = UA } = {}) {
  try {
    const res = await fetch(url, { method, redirect: 'follow', headers: { 'user-agent': ua, accept: 'text/html,application/xhtml+xml,*/*' }, signal: AbortSignal.timeout(15000) });
    const body = method === 'HEAD' ? '' : (await res.text()).slice(0, 2_000_000);
    return { status: res.status, type: res.headers.get('content-type') || '', headers: res.headers, body, url: res.url };
  } catch (e) {
    return { status: 0, type: '', headers: new Headers(), body: '', error: String(e.message) };
  }
}
const attr = (html, re) => (html.match(re) || [])[1];

/** robots.txt groups for a user agent, by the usual longest-name rule; true when / is disallowed. */
function robotsBlocks(robots, agent) {
  const groups = [];
  let cur = null;
  let lastWasUa = false;
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const [, k, v] = m;
    if (/^user-agent$/i.test(k)) {
      if (!lastWasUa) groups.push((cur = { agents: [], rules: [] }));
      cur.agents.push(v.toLowerCase());
      lastWasUa = true;
    } else {
      lastWasUa = false;
      if (cur && /^(dis)?allow$/i.test(k)) cur.rules.push({ allow: /^allow$/i.test(k), path: v });
    }
  }
  const a = agent.toLowerCase();
  const own = groups.filter((g) => g.agents.some((x) => x !== '*' && a.includes(x)));
  const group = own.length ? own : groups.filter((g) => g.agents.includes('*'));
  const rules = group.flatMap((g) => g.rules).filter((r) => r.path !== '' && '/'.startsWith(r.path.replace(/\*$/, '')));
  if (!rules.length) return false;
  rules.sort((x, y) => y.path.length - x.path.length || (x.allow ? -1 : 1));
  return !rules[0].allow;
}

/** What plain HTTP shows for each fact, or undefined when it cannot be told. */
async function verify(siteUrl) {
  const origin = new URL(siteUrl).origin;
  const home = await get(siteUrl);
  const html = home.body;
  const head = html.slice(0, (html.search(/<\/head>/i) + 1 || 200_000) + 7);
  const truth = { _homeStatus: home.status };
  if (home.status !== 200 || !/html/.test(home.type)) return truth;
  const robotsMeta = [...head.matchAll(/<meta[^>]+name=["']?(?:robots|googlebot)["']?[^>]*>/gi)].map((m) => attr(m[0], /content=["']([^"']*)/i) || '').join(',');
  truth['noindex-home'] = /noindex|none/i.test(robotsMeta) || /noindex/i.test(home.headers.get('x-robots-tag') || '');
  truth['title-missing-home'] = !/<title[^>]*>\s*[^<\s][^<]*<\/title>/i.test(head);
  truth['description-missing-home'] = !/<meta[^>]+name=["']?description["']?[^>]+content=["']\s*\S/i.test(head) && !/<meta[^>]+content=["']\s*\S[^>]+name=["']?description/i.test(head);
  truth['h1-missing-home'] = !/<h1[\s>]/i.test(html);
  truth['canonical-missing-home'] = !/<link[^>]+rel=["']?canonical/i.test(head);
  const og = attr(head, /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i) || attr(head, /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
  truth['og-image-missing-home'] = !og;
  if (og) {
    const img = await get(new URL(og.replace(/&amp;/g, '&'), siteUrl).href);
    truth['og-image-unreachable-home'] = img.status === 0 ? undefined : img.status >= 400 || !/^image\//.test(img.type);
  } else truth['og-image-unreachable-home'] = false;
  const blocks = [...html.matchAll(/<script[^>]+type=["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  truth['jsonld-invalid-home'] = blocks.some((b) => { try { JSON.parse(b.trim().replace(/^<!\[CDATA\[|\]\]>$/g, '')); return false; } catch { return true; } });
  const text = html.replace(/<(script|style|noscript|template|svg)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  truth['client-rendered-home'] = text.length < 200;
  const robots = await get(`${origin}/robots.txt`);
  const robotsText = robots.status === 200 && !/html/.test(robots.type) ? robots.body : '';
  truth['ai-search-crawler-blocked'] = ['OAI-SearchBot', 'Claude-SearchBot', 'PerplexityBot'].some((a) => robotsBlocks(robotsText, a));
  const llms = await get(`${origin}/llms.txt`);
  // The file, not just a 200 (rankcli #44): at /llms.txt after redirects, text, not empty,
  // not HTML, JSON or binary.
  const llmsBody = llms.body.trim();
  const llmsIsFile = llms.status === 200
    && (!llms.url || new URL(llms.url).pathname === '/llms.txt')
    && (!llms.type || /^(text\/plain|text\/markdown|text\/x-markdown|application\/octet-stream)/i.test(llms.type))
    && llmsBody.length > 0
    && !/^\s*</.test(llmsBody)
    && !/[\u0000\uFFFD]/.test(llmsBody.slice(0, 4096))
    && !(/^[[{]/.test(llmsBody) && (() => { try { JSON.parse(llmsBody); return true; } catch { return false; } })());
  truth['llms-txt-missing'] = !llmsIsFile;
  const sitemapUrls = [...robotsText.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((m) => m[1]);
  let sitemapFound = false;
  for (const u of [...sitemapUrls.slice(0, 3), `${origin}/sitemap.xml`, `${origin}/sitemap_index.xml`, `${origin}/sitemap-index.xml`]) {
    const r = await get(u);
    if (r.status === 200 && /<(urlset|sitemapindex)/i.test(r.body.slice(0, 5000)) || (r.status === 200 && /gzip|x-gzip/.test(r.type))) { sitemapFound = true; break; }
  }
  truth['sitemap-missing'] = !sitemapFound;
  const fake = await get(`${origin}/rankcli-benchmark-${Math.random().toString(36).slice(2)}-does-not-exist`);
  truth['soft-404'] = fake.status === 0 ? undefined : fake.status === 200 && /html/.test(fake.type);
  return truth;
}

const startPath = (url) => new URL(url).pathname;
function votes(site) {
  const host = new URL(site.url).host;
  const out = {};
  for (const [fact, spec] of Object.entries(FACTS)) {
    out[fact] = {};
    for (const tool of TOOL_ORDER) {
      if (!spec[tool]) continue;
      const run = data.runs[`${tool}/${host}`];
      if (!run || run.errors?.length || (run.findings.length === 0 && tool !== 'lighthouse')) { out[fact][tool] = null; continue; }
      const { codes, msg } = spec[tool];
      out[fact][tool] = run.findings.some((f) => codes.includes(f.code) && (!msg || msg.test(f.message)) &&
        (!spec.home || f.paths.length === 0 || f.paths.some((p) => p === startPath(site.url) || p === '/' || p === site.url)));
    }
  }
  return out;
}

const rows = [];
const factsOut = {};
for (const site of sites) {
  const host = new URL(site.url).host;
  const v = votes(site);
  const disagreements = Object.entries(v).filter(([, tv]) => {
    const vals = Object.values(tv).filter((x) => x !== null);
    return vals.length >= 2 && vals.some(Boolean) && vals.some((x) => !x);
  });
  const truth = disagreements.length ? await verify(site.url) : {};
  factsOut[host] = { votes: v, truth };
  for (const [fact, tv] of disagreements) {
    const t = truth[fact];
    const rc = tv.rankcli;
    let verdict;
    if (rc === null || rc === undefined) verdict = 'rankcli-did-not-run';
    else if (t === undefined) verdict = 'judgement';
    else if (rc === t) verdict = 'rankcli-right';
    else verdict = rc ? 'rankcli-false-positive' : 'rankcli-missed';
    const o = override(host, fact);
    if (o) verdict = o.verdict;
    rows.push({ site: host, framework: site.framework, fact, ...Object.fromEntries(TOOL_ORDER.map((tl) => [tl, tv[tl] === undefined ? 'n/a' : tv[tl] === null ? 'no-run' : tv[tl] ? 'yes' : 'no'])), curl: t === undefined ? '?' : t ? 'yes' : 'no', verdict, note: o ? o.note.replace(/,/g, ';') : '' });
  }
  console.log(`${host.padEnd(28)} ${disagreements.length} disagreements`);
}

writeFileSync(join(HERE, 'results', 'real-facts.json'), JSON.stringify(factsOut, null, 1) + '\n');
const cols = ['site', 'framework', 'fact', ...TOOL_ORDER, 'curl', 'verdict', 'note'];
writeFileSync(join(HERE, 'results', 'real-disagreements.csv'), [cols.join(','), ...rows.map((r) => cols.map((c) => r[c]).join(','))].join('\n') + '\n');
const summary = { disagreements: rows.length, byVerdict: {}, byFact: {} };
for (const r of rows) {
  summary.byVerdict[r.verdict] = (summary.byVerdict[r.verdict] || 0) + 1;
  summary.byFact[r.fact] ??= {};
  summary.byFact[r.fact][r.verdict] = (summary.byFact[r.fact][r.verdict] || 0) + 1;
}
// How often each tool agreed with plain HTTP, over every disagreement it voted on.
summary.toolAgreementWithCurl = {};
for (const tl of TOOL_ORDER) {
  const voted = rows.filter((r) => (r[tl] === 'yes' || r[tl] === 'no') && r.curl !== '?' && !r.note);
  summary.toolAgreementWithCurl[tl] = { voted: voted.length, agreed: voted.filter((r) => r[tl] === r.curl).length };
}
writeFileSync(join(HERE, 'results', 'real-summary.json'), JSON.stringify(summary, null, 1) + '\n');
console.log(JSON.stringify(summary, null, 1));
