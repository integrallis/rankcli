import { describe, expect, it } from 'vitest';
import { analyzeLocalSEO } from './local-seo.js';

const codes = (html: string) => analyzeLocalSEO(html, 'https://acme.dev/').issues.map((i) => i.code);

describe('LOCAL_BUSINESS_SCHEMA_MISSING', () => {
  it('is not reported for a site that shows no phone number or address (it fired on every site)', () => {
    expect(codes('<html><body><h1>Acme</h1><p>A linter for websites.</p></body></html>')).not.toContain('LOCAL_BUSINESS_SCHEMA_MISSING');
  });

  it('is reported for a page with a phone number and no LocalBusiness schema', () => {
    expect(codes('<html><body><h1>Acme Plumbing</h1><a href="tel:+14155551234">Call (415) 555-1234</a></body></html>')).toContain('LOCAL_BUSINESS_SCHEMA_MISSING');
  });
});

describe('LOCAL_BUSINESS_SCHEMA_MISSING needs a place on the page (rankcli #76)', () => {
  const local = [
    ['a street address', '<p>Visit us at 123 Main Street, Springfield, IL 62701</p>'],
    ['opening hours', '<p>Opening hours: Mon-Fri 9am-5pm</p>'],
    ['a map embed', '<iframe src="https://www.google.com/maps/embed?pb=x"></iframe>'],
    ['a formatted local phone number', '<p>Call 415-555-1234</p>'],
    ['an international phone number', '<p>Call +44 20 7946 0958</p>'],
  ];
  for (const [name, body] of local) {
    it(`is reported for a page with ${name}`, () => {
      expect(codes(`<html><body><h1>Acme</h1>${body}</body></html>`)).toContain('LOCAL_BUSINESS_SCHEMA_MISSING');
    });
  }

  const global = [
    ['a toll-free sales number', '<p>Talk to sales: +1 888 926 2289 or <a href="tel:18009262289">call</a></p>'],
    ['digit runs in an inline script', '<script>var ids=[8427164043,7276899016,"026-0605632"]</script>'],
    ['test card numbers', '<p>Use 4242 4242 4242 4242</p>'],
  ];
  for (const [name, body] of global) {
    it(`is not reported for a page with only ${name}`, () => {
      expect(codes(`<html><body><h1>Acme</h1>${body}</body></html>`)).not.toContain('LOCAL_BUSINESS_SCHEMA_MISSING');
    });
  }

  it('is not reported when LocalBusiness schema is present', () => {
    const ld = JSON.stringify({ '@context': 'https://schema.org', '@type': 'Plumber', name: 'Acme' });
    expect(codes(`<html><head><script type="application/ld+json">${ld}</script></head><body><p>Call 415-555-1234</p></body></html>`)).not.toContain('LOCAL_BUSINESS_SCHEMA_MISSING');
  });
});
