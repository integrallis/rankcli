import { httpGet } from '../utils/http.js';
import * as cheerio from 'cheerio';
import type { CrawlResult, MetaData, HeadingStructure, ImageInfo, LinkInfo, SchemaData, ToolResult } from '../types.js';

export async function crawlUrl(params: { url: string }): Promise<ToolResult> {
  const { url } = params;

  try {
    const start = Date.now();
    const response = await httpGet<string>(url, {
      
      timeout: 30000,
      validateStatus: () => true,
    });
    const loadTime = Date.now() - start;

    const result: CrawlResult = {
      url,
      html: response.data,
      statusCode: response.status,
      headers: response.headers as Record<string, string>,
      loadTime,
    };

    return { success: true, data: result };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error crawling URL'
    };
  }
}

export async function extractMeta(params: { html: string; url: string }): Promise<ToolResult> {
  const { html } = params;

  try {
    const $ = cheerio.load(html);

    const collectMeta = (selector: string): string[] => {
      const vals: string[] = [];
      $(selector).each((_, el) => {
        const content = $(el).attr('content');
        if (content !== undefined) vals.push(content.trim());
      });
      return vals;
    };

    const descriptions = collectMeta('meta[name="description"]');
    const canonicalUrls: string[] = [];
    $('link[rel="canonical"]').each((_, el) => {
      const href = $(el).attr('href');
      if (href !== undefined) canonicalUrls.push(href.trim());
    });

    const ogTitles = collectMeta('meta[property="og:title"], meta[name="og:title"]');
    const ogDescriptions = collectMeta('meta[property="og:description"], meta[name="og:description"]');
    const ogImages = collectMeta('meta[property="og:image"], meta[name="og:image"]');
    const ogUrls = collectMeta('meta[property="og:url"], meta[name="og:url"]');
    const ogTypes = collectMeta('meta[property="og:type"], meta[name="og:type"]');
    const ogSiteNames = collectMeta('meta[property="og:site_name"], meta[name="og:site_name"]');

    const twCards = collectMeta('meta[name="twitter:card"], meta[property="twitter:card"]');
    const twTitles = collectMeta('meta[name="twitter:title"], meta[property="twitter:title"]');
    const twDescriptions = collectMeta('meta[name="twitter:description"], meta[property="twitter:description"]');
    const twImages = collectMeta('meta[name="twitter:image"], meta[property="twitter:image"]');
    const twSites = collectMeta('meta[name="twitter:site"], meta[property="twitter:site"]');

    const allValues: Record<string, string[]> = {
      description: descriptions,
      canonical: canonicalUrls,
      'og:title': ogTitles,
      'og:description': ogDescriptions,
      'og:image': ogImages,
      'og:url': ogUrls,
      'og:type': ogTypes,
      'og:site_name': ogSiteNames,
      'twitter:card': twCards,
      'twitter:title': twTitles,
      'twitter:description': twDescriptions,
      'twitter:image': twImages,
      'twitter:site': twSites,
    };

    const duplicates: Record<string, string[]> = {};
    for (const [key, vals] of Object.entries(allValues)) {
      if (vals.length > 1) {
        duplicates[key] = vals;
      }
    }

    const meta: MetaData = {
      title: $('title').first().text().trim() || undefined,
      description: descriptions[0],
      canonical: canonicalUrls[0],
      canonicalUrls,
      robots: $('meta[name="robots"]').attr('content'),
      viewport: $('meta[name="viewport"]').attr('content'),
      charset: $('meta[charset]').attr('charset') || $('meta[http-equiv="Content-Type"]').attr('content'),
      openGraph: {
        title: ogTitles[0],
        description: ogDescriptions[0],
        image: ogImages[0],
        images: ogImages,
        url: ogUrls[0],
        type: ogTypes[0],
        siteName: ogSiteNames[0],
      },
      twitter: {
        card: twCards[0],
        title: twTitles[0],
        description: twDescriptions[0],
        image: twImages[0],
        site: twSites[0],
      },
      other: {},
      allValues,
      duplicates,
    };

    // Extract other meta tags
    $('meta').each((_, el) => {
      const name = $(el).attr('name') || $(el).attr('property');
      const content = $(el).attr('content');
      if (name && content && !name.startsWith('og:') && !name.startsWith('twitter:')) {
        if (!['description', 'robots', 'viewport'].includes(name)) {
          meta.other[name] = content;
        }
      }
    });

    return { success: true, data: meta };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Error extracting meta'
    };
  }
}

