// GP-229: in the line items review Settings popover, each Show switch explains itself in a
// tooltip (its title), never in an always-visible subtitle under the switch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../public/libraries/doc-workflow/firstmate-doc-workflow.js', import.meta.url), 'utf8');

test('Show switches carry their note as a tooltip, not a subtitle', () => {
  const start = source.indexOf('const switchHtml = ');
  assert.ok(start > 0, 'switchHtml is defined');
  const body = source.slice(start, source.indexOf('const showHtml = ', start));
  assert.match(body, /title="\$\{esc\(note\)\}"/);
  assert.doesNotMatch(body, /<small>/);
  assert.doesNotMatch(source, /\.fmdw-set-copy small\{/);
});
