/* public/libraries/apps/settings/feed.js
 *
 * The Feed's settings: which activity posts by itself, for the whole company and for a department that differs. On the
 * settings kit (docs/architecture/settings.md), so the Feed's gear and Settings › Feed show the same page.
 */
(function(root){
  'use strict';
  const K = root.FirstMateSettingsKit;
  if (!K || !root.FirstMateAppSettings || root.FirstMateFeedSettings) return;
  const { esc, clean, object, array, clone, fa, menu, empty } = K, { t, term } = root.FirstMateAppSettings;
  const KINDS = [
    ['workflow', () => t('feed_work', '{scope} and tasks', { scope:term('scope.scope', 'Scope') }), 'fa-diagram-project', (type) => /^work\./.test(type)],
    ['documents', () => t('feed_documents', '{documents} and signatures', { documents:term('documents.documents', 'Documents') }), 'fa-file-lines', (type) => /^(proposal|document|contract)\./.test(type) && !type.includes('payment')],
    ['scheduling', () => t('feed_scheduling', 'Scheduling'), 'fa-calendar', (type) => /^(project\.event|recurrence\.)/.test(type)],
    ['files', () => t('feed_files', 'Photos and notes'), 'fa-images', (type) => /^(media|note)\./.test(type)],
    ['projects', () => term('projects.projects', 'Projects'), 'fa-briefcase', (type) => /^project\./.test(type)],
    ['payments', () => t('feed_payments', 'Payments and expenses'), 'fa-credit-card', (type) => /^(payment|invoice|expense|receipt|payroll)\./.test(type) || type.includes('payment')],
    ['operations', () => t('feed_operations', 'Work and reports'), 'fa-list-check', (type) => /^(crew|material|measurement)\./.test(type)],
    ['other', () => t('feed_other', 'Communication and the rest'), 'fa-comment', () => true]
  ];
  const TERMS = { Proposal:'proposals.proposal', Document:'documents.document', Project:'projects.project', Scope:'scope.scope', Stage:'projects.stage', Invoice:'money.invoice', Receipt:'receipts.receipt', Material:'materials.material' };
  const nameOf = (option) => clean(option.label).replace(/\b(Proposal|Document|Project|Scope|Stage|Invoice|Receipt|Material)\b/g, (word) => term(TERMS[word], word));

  const S = K.create({ id:'feed', title:() => t('feed', 'Feed'), icon:'fa-newspaper' });

  S.define({
    id:'posts', icon:'fa-newspaper', title:() => t('feed_posts', 'Automatic posts'), find:'feed activity department audience defaults notifications posts',
    async load(ctx){ ctx.data.feed = await ctx.read('feed', () => (ctx.options.api || root.ChannelsAPI.feed).settings(ctx.org)); },
    draw(ctx){
      const api = ctx.options.api || root.ChannelsAPI.feed, feed = ctx.data.feed, options = array(feed.activity_options), defaults = array(feed.default_activity_types), departments = array(feed.departments);
      const shape = (settings) => ({ ...object(settings), department_activity_types:object(settings?.department_activity_types) });
      const record = ctx.doc('feed:settings', () => ({
        value:shape(clone(feed.settings)),
        write:async (value) => {
          const saved = shape((await api.saveSettings(ctx.org, value)).settings);
          root.dispatchEvent(new CustomEvent('firstmate:feed-settings-saved', { detail:{ orgId:ctx.org, settings:saved } }));
          return saved;
        },
        // Someone else saved first: theirs, and what was changed here on top of it.
        read:async () => shape((await api.settings(ctx.org)).settings)
      }));
      const left = new Set(options), kinds = KINDS.map(([id, label, icon, mine]) => { const own = [...left].filter((option) => mine(option.type)); own.forEach((option) => left.delete(option)); return { id, label:label(), icon, options:own }; }).filter((kind) => kind.options.length);
      const view = ctx.data.view ||= { scope:'company', open:new Set(), say:'' };
      const path = () => view.scope === 'company' ? 'company_activity_types' : `department_activity_types.${view.scope}`;
      const own = () => record.get(path());
      const on = () => Array.isArray(own()) ? own() : defaults;
      const audience = () => view.scope === 'company' ? t('feed_everyone', 'Everyone') : departments.find((one) => one.id === view.scope)?.label || t('feed_everyone', 'Everyone');
      const line = (option) => `<label class="fmst-row" ${option.description ? `title="${esc(option.description)}"` : ''}><span class="fmst-row-text"><b>${esc(nameOf(option))}</b></span><span class="fmst-switch"><input type="checkbox" role="switch" data-activity="${esc(option.type)}" ${on().includes(option.type) ? 'checked' : ''}><span></span></span></label>`;
      const list = () => {
        const say = view.say.trim().toLowerCase();
        if (say) { const hits = options.filter((option) => `${nameOf(option)} ${option.description || ''}`.toLowerCase().includes(say)); return hits.length ? `<div class="fmst-card">${hits.map(line).join('')}</div>` : empty('fa-magnifying-glass', t('feed_none', 'No activity by that name')); }
        return `<div class="fmst-card">${kinds.map((kind) => { const open = view.open.has(kind.id); return `<button type="button" class="fmst-row" data-kind="${kind.id}" aria-expanded="${open}"><span class="fmst-row-icon">${fa(kind.icon)}</span><span class="fmst-row-text"><b>${esc(kind.label)}</b></span><span class="fmst-value" data-count="${kind.id}"></span><span class="fmst-go"${open ? ' style="transform:rotate(90deg)"' : ''}>${fa('fa-chevron-right')}</span></button><div class="fmst-fold${open ? ' open' : ''}" ${open ? '' : 'inert'} data-fold="${kind.id}"><div>${kind.options.map(line).join('')}</div></div>`; }).join('')}</div>`;
      };
      return {
        html:`<div class="fmst-inline wrap" style="margin-bottom:12px">${departments.length ? `<button type="button" class="fmst-pick" data-act="audience" aria-label="${esc(t('feed_audience', 'Whose feed'))}" title="${esc(t('feed_audience', 'Whose feed'))}">${fa('fa-users')}<span data-audience></span>${fa('fa-chevron-down')}</button>` : ''}<label class="fmst-input" style="flex:1 1 180px"><i>${fa('fa-magnifying-glass')}</i><input type="search" data-find value="${esc(view.say)}" placeholder="${esc(t('feed_find', 'Find an activity'))}" aria-label="${esc(t('feed_find', 'Find an activity'))}"></label><button type="button" class="fmst-btn" data-act="several" aria-label="${esc(t('feed_several', 'All at once'))}" title="${esc(t('feed_several', 'All at once'))}">${fa('fa-ellipsis')}</button></div><div data-list></div>`,
        ready(host){
          const place = host.querySelector('[data-list]');
          const counts = () => { const now = new Set(on()); for (const kind of kinds) { const at = place.querySelector(`[data-count="${kind.id}"]`); if (at) at.textContent = t('feed_count', '{on} of {all}', { on:kind.options.filter((option) => now.has(option.type)).length, all:kind.options.length }); } const who = host.querySelector('[data-audience]'); if (who) who.textContent = audience(); };
          const draw = () => { place.innerHTML = list(); counts(); };
          const put = (types) => { record.set(path(), types, { soon:true }); };
          view.act = (act, hit) => {
            if (act === 'audience') menu(hit, [{ id:'company', label:t('feed_everyone', 'Everyone'), icon:'fa-building' }, ...departments.map((one) => ({ id:one.id, label:one.label, note:Array.isArray(record.get(`department_activity_types.${one.id}`)) ? t('feed_own', 'Its own choice') : '', icon:'fa-users' }))].map((one) => ({ ...one, on:one.id === view.scope })), (item) => { view.scope = item.id; draw(); });
            if (act === 'several') menu(hit, [{ id:'defaults', label:t('feed_defaults', 'Use the defaults'), icon:'fa-rotate-left' }, { id:'all', label:t('feed_all', 'Turn all on'), icon:'fa-toggle-on' }, { id:'none', label:t('feed_all_off', 'Turn all off'), icon:'fa-toggle-off' }], (item) => { put(item.id === 'all' ? options.map((option) => option.type) : item.id === 'none' ? [] : [...defaults]); draw(); });
          };
          draw();
          host.addEventListener('click', (event) => {
            const hit = event.target.closest('[data-kind]');
            if (!hit) return;
            const id = hit.dataset.kind, open = !view.open.has(id), fold = place.querySelector(`[data-fold="${id}"]`);
            view.open[open ? 'add' : 'delete'](id);
            hit.setAttribute('aria-expanded', String(open)); hit.lastElementChild.style.cssText = `transition:transform .2s;${open ? 'transform:rotate(90deg)' : ''}`;
            fold.classList.toggle('open', open); fold.inert = !open;
          });
          host.addEventListener('input', (event) => { if (event.target.dataset.find !== undefined) { view.say = event.target.value; draw(); } });
          host.addEventListener('change', (event) => {
            const type = event.target.dataset.activity;
            if (!type) return;
            put(event.target.checked ? [...new Set([...on(), type])] : on().filter((one) => one !== type));
            counts();
          });
          const renamed = () => draw();
          root.addEventListener('fm:terminology:updated', renamed);
          return () => root.removeEventListener('fm:terminology:updated', renamed);
        }
      };
    },
    act:(ctx, act, hit) => ctx.data.view.act(act, hit)
  });
  root.FirstMateFeedSettings = S;
})(window);
