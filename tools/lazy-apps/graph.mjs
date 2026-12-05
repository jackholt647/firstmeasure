// Which browser files the portal page needs at start and which can wait until an app is opened
// (docs/architecture/lazy-apps.md). Used by tools/lazy-apps/report.mjs and tests/lazy-apps.test.mjs.
//
// The page's files talk to each other through globals (`window.FirstMateCrm = ...`) and through properties of a
// few shared namespaces (`Portal.modals = ...`). This reads every file, finds which file defines each of those
// names and which files mention them, and answers: if file A is not on the page, who would miss it?
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

export const publicRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public');
export const PAGE = 'portal/index.php';
export const MANIFEST = 'libraries/apps/firstmate-apps-manifest.js';
export const LAZY_FILES = 'libraries/app-runtime/lazy-files.json';

const read = (file) => { try { return fs.readFileSync(path.join(publicRoot, file), 'utf8'); } catch { return ''; } };

/** A script URL as written in the page or the manifest -> its path under public/. */
export function pagePath(src) {
  const clean = String(src).split(/[?#]/)[0];
  return clean.startsWith('/') ? clean.slice(1) : path.posix.normalize(`portal/${clean}`);
}

/** The page's own script tags for files of this site, in order. */
export function pageScripts(page = read(PAGE)) {
  return [...page.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/g)]
    .filter((match) => !/^https?:/.test(match[1]) && !page.slice(page.lastIndexOf('\n', match.index), match.index).includes('<!--'))
    .map((match) => ({ file: pagePath(match[1]), src: match[1], tag: match[0], line: page.slice(0, match.index).split('\n').length }));
}

/** Every app the manifest registers, with its files as paths under public/. */
export function manifestApps(source = read(MANIFEST)) {
  const apps = [];
  const base = `http://site.invalid/${MANIFEST}`;
  const window = { FirstMateEmbeddableApps: { registerManifest: (manifest) => apps.push(manifest), registerApp() {}, registerExtension() {} }, addEventListener() {}, location: { search: '', href: base } };
  vm.runInNewContext(source, { window, document: { currentScript: { src: base } }, URL, URLSearchParams, console, globalThis: {} });
  const fileOf = (url) => new URL(url, base).pathname.slice(1);
  return apps.map((app) => ({ ...app, files: [...(app.bundle ? [app.bundle] : []), ...(app.bundles || [])].map(fileOf) }));
}

// Namespaces several files add properties to. A property is then the unit: `Portal.modals` belongs to the file
// that assigns it, and a file that mentions `Portal.modals` needs that file.
export const SHARED_NAMESPACES = ['Portal', 'FirstMatePeople', 'FirstMateAppStudio', 'FirstMateSelectMenu'];
const GLOBAL_OWNERS = 'window|root|globalThis|global|self|scope|host|win|w|g';
const stripComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');

/** Names each file defines and names each file mentions. `sources` is { file: text }. */
export function scan(sources) {
  const defines = new Map();   // name -> Set(file)
  const add = (name, file) => { if (!defines.has(name)) defines.set(name, new Set()); defines.get(name).add(file); };
  const text = {};
  const assignment = '\\s*(\\|\\||\\?\\?)?=(?![=>])\\s*([^;\\n]{0,80})';
  // `Portal.modules = Portal.modules || {}` only makes sure a shared object exists; every file that adds to it does
  // the same, so it defines nothing a reader could miss.
  const onlyEnsures = (name, operator, value) => !!operator || new RegExp(`^(?:(?:${GLOBAL_OWNERS})\\.)?${name.replace(/[.$]/g, '\\$&')}\\s*(?:\\|\\||\\?\\?)`).test(value);
  for (const [file, raw] of Object.entries(sources)) {
    const source = text[file] = stripComments(raw);
    for (const match of source.matchAll(new RegExp(`\\b(?:${GLOBAL_OWNERS})\\.([A-Z][A-Za-z0-9_]{2,})${assignment}`, 'g'))) {
      if (!SHARED_NAMESPACES.includes(match[1]) && !onlyEnsures(match[1], match[2], match[3])) add(match[1], file);
    }
    for (const namespace of SHARED_NAMESPACES) {
      for (const match of source.matchAll(new RegExp(`\\b(${namespace}(?:\\.[A-Za-z_$][\\w$]*){1,2})${assignment}`, 'g'))) {
        if (!onlyEnsures(match[1], match[2], match[3])) add(match[1], file);
      }
    }
  }
  const mentions = {};
  for (const [file, source] of Object.entries(text)) {
    const found = new Set();
    const note = (name) => { if (defines.has(name) && !defines.get(name).has(file)) found.add(name); };
    for (const match of source.matchAll(/\b([A-Z][A-Za-z0-9_]{2,})\b/g)) note(match[1]);
    for (const namespace of SHARED_NAMESPACES) {
      for (const match of source.matchAll(new RegExp(`\\b${namespace}((?:\\s*\\??\\.\\s*[A-Za-z_$][\\w$]*){1,2})`, 'g'))) {
        const parts = match[1].split(/\s*\??\.\s*/).filter(Boolean);
        note(`${namespace}.${parts[0]}`);
        if (parts[1]) note(`${namespace}.${parts[0]}.${parts[1]}`);
      }
    }
    mentions[file] = [...found];
  }
  return { defines, mentions };
}

/** Everything about the page as it is in this checkout. */
export function survey() {
  const page = read(PAGE);
  const scripts = pageScripts(page);
  const apps = manifestApps();
  const lazy = JSON.parse(read(LAZY_FILES) || '{"files":{}}');
  const files = [...new Set([...scripts.map((script) => script.file), ...apps.flatMap((app) => app.files), ...Object.keys(lazy.files || {})])];
  const sources = Object.fromEntries(files.map((file) => [file, read(file)]));
  // The page's own inline code counts as one always-present file.
  sources['@page'] = page.replace(/<\?(?:php|=)[\s\S]*?\?>/g, ' ');
  return { page, scripts, apps, lazy, files, sources, ...scan(sources) };
}

/** file -> files it mentions something from (direct). */
export function needs(surveyed) {
  const { defines, mentions } = surveyed;
  const result = {};
  for (const [file, names] of Object.entries(mentions)) {
    const wanted = new Map();
    for (const name of names) for (const owner of defines.get(name)) if (owner !== file) { if (!wanted.has(owner)) wanted.set(owner, []); wanted.get(owner).push(name); }
    result[file] = wanted;
  }
  return result;
}

const ABOUT = 'Browser files the portal page does not load at start (docs/architecture/lazy-apps.md). "lazy", "routed" and "start" are kept by hand; "needs", "provides" and "files" are written by `node tools/lazy-apps/report.mjs --write`.';

/** The generated parts of lazy-files.json for this checkout, with the hand-kept parts as they are. */
export function plan(surveyed) {
  const stored = surveyed.lazy;
  // In the page's own order, which is the order they run in.
  const pageOrder = new Map(surveyed.scripts.map((script, at) => [script.file, at]));
  const lazy = [...(stored.lazy || [])].sort((a, b) => (pageOrder.get(a) ?? 1e9) - (pageOrder.get(b) ?? 1e9));
  const routed = stored.routed || {};
  const index = new Map(lazy.map((file, at) => [file, at]));
  const wanted = needs(surveyed);
  const result = {};
  const provides = {};
  for (const [file, names] of Object.entries(routed)) {
    for (const name of names) for (const owner of surveyed.defines.get(name) || []) if (index.has(owner)) provides[name] = owner;
  }
  for (const file of Object.keys(wanted).sort()) {
    const owners = [...wanted[file]]
      .filter(([owner, names]) => index.has(owner) && names.some((name) => !(routed[file] || []).includes(name)))
      .map(([owner]) => owner).sort((a, b) => index.get(a) - index.get(b));
    if (owners.length) result[file] = owners;
  }
  const files = [...new Set([...surveyed.apps.flatMap((app) => app.files), ...lazy])].sort();
  return { wanted, document: { about: ABOUT, lazy, routed, start: stored.start || {}, needs: result, provides: Object.fromEntries(Object.entries(provides).sort()), files } };
}

/** Every waiting file a list of files leads to, itself included, in the order the page used to load them. */
export function closure(files, document) {
  const index = new Map((document.lazy || []).map((file, at) => [file, at]));
  const seen = new Set();
  const visit = (file) => { if (seen.has(file)) return; seen.add(file); for (const needed of document.needs?.[file] || []) visit(needed); };
  files.forEach(visit);
  return [...seen].filter((file) => index.has(file)).sort((a, b) => index.get(a) - index.get(b));
}

/** What is wrong with lazy-files.json for this checkout: an empty list when nothing is. */
export function problems(surveyed) {
  const found = [];
  const { document, wanted } = plan(surveyed);
  const stored = surveyed.lazy;
  const lazy = new Set(document.lazy);
  const exists = (file) => fs.existsSync(path.join(publicRoot, file));
  // The page keeps a tag for every file, which says where it runs among the others; portal/lazy-files.php takes
  // the waiting ones out of what is sent.
  const tagged = new Set(surveyed.scripts.map((script) => script.file));
  const onPage = new Set([...tagged].filter((file) => !lazy.has(file)));
  // Apps whose tab the manifest declares before their code loads: the keys of its initialAppDefinitions.
  const manifestSource = read(MANIFEST);
  const definitionsAt = manifestSource.indexOf('const initialAppDefinitions = {');
  const definitionsBlock = definitionsAt < 0 ? '' : manifestSource.slice(definitionsAt, manifestSource.indexOf('\n  };', definitionsAt));
  const initialDefinitions = new Set([...definitionsBlock.matchAll(/^\s*['"]([^'"]+)['"]\s*:/gm)].map((match) => match[1]));
  for (const file of lazy) {
    if (!exists(file)) found.push(`${file}: listed as waiting but there is no such file.`);
    if (!tagged.has(file)) found.push(`${file}: listed as waiting but ${PAGE} has no script tag for it, so nothing says when it runs among the others. A file only an app loads needs no listing.`);
    if (stored.start?.[file]) found.push(`${file}: listed both as waiting and under "start".`);
    // A file that registers its own tab when it runs leaves no tab while it waits, unless the manifest declares the
    // tab's initial definition (GP-555: My Contacts and Scheduling disappeared).
    for (const match of (surveyed.sources[file] || '').matchAll(/\bregisterPortalApp\s*\?{0,1}\.?\s*\(\s*\{\s*id\s*:\s*['"]([^'"]+)['"]/g)) {
      if (!initialDefinitions.has(match[1])) found.push(`${file}: registers the ${match[1]} tab itself when it runs, and ${MANIFEST} has no initialAppDefinitions entry for it, so while the file waits the tab never appears. Take it off "lazy".`);
    }
  }
  for (const app of surveyed.apps) for (const file of app.files) if (!exists(file)) found.push(`${app.id}: declares ${file}, which does not exist.`);
  // Nothing at start may refer to something only a waiting file defines, except through the loader.
  for (const file of ['@page', ...onPage]) {
    for (const [owner, names] of wanted[file] || []) {
      if (!lazy.has(owner)) continue;
      const direct = names.filter((name) => !(document.routed[file] || []).includes(name) && ![...surveyed.defines.get(name)].some((other) => !lazy.has(other)));
      if (direct.length) found.push(`${file === '@page' ? PAGE : file}: loads at start and refers to ${direct.join(', ')}, which only ${owner} defines and that file waits. Load it through FirstMateEmbeddableApps.need() and list it under "routed", or take ${owner} off "lazy".`);
    }
  }
  for (const [file, names] of Object.entries(document.routed)) {
    const source = surveyed.sources[file === PAGE ? '@page' : file] || '';
    for (const name of names) {
      if (!new RegExp(`need\\(\\s*['"\`]${name.replace(/[.$]/g, '\\$&')}['"\`]`).test(source)) found.push(`${file}: "routed" says it reaches ${name} through the loader, but it never calls need('${name}').`);
      if (!document.provides[name]) found.push(`${file}: "routed" names ${name}, which no waiting file defines.`);
    }
  }
  // Something must lead to every waiting file, or it would never load.
  const reachable = new Set(closure([...surveyed.apps.flatMap((app) => app.files), ...Object.values(document.provides)], document));
  for (const file of lazy) if (!reachable.has(file)) found.push(`${file}: waits, but no app declares it or needs it and nothing asks the loader for it, so it would never load.`);
  for (const key of ['lazy', 'needs', 'provides', 'files']) {
    if (JSON.stringify(stored[key] || (key === 'files' || key === 'lazy' ? [] : {})) !== JSON.stringify(document[key])) found.push(`${LAZY_FILES}: "${key}" is out of date. Run: node tools/lazy-apps/report.mjs --write`);
  }
  return found;
}
