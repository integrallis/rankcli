/**
 * `-o llm`: the report as an agent reads it. Plain Markdown, no colour, no bars, every
 * finding with its code so the agent can name it, the fix's first sentence on errors and
 * warnings so it can act, and nothing it does not need (the full fix text, the details, the
 * per-page breakdown) so a 280-check audit fits in a few hundred tokens. `-o json` stays the
 * document for programs; this one is for a model with a context window.
 */
import type { AuditIssue } from '@rankcli/agent-runtime';

export interface AgentReportInput {
  url: string;
  /** Null when the page could not be fetched; notScoredReason then says why. */
  score: number | null;
  notScoredReason?: string;
  pagesAudited: number;
  cliVersion: string;
  issues: AuditIssue[];
  healthScores?: Record<string, number> | null;
  framework?: string | null;
  dir?: string;
  gated?: boolean;
  gate?: { passed: boolean; failures: string[] } | null;
  baseline?: { file: string; added: number; fixed: number; unchanged: number } | null;
  ignored?: number;
  note?: string;
}

const FIX_LIMIT = 240;

function scoreText(input: AgentReportInput): string {
  return input.score === null ? `not scored: ${input.notScoredReason ?? 'the page could not be fetched'}` : `score: ${input.score}/100`;
}

/** The first sentence or two of a fix, without its code blocks, cut at a sentence boundary. */
export function firstSentences(text: string, limit = FIX_LIMIT): string {
  const flat = text.replace(/```[\s\S]*?```/g, ' ').replace(/\s+/g, ' ').trim();
  if (flat.length <= limit) return flat;
  const cut = flat.slice(0, limit);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; '), cut.lastIndexOf(': '));
  return (end > limit / 2 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, '')).trim() + (end > limit / 2 ? '' : ' …');
}

function pathOf(pageUrl: string, origin: string): string {
  try {
    const u = new URL(pageUrl);
    const path = (u.pathname || '/') + u.search;
    return u.origin === origin ? path : u.href;
  } catch {
    return pageUrl;
  }
}

function pagesNote(issue: AuditIssue, origin: string): string {
  const pages = issue.affectedUrls ?? [];
  if (pages.length === 0) return '';
  const shown = pages.slice(0, 3).map((p) => pathOf(p, origin));
  const more = pages.length > 3 ? ` +${pages.length - 3}` : '';
  return ` [${pages.length === 1 ? shown[0] : `${pages.length} pages: ${shown.join(', ')}${more}`}]`;
}

export const PROMPT_BUILDERS = ['universal', 'lovable', 'bolt', 'v0', 'replit', 'cursor', 'claude'] as const;
export type PromptBuilder = (typeof PROMPT_BUILDERS)[number];

const BUILDER_META: Record<PromptBuilder, { label: string; guidance: string }> = {
  lovable: {
    label: 'Lovable',
    guidance:
      'Lovable (Vite + React + Tailwind) app: keep index.html free of per-page meta description, og:*, twitter:*, canonical, and JSON-LD tags — manage them per route via react-helmet-async so inner routes never get duplicated tags. Place robots.txt, sitemap.xml, and llms.txt in public/.',
  },
  bolt: {
    label: 'Bolt.new',
    guidance:
      'Bolt.new app: replace default Vite/Bolt placeholder titles immediately, place real 1200x630 social images plus robots.txt, sitemap.xml, and llms.txt in public/, and avoid duplicating head tags between index.html and a head manager.',
  },
  v0: {
    label: 'v0 (Next.js)',
    guidance:
      'v0 / Next.js App Router app: define metadataBase and defaults in app/layout.tsx, keep page.tsx files as Server Components exporting metadata or generateMetadata(), add app/robots.ts and app/sitemap.ts, and add public/llms.txt.',
  },
  replit: {
    label: 'Replit Agent',
    guidance:
      'Replit deployment: derive canonical, og:url, and sitemap URLs from SITE_URL (never hardcode .replit.app), return real HTTP 404 for unknown routes, add baseline security headers, and serve /robots.txt, /sitemap.xml, and /llms.txt.',
  },
  cursor: {
    label: 'Cursor',
    guidance:
      'Edit the codebase directly following the detected framework idioms without removing existing scripts, stylesheets, or site-verification tags.',
  },
  claude: {
    label: 'Claude Code',
    guidance:
      'Edit the codebase directly using the framework’s idiomatic metadata/routing APIs, then re-run rankcli audit to verify.',
  },
  universal: {
    label: 'AI Coding Assistant',
    guidance:
      'Apply fixes in the detected framework’s own idiom without duplicating static shell <head> tags or removing existing scripts/stylesheets.',
  },
};

