// GP-412d / GP-440: broad :has() rules make style recalculation in the project window and portal many times slower.
// Chromium marks every ancestor of a possible match "affected by :has()" and invalidates whole subtrees when anything
// under them changes, so a page with a hundred such rules pays for all of them on every DOM change (the phone Ops
// swipe went from 172 to 1,875 ms of style recalculation per swipe). Use a class or attribute set by the JS that owns
// the state instead (`body.dash-schedule-mode`, not `body:has(.dash-body.schedule-mode)`).
//
// This scans the CSS in public/** (CSS files, and CSS rules inside JS, PHP and HTML strings) and fails on a broad
// :has(): one whose argument reaches past direct children or siblings (`X:has(.y)`, `X:has(> .a .b)`), or one anchored
// on html, body, a project window container (.r-overlay, #rOverlay, .r-tab-content), `*` or nothing. A narrow one
// (`.card:has(> img)`, `label:has(+ input:checked)`) passes. A broad one that must stay goes into
// tests/css-has-allowlist.json with the reason, so adding one is a visible decision.
//
// `CSS_HAS_LIST=1 node tests/css-has-guard.test.mjs` prints every broad rule found.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const allowFile = path.join(repo, 'tests/css-has-allowlist.json');
const SKIP_DIRS = new Set(['node_modules', 'vendor', 'dist', '.git']);
// Selectors in tests are strings the tests look for, not style rules a page loads.
const SKIP_PATHS = ['public/v1/tests/'];
const SKIP_FILE = /\.min\.(js|css)$/;
const BIG_CONTAINERS = /^(html|body)$|\.r-overlay(?![\w-])|#rOverlay(?![\w-])|\.r-tab-content(?![\w-])/;

const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  if (SKIP_DIRS.has(entry.name)) return [];
  const full = path.join(dir, entry.name);
  if (SKIP_PATHS.some((skip) => path.relative(repo, full).split(path.sep).join('/').startsWith(skip))) return [];
  if (entry.isDirectory()) return files(full);
  return /\.(css|js|mjs|php|html)$/.test(entry.name) && !SKIP_FILE.test(entry.name) ? [full] : [];
});

// Index just past the bracket that closes the one at `open`.
const closeParen = (text, open) => {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') { depth--; if (!depth) return i + 1; }
  }
  return -1;
};

// Split at top-level commas (or other single characters).
const splitTop = (text, sep = ',') => {
  const parts = []; let depth = 0; let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (ch === sep && !depth) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
};

// The selector text of every CSS rule in `text` that uses :has(). In JS and PHP a rule is a selector followed by
// `{`; a :has() in a querySelector() string is followed by a quote, not `{`, and is not a style rule.
export const hasRules = (text) => {
  const found = [];
  let at = 0;
  while ((at = text.indexOf(':has(', at)) !== -1) {
    // Backward: the previous rule's end, the string start or a comment end.
    let start = at;
    while (start > 0) {
      const ch = text[start - 1];
      if (ch === ']' || ch === ')') {
        let depth = 0; let i = start - 1;
        for (; i >= 0; i--) { const c = text[i]; if (c === ')' || c === ']') depth++; else if (c === '(' || c === '[') { depth--; if (!depth) break; } }
        start = i; continue;
      }
      if (ch === '{' || ch === '}' || ch === ';' || ch === '`' || ch === "'" || ch === '"') break;
      if (ch === '/' && text[start - 2] === '*') break;
      start--;
    }
    // Forward: the rule's `{`, past balanced brackets, before any end of string or statement.
    let end = start; let ok = false;
    while (end < text.length) {
      const ch = text[end];
      if (ch === '(' || ch === '[') { const close = closeParen(text, end); if (close < 0) break; end = close; continue; }
      if (ch === '{') { ok = true; break; }
      if (ch === '}' || ch === ';' || ch === '`' || ch === ')' || ch === "'" || ch === '"') break;
      if (ch === '$' && text[end + 1] === '{') break;
      if ((ch === '*' || ch === '/') && text[end + 1] === '/') break; // the :has() was inside a comment
      end++;
    }
    if (ok) {
      const selector = text.slice(start, end).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[\s\S]*<style[^>]*>/, '').replace(/\s+/g, ' ').trim();
      if (selector && !selector.startsWith('@')) found.push(selector);
      at = end;
    } else at += 5;
  }
  return found;
};

