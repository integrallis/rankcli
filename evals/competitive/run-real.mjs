#!/usr/bin/env node
// Runs every tool against the real-site list and writes
//   results/raw/real/<tool>/<host>.json   the tool's own report
//   results/real-findings.json            every report in the common shape
// Politeness: three sites at a time, one tool at a time per site, at most 5 pages per tool
// (Lighthouse loads the homepage only), every run under a timeout.
// Usage: node run-real.mjs [--tools rankcli,seoskill] [--sites nextjs.org,astro.build]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOLS, TOOL_ORDER, ensureDir } from './tools.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1].split(',') : undefined;
};
const toolIds = arg('tools') || TOOL_ORDER;
const onlySites = arg('sites');
const CONCURRENCY = 3;
const MAX_PAGES = 5;

const list = JSON.parse(readFileSync(join(HERE, 'real-sites.json'), 'utf8')).sites
  .filter((s) => !onlySites || onlySites.includes(new URL(s.url).host));
const outFile = join(HERE, 'results', 'real-findings.json');
const all = existsSync(outFile) ? JSON.parse(readFileSync(outFile, 'utf8')) : { tools: {}, runs: {} };
for (const id of toolIds) all.tools[id] = { label: TOOLS[id].label, version: await TOOLS[id].version() };

async function auditSite(site) {
  const host = new URL(site.url).host;
  const origin = new URL(site.url).origin;
  for (const toolId of toolIds) {
    const tool = TOOLS[toolId];
    const out = join(ensureDir(join(HERE, 'results', 'raw', 'real', toolId)), `${host}.json`);
    const started = Date.now();
    const r = await tool.audit(site.url, { out, maxPages: MAX_PAGES });
    const record = { findings: [], errors: [], seconds: 0 };
    try {
      const norm = tool.normalize(readFileSync(out, 'utf8'), origin);
      // Fix text is only scored on the fixtures; leaving it out keeps this file small.
      record.findings = norm.findings.map(({ fix, ...f }) => f);
      if (norm.framework) record.framework = norm.framework;
    } catch (e) {
      record.errors.push(`exit ${r.code}: ${String(e.message).slice(0, 200)} ${String(r.stderr).slice(-300)}`.replaceAll(HERE, '<harness>'));
    }
    record.seconds = Math.round((Date.now() - started) / 100) / 10;
    all.runs[`${toolId}/${host}`] = record;
    console.log(`${toolId.padEnd(13)} ${host.padEnd(28)} ${String(record.findings.length).padStart(4)} findings ${record.seconds}s${record.errors.length ? `  ERROR ${record.errors[0].slice(0, 160)}` : ''}`);
  }
}

const queue = [...list];
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  while (queue.length) await auditSite(queue.shift());
}));
writeFileSync(outFile, JSON.stringify(all) + '\n');
