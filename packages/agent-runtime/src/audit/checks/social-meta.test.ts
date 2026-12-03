import { describe, it, expect } from 'vitest';
import { analyzeSocialMeta, checkSocialImages, parseImageDimensions } from './social-meta.js';

function makePngHeader(width: number, height: number): Uint8Array<ArrayBuffer> {
  const buf = new Uint8Array(new ArrayBuffer(24));
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  // IHDR chunk length (13) + "IHDR"
  buf.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
  const view = new DataView(buf.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return buf;
}

function makeJpegHeader(width: number, height: number): Uint8Array {
  // SOI + APP0 (length 4) + SOF0 (length 11: precision=8, height, width, ...)
  const buf = new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0x00,
  ]);
  return buf;
}

function makeGifHeader(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(10);
  buf.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0); // GIF89a
  const view = new DataView(buf.buffer);
  view.setUint16(6, width, true);
  view.setUint16(8, height, true);
  return buf;
}

function makeWebpVp8xHeader(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(30);
  buf.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  buf.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  buf.set([0x56, 0x50, 0x38, 0x58], 12); // VP8X
  const w = width - 1;
  const h = height - 1;
  buf[24] = w & 0xff;
  buf[25] = (w >> 8) & 0xff;
  buf[26] = (w >> 16) & 0xff;
  buf[27] = h & 0xff;
  buf[28] = (h >> 8) & 0xff;
  buf[29] = (h >> 16) & 0xff;
  return buf;
}

