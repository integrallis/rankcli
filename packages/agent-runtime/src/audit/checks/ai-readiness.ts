// AI/LLM Readiness Checks
// Checks for llms.txt, AI bot blocking, and JS rendering ratio

import { httpGet, looksLikeHtmlFallback } from '../../utils/http.js';
import * as cheerio from 'cheerio';
import type { AuditIssue } from '../types.js';
import { ISSUE_DEFINITIONS } from '../types.js';
import { checkAgentExperience, type AgentExperienceData } from './agent-experience.js';
import { classifyLlmsTxtResponse, type LlmsTxtResponseKind } from './llms-txt.js';
import { KNOWN_BOTS, type BotClass, type KnownBot } from './ai-bots.js';
import { parseRobotsTxt, rootAccess, namesAgent, type ParsedRobotsTxt, type RootAccess } from '../robots.js';

export interface LlmsTxtResult {
  exists: boolean;
  content?: string;
  valid: boolean;
  errors: string[];
}

export interface AIBotBlockingResult {
  robotsExists: boolean;
  blockedBots: string[];
  allowedBots: string[];
  /** Every AI crawler (search, user-triggered and training) is disallowed. */
  allBlocked: boolean;
  /** AI crawlers robots.txt names in a User-agent line of their own, allowed or disallowed. */
  namedBots: string[];
  /**
   * Bots allowed at "/" but not at an ordinary page (e.g. `Disallow: /` with `Allow: /$`):
   * they count as allowed above, yet can read the home page only.
   */
  homePageOnly: string[];
  /** The same verdicts grouped by what each bot is for (see ai-bots.ts). */
  classes: Record<BotClass, { allowed: string[]; disallowed: string[] }>;
  // The Content Signals robots.txt extension (Content-Signal: search=yes,
  // ai-train=no,use=reference) - the mechanism Cloudflare's Sep 2026 AI
  // Crawl Control update actually reads, distinct from and in addition to
  // per-bot User-agent/Disallow rules. Null if no such line is present.
  contentSignal: string | null;
}

export interface CloudflareAICrawlerGateResult {
  behindCloudflare: boolean;
  hasExplicitAIRules: boolean;
  ambiguous: boolean; // behind Cloudflare with no explicit AI crawler rules
}

export interface AIReadinessData {
  llmsTxt: LlmsTxtResult;
  botBlocking: AIBotBlockingResult;
  jsRenderingRatio: number; // 0-100%
  cloudflareAIGate: CloudflareAICrawlerGateResult;
  agentExperience: AgentExperienceData;
}

/** The finding for each way /llms.txt can answer without being the file. */
const LLMS_TXT_NOT_PUBLISHED: Record<Exclude<LlmsTxtResponseKind, 'published'>, { code: keyof typeof ISSUE_DEFINITIONS; error: string }> = {
  'not-found': { code: 'LLMS_TXT_MISSING', error: 'File not found' },
  empty: { code: 'LLMS_TXT_MISSING', error: 'File not found (the site answered 200 with an empty body)' },
  html: { code: 'LLMS_TXT_SERVES_HTML', error: 'File not found (the site served an HTML page)' },
  redirect: { code: 'LLMS_TXT_REDIRECTS', error: 'File not found (the site redirected to another page)' },
  'non-text': { code: 'LLMS_TXT_NOT_TEXT', error: 'File not found (the site served non-text content)' },
};

/**
 * Check for llms.txt file
 * See: https://llmstxt.org/
 */
