import * as cheerio from 'cheerio';
import { readFileSync, existsSync, writeFileSync } from 'fs';
import { join } from 'path';
import type { SEOIssue, Fix, FrameworkInfo } from './types.js';
import { detectFramework, findHtmlEntry, readFile } from './tools/files.js';
import { generateH1Fix } from './tools/h1-fixer.js';
import { getFrameworkSpecificFix } from './fixer/framework-fixes.js';
import { pageSchemaGraph } from './fixer/schemas.js';
import { detectWordPressLayout, generateWordPressFix, type WordPressLayout } from './fixer/wordpress-fixes.js';

export interface FixGeneratorOptions {
  cwd: string;
  url?: string;
  framework?: FrameworkInfo;
}

export interface GeneratedFix extends Fix {
  applied?: boolean;
  skipped?: boolean;
  skipReason?: string;
}

const PER_PAGE_HEAD_PACKAGES = [
  'react-helmet-async',
  'react-helmet',
  '@unhead/react',
  '@unhead/vue',
  '@unhead/solid-js',
  '@unhead/svelte',
  '@vueuse/head',
  'vue-meta',
  'next',
  'nuxt',
  'astro',
  '@sveltejs/kit',
  '@remix-run/react',
  '@tanstack/react-start',
  'gatsby',
  'solid-meta',
  '@solidjs/meta',
];

/**
 * Detect whether a project manages per-page <head> metadata in application code
 * (either via a framework with non-html-head metadata APIs, or a head-manager
 * library like react-helmet-async in a Vite/CRA SPA). Splicing static per-page
 * tags (description, canonical, og:*, twitter:*, JSON-LD) into a shared
 * index.html shell causes every inner route to emit duplicated tags, and social
 * crawlers honor only the first tag in document order.
 */
