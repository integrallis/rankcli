/**
 * llms.txt Check
 *
 * llms.txt is a proposed standard (https://llmstxt.org/) for providing
 * context to Large Language Models about a website.
 *
 * The file is a Markdown document at /llms.txt that contains:
 * - Brief description of the site/organization
 * - Links to important pages
 * - Optional detailed content at /llms-full.txt
 *
 * Format:
 * # Site Name
 * > Brief description
 *
 * ## Section
 * - [Link Text](url): Description
 */

import { httpGet, looksLikeHtmlFallback, type HttpResponse } from '../../utils/http.js';
import type { AuditIssue } from '../types.js';
import { isDefinitelyBroken } from './links.js';

export interface LlmsTxtData {
  exists: boolean;
  fullVersionExists: boolean;
  content?: string;
  structure: {
    hasTitle: boolean;
    hasDescription: boolean;
    hasSections: boolean;
    hasLinks: boolean;
    linkCount: number;
  };
  contentLength: number;
  brokenLinks?: string[];
}

/**
 * What a request for /llms.txt (or /llms-full.txt) got back. Only `published` is the file:
 * a 200 is not enough on its own (rankcli #44). In a 500-site study a JSON reply and a 1x1 GIF
 * both passed as llms.txt files, and an SPA catch-all or a redirect to the home page answers
 * 200 for any path.
 */
export type LlmsTxtResponseKind =
  | 'published'   // 200, UTF-8 text, at the path that was asked for
  | 'not-found'   // 4xx/5xx
  | 'redirect'    // 200 only after a redirect to another path
  | 'html'        // an HTML page, whatever the content type says
  | 'non-text'    // JSON, an image, binary data
  | 'empty';      // 200 with nothing in it

export interface LlmsTxtResponseClass {
  kind: LlmsTxtResponseKind;
  /** The body, when it is text. */
  text?: string;
  /** Where the request ended up, for a redirect. */
  finalUrl?: string;
  contentType?: string;
}

const TEXT_TYPES = /^(text\/plain|text\/markdown|text\/x-markdown)\b/i;

/**
 * Sort a /llms.txt response into the file or one of the ways a site answers without one.
 * Plain text that is a file but does not follow the convention (no "# " title, no links) is
 * `published`: it is reported as malformed by the structure checks, not as missing.
 */
export function classifyLlmsTxtResponse(
  response: Pick<HttpResponse<unknown>, 'status' | 'data' | 'headers' | 'url'>,
  requestedUrl: string
): LlmsTxtResponseClass {
  const contentType = response.headers?.['content-type'] || '';
  if (response.status !== 200) return { kind: 'not-found', contentType };

  const requestedPath = new URL(requestedUrl).pathname;
  if (response.url) {
    try {
      const finalPath = new URL(response.url).pathname;
      if (finalPath !== requestedPath) return { kind: 'redirect', finalUrl: response.url, contentType };
    } catch {
      // An unparseable final URL tells us nothing; judge the body.
    }
  }

  // httpGet parses application/json into an object.
  if (typeof response.data !== 'string') return { kind: 'non-text', contentType };
  const body = response.data;

  if (looksLikeHtmlFallback(body, contentType)) return { kind: 'html', contentType };
  if (contentType && !TEXT_TYPES.test(contentType)) {
    // Some hosts serve .txt as application/octet-stream; let the body decide those.
    if (!/^application\/octet-stream\b/i.test(contentType)) return { kind: 'non-text', contentType };
  }
  // Bytes that did not decode as UTF-8 text (an image, a zip) come back as U+FFFD or NUL.
  if (/[\u0000\uFFFD]/.test(body.slice(0, 4096))) return { kind: 'non-text', contentType };
  const trimmed = body.trim();
  if (!trimmed) return { kind: 'empty', contentType };
  // HTML served as text/plain still is an HTML page.
  if (/^<(!doctype html|html|head|body)\b/i.test(trimmed)) return { kind: 'html', contentType };
  // JSON served as text/plain.
  if (/^[[{]/.test(trimmed)) {
    try {
      JSON.parse(trimmed);
      return { kind: 'non-text', contentType };
    } catch {
      // Not JSON: a markdown file can start with a link in brackets.
    }
  }
  return { kind: 'published', text: body, contentType };
}

// Bounds how many links we probe per audit - llms.txt files are meant to be
// short curated indexes, not full sitemaps, so this should never legitimately
// truncate a well-formed file.
const MAX_LINKS_TO_CHECK = 20;

export function extractLlmsTxtLinks(content: string, baseUrl: string): string[] {
  const linkMatches = content.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g);
  const urls: string[] = [];
  for (const match of linkMatches) {
    try {
      const resolved = new URL(match[2], baseUrl);
      // Skip mailto:, tel:, etc - only http(s) links are worth link-checking.
      if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
        urls.push(resolved.href);
      }
    } catch {
      // Malformed link - skip.
    }
  }
  return urls;
}

