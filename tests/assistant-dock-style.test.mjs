// GP-348: the top bar's docked assistant. No title / threads / close bar, a close that animates like the open, a
// rounded see-through panel beside the tray over the projects map, the greeting opener, typing dots while it works,
// and moving to the other side keeps it open. Guards public/libraries/platform-assistant/platform-assistant.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const SOURCE = readFileSync(new URL('../public/libraries/platform-assistant/platform-assistant.js', import.meta.url), 'utf8');

test('the docked assistant draws no head bar or close button', () => {
  assert.match(SOURCE, /\.fma-drawer\.fma-docked:not\(\[data-voice=true\]\) \.fma-head\{display:none;\}/);
  assert.doesNotMatch(SOURCE, /fma-dock-close/);
});

test('closing the docked assistant animates out before it is hidden', () => {
  assert.match(SOURCE, /\.fma-drawer\.fma-docked\.fma-dock-away\{opacity:0;/);
  assert.match(SOURCE, /drawer\.classList\.add\('fma-dock-away'\);\s*clearTimeout\(hideTimer\);\s*hideTimer = setTimeout\(/);
});

test('over the projects map it floats as a panel beside the tray', () => {
  assert.match(SOURCE, /\[data-fma-dock-edge="float"\]/);
  assert.match(SOURCE, /\.fma-drawer\.fma-docked\[data-edge=float\]\{[^}]*backdrop-filter:blur\(16px\)[^}]*border-radius:16px;/);
  assert.match(SOURCE, /--fma-dock-inset-left/);
  assert.match(SOURCE, /\[data-fma-dock-match\]/);
});

test('the top bar assistant opens on a greeting with three questions, and waits with typing dots', () => {
  assert.match(SOURCE, /'Hi, what can I help you with today\?'/);
  assert.match(SOURCE, /const OPENER_QUESTIONS = \[[^\]]+\];/);
  assert.equal(SOURCE.match(/const OPENER_QUESTIONS = \[([^\]]+)\];/)[1].split("', '").length, 3);
  assert.doesNotMatch(SOURCE, /<div class="fma-pending">/);
});

test('a settings change (moving sides) never closes an open docked assistant', () => {
  assert.match(SOURCE, /dockFollowTab\(\{ keepOpen:true \}\);/);
  assert.match(SOURCE, /else if \(!want && target\.isOpen\(\) && !keepOpen\) target\.close\(\);/);
});

// GP-504: in a window tab, the docked agent pushes only the content beside it. Side-by-side siblings (the Schedule
// tab's calendar and its To place column) give up its width once, through the one on its side.
test('the window dock pushes only the sibling on its side of a row', () => {
  assert.match(SOURCE, /return besideOnly\(headerSiblings\(header, panel\), near\);/);
  assert.match(SOURCE, /const targets = targetsOf\(panel, header, near\);/);
  assert.match(SOURCE, /return near === 'left' \? o\.right <= box\.left \+ 1 : o\.left >= box\.right - 1;/);
});

// GP-504: the dock narrows the Portal tab's scroll area (a margin), not its panel, so the body's layout answers to
// the scroll's own width.
test('the Portal tab lays its body out by the width the dock leaves it', () => {
  const portal = readFileSync(new URL('../public/libraries/apps/customer-portal/project.js', import.meta.url), 'utf8');
  assert.match(portal, /\.cpo-scroll\{[^}]*container:cpo-body \/ inline-size\}/);
  assert.match(portal, /@container cpo-body \(max-width: 724px\)\{\s*\.cpo-body\{grid-template-columns:minmax\(0,1fr\)\}/);
  assert.doesNotMatch(portal, /@container cpo \([^)]*\)\{[^}]*\.cpo-body\{/);
});

// GP-513: docked beside an app (or in a window's tab) the greeting's replies are that tab's suggested questions
// (guided_tab_faqs, through FirstMateGuides.attachAssistant's onQuestions), patched in place when the tab changes;
// the fixed questions only where the tab has none. One set shows: the strip waits while the greeting is up.
test('the docked greeting offers the open tab\'s questions as its replies', () => {
  assert.match(SOURCE, /onQuestions: \(\) => patchOpenerReplies\(\)/);
  assert.match(SOURCE, /const fromTab = dockedBesideApp\(\) \? array\(tabQuestions\?\.current\?\.\(\)\?\.questions\) : \[\];/);
  assert.match(SOURCE, /if \(faq\) \{ if \(!state\.pending\) tabQuestions\?\.answer\?\.\(faq\.dataset\.fmaFaq\); return; \}/);
  assert.match(SOURCE, /\[data-fma-opener-shown\] \.gx-faqs-wrap\{display:none!important;\}/);
});

