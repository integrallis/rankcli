/**
 * netlify-plugin-rankcli
 *
 * Audits the built Netlify publish directory (constants.PUBLISH_DIR) with RankCLI's
 * 280+ technical SEO & AI-search checks during onPostBuild.
 */

export async function onPostBuild({ constants, inputs = {}, utils }) {
  const publishDir = constants?.PUBLISH_DIR;
  if (!publishDir) {
    utils.status.show({ title: 'RankCLI skipped', summary: 'No PUBLISH_DIR found.' });
    return;
  }

  const siteUrl =
    inputs.url ||
    process.env.URL ||
    process.env.DEPLOY_PRIME_URL ||
    'https://example.com';
  const maxPages = Math.max(1, Math.min(Number(inputs.maxPages) || 25, 100));
  const failOn = typeof inputs.failOn === 'string' ? inputs.failOn.trim() : '';

  const engine = await import('@rankcli/agent-runtime');
  console.log(`[rankcli] Auditing ${publishDir} for ${siteUrl} (up to ${maxPages} pages, 280+ checks)...`);

  const result = await engine.auditSite({
    url: siteUrl,
    dir: publishDir,
    maxPages,
    staticBuild: true,
  });

  if (!result) {
    utils.status.show({
      title: 'RankCLI audit skipped',
      summary: 'No HTML pages could be audited in the build output.',
    });
    return;
  }

  const errors = result.issues.filter((i) => i.severity === 'error' || i.severity === 'critical');
  const warnings = result.issues.filter((i) => i.severity === 'warning');
  const summary = `Score ${result.score}/100 across ${result.pagesAudited} page(s): ${errors.length} error(s), ${warnings.length} warning(s).`;

  console.log(`[rankcli] ${summary}`);
  for (const issue of [...errors, ...warnings].slice(0, 25)) {
    console.log(`  [${issue.severity.toUpperCase()}] ${issue.code}: ${issue.title}`);
  }

  utils.status.show({
    title: `RankCLI SEO Score: ${result.score}/100`,
    summary,
  });

  if (failOn) {
    const { spec, error } = engine.parseFailOn(failOn);
    if (error) {
      utils.build.failPlugin(`Invalid failOn rule "${failOn}": ${error}`);
      return;
    }
    const gate = engine.evaluateGate(spec, result.issues, {
      ...result.primaryReport.healthScore,
      overall: result.score,
    });
    if (!gate.passed) {
      utils.build.failBuild(`RankCLI SEO gate failed: ${gate.failures.join('; ')}`);
    }
  }
}