export function detectPerPageHeadManager(
  cwd: string,
  framework: FrameworkInfo,
  htmlContent: string = '',
): { managed: boolean; manager?: string; reason?: string } {
  if (framework.metaPattern !== 'html-head') {
    return {
      managed: true,
      manager: framework.name,
      reason: `${framework.name} manages per-page metadata via ${framework.metaPattern}; do not splice static per-page tags into index.html`,
    };
  }

  try {
    const pkgPath = join(cwd, 'package.json');
    if (existsSync(pkgPath)) {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
      for (const dep of PER_PAGE_HEAD_PACKAGES) {
        if (dep in allDeps) {
          return {
            managed: true,
            manager: dep,
            reason: `Project uses ${dep} for per-page <head> management; splicing static tags into index.html would duplicate tags on every route`,
          };
        }
      }
    }
  } catch {
    // Unreadable package.json; fall through to HTML marker check
  }

  if (/data-rh=["']true["']|data-react-helmet|data-head-ssr/i.test(htmlContent)) {
    return {
      managed: true,
      manager: 'runtime-head-manager',
      reason: 'HTML already contains runtime head-manager markers (data-rh / data-react-helmet); update the per-page head component instead of index.html',
    };
  }

  return { managed: false };
}

// Generate fixes for SEO issues based on framework
export async function generateFixes(
  issues: SEOIssue[],
  options: FixGeneratorOptions
): Promise<GeneratedFix[]> {
  const { cwd, url } = options;

  // Detect framework if not provided
  let framework = options.framework;
  if (!framework) {
    const result = await detectFramework({ cwd });
    framework = result.success ? (result.data as FrameworkInfo) : { name: 'Unknown', metaPattern: 'html-head' as const };
  }

  const fixes: GeneratedFix[] = [];
  // Many distinct issue codes (e.g. OG_IMAGE_MISSING, OG_URL_MISSING,
  // OG_TITLE_MISSING) map to the same fix generator, which inserts the
  // whole block (all OG tags, the whole Twitter Card, etc). Without this,
  // a site missing several sub-tags in one family gets that block
  // re-inserted once per matching issue.
  const seenFixCodes = new Set<string>();

  // Find the HTML entry point for Vite/React apps
  const htmlEntry = await findHtmlEntry({ cwd });
  const htmlPath = htmlEntry.success ? (htmlEntry.data as { path: string; content: string }).path : 'index.html';
  const htmlContent = htmlEntry.success ? (htmlEntry.data as { path: string; content: string }).content : '';
  const headManager = detectPerPageHeadManager(cwd, framework, htmlContent);
  const wordpress = framework.name === 'WordPress' ? detectWordPressLayout(cwd) ?? { kind: 'theme' as const } : null;

  for (const issue of issues) {
    const fix = wordpress
      ? wordpressFix(issue, wordpress, await generateFixForIssue(issue, { cwd, url, framework, htmlPath, htmlContent, headManager }))
      : await generateFixForIssue(issue, {
      cwd,
      url,
      framework,
      htmlPath,
      htmlContent,
      headManager,
    });

    if (fix && !seenFixCodes.has(fix.issue.code)) {
      seenFixCodes.add(fix.issue.code);
      fixes.push(fix);
    }
  }

  return fixes;
}

/**
 * WordPress first; then the generic fix, kept only when it edits a file the repository really
 * has. index.html, public/robots.txt and public/sitemap.xml are not served by WordPress, so a
 * fix that would create one is returned skipped instead of written.
 */
function wordpressFix(issue: SEOIssue, layout: WordPressLayout, generic: GeneratedFix | null): GeneratedFix | null {
  const wp = generateWordPressFix(issue.code, issue.message, layout);
  if (wp) return wp;
  if (!generic || generic.skipped) return generic;
  if (generic.before === null || /(^|\/)index\.html$|^public\//.test(generic.file)) {
    return {
      ...generic,
      skipped: true,
      skipReason: `WordPress does not serve ${generic.file} from the repository; make this change in the theme or with the SEO plugin.`,
    };
  }
  return generic;
}

interface FixContext {
  cwd: string;
  url?: string;
  framework: FrameworkInfo;
  htmlPath: string;
  htmlContent: string;
  headManager: { managed: boolean; manager?: string; reason?: string };
}

async function generateFixForIssue(
  issue: SEOIssue,
  context: FixContext
): Promise<GeneratedFix | null> {
  const { cwd, url, framework, htmlPath, htmlContent } = context;
  const fullUrl = url || 'https://example.com';
  const siteName = new URL(fullUrl).hostname.replace('www.', '');

  switch (issue.code) {
    // Title issues
    case 'MISSING_TITLE':
    case 'TITLE_MISSING':  // Full audit code
    case 'TITLE_KEYWORD_MISMATCH':
    case 'TITLE_H1_KEYWORD_MISMATCH':
    case 'OUTDATED_YEAR_IN_TITLE':
      return generateTitleFix(context, siteName);

    // Meta description issues
    case 'MISSING_META_DESC':
    case 'META_DESC_MISSING':  // Full audit code
      return generateMetaDescFix(context, siteName);

    // Canonical issues
    case 'MISSING_CANONICAL':
    case 'CANONICAL_MISSING':  // Full audit code
    case 'CANONICAL_NO_HTTPS_REDIRECT':
      return generateCanonicalFix(context, fullUrl);

    // Viewport issues
    case 'MISSING_VIEWPORT':
    case 'HTML_NO_VIEWPORT':
    case 'RESPONSIVE_NO_VIEWPORT':
    case 'VIEWPORT_MISSING':  // Full audit code
      return generateViewportFix(context);

    // Open Graph issues
    case 'MISSING_OG_TAGS':
    case 'OG_TITLE_MISSING':
    case 'OG_DESC_MISSING':
    case 'OG_DESCRIPTION_MISSING':  // Full audit code
    case 'OG_IMAGE_MISSING':
    case 'OG_URL_MISSING':
    case 'OG_TYPE_MISSING':
      return generateOGFix(context, siteName, fullUrl);

    // Twitter Card issues
    case 'MISSING_TWITTER_CARD':
    case 'TWITTER_CARD_MISSING':
    case 'TWITTER_TITLE_MISSING':
    case 'TWITTER_DESC_MISSING':
    case 'TWITTER_DESCRIPTION_MISSING':  // Full audit code
    case 'TWITTER_IMAGE_MISSING':
      return generateTwitterFix(context, siteName);

    // Schema/structured data issues
    case 'MISSING_SCHEMA':
    case 'SCHEMA_MISSING':  // Full audit code
    case 'SCHEMA_ORG_MISSING':
    case 'NO_ORGANIZATION_SCHEMA':
    case 'NO_ENTITY_SCHEMA':
      return generateSchemaFix(context, siteName, fullUrl);

    // Robots.txt issues
    case 'MISSING_ROBOTS':
    case 'ROBOTS_TXT_MISSING':  // Full audit code
    case 'ROBOTS_TXT_WARNINGS':
    case 'ROBOTS_TXT_INVALID_SYNTAX':
      return generateRobotsFix(context, fullUrl);

    // Sitemap issues
    case 'MISSING_SITEMAP':
    case 'SITEMAP_MISSING':  // Full audit code
    case 'BING_SITEMAP_MISSING':
      return generateSitemapFix(context, fullUrl);

    // H1 issues
    case 'MISSING_H1':
    case 'H1_MISSING':  // Full audit code
    case 'NO_VISIBLE_HEADLINE':
    case 'H1_MISSING_KEYWORD':
      return await generateH1Fix({ cwd });

    // SPA-specific: add meta management library recommendation
    case 'SPA_NO_META_MANAGEMENT':
    case 'SPA_WITHOUT_SSR':
    case 'CLIENT_SIDE_RENDERING':
      return generateSPAMetaFix(context, framework);

    // Internal links - suggest adding links
    case 'NO_INTERNAL_LINKS':
    case 'LINKS_NO_INTERNAL':
    case 'NO_CONTENT_INTERNAL_LINKS':
      return {
        issue: { code: issue.code, message: 'No internal links found', severity: 'warning' },
        file: 'src/components/Footer.tsx',
        before: null,
        after: `// Add internal navigation links to your footer or content
// Example: <Link to="/about">About</Link>`,
        explanation: 'Add internal links to help search engines discover your content',
        skipped: true,
        skipReason: 'Requires manual content updates - add links to your navigation and content',
      };

    // Preconnect issues
    case 'GOOGLE_FONTS_NO_PRECONNECT':
    case 'MISSING_PRECONNECT':
      return generatePreconnectFix(context);

    // Favicon/icons
    case 'HTML_NO_FAVICON':
    case 'HTML_NO_APPLE_TOUCH_ICON':
    case 'FAVICON_MISSING':  // Full audit code
      return generateFaviconFix(context);

    // Charset/lang
    case 'HTML_NO_CHARSET':
    case 'HTML_NOT_UTF8':
      return generateCharsetFix(context);

    case 'HTML_NO_LANG':
    case 'LANG_ATTR_MISSING':  // Full audit code
      return generateLangFix(context);

    // AI/LLMs.txt
    case 'AI_NO_LLMS_TXT':
      return generateLlmsTxtFix(context, siteName, fullUrl);

    default:
      return null;
  }
}

function generateTitleFix(context: FixContext, siteName: string): GeneratedFix {
  const { htmlPath, htmlContent, framework } = context;

  if (framework.metaPattern === 'html-head') {
    // Vite/React - modify index.html
    const titleTag = `<title>${siteName} - Your Product Tagline</title>`;

    if (htmlContent.includes('<title>')) {
      // Replace existing title
      const before = htmlContent.match(/<title>.*?<\/title>/)?.[0] || '';
      return {
        issue: { code: 'MISSING_TITLE', message: 'Missing or empty title tag', severity: 'critical' },
        file: htmlPath,
        before,
        after: titleTag,
        explanation: 'Updated the title tag with a descriptive title',
      };
    } else {
      // Add title after <head>
      return {
        issue: { code: 'MISSING_TITLE', message: 'Missing title tag', severity: 'critical' },
        file: htmlPath,
        before: '<head>',
        after: `<head>\n    ${titleTag}`,
        explanation: 'Added a title tag to the document head',
      };
    }
  }

  // For other frameworks, provide guidance
  return {
    issue: { code: 'MISSING_TITLE', message: 'Missing title tag', severity: 'critical' },
    file: htmlPath,
    before: null,
    after: `<title>${siteName} - Your Product Tagline</title>`,
    explanation: `Add title using ${framework.name} patterns`,
  };
}

function generateMetaDescFix(context: FixContext, siteName: string): GeneratedFix {
  const { htmlPath, htmlContent, framework, headManager } = context;
  const description = `${siteName} - A brief, compelling description of your product or service. Include key features and benefits.`;

  if (headManager.managed) {
    return {
      issue: { code: 'MISSING_META_DESC', message: 'Missing meta description', severity: 'critical' },
      file: htmlPath,
      before: null,
      after: `<meta name="description" content="${description}" />`,
      explanation: `Add meta description in your per-page ${headManager.manager || framework.name} head component instead of ${htmlPath}`,
      skipped: true,
      skipReason: headManager.reason,
    };
  }

  if (framework.metaPattern === 'html-head') {
    const metaTag = `<meta name="description" content="${description}" />`;

    if (htmlContent.includes('<title>')) {
      return {
        issue: { code: 'MISSING_META_DESC', message: 'Missing meta description', severity: 'critical' },
        file: htmlPath,
        before: '</title>',
        after: `</title>\n    ${metaTag}`,
        explanation: 'Added meta description after the title tag',
      };
    } else {
      return {
        issue: { code: 'MISSING_META_DESC', message: 'Missing meta description', severity: 'critical' },
        file: htmlPath,
        before: '<head>',
        after: `<head>\n    ${metaTag}`,
        explanation: 'Added meta description to the document head',
      };
    }
  }

  return {
    issue: { code: 'MISSING_META_DESC', message: 'Missing meta description', severity: 'critical' },
    file: htmlPath,
    before: null,
    after: `<meta name="description" content="${description}" />`,
    explanation: `Add meta description using ${framework.name} patterns`,
    skipped: true,
    skipReason: `Requires framework-specific head update for ${framework.name}`,
  };
}

function generateCanonicalFix(context: FixContext, url: string): GeneratedFix {
  const { htmlPath, htmlContent, framework, headManager } = context;
  const canonicalTag = `<link rel="canonical" href="${url}" />`;

  if (headManager.managed) {
    return {
      issue: { code: 'MISSING_CANONICAL', message: 'No canonical URL specified', severity: 'warning' },
      file: htmlPath,
      before: null,
      after: canonicalTag,
      explanation: `Set per-page canonical URLs in your ${headManager.manager || framework.name} head component instead of ${htmlPath}`,
      skipped: true,
      skipReason: headManager.reason,
    };
  }

  // Check if canonical already exists
  if (htmlContent.includes('rel="canonical"') || htmlContent.includes("rel='canonical'")) {
    return {
      issue: { code: 'MISSING_CANONICAL', message: 'No canonical URL specified', severity: 'warning' },
      file: htmlPath,
      before: null,
      after: canonicalTag,
      explanation: 'Canonical URL already exists',
      skipped: true,
      skipReason: 'Canonical tag already present',
    };
  }

  if (framework.metaPattern === 'html-head') {
    return {
      issue: { code: 'MISSING_CANONICAL', message: 'No canonical URL specified', severity: 'warning' },
      file: htmlPath,
      before: '</head>',
      after: `    ${canonicalTag}\n  </head>`,
      explanation: 'Added canonical URL to prevent duplicate content issues',
    };
  }

  return {
    issue: { code: 'MISSING_CANONICAL', message: 'No canonical URL specified', severity: 'warning' },
    file: htmlPath,
    before: null,
    after: canonicalTag,
    explanation: `Add canonical URL using ${framework.name} patterns`,
    skipped: true,
    skipReason: `Requires framework-specific head update for ${framework.name}`,
  };
}

function generateViewportFix(context: FixContext): GeneratedFix {
  const { htmlPath, htmlContent, framework } = context;
  const viewportTag = '<meta name="viewport" content="width=device-width, initial-scale=1.0" />';

  if (framework.metaPattern === 'html-head' && !htmlContent.includes('viewport')) {
    return {
      issue: { code: 'MISSING_VIEWPORT', message: 'Missing viewport meta tag', severity: 'critical' },
      file: htmlPath,
      before: '<head>',
      after: `<head>\n    ${viewportTag}`,
      explanation: 'Added viewport meta tag for mobile responsiveness',
    };
  }

  return {
    issue: { code: 'MISSING_VIEWPORT', message: 'Missing viewport meta tag', severity: 'critical' },
    file: htmlPath,
    before: null,
    after: viewportTag,
    explanation: 'Add viewport meta tag for mobile-first indexing',
  };
}

function generateOGFix(context: FixContext, siteName: string, url: string): GeneratedFix {
  const { htmlPath, htmlContent, framework, headManager } = context;

  if (headManager.managed) {
    const fwFix = getFrameworkSpecificFix(framework, {
      siteName,
      siteUrl: url,
      title: `${siteName} - Your tagline here`,
      description: `${siteName} - A compelling description of your product or service.`,
      image: `${url.replace(/\/$/, '')}/og-image.png`,
    });
    return {
      issue: { code: 'MISSING_OG_TAGS', message: 'Missing Open Graph tags', severity: 'warning' },
      file: fwFix.file,
      before: null,
      after: fwFix.code,
      explanation: `Add Open Graph tags in your per-page ${headManager.manager || framework.name} head component instead of splicing static tags into ${htmlPath}`,
      skipped: true,
      skipReason: headManager.reason,
    };
  }

  // Check which OG tags are missing
  const missingTags: string[] = [];
  if (!htmlContent.includes('og:image')) {
    missingTags.push(`<meta property="og:image" content="${url}/og-image.png" />`);
  }
  if (!htmlContent.includes('og:url')) {
    missingTags.push(`<meta property="og:url" content="${url}" />`);
  }

  if (missingTags.length === 0) {
    return {
      issue: { code: 'MISSING_OG_TAGS', message: 'Missing Open Graph tags', severity: 'warning' },
      file: htmlPath,
      before: null,
      after: '',
      explanation: 'All essential OG tags are present',
      skipped: true,
      skipReason: 'OG tags already exist',
    };
  }

  const ogTags = `<!-- RankCLI: Missing OG tags -->\n    ${missingTags.join('\n    ')}`;

  return {
    issue: { code: 'MISSING_OG_TAGS', message: 'Missing Open Graph tags', severity: 'warning' },
    file: htmlPath,
    before: '</head>',
    after: `    ${ogTags}\n  </head>`,
    explanation: `Added missing Open Graph meta tags: ${missingTags.length} tag(s)`,
  };
}

function generateTwitterFix(context: FixContext, siteName: string): GeneratedFix {
  const { htmlPath, framework, headManager, url } = context;

  if (headManager.managed) {
    const fullUrl = url || 'https://example.com';
    const fwFix = getFrameworkSpecificFix(framework, {
      siteName,
      siteUrl: fullUrl,
      title: `${siteName} - Your tagline here`,
      description: `${siteName} - A compelling description of your product or service.`,
      image: `${fullUrl.replace(/\/$/, '')}/og-image.png`,
    });
    return {
      issue: { code: 'MISSING_TWITTER_CARD', message: 'Missing Twitter Card meta tags', severity: 'info' },
      file: fwFix.file,
      before: null,
      after: fwFix.code,
      explanation: `Add Twitter Card tags in your per-page ${headManager.manager || framework.name} head component instead of splicing static tags into ${htmlPath}`,
      skipped: true,
      skipReason: headManager.reason,
    };
  }

  const twitterTags = `<!-- Twitter -->
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${siteName} - Your Product Tagline" />
    <meta name="twitter:description" content="A compelling description for Twitter sharing." />
    <meta name="twitter:image" content="/og-image.png" />`;

  return {
    issue: { code: 'MISSING_TWITTER_CARD', message: 'Missing Twitter Card meta tags', severity: 'info' },
    file: htmlPath,
    before: '</head>',
    after: `    ${twitterTags}\n  </head>`,
    explanation: 'Added Twitter Card meta tags for better X/Twitter sharing',
  };
}

function generateSchemaFix(context: FixContext, siteName: string, url: string): GeneratedFix {
  const { htmlPath, htmlContent, framework, headManager } = context;

  // Shared with the deterministic fixer via pageSchemaGraph so both paths emit the same
  // thing (rankcli #20). The Organization matters: NO_ORGANIZATION_SCHEMA and
  // NO_ENTITY_SCHEMA are dispatched here, and neither is satisfied by a WebSite or
  // WebPage alone.
  const $ = cheerio.load(htmlContent || '');
  const title = $('title').first().text().trim();
  const description = ($('meta[name="description"]').attr('content') || '').trim();
  let origin = url;
  try {
    origin = new URL(url).origin;
  } catch {
    // keep the url as given
  }

  const graph = pageSchemaGraph({
    siteName,
    siteUrl: origin,
    pageUrl: url,
    pageTitle: title,
    description,
  });
  const types = graph.map(node => node['@type']).join(' + ');

  const schemaScript = `<script type="application/ld+json">
${JSON.stringify(graph, null, 2)}
    </script>`;

  if (headManager.managed) {
    return {
      issue: { code: 'MISSING_SCHEMA', message: 'No JSON-LD structured data found', severity: 'warning' },
      file: htmlPath,
      before: null,
      after: schemaScript,
      explanation: `Emit ${types} JSON-LD from your per-page ${headManager.manager || framework.name} head component instead of splicing static JSON-LD into ${htmlPath}`,
      skipped: true,
      skipReason: headManager.reason,
    };
  }

  return {
    issue: { code: 'MISSING_SCHEMA', message: 'No JSON-LD structured data found', severity: 'warning' },
    file: htmlPath,
    before: '</head>',
    after: `    ${schemaScript}\n  </head>`,
    explanation: `Added ${types} JSON-LD built from the page's own title and description`,
  };
}

function generateRobotsFix(context: FixContext, url: string): GeneratedFix {
  const robotsTxt = `# robots.txt for ${new URL(url).hostname}
User-agent: *
Allow: /

# Sitemap
Sitemap: ${url}/sitemap.xml`;

  return {
    issue: { code: 'MISSING_ROBOTS', message: 'No robots.txt file found', severity: 'warning' },
    file: 'public/robots.txt',
    before: null,
    after: robotsTxt,
    explanation: 'Created robots.txt to provide crawling instructions to search engines',
  };
}

function generateSitemapFix(context: FixContext, url: string): GeneratedFix {
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${url}</loc>
    <lastmod>${new Date().toISOString().split('T')[0]}</lastmod>
    <priority>1.0</priority>
  </url>
</urlset>`;

  return {
    issue: { code: 'MISSING_SITEMAP', message: 'No sitemap.xml found', severity: 'warning' },
    file: 'public/sitemap.xml',
    before: null,
    after: sitemap,
    explanation: 'Created sitemap.xml to help search engines discover all pages',
  };
}

function generateSPAMetaFix(context: FixContext, framework: FrameworkInfo): GeneratedFix {
  const { url } = context;
  const fullUrl = url || 'https://example.com';
  const siteName = new URL(fullUrl).hostname.replace('www.', '').split('.')[0];
  const capitalizedName = siteName.charAt(0).toUpperCase() + siteName.slice(1);
  
  const generatedCode = getFrameworkSpecificFix(framework, {
    siteName: capitalizedName,
    siteUrl: fullUrl,
    title: `${capitalizedName} - Your tagline here`,
    description: `${capitalizedName} - A compelling description of your product or service.`,
    image: `${fullUrl}/og-image.png`,
  });

  const installInstructions = generatedCode.installCommands 
    ? `\n\nInstall: ${generatedCode.installCommands.join(' && ')}`
    : '';

  return {
    issue: { code: 'SPA_NO_META_MANAGEMENT', message: 'SPA without dynamic meta tag management', severity: 'warning' },
    file: generatedCode.file,
    before: null,
    after: generatedCode.code,
    explanation: generatedCode.explanation + installInstructions,
  };
}

function generatePreconnectFix(context: FixContext): GeneratedFix {
  const { htmlPath, htmlContent } = context;

  const preconnects = `<!-- Preconnect to external origins -->
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />`;

  return {
    issue: { code: 'MISSING_PRECONNECT', message: 'Missing preconnect hints', severity: 'info' },
    file: htmlPath,
    before: '<head>',
    after: `<head>\n    ${preconnects}`,
    explanation: 'Added preconnect hints to speed up loading of external resources',
  };
}

function generateFaviconFix(context: FixContext): GeneratedFix {
  const { htmlPath } = context;

  const faviconTags = `<!-- Favicons -->
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png" />
    <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />`;

  return {
    issue: { code: 'HTML_NO_FAVICON', message: 'Missing favicon', severity: 'info' },
    file: htmlPath,
    before: '<head>',
    after: `<head>\n    ${faviconTags}`,
    explanation: 'Added favicon links. Create favicon files in public/ directory.',
  };
}

function generateCharsetFix(context: FixContext): GeneratedFix {
  const { htmlPath, htmlContent } = context;

  if (htmlContent.includes('charset')) {
    return {
      issue: { code: 'HTML_NO_CHARSET', message: 'Missing charset', severity: 'warning' },
      file: htmlPath,
      before: null,
      after: '<meta charset="UTF-8" />',
      skipped: true,
      skipReason: 'Charset already defined',
      explanation: 'Charset is already present',
    };
  }

  return {
    issue: { code: 'HTML_NO_CHARSET', message: 'Missing charset declaration', severity: 'warning' },
    file: htmlPath,
    before: '<head>',
    after: '<head>\n    <meta charset="UTF-8" />',
    explanation: 'Added UTF-8 charset declaration as first element in head',
  };
}

function generateLangFix(context: FixContext): GeneratedFix {
  const { htmlPath, htmlContent } = context;

  if (htmlContent.includes('<html') && !htmlContent.includes('lang=')) {
    return {
      issue: { code: 'HTML_NO_LANG', message: 'Missing lang attribute', severity: 'warning' },
      file: htmlPath,
      before: '<html>',
      after: '<html lang="en">',
      explanation: 'Added lang attribute for accessibility and SEO',
    };
  }

  return {
    issue: { code: 'HTML_NO_LANG', message: 'Missing lang attribute', severity: 'warning' },
    file: htmlPath,
    before: '<html',
    after: '<html lang="en"',
    explanation: 'Added lang attribute for accessibility and SEO',
  };
}

function generateLlmsTxtFix(context: FixContext, siteName: string, url: string): GeneratedFix {
  const llmsTxt = `# ${siteName}
> ${siteName} - A brief description of your product/service

## About
${siteName} is... [Add your description here]

## Features
- Feature 1
- Feature 2
- Feature 3

## Links
- Homepage: ${url}
- Documentation: ${url}/docs
- API: ${url}/api

## Contact
- Email: hello@${new URL(url).hostname}
`;

  return {
    issue: { code: 'AI_NO_LLMS_TXT', message: 'No llms.txt file for AI crawlers', severity: 'info' },
    file: 'public/llms.txt',
    before: null,
    after: llmsTxt,
    explanation: 'Created llms.txt to help AI systems understand your site. Customize the content.',
  };
}

// Apply fixes to the codebase
export async function applyFixes(
  fixes: GeneratedFix[],
  options: { cwd: string; dryRun?: boolean }
): Promise<{ applied: GeneratedFix[]; skipped: GeneratedFix[] }> {
  const { cwd, dryRun = false } = options;
  const applied: GeneratedFix[] = [];
  const skipped: GeneratedFix[] = [];

  for (const fix of fixes) {
    if (fix.skipped) {
      skipped.push(fix);
      continue;
    }

    try {
      const filePath = join(cwd, fix.file);

      if (dryRun) {
        applied.push({ ...fix, applied: false });
        continue;
      }

      if (fix.before === null) {
        // Create new file
        const dir = join(cwd, fix.file.split('/').slice(0, -1).join('/'));
        if (dir !== cwd && !existsSync(dir)) {
          const { mkdirSync } = await import('fs');
          mkdirSync(dir, { recursive: true });
        }
        writeFileSync(filePath, fix.after, 'utf-8');
        applied.push({ ...fix, applied: true });
      } else if (existsSync(filePath)) {
        // Modify existing file
        let content = readFileSync(filePath, 'utf-8');
        if (content.includes(fix.before)) {
          content = content.replace(fix.before, fix.after);
          writeFileSync(filePath, content, 'utf-8');
          applied.push({ ...fix, applied: true });
        } else {
          skipped.push({ ...fix, skipped: true, skipReason: 'Pattern not found in file' });
        }
      } else {
        skipped.push({ ...fix, skipped: true, skipReason: 'File not found' });
      }
    } catch (error) {
      skipped.push({
        ...fix,
        skipped: true,
        skipReason: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  return { applied, skipped };
}
