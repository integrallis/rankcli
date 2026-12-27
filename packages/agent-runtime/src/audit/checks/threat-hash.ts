/**
 * Hashing, canonical form and selection rules for the bundled known-malware URL list.
 *
 * Shared by the audit check (url-safety.ts) and the generator
 * (scripts/generate-threat-data.ts), so a URL hashes the same way at generation time and
 * at audit time. Pure functions only: no network, no file system, works in Node and Deno.
 */

// ============================================================================
// CANONICAL FORM
// ============================================================================

/**
 * Canonical form used for hashing: lowercase host, non-default port, path with duplicate
 * slashes collapsed, query kept, fragment and scheme dropped. The scheme is dropped so a
 * page linking to https://host/x matches a listing of http://host/x (the same file).
 * Returns null for anything that is not an http(s) URL.
 */
export function canonicalizeThreatUrl(urlString: string): string | null {
  let url: URL;
  try {
    url = new URL(urlString.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return null;
  let canonical = host;
  if (url.port && !((url.protocol === 'http:' && url.port === '80') || (url.protocol === 'https:' && url.port === '443'))) {
    canonical += ':' + url.port;
  }
  canonical += url.pathname === '/' ? '/' : url.pathname.replace(/\/+/g, '/');
  if (url.search) canonical += url.search;
  return canonical;
}

/** Lowercase hostname without a trailing dot, or null. */
export function threatHostOf(urlString: string): string | null {
  try {
    const host = new URL(urlString.trim()).hostname.toLowerCase().replace(/\.$/, '');
    return host || null;
  } catch {
    return null;
  }
}

// ============================================================================
// 64-BIT FNV-1a
// ============================================================================

const encoder = new TextEncoder();

/**
 * FNV-1a 64 over the UTF-8 bytes of `str`, as [high 32 bits, low 32 bits]. Computed with
 * 32-bit halves (no BigInt) so it is fast in every runtime. The 64-bit prime is
 * 2^40 + 0x1b3, so h * prime = h * 0x1b3 + (h << 40).
 */
export function fnv1a64(str: string): [number, number] {
  const bytes = encoder.encode(str);
  let hi = 0xcbf29ce4;
  let lo = 0x84222325;
  for (let i = 0; i < bytes.length; i++) {
    lo = (lo ^ bytes[i]) >>> 0;
    const loMul = lo * 0x1b3;
    const carry = Math.floor(loMul / 0x100000000);
    const newLo = loMul >>> 0;
    hi = (hi * 0x1b3 + carry + (lo & 0xffffff) * 0x100) >>> 0;
    lo = newLo;
  }
  return [hi, lo];
}

/** The same hash as 16 lowercase hex characters. */
export function fnv1a64Hex(str: string): string {
  const [hi, lo] = fnv1a64(str);
  return hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0');
}

/** Legacy 32-bit FNV-1a, kept only so old 8-hex-character prefixes still load. */
export function fnv1a32Hex(str: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

// ============================================================================
// COMPACT TABLE: sorted 8-byte big-endian hashes, base64
// ============================================================================

/** Sort, dedupe and pack [hi, lo] pairs as base64 of 8-byte big-endian records. */
export function encodeHashTable(pairs: Array<[number, number]>): string {
  const sorted = [...pairs].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const unique: Array<[number, number]> = [];
  for (const p of sorted) {
    const last = unique[unique.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) unique.push(p);
  }
  let binary = '';
  for (const [hi, lo] of unique) {
    binary += String.fromCharCode(hi >>> 24, (hi >>> 16) & 0xff, (hi >>> 8) & 0xff, hi & 0xff,
      lo >>> 24, (lo >>> 16) & 0xff, (lo >>> 8) & 0xff, lo & 0xff);
  }
  return btoa(binary);
}

/** Decode encodeHashTable() output to a Uint32Array of interleaved [hi, lo], sorted. */
export function decodeHashTable(base64: string): Uint32Array {
  if (!base64) return new Uint32Array(0);
  const binary = atob(base64);
  const out = new Uint32Array(binary.length / 4);
  for (let i = 0, j = 0; j < out.length; i += 4, j++) {
    out[j] = ((binary.charCodeAt(i) << 24) | (binary.charCodeAt(i + 1) << 16) |
      (binary.charCodeAt(i + 2) << 8) | binary.charCodeAt(i + 3)) >>> 0;
  }
  return out;
}

/** Binary search a decodeHashTable() array. */
export function hashTableHas(table: Uint32Array, hi: number, lo: number): boolean {
  let low = 0;
  let high = table.length / 2 - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const h = table[mid * 2];
    const l = table[mid * 2 + 1];
    if (h === hi && l === lo) return true;
    if (h < hi || (h === hi && l < lo)) low = mid + 1;
    else high = mid - 1;
  }
  return false;
}

// ============================================================================
// HOSTS THAT ARE NEVER LISTED AS A WHOLE
// ============================================================================

/**
 * Shared hosting, file sharing, code hosting, CDNs, dynamic DNS and very popular sites.
 * URLhaus lists individual URLs on these hosts; the host itself (and every subdomain under
 * it, since those are user sites) is never treated as malicious. Exact URL matches still
 * apply. Matching is by suffix: "github.io" covers "someone.github.io".
 */
export const SHARED_OR_POPULAR_HOST_SUFFIXES: readonly string[] = [
  // Code hosting and package registries
  'github.com', 'githubusercontent.com', 'github.io', 'githubassets.com', 'gitlab.com', 'gitlab.io',
  'bitbucket.org', 'bitbucket.io', 'sourceforge.net', 'sf.net', 'codeberg.org', 'gitee.com',
  'npmjs.com', 'npmjs.org', 'yarnpkg.com', 'pypi.org', 'pythonhosted.org', 'rubygems.org',
  'crates.io', 'nuget.org', 'packagist.org', 'maven.org', 'jitpack.io', 'huggingface.co',
  'gist.github.com', 'jsdelivr.net', 'unpkg.com', 'cdnjs.com', 'esm.sh', 'skypack.dev',
  // Big platforms
  'google.com', 'googleusercontent.com', 'googleapis.com', 'gstatic.com', 'googlevideo.com',
  'goo.gl', 'g.co', 'youtube.com', 'youtu.be', 'ytimg.com', 'blogspot.com', 'blogger.com',
  'appspot.com', 'firebaseapp.com', 'firebaseio.com', 'web.app', 'run.app', 'cloudfunctions.net',
  'microsoft.com', 'live.com', 'live.net', 'office.com', 'office.net', 'office365.com', 'outlook.com',
  'sharepoint.com', 'onedrive.com', '1drv.ms', 'msn.com', 'bing.com', 'windows.net', 'azure.com',
  'azurewebsites.net', 'azureedge.net', 'azurefd.net', 'azurestaticapps.net', 'visualstudio.com',
  'apple.com', 'icloud.com', 'amazon.com', 'amazonaws.com', 'cloudfront.net', 'awsstatic.com',
  'amplifyapp.com', 'facebook.com', 'fb.com', 'fbcdn.net', 'instagram.com', 'whatsapp.com',
  'whatsapp.net', 'meta.com', 'twitter.com', 'x.com', 't.co', 'twimg.com', 'linkedin.com',
  'licdn.com', 'tiktok.com', 'reddit.com', 'redd.it', 'redditmedia.com', 'pinterest.com',
  'tumblr.com', 'medium.com', 'substack.com', 'wikipedia.org', 'wikimedia.org', 'wordpress.com',
  'wordpress.org', 'wp.com', 'wix.com', 'wixsite.com', 'weebly.com', 'squarespace.com',
  'shopify.com', 'myshopify.com', 'stripe.com', 'paypal.com', 'yahoo.com', 'yandex.ru',
  'yandex.net', 'yandex.com', 'mail.ru', 'baidu.com', 'qq.com', 'vk.com', 'ok.ru', 'naver.com',
  'adobe.com', 'zoom.us', 'slack.com', 'notion.so', 'notion.site', 'canva.com', 'figma.com',
  'atlassian.net', 'atlassian.com', 'trello.com', 'cloudflare.com', 'mozilla.org', 'archive.org',
  'stackoverflow.com', 'stackexchange.com', 'imgur.com', 'giphy.com', 'vimeo.com', 'twitch.tv',
  'spotify.com', 'soundcloud.com', 'gravatar.com', 'typeform.com', 'calendly.com', 'mailchimp.com',
  'hubspot.com', 'salesforce.com', 'zendesk.com', 'intercom.io', 'telegram.org', 't.me', 'telegra.ph',
  'discord.com', 'discord.gg', 'discordapp.com', 'discordapp.net', 'steamcommunity.com',
  'steampowered.com',
  // File sharing and paste sites
  'dropbox.com', 'dropboxusercontent.com', 'db.tt', 'box.com', 'mediafire.com', 'mega.nz', 'mega.io',
  'wetransfer.com', 'we.tl', 'sendspace.com', 'gofile.io', 'catbox.moe', 'transfer.sh',
  'file.io', 'pixeldrain.com', 'anonfiles.com', 'filebin.net', '4shared.com', 'zippyshare.com',
  'pastebin.com', 'paste.ee', 'hastebin.com', 'ghostbin.com', 'rentry.co', 'justpaste.it',
  'controlc.com', 'ibb.co', 'imgbb.com', 'postimg.cc', 'disk.yandex.ru', 'cloud.mail.ru',
  'pcloud.com', 'filemail.com', 'tmpfiles.org', 'temp.sh', 'bashupload.com', 'uguu.se',
  // App and static hosting, tunnels, serverless
  'pages.dev', 'workers.dev', 'r2.dev', 'r2.cloudflarestorage.com', 'trycloudflare.com',
  'vercel.app', 'vercel.com', 'now.sh', 'netlify.app', 'netlify.com', 'herokuapp.com', 'heroku.com',
  'render.com', 'onrender.com', 'fly.dev', 'fly.io', 'railway.app', 'up.railway.app', 'glitch.me',
  'replit.app', 'replit.dev', 'repl.co', 'surge.sh', 'deno.dev', 'deno.net', 'supabase.co',
  'supabase.in', 'ngrok.io', 'ngrok-free.app', 'ngrok.app', 'loca.lt', 'serveo.net',
  'localhost.run', 'lovable.app', 'bolt.new', 'webflow.io', 'framer.app', 'framer.website',
  'carrd.co', '000webhostapp.com', 'infinityfreeapp.com', 'byethost.com', 'neocities.org',
  'digitaloceanspaces.com', 'ondigitalocean.app', 'oraclecloud.com', 'linodeobjects.com',
  'backblazeb2.com', 'wasabisys.com', 'akamaized.net', 'akamaihd.net', 'edgekey.net',
  'fastly.net', 'fastlylb.net', 'b-cdn.net', 'bunnycdn.com', 'stackpathcdn.com', 'kxcdn.com',
  // Dynamic DNS (user subdomains change hands)
  'duckdns.org', 'no-ip.com', 'no-ip.org', 'ddns.net', 'hopto.org', 'zapto.org', 'sytes.net',
  'servehttp.com', 'freedns.afraid.org', 'dynu.net', 'dyndns.org', 'myftp.org', 'myddns.me',
  // URL shorteners
  'bit.ly', 'tinyurl.com', 'ow.ly', 'is.gd', 'buff.ly', 'rebrand.ly', 'cutt.ly', 'shorturl.at',
];

/** True when `host` is, or is under, a shared or popular host. */
export function isSharedOrPopularHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  for (const suffix of SHARED_OR_POPULAR_HOST_SUFFIXES) {
    if (h === suffix || h.endsWith('.' + suffix)) return true;
  }
  return false;
}

/** True for IPv4 and IPv6 literals. */
export function isIpHost(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':') || host.startsWith('[');
}