export async function checkLlmsTxt(baseUrl: string): Promise<{ issues: AuditIssue[]; data: LlmsTxtResult }> {
  const issues: AuditIssue[] = [];
  const url = new URL('/llms.txt', baseUrl).href;

  try {
    const response = await httpGet<string>(url, {
      timeout: 10000,
      validateStatus: () => true,
    });

    // A 200 is not evidence the file exists (rankcli #44): a single-page app answers every
    // unknown path with its own HTML, a catch-all redirect lands on the home page, and some
    // hosts answer JSON or an image. Each of those used to be validated as an llms.txt and
    // reported as "invalid" - or, for JSON and images, passed as a valid one.
    const verdict = classifyLlmsTxtResponse(response, url);
    if (verdict.kind !== 'published' || verdict.text === undefined) {
      const notPublished = LLMS_TXT_NOT_PUBLISHED[verdict.kind as Exclude<LlmsTxtResponseKind, 'published'>];
      issues.push({
        ...ISSUE_DEFINITIONS[notPublished.code],
        affectedUrls: [url],
        details: {
          status: response.status,
          ...(verdict.contentType ? { contentType: verdict.contentType } : {}),
          ...(verdict.finalUrl ? { redirectsTo: verdict.finalUrl } : {}),
        },
      });
      return { issues, data: { exists: false, valid: false, errors: [notPublished.error] } };
    }

    const content = verdict.text;

    // The llms.txt format: a "# " title in the first lines, then markdown links or "## " sections.
    const lines = content.split('\n').map((line) => line.trim()).filter(Boolean);
    const errors: string[] = [];
    let valid = true;

    if (!lines.slice(0, 5).some((line) => /^# \S/.test(line))) {
      errors.push('File should start with a markdown heading (# Site Name)');
      valid = false;
    }

    const hasLinksOrSections = /\[[^\]]+\]\([^)]+\)/.test(content) || lines.some((line) => line.startsWith('## '));
    if (!hasLinksOrSections) {
      errors.push('File should contain markdown links or "## " sections');
      valid = false;
    }

    if (!valid) {
      issues.push({
        ...ISSUE_DEFINITIONS.LLMS_TXT_INVALID,
        affectedUrls: [url],
        details: { errors },
      });
    }

    return {
      issues,
      data: { exists: true, content, valid, errors },
    };
  } catch (error) {
    issues.push({
      ...ISSUE_DEFINITIONS.LLMS_TXT_MISSING,
      affectedUrls: [url],
      details: { error: error instanceof Error ? error.message : 'Unknown error' },
    });
    return {
      issues,
      data: { exists: false, valid: false, errors: ['Failed to fetch'] },
    };
  }
}

/**
 * Extract a robots.txt Content-Signal line, if present.
 * https://contentsignals.org - "Content-Signal: search=yes,ai-train=no,use=reference"
 * Returns the raw value (original casing/spacing preserved) of the first
 * such line, or null if none is present. Matches on any line prefix, same
 * tolerance as the User-agent/Disallow parsing below - Content-Signal can
 * appear under a specific User-agent block or standalone.
 */
export function parseContentSignal(robotsTxtContent: string): string | null {
  for (const line of robotsTxtContent.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.toLowerCase().startsWith('content-signal:')) {
      return trimmed.substring(trimmed.indexOf(':') + 1).trim();
    }
  }
  return null;
}

/** A parsed robots.txt (RFC 9309 groups); see audit/robots.ts. */
export function parseRobotsGroups(content: string): ParsedRobotsTxt {
  return parseRobotsTxt(content);
}

/**
 * What robots.txt lets this bot fetch, read per RFC 9309 (its own groups, else `*`; longest
 * match wins, Allow wins ties): everything, the home page only, or not even the home page.
 */
export function botRootAccess(bot: KnownBot, parsed: ParsedRobotsTxt): RootAccess {
  return rootAccess(parsed, bot.robotsTokens);
}

/** Is this bot kept out of the home page ("/")? */
export function isDisallowed(bot: KnownBot, parsed: ParsedRobotsTxt): boolean {
  return botRootAccess(bot, parsed) === 'blocked';
}

function emptyClasses(): AIBotBlockingResult['classes'] {
  return {
    search: { allowed: [], disallowed: [] },
    'ai-search': { allowed: [], disallowed: [] },
    user: { allowed: [], disallowed: [] },
    training: { allowed: [], disallowed: [] },
  };
}

function allAllowed(robotsExists: boolean): AIBotBlockingResult {
  const classes = emptyClasses();
  for (const bot of KNOWN_BOTS) classes[bot.class].allowed.push(bot.name);
  return { robotsExists, blockedBots: [], allowedBots: KNOWN_BOTS.map((b) => b.name), allBlocked: false, namedBots: [], homePageOnly: [], contentSignal: null, classes };
}

/**
 * Check robots.txt for AI bot blocking, by class.
 *
 * A disallowed training crawler is a choice with no visibility cost; a disallowed search
 * crawler takes the site out of that assistant's answers; a disallowed user-triggered fetcher
 * means the assistant cannot read a page a user pastes. Googlebot and bingbot are classified
 * here for the data but reported by the crawlability checks.
 */
