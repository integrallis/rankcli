// Facts about the project on disk that decide whether a head fix is safe to write.
//
// Each of these answers a question a generated fix got wrong on a real React + Vite app:
// is index.html a shell that serves every route (then a canonical in it marks every route a
// duplicate of the homepage), which routes does the router declare (a sitemap with only the
// homepage hides the rest), does the image a tag points at exist (an og:image that 404s
// breaks every share card), and is a package a generated file imports installed (a
// component importing react-helmet-async without it does not compile).

import { existsSync, readFileSync, readdirSync, statSync } from 'fs';
import { join, posix } from 'path';

export function readPackageDeps(cwd: string): Record<string, string> | null {
  const pkgPath = join(cwd, 'package.json');
  if (!existsSync(pkgPath)) return null;
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as Record<string, Record<string, string> | undefined>;
    return {
      ...pkg.peerDependencies,
      ...pkg.optionalDependencies,
      ...pkg.devDependencies,
      ...pkg.dependencies,
    };
  } catch {
    return null;
  }
}

function readScripts(cwd: string): string {
  try {
    const pkg = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf-8')) as { scripts?: Record<string, string> };
    return Object.values(pkg.scripts ?? {}).join('\n');
  } catch {
    return '';
  }
}

/** Packages that write one HTML file per route at build time. */
const PRERENDER_PACKAGES = [
  'vite-plugin-prerender',
  'vite-plugin-ssr',
  'vike',
  'vite-ssg',
  'vite-react-ssg',
  'vite-plugin-react-ssg',
  'react-snap',
  'react-snapshot',
  'prerender-spa-plugin',
  '@prerenderer/rollup-plugin',
  '@prerenderer/webpack-plugin',
  '@prerenderer/prerenderer',
  'vite-prerender-plugin',
  '@tanstack/react-start',
  '@react-router/dev',
];

/** The build-time prerender the project uses, or null. */
export function prerenderTool(cwd: string): string | null {
  const deps = readPackageDeps(cwd) ?? {};
  const dep = PRERENDER_PACKAGES.find((name) => name in deps);
  if (dep) return dep;
  const scripts = readScripts(cwd);
  const m = scripts.match(/\b(react-snap|prerender|vite-ssg|ssg)\b/i);
  return m ? m[1] : null;
}

/**
 * Where files served at the site root live, relative to the project: public/ when it
 * exists, or for a bundler that copies public/; '' for a site served as-is.
 */
export function servedDirFor(cwd: string, htmlPath: string): string {
  if (existsSync(join(cwd, 'public'))) return 'public/';
  if (htmlPath.startsWith('public/')) return 'public/';
  const deps = readPackageDeps(cwd);
  if (!deps) return '';
  return 'public/';
}

const SOCIAL_IMAGE_NAMES = [
  'og-image.png', 'og-image.jpg', 'og-image.jpeg', 'og-image.webp',
  'og.png', 'og.jpg', 'og.jpeg', 'og.webp',
  'opengraph-image.png', 'opengraph-image.jpg', 'opengraph-image.jpeg',
  'social-card.png', 'social-card.jpg', 'social.png', 'social.jpg',
  'share.png', 'share.jpg', 'twitter-image.png', 'twitter-image.jpg', 'twitter-card.png',
];

export type FetchLike = (url: string, init?: { method?: string; signal?: AbortSignal; redirect?: 'follow' }) => Promise<{
  ok: boolean;
  headers: { get(name: string): string | null };
}>;

async function answersWithImage(url: string, fetchImpl: FetchLike): Promise<boolean> {
  for (const method of ['HEAD', 'GET']) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetchImpl(url, { method, signal: controller.signal, redirect: 'follow' });
      // An SPA catch-all answers 200 with index.html for any path, so the type has to say image.
      if (res.ok && /^image\//i.test(res.headers.get('content-type') ?? '')) return true;
      if (res.ok) return false;
    } catch {
      // try GET, then give up
    } finally {
      clearTimeout(timer);
    }
  }
  return false;
}

/**
 * An absolute URL for a share image that really exists: a conventional file in the served
 * directory, or one the live site answers with an image. Null when there is none.
 */
export async function findSocialImage(
  cwd: string,
  servedDir: string,
  siteUrl: string | undefined,
  fetchImpl: FetchLike | null,
): Promise<{ url: string; source: 'repo' | 'live' } | null> {
  let origin: string | null = null;
  try {
    origin = siteUrl ? new URL(siteUrl).origin : null;
  } catch {
    origin = null;
  }
  if (!origin) return null;
  for (const name of SOCIAL_IMAGE_NAMES) {
    if (existsSync(join(cwd, servedDir, name))) return { url: `${origin}/${name}`, source: 'repo' };
  }
  if (!fetchImpl) return null;
  for (const name of SOCIAL_IMAGE_NAMES.slice(0, 2)) {
    if (await answersWithImage(`${origin}/${name}`, fetchImpl)) return { url: `${origin}/${name}`, source: 'live' };
  }
  return null;
}

/** Make a share-image reference absolute; social crawlers ignore relative ones. */
export function absoluteUrl(value: string, siteUrl: string | undefined): string | null {
  try {
    return new URL(value, siteUrl).toString();
  } catch {
    return null;
  }
}

const BUILTINS = new Set(['fs', 'path', 'os', 'url', 'util', 'crypto', 'events', 'stream', 'http', 'https', 'child_process', 'module', 'process', 'buffer', 'assert', 'zlib', 'readline', 'net', 'tls', 'dns', 'worker_threads']);