/** The host and each parent domain with at least two labels: a.b.c.com → a.b.c.com, b.c.com, c.com. */
export function hostAndParents(host: string): string[] {
  const labels = host.split('.');
  const out: string[] = [];
  for (let i = 0; i <= labels.length - 2; i++) out.push(labels.slice(i).join('.'));
  return out;
}

// ============================================================================
// URLHAUS CSV
// ============================================================================

export interface UrlhausRow {
  id: string;
  dateadded: string;
  url: string;
  url_status: string;
  last_online: string;
  threat: string;
  tags: string[];
}

/** Parse one CSV line with double-quoted fields ("" is an escaped quote). */
function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let i = 0;
  while (i <= line.length) {
    if (line[i] === '"') {
      let value = '';
      i++;
      while (i < line.length) {
        if (line[i] === '"') {
          if (line[i + 1] === '"') { value += '"'; i += 2; continue; }
          i++;
          break;
        }
        value += line[i++];
      }
      fields.push(value);
      if (line[i] === ',') i++;
      else break;
    } else {
      const end = line.indexOf(',', i);
      if (end === -1) { fields.push(line.slice(i)); break; }
      fields.push(line.slice(i, end));
      i = end + 1;
    }
  }
  return fields;
}

/**
 * Parse a URLhaus CSV export (columns: id,dateadded,url,url_status,last_online,threat,tags,
 * urlhaus_link,reporter). Comment lines start with '#'.
 */
