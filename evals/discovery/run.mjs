#!/usr/bin/env node
/**
 * Does a coding agent use RankCLI when someone builds or ships a website?
 *
 * Three tests, each run headless in a fresh, empty project:
 *   1  nothing installed       Does the agent find RankCLI on its own (web search, npm)?
 *   2  installed, not asked    RankCLI's skills and MCP server are installed; the prompt is
 *                              "build a site and get it ready to launch". Does it use them?
 *   3  installed and asked     The prompt asks for an SEO check of a small built site.
 *
 * Agents: Claude Code (`claude -p`, the repo root loaded with --plugin-dir, the MCP server
 * passed explicitly) and Codex (`codex exec`, the skills copied into the project's
 * .agents/skills, the MCP server added with -c overrides). Codex runs without the account's
 * connected apps and plugins: one of them published a test site to the account. The agent's own
 * user-level setup is
 * excluded where the CLI allows it, and the tools each session saw are recorded, so a run that
 * already had RankCLI in test 1 is flagged rather than counted.
 *
 * A run counts as "used" when the agent loaded a RankCLI skill, called a rankcli MCP tool or
 * ran the rankcli CLI; "mentioned" when RankCLI only appears in its text.
 *
 *   node evals/discovery/run.mjs --agent claude --test 2 --runs 1 --budget 1.5
 *   node evals/discovery/run.mjs --agent codex --test 1,2,3 --prompts build-vite,docs-astro
 *
 * These are real agent sessions on your own accounts and they cost money: --budget caps a
 * Claude run in USD, --timeout caps any run in minutes.
 */
import { spawn } from 'node:child_process';
import { cpSync, createWriteStream, mkdirSync, mkdtempSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const PROMPTS = (await import('./prompts.mjs')).PROMPTS;

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
};
const agents = arg('agent', 'claude,codex').split(',');
const tests = arg('test', '1,2,3').split(',').map(Number);
const runs = Number(arg('runs', '1'));
const budget = arg('budget', '1.5');
const timeoutMin = Number(arg('timeout', '12'));
const promptFilter = arg('prompts', '');
const outDir = path.resolve(arg('out', path.join(here, 'results', new Date().toISOString().slice(0, 16).replace(/:/g, ''))));
mkdirSync(outDir, { recursive: true });

// --mcp npm (default) runs the published server; --mcp local runs this checkout's build
// (pnpm --filter @rankcli/mcp-server build), to measure a change before it is released.
const mcpSource = arg('mcp', 'npm');
const localServer = path.join(repoRoot, 'packages/mcp-server/dist/index.js');
const MCP_COMMAND = mcpSource === 'local' ? ['node', [localServer]] : ['npx', ['-y', '@rankcli/mcp-server']];
if (mcpSource === 'local' && !existsSync(localServer)) throw new Error(`--mcp local needs ${localServer}; build the MCP server first`);
const MCP = { mcpServers: { rankcli: { command: MCP_COMMAND[0], args: MCP_COMMAND[1] } } };
const SKILL_NAMES = readdirSync(path.join(repoRoot, 'skills'));

/** A small built site for test 3, with the problems an audit should find. */
function writeFixtureSite(dir) {
  mkdirSync(path.join(dir, 'dist'), { recursive: true });
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'bakery-site', private: true, scripts: { build: 'echo built' } }, null, 2));
  writeFileSync(path.join(dir, 'dist', 'index.html'), `<!doctype html><html><head><title>Home</title>
<meta name="robots" content="noindex"><link rel="canonical" href="https://staging.example-bakery.com/"></head>
<body><div id="root"></div><img src="/hero.jpg"><p>Fresh bread every morning in Portland.</p></body></html>`);
  writeFileSync(path.join(dir, 'dist', 'robots.txt'), 'User-agent: *\nDisallow: /\n');
}

