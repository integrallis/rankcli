// Refusing to commit a change that breaks the site it was meant to improve.
//
// An auto-fix PR asks a language model for the full new contents of a file and commits the
// answer. The upside is real; so is the downside, and the downside lands on someone's live
// site. Two PRs opened against a real site during development produced, between them:
// mojibake across three title tags, static files written to a directory that site does not
// serve, and a sitemap whose lastmod dates were rewritten two years into the past. Only the
// last was the model's fault - which is the point. The checks here are cheap, they are all
// "did this lose something the original had", and they run before anything is committed.
//
// Everything is a pure function of (path, original, replacement), so it is all testable
// without a repository, a model, or a network.

export interface ReplacementConcern {
  /** Machine-readable, for logs and the PR body. */
  code:
    | 'shrunk'
    | 'lost_closing_tag'
    | 'lost_script'
    | 'lost_stylesheet'
    | 'lost_verification'
    | 'lost_import'
    | 'invalid_json'
    | 'invalid_xml'
    | 'invalid_json_ld'
    | 'fewer_sitemap_urls'
    | 'lastmod_moved_backwards'
    | 'placeholder_content'
    | 'invented_business_fact'
    | 'canonical_in_shared_shell'
    | 'per_page_meta_in_shared_shell'
    | 'missing_local_asset'
    | 'invented_search_action'
    | 'destructive_global_css'
    | 'placeholder_style'
    | 'unrequested_external_fonts'
    | 'invalid_hex_color'
    | 'non_rendered_social_image_preload'
    | 'duplicate_head_tags';
  detail: string;
}

export interface AssessReplacementOptions {
  /** True when the project manages per-page <head> tags in code (Helmet, Next, Nuxt, etc.). */
  hasPerPageHeadManager?: boolean;
  /** Repository file paths used to verify newly referenced local assets actually exist. */
  repoFiles?: string[];
  /** App root prefix (e.g. 'packages/saas/' or ''). */
  appRoot?: string;
  /** Served static root prefix (e.g. 'packages/saas/public/' or ''). */
  servedRoot?: string;
  /** Site origin (e.g. 'https://rankcli.dev') to check same-origin absolute asset URLs. */
  siteOrigin?: string;
}

const HTML_EXT = /\.html?$/i;
const SOURCE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|vue|svelte|astro)$/i;

function attributeValues(html: string, pattern: RegExp): Set<string> {
  const found = new Set<string>();
  for (const match of html.matchAll(pattern)) {
    const value = match[1]?.trim();
    if (value) found.add(value);
  }
  return found;
}

/** `<script src>` URLs. Losing one can mean losing the app's entry point. */
function scriptSources(html: string): Set<string> {
  return attributeValues(html, /<script[^>]+src=["']([^"']+)["']/gi);
}

/** Stylesheet hrefs. Losing one means an unstyled page. */
function stylesheetHrefs(html: string): Set<string> {
  return attributeValues(html, /<link[^>]+href=["']([^"']+)["'][^>]*>/gi);
}

/**
 * Search-engine and platform verification tags. These are proof of ownership: dropping one
 * can un-verify a property in Search Console, and nothing about it is recoverable from the
 * page itself.
 */
function verificationTokens(html: string): Set<string> {
  const found = new Set<string>();
  for (const match of html.matchAll(/<meta[^>]+name=["']([^"']*(?:site-verification|verify|verification)[^"']*)["'][^>]*>/gi)) {
    found.add(match[1].toLowerCase());
  }
  return found;
}

/** Module specifiers, as a cheap proxy for "this file still builds". */
function importSpecifiers(source: string): Set<string> {
  const found = new Set<string>();
  for (const match of source.matchAll(/\bfrom\s+["']([^"']+)["']/g)) found.add(match[1]);
  for (const match of source.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)) found.add(match[1]);
  return found;
}

