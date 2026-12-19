import { describe, it, expect } from 'vitest';
import { analyzeDOMStructure } from './dom-analysis.js';

const URL = 'https://example.com/';

/** n <div>s, optionally with whitespace and a comment between each. */
function page(n: number, { pretty = false } = {}): string {
  const sep = pretty ? '\n  <!-- item -->\n  ' : '';
  const body = Array.from({ length: n }, () => `${sep}<div><span>x</span></div>`).join('');
  return `<html><body>${body}</body></html>`;
}

function analyze(html: string) {
  return analyzeDOMStructure(html, URL);
}

describe('DOM analysis', () => {
  // The thresholds (1500 warning / 3000 error) come from Lighthouse, which counts elements.
  // countNodes counted every node cheerio returns, so whitespace and comments inflated it:
  // tailwindcss.com measured 3,231 against 2,230 real elements and was reported as an error,
  // and `--fail-on error` exits 1. Re-indenting a template could fail a build.
  it('counts elements, not whitespace and comments', () => {
    const dense = analyze(page(400));
    const spaced = analyze(page(400, { pretty: true }));
    expect(spaced.data.nodeCount).toBe(dense.data.nodeCount);
  });

  it('formatting a page cannot push it over the error threshold', () => {
    const dense = analyze(page(1400));
    const spaced = analyze(page(1400, { pretty: true }));
    const sev = (r: ReturnType<typeof analyze>) =>
      r.issues.find((i) => i.code === 'DOM_SIZE_EXCESSIVE')?.severity;
    expect(sev(spaced)).toBe(sev(dense));
  });

  it('still reports a genuinely huge DOM as an error', () => {
    // 1,600 divs x 2 elements each = 3,200 elements, past the 3,000 error threshold.
    const { issues } = analyze(page(1600));
    expect(issues.find((i) => i.code === 'DOM_SIZE_EXCESSIVE')?.severity).toBe('error');
  });

  it('leaves a small page alone', () => {
    const { issues } = analyze(page(10));
    expect(issues.map((i) => i.code)).not.toContain('DOM_SIZE_EXCESSIVE');
  });
});

describe('RENDER_BLOCKING_RESOURCES', () => {
  const style = `<style>${'body{margin:0}'.repeat(20)}</style>`;
  it('does not count an inline <style>, which is the fix it recommends (rankcli #19)', () => {
    const { issues } = analyzeDOMStructure(`<html><head>${style}</head><body><p>x</p></body></html>`, URL);
    expect(issues.map((i) => i.code)).not.toContain('RENDER_BLOCKING_RESOURCES');
  });
  it('still counts an external stylesheet and a synchronous script', () => {
    const html = `<html><head><link rel="stylesheet" href="/a.css"><script src="/a.js"></script></head><body><p>x</p></body></html>`;
    const issue = analyzeDOMStructure(html, URL).issues.find((i) => i.code === 'RENDER_BLOCKING_RESOURCES');
    expect(issue?.details?.totalCount).toBe(2);
  });
  it('does not count the media="print" onload pattern or its <noscript> fallback (rankcli #34)', () => {
    const html = `<html><head><style>body{margin:0}</style>
      <link rel="stylesheet" href="/assets/index.css" media="print" onload="this.media='all'">
      <noscript><link rel="stylesheet" href="/assets/index.css"></noscript></head><body><p>x</p></body></html>`;
    expect(analyzeDOMStructure(html, URL).issues.map((i) => i.code)).not.toContain('RENDER_BLOCKING_RESOURCES');
    // The engine strips <noscript> wrappers before the checks run; the fallback is then a plain link.
    const stripped = html.replace(/<\/?noscript[^>]*>/gi, '');
    expect(analyzeDOMStructure(stripped, URL).issues.map((i) => i.code)).not.toContain('RENDER_BLOCKING_RESOURCES');
  });
  it('does not count the fallback of a preloaded stylesheet', () => {
    const html = `<html><head><link rel="preload" as="style" href="/a.css" onload="this.rel='stylesheet'">
      <link rel="stylesheet" href="/a.css"></head><body><p>x</p></body></html>`;
    expect(analyzeDOMStructure(html, URL).issues.map((i) => i.code)).not.toContain('RENDER_BLOCKING_RESOURCES');
  });
  it('treats print-only media lists as non-blocking and screen or width queries as blocking', () => {
    const at = (media: string) =>
      analyzeDOMStructure(`<html><head><link rel="stylesheet" href="/a.css" media="${media}"></head><body><p>x</p></body></html>`, URL)
        .issues.some((i) => i.code === 'RENDER_BLOCKING_RESOURCES');
    expect(at('print')).toBe(false);
    expect(at('only print, speech')).toBe(false);
    expect(at('all')).toBe(true);
    expect(at('screen and (min-width: 600px)')).toBe(true);
    expect(at('print, screen')).toBe(true);
  });
});
