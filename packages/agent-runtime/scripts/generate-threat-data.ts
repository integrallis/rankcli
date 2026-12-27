#!/usr/bin/env tsx
/**
 * Generates src/audit/checks/threat-data.generated.ts from the URLhaus "recent" export
 * (URLs added in the last 30 days; abuse.ch, CC0).
 *
 * Usage:
 *   URLHAUS_AUTH_KEY=... tsx scripts/generate-threat-data.ts
 *   tsx scripts/generate-threat-data.ts --input path/to/recent.csv
 *
 * The auth key is read from the environment only and is never printed.
 * Selection rules (what is kept, when a whole host is listed) live in
 * src/audit/checks/threat-hash.ts so the audit and this script agree.
 */

import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { DOMAIN_MIN_URLS, encodeHashTable, parseUrlhausCsv, selectThreatEntries } from '../src/audit/checks/threat-hash';

const OUTPUT_FILE = join(__dirname, '../src/audit/checks/threat-data.generated.ts');

async function loadCsv(): Promise<string> {
  const inputIndex = process.argv.indexOf('--input');
  if (inputIndex !== -1) {
    const path = process.argv[inputIndex + 1];
    if (!path) throw new Error('--input needs a file path');
    return readFileSync(path, 'utf-8');
  }
  const key = process.env.URLHAUS_AUTH_KEY?.trim();
  if (!key) throw new Error('Set URLHAUS_AUTH_KEY (or pass --input <csv>)');
  // Errors are reworded so the URL, which carries the key, never reaches a log.
  let res: Response;
  try {
    res = await fetch(`https://urlhaus-api.abuse.ch/v2/files/exports/${encodeURIComponent(key)}/recent.csv`);
  } catch {
    throw new Error('Could not reach the URLhaus export (network error)');
  }
  if (!res.ok) throw new Error(`URLhaus export answered HTTP ${res.status}`);
  try {
    return await res.text();
  } catch {
    throw new Error('The URLhaus export download was interrupted');
  }
}

async function main() {
  const csv = await loadCsv();
  const exportUpdated = /Last updated:\s*([0-9-]+ [0-9:]+)/.exec(csv)?.[1] ?? 'unknown';
  const rows = parseUrlhausCsv(csv);
  if (rows.length < 1000) throw new Error(`Only ${rows.length} rows in the export; refusing to write a near-empty table`);

  const selection = selectThreatEntries(rows);
  const urls = encodeHashTable(selection.urlPairs);
  const domains = encodeHashTable(selection.domainPairs);
  const generated = new Date().toISOString();
  const s = selection.stats;

  const lines = [
    '// AUTO-GENERATED - do not edit manually.',
    '// Regenerate with: URLHAUS_AUTH_KEY=... pnpm --filter @rankcli/agent-runtime generate:threats',
    '// (a weekly workflow in .github/workflows/threat-data.yml opens a PR with a fresh copy)',
    '//',
    '// Source: URLhaus by abuse.ch, "recent" export (URLs added in the last 30 days),',
    '// https://urlhaus.abuse.ch/ - data dedicated to the public domain (CC0).',
    `// Export last updated: ${exportUpdated} UTC. Generated: ${generated}.`,
    `// Rows: ${s.rows} (${s.onlineRows} online). Skipped by campaign tag: ${s.skippedByTag}. Invalid URLs: ${s.invalidUrls}. Offline IP-literal URLs left out: ${s.offlineIpUrlsSkipped}.`,
    `// Pages (not files) on shared or popular hosts left out: ${s.sharedHostPagesSkipped}.`,
    `// URL hashes: ${s.urlHashes}. Host hashes: ${s.domainHashes} of ${s.candidateHosts} hosts with ${DOMAIN_MIN_URLS}+ listed URLs`,
    `// (skipped: ${s.sharedOrPopularHostsSkipped} shared/popular, ${s.ipHostsSkipped} IP literals, ${s.compromisedCmsHostsSkipped} hacked CMS, ${s.offlineOnlyHostsSkipped} offline only).`,
    '//',
    '// Each table is base64 of sorted 8-byte big-endian FNV-1a 64 hashes of',
    '// canonicalizeThreatUrl(url) (URL table) or the lowercase hostname (host table).',
    '',
    `export const THREAT_DATA_SOURCE = 'URLhaus (abuse.ch), recent export, CC0';`,
    `export const THREAT_DATA_EXPORT_UPDATED = '${exportUpdated}';`,
    `export const THREAT_DATA_GENERATED = '${generated}';`,
    '',
    // One literal per table: a long single line parses fast everywhere, unlike thousands of
    // concatenated chunks.
    `export const THREAT_HOST_HASHES = '${domains}';`,
    '',
    `export const THREAT_URL_HASHES = '${urls}';`,
    '',
  ];
  writeFileSync(OUTPUT_FILE, lines.join('\n'));

  console.log(JSON.stringify({ ...s, exportUpdated, bytes: Buffer.byteLength(lines.join('\n')) }, null, 2));
  if (process.argv.includes('--list-hosts')) console.log(selection.domains.join('\n'));
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
