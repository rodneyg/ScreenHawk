const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const source = readFileSync(path.join(__dirname, '../src/history.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
});

const image = 'data:image/png;base64,AA==';

function storageBytes(items) {
  return Object.entries(items).reduce((total, [itemKey, value]) => (
    total + itemKey.length + new Blob([JSON.stringify(value)]).size
  ), 0);
}

function loadHistory(options = {}) {
  if (typeof options === 'function') options = { createImageBitmap: options };
  const {
    createImageBitmap = async () => ({ width: 320, height: 200, close() {} }),
    quota = 10 * 1024 * 1024,
    byteLimit = quota,
    jpeg = 'jpeg fixture',
    initial = {},
    getBytesInUse,
  } = options;
  const stored = structuredClone(initial);
  let writes = 0;
  const local = {
    QUOTA_BYTES: quota,
    get: async (defaults) => structuredClone({ ...defaults, ...stored }),
    set: async (values) => {
      writes += 1;
      const next = { ...stored, ...values };
      if (storageBytes(next) > byteLimit) throw new Error('QUOTA_BYTES quota exceeded');
      Object.assign(stored, structuredClone(values));
    },
    getBytesInUse: async (keys) => {
      if (getBytesInUse) return getBytesInUse(keys);
      if (keys == null) return storageBytes(stored);
      const names = Array.isArray(keys) ? keys : [keys];
      const selected = {};
      for (const name of names) if (Object.hasOwn(stored, name)) selected[name] = stored[name];
      return storageBytes(selected);
    },
  };
  const exports = {};
  let nextId = 0;
  runInNewContext(outputText, {
    exports, atob, btoa, Blob,
    crypto: { randomUUID: () => String(nextId++) },
    createImageBitmap,
    OffscreenCanvas: class {
      constructor(width, height) {
        this.width = width;
        this.height = height;
      }

      getContext() { return { drawImage() {} }; }
      async convertToBlob() { return new Blob([`${jpeg}:${this.width}x${this.height}`]); }
    },
    chrome: { storage: { local } },
  });
  return { ...exports, stored, writes: () => writes };
}

function signal() {
  return new AbortController().signal;
}

test('save stores a compressed thumbnail, timestamp, and source', async () => {
  const { saveInteraction, readHistory } = loadHistory({
    createImageBitmap: async () => ({ width: 2000, height: 1000, close() {} }),
  });
  const url = `https://example.test/${'a'.repeat(5000)}`;
  const title = 'T'.repeat(600);
  await saveInteraction('What is the total?', 'The total is $42.', image, signal(), { url, title });

  const [entry] = await readHistory();
  assert.equal(entry.prompt, 'What is the total?');
  assert.equal(entry.answer, 'The total is $42.');
  assert.equal(entry.id, '0');
  assert.ok(Math.abs(Date.now() - entry.timestamp) < 5000);
  assert.equal(entry.url.length, 4096);
  assert.equal(entry.title.length, 500);
  assert.equal(Buffer.from(entry.thumbnail.split(',')[1], 'base64').toString(), 'jpeg fixture:320x160');
  assert.equal(Buffer.from(entry.screenshot.split(',')[1], 'base64').toString(), 'jpeg fixture:1200x600');
  assert.notEqual(entry.thumbnail, image);
});

test('list returns saved captures newest first and skips malformed rows', async () => {
  const history = loadHistory();
  await history.saveInteraction('older', 'A', image, signal(), {});
  await history.saveInteraction('newer', 'B', image, signal(), {});
  history.stored.interactionHistory.push(null, { id: 'incomplete' }, {
    id: 'bad-time', timestamp: 'yesterday', prompt: 'x', answer: 'y', thumbnail: 'z',
  });

  assert.deepEqual((await history.readHistory()).map(({ prompt }) => prompt), ['newer', 'older']);
});

test('delete removes only the selected capture', async () => {
  const { saveInteraction, readHistory, deleteInteraction } = loadHistory();
  await saveInteraction('older', 'A', image, signal(), {});
  await saveInteraction('newer', 'B', image, signal(), {});
  const [newer] = await readHistory();

  await deleteInteraction(newer.id);
  assert.deepEqual((await readHistory()).map(({ prompt }) => prompt), ['older']);
  await deleteInteraction('missing');
  assert.deepEqual((await readHistory()).map(({ prompt }) => prompt), ['older']);
});

test('revisit opens a saved capture and its http page', async () => {
  const { saveInteraction, readHistory, revisitInteraction, revisitPageUrl, deleteInteraction } = loadHistory();
  await saveInteraction('Question', 'Answer', image, signal(), {
    url: 'https://example.test/page',
    title: 'Example',
  });
  const [entry] = await readHistory();

  const revisited = await revisitInteraction(entry.id);
  assert.equal(revisited.prompt, 'Question');
  assert.equal(revisited.answer, 'Answer');
  assert.equal(revisited.timestamp, entry.timestamp);
  assert.equal(revisited.thumbnail, entry.thumbnail);
  assert.equal(revisitPageUrl(revisited), 'https://example.test/page');
  assert.equal(revisitPageUrl({ url: 'javascript:alert(1)' }), undefined);
  assert.equal(revisitPageUrl({ url: 'file:///tmp/x' }), undefined);
  assert.equal(revisitPageUrl({}), undefined);
  assert.equal(await revisitInteraction(''), undefined);

  await deleteInteraction(entry.id);
  assert.equal(await revisitInteraction(entry.id), undefined);
});

