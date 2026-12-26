/**
 * HIGH_ORPHAN_RISK called pages "likely orphans" from the links on them, so a small site whose
 * pages are linked only from the navigation had every page reported (rankcli #52, found by the
 * competitive benchmark's clean-control fixture). The site audit now checks the link graph.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { auditSite, type SiteAuditResult } from './site-audit.js';
import { resetCrawlerAccessMemo } from './checks/crawler-access.js';

const TEXT = '<p>We build deploy previews for every pull request, so reviewers see the change running before it ships. Each preview gets its own address and is removed when the branch merges.</p>'.repeat(4);
const page = (base: string, path: string, title: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>${title}</title><meta name="description" content="${title}: deploy previews for every pull request, for teams that review changes before shipping.">
<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="canonical" href="${base}${path}"></head>
<body><header><nav><a href="/">Home</a> <a href="/pricing">Pricing</a> <a href="/about">About</a> <a href="/docs/getting-started">Docs</a></nav></header>
<main><h1>${title}</h1>${TEXT}</main></body></html>`;

let server: Server;
let base: string;
let result: SiteAuditResult;

beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  resetCrawlerAccessMemo();
  server = createServer((req, res) => {
    const path = (req.url || '/').split('?')[0];
    const titles: Record<string, string> = { '/': 'Example Co', '/pricing': 'Example Co pricing', '/about': 'About Example Co' };
    if (path === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end('User-agent: *\nAllow: /\n');
    }
    if (!titles[path]) {
      res.writeHead(404, { 'content-type': 'text/html' });
      return res.end('not found');
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(req.method === 'HEAD' ? undefined : page(base, path, titles[path]));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const audited = await auditSite({ url: `${base}/`, maxPages: 4, checksLimit: 280 });
  if (!audited) throw new Error('the site could not be audited');
  result = audited;
}, 120_000);

afterAll(async () => {
  vi.restoreAllMocks();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('HIGH_ORPHAN_RISK on a site linked through its navigation (rankcli #52)', () => {
  it('audits the three pages and the broken link', () => {
    // The nav also links to a page that answers 404: it is audited, has no links to report,
    // and used to switch the link graph (and with it this fix) off.
    expect(result.pagesAudited).toBe(4);
  });

  it('does not call a page that every other page links to a likely orphan', () => {
    expect(result.issues.filter((i) => i.code === 'HIGH_ORPHAN_RISK')).toEqual([]);
  });
});
