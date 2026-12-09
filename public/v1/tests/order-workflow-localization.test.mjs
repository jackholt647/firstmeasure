// FM-656: the Full Exterior order workflow stayed in English for a German user. Its copy went through
// PlatformLanguage, but with hand-named keys (ext_record_a_video_walkaround, ext_desk_drop_videos, ...) that were
// never added to the catalog source or the language packs, so every locale fell back to the English in the call,
// and a few strings ("Review 2 videos", "Structure 1 · Video walkaround") were never wrapped at all.
// Every key the order workflow names must ship with a catalog entry and a translation in every installed pack.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../../..');
const read = (relative) => readFileSync(path.join(root, relative), 'utf8');
const localization = 'public/v1/platform/localization';
const source = JSON.parse(read(`${localization}/catalog-source.json`));
const packs = Object.fromEntries(JSON.parse(read(`${localization}/languages.json`)).packs
  .map((pack) => pack.code).filter((code) => !['en-US', 'en-GB'].includes(code))
  .map((code) => [code, JSON.parse(read(`${localization}/packs/${code}.json`))]));
const catalogs = 'public/libraries/platform-language/catalogs';
const manifest = JSON.parse(read(`${catalogs}/manifest.json`));
const compiled = (namespace) => JSON.parse(read(`${catalogs}/${manifest.namespaces[namespace]}`)).namespaces[namespace];

const orderFiles = [
  'public/libraries/apps/firstmeasure/order/app.js',
  'public/libraries/apps/firstmeasure/order/exteriors.js',
];
// The project window that hosts the order (Full Exterior sample, Holiday Lights add-on, order permission notice,
// the details tray's "Measurements"), and the report status it shows once the order is placed (FM-656 reopen:
// "Full Exterior Report Processing" and the delivery labels stayed English).
const hostFiles = ['public/libraries/apps/project-request/app.js', 'public/libraries/apps/measurements/project.js'];
const call = /PlatformLanguage\??\.(?:htmlText|text)\(\s*(["'])([\w-]+)\1\s*,\s*(["'])(\w+)\3\s*,\s*(["'`])((?:\\.|(?!\5).)*)\5/g;
const message = (entry) => typeof entry === 'string' ? entry : entry?.message;
const unescape = (literal) => literal.replace(/\\(.)/g, (_, char) => ({n: '\n', t: '\t'})[char] ?? char);

// project-request's details tray names its keys through a helper: detailsTrayText('details_tray_measurements', ...).
const trayCall = /detailsTrayText\(\s*'(\w+)'\s*,\s*'((?:\\.|[^'])*)'/g;

function keysIn(relative) {
  const code = read(relative);
  return [...code.matchAll(call)].map(([, , namespace, , key, quote, fallback]) => ({
    relative, namespace, key,
    // A template fallback (`Structure ${v0}`) names its values its own way; only a literal must match the catalog.
    english: quote === '`' ? null : unescape(fallback),
  })).concat([...code.matchAll(trayCall)].map(([, key, fallback]) => ({
    relative, namespace: 'project-request', key, english: unescape(fallback),
  })));
}

test('every key the order workflow names is catalogued and translated in every pack', () => {
  const found = [...orderFiles, ...hostFiles].flatMap(keysIn);
  assert.ok(found.length > 600, `only ${found.length} PlatformLanguage calls found`);
  for (const key of ['ext_record_a_video_walkaround', 'ext_skip_video_upload', 'ext_loop_upload_lead', 'ext_desk_video_lead',
    'ext_desk_drop_videos', 'ext_review_video_count', 'exteriors_under_6h_label', 'hl_order_body', 'order_reports_denied_title',
    'full_exterior_report_processing', 'full_exterior_report_pending', 'exteriors_standard_label', 'details_tray_measurements']) {
    assert.ok(found.some((entry) => entry.key === key), `the order workflow no longer names ${key}`);
  }
  const problems = [];
  for (const {relative, namespace, key, english} of found) {
    const id = `${namespace}.${key}`, entry = source[namespace]?.[key];
    if (entry === undefined) { problems.push(`${id} (${relative}) is missing from catalog-source.json`); continue; }
    if (english !== null && message(entry) !== english) problems.push(`${id}: catalog English ${JSON.stringify(message(entry))} differs from the call's ${JSON.stringify(english)}`);
    // A message with {placeholders} is an ICU object, or the raw braces show once the catalog loads (FM-603).
    if (typeof entry === 'string' && /\{\w+[,}]/.test(entry)) problems.push(`${id}: has placeholders but is not stored as {message, format: 'icu'}`);
    for (const [locale, pack] of Object.entries(packs)) {
      const translated = pack[namespace]?.[key];
      if (!message(translated)) problems.push(`${id} (${relative}) has no ${locale} translation in packs/${locale}.json`);
      else if (typeof translated !== typeof entry) problems.push(`${locale}.${id}: plain/ICU form differs from the source`);
    }
  }
  assert.deepEqual(problems, []);
});

