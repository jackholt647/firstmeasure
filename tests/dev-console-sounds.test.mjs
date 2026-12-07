// GP-606: the dev console's Sounds section plays every sound the app makes (/portal/?dev-console=sounds). Its
// notification rows come from PlatformCelebrations.sounds(), so a new named sound shows up there by itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, 'public/libraries', file), 'utf8');

test('PlatformCelebrations lists the names sound() plays, and plays each by name', () => {
  const window = { innerWidth: 1200 };
  vm.runInNewContext(read('platform-celebrations/platform-celebrations.js'), { window, setTimeout, document: {} });
  const names = window.PlatformCelebrations.sounds();
  assert.deepEqual([...names].sort(), ['chime', 'ding', 'indicator']);
  for (const name of names) assert.equal(window.PlatformCelebrations.sound(name).sound, name);
});

test('the dev console has a Sounds section a link opens', () => {
  const console = read('dev-console/dev-console.js');
  assert.match(console, /id: 'sounds', icon: 'fa-volume-high', label: \['dc_section_sounds', 'Sounds'\], load: \(\) => import\(`\.\/sections\/sounds\.js/);
  assert.match(console, /new URLSearchParams\(location\.search\)\.get\('dev-console'\)/);
  const section = read('dev-console/sections/sounds.js');
  assert.match(section, /celebrations\(\)\?\.sounds\?\.\(\)/);
  assert.match(section, /celebrate\?\.\('small'/);
  assert.match(section, /celebrate\?\.\('large'/);
});
