/**
 * example.com, audited end to end. It is the sample site in RankCLI's ChatGPT app, and on
 * 2026-12-20 its first audit there called it client-side rendered. It is 25 words of static HTML
 * with one analytics script. A short page is reported as thin, not as JavaScript-rendered, and
 * the "too little text to measure" cases are not reported as measurements.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { auditSite, type SiteAuditResult } from './site-audit.js';
import { resetCrawlerAccessMemo } from './checks/crawler-access.js';

// example.com as served on 2026-12-20.
const EXAMPLE_COM = '<!doctype html><html lang=en><head><meta charset=utf-8><link rel=icon href=data:,><meta name=viewport content="width=device-width,initial-scale=1"><title>Example Domain</title><style>html{color-scheme:light dark;background:light-dark(#eee,#222)}body{font:16px/1.6 system-ui,sans-serif;max-width:26em;margin:auto;padding:25vh 2em 2em;text-align:center}</style></head><body><p>This domain is for use in documentation examples without needing permission. This is not a service; avoid relying on it for testing and monitoring purposes.</p><script src=/s.js></script></body></html>';

let server: Server;
let result: SiteAuditResult;

beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  resetCrawlerAccessMemo();
  server = createServer((req, res) => {
    const path = (req.url || '/').split('?')[0];
    const [status, type, body] = path === '/'
      ? [200, 'text/html; charset=utf-8', EXAMPLE_COM]
      : path === '/s.js' ? [200, 'text/javascript', ''] : [404, 'text/plain', 'not found'];
    res.writeHead(status, { 'content-type': type });
    res.end(req.method === 'HEAD' ? undefined : body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const audited = await auditSite({ url: `${base}/`, maxPages: 1, checksLimit: 280 });
  if (!audited) throw new Error('the example.com fixture could not be audited');
  result = audited;
}, 120_000);

afterAll(async () => {
  vi.restoreAllMocks();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('a short static page (example.com)', () => {
  const codes = () => result.issues.map((i) => i.code);

  it('is not reported as rendered by JavaScript', () => {
    for (const code of ['CLIENT_SIDE_RENDERING', 'EMPTY_BODY_CONTENT', 'HIGH_JS_RENDERING_RATIO', 'AI_LOW_HTML_READABILITY']) {
      expect(codes()).not.toContain(code);
    }
  });

  it('gets no vocabulary findings from text too short to measure', () => {
    expect(codes()).not.toContain('LOW_CONTENT_ENTROPY');
    expect(codes()).not.toContain('HIGH_CONTENT_REPETITION');
  });

  it('is still reported for what is true of it', () => {
    expect(codes()).toEqual(expect.arrayContaining(['THIN_CONTENT', 'H1_MISSING', 'NO_INTERNAL_LINKS']));
  });
});
