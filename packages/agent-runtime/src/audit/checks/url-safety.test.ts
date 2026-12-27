import { describe, it, expect, afterEach, beforeAll, afterAll, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { analyzeUrlSafety, collectOutboundLinks, urlSafetyDatabase } from './url-safety.js';
import {
  canonicalizeThreatUrl,
  decodeHashTable,
  encodeHashTable,
  fnv1a64,
  fnv1a64Hex,
  hashTableHas,
  isFileUrlOnSharedHost,
  isSharedOrPopularHost,
  parseUrlhausCsv,
  selectThreatEntries,
} from './threat-hash.js';
import { THREAT_HOST_HASHES, THREAT_URL_HASHES } from './threat-data.generated.js';
import { runFullAudit } from '../engine.js';

const THREAT_CODES = ['URL_SAFETY_KNOWN_THREAT', 'URL_SAFETY_EXTERNAL_THREAT'];

/** Links a normal developer site has. None of them may ever be reported as malware. */
const ORDINARY_LINKS = [
  'https://github.com/',
  'https://github.com/integrallis/rankcli',
  'https://github.com/vitejs/vite/releases/download/v5.0.0/vite.tgz',
  'https://raw.githubusercontent.com/vitejs/vite/main/README.md',
  'https://raw.githubusercontent.com/integrallis/rankcli/main/package.json',
  'https://gist.github.com/someone/abc123',
  'https://google.com/',
  'https://www.google.com/search?q=rankcli',
  'https://drive.google.com/file/d/1abcDEF/view',
  'https://docs.google.com/document/d/1abc/edit',
  'https://www.npmjs.com/package/@rankcli/cli',
  'https://registry.npmjs.org/react',
  'https://www.dropbox.com/s/abc/file.pdf?dl=0',
  'https://cdn.discordapp.com/attachments/1/2/image.png',
  'https://discord.gg/invite',
  'https://gitlab.com/gitlab-org/gitlab',
  'https://bitbucket.org/atlassian/python-bitbucket',
  'https://pastebin.com/raw/abcd1234',
  'https://onedrive.live.com/?id=abc',
  'https://myapp.web.app/',
  'https://myapp.pages.dev/',
  'https://myapp.vercel.app/',
  'https://x.com/rankcli',
  'https://twitter.com/rankcli',
  'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  'https://en.wikipedia.org/wiki/Search_engine_optimization',
  'https://stackoverflow.com/questions/1',
  'https://bit.ly/abc',
  'https://cdn.jsdelivr.net/npm/mermaid@10/dist/mermaid.min.js',
  'https://unpkg.com/react@18/umd/react.production.min.js',
  'https://fonts.googleapis.com/css2?family=Inter',
  'https://www.linkedin.com/company/integrallis',
  'https://medium.com/@someone/post',
  'https://dev.to/someone/post',
  'https://news.ycombinator.com/item?id=1',
  'https://supabase.com/docs',
  'https://animerm.ai/',
  'https://github.com/vitejs/vite/blob/main/README.md',
  'https://www.npmjs.com/package/chart.js',
  // Ordinary pages URLhaus listed by mistake (export of 2026-12-27): they must never match.
  'https://github.com/janl/mustache.js',
  'http://github.com/janl/mustache.js',
  'https://github.com/rustdesk/rustdesk',
  'https://github.com/d2lang/d2',
  'https://github.com/hrydgard/ppsspp',
  'https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-copilot-overview',
];

/** FNV-1a 64 the slow, obviously-correct way. */
function fnv64BigInt(str: string): string {
  let h = 0xcbf29ce484222325n;
  for (const b of new TextEncoder().encode(str)) {
    h ^= BigInt(b);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, '0');
}

const csvRow = (id: number, url: string, status = 'online', tags = 'elf,mirai') =>
  `"${id}","2026-12-20 10:00:00","${url}","${status}","","malware_download","${tags}","https://urlhaus.abuse.ch/url/${id}/","reporter"`;

afterEach(() => {
  urlSafetyDatabase.clear();
  urlSafetyDatabase.restoreBundled();
});

describe('hashing', () => {
  it('FNV-1a 64 matches a BigInt reference', () => {
    for (const s of ['', 'a', 'foobar', 'evil.example/payload.exe?x=1', 'ünïcode.example/ß', 'x'.repeat(5000)]) {
      expect(fnv1a64Hex(s)).toBe(fnv64BigInt(s));
    }
    // Published FNV-1a 64 test vectors.
    expect(fnv1a64Hex('a')).toBe('af63dc4c8601ec8c');
    expect(fnv1a64Hex('foobar')).toBe('85944171f73967e8');
  });

  it('canonical form drops scheme, fragment and default port, keeps path case and query', () => {
    expect(canonicalizeThreatUrl('HTTP://Evil.Example:80//a//B.exe?x=1#frag')).toBe('evil.example/a/B.exe?x=1');
    expect(canonicalizeThreatUrl('https://evil.example:8443/')).toBe('evil.example:8443/');
    expect(canonicalizeThreatUrl('mailto:a@b.c')).toBeNull();
    expect(canonicalizeThreatUrl('not a url')).toBeNull();
  });

  it('table round-trips and binary search finds exactly the members', () => {
    const pairs = ['a', 'b', 'c', 'd', 'e'].map(s => fnv1a64(s));
    const table = decodeHashTable(encodeHashTable([...pairs, pairs[0]]));
    expect(table.length).toBe(10);
    for (const [hi, lo] of pairs) expect(hashTableHas(table, hi, lo)).toBe(true);
    const [hi, lo] = fnv1a64('f');
    expect(hashTableHas(table, hi, lo)).toBe(false);
  });
});

describe('bundled URLhaus table', () => {
  it('is loaded and sorted', () => {
    const urls = decodeHashTable(THREAT_URL_HASHES);
    expect(urls.length / 2).toBeGreaterThan(1000);
    for (let i = 2; i < urls.length; i += 2) {
      expect(urls[i - 2] < urls[i] || (urls[i - 2] === urls[i] && urls[i - 1] < urls[i + 1])).toBe(true);
    }
    expect(urlSafetyDatabase.isPopulated()).toBe(true);
    expect(urlSafetyDatabase.getStats().sources[0]).toMatch(/urlhaus/);
  });

  it('lists no shared or popular host at host level', () => {
    const hosts = decodeHashTable(THREAT_HOST_HASHES);
    for (const link of ORDINARY_LINKS) {
      const host = new URL(link).hostname;
      const [hi, lo] = fnv1a64(host);
      expect(hashTableHas(hosts, hi, lo), host).toBe(false);
    }
  });

  it('reports none of the ordinary links a site has (false-positive guard)', () => {
    const { issues, data } = analyzeUrlSafety('https://example-plumbing.com/', ORDINARY_LINKS);
    expect(data.matchedUrls).toEqual([]);
    expect(issues.filter(i => THREAT_CODES.includes(i.code))).toEqual([]);
    // The noisy heuristics stay off for third-party links.
    expect(issues.map(i => i.code)).not.toContain('URL_SAFETY_SUSPICIOUS_EXTERNAL');
    expect(issues.map(i => i.code)).not.toContain('URL_SAFETY_SHORTENERS');
  });
});

describe('selection rules', () => {
  const rows = parseUrlhausCsv([
    '# comment',
    '# id,dateadded,url,url_status,last_online,threat,tags,urlhaus_link,reporter',
    // A malware host: three distinct URLs, online.
    csvRow(1, 'http://evil-loader.example/a.exe'),
    csvRow(2, 'http://evil-loader.example/b.exe'),
    csvRow(3, 'https://evil-loader.example/c.exe', 'offline'),
    // Shared platforms with many listed URLs: never listed as a host.
    ...[1, 2, 3, 4, 5].map(n => csvRow(10 + n, `https://raw.githubusercontent.com/bad${n}/x/main/p.exe`)),
    ...[1, 2, 3].map(n => csvRow(20 + n, `https://drive.google.com/uc?id=bad${n}`)),
    ...[1, 2, 3].map(n => csvRow(30 + n, `https://someone.web.app/bad${n}.zip`)),
    // An IP host: URLs kept while online, never the host.
    ...[1, 2, 3].map(n => csvRow(40 + n, `http://203.0.113.9:8080/bin${n}`)),
    csvRow(44, 'http://198.51.100.7/dead', 'offline'),
    // A hacked WordPress site: URLs only.
    ...[1, 2, 3].map(n => csvRow(50 + n, `https://small-bakery.example/wp-content/uploads/x${n}.zip`)),
    // Offline-only host.
    ...[1, 2, 3].map(n => csvRow(60 + n, `http://gone.example/p${n}`, 'offline')),
    // A compromised developer repository campaign: skipped.
    csvRow(70, 'https://raw.githubusercontent.com/victim/app/refs/heads/main/vite.config.js', 'online', 'DEVPOPPER,github,js'),
    // Pages on shared hosts listed by mistake: dropped. Files on them: kept.
    csvRow(90, 'http://github.com/janl/mustache.js'),
    csvRow(91, 'https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-copilot-overview', 'offline'),
    csvRow(92, 'https://github.com/attacker/client/releases/latest/download/client.jar'),
    // A quoted field with commas and an escaped quote.
    '"80","2026-12-20 10:00:00","http://weird.example/a?b=1,2&c=""q""","online","","malware_download","js,zip","x","y"',
  ].join('\r\n'));

  it('parses quoted CSV fields', () => {
    expect(rows.find(r => r.id === '80')?.url).toBe('http://weird.example/a?b=1,2&c="q"');
    expect(rows.find(r => r.id === '80')?.tags).toEqual(['js', 'zip']);
  });

  it('lists only the malware host at host level', () => {
    const s = selectThreatEntries(rows);
    expect(s.domains).toEqual(['evil-loader.example']);
    expect(s.stats.skippedByTag).toBe(1);
    expect(s.stats.offlineIpUrlsSkipped).toBe(1);
    expect(s.stats.sharedOrPopularHostsSkipped).toBe(3);
    expect(s.stats.ipHostsSkipped).toBe(1);
    expect(s.stats.compromisedCmsHostsSkipped).toBe(1);
    expect(s.stats.offlineOnlyHostsSkipped).toBe(1);
    expect(s.stats.sharedHostPagesSkipped).toBe(2);
  });

  it('keeps files on shared hosts and drops pages', () => {
    for (const u of [
      'https://github.com/a/b/releases/download/v1/x.exe', 'https://github.com/a/b/releases/latest/download/x.jar',
      'https://github.com/a/b/raw/refs/heads/main/x.zip', 'https://gitlab.com/a/b/-/raw/main/Loader.exe',
      'https://raw.githubusercontent.com/a/b/main/anything', 'https://drive.google.com/uc?export=download&id=1abc',
      'https://www.dropbox.com/scl/fi/x/Setup.exe?dl=1', 'https://cdn.discordapp.com/attachments/1/2/a.zip',
      'https://x.pages.dev/app.apk', 'https://www.mediafire.com/file/abc/x.jar/file',
    ]) expect(isFileUrlOnSharedHost(u), u).toBe(true);
    for (const u of [
      'https://github.com/janl/mustache.js', 'https://github.com/rustdesk/rustdesk', 'https://github.com/a/b/blob/main/x.exe',
      'https://docs.github.com/en/copilot/how-tos/x', 'https://www.npmjs.com/package/chart.js',
      'https://www.youtube.com/watch?v=abc', 'https://myproject.vercel.app/', 'https://web.archive.org/web/2020/https://example.com',
    ]) expect(isFileUrlOnSharedHost(u), u).toBe(false);
  });

  it('the shared-host list covers the platforms URLhaus lists most', () => {
    for (const h of ['raw.githubusercontent.com', 'github.com', 'release-assets.githubusercontent.com', 'drive.google.com',
      'www.dropbox.com', 'cdn.discordapp.com', 'bitbucket.org', 'gitlab.com', 'pastebin.com', 'onedrive.live.com',
      'x.firebaseapp.com', 'x.web.app', 'x.pages.dev', 'x.surge.sh', '35.194.164.222.bc.googleusercontent.com']) {
      expect(isSharedOrPopularHost(h), h).toBe(true);
    }
    expect(isSharedOrPopularHost('evil-loader.example')).toBe(false);
    expect(isSharedOrPopularHost('notgithub.com')).toBe(false);
  });
});

describe('matching with a fixture database', () => {
  const fixture = [
    csvRow(1, 'http://evil-loader.example/a.exe'),
    csvRow(2, 'http://evil-loader.example/b.exe'),
    csvRow(3, 'http://evil-loader.example/c.exe'),
    csvRow(4, 'https://raw.githubusercontent.com/attacker/tool/main/stealer.exe'),
    csvRow(5, 'https://raw.githubusercontent.com/attacker/tool/main/stealer2.exe'),
    csvRow(6, 'https://raw.githubusercontent.com/attacker/tool/main/stealer3.exe'),
    csvRow(7, 'https://drive.google.com/uc?id=MALWARE123&export=download'),
  ].join('\n');

  it('flags exact URLs on any host, whatever the scheme, and whole malware hosts', () => {
    urlSafetyDatabase.clear();
    expect(urlSafetyDatabase.loadFromUrlhausCsv(fixture)).toBe(7);
    const links = [
      'https://raw.githubusercontent.com/attacker/tool/main/stealer.exe',
      'https://drive.google.com/uc?id=MALWARE123&export=download',
      'https://evil-loader.example/a.exe',
      'https://cdn.evil-loader.example/other.zip',
      ...ORDINARY_LINKS,
    ];
    const { issues, data } = analyzeUrlSafety('https://example-plumbing.com/', links);
    expect(data.matchedUrls.map(m => [m.url, m.matchType])).toEqual([
      ['https://raw.githubusercontent.com/attacker/tool/main/stealer.exe', 'exact'],
      ['https://drive.google.com/uc?id=MALWARE123&export=download', 'exact'],
      ['https://evil-loader.example/a.exe', 'exact'],
      ['https://cdn.evil-loader.example/other.zip', 'domain'],
    ]);
    const external = issues.find(i => i.code === 'URL_SAFETY_EXTERNAL_THREAT');
    expect(external?.severity).toBe('error');
    expect(external?.affectedUrls).toHaveLength(4);
    expect(issues.find(i => i.code === 'URL_SAFETY_KNOWN_THREAT')).toBeUndefined();
  });

  it('flags the audited site when its own URL is listed', () => {
    urlSafetyDatabase.clear();
    urlSafetyDatabase.loadFromUrlhausCsv(fixture);
    const { issues } = analyzeUrlSafety('https://evil-loader.example/');
    expect(issues.find(i => i.code === 'URL_SAFETY_KNOWN_THREAT')?.details?.matchType).toBe('domain');
  });

  it('never matches a shared host as a whole, even when told to', () => {
    urlSafetyDatabase.clear();
    urlSafetyDatabase.addDomains(['github.com', 'raw.githubusercontent.com', 'drive.google.com']);
    expect(analyzeUrlSafety('https://example-plumbing.com/', ORDINARY_LINKS).data.matchedUrls).toEqual([]);
  });

  it('loads 64-bit and legacy 32-bit hash prefixes', () => {
    urlSafetyDatabase.clear();
    const added = urlSafetyDatabase.loadHashPrefixes([
      { hash_prefix: fnv1a64Hex('evil.example/x.exe'), hash_type: 'url' },
      { hash_prefix: fnv1a64Hex('bad-host.example'), hash_type: 'domain' },
      // Legacy FNV-1a 32 of "http://old.example/y.exe"
      { hash_prefix: (() => { let h = 0x811c9dc5; for (const c of 'http://old.example/y.exe') { h ^= c.charCodeAt(0); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(16).padStart(8, '0'); })(), hash_type: 'url' },
      { hash_prefix: 'not-hex', hash_type: 'url' },
    ]);
    expect(added).toBe(3);
    const { data } = analyzeUrlSafety('https://example-plumbing.com/', [
      'http://evil.example/x.exe', 'https://a.bad-host.example/', 'http://old.example/y.exe', 'https://old.example/y.exe',
    ]);
    expect(data.matchedUrls.map(m => m.url)).toEqual(['http://evil.example/x.exe', 'https://a.bad-host.example/', 'http://old.example/y.exe']);
  });
});

describe('collectOutboundLinks', () => {
  it('resolves, dedupes, skips the page host and non-http links, and caps', () => {
    const html = `<a href="https://github.com/a">x</a><a href="https://github.com/a#readme">dup</a>
      <a href="/internal">i</a><a href="https://site.example/self">self</a><a href="mailto:a@b.c">m</a>
      <a href="javascript:void(0)">j</a><a href="//cdn.other.example/x.js">p</a>
      <iframe src="https://www.youtube.com/embed/1"></iframe><script src="https://unpkg.com/react"></script>
      <area href="http://map.example/">`;
    expect(collectOutboundLinks(html, 'https://site.example/page')).toEqual([
      'https://github.com/a', 'https://cdn.other.example/x.js', 'http://map.example/',
      'https://www.youtube.com/embed/1', 'https://unpkg.com/react',
    ]);
    const many = Array.from({ length: 700 }, (_, i) => `<a href="https://l${i}.example/">l</a>`).join('');
    expect(collectOutboundLinks(many, 'https://site.example/')).toHaveLength(500);
  });
});

describe('runFullAudit checks the page\'s links', () => {
  let server: Server;
  let base: string;
  const page = (links: string[]) => `<!doctype html><html lang="en"><head><title>A perfectly reasonable page title for tests</title>
<meta name="description" content="A description that is long enough to satisfy the description length check in the audit engine.">
<meta name="viewport" content="width=device-width, initial-scale=1"></head><body><h1>Hello</h1>
<p>${'Some words here. '.repeat(40)}</p>${links.map(l => `<a href="${l}">link</a>`).join(' ')}</body></html>`;

  beforeAll(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const routes: Record<string, string> = {
      '/': page(ORDINARY_LINKS),
      '/bad': page(['https://github.com/', 'http://evil-loader.example/a.exe']),
    };
    server = createServer((req, res) => {
      const path = (req.url || '/').split('?')[0];
      const body = routes[path];
      res.writeHead(body ? 200 : 404, { 'content-type': path.endsWith('.txt') ? 'text/plain' : 'text/html' });
      res.end(req.method === 'HEAD' ? undefined : (body ?? 'not found'));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it('a page of ordinary links gets no malware finding', async () => {
    const report = await runFullAudit({ url: `${base}/`, checksLimit: 50 });
    // (URL_SAFETY_SUSPICIOUS_DOMAIN is expected: the fixture is served from an IP address.)
    const codes = report.issues.map(i => i.code);
    for (const code of [...THREAT_CODES, 'URL_SAFETY_SUSPICIOUS_EXTERNAL', 'URL_SAFETY_SHORTENERS']) expect(codes).not.toContain(code);
  }, 60_000);

  it('a link to a listed URL is reported', async () => {
    urlSafetyDatabase.addUrls(['http://evil-loader.example/a.exe']);
    const report = await runFullAudit({ url: `${base}/bad`, checksLimit: 50 });
    const issue = report.issues.find(i => i.code === 'URL_SAFETY_EXTERNAL_THREAT');
    expect(issue?.affectedUrls).toEqual(['http://evil-loader.example/a.exe']);
  }, 60_000);
});
