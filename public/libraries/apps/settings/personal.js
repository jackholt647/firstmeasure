/* public/libraries/apps/settings/personal.js
 *
 * Settings › My Settings (one person's language and left column) and Settings › AI Agents (what the assistant may do, what
 * it knows about the person, the agents inside apps), on the settings kit (docs/architecture/settings.md).
 */
(function(root){
  'use strict';
  const K = root.FirstMateSettingsKit;
  if (!K || root.FirstMatePersonalSettings) return;
  const { esc, clean, object, array, row, group, toggle, input, words, fold, seg, pick, flips, button, empty } = K;
  const t = (key, english, values) => { const out = root.PlatformLanguage?.text?.('settings', key, english, values) ?? english; return values ? String(out).replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all) : String(out); };

  // ---- My Settings --------------------------------------------------------------------------------------------------------
  const COLUMN = ['left_column_apps', 'left_column_todo_list', 'left_column_channels', 'left_column_agents'];
  const LISTS = () => [['apps', t('m_66652419b041ca', 'Apps')], ['todo', t('m_4bec39f8fa90dd', 'To Dos')], ['channels', t('m_dc8b4f6c066b30', 'Channels')], ['agents', t('my_agents', 'Agents')]];
  const my = K.create({ id:'my_settings', kept:['settings', 'profile', 'preferences'], icon:'fa-user-gear', title:() => t('m_6e5a74a20b5ea1', 'My Settings') });
  const width = () => root.Portal?.sidebarWidth;

  function languages({ translation = false, company = '' } = {}){
    const service = root.PlatformLanguage, packs = array(service?.supportedLanguages), at = company || service?.companyContext?.().locale || 'en-US', name = packs.find((pack) => pack.code === at)?.label || at;
    return [{ id:'', label:t('company_language_inherit', 'Use company language ({name})', { name }) }, ...(translation ? array(service?.translationLanguages) : packs).map(({ code, label }) => ({ id:code, label }))];
  }

  my.define({
    id:'my_settings', icon:'fa-user-gear', title:() => t('m_6e5a74a20b5ea1', 'My Settings'),
    async load(ctx){ ctx.data.preferences ||= object((await ctx.read('preferences', () => root.PlatformAPI.preferences.get())).preferences); },
    draw(ctx){
      const { language, column, translate } = ctx.options.may, first = ctx.data.preferences, company = first.company_locale;
      const doc = ctx.doc('preferences', () => ({
        value:{ ...first, interface_locale:first.interface_locale || '', language:first.language || '', auto_translate_messages:!!first.auto_translate_messages,
          sidebar_width:width()?.normalize?.(first.sidebar_width) || 250, left_column_apps:first.left_column_apps !== false, left_column_todo_list:!!first.left_column_todo_list, left_column_channels:!!first.left_column_channels, left_column_agents:!!first.left_column_agents,
          left_column_default_mode:first.left_column_default_mode || 'apps', left_column_behavior:first.left_column_behavior || 'adaptive', left_column_expansion_mode:first.left_column_expansion_mode || 'resize', resizable_left_column:first.resizable_left_column !== false,
          left_column_auto_collapse:Object.fromEntries(LISTS().map(([mode]) => [mode, first.left_column_auto_collapse?.[mode] ?? first.always_collapsible_left_column === true])) },
        write:async (value) => {
          const identity = root.Portal?.currentUser?.identity, before = root.PlatformLanguage?.context?.().locale;
          const saved = object((await root.PlatformAPI.preferences.patch({
            ...(language ? { interface_locale:value.interface_locale || null } : {}),
            ...(translate ? { language:value.language || null, auto_translate_messages:value.auto_translate_messages } : {}),
            ...(column ? { sidebar_width:Number(value.sidebar_width), ...Object.fromEntries(COLUMN.map((key) => [key, value[key]])), left_column_behavior:value.left_column_behavior,
              // Locked keeps the column as it is on screen now.
              ...(value.left_column_behavior === 'locked' && identity?.preferences?.left_column_behavior !== 'locked' ? { left_column_locked_expanded:root.Portal?.sidebarMode?.expanded?.() === true } : {}),
              left_column_default_mode:value.left_column_default_mode, left_column_auto_collapse:value.left_column_auto_collapse, resizable_left_column:value.resizable_left_column, left_column_expansion_mode:value.left_column_expansion_mode } : {})
          })).preferences);
          if (identity) identity.preferences = saved;
          root.dispatchEvent(new CustomEvent('fm:user-preferences:updated', { detail:{ preferences:saved } }));
          await root.PlatformLanguage?.refresh?.();
          // Another language is another page: every word on it changes.
          if (before !== root.PlatformLanguage?.context?.().locale) root.location.reload();
          return null;
        }
      }));
      const behaviors = [['adaptive', t('my_adaptive', 'Opens when you point at it')], ['tooltip', t('my_tooltip', 'Small, with names')], ['locked', t('my_locked', 'Stays how you leave it')], ['forced_collapsed', t('my_small', 'Always small')], ['forced_expanded', t('my_wide', 'Always wide')]].map(([id, label]) => ({ id, label }));
      const least = width()?.min || 220, most = width()?.max || 420, wide = t('m_7af6be7c241afb', 'Left column width');
      const html = `<div data-doc="preferences">
        ${language || translate ? group(t('my_language_group', 'Language'), `
          ${language ? row({ icon:'fa-language', label:t('m_6a345cd0072503', 'Interface language'), tip:t('my_language_tip', 'Reports use the company language.'), control:pick('interface_locale', languages({ company }), { label:t('m_6a345cd0072503', 'Interface language') }) }) : ''}
          ${translate ? `${row({ icon:'fa-comments', label:t('my_translate_to', 'Translate messages to'), control:pick('language', languages({ company, translation:true }), { label:t('my_translate_to', 'Translate messages to') }) })}${toggle('auto_translate_messages', t('m_c4030f56eb495c', 'Show translations automatically'), { icon:'fa-wand-magic-sparkles' })}` : ''}`) : ''}
        ${column ? group(t('m_292b7ebd649d77', 'Left column'), `
          ${row({ icon:'fa-list', label:t('my_shows', 'Shows'), control:flips(LISTS().map(([mode, label], index) => [COLUMN[index], label]), t('my_shows', 'Shows')) })}
          ${row({ icon:'fa-door-open', label:t('my_opens_on', 'Opens on'), control:pick('left_column_default_mode', LISTS().map(([id, label]) => ({ id, label })), { label:t('my_opens_on', 'Opens on') }) })}
          ${row({ icon:'fa-table-columns', label:t('my_behavior', 'Size'), control:pick('left_column_behavior', behaviors, { label:t('my_behavior', 'Size') }) })}
          ${fold('left_column_behavior=adaptive', `${row({ label:t('my_shrinks', 'Shrinks by itself in'), control:flips(LISTS().map(([mode, label]) => [`left_column_auto_collapse.${mode}`, label]), t('my_shrinks', 'Shrinks by itself in')) })}${row({ label:t('my_expands', 'When it opens'), control:seg('left_column_expansion_mode', [['resize', t('my_push', 'Move the page')], ['overlap', t('my_over', 'Cover the page')]], t('my_expands', 'When it opens')) })}`)}
          ${row({ icon:'fa-arrows-left-right', label:wide, control:`<span class="fmst-value" data-wide>${Number(doc.get('sidebar_width'))} px</span><input type="range" class="fmst-range" min="${least}" max="${most}" step="1" data-path="sidebar_width" data-as="number" aria-label="${esc(wide)}">` })}
          ${toggle('resizable_left_column', t('my_drag', 'Drag its edge to change the width'), { icon:'fa-grip-lines-vertical' })}`) : ''}
      </div>`;
      return { html, ready(view){
        // Dragging the column's own edge changes the same width.
        const moved = (event) => { const next = width()?.normalize?.(event.detail?.preferences?.sidebar_width); if (!next || doc.busy || next === Number(doc.get('sidebar_width'))) return; doc.take({ ...doc.value, sidebar_width:next }); ctx.fill(view); said(view, next); };
        root.addEventListener('fm:user-preferences:updated', moved);
        return () => root.removeEventListener('fm:user-preferences:updated', moved);
      } };
    },
    changed(ctx, which, path, view){ if (path === 'sidebar_width') { width()?.apply?.(which.get(path)); said(view, which.get(path)); } }
  });
  const said = (view, value) => { const at = view.querySelector('[data-wide]'); if (at) at.textContent = `${value} px`; };

  // ---- AI Agents ----------------------------------------------------------------------------------------------------------
  const ABOUT_MAX = 50000, NOT_LISTED = new Set(['assistant', 'notification_assistant', 'terminology_assistant', 'insights']);
  const ai = K.create({ id:'assistant', kept:['settings', 'profile', 'preferences'], icon:'fa-wand-magic-sparkles', title:() => t('m_b9c1b384e304f3', 'AI Agents') });
  const api = () => root.AssistantAPI, company = (ctx) => ctx.options.company === true;

  ai.define({
    id:'company', icon:'fa-wand-magic-sparkles', title:() => t('ai_assistant', 'Assistant'), find:'ai name instructions permissions actions data', allowed:company,
    async load(ctx){ ctx.data.settings ||= object((await ctx.read('settings', () => api().settings.load(ctx.org))).settings); },
    draw(ctx){
      const saved = ctx.data.settings, scope = object(saved.data_scope), sees = ['projects', 'contacts', 'stats', 'documents', 'schedule', 'activity'];
      ctx.doc('settings', () => ({
        value:{ ...saved, assistant_name:saved.assistant_name || '', custom_instructions:saved.custom_instructions || '', allow_actions:saved.allow_actions !== false, allow_notes:saved.allow_notes !== false, allow_messaging:saved.allow_messaging === true, data_scope:Object.fromEntries(sees.map((key) => [key, scope[key] !== false])) },
        write:async (value) => { await api().settings.save(ctx.org, value); return null; }
      }));
      const see = (key, label, icon, tip) => toggle(`data_scope.${key}`, label, { icon, tip });
      return `<div data-doc="settings">
        ${group('', `${row({ icon:'fa-id-badge', label:t('m_8cf345002184e5', 'Name'), control:input('assistant_name', { label:t('m_8cf345002184e5', 'Name'), width:'240px', attrs:'maxlength="80"' }) })}
          <div class="fmst-block"><span class="fmst-label">${esc(t('m_ba07c64e0b34c5', 'About your company'))}</span>${words('custom_instructions', { label:t('m_ba07c64e0b34c5', 'About your company'), max:ABOUT_MAX, placeholder:t('ai_about_hint', 'What you do, where you work, who your customers are') })}</div>`)}
        ${group(t('m_bda1d0ed0e9469', 'What it can do'), `
          ${toggle('allow_actions', t('m_e2b78d5640bd1b', 'Take actions'), { icon:'fa-list-check', tip:t('m_e4e3a9645b8bfc', 'Create and complete to-dos, move pipeline stages, schedule project events and run workflow actions.') })}
          ${toggle('allow_notes', t('m_4c784a7f6abe71', 'Post project notes'), { icon:'fa-note-sticky' })}
          ${toggle('allow_messaging', t('m_d496c8565dbd28', 'Send customer messages'), { icon:'fa-paper-plane', tip:t('ai_messages_tip', 'It always asks before it sends.') })}`)}
        ${group(t('m_a4de02818ea054', 'What it can see'), `
          ${see('projects', t('m_19156e80fc8a6e', 'Projects'), 'fa-folder-open')}${see('contacts', t('m_6fe082da60f3b0', 'Contacts'), 'fa-address-book')}${see('stats', t('m_bd451534def6c4', 'Stats'), 'fa-chart-line')}
          ${see('documents', t('m_5d7c7ad6033624', 'Documents'), 'fa-file-lines')}${see('schedule', t('m_fc05a804bd034c', 'Schedule'), 'fa-calendar-days')}${see('activity', t('m_42bd6990fd0088', 'Activity feed'), 'fa-clock-rotate-left')}`, { tip:t('m_160e44730df5ce', 'Limit the data it can read. Each person still sees only what their own permissions allow.') })}
      </div>`;
    }
  });

  ai.define({
    id:'you', icon:'fa-user', title:() => t('ai_you', 'For you'), find:'preferences memory memories remember', allowed:() => true,
    async load(ctx){
      const [profile, memory] = await Promise.all([ctx.read('profile', () => api().profile.load(ctx.org)), ctx.read('memories', () => api().memories.list(ctx.org))]);
      ctx.data.profile ||= object(profile.profile); ctx.data.memories = array(memory.memories);
    },
    draw(ctx){
      const me = ctx.data.profile, kept = ctx.data.memories;
      ctx.doc('profile', () => ({ value:{ instructions:me.instructions || '', memory_enabled:me.memory_enabled !== false }, write:async (value) => { await api().profile.save(ctx.org, value); return null; } }));
      for (const one of kept) ctx.doc(`memories:${one.id}`, () => ({ value:{ content:one.content || '' }, valid:(value) => clean(value.content) ? '' : t('ai_memory_empty', 'Remove it instead of leaving it empty.'), write:async ({ content }) => { await api().memories.update(ctx.org, one.id, content); one.content = content; return null; } }));
      const line = (one) => `<div class="fmst-row fmst-kept" data-doc="memories:${esc(one.id)}"><textarea class="fmst-words is-plain" rows="1" data-path="content" data-as="text" maxlength="1000" aria-label="${esc(t('ai_memory', 'Memory'))}"></textarea><button type="button" class="fmst-x" data-act="forget" data-id="${esc(one.id)}" aria-label="${esc(t('ai_forget', 'Forget'))}">${K.fa('fa-xmark')}</button></div>`;
      return { html:`
        <div data-doc="profile">${group('', `<div class="fmst-block"><span class="fmst-label">${esc(t('ai_with_you', 'How it should work with you'))}</span>${words('instructions', { label:t('ai_with_you', 'How it should work with you'), max:4000, placeholder:t('m_3d144e21ed6149', 'For example: Keep answers short and show money in whole dollars.') })}</div>${toggle('memory_enabled', t('ai_remembers', 'Remembers things about you'), { icon:'fa-bookmark' })}`)}</div>
        ${group(t('m_eb56489e082fd9', 'Saved memories'), `${kept.map(line).join('')}<div class="fmst-block fmst-inline"><span class="fmst-input" style="flex:1;width:auto"><input type="text" data-new maxlength="1000" autocomplete="off" aria-label="${esc(t('ai_add_memory', 'Something to remember'))}" placeholder="${esc(t('ai_add_memory', 'Something to remember'))}"></span>${button(t('ai_add', 'Add'), 'data-act="add"')}</div>`, { tools:kept.length > 1 ? button(t('ai_forget_all', 'Forget all'), 'data-act="clear"', { tone:'quiet' }) : '' })}`,
      ready(view){ view.querySelector('[data-new]').addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); view.querySelector('[data-act=add]').click(); } }); } };
    },
    async act(ctx, act, hit, view){
      const run = async (work) => { try { ctx.say('saving'); await work(); ctx.say('saved'); ctx.again('memories'); ctx.refresh(); } catch (error) { ctx.say('failed', error?.message); } };
      if (act === 'add') { const field = view.querySelector('[data-new]'), content = clean(field.value); if (!content) { field.focus(); return; } await run(() => api().memories.add(ctx.org, content)); ctx.host.querySelector('[data-new]')?.focus(); }
      if (act === 'forget') await run(() => api().memories.remove(ctx.org, hit.dataset.id));
      if (act === 'clear') ctx.confirm(hit, t('ai_forget_sure', 'Forget everything?'), () => run(() => api().memories.clear(ctx.org)));
    }
  });

  ai.define({
    id:'others', icon:'fa-robot', title:() => t('ai_in_apps', 'In your apps'), find:'agents comms chat stats automations', allowed:(ctx) => company(ctx) && array(ctx.options.agents).length > 0,
    draw(ctx, sub){
      const agents = ctx.options.agents;
      for (const one of agents) ctx.doc(`agent:${one.id}`, () => ({ value:{ ...object(one.settings), enabled:object(one.settings).enabled !== false, display_name:object(one.settings).display_name || one.title, custom_instructions:object(one.settings).custom_instructions || '' }, write:async (value) => { await root.AgentsAPI.settings.save(ctx.org, one.id, value); return null; } }));
      const one = agents.find((agent) => agent.id === sub);
      if (!one) return group('', agents.map((agent) => { const doc = ctx.doc(`agent:${agent.id}`); return `<div class="fmst-row" data-doc="agent:${esc(agent.id)}"><span class="fmst-row-icon">${K.fa('fa-robot')}</span><button type="button" class="fmst-row-text fmst-open" data-go="others|${esc(agent.id)}" data-fm-tooltip="${esc(agent.description || '')}"><b>${esc(doc.get('display_name'))}</b></button>${K.sw('enabled', doc.get('display_name'))}</div>`; }).join(''));
      const doc = ctx.doc(`agent:${one.id}`);
      return { title:doc.get('display_name'), html:`<div data-doc="agent:${esc(one.id)}">${group('', `${toggle('enabled', t('ai_on', 'On'), { icon:'fa-power-off' })}${row({ icon:'fa-id-badge', label:t('m_8cf345002184e5', 'Name'), control:input('display_name', { label:t('m_8cf345002184e5', 'Name'), width:'240px', attrs:'maxlength="80"' }) })}<div class="fmst-block"><span class="fmst-label">${esc(t('m_5b09ffb455fa80', 'Instructions'))}</span>${words('custom_instructions', { label:t('m_5b09ffb455fa80', 'Instructions'), max:20000 })}</div>`)}</div>` };
    }
  });

  // FirstMate's own administrators: what the assistant is told in every company.
  ai.define({
    id:'platform', icon:'fa-globe', title:() => t('ai_every_company', 'Every company'), allowed:(ctx) => company(ctx) && ctx.options.platform?.can_edit === true,
    draw(ctx){
      ctx.doc('platform', () => ({ value:{ instructions:ctx.options.platform.instructions || '' }, write:async ({ instructions }) => { await api().globalInstructions.save(ctx.org, instructions); return null; } }));
      return `<div data-doc="platform">${group('', `<div class="fmst-block">${words('instructions', { label:t('m_8bad1d5a384a61', 'Platform-wide instructions'), max:8000 })}</div>`, { tip:t('m_8bad1d5a384a61', 'Platform-wide instructions') })}</div>`;
    }
  });

  /** What decides which pages there are: read before they are listed. */
  async function assistant(orgId, isCompany){
    if (!api()) throw new Error(t('m_509d484132439c', 'Assistant settings failed to load.'));
    if (!isCompany) return { company:false };
    const [catalog, platform] = await Promise.all([Promise.resolve(root.AgentsAPI?.catalog(orgId)).catch(() => null), api().globalInstructions.load(orgId).catch(() => null)]);
    return { company:true, agents:array(catalog?.agents).filter((agent) => !NOT_LISTED.has(agent.id)), platform };
  }

  root.FirstMatePersonalSettings = { my, ai, assistant };
})(window);