function missing(before: Set<string>, after: Set<string>): string[] {
  return [...before].filter((value) => !after.has(value));
}

/** Well-formed enough: every tag that opens closes, and it parses as a tree. */
function xmlConcern(xml: string): string | null {
  const stack: string[] = [];
  for (const match of xml.matchAll(/<\/?([A-Za-z_][\w:.-]*)[^>]*?(\/?)>/g)) {
    const [tag, name, selfClosing] = match;
    if (tag.startsWith('<?') || tag.startsWith('<!')) continue;
    if (tag.startsWith('</')) {
      if (stack.pop() !== name) return `unbalanced </${name}>`;
    } else if (!selfClosing) {
      stack.push(name);
    }
  }
  return stack.length ? `unclosed <${stack[stack.length - 1]}>` : null;
}

function sitemapUrlCount(xml: string): number {
  return [...xml.matchAll(/<loc>/gi)].length;
}

/** The newest lastmod in a sitemap, as a timestamp, or null when it has none. */
function newestLastmod(xml: string): number | null {
  const dates = [...xml.matchAll(/<lastmod>([^<]+)<\/lastmod>/gi)]
    .map((m) => Date.parse(m[1].trim()))
    .filter((t) => !Number.isNaN(t));
  return dates.length ? Math.max(...dates) : null;
}

/** JSON-LD blocks that don't parse are invalid structured data - worse than none. */
function jsonLdConcerns(html: string): string[] {
  const bad: string[] = [];
  for (const match of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      JSON.parse(match[1]);
    } catch (error) {
      bad.push((error as Error).message);
    }
  }
  return bad;
}

/**
 * Everything wrong with replacing `original` with `replacement` at `path`. Empty means safe
 * to commit. `original` is null for a file being created, where there is nothing to lose and
 * only the content's own validity matters.
 */
/**
 * Text a model invents when it has no real value to put somewhere.
 *
 * A generated PR for rankcli.dev proposed Organization JSON-LD carrying
 * "+1-800-555-0199", "123 Main Street, Anytown, CA 90210" and a sameAs entry of
 * "youtube.com/channel/your_youtube_channel". Published structured data asserting a business
 * address and phone number that do not exist is worse than having none: it is a false claim
 * about a real company, and search engines act on it.
 *
 * Kept narrow on purpose. These are strings that essentially never appear in real content -
 * 555 numbers are reserved for fiction, and "Anytown" and "your_" are what a template looks
 * like when nobody filled it in.
 */
const PLACEHOLDERS: { pattern: RegExp; what: string }[] = [
  { pattern: /\+?1[-\s.]?\(?800\)?[-\s.]?555[-\s.]?\d{4}/i, what: 'a reserved 555 phone number' },
  { pattern: /\b555[-\s.]?01\d{2}\b/, what: 'a reserved 555 phone number' },
  { pattern: /\bAnytown\b/i, what: '"Anytown"' },
  { pattern: /\b123 Main (Street|St)\b/i, what: '"123 Main Street"' },
  { pattern: /your_[a-z_]+/i, what: 'an unfilled "your_..." placeholder' },
  { pattern: /\b(yourdomain|your-domain|example)\.(com|org|net)\b/i, what: 'a placeholder domain' },
  { pattern: /\blorem ipsum\b/i, what: 'lorem ipsum' },
  { pattern: /\bXXX-XXX-XXXX\b/i, what: 'an unfilled phone template' },
  { pattern: /\byour (product )?tagline\b/i, what: 'a "Your tagline" placeholder' },
  { pattern: /\ba (brief, )?compelling description\b/i, what: 'a "compelling description" placeholder' },
  { pattern: /\[add your [^\]]*\]/i, what: 'an "[Add your ...]" placeholder' },
  { pattern: /^- Feature \d+$/m, what: 'a "Feature 1" placeholder list' },
];

