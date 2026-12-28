/**
 * robots.txt parsing and path matching per RFC 9309 (the Robots Exclusion Protocol).
 * https://www.rfc-editor.org/rfc/rfc9309
 *
 * - A group is a run of User-agent lines followed by its Allow/Disallow rules. Any other
 *   line ends the run of User-agent lines, so the next User-agent line opens a new group.
 * - A crawler obeys every group whose User-agent names its product token (case-insensitive,
 *   merged), or the `*` groups (merged) when none names it, or nothing when neither exists.
 * - Among the rules of those groups that match the path, the longest pattern wins; on a tie,
 *   Allow wins. No matching rule means allowed. An empty Disallow (or Allow) matches nothing.
 * - `*` matches any run of characters anywhere in a pattern; a trailing `$` anchors the end.
 * - Patterns and paths are compared after percent-encoding normalization.
 */

export interface RobotsRule {
  allow: boolean;
  /** The pattern as normalized for matching. */
  pattern: string;
}

export interface RobotsTxtGroup {
  /** Lower-cased product tokens from the group's User-agent lines (`*` for the wildcard). */
  agents: string[];
  rules: RobotsRule[];
}

export interface ParsedRobotsTxt {
  groups: RobotsTxtGroup[];
}

/** The product token of a User-agent value: the name before any "/version" or comment, lower-cased. */
function productToken(value: string): string {
  const token = value.trim().split(/[\s/]/)[0] ?? '';
  return token.startsWith('*') ? '*' : token.toLowerCase();
}

const UNRESERVED = /[A-Za-z0-9\-._~]/;

/**
 * Normalize a path or pattern for comparison: non-ASCII characters are percent-encoded as
 * UTF-8, percent-encoded unreserved characters are decoded, and hex digits are upper-cased.
 * Reserved characters (including `*` and `$`) are left as they are.
 */
export function normalizeRobotsPath(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '%' && /^[0-9A-Fa-f]{2}$/.test(input.slice(i + 1, i + 3))) {
      const hex = input.slice(i + 1, i + 3).toUpperCase();
      const decoded = String.fromCharCode(parseInt(hex, 16));
      out += UNRESERVED.test(decoded) ? decoded : `%${hex}`;
      i += 2;
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code > 0x7e || code < 0x21) {
      // Encode the whole code point (a surrogate pair stays together).
      const cp = input.codePointAt(i)!;
      const chars = String.fromCodePoint(cp);
      out += encodeURIComponent(chars);
      i += chars.length - 1;
      continue;
    }
    out += ch;
  }
  return out;
}

/** Parse a robots.txt into its groups. Rules before any User-agent line belong to no group. */
export function parseRobotsTxt(content: string): ParsedRobotsTxt {
  const groups: RobotsTxtGroup[] = [];
  let current: RobotsTxtGroup | null = null;
  let lastWasAgent = false;
  for (const raw of content.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const directive = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (directive === 'user-agent') {
      if (!lastWasAgent || !current) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      const token = productToken(value);
      if (token) current.agents.push(token);
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if ((directive === 'allow' || directive === 'disallow') && current) {
      current.rules.push({ allow: directive === 'allow', pattern: normalizeRobotsPath(value) });
    }
  }
  return { groups };
}

/** Does a (normalized) pattern match a (normalized) path? An empty pattern matches nothing. */
export function robotsPatternMatches(pattern: string, path: string): boolean {
  if (!pattern) return false;
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const re = body
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${re}${anchored ? '$' : ''}`, 's').test(path);
}

export type RobotsGroupSource = 'named' | 'star' | 'none';

/** The groups a crawler obeys: those naming any of its tokens, else the `*` groups. */
export function groupsFor(parsed: ParsedRobotsTxt, tokens: readonly string[]): { groups: RobotsTxtGroup[]; via: RobotsGroupSource } {
  const wanted = tokens.map((t) => t.toLowerCase());
  const named = parsed.groups.filter((g) => g.agents.some((a) => a !== '*' && wanted.includes(a)));
  if (named.length > 0) return { groups: named, via: 'named' };
  const star = parsed.groups.filter((g) => g.agents.includes('*'));
  if (star.length > 0) return { groups: star, via: 'star' };
  return { groups: [], via: 'none' };
}

/** Does any group name one of these tokens in its own User-agent line? */
export function namesAgent(parsed: ParsedRobotsTxt, tokens: readonly string[]): boolean {
  return groupsFor(parsed, tokens).via === 'named';
}

/** May a crawler with these product tokens fetch this path (path plus optional query)? */
export function isPathAllowed(parsed: ParsedRobotsTxt, tokens: readonly string[], path: string): boolean {
  const target = normalizeRobotsPath(path || '/');
  // RFC 9309 2.2.2: /robots.txt is always allowed.
  if (target === '/robots.txt') return true;
  let best: RobotsRule | null = null;
  for (const rule of groupsFor(parsed, tokens).groups.flatMap((g) => g.rules)) {
    if (!robotsPatternMatches(rule.pattern, target)) continue;
    if (
      !best ||
      rule.pattern.length > best.pattern.length ||
      (rule.pattern.length === best.pattern.length && rule.allow && !best.allow)
    ) {
      best = rule;
    }
  }
  return !best || best.allow;
}

/** An ordinary page that is not the home page, used to tell "home page only" from "allowed". */
export const SAMPLE_PAGE_PATH = '/example-page';

export type RootAccess = 'allowed' | 'home-only' | 'blocked';

/**
 * What a crawler may fetch at the top of the site: everything (judged by "/" and an ordinary
 * page), the home page only (rules like `Disallow: /` with `Allow: /$`), or not the home page.
 */
export function rootAccess(parsed: ParsedRobotsTxt, tokens: readonly string[]): RootAccess {
  if (!isPathAllowed(parsed, tokens, '/')) return 'blocked';
  return isPathAllowed(parsed, tokens, SAMPLE_PAGE_PATH) ? 'allowed' : 'home-only';
}
