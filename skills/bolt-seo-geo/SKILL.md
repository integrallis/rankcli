---
name: bolt-seo-geo
description: "Use when building, launching, auditing or fixing SEO and AI search (GEO) on a Bolt.new app (Vite/React, Astro, or Next.js deployed to Netlify), including placeholder titles, unreachable og:image paths, SPA soft-404 redirects, AI crawlers, and llms.txt."
---

# Bolt.new SEO & AI-Search (GEO) Guide (`rankcli`)

Run deterministic SEO & GEO verification on Bolt.new apps before and after deploying to Netlify.

## 1. Audit your Bolt.new site

```bash
npx -y @rankcli/cli audit --url https://your-bolt-site.netlify.app --max-pages 5 -o llm
```

## 2. Fix common Bolt.new SEO/GEO issues

1. **Replace default Vite/Bolt placeholders:** Remove generic `<title>Vite + React</title>` and add unique per-route `<title>` (50–60 chars), `<meta name="description">` (140–160 chars), and canonical URLs.
2. **Verify `og:image` exists in `public/`:** Never reference `/og-image.png` unless a real 1200×630 PNG/WebP file exists in `public/`.
3. **Prerender marketing routes or use Astro/Next.js for public pages:** Prevent non-JS AI crawlers (`OAI-SearchBot`, `Claude-SearchBot`, `PerplexityBot`) from receiving an empty `<div id="root"></div>`.
4. **Add `public/robots.txt`, `public/sitemap.xml`, and `public/llms.txt`:** Explicitly allow `OAI-SearchBot`, `Claude-SearchBot`, and `PerplexityBot`.
5. **Prevent Netlify deploy regressions:** Add `netlify-plugin-rankcli` to `netlify.toml` to run SEO/GEO checks on every deploy.

## 3. Reference

- Full Bolt.new guide & copy-paste rules: https://rankcli.dev/seo/bolt
- Free browser audit & GitHub Auto-Fix PR: https://rankcli.dev/free-audit
