# netlify-plugin-rankcli

Run **280+ technical SEO and AI-search (GEO) checks** on your Netlify build output on every deploy — catching stray `noindex`, broken canonicals, missing meta tags, and AI-crawler issues before they go live.

## Install (`netlify.toml`)

```toml
[[plugins]]
package = "netlify-plugin-rankcli"

  [plugins.inputs]
  maxPages = 25
  failOn = "error,score<80"
```

Zero account required. For daily production monitoring, white-label client reports ($49/mo for 50 sites), and auto-fix PRs, visit [rankcli.dev](https://rankcli.dev).