// Why a complex selector's :has() is broad, or '' when every :has() in it is narrow.
export const broadReason = (selector) => {
  const reasons = [];
  const stripPseudo = (compound) => compound.replace(/::?[\w-]+(\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))?/g, '').trim();
  const singleCompound = (text) => !/[\s>+~]/.test(text.replace(/\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)|\[[^\]]*\]/g, '').trim());
  // `outer` is the compound around a :not()/:is()/:where() whose argument is this compound, so `.x:not(:has(.y))`
  // is anchored on `.x`.
  const visit = (complex, outer = '') => {
    let i = 0; let compoundStart = 0;
    const compoundEndFrom = (from) => {
      let end = from;
      while (end < complex.length && !/[\s>+~]/.test(complex[end])) end = complex[end] === '(' || complex[end] === '[' ? closeParen(complex, end) : end + 1;
      return end;
    };
    while (i < complex.length) {
      const ch = complex[i];
      if (ch === '[') { i = closeParen(complex, i); continue; }
      if (ch === '(') {
        const close = closeParen(complex, i);
        const inside = complex.slice(i + 1, close - 1);
        const isHas = complex.slice(Math.max(0, i - 4), i) === ':has';
        const compound = outer + complex.slice(compoundStart, i - (isHas ? 4 : 0)) + complex.slice(close, compoundEndFrom(close));
        if (isHas) {
          const anchor = stripPseudo(compound.replace(/:(?:is|where)\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/g, ' $1 '));
          if (!anchor || anchor === '*') reasons.push('no anchor');
          else if (BIG_CONTAINERS.test(anchor)) reasons.push(`anchored on ${anchor}`);
          for (const relative of splitTop(inside)) {
            const rel = relative.replace(/\s*([>+~])\s*/g, '$1').trim();
            if (!/^[>+~]/.test(rel)) { reasons.push(`descendant argument ${relative}`); continue; }
            let depth = 0;
            for (let j = 1; j < rel.length; j++) {
              const c = rel[j];
              if (c === '(' || c === '[') depth++; else if (c === ')' || c === ']') depth--;
              else if (c === ' ' && !depth) { reasons.push(`descendant argument ${relative}`); break; }
            }
            if (relative.includes(':has(')) visit(rel.replace(/^[>+~]/, ''));
            // `:has(> :where(.a > .b) > .c)` is a mistake: :where(.a > .b) matches one element (a .b), not a path.
            for (const group of rel.matchAll(/:(?:where|is)\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/g)) {
              if (splitTop(group[1]).some((inner) => /[\s>+~]/.test(inner.replace(/\((?:[^()]|\([^()]*\))*\)|\[[^\]]*\]/g, '').trim()))) reasons.push(`a path inside ${group[0]} matches one element, not a path: use one :where() per level`);
            }
          }
        } else if (inside.includes(':has(')) {
          for (const inner of splitTop(inside)) if (inner.includes(':has(')) visit(inner, singleCompound(inner) ? compound : '');
        }
        i = close; continue;
      }
      if (/[\s>+~]/.test(ch)) { compoundStart = i + 1; outer = ''; }
      i++;
    }
  };
  for (const complex of splitTop(selector)) if (complex.includes(':has(')) visit(complex);
  return [...new Set(reasons)].join('; ');
};

