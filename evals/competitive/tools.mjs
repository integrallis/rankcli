// How each tool is run and how its report is reduced to one shape:
//   { code, severity: 'error' | 'warning' | 'notice', paths: string[], message, fix }
// `paths` are pathnames on the audited origin (or full URLs for other origins).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = join(HERE, '..', '..');
const BIN = join(HERE, 'tools', 'node_modules', '.bin');
const SCRATCH_HOME = join(HERE, '.home'); // tools keep databases and config under $HOME
export const SQUIRREL = process.env.SQUIRREL_BIN || join(HERE, '.bin', 'squirrel');
export const RANKCLI = process.env.RANKCLI_BIN || join(REPO, 'packages', 'cli', 'dist', 'index.js');

function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const pw = join(process.env.HOME || '', '.cache', 'ms-playwright');
  for (const v of ['chromium-1259', 'chromium-1255', 'chromium-1234', 'chromium-1228']) {
    const p = join(pw, v, 'chrome-linux64', 'chrome');
    if (existsSync(p)) return p;
  }
  return undefined;
}

export function run(cmd, args, { timeoutMs = 300_000, env = {}, cwd } = {}) {
  return new Promise((resolve) => {
    const home = join(SCRATCH_HOME, env.TOOL_HOME || 'default');
    mkdirSync(home, { recursive: true });
    const child = spawn(cmd, args, {
      cwd: cwd || home,
      env: { ...process.env, HOME: home, DO_NOT_TRACK: '1', NO_COLOR: '1', CI: '1', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

const pathOf = (u, origin) => {
  try {
    const url = new URL(u);
    return url.origin === origin ? url.pathname + url.search : url.href;
  } catch {
    return u;
  }
};

export const TOOLS = {
  rankcli: {
    label: 'RankCLI',
    async version() {
      return JSON.parse(readFileSync(join(REPO, 'packages', 'cli', 'package.json'), 'utf8')).version + ' (built from this checkout)';
    },
    async audit(url, { out, maxPages = 10 }) {
      const r = await run('node', [RANKCLI, 'audit', '-u', url, '-o', 'json', '--check-links', '--max-pages', String(maxPages)], { env: { TOOL_HOME: 'rankcli' } });
      writeFileSync(out, r.stdout);
      return r;
    },
    normalize(raw, origin) {
      const report = JSON.parse(raw);
      return {
        framework: report.framework,
        findings: (report.issues || []).map((i) => ({
          code: i.code,
          severity: i.severity === 'critical' ? 'error' : i.severity === 'info' ? 'notice' : i.severity,
          paths: (i.affectedUrls || []).map((u) => pathOf(u, origin)),
          message: i.title,
          fix: [i.howToFix, i.description, JSON.stringify(i.details || {})].join(' '),
        })),
      };
    },
  },

  lighthouse: {
    label: 'Lighthouse',
    perPage: true,
    async version() {
      return JSON.parse(readFileSync(join(HERE, 'tools', 'node_modules', 'lighthouse', 'package.json'), 'utf8')).version;
    },
    // One page per run: Lighthouse audits a URL, not a site.
    async audit(url, { out }) {
      const r = await run(join(BIN, 'lighthouse'), [url, '--only-categories=seo,best-practices,agentic-browsing', '--output=json', `--output-path=${out}`, '--quiet', '--chrome-flags=--headless=new --no-sandbox'], {
        env: { TOOL_HOME: 'lighthouse', CHROME_PATH: chromePath() || '' },
        timeoutMs: 180_000,
      });
      return r;
    },
    normalize(raw, origin) {
      const report = JSON.parse(raw);
      const page = pathOf(report.finalDisplayedUrl || report.requestedUrl, origin);
      const findings = [];
      for (const cat of Object.values(report.categories)) {
        for (const ref of cat.auditRefs) {
          const a = report.audits[ref.id];
          if (!a || a.score === null || a.score >= 1) continue;
          if (['informative', 'notApplicable', 'manual'].includes(a.scoreDisplayMode)) continue;
          findings.push({ code: a.id, severity: ref.weight > 0 ? 'warning' : 'notice', paths: [page], message: a.title, fix: a.description });
        }
      }
      return { findings };
    },
  },

  squirrelscan: {
    label: 'squirrelscan',
    async version() {
      const r = await run(SQUIRREL, ['--version'], { env: { TOOL_HOME: 'squirrel' } });
      return (r.stdout.match(/\d+\.\d+\.\d+/) || ['?'])[0];
    },
    async audit(url, { out, maxPages = 10 }) {
      // --offline: no cloud features, publishing or telemetry; everything runs locally.
      const isLocal = /\/\/(127\.|localhost)/.test(url);
      return run(SQUIRREL, ['audit', url, '--offline', '--no-publish', '-m', String(maxPages), '-f', 'json', '-o', out, '-y', '--refresh', ...(isLocal ? [] : [])], { env: { TOOL_HOME: 'squirrel' } });
    },
    normalize(raw, origin) {
      const report = JSON.parse(raw);
      const findings = [];
      for (const issue of report.issues || []) {
        const sev = issue.severity === 'error' ? 'error' : issue.severity === 'warning' ? 'warning' : 'notice';
        for (const check of issue.checks || [{ affectedPages: [] }]) {
          if (check.status && check.status === 'pass') continue;
          findings.push({
            code: issue.ruleId,
            severity: sev,
            paths: (check.affectedPages || []).map((u) => pathOf(u, origin)),
            message: check.message || issue.name,
            fix: [issue.solution, issue.description, JSON.stringify(check.items || []).slice(0, 2000)].join(' '),
          });
        }
      }
      return { findings };
    },
  },

  seomator: {
    label: 'SEOmator',
    async version() {
      return JSON.parse(readFileSync(join(HERE, 'tools', 'node_modules', '@seomator', 'seo-audit', 'package.json'), 'utf8')).version;
    },
    async audit(url, { out, maxPages = 10 }) {
      return run(join(BIN, 'seomator'), ['audit', url, '--crawl', '-m', String(maxPages), '--format', 'json', '-o', out, '--no-save'], { env: { TOOL_HOME: 'seomator' } });
    },
    normalize(raw, origin) {
      const report = JSON.parse(raw);
      const findings = [];
      for (const cat of report.categoryResults || []) {
        for (const r of cat.results || []) {
          if (r.status !== 'fail' && r.status !== 'warn') continue;
          findings.push({
            code: r.ruleId,
            severity: r.status === 'fail' ? 'error' : 'warning',
            paths: r.details?.pageUrl ? [pathOf(r.details.pageUrl, origin)] : [],
            message: r.message,
            fix: [r.message, r.details?.recommendation, r.details?.fix].filter(Boolean).join(' '),
          });
        }
      }
      return { findings };
    },
  },

  seoskill: {
    label: 'SEO Skill (seo crawl)',
    async version() {
      return JSON.parse(readFileSync(join(HERE, 'tools', 'node_modules', 'seo', 'package.json'), 'utf8')).version;
    },
    async audit(url, { out, maxPages = 10 }) {
      const r = await run(join(BIN, 'seo'), ['crawl', url, '--max-pages', String(maxPages), '--json'], { env: { TOOL_HOME: 'seoskill' } });
      writeFileSync(out, r.stdout);
      return r;
    },
    normalize(raw, origin) {
      const report = JSON.parse(raw);
      const sev = { high: 'error', critical: 'error', medium: 'warning', low: 'notice' };
      const findings = (report.issues || []).map((i) => ({
        code: i.ruleId,
        severity: sev[i.severity] || 'notice',
        paths: i.url ? [pathOf(i.url, origin)] : [],
        message: [i.title, i.detail].filter(Boolean).join(': '),
        fix: [i.title, i.detail, i.fix, i.recommendation].filter(Boolean).join(' '),
      }));
      for (const [name, check] of Object.entries(report.siteChecks || {})) {
        if (check.status === 'fail' || check.status === 'warn') findings.push({ code: `site:${name}`, severity: check.status === 'fail' ? 'error' : 'warning', paths: ['/'], message: name, fix: '' });
      }
      return { findings };
    },
  },
};

export const TOOL_ORDER = ['rankcli', 'lighthouse', 'squirrelscan', 'seomator', 'seoskill'];

export function ensureDir(p) {
  mkdirSync(p, { recursive: true });
  return p;
}
