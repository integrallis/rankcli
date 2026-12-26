/**
 * A site whose host answers every unknown path with the app shell and 200 (rankcli #45). The
 * probe is one request per audit, for a path that cannot exist.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { catchAllSoft404 } from './site-audit.js';

const SHELL = '<!doctype html><html lang="en"><head><title>App</title></head><body><div id="root"></div><script type="module" src="/assets/index.js"></script></body></html>';

type Handler = (path: string, res: import('node:http').ServerResponse) => void;

const handlers: Record<string, Handler> = {
  'catch-all': (_p, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(SHELL);
  },
  'noindex-fallback': (p, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(p === '/' ? SHELL : '<!doctype html><html><head><meta name="robots" content="noindex"></head><body>Not found</body></html>');
  },
  'json-api': (_p, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  },
  'redirect-to-404': (p, res) => {
    if (p === '/' || p === '/gone') {
      res.writeHead(p === '/' ? 200 : 404, { 'content-type': 'text/html' });
      return res.end(p === '/' ? SHELL : 'Not found');
    }
    res.writeHead(302, { location: '/gone' });
    res.end();
  },
  'real-404': (p, res) => {
    res.writeHead(p === '/' ? 200 : 404, { 'content-type': 'text/html' });
    res.end(p === '/' ? SHELL : '<!doctype html><html><head><title>Not found</title></head><body><h1>Not found</h1></body></html>');
  },
};

const servers: Server[] = [];
const base: Record<string, string> = {};

beforeAll(async () => {
  for (const [name, handle] of Object.entries(handlers)) {
    const server = createServer((req, res) => handle((req.url || '/').split('?')[0], res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    servers.push(server);
    base[name] = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
});

afterAll(async () => {
  await Promise.all(servers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
});

describe('catchAllSoft404', () => {
  it('reports a host that serves the app shell with 200 for a made-up URL', async () => {
    const issue = await catchAllSoft404(`${base['catch-all']}/`);
    expect(issue?.code).toBe('SOFT_404_CATCH_ALL');
    expect(issue?.severity).toBe('warning');
    expect(issue?.affectedUrls).toEqual([`${base['catch-all']}/`]);
    expect(String(issue?.details?.probeUrl)).toMatch(/\/__rankcli_soft404_/);
  });

  it('keeps the port of the audited origin', async () => {
    const issue = await catchAllSoft404(`${base['catch-all']}/`);
    expect(new URL(String(issue?.details?.probeUrl)).port).toBe(new URL(base['catch-all']).port);
  });

  it('is quiet when unknown paths answer 404', async () => {
    expect(await catchAllSoft404(`${base['real-404']}/`)).toBeNull();
  });

  it('is quiet when the fallback page asks not to be indexed', async () => {
    expect(await catchAllSoft404(`${base['noindex-fallback']}/`)).toBeNull();
  });

  it('is quiet when the 200 is not an HTML page', async () => {
    expect(await catchAllSoft404(`${base['json-api']}/`)).toBeNull();
  });

  it('follows a redirect to a real 404', async () => {
    expect(await catchAllSoft404(`${base['redirect-to-404']}/`)).toBeNull();
  });
});
