// GP-408 (GP-398): the Docs gallery (a project's Docs tab and the company Documents app) and the Documents & workflows
// panel patch what changed on a background refresh; they never mount the gallery again or redraw the panel, and they
// compare what is drawn, never raw records with signed URLs (docs/architecture/incremental-refresh.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../public/libraries/${path}`, import.meta.url), 'utf8');
const docs = read('apps/docs/project.js');
const gallery = read('view-kinds/photo-gallery.js');
const photos = read('view-kinds/photos.js');
const panel = read('apps/documents/program-panel.js');
const slice = (source, start, end) => {
  const from = source.indexOf(start);
  assert.ok(from >= 0, start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(to > from, end);
  return source.slice(from, to);
};
const fn = (source, name) => slice(source, `function ${name}(`, '\n  }\n');

test('the gallery takes new items in place', () => {
  // What it draws, end to end: public/v1/tests/photo-gallery-browser.test.mjs, "a list read again draws only what differs".
  const set = slice(gallery, 'set(photos, next = {}){', '\n');
  assert.match(set, /api\?\.set\(shown\(\)\)/);
  assert.doesNotMatch(set, /innerHTML|V\.mount|replaceChildren/);
  assert.match(photos, /\n      set: \(next\) => \{ settle\(/, 'the view settles the new list into the tiles it has');
});

test('documents are compared as drawn, without URL signatures or raw records', () => {
  const key = fn(docs, 'drawnDocumentKey');
  assert.match(key, /unsignedMarkup\(documentThumbnailHtml\(item, ctx\)\)/);
  assert.match(key, /fileUrl\(doc\)\.split\('\?'\)\[0\]/);
  assert.doesNotMatch(key, /JSON\.stringify/);
  assert.match(docs, /data-doc-cover="\$\{escapeHtml\(coverRevision\(doc\)\)\}"/, 'a changed cover is a changed tile');
  assert.match(fn(docs, 'galleryKey'), /drawnDocumentKey\(doc, state\)/);
  assert.doesNotMatch(fn(docs, 'galleryFrameKey'), /state\.docs,|galleryEntries\(\)/, 'the frame key holds no raw records');
  assert.match(docs, /const contentKey = \(entries\) => entries\.map\(\(doc\) => drawnDocumentKey\(doc, local\.context\)\)/);
});

test("a project's Docs tab patches the gallery when only documents changed", () => {
  const render = fn(docs, 'render');
  assert.match(render, /state\.renderedFrame === frame/);
  assert.match(render, /patchGallery\(\);/);
  assert.match(fn(docs, 'renderIfChanged'), /state\.renderedKey === key && gallery\) return;/, 'nothing changed: nothing is drawn');
  const patch = slice(docs, 'function patchGallery(', '\n  }\n');
  assert.match(patch, /state\.gallery\.set\(/);
  assert.doesNotMatch(patch, /innerHTML|render\(|FirstMatePhotoGallery/);
});

test('the company Documents gallery updates in place', () => {
  const update = slice(docs, 'const update = (next = {}) => {', '\n    };\n');
  assert.match(update, /if \(key === local\.key && [^)]+\) return;/);
  assert.match(update, /if \(drawn && local\.gallery\) patch\(\);/);
  const patch = slice(docs, 'const patch = () => {', '\n    };\n');
  assert.match(patch, /local\.gallery\?\.set\(photos, \{ empty:copy \}\)/);
  assert.doesNotMatch(patch, /innerHTML|render\(/);
});

test('the Documents & workflows freshness tick is quiet and patches', () => {
  assert.match(panel, /void perform\(async\(\)=>\{if\(\(await request\(`\$\{path\(\)\}\/freshness`\)\)\.stale\)await refresh\(\{background:true\}\);\},\{quiet:true\}\);/);
  assert.match(panel, /if \(!quiet\) el\('status'\)\.textContent = /, 'no "Working…" on a background tick');
  const patch = slice(panel, 'const patchShown = previous => {', '\n  };\n');
  assert.match(patch, /handle\?\.refresh\?\.\(\{ params:workflowValues, outputs:instance\.exports \}\)/, 'the mounted workflow gets new values');
  assert.match(patch, /window\.PlatformUI\.patchChildren\(el\('inputs'\), html\)/);
  assert.doesNotMatch(patch, /destroy\(|replaceChildren\(|FMDocWorkflow\.mount|innerHTML = schemaControls/);
  assert.match(panel, /\{ patchShown\(previous\); showActions\(\); return; \}/);
});
