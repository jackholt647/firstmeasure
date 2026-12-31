// The forecast pieces, their settings page and their widget (libraries/platform-weather) on a page of their own: the real
// files, with a week of made-up days and a small stand-in for the server. For tests/weather-forecast-browser.test.mjs,
// and to look at the pieces: node tests/helpers/weather-forecast.mjs  -> output/weather-forecast/<size>-<theme>.png
import { mkdir, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const publicDir = new URL('../../../', import.meta.url);
const TYPES = { js: 'text/javascript', css: 'text/css', json: 'application/json' };
export const ORG = 'org_weather', NOW = '2027-01-02T10:20:00Z';
const START = Date.parse('2027-01-02T00:00:00Z'), DAY = 86400000, HOUR = 3600000;
export const date = (offset) => new Date(START + offset * DAY).toISOString().slice(0, 10);

const hours = (offset, wet) => Array.from({ length: 24 }, (_, hour) => ({
  at: new Date(START + offset * DAY + hour * HOUR).toISOString(), hour, temp_f: Math.round(60 + 11 * Math.sin((hour - 9) / 12 * Math.PI)),
  rain_chance: wet ? Math.max(0, 70 - Math.abs(hour - 14) * 11) : 0, gust_mph: 12 + hour % 9, condition: wet && Math.abs(hour - 14) < 4 ? 'rain' : 'partly_cloudy'
}));
const make = (offset, condition, high_f, low_f, rain_chance, rain_in, gust_mph, night, more = {}) => ({ date: date(offset), condition, high_f, low_f, rain_chance, rain_in, wind_mph: gust_mph && gust_mph - 8, gust_mph, night: { condition: 'clear', rain_chance: night }, alerts: [], limits: [], ...more });
const limit = (id, metric, value, reason) => ({ id, reason, metric, value });
export const DAYS = [
  make(0, 'rain', 71, 49, 70, 0.42, 21, 40, { hours: hours(0, true), limits: [limit('rain', 'rain_chance', 70, 'Rain 70%')], alerts: [{ id: 'a1', event: 'Wind Advisory', severity: 'Moderate', starts_at: `${date(0)}T00:00:00Z`, ends_at: `${date(1)}T18:00:00Z` }] }),
  make(1, 'partly_cloudy', 72, 51, 4, 0, 14, 8, { hours: hours(1, false) }),
  make(2, 'clear', 77, 55, 0, 0, 9, 2),
  make(3, 'storms', 73, 54, 64, 1.1, 38, 84, { limits: [limit('rain', 'rain_chance', 64, 'Rain 64%'), limit('wind', 'gust_mph', 38, 'Gusts 38 mph')] }),
  make(4, 'wind', 68, 50, 15, 0, 34, 84, { limits: [limit('wind', 'gust_mph', 34, 'Gusts 34 mph')] }),
  make(5, 'snow', 31, 19, 80, 0.3, 18, 20, { limits: [limit('cold', 'high_f', 31, 'High 31°')] }),
  make(6, 'cloudy', 60, 50, null, 0.12, 24, 35)
];
const given = (id, label, icon, metric, when, value, range) => ({ id, label, icon, metric, when, value, on: true, ...range, default: { on: true, value }, changed: false });
export const LIMITS = () => [
  given('rain', 'Rain', 'fa-cloud-rain', 'rain_chance', 'at_least', 50, { min: 5, max: 100, step: 5 }), given('wind', 'Wind gusts', 'fa-wind', 'gust_mph', 'at_least', 30, { min: 5, max: 120, step: 1 }),
  given('cold', 'Cold', 'fa-temperature-low', 'high_f', 'at_most', 40, { min: -40, max: 130, step: 1 }), given('heat', 'Heat', 'fa-temperature-high', 'high_f', 'at_least', 100, { min: -40, max: 130, step: 1 })
];

export const launch = () => chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });

