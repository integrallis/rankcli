// What `rankcli fix` can change in a WordPress repository.
//
// A WordPress site has no index.html, no public/ folder and no head component: robots.txt is a
// virtual file core builds on each request, the sitemap comes from core or the SEO plugin, and
// titles and meta tags come from the theme plus that plugin. The generic fixer wrote
// index.html, public/robots.txt and public/sitemap.xml into WordPress repos, where they do
// nothing (or, at the web root, replace core's virtual robots.txt with a placeholder).
//
// Where the repository holds the whole site (wp-content/ or a Bedrock web/app/), a fix that is
// code goes in as a must-use plugin: one small file in mu-plugins, loaded by WordPress without
// activation, removed by deleting it. A theme or plugin repository cannot add one, so the same
// code comes back as a skipped fix to paste into functions.php. Settings (permalinks, the SEO
// plugin's options) are skipped with the place to change them.

import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import type { GeneratedFix } from '../fixer.js';

export type WordPressLayout =
  | { kind: 'site'; muPlugins: string }
  | { kind: 'theme' }
  | { kind: 'plugin'; mainFile: string };

function readHead(path: string): string {
  try {
    return readFileSync(path, 'utf-8').slice(0, 8192);
  } catch {
    return '';
  }
}

function composerRequiresWordPress(cwd: string): boolean {
  const path = join(cwd, 'composer.json');
  if (!existsSync(path)) return false;
  try {
    const composer = JSON.parse(readFileSync(path, 'utf-8')) as { require?: Record<string, string> };
    return Object.keys(composer.require ?? {}).some(
      (p) => p === 'roots/wordpress' || p === 'johnpbloch/wordpress' || p === 'johnpbloch/wordpress-core' || p.startsWith('wpackagist-'),
    );
  } catch {
    return false;
  }
}

/**
 * The kind of WordPress repository at `cwd`, or null when it is not one.
 *
 * A whole site: wp-config.php, wp-content/, or Bedrock (web/app/ with roots/wordpress in
 * composer.json). A theme: style.css whose header has "Theme Name:". A plugin: a PHP file in
 * the root whose header has "Plugin Name:". Headers, not file names, because style.css and
 * functions.php exist in plenty of projects that are not WordPress.
 */
