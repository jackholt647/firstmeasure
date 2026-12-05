#!/usr/bin/env node
// What may wait until an app is opened, and what each waiting file needs (docs/architecture/lazy-apps.md).
//
//   node tools/lazy-apps/report.mjs              what is wrong, if anything (exit 1)
//   node tools/lazy-apps/report.mjs --write      rewrite the generated parts of lazy-files.json
//   node tools/lazy-apps/report.mjs --propose    page files nothing at start refers to: candidates to wait
//   node tools/lazy-apps/report.mjs --why <file> who refers to a file, and by which names
import fs from 'node:fs';
import path from 'node:path';
import { LAZY_FILES, publicRoot, survey, needs, plan, problems } from './graph.mjs';

const args = process.argv.slice(2);
const surveyed = survey();
const size = (file) => { try { return fs.statSync(path.join(publicRoot, file)).size; } catch { return 0; } };
const short = (file) => file.replace(/^libraries\//, '');

if (args.includes('--why')) {
  const target = args[args.indexOf('--why') + 1];
  const wanted = needs(surveyed);
  const lazy = new Set(surveyed.lazy.lazy || []);
  for (const [file, owners] of Object.entries(wanted)) {
    for (const [owner, names] of owners) if (owner === target || short(owner) === target) console.log(`${lazy.has(file) ? 'waits ' : surveyed.scripts.some((script) => script.file === file) || file === '@page' ? 'start ' : 'other '} ${short(file)}  ::  ${names.join(' ')}`);
  }
  process.exit(0);
}

if (args.includes('--propose')) {
  const wanted = needs(surveyed);
  const onPage = surveyed.scripts.map((script) => script.file);
  const inManifest = new Set(surveyed.apps.flatMap((app) => app.files));
  const routed = surveyed.lazy.routed || {};
  const keep = new Set(Object.keys(surveyed.lazy.start || {}));
  const also = new Set(args.includes('--also') ? args[args.indexOf('--also') + 1].split(',') : []);
  const start = new Set(['@page', ...onPage.filter((file) => (!inManifest.has(file) && !also.has(file) && !(surveyed.lazy.lazy || []).includes(file)) || keep.has(file))]);
  const why = {};
  for (let changed = true; changed;) {
    changed = false;
    for (const file of [...start]) for (const [owner, names] of wanted[file] || []) {
      const left = names.filter((name) => !(routed[file] || []).includes(name));
      if (left.length && !start.has(owner) && onPage.includes(owner)) { start.add(owner); why[owner] = `${short(file)} :: ${left.slice(0, 3).join(' ')}`; changed = true; }
    }
  }
  const free = onPage.filter((file) => !start.has(file));
  const sum = (list) => list.reduce((total, file) => total + size(file), 0);
  console.log(`page files ${onPage.length}: needed at start ${start.size - 1} (${sum([...start])} bytes), can wait ${free.length} (${sum(free)} bytes)`);
  console.log('\nneeded at start only because something else at start refers to them:');
  for (const [file, reason] of Object.entries(why)) console.log(`${String(size(file)).padStart(8)}  ${short(file)}  <-  ${reason}`);
  console.log('\ncan wait:');
  for (const file of free) console.log(`${String(size(file)).padStart(8)}  ${file}`);
  process.exit(0);
}

const planned = plan(surveyed);
if (args.includes('--write')) {
  const file = path.join(publicRoot, LAZY_FILES);
  fs.writeFileSync(file, `${JSON.stringify(planned.document, null, 1)}\n`);
  console.log(`wrote ${LAZY_FILES}: ${planned.document.lazy.length} files wait, ${Object.keys(planned.document.needs).length} files need one of them, ${planned.document.files.length} files versioned`);
}
const found = problems(survey());
for (const problem of found) console.error(problem);
if (found.length) process.exit(1);
console.log('lazy files: nothing wrong');
