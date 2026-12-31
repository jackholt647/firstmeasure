/* public/libraries/apps/settings/scope-artifacts.js
 *
 * What one project scope makes, kind by kind: its to-dos, documents, events, messages, materials and the rest, each a row
 * that opens in place into what it says, when it happens and its fields. It reads the scope's own definition
 * (v1/scopes/artifacts.ts), so what is changed here is the scope. Hosted by Settings › Project Scopes (scopes.js), in the
 * settings kit's look. `shared` is what scope-events.js draws with too.
 */
(function (root) {
  'use strict';
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const words = (v) => String(v ?? '').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[._-]+/g,' ').replace(/^./, c => c.toUpperCase());
  const array = (v) => Array.isArray(v) ? v : [];
  const json = (v) => JSON.stringify(v, null, 2);
  const t = (key, english, values) => { const out = root.PlatformLanguage?.text?.('settings-scopes', key, english, values) ?? english; return values ? String(out).replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all) : String(out); };
  const fa = (name) => `<i class="fa-solid ${name}" aria-hidden="true"></i>`;
  const TYPES = {
    todos:['To-dos','fa-list-check'], checklists:['Checklists','fa-clipboard-check'], documents:['Documents','fa-file-signature'],
    materials:['Materials','fa-boxes-stacked'], events:['Events','fa-calendar-days'], notifications:['Notifications','fa-bell'],
    communications:['Communications','fa-comments'], resources:['Labor & equipment','fa-helmet-safety'], fields:['Project fields','fa-sliders'],
    calls:['Calls','fa-phone'], transitions:['Scope transitions','fa-code-branch'], portal:['Customer Portal','fa-window-maximize'],
    workflows:['Visit workflows','fa-route'], payments:['Payments','fa-coins'], other:['Other outputs','fa-cubes']
  };
  const createDefaults = () => ({
    todos:{title:t('new_todo', 'New to-do'),message:'',assigned_role_ids:[],priority:0}, checklists:{title:t('new_checklist', 'New checklist'),kind:'todo',audience:'crew',items:[]},
    documents:{title:t('new_document', 'New document'),template_id:'',deliver:'none'}, events:{title:t('new_event', 'New calendar event'),event_type_default_id:'',kind:'project_work'},
    notifications:{title:t('new_notification', 'New notification'),body:'',target_role_ids:[]}, communications:{subject:'',to:'',text:''},
    calls:{title:t('new_call', 'New call'),list:{key:'',title:''}}, transitions:{template_id:'',instance_key:''}
  });
  const listFields = ['assigned_role_ids','assigned_user_ids','assigned_resource_group_ids','target_role_ids','target_user_ids','order_source_ids'];
  const jsonFields = ['selector','placement','items','steps','values','params','ui','default_from','default_value','controls','customer_access','customer_scheduling','confirmation','assignment_policy','celebration','defaults','frontend_action','recipients','list','target','config','labels','depends_on'];
  // Named as they are stored: under More, for who knows them.
  const rareFields = ['event_type_default_id','kind','workflow_id','document_type','instance_key','html','order_source_ids','assigned_resource_group_ids'];
  const roleFields = ['assigned_role_ids','target_role_ids'], personFields = ['assigned_user_ids','target_user_ids'];
  const FIELD = () => ({ title:t('f_name', 'Name'), label:t('f_name', 'Name'), message:t('f_details', 'Details'), description:t('f_details', 'Details'), body:t('f_message', 'Message'), text:t('f_message', 'Message'), subject:t('f_subject', 'Subject'), to:t('f_to', 'To'),
    assigned_role_ids:t('f_roles', 'Roles'), target_role_ids:t('f_tell_roles', 'Tell these roles'), assigned_user_ids:t('f_people', 'People'), target_user_ids:t('f_tell_people', 'Tell these people'), priority:t('f_priority', 'Priority, 0 to 9'), due_offset_minutes:t('f_due', 'Due after, in minutes'),
    template_id:t('f_template', 'Template'), deliver:t('f_deliver', 'Send it by'), audience:t('f_audience', 'For'), items:t('f_items', 'Items'), required:t('f_required', 'Required'), enabled:t('f_on', 'On'), crew_editable:t('f_crew_edit', 'The crew can change it'), show_in_todo_list:t('f_show_todo', 'Show in to-do lists'), color:t('f_color', 'Color') });

  // ---- Shared with what sets a scope off (scope-events.js) ------------------------------------------------------------
  const CSS = `
.sa-root{container-type:inline-size;display:grid;grid-template-columns:minmax(0,1fr);gap:14px}
.fmst .sa-tools{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.sa-tools:not(:has(>:not([hidden]))){display:none}
.fmst .sa-tools>.fmst-input{flex:1 1 200px}
.sa-list>.fmst-row{border-radius:0;text-align:left}
.sa-list>.fmst-row:first-child{border-radius:11px 11px 0 0}.sa-list>.fmst-row:last-child{border-radius:0 0 11px 11px}.sa-list>.fmst-row:only-child{border-radius:11px}
.sa-list>.fmst-row .fmst-go i{transition:transform .2s var(--fmst-ease)}
.sa-list>.fmst-row[aria-expanded=true] .fmst-go i{transform:rotate(180deg)}
.sa-list>.fmst-row.is-off{color:var(--fmst-muted)}
.fmst-card>.sa-detail.sa-detail{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;padding:2px 14px 18px 46px;border-top:0;animation:sa-in .2s var(--fmst-ease)}
.fmst-card>.sa-detail:only-child,.fmst-card>.sa-detail.is-new{padding:14px}
.fmst-card>.sa-detail.is-new+.fmst-row{border-top:1px solid var(--fmst-line)}
@keyframes sa-in{from{opacity:0;transform:translateY(-5px)}}
.sa-detail p{margin:0;color:var(--fmst-text-2);overflow-wrap:anywhere;white-space:pre-line}
.sa-detail .sa-quiet{color:var(--fmst-muted);font-size:12.5px}
.sa-top{display:flex;align-items:flex-start;gap:12px}.sa-top>div{flex:1;min-width:0;display:grid;gap:8px}
.sa-facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr));gap:10px 22px;margin:0}
.sa-facts div{min-width:0}.sa-facts dt{color:var(--fmst-muted);font-size:12.5px}.sa-facts dd{margin:1px 0 0;overflow-wrap:anywhere}
.sa-lines{display:grid;gap:7px;margin:0;padding:0;list-style:none}
.sa-lines li{display:grid;grid-template-columns:16px minmax(0,1fr);gap:9px;overflow-wrap:anywhere}
.sa-lines li>i{margin-top:3px;color:var(--fmst-faint);font-size:12px;text-align:center}
.sa-lines small{display:block;color:var(--fmst-muted);font-size:12.5px}
.sa-part{display:grid;gap:9px}
.sa-part>h4{margin:0;color:var(--fmst-text-2);font-size:13px;font-weight:650}
.sa-rule{display:grid;justify-items:start;gap:5px;padding:11px 13px;border-radius:10px;background:var(--fmst-soft)}
.sa-rule b{font-weight:600;overflow-wrap:anywhere}
.sa-rule.is-linked{box-shadow:0 0 0 2px var(--fmst-ink)}
.sa-rule>*{max-width:100%}
.sa-chips{display:flex;flex-wrap:wrap;gap:6px}
.fmst .sa-link{display:inline-flex;align-items:center;gap:7px;min-height:30px;color:var(--fmst-ink);font-weight:600;font-size:13px;overflow-wrap:anywhere}
.fmst .sa-link:hover{text-decoration:underline}.sa-link i{font-size:11px}
.sa-links{display:flex;flex-wrap:wrap;gap:2px 18px}
.sa-root details{min-width:0;width:100%}
.sa-root summary{width:fit-content;min-height:26px;color:var(--fmst-muted);font-size:12.5px;cursor:pointer}
.sa-root details[open]>summary{margin-bottom:8px}
.sa-root pre{max-height:300px;margin:0;padding:11px 12px;border-radius:9px;background:var(--fmst-soft);color:var(--fmst-text-2);font:11.5px/1.6 ui-monospace,Consolas,monospace;white-space:pre-wrap;overflow:auto;overflow-wrap:anywhere}
.sa-rule pre{background:var(--fmst-surface)}
.sa-form{display:grid;gap:14px}
.sa-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:13px}
.sa-field{display:grid;align-content:start;gap:5px;min-width:0;color:var(--fmst-muted);font-size:12.5px;font-weight:550}
.sa-field.wide{grid-column:1/-1}
.sa-field :is(input,select,textarea,.fmst-pick){color:var(--fmst-text);font-size:13.5px;font-weight:400}
.sa-field .fmst-input,.fmst .sa-field .fmst-pick{width:100%}.fmst .sa-field .fmst-pick>i{margin-left:auto}
.fmst .sa-field select{width:100%;min-height:36px;padding:0 9px;border:1px solid var(--fmst-line-2);border-radius:9px;background:var(--fmst-surface);font-family:inherit}
.fmst .sa-field select[multiple]{padding:5px}
.sa-field.is-json textarea{font:11.5px/1.6 ui-monospace,Consolas,monospace!important}
.sa-check{display:flex;align-items:center;gap:9px;color:var(--fmst-text);font-size:13.5px;font-weight:400;cursor:pointer}.sa-check input{width:16px;height:16px;margin:0!important;accent-color:var(--fmst-brand)}
.sa-item{display:flex;align-items:center;gap:7px;margin-bottom:7px}.sa-item .fmst-input{flex:1}.fmst .sa-item select{width:auto}
.sa-wrong:empty{display:none}
.sa-actions{display:flex;gap:8px}
@container(max-width:520px){.fmst-card>.sa-detail.sa-detail{padding-left:14px}.sa-fields{grid-template-columns:minmax(0,1fr)}.fmst .sa-field :is(input,select,textarea){font-size:16px}}
@media(prefers-reduced-motion:reduce){.sa-root *{animation:none!important;transition:none!important}}
`;
  function styles() { if (document.getElementById('scope-artifact-style')) return; const style = document.createElement('style'); style.id='scope-artifact-style'; style.textContent=CSS; document.head.appendChild(style); }
  const facts = (entries) => { const shown = entries.filter(([,v]) => v !== undefined && v !== '' && v !== null && !(Array.isArray(v) && !v.length)); return shown.length ? `<dl class="sa-facts">${shown.map(([label,value]) => `<div><dt>${esc(label)}</dt><dd>${esc(Array.isArray(value) ? value.join(', ') : value)}</dd></div>`).join('')}</dl>` : ''; };
  const raw = (title, value) => Object.keys(value || {}).length ? `<details><summary>${esc(title)}</summary><pre>${esc(json(value))}</pre></details>` : '';
  /** Conditions as sentences: the one condition contract's rules, or a map of what has to be equal. */
  function conditions(value) {
    const rules = array(value?.rules).length ? array(value.rules) : Object.entries(value || {}).filter(([key]) => !['match','rules'].includes(key)).map(([field, is]) => ({ field, operator:Array.isArray(is) ? 'in' : is === '' ? 'is_missing' : 'equals', value:is }));
    const say = { equals:t('c_is', 'is'), not_equals:t('c_is_not', 'is not'), in:t('c_any', 'is any of'), not_in:t('c_none', 'is none of'), contains:t('c_contains', 'contains'), is_present:t('c_there', 'is there'), is_missing:t('c_missing', 'is empty') };
    const plain = (is) => /^[a-z]+(_[a-z]+)+$/.test(is) ? is.replaceAll('_', ' ') : is;
    const line = (one) => array(one.rules).length ? array(one.rules).map(line).join(one.match === 'any' ? t('or_line', ' or ') : t('and_line', ' and ')) : `${words(String(one.field || '').replace(/^payload\./,'')).replace(/ id$/,'')} ${say[one.operator || 'equals'] || words(one.operator).toLowerCase()}${['is_present','is_missing'].includes(one.operator) ? '' : ` ${array(one.value).length ? one.value.map(plain).join(', ') : typeof one.value === 'object' ? json(one.value) : plain(one.value)}`}`;
    return rules.length ? `<p class="sa-quiet">${esc(value?.match === 'any' ? t('only_any', 'Only if one of these:') : t('only_if', 'Only if'))} ${rules.map(line).map(esc).join(value?.match === 'any' ? t('or_line', ' or ') : t('and_line', ' and '))}</p>` : '';
  }

  /** When it happens, short. The rest of what the server says about timing is under "Behind it". */
  function timing(say, event) {
    const said=String(say ?? ''), on=/^When this event targets “(.+)”$/.exec(said), after=/^Available after (.+)$/.exec(said);
    if (on) return `${words(event)} · ${on[1]}`;
    if (/^When this event /.test(said)) return words(event);
    if (after) return t('after', 'After {names}', { names:after[1] });
    if (/^(Initialized|Configured|Added to the project) when the scope starts/.test(said)) return t('at_start', 'When the scope starts');
    return /^When /.test(said) ? said : '';
  }

  function mount(host, options) {
    styles();
    const type = options.type, label = options.label || TYPES[type]?.[0] || '', glyph = (TYPES[type] || TYPES.other)[1];
    let data, selected=options.selected || '', query='', filter='all', editing=false, making=false, itemDraft=[];
    let leaveEditor = async () => true, keepNow = async () => true;
    const named = (ids, list) => array(ids).map(id => array(list).find(one => one.id===id)?.name || id);
    const roleNames = (ids) => named(ids, options.roles), personNames = (ids) => named(ids, options.people);
    const conditional = (item) => item.config.portal_kind==='page' || Object.keys(item.config.conditions || {}).length > 0 || item.triggers.some(one => !one.potential && Object.keys(one.conditions || {}).length);
    const bold = (title, small = '', icon = 'fa-circle') => `<li>${fa(icon)}<span>${esc(title)}${small ? `<small>${esc(small)}</small>` : ''}</span></li>`;
    function formula(value) {
      if (value == null) return t('worked_out', 'worked out');
      if (typeof value !== 'object') return String(value);
      if (value.ref) return words(value.ref).toLowerCase();
      const op={divide:'÷',multiply:'×',add:'+',subtract:'−'}[value.operator];
      if (op) return `${formula(value.left)} ${op} ${formula(value.right)}`;
      if (['ceil','floor'].includes(value.operator)) return formula(value.value);
      return t('worked_out', 'worked out');
    }
    function calendarTiming(c) {
      const placement=c.placement || {}, offset=placement.offset, name=c.group_title || t('its_work', 'the work it belongs to'), ends=placement.anchor==='end';
      if (placement.anchor==='span') return t('as_long_as', 'For as long as {name}', { name });
      if (!placement.anchor) return t('dates_on_project', 'Its date is chosen on the project');
      if (!offset || (!offset.expression && !Number(offset.value || 0))) return ends ? t('when_ends', 'When {name} ends', { name }) : t('when_starts', 'When {name} starts', { name });
      const amount=`${offset.expression ? formula(offset.expression) : Math.abs(Number(offset.value || 0))} ${words(offset.unit || 'minute').toLowerCase()}`, before=Number(offset.value)<0;
      return ends ? before ? t('before_end', '{amount} before {name} ends', { amount, name }) : t('after_end', '{amount} after {name} ends', { amount, name }) : before ? t('before_start', '{amount} before {name} starts', { amount, name }) : t('after_start', '{amount} after {name} starts', { amount, name });
    }
    const yes = (value) => value===true ? t('yes', 'Yes') : value===false ? t('no', 'No') : t('as_company', 'Same as the company');
    /** What it says or holds, in its own words. */
    function preview(item) {
      const c=item.config;
      if (type==='portal') {
        let content='';
        if(c.portal_kind==='checklist')content=facts([[t('p_sees', 'The customer sees it'),yes(c.access?.visible===true)],[t('p_checks', 'Can check items off'),yes(c.access?.can_complete)],[t('p_edits', 'Can change items'),yes(c.access?.can_edit_items)]]);
        if(c.portal_kind==='document')content=facts([[t('f_template', 'Template'),c.document?.template_id]]);
        if(c.portal_kind==='scheduling')content=facts([[t('p_reschedule', 'Customers can reschedule'),yes(c.policy?.enabled)]]);
        if(c.portal_kind==='handoff')content=facts([[t('p_step', 'Visit step'),c.step],[t('p_starts', 'Starts'),c.effect?.scope_template_id]])+conditions(c.conditions);
        if(c.portal_kind==='page')content=facts([[t('p_published', 'Published'),yes(!!c.published_version)],[t('p_path', 'Address'),c.path],[t('p_tab', 'Has a tab'),yes(!!c.in_navigation)]])+`<button type="button" class="sa-link" data-sa-page>${esc(t('open_page', 'Open the page'))}${fa('fa-arrow-right')}</button>`;
        if(c.source_view && !item.related_ids.length)content+=`<button type="button" class="sa-link" data-sa-source="${esc(c.source_view)}">${esc(t('change_it', 'Change it'))}${fa('fa-arrow-right')}</button>`;
        return content;
      }
      if (type==='todos') return `${item.description ? `<p>${esc(item.description)}</p>` : ''}${facts([[t('f_roles', 'Roles'),roleNames(c.assigned_role_ids)],[t('f_people', 'People'),personNames(c.assigned_user_ids)],[t('due', 'Due after'),c.due_offset_minutes ? t('minutes_count', '{count} minutes', { count:c.due_offset_minutes }) : '']])}`;
      if (type==='checklists') return `${item.description ? `<p>${esc(item.description)}</p>` : ''}${facts([[t('f_audience', 'For'),words(c.audience || (item.origin==='Scope definition' ? 'crew' : 'customer'))],[t('f_crew_edit', 'The crew can change it'),yes(c.crew_editable===true)]])}${array(c.items).length ? `<ul class="sa-lines">${array(c.items).map(entry=>bold(entry.title || entry.label || entry.text,entry.required ? t('f_required', 'Required') : '',entry.item_type==='rating' || c.kind==='quality' ? 'fa-star' : 'fa-check')).join('')}</ul>` : ''}`;
      if (type==='documents') return facts([[t('f_template', 'Template'),c.template_id || c.document_type || c.document_id],[t('f_deliver', 'Send it by'),c.deliver && c.deliver!=='none' ? words(c.deliver) : t('not_sent', 'Not sent')]]);
      if (type==='notifications') return `${c.body ? `<p>${esc(c.body)}</p>` : ''}${facts([[t('f_tell_roles', 'Tell these roles'),roleNames(c.target_role_ids)],[t('f_tell_people', 'Tell these people'),personNames(c.target_user_ids)]])}`;
      if (type==='materials' || type==='resources') return `${facts([[t('order_from', 'Ordered from'),c.order_source_ids],...Object.entries(c.selector || {}).filter(([k,v])=>k!=='match' && array(v).length).map(([k,v])=>[words(k).replace(/ ids$/,''),v.map(words)])])}${array(c.items).length ? `<ul class="sa-lines">${array(c.items).map(entry=>bold(entry.name || entry.title || entry.id,entry.metadata?.quantity_measurement ? t('from_measurement', 'From {name}', { name:words(entry.metadata.quantity_measurement).toLowerCase() }) : `${entry.quantity ?? ''} ${entry.unit || ''}`.trim(),'fa-box')).join('')}</ul>` : ''}${raw(t('pay', 'Pay'),c.compensation)}`;
      if (type==='events') return `<p>${esc(calendarTiming(c))}</p>${facts([[t('lasts', 'Lasts'),c.placement?.duration ? `${formula(c.placement.duration.expression ?? c.placement.duration.value)} ${words(c.placement.duration.unit || 'minute').toLowerCase()}` : ''],[t('comes_after', 'After'),array(c.depends_on).map(d => words(typeof d==='string' ? d : d.list_id))]])}`;
      if (type==='communications') return `${c.subject ? `<b>${esc(c.subject)}</b>` : ''}${c.text || c.message || item.description ? `<p>${esc(c.text || c.message || item.description)}</p>` : ''}${facts([[t('f_to', 'To'),typeof c.to==='object' ? json(c.to) : c.to],[t('goes_to', 'Goes to'),c.target ? words(c.target.custom_field_path || c.target.user_id || c.target.kind) : '']])}`;
      if (type==='fields') return c.values ? facts(Object.entries(c.values).map(([k,v])=>[words(k),typeof v==='object' ? json(v) : v])) : `${item.description ? `<p>${esc(item.description)}</p>` : ''}${facts([[t('kind_of_field', 'Kind'),words(c.type)],[t('f_required', 'Required'),yes(!!c.required)],[t('usual_answer', 'Starts as'),c.default_value == null ? '' : typeof c.default_value==='object' ? json(c.default_value) : c.default_value]])}`;
      if (type==='calls') return facts([[t('call_list', 'Call list'),c.list?.title || c.list_key],[t('f_roles', 'Roles'),roleNames(c.list?.assigned_role_ids)]]);
      if (type==='transitions') return facts([[t('starts_scope', 'Starts'),c.template_id || t('signed_scopes', 'The scopes in the signed proposal')]]);
      if (type==='workflows') return `<ul class="sa-lines">${array(c.steps).map(step=>bold(step.title,[step.description,step.action?.label].filter(Boolean).join(' · '),'fa-circle-dot')).join('')}</ul>`;
      return item.description ? `<p>${esc(item.description)}</p>` : '';
    }
    const ruleMarkup = (one) => `<article class="sa-rule"><b>${esc(one.label)}</b>${timing(one.when,one.event)===one.label ? '' : `<p class="sa-quiet">${esc(timing(one.when,one.event))}</p>`}${one.enabled ? '' : `<span class="fmst-chip">${esc(t('off', 'Off'))}</span>`}${conditions(one.conditions)}<button type="button" class="sa-link" data-sa-rule="${esc(one.rule_id)}" data-sa-event="${esc(one.event)}">${esc(t('see_automation', 'See the automation'))}${fa('fa-arrow-right')}</button></article>`;
    const tools = (on) => { host.querySelector('.sa-search').disabled=host.querySelector('.sa-filter').disabled=!on; };
    /** The open row's own part, under it. */
    function place(after, fresh = false) {
      host.querySelector('[data-sa-detail]')?.remove();
      const el=document.createElement('div'); el.className=`sa-detail${fresh ? ' is-new' : ''}`; el.dataset.saDetail='';
      if (after) after.after(el); else host.querySelector('[data-sa-list]').prepend(el);
      return el;
    }
    function detail() {
      tools(true);
      host.querySelectorAll('[data-sa-select]').forEach(row=>row.setAttribute('aria-expanded',String(row.dataset.saSelect===selected)));
      const item=data.artifacts.find(a=>a.id===selected), row=[...host.querySelectorAll('[data-sa-select]')].find(one=>one.dataset.saSelect===selected);
      if (!item || !row) { host.querySelector('[data-sa-detail]')?.remove(); return; }
      const el=place(row), primary=item.triggers.filter(one=>!one.potential), potential=item.triggers.filter(one=>one.potential), related=item.related_ids.map(id=>data.artifacts.find(a=>a.id===id)).filter(Boolean);
      el.innerHTML=`<div class="sa-top"><div>${preview(item)}</div>${item.editable_fields.length ? `<button type="button" class="fmst-btn" data-sa-edit>${fa('fa-pen')}${esc(t('change', 'Change'))}</button>` : ''}</div>
        ${primary.length ? `<section class="sa-part"><h4>${esc(t('when_it_happens', 'When it happens'))}</h4>${primary.map(ruleMarkup).join('')}</section>` : ''}
        ${related.length ? `<section class="sa-part"><h4>${esc(t('goes_with', 'Goes with'))}</h4><div class="sa-links">${related.map(a=>`<button type="button" class="sa-link" data-sa-related="${esc(a.id)}" data-sa-type="${esc(a.type)}">${fa((TYPES[a.type] || TYPES.other)[1])}${esc(a.title)}</button>`).join('')}</div></section>` : ''}
        <details><summary>${esc(t('behind', 'Behind it'))}</summary><div class="sa-part">${[item.timing,...item.notes].filter(Boolean).map(note=>`<p class="sa-quiet">${esc(note)}</p>`).join('')}${potential.map(ruleMarkup).join('')}<pre>${esc(json(item.config))}</pre></div></details>`;
      el.querySelector('[data-sa-page]')?.addEventListener('click',()=>root.Portal?.navigation?.push({tab:'web-editor',site:item.config.site_id,page:item.config.page_id}));
      el.querySelector('[data-sa-source]')?.addEventListener('click',event=>options.onNavigate?.(event.currentTarget.dataset.saSource));
      el.querySelector('[data-sa-edit]')?.addEventListener('click',()=>edit(item));
      el.querySelectorAll('[data-sa-rule]').forEach(btn=>btn.addEventListener('click',()=>options.onNavigate?.('automations',{rule:btn.dataset.saRule,event:btn.dataset.saEvent})));
      el.querySelectorAll('[data-sa-related]').forEach(btn=>btn.addEventListener('click',()=>options.onNavigate?.(btn.dataset.saType,{artifact:btn.dataset.saRelated})));
    }
    function renderResults() {
      const all=data.artifacts.filter(a=>a.type===type), items=all.filter(a=>(!query || `${json(a)} ${words(json(a))}`.toLowerCase().includes(query.toLowerCase())) && (filter==='all' || filter==='conditional' && conditional(a) || filter==='inactive' && !a.enabled));
      host.querySelector('.sa-search').closest('label').hidden=host.querySelector('.sa-filter').hidden=all.length<9;
      host.querySelector('[data-sa-list]').innerHTML=items.map(item=>`<button type="button" class="fmst-row ${item.enabled ? '' : 'is-off'}" data-sa-select="${esc(item.id)}" aria-expanded="false"><span class="fmst-row-icon">${fa(glyph)}</span><span class="fmst-row-text"><b>${esc(item.title)}</b>${timing(item.timing,item.triggers.find(one=>!one.potential)?.event) ? `<small>${esc(timing(item.timing,item.triggers.find(one=>!one.potential)?.event))}</small>` : ''}</span>${item.enabled ? conditional(item) ? `<span class="fmst-chip">${esc(t('sometimes', 'Sometimes'))}</span>` : '' : `<span class="fmst-chip">${esc(t('off', 'Off'))}</span>`}<span class="fmst-go">${fa('fa-chevron-down')}</span></button>`).join('') || `<div class="fmst-empty">${fa(glyph)}<b>${esc(all.length ? t('nothing_found', 'Nothing found') : t('nothing_yet', 'Nothing yet'))}</b></div>`;
      host.querySelectorAll('[data-sa-select]').forEach(btn=>btn.addEventListener('click',async()=>{ if(!await leaveEditor()) return; editing=false;selected=btn.dataset.saSelect===selected ? '' : btn.dataset.saSelect;detail();options.onSelect?.(selected); }));
      detail();
    }
    function fieldMarkup(field,value) {
      const name=FIELD()[field] || words(field).replace(/ ids$/,'');
      if (field === 'department_ids' || field === 'target_department_ids') return array(options.departments).length > 1 ? `<label class="sa-field">${esc(field === 'target_department_ids' ? t('tell_departments', 'Tell {name}', { name:options.departmentsLabel || '' }) : options.departmentsLabel)}<select multiple data-sa-field="${field}" data-sa-format="departments">${array(options.departments).map(department=>`<option value="${esc(department.id)}" ${array(value).includes(department.id) ? 'selected' : ''}>${esc(department.label)}</option>`).join('')}</select></label>` : '';
      if (field==='items' && type==='checklists') return `<div class="sa-field wide">${esc(name)}<div data-sa-items></div><div><button class="fmst-btn" type="button" data-sa-add-item>${fa('fa-plus')}${esc(t('add', 'Add'))}</button></div></div>`;
      if (field==='color') return `<label class="sa-field">${esc(name)}<span class="fmst-input"><input type="color" data-sa-field="color" data-sa-format="text" value="${esc(/^#[0-9a-f]{6}$/i.test(value) ? value : '#667085')}"></span></label>`;
      if (['enabled','required','crew_editable','show_in_todo_list'].includes(field)) return `<label class="sa-field"><span class="sa-check"><input type="checkbox" data-sa-field="${field}" data-sa-format="boolean" ${value ? 'checked' : ''}>${esc(name)}</span></label>`;
      const choices=field==='deliver' ? [['none',t('not_sent', 'Not sent')],['portal',t('d_portal', 'Customer portal')],['email',t('d_email', 'Email')]] : field==='audience' ? [['crew',t('a_crew', 'Crew')],['supervisor',t('a_supervisor', 'Supervisor')]] : field==='kind' && type==='checklists' ? [['todo',t('k_checklist', 'Checklist')],['quality',t('k_quality', 'Quality review')]] : null;
      if (choices) return `<label class="sa-field">${esc(name)}<select data-sa-field="${field}" data-sa-format="text">${choices.map(([v,say])=>`<option value="${v}" ${v===value ? 'selected' : ''}>${esc(say)}</option>`).join('')}</select></label>`;
      const who=roleFields.includes(field) ? options.roles : personFields.includes(field) ? options.people : null;
      if (who && options.menu) return `<div class="sa-field">${esc(name)}<input type="hidden" data-sa-field="${field}" data-sa-format="list" value="${esc(array(value).join(', '))}"><button type="button" class="fmst-pick" data-sa-who="${field}" aria-label="${esc(name)}"><span>${esc(named(value,who).join(', ') || t('nobody', 'Nobody chosen'))}</span>${fa('fa-chevron-down')}</button></div>`;
      const isJson=jsonFields.includes(field), list=listFields.includes(field), multiline=isJson || ['message','description','body','text','html'].includes(field), number=['priority','due_offset_minutes'].includes(field);
      const content=isJson ? json(value ?? (field==='items' || field==='depends_on' ? [] : {})) : list ? array(value).join(', ') : value ?? '';
      return `<label class="sa-field ${multiline ? 'wide' : ''}${isJson ? ' is-json' : ''}">${esc(name)}${multiline ? `<textarea class="fmst-words" rows="${isJson ? 5 : 3}" data-sa-field="${field}" data-sa-format="${isJson ? 'json' : 'text'}" spellcheck="${!isJson}">${esc(content)}</textarea>` : `<span class="fmst-input"><input data-sa-field="${field}" data-sa-format="${list ? 'list' : number ? 'number' : 'text'}" value="${esc(content)}" ${number ? 'type="number" min="0" step="1"' : 'type="text"'}></span>`}</label>`;
    }
    function edit(item, creating=false, usageId) {
      editing=true; making=creating;
      const usage = item?.edit_targets?.find(entry=>entry.id===usageId) || item?.edit_targets?.[0];
      const config=structuredClone(creating ? createDefaults()[type] : usage?.config || item.config);
      let saveTimer, saving, revision=0, savedRevision=0;
      const scheduleSave=()=>{ revision++; clearTimeout(saveTimer); if(!creating) saveTimer=setTimeout(()=>void save(),700); };
      const fields=creating ? Object.keys(config) : item.editable_fields.filter(field=>field in config || ['title','description','message','due_offset_minutes','assigned_role_ids','department_ids','target_department_ids'].includes(field));
      const rare=field=>rareFields.includes(field) && !(field==='kind' && type==='checklists') && !(creating && field==='event_type_default_id') || jsonFields.includes(field) && !(field==='items' && type==='checklists') && !creating;
      itemDraft=structuredClone(array(config.items));
      const nodes=[...new Map(data.artifacts.filter(a=>a.node_id && a.node_id!=='plan').map(a=>[a.node_id,a])).values()];
      const more=fields.filter(rare).map(field=>fieldMarkup(field,config[field])).join('')+(creating && type!=='checklists' ? `<label class="sa-field wide is-json">${esc(t('f_only_if', 'Only if'))}<textarea class="fmst-words" rows="3" spellcheck="false" data-sa-new-conditions>{}</textarea></label>` : '');
      const row=creating ? null : [...host.querySelectorAll('[data-sa-select]')].find(one=>one.dataset.saSelect===item.id);
      if (creating) { selected=''; host.querySelectorAll('[data-sa-select]').forEach(one=>one.setAttribute('aria-expanded','false')); host.querySelector('.fmst-empty')?.remove(); }
      place(row,creating).innerHTML=`<form class="sa-form">${item?.edit_targets?.length > 1 ? `<label class="sa-field">${esc(t('which_use', 'Where it is used'))}<select data-sa-usage>${item.edit_targets.map(entry=>`<option value="${esc(entry.id)}" ${entry.id===usage?.id ? 'selected' : ''}>${esc(entry.location)}</option>`).join('')}</select></label>` : ''}
        <div class="sa-fields">${fields.filter(field=>!rare(field)).map(field=>fieldMarkup(field,config[field])).join('')}${creating && type!=='checklists' ? `<label class="sa-field">${esc(t('f_at', 'At'))}<select data-sa-new-node><option value="plan">${esc(t('whole_scope', 'The whole scope'))}</option>${nodes.map(n=>`<option value="${esc(n.node_id)}">${esc(n.title)}</option>`).join('')}</select></label><label class="sa-field">${esc(t('f_when', 'When it'))}<select data-sa-new-hook><option value="onStarted">${esc(t('h_starts', 'Starts'))}</option><option value="onCompleted">${esc(t('h_done', 'Is done'))}</option><option value="onReady">${esc(t('h_ready', 'Can be started (one step only)'))}</option></select></label>` : ''}</div>
        ${more ? `<details><summary>${esc(t('more', 'More'))}</summary><div class="sa-fields">${more}</div></details>` : ''}<em class="fmst-wrong sa-wrong" role="alert" data-sa-error></em>
        <div class="sa-actions">${creating ? `<button type="submit" class="fmst-btn primary">${esc(t('add', 'Add'))}</button>` : ''}<button type="button" class="fmst-btn" data-sa-close>${esc(creating ? t('cancel', 'Cancel') : t('done', 'Done'))}</button></div></form>`;
      tools(false);
      host.querySelector('[data-sa-usage]')?.addEventListener('change', async event=>{ event.stopPropagation(); const value=event.target.value; if(await leaveEditor()) edit(item,false,value); else event.target.value=usage.id; });
      const renderItems=()=>{
        const target=host.querySelector('[data-sa-items]'); if(!target)return;
        target.innerHTML=itemDraft.map((entry,i)=>`<div class="sa-item"><span class="fmst-input"><input type="text" aria-label="${esc(t('f_items', 'Items'))} ${i+1}" data-sa-item-title="${i}" value="${esc(entry.title || entry.label || entry.text)}"></span><select aria-label="${esc(t('item_kind', 'Kind'))}" data-sa-item-type="${i}"><option value="todo" ${entry.item_type!=='rating' ? 'selected' : ''}>${esc(t('i_check', 'Check'))}</option><option value="rating" ${entry.item_type==='rating' ? 'selected' : ''}>${esc(t('i_rating', 'Rating'))}</option></select><button class="fmst-x" type="button" data-sa-remove-item="${i}" aria-label="${esc(t('remove', 'Remove'))}">${fa('fa-xmark')}</button></div>`).join('');
        target.querySelectorAll('[data-sa-item-title]').forEach(el=>el.addEventListener('input',()=>{itemDraft[Number(el.dataset.saItemTitle)].title=el.value;}));
        target.querySelectorAll('[data-sa-item-type]').forEach(el=>el.addEventListener('change',()=>{itemDraft[Number(el.dataset.saItemType)].item_type=el.value;}));
        target.querySelectorAll('[data-sa-remove-item]').forEach(btn=>btn.addEventListener('click',()=>{itemDraft.splice(Number(btn.dataset.saRemoveItem),1);renderItems();scheduleSave();}));
      };renderItems();
      host.querySelector('[data-sa-add-item]')?.addEventListener('click',()=>{itemDraft.push({id:`item_${root.crypto.randomUUID().slice(0,8)}`,title:t('new_item', 'New item'),item_type:'todo'});renderItems();scheduleSave();const last=[...host.querySelectorAll('[data-sa-item-title]')].at(-1);last?.focus();last?.select();});
      const form=host.querySelector('form');
      form.addEventListener('input',scheduleSave);
      form.addEventListener('change',scheduleSave);
      form.querySelectorAll('[data-sa-who]').forEach(btn=>btn.addEventListener('click',()=>{
        const field=btn.dataset.saWho,input=form.querySelector(`[data-sa-field="${field}"]`),list=roleFields.includes(field) ? options.roles : options.people,chosen=()=>input.value.split(',').map(v=>v.trim()).filter(Boolean);
        const items=array(list).map(one=>({id:one.id,label:one.name,on:chosen().includes(one.id)}));
        options.menu(btn,items,one=>{input.value=(one.on ? chosen().filter(id=>id!==one.id) : [...chosen(),one.id]).join(', ');one.on=!one.on;btn.firstElementChild.textContent=named(chosen(),list).join(', ') || t('nobody', 'Nobody chosen');scheduleSave();return false;});
      }));
      form.querySelectorAll('details').forEach(one=>one.addEventListener('toggle',()=>form.querySelectorAll('details[open] textarea').forEach(area=>{area.style.height='auto';area.style.height=`${Math.min(320,area.scrollHeight+2)}px`;})));
      const save=async()=>{
        clearTimeout(saveTimer);
        if(saving){if(!await saving)return false;return savedRevision===revision || save();}
        const error=host.querySelector('[data-sa-error]');
        const captured=revision;
        try {
          const changes={};
          form.querySelectorAll('[data-sa-field]').forEach(el=>{
            const format=el.dataset.saFormat,field=el.dataset.saField;
            if(format==='number' && el.value==='' && config[field]==null)return;
            const value=format==='departments'?[...el.selectedOptions].map(option=>option.value):format==='boolean'?el.checked:format==='json'?JSON.parse(el.value):format==='list'?el.value.split(',').map(v=>v.trim()).filter(Boolean):format==='number'?Number(el.value):el.value;
            if(creating || json(value)!==json(config[field]))changes[field]=value;
          });
          if(fields.includes('items') && type==='checklists' && (creating || json(itemDraft)!==json(config.items)))changes.items=structuredClone(itemDraft);
          if(!creating && !Object.keys(changes).length){savedRevision=captured;error.textContent='';return true;}
          const payload={expected_version:data.template.version,changes,...(creating?{type,trigger:{node_id:form.querySelector('[data-sa-new-node]')?.value,hook:form.querySelector('[data-sa-new-hook]')?.value,conditions:JSON.parse(form.querySelector('[data-sa-new-conditions]')?.value || '{}')}}:{artifact_id:item.id,...(usage?{usage_id:usage.id}:{})})};
          error.textContent='';options.onSaving?.();
          saving=(async()=>{
            try {
              const result=await root.PlatformAPI.scopes.saveArtifact(options.orgId,options.branchId,options.templateId,payload);
              data.template=result.template;
              Object.assign(config,structuredClone(changes));
              savedRevision=captured;
              selected=result.artifact_id || item?.id || selected;
              if(item){ item.id=selected; Object.assign(item.config,structuredClone(changes)); if(changes.title)item.title=changes.title; }
              if(usage)Object.assign(usage.config,structuredClone(changes));
              options.onSaved?.(result.template);
              error.textContent='';
              return true;
            }catch(e){error.textContent=e?.message || 'Not saved';options.onSaveError?.(e);return false;}
            finally{saving=null;}
          })();
          const success=await saving;
          if(success && !creating && savedRevision!==revision)return save();
          return success;
        }catch(e){error.textContent=e?.message || 'Not saved';options.onSaveError?.(e);return false;}
      };
      keepNow=save;
      leaveEditor=async()=>{
        if(!editing)return true;
        if(!creating && !await save())return false;
        clearTimeout(saveTimer);editing=false;making=false;return true;
      };
      host.querySelector('[data-sa-close]').addEventListener('click',async()=>{if(await leaveEditor())await load();});
      form.addEventListener('submit',async event=>{
        event.preventDefault();
        const button=form.querySelector('[type=submit]');if(button)button.disabled=true;
        if(await save()){if(creating){editing=false;making=false;query='';filter='all';await load();options.onSelect?.(selected);}}else if(button)button.disabled=false;
      });
      if(creating){const first=form.querySelector('input[type=text],textarea');first?.focus({preventScroll:true});first?.select?.();}
    }
    async function load() {
      const again=!!data;
      if(!again)host.innerHTML=`<div class="fmst-wait" role="status">${fa('fa-circle-notch fa-spin')}</div>`;
      try {
        data=await root.PlatformAPI.scopes.artifacts(options.orgId,options.branchId,options.templateId);if(!host.isConnected)return;
        host.innerHTML=`<div class="sa-root" data-kind="${esc(type)}"><div class="sa-tools"><label class="fmst-input">${fa('fa-magnifying-glass')}<input type="search" class="sa-search" placeholder="${esc(t('find_here', 'Search'))}" aria-label="${esc(t('find_here', 'Search'))}"></label><select class="fmst-pick sa-filter" aria-label="${esc(t('show', 'Show'))}"><option value="all">${esc(t('show_all', 'All'))}</option><option value="conditional">${esc(t('sometimes', 'Sometimes'))}</option><option value="inactive">${esc(t('off', 'Off'))}</option></select></div><div class="fmst-card sa-list" data-sa-list aria-label="${esc(label)}"></div></div>`;
        host.querySelector('.sa-search').addEventListener('input',e=>{e.stopPropagation();if(editing)return;query=e.target.value;renderResults();});
        host.querySelector('.sa-filter').addEventListener('change',e=>{e.stopPropagation();if(editing)return;filter=e.target.value;renderResults();});
        host.querySelector('.sa-filter').value=filter;renderResults();
        if(!again && selected)[...host.querySelectorAll('[data-sa-select]')].find(row=>row.dataset.saSelect===selected)?.scrollIntoView({block:'nearest'});
      }catch(e){if(host.isConnected){host.innerHTML=`<div class="fmst-empty" role="alert">${fa('fa-triangle-exclamation')}<b>${esc(e?.message || t('not_loaded', 'This could not be loaded.'))}</b><button class="fmst-btn" type="button">${esc(t('try_again', 'Try again'))}</button></div>`;host.querySelector('button').addEventListener('click',load);}}
    }
    load();
    /* canLeave: what is typed is saved first, and false keeps the person here. leave: the page is going, so it is only sent. */
    return { add:async () => { if (data && type in createDefaults() && await leaveEditor()) edit(null,true); }, canLeave:() => leaveEditor(), leave:async () => { if (editing && !making) await keepNow(); } };
  }
  root.FirstMateScopeArtifacts={mount,TYPES,creates:(type) => type in createDefaults(),shared:{ timing, esc, words, array, json, t, fa, facts, raw, conditions, styles }};
})(window);
