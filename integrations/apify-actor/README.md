# RankCLI Technical SEO & AI-Search (GEO) Auditor

Run **280+ deterministic technical SEO and AI-search (GEO) checks** on one or more websites and export clean, structured JSON scores, category breakdowns, critical errors, and warnings.

## What this Actor checks
- **Crawlability & Indexability:** HTTP status codes, redirect chains, canonical tags, XML sitemaps, `robots.txt` rules, stray `noindex` tags, and broken links
- **AI-Search & Crawler Readiness (GEO):** `robots.txt` crawler rules by class (`Googlebot`, `OAI-SearchBot`, `Claude-SearchBot`, `PerplexityBot`, training crawlers), SSR vs. CSR HTML availability, and structured citation signals
- **On-Page & Structured Data:** Titles, meta descriptions, headings, Open Graph / Twitter cards, and JSON-LD Schema validation
- **Performance, Security & Accessibility:** HTTPS, HSTS, CSP, security headers, asset sizes, alt text, and semantic landmarks

## Input Example
```json
{
  "urls": ["https://example.com", "https://rankcli.dev"],
  "maxPages": 5
}
```

## Output Example
Each audited website produces a structured dataset item containing:
- `url`, `domain`, `score` (0–100), and `pagesAudited`
- `healthScore` breakdown (`crawlability`, `indexability`, `onPage`, `content`, `links`, `performance`, `security`, `aiReadiness`, `social`, `localSeo`, `accessibility`)
- `summary` (`errors`, `warnings`, `notices`, `passed`)
- `criticalIssues` and `warnings` arrays with check codes and descriptions

## Learn More
- Hosted monitoring, Slack/Discord alerts, and white-label agency reports: [https://rankcli.dev](https://rankcli.dev)
- Open-source CLI & integrations: [https://github.com/integrallis/rankcli](https://github.com/integrallis/rankcli)