export async function checkAIBotBlocking(baseUrl: string): Promise<{ issues: AuditIssue[]; data: AIBotBlockingResult }> {
  const issues: AuditIssue[] = [];
  const url = new URL('/robots.txt', baseUrl).href;

  let content: string;
  try {
    const response = await httpGet<string>(url, { timeout: 10000, validateStatus: () => true });
    // No robots.txt (or an SPA shell in its place) means every bot is allowed.
    if (response.status >= 400 || looksLikeHtmlFallback(response.data, response.headers?.['content-type'])) {
      return { issues, data: allAllowed(false) };
    }
    content = response.data as string;
  } catch {
    return { issues, data: allAllowed(false) };
  }

  const groups = parseRobotsGroups(content);
  const classes = emptyClasses();
  const blockedBots: string[] = [];
  const allowedBots: string[] = [];
  const homePageOnly: string[] = [];
  for (const bot of KNOWN_BOTS) {
    const access = botRootAccess(bot, groups);
    if (access === 'home-only') homePageOnly.push(bot.name);
    if (access === 'blocked') {
      classes[bot.class].disallowed.push(bot.name);
      blockedBots.push(bot.name);
    } else {
      classes[bot.class].allowed.push(bot.name);
      allowedBots.push(bot.name);
    }
  }

  const aiBots = KNOWN_BOTS.filter((bot) => bot.class !== 'search');
  const allBlocked = aiBots.every((bot) => blockedBots.includes(bot.name));
  const namedBots = aiBots.filter((bot) => namesAgent(groups, bot.robotsTokens)).map((bot) => bot.name);
  const names = (cls: BotClass) => classes[cls].disallowed.join(', ');

  if (allBlocked) {
    issues.push({
      ...ISSUE_DEFINITIONS.AI_BOT_BLOCKED_ALL,
      affectedUrls: [url],
      details: { blockedBots, classes },
    });
  } else {
    if (classes['ai-search'].disallowed.length > 0) {
      issues.push({
        ...ISSUE_DEFINITIONS.AI_SEARCH_BOTS_DISALLOWED,
        description: `robots.txt disallows ${names('ai-search')}. ${ISSUE_DEFINITIONS.AI_SEARCH_BOTS_DISALLOWED.description}`,
        affectedUrls: [url],
        details: { disallowed: classes['ai-search'].disallowed },
      });
    }
    if (classes.user.disallowed.length > 0) {
      issues.push({
        ...ISSUE_DEFINITIONS.AI_USER_FETCH_DISALLOWED,
        description: `robots.txt disallows ${names('user')}. ${ISSUE_DEFINITIONS.AI_USER_FETCH_DISALLOWED.description}`,
        affectedUrls: [url],
        details: { disallowed: classes.user.disallowed },
      });
    }
    if (classes.training.disallowed.length > 0) {
      issues.push({
        ...ISSUE_DEFINITIONS.AI_TRAINING_BOTS_DISALLOWED,
        description: `robots.txt disallows ${names('training')}. ${ISSUE_DEFINITIONS.AI_TRAINING_BOTS_DISALLOWED.description}`,
        affectedUrls: [url],
        details: { disallowed: classes.training.disallowed },
      });
    }
  }

  // Allowed at "/" but nowhere else: counted as allowed, reported for the crawlers whose
  // reach matters for answers (training crawlers are a policy choice).
  const homeOnlyForAnswers = KNOWN_BOTS.filter((bot) => bot.class !== 'training' && homePageOnly.includes(bot.name)).map((bot) => bot.name);
  if (homeOnlyForAnswers.length > 0) {
    issues.push({
      ...ISSUE_DEFINITIONS.AI_CRAWLERS_HOME_PAGE_ONLY,
      description: `robots.txt lets ${homeOnlyForAnswers.join(', ')} fetch the home page and no other page. ${ISSUE_DEFINITIONS.AI_CRAWLERS_HOME_PAGE_ONLY.description}`,
      affectedUrls: [url],
      details: { homePageOnly: homeOnlyForAnswers },
    });
  }

  return {
    issues,
    data: { robotsExists: true, blockedBots, allowedBots, allBlocked, namedBots, homePageOnly, contentSignal: parseContentSignal(content), classes },
  };
}

/**
 * Check JavaScript rendering ratio
 * Compares static HTML content size vs rendered content
 */