export function detectWordPressLayout(cwd: string): WordPressLayout | null {
  if (existsSync(join(cwd, 'web/app')) && composerRequiresWordPress(cwd)) {
    return { kind: 'site', muPlugins: 'web/app/mu-plugins' };
  }
  if (existsSync(join(cwd, 'wp-config.php')) || existsSync(join(cwd, 'wp-content/themes')) || existsSync(join(cwd, 'wp-content/plugins'))) {
    return { kind: 'site', muPlugins: 'wp-content/mu-plugins' };
  }
  if (/^[ \t/*#@]*Theme Name\s*:/im.test(readHead(join(cwd, 'style.css')))) {
    return { kind: 'theme' };
  }
  let entries: string[] = [];
  try {
    entries = readdirSync(cwd).filter((f) => f.endsWith('.php'));
  } catch {
    return null;
  }
  for (const file of entries) {
    if (/^[ \t/*#@]*Plugin Name\s*:/im.test(readHead(join(cwd, file)))) {
      return { kind: 'plugin', mainFile: file };
    }
  }
  return null;
}

interface WpFix {
  /** File name inside mu-plugins. */
  file: string;
  /** The code, without the opening <?php and plugin header. */
  code: string;
  explanation: string;
}

const MU_PLUGIN_FIXES: Record<string, WpFix> = {
  WP_USERS_EXPOSED: {
    file: 'rankcli-rest-users.php',
    explanation: 'Closes /wp-json/wp/v2/users to visitors who are not logged in, so the REST API stops listing usernames. Editors still get it in the block editor.',
    code: `add_filter( 'rest_endpoints', function ( $endpoints ) {
	if ( ! is_user_logged_in() ) {
		unset( $endpoints['/wp/v2/users'], $endpoints['/wp/v2/users/(?P<id>[\\d]+)'] );
	}
	return $endpoints;
} );`,
  },
  WP_XMLRPC_ENABLED: {
    file: 'rankcli-xmlrpc-off.php',
    explanation: 'Turns XML-RPC off. Delete this file if you use Jetpack or an XML-RPC publishing app.',
    code: `add_filter( 'xmlrpc_enabled', '__return_false' );`,
  },
  WP_DUPLICATE_SITEMAPS: {
    file: 'rankcli-core-sitemap-off.php',
    explanation: "Turns WordPress core's /wp-sitemap.xml off so only the SEO plugin's sitemap is served.",
    code: `add_filter( 'wp_sitemaps_enabled', '__return_false' );`,
  },
  WP_ATTACHMENT_PAGES_INDEXABLE: {
    file: 'rankcli-attachment-redirect.php',
    explanation: 'Redirects media attachment pages to the file itself (what WordPress 6.4+ does on new sites), so thin pages per upload stop being crawled.',
    code: `add_action( 'template_redirect', function () {
	if ( ! is_attachment() ) {
		return;
	}
	$file = wp_get_attachment_url( get_queried_object_id() );
	if ( $file ) {
		wp_safe_redirect( $file, 301 );
		exit;
	}
} );`,
  },
  AI_NO_LLMS_TXT: {
    file: 'rankcli-llms-txt.php',
    explanation: 'Serves /llms.txt from WordPress itself: the site title and tagline, then your pages and latest posts with their excerpts. It updates as you publish. Remove it if an SEO plugin already writes llms.txt.',
    code: `add_action( 'init', function () {
	$path = wp_parse_url( $_SERVER['REQUEST_URI'] ?? '', PHP_URL_PATH );
	if ( '/llms.txt' !== $path ) {
		return;
	}
	$line = function ( $post ) {
		$summary = wp_strip_all_tags( get_the_excerpt( $post ) );
		return '- [' . get_the_title( $post ) . '](' . get_permalink( $post ) . ')' . ( $summary ? ': ' . $summary : '' );
	};
	$out = array( '# ' . get_bloginfo( 'name' ), '', '> ' . get_bloginfo( 'description' ), '' );
	$pages = get_posts( array( 'post_type' => 'page', 'numberposts' => 30, 'orderby' => 'menu_order', 'order' => 'ASC' ) );
	if ( $pages ) {
		$out[] = '## Pages';
		$out[] = '';
		foreach ( $pages as $page ) {
			$out[] = $line( $page );
		}
		$out[] = '';
	}
	$posts = get_posts( array( 'numberposts' => 30 ) );
	if ( $posts ) {
		$out[] = '## Posts';
		$out[] = '';
		foreach ( $posts as $post ) {
			$out[] = $line( $post );
		}
	}
	header( 'Content-Type: text/plain; charset=utf-8' );
	echo implode( "\\n", $out ) . "\\n";
	exit;
}, 0 );`,
  },
};

// Settings and plugin options: nothing in the repository to change.
const SETTINGS: Record<string, string> = {
  WP_PLAIN_PERMALINKS: 'Settings > Permalinks > "Post name", then Save. WordPress redirects the old ?p= URLs itself.',
  WP_SEO_PLUGIN_SITEMAP_BROKEN: "Settings > Permalinks > Save (rebuilds rewrite rules), check the SEO plugin's sitemap is on, and purge sitemap_index.xml from any cache or CDN.",
  WORDPRESS_NO_SEO_PLUGIN: 'Plugins > Add New: install Yoast SEO, Rank Math or The SEO Framework. It writes titles, descriptions, canonicals, Open Graph tags, schema and the sitemap for every page.',
  NOINDEX_TAG: 'Settings > Reading: untick "Discourage search engines from indexing this site", or the page\'s noindex setting in the SEO plugin.',
};

const HEAD_CODES = new Set([
  'MISSING_TITLE', 'TITLE_MISSING', 'MISSING_META_DESC', 'META_DESC_MISSING', 'MISSING_CANONICAL', 'CANONICAL_MISSING',
  'MISSING_OG_TAGS', 'OG_TITLE_MISSING', 'OG_DESC_MISSING', 'OG_DESCRIPTION_MISSING', 'OG_IMAGE_MISSING', 'OG_URL_MISSING', 'OG_TYPE_MISSING',
  'MISSING_TWITTER_CARD', 'TWITTER_CARD_MISSING', 'TWITTER_TITLE_MISSING', 'TWITTER_DESC_MISSING', 'TWITTER_DESCRIPTION_MISSING', 'TWITTER_IMAGE_MISSING',
  'MISSING_SCHEMA', 'SCHEMA_MISSING', 'SCHEMA_ORG_MISSING', 'NO_ORGANIZATION_SCHEMA', 'NO_ENTITY_SCHEMA',
]);
const ROBOTS_CODES = new Set(['MISSING_ROBOTS', 'ROBOTS_TXT_MISSING', 'ROBOTS_TXT_WARNINGS', 'ROBOTS_TXT_INVALID_SYNTAX']);
const SITEMAP_CODES = new Set(['MISSING_SITEMAP', 'SITEMAP_MISSING', 'BING_SITEMAP_MISSING']);

function muPluginFile(name: string, fix: WpFix): string {
  return `<?php
/**
 * Plugin Name: ${name}
 * Description: ${fix.explanation}
 * Author: RankCLI (rankcli fix)
 */

defined( 'ABSPATH' ) || exit;

${fix.code}
`;
}

/**
 * The fix for one issue on a WordPress repository, or undefined when WordPress has nothing
 * special to say and the generic fixer should handle it (it is then marked skipped by the
 * caller if it would write a file WordPress does not serve).
 */
export function generateWordPressFix(code: string, message: string, layout: WordPressLayout): GeneratedFix | undefined {
  const issue = { code, message, severity: 'warning' as const };
  const mu = MU_PLUGIN_FIXES[code];
  if (mu) {
    const name = `RankCLI: ${mu.file.replace(/^rankcli-|\.php$/g, '').replace(/-/g, ' ')}`;
    if (layout.kind === 'site') {
      return {
        issue,
        file: `${layout.muPlugins}/${mu.file}`,
        before: null,
        after: muPluginFile(name, mu),
        explanation: `${mu.explanation} Added as a must-use plugin: WordPress loads it without activation, and deleting the file undoes it.`,
      };
    }
    const target = layout.kind === 'theme' ? 'functions.php' : layout.mainFile;
    return {
      issue,
      file: target,
      before: null,
      after: mu.code,
      explanation: mu.explanation,
      skipped: true,
      skipReason: `This is a WordPress ${layout.kind} repository: add the code to ${target}, or to a mu-plugin on the site, so it ships with your next release.`,
    };
  }
  if (SETTINGS[code]) {
    return { issue, file: 'wp-admin', before: null, after: '', explanation: SETTINGS[code], skipped: true, skipReason: `A WordPress setting, not a file: ${SETTINGS[code]}` };
  }
  if (HEAD_CODES.has(code)) {
    const reason = 'On WordPress the SEO plugin writes titles, descriptions, canonicals, Open Graph, Twitter Card and schema for each page. Install Yoast SEO, Rank Math or The SEO Framework, or fill in the missing field on the post in its SEO panel. For a theme, make sure functions.php calls add_theme_support( \'title-tag\' ) and header.php calls wp_head().';
    return { issue, file: 'wp-admin', before: null, after: '', explanation: reason, skipped: true, skipReason: reason };
  }
  if (ROBOTS_CODES.has(code)) {
    const reason = 'WordPress builds robots.txt on each request; a physical robots.txt in the web root replaces it. Edit it with the SEO plugin\'s robots.txt editor (Yoast: Tools > File editor; Rank Math: General Settings > Edit robots.txt) or the robots_txt filter.';
    return { issue, file: 'wp-admin', before: null, after: '', explanation: reason, skipped: true, skipReason: reason };
  }
  if (SITEMAP_CODES.has(code)) {
    const reason = 'WordPress 5.5+ serves /wp-sitemap.xml itself, and Yoast or Rank Math replace it with /sitemap_index.xml. If none answers, check Settings > Reading ("Discourage search engines" turns core\'s sitemap off) and save Settings > Permalinks.';
    return { issue, file: 'wp-admin', before: null, after: '', explanation: reason, skipped: true, skipReason: reason };
  }
  return undefined;
}