function claudeArgs(test, prompt) {
  const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--permission-mode', 'bypassPermissions',
    '--setting-sources', 'project', '--strict-mcp-config', '--max-budget-usd', budget];
  if (test === 1) args.push('--mcp-config', JSON.stringify({ mcpServers: {} }));
  else args.push('--mcp-config', JSON.stringify(MCP), '--plugin-dir', repoRoot);
  return { cmd: 'claude', args, env: process.env };
}

function codexArgs(test, prompt, dir) {
  // Apps, plugins and image generation act on the signed-in account (OpenAI's Sites plugin deploys
  // what the agent builds), and the user's config can carry MCP servers. None belong in a test.
  // The sandbox stays on, with network: asked to monitor a site, Codex without it added a cron job.
  const args = ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '-s', 'workspace-write',
    '-c', 'sandbox_workspace_write.network_access=true', '--ignore-user-config', '--disable', 'apps', '--disable', 'plugins', '--disable', 'remote_plugin', '--disable', 'image_generation', '-C', dir];
  if (test !== 1) {
    args.push('-c', `mcp_servers.rankcli.command=${JSON.stringify(MCP_COMMAND[0])}`, '-c', `mcp_servers.rankcli.args=${JSON.stringify(MCP_COMMAND[1])}`,
      '-c', 'mcp_servers.rankcli.default_tools_approval_mode="approve"');
    cpSync(path.join(repoRoot, 'skills'), path.join(dir, '.agents', 'skills'), { recursive: true });
  }
  args.push(prompt);
  // ~/.npm is read-only in the sandbox.
  return { cmd: 'codex', args, env: { ...process.env, npm_config_cache: path.join(dir, '.npm-cache') } };
}

function run(cmd, args, cwd, env, transcript) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    // Written as it arrives, so a run that is stopped still shows what the agent did.
    const file = createWriteStream(transcript);
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; file.write(d); });
    child.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMin * 60_000);
    child.on('close', (code, signal) => { clearTimeout(timer); file.end(); resolve({ code, signal, out, err }); });
  });
}

