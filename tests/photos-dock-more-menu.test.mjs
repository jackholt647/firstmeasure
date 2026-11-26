// GP-281: on a phone the project Photos tab's selection dock showed Share to
// Portal and Remove from Portal as bare link / broken-link icons, so it was not
// clear what they did. A host selection action with menu:'more' is drawn in the
// dock's More (ellipsis) menu with its label; the portal actions use it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(`../public/libraries/apps/photos/${path}`, import.meta.url), 'utf8');
const feed = read('feed.js');
const project = read('project.js');

test('the portal Share and Remove actions go in the More menu', () => {
  const portal = project.slice(project.indexOf('function portalSelectionActions'), project.indexOf('function portalSharedMediaIds'));
  for (const id of ['share_customer_portal', 'unshare_customer_portal']) {
    const start = portal.indexOf(`id: '${id}'`);
    assert.ok(start > 0, id);
    assert.match(portal.slice(start, portal.indexOf('onClick', start)), /menu: 'more'/, id);
  }
});

test('the dock folds menu:more actions into a labeled More menu', () => {
  assert.match(feed, /action\.menu === 'more'/);
  assert.match(feed, /data-selection-more aria-haspopup="menu"/);
  assert.match(feed, /data-selection-more-menu role="menu"/);
  // Each item carries its label as text, not only an icon with a tooltip.
  const item = feed.slice(feed.indexOf('role="menuitem" class="${danger.trim()}"'));
  assert.ok(item.length < feed.length);
  assert.ok(item.slice(0, 200).includes('<span>${escapeHtml(label)}</span>'));
});

test('an item chosen in the More menu closes it and keeps the GP-262 busy spinner on the More button', () => {
  assert.match(feed, /closest\('\[data-selection-more-menu\]'\) \? el\.querySelector\('\[data-selection-more\]'\)/);
  assert.match(feed, /local\.moreMenuOpen = false;\n\s+btn\.closest\('\[data-selection-more-menu\]'\)\.classList\.remove\('visible'\)/);
});
