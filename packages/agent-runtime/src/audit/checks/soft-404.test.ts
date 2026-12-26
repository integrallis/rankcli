import { describe, it, expect } from 'vitest';
import { detectSoft404 } from './soft-404.js';

const doc = (title: string, h1: string, body: string) =>
  `<!doctype html><html><head><title>${title}</title></head><body><h1>${h1}</h1>${body}</body></html>`;
const PROSE = '<p>Each code below is what the production build prints instead of the full message. Look it up here to see what went wrong and how to fix it in your component.</p>'.repeat(4);

describe('detectSoft404', () => {
  it('reports an error page served with 200', () => {
    const { issues } = detectSoft404(doc('Page not found | Example', 'Oops! Page not found', "<p>Sorry, we couldn't find the page you were looking for.</p>"), 'https://example.com/missing');
    expect(issues.map((i) => i.code)).toEqual(['SOFT_404']);
  });

  it('reports a page titled just "Error"', () => {
    const { data } = detectSoft404(doc('Error | Example', 'Error', '<p>Something went wrong.</p>'), 'https://example.com/x');
    expect(data.isSoft404).toBe(true);
  });

  it('does not report a documentation page about errors (rankcli #65, vuejs.org/error-reference/)', () => {
    const { issues } = detectSoft404(doc('Production Error Code Reference | Vue.js', 'Production Error Code Reference', PROSE), 'https://vuejs.org/error-reference/');
    expect(issues).toEqual([]);
  });

  it('does not report pages about error handling', () => {
    for (const [title, h1] of [['Error handling in Express', 'Error handling'], ['Fixing CORS errors', 'Fixing CORS errors']]) {
      expect(detectSoft404(doc(title, h1, PROSE), 'https://example.com/guide').issues).toEqual([]);
    }
  });

  it('ignores pages that answered an error status', () => {
    expect(detectSoft404(doc('Page not found', 'Not found', ''), 'https://example.com/x', 404).issues).toEqual([]);
  });
});