const PROMPT_SAFETY_GUARDRAILS = [
  'Do NOT invent phone numbers, street addresses, star ratings, testimonials, or unverified social profile URLs.',
  'Do NOT reference local image/asset paths (such as /og-image.png) unless that file exists in the repository.',
  'Do NOT inject per-page meta description, OG, Twitter, canonical, or JSON-LD tags into a shared SPA index.html when a head manager (react-helmet-async, @unhead/vue, etc.) manages per-route head tags.',
  'Preserve all existing <script>, stylesheet, favicon, and site-verification tags.',
];

function isAiOrGeoIssue(issue: AuditIssue): boolean {
  const cat = (issue.category || '').toLowerCase();
  if (cat === 'ai-readiness' || cat === 'geo') return true;
  return /^(AI_|GEO_|LLMS_|ROBOTS_AI)/i.test(issue.code);
}

/**
 * `-o prompt` / `--format prompt`: paste-ready AI assistant fix prompt tailored for
 * Lovable, Bolt.new, v0, Replit, Cursor, Claude Code, or any coding agent.
 */
export function renderFixPrompt(input: AgentReportInput & { builder?: PromptBuilder }): string {
  const origin = (() => {
    try {
      return new URL(input.url).origin;
    } catch {
      return '';
    }
  })();
  const builder: PromptBuilder = input.builder && (PROMPT_BUILDERS as readonly string[]).includes(input.builder)
    ? input.builder
    : 'universal';
  const target = BUILDER_META[builder];
  const sev = (s: string) => (s === 'critical' ? 'error' : s === 'info' ? 'notice' : s);

  const aiIssues = input.issues.filter((i) => sev(i.severity) !== 'notice' && isAiOrGeoIssue(i));
  const aiCodes = new Set(aiIssues.map((i) => i.code));
  const criticalErrors = input.issues.filter((i) => sev(i.severity) === 'error' && !aiCodes.has(i.code));
  const warnings = input.issues.filter((i) => sev(i.severity) === 'warning' && !aiCodes.has(i.code));

  const lines: string[] = [];
  lines.push(
    `Fix the technical SEO & AI-search (GEO) issues RankCLI found on ${input.url} (${scoreText(input)} across ${input.pagesAudited} page${input.pagesAudited === 1 ? '' : 's'}).`,
  );
  lines.push('');
  lines.push(`## Stack & Workflow Context (${target.label})`);
  if (input.framework) lines.push(`- Detected framework: ${input.framework}`);
  if (input.dir) lines.push(`- Audited local build directory: ${input.dir}`);
  lines.push(`- ${target.guidance}`);

  const formatBucket = (heading: string, items: AuditIssue[], limit: number) => {
    if (items.length === 0) return;
    const shown = items.slice(0, limit);
    lines.push('', `## ${heading} (${items.length})`);
    shown.forEach((issue, idx) => {
      lines.push(`${idx + 1}. [${sev(issue.severity).toUpperCase()} · ${issue.code}] ${issue.title}${pagesNote(issue, origin)}`);
      if (issue.howToFix) lines.push(`   Fix: ${firstSentences(issue.howToFix)}`);
    });
    if (items.length > limit) {
      lines.push(`... and ${items.length - limit} more in this section (run \`rankcli audit --url ${input.url} -o json\` for all findings).`);
    }
  };

  if (aiIssues.length === 0 && criticalErrors.length === 0 && warnings.length === 0) {
    lines.push(
      '',
      '## Findings',
      'No errors or warnings were reported. Verify robots.txt explicitly allows OAI-SearchBot, Claude-SearchBot, and PerplexityBot, and keep /sitemap.xml and /llms.txt current.',
    );
  } else {
    formatBucket('1. AI Crawler & GEO Priorities', aiIssues, 10);
    formatBucket('2. Critical Errors', criticalErrors, 12);
    formatBucket('3. Warnings', warnings, 12);
  }

  lines.push('', '## Safety Guardrails');
  for (const rule of PROMPT_SAFETY_GUARDRAILS) lines.push(`- ${rule}`);

  lines.push(
    '',
    '## Verify After Fixing',
    `1. Run \`npx @rankcli/cli audit --url ${input.url} -o prompt${builder !== 'universal' ? ` --builder ${builder}` : ''}\` and confirm errors are resolved.`,
    '2. Summarize the files changed and flag anything requiring real business facts rather than guessing.',
    `3. Prefer an automated GitHub Pull Request? Open a free Auto-Fix PR at https://rankcli.dev/signup?site=${encodeURIComponent(input.url)}&intent=pr`,
  );

  return lines.join('\n') + '\n';
}