export async function openPage(browser, { size = [1100, 900], dark = false, metric = false, on = true, can = true, reduced = false, scripts = ['platform-weather/weather.js', 'platform-weather/forecast.js'], answer } = {}){
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] }, deviceScaleFactor: 1.5, reducedMotion: reduced ? 'reduce' : 'no-preference', timezoneId: 'UTC', locale: 'en-US', hasTouch: size[0] < 500, isMobile: size[0] < 500 });
  const page = await context.newPage(), errors = [], asked = [], files = [], state = { limits: LIMITS(), saved: [], fail: '' };
  page.on('pageerror', (error) => errors.push(error.message));
  await page.clock.install({ time: new Date(NOW) });
  await page.exposeFunction('serverRead', () => ({ status: 'ready', value: { limits: state.limits } }));
  await page.exposeFunction('serverSave', (input) => {
    state.saved.push(input);
    if (state.fail) return { error: state.fail };
    state.limits = input.reset ? LIMITS() : state.limits.map((one) => { const next = { ...one, ...input.limits?.[one.id] }; return { ...next, changed: next.on !== one.default.on || next.value !== one.default.value }; });
    return { limits: state.limits };
  });
  await page.route('http://weather.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/v1/weather/')) { const body = route.request().postDataJSON(); asked.push(body); return route.fulfill({ json: { ok: true, ...(answer ? answer(body, asked.length) : { updated_at: NOW, attribution: '', places: body.places.map(({ id }) => ({ id, time_zone: 'UTC', days: DAYS })) }) } }); }
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-fm-theme="${dark ? 'dark' : 'light'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/portal/theme.css"><link rel="stylesheet" href="/libraries/settings-kit/kit.css"><style>:where(.fa-solid){display:inline-block;width:1em;height:1em}body{margin:0;padding:16px;font-family:Montserrat,Arial,sans-serif;background:var(--fm-page,var(--fm-surface-2,#f2f4f7));color:var(--fm-text)}.card{box-sizing:border-box;margin:0 0 14px;padding:12px 16px;border-radius:14px;background:var(--fm-surface,#fff)}</style></head><body></body></html>` });
    files.push(url.pathname);
    try { return await route.fulfill({ contentType: TYPES[url.pathname.split('.').pop()] || 'application/octet-stream', body: await readFile(new URL(`.${url.pathname}`, publicDir)) }); } catch { return route.fulfill({ status: 404, body: '' }); }
  });
  if (process.env.SHOTS) await page.route('https://cdnjs.cloudflare.com/**', (route) => route.continue());
  await page.goto('http://weather.test/');
  await page.evaluate(({ metric, on, can, org }) => {
    window.__APP = { userOrgId: org };
    window.Portal = { appFlags: { has: (app, feature) => app === 'weather' && feature === 'forecast' && on }, can: () => can, util: { mayUse: () => can } };
    window.PlatformLanguage = { text: (namespace, key, english, values) => values ? english.replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all) : english, context: () => ({ locale: 'en-US', measurement_system: metric ? 'metric' : 'imperial' }) };
    window.PlatformAPI = { publication: { read: () => serverRead(), invoke: async (_org, action, _target, input) => { window.lastAction = action; const answer = await serverSave(input); if (answer.error) throw new Error(answer.error); return { value: answer }; } } };
  }, { metric, on, can, org: ORG });
  for (const script of scripts) await page.addScriptTag({ url: `/libraries/${script}` });
  return { page, errors, asked, files, state, close: () => context.close() };
}
/** Puts a piece in a box of a width; the box's element is handed back by id. */
export const box = (page, id, width) => page.evaluate(({ id, width }) => { const host = document.createElement('div'); host.id = id; if (width) host.style.width = `${width}px`; document.body.append(host); }, { id, width });

async function pictures(){
  const out = new URL('../../../../output/weather-forecast/', import.meta.url), browser = await launch();
  await mkdir(out, { recursive: true });
  try {
    await Promise.all([['desktop', [1180, 900]], ['tablet', [820, 1100]], ['phone', [390, 844]]].flatMap(([name, size]) => [false, true].map(async (dark) => {
      const { page, errors, close } = await openPage(browser, { size, dark, scripts: ['platform-weather/weather.js', 'platform-weather/forecast.js', 'settings-kit/kit.js', 'platform-weather/settings.js'] });
      await page.addStyleTag({ url: 'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css' });
      await page.addStyleTag({ url: 'https://fonts.googleapis.com/css2?family=Montserrat:wght@400;500;600;700&display=swap' });
      await page.evaluate(({ days, org }) => {
        const W = window.FirstMateWeather, card = () => { const host = document.createElement('div'); host.className = 'card'; document.body.append(host); return host; };
        W.week(card(), days.filter((_, index) => index !== 2), { dates: days.map((one) => one.date) });
        W.day(card(), days[3], { density: 'row' });
        const full = card(); full.style.maxWidth = '420px'; W.day(full, days[0], { density: 'full', timeZone: 'UTC' });
        const list = card(); list.style.maxWidth = '560px'; W.days(list, days, { open: days[0].date, timeZone: 'UTC', attribution: 'Forecast: MET Norway (CC BY 4.0)' });
        const S = window.FirstMateSettingsKit.create({ id: 'scheduling', title: 'Scheduling', icon: 'fa-calendar' });
        W.settingsPage(S);
        const settings = card(); settings.id = 'settings'; settings.style.cssText = 'height:380px;padding:0;overflow:hidden';
        S.mount(settings, { orgId: org, section: 'weather' });
      }, { days: DAYS, org: ORG });
      await page.locator('[data-limit="heat"]').waitFor();
      await page.waitForTimeout(700);
      const chart = page.locator('.fmf-chart').first(), at = await chart.boundingBox();
      await page.mouse.move(at.x + at.width * 0.6, at.y + 30);
      await page.waitForTimeout(250);
      await page.screenshot({ path: new URL(`${name}-${dark ? 'dark' : 'light'}.png`, out).pathname, fullPage: true });
      if (errors.length) console.log(name, errors);
      await close();
    })));
  } finally { await browser.close(); }
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) await pictures();