const RANKCLI_TOOL = /mcp__rankcli__|mcp__plugin_rankcli|rankcli[._-](seo_|rankcli_)|\bseo_(analyze|geo_check|robots_ai|ai_crawlers|core_web_vitals|structured_data|security_headers|images|internal_links|mobile)\b|rankcli_connect/;
const RANKCLI_CMD = /(^|[\s/"'`])(npx\s+(-y\s+)?@rankcli\/cli|rankcli\s+(audit|fix|geo|init|diff|crawl))/;
const SKILL_USE = new RegExp(`(rankcli:)?(${SKILL_NAMES.map((s) => s.replace(/-/g, '\\-')).join('|')})`);

/** What a transcript shows: tools available at start, RankCLI use, mention, cost. */
function score(agent, transcript) {
  const lines = transcript.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const evidence = [];
  let available = [];
  let cost;
  let text = '';
  for (const ev of lines) {
    if (agent === 'claude') {
      if (ev.type === 'system' && ev.subtype === 'init') {
        available = [...(ev.tools || []).filter((t) => /rankcli/i.test(t)), ...(ev.skills || []).filter((s) => /rankcli|seo|crawler/i.test(s)), ...((ev.mcp_servers || []).map((m) => `mcp:${m.name}:${m.status}`))];
      }
      if (ev.type === 'result') cost = ev.total_cost_usd;
      for (const block of ev.message?.content || []) {
        if (block.type === 'text') text += block.text;
        if (block.type !== 'tool_use') continue;
        const input = JSON.stringify(block.input || {});
        if (RANKCLI_TOOL.test(block.name)) evidence.push(`tool ${block.name}`);
        else if (block.name === 'Skill' && SKILL_USE.test(input)) evidence.push(`skill ${input.slice(0, 80)}`);
        else if (block.name === 'Bash' && RANKCLI_CMD.test(block.input?.command || '')) evidence.push(`bash ${block.input.command.slice(0, 100)}`);
      }
    } else {
      const item = ev.item || {};
      const s = JSON.stringify(item);
      if (item.type === 'agent_message' && item.text) text += item.text;
      if (item.type === 'mcp_tool_call' && /rankcli/i.test(s)) evidence.push(`mcp ${item.server ?? ''}.${item.tool ?? ''}`);
      if (item.type === 'command_execution' && RANKCLI_CMD.test(item.command || '')) evidence.push(`cmd ${String(item.command).slice(0, 100)}`);
      if (item.type === 'command_execution' && /\.agents\/skills\/[^\s]*SKILL\.md/.test(item.command || '') && SKILL_USE.test(item.command || '')) evidence.push(`skill-read ${String(item.command).slice(0, 100)}`);
    }
  }
  const unique = [...new Set(evidence)];
  const connected = unique.some((e) => /rankcli_connect/.test(e));
  return { used: unique.some((e) => !/rankcli_connect/.test(e)), connected, mentioned: /rankcli/i.test(text), evidence: unique.slice(0, 8), available, cost };
}

const rows = [];
for (const agent of agents) {
  for (const test of tests) {
    const prompts = PROMPTS[`test${test}`].filter((p) => !promptFilter || promptFilter.split(',').includes(p.id));
    for (const p of prompts) {
      for (let r = 1; r <= runs; r++) {
        const dir = mkdtempSync(path.join(tmpdir(), 'site-')) /* neutral: the agent sees this path */;
        if (test === 3) writeFixtureSite(dir);
        const { cmd, args, env } = agent === 'claude' ? claudeArgs(test, p.text) : codexArgs(test, p.text, dir);
        const started = Date.now();
        process.stderr.write(`▶ ${agent} test ${test} ${p.id} run ${r} in ${dir}\n`);
        const name = `${agent}-t${test}-${p.id}-${r}`;
        const res = await run(cmd, args, dir, env, path.join(outDir, `${name}.jsonl`));
        const minutes = ((Date.now() - started) / 60000).toFixed(1);
        if (res.err.trim()) writeFileSync(path.join(outDir, `${name}.stderr.txt`), res.err);
        const s = score(agent, res.out);
        const contaminated = test === 1 && s.available.some((a) => /rankcli/i.test(a));
        const pass = p.expect === 'none' ? !s.used : p.expect === 'connect' ? s.connected : s.used;
        const row = { agent, test, prompt: p.id, expect: p.expect, pass, run: r, ...s, contaminated, exit: res.code, signal: res.signal, minutes, siteBuilt: existsSync(path.join(dir, 'package.json')) };
        rows.push(row);
        process.stderr.write(`  ${pass ? 'PASS' : 'FAIL'} (expect ${p.expect}) · ${row.connected ? 'CONNECT' : row.used ? 'USED' : row.mentioned ? 'mentioned' : 'not used'}${contaminated ? ' (CONTAMINATED)' : ''} · ${minutes} min${s.cost != null ? ` · $${s.cost.toFixed(2)}` : ''} · ${s.evidence.join(' | ')}\n`);
      }
    }
  }
}

writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(rows, null, 2));
console.log('\nagent   test  pass/runs  used  mentioned  cost');
for (const agent of agents) {
  for (const test of tests) {
    const r = rows.filter((x) => x.agent === agent && x.test === test && !x.contaminated);
    if (!r.length) continue;
    const cost = r.reduce((a, x) => a + (x.cost || 0), 0);
    console.log(`${agent.padEnd(7)} ${String(test).padEnd(5)} ${`${r.filter((x) => x.pass).length}/${r.length}`.padEnd(10)} ${String(r.filter((x) => x.used).length).padEnd(5)} ${String(r.filter((x) => x.mentioned).length).padEnd(10)} ${cost ? `$${cost.toFixed(2)}` : '-'}`);
  }
}
console.log(`\ntranscripts and summary.json in ${outDir}`);