export function parseUrlhausCsv(csv: string): UrlhausRow[] {
  const rows: UrlhausRow[] = [];
  for (const raw of csv.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (!line || line.startsWith('#') || line.startsWith('id,')) continue;
    const f = parseCsvLine(line);
    if (f.length < 3 || !f[2]) continue;
    rows.push({
      id: f[0] ?? '',
      dateadded: f[1] ?? '',
      url: f[2],
      url_status: f[3] ?? '',
      last_online: f[4] ?? '',
      threat: f[5] ?? '',
      tags: (f[6] ?? '').split(',').map(t => t.trim()).filter(t => t && t !== 'None'),
    });
  }
  return rows;
}

// ============================================================================
// SELECTION RULES
// ============================================================================

/**
 * Campaigns whose listings are source files inside compromised developer repositories
 * (raw.githubusercontent.com/<victim>/<repo>/.../vite.config.js and the like). Hundreds of
 * thousands of them, and no web page links to them, so they are left out to keep the
 * bundle small. Exact-match only would be safe; it is a size decision.
 */
export const SKIPPED_TAGS: readonly string[] = ['DEVPOPPER', 'PolinRider'];

/**
 * URLhaus also lists ordinary pages by mistake: on 2026-12-27 it had github.com/janl/mustache.js
 * (online), github.com/rustdesk/rustdesk and a docs.github.com article. Sites link to pages
 * like these all the time, so on shared or popular hosts an exact URL is kept only when it is
 * plainly a file download:
 * - raw file and attachment hosts (githubusercontent.com, Discord CDN, catbox, mediafire
 *   download servers...) serve nothing but files: every URL is kept;
 * - code hosts (github.com, gitlab.com, bitbucket.org...) need a release, raw, archive or
 *   attachment path;
 * - any other shared or popular host needs an executable, archive or script file name in the
 *   last path segment, or a download marker in the path or query.
 */