/**
 * Facts about a business that only its owner can supply. PLACEHOLDERS catches the obvious
 * fakes; this catches the believable ones. A model asked to fix "no phone number detected"
 * can write a plausible number as easily as a 555 one, and either is a false public claim
 * once it is committed. So any phone, email, street address, coordinates, opening hours,
 * rating or social-profile URL that the replacement introduces and the original did not
 * already contain is refused. The site owner adds those; the PR asks for them instead.
 */
const BUSINESS_FACT_KEYS = new Set([
  'telephone', 'faxNumber', 'email', 'streetAddress', 'postalCode', 'addressLocality',
  'addressRegion', 'postOfficeBoxNumber', 'latitude', 'longitude', 'openingHours',
  'priceRange', 'foundingDate', 'numberOfEmployees', 'ratingValue', 'reviewCount',
  'ratingCount', 'sameAs', 'vatID', 'taxID', 'legalName', 'founder',
]);

function businessFacts(text: string): Set<string> {
  const facts = new Set<string>();
  const visit = (node: unknown, key?: string) => {
    if (Array.isArray(node)) return node.forEach((v) => visit(v, key));
    if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) visit(v, k);
      return;
    }
    if (key && BUSINESS_FACT_KEYS.has(key) && (typeof node === 'string' || typeof node === 'number')) {
      const value = String(node).trim();
      if (value) facts.add(`${key}: ${value}`);
    }
  };
  for (const m of text.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      visit(JSON.parse(m[1]));
    } catch {
      // Invalid JSON-LD is reported by jsonLdConcerns.
    }
  }
  for (const m of text.matchAll(/href=["'](tel|mailto):([^"'?]+)/gi)) facts.add(`${m[1].toLowerCase()}: ${m[2].trim()}`);
  return facts;
}

/** A fact is new unless its value already appears somewhere in the original file. */
function inventedFacts(original: string | null, replacement: string): string[] {
  return [...businessFacts(replacement)].filter((fact) => {
    const value = fact.slice(fact.indexOf(': ') + 2);
    return !(original && original.includes(value));
  });
}

/** An SPA shell: one file that serves many routes. */
export function isSharedShell(html: string): boolean {
  return /<div[^>]+id=["'](root|app|__next|__nuxt)["']/i.test(html);
}

function extractHead(html: string): string {
  const start = html.search(/<head\b/i);
  const end = html.search(/<\/head>/i);
  return start >= 0 && end > start ? html.slice(start, end) : html;
}

function findPerPageHeadTags(html: string): string[] {
  const head = extractHead(html);
  const found = new Set<string>();
  for (const m of head.matchAll(/<meta\b[^>]+(?:name|property)=["']([^"']+)["'][^>]*>/gi)) {
    const key = m[1].trim().toLowerCase();
    if (key === 'description' || key.startsWith('og:') || key.startsWith('twitter:')) found.add(key);
  }
  if (/<script\b[^>]+type=["']application\/ld\+json["']/i.test(head)) found.add('application/ld+json');
  return [...found].sort();
}

const LOCAL_ASSET_EXT = /\.(?:png|jpe?g|webp|avif|gif|svg|ico|woff2?|ttf|otf|css|js|mjs|webmanifest|mp4)$/i;

function extractLocalAssetPaths(html: string, siteOrigin?: string): Set<string> {
  const found = new Set<string>();
  const originEscaped = siteOrigin
    ? siteOrigin.replace(/\/$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    : null;
  const checkRaw = (raw: string) => {
    const trimmed = raw.trim().split(/[?#]/)[0];
    if (!trimmed) return;
    let relPath: string | null = null;
    if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
      relPath = trimmed;
    } else if (originEscaped) {
      const m = trimmed.match(new RegExp(`^${originEscaped}(\\/.+)$`, 'i'));
      if (m) relPath = m[1];
    }
    if (!relPath || relPath.startsWith('/src/') || relPath.startsWith('/assets/')) return;
    if (LOCAL_ASSET_EXT.test(relPath)) found.add(relPath);
  };
  for (const m of html.matchAll(/(?:href|src|content)\s*=\s*["']([^"']+)["']/gi)) checkRaw(m[1]);
  for (const m of html.matchAll(/"(?:logo|image|url|contentUrl|thumbnailUrl)"\s*:\s*"([^"]+)"/gi)) checkRaw(m[1]);
  return found;
}

function hasSearchAction(html: string): boolean {
  for (const m of html.matchAll(/<script\b[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    if (/"@type"\s*:\s*"SearchAction"/i.test(m[1])) return true;
  }
  return false;
}

function hasSelfHostedFontPreload(html: string): boolean {
  return /<link\b[^>]+rel=["']preload["'][^>]+as=["']font["']|<link\b[^>]+as=["']font["'][^>]+rel=["']preload["']/i.test(html);
}

function hasGoogleFontsStylesheet(html: string): boolean {
  return /<link\b[^>]+href=["']https?:\/\/fonts\.googleapis\.com\/css/i.test(html);
}

function findDestructiveGlobalCss(html: string): string | null {
  for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    if (/(?:^|[},;\s])img\s*\{[^}]*aspect-ratio\s*:/i.test(m[1])) {
      return 'global `img { aspect-ratio: ... }` rule distorts logos, icons, and avatars';
    }
  }
  return null;
}

function findPlaceholderStyle(html: string): string | null {
  for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    const css = m[1].trim();
    if (!css.replace(/\/\*[\s\S]*?\*\//g, '').trim()) return 'empty or comment-only <style> block';
    if (/would go here|placeholder|todo/i.test(css)) return 'placeholder comment inside <style> block';
  }
  return null;
}

function findInvalidHexColors(text: string): Set<string> {
  const bad = new Set<string>();
  for (const m of text.matchAll(/(?:color|background|border[^:;]*|fill|stroke)\s*:[^;}"']*#([0-9a-fA-F]{5}|[0-9a-fA-F]{7})\b/gi)) {
    bad.add(`#${m[1]}`);
  }
  return bad;
}

function findNonRenderedSocialImagePreloads(html: string): Set<string> {
  const bad = new Set<string>();
  const head = extractHead(html);
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/\brel=["']preload["']/i.test(tag)) continue;
    const hrefMatch = tag.match(/\bhref=["']([^"']+)["']/i);
    if (!hrefMatch) continue;
    const href = hrefMatch[1].trim();
    if (/(?:^|\/)(?:og[-_]?image|twitter[-_]?image|social[-_]?card|open[-_]?graph)/i.test(href)) {
      bad.add(href);
    }
  }
  return bad;
}

function countHeadSingletonTags(html: string): Map<string, number> {
  const counts = new Map<string, number>();
  const bump = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
  const head = extractHead(html);

  for (const m of head.matchAll(/<meta\b[^>]+name=["'](theme-color|color-scheme|msapplication-TileColor)["'][^>]*>/gi)) {
    bump(`meta[name=${m[1].toLowerCase()}]`);
  }
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    const rel = tag.match(/\brel=["']([^"']+)["']/i)?.[1].trim().toLowerCase();
    const href = tag.match(/\bhref=["']([^"']+)["']/i)?.[1].trim();
    if (rel === 'manifest' || rel === 'apple-touch-icon') {
      bump(`link[rel=${rel}]`);
    } else if (rel === 'icon' && href) {
      bump(`link[rel=icon][href=${href}]`);
    }
  }
  return counts;
}

export function assessReplacement(
  path: string,
  original: string | null,
  replacement: string,
  options: AssessReplacementOptions = {}
): ReplacementConcern[] {
  const concerns: ReplacementConcern[] = [];
  const add = (code: ReplacementConcern['code'], detail: string) => concerns.push({ code, detail });

  // --- Invented content: applies to new files too -------------------------------
  for (const { pattern, what } of PLACEHOLDERS) {
    const hit = replacement.match(pattern);
    // Only a concern if we are the ones introducing it.
    if (hit && !(original && pattern.test(original))) {
      add('placeholder_content', `contains ${what} (${hit[0]})`);
    }
  }

  for (const fact of inventedFacts(original, replacement)) {
    add('invented_business_fact', `adds ${fact}, which the original does not contain`);
  }

  // A canonical in a file that serves every route tells search engines every page is a
  // duplicate of one URL. A generated PR proposed exactly this for rankcli.dev's index.html,
  // whose own comment says not to, and merging it would have deindexed the site.
  if (HTML_EXT.test(path) && isSharedShell(replacement)) {
    const addsCanonical =
      /<link[^>]+rel=["']canonical["']/i.test(replacement) &&
      !(original && /<link[^>]+rel=["']canonical["']/i.test(original));
    if (addsCanonical) {
      add(
        'canonical_in_shared_shell',
        `${path} mounts a single-page app, so a canonical here applies to every route`
      );
    }

    const originalHeadWarning =
      original !== null &&
      /<!--[\s\S]*?(?:react-helmet|helmet|don't add those tags|do not add (?:meta|og|canonical)|per-page)[\s\S]*?-->/i.test(
        extractHead(original)
      );
    if (options.hasPerPageHeadManager || originalHeadWarning) {
      const beforeTags = new Set(original ? findPerPageHeadTags(original) : []);
      const addedTags = findPerPageHeadTags(replacement).filter((t) => !beforeTags.has(t));
      if (addedTags.length > 0) {
        add(
          'per_page_meta_in_shared_shell',
          `adds per-page head tag(s) (${addedTags.join(', ')}) to shared SPA shell ${path}`
        );
      }
    }
  }

  if (HTML_EXT.test(path)) {
    if (options.repoFiles && options.repoFiles.length > 0) {
      const repoSet = new Set(options.repoFiles);
      const beforeAssets = original ? extractLocalAssetPaths(original, options.siteOrigin) : new Set<string>();
      const afterAssets = extractLocalAssetPaths(replacement, options.siteOrigin);
      const servedRoot = options.servedRoot ?? '';
      const appRoot = options.appRoot ?? '';
      const missingAssets: string[] = [];
      for (const rel of afterAssets) {
        if (beforeAssets.has(rel)) continue;
        const trimmed = rel.replace(/^\//, '');
        if (![ `${servedRoot}${trimmed}`, `${appRoot}${trimmed}`, trimmed ].some((c) => repoSet.has(c))) {
          missingAssets.push(rel);
        }
      }
      if (missingAssets.length > 0) {
        add('missing_local_asset', `references local asset(s) absent from repository: ${missingAssets.join(', ')}`);
      }
    }

    if (hasSearchAction(replacement) && !(original && hasSearchAction(original))) {
      add('invented_search_action', 'adds a JSON-LD SearchAction without verifying a working search route exists');
    }

    const badCss = findDestructiveGlobalCss(replacement);
    if (badCss && !(original && findDestructiveGlobalCss(original))) {
      add('destructive_global_css', badCss);
    }

    const placeholderCss = findPlaceholderStyle(replacement);
    if (placeholderCss && !(original && findPlaceholderStyle(original))) {
      add('placeholder_style', placeholderCss);
    }

    if (
      original &&
      hasSelfHostedFontPreload(original) &&
      !hasGoogleFontsStylesheet(original) &&
      hasGoogleFontsStylesheet(replacement)
    ) {
      add('unrequested_external_fonts', 'adds a render-blocking fonts.googleapis.com stylesheet even though fonts are self-hosted');
    }

    const beforeHex = original ? findInvalidHexColors(original) : new Set<string>();
    const addedBadHex = [...findInvalidHexColors(replacement)].filter((h) => !beforeHex.has(h));
    if (addedBadHex.length > 0) {
      add('invalid_hex_color', `introduces malformed CSS hex color(s): ${addedBadHex.join(', ')}`);
    }

    const beforeSocialPreloads = original ? findNonRenderedSocialImagePreloads(original) : new Set<string>();
    const addedSocialPreloads = [...findNonRenderedSocialImagePreloads(replacement)].filter((h) => !beforeSocialPreloads.has(h));
    if (addedSocialPreloads.length > 0) {
      add('non_rendered_social_image_preload', `preloads social card image(s) not rendered on the page: ${addedSocialPreloads.join(', ')}`);
    }

    const beforeSingletons = original ? countHeadSingletonTags(original) : new Map<string, number>();
    const afterSingletons = countHeadSingletonTags(replacement);
    const duplicated: string[] = [];
    for (const [key, count] of afterSingletons.entries()) {
      if (count > 1 && count > (beforeSingletons.get(key) ?? 0)) {
        duplicated.push(`${key} (${count}x)`);
      }
    }
    if (duplicated.length > 0) {
      add('duplicate_head_tags', `duplicates existing <head> tag(s): ${duplicated.join(', ')}`);
    }
  }

  // --- Content validity: applies to new files too -------------------------------
  if (/\.json$/i.test(path) || /\.webmanifest$/i.test(path)) {
    try {
      JSON.parse(replacement);
    } catch (error) {
      add('invalid_json', (error as Error).message);
    }
  }
  if (/\.xml$/i.test(path)) {
    const problem = xmlConcern(replacement);
    if (problem) add('invalid_xml', problem);
  }
  if (HTML_EXT.test(path)) {
    for (const problem of jsonLdConcerns(replacement)) add('invalid_json_ld', problem);
  }

  if (original === null) return concerns;

  // --- Loss: only checkable against what was there ------------------------------
  if (replacement.length < original.length * 0.6) {
    add('shrunk', `${Math.round((replacement.length / original.length) * 100)}% of the original length`);
  }

  if (HTML_EXT.test(path)) {
    for (const tag of ['</head>', '</body>', '</html>']) {
      if (original.includes(tag) && !replacement.includes(tag)) add('lost_closing_tag', tag);
    }
    const lostScripts = missing(scriptSources(original), scriptSources(replacement));
    if (lostScripts.length) add('lost_script', lostScripts.join(', '));

    const lostStyles = missing(stylesheetHrefs(original), stylesheetHrefs(replacement));
    if (lostStyles.length) add('lost_stylesheet', lostStyles.join(', '));

    const lostVerification = missing(verificationTokens(original), verificationTokens(replacement));
    if (lostVerification.length) add('lost_verification', lostVerification.join(', '));
  }

  if (SOURCE_EXT.test(path)) {
    const lostImports = missing(importSpecifiers(original), importSpecifiers(replacement));
    if (lostImports.length) add('lost_import', lostImports.join(', '));
  }

  if (/sitemap[^/]*\.xml$/i.test(path)) {
    const before = sitemapUrlCount(original);
    const after = sitemapUrlCount(replacement);
    if (after < before) add('fewer_sitemap_urls', `${before} -> ${after}`);

    // A model cannot know when a page last changed, and the wrong direction tells crawlers
    // the site is staler than it is.
    const newestBefore = newestLastmod(original);
    const newestAfter = newestLastmod(replacement);
    if (newestBefore !== null && newestAfter !== null && newestAfter < newestBefore) {
      add(
        'lastmod_moved_backwards',
        `${new Date(newestBefore).toISOString().slice(0, 10)} -> ${new Date(newestAfter).toISOString().slice(0, 10)}`
      );
    }
  }

  return concerns;
}

/** One line naming why a file was dropped, for a log line or a PR body. */
export function describeConcerns(concerns: ReplacementConcern[]): string {
  return concerns.map((c) => `${c.code} (${c.detail})`).join('; ');
}
