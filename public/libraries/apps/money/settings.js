/* public/libraries/apps/money/settings.js
 * The project Financials Settings view shared by Financials versions A, B and C (GP-607, GP-626):
 * window.FirstMateMoneySettings. The Original (money/project.js) keeps its own dialog.
 *
 * Settings are the branch module `money_settings`, with the shape the Original writes:
 *   expense_categories [{ id, label, hidden? }]   the payable kinds; built-in ids (labor, material_order, ...) are
 *                                                 renamed or hidden, custom ones (`custom_<name>`) added and removed
 *   receipts { require_date, require_time, auto_categorize }   enforced by the server too (payments/receipts.ts)
 *   record_payment.required { <kind>: [<field>] }  which details recording a payment needs (GP-481), by the payment
 *                                                 intake's kinds and fields
 * Everything else in the module is kept as it was. Changes save as they are made (like the portal's Settings): a
 * toggle at once, a name while typing stops; saves run one at a time, the last one carrying everything.
 *
 * A version calls open(options) from its gear: the view opens in the one shared settings window every app's settings
 * use (AppChrome.settingsModal, GP-617; small, full screen on a phone), titled options.title. html(options) and
 * mount(node, options) draw it anywhere else. Options:
 *   draft           an object kept while the view is open: the working copy lives on it (open() makes its own)
 *   settings        the module's saved data now
 *   categories      [{ id, label, hidden, builtIn }] as the version lists them (built-ins filled in)
 *   receipts        { require_date, require_time, auto_categorize }
 *   recordRequired  { <kind>: [<field>] }
 *   builtInLabel(id), terms { expense, receipts }
 *   canManage()     the version's permission check; without it nothing can be changed
 *   save(next)      writes the whole module, resolves with the saved data; throws on failure
 *   title, onClose  open() only: the window's title, and what to do when it closes
 * Its look is its own (fms- classes, --fm-* tokens with light fallbacks), so it reads the same inside A, B and C.
 */