// GP-570: an app that picks its layout by its width (Scheduling's phone layout) reads where the column stands, not
// what it pushed: what is pushed depends on the layout drawn, and measuring it flipped Scheduling between its phone
// and desktop layouts without end. The column's place is its target (not part-way through a slide), announced when it
// changes; an app's redraw beside a column already placed takes its place at once instead of sliding in again.
test('the page dock says where its column stands, and a redraw beside it does not slide', () => {
  assert.match(SOURCE, /placed = \{ panel, side, left, right:left \+ w, width:w, gap:GAP, floating:false \};/);
  assert.match(SOURCE, /column\(\)\{ return placed \? \{ \.\.\.placed \} : null; \},/);
  assert.match(SOURCE, /column\(element\)\{\n\s*const column = dockWindow\?\.column\?\.\(\);\n\s*if \(!column \|\| \(element && !column\.panel\?\.contains\(element\)\)\) return null;/);
  assert.match(SOURCE, /window\.dispatchEvent\(new CustomEvent\('fm:assistant:dock-column'/);
  assert.match(SOURCE, /const steady = show && pushedPanel === panel && pushedSide === side;\n\s*if \(!steady\) release\(\);/);
  assert.match(SOURCE, /if \(steady\) \{ element\.style\.setProperty\(property, `\$\{saved\.base \+ w \+ GAP\}px`, 'important'\); void element\.offsetWidth; \}\n\s*if \(transition\) element\.style\.setProperty\('transition', transition, transitionPriority\); else element\.style\.removeProperty\('transition'\);/);
});

// GP-646: while the greeting shows, the Full Screen pill sits on the line of its last question (which wraps its words
// first), never in a row of its own above the composer; a tab change that swaps the questions puts it back.
test('the Full Screen pill rides on the greeting\'s last question', () => {
  assert.match(SOURCE, /const replies = els\.msgs\?\.querySelector\('\[data-fma-opener\]'\) \? els\.msgs\.querySelector\('\.fma-opener-replies'\) : null;/);
  assert.match(SOURCE, /const rowHidden = !show \|\| !!strip \|\| !!replies;/);
  assert.match(SOURCE, /home = document\.createElement\('span'\); home\.className = 'fma-opener-last';/);
  assert.match(SOURCE, /\.fma-opener-last\{[^}]*display:flex;flex-wrap:wrap;[^}]*\}/);
  assert.match(SOURCE, /\.fma-opener-last>\.fma-action\{flex:1 1 9em;min-width:0;max-width:max-content;\}/);
  assert.match(SOURCE, /replies\.innerHTML = html; replies\.dataset\.fmaShown = html; homeLargePill\(\);/);
  assert.match(SOURCE, /observer\.observe\(els\.msgs, \{ childList:true \}\)/);
});

// GP-652: the greeting's replies and the Full Screen pill sit at the bottom, the pill at the bottom right of the column
// (level with the last question's bottom edge, not centred on it), with no divider line above the message box.
test('the Full Screen pill sits at the bottom right of the greeting\'s replies, with no divider under them', () => {
  assert.match(SOURCE, /\.fma-opener-replies\{align-self:stretch;max-width:none;\}/);
  assert.match(SOURCE, /\.fma-opener-last\{flex:1 1 auto;display:flex;flex-wrap:wrap;align-items:flex-end;[^}]*\}/);
  assert.match(SOURCE, /\.fma-opener-last>\.fma-large-pill,\.gx-faqs>\.fma-large-pill\{margin-left:auto;align-self:flex-end;\}/);
  assert.match(SOURCE, /\.fma-drawer\[data-fma-opener-shown\] \.fma-composer\{border-top:0;\}/);
  assert.doesNotMatch(SOURCE, /\.fma-opener-last>\.fma-large-pill\{margin-left:0;\}/);
});

// GP-651: a dropdown opened beside the docked column (the CRM's view picker, its "…" menu) drew under it. The column
// sits just over the page it is beside (z-index 0, after the panels) and under anything an app lays over that page
// with a z-index of its own; only over a map (float, fade) does it rise above the content.
test('app menus open over the docked column, not under it', () => {
  assert.match(SOURCE, /\.fma-drawer\.fma-docked\{position:absolute;z-index:0;/);
  assert.match(SOURCE, /\.fma-drawer\.fma-docked:is\(\[data-edge=float\],\[data-edge=fade\]\)\{z-index:60;\}/);
  // The column comes after the tab panels, so at z-index 0 it is still over their own (unstacked) content.
  assert.match(SOURCE, /host\.append\(els\.drawer\);/);
});

// GP-810: over a map the column floats at z-index 60, and the Views app's menus (the view picker, its popovers) opened
// under it. On a desktop they sit above that; on a phone nothing is docked and they are sheets with their own order.
test('the Views app\'s menus open over the assistant floating on a map', () => {
  const crm = readFileSync(new URL('../public/libraries/apps/crm/crm.css', import.meta.url), 'utf8');
  const dock = Number(SOURCE.match(/\[data-edge=float\],\[data-edge=fade\]\)\{z-index:(\d+);\}/)[1]);
  const rail = Number(crm.match(/@media \(min-width:821px\)\{[^@]*?\.crm-rail\{position:absolute;z-index:(\d+);/)[1]);
  const pop = Number(crm.match(/^\.crm-pop\{position:absolute;z-index:(\d+);/m)[1]);
  assert.ok(rail > dock, `the view picker (${rail}) is above the assistant (${dock})`);
  assert.ok(pop > dock, `the popovers (${pop}) are above the assistant (${dock})`);
});
