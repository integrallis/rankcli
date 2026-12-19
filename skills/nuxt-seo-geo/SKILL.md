---
name: nuxt-seo-geo
description: "Use when building, launching, auditing or fixing SEO and AI search (GEO) on a Nuxt 3/4 app, including SSR mode, useSeoMeta, @nuxtjs/seo, nuxt/image, canonical URLs, robots.txt AI crawlers, and llms.txt."
---

# Nuxt SEO & AI-Search (GEO) Guide (`rankcli`)

Audit and fix technical SEO & Generative Engine Optimization (GEO) on Nuxt 3/4 apps.

## 1. Audit your live or preview Nuxt site

```bash
npx -y @rankcli/cli audit --url https://yourdomain.com --max-pages 5 -o llm
```

## 2. Idiomatic Nuxt SEO & GEO checklist

1. **Keep SSR enabled (`ssr: true` in `nuxt.config.ts`):** Avoid SPA-only mode on marketing/content routes so AI crawlers receive rendered HTML.
2. **Use `useSeoMeta()` and `useHead()` per page:** Set unique title, description, canonical `<link>`, and Open Graph / Twitter tags without duplicating static tags.
3. **Add `@nuxtjs/sitemap` and `@nuxtjs/robots` (or `public/robots.txt`):** Ensure `OAI-SearchBot`, `Claude-SearchBot`, and `PerplexityBot` are explicitly allowed and `sitemap.xml` is published.
4. **Add `public/llms.txt`:** Provide a crisp Markdown overview of your product, category, and canonical routes for AI answer engines.
5. **Optimize images with `<NuxtImg>`:** Supply explicit width, height, and modern formats to avoid CLS and LCP regressions.

## 3. Reference

- Full Nuxt checks & fixes: https://rankcli.dev/seo/nuxt
