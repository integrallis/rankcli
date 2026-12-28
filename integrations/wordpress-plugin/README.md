# RankCLI SEO Audit for WordPress

A WordPress plugin, slug `rankcli-seo-audit` (in `rankcli-seo-audit/`), that adds Tools > RankCLI SEO Audit:

- **Settings checks**, read from the site's own options with no outside request: "Discourage
  search engines", plain permalinks, no SEO plugin, attachment pages not redirected, XML-RPC on,
  core's sitemap next to Yoast's or Rank Math's. Each uses the same code as the RankCLI audit
  (`WP_PLAIN_PERMALINKS`, `WP_ATTACHMENT_PAGES_INDEXABLE`, ...), so the docs link to the same fix.
- **Home page audit** on click: posts `home_url()` to the free-audit endpoint the rankcli.dev
  site uses and lists the findings.

## License

GPL-2.0-or-later (`rankcli-seo-audit/LICENSE`), as WordPress.org requires. This folder holds only its own
PHP and shares no code with the FSL-licensed packages in this repository; Integrallis Software
holds the copyright to both and licenses this folder separately.

## Release to WordPress.org

Submitted by the founder from the wordpress.org account `rankcli`. Before each submission or
release:

1. Run Plugin Check 2.2+ with `--include-experimental` on a test site (`wp plugin check
   rankcli-seo-audit --include-experimental`); it must report no errors and no warnings.
2. Zip the folder: `cd integrations/wordpress-plugin && zip -r rankcli-seo-audit.zip rankcli-seo-audit`.
3. First release: upload the zip at https://wordpress.org/plugins/developers/add/. After approval,
   commit `rankcli-seo-audit/` to SVN `trunk/`, copy it to `tags/<version>`, and commit `assets/`
   (the Playground blueprint in `assets/blueprints/blueprint.json`, plus banner and icon images)
   to the SVN `assets/` folder.

`php -l` runs on every file in CI (`.github/workflows/ci.yml`, job `wordpress-plugin`).
