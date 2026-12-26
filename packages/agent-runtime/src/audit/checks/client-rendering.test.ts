import { describe, expect, it } from 'vitest';
import { analyzeClientRendering } from './client-rendering.js';

describe('AI_KEY_CONTENT_NOT_IN_HTML', () => {
  it('is satisfied by any substantial paragraph, not only the first <p> (sive.rs opens with a one-liner)', () => {
    const html = `<html><head><title>Derek Sivers</title></head><body><h1>Derek Sivers</h1>
      <p>Hi.</p><p>${'A long paragraph of real server-rendered text about writing and music. '.repeat(6)}</p></body></html>`;
    const { issues, data } = analyzeClientRendering(html, 'https://sive.rs/');
    expect(data.aiAccessibility.keyContentInHTML).toBe(true);
    expect(issues.map((i) => i.code)).not.toContain('AI_KEY_CONTENT_NOT_IN_HTML');
  });
});

describe('CLIENT_SIDE_RENDERING', () => {
  const codes = (html: string) => analyzeClientRendering(html, 'https://example.com/').issues.map((i) => i.code);

  it('does not call a short static page client-rendered (example.com, 2026-12-20)', () => {
    // example.com as served on 2026-12-20: one paragraph, no H1, one analytics script.
    const html = `<!doctype html><html lang=en><head><meta charset=utf-8><title>Example Domain</title></head><body><p>This domain is for use in documentation examples without needing permission. This is not a service; avoid relying on it for testing and monitoring purposes.</p><script src=/s.js></script></body></html>`;
    const { issues, data } = analyzeClientRendering(html, 'https://example.com/');
    expect(data.jsDependence).toBe(false);
    expect(data.renderingMethod).not.toBe('csr');
    expect(issues.map((i) => i.code)).not.toContain('CLIENT_SIDE_RENDERING');
    expect(issues.map((i) => i.code)).not.toContain('EMPTY_BODY_CONTENT');
    expect(data.recommendations.join(' ')).not.toMatch(/Very little content/);
  });

  it('still catches an empty Vite or CRA mount point', () => {
    const html = `<html><head><title>App</title></head><body><noscript>You need to enable JavaScript to run this app.</noscript><div id="root"></div><script type="module" src="/assets/index.js"></script></body></html>`;
    expect(codes(html)).toContain('CLIENT_SIDE_RENDERING');
  });

  it('still catches a shell with an unnamed mount point and almost no text', () => {
    const html = `<html><head><title>App</title></head><body><div class="shell"><span>Loading</span></div><script src="/bundle.js"></script></body></html>`;
    const { issues, data } = analyzeClientRendering(html, 'https://app.example/');
    expect(data.jsDependence).toBe(true);
    expect(issues.map((i) => i.code)).toContain('CLIENT_SIDE_RENDERING');
  });
});

describe('AI_LOW_HTML_READABILITY', () => {
  it('is not raised for a short static page, whose low score only restates THIN_CONTENT', () => {
    const html = `<html><head><title>Example Domain</title></head><body><p>This domain is for use in documentation examples without needing permission.</p><script src=/s.js></script></body></html>`;
    expect(analyzeClientRendering(html, 'https://example.com/').issues.map((i) => i.code)).not.toContain('AI_LOW_HTML_READABILITY');
  });

  it('is still raised for an app shell', () => {
    const html = `<html><head><title>App</title></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>`;
    expect(analyzeClientRendering(html, 'https://app.example/').issues.map((i) => i.code)).toContain('AI_LOW_HTML_READABILITY');
  });
});