export async function analyzeHeadings(params: { html: string }): Promise<ToolResult> {
  const { html } = params;

  try {
    const $ = cheerio.load(html);
    const headings: HeadingStructure[] = [];

    $('h1, h2, h3, h4, h5, h6').each((_, el) => {
      const tag = el.tagName.toLowerCase();
      headings.push({
        tag,
        text: $(el).text().trim(),
        level: parseInt(tag.charAt(1), 10),
      });
    });

    return { success: true, data: headings };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Error analyzing headings'
    };
  }
}

export async function extractImages(params: { html: string }): Promise<ToolResult> {
  const { html } = params;

  try {
    const $ = cheerio.load(html);
    const images: ImageInfo[] = [];

    $('img').each((_, el) => {
      images.push({
        src: $(el).attr('src') || '',
        alt: $(el).attr('alt') || null,
        width: $(el).attr('width'),
        height: $(el).attr('height'),
        loading: $(el).attr('loading'),
      });
    });

    return { success: true, data: images };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Error extracting images'
    };
  }
}

export async function extractLinks(params: { html: string; baseUrl: string }): Promise<ToolResult> {
  const { html, baseUrl } = params;

  try {
    const $ = cheerio.load(html);
    const links: LinkInfo[] = [];
    const baseHostname = new URL(baseUrl).hostname;

    $('a[href]').each((_, el) => {
      const href = $(el).attr('href') || '';
      const rel = $(el).attr('rel') || '';

      let isInternal = false;
      try {
        if (href.startsWith('/') || href.startsWith('#')) {
          isInternal = true;
        } else {
          const linkHostname = new URL(href).hostname;
          isInternal = linkHostname === baseHostname;
        }
      } catch {
        isInternal = true; // Relative URLs are internal
      }

      links.push({
        href,
        text: $(el).text().trim(),
        isInternal,
        isNofollow: rel.includes('nofollow'),
      });
    });

    return { success: true, data: links };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Error extracting links'
    };
  }
}

export async function extractSchema(params: { html: string }): Promise<ToolResult> {
  const { html } = params;

  try {
    const $ = cheerio.load(html);
    const schemas: SchemaData[] = [];

    $('script[type="application/ld+json"]').each((_, el) => {
      try {
        const content = $(el).html();
        if (content) {
          const data = JSON.parse(content);
          schemas.push({
            type: data['@type'] || 'Unknown',
            data,
          });
        }
      } catch {
        // Skip invalid JSON-LD
      }
    });

    return { success: true, data: schemas };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Error extracting schema'
    };
  }
}

export async function checkRobots(params: { url: string }): Promise<ToolResult> {
  try {
    const baseUrl = new URL(params.url);
    const robotsUrl = `${baseUrl.protocol}//${baseUrl.host}/robots.txt`;

    const response = await httpGet<string>(robotsUrl, {
      
      timeout: 10000,
      validateStatus: () => true,
    });

    if (response.status === 200) {
      return {
        success: true,
        data: {
          exists: true,
          content: response.data,
          url: robotsUrl,
        }
      };
    }

    return {
      success: true,
      data: {
        exists: false,
        url: robotsUrl,
      }
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Error checking robots.txt'
    };
  }
}

export async function checkSitemap(params: { url: string }): Promise<ToolResult> {
  try {
    const baseUrl = new URL(params.url);
    const sitemapUrls = [
      `${baseUrl.protocol}//${baseUrl.host}/sitemap.xml`,
      `${baseUrl.protocol}//${baseUrl.host}/sitemap_index.xml`,
      `${baseUrl.protocol}//${baseUrl.host}/sitemap/sitemap.xml`,
    ];

    for (const sitemapUrl of sitemapUrls) {
      try {
        const response = await httpGet<string>(sitemapUrl, {
          
          timeout: 10000,
        });

        if (response.status === 200 && response.data.includes('<?xml')) {
          // Parse sitemap to get URL count
          const $ = cheerio.load(response.data, { xmlMode: true });
          const urlCount = $('url').length || $('sitemap').length;

          return {
            success: true,
            data: {
              exists: true,
              url: sitemapUrl,
              urlCount,
              content: response.data.substring(0, 2000), // First 2KB
            }
          };
        }
      } catch {
        // Try next URL
      }
    }

    return {
      success: true,
      data: {
        exists: false,
      }
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Error checking sitemap'
    };
  }
}
