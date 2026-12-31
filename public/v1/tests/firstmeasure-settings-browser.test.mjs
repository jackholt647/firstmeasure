import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';

test('report window controls load without enabling the assistant', async () => {
  const portal=await readFile(new URL('../../portal/index.php',import.meta.url),'utf8');
  const assistantBlocks=portal.match(/<\?php if \(\$platformAssistantAssets\): \?>[\s\S]*?<\?php endif; \?>/g) || [];
  assert(assistantBlocks.length,'Assistant asset gate exists');
  for(const block of assistantBlocks)assert(!/window-manager\/(window-manager|window-shell)\.js/.test(block),'Shared report window controls must not require the assistant');
  for(const name of ['window-manager','window-shell'])assert(portal.includes(`libraries/window-manager/${name}.js`));
});

test('My Settings is offered only for personal preferences, never for the assistant alone (GP-121)', async () => {
  const source=await readFile(new URL('../../libraries/apps/settings/company.js',import.meta.url),'utf8');
  const gate=source.match(/const canMySettings = ([^;]+);/)?.[1];
  assert(gate,'My Settings gate exists');
  assert.doesNotMatch(gate,/canAssistant/,'The assistant alone must not open an empty My Settings');
});
