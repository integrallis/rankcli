---
name: seo-ci-gate
description: Use when the user asks to add an automated SEO regression gate to GitHub Actions, Netlify, Astro, or Nuxt CI/CD pipelines so builds fail on stray noindex, broken canonicals, missing metadata, or score drops.
---

# CI/CD SEO Regression Gate (`rankcli`)

Prevent technical SEO regressions from shipping to production using baselines and deterministic exit codes (`0` pass, `1` gate failed, `2` bad args, `3` unreachable target).

## 1. Save a baseline for existing findings

```bash
npx -y @rankcli/cli audit --url https://example.com -o json > .rankcli/baseline.json
```

## 2. Gate deploys in GitHub Actions

```yaml
- uses: integrallis/rankcli-action@v1
  with:
    url: ${{ steps.deploy.outputs.preview_url }} # or dir: dist
    fail-on: error,score<80
    baseline: .rankcli/baseline.json
```

## 3. Gate deploys via CLI in any CI runner

```bash
npx -y @rankcli/cli audit --dir dist --url https://example.com \
  --fail-on error,score<80 \
  --baseline .rankcli/baseline.json \
  -o sarif > rankcli.sarif
```
