<?php
/**
 * Removes the stored result of the last audit. The plugin keeps nothing else.
 */

defined( 'WP_UNINSTALL_PLUGIN' ) || exit;

delete_option( 'rankcli_last_audit' );
