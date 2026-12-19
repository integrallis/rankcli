import { describe, it, expect, vi, afterEach } from 'vitest';
import { analyzePerformance } from './performance.js';

const URL = 'https://example.com/';

/** A fetch whose n-th call answers after delays[n] ms (headers), then a small HTML body. */
function fetchWithDelays(delays: number[]) {
  let call = 0;
  return vi.fn(async () => {
    const delay = delays[Math.min(call++, delays.length - 1)];
    await new Promise((r) => setTimeout(r, delay));
    return new Response('<html><body>ok</body></html>', {
      headers: { 'content-type': 'text/html', 'cache-control': 'max-age=60', 'content-encoding': 'br' },
    });
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('analyzePerformance timing (rankcli #34, item 6)', () => {
  it('measures TTFB as the time to the response headers', async () => {
    vi.stubGlobal('fetch', fetchWithDelays([20]));
    const { data, issues } = await analyzePerformance(URL);
    expect(data.ttfb).toBeGreaterThanOrEqual(15);
    expect(data.ttfb).toBeLessThan(300);
    expect(issues.map((i) => i.code)).not.toContain('SLOW_TTFB');
  });

  it('re-measures a slow first sample and reports the fastest, so a busy auditor does not flag a fast site', async () => {
    const fetch = fetchWithDelays([700, 20]);
    vi.stubGlobal('fetch', fetch);
    const { data, issues } = await analyzePerformance(URL);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(data.ttfb).toBeLessThan(300);
    expect(issues.map((i) => i.code)).not.toContain('SLOW_TTFB');
  });

  it('still reports a server that is slow on every sample', async () => {
    const fetch = fetchWithDelays([650, 650, 650]);
    vi.stubGlobal('fetch', fetch);
    const { issues } = await analyzePerformance(URL);
    expect(fetch).toHaveBeenCalledTimes(3);
    const slow = issues.find((i) => i.code === 'SLOW_TTFB');
    expect(slow?.details).toMatchObject({ measured: 'fastest of 3 samples' });
  });

  it('takes one sample when the page is fast', async () => {
    const fetch = fetchWithDelays([10]);
    vi.stubGlobal('fetch', fetch);
    await analyzePerformance(URL);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
