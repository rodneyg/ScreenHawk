import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('./e2e.mjs', import.meta.url), 'utf8');
const section = source.slice(source.indexOf("stage = 'verify Escape cancels area selection"), source.indexOf("stage = 'verify keyboard command registration'"));

test('E2E keeps keyboard focus, Escape restoration, and narrow-screen controls covered', () => {
  assert.match(section, /verify Escape cancels area selection and restores focus without a request/);
  assert.match(section, /verify keyboard-only selection at 320x420/);
  assert.match(section, /verify touch drag and cancellation at 320x420/);
  assert.match(section, /verify keyboard order and viewport fit in narrow settings and popup documents/);
  assert.match(section, /assertInViewport\(locator, narrow\)/);
  assert.match(section, /touchCancel/);
  assert.match(section, /Selection is too small/);
});
