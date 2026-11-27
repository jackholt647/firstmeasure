#!/usr/bin/env node
// Before/after screenshots of a slot migration (docs/architecture/slots.md, "The migration recipe", step 8).
//
//   node tools/slots/compare-screenshots.mjs output/slots/<slot id> [--tolerance 8] [--max-ratio 0.001]
//
// Pairs every before-<name>.png with after-<name>.png in the folder, compares them pixel by pixel (a pixel differs
// when any channel differs by more than --tolerance), writes diff-<name>.png (differing pixels in red over a faded
// copy of the before) and prints one line per pair. Exits 1 when a pair differs in size, is missing its partner, or
// has more than --max-ratio of its pixels different. Any difference is fixed or explained to Jack.
import { readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(path.join(repo, 'public', 'v1', 'package.json'));
const sharp = require('sharp');

async function raw(file){
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** Compares two PNG files; writes the diff image when `diffFile` is given. */
export async function compareImages(beforeFile, afterFile, { tolerance = 8, diffFile = '' } = {}){
  const [before, after] = await Promise.all([raw(beforeFile), raw(afterFile)]);
  if (before.width !== after.width || before.height !== after.height) {
    return { sameSize: false, before: [before.width, before.height], after: [after.width, after.height], differing: Infinity, ratio: 1 };
  }
  const total = before.width * before.height;
  const diff = Buffer.alloc(total * 4);
  let differing = 0;
  for (let i = 0; i < total; i += 1) {
    const at = i * 4;
    let changed = false;
    for (let channel = 0; channel < 4; channel += 1) if (Math.abs(before.data[at + channel] - after.data[at + channel]) > tolerance) { changed = true; break; }
    if (changed) { differing += 1; diff[at] = 255; diff[at + 1] = 0; diff[at + 2] = 0; diff[at + 3] = 255; }
    else { const grey = Math.round((before.data[at] + before.data[at + 1] + before.data[at + 2]) / 3); const faded = 200 + Math.round(grey / 5); diff[at] = faded; diff[at + 1] = faded; diff[at + 2] = faded; diff[at + 3] = 255; }
  }
  if (diffFile) await sharp(diff, { raw: { width: before.width, height: before.height, channels: 4 } }).png().toFile(diffFile);
  return { sameSize: true, width: before.width, height: before.height, differing, ratio: differing / total };
}

/** Every before-/after- pair in a folder. */
export async function compareFolder(folder, { tolerance = 8, maxRatio = 0.001, write = true } = {}){
  const files = readdirSync(folder);
  const names = new Set(files.filter((file) => /^(before|after)-.+\.png$/.test(file)).map((file) => file.replace(/^(before|after)-/, '')));
  const results = [];
  for (const name of [...names].sort()) {
    const before = path.join(folder, `before-${name}`), after = path.join(folder, `after-${name}`);
    if (!existsSync(before) || !existsSync(after)) { results.push({ name, ok: false, problem: existsSync(before) ? 'no after' : 'no before' }); continue; }
    const result = await compareImages(before, after, { tolerance, diffFile: write ? path.join(folder, `diff-${name}`) : '' });
    results.push({ name, ...result, ok: result.sameSize && result.ratio <= maxRatio, problem: result.sameSize ? '' : `size ${result.before.join('x')} vs ${result.after.join('x')}` });
  }
  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const option = (name, fallback) => { const at = args.indexOf(name); return at >= 0 ? Number(args[at + 1]) : fallback; };
  const folder = args.find((arg, index) => !arg.startsWith('--') && !args[index - 1]?.startsWith('--'));
  if (!folder) { console.error('usage: node tools/slots/compare-screenshots.mjs <folder> [--tolerance 8] [--max-ratio 0.001]'); process.exit(2); }
  const results = await compareFolder(path.resolve(folder), { tolerance: option('--tolerance', 8), maxRatio: option('--max-ratio', 0.001) });
  if (!results.length) { console.error(`no before-*.png / after-*.png pairs in ${folder}`); process.exit(1); }
  for (const result of results) {
    console.log(`${result.ok ? 'same' : 'DIFF'}  ${result.name}${result.problem ? `  ${result.problem}` : `  ${result.differing} px (${(result.ratio * 100).toFixed(3)}%) of ${result.width}x${result.height}`}`);
  }
  process.exit(results.every((result) => result.ok) ? 0 : 1);
}
