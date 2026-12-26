import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const fixtureOrigin = 'http://screenhawk.test';
const readError = 'Could not read settings. Reopen this page to try again.';
const saveError = 'Could not save settings. Try again.';
const startupError = 'Could not start ScreenHawk. Try again.';
let browser;

before(async () => {
  browser = await chromium.launch({ headless: true });
});
after(async () => browser?.close());

async function openPage(t, name, mock, initialValue) {
  const context = await browser.newContext();
  t.after(() => context.close());
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== fixtureOrigin) return route.abort();
    const asset = fileURLToPath(new URL(`../dist${url.pathname}`, import.meta.url));
    return route.fulfill({ path: asset });
  });
  await context.addInitScript(mock, initialValue);
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(`${fixtureOrigin}/${name}.html`);
  return page;
}

async function expectStatus(page, message) {
  const status = page.getByRole('status').and(page.locator('#status'));
  await status.getByText(message, { exact: true }).waitFor();
  assert.equal(await status.innerText(), message);
}

function mockOptions(rejectedMethod) {
  const calls = [];
  let save;
  const saved = { apiKey: 'fixture-key', model: 'fixture-model' };
  window.fixture = { calls, finishSave: (ok) => save(ok) };
  window.chrome = {
    storage: {
      local: {
        async setAccessLevel({ accessLevel }) {
          calls.push({ accessLevel });
          if (rejectedMethod === 'setAccessLevel') throw new Error('Fixture access setup failed');
        },
        async get() {
          calls.push('get');
          if (rejectedMethod === 'get' && !sessionStorage.getItem('read-failed')) {
            sessionStorage.setItem('read-failed', 'true');
            throw new Error('Fixture read failed');
          }
          return saved;
        },
        set(values) {
          calls.push({ values });
          return new Promise((resolve, reject) => {
            save = (ok) => ok ? resolve() : reject(new Error('Fixture write failed'));
          });
        },
      },
    },
  };
}

test('options never reads the key when trusted storage setup fails', async (t) => {
  const page = await openPage(t, 'options', mockOptions, 'setAccessLevel');
  await expectStatus(page, readError);
  assert.equal(await page.getByLabel('OpenAI API key').isDisabled(), true);
  assert.equal(await page.getByLabel('Vision model').isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: 'Save settings' }).isDisabled(), true);
  assert.deepEqual(await page.evaluate(() => window.fixture.calls), [{ accessLevel: 'TRUSTED_CONTEXTS' }]);
});

test('reopening options after a read failure loads settings and unlocks the form', async (t) => {
  const page = await openPage(t, 'options', mockOptions, 'get');
  const key = page.getByLabel('OpenAI API key');
  const model = page.getByLabel('Vision model');
  const save = page.getByRole('button', { name: 'Save settings' });

  await expectStatus(page, readError);
  assert.equal(await key.isDisabled(), true);
  assert.equal(await model.isDisabled(), true);
  assert.equal(await save.isDisabled(), true);

  await page.reload();
  await page.locator('fieldset:not([disabled])').waitFor();
  assert.equal(await key.inputValue(), 'fixture-key');
  assert.equal(await model.inputValue(), 'fixture-model');
  assert.equal(await save.isEnabled(), true);
  assert.equal(await page.getByRole('status', { includeHidden: true }).textContent(), '');
});

