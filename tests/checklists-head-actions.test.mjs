// FM-447: the project Checklists tab header keeps "New checklist" as a plus
// icon beside the "New from Audio" mic, never a full-width button on phones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../public/libraries/apps/checklists/app.js', import.meta.url), 'utf8');

// GP-459: there is one dictate button, the list's own; a new list is dictated from + (its empty state's voice
// button), so the header has no New from Audio.
test('New checklist is an icon button, and the header has no New from Audio', () => {
  const actions = [...source.matchAll(/<div class="fmcl-head-actions">([\s\S]*?)<\/div>(?:\$\{headList \? phoneMoreHtml\(headList\) : ''\})?<\/header>/g)].find((match) => match[1].includes('data-fmcl-new-toggle'));
  assert.ok(actions, 'header actions markup found');
  const html = actions[1];
  const toggle = html.match(/<button class="fmcl-btn primary new-checklist"[^>]*data-fmcl-new-toggle[^>]*>([\s\S]*?)<\/button>/);
  assert.ok(toggle, 'New checklist button carries the new-checklist class');
  assert.match(toggle[0], /aria-label="/, 'icon button keeps its label for screen readers');
  assert.match(toggle[0], /title="/, 'icon button keeps its label as a tooltip');
  assert.equal(toggle[1].trim(), '<i class="fas fa-plus" aria-hidden="true"></i>', 'button shows only the plus icon');
  assert.doesNotMatch(html, /data-fmcl-new-audio/, 'no New from Audio in the header');
  assert.match(source, /data-fmcl-empty-voice /, 'an empty list still offers to be dictated');
});

test('header buttons are sized like the mic and never stretched', () => {
  assert.match(source, /\.fmcl-btn\.new-checklist\{width:38px;padding:0\}/);
  assert.doesNotMatch(source, /\.fmcl-head-actions \.fmcl-btn\.primary\{flex:1\}/);
  assert.doesNotMatch(source, /\.fmcl-head-actions\{width:100%\}/);
});

// GP-276, GP-459: on a phone the list on screen heads the tab like Ops lists: its title and "x of y done", More
// (checklist settings, delete), its dictate button and the options filter (who completes, customer access), with Send
// and Download beside them; the card has no head of its own and the list strip is at the bottom. The desktop never
// shows these.
test('phone header: the list on screen with More, dictate, filter, Send and Download', () => {
  const more = source.match(/const phoneMoreHtml = [\s\S]*?\n    };/);
  assert.ok(more, 'phone More markup found');
  assert.match(more[0], /data-fmcl-more-run="cl-delete"/, 'More deletes the checklist');
  assert.match(more[0], /data-fmcl-more-run="settings"/, 'More opens checklist settings');
  assert.doesNotMatch(more[0], /data-fmcl-more-run="(document|send-crew)"/, 'the document and the crew app are in Send now');
  assert.match(source, /data-fmcl-cl-delete[ >]/, 'the delete button More presses is still drawn');
  assert.doesNotMatch(more[0], /[>"]\(globalThis\.PlatformLanguage/, 'copy is interpolated, not printed as code');
  const head = source.match(/const headListHtml = [^\n]*/);
  assert.ok(head, 'header list head found');
  for (const part of ['listCopyHtml(checklist)', 'voiceUpdateHtml()', 'phoneOptionsHtml(checklist)']) assert.ok(head[0].includes(part), `header head draws ${part}`);
  assert.match(source, /const headList = phone && selectedChecklist \? selectedChecklist : null;/, 'a phone heads the tab with the list on screen');
  assert.match(source, /checklistHtml\(selectedChecklist, true, 0, false, !!headList\)/, 'that list\'s card has no head');
  assert.match(source, /\$\{String\(headInHeader \? '' : `<div class="fmcl-cl-head">/, 'a card drops its head when the header has it');
  assert.match(source, /data-fmcl-send aria-haspopup="menu"/, 'Send opens a menu');
  assert.match(source, /data-fmcl-download title=/, 'Download is beside it');
  assert.match(source, /\['\[data-fmcl-send\]', 'send'\], \['\[data-fmcl-download\]', 'download'\]/, 'both are slot items');
  assert.match(source, /slots\.handler\('checklists\.send'/);
  assert.match(source, /slots\.handler\('checklists\.download'/);
  const menu = source.match(/const openSendMenu = [\s\S]*?\n    };/);
  assert.ok(menu, 'send menu found');
  assert.match(menu[0], /crew\.length \? \{ run:'crew'/, 'the crew app only when there is someone to send it to');
  assert.match(menu[0], /run:'email'/);
  assert.match(menu[0], /shareAvailable\(\) \? \{ run:'share'/, 'the share sheet only on a phone');
  assert.match(source, /\$\{phone \? listStrip : ''\}/, 'the list strip is at the bottom on a phone');
  assert.match(source, /data-fmcl-voice-update/, 'the setup tip still finds the dictate button');
  assert.match(source, /\.fmcl-phone-tool,\.fmcl-cl-copy \.fmcl-progress\{display:none\}/, 'desktop hides the phone tools and progress line');
  const phone = source.match(/\/\* Phone \(GP-276\)[\s\S]*?\n    \}\n/);
  assert.ok(phone && /@media\(max-width:760px\)\{/.test(source.slice(source.indexOf('/* Phone (GP-276)'))), 'phone rules sit in the phone media query');
  assert.match(phone[0], /\.fmcl-card:not\(\.options-open\) \.fmcl-card-actions \.fmcl-menu-wrap\{display:none\}/);
  assert.match(phone[0], /\.fmcl-add input\{width:0;/, 'the add row never widens the card');
});

// GP-452 (GP-431 first did it for shopping lists): every checklist on a phone is full-width rows split by thin lines,
// without a :has() rule (GP-440); the settings item editor keeps its bordered rows.
test('checklist rows: dividers, not a card per item, on every width (GP-581)', () => {
  const rows = source.match(/\/\* Every checklist \(GP-431, GP-452; desktop too since GP-581\)[\s\S]*?\n    \/\* Phone \(GP-276\)/);
  assert.ok(rows, 'GP-452 row rules found, before the phone media queries');
  const css = rows[0];
  assert.match(css, /\n    \.fmcl-item:not\(\.fmcl-def-item\)\{border:0;border-bottom:1px solid #eaecf0;border-radius:0;background:transparent\}/, 'rows have a divider, not a card, outside any media query');
  assert.match(css, /\n    \.fmcl-items:not\(\.fmcl-def-items\)\{gap:0/, 'rows touch, the divider separates them');
  assert.doesNotMatch(css, /\.fmcl-items:has\(/, 'no :has() for the row list');
  assert.doesNotMatch(css, /\.fmcl-shop-item\{[^}]*border/, 'the divider is not shopping-only');
});

// GP-581: the checklist's head tools (dictate, document, send, More, options, delete) and its add row (input,
// Task/Rating, plus) share one height, --fmcl-control: 36px on a desktop, 40px on a phone.
test('checklist head tools and add row are one control height', () => {
  const css = source.slice(source.indexOf('const css = `'));
  assert.match(css, /\.fmcl-shell\{--fmcl-control:36px;/, 'desktop control height');
  assert.match(css, /@media\(max-width:760px\)\{\s*\.fmcl-shell\{--fmcl-control:40px\}/, 'phone control height');
  for (const selector of ['.fmcl-cl-tools .fmcl-icon-btn', '.fmcl-add .fmcl-btn', '.fmcl-cl-icon']) {
    const rule = css.match(new RegExp(`${selector.replace(/[.]/g, '\\.')}\\{([^}]*)\\}`));
    assert.ok(rule, `${selector} rule found`);
    assert.match(rule[1], /width:var\(--fmcl-control,36px\);height:var\(--fmcl-control,36px\)/, `${selector} is the control size`);
  }
  assert.match(css, /\.fmcl-add input\{[^}]*height:var\(--fmcl-control,36px\)/, 'add input is the control height');
  assert.match(css, /\.fmcl-item-type-toggle\{height:var\(--fmcl-control,36px\)/, 'Task/Rating is the control height');
  for (const [name, re] of [['voice-update', /(?:\}|\n\s*)\.fmcl-icon-btn\.voice-update\{[^}]*(width|height):/], ['add row', /\.fmcl-add (input|\.fmcl-btn)\{[^}]*(width|height):\d+px/], ['toggle', /\.fmcl-item-type-toggle\{[^}]*height:\d+px/]]) {
    assert.doesNotMatch(css, re, `no fixed ${name} size outside the control height`);
  }
});

// GP-431: a shopping list on a phone is full-width rows split by thin lines, the amount as one plain line under the
// name, a small picture only when the list has pictures, and the row buttons side by side.
test('phone shopping rows: dividers, one-line amount, no empty thumbnails', () => {
  const phone = source.match(/\/\* Shopping lists \(GP-431\)[\s\S]*?\n    \}\n/);
  assert.ok(phone, 'GP-431 phone shopping rules found');
  const css = phone[0];
  assert.match(css, /small\.fmcl-shop-details\{display:none\}/, 'material details stay off the phone');
  assert.match(css, /\.fmcl-shop-item \.fmcl-shop-qty\{[^}]*padding:0[^}]*\}/, 'amount is plain text, not a pill');
  assert.doesNotMatch(css, /\.fmcl-shop-qty\{[^}]*(background|border-radius)/, 'amount is plain text, not a pill');
  assert.match(css, /grid-template-columns:auto auto minmax\(0,1fr\) auto;[^}]*column-gap:0/, 'the item actions button sits at the end (GP-435)');
  assert.match(source, /if \(!arr\(checklist\?\.items\)\.some\(shoppingImage\)\) return '';/, 'no thumbnail when the list has no pictures');
});

// GP-435: an item's comment, evidence and delete buttons are one three-dots button whose menu offers Camera (phones
// only, photos go straight onto the item), Attachment, Comment and Remove.
test('item actions are one three-dots menu: Camera on phones, Attachment, Comment, Remove', () => {
  const menu = source.match(/const itemMenuHtml = [\s\S]*?\n    };/);
  assert.ok(menu, 'item menu markup found');
  assert.match(menu[0], /fa-ellipsis-vertical/);
  for (const run of ['camera', 'attachment', 'comment', 'remove']) assert.match(menu[0], new RegExp(`data-fmcl-item-run="${run}"`), `menu runs ${run}`);
  assert.match(menu[0], /cameraAvailable\(\) \? `<button[^`]*data-fmcl-item-run="camera"/, 'Camera only where the phone camera is offered');
  assert.match(menu[0], /class="fmcl-item-tools fmcl-menu-wrap"/, 'an outside tap closes it like the other menus');
  assert.doesNotMatch(source, /data-fmcl-item-delete|data-fmcl-evidence-open/, 'no separate evidence or delete button');
  const itemHtml = source.match(/const itemHtml = [\s\S]*?\n    };/)[0];
  assert.doesNotMatch(itemHtml, /fmcl-icon-btn fmcl-item-action" type="button" data-fmcl-note-open/, 'no separate comment button');
  assert.ok(source.includes('checklistId, itemId, file, clean(media?.id))'), 'camera photos are item evidence');
});

// GP-455: the Deleted tab shows only while the project has deleted checklists, and an emptied or stale Deleted view
// (?checklistView=deleted with nothing deleted) falls back to the lists.
test('Deleted tab only when something is deleted', () => {
  const nav = source.match(/<nav class="fmcl-tabs[ "][\s\S]*?<\/nav>/);
  assert.ok(nav, 'tab strip markup found');
  assert.match(nav[0], /\$\{deletedLists\.length \? `<button class="fmcl-tab [^`]*data-fmcl-view="deleted"/, 'Deleted tab is drawn only with deleted lists');
  assert.match(source, /const deletedView = activeView === 'deleted' && deletedLists\.length > 0;/, 'empty Deleted view falls back');
});

// GP-456: a shopping list adds only tasks, so its add row has no Task/Rating toggle; other lists keep it.
test('shopping list add row has no Task/Rating toggle', () => {
  const row = source.match(/<div class="fmcl-add"><input data-fmcl-new-item [^>]*>([\s\S]*?)<button class="fmcl-btn primary" type="button" data-fmcl-add-item>/);
  assert.ok(row, 'project add row found');
  assert.match(row[1], /^\$\{String\(isShoppingList\(checklist\) \? '' : `<div class="fmcl-item-type-toggle"/, 'toggle drawn only for other lists');
  assert.match(source, /\[data-fmcl-new-item-type\]\.on'\)\?\.dataset\.fmclNewItemType \|\| 'todo'/, 'no toggle adds a task');
});

// GP-453: a shopping list's head has no "Shopping list" pill, and a single supplier heading ("Materials") is not drawn
// above the list; headings only split lists that have more than one supplier.
test('shopping list head: no pill, supplier headings only for several suppliers', () => {
  assert.doesNotMatch(source, /fmcl-shop-tag/, 'no Shopping list pill or its CSS');
  assert.match(source, /isShoppingList\(checklist\) && shoppingSuppliers\(items\) > 1/, 'one supplier draws no heading');
});

// GP-458: a rating item's Good/Okay/Needs work control is three small circles in the title row, just left of the
// item's actions button, faintly tinted until chosen and filled when chosen; on a phone too (no second row).
test('rating control is three small tinted circles beside the actions button', () => {
  const itemHtml = source.match(/const itemHtml = [\s\S]*?\n    };/)[0];
  assert.ok(itemHtml.indexOf('${String(control)}') < itemHtml.indexOf('${String(itemMenuHtml('), 'circles sit before the actions button');
  assert.match(source, /\.fmcl-rate button\{width:20px;height:20px;[^}]*border-radius:50%/, 'desktop circles');
  for (const value of ['good', 'neutral', 'bad']) {
    assert.match(source, new RegExp(`\\.fmcl-rate button\\[data-fmcl-rate=${value}\\]\\{background:#[0-9a-f]{6};color:#[0-9a-f]{6}\\}`), `${value} tinted when not chosen`);
    assert.match(source, new RegExp(`\\.fmcl-rate button\\.on\\[data-fmcl-rate=${value}\\]\\{background:#[0-9a-f]{6};color:#fff\\}`), `${value} filled when chosen`);
  }
  const phone = source.match(/\/\* Phone \(GP-418\)[\s\S]*?\n    \}\n/)[0];
  assert.match(phone, /\.fmcl-item:not\(\.is-todo\)>\.fmcl-item-main\{[^}]*grid-template-areas:"copy rate tools"/, 'one row on a phone');
  assert.doesNotMatch(phone, /"rate rate"/, 'no full-width rating row');
  assert.match(source, /\.fmcl-rate\{gap:6px\}\.fmcl-rate button\{width:26px;height:26px;/, 'phone circles');
});

// GP-460: the phone header reads filter, dictate, +, Send, Download, then More at the far right; Send and Download
// are primary like +, and filter and dictate keep the default icon-button colours (no tint, no sticky hover on touch).
test('phone header order and colours', () => {
  const head = source.match(/const headListHtml = [^\n]*/)[0];
  assert.ok(head.indexOf('phoneOptionsHtml(checklist)') < head.indexOf('voiceUpdateHtml()'), 'filter, then dictate');
  assert.doesNotMatch(head, /phoneMoreHtml/, 'More is not beside the title');
  assert.match(source, /data-fmcl-new-toggle[^`]*<\/button><\/div>\$\{headList \? phoneMoreHtml\(headList\) : ''\}<\/header>/, 'More is the header\'s last control');
  assert.match(source, /const moreHost = head\.closest\('\.fmcl-head'\) \|\| head;/, 'More is bound from the header');
  assert.match(source, /class="fmcl-btn primary fmcl-send-btn"/, 'Send is primary');
  assert.match(source, /class="fmcl-btn primary fmcl-download-btn"/, 'Download is primary');
  assert.match(source, /\.fmcl-head\.has-list>\.fmcl-menu-wrap \.fmcl-more-menu\{left:auto;right:0\}/, 'More\'s menu opens leftward from the edge');
  assert.match(source, /\.fmcl-head\.has-list \.fmcl-icon-btn\.voice-update\{border-color:#e4e7ec;background:#fff;color:#667085\}/, 'dictate in the default icon-button colours');
  assert.match(source, /@media\(hover:hover\)\{\.fmcl-icon-btn:hover\{/, 'a tapped icon button does not stay dark on a phone');
  const slot = JSON.parse(readFileSync(new URL('../public/v1/tests/fixtures/slots/project.checklists.header.end.json', import.meta.url), 'utf8'));
  const priority = Object.fromEntries(slot.items.map((item) => [item.id, item.priority]));
  assert.ok(priority.new_checklist < priority.send && priority.send < priority.download, 'the slot orders +, Send, Download');
  for (const id of ['send', 'download']) assert.equal(slot.items.find((item) => item.id === id).emphasis, 'primary', `${id} is primary in the slot`);
});
