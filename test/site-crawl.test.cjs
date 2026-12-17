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
