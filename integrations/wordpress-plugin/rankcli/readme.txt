=== RankCLI SEO Audit ===
Contributors: integrallis
Tags: seo, audit, sitemap, ai search, llms.txt
Requires at least: 6.0
Tested up to: 6.7
Requires PHP: 7.4
Stable tag: 0.1.0
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

Checks the WordPress settings that affect search and AI search, and runs a free 280+ check audit of your home page.

== Description ==

RankCLI SEO Audit adds a page under Tools that answers two questions.

**Are this site's WordPress settings hurting search?** Read from your own settings, with no request leaving the server:

* "Discourage search engines" left on after launch
* Plain permalinks (?p=123) instead of words
* No SEO plugin active
* Media attachment pages that are not redirected to the file
* XML-RPC left on
* WordPress core's sitemap running next to Yoast's or Rank Math's

**What does a search engine or AI crawler see on the home page?** One click sends the home page address to rankcli.dev, which fetches the page from outside and runs the same 280+ checks as the open-source RankCLI command line tool: titles and descriptions, canonicals, robots.txt and the sitemap, structured data, llms.txt, whether GPTBot, ClaudeBot and PerplexityBot are allowed in, and more. The findings are listed with their codes; each code is explained, with the fix, at rankcli.dev.

It works alongside Yoast SEO, Rank Math, All in One SEO, SEOPress and The SEO Framework. It does not change any setting or file.

== External services ==

This plugin connects to the RankCLI audit service (rankcli.dev) to run the home page audit.

* What is sent: your site's home page address (the value of home_url()) and the plugin version. Nothing else: no user data, content or credentials.
* When: only when an administrator clicks "Run the audit" on Tools > RankCLI SEO Audit. The settings checks never contact any service.
* What the service does: fetches your public home page, robots.txt, sitemap and llms.txt and returns the findings.
* Provided by Integrallis Software. Terms of service: https://rankcli.dev/terms. Privacy policy: https://rankcli.dev/privacy.

== Installation ==

1. Install from Plugins > Add New, or upload the `rankcli` folder to `/wp-content/plugins/`.
2. Activate the plugin.
3. Go to Tools > RankCLI SEO Audit.

== Frequently Asked Questions ==

= Does it replace my SEO plugin? =

No. Yoast SEO, Rank Math and the others write your titles, descriptions and sitemap. This plugin checks the result from outside, the way a search engine sees it.

= Do I need an account? =

No. The audit is free and needs no account. An account at rankcli.dev adds weekly audits of the whole site and alerts when something changes.

= Can I run the same checks from the command line or CI? =

Yes: `npx @rankcli/cli audit -u https://example.com`. The command line tool, the MCP server and the GitHub Action are free and open source at https://github.com/integrallis/rankcli.

== Changelog ==

= 0.1.0 =
* First version: settings checks and the home page audit.
