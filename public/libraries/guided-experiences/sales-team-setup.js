// The people page of a role setup: who of the company's users go to a kind of appointment (GP-144, GP-176,
// docs/architecture/guided-experiences.md "Who sells"). Two setups play it:
//   sales.team.setup  the salespeople (widget `sales-team-setup`): the Sales department's people and what each sells.
//   team.setup        anyone else a type needs (widget `team-setup`), such as repair technicians: the department and type
//                     come in the play's selections (`team_need`: department_id, role, preset_id), from the New
//                     appointment dialog's Set up and a type's Add users.
// One step that keeps its own pages:
//   people  every user of the organization in one list, ticked when they are one (you among them): someone in it
//           through a role or a group is ticked and stays; someone new is added by name and email, made a user and
//           invited. Each one ticked says what of the company's work they do, all of it to start with. The team setup
//           also lists the crews and outside companies, ticked when they can do the type's work.
//   done    who is set up, after the apply action wrote it (and the new ones were invited); Done finishes the setup.
// Lifted into flow steps (docs/architecture/flows.md, "Setups are flows"; flows phase 2): played as the widgets
// `sales-team-people` and `sales-team-done` (`team-people`, `team-done`), each page is a step of its own and its Back
// and Save move into the setup sheet's footer: the people page's Save is the step's Continue (`commit()`), Done is the
// setup's last Continue. The older widgets `sales-team-setup` and `team-setup` still draw both pages in one step.
// Everything it shows is read through the publication layer (sales-team-setup.status, team-setup.status); the writes
// are published actions run as the person: someone new is added with workforce.users.add and invited with
// workforce.users.invite.
const array = (value) => Array.isArray(value) ? value : [];
const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const clean = (value) => String(value ?? '').trim();
const PENDING = 'new-person:';
const isPending = (id) => String(id || '').startsWith(PENDING);
/** The page each lifted widget id draws, and whether it is the team setup. */
const LIFTED = { 'sales-team-people': { page: 'people', team: false }, 'sales-team-done': { page: 'done', team: false }, 'team-people': { page: 'people', team: true }, 'team-done': { page: 'done', team: true } };
/** The invites the last save sent, for the done step after it (by setup and organization; one setup plays at a time). */
const sent = new Map();
const initials = (name) => clean(name).split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || '?';