test('a failed save unlocks the entire form and saves corrected settings on retry', async (t) => {
  const page = await openPage(t, 'options', mockOptions, null);
  const key = page.getByLabel('OpenAI API key');
  const model = page.getByLabel('Vision model');
  const save = page.getByRole('button', { name: 'Save settings' });

  await key.fill('replacement-fixture-key');
  await save.click();
  assert.equal(await key.isDisabled(), true);
  assert.equal(await model.isDisabled(), true);
  assert.equal(await save.isDisabled(), true);
  await page.evaluate(() => window.fixture.finishSave(false));

  await expectStatus(page, saveError);
  assert.equal(await key.inputValue(), 'replacement-fixture-key');
  assert.equal(await key.isEnabled(), true);
  assert.equal(await model.isEnabled(), true);
  assert.equal(await save.isEnabled(), true);

  await model.fill('corrected-fixture-model');
  await save.click();
  await page.evaluate(() => window.fixture.finishSave(true));
  await expectStatus(page, 'Settings saved on this device. Go back to the page and submit your question or draft. If that window is closed, choose Select area or Draft for field again.');
  assert.equal(await save.isEnabled(), true);
  assert.deepEqual(await page.evaluate(() => window.fixture.calls), [
    { accessLevel: 'TRUSTED_CONTEXTS' },
    'get',
    { values: { apiKey: 'replacement-fixture-key', model: 'fixture-model' } },
    { values: { apiKey: 'replacement-fixture-key', model: 'corrected-fixture-model' } },
  ]);
});

function mockPopup() {
  const fixture = { messages: [], closeCalls: 0, optionsCalls: 0 };
  window.fixture = fixture;
  window.close = () => { fixture.closeCalls += 1; };
  window.chrome = {
    storage: { local: { get: async (defaults) => defaults } },
    runtime: {
      async openOptionsPage() {
        fixture.optionsCalls += 1;
        if (fixture.failOptions) throw new Error('Fixture options page failed');
      },
      sendMessage(message) {
        fixture.messages.push(message);
        return new Promise((resolve, reject) => {
          fixture.reject = () => reject(new Error('Fixture message failed'));
          fixture.reply = resolve;
        });
      },
    },
  };
}

for (const failure of ['rejected message', 'missing reply']) {
  test(`popup recovers from a ${failure} and closes after a successful retry`, async (t) => {
    const page = await openPage(t, 'popup', mockPopup, null);
    const capture = page.getByRole('button', { name: 'Select area' });
    const status = page.locator('#status');

    await capture.click();
    assert.equal(await capture.isDisabled(), true);
    // A native click on a disabled button must not start a second request.
    await capture.evaluate((button) => button.click());
    assert.deepEqual(await page.evaluate(() => window.fixture.messages), [{ action: 'startCapture' }]);

    await page.evaluate((failure) => {
      if (failure === 'rejected message') window.fixture.reject();
      else window.fixture.reply(undefined);
    }, failure);
    await expectStatus(page, startupError);
    assert.equal(await capture.isEnabled(), true);
    assert.equal(await page.evaluate(() => window.fixture.closeCalls), 0);

    await capture.click();
    assert.equal(await capture.isDisabled(), true);
    assert.equal(await status.textContent(), '');
    await page.evaluate(() => window.fixture.reply({ ok: true }));
    await page.waitForFunction(() => window.fixture.closeCalls === 1);
    assert.deepEqual(await page.evaluate(() => window.fixture.messages), [
      { action: 'startCapture' },
      { action: 'startCapture' },
    ]);
  });
}

test('popup shows missing-key guidance with an Open Settings button when capture is blocked', async (t) => {
  const page = await openPage(t, 'popup', mockPopup, null);
  const capture = page.getByRole('button', { name: 'Select area' });
  const openSettings = page.getByRole('button', { name: 'Open Settings' });
  assert.equal(await openSettings.isHidden(), true);

  await capture.click();
  await page.evaluate(() => window.fixture.reply({
    ok: false,
    message: 'Add your OpenAI API key in Settings before starting a capture.',
    showOptions: true,
  }));
  await expectStatus(page, 'Add your OpenAI API key in Settings before starting a capture.');
  assert.equal(await openSettings.isVisible(), true);
  assert.equal(await capture.isEnabled(), true);
  assert.equal(await page.evaluate(() => window.fixture.closeCalls), 0);

  await openSettings.click();
  await page.waitForFunction(() => window.fixture.closeCalls === 1);
  assert.equal(await page.evaluate(() => window.fixture.optionsCalls), 1);
});

