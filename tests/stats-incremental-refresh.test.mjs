// GP-409 (GP-398): Stats' background refreshes (the warehouse poll, other apps' refresh events, the host's refresh)
// read without a "Loading…" render first and patch only the cards whose markup changed; nothing is touched when none
// did (docs/architecture/incremental-refresh.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../public/libraries/apps/stats/app.js', import.meta.url), 'utf8');
const body = (name) => {
  const start = app.indexOf(`function ${name}(`);
  assert.ok(start > 0, name);
  return app.slice(start, app.indexOf('\n    }\n', start));
};

test('the dashboard is never replaced from renderMain', () => {
  assert.doesNotMatch(body('renderMain'), /main\.innerHTML/, 'renderMain goes through drawMain');
  assert.match(body('renderMain'), /drawMain\(main, `\$\{banner\}<div class="st-grid" data-st-block="grid">/);
});

test('drawMain does nothing when the markup is unchanged and otherwise patches by key', () => {
  const draw = body('drawMain');
  assert.match(draw, /if \(held && drawnMain\.html === html\) return;/, 'nothing changed, nothing touched');
  assert.match(draw, /patch\(main, html, \{ key: mainKey \}\)/, 'keyed patch');
  assert.match(app, /const mainKey = \(node\) => node\.dataset\?\.widgetId \?\? node\.dataset\?\.stBlock \?\? null;/);
});

test('a card is keyed by its widget and carries a signature, so an unchanged chart stays the same node', () => {
  assert.match(app, /data-widget-id="\$\{esc\(cardKey\(widget\)\)\}" data-card-sig="\$\{signature\(content\)\}" data-patch-opaque/);
});

test('background reads show no loading render, and every background caller says so', () => {
  const load = body('loadWidgetData');
  assert.match(load, /if \(!options\.background\) \{\s*state\.loading = true;\s*renderMain\(\);\s*\}/);
  assert.equal(load.match(/renderMain\(\)/g).length, 2, 'one render before a read the person asked for, one after');
  assert.match(body('scheduleSyncPoll'), /loadWidgetData\(\{ background:true \}\)/, 'the warehouse poll');
  assert.match(app, /refreshTimer = setTimeout\(\(\) => loadWidgetData\(\{ background:true \}\), 1200\);/, 'refresh events');
  assert.match(app, /refresh\(\)\{ return loadWidgetData\(\{ background:true \}\); \}/, 'the host refresh');
});