const css = `
.gxp{display:flex;flex-direction:column;gap:16px;min-width:0;padding:2px 0 8px;color:#101828}
.gxp p{margin:0;color:#475467;line-height:1.5}
.gxp-cards{display:flex;flex-direction:column;gap:10px}
.gxp-card{display:flex;flex-direction:column;gap:12px;padding:14px 16px;border:1px solid #e4e7ec;border-radius:14px;background:#fff;box-shadow:0 1px 2px rgba(16,24,40,.04)}
.gxp-card>header{display:flex;align-items:center;gap:12px;min-width:0}
.gxp-card>header>span:not(.gxp-avatar){flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:1px}
.gxp-card>header strong{font-size:14.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gxp-card>header small{font-size:12px;color:#667085;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gxp-avatar{flex:none;width:36px;height:36px;border-radius:50%;display:grid;place-items:center;background:rgba(var(--primary-rgb,217,48,37),.09);color:var(--primary,#d93025);font-size:12.5px;font-weight:750}
.gxp-remove{flex:none;width:32px;height:32px;border:0;border-radius:50%;background:transparent;color:#98a2b3;cursor:pointer;display:grid;place-items:center;font-size:13px}
.gxp-remove:hover{background:#f2f4f7;color:#475467}
.gxp-remove:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
.gxp-sells{display:flex;flex-direction:column;gap:8px}
.gxp-sells>b{font-size:11.5px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:#667085}
.gxp-chips{display:flex;flex-wrap:wrap;gap:8px}
.gxp-chip{display:inline-flex;align-items:center;gap:7px;min-height:34px;padding:6px 13px;border:1px solid #d0d5dd;border-radius:999px;background:#fff;font:inherit;font-size:13px;font-weight:600;line-height:1.25;color:#475467;cursor:pointer;text-align:left;transition:border-color .15s,background .15s,color .15s}
.gxp-chip i{display:none;font-size:11px}
.gxp-chip[aria-pressed=true]{border-color:var(--primary,#d93025);background:rgba(var(--primary-rgb,217,48,37),.07);color:var(--primary,#d93025)}
.gxp-chip[aria-pressed=true] i{display:inline}
.gxp-chip:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
.gxp-add{align-self:flex-start;display:inline-flex;align-items:center;gap:8px;height:40px;padding:0 15px;border:1px dashed #c4c9d2;border-radius:12px;background:#fff;font:inherit;font-size:13.5px;font-weight:650;color:#344054;cursor:pointer}
.gxp-add:hover{background:#f9fafb}
.gxp-add[aria-expanded=true]{border-style:solid;border-color:var(--primary,#d93025);color:var(--primary,#d93025)}
.gxp-menu{display:flex;flex-direction:column;gap:4px;padding:6px;border:1px solid #e4e7ec;border-radius:12px;background:#fff;box-shadow:0 12px 32px rgba(16,24,40,.14)}
.gxp-menu input{height:38px;box-sizing:border-box;border:1px solid #d0d5dd;border-radius:9px;padding:0 11px;font:inherit;font-size:14px;color:#101828;outline:none;min-width:0}
.gxp-menu input:focus{border-color:var(--primary,#d93025);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.12)}
.gxp-menu ul{list-style:none;margin:0;padding:0;max-height:240px;overflow:auto}
.gxp-menu li button{display:flex;align-items:center;gap:10px;width:100%;padding:8px;border:0;border-radius:8px;background:transparent;font:inherit;font-size:13.5px;color:#101828;text-align:left;cursor:pointer}
.gxp-menu li button:hover,.gxp-menu li button:focus-visible{background:#f2f4f7;outline:none}
.gxp-menu li button>span:last-child{display:flex;flex-direction:column;min-width:0}
.gxp-menu li small{font-size:11.5px;color:#667085;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gxp-menu .gxp-avatar{width:28px;height:28px;font-size:10.5px}
.gxp-menu-empty{padding:8px;font-size:12.5px;color:#667085}
.gxp-menu-new{display:flex;align-items:center;gap:9px;padding:9px 8px;border:0;border-top:1px solid #f2f4f7;background:transparent;font:inherit;font-size:13.5px;font-weight:650;color:var(--primary-readable,var(--primary,#d93025));cursor:pointer;text-align:left}
.gxp-menu-new:hover{background:rgba(var(--primary-rgb,217,48,37),.06)}
.gxp-newform{display:flex;flex-direction:column;gap:8px;padding:6px}
.gxp-newform>strong{font-size:13px;color:#344054}
.gxp-newform .gxp-actions{margin-top:0}
.gxp-newform .gxp-btn{height:36px;padding:0 13px;font-size:13px}
.gxp-toggle{display:flex;align-items:center;gap:12px;width:100%;padding:12px 14px;border:1px solid #e4e7ec;border-radius:13px;background:#fff;font:inherit;text-align:left;color:#101828;cursor:pointer}
.gxp-toggle span{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:2px}
.gxp-toggle strong{font-size:14px}
.gxp-toggle small{font-size:12px;color:#667085}
.gxp-switch{flex:none;position:relative;width:38px;height:22px;border-radius:999px;background:#d0d5dd;transition:background .15s}
.gxp-switch::after{content:'';position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(16,24,40,.2);transition:transform .15s}
.gxp-toggle[aria-checked=true]{border-color:var(--primary,#d93025);background:rgba(var(--primary-rgb,217,48,37),.04)}
.gxp-toggle[aria-checked=true] .gxp-switch{background:var(--primary,#d93025)}
.gxp-toggle[aria-checked=true] .gxp-switch::after{transform:translateX(16px)}
.gxp-toggle:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
.gxp-rows{display:flex;flex-direction:column;gap:8px}
.gxp-row{display:flex;align-items:center;gap:12px;padding:12px 14px;border:1px solid #e4e7ec;border-radius:13px;background:#fff}
.gxp-row div{flex:1 1 auto;min-width:0}
.gxp-row strong{display:block;font-size:14px}
.gxp-row small{display:block;font-size:12px;color:#667085;margin-top:2px}
.gxp-done{display:flex;align-items:flex-start;gap:10px}
.gxp-done>i{flex:none;margin-top:2px;font-size:18px;color:#067647}
.gxp-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:4px}
.gxp-spacer{flex:1 1 auto}
.gxp-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;height:42px;padding:0 18px;border:1px solid #d0d5dd;border-radius:12px;background:#fff;font:inherit;font-size:14px;font-weight:650;color:#344054;cursor:pointer}
.gxp-btn.primary{border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:var(--on-primary,#fff)}
.gxp-btn:disabled{opacity:.55;cursor:default}
.gxp-btn:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
.gxp-busy{display:flex;align-items:center;gap:10px;min-height:120px;justify-content:center;color:#475467}
.gxp-note{font-size:12.5px!important;color:#667085!important}
.gxp-error{color:#b42318!important;font-size:13px;margin:0}
.gxp-error:empty{display:none}
.gxp-list{display:flex;flex-direction:column;border:1px solid #e4e7ec;border-radius:14px;background:#fff;overflow:hidden}
.gxp-item{display:flex;flex-direction:column;gap:10px;padding:11px 14px;border-top:1px solid #f2f4f7}
.gxp-item:first-child{border-top:0}
.gxp-item[data-on=true]{background:rgba(var(--primary-rgb,217,48,37),.025)}
.gxp-pick{display:flex;align-items:center;gap:12px;width:100%;min-width:0;padding:0;border:0;background:transparent;font:inherit;color:inherit;text-align:left;cursor:pointer}
.gxp-pick:disabled{cursor:default}
.gxp-pick:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:3px;border-radius:8px}
.gxp-pick>span:not(.gxp-avatar):not(.gxp-check):not(.gxp-team-mark){flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:1px}
.gxp-pick strong{font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gxp-pick small{font-size:12px;color:#667085;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gxp-check{flex:none;width:22px;height:22px;border:1.5px solid #d0d5dd;border-radius:7px;background:#fff;display:grid;place-items:center;color:#fff;font-size:11px;transition:background .15s,border-color .15s}
.gxp-check i{opacity:0}
.gxp-pick[aria-checked=true] .gxp-check{border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:var(--on-primary,#fff)}
.gxp-pick[aria-checked=true] .gxp-check i{opacity:1}
.gxp-pick:disabled .gxp-check{opacity:.6}
.gxp-you{font-weight:600;color:#667085}
.gxp-item .gxp-sells{padding-left:34px}
.gxp-section{display:flex;flex-direction:column;gap:8px}
.gxp-section>b{font-size:11.5px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:#667085}
.gxp-team-mark{flex:none;width:36px;height:36px;border-radius:10px;display:grid;place-items:center;background:#f2f4f7;color:#475467;font-size:14px}
/* A phone: the page fills the sheet, its buttons along the bottom in reach of the thumb (as the appointment setup). */
@media(max-width:560px){
  .gxs-step:has(>.gxs-body>.gxp){justify-content:flex-start}
  .gxs-body:has(>.gxp){display:flex;flex-direction:column;flex:1 0 auto}
  .gxp{flex:1 0 auto}
  .gxp>.gxp-actions{margin-top:auto;padding-top:8px}
  .gxp>.gxp-actions .gxp-spacer{display:none}
  .gxp>.gxp-actions .gxp-btn{flex:1 1 0;min-width:0;height:46px;padding:0 12px}
  .gxp>.gxp-actions .gxp-btn.primary{flex-grow:2}
  .gxp-add{align-self:stretch;justify-content:center;height:44px}
}
@media(prefers-reduced-motion:reduce){.gxp *{transition:none!important}}
`;
function installStyle(){
  if (document.getElementById('gxp-css')) return;
  const style = document.createElement('style'); style.id = 'gxp-css'; style.textContent = css; document.head.append(style);
}

