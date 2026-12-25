const assert = require('node:assert/strict');
const { existsSync, readdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');

const site = join(__dirname, '../site');
const origin = 'https://screenhawk.rodneygainous.com';
const storeUrl = 'https://chromewebstore.google.com/detail/screenhawk/leppimoaddibhnikopkcooeaehcifbin';
const index = readFileSync(join(site, 'index.html'), 'utf8');

test('robots.txt allows crawling and points to the sitemap', () => {
  const robots = readFileSync(join(site, 'robots.txt'), 'utf8');
  assert.match(robots, /^User-agent: \*$/m);
  assert.match(robots, /^Allow: \/$/m);
  assert.match(robots, new RegExp(`^Sitemap: ${origin}/sitemap\\.xml$`, 'm'));
});

test('sitemap.xml lists every public page exactly once', () => {
  const xml = readFileSync(join(site, 'sitemap.xml'), 'utf8');
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
  // Vercel serves the site's HTML files at clean URLs. Templates are build inputs.
  const expected = readdirSync(site, { withFileTypes: true })
    .filter(file => file.isFile() && file.name.endsWith('.html') && !file.name.endsWith('.template.html'))
    .map(file => file.name === 'index.html' ? `${origin}/` : `${origin}/${file.name.slice(0, -5)}`);
  assert.deepEqual(locs.sort(), expected.sort());
});

test('landing page has the Web Store install link, canonical and og:image', () => {
  assert.match(index, new RegExp(`class="button button-primary"[^>]*href="${storeUrl}"`));
  assert.match(index, new RegExp(`class="button button-primary"[^>]*>Add to Chrome</a>`));
  assert.doesNotMatch(index, /class="button button-primary"[^>]*aria-disabled/);
  assert.doesNotMatch(index, /Coming soon to the Chrome Web Store/);
  assert.match(index, new RegExp(`<link rel="canonical" href="${origin}/">`));
  assert.match(index, new RegExp(`<meta property="og:image" content="${origin}/assets/social\\.png">`));
  assert.ok(existsSync(join(site, 'assets/social.png')));
});

test('landing page links directly to the OpenAI API rates', () => {
  const apiPricingLinks = [...index.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>OpenAI API pricing<\/a>/g)];
  assert.deepEqual(apiPricingLinks.map((match) => match[1]), ['https://developers.openai.com/api/docs/pricing']);
});

const publicPages = readdirSync(site, { withFileTypes: true })
  .filter(file => file.isFile() && file.name.endsWith('.html') && !file.name.endsWith('.template.html'))
  .map(file => file.name);

test('every public page links to the sample invoice demo', () => {
  for (const name of publicPages) {
    const html = readFileSync(join(site, name), 'utf8');
    assert.match(html, /<a href="\/demo"(?: aria-current="page")?>Demo<\/a>/, name + ' should link to /demo in the main nav');
  }
  assert.match(index, /<a class="button" href="\/demo">Try the demo<\/a>/);
});

test('demo page has Open Graph and Twitter card metadata', () => {
  const demo = readFileSync(join(site, 'demo.html'), 'utf8');
  assert.match(demo, new RegExp('<link rel="canonical" href="' + origin + '/demo">'));
  assert.match(demo, /<meta property="og:title" content="Try ScreenHawk on a sample invoice">/);
  assert.match(demo, /<meta property="og:description" content="Practice with ScreenHawk on a sample invoice: select the total, ask a question, and get an answer on the page\.">/);
  assert.match(demo, new RegExp('<meta property="og:url" content="' + origin + '/demo">'));
  assert.match(demo, new RegExp('<meta property="og:image" content="' + origin + '/assets/social\\.png">'));
  assert.match(demo, /<meta name="twitter:card" content="summary_large_image">/);
});

test('homepage, demo, and support say a ChatGPT subscription does not include an API key', () => {
  const sentence = 'A ChatGPT subscription does not include an API key.';
  for (const name of ['index.html', 'demo.html', 'support.html']) {
    const html = readFileSync(join(site, name), 'utf8');
    assert.ok(html.includes(sentence), name + ' should state that a ChatGPT subscription does not include an API key');
  }
});

test('site pages do not use em dashes', () => {
  for (const name of publicPages) {
    const html = readFileSync(join(site, name), 'utf8');
    assert.equal(html.includes('\u2014'), false, name + ' contains an em dash');
  }
});