export function checkJSRenderingRatio(
  html: string,
  url: string
): { issues: AuditIssue[]; data: { ratio: number; staticWordCount: number } } {
  const issues: AuditIssue[] = [];
  const $ = cheerio.load(html);

  const hasScripts = $('script:not([type="application/ld+json"])').length > 0;

  // Get static text content (what AI crawlers would see without JS)
  // Remove script and style tags
  $('script, style, noscript').remove();

  const staticText = $('body').text().replace(/\s+/g, ' ').trim();
  const staticWordCount = staticText.split(/\s+/).filter((word) => word.length > 0).length;

  // Check for signs of heavy JS rendering
  const hasReactRoot = $('#root, #app, #__next, [data-reactroot]').length > 0;
  const hasVueApp = $('#app[data-v-app], [data-v-]').length > 0;
  const hasAngularApp = $('[ng-app], [data-ng-app]').length > 0;
  const hasEmptyBody = staticWordCount < 50;

  // Estimate JS rendering ratio based on signals
  let ratio = 0;
  if (hasEmptyBody && (hasReactRoot || hasVueApp || hasAngularApp)) {
    ratio = 90; // Likely SPA with most content rendered by JS
  } else if (hasReactRoot || hasVueApp || hasAngularApp) {
    ratio = 50; // Has JS framework but some static content
  } else if (hasScripts && staticWordCount < 10) {
    // An app shell without a known mount point. A short page of static text, like example.com,
    // is thin, not JavaScript-rendered: THIN_CONTENT reports that.
    ratio = 60;
  } else {
    ratio = 10; // Mostly static content
  }

  // Check for noscript fallback
  const hasNoScript = $('noscript').length > 0;
  if (hasNoScript && ratio > 50) {
    ratio -= 20; // Has fallback content
  }

  if (ratio > 50) {
    issues.push({
      ...ISSUE_DEFINITIONS.HIGH_JS_RENDERING_RATIO,
      affectedUrls: [url],
      details: { ratio: `${ratio}%`, staticWordCount },
    });
  }

  return {
    issues,
    data: { ratio, staticWordCount },
  };
}

/**
 * Check whether a Cloudflare-fronted site has explicit AI crawler rules.
 *
 * Cloudflare blocks "mixed-use" AI crawlers by default on ad-hosting zones
 * starting September 15, 2026, and is expanding Pay Per Crawl into a
 * broader Pay Per Use gating model. A site with no explicit robots.txt
 * stance on AI crawlers is now relying on whatever Cloudflare's
 * account-level bot-management default happens to be — invisible from
 * the codebase, and liable to change without a corresponding commit.
 */
export async function checkCloudflareAICrawlerGate(
  baseUrl: string,
  botBlocking: AIBotBlockingResult
): Promise<{ issues: AuditIssue[]; data: CloudflareAICrawlerGateResult }> {
  const issues: AuditIssue[] = [];

  let behindCloudflare = false;
  try {
    const response = await httpGet<string>(baseUrl, {
      timeout: 10000,
      validateStatus: () => true,
    });
    const server = response.headers['server'] || '';
    behindCloudflare = server.toLowerCase().includes('cloudflare') || 'cf-ray' in response.headers;
  } catch {
    behindCloudflare = false;
  }

  // "Explicit" means robots.txt exists and either names at least one AI
  // crawler in a User-agent line (to allow it or to disallow it), or declares a
  // Content-Signal line - the newer, Cloudflare-recognized mechanism for
  // stating AI-training/search/reference intent without per-bot rules.
  // Bare wildcard rules or a missing file don't count either way.
  const hasExplicitAIRules =
    botBlocking.robotsExists &&
    (botBlocking.namedBots.length > 0 || botBlocking.blockedBots.length > 0 || !!botBlocking.contentSignal);

  const ambiguous = behindCloudflare && !hasExplicitAIRules;

  if (ambiguous) {
    issues.push({
      ...ISSUE_DEFINITIONS.CLOUDFLARE_AI_CRAWLER_GATE_AMBIGUOUS,
      affectedUrls: [baseUrl],
    });
  }

  return {
    issues,
    data: { behindCloudflare, hasExplicitAIRules, ambiguous },
  };
}

/**
 * Run all AI readiness checks
 */
export async function runAIReadinessChecks(
  baseUrl: string,
  html: string
): Promise<{ issues: AuditIssue[]; data: AIReadinessData }> {
  const allIssues: AuditIssue[] = [];

  // Check llms.txt
  const llmsResult = await checkLlmsTxt(baseUrl);
  allIssues.push(...llmsResult.issues);

  // Check AI bot blocking
  const botResult = await checkAIBotBlocking(baseUrl);
  allIssues.push(...botResult.issues);

  // Check JS rendering ratio
  const jsResult = checkJSRenderingRatio(html, baseUrl);
  allIssues.push(...jsResult.issues);

  // Check Cloudflare AI-crawler-access gating posture
  const cfGateResult = await checkCloudflareAICrawlerGate(baseUrl, botResult.data);
  allIssues.push(...cfGateResult.issues);

  // Check agent-facing discovery surface (llms-full.txt, SKILL.md, MCP, OpenAPI)
  const agentExperienceResult = await checkAgentExperience(baseUrl);
  allIssues.push(...agentExperienceResult.issues);

  return {
    issues: allIssues,
    data: {
      llmsTxt: llmsResult.data,
      botBlocking: botResult.data,
      jsRenderingRatio: jsResult.data.ratio,
      cloudflareAIGate: cfGateResult.data,
      agentExperience: agentExperienceResult.data,
    },
  };
}
