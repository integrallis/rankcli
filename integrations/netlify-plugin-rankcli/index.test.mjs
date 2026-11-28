import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { onPostBuild } from './index.mjs';

test('manifest.yml declares netlify-plugin-rankcli', () => {
  const manifest = fs.readFileSync(new URL('./manifest.yml', import.meta.url), 'utf8');
  assert.match(manifest, /name:\s*netlify-plugin-rankcli/);
});

test('onPostBuild skips cleanly when PUBLISH_DIR is missing', async () => {
  let shown = null;
  await onPostBuild({
    constants: {},
    inputs: {},
    utils: {
      status: { show: (arg) => { shown = arg; } },
      build: { failBuild: () => { throw new Error('should not fail'); }, failPlugin: () => {} },
    },
  });
  assert.equal(shown?.title, 'RankCLI skipped');
});