(function(){
  if (window.FirstMateMoneySettings) return;
  const rootWindow = window;

  const NAME_SAVE_MS = 700;
  const TOGGLE_SAVE_MS = 250;
  const UNDO_MS = 6000;

  function cleanText(...values){
    for (const value of values) {
      const text = String(value ?? '').trim();
      if (text) return text;
    }
    return '';
  }

  function escapeHtml(value){
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]);
  }

  // Copy: a key the money catalog already has (the Original's dialog) keeps its translations; new copy reads as the
  // English fallback until it is catalogued.
  function say(key, fallback, values){
    const text = rootWindow.PlatformLanguage?.text?.('money', key, fallback, values);
    return cleanText(text, fallback);
  }

  function normalizeReceipts(value){
    const source = value && typeof value === 'object' ? value : {};
    return { require_date:source.require_date === true, require_time:source.require_time === true, auto_categorize:source.auto_categorize !== false };
  }

  function categoryId(label, taken){
    const base = `custom_${cleanText(label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'category'}`;
    let id = base;
    for (let index = 2; taken.has(id); index += 1) id = `${base}_${index}`;
    taken.add(id);
    return id;
  }

  function intake(){
    const value = rootWindow.FirstMatePaymentIntake;
    return Array.isArray(value?.recordKinds) && Array.isArray(value?.recordFields) ? value : null;
  }

  function fieldApplies(field, kindId){
    return !field.kinds || field.kinds.includes(kindId);
  }

  let keySeed = 0;

  // The working copy, kept on the version's modal state so a redraw of the dialog keeps it.
  function working(options){
    const draft = options.draft && typeof options.draft === 'object' ? options.draft : {};
    if (draft.fms) return draft.fms;
    const categories = (Array.isArray(options.categories) ? options.categories : []).map((category) => ({
      key:`c${++keySeed}`,
      id:cleanText(category.id),
      label:cleanText(category.label),
      saved:cleanText(category.label),
      hidden:category.hidden === true,
      builtIn:category.builtIn === true
    }));
    const required = {};
    Object.entries(options.recordRequired && typeof options.recordRequired === 'object' ? options.recordRequired : {}).forEach(([kind, list]) => {
      if (Array.isArray(list)) required[kind] = list.map(cleanText).filter(Boolean);
    });
    draft.fms = {
      base:options.settings && typeof options.settings === 'object' ? options.settings : {},
      categories,
      receipts:normalizeReceipts(options.receipts),
      required,
      status:'idle',
      error:'',
      removed:null,
      timer:0,
      saving:false,
      again:false,
      node:null
    };
    return draft.fms;
  }

  // What is written: the module as saved, with this dialog's three parts. A category without an id gets one from
  // its name the first time it is saved, and keeps it.
  function nextModule(work, builtInLabel){
    const taken = new Set(work.categories.map((entry) => entry.id).filter(Boolean));
    const categories = [];
    work.categories.forEach((entry) => {
      const label = cleanText(entry.label, entry.saved);
      if (!entry.id && !label) return;
      if (!entry.id) entry.id = categoryId(label, taken);
      categories.push({ id:entry.id, label:cleanText(label, builtInLabel(entry.id)).slice(0, 60), ...(entry.hidden ? { hidden:true } : {}) });
    });
    const base = work.base || {};
    return {
      ...base,
      expense_categories:categories,
      receipts:normalizeReceipts(work.receipts),
      record_payment:{ ...(base.record_payment || {}), required:{ ...work.required } }
    };
  }

  // ---- Markup -----------------------------------------------------------------------------------------------------

  // A switch; inside a row that is already a <label>, it is a <span> (a label cannot hold another).
  function switchHtml(attrs, on, label, disabled, tag = 'label'){
    return `<${tag} class="fms-switch"><input type="checkbox" ${attrs} ${on ? 'checked' : ''} ${disabled ? 'disabled' : ''} aria-label="${escapeHtml(label)}"><span aria-hidden="true"></span></${tag}>`;
  }

  function categoryRowHtml(entry, manage){
    const name = cleanText(entry.label, entry.saved);
    const offered = say('fms_offered', 'Offered for new expenses');
    const hiddenText = say('fms_hidden', 'Hidden from new expenses');
    return `<li class="fms-cat${entry.hidden ? ' off' : ''}" data-fms-cat="${escapeHtml(entry.key)}">
      <span class="fms-cat-dot" aria-hidden="true"></span>
      <input class="fms-cat-name" data-fms-cat-name value="${escapeHtml(name)}" maxlength="60" ${manage ? '' : 'disabled'} aria-label="${escapeHtml(say('m_bf56e73c5af69f', 'Category name'))}" spellcheck="false">
      ${entry.builtIn
        ? '<span class="fms-cat-gap" aria-hidden="true"></span>'
        : `<button type="button" class="fms-icon danger" data-fms-cat-remove ${manage ? '' : 'disabled'} aria-label="${escapeHtml(`${say('fms_remove', 'Remove')} ${name}`)}" data-fm-tooltip="${escapeHtml(say('fms_remove', 'Remove'))}"><i class="fas fa-trash-can"></i></button>`}
      <span class="fms-cat-switch" data-fm-tooltip="${escapeHtml(entry.hidden ? hiddenText : offered)}">${switchHtml('data-fms-cat-offer', !entry.hidden, `${offered}: ${name}`, !manage)}</span>
    </li>`;
  }

  function categoriesHtml(work, options, manage){
    const offered = work.categories.filter((entry) => !entry.hidden).length;
    const title = say('m_2c563831005360', `${cleanText(options.terms?.expense, 'Expense')} categories `, { v0:cleanText(options.terms?.expense, 'Expense') });
    return `<section class="fms-card fms-cats" aria-label="${escapeHtml(cleanText(title))}">
      <header class="fms-card-head"><span class="fms-card-icon" aria-hidden="true"><i class="fas fa-tags"></i></span><strong>${escapeHtml(cleanText(title))}</strong><i class="fas fa-circle-info fms-help" tabindex="0" data-fm-tooltip="${escapeHtml(say('fms_categories_help', 'Categories sort and filter the ledger. Rename any, hide the ones you do not use, or add your own. Entries keep their category.'))}"></i><span class="fms-count" data-fms-cat-count>${escapeHtml(say('fms_offered_count', `${offered} offered`, { v0:offered }))}</span></header>
      <ul class="fms-cat-list" data-fms-cat-list>${work.categories.map((entry) => categoryRowHtml(entry, manage)).join('')}</ul>
      ${manage ? `<form class="fms-cat-add" data-fms-cat-add autocomplete="off"><i class="fas fa-plus" aria-hidden="true"></i><input class="fms-cat-new" data-fms-cat-new maxlength="60" placeholder="${escapeHtml(say('fms_add_category', 'Add a category'))}" aria-label="${escapeHtml(say('fms_add_category', 'Add a category'))}" enterkeyhint="done"><button type="submit" class="fms-add-go" data-fms-cat-add-go aria-label="${escapeHtml(say('m_c807a71e1c06f5', 'Add'))}" hidden>${escapeHtml(say('m_c807a71e1c06f5', 'Add'))}</button></form>` : ''}
    </section>`;
  }

  function receiptsHtml(work, options, manage){
    const rows = [
      ['require_date', 'fa-calendar-day', say('m_fc748c1dcbd91e', 'Require a purchase date'), say('fms_require_apply', 'Needed before a receipt is applied')],
      ['require_time', 'fa-clock', say('m_f28c8b20aa8156', 'Require a purchase time'), say('fms_require_apply', 'Needed before a receipt is applied')],
      ['auto_categorize', 'fa-wand-magic-sparkles', say('m_45d6040e90a537', 'Suggest expense lists automatically'), say('fms_auto_lists', 'Picked from the total; off, you pick each one')]
    ];
    return `<section class="fms-card" aria-label="${escapeHtml(cleanText(options.terms?.receipts, 'Receipts'))}">
      <header class="fms-card-head"><span class="fms-card-icon" aria-hidden="true"><i class="fas fa-receipt"></i></span><strong>${escapeHtml(cleanText(options.terms?.receipts, 'Receipts'))}</strong></header>
      <div class="fms-rows">${rows.map(([key, icon, title, detail]) => `<label class="fms-row"><i class="fas ${icon} fms-row-icon" aria-hidden="true"></i><span class="fms-row-text"><b>${escapeHtml(title)}</b><small>${escapeHtml(detail)}</small></span>${switchHtml(`data-fms-receipt="${key}"`, work.receipts[key], title, !manage, 'span')}</label>`).join('')}</div>
    </section>`;
  }

  function requiredHtml(work, manage){
    const source = intake();
    if (!source) return '';
    const kinds = source.recordKinds;
    const fields = source.recordFields;
    const on = (kind, field) => Array.isArray(work.required[kind]) && work.required[kind].includes(field);
    const toggle = (kind, field, label, extra = '') => `<button type="button" class="fms-req${extra}" data-fms-req="${escapeHtml(`${kind.id}:${field.id}`)}" aria-pressed="${on(kind.id, field.id) ? 'true' : 'false'}" ${manage ? '' : 'disabled'} aria-label="${escapeHtml(`${kind.label}: ${field.label}`)}">${label}</button>`;
    // Desktop: one grid, kinds across, details down. Phone: a row per kind, its details as chips.
    const grid = `<div class="fms-grid" role="group" aria-label="${escapeHtml(say('fms_required_details', 'Required details'))}" style="--fms-kinds:${kinds.length}">
      <span class="fms-grid-corner"></span>${kinds.map((kind) => `<span class="fms-grid-kind"><i class="fas ${escapeHtml(cleanText(kind.icon, 'fa-money-bill'))}" aria-hidden="true"></i>${escapeHtml(kind.label)}</span>`).join('')}
      ${fields.map((field) => `<span class="fms-grid-field">${escapeHtml(field.label)}</span>${kinds.map((kind) => fieldApplies(field, kind.id)
        ? `<span class="fms-grid-cell">${toggle(kind, field, '<i class="fas fa-check" aria-hidden="true"></i>', ' tick')}</span>`
        : '<span class="fms-grid-cell na" aria-hidden="true">–</span>').join('')}`).join('')}
    </div>`;
    const chips = `<div class="fms-kinds">${kinds.map((kind) => `<div class="fms-kind"><span class="fms-kind-name"><i class="fas ${escapeHtml(cleanText(kind.icon, 'fa-money-bill'))}" aria-hidden="true"></i>${escapeHtml(kind.label)}</span><div class="fms-chips" role="group" aria-label="${escapeHtml(`${say('fms_required_for', 'Required for')} ${kind.label}`)}">${fields.filter((field) => fieldApplies(field, kind.id)).map((field) => toggle(kind, field, `<i class="fas fa-check" aria-hidden="true"></i>${escapeHtml(field.label)}`, ' chip')).join('')}</div></div>`).join('')}</div>`;
    return `<section class="fms-card fms-pay" aria-label="${escapeHtml(say('m_d996f05b319bfc', 'Recording payments '))}">
      <header class="fms-card-head"><span class="fms-card-icon" aria-hidden="true"><i class="fas fa-hand-holding-dollar"></i></span><strong>${escapeHtml(cleanText(say('m_d996f05b319bfc', 'Recording payments ')))}</strong><i class="fas fa-circle-info fms-help" tabindex="0" data-fm-tooltip="${escapeHtml(say('fms_required_help', 'When someone records a payment taken outside FirstMate (Take a Payment, Record existing payment), the details turned on here must be filled in for that kind of payment. Everything else is optional.'))}"></i><span class="fms-count">${escapeHtml(say('fms_required_details', 'Required details'))}</span></header>
      ${grid}${chips}
    </section>`;
  }

  function statusHtml(work){
    if (work.status === 'error') return `<i class="fas fa-triangle-exclamation" aria-hidden="true"></i><span>${escapeHtml(cleanText(work.error, say('m_405553670d574e', 'Settings could not be saved.')))}</span><button type="button" class="fms-link" data-fms-retry>${escapeHtml(say('fms_retry', 'Try again'))}</button>`;
    if (work.removed) return `<i class="fas fa-trash-can" aria-hidden="true"></i><span>${escapeHtml(say('fms_removed', `Removed ${work.removed.entry.label}`, { v0:work.removed.entry.label }))}</span><button type="button" class="fms-link" data-fms-undo>${escapeHtml(say('fms_undo', 'Undo'))}</button>`;
    if (work.status === 'saving' || work.status === 'pending') return `<i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i><span>${escapeHtml(say('fms_saving', 'Saving…'))}</span>`;
    if (work.status === 'saved') return `<i class="fas fa-circle-check" aria-hidden="true"></i><span>${escapeHtml(say('fms_saved', 'Saved'))}</span>`;
    return `<i class="fas fa-cloud" aria-hidden="true"></i><span>${escapeHtml(say('fms_autosave', 'Changes save as you make them'))}</span>`;
  }

  function statusState(work){
    return work.status === 'error' ? 'error' : work.removed ? 'undo' : work.status;
  }

  function html(options = {}){
    injectCSS();
    const work = working(options);
    const manage = canManage(options);
    return `<div class="fms" data-fms>
      <div class="fms-cols">
        <div class="fms-col">${categoriesHtml(work, options, manage)}</div>
        <div class="fms-col">${receiptsHtml(work, options, manage)}${requiredHtml(work, manage)}</div>
      </div>
      <div class="fms-status" data-fms-status data-state="${escapeHtml(statusState(work))}" role="status" aria-live="polite">${statusHtml(work)}</div>
    </div>`;
  }

  function canManage(options){
    try { return typeof options.canManage === 'function' ? options.canManage() === true : options.canManage === true; } catch (_) { return false; }
  }

  // ---- Behaviour --------------------------------------------------------------------------------------------------

  function mount(node, options = {}){
    if (!node) return null;
    const work = working(options);
    work.node = node;
    const builtInLabel = typeof options.builtInLabel === 'function' ? options.builtInLabel : (id) => cleanText(id);
    const manage = () => canManage(options);

    const paintStatus = () => {
      const status = work.node?.isConnected ? work.node.querySelector('[data-fms-status]') : null;
      if (!status) return;
      status.dataset.state = statusState(work);
      status.innerHTML = statusHtml(work);
    };
    const paintCount = () => {
      const count = node.querySelector('[data-fms-cat-count]');
      const offered = work.categories.filter((entry) => !entry.hidden).length;
      if (count) count.textContent = say('fms_offered_count', `${offered} offered`, { v0:offered });
    };

    async function run(){
      clearTimeout(work.timer);
      work.timer = 0;
      if (work.saving) { work.again = true; return; }
      if (!manage() || typeof options.save !== 'function') {
        work.status = 'error';
        work.error = say('m_405553670d574e', 'Settings could not be saved.');
        paintStatus();
        return;
      }
      work.saving = true;
      work.again = false;
      work.status = 'saving';
      paintStatus();
      const next = nextModule(work, builtInLabel);
      try {
        const saved = await options.save(next);
        work.base = saved && typeof saved === 'object' ? saved : next;
        work.categories.forEach((entry) => { if (cleanText(entry.label)) entry.saved = cleanText(entry.label); });
        work.status = work.again ? 'pending' : 'saved';
        work.error = '';
      } catch (error) {
        work.status = 'error';
        work.error = cleanText(error?.message, say('m_405553670d574e', 'Settings could not be saved.'));
      } finally {
        work.saving = false;
        paintStatus();
        if (work.again) void run();
      }
    }
    function queue(delay){
      if (!manage()) return;
      clearTimeout(work.timer);
      work.status = work.saving ? work.status : 'pending';
      work.timer = setTimeout(() => void run(), delay);
      paintStatus();
    }

    const list = node.querySelector('[data-fms-cat-list]');
    const entryFor = (element) => work.categories.find((entry) => entry.key === element?.closest('[data-fms-cat]')?.dataset.fmsCat);
    const rowNode = (entry) => {
      const fresh = document.createElement('template');
      fresh.innerHTML = categoryRowHtml(entry, manage()).trim();
      return fresh.content.firstElementChild;
    };

    list?.addEventListener('input', (event) => {
      const input = event.target.closest('[data-fms-cat-name]');
      const entry = entryFor(input);
      if (!entry) return;
      entry.label = cleanText(input.value);
      // An emptied name is not saved: the category keeps its last name (and gets it back on leaving the field).
      if (entry.label) queue(NAME_SAVE_MS);
    });
    list?.addEventListener('focusout', (event) => {
      const input = event.target.closest('[data-fms-cat-name]');
      const entry = entryFor(input);
      if (!entry) return;
      if (!cleanText(input.value)) { input.value = entry.saved || builtInLabel(entry.id); entry.label = input.value; }
      if (work.timer && work.status === 'pending') void run();
    });
    list?.addEventListener('keydown', (event) => {
      const input = event.target.closest('[data-fms-cat-name]');
      if (!input) return;
      if (event.key === 'Enter') { event.preventDefault(); input.blur(); }
    });
    list?.addEventListener('change', (event) => {
      const toggle = event.target.closest('[data-fms-cat-offer]');
      const entry = entryFor(toggle);
      if (!entry) return;
      entry.hidden = !toggle.checked;
      toggle.closest('[data-fms-cat]')?.classList.toggle('off', entry.hidden);
      const tip = toggle.closest('.fms-cat-switch');
      if (tip) tip.dataset.fmTooltip = entry.hidden ? say('fms_hidden', 'Hidden from new expenses') : say('fms_offered', 'Offered for new expenses');
      paintCount();
      queue(TOGGLE_SAVE_MS);
    });
    list?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-fms-cat-remove]');
      const entry = entryFor(button);
      if (!entry || entry.builtIn || !manage()) return;
      const index = work.categories.indexOf(entry);
      work.categories.splice(index, 1);
      button.closest('[data-fms-cat]')?.remove();
      clearTimeout(work.removed?.timer);
      work.removed = { entry, index, timer:setTimeout(() => { work.removed = null; paintStatus(); }, UNDO_MS) };
      paintCount();
      queue(TOGGLE_SAVE_MS);
    });

    const addForm = node.querySelector('[data-fms-cat-add]');
    const addInput = addForm?.querySelector('[data-fms-cat-new]');
    const addGo = addForm?.querySelector('[data-fms-cat-add-go]');
    addInput?.addEventListener('input', () => { if (addGo) addGo.hidden = !cleanText(addInput.value); });
    addForm?.addEventListener('submit', (event) => {
      event.preventDefault();
      const label = cleanText(addInput?.value).slice(0, 60);
      if (!label || !manage()) return;
      const entry = { key:`c${++keySeed}`, id:'', label, saved:label, hidden:false, builtIn:false };
      work.categories.push(entry);
      const row = rowNode(entry);
      list?.appendChild(row);
      row.classList.add('fms-new');
      row.scrollIntoView?.({ block:'nearest' });
      addInput.value = '';
      if (addGo) addGo.hidden = true;
      addInput.focus();
      paintCount();
      queue(TOGGLE_SAVE_MS);
    });

    node.querySelectorAll('[data-fms-receipt]').forEach((input) => input.addEventListener('change', () => {
      work.receipts = { ...work.receipts, [input.dataset.fmsReceipt]:input.checked };
      queue(TOGGLE_SAVE_MS);
    }));

    node.addEventListener('click', (event) => {
      const button = event.target.closest('[data-fms-req]');
      if (button && manage()) {
        const [kind, field] = cleanText(button.dataset.fmsReq).split(':');
        const set = new Set(Array.isArray(work.required[kind]) ? work.required[kind] : []);
        if (set.has(field)) set.delete(field); else set.add(field);
        work.required = { ...work.required, [kind]:[...set] };
        // The grid and the phone chips are the same switch drawn twice.
        node.querySelectorAll(`[data-fms-req="${kind}:${field}"]`).forEach((twin) => twin.setAttribute('aria-pressed', set.has(field) ? 'true' : 'false'));
        queue(TOGGLE_SAVE_MS);
        return;
      }
      if (event.target.closest('[data-fms-retry]')) { void run(); return; }
      if (event.target.closest('[data-fms-undo]') && work.removed) {
        const { entry, index } = work.removed;
        clearTimeout(work.removed.timer);
        work.removed = null;
        work.categories.splice(Math.min(index, work.categories.length), 0, entry);
        list?.insertBefore(rowNode(entry), list.children[index] || null);
        paintCount();
        queue(TOGGLE_SAVE_MS);
      }
    });

    paintStatus();
    // Closing the window saves what is still waiting (a name being typed) at once.
    return { node, flush:() => (work.timer ? run() : Promise.resolve()), destroy:() => { if (work.timer) void run(); } };
  }

  // ---- Look -------------------------------------------------------------------------------------------------------

  function css(){
    return `
      .fm-settings-modal-body.fms-host{padding:0}
      .fms{container:fms/inline-size;display:flex;flex-direction:column;min-height:0;color:var(--fm-text,#101828);background:var(--fm-surface-2,#f9fafb)}
      .fms-cols{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;padding:14px;align-items:start}
      .fms-col{display:flex;flex-direction:column;gap:12px;min-width:0}
      .fms-card{background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#eaecf0);border-radius:12px;padding:4px 0 6px;min-width:0}
      .fms-card-head{display:flex;align-items:center;gap:8px;padding:10px 14px 8px;min-width:0}
      .fms-card-head strong{font-size:13px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .fms-card-icon{width:26px;height:26px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;flex:none;font-size:12px;color:var(--primary-readable,var(--primary,#d93025));background:var(--fm-brand-soft,rgba(var(--primary-rgb,217,48,37),.1))}
      .fms-help{color:var(--fm-text-4,#98a2b3);font-size:12px;cursor:help;flex:none}
      .fms-count{margin-left:auto;font-size:11px;font-weight:700;color:var(--fm-text-3,#667085);white-space:nowrap}
      .fms-cat-list{list-style:none;margin:0;padding:0 6px;display:flex;flex-direction:column}
      .fms-cat{position:relative;display:flex;align-items:center;gap:6px;min-height:42px;padding:0 8px;border-radius:9px;transition:background-color .15s ease}
      .fms-cat:hover{background:var(--fm-hover,#f9fafb)}
      .fms-cat+.fms-cat::before,.fms-row+.fms-row::before{content:"";position:absolute;left:8px;right:8px;top:0;border-top:1px solid var(--fm-border,#eaecf0);pointer-events:none}
      .fms-cat:hover::before,.fms-cat:hover+.fms-cat::before,.fms-row:hover::before,.fms-row:hover+.fms-row::before{border-top-color:transparent}
      .fms-cat-dot{width:8px;height:8px;border-radius:50%;flex:none;background:var(--primary,#d93025);transition:background-color .15s ease}
      .fms-cat.off .fms-cat-dot{background:var(--fm-border-strong,#d0d5dd)}
      .fms-cat-name{flex:1 1 auto;min-width:0;height:32px;border:1px solid transparent;border-radius:8px;background:transparent;padding:0 8px;font:inherit;font-size:13px;font-weight:650;color:inherit;transition:border-color .15s ease,background-color .15s ease}
      .fms-cat.off .fms-cat-name{color:var(--fm-text-3,#667085)}
      .fms-cat-name:hover:not(:disabled){border-color:var(--fm-border,#eaecf0)}
      .fms-cat-name:focus{outline:none;border-color:var(--primary,#d93025);background:var(--fm-surface,#fff);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.12)}
      /* The dark theme draws every input with a border and a surface (theme.css): the names stay plain text until hovered. */
      html[data-fm-theme="dark"] .fms .fms-cat input.fms-cat-name:not(:focus){background-color:transparent;border-color:transparent}
      html[data-fm-theme="dark"] .fms .fms-cat input.fms-cat-name:hover:not(:focus):not(:disabled){border-color:var(--fm-border,#eaecf0)}
      html[data-fm-theme="dark"] .fms .fms-cat-add input.fms-cat-new:not(:focus){background-color:transparent}
      .fms-cat-gap{width:30px;flex:none}
      .fms-cat-switch{display:inline-flex;flex:none}
      .fms-icon{width:30px;height:30px;flex:none;border:0;border-radius:8px;background:transparent;color:var(--fm-text-4,#98a2b3);display:inline-flex;align-items:center;justify-content:center;font-size:12px;cursor:pointer;opacity:0;transition:opacity .15s ease,color .15s ease,background-color .15s ease}
      .fms-cat:hover .fms-icon,.fms-icon:focus-visible{opacity:1}
      .fms-icon.danger:hover{color:var(--fm-danger,#d92d20);background:var(--fm-danger-soft,#fef3f2)}
      .fms-cat.fms-new{animation:fms-in .32s ease}
      @keyframes fms-in{from{background:var(--fm-brand-soft,rgba(var(--primary-rgb,217,48,37),.1))}to{background:transparent}}
      .fms-cat-add{display:flex;align-items:center;gap:8px;margin:4px 6px 2px;padding:0 8px;min-height:42px;border-radius:9px;color:var(--fm-text-3,#667085)}
      .fms-cat-add>i{width:8px;font-size:11px;text-align:center;flex:none}
      .fms-cat-add input{flex:1 1 auto;min-width:0;height:32px;border:1px dashed var(--fm-border-strong,#d0d5dd);border-radius:8px;background:transparent;padding:0 8px;font:inherit;font-size:13px;color:var(--fm-text,#101828)}
      .fms-cat-add input::placeholder{color:var(--fm-text-4,#98a2b3)}
      .fms-cat-add input:focus{outline:none;border-style:solid;border-color:var(--primary,#d93025);background:var(--fm-surface,#fff);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.12)}
      .fms-add-go{height:32px;border:0;border-radius:8px;padding:0 12px;flex:none;background:var(--primary,#d93025);color:var(--on-primary,#fff);font:inherit;font-size:12px;font-weight:800;cursor:pointer}
      .fms-add-go[hidden]{display:none}
      .fms-switch{position:relative;display:inline-flex;align-items:center;flex:none;cursor:pointer}
      .fms-switch input{position:absolute;width:1px;height:1px;opacity:0;margin:0}
      .fms-switch span{width:34px;height:20px;padding:2px;border-radius:999px;background:var(--fm-border-strong,#d0d5dd);transition:background-color .16s ease;box-sizing:border-box}
      .fms-switch span::after{content:"";display:block;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(16,24,40,.3);transition:transform .16s ease}
      .fms-switch input:checked+span{background:var(--primary,#d93025)}
      .fms-switch input:checked+span::after{transform:translateX(14px)}
      .fms-switch input:focus-visible+span{box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),.16)}
      .fms-switch input:disabled+span{opacity:.5;cursor:default}
      .fms-rows{display:flex;flex-direction:column;padding:0 6px}
      .fms-row{position:relative;display:flex;align-items:center;gap:12px;min-height:52px;padding:6px 8px;border-radius:9px;cursor:pointer}
      .fms-row:hover{background:var(--fm-hover,#f9fafb)}
      .fms-row-icon{width:16px;text-align:center;color:var(--fm-text-3,#667085);font-size:13px;flex:none}
      .fms-row-text{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:2px}
      .fms-row-text b{font-size:13px;font-weight:650}
      .fms-row-text small{font-size:11.5px;color:var(--fm-text-3,#667085)}
      .fms-grid{display:grid;grid-template-columns:minmax(124px,1.8fr) repeat(var(--fms-kinds,5),minmax(0,1fr));align-items:center;padding:2px 10px 4px;row-gap:2px}
      .fms-grid-kind{display:flex;flex-direction:column;align-items:center;gap:4px;padding:2px 2px 6px;font-size:10.5px;font-weight:700;line-height:1.15;color:var(--fm-text-3,#667085);text-align:center}
      .fms-grid-kind i{font-size:13px;color:var(--fm-text-2,#475467)}
      .fms-grid-field{font-size:12.5px;font-weight:650;padding:0 4px;min-height:36px;display:flex;align-items:center;border-top:1px solid var(--fm-border,#eaecf0)}
      .fms-grid-cell{display:flex;align-items:center;justify-content:center;min-height:36px;border-top:1px solid var(--fm-border,#eaecf0)}
      .fms-grid-cell.na{color:var(--fm-text-4,#98a2b3);font-size:12px}
      .fms-req{font:inherit;cursor:pointer}
      .fms-req:disabled{cursor:default;opacity:.6}
      .fms-req.tick{width:24px;height:24px;border-radius:7px;border:1.5px solid var(--fm-border-strong,#d0d5dd);background:var(--fm-surface,#fff);color:transparent;display:inline-flex;align-items:center;justify-content:center;font-size:11px;padding:0;transition:background-color .15s ease,border-color .15s ease,color .15s ease}
      .fms-req.tick:hover:not(:disabled){border-color:var(--primary,#d93025)}
      .fms-req.tick[aria-pressed="true"]{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .fms-req:focus-visible{outline:none;box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.2)}
      .fms-kinds{display:none}
      .fms-status{position:sticky;bottom:0;display:flex;align-items:center;gap:8px;min-height:40px;padding:0 16px;border-top:1px solid var(--fm-border,#eaecf0);background:var(--fm-surface,#fff);font-size:12px;font-weight:650;color:var(--fm-text-3,#667085)}
      .fms-status>i{font-size:12px;flex:none}
      .fms-status>span{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .fms-status[data-state="saved"]>i{color:var(--fm-success,#12b76a)}
      .fms-status[data-state="error"]{color:var(--fm-danger,#d92d20)}
      .fms-link{margin-left:auto;border:0;background:transparent;padding:6px 4px;font:inherit;font-weight:800;color:var(--primary-readable,var(--primary,#d93025));cursor:pointer}
      @container fms (min-width:760px){.fms-cols{grid-template-columns:minmax(0,1fr) minmax(0,1.15fr)}}
      @container fms (max-width:520px){
        .fms-cols{padding:10px;gap:10px}
        .fms-col{gap:10px}
        .fms-cat{min-height:48px}
        .fms-cat-name{height:38px;font-size:15px}
        .fms-icon{opacity:1;width:36px;height:36px;font-size:14px}
        .fms-cat-gap{width:36px}
        .fms-cat-add{min-height:50px}
        .fms-cat-add input{height:38px;font-size:15px}
        .fms-add-go{height:38px}
        .fms-switch span{width:44px;height:26px;padding:3px}
        .fms-switch span::after{width:20px;height:20px}
        .fms-switch input:checked+span::after{transform:translateX(18px)}
        .fms-row{min-height:58px}
        .fms-row-text b{font-size:14px}
        .fms-grid{display:none}
        .fms-kinds{display:flex;flex-direction:column;padding:0 14px 6px}
        .fms-kind{display:flex;flex-direction:column;gap:8px;padding:10px 0}
        .fms-kind+.fms-kind{border-top:1px solid var(--fm-border,#eaecf0)}
        .fms-kind-name{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:750}
        .fms-kind-name i{width:16px;text-align:center;color:var(--fm-text-3,#667085)}
        .fms-chips{display:flex;flex-wrap:wrap;gap:6px}
        .fms-req.chip{display:inline-flex;align-items:center;gap:6px;height:34px;padding:0 12px;border-radius:999px;border:1px solid var(--fm-border-strong,#d0d5dd);background:var(--fm-surface,#fff);font-size:13px;font-weight:650;color:var(--fm-text-2,#475467)}
        .fms-req.chip i{display:none;font-size:11px}
        .fms-req.chip[aria-pressed="true"]{border-color:var(--primary,#d93025);background:var(--fm-brand-soft,rgba(var(--primary-rgb,217,48,37),.08));color:var(--primary-readable,var(--primary,#d93025))}
        .fms-req.chip[aria-pressed="true"] i{display:inline}
        .fms-status{min-height:46px;padding-bottom:var(--fm-window-safe-bottom,0px)}
      }
      @media (prefers-reduced-motion:reduce){.fms-cat.fms-new{animation:none}.fms-switch span,.fms-switch span::after{transition:none}}
    `;
  }

  function injectCSS(){
    let style = document.getElementById('money-settings-css');
    if (!style) {
      style = document.createElement('style');
      style.id = 'money-settings-css';
      document.head.appendChild(style);
    }
    const text = css();
    if (style.textContent !== text) style.textContent = text;
  }

  // What saving these values would write (the same composition a change in the dialog saves); for checks and tests.
  function moduleFrom(options = {}){
    const builtInLabel = typeof options.builtInLabel === 'function' ? options.builtInLabel : (id) => cleanText(id);
    return nextModule(working({ ...options, draft:{} }), builtInLabel);
  }

  // The view in the shared settings window. Returns the window ({ close }), or null where there is none.
  function open(options = {}){
    const chrome = rootWindow.AppChrome;
    if (typeof chrome?.settingsModal !== 'function') return null;
    const draft = {};
    return chrome.settingsModal({ id:'money-settings', size:'small', title:cleanText(options.title, say('m_7d461dc7d355cc', 'Settings')),
      render:(body) => {
        body.classList.add('fms-host');
        body.innerHTML = html({ ...options, draft });
        return mount(body.querySelector('[data-fms]'), { ...options, draft });
      },
      onClose:(modal) => options.onClose?.(modal)
    });
  }

  window.FirstMateMoneySettings = { open, html, mount, moduleFrom };
})();
