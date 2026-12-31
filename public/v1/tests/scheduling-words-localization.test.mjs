// GP-775: the schedule views and the event and settings screens name their words by hand (`T('team_plan', 'Plan route')`).
// The catalog build does not find those, so without an entry and a translation they stay English in every language.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../../..');
const read = (file) => readFileSync(path.join(root, file), 'utf8');
const localization = 'public/v1/platform/localization';
const source = JSON.parse(read(`${localization}/catalog-source.json`));
const packs = JSON.parse(read(`${localization}/languages.json`)).packs.map((pack) => pack.code)
  .filter((code) => !code.startsWith('en-')).map((code) => [code, JSON.parse(read(`${localization}/packs/${code}.json`))]);
const folder = (dir) => readdirSync(path.join(root, dir)).filter((name) => name.endsWith('.js')).map((name) => `${dir}/${name}`);
const files = {
  'schedule-views': folder('public/libraries/schedule-views'),
  scheduling: folder('public/libraries/apps/scheduling'),
  'platform-schedule-view': ['public/libraries/platform-schedule-view/platform-schedule-view.js'],
};
const message = (entry) => (typeof entry === 'string' ? entry : entry?.message);

test('every word the scheduling screens name is catalogued and translated in every language', () => {
  const problems = [];
  let found = 0;
  for (const [namespace, list] of Object.entries(files)) for (const file of list) {
    for (const [, key] of read(file).matchAll(/(?<![\w.$])(?:T|t|rosterText)\('([a-z][a-z0-9]*(?:_[a-z0-9]+)*)'\s*,/g)) {
      found += 1;
      const entry = source[namespace]?.[key];
      if (!message(entry)) { problems.push(`${namespace}.${key} (${file}) is missing from catalog-source.json`); continue; }
      for (const [locale, pack] of packs) if (!message(pack[namespace]?.[key])) problems.push(`${namespace}.${key} has no ${locale} translation`);
    }
  }
  assert.ok(found > 500, `only ${found} words found`);
  assert.deepEqual([...new Set(problems)], []);
});