describe('analyzeSocialMeta', () => {
  const testUrl = 'https://example.com';

  describe('Open Graph analysis', () => {
    it('detects all Open Graph tags when present', () => {
      const html = `
        <html>
          <head>
            <meta property="og:title" content="Test Title" />
            <meta property="og:description" content="Test Description" />
            <meta property="og:image" content="https://example.com/og.png" />
            <meta property="og:url" content="https://example.com" />
            <meta property="og:type" content="website" />
            <meta property="og:site_name" content="Test Site" />
          </head>
        </html>
      `;

      const { data, issues } = analyzeSocialMeta(html, testUrl);

      expect(data.openGraph.title).toBe('Test Title');
      expect(data.openGraph.description).toBe('Test Description');
      expect(data.openGraph.image).toBe('https://example.com/og.png');
      expect(data.openGraph.url).toBe('https://example.com');
      expect(data.openGraph.type).toBe('website');
      expect(data.openGraph.siteName).toBe('Test Site');

      // Should not have OG-related issues
      const ogIssues = issues.filter((i) => i.code.startsWith('OG_'));
      expect(ogIssues).toHaveLength(0);
    });

    it('reports missing og:title', () => {
      const html = `<html><head></head></html>`;

      const { issues } = analyzeSocialMeta(html, testUrl);

      const issue = issues.find((i) => i.code === 'OG_TITLE_MISSING');
      expect(issue).toBeDefined();
      expect(issue?.severity).toBe('warning');
      expect(issue?.affectedUrls).toContain(testUrl);
    });

    it('reports missing og:description', () => {
      const html = `<html><head></head></html>`;

      const { issues } = analyzeSocialMeta(html, testUrl);

      const issue = issues.find((i) => i.code === 'OG_DESCRIPTION_MISSING');
      expect(issue).toBeDefined();
    });

    it('reports missing og:image', () => {
      const html = `<html><head></head></html>`;

      const { issues } = analyzeSocialMeta(html, testUrl);

      const issue = issues.find((i) => i.code === 'OG_IMAGE_MISSING');
      expect(issue).toBeDefined();
    });

    it('reports missing og:url', () => {
      const html = `<html><head></head></html>`;

      const { issues } = analyzeSocialMeta(html, testUrl);

      const issue = issues.find((i) => i.code === 'OG_URL_MISSING');
      expect(issue).toBeDefined();
    });

    it('reports missing og:type', () => {
      const html = `<html><head></head></html>`;

      const { issues } = analyzeSocialMeta(html, testUrl);

      const issue = issues.find((i) => i.code === 'OG_TYPE_MISSING');
      expect(issue).toBeDefined();
    });
  });

  describe('Twitter Card analysis', () => {
    it('detects all Twitter Card tags when present', () => {
      const html = `
        <html>
          <head>
            <meta name="twitter:card" content="summary_large_image" />
            <meta name="twitter:title" content="Twitter Title" />
            <meta name="twitter:description" content="Twitter Description" />
            <meta name="twitter:image" content="https://example.com/twitter.png" />
            <meta name="twitter:site" content="@example" />
            <meta name="twitter:creator" content="@author" />
          </head>
        </html>
      `;

      const { data, issues } = analyzeSocialMeta(html, testUrl);

      expect(data.twitter.card).toBe('summary_large_image');
      expect(data.twitter.title).toBe('Twitter Title');
      expect(data.twitter.description).toBe('Twitter Description');
      expect(data.twitter.image).toBe('https://example.com/twitter.png');
      expect(data.twitter.site).toBe('@example');
      expect(data.twitter.creator).toBe('@author');

      // Should not have Twitter-related issues
      const twitterIssues = issues.filter((i) => i.code.startsWith('TWITTER_'));
      expect(twitterIssues).toHaveLength(0);
    });

    it('reports missing twitter:card', () => {
      const html = `<html><head></head></html>`;

      const { issues } = analyzeSocialMeta(html, testUrl);

      const issue = issues.find((i) => i.code === 'TWITTER_CARD_MISSING');
      expect(issue).toBeDefined();
      // Twitter card is a notice since it's less critical than OG tags
      expect(issue?.severity).toBe('notice');
    });

    it('does not report missing twitter:image if og:image exists', () => {
      const html = `
        <html>
          <head>
            <meta property="og:image" content="https://example.com/og.png" />
          </head>
        </html>
      `;

      const { issues } = analyzeSocialMeta(html, testUrl);

      const issue = issues.find((i) => i.code === 'TWITTER_IMAGE_MISSING');
      expect(issue).toBeUndefined();
    });

    it('reports missing twitter:image if no og:image', () => {
      const html = `<html><head></head></html>`;

      const { issues } = analyzeSocialMeta(html, testUrl);

      const issue = issues.find((i) => i.code === 'TWITTER_IMAGE_MISSING');
      expect(issue).toBeDefined();
    });
  });

  describe('Favicon analysis', () => {
    it('detects standard favicon', () => {
      const html = `
        <html>
          <head>
            <link rel="icon" href="/favicon.ico" />
          </head>
        </html>
      `;

      const { data, issues } = analyzeSocialMeta(html, testUrl);

      expect(data.hasFavicon).toBe(true);
      const issue = issues.find((i) => i.code === 'FAVICON_MISSING');
      expect(issue).toBeUndefined();
    });

    it('detects shortcut icon', () => {
      const html = `
        <html>
          <head>
            <link rel="shortcut icon" href="/favicon.ico" />
          </head>
        </html>
      `;

      const { data } = analyzeSocialMeta(html, testUrl);
      expect(data.hasFavicon).toBe(true);
    });

    it('detects apple-touch-icon', () => {
      const html = `
        <html>
          <head>
            <link rel="apple-touch-icon" href="/apple-icon.png" />
          </head>
        </html>
      `;

      const { data } = analyzeSocialMeta(html, testUrl);
      expect(data.hasFavicon).toBe(true);
    });

    it('reports missing favicon', () => {
      const html = `<html><head></head></html>`;

      const { data, issues } = analyzeSocialMeta(html, testUrl);

      expect(data.hasFavicon).toBe(false);
      const issue = issues.find((i) => i.code === 'FAVICON_MISSING');
      expect(issue).toBeDefined();
    });
  });

  describe('Lang attribute analysis', () => {
    it('detects lang attribute', () => {
      const html = `<html lang="en"><head></head></html>`;

      const { data, issues } = analyzeSocialMeta(html, testUrl);

      expect(data.langAttribute).toBe('en');
      const issue = issues.find((i) => i.code === 'LANG_ATTR_MISSING');
      expect(issue).toBeUndefined();
    });

    it('reports missing lang attribute', () => {
      const html = `<html><head></head></html>`;

      const { data, issues } = analyzeSocialMeta(html, testUrl);

      expect(data.langAttribute).toBeUndefined();
      const issue = issues.find((i) => i.code === 'LANG_ATTR_MISSING');
      expect(issue).toBeDefined();
    });

    it('handles different lang formats', () => {
      const html = `<html lang="en-US"><head></head></html>`;

      const { data } = analyzeSocialMeta(html, testUrl);
      expect(data.langAttribute).toBe('en-US');
    });
  });

  describe('Complete HTML analysis', () => {
    it('analyzes fully compliant HTML', () => {
      const html = `
        <!DOCTYPE html>
        <html lang="en">
          <head>
            <meta property="og:title" content="Test Page" />
            <meta property="og:description" content="A description" />
            <meta property="og:image" content="https://example.com/og.png" />
            <meta property="og:url" content="https://example.com" />
            <meta property="og:type" content="website" />
            <meta name="twitter:card" content="summary_large_image" />
            <meta name="twitter:image" content="https://example.com/twitter.png" />
            <link rel="icon" href="/favicon.ico" />
          </head>
          <body></body>
        </html>
      `;

      const { issues } = analyzeSocialMeta(html, testUrl);

      // Should have no issues for a fully compliant page
      expect(issues).toHaveLength(0);
    });

    it('analyzes completely non-compliant HTML', () => {
      const html = `<html><head></head><body></body></html>`;

      const { issues } = analyzeSocialMeta(html, testUrl);

      // Should have multiple issues
      expect(issues.length).toBeGreaterThan(5);

      // Check for specific issues
      const issueCodes = issues.map((i) => i.code);
      expect(issueCodes).toContain('OG_TITLE_MISSING');
      expect(issueCodes).toContain('OG_DESCRIPTION_MISSING');
      expect(issueCodes).toContain('OG_IMAGE_MISSING');
      expect(issueCodes).toContain('TWITTER_CARD_MISSING');
      expect(issueCodes).toContain('FAVICON_MISSING');
      expect(issueCodes).toContain('LANG_ATTR_MISSING');
    });
  });

  describe('Duplicate meta and social tag detection (rankcli #31)', () => {
    it('flags SOCIAL_TAG_DUPLICATED when a page has two of every og:/twitter:/description tag', () => {
      const html = `
        <!DOCTYPE html>
        <html lang="en">
          <head>
            <meta name="description" content="Homepage fallback description" />
            <meta property="og:title" content="Homepage Title" />
            <meta property="og:description" content="Homepage OG Description" />
            <meta property="og:url" content="https://example.com/" />
            <meta property="og:type" content="website" />
            <meta property="og:image" content="https://example.com/home-og.png" />
            <meta name="twitter:card" content="summary_large_image" />
            <meta name="twitter:title" content="Homepage Twitter Title" />
            <meta name="twitter:description" content="Homepage Twitter Desc" />
            <meta name="twitter:image" content="https://example.com/home-og.png" />

            <meta name="description" content="Pricing page description" data-rh="true" />
            <meta property="og:title" content="Pricing — Example" data-rh="true" />
            <meta property="og:description" content="Pricing OG Description" data-rh="true" />
            <meta property="og:url" content="https://example.com/pricing" data-rh="true" />
            <meta property="og:type" content="website" data-rh="true" />
            <meta property="og:image" content="https://example.com/pricing-og.png" data-rh="true" />
            <meta name="twitter:card" content="summary_large_image" data-rh="true" />
            <meta name="twitter:title" content="Pricing Twitter Title" data-rh="true" />
            <meta name="twitter:description" content="Pricing Twitter Desc" data-rh="true" />
            <meta name="twitter:image" content="https://example.com/pricing-og.png" data-rh="true" />
            <link rel="icon" href="/favicon.ico" />
          </head>
        </html>
      `;

      const { issues, data } = analyzeSocialMeta(html, 'https://example.com/pricing');

      const dup = issues.find((i) => i.code === 'SOCIAL_TAG_DUPLICATED');
      expect(dup).toBeDefined();
      expect(dup?.severity).toBe('error');
      expect(dup?.category).toBe('social');
      expect(data.duplicates?.['og:title']).toEqual(['Homepage Title', 'Pricing — Example']);
      expect(data.duplicates?.['description']).toEqual(['Homepage fallback description', 'Pricing page description']);
      expect(data.duplicates?.['twitter:image']).toEqual([
        'https://example.com/home-og.png',
        'https://example.com/pricing-og.png',
      ]);
      // Scalar fields preserve first-occurrence semantics
      expect(data.openGraph.title).toBe('Homepage Title');
      expect(data.openGraph.images).toEqual([
        'https://example.com/home-og.png',
        'https://example.com/pricing-og.png',
      ]);
    });

    it('detects duplicates even when one tag uses name= and another uses property=', () => {
      const html = `
        <html lang="en">
          <head>
            <meta name="og:title" content="First" />
            <meta property="og:title" content="Second" />
            <meta property="og:description" content="Desc" />
            <meta property="og:image" content="https://example.com/og.png" />
            <meta property="og:url" content="https://example.com/" />
            <meta property="og:type" content="website" />
            <meta name="twitter:card" content="summary_large_image" />
            <link rel="icon" href="/favicon.ico" />
          </head>
        </html>
      `;

      const { issues, data } = analyzeSocialMeta(html, testUrl);
      expect(issues.map((i) => i.code)).toContain('SOCIAL_TAG_DUPLICATED');
      expect(data.duplicates?.['og:title']).toEqual(['First', 'Second']);
    });
  });
});

