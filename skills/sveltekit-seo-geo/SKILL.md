---
name: sveltekit-seo-geo
description: "Use when building, launching, auditing or fixing SEO and AI search (GEO) on a SvelteKit app, including SSR vs prerender routes, svelte:head metadata and canonicals, dynamic sitemap.xml endpoints, robots.txt AI crawlers, and llms.txt."
---

# SvelteKit SEO & AI-Search (GEO) Guide (`rankcli`)

Verify server-rendered metadata, canonicals, sitemaps, and AI crawler readiness on SvelteKit apps.

## 1. Audit your live or preview SvelteKit site

```bash
npx -y @rankcli/cli audit --url https://yourdomain.com --max-pages 5 -o llm
```

## 2. Idiomatic SvelteKit SEO & GEO checklist

1. **Keep SSR enabled (`export const ssr = true`) on public routes:** Prerender static marketing pages (`export const prerender = true`) for fastest TTFB and clean AI-crawler HTML.
2. **Render per-route `<svelte:head>` tags:** Include unique `<title>`, `<meta name="description">`, `<link rel="canonical">`, and Open Graph tags driven from `load` data (never duplicate tags in `src/app.html`).
3. **Serve `/sitemap.xml` via `src/routes/sitemap.xml/+server.ts`:** Return valid XML with `Content-Type: application/xml`.
4. **Serve `static/robots.txt` and `static/llms.txt`:** Explicitly allow `OAI-SearchBot`, `Claude-SearchBot`, and `PerplexityBot` and list your canonical docs/pricing links.
5. **Verify structured data:** Validate `Organization` / `FAQPage` JSON-LD without inventing unverified ratings or contact details.

## 3. Reference

- Full SvelteKit checks & fixes: https://rankcli.dev/seo/sveltekit
