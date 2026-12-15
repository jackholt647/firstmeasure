/* libraries/apps/canvassing/settings.js
 * Canvassing settings (`you.can_configure`, manage_company_settings): the outcomes list (label, colour, icon,
 * order, flags, revisit days) and whether canvassing is on in this branch. Saved with PUT /config, which writes
 * the branch module; until an organization changes the list it reads the config library's default live.
 */
(function(){
  const NS = window.FirstMateCanvassing = window.FirstMateCanvassing || {};
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ICONS = ['fa-door-closed', 'fa-thumbs-down', 'fa-thumbs-up', 'fa-clock', 'fa-calendar-check', 'fa-ban', 'fa-comment', 'fa-house', 'fa-star', 'fa-phone', 'fa-circle-question', 'fa-hammer', 'fa-dollar-sign', 'fa-dog', 'fa-user-slash'];
  const FLAGS = [
    ['contact', () => (globalThis.PlatformLanguage?.text("canvassing","m_37ed99557c867f","A conversation") ?? "A conversation")],
    ['lead_eligible', () => (globalThis.PlatformLanguage?.text("canvassing","m_a114f476640683","Can become a lead") ?? "Can become a lead")],
    ['appointment', () => (globalThis.PlatformLanguage?.text("canvassing","m_598abe773fc00b","Set by booking an appointment") ?? "Set by booking an appointment")],
    ['do_not_knock', () => (globalThis.PlatformLanguage?.text("canvassing","m_ae307351b4522b","Do not knock again") ?? "Do not knock again")]
  ];
  const safeColor = (value) => /^#[0-9a-f]{6}$/i.test(String(value || '')) ? String(value) : '#64748b';

  function slug(label, taken){
    const base = String(label || 'outcome').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'outcome';
    let id = base, n = 2;
    while (taken.has(id)) id = `${base}_${n++}`;
    return id;
  }

  /** ctx: { outcomes, enabled, onSave({ outcomes, enabled }), onCancel() } → { destroy } */
  function render(body, ctx){
    let rows = (ctx.outcomes || []).slice().sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0)).map((outcome) => ({ ...outcome }));
    let enabled = ctx.enabled !== false;

    function rowHtml(outcome, index){
      return `
        <li class="cv-outcome-edit" data-cv-row="${index}" style="--outcome:${esc(safeColor(outcome.color))}">
          <div class="cv-outcome-edit-top">
            <input type="color" data-cv-k="color" value="${esc(safeColor(outcome.color))}" aria-label="${esc((globalThis.PlatformLanguage?.text("canvassing","m_f6432b36ef62df","Colour") ?? "Colour"))}">
            <select data-cv-k="icon" aria-label="${esc((globalThis.PlatformLanguage?.text("canvassing","m_3e4ee0ace818e7","Icon") ?? "Icon"))}">${[...new Set([outcome.icon, ...ICONS].filter(Boolean))].map((icon) => `<option value="${esc(icon)}" ${icon === outcome.icon ? 'selected' : ''}>${esc(icon.replace(/^fa-/, '').replace(/-/g, ' '))}</option>`).join('')}</select>
            <input data-cv-k="label" value="${esc(outcome.label || '')}" maxlength="60" aria-label="${esc((globalThis.PlatformLanguage?.text("canvassing","m_9fd79f4276d659","Label") ?? "Label"))}">
            <button type="button" class="cv-icon-btn" data-cv-move="-1" ${index === 0 ? 'disabled' : ''} aria-label="${esc((globalThis.PlatformLanguage?.text("canvassing","m_f51d0d563b4d76","Move up") ?? "Move up"))}"><i class="fas fa-arrow-up" aria-hidden="true"></i></button>
            <button type="button" class="cv-icon-btn" data-cv-move="1" ${index === rows.length - 1 ? 'disabled' : ''} aria-label="${esc((globalThis.PlatformLanguage?.text("canvassing","m_8dda6677ff0f34","Move down") ?? "Move down"))}"><i class="fas fa-arrow-down" aria-hidden="true"></i></button>
            <button type="button" class="cv-icon-btn" data-cv-remove aria-label="${esc((globalThis.PlatformLanguage?.text("canvassing","m_f643f568915438","Remove") ?? "Remove"))}"><i class="fas fa-trash" aria-hidden="true"></i></button>
          </div>
          <div class="cv-outcome-edit-flags">
            ${FLAGS.map(([key, label]) => `<label><input type="checkbox" data-cv-k="${key}" ${outcome[key] ? 'checked' : ''}><span>${esc(label())}</span></label>`).join('')}
            <label class="cv-revisit"><span>${esc((globalThis.PlatformLanguage?.text("canvassing","m_ea3b74cc585527","Revisit after (days)") ?? "Revisit after (days)"))}</span><input type="number" min="0" max="3650" data-cv-k="revisit_days" value="${outcome.revisit_days == null ? '' : esc(outcome.revisit_days)}"></label>
          </div>
        </li>`;
    }

    function draw(){
      body.innerHTML = `
        <form class="cv-panel-pad cv-form" data-cv-settings-form>
          <label class="cv-toggle"><input type="checkbox" data-cv-enabled ${enabled ? 'checked' : ''}><span>${esc((globalThis.PlatformLanguage?.text("canvassing","m_7edf9eb7e42a5d","Canvassing is on in this branch") ?? "Canvassing is on in this branch"))}</span></label>
          <h3 class="cv-h">${esc((globalThis.PlatformLanguage?.text("canvassing","m_ee90b9040c832b","Outcomes") ?? "Outcomes"))}</h3>
          <p class="cv-meta">${esc((globalThis.PlatformLanguage?.text("canvassing","m_6201654f925ad0","The buttons a rep taps at a door, in this order.") ?? "The buttons a rep taps at a door, in this order."))}</p>
          <ol class="cv-outcome-edits">${rows.map(rowHtml).join('')}</ol>
          <button type="button" class="cv-btn" data-cv-add><i class="fas fa-plus" aria-hidden="true"></i>${esc((globalThis.PlatformLanguage?.text("canvassing","m_5f980c8e0a1ee8","Add outcome") ?? "Add outcome"))}</button>
          <div class="cv-row-actions">
            <button type="submit" class="cv-btn cv-btn-primary">${esc((globalThis.PlatformLanguage?.text("canvassing","m_b8922fd82d4c02","Save settings") ?? "Save settings"))}</button>
            <button type="button" class="cv-btn" data-cv-settings-cancel>${esc((globalThis.PlatformLanguage?.text("canvassing","m_cbef679b21abb4","Cancel") ?? "Cancel"))}</button>
          </div>
        </form>`;
    }

    function read(){
      enabled = !!body.querySelector('[data-cv-enabled]')?.checked;
      rows = [...body.querySelectorAll('[data-cv-row]')].map((li) => {
        const outcome = { ...rows[Number(li.dataset.cvRow)] };
        for (const input of li.querySelectorAll('[data-cv-k]')) {
          const key = input.dataset.cvK;
          if (input.type === 'checkbox') outcome[key] = input.checked;
          else if (key === 'revisit_days') { if (input.value === '') delete outcome.revisit_days; else outcome.revisit_days = Math.max(0, Math.round(Number(input.value) || 0)); }
          else outcome[key] = input.value.trim();
        }
        return outcome;
      });
    }

    const onClick = (event) => {
      const row = event.target.closest('[data-cv-row]');
      if (event.target.closest('[data-cv-add]')) {
        read();
        const taken = new Set(rows.map((o) => o.id));
        rows.push({ id: slug('new_outcome', taken), label: '', color: '#2563eb', icon: 'fa-circle-question', contact: false, lead_eligible: false, _new: true });
        draw();
        body.querySelector(`[data-cv-row="${rows.length - 1}"] [data-cv-k="label"]`)?.focus();
        return;
      }
      if (row && event.target.closest('[data-cv-remove]')) { read(); rows.splice(Number(row.dataset.cvRow), 1); draw(); return; }
      const move = row && event.target.closest('[data-cv-move]');
      if (move) {
        read();
        const from = Number(row.dataset.cvRow), to = from + Number(move.dataset.cvMove);
        if (to < 0 || to >= rows.length) return;
        const [item] = rows.splice(from, 1);
        rows.splice(to, 0, item);
        draw();
        return;
      }
      if (event.target.closest('[data-cv-settings-cancel]')) ctx.onCancel?.();
    };
    const onSubmit = (event) => {
      event.preventDefault();
      read();
      const taken = new Set(rows.filter((o) => !o._new).map((o) => o.id));
      const outcomes = rows.filter((o) => o.label).map((outcome, index) => {
        const { _new, ...clean } = outcome;
        if (_new) { clean.id = slug(outcome.label, taken); taken.add(clean.id); }
        return { ...clean, order: (index + 1) * 10 };
      });
      ctx.onSave?.({ outcomes, enabled });
    };
    draw();
    // The row's colour bar follows its colour as it is picked.
    const onInput = (event) => {
      if (event.target.matches?.('input[type=color][data-cv-k=color]')) event.target.closest('[data-cv-row]')?.style.setProperty('--outcome', safeColor(event.target.value));
    };
    body.addEventListener('click', onClick);
    body.addEventListener('submit', onSubmit);
    body.addEventListener('input', onInput);
    return { destroy(){ body.removeEventListener('click', onClick); body.removeEventListener('submit', onSubmit); body.removeEventListener('input', onInput); body.innerHTML = ''; } };
  }

  NS.Settings = { render };
})();