test('popup reports a failed Settings link and closes only after retry succeeds', async (t) => {
  const page = await openPage(t, 'popup', mockPopup, null);
  const settings = page.getByRole('link', { name: 'Settings' });

  await page.evaluate(() => { window.fixture.failOptions = true; });
  await settings.click();
  await expectStatus(page, 'Could not open settings. Try again.');
  assert.equal(await page.evaluate(() => window.fixture.closeCalls), 0);
  assert.equal(await page.evaluate(() => window.fixture.optionsCalls), 1);

  await page.evaluate(() => { window.fixture.failOptions = false; });
  await settings.click();
  await page.waitForFunction(() => window.fixture.closeCalls === 1);
  assert.equal(await page.evaluate(() => window.fixture.optionsCalls), 2);
});

const entry = {
  id: 'fixture-entry',
  timestamp: 0,
  prompt: 'Fixture prompt',
  answer: 'Fixture answer',
  thumbnail: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=',
};

// Each deleteInteraction or clearHistory request stays pending until the test settles it.
function mockHistory({ entry, failFirstRead, confirm = true }) {
  const fixture = { messages: [] };
  window.fixture = fixture;
  window.confirm = () => confirm;
  window.chrome = {
    storage: {
      local: {
        async get(defaults) {
          if (!Object.hasOwn(defaults, 'interactionHistory')) return { ...defaults };
          if (failFirstRead && !sessionStorage.getItem('history-read-failed')) {
            sessionStorage.setItem('history-read-failed', 'true');
            throw new Error('Fixture history read failed');
          }
          return { interactionHistory: [entry] };
        },
      },
    },
    runtime: {
      sendMessage(message) {
        fixture.messages.push(message);
        return new Promise((resolve, reject) => {
          fixture.reject = () => reject(new Error('Fixture message failed'));
          fixture.reply = resolve;
        });
      },
    },
  };
}

async function expectHistoryStatus(page, message) {
  const status = page.locator('#history-status');
  await status.getByText(message, { exact: true }).waitFor();
  assert.equal(await status.innerText(), message);
}

function settle(page, failure) {
  return page.evaluate((failure) => {
    if (failure === 'rejected message') window.fixture.reject();
    else if (failure === 'missing reply') window.fixture.reply(undefined);
    else window.fixture.reply({ ok: failure === 'none' });
  }, failure);
}

test('popup leaves history unchanged when clearing is cancelled', async (t) => {
  const page = await openPage(t, 'popup', mockHistory, { entry, confirm: false });
  const clear = page.getByRole('button', { name: 'Clear history' });

  await clear.click();

  assert.equal(await page.getByRole('listitem').count(), 1);
  assert.equal(await page.getByText(entry.prompt, { exact: true }).count(), 1);
  assert.equal(await clear.isEnabled(), true);
  assert.equal(await page.locator('#history-status').textContent(), '');
  assert.deepEqual(await page.evaluate(() => window.fixture.messages), []);
});

