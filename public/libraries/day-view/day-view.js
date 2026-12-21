/* public/libraries/day-view/day-view.js
 * The schedule's day window (docs/architecture/dashboards.md "The day window"): one day drawn as a dashboard on the
 * one renderer (FirstMateDashboard), with platform widgets registered in libraries/platform-widgets/catalog.json:
 *
 *   schedule.day_timeline      everything on the day, tall, by time (the host supplies the items)
 *   schedule.day_availability  who is on and off that day; block, unblock, set availability for any target
 *   schedule.day_stats         the day's numbers (Sales by default; the host supplies the figures)
 *
 * The layout is the person's own (`dashboard_layouts["schedule.day"]` in /me/preferences), saved on every change.
 * An Agent button docks the shared assistant on the left inside the window with the day as its context.
 *
 *   FirstMateDayView.open({ orgId, date: 'YYYY-MM-DD', host: { items(date), openItem(item), stats(date),
 *                           statChoices() }, onClose, onDate(date) })
 */
(function () {
  'use strict';
  if (window.FirstMateDayView) return;
  // Scheduled work reads in the company's zone (platform-scheduling/company-time.js), as the calendar does.
  const Date = window.FirstMateCompanyTime?.Date || globalThis.Date;

  const NS = 'day-view';
  const T = (key, fallback, vars) => {
    const text = globalThis.PlatformLanguage?.text?.(NS, key, fallback) ?? fallback;
    return vars ? String(text).replace(/\{(\w+)\}/g, (_, name) => vars[name] ?? '') : text;
  };
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clean = (value) => String(value ?? '').trim();
  const LAYOUT_KEY = 'schedule.day';
  const DEFAULT_WIDGETS = () => [
    { id: 'timeline', kind: 'day_timeline', span: 7 },
    { id: 'availability', kind: 'day_availability', span: 5 },
    { id: 'stats', kind: 'day_stats', span: 12 }
  ];
  const KIND_WIDGET = { day_timeline: 'schedule.day_timeline', day_availability: 'schedule.day_availability', day_stats: 'schedule.day_stats' };

  const dateOf = (key) => { const [y, m, d] = String(key).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); };
  const keyOf = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const shift = (key, days) => { const date = dateOf(key); date.setDate(date.getDate() + days); return keyOf(date); };
  const locale = () => globalThis.PlatformLanguage?.formatLocale?.() || undefined;
  const fmtTime = (date) => date.toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });

  const css = `
    .fdv-back{position:fixed;inset:0;z-index:1200;background:rgba(15,23,42,.38);display:flex;align-items:stretch;justify-content:center;padding:24px}
    .fdv{--fdv-line:var(--fm-border,rgba(15,23,42,.1));--fdv-text:var(--fm-text,#101828);--fdv-muted:var(--fm-text-muted,#667085);--fdv-panel:var(--fm-surface,#fff);--fdv-soft:var(--fm-surface-muted,#f8fafc);
      width:min(1320px,100%);background:var(--fdv-soft);color:var(--fdv-text);border-radius:16px;box-shadow:0 24px 64px rgba(15,23,42,.28);display:flex;flex-direction:column;overflow:hidden;container-type:inline-size}
    .fdv-head{display:flex;align-items:center;gap:8px;padding:10px 12px 10px 16px;background:var(--fdv-panel);border-bottom:1px solid var(--fdv-line)}
    .fdv-title{flex:1 1 auto;min-width:0;font-size:17px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .fdv-title small{display:block;font-size:12px;font-weight:600;color:var(--fdv-muted)}
    .fdv-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:32px;min-width:32px;padding:0 10px;border:1px solid var(--fdv-line);border-radius:9px;background:var(--fdv-panel);color:var(--fdv-text);font:inherit;font-size:13px;font-weight:700;cursor:pointer}
    .fdv-btn:hover{background:var(--fdv-soft)}
    .fdv-btn:focus-visible{outline:2px solid var(--primary-readable,#d93025);outline-offset:1px}
    .fdv-btn.icon{padding:0;width:32px}
    .fdv-btn[aria-pressed=true]{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
    .fdv-nav{display:inline-flex;gap:4px}
    .fdv-body{flex:1 1 auto;min-height:0;display:flex}
    .fdv-main{flex:1 1 auto;min-width:0;min-height:0;overflow:auto;padding:0}
    .fdv-dash{min-height:100%}
    .fdv-dash>.fmd.fdv-dashboard{padding:12px}
    @container (max-width:640px){.fdv-btn .fdv-label{display:none}.fdv-title{font-size:15px}}
    @media (max-width:720px){.fdv-back{padding:0}.fdv{border-radius:0}}
    /* Timeline */
    .fdv-tl{height:100%;display:flex;flex-direction:column;min-height:0}
    .fdv-tl-all{flex:0 1 auto;max-height:45%;overflow:auto;display:flex;flex-direction:column;gap:4px;padding:0 0 8px;border-bottom:1px solid var(--fdv-line,rgba(15,23,42,.1));margin-bottom:6px}
    .fdv-tl-scroll{flex:1 1 auto;min-height:0;overflow:auto;position:relative}
    .fdv-tl-grid{position:relative;margin-left:52px}
    .fdv-tl-hour{position:absolute;left:-52px;right:0;border-top:1px solid var(--fm-border,rgba(15,23,42,.08));font-size:11px;color:var(--fm-text-muted,#667085)}
    .fdv-tl-hour span{display:inline-block;width:46px;text-align:right;transform:translateY(-50%);background:var(--fm-surface,#fff);padding-right:4px}
    .fdv-tl-item{position:absolute;box-sizing:border-box;display:flex;flex-direction:column;gap:1px;min-width:0;overflow:hidden;padding:4px 7px;border:0;border-left:3px solid var(--fdv-c,#2563eb);border-radius:7px;background:color-mix(in srgb,var(--fdv-c,#2563eb) 12%,var(--fm-surface,#fff));color:var(--fm-text,#101828);font:inherit;font-size:12px;text-align:left;cursor:pointer}
    .fdv-tl-item.flat{position:relative;inset:auto;width:100%;flex:none}
    .fdv-tl-item:hover,.fdv-tl-item:focus-visible{filter:brightness(.97);outline:2px solid color-mix(in srgb,var(--fdv-c,#2563eb) 45%,transparent);outline-offset:0}
    .fdv-tl-item strong{font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .fdv-tl-item small{color:var(--fm-text-muted,#667085);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .fdv-tl-now{position:absolute;left:-6px;right:0;border-top:2px solid var(--primary,#d93025);z-index:3;pointer-events:none}
    .fdv-tl-now:before{content:'';position:absolute;left:-4px;top:-5px;width:8px;height:8px;border-radius:50%;background:var(--primary,#d93025)}
    .fdv-empty{display:flex;align-items:center;justify-content:center;gap:8px;height:100%;min-height:80px;color:var(--fm-text-muted,#98a2b3);font-size:22px}
    /* Who's on */
    .fdv-av{display:flex;flex-direction:column;gap:6px;height:100%;min-height:0}
    .fdv-av-sum{display:flex;gap:6px;flex-wrap:wrap}
    .fdv-av-chip{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 9px;border:1px solid var(--fm-border,rgba(15,23,42,.1));border-radius:999px;background:var(--fm-surface,#fff);color:var(--fm-text,#344054);font:inherit;font-size:12px;font-weight:700;cursor:pointer}
    .fdv-av-chip[aria-pressed=true]{border-color:var(--fm-text,#101828)}
    .fdv-av-chip i{font-size:8px}
    .fdv-av-list{flex:1 1 auto;min-height:0;overflow:auto;display:flex;flex-direction:column}
    .fdv-av-row{display:grid;grid-template-columns:10px minmax(0,1fr) auto;align-items:center;gap:8px;padding:6px 2px;border-bottom:1px solid var(--fm-border,rgba(15,23,42,.06))}
    .fdv-av-row:last-child{border-bottom:0}
    .fdv-dot{width:8px;height:8px;border-radius:50%;background:#12b76a}
    .fdv-dot.partial{background:#f79009}.fdv-dot.off{background:#f04438}
    .fdv-av-who{min-width:0;display:flex;flex-direction:column;background:none;border:0;padding:0;text-align:left;font:inherit;color:inherit;cursor:pointer}
    .fdv-av-who strong{font-size:13px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .fdv-av-who small{font-size:11px;color:var(--fm-text-muted,#667085);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .fdv-av-who:hover strong{text-decoration:underline}
    .fdv-av-row .fdv-btn{height:28px;font-size:12px}
    .fdv-av-row .fdv-btn.is-blocked{border-color:color-mix(in srgb,#f04438 40%,transparent);color:#b42318}
    /* Block popover (drawn in the dashboard's layer, outside the window) */
    .fdv-pop{box-sizing:border-box;display:flex;flex-direction:column;gap:10px;padding:12px;border:1px solid var(--fm-border,rgba(15,23,42,.12));border-radius:12px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);box-shadow:0 12px 32px rgba(15,23,42,.18);font-size:13px}
    .fdv-pop-all{display:flex;align-items:center;gap:8px;font-weight:700;cursor:pointer}
    .fdv-pop-all input{width:16px;height:16px;margin:0;accent-color:var(--primary,#d93025)}
    .fdv-pop-times{display:grid;grid-template-columns:1fr 1fr;gap:8px}
    .fdv-pop-times label{display:flex;flex-direction:column;gap:4px;min-width:0;font-size:12px;font-weight:700;color:var(--fm-text-muted,#667085)}
    .fdv-pop-times input{box-sizing:border-box;width:100%;min-width:0;height:34px;padding:0 8px;border:1px solid var(--fm-border,rgba(15,23,42,.14));border-radius:8px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);font:inherit;font-size:13px}
    .fdv-pop-times input[aria-invalid=true]{border-color:#f04438}
    .fdv-pop-foot{display:flex;justify-content:flex-end;gap:6px}
    .fdv-pop .fdv-btn{display:inline-flex;align-items:center;justify-content:center;height:32px;padding:0 12px;border:1px solid var(--fm-border,rgba(15,23,42,.14));border-radius:9px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);font:inherit;font-size:13px;font-weight:700;cursor:pointer}
    .fdv-pop .fdv-btn.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
    .fdv-pop .fdv-btn:disabled{opacity:.5;cursor:default}
    .fdv-pop [data-remove]{margin-right:auto}
    /* Stats */
    .fdv-st{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px}
    .fdv-st-cell{display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--fm-border,rgba(15,23,42,.08));border-radius:10px;background:var(--fm-surface,#fff)}
    .fdv-st-cell i{width:30px;height:30px;display:grid;place-items:center;border-radius:9px;background:color-mix(in srgb,var(--primary,#d93025) 10%,transparent);color:var(--primary-readable,#d93025)}
    .fdv-st-cell strong{display:block;font-size:20px;font-weight:800;line-height:1.1}
    .fdv-st-cell small{font-size:12px;color:var(--fm-text-muted,#667085)}
  `;
  function ensureStyles() {
    if (document.getElementById('fm-day-view-css')) return;
    const style = document.createElement('style');
    style.id = 'fm-day-view-css';
    style.textContent = css;
    document.head.append(style);
  }

  // ── Platform widget renderers (catalog.json: schedule.day_*) ─────────────────────────────────────────────

  /** Lays out timed items in columns so overlapping ones sit side by side. */
  function columns(items) {
    const sorted = items.slice().sort((a, b) => a.start - b.start || b.end - a.end);
    const out = [];
    let cluster = [], clusterEnd = -Infinity;
    const flush = () => {
      const lanes = [];
      for (const item of cluster) {
        let lane = lanes.findIndex((end) => end <= item.start);
        if (lane < 0) { lane = lanes.length; lanes.push(0); }
        lanes[lane] = item.end;
        out.push({ item, lane });
      }
      for (const entry of out.slice(out.length - cluster.length)) entry.lanes = lanes.length;
      cluster = []; clusterEnd = -Infinity;
    };
    for (const item of sorted) {
      if (item.start >= clusterEnd && cluster.length) flush();
      cluster.push(item);
      clusterEnd = Math.max(clusterEnd, item.end);
    }
    if (cluster.length) flush();
    return out;
  }

  /**
   * Tells the host what the content can use and the least it needs, worked out from the content alone (never from
   * the height the widget was given or its scrollbars), and only when it changed.
   */
  function sizeReporter(context) {
    let last = '';
    return (preferred, min) => {
      const key = `${Math.ceil(preferred)}:${Math.ceil(min)}`;
      if (key === last) return;
      last = key;
      context.onSize?.({ preferred: Math.ceil(preferred), min: Math.ceil(min) });
    };
  }

  function renderTimeline(root, { config, context }) {
    let host = context.day || {};
    let date = clean(context.date || config.date);
    const HOUR = 52;
    let scrolled = false, drawn = null;
    let report = sizeReporter(context);
    const draw = () => {
      const day = dateOf(date), next = dateOf(shift(date, 1));
      const items = (typeof host.items === 'function' ? host.items(date) : []) || [];
      // A refresh that changed nothing on this day draws nothing (incremental-refresh.md).
      const signature = JSON.stringify(items.map((item) => [item.id, +new Date(item.start), +new Date(item.end), item.title, item.color, item.time, item.meta, !!item.allDay]));
      if (signature === drawn) return;
      drawn = signature;
      const allDay = [], timed = [];
      for (const item of items) {
        const start = item.start instanceof Date ? item.start : new Date(item.start);
        const end = item.end instanceof Date ? item.end : new Date(item.end || item.start);
        if (item.allDay || !(start >= day) || !(end <= next) || !Number.isFinite(start.getTime())) allDay.push(item);
        else timed.push({ ...item, start: start.getTime(), end: Math.max(end.getTime(), start.getTime() + 15 * 60000) });
      }
      if (!items.length) {
        root.innerHTML = `<div class="fdv-empty" role="img" aria-label="${esc(T('nothing', 'Nothing on this day'))}"><i class="fas fa-calendar-day" aria-hidden="true"></i></div>`;
        report(120, 120);
        return;
      }
      const hourOf = (ms) => (ms - day.getTime()) / 3600000;
      const first = Math.min(7, ...timed.map((item) => Math.floor(hourOf(item.start))));
      const last = Math.max(19, ...timed.map((item) => Math.ceil(hourOf(item.end))));
      const top = (ms) => (hourOf(ms) - first) * HOUR;
      const button = (item, style, flat) => `<button type="button" class="fdv-tl-item ${flat ? 'flat' : ''}" style="--fdv-c:${esc(item.color || '#2563eb')};${style}" data-fdv-item="${esc(item.id)}"><strong>${esc(item.title || T('untitled', 'Untitled'))}</strong>${item.time ? `<small>${esc(item.time)}</small>` : ''}${item.meta ? `<small>${esc(item.meta)}</small>` : ''}</button>`;
      const hours = [];
      for (let h = first; h <= last; h++) {
        const label = new Date(day.getTime() + h * 3600000);
        hours.push(`<div class="fdv-tl-hour" style="top:${(h - first) * HOUR}px"><span>${h < last ? esc(label.toLocaleTimeString(locale(), { hour: 'numeric' })) : ''}</span></div>`);
      }
      const placed = columns(timed).map(({ item, lane, lanes }) => button(item, `top:${top(item.start)}px;height:${Math.max(22, top(item.end) - top(item.start) - 2)}px;left:calc(${(lane / lanes) * 100}% + 2px);width:calc(${100 / lanes}% - 4px)`, false));
      const now = Date.now();
      const nowLine = now >= day.getTime() && now < next.getTime() ? `<div class="fdv-tl-now" style="top:${top(now)}px"></div>` : '';
      root.innerHTML = `<div class="fdv-tl">${allDay.length ? `<div class="fdv-tl-all">${allDay.map((item) => button(item, '', true)).join('')}</div>` : ''}<div class="fdv-tl-scroll"><div class="fdv-tl-grid" style="height:${(last - first) * HOUR}px">${hours.join('')}${placed.join('')}${nowLine}</div></div></div>`;
      root.querySelectorAll('[data-fdv-item]').forEach((node) => node.addEventListener('click', () => {
        const item = items.find((entry) => String(entry.id) === node.dataset.fdvItem);
        if (item) host.openItem?.(item);
      }));
      // The all-day list's own height (it does not depend on the widget's), then the hours.
      const allDayHeight = allDay.length ? (root.querySelector('.fdv-tl-all')?.scrollHeight || 0) + 6 : 0;
      report(allDayHeight + (last - first) * HOUR + 12, Math.min(allDayHeight, 130) + 4 * HOUR);
      if (!scrolled) {
        // The first draw shows the first timed item, once the widget has its height.
        const firstItem = timed.slice().sort((a, b) => a.start - b.start)[0];
        const scroller = root.querySelector('.fdv-tl-scroll');
        const place = (tries) => {
          if (!scroller?.isConnected || !firstItem) return;
          if (!scroller.clientHeight && tries > 0) { requestAnimationFrame(() => place(tries - 1)); return; }
          scrolled = true;
          scroller.scrollTop = Math.max(0, top(firstItem.start) - HOUR / 2);
        };
        requestAnimationFrame(() => place(30));
      }
    };
    draw();
    const off = host.subscribe?.(draw);
    return {
      // Another day in the same widget: drawn again in place, scrolled to that day's first item.
      refresh({ context: next } = {}) {
        const nextDate = clean(next?.date || config.date);
        if (next?.day) host = next.day;
        if (next?.onSize && next.onSize !== context.onSize) { context = next; report = sizeReporter(next); }
        if (nextDate === date) return draw();
        date = nextDate; drawn = null; scrolled = false;
        draw();
      },
      destroy() { off?.(); },
      serialize: () => ({})
    };
  }

  /**
   * Block one person for the day, all day or part of it: a popover on the button with All day, Start and End (the
   * shared time picker), and Remove for a block they already have.
   */
  let blockPop = null;
  function openBlock(anchor, { orgId, key, name, date, own }) {
    const A = window.FirstMateAvailability, D = window.FirstMateDashboard;
    blockPop?.close?.();
    const el = document.createElement('form');
    el.className = 'fdv-pop';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', `${T('block', 'Block')}: ${name}`);
    const allDay = own ? own.allDay : true;
    el.innerHTML = `<label class="fdv-pop-all"><input type="checkbox" data-all ${allDay ? 'checked' : ''}><span>${esc(T('block_all_day', 'All day'))}</span></label>
      <div class="fdv-pop-times">
        <label><span>${esc(T('block_start', 'Start'))}</span><input type="time" step="900" data-start value="${esc(own?.start || '')}"></label>
        <label><span>${esc(T('block_end', 'End'))}</span><input type="time" step="900" data-end value="${esc(own?.end || '')}"></label>
      </div>
      <div class="fdv-pop-foot">${own ? `<button type="button" class="fdv-btn" data-remove>${esc(T('block_remove', 'Remove'))}</button>` : ''}<button type="submit" class="fdv-btn primary" data-save>${esc(own ? T('block_save', 'Save') : T('block', 'Block'))}</button></div>`;
    const all = el.querySelector('[data-all]'), start = el.querySelector('[data-start]'), end = el.querySelector('[data-end]'), saveBtn = el.querySelector('[data-save]');
    const sync = () => {
      const bad = !all.checked && start.value && end.value && end.value <= start.value;
      saveBtn.disabled = bad || (!all.checked && !start.value && !end.value);
      end.setAttribute('aria-invalid', String(!!bad));
    };
    // A time means part of the day; All day clears the times.
    for (const input of [start, end]) input.addEventListener('input', () => { if (input.value) all.checked = false; sync(); });
    all.addEventListener('change', () => { if (all.checked) { start.value = ''; end.value = ''; } sync(); });
    sync();
    const busy = (on) => el.querySelectorAll('button,input').forEach((node) => { node.disabled = on; });
    el.addEventListener('submit', async (event) => {
      event.preventDefault();
      busy(true);
      try {
        await A.blockDay(orgId, key, date, { allDay: all.checked, start: all.checked ? '' : start.value, end: all.checked ? '' : end.value, id: own?.entry?.id || '', revision: own?.entry?.revision || 0 });
        handle.close();
      } catch (error) { busy(false); sync(); window.PlatformUI?.toast?.(error.message || T('save_failed', 'Not saved'), { tone: 'error' }); }
    });
    el.querySelector('[data-remove]')?.addEventListener('click', async () => {
      busy(true);
      try { await A.remove(orgId, own.entry.id); handle.close(); }
      catch (error) { busy(false); sync(); window.PlatformUI?.toast?.(error.message || T('save_failed', 'Not saved'), { tone: 'error' }); }
    });
    const handle = blockPop = D.popover(anchor, el, { width: 260, align: 'end', onClose: () => { if (blockPop === handle) blockPop = null; if (anchor.isConnected) anchor.focus(); } });
    (own && !own.allDay ? start : all).focus();
    return handle;
  }

  function renderAvailability(root, { config, context }) {
    const orgId = clean(context.target?.organizationId || context.orgId);
    let date = clean(context.date || config.date);
    let report = sizeReporter(context);
    const A = window.FirstMateAvailability;
    let filter = 'all', alive = true, busy = '';
    if (!A) { root.innerHTML = `<div class="fdv-empty"><i class="fas fa-user-clock" aria-hidden="true"></i></div>`; return {}; }
    const label = { on: T('on', 'On'), partial: T('partial', 'Part of the day'), off: T('off', 'Off') };
    const why = (row) => {
      if (row.status === 'on' && !row.hours_defined) return '';
      // Part of the day: the hours they are on.
      if (row.status === 'partial') return (row.available || []).map((entry) => `${fmtTime(new Date(entry.from))}–${fmtTime(new Date(entry.until))}`).join(', ');
      const blocks = (row.off || []).filter((entry) => entry.source === 'block');
      if (blocks.length) return blocks.map((entry) => entry.reason || A.categoryLabel?.(entry.category) || T('time_off', 'Time off')).filter(Boolean)[0] || '';
      const free = (row.available || []).map((entry) => `${fmtTime(new Date(entry.from))}–${fmtTime(new Date(entry.until))}`);
      return free.length ? free.join(', ') : T('not_working', 'Not working');
    };
    const draw = async () => {
      let value, blocks = new Map();
      const asked = date;
      try {
        value = await A.effective(orgId, { date });
        // Who has a block of their own on this day (the Block popover edits it).
        if (A.dayBlock) for (const row of value.rows || []) { const own = await A.dayBlock(orgId, row.assignee_id, date); if (own) blocks.set(row.assignee_id, own); }
      } catch (error) { if (alive && asked === date) root.innerHTML = `<div class="fdv-empty" title="${esc(error.message)}"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i></div>`; return; }
      if (!alive || asked !== date) return;
      const rows = (value.rows || []).filter((row) => row.kind !== 'resource_group');
      const counts = { on: 0, partial: 0, off: 0 };
      rows.forEach((row) => { counts[row.status] = (counts[row.status] || 0) + 1; });
      const shown = rows.filter((row) => filter === 'all' || row.status === filter)
        .sort((a, b) => ({ off: 0, partial: 1, on: 2 }[a.status] - { off: 0, partial: 1, on: 2 }[b.status]) || a.name.localeCompare(b.name));
      const chip = (id, text, count) => `<button type="button" class="fdv-av-chip" data-fdv-filter="${id}" aria-pressed="${filter === id}">${id === 'all' ? '' : `<i class="fas fa-circle" style="color:${{ on: '#12b76a', partial: '#f79009', off: '#f04438' }[id]}" aria-hidden="true"></i>`}${esc(text)} ${count}</button>`;
      const scroll = root.querySelector('.fdv-av-list')?.scrollTop || 0;
      root.innerHTML = `<div class="fdv-av">
        <div class="fdv-av-sum" role="group" aria-label="${esc(T('filter', 'Show'))}">${chip('all', T('everyone', 'Everyone'), rows.length)}${chip('on', label.on, counts.on)}${chip('partial', label.partial, counts.partial)}${chip('off', label.off, counts.off)}</div>
        <div class="fdv-av-list">${shown.map((row) => {
          const reason = why(row);
          const own = blocks.get(row.assignee_id);
          const action = own ? T('blocked', 'Blocked') : row.status === 'off' ? T('unblock', 'Unblock') : T('block', 'Block');
          return `<div class="fdv-av-row"><span class="fdv-dot ${esc(row.status)}" title="${esc(label[row.status] || '')}"></span>
            <button type="button" class="fdv-av-who" data-fdv-person="${esc(row.assignee_id)}" title="${esc(T('set_availability', 'Set availability'))}"><strong>${esc(row.name)}</strong>${reason ? `<small>${esc(reason)}</small>` : ''}</button>
            <button type="button" class="fdv-btn ${own ? 'is-blocked' : ''}" data-fdv-toggle="${esc(row.assignee_id)}" data-fdv-mode="${own ? 'edit' : row.status === 'off' ? 'unblock' : 'block'}" aria-haspopup="${own || row.status !== 'off' ? 'dialog' : 'false'}" ${busy === row.assignee_id ? 'disabled' : ''} aria-label="${esc(`${action}: ${row.name}`)}">${esc(action)}</button></div>`;
        }).join('') || `<div class="fdv-empty"><i class="fas fa-user-slash" aria-hidden="true"></i></div>`}</div></div>`;
      const list = root.querySelector('.fdv-av-list');
      if (list) list.scrollTop = scroll;
      // Rows have one height whatever the widget is given: the chips, then every row (at least four when compact).
      const head = root.querySelector('.fdv-av-sum')?.offsetHeight || 26;
      const rowHeight = root.querySelector('.fdv-av-row')?.offsetHeight || 41;
      report(head + 6 + Math.max(1, shown.length) * rowHeight + 2, head + 6 + Math.min(Math.max(1, shown.length), 4) * rowHeight + 2);
      root.querySelectorAll('[data-fdv-filter]').forEach((node) => node.addEventListener('click', () => { filter = node.dataset.fdvFilter; draw(); }));
      root.querySelectorAll('[data-fdv-person]').forEach((node) => node.addEventListener('click', () => {
        A.openWindow?.({ orgId, date, opener: node, target: { kind: 'assignee', id: node.dataset.fdvPerson } });
      }));
      root.querySelectorAll('[data-fdv-toggle]').forEach((node) => node.addEventListener('click', async () => {
        const key = node.dataset.fdvToggle, row = rows.find((candidate) => candidate.assignee_id === key);
        // Off for another reason (hours, a wider block): Unblock gives them the day.
        if (node.dataset.fdvMode === 'unblock' || !A.blockDay) {
          busy = key; node.disabled = true;
          try { await A.toggleDay(orgId, key, date); } catch (error) { window.PlatformUI?.toast?.(error.message || T('save_failed', 'Not saved'), { tone: 'error' }); }
          busy = '';
          return;
        }
        openBlock(node, { orgId, key, name: row?.name || '', date, own: blocks.get(key) || null });
      }));
    };
    const onChanged = (event) => { if (!event.detail?.orgId || event.detail.orgId === orgId) draw(); };
    window.addEventListener('fm:availability:changed', onChanged);
    draw();
    return {
      refresh({ context: next } = {}) {
        const nextDate = clean(next?.date || config.date);
        if (next?.onSize && next.onSize !== context.onSize) { context = next; report = sizeReporter(next); }
        if (nextDate !== date) { date = nextDate; const list = root.querySelector('.fdv-av-list'); if (list) list.scrollTop = 0; }
        return draw();
      },
      destroy() { alive = false; window.removeEventListener('fm:availability:changed', onChanged); },
      serialize: () => ({})
    };
  }

  function renderStats(root, { config, context }) {
    let host = context.day || {};
    let date = clean(context.date || config.date);
    let drawn = null;
    const draw = () => {
      const figures = host.stats?.(date);
      // The numbers chosen for this widget, else the ones the schedule itself shows.
      const all = figures?.defs || [];
      const chosen = Array.isArray(config.stats) ? config.stats.filter((id) => all.some((def) => def.id === id)) : [];
      const defs = chosen.length ? chosen.map((id) => all.find((def) => def.id === id)) : all.slice(0, 6);
      const signature = JSON.stringify(defs.map((def) => [def.id, def.label, def.icon, figures.format(def.id)]));
      if (signature === drawn) return;
      drawn = signature;
      if (!figures || !defs.length) { window.FirstMateDashboard?.placeholder ? window.FirstMateDashboard.placeholder(root, { icon: 'fa-chart-column', title: T('stats_none', 'No numbers for the schedule yet') }) : (root.innerHTML = `<div class="fdv-empty"><i class="fas fa-chart-column" aria-hidden="true"></i></div>`); return; }
      root.innerHTML = `<div class="fdv-st">${defs.map((def) => `<div class="fdv-st-cell"><i class="fas ${esc(def.icon || 'fa-chart-column')}" aria-hidden="true"></i><span><strong>${esc(figures.format(def.id))}</strong><small>${esc(def.label || def.id)}</small></span></div>`).join('')}</div>`;
    };
    draw();
    const off = host.subscribe?.(draw);
    return {
      refresh({ context: next } = {}) {
        if (next?.day) host = next.day;
        const nextDate = clean(next?.date || config.date);
        if (nextDate !== date) { date = nextDate; drawn = null; }
        draw();
      },
      destroy() { off?.(); },
      serialize: () => ({})
    };
  }

  let renderersAttached = false;
  function attachRenderers() {
    if (renderersAttached || !window.FirstMateWidgets?.attachRenderer) return !!renderersAttached;
    window.FirstMateWidgets.attachRenderer('schedule.day_timeline', '1', renderTimeline);
    window.FirstMateWidgets.attachRenderer('schedule.day_availability', '1', renderAvailability);
    window.FirstMateWidgets.attachRenderer('schedule.day_stats', '1', renderStats);
    renderersAttached = true;
    return true;
  }
  attachRenderers();

  // ── Dashboard kinds: each mounts its platform widget ─────────────────────────────────────────────────────

  // Kinds of the shared pool (platform-dashboard/pool.json, family "day"): each takes the dashboard's period and draws
  // its one day; the schedule's day window provides it, and its own loaded schedule as `day`.
  /** The one day a widget draws: its period when that is a single day ({ from, through } or a date). */
  function dayOf(ctx) {
    const period = ctx?.scope?.period;
    const from = clean(typeof period === 'string' ? period : period?.from), through = clean(typeof period === 'string' ? period : period?.through || period?.from);
    return /^\d{4}-\d{2}-\d{2}$/.test(from) && from === through ? from : '';
  }
  const orgOf = (ctx) => clean(ctx?.scope?.organization || ctx?.orgId);
  const oneDay = (widget, ctx) => (dayOf(ctx) ? null : { icon: 'fa-calendar-day', title: T('one_day', 'Shows one day') });
  const scheduleDay = (widget, ctx) => oneDay(widget, ctx) || (ctx?.day ? null : { icon: 'fa-calendar-day', title: T('schedule_only', "Shows the schedule's day") });
  let registered = false;
  function registerKinds() {
    const pool = window.FirstMateDashboard?.pool;
    if (registered || !pool?.register) return;
    registered = true;
    const mountWidget = (host, raw) => {
      const at = (c) => ({ ...c, orgId: orgOf(c), date: dayOf(c) });
      const ctx = at(raw);
      attachRenderers();
      // What the widget is (its kind and chosen numbers); the day is the host's and changes in place.
      const own = (c) => (c.kind === 'day_stats' && Array.isArray(c.options?.stats) && c.options.stats.length ? { stats: c.options.stats } : {});
      const reference = (c) => ({ id: KIND_WIDGET[c.kind], version: '1', target: { scope: 'organization', organizationId: c.orgId }, config: { date: c.date, ...own(c) } });
      let size = null, relayout = ctx.relayout;
      const onSize = (next) => { size = next; relayout?.(); };
      const widgetContext = (c) => ({ surface: 'dashboard', orgId: c.orgId, date: c.date, day: c.day, onSize, target: { scope: 'organization', organizationId: c.orgId } });
      // Growing kinds fill the row they are given; the numbers keep their natural height.
      if (ctx.kind !== 'day_stats') host.style.height = '100%';
      let ownKey = JSON.stringify(own(ctx)), date = ctx.date;
      let handle = window.FirstMateWidgets.mount(host, reference(ctx), widgetContext(ctx));
      return {
        update(rawNext) {
          const next = at(rawNext);
          relayout = next.relayout || relayout;
          const nextOwn = JSON.stringify(own(next));
          if (nextOwn !== ownKey) { ownKey = nextOwn; date = next.date; handle?.configure?.(reference(next).config); return; }
          if (next.date !== date) { date = next.date; }
          handle?.refresh?.(widgetContext(next));
        },
        preferredHeight: () => size?.preferred || 0,
        minHeight: () => size?.min || 0,
        destroy() { handle?.destroy?.(); handle = null; }
      };
    };
    pool.register('day_timeline', {
      title: () => T('timeline', 'The day'), icon: 'fa-timeline',
      description: () => T('timeline_desc', 'Everything on this day, by time'),
      span: 7, minSpan: 4, height: { grow: 2, min: 200 },
      key: (ctx) => String((ctx.day?.items?.(dayOf(ctx)) || []).length),
      unbound: scheduleDay,
      mount: mountWidget
    });
    pool.register('day_availability', {
      title: () => T('availability', "Who's on"), icon: 'fa-user-clock',
      description: () => T('availability_desc', 'Who is on and off, block and unblock'),
      span: 5, minSpan: 3, height: { grow: 1, min: 160 },
      menu: (widget, ctx) => [{ icon: 'fa-calendar-check', label: T('set_availability', 'Set availability'), run: (anchor) => window.FirstMateAvailability?.openWindow?.({ orgId: orgOf(ctx), date: dayOf(ctx), opener: anchor }) }],
      unbound: oneDay,
      mount: mountWidget
    });
    pool.register('day_stats', {
      title: () => T('stats', 'Numbers'), icon: 'fa-chart-column',
      description: () => T('stats_desc', "The day's numbers"),
      span: 12, minSpan: 3,
      settings: (widget, ctx) => ({ fields: [{ key: 'options.stats', type: 'list', label: T('show', 'Show'), choices: (ctx.day?.statChoices?.() || []).map((def) => ({ value: def.id, label: def.label || def.id })) }] }),
      unbound: (widget, ctx) => scheduleDay(widget, ctx) || ((ctx.day?.statChoices?.() || []).length ? null : { icon: 'fa-chart-column', title: T('stats_none', 'No numbers for the schedule yet') }),
      mount: mountWidget
    });
  }
  registerKinds();

  // ── Layout: the person's own, else the default ───────────────────────────────────────────────────────────

  let layoutCache = null;
  async function readLayout() {
    if (layoutCache) return layoutCache;
    try {
      const response = await window.PlatformAPI.preferences.get();
      const stored = (response?.preferences || response || {}).dashboard_layouts?.[LAYOUT_KEY];
      layoutCache = Array.isArray(stored?.widgets) && stored.widgets.length ? stored.widgets : DEFAULT_WIDGETS();
    } catch (_) { layoutCache = DEFAULT_WIDGETS(); }
    return layoutCache;
  }
  const SAVED_FIELDS = ['id', 'kind', 'span', 'style', 'minimized', 'title', 'options'];
  let saveTimer = null;
  function saveLayout(widgets) {
    layoutCache = widgets;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const list = widgets.map((widget) => Object.fromEntries(SAVED_FIELDS.filter((key) => widget[key] !== undefined && widget[key] !== null && widget[key] !== '').map((key) => [key, key === 'span' ? window.FirstMateDashboard.span(widget.span) : widget[key]])));
      window.PlatformAPI.preferences.patch({ dashboard_layouts: { [LAYOUT_KEY]: { widgets: list } } }).catch((error) => window.PlatformUI?.toast?.(error.message || T('save_failed', 'Not saved'), { tone: 'error' }));
    }, 400);
  }

  // ── The window ──────────────────────────────────────────────────────────────────────────────────────────

  let active = null;
  async function open({ orgId, date, host = {}, onClose, onDate, opener } = {}) {
    registerKinds();
    if (!orgId || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return null;
    if (active?.date === date && active.element.isConnected) return active;
    active?.close({ quiet: true });
    ensureStyles();
    if (!window.FirstMateDashboard || !window.FirstMateWidgets) return null;
    await window.FirstMateWidgets.ready?.catch?.(() => null);
    attachRenderers();
    let widgets = (await readLayout()).map((widget) => ({ ...widget }));
    let current = date;
    const back = document.createElement('div');
    back.className = 'fdv-back';
    back.innerHTML = `<section class="fdv" role="dialog" aria-modal="true">
      <header class="fdv-head">
        <div class="fdv-nav"><button type="button" class="fdv-btn icon" data-fdv="prev" aria-label="${esc(T('previous_day', 'Previous day'))}" title="${esc(T('previous_day', 'Previous day'))}"><i class="fas fa-chevron-left" aria-hidden="true"></i></button><button type="button" class="fdv-btn icon" data-fdv="next" aria-label="${esc(T('next_day', 'Next day'))}" title="${esc(T('next_day', 'Next day'))}"><i class="fas fa-chevron-right" aria-hidden="true"></i></button></div>
        <h2 class="fdv-title" data-fdv="title" tabindex="-1"></h2>
        <button type="button" class="fdv-btn" data-fdv="agent" aria-pressed="false"><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i><span class="fdv-label">${esc(T('agent', 'Agent'))}</span></button>
        <button type="button" class="fdv-btn" data-fdv="add"><i class="fas fa-plus" aria-hidden="true"></i><span class="fdv-label">${esc(T('add_widget', 'Widget'))}</span></button>
        <button type="button" class="fdv-btn icon" data-fdv="close" aria-label="${esc(T('close', 'Close'))}" title="${esc(T('close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button>
      </header>
      <div class="fdv-body" data-fdv="body"><div class="fdv-main" data-fdv="main"><div class="fdv-dash" data-fdv="dash"></div></div></div>
    </section>`;
    const $ = (name) => back.querySelector(`[data-fdv="${name}"]`);
    const dialog = back.querySelector('.fdv');
    const setTitle = () => {
      const day = dateOf(current);
      const today = keyOf(new Date());
      const rel = current === today ? T('today', 'Today') : current === shift(today, 1) ? T('tomorrow', 'Tomorrow') : current === shift(today, -1) ? T('yesterday', 'Yesterday') : '';
      $('title').innerHTML = `${esc(day.toLocaleDateString(locale(), { weekday: 'long', month: 'long', day: 'numeric', year: day.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }))}${rel ? `<small>${esc(rel)}</small>` : ''}`;
      dialog.setAttribute('aria-label', day.toLocaleDateString(locale(), { weekday: 'long', month: 'long', day: 'numeric' }));
    };
    setTitle();
    document.body.append(back);

    const dash = window.FirstMateDashboard.mount($('dash'), {
      widgets: () => widgets,
      // The day (a period of one day) is the scope this dashboard gives its widgets; the picker offers what takes it.
      host: 'schedule_day', scope: () => ({ organization: orgId, period: { from: current, through: current } }),
      onChange(next) { widgets = next.map((widget) => ({ ...widget })); saveLayout(widgets); dash.update(); },
      context: () => ({ orgId, date: current, day: host }),
      frame: () => $('main'),
      L: (key, fallback, vars) => T(`dash_${key}`, fallback, vars),
      max: 12,
      className: 'fdv-dashboard'
    });

    // The assistant, docked on the left inside the window, with the day as its context.
    let workspace = null, chatOpen = false;
    const assistantAllowed = () => {
      const capabilities = window.Portal?.capabilities || window.PlatformAPI?.capabilities;
      return typeof window.PlatformAssistant?.workspace === 'function' && (!capabilities?.current?.() || capabilities.can?.('apps.assistant') === true);
    };
    if (!assistantAllowed()) $('agent').remove();
    const setAgent = (on) => {
      chatOpen = !!on;
      $('agent')?.setAttribute('aria-pressed', String(chatOpen));
      if (chatOpen && !workspace) {
        workspace = window.PlatformAssistant.workspace($('body'), { side: 'left', content: $('main'), chatWidth: 30, widthKey: 'schedule-day', className: 'fdv-ws', label: T('agent', 'Agent') });
        workspace.mount({ orgId, conversations: false, intro: true, getContext: () => ({ surface: 'schedule_day', date: current, detail: `The schedule's day window for ${current}.` }) });
      }
      workspace?.setChatHidden(!chatOpen);
      workspace?.showChat?.(chatOpen);
      requestAnimationFrame(() => dash.relayout?.());
    };
    $('agent')?.addEventListener('click', () => setAgent(!chatOpen));
    $('add').addEventListener('click', () => dash.openLibrary({}));
    const go = (days) => {
      current = shift(current, days);
      setTitle();
      dash.update();
      onDate?.(current);
    };
    $('prev').addEventListener('click', () => go(-1));
    $('next').addEventListener('click', () => go(1));

    let modalHandle = null;
    const close = ({ quiet = false } = {}) => {
      if (!back.isConnected) return;
      modalHandle?.unregister?.();
      try { workspace?.surface?.destroy?.(); } catch (_) {}
      dash.destroy();
      lift.remove();
      back.remove();
      if (active?.element === back) active = null;
      if (!quiet) { onClose?.(current); if (opener?.isConnected) opener.focus({ preventScroll: true }); }
    };
    $('close').addEventListener('click', () => close());
    modalHandle = window.Portal?.modals?.register?.(back, { id: 'schedule-day-view', closeOnEscape: true, closeOnBackdrop: true, onClose: () => close() }) || null;
    if (!modalHandle) {
      back.addEventListener('mousedown', (event) => { if (event.target === back) close(); });
      back.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('.fmd-layer *')) close(); });
    }
    // The dashboard's menus, panels and library are drawn in its own layer, which sits below full-screen windows;
    // while this window is open that layer is lifted just above it.
    const lift = document.createElement('style');
    const z = Number(getComputedStyle(back).zIndex) || 1200;
    lift.textContent = `.fmd-scrim{z-index:${z + 1}!important}.fmd-lib{z-index:${z + 2}!important}.fmd-layer{z-index:${z + 3}!important}`;
    document.head.append(lift);
    $('title').focus({ preventScroll: true });
    active = { date: current, element: back, close, dashboard: dash, get current() { return current; }, refresh: () => dash.update(), setAgent };
    return active;
  }

  window.FirstMateDayView = {
    open,
    close: () => active?.close(),
    active: () => active,
    defaults: DEFAULT_WIDGETS,
    attachRenderers,
    renderers: { timeline: renderTimeline, availability: renderAvailability, stats: renderStats }
  };
})();