/** Bare package names a source file imports that package.json does not list. */
export function missingImports(code: string, deps: Record<string, string> | null): string[] {
  const missing = new Set<string>();
  const specifiers = [
    ...code.matchAll(/\bfrom\s+["']([^"']+)["']/g),
    ...code.matchAll(/^\s*import\s+["']([^"']+)["']/gm),
  ].map((m) => m[1]);
  for (const spec of specifiers) {
    if (/^(\.|\/|~\/|@\/|#|virtual:|\$|node:)/.test(spec) || BUILTINS.has(spec.split('/')[0])) continue;
    const parts = spec.split('/');
    const name = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
    if (!deps || !(name in deps)) missing.add(name);
  }
  return [...missing];
}

// ---------------------------------------------------------------------------------------
// Routes declared in a react-router (or similar) config
// ---------------------------------------------------------------------------------------

/** Path segments that mean a page is private, a login or signup step, or part of another flow; none belong in a sitemap. */
const PRIVATE_SEGMENT = /^(auth|oauth|callback|sso|login|log-in|signin|sign-in|signup|sign-up|register|dashboard|account|accounts|settings|preferences|admin|editor|edit|new|checkout|billing|payment|payments|cart|logout|log-out|signout|sign-out|forgot-password|reset-password|password-reset|verify|verify-email|confirm|confirm-email|profile|me|my|inbox|messages|notifications|onboarding|invite|invites|internal|preview|draft|drafts|api|success|cancel)$/i;

/** An element that guards its children behind a login, or redirects. */
const GUARD_ELEMENT = /\b(Protected|Private|RequireAuth|RequiresAuth|AuthGuard|AuthRoute|Authenticated|RequireUser|SignedIn|AdminRoute|Navigate|Redirect)\w*/;

const SOURCE_FILE = /\.(tsx|jsx|ts|js)$/;
const MAX_FILES = 2000;

function listSourceFiles(dir: string, out: string[] = []): string[] {
  if (out.length >= MAX_FILES || !existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry.startsWith('.') || entry === 'dist' || entry === 'build') continue;
    const full = join(dir, entry);
    let isDir = false;
    try {
      isDir = statSync(full).isDirectory();
    } catch {
      continue;
    }
    if (isDir) listSourceFiles(full, out);
    else if (SOURCE_FILE.test(entry) && !/\.(test|spec|stories)\./.test(entry)) out.push(full);
    if (out.length >= MAX_FILES) break;
  }
  return out;
}

/** The text of a JSX tag starting at `start` ('<'), honoring braces and quotes. */
function readTag(source: string, start: number): string | null {
  let depth = 0;
  let quote: string | null = null;
  for (let i = start + 1; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === quote && source[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if (ch === '{') depth++;
    else if (ch === '}') depth--;
    else if (ch === '>' && depth === 0) return source.slice(start, i + 1);
  }
  return null;
}

function joinRoute(parent: string, child: string): string {
  if (child.startsWith('/')) return child;
  return posix.join(parent || '/', child);
}

function routePath(tag: string): string | null {
  const m = tag.match(/\bpath\s*=\s*(?:\{\s*)?["'`]([^"'`]*)["'`]/);
  return m ? m[1] : null;
}

function isPublicStatic(path: string): boolean {
  if (path.includes(':') || path.includes('*') || path.includes('?') || path.includes('(')) return false;
  return !path.split('/').filter(Boolean).some((segment) => PRIVATE_SEGMENT.test(segment));
}

function routesFromJsx(source: string): string[] {
  const found: string[] = [];
  const stack: { path: string; guarded: boolean }[] = [];
  const re = /<\/?Route\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    if (m[0].startsWith('</')) {
      stack.pop();
      continue;
    }
    const tag = readTag(source, m.index);
    if (!tag) break;
    re.lastIndex = m.index + tag.length;
    const parent = stack[stack.length - 1] ?? { path: '/', guarded: false };
    const own = routePath(tag);
    const path = own === null ? parent.path : joinRoute(parent.path, own);
    const guarded = parent.guarded || GUARD_ELEMENT.test(tag.match(/\belement\s*=\s*\{([\s\S]*)\}/)?.[1] ?? '');
    const isIndex = /\sindex(?=[\s/>]|=\{?\s*true)/.test(tag.replace(/\belement\s*=\s*\{[\s\S]*\}/, ''));
    if ((own !== null || isIndex) && !guarded) found.push(path);
    if (!tag.endsWith('/>')) stack.push({ path, guarded });
  }
  return found;
}

function routesFromObjects(source: string): string[] {
  if (!/create(Browser|Hash|Memory)Router|useRoutes|RouteObject/.test(source)) return [];
  return [...source.matchAll(/\bpath\s*:\s*["'`](\/[^"'`]*)["'`]/g)].map((m) => m[1]);
}

/**
 * Public, static routes the app's router declares: no `:param`, no `*`, nothing behind a
 * login guard, no auth, account, dashboard, editor or checkout pages. '/' is always first.
 */
export function discoverStaticRoutes(cwd: string): string[] {
  const routes = new Set<string>(['/']);
  for (const file of listSourceFiles(join(cwd, 'src'))) {
    let source: string;
    try {
      source = readFileSync(file, 'utf-8');
    } catch {
      continue;
    }
    if (!/react-router|<Route\b|createBrowserRouter/.test(source)) continue;
    for (const path of [...routesFromJsx(source), ...routesFromObjects(source)]) {
      const clean = path.length > 1 ? path.replace(/\/+$/, '') : path;
      if (isPublicStatic(clean)) routes.add(clean || '/');
    }
  }
  return [...routes];
}
