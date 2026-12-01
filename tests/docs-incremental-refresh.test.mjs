// GP-408 (GP-398): the Docs gallery (a project's Docs tab and the company Documents app) and the Documents & workflows
// panel patch what changed on a background refresh; they never mount the gallery again or redraw the panel, and they
// compare what is drawn, never raw records with signed URLs (docs/architecture/incremental-refresh.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../public/libraries/${path}`, import.meta.url), 'utf8');
const docs = read('apps/docs/project.js');
const feed = read('apps/photos/feed.js');
const panel = read('apps/documents/program-panel.js');
const slice = (source, start, end) => {
  const from = source.indexOf(start);
  assert.ok(from >= 0, start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(to > from, end);
  return source.slice(from, to);
};
const fn = (source, name) => slice(source, `function ${name}(`, '\n  }\n');

test('the gallery mount can take new items in place', () => {
  const setItems = slice(feed, 'const setItems = (photos = [], next = {}) => {', '\n    };\n');
  assert.match(setItems, /if \(scroller && html === local\.renderedBody\) return \[\];/, 'nothing drawn differently, nothing touched');
  assert.match(setItems, /live\.get\(id\)\.replaceWith\(tile\)/, 'a changed tile is swapped alone');
  assert.match(setItems, /tile\.replaceWith\(kept\)/, 'kept tiles are moved, not drawn again');
  assert.match(setItems, /\(\?:src\|href\)/, 'a fresh URL signature is not a change');
  assert.doesNotMatch(setItems, /(?<!template)\.innerHTML\s*=/, 'no innerHTML in the page (only a detached template is parsed)');
  assert.match(feed, /return \{ refresh: \(\) => \{ if \(panel\.isConnected\) renderBody\(\); \}, setItems \};/);
  // Moving kept tiles must not bind them twice.
  assert.match(feed, /const unbound = \(selector\) => \[\.\.\.panel\.querySelectorAll\(selector\)\]\.filter\(\(node\) => !bound\.has\(node\) && bound\.add\(node\)\);/);
  for (const selector of ['[data-photo-select]', '[data-photo-feed-id]', '[data-photo-project-open]', '[data-photo-user-open]']) {
    assert.ok(feed.includes(`unbound('${selector}').forEach(`), selector);
  }
  assert.match(feed, /body\.innerHTML = local\.renderedBody = bodyHtml\(\);/);
  assert.match(feed, /const bodyMarkup = local\.renderedBody = bodyHtml\(\);/);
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
  const refresh = fn(docs, 'renderIfChanged');
  assert.match(refresh, /state\.renderedFrame === galleryFrameKey\(\)/);
  assert.match(refresh, /patchGallery\(root\);/);
  const patch = fn(docs, 'patchGallery');
  assert.match(patch, /state\.gallery\.setItems\(/);
  assert.doesNotMatch(patch, /innerHTML|render\(|mountProjectGallery/);
  assert.match(docs, /state\.gallery = Portal\.PhotoFeed\.mountProjectGallery\(gallery, \{/);
});

test('the company Documents gallery updates in place', () => {
  const update = slice(docs, 'const update = (next = {}) => {', '\n    };\n');
  assert.match(update, /if \(key === local\.key && drawn\) return;/);
  assert.match(update, /if \(drawn && local\.gallery\?\.setItems\) patch\(\);/);
  const patch = slice(docs, 'const patch = () => {', '\n    };\n');
  assert.match(patch, /local\.gallery\.setItems\(photos, copy\)/);
  assert.doesNotMatch(patch, /innerHTML|render\(|mountProjectGallery/);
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
