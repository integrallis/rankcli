<?php
/**
 * Plugin Name:       RankCLI SEO Audit
 * Plugin URI:        https://rankcli.dev/seo/wordpress
 * Description:       Checks this site's WordPress settings that affect search and AI search, and runs RankCLI's free 280+ check audit of the home page on request.
 * Version:           0.1.0
 * Requires at least: 6.0
 * Requires PHP:      7.4
 * Author:            Integrallis Software
 * Author URI:        https://rankcli.dev
 * License:           GPL-2.0-or-later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       rankcli
 */

defined( 'ABSPATH' ) || exit;

define( 'RANKCLI_PLUGIN_VERSION', '0.1.0' );

/*
 * The audit service. A site's address is sent only when an administrator clicks "Run the audit";
 * see "External services" in readme.txt. Override with define( 'RANKCLI_AUDIT_ENDPOINT', '...' ).
 */
if ( ! defined( 'RANKCLI_AUDIT_ENDPOINT' ) ) {
	define( 'RANKCLI_AUDIT_ENDPOINT', 'https://bspljbxwbjiqueeyzyat.supabase.co/functions/v1/free-audit' );
}

const RANKCLI_OPTION = 'rankcli_last_audit';
const RANKCLI_DOCS   = 'https://rankcli.dev/seo/wordpress';

add_action( 'admin_menu', 'rankcli_admin_menu' );
add_action( 'admin_post_rankcli_run_audit', 'rankcli_handle_run_audit' );

function rankcli_admin_menu() {
	add_management_page(
		__( 'RankCLI SEO Audit', 'rankcli' ),
		__( 'RankCLI SEO Audit', 'rankcli' ),
		'manage_options',
		'rankcli',
		'rankcli_render_page'
	);
}

/**
 * The SEO plugin that is active, by the constants and classes each one defines.
 *
 * @return string|null Display name, or null when none is active.
 */
function rankcli_seo_plugin() {
	$plugins = array(
		'Yoast SEO'         => defined( 'WPSEO_VERSION' ),
		'Rank Math'         => class_exists( 'RankMath' ),
		'All in One SEO'    => defined( 'AIOSEO_VERSION' ),
		'SEOPress'          => defined( 'SEOPRESS_VERSION' ),
		'The SEO Framework' => defined( 'THE_SEO_FRAMEWORK_VERSION' ),
		'Slim SEO'          => defined( 'SLIM_SEO_VER' ),
	);
	foreach ( $plugins as $name => $active ) {
		if ( $active ) {
			return $name;
		}
	}
	return null;
}

/**
 * Checks read from this site's own settings. No request leaves the server.
 * Each has the same code as the RankCLI audit, so the docs link to the same fix.
 *
 * @return array<int, array{code:string, ok:bool, title:string, detail:string}>
 */
