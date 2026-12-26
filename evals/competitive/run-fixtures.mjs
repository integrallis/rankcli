#!/usr/bin/env node
// Runs every tool against every fixture site and writes
//   results/raw/fixtures/<tool>/<fixture>[--<page>].json   the tool's own report
//   results/fixtures-findings.json                         every report in the common shape
// Usage: node run-fixtures.mjs [--tools rankcli,lighthouse] [--fixtures nuxt-spa] [--out file.json]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFixtures } from './fixtures/serve.mjs';
import { TOOLS, TOOL_ORDER, ensureDir } from './tools.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1].split(',') : undefined;
};
const toolIds = arg('tools') || TOOL_ORDER;
const only = arg('fixtures');

/** The HTML pages of a fixture, for the tools that audit one URL at a time. */
function pagesOf(site) {
  if (site.fallback === 'spa') return ['/', '/pricing', '/about'];
  return Object.entries(site.routes)
    .filter(([, r]) => r.status === 200 && String(r.type).startsWith('text/html'))
    .map(([p]) => p);
}

const { sites, close } = await startFixtures({ only });
const outFile = arg('out')?.[0] || join(HERE, 'results', 'fixtures-findings.json');
const all = existsSync(outFile) ? JSON.parse(readFileSync(outFile, 'utf8')) : { tools: {}, runs: {} };

try {
  for (const toolId of toolIds) {
    const tool = TOOLS[toolId];
    all.tools[toolId] = { label: tool.label, version: await tool.version() };
    const dir = ensureDir(join(HERE, 'results', 'raw', 'fixtures', toolId));
    for (const site of sites) {
      const origin = site.url.replace(/\/$/, '');
      const started = Date.now();
      const record = { findings: [], errors: [] };
      const targets = tool.perPage ? pagesOf(site) : ['/'];
      for (const path of targets) {
        const out = join(dir, `${site.id}${tool.perPage ? `--${path.replace(/\W+/g, '_') || 'home'}` : ''}.json`);
        const r = await tool.audit(origin + path, { out });
        try {
          const norm = tool.normalize(readFileSync(out, 'utf8'), origin);
          record.findings.push(...norm.findings);
          if (norm.framework) record.framework = norm.framework;
        } catch (e) {
          record.errors.push(`${path}: exit ${r.code}: ${String(e.message).slice(0, 200)} ${r.stderr.slice(-300)}`.replaceAll(HERE, '<harness>'));
        }
      }
      record.seconds = Math.round((Date.now() - started) / 100) / 10;
      all.runs[`${toolId}/${site.id}`] = record;
      console.log(`${toolId.padEnd(13)} ${site.id.padEnd(22)} ${String(record.findings.length).padStart(4)} findings ${record.seconds}s${record.errors.length ? `  ERRORS: ${record.errors.join(' | ')}` : ''}`);
    }
  }
} finally {
  await close();
}
ensureDir(join(HERE, 'results'));
writeFileSync(outFile, JSON.stringify(all, null, 1) + '\n');
