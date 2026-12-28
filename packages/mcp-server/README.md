# @rankcli/mcp-server

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-integrallis-rankcli-b15cd3d3/badge.svg)](https://www.tensorblock.co/mcp/servers/github-integrallis-rankcli-b15cd3d3)

Free, local SEO + GEO (AI-search-citation) analysis as an MCP tool for any framework or vibe-coded app (Next.js, Vite/React, Lovable, Bolt.new, v0, Replit, Astro, SvelteKit, Nuxt, Rails, Laravel, Django, WordPress). No signup, no API key, nothing sent to RankCLI's servers. It runs on your machine inside your MCP host (Claude Code, Claude Desktop, Cursor, Windsurf, Cline, etc.): the tools that take a URL fetch that page (and its robots.txt or sitemap) directly from the site, or check HTML you pass in. The one exception is `rankcli_connect`, an explicit opt-in tool that links this server to a RankCLI account.

```bash
npx @rankcli/mcp-server
```

**Claude Desktop config** (`~/Library/Application Support/Claude/claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "rankcli": {
      "command": "npx",
      "args": ["@rankcli/mcp-server"]
    }
  }
}
```

**Prefer not to run anything locally?** The same tools are available at a free hosted HTTP endpoint, no npx and no signup:

```json
{
  "mcpServers": {
    "rankcli": {
      "url": "https://mcp.rankcli.dev/mcp/free"
    }
  }
}
```

## Available Tools

16 tools. Every tool is read-only; the ones that take a URL make plain GET requests to that site and nothing else.

| Tool | What it does |
|------|-------------|
| `seo_analyze` | Full audit of one page: GEO, Core Web Vitals, structured data, security headers, mobile, images and internal links in one report. Start here when no topic is named |
| `seo_onpage` | Status code and redirect chain, title, meta description, canonical, H1 and heading order, noindex (meta or header), word count |
| `seo_sitemap` | Finds the XML sitemap (robots.txt, then common paths) and checks it: type, URL count and limits, other-host URLs, lastmod dates, robots.txt reference. An SPA page served at /sitemap.xml counts as missing |
| `seo_geo_check` | AI-search readiness score: crawler classes allowed by robots.txt, server vs client rendering, content clarity, fact density, schema, trust signals |
| `seo_ai_crawlers` | Per-crawler access: robots.txt rules for each search and AI bot, plus the page requested as each bot to catch CDN/firewall blocks. With no arguments, the reference list of known crawlers |
| `seo_core_web_vitals` | Estimates LCP, CLS, INP and TTFB from the HTML (not field data) |
| `seo_structured_data` | Validates JSON-LD / schema.org markup and rich-result eligibility |
| `seo_security_headers` | Grades HTTPS, HSTS, CSP and related headers A+ to F |
| `seo_images` | Alt text, dimensions, WebP/AVIF use, oversized images, lazy-loaded hero image |
| `seo_internal_links` | Link counts and anchor text quality on one page |
| `seo_mobile` | Viewport, zoom, touch targets, font sizes, content width, manifest and icons |
| `seo_generate_robots` | Writes a robots.txt with one group per crawler class (no network) |
| `seo_generate_schema` | Writes a JSON-LD template for a page type (no network) |
| `seo_generate_security_headers` | Writes a recommended security header set (no network) |
| `rankcli_connect` | Link this server to a RankCLI account for GitHub auto-fix PRs, scheduled monitoring, and a dashboard with audit history. Opens a browser tab to approve; the only tool here that contacts rankcli.dev |
| `rankcli_disconnect` | Unlink this server from your RankCLI account (local only — doesn't touch the account itself) |

The page tools (`seo_core_web_vitals`, `seo_structured_data`, `seo_images`, `seo_internal_links`, `seo_mobile`) take an optional `html` and fetch the URL when it is omitted; `seo_security_headers` takes optional `headers` the same way.

**Changed in 0.0.45:** `seo_robots_ai` was folded into `seo_ai_crawlers` (pass `robotsTxt` to get the same report). It is no longer listed, but calls to `seo_robots_ai` still work.

## Connecting your account

Ask Claude to "connect my RankCLI account," or call `rankcli_connect` directly. It opens rankcli.dev in your browser to approve (or asks for permission first, on MCP hosts that support that inline) - once approved, this server and the `rankcli` CLI on the same machine both use the connection, with nothing further to configure. It works the same on the free plan: connect a BYOK AI provider key at [rankcli.dev/account?tab=ai-provider](https://rankcli.dev/account?tab=ai-provider) and auto-fix PRs run on your own key at no cost, including several providers with genuinely free tiers.

## Example

Just ask Claude:

> "Run an SEO audit on https://example.com"

The tools fetch the page from your machine. Nothing goes through RankCLI.

## Want more?

This local server checks one page at a time. For **site-wide crawls and comparisons** (`seo_audit`, `seo_geo_check`, `seo_robots_check`, `seo_compare`), plus the newer Cloudflare AI-crawler-gating compliance check, CI/CD scheduling, and auto-fix PRs, see the hosted endpoint and paid tiers:

```json
{
  "mcpServers": {
    "rankcli-hosted": {
      "url": "https://mcp.rankcli.dev/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_API_KEY"
      }
    }
  }
}
```

Get a free API key at [rankcli.dev/dashboard](https://rankcli.dev/dashboard).

## Links

- **Main package**: [@rankcli/cli](https://www.npmjs.com/package/@rankcli/cli)
- **Docs**: [rankcli.dev/docs](https://rankcli.dev/docs)
- **Dashboard**: [rankcli.dev/dashboard](https://rankcli.dev/dashboard)
