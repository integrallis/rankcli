import { describe, it, expect } from 'vitest';
import { parseRobotsTxt, isPathAllowed, rootAccess, normalizeRobotsPath, robotsPatternMatches } from './robots.js';

const allowed = (robots: string, path: string, tokens: string[] = ['examplebot']) =>
  isPathAllowed(parseRobotsTxt(robots), tokens, path);

describe('robots.txt matching per RFC 9309', () => {
  it('allows everything with no robots.txt rules or an empty Disallow', () => {
    expect(allowed('', '/anything')).toBe(true);
    expect(allowed('User-agent: *\nDisallow:\n', '/anything')).toBe(true);
    expect(allowed('User-agent: *\nAllow:\nDisallow: /x\n', '/y')).toBe(true);
  });

  it('Allow: /$ with Disallow: / lets in the home page only', () => {
    const robots = 'User-agent: *\nDisallow: /\nAllow: /$\n';
    expect(allowed(robots, '/')).toBe(true);
    expect(allowed(robots, '/foo')).toBe(false);
    expect(allowed(robots, '/?q=1')).toBe(false);
    expect(rootAccess(parseRobotsTxt(robots), ['*'])).toBe('home-only');
  });

  it('Disallow: * blocks everything', () => {
    const robots = 'User-agent: Google-Extended\nDisallow: *\n';
    expect(allowed(robots, '/', ['google-extended'])).toBe(false);
    expect(allowed(robots, '/page', ['google-extended'])).toBe(false);
    expect(rootAccess(parseRobotsTxt(robots), ['google-extended'])).toBe('blocked');
    expect(allowed(robots, '/', ['gptbot'])).toBe(true);
  });

  it('Disallow: /*.pdf$ blocks PDFs and nothing else', () => {
    const robots = 'User-agent: *\nDisallow: /*.pdf$\n';
    expect(allowed(robots, '/docs/guide.pdf')).toBe(false);
    expect(allowed(robots, '/guide.pdf?x=1')).toBe(true);
    expect(allowed(robots, '/guide.pdf.html')).toBe(true);
    expect(allowed(robots, '/')).toBe(true);
  });

  it('the longest matching pattern wins, whatever the order', () => {
    expect(allowed('User-agent: *\nAllow: /shop/public\nDisallow: /shop\n', '/shop/public/a')).toBe(true);
    expect(allowed('User-agent: *\nDisallow: /shop\nAllow: /shop/public\n', '/shop/public/a')).toBe(true);
    expect(allowed('User-agent: *\nAllow: /shop\nDisallow: /shop/private\n', '/shop/private/a')).toBe(false);
  });

  it('Allow wins a tie in pattern length', () => {
    expect(allowed('User-agent: *\nDisallow: /page\nAllow: /page\n', '/page')).toBe(true);
    expect(allowed('User-agent: *\nDisallow: /*/likes\nAllow: /i/api/*\n', '/i/api/likes')).toBe(true);
    expect(allowed('User-agent: *\nDisallow: /\nAllow: /\n', '/x')).toBe(true);
    expect(allowed('User-agent: *\nDisallow: /*\nAllow: /\n', '/x')).toBe(false); // /* is longer
  });

  it('a named group replaces the * group entirely', () => {
    const robots = 'User-agent: *\nDisallow: /\n\nUser-agent: GPTBot\nDisallow: /private\n';
    expect(allowed(robots, '/blog', ['gptbot'])).toBe(true);
    expect(allowed(robots, '/blog', ['ccbot'])).toBe(false);
  });

  it('merges every group that names the crawler, and consecutive User-agent lines share rules', () => {
    const robots = [
      'User-agent: GPTBot',
      'User-agent: ClaudeBot',
      'Disallow: /a',
      '',
      'User-agent: claudebot',
      'Disallow: /b',
    ].join('\n');
    expect(allowed(robots, '/a', ['claudebot'])).toBe(false);
    expect(allowed(robots, '/b', ['claudebot'])).toBe(false);
    expect(allowed(robots, '/b', ['gptbot'])).toBe(true);
  });

  it('merges every * group', () => {
    const robots = 'User-agent: *\nDisallow: /a\n\nUser-agent: *\nDisallow: /b\n';
    expect(allowed(robots, '/a')).toBe(false);
    expect(allowed(robots, '/b')).toBe(false);
  });

  it('a non-rule line ends a run of User-agent lines', () => {
    const robots = 'User-agent: bingbot\nCrawl-delay: 5\nUser-agent: *\nDisallow: /\n';
    expect(allowed(robots, '/x', ['bingbot'])).toBe(true);
    expect(allowed(robots, '/x', ['gptbot'])).toBe(false);
  });

  it('matches product tokens case-insensitively and ignores versions', () => {
    const robots = 'User-agent: GPTBot/1.1\nDisallow: /\n';
    expect(allowed(robots, '/', ['gptbot'])).toBe(false);
    expect(allowed(robots, '/', ['GPTBot'])).toBe(false);
    // No substring matching: "gpt" is not GPTBot's group.
    expect(allowed('User-agent: gpt\nDisallow: /\n', '/', ['gptbot'])).toBe(true);
  });

  it('tolerates CRLF, a BOM, comments, case and spaces before the colon', () => {
    const robots = '\uFEFFuser-agent: *   # everyone\r\nDISALLOW : /\r\nAllow : /$\r\n';
    expect(allowed(robots, '/')).toBe(true);
    expect(allowed(robots, '/x')).toBe(false);
  });

  it('ignores rules before any User-agent line', () => {
    expect(allowed('Disallow: /\nUser-agent: *\nDisallow: /x\n', '/y')).toBe(true);
  });

  it('always allows /robots.txt', () => {
    expect(allowed('User-agent: *\nDisallow: /\n', '/robots.txt')).toBe(true);
  });

  it('normalizes percent-encoding on both sides', () => {
    expect(normalizeRobotsPath('/%7euser')).toBe('/~user');
    expect(normalizeRobotsPath('/a%2fb')).toBe('/a%2Fb');
    expect(normalizeRobotsPath('/café')).toBe('/caf%C3%A9');
    expect(allowed('User-agent: *\nDisallow: /~user\n', '/%7Euser/page')).toBe(false);
    expect(allowed('User-agent: *\nDisallow: /café\n', '/caf%c3%a9')).toBe(false);
    expect(allowed('User-agent: *\nDisallow: /a%2Fb\n', '/a/b')).toBe(true);
  });

  it('treats only * and $ as special', () => {
    expect(robotsPatternMatches('/a.b', '/axb')).toBe(false);
    expect(robotsPatternMatches('/fish*.php', '/fishheads/catfish.php?parameters')).toBe(true);
    expect(robotsPatternMatches('/[a-z]', '/b')).toBe(false);
    expect(robotsPatternMatches('/x$y', '/x$y')).toBe(true);
  });
});

