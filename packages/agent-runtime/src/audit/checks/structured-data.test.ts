import { describe, it, expect } from 'vitest';
import { analyzeStructuredData, checkSearchActionTargets } from './structured-data.js';
import { analyzeOnPage } from './on-page.js';
import { extractMeta } from '../../tools/crawl.js';
import type { MetaData } from '../../types.js';

describe('JSON-LD duplicate entity & SearchAction checks (rankcli #31)', () => {
  const url = 'https://example.com/';

  it('reports JSONLD_ENTITY_DUPLICATED when two top-level Organization or WebSite blocks exist', () => {
    const html = `
      <html><head>
        <script type="application/ld+json">
          { "@context": "https://schema.org", "@type": "Organization", "name": "Acme Static", "url": "https://example.com" }
        </script>
        <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@graph": [
              { "@type": "Organization", "name": "Acme Runtime", "url": "https://example.com" },
              { "@type": "WebSite", "name": "Acme", "url": "https://example.com" }
            ]
          }
        </script>
      </head></html>
    `;

    const { issues } = analyzeStructuredData(html, url);
    const dup = issues.find((i) => i.code === 'JSONLD_ENTITY_DUPLICATED');
    expect(dup).toBeDefined();
    expect(dup?.severity).toBe('warning');
    expect(dup?.details?.duplicatedTypes).toEqual({ Organization: 2 });
  });

  it('counts blocks that share an @id as one entity, and different @ids as two', () => {
    const page = (first: string, second: string) =>
      [first, second]
        .map((id) => `<script type="application/ld+json">{ "@context": "https://schema.org", "@type": "Organization", "@id": "${id}", "name": "Acme" }</script>`)
        .join('');
    const codes = (html: string) => analyzeStructuredData(html, url).issues.map((i) => i.code);
    expect(codes(page(`${url}#organization`, `${url}#organization`))).not.toContain('JSONLD_ENTITY_DUPLICATED');
    expect(codes(page(`${url}#organization`, `${url}#org`))).toContain('JSONLD_ENTITY_DUPLICATED');
  });

  it('does not flag JSONLD_ENTITY_DUPLICATED for multiple non-singleton entities like Product', () => {
    const html = `
      <html><head>
        <script type="application/ld+json">
          [
            { "@context": "https://schema.org", "@type": "Product", "name": "Plan A", "image": "https://example.com/a.png" },
            { "@context": "https://schema.org", "@type": "Product", "name": "Plan B", "image": "https://example.com/b.png" }
          ]
        </script>
      </head></html>
    `;
    const { issues } = analyzeStructuredData(html, url);
    expect(issues.find((i) => i.code === 'JSONLD_ENTITY_DUPLICATED')).toBeUndefined();
  });

  it('probes SearchAction urlTemplate and flags SEARCHACTION_TARGET_UNREACHABLE on 404', async () => {
    const html = `
      <html><head>
        <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "WebSite",
            "name": "Acme",
            "url": "https://example.com",
            "potentialAction": {
              "@type": "SearchAction",
              "target": {
                "@type": "EntryPoint",
                "urlTemplate": "https://example.com/search?q={search_term_string}"
              }
            }
          }
        </script>
      </head></html>
    `;

    let requestedUrl = '';
    const mockFetch = (async (input: string | URL | Request) => {
      requestedUrl = String(input);
      return new Response('Not Found', { status: 404 });
    }) as unknown as typeof fetch;

    const { issues } = await checkSearchActionTargets(html, url, { fetchFn: mockFetch });
    expect(requestedUrl).toBe('https://example.com/search?q=test');
    const issue = issues.find((i) => i.code === 'SEARCHACTION_TARGET_UNREACHABLE');
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('warning');
  });

  it('passes cleanly when SearchAction target answers HTTP 200', async () => {
    const html = `
      <html><head>
        <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "WebSite",
            "name": "Acme",
            "url": "https://example.com",
            "potentialAction": {
              "@type": "SearchAction",
              "target": "https://example.com/blog?q={search_term_string}"
            }
          }
        </script>
      </head></html>
    `;
    const mockFetch = (async () => new Response('<html>ok</html>', { status: 200 })) as unknown as typeof fetch;
    const { issues } = await checkSearchActionTargets(html, url, { fetchFn: mockFetch });
    expect(issues).toHaveLength(0);
  });
});

describe('Multiple canonicals & extractMeta duplicate preservation (rankcli #31)', () => {
  it('records all canonical hrefs in order on MULTIPLE_CANONICALS', () => {
    const html = `
      <html><head>
        <title>A Valid Page Title For Testing Canonical Tags</title>
        <meta name="description" content="A valid meta description that is long enough to avoid any length warning in the on-page SEO analyzer checks." />
        <link rel="canonical" href="https://example.com/" />
        <link rel="canonical" href="https://example.com/pricing" />
      </head><body><h1>Pricing</h1></body></html>
    `;
    const { issues, data } = analyzeOnPage(html, 'https://example.com/pricing');
    const issue = issues.find((i) => i.code === 'MULTIPLE_CANONICALS');
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('error');
    expect(data.canonicalUrls).toEqual(['https://example.com/', 'https://example.com/pricing']);
    expect(issue?.details?.canonicals).toEqual(['https://example.com/', 'https://example.com/pricing']);
  });

  it('extractMeta preserves all duplicate meta values and canonicals while keeping scalar fields backward-compatible', async () => {
    const html = `
      <html><head>
        <title>Page</title>
        <link rel="canonical" href="https://example.com/" />
        <link rel="canonical" href="https://example.com/pricing" />
        <meta property="og:title" content="Static Home Title" />
        <meta property="og:title" content="Dynamic Pricing Title" />
        <meta property="og:image" content="https://example.com/a.png" />
        <meta property="og:image" content="https://example.com/b.png" />
        <meta name="description" content="Static Home Desc" />
        <meta name="description" content="Dynamic Pricing Desc" />
      </head></html>
    `;
    const res = await extractMeta({ html, url: 'https://example.com/pricing' });
    expect(res.success).toBe(true);
    const meta = res.data as MetaData;
    expect(meta.canonical).toBe('https://example.com/');
    expect(meta.canonicalUrls).toEqual(['https://example.com/', 'https://example.com/pricing']);
    expect(meta.openGraph?.title).toBe('Static Home Title');
    expect(meta.openGraph?.images).toEqual(['https://example.com/a.png', 'https://example.com/b.png']);
    expect(meta.duplicates?.['og:title']).toEqual(['Static Home Title', 'Dynamic Pricing Title']);
    expect(meta.duplicates?.['description']).toEqual(['Static Home Desc', 'Dynamic Pricing Desc']);
    expect(meta.duplicates?.['canonical']).toEqual(['https://example.com/', 'https://example.com/pricing']);
  });
});
