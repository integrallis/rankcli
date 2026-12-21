import { describe, expect, it } from 'vitest';
import { analyzeContentScience, analyzeEntropy } from './content-science.js';

describe('content entropy', () => {
  it('is not measured, or reported, under 50 words', () => {
    const html = '<body><p>This domain is for use in documentation examples without needing permission.</p></body>';
    expect(analyzeEntropy(html).measured).toBe(false);
    const codes = analyzeContentScience(html, 'https://example.com/').issues.map((i) => i.code);
    expect(codes).not.toContain('LOW_CONTENT_ENTROPY');
    expect(codes).not.toContain('HIGH_CONTENT_REPETITION');
  });

  it('still reports genuinely repetitive text', () => {
    const html = `<body><p>${'buy cheap shoes '.repeat(40)}</p></body>`;
    const codes = analyzeContentScience(html, 'https://example.com/').issues.map((i) => i.code);
    expect(codes).toContain('LOW_CONTENT_ENTROPY');
  });
});