test('revisit ignores malformed rows while finding a valid saved capture', async () => {
  const { saveInteraction, readHistory, revisitInteraction, revisitPageUrl } = loadHistory({
    initial: { interactionHistory: [
      null,
      { id: 'broken-date', timestamp: 'yesterday', prompt: 'bad', answer: 'bad', thumbnail: 'x' },
      { id: 'no-prompt', timestamp: 1_700_000_000_000, answer: 'bad', thumbnail: 'x' },
    ] },
  });
  await saveInteraction('Valid question', 'Valid answer', image, signal(), {
    url: 'https://example.test/saved', title: 'Saved page',
  });
  const [valid] = await readHistory();

  assert.equal((await revisitInteraction(valid.id)).prompt, 'Valid question');
  assert.equal(revisitPageUrl(await revisitInteraction(valid.id)), 'https://example.test/saved');
  assert.equal(await revisitInteraction('broken-date'), undefined);
  assert.equal(await revisitInteraction('no-prompt'), undefined);
});

test('quota-full storage keeps the newest capture that fits and leaves history unchanged when nothing fits', async () => {
  const tight = loadHistory({
    quota: 10 * 1024 * 1024,
    byteLimit: 3500,
    jpeg: 'J'.repeat(400),
    getBytesInUse: async () => 0,
  });
  for (let i = 0; i < 4; i += 1) {
    await tight.saveInteraction(`q${i}`, `a${i}`, image, signal(), { url: 'https://example.test/', title: 'Example' });
  }
  const fitted = await tight.readHistory();
  assert.ok(fitted.length >= 1 && fitted.length < 4, 'oldest captures are dropped to satisfy the quota');
  assert.equal(fitted[0].prompt, 'q3');
  assert.equal(fitted.some(({ prompt }) => prompt === 'q0'), false);
  assert.ok(tight.writes() > 4, 'a rejected write is retried with a smaller history');
  assert.ok(fitted[0].thumbnail.startsWith('data:image/jpeg;base64,'));
  assert.ok(Number.isFinite(fitted[0].timestamp));

  const kept = {
    id: 'kept',
    timestamp: 1_700_000_000_000,
    prompt: 'Kept',
    answer: 'Still here',
    thumbnail: 'data:image/jpeg;base64,QQ==',
  };
  const full = loadHistory({
    quota: 300,
    byteLimit: 300,
    initial: { interactionHistory: [kept], apiKey: 'fixture-key' },
  });
  await assert.rejects(
    () => full.saveInteraction('New', 'n'.repeat(5000), image, signal(), {}),
    /quota/i,
  );
  assert.deepEqual(full.stored.interactionHistory, [kept]);
  assert.deepEqual((await full.readHistory()).map(({ id }) => id), ['kept']);
  await full.deleteInteraction('kept');
  assert.deepEqual(await full.readHistory(), []);
});

test('concurrent saves keep the newest 50; deletion and clearing use the same write queue', async () => {
  const { saveInteraction, readHistory, deleteInteraction, clearHistory } = loadHistory();
  const active = signal();
  const sourcePage = { url: 'https://example.test/', title: 'Example' };
  await Promise.all(Array.from({ length: 51 }, (_, i) =>
    saveInteraction(String(i), 'Answer', image, active, sourcePage)));
  const history = await readHistory();
  assert.deepEqual(Array.from(history, ({ prompt }) => prompt),
    Array.from({ length: 50 }, (_, i) => String(50 - i)));
  assert.equal(history[0].url, sourcePage.url);
  await deleteInteraction(history[0].id);
  assert.equal((await readHistory()).length, 49);
  await clearHistory();
  assert.equal((await readHistory()).length, 0);
});

test('clearing history removes captures already being compressed', async () => {
  const compressionStarted = Promise.withResolvers();
  const releaseCompression = Promise.withResolvers();
  const { saveInteraction, readHistory, clearHistory } = loadHistory(async () => {
    compressionStarted.resolve();
    await releaseCompression.promise;
    return { width: 320, height: 200, close() {} };
  });
  const active = signal();

  const earlierSave = saveInteraction('Earlier capture', 'Answer', image, active, {});
  await compressionStarted.promise;
  const clear = clearHistory();
  releaseCompression.resolve();

  await Promise.all([earlierSave, clear]);
  assert.equal((await readHistory()).length, 0, 'the earlier capture must stay deleted');

  await saveInteraction('Later capture', 'Answer', image, active, {});
  assert.deepEqual(Array.from(await readHistory(), ({ prompt }) => prompt), ['Later capture']);
});
