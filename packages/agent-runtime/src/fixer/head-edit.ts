// Small, exact edits to an HTML <head>.
//
// The fixer hands applyFixes() a `before` string and an `after` string and nothing else, so
// every helper here returns a pair whose `before` occurs in the file and whose `after` keeps
// the file's own indentation. Inserting `    <tag>` in front of a `</head>` that already sits
// after two spaces is how generated tags ended up six spaces deep.

export interface HeadEdit {
  before: string;
  after: string;
}

function headSection(html: string): { start: number; end: number } | null {
  const open = html.match(/<head\b[^>]*>/i);
  const close = html.search(/<\/head>/i);
  if (!open || open.index === undefined || close < 0 || close < open.index) return null;
  return { start: open.index + open[0].length, end: close };
}

/** The <head> markup, without the <head> and </head> tags; the whole input when there is none. */
export function headOf(html: string): string {
  const section = headSection(html);
  return section ? html.slice(section.start, section.end) : html;
}

/** The whitespace in front of the first tag inside <head>, which is how its children are indented. */
export function headChildIndent(html: string): string {
  const head = headOf(html);
  const line = head.match(/\n([ \t]*)<[a-z!]/i);
  return line ? line[1] : '    ';
}

/** Escape a value for an HTML attribute. */
export function attr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function decode(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** content of <meta name|property="key">, or null. */
export function metaContent(html: string, key: string): string | null {
  const head = headOf(html);
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const name = tag.match(/\b(?:name|property)\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!name || !new RegExp(`^${escaped}$`, 'i').test(name.trim())) continue;
    const content = tag.match(/\bcontent\s*=\s*"([^"]*)"/i)?.[1] ?? tag.match(/\bcontent\s*=\s*'([^']*)'/i)?.[1];
    return content === undefined ? '' : decode(content).trim();
  }
  return null;
}

/** The <title> text, or null. */
export function titleOf(html: string): string | null {
  const m = headOf(html).match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const text = m ? decode(m[1]).trim() : '';
  return text || null;
}

function indentLines(lines: string[], indent: string): string {
  return lines.map((line) => `${indent}${line}`).join('\n');
}

/**
 * Insert lines at the end of <head>, indented like its other children.
 * Returns null when the file has no </head>.
 */
export function insertBeforeHeadClose(html: string, lines: string[]): HeadEdit | null {
  if (!headSection(html)) return null;
  const childIndent = headChildIndent(html);
  const onOwnLine = html.match(/\n([ \t]*)<\/head>/i);
  if (onOwnLine) {
    const closeIndent = onOwnLine[1];
    const before = `\n${closeIndent}</head>`;
    return { before, after: `\n${indentLines(lines, childIndent)}\n${closeIndent}</head>` };
  }
  // Minified head: keep it on one line.
  return { before: '</head>', after: `${lines.join('')}</head>` };
}

/**
 * Insert lines after `anchor` (a tag that occurs once in the file), on new lines indented
 * like the anchor's own line.
 */
export function insertAfterTag(html: string, anchor: string, lines: string[]): HeadEdit | null {
  const at = html.indexOf(anchor);
  if (at < 0 || html.indexOf(anchor, at + anchor.length) >= 0) return null;
  const lineStart = html.lastIndexOf('\n', at) + 1;
  const leading = html.slice(lineStart, at);
  const indent = /^[ \t]*$/.test(leading) ? leading : headChildIndent(html);
  return { before: anchor, after: `${anchor}\n${indentLines(lines, indent)}` };
}

/**
 * Insert lines near the top of <head> but after <meta charset> and the viewport tag: the
 * charset declaration has to stay first, within the first 1024 bytes.
 */
export function insertAfterHeadEssentials(html: string, lines: string[]): HeadEdit | null {
  const head = headOf(html);
  let anchor: string | null = null;
  let anchorAt = -1;
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    if (/\bcharset\s*=|name\s*=\s*["']viewport["']/i.test(m[0]) && (m.index ?? -1) > anchorAt) {
      anchor = m[0];
      anchorAt = m.index ?? -1;
    }
  }
  if (anchor) {
    const edit = insertAfterTag(html, anchor, lines);
    if (edit) return edit;
  }
  const open = html.match(/<head\b[^>]*>/i);
  if (!open) return null;
  return insertAfterTag(html, open[0], lines);
}

function originOf(raw: string, base?: string): string | null {
  try {
    const u = new URL(raw.startsWith('//') ? `https:${raw}` : raw, base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
  } catch {
    return null;
  }
}

/** Origins that already have a preconnect or dns-prefetch hint in the head. */
export function hintedOrigins(html: string): Set<string> {
  const found = new Set<string>();
  for (const m of headOf(html).matchAll(/<link\b[^>]*>/gi)) {
    const rel = m[0].match(/\brel\s*=\s*["']([^"']+)["']/i)?.[1].toLowerCase() ?? '';
    if (!/\b(preconnect|dns-prefetch)\b/.test(rel)) continue;
    const href = m[0].match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
    const origin = href ? originOf(href) : null;
    if (origin) found.add(origin);
  }
  return found;
}

/**
 * Third-party origins the page loads render-relevant resources from: stylesheets, scripts,
 * preloads, and the font host behind a Google Fonts stylesheet. In document order.
 */
export function thirdPartyOrigins(html: string, siteOrigin?: string): string[] {
  const found: string[] = [];
  const add = (origin: string | null) => {
    if (!origin || origin === siteOrigin || found.includes(origin)) return;
    found.push(origin);
  };
  for (const m of html.matchAll(/<(link|script)\b[^>]*>/gi)) {
    const tag = m[0];
    if (m[1].toLowerCase() === 'link') {
      const rel = tag.match(/\brel\s*=\s*["']([^"']+)["']/i)?.[1].toLowerCase() ?? '';
      if (!/\b(stylesheet|preload|modulepreload)\b/.test(rel)) continue;
      const href = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
      if (!href || !/^(https?:)?\/\//i.test(href)) continue;
      const origin = originOf(href);
      add(origin);
      if (origin === 'https://fonts.googleapis.com') add('https://fonts.gstatic.com');
    } else {
      const src = tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];
      if (src && /^(https?:)?\/\//i.test(src)) add(originOf(src));
    }
  }
  return found;
}

/** A preconnect tag; font hosts need crossorigin because fonts are fetched in CORS mode. */
export function preconnectTag(origin: string): string {
  const cors = origin === 'https://fonts.gstatic.com' ? ' crossorigin' : '';
  return `<link rel="preconnect" href="${origin}"${cors} />`;
}

/** The last <meta> tag in the head whose name/property starts with `prefix`. */
export function lastMetaWithPrefix(html: string, prefix: string): string | null {
  let last: string | null = null;
  for (const m of headOf(html).matchAll(/<meta\b[^>]*>/gi)) {
    const name = m[0].match(/\b(?:name|property)\s*=\s*["']([^"']+)["']/i)?.[1].toLowerCase();
    if (name?.startsWith(prefix)) last = m[0];
  }
  return last;
}
