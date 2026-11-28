import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Rankcli } = require('./dist/nodes/Rankcli/Rankcli.node.js');
const { RankcliApi } = require('./dist/credentials/RankcliApi.credentials.js');

test('n8n node and credentials expose expected metadata', () => {
  const node = new Rankcli();
  const creds = new RankcliApi();
  assert.equal(node.description.name, 'rankcli');
  assert.equal(creds.name, 'rankcliApi');
  const ops = node.description.properties[0].options.map((o) => o.value);
  assert.ok(ops.includes('rankcli_client_report'));
  assert.ok(ops.includes('rankcli_watch_site'));
  assert.ok(ops.includes('rankcli_cloud_audit'));
});