describe('parseImageDimensions', () => {
  it('parses PNG, JPEG, GIF, and WebP headers accurately', () => {
    expect(parseImageDimensions(makePngHeader(1200, 630))).toEqual({ width: 1200, height: 630, format: 'png' });
    expect(parseImageDimensions(makeJpegHeader(1200, 630))).toEqual({ width: 1200, height: 630, format: 'jpeg' });
    expect(parseImageDimensions(makeGifHeader(800, 418))).toEqual({ width: 800, height: 418, format: 'gif' });
    expect(parseImageDimensions(makeWebpVp8xHeader(1200, 630))).toEqual({ width: 1200, height: 630, format: 'webp' });
  });
});

describe('checkSocialImages', () => {
  const pageUrl = 'https://example.com/pricing';

  it('passes cleanly for a reachable 1200x630 PNG under 5MB', async () => {
    const html = `<html><head><meta property="og:image" content="/og-image.png" /></head></html>`;
    const png = makePngHeader(1200, 630);
    const mockFetch = (async () =>
      new Response(png, {
        status: 206,
        headers: {
          'content-type': 'image/png',
          'content-range': 'bytes 0-23/120000',
        },
      })) as unknown as typeof fetch;

    const { issues, data } = await checkSocialImages(html, pageUrl, { fetchFn: mockFetch });
    expect(issues).toHaveLength(0);
    expect(data.images[0]?.dimensions).toEqual({ width: 1200, height: 630, format: 'png' });
  });

  it('reports SOCIAL_IMAGE_UNREACHABLE on 404 or SPA text/html fallback', async () => {
    const html = `
      <html><head>
        <meta property="og:image" content="https://example.com/missing.png" />
        <meta name="twitter:image" content="https://example.com/spa-fallback.png" />
      </head></html>
    `;
    const mockFetch = (async (input: string | URL | Request) => {
      const target = String(input);
      if (target.includes('missing.png')) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response('<!doctype html><html><body>SPA</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }) as unknown as typeof fetch;

    const { issues } = await checkSocialImages(html, pageUrl, { fetchFn: mockFetch });
    const issue = issues.find((i) => i.code === 'SOCIAL_IMAGE_UNREACHABLE');
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('error');
    expect((issue?.details?.unreachable as unknown[]).length).toBe(2);
  });

  it('reports OG_IMAGE_TOO_SMALL, OG_IMAGE_WRONG_DIMENSIONS, and OG_IMAGE_TOO_LARGE', async () => {
    const html = `<html><head><meta property="og:image" content="https://example.com/tiny-square.png" /></head></html>`;
    const png = makePngHeader(400, 400);
    const mockFetch = (async () =>
      new Response(png, {
        status: 206,
        headers: {
          'content-type': 'image/png',
          'content-range': `bytes 0-23/${6 * 1024 * 1024}`,
        },
      })) as unknown as typeof fetch;

    const { issues } = await checkSocialImages(html, pageUrl, { fetchFn: mockFetch });
    const codes = issues.map((i) => i.code);
    expect(codes).toContain('OG_IMAGE_TOO_SMALL');
    expect(codes).toContain('OG_IMAGE_WRONG_DIMENSIONS');
    expect(codes).toContain('OG_IMAGE_TOO_LARGE');
  });
});
