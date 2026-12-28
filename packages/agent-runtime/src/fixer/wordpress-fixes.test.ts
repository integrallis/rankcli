import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { detectWordPressLayout } from './wordpress-fixes.js';
import { generateFixes, applyFixes } from '../fixer.js';
import { detectFramework } from '../tools/files.js';
import type { SEOIssue, FrameworkInfo } from '../types.js';

const dirs: string[] = [];
function repo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'rankcli-wp-'));
  dirs.push(dir);
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  return dir;
}
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const issue = (code: string): SEOIssue => ({ severity: 'warning', category: 'technical', code, message: code, impact: 'medium' });
const THEME_CSS = '/*\nTheme Name: Harbor\nAuthor: Example\nVersion: 1.0\n*/\nbody{margin:0}';

describe('WordPress repository detection', () => {
  it('finds a whole site, a Bedrock site, a theme and a plugin', () => {
    expect(detectWordPressLayout(repo({ 'wp-content/themes/harbor/style.css': THEME_CSS }))).toEqual({ kind: 'site', muPlugins: 'wp-content/mu-plugins' });
    expect(detectWordPressLayout(repo({ 'web/app/themes/.keep': '', 'composer.json': '{"require":{"roots/wordpress":"^6.7"}}' }))).toEqual({ kind: 'site', muPlugins: 'web/app/mu-plugins' });
    expect(detectWordPressLayout(repo({ 'style.css': THEME_CSS, 'functions.php': '<?php' }))).toEqual({ kind: 'theme' });
    expect(detectWordPressLayout(repo({ 'harbor-tools.php': '<?php\n/**\n * Plugin Name: Harbor Tools\n */' }))).toEqual({ kind: 'plugin', mainFile: 'harbor-tools.php' });
  });

  // A style.css and a PHP file are in plenty of projects that are not WordPress.
  it('does not take any style.css or PHP project for WordPress', () => {
    expect(detectWordPressLayout(repo({ 'style.css': 'body{margin:0}', 'index.php': '<?php echo "hi";', 'composer.json': '{"require":{"laravel/framework":"^11"}}' }))).toBeNull();
  });

  it('wins over the theme\'s own asset build in rankcli fix', async () => {
    const dir = repo({ 'style.css': THEME_CSS, 'package.json': '{"devDependencies":{"vite":"^5","react":"^18"}}', 'vite.config.js': 'export default {}' });
    const result = await detectFramework({ cwd: dir });
    expect((result.data as FrameworkInfo).name).toBe('WordPress');
  });
});

describe('rankcli fix on a WordPress site repository', () => {
  it('adds code fixes as must-use plugins and writes nothing WordPress would not serve', async () => {
    const dir = repo({ 'wp-content/themes/harbor/style.css': THEME_CSS, 'wp-content/themes/harbor/functions.php': '<?php\n' });
    const framework = (await detectFramework({ cwd: dir })).data as FrameworkInfo;
    const fixes = await generateFixes(
      ['WP_USERS_EXPOSED', 'WP_XMLRPC_ENABLED', 'WP_ATTACHMENT_PAGES_INDEXABLE', 'AI_NO_LLMS_TXT', 'ROBOTS_TXT_MISSING', 'SITEMAP_MISSING', 'META_DESC_MISSING', 'WP_PLAIN_PERMALINKS', 'MISSING_VIEWPORT'].map(issue),
      { cwd: dir, url: 'https://example.com', framework },
    );
    const { applied } = await applyFixes(fixes, { cwd: dir });
    expect(applied.map((f) => f.file).sort()).toEqual([
      'wp-content/mu-plugins/rankcli-attachment-redirect.php',
      'wp-content/mu-plugins/rankcli-llms-txt.php',
      'wp-content/mu-plugins/rankcli-rest-users.php',
      'wp-content/mu-plugins/rankcli-xmlrpc-off.php',
    ]);
    const users = readFileSync(join(dir, 'wp-content/mu-plugins/rankcli-rest-users.php'), 'utf-8');
    expect(users).toMatch(/^<\?php\n\/\*\*\n \* Plugin Name: RankCLI/);
    expect(users).toContain("defined( 'ABSPATH' ) || exit;");
    for (const path of ['index.html', 'public/robots.txt', 'public/sitemap.xml', 'public/llms.txt']) {
      expect(existsSync(join(dir, path)), path).toBe(false);
    }
    const permalinks = fixes.find((f) => f.issue.code === 'WP_PLAIN_PERMALINKS')!;
    expect(permalinks.skipped).toBe(true);
    expect(permalinks.skipReason).toContain('Settings > Permalinks');
  });

  it('returns the code to paste into functions.php for a theme repository', async () => {
    const dir = repo({ 'style.css': THEME_CSS, 'functions.php': '<?php\n' });
    const framework = (await detectFramework({ cwd: dir })).data as FrameworkInfo;
    const fixes = await generateFixes([issue('WP_XMLRPC_ENABLED')], { cwd: dir, url: 'https://example.com', framework });
    expect(fixes[0]).toMatchObject({ file: 'functions.php', skipped: true, after: "add_filter( 'xmlrpc_enabled', '__return_false' );" });
    const { applied } = await applyFixes(fixes, { cwd: dir });
    expect(applied).toEqual([]);
    expect(readFileSync(join(dir, 'functions.php'), 'utf-8')).toBe('<?php\n');
  });
});
