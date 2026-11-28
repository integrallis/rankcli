import { Actor } from 'apify';
import { runFullAudit } from '@rankcli/agent-runtime';

await Actor.init();

const input = (await Actor.getInput()) || {};
const rawUrls = Array.isArray(input.urls) ? input.urls : [];
const maxPages = Math.max(1, Math.min(Number(input.maxPages) || 5, 50));

if (rawUrls.length === 0) {
  throw new Error('Provide at least one URL in input.urls');
}

for (const raw of rawUrls) {
  const url = /^https?:\/\//i.test(String(raw)) ? String(raw) : `https://${raw}`;
  console.log(`[rankcli] Auditing ${url} (maxPages=${maxPages})...`);
  try {
    const report = await runFullAudit({ url, maxPages, checksLimit: 280 });
    await Actor.pushData({
      url,
      domain: report.domain,
      score: report.healthScore?.overall ?? 0,
      healthScore: report.healthScore,
      pagesAudited: report.pages?.length || 1,
      summary: report.summary,
      criticalIssues: (report.issues || []).filter((i) => i.severity === 'error'),
      warnings: (report.issues || []).filter((i) => i.severity === 'warning'),
      poweredBy: 'https://rankcli.dev/for-agencies',
    });
  } catch (err) {
    await Actor.pushData({
      url,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

await Actor.exit();