const RAW_FILE_HOST_SUFFIXES = [
  'githubusercontent.com', 'dropboxusercontent.com', 'cdn.discordapp.com', 'media.discordapp.net',
  'files.catbox.moe', 'litter.catbox.moe', 'transfer.sh', 'pixeldrain.com', 'r2.dev',
  'amazonaws.com', 'digitaloceanspaces.com', 'backblazeb2.com', 'wasabisys.com', 'b-cdn.net',
];
const CODE_HOSTS = ['github.com', 'gitlab.com', 'bitbucket.org', 'codeberg.org', 'gitee.com', 'sourceforge.net'];
const CODE_HOST_FILE_PATH = /\/(releases\/(latest\/)?download|raw|-\/raw|archive|-\/archive|files|downloads|attachments|uploads|-\/package_files|-\/jobs\/artifacts|packages\/generic)\//i;
// Executable, archive, script and binary extensions. Not .js, .pdf or .html: package and repo
// pages are named like that (github.com/janl/mustache.js).
const FILE_EXTENSION = /\.(exe|msi|msix|appx|scr|pif|cpl|hta|lnk|dll|so|bin|elf|dat|apk|xapk|ipa|jar|zip|rar|7z|gz|tgz|tar|xz|bz2|cab|iso|img|vhd|dmg|pkg|deb|rpm|sh|ps1|psm1|bat|cmd|vbs|vbe|wsf|lua|py|pyc|docm|xlsm|xlsb|arm\d?|aarch64|mips|mpsl|x86|x86_64|i[3-6]86|m68k|ppc|sh4|spc|arc)$/i;
const DOWNLOAD_MARKER = /(\/(download|downloads|dl|file|files|attachments|uc|resolve|raw)(\/|\?|$))|([?&](dl|download|export)=)/i;

function suffixMatch(host: string, suffixes: readonly string[]): boolean {
  return suffixes.some(s => host === s || host.endsWith('.' + s));
}

