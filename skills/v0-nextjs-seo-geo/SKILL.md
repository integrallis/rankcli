---
name: v0-nextjs-seo-geo
description: "Use when building, auditing, or fixing SEO and AI search (GEO) on a v0 by Vercel or Next.js App Router application, including metadataBase, Server Component boundaries, app/robots.ts, app/sitemap.ts, next/image, JSON-LD, and llms.txt."
---

# v0 & Next.js App Router SEO & GEO Guide (`rankcli`)

Turn v0-generated UIs and Next.js App Router apps into clean, server-rendered, AI-citable websites.

## 1. Audit your live or preview Vercel deployment

```bash
npx -y @rankcli/cli audit --url https://your-app.vercel.app --max-pages 5 -o llm
```

## 2. Core Next.js App Router & v0 fixes

1. **Replace `v0 App` metadata & set `metadataBase`:** In `app/layout.tsx`, define `metadataBase: new URL('https://yourdomain.com')`, a title template, description, and default Open Graph metadata.
2. **Keep `page.tsx` as Server Components:** Move `'use client'` hooks (`useState`, `useEffect`) into leaf client components so marketing HTML renders on the server and routes can export `metadata` / `generateMetadata()`.
3. **Add `app/robots.ts` and `app/sitemap.ts`:** Explicitly allow `OAI-SearchBot`, `Claude-SearchBot`, and `PerplexityBot` and expose all public URLs in your XML sitemap.
4. **Add `public/llms.txt` and Organization JSON-LD:** Provide a concise Markdown summary for answer engines and verified `sameAs` links in JSON-LD (never invent addresses, phone numbers, or ratings).
5. **Use `next/image` with explicit dimensions:** Add `priority` on the above-the-fold hero image to protect LCP and CLS.

## 3. Re-verify

```bash
npx -y @rankcli/cli audit --url https://yourdomain.com -o llm
```

- Full v0 guide: https://rankcli.dev/seo/v0
- Full Next.js recipe guide: https://rankcli.dev/seo/nextjs
