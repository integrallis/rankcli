import { describe, it, expect } from 'vitest';
import { analyzeEntitySEO } from './entity-seo.js';

const URL = 'https://example.com/services';
const page = (...jsonLd: unknown[]) =>
  `<html><head>${jsonLd.map((d) => `<script type="application/ld+json">${JSON.stringify(d)}</script>`).join('')}</head><body><p>Hi</p></body></html>`;
const codes = (html: string) => analyzeEntitySEO(html, URL).issues.map((i) => i.code);

describe('NO_ENTITY_SCHEMA (rankcli #34, item 5)', () => {
  it('accepts any Organization subtype, such as Plumber or Dentist', () => {
    expect(codes(page({ '@context': 'https://schema.org', '@type': 'Plumber', name: 'A Plumber' }))).not.toContain('NO_ENTITY_SCHEMA');
    expect(codes(page({ '@context': 'https://schema.org', '@type': 'Dentist', name: 'A Dentist' }))).not.toContain('NO_ENTITY_SCHEMA');
  });

  it('accepts a @type array and a full schema.org URL as the type', () => {
    expect(codes(page({ '@type': ['LocalBusiness', 'Plumber'], name: 'x' }))).not.toContain('NO_ENTITY_SCHEMA');
    expect(codes(page({ '@type': 'https://schema.org/Restaurant', name: 'x' }))).not.toContain('NO_ENTITY_SCHEMA');
  });

  it('finds an entity nested in another node or in an @graph', () => {
    expect(codes(page({ '@type': 'Service', name: 'Drain cleaning', provider: { '@type': 'Plumber', name: 'x' } }))).not.toContain('NO_ENTITY_SCHEMA');
    expect(codes(page({ '@graph': [{ '@type': 'WebPage' }, { '@type': 'HVACBusiness', name: 'x' }] }))).not.toContain('NO_ENTITY_SCHEMA');
  });

  it('accepts a site-wide entity referenced by @id', () => {
    expect(codes(page({ '@type': 'WebPage', publisher: { '@id': 'https://example.com/#organization' } }))).not.toContain('NO_ENTITY_SCHEMA');
  });

  it('still reports a page whose schema defines no entity', () => {
    expect(codes(page({ '@type': 'WebPage', name: 'Services' }))).toContain('NO_ENTITY_SCHEMA');
    expect(codes(page())).toContain('NO_ENTITY_SCHEMA');
  });
});
