import { describe, it, expect } from 'vitest';
import { analyzeDomSize } from './dom-size.js';

const URL = 'https://example.com/';
const many = (tag: string, n: number) => Array.from({ length: n }, (_, i) => tag.replace('$', String(i))).join('');

describe('DOM_CHILDREN_EXCESSIVE', () => {
  it('ignores a <head> with many meta and link tags (rankcli #34)', () => {
    const html = `<html><head>${many('<meta name="m$" content="x">', 70)}</head><body><p>x</p></body></html>`;
    expect(analyzeDomSize(html, URL).issues.map((i) => i.code)).not.toContain('DOM_CHILDREN_EXCESSIVE');
  });
  it('still reports a rendered element with too many children', () => {
    const html = `<html><head></head><body><ul>${many('<li>$</li>', 70)}</ul></body></html>`;
    expect(analyzeDomSize(html, URL).issues.map((i) => i.code)).toContain('DOM_CHILDREN_EXCESSIVE');
  });
});
