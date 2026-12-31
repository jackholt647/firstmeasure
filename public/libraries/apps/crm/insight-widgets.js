/* public/libraries/apps/crm/insight-widgets.js
 *
 * The CRM's insight widgets (docs/architecture/crm-overview.md, "Insight widgets"): needs attention, where leads come
 * from, the lead funnel and workload, for any dashboard. Each draws one answer of `POST /v1/crm/organizations/:id/insights`
 * (crm/insights.ts), which does all the counting; the assistant's figures are the same read. A number opens the rows
 * behind it (`pick`), and what is done to a row goes through the shared list actions, booking and confirmations.
 */
(function(){
  'use strict';
  const overview = window.FirstMateCrmOverview, pool = window.FirstMateDashboard?.pool;
  if (!overview?.withViewSetting || !pool) return;
  const { L, withViewSetting } = overview;
  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const T = (key, fallback) => () => L(key, fallback);
  const term = (key, fallback) => (key && globalThis.PlatformTerminology?.get?.(key, fallback)) || fallback;
  const num = (v) => (Number(v) || 0).toLocaleString();
  const pct = (v) => `${Math.round(v * 100)}%`;
  const money = (cents, short) => (Number(cents || 0) / 100).toLocaleString(undefined, { style:'currency', currency:'USD', ...(short && Math.abs(cents) >= 1_000_000 ? { notation:'compact', maximumFractionDigits:1 } : { minimumFractionDigits:0, maximumFractionDigits: cents % 100 ? 2 : 0 }) });
  const initials = (name) => text(name).split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase() || '?';
  const toast = (message, ok = true) => window.PlatformUI?.toast ? window.PlatformUI.toast(message, '', ok) : window.FirstMateListActions?.ui?.toast?.(message, ok);
  const api = () => window.PlatformAPI?.crm;
  const calm = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const dayWords = (day, options) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, options);
  function when(value){
    const at = new Date(value); if (!Number.isFinite(at.getTime())) return '';
    const days = Math.round((new Date(at).setHours(12, 0, 0, 0) - new Date().setHours(12, 0, 0, 0)) / 86400000), time = at.toLocaleTimeString(undefined, { hour:'numeric', minute:'2-digit' });
    const day = days === 0 ? L('today', 'Today') : days === 1 ? L('tomorrow', 'Tomorrow') : at.toLocaleDateString(undefined, Math.abs(days) < 7 ? { weekday:'short' } : { month:'short', day:'numeric' });
    return `${day} ${time}`;
  }
  const daysWords = (n) => n === 1 ? L('in_day', '1 day') : L('in_days', '{n} days', { n });

  // ---- Choices --------------------------------------------------------------------------------------------------------
  const PERIODS = [['this_week', T('period_this_week', 'This week')], ['this_month', T('this_month', 'This month')], ['last_30_days', T('last_30', 'Last 30 days')], ['last_90_days', T('last_90', 'Last 90 days')], ['this_quarter', T('this_quarter', 'This quarter')], ['this_year', T('this_year', 'This year')], ['last_12_months', T('last_12_months', 'Last 12 months')], ['all_time', T('all_time', 'All time')]];
  const WEEKS = [['today', T('today', 'Today')], ['this_week', T('period_this_week', 'This week')], ['next_week', T('period_next_week', 'Next week')]];
  const FUNNEL_GROUPS = [['none', T('everyone', 'Everyone')], ['source', () => term('crm.source', L('source', 'Source'))], ['person', T('person', 'Person')], ['scope', T('scope', 'Scope')], ['month', T('month', 'Month')]];
  const WHO = [['person', T('people', 'People')], ['crew', T('crews', 'Crews')]];
  /** Every choice of a widget, in its settings and as a quiet button in its header. */
  const CHOICES = {
    lead_sources: [{ key:'period', label: T('period', 'Period'), of: PERIODS, first:'last_90_days' }],
    lead_funnel: [{ key:'group', label: T('grouped_by', 'Grouped by'), of: FUNNEL_GROUPS, first:'none' }, { key:'period', label: T('period', 'Period'), of: PERIODS, first:'last_90_days' }],
    workload: [{ key:'group', label: T('ov_in_show', 'Show'), of: WHO, first:'person' }, { key:'period', label: T('period', 'Period'), of: WEEKS, first:'this_week' }]
  };
  const hostPeriod = (ctx) => obj(ctx?.hostScope).period;
  const chosen = (ctx, choice) => text(obj(ctx.options)[choice.key]) || choice.first;
  /** The period is the dashboard's where it has one; the widget's own setting is over it. */
  const settingsOf = (kind) => withViewSetting((widget, ctx) => arr(CHOICES[kind]).map((c) => ({
    key:`options.${c.key}`, type:'select', label:c.label, default: c.key === 'period' && hostPeriod(ctx) ? '' : c.first,
    options:[...(c.key === 'period' && hostPeriod(ctx) ? [{ value:'', label: T('ov_in_dashboard_period', 'The dashboard’s') }] : []), ...c.of.map(([value, label]) => ({ value, label }))]
  })));

  // ---- One read, shared by whoever asks the same --------------------------------------------------------------------
  const inFlight = new Map();
  function read(orgId, body){
    const key = JSON.stringify([orgId, body]);
    if (!inFlight.has(key)) inFlight.set(key, Promise.resolve(api().insight(orgId, body)).finally(() => inFlight.delete(key)));
    return inFlight.get(key);
  }
  /** What a widget asks: the view it is on as it is filtered right now, or the view it names, or every lead. */
  function request(kind, ctx){
    const scope = obj(ctx.scope), live = ctx.view && ctx.scopeFrom?.crm_view !== 'own', body = { insight: kind };
    if (live) {
      if (text(ctx.view.id)) body.view_id = text(ctx.view.id);
      body.collection = text(ctx.view.collection);
      // `filter` is the whole of it: the view's own and what is tapped over it.
      body.definition = { filter: ctx.filter || obj(ctx.view.definition).filter || { match:'all', rules:[] }, segments:[], segment:'' };
      if (text(ctx.search)) body.search = text(ctx.search);
    } else if (text(scope.crm_view)) body.view_id = text(scope.crm_view);
    for (const choice of arr(CHOICES[kind])) {
      if (choice.key === 'period') body.period = scope.period || choice.first;
      else body[choice.key] = chosen(ctx, choice);
    }
    return body;
  }

  // ---- Popovers -------------------------------------------------------------------------------------------------------
  const boardOf = (el) => el.closest('.fmd') || document.body;
  const narrow = (el) => boardOf(el).clientWidth <= 480;
  function pop(anchor, el, options = {}){
    anchor.setAttribute('aria-expanded', 'true');
    return window.FirstMateDashboard.popover(anchor, el, { placement:'below', align:'start', leave:true, tray: () => narrow(anchor), scroll:'follow', ...options, onClose: (why) => { anchor.removeAttribute('aria-expanded'); options.onClose?.(why); } });
  }
  function choose(anchor, choice, ctx){
    const el = document.createElement('div'), now = chosen(ctx, choice);
    el.className = 'fmd-pop fmd-menu crm-in-menu'; el.setAttribute('role', 'menu'); el.setAttribute('aria-label', choice.label());
    el.innerHTML = choice.of.map(([value, label]) => `<button type="button" class="fmd-item" role="menuitemradio" aria-checked="${value === now}" data-value="${value}"><i class="fas ${value === now ? 'fa-check' : 'fa-circle fmd-blank'}" aria-hidden="true"></i><span>${esc(label())}</span></button>`).join('');
    const handle = pop(anchor, el, { align:'end' });
    el.querySelector('[aria-checked="true"]')?.focus({ preventScroll:true });
    el.addEventListener('click', (event) => {
      const b = event.target.closest('[data-value]'); if (!b) return;
      handle.close(); anchor.focus({ preventScroll:true });
      if (b.dataset.value !== now) ctx.change({ options: { ...obj(ctx.options), [choice.key]: b.dataset.value } });
    });
  }

  // ---- A row, wherever it is listed ----------------------------------------------------------------------------------
  function openRow(ctx, row){
    if (ctx.openRecord) return ctx.openRecord(row);
    if (text(row.project_id)) return window.FirstMateCrmLayouts?.openProject({ id: text(row.project_id), title: text(row.project_title || row.title), address: text(row.address) });
    if (text(row.contact_id)) window.Portal?.modules?.contacts?.open?.({ id: text(row.contact_id), name: text(row.contact_name) });
  }
  const nameOf = (row) => text(row.contact_name) || text(row.title) || text(row.address) || L('no_name', 'No name');
  const whatOf = (row) => [row.project_title, row.title, row.address].map(text).filter((v, i, all) => v && v !== nameOf(row) && all.indexOf(v) === i)[0] || '';
  const listRow = (row, right = '') => `<button type="button" class="crm-in-row" data-rec="${esc(row.id)}"><span class="crm-in-who"><b>${esc(nameOf(row))}</b>${whatOf(row) ? `<small>${esc(whatOf(row))}</small>` : ''}</span>${right ? `<span class="crm-in-side">${right}</span>` : ''}</button>`;
  /** What to say at the right of a listed row: when it is, else what it is worth, else where it stands. */
  const sideOf = (row) => row.at ? esc(when(row.at)) : Number(row.value_cents) ? esc(money(row.value_cents, true)) : esc(text(row.stage_title));
  const skeleton = (n = 4) => `<div class="crm-in-skel" aria-hidden="true">${'<i></i>'.repeat(n)}</div>`;

  /** The rows behind a number. `collection`: what they are, for "Open as a view" (the CRM only). */
  function showRows(anchor, ctx, kind, pick, title, collection){
    const el = document.createElement('div');
    el.className = 'fmd-pop crm-in crm-in-list'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', title);
    const head = (total, view) => `<header><b>${esc(title)}</b>${total == null ? '' : `<span>${num(total)}</span>`}${view ? `<button type="button" class="crm-in-ib" data-view aria-label="${esc(L('ov_in_as_view', 'Open as a view'))}" title="${esc(L('ov_in_as_view', 'Open as a view'))}"><i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></button>` : ''}</header>`;
    el.innerHTML = `${head(null)}${skeleton()}`;
    const handle = pop(anchor, el, { width: 340 });
    let rows = [];
    el.addEventListener('click', (event) => {
      if (event.target.closest('[data-view]')) { handle.close(); return ctx.openRows({ name: title, collection, ids: [...new Set(rows.map((row) => text(collection === 'projects' ? row.project_id : row.id)))] }); }
      const row = rows.find((r) => r.id === event.target.closest('[data-rec]')?.dataset.rec); if (!row) return;
      handle.close(); openRow(ctx, row);
    });
    read(ctx.orgId || text(ctx.scope.organization), { ...request(kind, ctx), pick, limit: 500 }).then((answer) => {
      if (!handle.open) return;
      rows = arr(answer.rows);
      el.innerHTML = `${head(answer.total, !!ctx.openRows && rows.length > 0)}<div class="crm-in-rows">${rows.map((row) => listRow(row, sideOf(row))).join('')}</div>`;
      handle.place(); el.querySelector('[data-rec]')?.focus({ preventScroll:true });
    }, (error) => { if (handle.open) { el.innerHTML = `${head(null)}<p class="crm-in-none">${esc(error?.message || L('ov_widget_failed', 'This widget could not be shown.'))}</p>`; handle.place(); } });
  }

  // ---- The frame every insight widget shares: its read, its header buttons, its states ------------------------------
  const lastAnswers = new Map();
  /** draw(data, ctx) → html; press(event target, data, ctx) for what is pressed in it. */
  function widget(kind, { rows = 4, empty, draw, press, after }){
    return (host, first) => {
      let ctx = first, data = null, asked = '', result = null, ticket = 0, gone = false, failed = null, turned = false;
      const root = document.createElement('div'), tools = document.createElement('div'), frame = document.createElement('div');
      root.className = `crm-in crm-in-${kind}`; tools.className = 'crm-in-tools'; frame.className = 'crm-in-frame'; frame.append(root); host.append(frame);
      const orgId = () => text(ctx.orgId) || text(obj(ctx.scope).organization);
      const choicesHere = () => arr(CHOICES[kind]).filter((c) => !(c.key === 'period' && hostPeriod(ctx) && !text(obj(ctx.options).period)));
      function drawTools(){
        const html = choicesHere().map((c, i) => `<button type="button" class="crm-in-pick" data-choice="${i}" aria-haspopup="menu" aria-label="${esc(c.label())}"><span>${esc((c.of.find(([value]) => value === chosen(ctx, c)) || c.of[0])[1]())}</span><i class="fas fa-chevron-down" aria-hidden="true"></i></button>`).join('');
        if (tools.dataset.html !== html) { tools.innerHTML = html; tools.dataset.html = html; }
        if (html && ctx.head && tools.parentNode !== ctx.head) ctx.head.append(tools);
        else if (html && !ctx.head && tools.parentNode !== host) host.prepend(tools);
      }
      tools.addEventListener('click', (event) => { const b = event.target.closest('[data-choice]'); if (b) choose(b, choicesHere()[Number(b.dataset.choice)], ctx); });
      function paint(){
        if (gone) return;
        const state = failed && !data ? 'failed' : !data ? 'loading' : empty(data) ? 'empty' : 'ready';
        root.dataset.state = state;
        const none = state === 'empty' ? empty(data) : null;
        const html = state === 'loading' ? skeleton(rows)
          : state === 'failed' ? `<div class="crm-in-blank"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><b>${esc(failed.status === 403 ? failed.message : L('ov_in_failed', 'Could not be loaded'))}</b>${failed.status === 403 ? '' : `<button type="button" class="fmd-btn is-small" data-again>${esc(L('try_again', 'Try again'))}</button>`}</div>`
          : none ? `<div class="crm-in-blank${none.good ? ' is-good' : ''}"><i class="fas ${none.icon}" aria-hidden="true"></i><b>${esc(none.title)}</b></div>${none.extra || ''}`
          : draw(data, ctx, self);
        const patch = window.PlatformUI?.patchChildren;
        if (patch && turned) patch(root, html, { key: (node) => node.dataset?.key || '' }); else root.innerHTML = html;
        turned = true;
        after?.(root, data, ctx, self);
        ctx.relayout?.();
      }
      /** Reads again. A row that has gone folds away first, so what was done is seen. */
      async function load(){
        const mine = ++ticket;
        try {
          const answer = await read(orgId(), request(kind, ctx));
          if (gone || mine !== ticket) return;
          failed = null;
          if (data && !calm() && kind === 'attention') {
            const ids = new Set(arr(answer.reasons).flatMap((r) => arr(r.rows).map((row) => `${r.id}:${row.id}`)));
            const leaving = [...root.querySelectorAll('[data-item]')].filter((el) => !ids.has(el.dataset.item));
            if (leaving.length) { leaving.forEach((el) => el.classList.add('is-leaving')); await new Promise((done) => setTimeout(done, 200)); if (gone || mine !== ticket) return; }
          }
          data = answer; lastAnswers.set(ctx.id, answer);
        } catch (error) { if (gone || mine !== ticket) return; failed = error; }
        root.removeAttribute('aria-busy'); paint();
      }
      const self = { root, load, paint, orgId, get ctx(){ return ctx; }, state: {} };
      root.addEventListener('click', (event) => {
        if (event.target.closest('[data-again]')) { failed = null; paint(); return load(); }
        if (data) press(event, data, ctx, self);
      });
      function sync(next){
        ctx = next; drawTools();
        const body = JSON.stringify([orgId(), request(kind, ctx)]), replaced = result && ctx.result && ctx.result !== result;
        if (ctx.result) result = ctx.result;
        if (body !== asked || replaced) { if (asked) root.setAttribute('aria-busy', 'true'); asked = body; load(); }
      }
      paint(); sync(first);
      return {
        update: sync, resize(){},
        preferredHeight: () => data ? root.offsetHeight + 16 : 0,
        destroy(){ gone = true; ticket++; tools.remove(); frame.remove(); }
      };
    };
  }

  // ---- Needs attention -------------------------------------------------------------------------------------------------
  const REASONS = {
    unconfirmed: { icon:'fa-calendar-xmark', label: T('ov_in_unconfirmed', 'Not confirmed'), side: (r) => when(r.at), act:'confirm' },
    no_next_step: { icon:'fa-shoe-prints', label: T('ov_in_no_next_step', 'No next step'), side: (r) => daysWords(r.days), act:'todo' },
    stuck: { icon:'fa-hourglass-half', label: T('ov_in_stuck', 'Too long in stage'), side: (r) => daysWords(r.days), title: (r) => L('ov_in_usual', 'Usually {days} in {stage}', { days: daysWords(r.usual_days), stage: r.stage_title }), act:'todo' },
    unassigned: { icon:'fa-user-slash', label: T('ov_in_unassigned', 'Nobody assigned'), side: (r) => daysWords(r.days), act:'assign' }
  };
  const canBook = () => typeof window.FirstMateBooking?.open === 'function';
  const ACTS = { confirm: ['fa-check', T('ov_in_confirm', 'Mark confirmed')], todo: ['fa-list-check', T('ov_in_todo', 'Add a to-do')], book: ['fa-calendar-plus', T('ov_in_book', 'Book')], assign: ['fa-user-plus', T('ov_in_assign', 'Assign')], more: ['fa-ellipsis', T('actions', 'Actions')] };
  const actsOf = (reason, row) => [REASONS[reason].act, ...(reason === 'no_next_step' && text(row.project_id) && canBook() ? ['book'] : []), 'more'];
  async function act(what, anchor, row, ctx, self){
    const orgId = self.orgId(), done = () => { ctx.refresh?.(); return self.load(); };
    if (what === 'book') return window.FirstMateBooking.open({ orgId, projectId: row.project_id, lockProject:true, onBooked: () => { toast(L('booked', 'Booked')); done(); } });
    if (what === 'confirm') {
      anchor.setAttribute('aria-busy', 'true');
      try { await window.PlatformAPI.appointments.setConfirmation(orgId, row.project_id, row.event_id, 'confirmed'); toast(L('ov_in_confirmed', 'Confirmed')); await done(); }
      catch (error) { anchor.removeAttribute('aria-busy'); toast(error?.message || L('failed', 'That did not work.'), false); }
      return;
    }
    const lists = window.FirstMateListActions, collection = text(row.project_id) ? 'opportunities' : 'contacts';
    const options = { orgId, subjects: [window.FirstMateCrmActions?.subjectOf(row, collection)].filter(Boolean), anchor, onDone: done, scope: text(row.scope_template_id) ? { template_id: text(row.scope_template_id) } : {} };
    if (what === 'more') return lists.openMenu(anchor, { ...options, surface:'crm.selection', count: 1, subjects: async () => options.subjects });
    return lists.run(what, options);
  }
  const attention = widget('attention', {
    empty: (data) => data.total ? null : { icon:'fa-circle-check', title: L('ov_in_clear', 'Nothing needs attention'), good: true },
    draw(data, ctx, self){
      const reasons = arr(data.reasons).filter((r) => REASONS[r.id] && r.count);
      // One is always open where there is room for both; pressing the open one closes it in the narrow form.
      if (self.state.open === undefined || self.state.open && !reasons.some((r) => r.id === self.state.open)) self.state.open = reasons[0]?.id;
      return reasons.map((reason) => {
        const kind = REASONS[reason.id], open = self.state.open === reason.id;
        const rows = arr(reason.rows).map((row) => `<li data-key="${esc(`${reason.id}:${row.id}`)}" data-item="${esc(`${reason.id}:${row.id}`)}"><div class="crm-in-item">
            ${listRow(row, `<span${kind.title ? ` title="${esc(kind.title(row))}"` : ''}>${esc(kind.side(row))}</span>`)}
            <span class="crm-in-acts">${actsOf(reason.id, row).map((id) => `<button type="button" class="crm-in-ib" data-act="${id}" data-rec="${esc(row.id)}" data-reason="${reason.id}" aria-label="${esc(`${ACTS[id][1]()}: ${nameOf(row)}`)}" title="${esc(ACTS[id][1]())}"><i class="fas ${ACTS[id][0]}" aria-hidden="true"></i></button>`).join('')}</span></div></li>`).join('');
        return `<button type="button" class="crm-in-reason" data-key="h:${reason.id}" data-reason-open="${reason.id}" aria-expanded="${open}"><i class="fas ${kind.icon}" aria-hidden="true"></i><span>${esc(kind.label())}</span><b>${num(reason.count)}</b><i class="fas fa-chevron-right crm-in-turn" aria-hidden="true"></i></button>
          <div class="crm-in-fold${open ? ' is-open' : ''}" data-key="b:${reason.id}"${open ? '' : ' inert'}><div><ul>${rows}</ul>${reason.count > arr(reason.rows).length ? `<button type="button" class="crm-in-all" data-all="${reason.id}">${esc(L('ov_in_all', 'All {n}', { n: num(reason.count) }))}</button>` : ''}</div></div>`;
      }).join('');
    },
    after(root, data){ root.style.setProperty('--r', arr(data?.reasons).filter((r) => REASONS[r.id] && r.count).length || 1); },
    press(event, data, ctx, self){
      const d = event.target.closest('button')?.dataset; if (!d) return;
      const rowOf = (reason, id) => arr(arr(data.reasons).find((r) => r.id === reason)?.rows).find((r) => r.id === id);
      if (d.reasonOpen) {
        const wide = self.root.clientWidth >= 560;
        self.state.open = self.state.open === d.reasonOpen && !wide ? '' : d.reasonOpen;
        for (const head of self.root.querySelectorAll('[data-reason-open]')) {
          const on = head.dataset.reasonOpen === self.state.open; head.setAttribute('aria-expanded', String(on));
          const fold = head.nextElementSibling; fold.classList.toggle('is-open', on); fold.toggleAttribute('inert', !on);
        }
        setTimeout(() => self.ctx.relayout?.(), 220);
        return;
      }
      const at = event.target.closest('button');
      if (d.all) return showRows(at, ctx, 'attention', { key: d.all }, REASONS[d.all].label(), data.subject === 'projects' ? 'projects' : 'opportunities');
      if (d.act) { const row = rowOf(d.reason, d.rec); return row && act(d.act, at, row, ctx, self); }
      if (d.rec) { const row = rowOf(at.closest('[data-item]').dataset.item.split(':')[0], d.rec); if (row) openRow(ctx, row); }
    }
  });

  // ---- Where leads come from -------------------------------------------------------------------------------------------
  const SOURCES_SHOWN = 8;
  /** What was spent on one source in the period: its entries, and one more. From the total, any source. */
  function spendPop(anchor, sourceId, data, ctx, self){
    const el = document.createElement('div'), orgId = self.orgId(), period = data.period || {};
    const name = arr(data.catalog).find((s) => s.id === sourceId)?.label || '';
    el.className = 'fmd-pop crm-in crm-in-spend'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', `${L('spend', 'Spend')} ${name}`);
    const now = new Date(), from = period.from || isoDay(new Date(now.getFullYear(), now.getMonth(), 1)), to = period.to || isoDay(now);
    let entries = [], saving = false;
    const span = (x) => { const o = { month:'short', day:'numeric' }; return `${dayWords(x.period_start, o)} – ${dayWords(x.period_end, o)}`; };
    const line = (x) => `<form data-entry="${esc(x?.id || 'new')}"${x ? '' : ' class="is-new"'}>
        ${x || sourceId ? '' : `<select data-source aria-label="${esc(term('crm.source', 'Source'))}">${arr(data.catalog).map((s) => `<option value="${esc(s.id)}">${esc(s.label)}</option>`).join('')}</select>`}
        <span class="crm-in-money"><i aria-hidden="true">$</i><input type="number" min="0" step="0.01" inputmode="decimal" data-amount value="${x ? x.amount_cents / 100 : ''}" placeholder="0" aria-label="${esc(L('amount', 'Amount'))}"></span>
        ${x ? `<span class="crm-in-dates">${esc(span(x))}</span><button type="button" class="crm-in-ib" data-remove aria-label="${esc(L('delete', 'Delete'))}" title="${esc(L('delete', 'Delete'))}"><i class="fas fa-trash-can" aria-hidden="true"></i></button>`
          : `<input type="date" data-from value="${from}" aria-label="${esc(L('from', 'From'))}"><input type="date" data-to value="${to}" aria-label="${esc(L('to', 'To'))}"><button type="submit" class="crm-in-ib is-go" aria-label="${esc(L('add_spend', 'Add spend'))}" title="${esc(L('add_spend', 'Add spend'))}"><i class="fas fa-plus" aria-hidden="true"></i></button>`}</form>`;
    const paint = () => { el.innerHTML = `<header><b>${esc(name || L('spend', 'Spend'))}</b>${name ? `<span>${esc(L('spend', 'Spend'))}</span>` : ''}</header>${entries.map((x) => line(x)).join('')}${line(null)}`; handle.place(); };
    const handle = pop(anchor, el, { width: 392, align:'end' });
    const load = async (focus) => {
      const all = sourceId ? arr((await api().spend(orgId, period.from ? { from, to } : {})).spend) : [];
      if (!handle.open) return;
      entries = all.filter((x) => x.source_id === sourceId); paint();
      if (focus) el.querySelector('.is-new [data-amount]')?.focus({ preventScroll:true });
    };
    const write = async (work) => {
      if (saving) return; saving = true; el.setAttribute('aria-busy', 'true');
      try { await work(); if (sourceId) await load(false); else handle.close(); self.load(); }
      catch (error) { toast(error?.message || L('save_failed', 'Not saved.'), false); }
      finally { saving = false; el.removeAttribute('aria-busy'); }
    };
    const cents = (form) => Math.round(Number(form.querySelector('[data-amount]').value || 0) * 100);
    el.addEventListener('submit', (event) => {
      event.preventDefault(); const form = event.target; if (!form.classList.contains('is-new')) return document.activeElement?.blur();
      if (!cents(form)) return form.querySelector('[data-amount]').focus();
      write(() => api().saveSpend(orgId, 'new', { source_id: sourceId || form.querySelector('[data-source]').value, period_start: form.querySelector('[data-from]').value, period_end: form.querySelector('[data-to]').value, amount_cents: cents(form) }));
    });
    el.addEventListener('change', (event) => {
      const form = event.target.closest('form'), entry = entries.find((x) => x.id === form?.dataset.entry); if (!entry || !event.target.matches('[data-amount]')) return;
      write(() => api().saveSpend(orgId, entry.id, { source_id: entry.source_id, period_start: entry.period_start, period_end: entry.period_end, amount_cents: cents(form), note: entry.note || '' }));
    });
    el.addEventListener('click', (event) => { const id = event.target.closest('[data-remove]')?.closest('form').dataset.entry; if (id) write(() => api().deleteSpend(orgId, id)); });
    paint(); load(true).catch((error) => toast(error?.message || L('failed', 'That did not work.'), false));
  }
  const leadSources = widget('lead_sources', {
    rows: 5,
    empty: (data) => arr(data.sources).length ? null : { icon:'fa-sitemap', title: L('no_leads_period', 'No leads in this period'), extra: data.can_spend && arr(data.catalog).length ? `<button type="button" class="crm-in-all" data-spend="">${esc(L('add_spend', 'Add spend'))}</button>` : '' },
    draw(data, ctx, self){
      const sources = arr(data.sources), max = Math.max(1, ...sources.map((s) => s.leads)), costs = data.can_spend;
      const cell = (value, label, cls = '') => `<span class="crm-in-n ${cls}" data-label="${esc(label)}">${value}</span>`;
      const row = (s, total) => {
        const id = total ? 'total' : s.id, label = total ? L('total', 'Total') : s.id === 'none' ? L('ov_in_no_source', 'No source') : s.label;
        const won = Math.min(s.won, s.leads);
        const bar = total ? '' : `<span class="crm-in-track" title="${esc(`${label}: ${L('ov_in_leads_won', '{leads} leads, {won} won', { leads: num(s.leads), won: num(s.won) })}`)}">${won ? `<i class="is-won" style="width:${won / max * 100}%"></i>` : ''}${s.leads > won ? `<i style="width:${(s.leads - won) / max * 100}%"></i>` : ''}</span>`;
        const spend = !costs ? '' : cell(s.spend_cents == null ? '' : `<button type="button" class="crm-in-num${s.spend_cents ? '' : ' is-add'}" data-spend="${esc(total ? '' : s.id)}" aria-label="${esc(`${L('spend', 'Spend')}: ${label}`)}">${s.spend_cents ? esc(money(s.spend_cents, true)) : '<i class="fas fa-plus" aria-hidden="true"></i>'}</button>`, L('spend', 'Spend'), `is-cost${s.spend_cents || total ? '' : ' is-none'}`);
        return `<div class="crm-in-source${total ? ' is-total' : ''}" data-key="s:${esc(id)}" role="row">
          <span class="crm-in-name" title="${esc(label)}">${esc(label)}</span>${bar || '<span class="crm-in-track is-none"></span>'}
          ${cell(`<button type="button" class="crm-in-num" data-pick="${esc(id)}" data-column="leads" data-name="${esc(label)}" ${s.leads ? '' : 'disabled'}>${num(s.leads)}</button>`, L('leads', 'Leads'))}
          ${cell(`<button type="button" class="crm-in-num" data-pick="${esc(id)}" data-column="won" data-name="${esc(label)}" ${s.won ? '' : 'disabled'}>${num(s.won)}</button>`, L('won', 'Won'))}
          ${cell(s.value_cents ? esc(money(s.value_cents, true)) : '–', L('value', 'Value'))}${costs ? `<span class="crm-in-costs">${spend}${cell(s.cost_per_lead_cents ? esc(money(s.cost_per_lead_cents)) : '–', L('ov_in_per_lead', 'Per lead'), `is-cost${s.cost_per_lead_cents ? '' : ' is-none'}`) + cell(s.cost_per_sale_cents ? esc(money(s.cost_per_sale_cents)) : '–', L('ov_in_per_sale', 'Per sale'), `is-cost${s.cost_per_sale_cents ? '' : ' is-none'}`)}</span>` : ''}</div>`;
      };
      const shown = self.state.all ? sources : sources.slice(0, SOURCES_SHOWN), rest = sources.length - shown.length;
      const heads = [L('leads', 'Leads'), L('won', 'Won'), L('value', 'Value'), ...(costs ? [L('spend', 'Spend'), L('ov_in_per_lead', 'Per lead'), L('ov_in_per_sale', 'Per sale')] : [])];
      return `<div class="crm-in-table${costs ? ' has-costs' : ''}" role="table"><div class="crm-in-source is-head" data-key="head" role="row"><span></span><span class="crm-in-key"><i class="is-won"></i>${esc(L('won', 'Won'))}<i></i>${esc(L('leads', 'Leads'))}</span>${heads.map((h, i) => `<span class="crm-in-n${i > 2 ? ' is-cost' : ''}">${esc(h)}</span>`).join('')}</div>
        ${shown.map((s) => row(s)).join('')}${rest > 0 ? `<button type="button" class="crm-in-all" data-key="more" data-more>${esc(L('ov_in_more', '{n} more', { n: rest }))}</button>` : ''}${row(data.total, true)}</div>`;
    },
    press(event, data, ctx, self){
      const b = event.target.closest('button'); if (!b) return;
      const d = b.dataset;
      if (d.more !== undefined) { self.state.all = true; return self.paint(); }
      if (d.spend !== undefined) return spendPop(b, d.spend, data, ctx, self);
      if (d.pick) showRows(b, ctx, 'lead_sources', { key: d.pick, column: d.column }, `${d.name} · ${d.column === 'won' ? L('won', 'Won') : L('leads', 'Leads')}`, 'opportunities');
    }
  });

  // ---- The funnel ------------------------------------------------------------------------------------------------------
  const groupName = (data, g) => g.key === 'none' ? { source: L('ov_in_no_source', 'No source'), person: L('ov_in_unassigned', 'Nobody assigned'), scope: L('ov_in_no_scope', 'No scope yet') }[data.group] || g.label : data.group === 'month' && /^\d{4}-\d{2}$/.test(g.key) ? dayWords(`${g.key}-15`, { month:'short', year:'numeric' }) : g.label;
  const leadFunnel = widget('lead_funnel', {
    empty: (data) => arr(obj(data.total).steps)[0]?.count ? null : { icon:'fa-filter', title: L('no_leads_period', 'No leads in this period') },
    draw(data, ctx, self){
      const names = arr(data.steps).map((s) => term(s.term, s.label)), steps = arr(data.total.steps), max = Math.max(1, ...steps.map((s) => s.count));
      const share = (s) => s.went_on == null ? '' : `<em class="crm-in-share" title="${esc(L('ov_in_went_on', 'Went on from the step before'))}">${pct(s.went_on)}</em>`;
      const height = (s) => Math.max(s?.count ? 4 : 1, (s?.count || 0) / max * 100);
      const groups = arr(data.groups), chart = `<div class="crm-in-funnel${groups.length ? ' has-groups' : ''}" data-key="chart" style="--n:${steps.length}">${steps.map((s, i) => {
        const a = height(s), b = height(steps[i + 1] || s);
        return `<button type="button" class="crm-in-step" data-pick="total" data-column="${esc(s.id)}" data-name="${esc(names[i])}" ${s.count ? '' : 'disabled'} style="--a:${a}%;--b:${b}%;--w:${s.count / max * 100}%">
          <span class="crm-in-stepname" title="${esc(names[i])}">${esc(names[i])}</span><b>${num(s.count)}</b>${share(s)}<span class="crm-in-shape" aria-hidden="true"><i></i></span></button>`;
      }).join('')}</div>`;
      if (!groups.length) return chart;
      const shown = self.state.all ? groups : groups.slice(0, SOURCES_SHOWN), rest = groups.length - shown.length;
      return `${chart}<div class="crm-in-groups" data-key="groups" style="--n:${steps.length}"><div class="crm-in-cells is-names" data-key="names" aria-hidden="true">${names.map((n) => `<span title="${esc(n)}">${esc(n)}</span>`).join('')}</div>${shown.map((g) => { const top = Math.max(1, ...g.steps.map((s) => s.count)), name = groupName(data, g); return `<div class="crm-in-group" data-key="g:${esc(g.key)}"><span class="crm-in-name" title="${esc(name)}">${esc(name)}</span><span class="crm-in-cells">${g.steps.map((s, i) => `<button type="button" class="crm-in-cell" data-pick="${esc(g.key)}" data-column="${esc(s.id)}" data-name="${esc(`${name} · ${names[i]}`)}" aria-label="${esc(`${name}, ${names[i]}: ${num(s.count)}`)}" ${s.count ? '' : 'disabled'} style="--w:${s.count / top * 100}%"><b>${num(s.count)}</b>${s.count && s.went_on != null ? `<em>${pct(s.went_on)}</em>` : ''}<i aria-hidden="true"></i></button>`).join('')}</span></div>`; }).join('')}
        ${rest > 0 ? `<button type="button" class="crm-in-all" data-key="more" data-more>${esc(L('ov_in_more', '{n} more', { n: rest }))}</button>` : ''}</div>`;
    },
    press(event, data, ctx, self){
      const b = event.target.closest('button'); if (!b) return;
      if (b.dataset.more !== undefined) { self.state.all = true; return self.paint(); }
      if (b.dataset.column) showRows(b, ctx, 'lead_funnel', { key: b.dataset.pick, column: b.dataset.column }, b.dataset.name, 'opportunities');
    }
  });

  // ---- Workload --------------------------------------------------------------------------------------------------------
  const COLUMNS = {
    leads: ['fa-user-plus', () => term('crm.leads', L('leads', 'Leads')), 'opportunities'],
    todos: ['fa-list-check', T('ov_in_todos', 'To-dos due'), 'follow_ups'],
    overdue: ['fa-clock', T('overdue', 'Overdue'), 'follow_ups'],
    appointments: ['fa-calendar-day', T('appointments', 'Appointments'), 'appointments'],
    jobs: ['fa-helmet-safety', T('ov_in_jobs', 'Jobs'), 'projects']
  };
  const workload = widget('workload', {
    empty: (data) => arr(data.rows).length ? null : { icon:'fa-users', title: data.group === 'crew' ? L('ov_in_no_crews', 'No crews yet') : L('ov_in_no_people', 'Nobody yet') },
    draw(data, ctx, self){
      const columns = arr(data.columns).filter((c) => COLUMNS[c]), rows = arr(data.rows), load = (r) => columns.reduce((n, c) => n + r[c], 0) + arr(r.days).reduce((n, d) => n + d.count, 0);
      const busy = rows.filter(load), free = rows.filter((r) => !load(r)), dates = arr(data.dates), today = isoDay(new Date());
      const most = Object.fromEntries(columns.map((c) => [c, Math.max(1, ...rows.map((r) => r[c]))])), fullest = Math.max(1, ...rows.flatMap((r) => arr(r.days).map((d) => d.count)));
      const tint = (n, top) => n ? 12 + Math.round(n / top * 38) : 0;
      const days = (r) => `<span class="crm-in-days">${arr(r.days).map((d) => { const said = `${dayWords(d.date, { weekday:'long', month:'short', day:'numeric' })}: ${d.off && !d.count ? L('ov_in_off', 'Off') : num(d.count)}`; return `<i class="${d.off ? 'is-off' : ''}${d.date === today ? ' is-today' : ''}" style="--t:${tint(d.count, fullest)}%" title="${esc(said)}" aria-label="${esc(said)}" role="img">${d.count || ''}</i>`; }).join('')}</span>`;
      const line = (r) => `<div class="crm-in-person" data-key="p:${esc(r.id)}"><span class="crm-in-avatar" aria-hidden="true">${esc(initials(r.name))}</span><span class="crm-in-name" title="${esc(r.name)}">${esc(r.name)}</span>${days(r)}
        <span class="crm-in-cols">${columns.map((c) => `<button type="button" class="crm-in-load${c === 'overdue' && r[c] ? ' is-late' : ''}" data-pick="${esc(r.id)}" data-column="${c}" data-name="${esc(`${r.name} · ${COLUMNS[c][1]()}`)}" aria-label="${esc(`${r.name}, ${COLUMNS[c][1]()}: ${num(r[c])}`)}" title="${esc(COLUMNS[c][1]())}" ${r[c] ? '' : 'disabled'} style="--t:${tint(r[c], most[c])}%"><i class="fas ${COLUMNS[c][0]}" aria-hidden="true"></i>${r[c] ? num(r[c]) : '–'}</button>`).join('')}</span></div>`;
      const head = `<div class="crm-in-person is-head" data-key="head"><span></span><span></span><span class="crm-in-days">${dates.map((d) => `<i class="${d === today ? 'is-today' : ''}">${esc(dayWords(d, dates.length > 7 ? { day:'numeric' } : { weekday:'narrow' }))}</i>`).join('')}</span><span class="crm-in-cols">${columns.map((c) => `<span title="${esc(COLUMNS[c][1]())}"><i class="fas ${COLUMNS[c][0]}" aria-hidden="true"></i><em>${esc(COLUMNS[c][1]())}</em></span>`).join('')}</span></div>`;
      const spare = free.length ? `<div class="crm-in-free" data-key="free"><b>${esc(L('ov_in_free', 'Free'))}</b>${free.slice(0, self.state.all ? free.length : 12).map((r) => `<span><i class="crm-in-avatar" aria-hidden="true">${esc(initials(r.name))}</i>${esc(r.name)}</span>`).join('')}${free.length > 12 && !self.state.all ? `<button type="button" class="crm-in-all" data-more>+${free.length - 12}</button>` : ''}</div>` : '';
      return `<div class="crm-in-people" style="--d:${dates.length};--c:${columns.length}">${busy.length ? head : ''}${busy.map(line).join('')}${spare}</div>`;
    },
    press(event, data, ctx, self){
      const b = event.target.closest('button'); if (!b) return;
      if (b.dataset.more !== undefined) { self.state.all = true; return self.paint(); }
      if (b.dataset.column) showRows(b, ctx, 'workload', { key: b.dataset.pick, column: b.dataset.column }, b.dataset.name, COLUMNS[b.dataset.column][2]);
    }
  });

  // ---- Into the pool ---------------------------------------------------------------------------------------------------
  const svg = (body) => `<svg viewBox="0 0 160 84" fill="none" aria-hidden="true">${body}</svg>`;
  const box = (x, y, w, h, o, r = 3) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="currentColor" opacity="${o}"/>`;
  const dot = (x, y, r, o) => `<circle cx="${x}" cy="${y}" r="${r}" fill="currentColor" opacity="${o}"/>`;
  const lines = (draw, n = 3) => Array.from({ length: n }, (_, i) => draw(18 + i * (n > 3 ? 15 : 21), i)).join('');
  const THUMBS = {
    attention: svg(lines((y, i) => `${dot(22, y + 4, 6, i ? .35 : .85)}${box(36, y, 58 - i * 10, 8, .5)}${box(122, y - 2, 22, 12, i ? .35 : .85, 6)}`)),
    lead_sources: svg(lines((y, i) => `${box(12, y, 26, 7, .35)}${box(46, y, [36, 20, 12, 6][i], 7, .85)}${box([84, 68, 60, 54][i], y, [40, 26, 18, 10][i], 7, .3)}${box(134, y, 14, 7, .5)}`, 4)),
    lead_funnel: svg(['14,16 48,24 48,60 14,68', '51,25 85,32 85,52 51,59', '88,33 122,37 122,47 88,51', '125,38 148,38 148,46 125,46'].map((p, i) => `<polygon points="${p}" fill="currentColor" opacity="${[.85, .6, .42, .3][i]}"/>`).join('')),
    workload: svg(lines((y, i) => `${dot(18, y + 4, 6, .35)}${[0, 1, 2, 3, 4].map((d) => box(34 + d * 16, y - 2, 13, 12, (d + i * 2) % 5 < 3 - i ? .8 : .2)).join('')}${box(122, y, 24 - i * 7, 8, .5)}`))
  };
  const totalKey = (read) => (ctx) => { const last = lastAnswers.get(ctx.id); return last ? read(last) : ''; };
  const register = (kind, def) => pool.register(kind, { L, thumbnail: () => THUMBS[kind], settings: settingsOf(kind), ...def });
  register('attention', { styles:[{ id:'reasons', label:'reasons' }], defaultStyle:'reasons', title: T('ov_w_attention', 'Needs attention'), description: T('ov_d_attention', 'Who is waiting on you, and why'), icon:'fa-bell', span:6, minSpan:3, height:{ grow:1, min:200 }, key: totalKey((a) => num(a.total)), mount: attention });
  register('lead_sources', { styles:[{ id:'bars', label:'bars' }], defaultStyle:'bars', title: T('ov_w_lead_sources', 'Where leads come from'), description: T('ov_d_lead_sources', 'Leads, sales and cost by source'), icon:'fa-sitemap', span:6, minSpan:3, height:{ grow:1, min:200 }, key: totalKey((a) => num(a.total.leads)), mount: leadSources });
  register('lead_funnel', { styles:[{ id:'steps', label:'steps' }], defaultStyle:'steps', title: () => term('crm.funnel', L('ov_w_lead_funnel', 'Funnel')), description: T('ov_d_lead_funnel', 'How far leads get'), icon:'fa-filter', span:6, minSpan:3, height:{ grow:1, min:190 }, key: totalKey((a) => num(arr(a.total.steps)[0]?.count)), mount: leadFunnel });
  register('workload', { styles:[{ id:'week', label:'week' }], defaultStyle:'week', title: T('ov_w_workload', 'Workload'), description: T('ov_d_workload', 'Who is full and who is free'), icon:'fa-scale-balanced', span:12, minSpan:3, height:{ grow:1, min:200 }, mount: workload });

  // ---- Styles ----------------------------------------------------------------------------------------------------------
  // The tile is the container: every form of a widget is chosen by its own width.
  const STYLES = `
.crm-in{--in-blue:#257de0;--in-ink:var(--fm-text,#101828);--in-soft:var(--fm-text-3,#667085);font-size:13px;color:var(--in-ink)}
html[data-fm-theme=dark] .crm-in{--in-blue:#338ced}
.crm-in-frame{container:crm-in/inline-size}
.crm-in *{box-sizing:border-box}
.crm-in button{font:inherit;color:inherit}
.crm-in[aria-busy=true]{opacity:.6;transition:opacity .16s ease-out .12s}
.crm-in b,.crm-in .crm-in-n,.crm-in .crm-in-side{font-variant-numeric:tabular-nums}
.crm-in-tools{display:flex;gap:2px;min-width:0}
.crm-in-tools .crm-in-pick{display:inline-flex;align-items:center;gap:5px;min-width:0;height:26px;padding:0 7px;border:0;border-radius:7px;background:none;color:var(--fm-text-3,#667085);font:inherit;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;transition:background-color .14s ease-out,color .14s ease-out}
.crm-in-tools .crm-in-pick>span{overflow:hidden;text-overflow:ellipsis}
.crm-in-tools .crm-in-pick>i{font-size:9px;transition:transform .16s ease-out}
.crm-in-tools .crm-in-pick[aria-expanded=true]>i{transform:rotate(180deg)}
.crm-in-tools .crm-in-pick:hover,.crm-in-tools .crm-in-pick[aria-expanded=true]{background:var(--fm-hover,rgba(16,24,40,.05));color:var(--fm-text,#101828)}
.crm-in button:focus-visible,.crm-in-pick:focus-visible{outline:2px solid var(--fmd-accent,var(--primary-readable,#175cd3));outline-offset:1px}
.crm-in-menu{min-width:170px}
.crm-in-skel{display:grid;gap:12px;padding:6px 0}
.crm-in-skel i{height:14px;border-radius:7px;background:var(--fm-surface-3,#eef1f5);animation:crm-in-wait 1.1s ease-in-out infinite alternate}
.crm-in-skel i:nth-child(2n){width:72%}.crm-in-skel i:nth-child(3n){width:54%}
@keyframes crm-in-show{from{opacity:0}}
@keyframes crm-in-wait{from{opacity:.55}to{opacity:1}}
.crm-in-blank{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;min-height:110px;color:var(--in-soft);text-align:center}
.crm-in-blank>i{font-size:20px;color:var(--fm-text-4,#98a2b3)}.crm-in-blank.is-good>i{color:var(--fm-success,#067647)}
.crm-in-blank>b{color:var(--fm-text-2,#344054)}
.crm-in-blank+.crm-in-all{margin:0 auto;display:flex}
.crm-in-ib{flex:none;width:28px;height:28px;display:inline-grid;place-items:center;border:0;border-radius:7px;background:none;color:var(--in-soft)!important;cursor:pointer;transition:background-color .14s ease-out,color .14s ease-out}
.crm-in-ib:hover,.crm-in-ib[aria-expanded=true]{background:var(--fm-pressed,rgba(16,24,40,.08));color:var(--in-ink)!important}
.crm-in-ib[aria-busy=true]{opacity:.4;pointer-events:none}
.crm-in-ib.is-go{color:var(--fmd-accent,#175cd3)!important}
.crm-in-all{height:28px;padding:0 8px;border:0;border-radius:7px;background:none;color:var(--in-soft)!important;font-size:12px!important;font-weight:700!important;cursor:pointer;justify-self:start}
.crm-in-all:hover{background:var(--fm-hover,rgba(16,24,40,.05));color:var(--in-ink)!important}
.crm-in-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-in-row{flex:1;min-width:0;display:flex;align-items:center;gap:10px;min-height:40px;padding:4px 8px;border:0;border-radius:8px;background:none;text-align:left;cursor:pointer;transition:background-color .14s ease-out}
.crm-in-row:hover{background:var(--fm-hover,rgba(16,24,40,.05))}
.crm-in-who{flex:1;min-width:0;display:grid}
.crm-in-who>*{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-in-who b{font-weight:600}.crm-in-who small{font-size:12px;color:var(--in-soft)}
.crm-in-side{flex:none;max-width:45%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:var(--in-soft)}
.crm-in-list>header,.crm-in-spend>header{display:flex;align-items:center;gap:8px;min-height:32px;padding:2px 4px 2px 8px}
.crm-in-list>header b,.crm-in-spend>header b{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-in-list>header span,.crm-in-spend>header span{color:var(--in-soft);font-size:12px}
.crm-in-list>header .crm-in-ib{margin-left:auto}
.crm-in-list>.crm-in-skel{padding:8px}.crm-in-none{margin:0;padding:8px;color:var(--in-soft)}
.crm-in-list .crm-in-rows{display:grid;max-height:min(380px,50vh);overflow:auto;overscroll-behavior:contain}
.fmd-tray .crm-in-rows{max-height:none!important}

.crm-in-reason{display:flex;align-items:center;gap:10px;width:100%;min-height:38px;padding:0 8px;border:0;border-radius:8px;background:none;text-align:left;cursor:pointer;transition:background-color .14s ease-out}
.crm-in-reason:hover{background:var(--fm-hover,rgba(16,24,40,.05))}
.crm-in-reason>i:first-child{width:18px;text-align:center;color:var(--fm-warning,#b54708)}
.crm-in-reason>span{flex:1;min-width:0;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-in-reason>b{font-size:15px}
.crm-in-turn{font-size:10px;color:var(--fm-text-4,#98a2b3);transition:transform .2s ease-out}
.crm-in-reason[aria-expanded=true]>.crm-in-turn{transform:rotate(90deg)}
.crm-in-fold{display:grid;grid-template-rows:0fr;opacity:0;transition:grid-template-rows .2s ease-out,opacity .16s ease-out}
.crm-in-fold.is-open{grid-template-rows:1fr;opacity:1}
.crm-in-fold>div{min-height:0;overflow:hidden}
.crm-in-fold ul{list-style:none;margin:0;padding:0 0 4px 20px}
.crm-in-fold li{display:grid;grid-template-rows:1fr;transition:grid-template-rows .2s ease-out,opacity .16s ease-out}
.crm-in-fold li.is-leaving{grid-template-rows:0fr;opacity:0}
.crm-in-item{min-height:0;overflow:hidden;display:flex;align-items:center}
.crm-in-acts{flex:none;display:flex}
@container crm-in (min-width:560px){
  .crm-in-attention[data-state=ready]{display:grid;grid-template-columns:210px minmax(0,1fr);grid-template-rows:repeat(var(--r,4),min-content) 1fr;column-gap:14px}
  .crm-in-attention>.crm-in-reason{grid-column:1}
  .crm-in-attention>.crm-in-fold{grid-column:2;grid-row:1/-1;display:none}
  .crm-in-attention>.crm-in-fold.is-open{display:grid;align-content:start;animation:crm-in-show .18s ease-out}
  .crm-in-attention>.crm-in-fold ul{padding-left:0}
  .crm-in-attention>.crm-in-reason[aria-expanded=true]{background:var(--fm-surface-3,#f2f4f7)}
  .crm-in-attention>.crm-in-reason[aria-expanded=true]>.crm-in-turn{transform:none}
}
.crm-in-track{display:flex;gap:2px;min-width:0;height:14px}
.crm-in-track i,.crm-in-key i{background:color-mix(in srgb,var(--in-blue) 38%,var(--fm-surface,#fff))}
.crm-in-track i{min-width:0;transition:width .24s ease-out}
.crm-in-track i:last-child{border-radius:0 4px 4px 0}
.crm-in-track i.is-won,.crm-in-key i.is-won{background:var(--in-blue)}
.crm-in-source{display:grid;grid-template-columns:minmax(80px,1fr) minmax(60px,1.6fr) 48px 42px 64px;align-items:center;gap:0 8px;min-height:32px}
.has-costs .crm-in-source{grid-template-columns:minmax(90px,1fr) minmax(60px,1.4fr) 48px 42px 64px 60px 62px 62px}
.crm-in-source.is-head{min-height:22px;font-size:11px;color:var(--in-soft)}
.crm-in-source.is-total{font-weight:700;border-top:1px solid var(--fm-border,#e4e7ec);margin-top:4px;padding-top:2px}
.crm-in-key{display:flex;align-items:center;gap:5px}.crm-in-key i{width:8px;height:8px;border-radius:2px}.crm-in-key i:not(:first-child){margin-left:6px}
.crm-in-n{text-align:right;white-space:nowrap}
.crm-in-costs{display:contents}
.crm-in-num{min-width:28px;height:26px;padding:0 6px;margin-right:-6px;border:0;border-radius:6px;background:none;font-variant-numeric:tabular-nums;font-weight:600!important;cursor:pointer;transition:background-color .14s ease-out}
.is-total .crm-in-num{font-weight:700!important}
.crm-in-num:not(:disabled):hover,.crm-in-num[aria-expanded=true]{background:var(--fm-pressed,rgba(16,24,40,.08))}
.crm-in-num:disabled{cursor:default;color:var(--fm-text-4,#98a2b3)}
.crm-in-num.is-add{color:var(--fm-text-4,#98a2b3)}.crm-in-num.is-add i{font-size:10px}
.fmd-pop.crm-in-spend{max-width:400px}
.crm-in-spend form{display:flex;align-items:center;gap:6px;padding:3px 4px 3px 8px;flex-wrap:wrap}
.crm-in-spend select{flex:1 0 100%}
.crm-in-spend input,.crm-in-spend select{height:32px;min-width:0;padding:0 8px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;background:var(--fm-surface,#fff);color:var(--in-ink);font:inherit;color-scheme:inherit}
.crm-in-money{position:relative;flex:1 1 60px}.crm-in-money i{position:absolute;left:9px;top:7px;font-style:normal;color:var(--in-soft)}.crm-in-money input{width:100%;padding-left:20px;-moz-appearance:textfield}
.crm-in-money input::-webkit-inner-spin-button{appearance:none;margin:0}
.crm-in-spend input[type=date]{width:114px;padding:0 6px;font-size:12px}.crm-in-dates{flex:1.6;color:var(--in-soft);font-size:12px}
.crm-in-funnel{display:grid;grid-template-columns:repeat(var(--n),minmax(0,1fr));gap:2px}
.crm-in-step{position:relative;display:grid;grid-template:auto auto 84px/auto 1fr;align-items:baseline;gap:0 6px;min-width:0;padding:4px 0 0;border:0;border-radius:8px;background:none;text-align:left;cursor:pointer}
.crm-in-step:disabled{cursor:default}
.crm-in-stepname{grid-column:1/-1;font-size:12px;color:var(--in-soft);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-in-step b{font-size:18px;line-height:1.3}.crm-in-share,.crm-in-cell em{font-style:normal;font-size:12px;color:var(--in-soft);font-variant-numeric:tabular-nums}
.crm-in-shape{grid-column:1/-1;align-self:stretch;position:relative}
.crm-in-shape i{position:absolute;inset:0;background:var(--in-blue);opacity:.85;clip-path:polygon(0 calc(50% - var(--a)/2),100% calc(50% - var(--b)/2),100% calc(50% + var(--b)/2),0 calc(50% + var(--a)/2));transition:clip-path .24s ease-out,opacity .14s ease-out}
.crm-in-step:not(:disabled):hover .crm-in-shape i,.crm-in-step[aria-expanded=true] .crm-in-shape i{opacity:1}
.crm-in-groups{display:grid;margin-top:10px;border-top:1px solid var(--fm-border,#e4e7ec);padding-top:4px}
.crm-in-group{display:grid;gap:0 8px;padding:4px 0}
.crm-in-group>.crm-in-name{font-weight:600;font-size:12px}
.crm-in-cells{display:grid;grid-template-columns:repeat(var(--n),minmax(0,1fr));gap:2px}
.crm-in-cells.is-names{display:none;padding:2px 0;font-size:10.5px;color:var(--in-soft)}.crm-in-cells.is-names>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-in-cell{position:relative;min-width:0;height:30px;padding:0 0 6px;border:0;border-radius:6px;background:none;text-align:left;cursor:pointer;white-space:nowrap;overflow:hidden}
.crm-in-cell:disabled{cursor:default;color:var(--fm-text-4,#98a2b3)!important}
.crm-in-cell b{font-weight:600}.crm-in-cell em{margin-left:5px;font-size:11px}
.crm-in-cell>i{position:absolute;left:0;bottom:2px;height:4px;width:calc(var(--w)*.94);border-radius:0 2px 2px 0;background:var(--in-blue);transition:width .24s ease-out}
.crm-in-cell:not(:disabled):hover,.crm-in-cell[aria-expanded=true]{background:var(--fm-hover,rgba(16,24,40,.05))}
.crm-in-person{display:grid;grid-template-columns:26px minmax(80px,1fr) auto auto;align-items:center;gap:0 10px;min-height:36px}
.crm-in-person.is-head{min-height:24px;font-size:11px;color:var(--in-soft)}
.crm-in-avatar{width:26px;height:26px;display:inline-grid;place-items:center;border-radius:50%;background:var(--fm-surface-3,#eef1f5);color:var(--fm-text-2,#344054);font-size:10.5px;font-weight:700;font-style:normal}
.crm-in-person .crm-in-name{font-weight:600}
.crm-in-days{display:grid;grid-template-columns:repeat(var(--d),24px);gap:2px}
.crm-in-days i{height:24px;display:grid;place-items:center;border-radius:5px;background:color-mix(in srgb,var(--in-blue) var(--t,0%),var(--fm-surface-3,#f2f4f7));font-style:normal;font-size:11.5px;font-weight:700;font-variant-numeric:tabular-nums}
.crm-in-days i.is-off{background:repeating-linear-gradient(135deg,transparent 0 3px,var(--fm-border,#e4e7ec) 3px 4px),color-mix(in srgb,var(--in-blue) var(--t,0%),transparent)}
.crm-in-days i.is-today{box-shadow:inset 0 -2px 0 var(--in-soft)}
.is-head .crm-in-days i{height:auto;box-shadow:none!important;background:none;font-weight:600}.is-head .crm-in-days i.is-today{color:var(--in-ink);font-weight:800}
.crm-in-cols{display:grid;grid-template-columns:repeat(var(--c),52px);gap:2px}
.crm-in-cols>span{text-align:center;overflow:hidden}.crm-in-cols em{display:none;font-style:normal}
.crm-in-load{height:26px;padding:0;border:0;border-radius:6px;background:color-mix(in srgb,var(--in-blue) var(--t,0%),transparent);font-weight:600!important;font-variant-numeric:tabular-nums;cursor:pointer;transition:filter .14s ease-out,box-shadow .14s ease-out}
.crm-in-load>i{display:none}
.crm-in-load:disabled{cursor:default;color:var(--fm-text-4,#98a2b3)}
.crm-in-load.is-late{background:var(--fm-danger-soft,#fef3f2);color:var(--fm-danger,#b42318)}
.crm-in-load:not(:disabled):hover,.crm-in-load[aria-expanded=true]{box-shadow:inset 0 0 0 1.5px currentColor}
.crm-in-free{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;margin-top:6px;padding-top:8px;border-top:1px solid var(--fm-border,#e4e7ec);color:var(--in-soft)}
.crm-in-free>b{color:var(--fm-success,#067647);font-size:12px}
.crm-in-free>span{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
.crm-in-free .crm-in-avatar{width:22px;height:22px;font-size:9.5px}
@container crm-in (min-width:900px){
  .crm-in-cols{grid-template-columns:repeat(var(--c),92px)}
  .crm-in-cols em{display:inline;margin-left:5px;white-space:nowrap}
  .crm-in-days{grid-template-columns:repeat(var(--d),30px)}
}
@container crm-in (min-width:640px){.crm-in-group{grid-template-columns:130px 1fr;align-items:center}.crm-in-funnel.has-groups{margin-left:138px}}
@container crm-in (max-width:639px){
  .has-costs .crm-in-source,.crm-in-source{grid-template-columns:repeat(3,minmax(0,1fr)) 44px 40px 60px;padding:4px 0;gap:0 4px}
  .crm-in-source.is-head{padding:0}.crm-in-source.is-head>span:first-child,.crm-in-source.is-head .is-cost{display:none}
  .crm-in-source.is-head .crm-in-key,.crm-in-source .crm-in-name{grid-column:1/4}
  .crm-in-source .crm-in-name{font-weight:600}
  .crm-in-source .crm-in-track{grid-column:1/-1;grid-row:2;height:8px}.crm-in-track.is-none{display:none}
  .crm-in-costs{grid-column:1/-1;grid-row:3;display:flex;flex-wrap:wrap;gap:0 14px;font-size:12px}
  .crm-in-costs .is-cost{display:flex;gap:6px;align-items:center;min-height:24px}
  .crm-in-costs .is-cost::before{content:attr(data-label);font-weight:500;color:var(--in-soft)}
  .crm-in-costs .is-none{display:none}
  .crm-in-costs .crm-in-num{min-width:0;height:22px;margin:0 -4px;padding:0 4px}
  .crm-in-person{grid-template-columns:26px minmax(0,1fr) auto;padding:6px 0}
  .crm-in-person.is-head{display:none}
  .crm-in-person .crm-in-cols{grid-column:1/-1;grid-row:2;grid-template-columns:repeat(var(--c),minmax(0,1fr));margin-top:4px}
  .crm-in-load>i{display:inline;margin-right:6px;font-size:11px;opacity:.65}
  .crm-in-days{grid-template-columns:repeat(var(--d),20px)}.crm-in-days i{height:22px}
}
@container crm-in (max-width:419px){
  .crm-in-funnel{grid-template-columns:1fr;gap:0}
  .crm-in-step{grid-template:auto 10px/minmax(0,1fr) auto 40px;gap:2px 6px;padding:4px 0}
  .crm-in-stepname{grid-column:1;font-size:13px;color:var(--in-ink)}.crm-in-step b{font-size:14px}.crm-in-share{text-align:right}
  .crm-in-shape i{clip-path:none;right:auto;width:max(2px,var(--w));border-radius:0 4px 4px 0;transition:width .24s ease-out,opacity .14s ease-out}
  .crm-in-cell em{display:none}
  .crm-in-cells.is-names{display:grid}
  .crm-in-fold ul{padding-left:0}
}
@media (pointer:coarse){.crm-in-ib{width:36px;height:36px}.crm-in-pick{height:32px}.crm-in-reason,.crm-in-row{min-height:44px}.crm-in-num,.crm-in-load{height:32px}}
@media (prefers-reduced-motion:reduce){.crm-in *,.crm-in{transition:none!important;animation:none!important}}
`;
  if (!document.getElementById('crm-insight-css')) {
    const style = document.createElement('style'); style.id = 'crm-insight-css'; style.textContent = STYLES; document.head.appendChild(style);
  }
})();
