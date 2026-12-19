import { describe, it, expect } from 'vitest';
import { signupUrl } from './upsell.js';

describe('signupUrl', () => {
  it('pre-fills a public site and names the CLI as the source', () => {
    expect(signupUrl('https://example.com/docs')).toBe('https://rankcli.dev/signup?site=https%3A%2F%2Fexample.com&utm_source=cli&utm_medium=audit');
  });
  it('leaves out a dev server or a missing site', () => {
    expect(signupUrl('http://localhost:3000')).toBe('https://rankcli.dev/signup?utm_source=cli&utm_medium=audit');
    expect(signupUrl(undefined)).toBe('https://rankcli.dev/signup?utm_source=cli&utm_medium=audit');
  });
});