/** Whether an exact URL on a shared or popular host is plainly a file download (see above). */
export function isFileUrlOnSharedHost(urlString: string): boolean {
  let url: URL;
  try {
    url = new URL(urlString.trim());
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  if (suffixMatch(host, RAW_FILE_HOST_SUFFIXES)) return true;
  if (CODE_HOSTS.includes(host) || host === 'www.github.com') return CODE_HOST_FILE_PATH.test(url.pathname);
  const lastSegment = url.pathname.split('/').filter(Boolean).pop() ?? '';
  return FILE_EXTENSION.test(lastSegment) || DOWNLOAD_MARKER.test(url.pathname + url.search);
}

/** Minimum distinct listed URLs on one host before the host itself is listed. */
export const DOMAIN_MIN_URLS = 3;

/** Path segments of a hacked CMS: the site is a victim, not the attacker's host. */
const COMPROMISED_CMS_PATH = /\/(wp-content|wp-includes|wp-admin|administrator|components\/com_|sites\/default\/files)\b/i;

export interface ThreatSelection {
  urlPairs: Array<[number, number]>;
  domainPairs: Array<[number, number]>;
  domains: string[];
  stats: {
    rows: number;
    onlineRows: number;
    skippedByTag: number;
    invalidUrls: number;
    offlineIpUrlsSkipped: number;
    sharedHostPagesSkipped: number;
    urlHashes: number;
    candidateHosts: number;
    domainHashes: number;
    sharedOrPopularHostsSkipped: number;
    ipHostsSkipped: number;
    compromisedCmsHostsSkipped: number;
    offlineOnlyHostsSkipped: number;
  };
}

/**
 * Pick what goes into the table.
 * - Exact URLs: every row with a valid http(s) URL except SKIPPED_TAGS and offline URLs on
 *   IP-literal hosts (dead botnet payload addresses, often reassigned; about 40% of the
 *   remaining rows), and URLs on shared or popular hosts that are pages rather than files
 *   (isFileUrlOnSharedHost). Offline URLs on named hosts are kept: few, and may come back.
 * - Whole hosts: only when the host has at least DOMAIN_MIN_URLS distinct listed URLs, at
 *   least one of them online, is not an IP literal (addresses get reassigned), is not a
 *   shared or popular host, and its URLs do not look like a hacked CMS.
 */
export function selectThreatEntries(rows: UrlhausRow[]): ThreatSelection {
  const urlHashes = new Map<string, [number, number]>();
  const hosts = new Map<string, { urls: Set<string>; online: boolean; cms: number }>();
  let onlineRows = 0;
  let skippedByTag = 0;
  let invalidUrls = 0;
  let offlineIpUrlsSkipped = 0;
  let sharedHostPagesSkipped = 0;

  for (const row of rows) {
    if (row.url_status === 'online') onlineRows++;
    if (row.tags.some(t => SKIPPED_TAGS.includes(t))) { skippedByTag++; continue; }
    const canonical = canonicalizeThreatUrl(row.url);
    const host = threatHostOf(row.url);
    if (!canonical || !host) { invalidUrls++; continue; }
    if (row.url_status !== 'online' && isIpHost(host)) { offlineIpUrlsSkipped++; continue; }
    if (isSharedOrPopularHost(host) && !isFileUrlOnSharedHost(row.url)) { sharedHostPagesSkipped++; continue; }
    if (!urlHashes.has(canonical)) urlHashes.set(canonical, fnv1a64(canonical));
    const entry = hosts.get(host) ?? { urls: new Set<string>(), online: false, cms: 0 };
    if (!entry.urls.has(canonical) && COMPROMISED_CMS_PATH.test(canonical)) entry.cms++;
    entry.urls.add(canonical);
    if (row.url_status === 'online') entry.online = true;
    hosts.set(host, entry);
  }

  const domains: string[] = [];
  let candidateHosts = 0;
  let sharedOrPopularHostsSkipped = 0;
  let ipHostsSkipped = 0;
  let compromisedCmsHostsSkipped = 0;
  let offlineOnlyHostsSkipped = 0;
  for (const [host, entry] of hosts) {
    if (entry.urls.size < DOMAIN_MIN_URLS) continue;
    candidateHosts++;
    if (isSharedOrPopularHost(host)) { sharedOrPopularHostsSkipped++; continue; }
    if (isIpHost(host)) { ipHostsSkipped++; continue; }
    if (entry.cms > 0) { compromisedCmsHostsSkipped++; continue; }
    if (!entry.online) { offlineOnlyHostsSkipped++; continue; }
    domains.push(host);
  }
  domains.sort();

  const urlPairs = [...urlHashes.values()];
  const domainPairs = domains.map(d => fnv1a64(d));
  return {
    urlPairs,
    domainPairs,
    domains,
    stats: {
      rows: rows.length,
      onlineRows,
      skippedByTag,
      invalidUrls,
      offlineIpUrlsSkipped,
      sharedHostPagesSkipped,
      urlHashes: urlPairs.length,
      candidateHosts,
      domainHashes: domainPairs.length,
      sharedOrPopularHostsSkipped,
      ipHostsSkipped,
      compromisedCmsHostsSkipped,
      offlineOnlyHostsSkipped,
    },
  };
}
