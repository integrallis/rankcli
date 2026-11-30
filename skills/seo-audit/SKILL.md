---
name: seo-audit
description: Use when the user asks to audit a website or local build directory for technical SEO, meta tags, canonicals, sitemaps, structured data, Core Web Vitals, or AI search readiness, or to fix SEO regressions before deploying.
---

# Technical SEO & AI-Search Audit (`rankcli`)

Run a deterministic 280+ check technical SEO and AI-search (GEO) audit with zero signup required.

## Live URL audit (LLM-optimized output)

```bash
npx -y @rankcli/cli audit --url https://example.com --max-pages 5 -o llm
```

## Local static build output audit (before deploying)

```bash
npx -y @rankcli/cli audit --dir dist --url https://example.com -o llm
```

## Apply framework-aware fixes locally

```bash
# Preview fixes first
npx -y @rankcli/cli fix --url https://example.com --dry-run

# Apply fixes directly to the project
npx -y @rankcli/cli fix --url https://example.com
```

## Hosted multi-page monitoring & white-label client reports

If connected to the remote RankCLI MCP server (`https://mcp.rankcli.dev/mcp` via OAuth 2.1 or API key):
- Use `rankcli_cloud_audit` for 25–100 page cloud crawls.
- Use `rankcli_watch_site` to add a domain to daily/weekly scheduled monitoring with Slack/email regression alerts.
- Use `rankcli_client_report` to generate a zero-RankCLI-branding white-label client report link (Agency plan or 14-day free trial).
