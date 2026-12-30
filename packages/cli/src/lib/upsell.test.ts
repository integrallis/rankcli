import { describe, it, expect } from 'vitest';
import { signupUrl, watchHintLine } from './upsell.js';

describe('signupUrl', () => {
  it('pre-fills a public site and names the CLI as the source', () => {
    expect(signupUrl('https://example.com/docs')).toBe('https://rankcli.dev/signup?site=https%3A%2F%2Fexample.com&utm_source=cli&utm_medium=audit');
  });
  it('leaves out a dev server or a missing site', () => {
    expect(signupUrl('http://localhost:3000')).toBe('https://rankcli.dev/signup?utm_source=cli&utm_medium=audit');
    expect(signupUrl(undefined)).toBe('https://rankcli.dev/signup?utm_source=cli&utm_medium=audit');
  });
});

describe('watchHintLine', () => {
  const tty = { isTTY: true, env: {} };
  it('points a person who audited a live site at the watch page', () => {
    expect(watchHintLine({ site: 'https://example.com/pricing', ...tty })).toBe(
      'Get an email if this site breaks: https://rankcli.dev/watch?url=https%3A%2F%2Fexample.com&from=cli',
    );
  });
  it('stays quiet for a build directory, a dev server or a bad URL', () => {
    expect(watchHintLine({ site: 'https://example.com', dir: true, ...tty })).toBeNull();
    expect(watchHintLine({ site: 'http://localhost:4321', ...tty })).toBeNull();
    expect(watchHintLine({ site: 'http://192.168.1.5', ...tty })).toBeNull();
    expect(watchHintLine({ site: 'not a url', ...tty })).toBeNull();
  });
  it('stays quiet in CI, without a terminal, or with RANKCLI_NO_HINTS=1', () => {
    expect(watchHintLine({ site: 'https://example.com', isTTY: true, env: { CI: 'true' } })).toBeNull();
    expect(watchHintLine({ site: 'https://example.com', isTTY: false, env: {} })).toBeNull();
    expect(watchHintLine({ site: 'https://example.com', isTTY: true, env: { RANKCLI_NO_HINTS: '1' } })).toBeNull();
  });
});