test('no order workflow copy is left as bare English', () => {
  for (const relative of orderFiles) {
    // Drop the calls and their `?? fallback` copies; what is left must not carry the order copy in English.
    const code = read(relative).split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n')
      .replace(call, 'PL(').replace(/\?\?\s*(["'`])((?:\\.|(?!\1).)*)\1/g, '?? X');
    for (const english of ['Structure ${', 'Video walkaround', '>Review ${', 'No photos yet', 'Please wait…', 'Continue to capture',
      'Order Full Exterior', '>Full loop<', '>REC<', ' segment${', 'Order Measurements<', 'data-fm-tooltip="Dictate"']) {
      assert.ok(!code.includes(english), `${relative} shows "${english}" without PlatformLanguage`);
    }
  }
});

test('the generated firstmeasure catalog carries the German order workflow', () => {
  const german = compiled('firstmeasure')['de-DE'];
  assert.equal(german.ext_record_a_video_walkaround, 'Video-Rundgang aufnehmen');
  assert.equal(german.ext_desk_upload_video_walkaround, 'Video-Rundgang hochladen');
  assert.equal(german.ext_skip_video_upload, 'Video-Upload überspringen');
  assert.equal(german.ext_desk_drop_videos, 'Videos hierher ziehen');
});

// FM-656 reopen: the desk walkaround tips stayed English for de-DE although their keys were translated, because they
// were a constant built when exteriors.js loaded, before the firstmeasure catalog had arrived. Copy is looked up when
// it is drawn: loading an order script must not ask PlatformLanguage for anything.
test('loading the order scripts looks up no copy', async () => {
  const vm = await import('node:vm');
  const lookups = [];
  const anything = new Proxy(function () {}, {
    get: (target, key) => key === Symbol.toPrimitive ? () => '' : anything,
    apply: () => anything,
    construct: () => anything,
  });
  // The app's own registration (title, label) is read by the app runtime when it registers, however it is written.
  const registration = new Set(['m_83a10fdb954ac4', 'm_ff3aa02a7ffc8f']);
  const record = (kind) => (namespace, key, fallback) => {
    if (!registration.has(key)) lookups.push(`${kind}(${namespace}, ${key})`);
    return fallback;
  };
  const PlatformLanguage = {text: record('text'), htmlText: record('htmlText')};
  for (const relative of orderFiles) {
    const window = {Portal: anything, FirstMateEmbeddableApps: anything, PlatformCommerce: anything, PlatformLanguage};
    const sandbox = vm.createContext({...window, window, document: anything, navigator: anything, matchMedia: anything,
      setTimeout: () => 0, clearTimeout: () => {}, console});
    lookups.length = 0;
    vm.runInContext(read(relative), sandbox, {filename: relative});
    assert.deepEqual(lookups, [], `${relative} looks up copy while it loads; build it in the function that draws it`);
  }
});

test('the file-drag check compares the DataTransfer type, not translated copy', () => {
  const code = read('public/libraries/apps/firstmeasure/order/exteriors.js');
  assert.doesNotMatch(code, /types[^;]*\.includes\(\(globalThis\.PlatformLanguage/);
  assert.match(code, /const isFileDrag=e=>Array\.from\(e\.dataTransfer\?\.types\|\|\[\]\)\.includes\('Files'\)/);
});

// The exterior quote's option labels are English from the server; the report status draws them by key.
test('the placed order draws its Full Exterior delivery in the person\'s language', () => {
  const code = read('public/libraries/apps/measurements/project.js');
  assert.match(code, /function exteriorDeliveryLabel\(key, fallback = ''\)/);
  assert.match(code, /const delivery = exterior \? exteriorDeliveryLabel\(reportOrderExpediteKey\(\)/);
  assert.match(code, /option\.exterior \? exteriorDeliveryLabel\(option\.key, option\.label\)/);
  const german = compiled('measurements')['de-DE'];
  assert.equal(german.full_exterior_report_processing, packs['de-DE'].measurements.full_exterior_report_processing);
  assert.equal(compiled('project-request')['de-DE'].details_tray_measurements, 'Messungen');
});
