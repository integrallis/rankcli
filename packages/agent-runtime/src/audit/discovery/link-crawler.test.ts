import { describe, it, expect } from 'vitest';
import { extractLinks } from './link-crawler.js';

describe('extractLinks', () => {
  // rankcli #23: a flat static site links between pages with document-relative hrefs.
  // These were skipped outright, so the whole link graph came back empty and
  // NAV_NOT_IN_HTML reported "the homepage links to 0 pages" for a page full of links.
  it('resolves document-relative hrefs against the page URL', () => {
    const html = `
      <a href="research.html">Research</a>
      <a href="products.html">Products</a>
      <a href="open-source.html">Open source</a>
    `;
    const links = extractLinks(html, 'https://example.com/');
    expect(links).toEqual([
      'https://example.com/research.html',
      'https://example.com/products.html',
      'https://example.com/open-source.html',
    ]);
  });

  it('resolves a relative href against the directory of a nested page', () => {
    const links = extractLinks('<a href="b.html">b</a>', 'https://example.com/docs/a.html');
    expect(links).toEqual(['https://example.com/docs/b.html']);
  });

  it('still handles absolute and root-relative hrefs', () => {
    const html = `
      <a href="https://example.com/abs.html">abs</a>
      <a href="/root.html">root</a>
    `;
    expect(extractLinks(html, 'https://example.com/')).toEqual([
      'https://example.com/abs.html',
      'https://example.com/root.html',
    ]);
  });

  it('still drops off-site, non-HTTP and asset links', () => {
    const html = `
      <a href="https://other.example/x.html">off site</a>
      <a href="mailto:hi@example.com">mail</a>
      <a href="tel:+15551234">phone</a>
      <a href="#section">fragment</a>
      <a href="logo.png">image</a>
      <a href="feed.xml">data file</a>
      <a href="keep.html">keep</a>
    `;
    expect(extractLinks(html, 'https://example.com/')).toEqual(['https://example.com/keep.html']);
  });

  it('ignores <link rel="preload"> font/stylesheet assets and Cloudflare /cdn-cgi/ links', () => {
    const html = `
      <head>
        <link rel="preload" href="/fonts/MonaSansVF-latin.woff2" as="font" type="font/woff2" crossorigin />
        <link rel="stylesheet" href="/styles/main.css" />
      </head>
      <body>
        <a href="/fonts/extra.woff2">font</a>
        <a href="/cdn-cgi/l/email-protection#abc123">email</a>
        <a href="/pricing">Pricing</a>
      </body>
    `;
    expect(extractLinks(html, 'https://example.com/')).toEqual(['https://example.com/pricing']);
  });

  it('skips WordPress feeds, REST API and admin endpoints (rankcli #34)', () => {
    const html = ['/feed/', '/feed', '/blog/post/feed/', '/comments/feed/', '/wp-json/', '/wp-json/wp/v2/posts',
      '/xmlrpc.php', '/wp-login.php', '/wp-admin/', '/?feed=rss2', '/?rest_route=/wp/v2', '/feedback', '/rss-guide']
      .map((h) => `<a href="${h}">x</a>`).join('');
    expect(extractLinks(html, 'https://example.com/')).toEqual(['https://example.com/feedback', 'https://example.com/rss-guide']);
  });

  it('keeps the port of a site served on a non-standard one, such as a dev server', () => {
    expect(extractLinks('<a href="/about">a</a> <a href="http://localhost:3000/docs">d</a>', 'http://localhost:3000/'))
      .toEqual(['http://localhost:3000/about', 'http://localhost:3000/docs']);
  });

  it('ignores a whitespace-only href rather than treating it as a self-link', () => {
    expect(extractLinks('<a href=" ">x</a>', 'https://example.com/docs/a.html')).toEqual([]);
  });

  it('resolves dot segments and still rejects protocol-relative off-site links', () => {
    expect(extractLinks('<a href="../up.html">x</a>', 'https://example.com/docs/a.html'))
      .toEqual(['https://example.com/up.html']);
    expect(extractLinks('<a href="//evil.example/x.html">x</a>', 'https://example.com/')).toEqual([]);
  });

  it('deduplicates one page reached by two spellings', () => {
    const html = `
      <a href="a.html">one</a>
      <a href="/a.html">two</a>
      <a href="https://example.com/a.html">three</a>
    `;
    expect(extractLinks(html, 'https://example.com/')).toEqual(['https://example.com/a.html']);
  });
});
