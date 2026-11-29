import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { chromium } from 'playwright';

const site = new URL('../site/', import.meta.url);
const pages = ['index', 'privacy', 'support', 'terms', 'changelog'];
const publicDocuments = [...pages.map((name) => name + '.html'), 'changelog.template.html'];
const storeListing = 'https://chromewebstore.google.com/detail/screenhawk/leppimoaddibhnikopkcooeaehcifbin';

test('marketing pages make no analytics requests and preserve Store link tags', async (t) => {
  for (const file of publicDocuments) {
    const html = await readFile(new URL(file, site), 'utf8');
    assert.doesNotMatch(html, /\/_vercel\/insights\/script\.js|window\.va\s*=/, file);
  }
  const assets = new Map(await Promise.all(
    [...pages.map((name) => name + '.html'), 'store.js', 'styles.css', 'assets/icon.png']
      .map(async (file) => [file, await readFile(new URL(file, site))]),
  ));
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    const file = pathname === '/' ? 'index.html' : pathname.slice(1);
    const asset = assets.get(file);
    const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', png: 'image/png' };
    if (asset) res.writeHead(200, { 'Content-Type': types[file.split('.').pop()] }).end(asset);
    else res.writeHead(204).end();
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());

  const page = await browser.newPage();
  const requests = [];
  page.on('request', (request) => requests.push(request.url()));
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  for (const name of pages) {
    await page.goto(origin + '/' + name + '.html');
    assert.equal(await page.locator('script[src*="insights"]').count(), 0);
    assert.equal(await page.evaluate(() => typeof window.va), 'undefined');
  }

  const storePattern = 'https://chromewebstore.google.com/**';
  await page.route(storePattern, (route) => route.fulfill({ body: 'Chrome Web Store fixture' }));
  const scenarios = [
    { query: '?utm_source=private%40example.test', source: 'direct' },
    { query: '?utm_source=awesome_chrome&ref=launch-2026', source: 'awesome_chrome', campaign: 'launch-2026' },
    ...['x', 'reddit', 'hn', 'newsletter', 'instagram', 'podcast', 'directory', 'community', 'partner', 'email']
      .map((source) => ({ query: '?utm_source=' + source, source })),
    { query: '?utm_source=unknown&ref=Bad_Code', source: 'direct' },
  ];
  for (const scenario of scenarios) {
    await page.goto(origin + '/' + scenario.query);
    const link = page.getByRole('link', { name: 'Add to Chrome' });
    const destination = new URL(storeListing);
    if (scenario.source !== 'direct') {
      destination.searchParams.set('utm_source', scenario.source);
      destination.searchParams.set('utm_medium', 'site');
    }
    if (scenario.campaign) destination.searchParams.set('utm_campaign', scenario.campaign);
    assert.equal(await link.getAttribute('href'), destination.href);
    await Promise.all([page.waitForURL(destination.href), link.click()]);
    await page.goBack();
  }

  assert.equal(requests.some((url) => url.includes('/_vercel/insights/')), false);
  assert.deepEqual(errors, []);
});