function rankcli_local_checks() {
	$checks     = array();
	$seo_plugin = rankcli_seo_plugin();

	$checks[] = array(
		'code'   => 'NOINDEX_TAG',
		'ok'     => (bool) get_option( 'blog_public' ),
		'title'  => __( 'Search engines are allowed to index the site', 'rankcli' ),
		'detail' => __( 'Settings > Reading > "Discourage search engines from indexing this site" is ticked. Every page says noindex and core\'s sitemap is off.', 'rankcli' ),
	);

	$checks[] = array(
		'code'   => 'WP_PLAIN_PERMALINKS',
		'ok'     => '' !== (string) get_option( 'permalink_structure' ),
		'title'  => __( 'Permalinks use words, not ?p=123', 'rankcli' ),
		'detail' => __( 'Settings > Permalinks is on "Plain". Choose "Post name"; WordPress redirects the old ?p= links itself.', 'rankcli' ),
	);

	$checks[] = array(
		'code'   => 'WORDPRESS_NO_SEO_PLUGIN',
		'ok'     => null !== $seo_plugin,
		/* translators: %s: SEO plugin name. */
		'title'  => $seo_plugin ? sprintf( __( 'SEO plugin active: %s', 'rankcli' ), $seo_plugin ) : __( 'An SEO plugin is active', 'rankcli' ),
		'detail' => __( 'No SEO plugin found. Yoast SEO, Rank Math or The SEO Framework write titles, descriptions, canonicals, Open Graph tags and schema for every page.', 'rankcli' ),
	);

	// WordPress 6.4 added the option; before it, attachment pages were always on.
	$attachment_pages = get_option( 'wp_attachment_pages_enabled', '1' );
	$redirected       = ( defined( 'WPSEO_VERSION' ) && class_exists( 'WPSEO_Options' ) && WPSEO_Options::get( 'disable-attachment' ) )
		|| ( class_exists( 'RankMath\\Helper' ) && \RankMath\Helper::get_settings( 'general.attachment_redirect_urls' ) );
	$checks[]         = array(
		'code'   => 'WP_ATTACHMENT_PAGES_INDEXABLE',
		'ok'     => '0' === (string) $attachment_pages || $redirected,
		'title'  => __( 'Media attachment pages redirect to the file', 'rankcli' ),
		'detail' => __( 'Each upload has its own thin page. Turn on "Redirect attachment URLs" in Yoast (Settings > Advanced > Media pages) or "Redirect Attachments" in Rank Math (General Settings > Links).', 'rankcli' ),
	);

	$checks[] = array(
		'code'   => 'WP_XMLRPC_ENABLED',
		'ok'     => ! apply_filters( 'xmlrpc_enabled', true ),
		'title'  => __( 'XML-RPC is off', 'rankcli' ),
		'detail' => __( 'xmlrpc.php accepts requests. Unless you use Jetpack or an XML-RPC publishing app, add add_filter( \'xmlrpc_enabled\', \'__return_false\' ); or turn it off in your security plugin.', 'rankcli' ),
	);

	if ( in_array( $seo_plugin, array( 'Yoast SEO', 'Rank Math' ), true ) && function_exists( 'wp_sitemaps_get_server' ) ) {
		$checks[] = array(
			'code'   => 'WP_DUPLICATE_SITEMAPS',
			'ok'     => ! wp_sitemaps_get_server()->sitemaps_enabled(),
			'title'  => __( 'Only one sitemap is served', 'rankcli' ),
			/* translators: %s: SEO plugin name. */
			'detail' => sprintf( __( 'Core\'s /wp-sitemap.xml is on next to %s\'s /sitemap_index.xml. Something re-enabled it; add_filter( \'wp_sitemaps_enabled\', \'__return_false\' ); turns it off.', 'rankcli' ), $seo_plugin ),
		);
	}

	return $checks;
}

function rankcli_handle_run_audit() {
	if ( ! current_user_can( 'manage_options' ) ) {
		wp_die( esc_html__( 'You are not allowed to run the audit.', 'rankcli' ), 403 );
	}
	check_admin_referer( 'rankcli_run_audit' );

	$url      = home_url( '/' );
	$response = wp_remote_post(
		RANKCLI_AUDIT_ENDPOINT,
		array(
			'timeout' => 120,
			'headers' => array( 'Content-Type' => 'application/json' ),
			'body'    => wp_json_encode(
				array(
					'url'    => $url,
					'source' => 'wordpress-plugin/' . RANKCLI_PLUGIN_VERSION,
				)
			),
		)
	);

	$result = array(
		'url' => $url,
		'at'  => time(),
	);
	if ( is_wp_error( $response ) ) {
		$result['error'] = $response->get_error_message();
	} else {
		$body = json_decode( wp_remote_retrieve_body( $response ), true );
		if ( 200 !== wp_remote_retrieve_response_code( $response ) || ! is_array( $body ) ) {
			$result['error'] = is_array( $body ) && ! empty( $body['error'] ) ? (string) $body['error'] : __( 'The audit service did not answer. Try again in a few minutes.', 'rankcli' );
		} else {
			$result['score']  = isset( $body['score'] ) ? (int) $body['score'] : null;
			$result['checks'] = isset( $body['checksRun'] ) ? (int) $body['checksRun'] : null;
			$result['issues'] = array();
			foreach ( (array) ( $body['issues'] ?? array() ) as $issue ) {
				$result['issues'][] = array(
					'code'        => sanitize_text_field( $issue['code'] ?? '' ),
					'severity'    => sanitize_key( $issue['severity'] ?? 'notice' ),
					'title'       => sanitize_text_field( $issue['title'] ?? '' ),
					'description' => sanitize_text_field( $issue['description'] ?? '' ),
				);
			}
		}
	}
	update_option( RANKCLI_OPTION, $result, false );

	wp_safe_redirect( admin_url( 'tools.php?page=rankcli' ) );
	exit;
}