test('popup explains a history read failure and loads history when reopened', async (t) => {
  const page = await openPage(t, 'popup', mockHistory, { entry, failFirstRead: true });
  const clear = page.getByRole('button', { name: 'Clear history' });

  await expectHistoryStatus(page, 'Could not load history. Reopen the popup to try again.');
  assert.equal(await clear.isDisabled(), true);
  assert.equal(await page.getByRole('listitem').count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Select area' }).isEnabled(), true);

  await page.reload();
  await page.getByText(entry.prompt, { exact: true }).waitFor();
  assert.equal(await clear.isEnabled(), true);
  assert.equal(await page.locator('#history-status').textContent(), '');
});

const writeFailures = ['rejected message', 'missing reply', 'storage write error reply'];

for (const failure of writeFailures) {
  test(`popup keeps the entry after a delete ${failure} and deletes it on retry`, async (t) => {
    const page = await openPage(t, 'popup', mockHistory, { entry });
    await page.getByText(entry.prompt, { exact: true }).click();
    const remove = page.getByRole('button', { name: 'Delete entry' });

    await remove.click();
    assert.equal(await remove.isDisabled(), true);
    await remove.evaluate((button) => button.click());
    assert.equal(await page.evaluate(() => window.fixture.messages.length), 1);

    await settle(page, failure);
    await expectHistoryStatus(page, 'Could not delete this entry. Try again.');
    assert.equal(await page.getByRole('listitem').count(), 1);
    assert.equal(await remove.isEnabled(), true);

    await remove.click();
    await settle(page, 'none');
    await expectHistoryStatus(page, 'No saved interactions.');
    assert.equal(await page.getByRole('listitem').count(), 0);
    assert.deepEqual(await page.evaluate(() => window.fixture.messages), [
      { action: 'deleteInteraction', id: entry.id },
      { action: 'deleteInteraction', id: entry.id },
    ]);
  });

  test(`popup keeps history after a clear ${failure} and clears it on retry`, async (t) => {
    const page = await openPage(t, 'popup', mockHistory, { entry });
    const clear = page.getByRole('button', { name: 'Clear history' });

    await clear.click();
    assert.equal(await clear.isDisabled(), true);
    await clear.evaluate((button) => button.click());
    assert.equal(await page.evaluate(() => window.fixture.messages.length), 1);

    await settle(page, failure);
    await expectHistoryStatus(page, 'Could not clear history. Try again.');
    assert.equal(await page.getByRole('listitem').count(), 1);
    assert.equal(await clear.isEnabled(), true);

    await clear.click();
    await settle(page, 'none');
    await expectHistoryStatus(page, 'No saved interactions.');
    assert.equal(await page.getByRole('listitem').count(), 0);
    assert.equal(await clear.isDisabled(), true);
    assert.deepEqual(await page.evaluate(() => window.fixture.messages), [
      { action: 'clearHistory' },
      { action: 'clearHistory' },
    ]);
  });
}

const starts = [
  ['Select area', 'startCapture'],
  ['Draft for field', 'startFormDraft'],
  ['Choose field', 'activateMagicWand'],
];

for (const [label, action] of starts) {
  test(`popup disables every start control while ${label} fails to send`, async (t) => {
    const page = await openPage(t, 'popup', mockPopup, null);
    const buttons = starts.map(([name]) => page.getByRole('button', { name }));

    await page.getByRole('button', { name: label }).click();
    for (const button of buttons) {
      assert.equal(await button.isDisabled(), true);
      await button.evaluate((element) => element.click());
    }
    assert.deepEqual(await page.evaluate(() => window.fixture.messages), [{ action }]);

    await page.evaluate(() => window.fixture.reject());
    await expectStatus(page, startupError);
    for (const button of buttons) assert.equal(await button.isEnabled(), true);
    assert.equal(await page.evaluate(() => window.fixture.closeCalls), 0);
  });
}

const savedSettingsMessage = 'Settings saved on this device. Go back to the page and submit your question or draft. If that window is closed, choose Select area or Draft for field again.';
const readyIntro = 'Select an area of the page and ask a question about it, such as a total, chart, or table. Draft for field and Choose field help you write in a text field.';
const setupIntro = 'Add an OpenAI API key in Settings before your first answer or draft. A ChatGPT subscription does not include an API key.';

function mockExtensionStorage(stored) {
  const values = { ...stored };
  window.chrome = {
    storage: {
      local: {
        async setAccessLevel() {},
        async get(defaults) {
          if (values.failGet) throw new Error('fixture settings read failed');
          return { ...defaults, ...values };
        },
        async set(update) {
          Object.assign(values, update);
        },
      },
    },
    runtime: {
      async openOptionsPage() {},
      sendMessage() {
        return Promise.resolve({ ok: true });
      },
    },
  };
}

test('popup explains the missing API key and how to draft before the first answer', async (t) => {
  const page = await openPage(t, 'popup', mockExtensionStorage, {});
  const setup = page.locator('#setup');
  // History finishes after the key check, so this wait also covers setup guidance.
  await expectHistoryStatus(page, 'No saved interactions.');
  assert.equal(await setup.isVisible(), true);
  assert.equal(await setup.innerText(), setupIntro);
  assert.equal(await page.locator('#intro').innerText(), readyIntro);
  assert.equal(await page.getByRole('button', { name: 'Select area' }).isEnabled(), true);
  assert.equal(await page.getByRole('button', { name: 'Draft for field' }).isEnabled(), true);
  assert.equal(await page.getByRole('link', { name: 'Settings' }).isVisible(), true);
});

test('popup hides key guidance once an API key is saved', async (t) => {
  const page = await openPage(t, 'popup', mockExtensionStorage, { apiKey: 'fixture-key' });
  await expectHistoryStatus(page, 'No saved interactions.');
  assert.equal(await page.locator('#setup').isHidden(), true);
  assert.equal(await page.locator('#intro').innerText(), readyIntro);
});

test('popup explains how to recover when the saved API key cannot be read', async (t) => {
  const page = await openPage(t, 'popup', mockExtensionStorage, { failGet: true });
  await page.locator('#setup').getByText('Could not check for a saved API key. Open Settings and try again.').waitFor();
  await expectHistoryStatus(page, 'Could not load history. Reopen the popup to try again.');
  assert.equal(await page.getByRole('button', { name: 'Select area' }).isEnabled(), true);
  assert.equal(await page.getByRole('link', { name: 'Settings' }).isVisible(), true);
});

test('settings explains where to create a key and what to do after saving', async (t) => {
  const page = await openPage(t, 'options', mockExtensionStorage, {});
  await page.locator('fieldset:not([disabled])').waitFor();
  assert.equal(
    await page.locator('#setup').innerText(),
    'Paste an OpenAI API key to ask about a page area or draft field text.',
  );
  const createKey = page.getByRole('link', { name: 'Get a key' });
  assert.equal(await createKey.getAttribute('href'), 'https://platform.openai.com/api-keys');
  assert.equal(await createKey.getAttribute('target'), '_blank');
  const relTokens = (await createKey.getAttribute('rel') ?? '').split(/\s+/);
  assert.ok(relTokens.includes('noopener'), 'Get a key link must include rel noopener');
  assert.match(await page.locator('#key-next').innerText(), /ChatGPT subscription does not include an API key/);
  assert.match(await page.locator('#key-help').innerText(), /Leave the field blank and save to remove the key/);
  assert.match(await page.locator('#model-help').innerText(), /Field drafts use this model for text/);

  await page.getByLabel('OpenAI API key').fill('fixture-key');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expectStatus(page, savedSettingsMessage);
  assert.equal(await page.locator('#key-next').isHidden(), true);
  assert.equal(
    await page.locator('#setup').innerText(),
    'This key and model are used for area questions and field drafts.',
  );

  await page.getByLabel('OpenAI API key').fill('   ');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expectStatus(page, savedSettingsMessage);
  assert.equal(await createKey.isVisible(), true);
  assert.equal(
    await page.locator('#setup').innerText(),
    'Paste an OpenAI API key to ask about a page area or draft field text.',
  );
});

test('settings hides key creation guidance when a key is already saved', async (t) => {
  const page = await openPage(t, 'options', mockExtensionStorage, {
    apiKey: 'fixture-key',
    model: 'fixture-model',
  });
  await page.locator('fieldset:not([disabled])').waitFor();
  assert.equal(
    await page.locator('#setup').innerText(),
    'This key and model are used for area questions and field drafts.',
  );
  assert.equal(await page.locator('#key-next').isHidden(), true);
  assert.equal(await page.getByLabel('OpenAI API key').inputValue(), 'fixture-key');
  assert.equal(await page.getByLabel('Vision model').inputValue(), 'fixture-model');
});