export const scan = () => {
  const broad = [];
  for (const file of files(path.join(repo, 'public'))) {
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes(':has(')) continue;
    const rel = path.relative(repo, file).split(path.sep).join('/');
    for (const rule of hasRules(text)) {
      for (const complex of splitTop(rule)) {
        if (!complex.includes(':has(')) continue;
        const reason = broadReason(complex);
        if (reason) broad.push({ file: rel, selector: complex, why: reason });
      }
    }
  }
  return broad;
};

const loadAllow = () => JSON.parse(fs.readFileSync(allowFile, 'utf8'));
const allowed = (allow, item) => allow.directories.some((d) => item.file.startsWith(d.path))
  || allow.rules.some((r) => r.file === item.file && r.selector === item.selector);

if (process.env.CSS_HAS_LIST) {
  const allow = loadAllow();
  for (const item of scan()) console.log(`${allowed(allow, item) ? 'allowed' : 'BROAD  '} ${item.file} :: ${item.selector}  [${item.why}]`);
}

test('the scanner tells a narrow :has() from a broad one', () => {
  assert.equal(broadReason('.card:has(> img)'), '');
  assert.equal(broadReason('.a:has(> .b > .c:not([hidden]))'), '');
  assert.equal(broadReason('label:has(+ input:checked)'), '');
  assert.equal(broadReason('.row:not(:has(> .x)) .y'), '');
  assert.match(broadReason('body:has(.dash-body)'), /anchored on body.*descendant/);
  assert.match(broadReason('.r-overlay:has(> .r-window-bar) .x'), /anchored on \.r-overlay/);
  assert.match(broadReason('#rOverlay .r-project-body:not(:has(.fm-project-content))'), /descendant argument/);
  assert.match(broadReason('.a :has(> .b)'), /no anchor/);
  assert.match(broadReason('.a:has(> .b .c)'), /descendant argument/);
  assert.match(broadReason('.a:has(>:where(.b>.c)>.d)'), /one :where\(\) per level/);
  assert.equal(broadReason('.a:has(>:where(.b)>:where(.c)>.d)'), '');
  assert.match(broadReason(':is(.a, .b):has(> .c)'), /^$/);
  assert.deepEqual(hasRules(`x.innerHTML = '<style>.a:has(.b){color:red}.c{}</style>'; el.querySelector('.d:has(> .e)');`), ['.a:has(.b)']);
  assert.deepEqual(hasRules('`\n  .a,\n  .b:has(> .c) .d {\n  color: red; }`'), ['.a, .b:has(> .c) .d']);
  assert.deepEqual(hasRules(`'.a:has(.b) ' + '.c{x}'`), [], 'a selector split across concatenated strings is not read');
  assert.deepEqual(hasRules('/* not body:has(.x), which is slow */\nfunction f(){}'), [], 'a :has() in a comment is not a rule');
  assert.deepEqual(hasRules('// a class, not :has(), which is slow\nfunction f(){}'), [], 'nor in a line comment');
});

test('no new broad :has() rules in public/**', () => {
  const allow = loadAllow();
  for (const entry of [...allow.directories, ...allow.rules]) assert.ok(entry.reason && entry.reason.length > 30 && !/not replaced yet/i.test(entry.reason), `allow-list entry needs a real reason: ${JSON.stringify(entry)}`);
  const broad = scan();
  const extra = broad.filter((item) => !allowed(allow, item));
  assert.deepEqual(extra.map((item) => `${item.file} :: ${item.selector}  [${item.why}]`), [],
    'Broad :has() rules make style recalculation slow on every page that loads them (GP-412d). Set a class or attribute from the JS that owns the state, or narrow the argument to `> child` / `+ sibling`; if it must stay, add it to tests/css-has-allowlist.json with the reason.');
  const stale = allow.rules.filter((r) => !broad.some((item) => item.file === r.file && item.selector === r.selector));
  assert.deepEqual(stale.map((r) => `${r.file} :: ${r.selector}`), [], 'these allow-list entries no longer match a rule: remove them from tests/css-has-allowlist.json');
});