function rankcli_render_page() {
	if ( ! current_user_can( 'manage_options' ) ) {
		return;
	}
	$last = get_option( RANKCLI_OPTION );
	?>
	<div class="wrap">
		<h1><?php esc_html_e( 'RankCLI SEO Audit', 'rankcli' ); ?></h1>

		<h2><?php esc_html_e( 'WordPress settings', 'rankcli' ); ?></h2>
		<p><?php esc_html_e( 'Read from this site\'s settings. Nothing is sent anywhere.', 'rankcli' ); ?></p>
		<table class="widefat striped">
			<tbody>
			<?php foreach ( rankcli_local_checks() as $check ) : ?>
				<tr>
					<td style="width:2em"><?php echo $check['ok'] ? '<span class="dashicons dashicons-yes" style="color:#008a20"></span>' : '<span class="dashicons dashicons-warning" style="color:#b32d2e"></span>'; ?></td>
					<td>
						<strong><?php echo esc_html( $check['title'] ); ?></strong>
						<?php if ( ! $check['ok'] ) : ?>
							<br><?php echo esc_html( $check['detail'] ); ?>
							<a href="<?php echo esc_url( RANKCLI_DOCS . '#' . strtolower( $check['code'] ) ); ?>" target="_blank" rel="noopener"><?php esc_html_e( 'How to fix', 'rankcli' ); ?></a>
						<?php endif; ?>
					</td>
				</tr>
			<?php endforeach; ?>
			</tbody>
		</table>

		<h2><?php esc_html_e( 'Full audit of the home page', 'rankcli' ); ?></h2>
		<p>
			<?php
			printf(
				/* translators: %s: the site's home URL. */
				esc_html__( 'Sends %s to rankcli.dev, which fetches the page the way a search engine and AI crawlers do and runs 280+ checks: meta tags, canonicals, robots.txt, sitemaps, structured data, llms.txt, AI crawler access and more. Free, no account. Only the address is sent.', 'rankcli' ),
				'<code>' . esc_html( home_url( '/' ) ) . '</code>'
			);
			?>
		</p>
		<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
			<input type="hidden" name="action" value="rankcli_run_audit">
			<?php wp_nonce_field( 'rankcli_run_audit' ); ?>
			<?php submit_button( __( 'Run the audit', 'rankcli' ), 'primary', 'submit', false ); ?>
		</form>

		<?php if ( is_array( $last ) ) : ?>
			<h3>
				<?php
				printf(
					/* translators: %s: how long ago the audit ran. */
					esc_html__( 'Last audit, %s ago', 'rankcli' ),
					esc_html( human_time_diff( (int) $last['at'] ) )
				);
				?>
			</h3>
			<?php if ( ! empty( $last['error'] ) ) : ?>
				<div class="notice notice-error inline"><p><?php echo esc_html( $last['error'] ); ?></p></div>
			<?php else : ?>
				<p>
					<?php
					printf(
						/* translators: 1: score out of 100, 2: number of findings, 3: number of checks. */
						esc_html__( 'Score %1$d/100. %2$d findings from %3$d checks.', 'rankcli' ),
						(int) $last['score'],
						count( $last['issues'] ),
						(int) $last['checks']
					);
					?>
				</p>
				<?php if ( $last['issues'] ) : ?>
				<table class="widefat striped">
					<thead><tr><th><?php esc_html_e( 'Severity', 'rankcli' ); ?></th><th><?php esc_html_e( 'Finding', 'rankcli' ); ?></th><th><?php esc_html_e( 'Code', 'rankcli' ); ?></th></tr></thead>
					<tbody>
					<?php foreach ( $last['issues'] as $issue ) : ?>
						<tr>
							<td><?php echo esc_html( $issue['severity'] ); ?></td>
							<td><strong><?php echo esc_html( $issue['title'] ); ?></strong><br><?php echo esc_html( $issue['description'] ); ?></td>
							<td><code><?php echo esc_html( $issue['code'] ); ?></code></td>
						</tr>
					<?php endforeach; ?>
					</tbody>
				</table>
				<?php endif; ?>
			<?php endif; ?>
			<p>
				<a href="<?php echo esc_url( 'https://rankcli.dev/free-audit?url=' . rawurlencode( home_url( '/' ) ) ); ?>" target="_blank" rel="noopener"><?php esc_html_e( 'See each fix on rankcli.dev', 'rankcli' ); ?></a>
			</p>
		<?php endif; ?>
	</div>
	<?php
}
