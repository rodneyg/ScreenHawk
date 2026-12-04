const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

function transpile(name) {
  return ts.transpileModule(
    readFileSync(path.join(__dirname, '../src', name), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } },
  ).outputText;
}

const script = transpile('onboarding.ts');
const settingsScript = transpile('settings.ts');

function loadOnboarding(saved) {
  const exports = {};
  const local = {
    async get(defaults) {
      return { ...defaults, ...saved };
    },
    async set(values) {
      Object.assign(saved, values);
    },
  };
  const chrome = { storage: { local } };
  runInNewContext(script, {
    chrome,
    exports,
    require(id) {
      assert.equal(id, './settings');
      const settingsExports = {};
      runInNewContext(settingsScript, { chrome, exports: settingsExports }, { filename: 'settings.ts' });
      return settingsExports;
    },
  }, { filename: 'onboarding.ts' });
  return exports;
}

test('a fresh profile keeps setup guidance until an API key is saved', async () => {
  const saved = {};
  const { shouldShowOnboarding } = loadOnboarding(saved);

  assert.equal(await shouldShowOnboarding(), true);
  assert.deepEqual(saved, {});
  saved.apiKey = '  fixture-key  ';
  assert.equal(await shouldShowOnboarding(), false);
  assert.deepEqual(saved, { apiKey: '  fixture-key  ' });
});

test('a blank key still needs setup guidance when a model or old flag is saved', async () => {
  const saved = { model: 'custom-model', apiKey: '   ', onboardingAcknowledged: true };
  assert.equal(await loadOnboarding(saved).shouldShowOnboarding(), true);
  assert.equal(await loadOnboarding({}).shouldShowOnboarding(), true);
  assert.equal(await loadOnboarding({ apiKey: 'fixture-key' }).shouldShowOnboarding(), false);
});
