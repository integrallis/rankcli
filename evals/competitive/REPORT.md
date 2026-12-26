# Competitive benchmark: results (2026-12-26)

RankCLI 0.0.65 (built from main at b638a13) next to four free tools that run locally without an
account: Lighthouse 13.9.1, squirrelscan 0.0.199, SEOmator 8.1.0 and SEO Skill's `seo crawl`
(npm `seo` 0.113.0). How it was run and how it is scored: [README.md](README.md).

Every RankCLI gap the benchmark found has an issue on integrallis/rankcli, and most have a fix
PR. Numbers are given twice where it matters: **main** (what users have today) and
**with the fix PRs** (all eleven open PRs merged together locally, `results/*-with-fixes.*`).
None of the fixes touches `HERO_IMAGE_NOT_PRELOADED`; PR #43 for that check merged during the
run and does not affect any number here.

## Headline

On the eight seeded fixtures (29 planted problems, 11 of them framework-specific):

| Tool | Planted found | Recall | Framework-specific found | Framework fix named | False positives (warning+) | Warnings on the correct site |
| --- | --- | --- | --- | --- | --- | --- |
| RankCLI, main | 21 / 29 | 72% | 7 / 11 | 3 / 11 | 11 | 9 |
| **RankCLI, with the fix PRs** | **29 / 29** | **100%** | **11 / 11** | **9 / 11** | **0** | 7 |
| SEO Skill (`seo crawl`) | 22 / 29 | 76% | 8 / 11 | 0 / 11 | 0 | 0 |
| SEOmator | 19 / 29 | 66% | 7 / 11 | 2 / 11 | 28 | 29 |
| squirrelscan (quick, offline) | 15 / 29 | 52% | 5 / 11 | 0 / 11 | 0 | 11 |
| Lighthouse (SEO, best practices, agentic) | 5 / 29 | 17% | 2 / 11 | 0 / 11 | 0 | 0 |

- On main, RankCLI was behind SEO Skill on recall (72% vs 76%) and had 11 false positives where
  SEO Skill had none. The misses were soft 404s (0 of 4), duplicate and placeholder metadata
  (0 of 3) and a relative canonical (0 of 1). The false positives came from three checks.
- With the fix PRs, RankCLI finds every planted problem, has no false positives, and names the
  framework-correct fix for 9 of the 11 framework problems. No other tool names one for more
  than 2 (SEOmator's two are the generic "render on the server" wording on the React SPAs).
- "Warnings on the correct site" counts every warning-or-worse finding on `clean-control`,
  true or not. RankCLI's remaining 7 are true but debatable for a three-page site (no H2,
  under 300 words, links only in the navigation, no media queries in a 60-byte stylesheet).
  SEO Skill and Lighthouse report nothing there.

