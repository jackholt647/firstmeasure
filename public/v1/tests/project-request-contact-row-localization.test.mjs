import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// FM-655: the new-order window's contact row showed its name box in English in German
// ("Full name" had no translation in the project-request namespace). Every word in that
// row must be translated in every language pack the customer portal offers.
const root = new URL('../../../', import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, root), 'utf8');

test('every word in the new-order contact row is translated in every language pack', () => {
  const app = read('public/libraries/apps/project-request/app.js');
  const start = app.indexOf('function createContactCard(');
  assert.ok(start >= 0, 'createContactCard not found');
  const body = app.slice(start, app.indexOf('\n  function ', start + 1));
  const keys = [...new Set([...body.matchAll(/PlatformLanguage\?\.(?:htmlText|text)\("project-request","([^"]+)"/g)].map((match) => match[1]))];
  assert.ok(keys.includes('m_38ccbd6c134964'), 'the name box placeholder ("Full name") is checked');
  const manifest = JSON.parse(read('public/libraries/platform-language/catalogs/manifest.json'));
  const file = Object.values(manifest).find((entry) => entry && typeof entry === 'object' && entry['project-request'])?.['project-request'];
  assert.ok(file, 'project-request catalog listed in the manifest');
  const catalog = JSON.parse(read(`public/libraries/platform-language/catalogs/${file}`)).namespaces['project-request'];
  const locales = JSON.parse(read('public/v1/platform/localization/languages.json')).packs.map((pack) => pack.code).filter((code) => !code.startsWith('en-'));
  const missing = locales.flatMap((locale) => keys.filter((key) => !catalog[locale]?.[key]).map((key) => `${locale} ${key} (${catalog['en-US']?.[key]})`));
  assert.deepEqual(missing, []);
});
