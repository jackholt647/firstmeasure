/* Financing (public/v1/development/financing.ts): walks a project's loan through what a lender's notices would say, so
 * Financials, the customer portal and the notifications can be tried without a lender. Never an offer's own link. */
const STEPS = [
  ['opened', 'fa-arrow-up-right-from-square', 'Opened'], ['applied', 'fa-file-signature', 'Applied'], ['funded', 'fa-check', 'Funded'], ['reversed', 'fa-rotate-left', 'Taken back']
];
const STATES = { opened: 'Opened', applied: 'Applied', funded: 'Funded', check: 'To check', closed: 'Put away' };
/** What the server takes from each state: the others are not offered, so no press answers with a refusal. */
const NEXT = { '': ['opened'], opened: ['applied', 'funded'], applied: ['funded'], funded: ['reversed'], check: ['funded'], closed: ['opened'] };

export async function mount(root, { api, T, esc, patch }) {
  root.innerHTML = `<p class="fm-dc-empty">${esc(T('dc_loading', 'Loading…'))}</p>`;
  const windows = () => window.FirstMateProjectWindows;
  let project = String(windows()?.active?.projectId || ''), offer = '', now = null, busy = false, said = '', wrong = false, asked = 0;
  const read = async () => {
    const mine = ++asked, answer = await api(`/v1/signup-sandbox/development/console/financing${project ? `?project_id=${encodeURIComponent(project)}` : ''}`);
    if (mine !== asked) return;
    now = answer;
    if (!project && now.projects.length) { project = now.projects[0].id; await read(); return; }
    if (!now.offers.some((one) => one.id === offer)) offer = now.offers[0]?.id || '';
  };
  const loan = () => now.records.find((one) => one.offer_id === offer) || null;
  function draw() {
    if (!now.offers.length || !now.projects.length) {
      patch(root, `<p class="fm-dc-empty">${esc(now.offers.length ? T('dc_financing_no_projects', 'Add a project first.') : T('dc_financing_no_offers', 'There are no active financing offers in the config library.'))}</p>`);
      return;
    }
    const mine = loan(), next = NEXT[mine?.state || ''] || [];
    const pick = (name, label, list, value) => `<label class="fm-dc-field">${esc(label)}<select data-fin-pick="${name}"${busy ? ' disabled' : ''}>${list.map((one) => `<option value="${esc(one.id)}"${one.id === value ? ' selected' : ''}>${esc(one.title || [one.provider, one.product].filter(Boolean).join(' · '))}</option>`).join('')}</select></label>`;
    patch(root, `<div class="fm-dc-fields">${pick('project', T('dc_financing_project', 'Project'), now.projects, project)}${pick('offer', T('dc_financing_offer', 'Offer'), now.offers, offer)}</div>
      <div class="fm-dc-row" data-dc-key="state"><span>${esc(T('dc_financing_state', 'The loan now'))}</span><span class="fm-dc-badge" data-fin-state>${esc(mine ? T(`dc_financing_state_${mine.state}`, STATES[mine.state] || mine.state) : T('dc_financing_none', 'Not opened'))}</span></div>
      <div class="fm-dc-actions" data-dc-key="steps">${STEPS.map(([id, icon, word]) => `<button type="button" class="fm-dc-btn${next.includes(id) ? ' fm-dc-primary' : ''}" data-fin-step="${id}"${busy || !next.includes(id) ? ' disabled' : ''}><i class="fas ${icon}" aria-hidden="true"></i> ${esc(T(`dc_financing_step_${id}`, word))}</button>`).join('')}</div>
      ${windows()?.open ? `<div class="fm-dc-actions" data-dc-key="open"><button type="button" class="fm-dc-btn" data-fin-open><i class="fas fa-folder-open" aria-hidden="true"></i> ${esc(T('dc_financing_open', 'Open the project'))}</button></div>` : ''}
      <div class="fm-dc-note${wrong ? ' fm-dc-warn' : ''}" role="status" aria-live="polite" data-dc-key="said"${said ? '' : ' hidden'}>${esc(said)}</div>`);
  }
  async function run(work) {
    if (busy) return;
    busy = true; said = ''; wrong = false; draw();
    try { await work(); } catch (error) { wrong = true; said = error.message || T('dc_financing_failed', 'That did not work.'); }
    busy = false; draw();
  }
  root.addEventListener('change', (event) => {
    const pick = event.target.closest('[data-fin-pick]');
    if (!pick) return;
    if (pick.dataset.finPick === 'offer') { offer = pick.value; said = ''; draw(); return; }
    project = pick.value; void run(read);
  });
  root.addEventListener('click', (event) => {
    if (event.target.closest('[data-fin-open]')) { windows().open(project); return; }
    const step = event.target.closest('[data-fin-step]')?.dataset.finStep;
    if (step) void run(async () => {
      const answer = await api('/v1/financing/simulate', { method: 'POST', body: { project_id: project, offer_id: offer, step } });
      await read();
      said = answer.changed === false ? T('dc_financing_unchanged', 'It was already there.') : T('dc_financing_done', 'Done. Open Financials to see it.');
      window.dispatchEvent(new Event('fm:payments:updated'));
    });
  });
  await read();
  draw();
}