// Snippets from real robots.txt files (December 2026) where the old reading disagreed with
// RFC 9309 in the robots.txt AI crawler study (integrallis/rankcli#96).
describe('regressions from real robots.txt files', () => {
  it('naver.com: Disallow: / with "Allow : /$" is home page only', () => {
    const robots = 'User-agent: *\nDisallow: /\nAllow : /$\nAllow : /.well-known/privacy-sandbox-attestations.json';
    const parsed = parseRobotsTxt(robots);
    expect(rootAccess(parsed, ['gptbot'])).toBe('home-only');
    expect(isPathAllowed(parsed, ['gptbot'], '/.well-known/privacy-sandbox-attestations.json')).toBe(true);
  });

  it('bloomberg.com: a named group with Disallow: / and Allow: /$ among section allows', () => {
    const robots = [
      'User-agent: *',
      'Disallow: /search',
      'Allow: /account/newsletters',
      'Disallow: /account/*',
      '',
      'User-agent: Google-Extended',
      'Disallow: /',
      'Allow: /professional',
      'Allow: /company',
      'Allow: /$',
      'Allow: /?bloomberg_debug=',
      'Allow: /europe$',
      'Allow: /europe/$',
    ].join('\n');
    const parsed = parseRobotsTxt(robots);
    expect(rootAccess(parsed, ['google-extended'])).toBe('home-only');
    expect(isPathAllowed(parsed, ['google-extended'], '/europe')).toBe(true);
    expect(isPathAllowed(parsed, ['google-extended'], '/europe/story')).toBe(false);
    expect(isPathAllowed(parsed, ['google-extended'], '/company/about')).toBe(true);
    expect(rootAccess(parsed, ['gptbot'])).toBe('allowed');
    expect(isPathAllowed(parsed, ['gptbot'], '/account/settings')).toBe(false);
    expect(isPathAllowed(parsed, ['gptbot'], '/account/newsletters')).toBe(true);
  });

  it('x.com: Disallow: * in the AI crawler groups blocks them; search engines keep their rules', () => {
    const robots = [
      'User-agent: Googlebot',
      'User-agent: Bingbot',
      '',
      'Allow: /i/api/',
      'Allow: /i/api/*',
      'Disallow: /*/likes',
      'Disallow: /*/photo$',
      'Allow: /*?',
      '',
      'User-Agent: Google-Extended',
      'Disallow: *',
      '',
      'User-Agent: Applebot-Extended',
      'Disallow: *',
      '',
      'User-agent: meta-externalagent',
      'Disallow: *',
      '',
      'User-agent: *',
      'Disallow: /',
    ].join('\n');
    const parsed = parseRobotsTxt(robots);
    for (const token of ['google-extended', 'applebot-extended', 'meta-externalagent']) {
      expect(rootAccess(parsed, [token])).toBe('blocked');
    }
    expect(rootAccess(parsed, ['googlebot'])).toBe('allowed');
    expect(isPathAllowed(parsed, ['bingbot'], '/jack/likes')).toBe(false);
    expect(isPathAllowed(parsed, ['googlebot'], '/i/api/likes')).toBe(true);
    expect(isPathAllowed(parsed, ['googlebot'], '/jack/status/1/photo')).toBe(false);
    expect(isPathAllowed(parsed, ['googlebot'], '/jack/status/1/photo/1')).toBe(true);
  });
});