On the 30 real sites, the tools disagreed on 33 site/fact pairs. Checked against plain HTTP
requests and by hand: **RankCLI right 13, missed 6, false positive 4, judgement 10**. With the
fix PRs, all 6 misses are caught (re-run on those sites) and 3 of the 4 false positives are
fixed (#64, #65); the fourth was a transient fetch failure that did not reproduce.

## Recall on the fixtures, problem by problem

`Y` found, `Y+fix` found and the finding names the framework-correct fix, `-` not found.
RankCLI's column is main; the last column is RankCLI with the fix PRs.

| Fixture / planted problem | RankCLI | Lighthouse | squirrelscan | SEOmator | SEO Skill | RankCLI + PRs |
| --- | --- | --- | --- | --- | --- | --- |
| vite-react-spa / empty server HTML | Y+fix | - | - | Y+fix | Y | Y+fix |
| vite-react-spa / "Vite + React + TS" title | - | - | - | - | - | Y+fix |
| vite-react-spa / soft 404 | - | - | - | - | Y | Y |
| vite-react-spa / sitemap is the app shell | Y | - | Y | Y | - | Y |
| vite-react-spa / llms.txt is the app shell | Y | Y | Y | - | Y | Y |
| nextjs-app-router / title set in a client component | - | - | Y | - | Y | Y+fix |
| nextjs-app-router / canonical to staging | Y | - | - | Y | Y | Y |
| nextjs-app-router / og:image 404 | Y | - | - | Y | - | Y |
| nextjs-app-router / broken internal link | Y | - | Y | Y | Y | Y |
| nuxt-spa / `ssr: false` | Y+fix | - | - | Y | Y | Y+fix |
| nuxt-spa / robots.txt blocks AI search crawlers | Y | - | Y | Y | Y | Y |
| nuxt-spa / soft 404 | - | - | - | - | Y | Y |
| astro-no-site / relative canonical (no `site`) | - | Y | Y | Y | Y | Y+fix |
| astro-no-site / no sitemap (no `site`) | Y | - | Y | Y | - | Y |
| astro-no-site / noindex on /pricing/ | Y | Y | Y | Y | Y | Y |
| astro-no-site / invalid JSON-LD | Y | - | Y | Y | Y | Y |
| astro-no-site / broken internal link | Y | - | Y | Y | Y | Y |
| sveltekit-ssr-false / `ssr = false` | Y* | - | - | - | Y | Y+fix |
| sveltekit-ssr-false / no title in server HTML | Y | - | Y | Y | Y | Y |
| sveltekit-ssr-false / soft 404 | - | - | - | - | Y | Y |
| builder-spa / empty server HTML | Y+fix | - | - | Y+fix | Y | Y+fix |
| builder-spa / "Lovable Generated Project" metadata | - | - | - | - | - | Y+fix |
| builder-spa / og:image is HTML | Y | - | - | Y | - | Y |
| builder-spa / soft 404 | - | - | - | - | Y | Y |
| builder-spa / sitemap is the app shell | Y | - | Y | Y | - | Y |
| builder-spa / llms.txt is the app shell | Y | Y | Y | - | Y | Y |
| wordpress-static / "Discourage search engines" noindex | Y | Y | Y | Y | Y | Y+fix |
| wordpress-static / canonical to staging | Y | - | - | Y | Y | Y |
| wordpress-static / broken internal link | Y | - | Y | Y | Y | Y |

\* On main RankCLI caught the SvelteKit shell only indirectly (`AI_KEY_CONTENT_NOT_IN_HTML`,
`HIGH_JS_RENDERING_RATIO`), with generic advice. With #59 it reports `CLIENT_SIDE_RENDERING`
with the SvelteKit fix.

Why Lighthouse scores low: it renders the page in Chrome, so a client-rendered app looks
complete to it (title, description and content all exist after JavaScript runs). That is the
right behaviour for a lab test of what a browser shows, and the wrong one for what a crawler
or AI fetcher that does not run JavaScript receives. It also has no crawl, so site-level
problems (soft 404, sitemap, broken links) are out of its scope.

Why squirrelscan misses the client-rendered apps: without an account it runs the `quick`
level, which fetches HTML only and has no rendering or "empty shell" rule enabled. Its paid
levels may do better; they were not run.

## False positives on the fixtures

Findings whose claim is untrue of the fixture, warning severity or above, counted once per
tool, fixture and code. Each is listed with its reason in `score-fixtures.mjs` (`FALSE`).

| Tool | Count | What |
| --- | --- | --- |
| RankCLI, main | 11 | `BING_SITEMAP_MISSING` on 5 fixtures (port dropped, robots.txt sitemaps ignored: #50, PR #55); `ADS_TXT_INVALID` on 2 SPA shells (#51, PR #56); `HIGH_ORPHAN_RISK` "may be an orphan page" on 4 fixtures whose pages are in every page's navigation (#52, PR #62) |
| RankCLI + PRs | 0 | |
| SEOmator | 28 | "No llms.txt reference found" on 5 fixtures that have one; "404 page is a default server error page" flagged on every page; "both www and non-www accessible" on an IP address; WebSite schema required on every homepage |
| SEO Skill, squirrelscan, Lighthouse | 0 | |

## Framework-specific problems

Eleven planted problems are specific to how a framework is set up. "Caught" means a finding
that points at the problem; "fix named" means that finding's fix text names the
framework-correct remedy (`fixKeywords` in `fixtures/sites.mjs`).

| Framework problem | RankCLI main | RankCLI + PRs | Best other tool |
| --- | --- | --- | --- |
| React SPA, empty server HTML | caught, fix named (Vike / prerender) | same | SEOmator: caught, "render on the server" |
| Vite template title | missed | caught, fix named (index.html, prerender) | none |
| Next.js metadata in a client component | missed | caught, fix named (`export const metadata` / `generateMetadata`) | squirrelscan, SEO Skill: duplicate title, no fix |
| Nuxt `ssr: false` | caught, fix named | caught, fix named | SEOmator, SEO Skill: caught, generic |
| Astro without `site`: relative canonicals | missed | caught, fix named (`site` in astro.config) | Lighthouse, squirrelscan, SEO Skill: caught, generic |
| Astro without `site`: no sitemap | caught, generic | caught, generic (#66) | squirrelscan, SEOmator: caught, generic |
| SvelteKit `ssr = false` | caught (indirect), generic | caught, fix named (`export const ssr`) | SEO Skill: caught, generic |
| SvelteKit: no title in server HTML | caught, generic | caught, generic (#66) | all crawlers: caught, generic |
| AI builder, empty server HTML | caught, fix named | caught, fix named | SEOmator: caught, generic |
| AI builder template metadata | missed | caught, fix named (edit index.html tags) | none |
| WordPress "Discourage search engines" | caught, generic | caught, fix named (Settings → Reading) | all: caught, generic |
| **Total** | **7 caught, 3 fix named** | **11 caught, 9 fix named** | **SEO Skill 8 caught, SEOmator 2 fix named** |

Framework detection itself was right on every fixture for RankCLI (React, Next.js, Nuxt, Astro,
SvelteKit, WordPress); the other tools do not report a framework.

## Real sites: where the tools disagree

30 sites, up to 5 pages per tool (Lighthouse: homepage). Runs that failed: SEOmator timed out
on nuxt.com and en.wikipedia.org (5 minutes); squirrelscan returned no findings for
wordpress.com; Lighthouse's SEO and agentic audits all passed on 7 homepages (it has few
checks, so an empty result is normal for it).

Each tool's report is reduced to 13 yes/no facts per site (`compare-real.mjs`). 33 site/fact
pairs had at least one tool saying yes and another saying no. Each was checked with plain HTTP
requests (what curl shows), and nine by reading the pages (`real-verified.json`):

| Fact | RankCLI right | RankCLI missed | RankCLI false positive | Judgement |
| --- | --- | --- | --- | --- |
| Sitemap missing | 4 | | 3 | |
| Soft 404 (made-up URL answers 200) | | 5 | 1 | |
| Homepage title / description / H1 / canonical missing | 5 | | | 3 |
| og:image missing on the homepage | 1 | | | 4 |
| llms.txt missing | 1 | | | |
| robots.txt blocks AI search crawlers | 2 | | | 1 |
| Homepage is client-rendered | | 1 | | 1 |
| Homepage noindex | | | | 1 |
| **Total (33)** | **13** | **6** | **4** | **10** |

- **Missed (6):** five soft 404s (vercel.com, linear.app, kit.svelte.dev, angular.dev,
  animerm.ai), which only SEO Skill checks, and excalidraw.com's client-rendered homepage (its
  `<noscript>` text and inline script were counted as content). Re-run with the fix PRs,
  RankCLI reports all six (`SOFT_404_CATCH_ALL` from #58, `EMPTY_BODY_CONTENT` after #59).
- **False positives (4):** `SITEMAP_MISSING` on docs.astro.build and starlight.astro.build,
  which have the `/sitemap-index.xml` that `@astrojs/sitemap` writes (#64, PR #67);
  `SOFT_404` on vuejs.org's "Production Error Code Reference" page, because "error" in a title
  counted as an error-page signal (#65, PR #68); `SITEMAP_MISSING` on vercel.com, which did
  not reproduce on a re-run (a transient fetch failure; the sitemap is named in robots.txt).
- **RankCLI right where others were wrong (13):** the clearest are docs.astro.build, whose
  homepage is a 0-second meta refresh that RankCLI follows while SEOmator reports the stub's
  missing title, description, H1, canonical and og:image; and techcrunch.com and animerm.ai,
  where SEOmator reports AI search crawlers blocked and robots.txt does not block them.
- **Judgement (10):** four sites use `<meta name="og:image">` instead of `property=`
  (RankCLI accepts it, the others do not); lovable.dev refused the plain HTTP check, so six
  facts could not be settled; tldraw.com's robots.txt blocks every crawler from everything but
  the homepage, which is not an AI-specific block.

Over the disagreements each tool voted on and the HTTP check could settle (hand-checked rows
left out), SEO Skill agreed with the check 9 times in 10, RankCLI 8 in 14, squirrelscan 4 in 8,
SEOmator 3 in 7. RankCLI's 6 wrong votes there are the five soft 404s and the Astro sitemap,
all fixed by the PRs.

## Coverage by check category

From what each tool reported on the fixtures and real sites (not from its documentation).
`✓` checked and caught the planted case, `~` partly, `-` no check seen.

| Category | RankCLI main | RankCLI + PRs | Lighthouse | squirrelscan | SEOmator | SEO Skill |
| --- | --- | --- | --- | --- | --- | --- |
| Empty server HTML / client rendering | ✓ | ✓ | - (renders) | - | ✓ | ✓ |
| Framework detection + framework fix | ~ (3/11) | ✓ (9/11) | - | - | ~ (2/11) | - |
| Placeholder metadata (framework templates) | - | ✓ | - | - | - | - |
| Duplicate titles / descriptions | - | ✓ | - | ✓ | - | ✓ |
| Soft 404 (catch-all) | - | ✓ | - | - | - | ✓ |
| Canonical: cross-domain | ✓ | ✓ | - | - | ✓ | ✓ |
| Canonical: relative | - | ✓ | ✓ | ✓ | - | ✓ |
| noindex | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| robots.txt: AI search crawlers | ✓ | ✓ | - | ✓ | ✓ | ✓ |
| llms.txt (missing or app shell) | ✓ | ✓ | ✓ | ✓ | ~ (false positives) | ✓ |
| Sitemap (missing or app shell) | ✓ | ✓ | - | ✓ | ✓ | ~ (missing only) |
| JSON-LD syntax | ✓ | ✓ | - | ✓ | ✓ | ✓ |
| og:image reachable | ✓ | ✓ | - | - | ✓ | - |
| Broken internal links | ✓ | ✓ | - | ✓ | ✓ | ✓ |
| Title / description missing | ✓ | ✓ | ~ (after JS) | ✓ | ✓ | ✓ |

Not measured here: AI crawlers refused at the CDN (RankCLI fetches as eleven crawlers;
none of the other local tools does), performance and Core Web Vitals (Lighthouse's strength,
left out of the categories run), accessibility and security headers.

## Paid and account-only tools: documented checks (from docs, not runs)

These were not run. The table is what each vendor's public documentation says, checked
2026-12-26. "doc" = not documented, which is not the same as absent.

| Category | Ahrefs Site Audit | Semrush Site Audit | Sitebulb | supereo | Otterly.AI | Profound |
| --- | --- | --- | --- | --- | --- | --- |
| Title / description missing or duplicate | yes | yes | yes | doc | doc | doc |
| Canonical problems | partial (missing, to 4xx) | partial (broken, multiple) | yes (incl. relative, external) | doc | doc | doc |
| noindex | yes | yes | yes | doc | doc | doc |
| AI crawlers in robots.txt, per bot | yes | partial (8 agents, not GPTBot or ClaudeBot) | doc | doc | yes | partial |
| AI crawlers refused at the CDN | doc | doc | doc | doc | yes | yes (from logs) |
| llms.txt | doc | yes | doc | doc | doc | yes |
| XML sitemap | yes | yes | yes | doc | doc | doc |
| Structured data validation | yes | yes | yes | doc | partial | doc |
| og:image reachable | partial (tags incomplete) | doc | doc | doc | doc | doc |
| Broken internal links | yes | yes | yes | doc | doc | doc |
| Soft 404 | doc | doc | partial (phrases only) | doc | doc | doc |
| Raw vs rendered HTML | yes | doc | yes | doc | partial | partial |
| Framework detection + framework fixes | doc | doc | doc | doc | doc | doc |
| CI gate / CLI | doc | doc | doc | doc | doc (API, MCP) | doc (API) |
| Automated fixes / pull requests | partial (Patches, edge) | doc | doc | yes (content PRs) | doc | doc |
| AI answer / citation tracking | yes (Brand Radar) | yes (AI toolkit) | doc | yes | yes | yes |

Sources are listed at the end of this report. The pattern: crawlers (Ahrefs, Semrush, Sitebulb) cover classic technical SEO well and AI-crawler
access partly; the AI-visibility products (Otterly, Profound, supereo) track answers and
crawler access but do not audit pages; none documents framework-specific fixes or a CI gate.

## Where RankCLI is behind

On main (all filed, most with a fix PR):

1. **Soft 404s from a catch-all** were not checked at all: 0 of 4 fixtures, 5 real sites
   missed. #45, PR #58.
2. **Duplicate titles and descriptions** across pages were never reported (the code existed,
   nothing emitted it). #46, PR #57.
3. **Placeholder metadata** from framework and builder templates was not recognised (no tool
   does this). #47, PR #61.
4. **Relative canonicals** were not reported, so Astro without `site` went unnoticed (three
   other tools catch it). #48, PR #54.
5. **Client-rendered shells with inline scripts** (SvelteKit `ssr = false`, Nuxt, Excalidraw)
   were not recognised, and the fix was Vike for every framework. #49, PR #59.
6. **Three false-positive checks** on correct sites: `BING_SITEMAP_MISSING` (#50, PR #55),
   `ADS_TXT_INVALID` on SPA shells (#51, PR #56), `HIGH_ORPHAN_RISK` (#52, PR #62).
7. **WordPress noindex** advice did not name the one setting that causes it. #53, PR #60.
8. **Astro's `/sitemap-index.xml`** was not tried. #64, PR #67.
9. **`SOFT_404` on pages about errors.** #65, PR #68.
10. **Framework fix advice** still generic for Astro's missing sitemap and SvelteKit's
    missing title. #66, issue only.

Still behind with the PRs merged:

- **Noise on a correct site.** RankCLI reports 7 warnings on `clean-control` (all true, all
  debatable for a three-page site); SEO Skill and Lighthouse report none. Worth a look at
  whether `THIN_CONTENT`, `H2_MISSING`, `NO_CONTENT_INTERNAL_LINKS` and
  `RESPONSIVE_NO_MEDIA_QUERIES` should be notices.
- **Speed.** RankCLI takes about 8.5 seconds per fixture; squirrelscan, SEOmator and SEO Skill
  take about one second. Most of RankCLI's time goes to the eleven crawler-identity fetches
  and DNS checks, which the others do not do.

## Caveats

- The fixtures are hand-written to match each framework's server output rather than built by
  the frameworks. They match the markers real builds emit, but a real build has more in it.
- I wrote the planted problems knowing what RankCLI checks. The fixtures plant what goes wrong
  on real framework sites, not RankCLI's check list, and RankCLI on main missed 8 of them; still,
  read the recall numbers with that in mind.
- squirrelscan and SEO Skill have more checks behind an account (rendering, cloud checks,
  Search Console data). Only their free, signed-out mode was run.
- The real-site results are one snapshot. Sites change, and one sitemap fetch failed
  transiently during the run.

## Sources for the paid-tool table

- Ahrefs: [title missing](https://help.ahrefs.com/en/articles/2754356-what-does-title-tag-missing-or-empty-issue-in-site-audit-mean), [canonicals](https://help.ahrefs.com/en/articles/2596742-duplicate-pages-without-canonical-error-in-site-audit), [noindex](https://help.ahrefs.com/en/articles/2754358-what-does-the-noindex-page-in-sitemap-issue-in-site-audit-mean), [AI bots, CWV](https://ahrefs.com/site-audit), [sitemap](https://help.ahrefs.com/en/articles/2652498-non-canonical-page-in-sitemap-error-in-site-audit), [structured data](https://help.ahrefs.com/en/articles/8223239-how-to-monitor-structured-data-issues-in-site-audit), [Open Graph](https://ahrefs.com/blog/site-audit-study/), [broken links](https://help.ahrefs.com/en/articles/2721106-page-has-links-to-broken-page-error-in-site-audit), [JS rendering](https://ahrefs.com/blog/new-features-september-2026/), [Brand Radar](https://ahrefs.com/brand-radar)
- Semrush: [Site Audit issue list](https://www.semrush.com/kb/542-site-audit-issues-list), [blocked from AI search](https://www.semrush.com/kb/1571-blocked-from-ai-search-site-audit), [AI visibility](https://www.semrush.com/kb/1596-visibility-overview-report)
- Sitebulb: [title](https://sitebulb.com/hints/on-page/title-tag-is-missing/), [relative canonical](https://sitebulb.com/hints/indexability/canonical-is-a-relative-url/), [noindex](https://sitebulb.com/hints/indexability/noindex-in-html-and-http-header/), [sitemaps](https://sitebulb.com/hints/xml-sitemaps/), [structured data](https://support.sitebulb.com/en/articles/9857397-structured-data-report), [links](https://sitebulb.com/hints/internal/), [soft 404 phrases](https://sitebulb.com/hints/indexability/contains-possible-soft-404-phrases/), [rendered vs response](https://sitebulb.com/hints/rendered/canonical-mismatch-between-rendered-and-response-html/)
- supereo: [supereo.app](https://supereo.app) (an AI-visibility agent, not a site crawler)
- Otterly.AI: [crawlability check API](https://docs.otterly.ai/api-reference/audits/get-a-crawlability-check), [GEO audit](https://help.otterly.ai/what-does-the-geo-audit-do)
- Profound: [crawlability](https://www.tryprofound.com/features/agent-analytics/crawlability), [answer engine insights](https://docs.tryprofound.com/rest-api/examples/answer-engine-insights.md)
