# RankCLI SEO Audit for WordPress

A WordPress plugin (in `rankcli/`) that adds Tools > RankCLI SEO Audit:

- **Settings checks**, read from the site's own options with no outside request: "Discourage
  search engines", plain permalinks, no SEO plugin, attachment pages not redirected, XML-RPC on,
  core's sitemap next to Yoast's or Rank Math's. Each uses the same code as the RankCLI audit
  (`WP_PLAIN_PERMALINKS`, `WP_ATTACHMENT_PAGES_INDEXABLE`, ...), so the docs link to the same fix.
- **Home page audit** on click: posts `home_url()` to the free-audit endpoint the rankcli.dev
  site uses and lists the findings.

## License

GPL-2.0-or-later (`rankcli/LICENSE`), as WordPress.org requires. This folder holds only its own
PHP and shares no code with the FSL-licensed packages in this repository; Integrallis Software
holds the copyright to both and licenses this folder separately.

## Release to WordPress.org

Not submitted yet. Submission needs the wordpress.org account that will own the plugin:

1. Zip the `rankcli/` folder and upload it at https://wordpress.org/plugins/developers/add/.
2. After approval, commit `rankcli/` to the SVN `trunk/`, tag `tags/0.1.0`, and add banner and
   icon images under `assets/`.

`php -l` runs on every file in CI (`.github/workflows/ci.yml`, job `wordpress-plugin`). Before
submitting, also run the Plugin Check plugin (https://wordpress.org/plugins/plugin-check/) on a
test site.