export function renderForAgent(input: AgentReportInput): string {
  const origin = (() => {
    try {
      return new URL(input.url).origin;
    } catch {
      return '';
    }
  })();
  const sev = (s: string) => (s === 'critical' ? 'error' : s === 'info' ? 'notice' : s);
  const errors = input.issues.filter((i) => sev(i.severity) === 'error');
  const warnings = input.issues.filter((i) => sev(i.severity) === 'warning');
  const notices = input.issues.filter((i) => sev(i.severity) === 'notice');
  const lines: string[] = [];

  lines.push(`# RankCLI audit of ${input.url}`);
  const summary = [
    input.score === null
      ? `Not scored: ${input.notScoredReason ?? 'the page could not be fetched'}.`
      : `Score ${input.score}/100 across ${input.pagesAudited} page${input.pagesAudited === 1 ? '' : 's'}.`,
    `${errors.length} errors, ${warnings.length} warnings, ${notices.length} notices${input.ignored ? ` (${input.ignored} ignored by config)` : ''}.`,
    input.framework ? `Framework: ${input.framework}.` : '',
    input.dir ? `Audited the build directory ${input.dir}; host checks skipped.` : '',
    `CLI ${input.cliVersion}.`,
  ].filter(Boolean);
  lines.push(summary.join(' '));
  if (input.gated && input.gate) {
    lines.push(input.gate.passed ? 'Gate: passed.' : `Gate: FAILED. ${input.gate.failures.join('; ')}`);
  }
  if (input.baseline) {
    lines.push(`Baseline ${input.baseline.file}: ${input.baseline.added} new, ${input.baseline.fixed} fixed, ${input.baseline.unchanged} unchanged.`);
  }

  const group = (label: string, items: AuditIssue[], withFix: boolean) => {
    if (items.length === 0) return;
    lines.push('', `## ${label} (${items.length})`);
    for (const issue of items) {
      lines.push(`- ${issue.code}: ${issue.title}${pagesNote(issue, origin)}`);
      if (withFix && issue.howToFix) lines.push(`  Fix: ${firstSentences(issue.howToFix)}`);
    }
  };
  group('Errors', errors, true);
  group('Warnings', warnings, true);
  group('Notices', notices, false);
  if (input.issues.length === 0) lines.push('', 'No findings.');

  if (input.healthScores) {
    const entries = Object.entries(input.healthScores).filter(([k, v]) => k !== 'overall' && typeof v === 'number');
    if (entries.length > 0) {
      lines.push('', '## Category scores', entries.map(([k, v]) => `${k} ${v}`).join(', '));
    }
  }
  if (input.note) lines.push('', `Note: ${input.note}`);
  lines.push('', `Full detail for any finding: rankcli audit --url ${input.url} -o json (the issues array carries description, impact, howToFix and details per code).`);
  return lines.join('\n') + '\n';
}
