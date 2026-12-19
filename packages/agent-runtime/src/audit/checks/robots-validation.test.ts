import { describe, it, expect, vi, afterEach } from 'vitest';
import { validateRobotsTxt } from './robots-validation.js';
import * as http from '../../utils/http.js';

async function codes(robots: string) {
  vi.spyOn(http, 'httpGet').mockResolvedValue({ data: robots, status: 200, statusText: '', headers: { 'content-type': 'text/plain' } } as never);
  return (await validateRobotsTxt('https://example.com')).issues.map((i) => i.code);
}

describe('validateRobotsTxt', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('accepts the Content-Signal and Content-Usage lines', async () => {
    const found = await codes(
      'User-agent: *\nContent-Signal: search=yes, ai-input=yes, ai-train=no\nContent-Usage: train-ai=n\nAllow: /\n\nSitemap: https://example.com/sitemap.xml\n'
    );
    expect(found).not.toContain('ROBOTS_TXT_INVALID_SYNTAX');
    expect(found).not.toContain('ROBOTS_TXT_WARNINGS');
  });

  it('still reports a misspelled directive', async () => {
    expect(await codes('User-agent: *\nDissalow: /admin\n')).toContain('ROBOTS_TXT_INVALID_SYNTAX');
  });
});
