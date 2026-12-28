---
name: ai-crawler-check
description: Use when the user asks whether ChatGPT, Claude, Perplexity, Gemini, or Googlebot can crawl or index a website, or wants to debug CDN/Cloudflare 403 blocks and robots.txt rules for AI search bots.
---

# Live AI-Search Crawler Check (`rankcli`)

Checks both `robots.txt` AND performs live fetches as each crawler class to catch silent WAF/Cloudflare 403 blocks that `robots.txt` never reveals:
- **Search crawlers:** `Googlebot`, `Bingbot`
- **AI search crawlers:** `OAI-SearchBot`, `Claude-SearchBot`, `PerplexityBot`
- **User-triggered fetchers:** `ChatGPT-User`, `Claude-User`
- **Training crawlers:** `GPTBot`, `ClaudeBot`, `CCBot` (reported as policy — blocking training crawlers does not penalize visibility)

## Run live crawler check

```bash
npx -y @rankcli/cli geo --url https://example.com
```

## Or inspect via MCP tool

Call `seo_ai_crawlers` with the site's `url` (local `@rankcli/mcp-server` or remote `https://mcp.rankcli.dev/mcp/free`): it reads robots.txt and requests the page as each crawler. `seo_geo_check` gives the wider AI-readiness score.