// The shells SvelteKit (`export const ssr = false`) and Nuxt (`ssr: false`) actually send, from
// the competitive benchmark fixtures (rankcli #49). Their inline bootstrap scripts used to count
// as page text, so neither was reported.
const SVELTEKIT_SSR_FALSE = `<!doctype html>
<html lang="en">
	<head>
		<meta charset="utf-8" />
		<link rel="icon" href="/favicon.png" />
		<meta name="viewport" content="width=device-width, initial-scale=1" />
		<link href="/_app/immutable/entry/start.BuX2.js" rel="modulepreload">
		<link href="/_app/immutable/entry/app.Cq7.js" rel="modulepreload">
	</head>
	<body data-sveltekit-preload-data="hover">
		<div style="display: contents">
			<script>
				{
					__sveltekit_1x2y3z = { base: "" };
					const element = document.currentScript.parentElement;
					Promise.all([import("/_app/immutable/entry/start.BuX2.js"), import("/_app/immutable/entry/app.Cq7.js")]).then(([kit, app]) => { kit.start(app, element); });
				}
			</script>
		</div>
	</body>
</html>`;

const NUXT_SSR_FALSE = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Harbor</title>
<link rel="modulepreload" as="script" crossorigin href="/_nuxt/entry.Cq3vY1.js">
<link rel="stylesheet" href="/_nuxt/entry.Bx9.css" crossorigin>
<script type="module" src="/_nuxt/entry.Cq3vY1.js" crossorigin></script></head>
<body><div id="__nuxt"></div><div id="teleports"></div><script>window.__NUXT__={};window.__NUXT__.config={public:{},app:{baseURL:"/",buildId:"b1",buildAssetsDir:"/_nuxt/",cdnURL:""}}</script><script type="application/json" data-nuxt-data="nuxt-app" data-ssr="false" id="__NUXT_DATA__">[{"serverRendered":1},false]</script></body>
</html>`;

describe('client-rendered framework shells (rankcli #49)', () => {
  const csr = (html: string) => analyzeClientRendering(html, 'https://app.example/').issues.find((i) => i.code === 'CLIENT_SIDE_RENDERING');

  it('reports a SvelteKit ssr = false shell, with the SvelteKit fix', () => {
    const issue = csr(SVELTEKIT_SSR_FALSE);
    expect(issue).toBeDefined();
    expect(issue!.howToFix).toContain('export const ssr = false');
    expect(issue!.howToFix).not.toMatch(/Vike/);
  });

  it('reports a Nuxt ssr: false shell, with the Nuxt fix', () => {
    const issue = csr(NUXT_SSR_FALSE);
    expect(issue).toBeDefined();
    expect(issue!.howToFix).toContain('ssr: false');
    expect(issue!.howToFix).not.toMatch(/Vike/);
  });

  it('does not count inline script text as content', () => {
    const { data } = analyzeClientRendering(SVELTEKIT_SSR_FALSE, 'https://app.example/');
    expect(data.mainContentCharCount).toBeLessThan(50);
    expect(data.hasContentInHTML).toBe(false);
  });

  it('does not report a server-rendered page that carries a large inline JSON payload', () => {
    const text = '<p>Deploy previews for every pull request, so reviewers see the change running before it ships to production.</p>'.repeat(3);
    const payload = JSON.stringify({ props: { pageProps: { items: Array.from({ length: 50 }, (_, i) => ({ id: i, name: `item ${i}` })) } } });
    const next = `<!doctype html><html lang="en"><head><title>Acme Cloud</title><meta name="description" content="Deploy previews."></head><body><div id="__next"><main><h1>Acme Cloud</h1>${text}</main></div><script id="__NEXT_DATA__" type="application/json">${payload}</script><script src="/_next/static/chunks/main.js"></script></body></html>`;
    const kit = `<!doctype html><html lang="en"><head><title>Orbit</title><link href="/_app/immutable/entry/start.js" rel="modulepreload"></head><body><div style="display: contents"><main><h1>Orbit</h1>${text}</main><script>{ __sveltekit_x = { base: "" }; Promise.all([import("/_app/immutable/entry/start.js")]).then(([kit]) => { kit.start(); }); }</script></div></body></html>`;
    for (const html of [next, kit]) {
      const codes = analyzeClientRendering(html, 'https://app.example/').issues.map((i) => i.code);
      expect(codes).not.toContain('CLIENT_SIDE_RENDERING');
      expect(codes).not.toContain('EMPTY_BODY_CONTENT');
    }
  });
});