/**
 * Links that are really gone: 404, 410 or a server error (see isDefinitelyBroken). A 401, 403,
 * 405, 429 or 999 means a host refuses automated clients (npm answers 403 to anything that is
 * not a browser, rankcli #34, item 2), and a 400 means an endpoint was called without its
 * parameters (docs.github.com/api/article without ?pathname=, rankcli #74); neither is broken.
 * A third-party host that cannot be reached at all is "could not verify", not broken; the
 * site's own host is.
 */
async function findBrokenLinks(urls: string[], baseUrl: string): Promise<string[]> {
  const toCheck = urls.slice(0, MAX_LINKS_TO_CHECK);
  const ownHost = new URL(baseUrl).hostname.replace(/^www\./, '');
  const results = await Promise.all(
    toCheck.map(async (linkUrl) => {
      try {
        return (await isDefinitelyBroken(linkUrl)) ? linkUrl : null;
      } catch {
        const sameHost = new URL(linkUrl).hostname.replace(/^www\./, '') === ownHost;
        return sameHost ? linkUrl : null;
      }
    })
  );
  return results.filter((url): url is string => url !== null);
}

export async function analyzeLlmsTxt(
  url: string
): Promise<{ issues: AuditIssue[]; data: LlmsTxtData }> {
  const issues: AuditIssue[] = [];
  const parsedUrl = new URL(url);
  const baseUrl = parsedUrl.origin;

  // Check for llms.txt
  const llmsTxtUrl = new URL('/llms.txt', baseUrl).href;
  const llmsFullUrl = new URL('/llms-full.txt', baseUrl).href;

  let exists = false;
  let fullVersionExists = false;
  let content: string | undefined;
  let structure = {
    hasTitle: false,
    hasDescription: false,
    hasSections: false,
    hasLinks: false,
    linkCount: 0,
  };
  let contentLength = 0;
  let brokenLinks: string[] = [];

  try {
    // Check main llms.txt
    const response = await httpGet<string>(llmsTxtUrl, {
      timeout: 10000,
      validateStatus: () => true,
    });

    // A 200 is not the file: an SPA catch-all answers every unknown path with its own HTML, a
    // redirect lands on the home page, and some hosts answer JSON or an image. Treated as
    // content, any of those was analysed as an llms.txt (rankcli #44). ai-readiness.ts's
    // checkLlmsTxt reports which of these it was; this analyzer only judges a real file.
    const main = classifyLlmsTxtResponse(response, llmsTxtUrl);
    if (main.kind === 'published' && main.text !== undefined) {
      exists = true;
      content = main.text;
      contentLength = content.length;
      structure = analyzeStructure(content);
    }

    // Check for full version
    const fullResponse = await httpGet<string>(llmsFullUrl, {
      timeout: 10000,
      validateStatus: () => true,
    });

    if (classifyLlmsTxtResponse(fullResponse, llmsFullUrl).kind === 'published') {
      fullVersionExists = true;
    }
  } catch {
    // Network error, treat as not existing
  }

  // Generate issues
  if (!exists) {
    issues.push({
      code: 'AI_NO_LLMS_TXT',
      severity: 'notice',
      category: 'ai-readiness',
      title: 'No llms.txt',
      description: 'No /llms.txt. It is a convention for coding agents and documentation sites (Lighthouse 13.3 audits it; Anthropic, OpenAI, Stripe, Vercel and Supabase publish one for their docs). No search engine or answer engine reads it: Google says it neither helps nor harms, and in a 137,000-domain study 97 percent of the files received no request in a month.',
      impact: 'None on search or AI answers. A documentation site gains a curated index for the agents that look for one.',
      howToFix: 'For a documentation site, publish /llms.txt: an H1 with the project name, a one-line blockquote description, then markdown links with a short description each (the Lighthouse criteria). For a marketing site, ignore this notice. See https://llmstxt.org/.',
      affectedUrls: [llmsTxtUrl],
      details: {
        specification: 'https://llmstxt.org/',
        exampleFormat: `# Site Name

> Brief description of your site

## About
- [About Us](/about): Learn more about our company

## Products
- [Product A](/products/a): Description of product A
- [Product B](/products/b): Description of product B

## Documentation
- [Docs](/docs): Full documentation`,
      },
    });
  } else {
    // Check structure quality
    if (!structure.hasTitle) {
      issues.push({
        code: 'AI_LLMS_TXT_NO_TITLE',
        severity: 'notice',
        category: 'ai-readiness',
        title: 'llms.txt missing title heading',
        description: 'Your llms.txt file should start with a # heading containing your site/organization name.',
        impact: 'LLMs may not properly identify your site.',
        howToFix: 'Add a title heading at the top: # Your Site Name',
        affectedUrls: [llmsTxtUrl],
      });
    }

    if (!structure.hasDescription) {
      issues.push({
        code: 'AI_LLMS_TXT_NO_DESCRIPTION',
        severity: 'notice',
        category: 'ai-readiness',
        title: 'llms.txt missing description',
        description: 'Your llms.txt should include a brief description (blockquote starting with >) explaining what your site/organization does.',
        impact: 'LLMs may not understand your site\'s purpose.',
        howToFix: 'Add a description blockquote after the title: > Brief description of your site',
        affectedUrls: [llmsTxtUrl],
      });
    }

    if (!structure.hasLinks || structure.linkCount < 3) {
      issues.push({
        code: 'AI_LLMS_TXT_FEW_LINKS',
        severity: 'notice',
        category: 'ai-readiness',
        title: 'llms.txt has few navigation links',
        description: `Your llms.txt only has ${structure.linkCount} link(s). Include links to your most important pages to help LLMs navigate your content.`,
        impact: 'LLMs may miss important content on your site.',
        howToFix: 'Add more links in Markdown format: - [Page Title](/path): Brief description',
        affectedUrls: [llmsTxtUrl],
      });
    }

    if (contentLength < 200) {
      issues.push({
        code: 'AI_LLMS_TXT_TOO_SHORT',
        severity: 'notice',
        category: 'ai-readiness',
        title: 'llms.txt content is very short',
        description: `Your llms.txt is only ${contentLength} characters. Consider adding more context about your site.`,
        impact: 'LLMs may not have enough context to properly represent your site.',
        howToFix: 'Expand your llms.txt with more sections, descriptions, and links to key content.',
        affectedUrls: [llmsTxtUrl],
      });
    }

    if (structure.hasLinks && content) {
      brokenLinks = await findBrokenLinks(extractLlmsTxtLinks(content, baseUrl), baseUrl);
      if (brokenLinks.length > 0) {
        issues.push({
          code: 'AI_LLMS_TXT_BROKEN_LINKS',
          severity: 'warning',
          category: 'ai-readiness',
          title: 'llms.txt links to broken pages',
          description: `${brokenLinks.length} of the links in your llms.txt return an error or don't resolve: ${brokenLinks.slice(0, 5).join(', ')}${brokenLinks.length > 5 ? ', ...' : ''}`,
          impact: 'LLMs following these links to understand your site will hit dead ends, undermining the whole point of curating this file.',
          howToFix: 'Fix or remove the broken links so llms.txt stays an accurate, trustworthy index of your content.',
          affectedUrls: brokenLinks,
        });
      }
    }
  }

  return {
    issues,
    data: {
      exists,
      fullVersionExists,
      content: content?.substring(0, 1000), // Truncate for data
      structure,
      contentLength,
      ...(brokenLinks.length > 0 ? { brokenLinks } : {}),
    },
  };
}

function analyzeStructure(content: string): LlmsTxtData['structure'] {
  const lines = content.split('\n');

  let hasTitle = false;
  let hasDescription = false;
  let hasSections = false;
  let hasLinks = false;
  let linkCount = 0;

  for (const line of lines) {
    const trimmed = line.trim();

    // Check for title (# heading at start)
    if (trimmed.startsWith('# ') && !trimmed.startsWith('## ')) {
      hasTitle = true;
    }

    // Check for description (blockquote)
    if (trimmed.startsWith('>')) {
      hasDescription = true;
    }

    // Check for sections (## headings)
    if (trimmed.startsWith('## ')) {
      hasSections = true;
    }

    // Check for Markdown links
    const linkMatches = trimmed.match(/\[([^\]]+)\]\(([^)]+)\)/g);
    if (linkMatches) {
      hasLinks = true;
      linkCount += linkMatches.length;
    }
  }

  return {
    hasTitle,
    hasDescription,
    hasSections,
    hasLinks,
    linkCount,
  };
}
