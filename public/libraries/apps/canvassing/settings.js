/* public/libraries/apps/canvassing/settings.js
 *
 * Canvassing's settings (manage_company_settings; docs/architecture/canvassing.md): what can happen at a door, and the
 * appointments a rep may book there. On the settings kit (docs/architecture/settings.md), so the gear in Canvassing and
 * Settings › Canvassing show the same pages. Saved with PUT /config, which writes the branch module; until an organization
 * changes the list it reads the config library's default live. After a save the page hears `fm:canvassing:settings`.
 */
(function(root){
  'use strict';
  const K = root.FirstMateSettingsKit;
  if (!K || !root.FirstMateAppSettings || root.FirstMateCanvassingSettings) return;
  const { esc, clean, object, array, clone, fa, group, row, toggle, input, button, menu, empty } = K, { t, may, adder, onAdd, swatches, grip, sortable, shift } = root.FirstMateAppSettings;
  const ICONS = ['fa-door-closed', 'fa-door-open', 'fa-house', 'fa-thumbs-down', 'fa-thumbs-up', 'fa-clock', 'fa-hourglass-half', 'fa-calendar-check', 'fa-ban', 'fa-hand', 'fa-comment', 'fa-comments', 'fa-phone', 'fa-envelope', 'fa-handshake', 'fa-user-check', 'fa-user-slash', 'fa-user-plus', 'fa-circle-check', 'fa-circle-xmark', 'fa-circle-question', 'fa-circle-info', 'fa-triangle-exclamation', 'fa-star', 'fa-flag', 'fa-tag', 'fa-bell', 'fa-key', 'fa-lock', 'fa-hammer', 'fa-wrench', 'fa-dollar-sign', 'fa-umbrella', 'fa-cloud-rain', 'fa-dog', 'fa-language'];
  const COLOURS = ['#64748b', '#2563eb', '#0e9384', '#16a34a', '#ca8a04', '#ea580c', '#dc2626', '#db2777', '#7c3aed'];
  // What an outcome does by itself.
  const DOES = [
    ['contact', 'fa-comments', () => t('canvassing_contact', 'Someone was spoken to'), () => t('canvassing_contact_tip', 'Counts toward the contact rate.')],
    ['lead_eligible', 'fa-user-plus', () => t('canvassing_lead', 'Can become a lead'), () => t('canvassing_lead_tip', 'The door can be turned into a lead.')],
    ['appointment', 'fa-calendar-check', () => t('canvassing_booked', 'Books an appointment'), () => t('canvassing_booked_tip', 'Opens the booking form. The knock counts once an appointment is booked.')],
    ['do_not_knock', 'fa-ban', () => t('canvassing_never', 'Never knock again'), () => t('canvassing_never_tip', 'Marks the door do not knock.')]
  ];
  const icon = (value) => /^fa-[a-z0-9-]{1,40}$/.test(clean(value)) ? value : 'fa-circle-question', colour = (value) => /^#[0-9a-f]{6}$/i.test(clean(value)) ? value : '#64748b';
  const pip = (one) => `<span class="fmas-pip" style="--pip:${esc(colour(one.color))}">${fa(icon(one.icon))}</span>`;
  function idFor(label, taken){ const base = clean(label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^[^a-z]+|_+$/g, '').slice(0, 36) || 'outcome'; let id = base, count = 2; while (taken.has(id)) id = `${base}_${count++}`; return id; }

  const S = K.create({ id:'canvassing', title:() => t('canvassing', 'Canvassing'), icon:'fa-map-location-dot' });
  const allowed = (ctx) => may('manage_company_settings') && ctx.can('canvassing.app');
  async function load(ctx){
    if (!root.CanvassingAPI) await root.FirstMateEmbeddableApps.ensureFiles(['/libraries/canvassing-api/canvassing-api.js']);
    ctx.data.config = await ctx.read('config', () => root.CanvassingAPI.config.get(ctx.org, { branchId:ctx.branch }));
  }
  const listOf = (outcomes) => array(outcomes).filter((one) => clean(one.label)).map((one, index) => { const { revisit_days, tags, ...rest } = one, days = Math.round(Number(revisit_days)), own = array(tags).map(clean).filter(Boolean).slice(0, 12); return { ...rest, label:clean(one.label).slice(0, 40), ...(days >= 1 ? { revisit_days:Math.min(730, days) } : {}), ...(own.length ? { tags:own } : {}), order:(index + 1) * 10 }; });
  async function save(ctx, patch){
    const result = object(await root.CanvassingAPI.config.save(ctx.org, patch, { branchId:ctx.branch }));
    ctx.data.config = { ...ctx.data.config, ...result }; ctx.fresh('config');
    root.dispatchEvent(new CustomEvent('fm:canvassing:settings', { detail:{ org:ctx.org, branch:ctx.branch, config:ctx.data.config } }));
    return ctx.data.config;
  }
  const outcomesOf = (ctx) => ctx.doc('outcomes', () => ({
    value:{ list:clone(array(ctx.data.config.outcomes)).sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0)).map((one) => ({ tags:[], ...one })) },
    write:async (value) => { await save(ctx, { outcomes:listOf(value.list) }); return null; }
  }));

  const note = (one) => [...DOES.filter(([key]) => one[key]).map(([, , label]) => label()), Number(one.revisit_days) ? t('canvassing_again', 'Again after {days} days', { days:one.revisit_days }) : '', ...array(one.tags)].filter(Boolean).join(' · ');
  function outcomes(ctx){
    const which = outcomesOf(ctx), all = array(which.get('list')), shown = all.filter((one) => !one.retired), hidden = all.filter((one) => one.retired);
    return {
      html:`${group(t('canvassing_happened', 'What can happen at a door'), `<div data-outcomes>${shown.map((one) => `<div class="fmst-row fmas-ordered">${grip()}<button type="button" class="fmas-open" data-go="outcomes|${esc(one.id)}">${pip(one)}<span class="fmst-row-text"><b>${esc(one.label)}</b>${note(one) ? `<small>${esc(note(one))}</small>` : ''}</span><span class="fmst-go">${fa('fa-chevron-right')}</span></button></div>`).join('')}</div>${all.length < 30 ? adder(t('canvassing_new', 'New outcome'), { max:40 }) : ''}`)}
        ${hidden.length ? group(t('canvassing_hidden', 'Hidden'), hidden.map((one) => row({ icon:pip(one), label:one.label, control:button(t('canvassing_show', 'Show again'), `data-act="show" data-id="${esc(one.id)}"`) })).join(''), { tip:t('canvassing_hidden_tip', 'Doors that already have one keep it.') }) : ''}`,
      ready:(view) => {
        sortable(view.querySelector('[data-outcomes]'), (from, to) => { which.set('list', [...shift(shown, from, to), ...hidden]); ctx.refresh(); });
        onAdd(view, (label) => { const id = idFor(label, new Set(all.map((one) => one.id))); which.set('list', [...shown, { id, label, color:'#2563eb', icon:'fa-circle-question', contact:true, lead_eligible:false, appointment:false, do_not_knock:false, tags:[] }, ...hidden]); ctx.go('outcomes', id); });
      }
    };
  }
  function outcome(ctx, at){
    const which = outcomesOf(ctx), one = which.get('list')[at], path = (key) => `list.${at}.${key}`, tags = array(one.tags);
    return {
      title:one.label,
      html:`<div data-doc="outcomes" data-at="${at}">
        ${group(t('canvassing_name', 'Name'), `<div class="fmst-block">${input(path('label'), { label:t('canvassing_name', 'Name'), attrs:'data-needed maxlength="40"' })}</div>`)}
        ${group(t('canvassing_does', 'What it means'), `${DOES.map(([key, symbol, label, tip]) => toggle(path(key), label(), { icon:symbol }).replace('class="fmst-row"', `class="fmst-row" title="${esc(tip())}"`)).join('')}${row({ icon:'fa-rotate-right', label:t('canvassing_revisit', 'Knock again after'), control:`<span class="fmst-input" style="width:112px"><input type="text" inputmode="numeric" maxlength="3" data-revisit value="${esc(one.revisit_days ?? '')}" placeholder="–" aria-label="${esc(t('canvassing_revisit_days', 'Days until the next knock'))}" style="text-align:right"><i>${esc(t('canvassing_days', 'days'))}</i></span>` })}`)}
        ${group(t('canvassing_looks', 'On the map'), `<div class="fmst-block"><span class="fmst-inline wrap">${swatches(path('color'), COLOURS.map((value) => [value, `<span class="fmas-colour" style="background:${value}"></span>`]), t('canvassing_colour', 'Colour'))}<label class="fmas-any" title="${esc(t('canvassing_any', 'Any colour'))}"><input type="color" data-path="${path('color')}" aria-label="${esc(t('canvassing_any', 'Any colour'))}"></label></span></div><div class="fmst-block">${swatches(path('icon'), [...new Set([icon(one.icon), ...ICONS])].map((value) => [value, fa(value), value.slice(3).replaceAll('-', ' ')]), t('canvassing_icon', 'Icon'))}</div>`)}
        ${group(t('canvassing_tags', 'Your tags'), `<div class="fmst-block"><span class="fmst-people">${tags.map((tag, index) => `<span class="fmst-tag">${esc(tag)}<button type="button" class="fmst-x" data-act="untag" data-index="${index}" aria-label="${esc(t('remove', 'Remove'))}">${fa('fa-xmark')}</button></span>`).join('')}</span></div>${tags.length < 12 ? adder(t('canvassing_tag', 'New tag'), { max:30 }) : ''}`)}
        <div class="fmst-foot">${button(t('canvassing_delete', 'Delete outcome'), 'data-act="delete"', { tone:'danger' })}</div></div>`,
      ready:(view) => {
        view.querySelector('[data-revisit]').addEventListener('change', (event) => { const days = Math.round(Number(event.target.value)); which.set(path('revisit_days'), days >= 1 ? Math.min(730, days) : null); event.target.value = days >= 1 ? Math.min(730, days) : ''; });
        onAdd(view, (tag) => { if (!tags.some((each) => each.toLowerCase() === tag.toLowerCase())) which.set(path('tags'), [...tags, tag]); ctx.refresh(); });
      }
    };
  }
  S.define({
    id:'outcomes', icon:'fa-door-open', title:() => t('canvassing_outcomes', 'Outcomes'), find:'canvassing door knock outcome not home interested do not knock revisit colour icon tags', allowed, load,
    draw(ctx, id){ const at = id ? array(outcomesOf(ctx).get('list')).findIndex((one) => one.id === id) : -1; return at >= 0 ? outcome(ctx, at) : outcomes(ctx); },
    changed(ctx, which, path, view){ if (path.endsWith('.label')) view.closest('.fmst').querySelector('[data-title]').textContent = which.get(path); if (path.endsWith('.color')) ctx.fill(view); },
    act(ctx, act, hit){
      const which = outcomesOf(ctx), list = which.get('list');
      if (act === 'show') { which.set(`list.${list.findIndex((one) => one.id === hit.dataset.id)}.retired`, false); ctx.refresh(); return; }
      const at = Number(hit.closest('[data-at]').dataset.at);
      if (act === 'untag') { which.set(`list.${at}.tags`, array(list[at].tags).filter((one, index) => index !== Number(hit.dataset.index))); ctx.refresh(); return; }
      ctx.confirm(hit, t('canvassing_delete_sure', 'Delete it'), async () => {
        const rest = list.filter((one, index) => index !== at);
        if (!rest.some((one) => !one.retired)) { ctx.say('wait', t('canvassing_last', 'One outcome has to stay.')); return; }
        ctx.say('saving');
        await which.flush();
        try { await save(ctx, { outcomes:listOf(rest) }); ctx.forget('outcomes'); ctx.say('saved'); ctx.go('outcomes', ''); }
        catch (error) {
          // Doors have it already: they keep it, and it is offered no more.
          if (!/outcome_in_use|already have the outcome/.test(`${error?.code} ${error?.message}`)) { ctx.say('failed', error?.message); return; }
          which.set(`list.${at}.retired`, true); await which.flush(); ctx.go('outcomes', ''); ctx.say('wait', t('canvassing_now_hidden', 'Doors already have it, so it is hidden.'));
        }
      });
    }
  });

  S.define({
    id:'appointments', icon:'fa-calendar-check', title:() => t('canvassing_appointments', 'Appointments'), find:'canvassing appointment types book at the door sales', allowed,
    async load(ctx){ await load(ctx); ctx.data.types = array((await ctx.read('types', () => root.PlatformAPI.appointments.catalog(ctx.org)))?.catalog?.presets).filter((one) => one?.id && one.status !== 'archived').map((one) => ({ id:clean(one.id), label:clean(one.label) || clean(one.id) })); },
    draw(ctx){
      const { types } = ctx.data, chosen = array(ctx.data.config.settings?.appointment_type_ids);
      if (!types.length) return empty('fa-calendar', t('canvassing_no_types', 'No appointment types yet'));
      ctx.doc('types', () => ({ value:{ on:types.map((one) => chosen.includes(one.id)) }, valid:(value) => value.on.some(Boolean) ? '' : t('canvassing_one_type', 'One has to stay on.'), write:async (value) => { await save(ctx, { appointment_type_ids:types.filter((one, index) => value.on[index]).map((one) => one.id) }); return null; } }));
      return `<div data-doc="types">${group(t('canvassing_bookable', 'A rep can book'), types.map((one, index) => toggle(`on.${index}`, one.label)).join(''))}</div>`;
    },
    // One stays on: a rep who can book has something to book.
    changed(ctx, which, path, view){ if (!array(which.get('on')).some(Boolean)) { which.set(path, true); ctx.fill(view); } }
  });
  root.FirstMateCanvassingSettings = S;
})(window);
