const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

test('the browser context closes before video paths are awaited', () => {
  const source = readFileSync(path.join(__dirname, 'e2e.mjs'), 'utf8');
  const finallyBlock = source.slice(source.lastIndexOf('\n} finally {'));
  const closeContext = finallyBlock.indexOf('await context.close()');
  const firstVideoPath = finallyBlock.indexOf('video?.path()');

  assert.notEqual(closeContext, -1, 'e2e teardown closes the browser context');
  assert.notEqual(firstVideoPath, -1, 'e2e teardown collects recorded video paths');
  assert.ok(closeContext < firstVideoPath, 'closing the context resolves Playwright video paths');
});