export function mountWidget(id, el, ctx){ return mount(el, ctx, LIFTED[id] || null); }
export function mount(el, ctx, lifted = null){
  installStyle();
  const { esc } = ctx;
  const L = (key, fallback, values) => { let text = ctx.L(key, fallback); for (const [name, value] of Object.entries(values || {})) text = text.split(`{${name}}`).join(String(value)); return text; };
  const copy = (entry) => typeof entry === 'string' ? entry : clean(ctx.L(entry, object(entry).text)) || clean(object(entry).text);
  const orgId = String(window.__APP?.userOrgId || window.Portal?.currentUser?.orgId || ctx.orgId || '');
  const target = { scope: 'organization', organizationId: orgId };
  // The team setup's department and type, from the play (booking.js staffSetup); the salesperson setup has none.
  const need = object(ctx.selections?.team_need);
  const team = (lifted ? lifted.team : ctx.step?.widget === 'team-setup') || !!clean(need.department_id);
  const setupId = team ? 'team.setup' : 'sales.team.setup';
  const invoke = async (action, input, key) => { const response = await window.PlatformAPI.publication.invoke(orgId, action, target, input, { idempotencyKey: `${setupId}:${key}:${orgId}:${crypto.randomUUID()}` }); return object(response?.value ?? response?.result ?? response); };
  // page: 'people' or 'done'. adding: the new-person form is open. rows: the people ticked. able: the crews and companies ticked.
  let loadFailed = '';
  let alive = true, busy = false, page = lifted?.page || 'people', status = {}, services = [], people = [], rows = [], teams = [], able = [], adding = false, invited = null;
  ctx.place?.keep?.(() => ({ page, rows, able, adding, invited }));

  const errorLine = '<p class="gxp-error" role="alert" data-gxp-error></p>';
  const fail = (error) => { const node = el.querySelector('[data-gxp-error]'); if (node) node.textContent = clean(error?.message) || L('gx_sales_error', 'That didn’t work. Try again.'); };
  const heading = el.closest('.gxs-step')?.querySelector('.gxs-titlebar h2'), stepHeading = heading?.innerHTML || '';
  function title(value){ ctx.setTitle?.(value); if (heading) heading.innerHTML = value ? esc(value) : stepHeading; }
  const personOf = (id) => people.find((entry) => entry.id === id);
  const rowOf = (id) => rows.find((entry) => entry.user_id === id);
  const serviceLabel = (id) => services.find((entry) => entry.id === id)?.label || id;
  // The type's name inside a sentence: "roof repair appointments" (a name that starts with an acronym is kept).
  const typeLabel = () => { const label = clean(status.type?.label); return !label ? L('gx_team_these', 'these') : /^[A-Z][a-z]/.test(label) ? label.charAt(0).toLowerCase() + label.slice(1) : label; };
  const technician = () => status.role === 'technician' || need.role === 'technician';
  // The work a newly ticked person does to start with: the type's work (a roof repair), or all of it.
  const startWork = () => { const work = array(status.type?.work).filter((id) => services.some((service) => service.id === id)); return work.length ? [...work] : services.map((service) => service.id); };
  const term = (path, fallback) => clean(window.PlatformTerminology?.get?.(path, fallback) || window.Portal?.terminology?.get?.(path, fallback)) || fallback;
  function report(){
    const list = rows.map(({ user_id, service_ids }) => ({ user_id, service_ids })), names = [...rows.map((row) => row.name), ...able.map((key) => teams.find((entry) => entry.key === key)?.name).filter(Boolean)].join(', ');
    ctx.change(team ? { members: list } : { salespeople: list }, names);
  }

  // ── Who of your users ──────────────────────────────────────────────────
  function sub(person, row){
    if (row?.via === 'role') return team ? L('gx_team_via_role', 'Through their role') : L('gx_sales_via_role', 'In Sales through their role');
    if (row?.via === 'group') return team ? L('gx_team_via_group', 'Through their team') : L('gx_sales_via_group', 'In Sales through their team');
    if (isPending(person.id)) return L('gx_sales_new', 'New · {email}', { email: person.email });
    return person.status === 'invited' ? L('gx_sales_invited', 'Hasn’t joined yet') : person.email;
  }
  function item(person){
    const row = rowOf(person.id), on = !!row, locked = !!row && row.via !== 'direct';
    const you = person.id === status.you ? ` <span class="gxp-you">${esc(L('gx_sales_you', '(you)'))}</span>` : '';
    const chips = on && services.length ? `<div class="gxp-sells" role="group" aria-label="${esc(team ? L('gx_team_does_label', 'What {name} does', { name: person.name }) : L('gx_sales_sells_label', 'What {name} sells', { name: person.name }))}"><b>${esc(team ? L('gx_team_does', 'Does') : L('gx_sales_sells', 'Sells'))}</b><div class="gxp-chips">${services.map((service) => `<button type="button" class="gxp-chip" data-gxp-sell="${esc(service.id)}" aria-pressed="${row.service_ids.includes(service.id)}"><i class="fas fa-check" aria-hidden="true"></i>${esc(service.label)}</button>`).join('')}</div></div>` : '';
    return `<div class="gxp-item" data-gxp-item="${esc(person.id)}" data-on="${on}">
      <button type="button" class="gxp-pick" role="checkbox" data-gxp-pick aria-checked="${on}" ${locked ? 'disabled' : ''}><span class="gxp-check" aria-hidden="true"><i class="fas fa-check"></i></span><span class="gxp-avatar" aria-hidden="true">${esc(initials(person.name))}</span><span><strong>${esc(person.name)}${you}</strong><small>${esc(sub(person, row))}</small></span></button>
      ${chips}
    </div>`;
  }
  function teamItem(entry){
    const on = able.includes(entry.key);
    return `<div class="gxp-item" data-gxp-team="${esc(entry.key)}" data-on="${on}"><button type="button" class="gxp-pick" role="checkbox" data-gxp-pick aria-checked="${on}"><span class="gxp-check" aria-hidden="true"><i class="fas fa-check"></i></span><span class="gxp-team-mark" aria-hidden="true"><i class="fas ${entry.type === 'resource_group' ? 'fa-users' : 'fa-building'}"></i></span><span><strong>${esc(entry.name)}</strong><small>${esc(entry.type === 'resource_group' ? term('workforce.resource_group_singular', 'Crew') : term('workforce.organization_connection_singular', 'Subcontractor'))}</small></span></button></div>`;
  }
  function newForm(){
    return `<div class="gxp-menu" data-gxp-menu><form class="gxp-newform" data-gxp-newform novalidate><strong>${esc(L('gx_sales_new_title', 'Someone new'))}</strong>
      <input type="text" data-gxp-new-name autocomplete="off" placeholder="${esc(L('gx_sales_new_name', 'Name'))}" aria-label="${esc(L('gx_sales_new_name', 'Name'))}">
      <input type="email" data-gxp-new-email autocomplete="off" inputmode="email" autocapitalize="off" spellcheck="false" placeholder="${esc(L('gx_sales_new_email', 'Email'))}" aria-label="${esc(L('gx_sales_new_email', 'Email'))}">
      <p class="gxp-note">${esc(L('gx_sales_new_hint', 'They become one of your users, and we email them an invite to the app.'))}</p>
      <p class="gxp-error" role="alert" data-gxp-new-error></p>
      <div class="gxp-actions"><button type="button" class="gxp-btn" data-gxp-new-cancel>${esc(L('gx_ui_cancel', 'Cancel'))}</button><button type="submit" class="gxp-btn primary">${esc(L('gx_sales_new_add', 'Add'))}</button></div></form></div>`;
  }
  function drawPeople(focus = ''){
    title(!team ? '' : technician() ? L('gx_team_title_technician', 'Which of your users are repair technicians?') : L('gx_team_title', 'Who goes to {type}?', { type: typeLabel() }));
    const lead = !team ? L('gx_sales_lead_users', 'Check everyone who goes to sales appointments. Add someone new if they aren’t one of your users yet.')
      : technician() ? L('gx_team_lead_technician', 'Check everyone who goes to {type} appointments. Add someone new if they aren’t one of your users yet.', { type: typeLabel() })
      : L('gx_team_lead', 'Check everyone who can go to {type} appointments. Add someone new if they aren’t one of your users yet.', { type: typeLabel() });
    // You first, then everyone else as the server sorted them; someone new last.
    const ordered = [...people.filter((person) => person.id === status.you), ...people.filter((person) => person.id !== status.you)];
    el.innerHTML = `<div class="gxp" data-gxp-page="people">
      <p>${esc(lead)}</p>
      ${ordered.length ? `<div class="gxp-list" role="group" aria-label="${esc(L('gx_sales_users', 'Your users'))}">${ordered.map(item).join('')}</div>` : ''}
      ${adding ? newForm() : status.can?.add_people ? `<button type="button" class="gxp-add" data-gxp-new><i class="fas fa-user-plus" aria-hidden="true"></i>${esc(L('gx_sales_add_new', 'Add someone new'))}</button>` : ''}
      ${team && teams.length ? `<div class="gxp-section"><b>${esc(L('gx_team_teams', '{crews} and {subs} that can do these', { crews: term('workforce.resource_group_plural', 'Crews'), subs: term('workforce.organization_connection_plural', 'subcontractors').toLowerCase() }))}</b><div class="gxp-list">${teams.map(teamItem).join('')}</div></div>` : ''}
      ${errorLine}
      ${lifted ? '' : `<div class="gxp-actions">
        ${ctx.canBack?.() === true ? `<button type="button" class="gxp-btn" data-gxp-back><i class="fas fa-arrow-left" aria-hidden="true"></i>${esc(L('gx_ui_back', 'Back'))}</button>` : ''}
        <span class="gxp-spacer"></span>
        <button type="button" class="gxp-btn primary" data-gxp-save>${esc(team ? L('gx_ui_save', 'Save') : L('gx_sales_save', 'Save salespeople'))}</button>
      </div>`}
    </div>`;
    el.querySelectorAll('[data-gxp-item]').forEach((node) => {
      const id = node.dataset.gxpItem, person = personOf(id); if (!person) return;
      node.querySelector('[data-gxp-pick]').addEventListener('click', () => {
        const row = rowOf(id);
        if (row && row.via !== 'direct') return;
        if (row) { rows = rows.filter((entry) => entry !== row); if (isPending(id)) people = people.filter((entry) => entry.id !== id); }
        else rows.push({ user_id: id, name: person.name, email: person.email, via: 'direct', service_ids: startWork() });
        report(); drawPeople(`[data-gxp-item="${CSS.escape(id)}"] [data-gxp-pick]`);
      });
      // A press changes its own state in place; nothing it landed on is drawn again.
      node.querySelectorAll('[data-gxp-sell]').forEach((button) => button.addEventListener('click', () => {
        const row = rowOf(id); if (!row) return;
        const service = button.dataset.gxpSell, on = row.service_ids.includes(service);
        row.service_ids = on ? row.service_ids.filter((entry) => entry !== service) : [...row.service_ids, service];
        button.setAttribute('aria-pressed', String(!on)); report();
      }));
    });
    el.querySelectorAll('[data-gxp-team]').forEach((node) => node.querySelector('[data-gxp-pick]').addEventListener('click', (event) => {
      const key = node.dataset.gxpTeam, on = able.includes(key);
      able = on ? able.filter((entry) => entry !== key) : [...able, key];
      event.currentTarget.setAttribute('aria-checked', String(!on)); node.dataset.on = String(!on); report();
    }));
    el.querySelector('[data-gxp-new]')?.addEventListener('click', () => { adding = true; drawPeople('[data-gxp-new-name]'); });
    el.querySelector('[data-gxp-new-cancel]')?.addEventListener('click', () => { adding = false; drawPeople('[data-gxp-new]'); });
    el.querySelector('[data-gxp-newform]')?.addEventListener('submit', (event) => {
      event.preventDefault();
      const name = clean(el.querySelector('[data-gxp-new-name]').value), email = clean(el.querySelector('[data-gxp-new-email]').value).toLowerCase();
      const problem = el.querySelector('[data-gxp-new-error]');
      if (!name) { problem.textContent = L('gx_sales_new_need_name', 'Give their name.'); el.querySelector('[data-gxp-new-name]').focus(); return; }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { problem.textContent = L('gx_sales_new_need_email', 'Give an email we can send their invite to.'); el.querySelector('[data-gxp-new-email]').focus(); return; }
      if (people.some((person) => person.email === email)) { problem.textContent = L('gx_sales_new_taken_tick', 'Someone here already has that email. Check them in the list.'); return; }
      const id = `${PENDING}${crypto.randomUUID().slice(0, 12)}`;
      people.push({ id, name, email, status: 'invited' });
      rows.push({ user_id: id, name, email, via: 'direct', service_ids: startWork() });
      adding = false; report(); drawPeople('[data-gxp-new]');
    });
    el.querySelector('[data-gxp-back]')?.addEventListener('click', () => ctx.back?.());
    el.querySelector('[data-gxp-save]')?.addEventListener('click', (event) => save(event.currentTarget));
    if (focus) el.querySelector(focus)?.focus({ preventScroll: false });
  }

  /** Saves who goes; true when it saved. Lifted, the footer's Save is the step's Continue and waits for it. */
  async function save(button){
    if (busy) return false;
    if (!rows.length && !able.length) { fail({ message: team ? L('gx_team_none', 'Check at least one person.') : L('gx_sales_none', 'Add at least one salesperson.') }); return false; }
    if (services.length && rows.some((row) => !row.service_ids.length)) { fail({ message: team ? L('gx_team_does_none', 'Pick at least one kind of work {name} does.', { name: rows.find((row) => !row.service_ids.length).name }) : L('gx_sales_sells_none', 'Pick at least one kind of work {name} sells.', { name: rows.find((row) => !row.service_ids.length).name }) }); return false; }
    busy = true; if (button) button.disabled = true;
    const shown = el.querySelector('[data-gxp-error]'); if (shown) shown.textContent = '';
    try {
      // Someone new is made a user of the organization first, so the save names them by id.
      const asked = [];
      for (const row of rows.filter((entry) => isPending(entry.user_id))) {
        const pending = row.user_id;
        const response = await window.PlatformAPI.publication.invoke(orgId, 'workforce.users.add', target, { name: row.name, email: row.email }, { idempotencyKey: `${setupId}:person:${orgId}:${pending}` });
        const user = object(object(response?.value ?? response?.result ?? response).user);
        if (!user.id) throw new Error(L('gx_sales_add_failed', '{name} could not be added. Try again.', { name: row.name }));
        const person = personOf(pending);
        if (person) Object.assign(person, { id: user.id, name: clean(user.name) || row.name, email: clean(user.email) || row.email, status: 'invited' });
        row.user_id = user.id; asked.push(user.id);
      }
      report();
      const members = rows.map(({ user_id, service_ids }) => ({ user_id, service_ids }));
      const saved = team
        ? await invoke('team.setup.apply', { department_id: clean(need.department_id), ...(clean(need.preset_id) ? { preset_id: clean(need.preset_id) } : {}), ...(['technician', 'people'].includes(need.role) ? { role: need.role } : {}), members, teams: able.map((key) => { const entry = teams.find((row) => row.key === key); return { type: entry.type, id: entry.id }; }) }, 'apply')
        : await invoke('sales.team.setup.apply', { salespeople: members }, 'apply');
      status = { ...status, ...saved };
      // Every new user is invited: they have to sign in to see their appointments.
      invited = null;
      if (asked.length && status.can?.invite) {
        try {
          const value = await invoke('workforce.users.invite', { user_ids: asked }, 'invite');
          invited = { sent: Number(value.sent || 0), failed: array(value.invites).filter((entry) => !entry.ok).map((entry) => personOf(entry.user_id)?.name || entry.user_id) };
        } catch (error) { invited = { sent: 0, failed: asked.map((id) => personOf(id)?.name || id) }; }
      }
      // Scheduling and the New appointment dialog read who can go again.
      const windows = new Set([window]); try { if (window.top.location.origin === location.origin) windows.add(window.top); } catch (_) {}
      windows.forEach((win) => win.dispatchEvent(new win.CustomEvent('fm:workforce:updated', { detail: { source: setupId } })));
      sent.set(`${setupId}:${orgId}`, invited);
      if (!alive || lifted) return true;
      page = 'done'; draw(); ctx.syncBack?.(); el.closest('.gxs-step')?.scrollTo?.({ top: 0 });
      return true;
    } catch (error) { if (alive) fail(error); return false; }
    finally { busy = false; if (button?.isConnected) button.disabled = false; }
  }

  // ── Set up ─────────────────────────────────────────────────────────────
  function drawDone(){
    title(!team ? L('gx_sales_done_title', 'Your salespeople are set up') : technician() ? L('gx_team_done_title_technician', 'Your repair technicians are set up') : L('gx_team_done_title', 'Who goes to {type} is set up', { type: typeLabel() }));
    const does = (row) => !services.length ? '' : row.service_ids.length === services.length ? (team ? L('gx_team_done_all', 'Does all of your work') : L('gx_sales_done_all', 'Sells all of your work')) : row.service_ids.map(serviceLabel).join(', ');
    const body = team ? L('gx_team_done_body', '{type} appointments can go to them now. Change this in People › Departments.', { type: typeLabel() }) : L('gx_sales_done_body', 'Sales appointments can go to them now. Change who sells in People › Departments.');
    const marked = teams.filter((entry) => able.includes(entry.key));
    el.innerHTML = `<div class="gxp" data-gxp-page="done">
      <div class="gxp-done" role="status"><i class="fas fa-circle-check" aria-hidden="true"></i><p>${esc(body.charAt(0).toUpperCase() + body.slice(1))}${invited?.sent ? ` ${esc(invited.sent === 1 ? L('gx_sales_done_invited_one', 'We emailed 1 invite to the app.') : L('gx_sales_done_invited', 'We emailed {n} invites to the app.', { n: invited.sent }))}` : ''}</p></div>
      ${invited?.failed?.length ? `<p class="gxp-error" role="alert">${esc(L('gx_sales_done_invite_failed', 'These invites didn’t go out: {names}. Send them from People.', { names: invited.failed.join(', ') }))}</p>` : ''}
      <div class="gxp-rows">${rows.map((row) => `<div class="gxp-row" data-gxp-done="${esc(row.user_id)}"><span class="gxp-avatar" aria-hidden="true">${esc(initials(row.name))}</span><div><strong>${esc(row.name)}</strong>${does(row) ? `<small>${esc(does(row))}</small>` : ''}</div></div>`).join('')}${marked.map((entry) => `<div class="gxp-row" data-gxp-done="${esc(entry.key)}"><span class="gxp-team-mark" aria-hidden="true"><i class="fas ${entry.type === 'resource_group' ? 'fa-users' : 'fa-building'}"></i></span><div><strong>${esc(entry.name)}</strong></div></div>`).join('')}</div>
      ${errorLine}
      ${lifted ? '' : `<div class="gxp-actions"><button type="button" class="gxp-btn" data-gxp-edit><i class="fas fa-arrow-left" aria-hidden="true"></i>${esc(L('gx_ui_back', 'Back'))}</button><span class="gxp-spacer"></span><button type="button" class="gxp-btn primary" data-gxp-finish>${esc(L('gx_ui_done', 'Done'))}</button></div>`}
    </div>`;
    if (lifted) return;
    el.querySelector('[data-gxp-edit]').addEventListener('click', () => { page = 'people'; draw(); ctx.syncBack?.(); });
    el.querySelector('[data-gxp-finish]').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      if (busy) return; busy = true; button.disabled = true;
      try { await ctx.complete?.(); } catch (error) { fail(error); } finally { busy = false; if (button.isConnected) button.disabled = false; }
    });
    el.querySelector('[data-gxp-finish]').focus({ preventScroll: true });
  }

  // The setup's intro (why it asks) leads the first page only.
  const intro = el.closest('.gxs-step')?.querySelector('.gxs-intro');
  function draw(){
    if (!alive) return;
    if (intro) intro.hidden = page !== 'people';
    if (page === 'done') drawDone(); else drawPeople();
  }

  el.innerHTML = '<div class="gxp"><div class="gxp-busy"><span class="gxs-spin" aria-hidden="true"></span></div></div>';
  // Read when the step shows: the setup steps before it may have just answered what work the company does.
  const args = { department_id: clean(need.department_id), ...(clean(need.preset_id) ? { preset_id: clean(need.preset_id) } : {}), ...(['technician', 'people'].includes(need.role) ? { role: need.role } : {}) };
  (team ? (args.department_id ? ctx.read('team-setup', 'status', { args }) : Promise.reject(new Error(L('gx_team_no_department', 'Open this from an appointment that needs someone.'))))
    : ctx.read('sales-team-setup', 'status')).then((value) => {
    if (!alive) return;
    status = object(value);
    services = array(status.services).map((entry) => ({ id: clean(entry.id), label: copy(entry.label) })).filter((entry) => entry.id);
    people = array(status.people).map((entry) => ({ id: clean(entry.id), name: clean(entry.name), email: clean(entry.email).toLowerCase(), status: clean(entry.status) }));
    // Crews first, then outside companies.
    teams = array(status.teams).sort((a, b) => (a.type === 'resource_group' ? 0 : 1) - (b.type === 'resource_group' ? 0 : 1)).map((entry) => ({ type: clean(entry.type), id: clean(entry.id), key: `${clean(entry.type)}:${clean(entry.id)}`, name: clean(entry.name) || clean(entry.id), able: entry.able === true }));
    able = teams.filter((entry) => entry.able).map((entry) => entry.key);
    const all = services.map((service) => service.id);
    // Nothing said yet about what someone does: everything the company does, until the person says otherwise.
    rows = array(team ? status.members : status.salespeople).map((entry) => {
      const saved = array(entry.service_ids).filter((id) => all.includes(id));
      return { user_id: clean(entry.user_id), name: clean(entry.name), email: clean(personOf(entry.user_id)?.email), via: clean(entry.via) || 'direct', service_ids: entry.service_ids === null || !saved.length ? [...all] : saved };
    });
    // Redrawn after a live edit (guided-setup.js ctx.place): the page it was on and the ticks as they were.
    const was = object(ctx.place?.restored);
    // The done step after a save in this session: the invites that save sent.
    if (lifted?.page === 'done') invited = sent.get(`${setupId}:${orgId}`) ?? null;
    // A lifted step draws only its own page.
    if (lifted ? was.page === lifted.page : ['people', 'done'].includes(was.page)) {
      ({ page, invited } = { page: was.page, invited: was.invited ?? invited ?? null });
      rows = array(was.rows); able = array(was.able); adding = was.adding === true;
      for (const row of rows) if (!personOf(row.user_id)) people.push({ id: row.user_id, name: row.name, email: row.email, status: 'invited' });
    }
    report(); draw();
  // Lifted, a page whose data did not load cannot go on: the footer's primary is off and says why (its old row was
  // simply not drawn).
  }).catch((error) => { if (alive) { el.innerHTML = `<div class="gxp">${errorLine}</div>`; fail(error); loadFailed = clean(error?.message) || L('gx_sales_error', 'That didn’t work. Try again.'); ctx.change?.({}); } });
  return {
    valid: () => !(lifted && loadFailed),
    hint: () => lifted ? loadFailed : '',
    // Escape closes the new-person form first.
    escape: () => { if (busy) return true; if (adding && page === 'people') { adding = false; drawPeople('[data-gxp-new]'); return true; } return false; },
    // The phone's back leaves the done page for the people page; from there it is the setup's own Back. Lifted, each
    // page is a step and the setup's Back walks them.
    backDepth: () => !lifted && page === 'done' ? 1 : 0,
    back(){ if (busy) return true; if (!lifted && page === 'done') { page = 'people'; draw(); return true; } return false; },
    // Lifted: the footer's primary on the people step is Save (the step's Continue saves first and stays on a failure).
    nav: () => lifted?.page === 'people' ? { next: team ? { key: 'gx_ui_save', text: 'Save' } : { key: 'gx_sales_save', text: 'Save salespeople' } } : null,
    commit: () => lifted?.page === 'people' ? save(null) : true,
    destroy(){ alive = false; }
  };
}
export default mount;
