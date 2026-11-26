/* Scope-of-work variants in the material calculations editor (GP-298): the editor's Workflow tab and the tags drawn on
 * its categories.
 *
 * The data is the organization's measurement defaults (public/v1/materials/scope-variants.ts): `workflow`, the questions
 * a job is asked before its lists are made, each with its answers and a default, and `groups`, each category tagged in
 * plain English (`applies_when`) with the answers it is used for (`when`). Both are optional and absent by default. The
 * assistant builds them with its material_calculations_* variant tools; this tab lets a person change them by hand. It
 * only edits the data: every change is one save through the editor (`save(change)`, a function that changes a copy of
 * the settings), and the server checks it.
 *
 *   FirstMateCalculationsWorkflow.render(container, { settings, save, t, esc })   draws the tab into container
 *   FirstMateCalculationsWorkflow.categoryTagHtml(settings, name, { t, esc })    the tag under a category's heading
 *   FirstMateCalculationsWorkflow.categories(settings)                           every category, in order
 */
(function(root){
  'use strict';
  if (root.FirstMateCalculationsWorkflow?.version) return;
  const VERSION = '20261126-gp298';
  const plainEsc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const plainT = (key, fallback, values) => String(fallback).replace(/\{(\w+)\}/g, (match, name) => (values && name in values ? String(values[name]) : match));
  const text = (value) => String(value ?? '').trim();
  const same = (a, b) => text(a).toLowerCase() === text(b).toLowerCase();
  const slug = (value, taken) => {
    let base = text(value).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 50) || 'answer';
    if (!/^[a-z]/.test(base)) base = `a_${base}`;
    let out = base, n = 2;
    while (taken.has(out)) out = `${base}_${n++}`;
    return out;
  };

  function injectStyles(){
    if (document.getElementById('fm-calculations-workflow-style')) return;
    const style = document.createElement('style');
    style.id = 'fm-calculations-workflow-style';
    style.textContent = `
      .mcw{max-width:980px;padding:6px 0 30px}
      .mcw-intro{margin:4px 0 16px;color:#475467;line-height:1.5;max-width:720px}
      .mcw-section{margin:0 0 22px}
      .mcw-section h3{display:flex;align-items:center;gap:10px;margin:0 0 10px;font-size:14px;font-weight:700;color:#101828}
      .mcw-section h3 small{font-weight:500;font-size:12px;color:#667085}
      .mcw-card{background:#f9fafb;border-radius:14px;box-shadow:inset 0 0 0 1px rgba(16,24,40,.05);padding:14px 14px 12px;margin:0 0 12px}
      .mcw-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
      .mcw-input{flex:1;min-width:160px;height:34px;padding:0 10px;border:0;border-radius:9px;background:#fff;box-shadow:inset 0 0 0 1px rgba(16,24,40,.12);font:inherit;color:#101828}
      .mcw-input:focus{outline:none;box-shadow:inset 0 0 0 2px var(--primary,#d93025)}
      .mcw-input.is-question{font-weight:650;font-size:14px}
      .mcw-answers{display:grid;gap:6px;margin:10px 0 0 2px}
      .mcw-answer{display:flex;align-items:center;gap:8px}
      .mcw-answer .mcw-input{height:30px;min-width:120px;max-width:320px}
      .mcw-default{display:inline-flex;align-items:center;gap:5px;font-size:12px;color:#667085;cursor:pointer;white-space:nowrap}
      .mcw-default input{accent-color:var(--primary,#d93025)}
      .mcw-icon{display:grid;place-items:center;width:28px;height:28px;border:0;border-radius:8px;background:transparent;color:#98a2b3;cursor:pointer}
      .mcw-icon:hover{background:rgba(15,23,42,.06);color:#475467}
      .mcw-link{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px;border:0;border-radius:8px;background:transparent;color:var(--primary-readable,var(--primary,#d93025));font:inherit;font-size:12.5px;font-weight:650;cursor:pointer}
      .mcw-link:hover{background:rgba(var(--primary-rgb,217,48,37),.08)}
      .mcw-empty{padding:22px;border-radius:14px;background:#f9fafb;color:#475467;line-height:1.5}
      .mcw-switch{display:inline-flex;align-items:center;gap:8px;font-size:12.5px;font-weight:500;color:#475467;cursor:pointer}
      .mcw-switch input{accent-color:var(--primary,#d93025)}
      .mcw-cat{display:grid;grid-template-columns:minmax(140px,200px) minmax(0,1fr);gap:8px 14px;align-items:start;padding:12px 14px;border-radius:12px;background:#f9fafb;margin:0 0 8px}
      .mcw-cat .mcw-input{display:block;width:100%;box-sizing:border-box}
      .mcw-cat-name{font-weight:650;color:#101828;padding-top:7px}
      .mcw-cat-name small{display:block;margin-top:2px;font-weight:500;font-size:11.5px;color:#98a2b3}
      .mcw-chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:8px}
      .mcw-chips span{font-size:12px;color:#667085;margin-right:2px}
      .mcw-chip{height:26px;padding:0 10px;border:0;border-radius:13px;background:#fff;box-shadow:inset 0 0 0 1px rgba(16,24,40,.14);font:inherit;font-size:12px;color:#475467;cursor:pointer}
      .mcw-chip[aria-pressed="true"]{background:rgba(var(--primary-rgb,217,48,37),.1);box-shadow:inset 0 0 0 1px rgba(var(--primary-rgb,217,48,37),.4);color:var(--primary-readable,var(--primary,#d93025));font-weight:650}
      .mce-cat-tag{margin:-6px 14px 8px 34px;font-size:12px;line-height:1.4;color:#667085}
      .mce-cat-tag b{font-weight:600;color:#475467}
      .mce-cat.is-brought-up{box-shadow:inset 0 0 0 2px rgba(var(--primary-rgb,217,48,37),.35);transition:box-shadow .3s ease}
      @media(max-width:700px){.mcw-cat{grid-template-columns:minmax(0,1fr)}.mcw-cat-name{padding-top:0}}
    `;
    document.head.appendChild(style);
  }

  /** Every category the lines and labor items use, then any tagged category with no lines yet. */
  function categories(settings){
    const names = [];
    const add = (name) => { if (text(name) && !names.some((entry) => same(entry, name))) names.push(text(name)); };
    (settings?.materials?.rules || []).forEach((rule) => add(rule.group || 'Materials'));
    (settings?.labor?.items || []).forEach((entry) => add(entry.group));
    (settings?.groups || []).forEach((group) => add(group.name));
    return names;
  }
  const groupOf = (settings, name) => (settings?.groups || []).find((group) => same(group.name, name)) || null;
  const questionLabel = (question) => text(question?.label).replace(/\?$/, '');
  /** The answers of one question a category is used for: those `in`, else all but `not_in`, else all. */
  function usedFor(group, question){
    const all = question.options.map((option) => option.value);
    const conditions = (group?.when || []).filter((condition) => condition.question === question.key);
    return all.filter((value) => conditions.every((condition) => (!condition.in || condition.in.includes(value)) && (!condition.not_in || !condition.not_in.includes(value))));
  }

  /** The tag drawn under a category's heading: its plain English and the answers it is used for. Empty with no tag. */
  function categoryTagHtml(settings, name, helpers = {}){
    const esc = helpers.esc || plainEsc, t = helpers.t || plainT;
    const group = groupOf(settings, name);
    if (!group) return '';
    const questions = settings?.workflow?.questions || [];
    const answers = questions.map((question) => {
      const used = usedFor(group, question);
      if (used.length === question.options.length) return '';
      const words = used.map((value) => question.options.find((option) => option.value === value)?.label || value).join(', ');
      return `<b>${esc(questionLabel(question))}:</b> ${esc(words || t('calc_workflow_never', 'never'))}`;
    }).filter(Boolean);
    const parts = [group.applies_when ? esc(group.applies_when) : '', ...answers];
    return parts.length ? `<div class="mce-cat-tag" data-mce-cat-tag>${parts.join(' · ')}</div>` : '';
  }

  function render(container, options = {}){
    injectStyles();
    const esc = options.esc || plainEsc, t = options.t || plainT, save = options.save;
    const settings = options.settings || {};
    const workflow = settings.workflow || null;
    const questions = workflow?.questions || [];
    const cats = categories(settings);
    const questionHtml = (question, index) => `
      <div class="mcw-card" data-mcw-question="${index}">
        <div class="mcw-row">
          <input class="mcw-input is-question" data-mcw-field="label" value="${esc(question.label)}" aria-label="${esc(t('calc_workflow_question', 'Question'))}" maxlength="200">
          <button type="button" class="mcw-icon" data-mcw-remove-question aria-label="${esc(t('calc_workflow_remove_question', 'Remove this question'))}" data-fm-tooltip="${esc(t('calc_workflow_remove_question', 'Remove this question'))}"><i class="fas fa-trash-can" aria-hidden="true"></i></button>
        </div>
        <div class="mcw-answers">
          ${question.options.map((option, optionIndex) => `<div class="mcw-answer" data-mcw-option="${optionIndex}">
            <input class="mcw-input" data-mcw-field="option" value="${esc(option.label)}" aria-label="${esc(t('calc_workflow_answer', 'Answer'))}" maxlength="80">
            <label class="mcw-default"><input type="radio" name="mcw-default-${index}" data-mcw-default ${question.default === option.value ? 'checked' : ''}>${esc(t('calc_workflow_default', 'Default'))}</label>
            ${question.options.length > 2 ? `<button type="button" class="mcw-icon" data-mcw-remove-option aria-label="${esc(t('calc_workflow_remove_answer', 'Remove this answer'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button>` : ''}
          </div>`).join('')}
          <div><button type="button" class="mcw-link" data-mcw-add-option><i class="fas fa-plus" aria-hidden="true"></i>${esc(t('calc_workflow_add_answer', 'Add an answer'))}</button></div>
        </div>
      </div>`;
    const catHtml = (name) => {
      const group = groupOf(settings, name);
      const lines = (settings.materials?.rules || []).filter((rule) => same(rule.group || 'Materials', name)).length;
      return `<div class="mcw-cat" data-mcw-cat="${esc(name)}">
        <div class="mcw-cat-name">${esc(name)}<small>${esc(t('calc_workflow_lines', '{count} lines', { count:lines }))}</small></div>
        <div>
          <input class="mcw-input" data-mcw-field="applies_when" value="${esc(group?.applies_when || '')}" placeholder="${esc(t('calc_workflow_applies_placeholder', 'When this is used, in plain words: e.g. shake roofs only'))}" maxlength="300" aria-label="${esc(t('calc_workflow_applies', 'When it is used'))}">
          ${questions.map((question) => {
            const used = usedFor(group, question);
            return `<div class="mcw-chips" data-mcw-chips="${esc(question.key)}"><span>${esc(questionLabel(question))}:</span>${question.options.map((option) => `<button type="button" class="mcw-chip" data-mcw-chip="${esc(option.value)}" aria-pressed="${used.includes(option.value)}">${esc(option.label)}</button>`).join('')}</div>`;
          }).join('')}
        </div>
      </div>`;
    };
    container.innerHTML = `<div class="mcw" data-mcw>
      <p class="mcw-intro">${esc(t('calc_workflow_intro', 'A few questions asked about each job before its materials, labor and equipment are made, such as what kind of roof it is. Each answer picks which categories are used. A job nobody answers for takes the defaults, so your lists stay as they are until someone answers.'))}</p>
      <section class="mcw-section">
        <h3>${esc(workflow?.title || t('calc_workflow_title', 'Scope of work questions'))}
          ${workflow ? `<label class="mcw-switch"><input type="checkbox" data-mcw-enabled ${workflow.enabled !== false ? 'checked' : ''}>${esc(t('calc_workflow_ask', 'Ask these on each job'))}</label>` : ''}</h3>
        ${questions.length ? questions.map(questionHtml).join('') : `<div class="mcw-empty">${esc(t('calc_workflow_empty', 'No questions yet: every job uses the same lists. Ask the agent to make them vary by kind of roof, or add a question here.'))}</div>`}
        <button type="button" class="mcw-link" data-mcw-add-question><i class="fas fa-plus" aria-hidden="true"></i>${esc(t('calc_workflow_add_question', 'Add a question'))}</button>
      </section>
      ${questions.length ? `<section class="mcw-section">
        <h3>${esc(t('calc_workflow_categories', 'Which categories each answer uses'))}<small>${esc(t('calc_workflow_categories_sub', 'A category with every answer on is used on every job.'))}</small></h3>
        ${cats.map(catHtml).join('')}
      </section>` : ''}
    </div>`;

    // ---- Changes by hand: each is one save of a copy of the settings.
    const change = (edit) => { if (typeof save === 'function') void save(edit); };
    const questionAt = (element) => Number(element.closest('[data-mcw-question]')?.dataset.mcwQuestion);
    const optionAt = (element) => Number(element.closest('[data-mcw-option]')?.dataset.mcwOption);
    const setGroup = (draft, name, edit) => {
      draft.groups = Array.isArray(draft.groups) ? draft.groups : [];
      let group = draft.groups.find((entry) => same(entry.name, name));
      if (!group) draft.groups.push(group = { name, applies_when:'', when:[] });
      edit(group);
      // A tag that says nothing is no tag.
      draft.groups = draft.groups.filter((entry) => text(entry.applies_when) || (entry.when || []).length);
      if (!draft.groups.length) delete draft.groups;
    };
    const root_ = container.querySelector('[data-mcw]');
    root_.addEventListener('change', (event) => {
      const target = event.target;
      if (target.matches('[data-mcw-enabled]')) return change((draft) => { if (draft.workflow) draft.workflow.enabled = target.checked; });
      if (target.matches('[data-mcw-default]')) {
        const q = questionAt(target), o = optionAt(target);
        return change((draft) => { const question = draft.workflow.questions[q]; question.default = question.options[o].value; });
      }
      const field = target.dataset.mcwField;
      if (field === 'label') {
        const q = questionAt(target), value = text(target.value);
        if (!value) { target.value = questions[q]?.label || ''; return; }
        return change((draft) => { draft.workflow.questions[q].label = value; });
      }
      if (field === 'option') {
        const q = questionAt(target), o = optionAt(target), value = text(target.value);
        if (!value) { target.value = questions[q]?.options[o]?.label || ''; return; }
        // The label changes; the stored answer keeps its value, so the tags that name it still do.
        return change((draft) => { draft.workflow.questions[q].options[o].label = value; });
      }
      if (field === 'applies_when') {
        const name = target.closest('[data-mcw-cat]').dataset.mcwCat, value = text(target.value);
        return change((draft) => setGroup(draft, name, (group) => { group.applies_when = value; }));
      }
    });
    root_.addEventListener('click', (event) => {
      const target = event.target;
      if (target.closest('[data-mcw-add-question]')) {
        return change((draft) => {
          const taken = new Set((draft.workflow?.questions || []).map((question) => question.key));
          const first = !draft.workflow;
          draft.workflow = draft.workflow || { enabled:true, title:t('calc_workflow_title', 'Scope of work questions'), questions:[] };
          const label = first ? t('calc_workflow_first_question', 'What kind of roof is this?') : t('calc_workflow_new_question', 'New question');
          const options = first
            ? [['shingles', t('calc_workflow_shingles', 'Shingles')], ['metal', t('calc_workflow_metal', 'Metal')], ['shake', t('calc_workflow_shake', 'Shake')], ['tile', t('calc_workflow_tile', 'Tile')]]
            : [['first', t('calc_workflow_answer_1', 'First answer')], ['second', t('calc_workflow_answer_2', 'Second answer')]];
          draft.workflow.questions.push({ key:slug(first ? 'roof_type' : label, taken), label, options:options.map(([value, text_]) => ({ value, label:text_ })), default:options[0][0] });
        });
      }
      if (target.closest('[data-mcw-remove-question]')) {
        const q = questionAt(target), key = questions[q]?.key;
        return change((draft) => {
          draft.workflow.questions.splice(q, 1);
          // The tags stop depending on a question that is gone.
          (draft.groups || []).forEach((group) => { group.when = (group.when || []).filter((condition) => condition.question !== key); });
          draft.groups = (draft.groups || []).filter((group) => text(group.applies_when) || group.when.length);
          if (!draft.groups.length) delete draft.groups;
          if (!draft.workflow.questions.length) delete draft.workflow;
        });
      }
      if (target.closest('[data-mcw-add-option]')) {
        const q = questionAt(target);
        return change((draft) => {
          const question = draft.workflow.questions[q], label = t('calc_workflow_new_answer', 'New answer');
          question.options.push({ value:slug(label, new Set(question.options.map((option) => option.value))), label });
        });
      }
      if (target.closest('[data-mcw-remove-option]')) {
        const q = questionAt(target), o = optionAt(target), question = questions[q], value = question?.options[o]?.value;
        return change((draft) => {
          const entry = draft.workflow.questions[q];
          entry.options.splice(o, 1);
          if (entry.default === value) entry.default = entry.options[0].value;
          (draft.groups || []).forEach((group) => (group.when || []).forEach((condition) => {
            if (condition.question !== entry.key) return;
            if (condition.in) condition.in = condition.in.filter((answer) => answer !== value);
            if (condition.not_in) condition.not_in = condition.not_in.filter((answer) => answer !== value);
            if (condition.in && !condition.in.length) condition.in = [entry.options[0].value];
            if (condition.not_in && !condition.not_in.length) delete condition.not_in;
          }));
          (draft.groups || []).forEach((group) => { group.when = (group.when || []).filter((condition) => condition.in || condition.not_in); });
        });
      }
      const chip = target.closest('[data-mcw-chip]');
      if (chip) {
        const name = chip.closest('[data-mcw-cat]').dataset.mcwCat, key = chip.closest('[data-mcw-chips]').dataset.mcwChips, value = chip.dataset.mcwChip;
        const question = questions.find((entry) => entry.key === key);
        if (!question) return;
        const used = new Set(usedFor(groupOf(settings, name), question));
        if (used.has(value)) used.delete(value); else used.add(value);
        if (!used.size) return; // A category no answer uses would never be bought: leave at least one.
        return change((draft) => setGroup(draft, name, (group) => {
          group.when = (group.when || []).filter((condition) => condition.question !== key);
          if (used.size < question.options.length) group.when.push({ question:key, in:question.options.map((option) => option.value).filter((entry) => used.has(entry)) });
        }));
      }
    });
  }

  root.FirstMateCalculationsWorkflow = { version:VERSION, render, categoryTagHtml, categories };
})(window);
