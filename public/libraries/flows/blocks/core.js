/* libraries/flows/blocks/core.js
 * Renderers for the core block kinds (server: v1/flows/blocks/core.ts): say, note, ask, choice, buttons, outcome,
 * group. Moved from the v1 player unchanged in markup. Each `mount(el, ctx)` draws into its own box and returns
 * `{ valid(), hint(), summary(), value(), destroy() }`; the player reads `value()` when the step is left.
 */
(function(){
  const F = window.FirstMateFlows;
  if (!F?.registerBlock) return;
  const clean = (value) => String(value ?? '').trim();
  const fixed = { valid: () => true, hint: () => '', summary: () => '', value: () => undefined, destroy(){} };

  F.registerBlock('say', {
    css: `.fmf-say{margin:0;padding:12px 14px;border-left:4px solid var(--primary,#2563eb);background:#f8fafc;border-radius:0 12px 12px 0;font-size:15px;line-height:1.55;font-weight:600;white-space:pre-wrap}
.fmf[data-kind="call"] .fmf-say{font-size:17px}
.fmf-say::before{content:"\\201C";color:var(--primary,#2563eb);font-weight:900;margin-right:2px}
.fmf[data-kind="workflow"] .fmf-say::before{content:none}
.fmf-say-heading{margin:0;font-size:15px;font-weight:850}
.fmf-say-image{max-width:100%;border-radius:12px}`,
    mount(el, ctx){
      const { block, esc, L } = ctx;
      el.innerHTML = `${block.heading ? `<h4 class="fmf-say-heading">${esc(block.heading)}</h4>` : ''}${block.image ? `<img class="fmf-say-image" src="${esc(block.image)}" alt="">` : ''}<p class="fmf-say" data-say="${esc(L('say', 'Say'))}" data-block="${esc(block.id)}">${esc(block.text)}</p>`;
      return { ...fixed, summary: () => block.text };
    }
  });

  F.registerBlock('note', {
    mount(el, ctx){
      el.innerHTML = `<p class="fmf-note" data-block="${ctx.esc(ctx.block.id)}"><i class="fas fa-circle-info" aria-hidden="true"></i><span>${ctx.esc(ctx.block.text)}</span></p>`;
      return fixed;
    }
  });

  const fieldCss = `.fmf-field{display:flex;flex-direction:column;gap:6px}
.fmf-field>label,.fmf-field>.fmf-label{font-weight:800;font-size:13px;color:#344054}
.fmf-field input,.fmf-field textarea,.fmf-field select{font:inherit;font-size:14px;border:1px solid #d0d5dd;border-radius:10px;padding:9px 11px;color:#101828;background:#fff;outline:none;min-width:0}
.fmf-field textarea{min-height:76px;resize:vertical}
.fmf-field input:focus,.fmf-field textarea:focus,.fmf-field select:focus{border-color:var(--primary,#2563eb);box-shadow:0 0 0 3px rgba(var(--primary-rgb,37,99,235),.14)}
.fmf-options{display:flex;flex-wrap:wrap;gap:8px}
.fmf-option{border:1.5px solid #e4e7ec;background:#fff;border-radius:999px;padding:8px 14px;font:inherit;font-size:13px;font-weight:750;color:#344054;cursor:pointer}
.fmf-option[aria-pressed="true"]{border-color:var(--primary,#2563eb);background:rgba(var(--primary-rgb,37,99,235),.08);color:var(--primary,#2563eb)}
.fmf-choice .fmf-options{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr))}
.fmf-choice .fmf-option{border-radius:12px;padding:12px 14px;text-align:left}`;

  F.registerBlock('ask', {
    css: fieldCss,
    mount(el, ctx){
      const { block, esc, L } = ctx, value = ctx.value;
      const id = `fmf_${block.key}_${Math.random().toString(36).slice(2, 7)}`;
      const options = block.input === 'yes_no' ? [{ id: 'yes', label: L('yes', 'Yes') }, { id: 'no', label: L('no', 'No') }] : (block.options || []);
      const pick = block.input === 'select' || block.input === 'multi' || block.input === 'yes_no';
      if (pick) {
        const picked = (option) => block.input === 'multi' ? Array.isArray(value) && value.includes(option.id) : block.input === 'yes_no' ? (value === true ? 'yes' : value === false ? 'no' : '') === option.id : value === option.id;
        el.innerHTML = `<div class="fmf-field" data-block="${esc(block.id)}"><span class="fmf-label">${esc(block.label)}</span><div class="fmf-options">${options.map((option) => `<button type="button" class="fmf-option" data-key="${esc(block.key)}" data-value="${esc(option.id)}" data-multi="${block.input === 'multi'}" aria-pressed="${picked(option)}">${esc(option.label)}</button>`).join('')}</div></div>`;
      } else {
        const label = `<label for="${id}">${esc(block.label)}${block.required ? ' <span aria-hidden="true" style="color:#b42318">*</span>' : ''}</label>`;
        const attrs = `id="${id}" data-key="${esc(block.key)}" data-input="${esc(block.input)}" placeholder="${esc(block.placeholder || '')}"`;
        if (block.input === 'paragraph' || block.input === 'address') el.innerHTML = `<div class="fmf-field" data-block="${esc(block.id)}">${label}<textarea ${attrs} rows="${block.input === 'address' ? 2 : 3}">${esc(value ?? '')}</textarea></div>`;
        else {
          const type = { number: 'number', money: 'number', date: 'date', phone: 'tel', email: 'email' }[block.input] || 'text';
          el.innerHTML = `<div class="fmf-field" data-block="${esc(block.id)}">${label}<input type="${type}" ${attrs} value="${esc(value ?? '')}" ${block.input === 'money' ? 'step="0.01"' : ''}></div>`;
        }
      }
      const onClick = (event) => {
        const option = event.target.closest('.fmf-option');
        if (!option || !el.contains(option)) return;
        if (option.dataset.multi === 'true') option.setAttribute('aria-pressed', String(option.getAttribute('aria-pressed') !== 'true'));
        else el.querySelectorAll('.fmf-option').forEach((button) => button.setAttribute('aria-pressed', String(button === option)));
        ctx.change();
      };
      const onKey = (event) => { if (event.key === 'Enter' && event.target.matches('input')) { event.preventDefault(); ctx.advance(); } };
      el.addEventListener('click', onClick);
      el.addEventListener('keydown', onKey);
      const read = () => {
        if (pick) {
          const on = [...el.querySelectorAll('.fmf-option[aria-pressed="true"]')].map((button) => button.dataset.value);
          if (block.input === 'multi') return on;
          return on[0] ? (block.input === 'yes_no' ? on[0] === 'yes' : on[0]) : undefined;
        }
        const input = el.querySelector('input,textarea');
        return input && clean(input.value) ? input.value : undefined;
      };
      return {
        valid: () => !block.required || read() !== undefined, hint: () => '', summary: () => { const v = read(); return Array.isArray(v) ? v.join(', ') : v === undefined ? '' : String(v); },
        value: read, destroy(){ el.removeEventListener('click', onClick); el.removeEventListener('keydown', onKey); }
      };
    }
  });

  F.registerBlock('choice', {
    css: fieldCss,
    mount(el, ctx){
      const { block, esc } = ctx, value = ctx.value;
      el.innerHTML = `<div class="fmf-field fmf-choice" data-block="${esc(block.id)}"><span class="fmf-label">${esc(block.label)}</span>
          <div class="fmf-options" role="radiogroup">${block.options.map((option) => `<button type="button" class="fmf-option" role="radio" data-key="${esc(block.key)}" data-value="${esc(option.id)}" aria-pressed="${value === option.id}" aria-checked="${value === option.id}">${esc(option.label)}</button>`).join('')}</div></div>`;
      const onClick = (event) => {
        const option = event.target.closest('.fmf-option');
        if (!option || !el.contains(option)) return;
        el.querySelectorAll('.fmf-option').forEach((button) => { const on = button === option; button.setAttribute('aria-pressed', String(on)); button.setAttribute('aria-checked', String(on)); });
        ctx.change();
        // A choice that decides where the flow goes moves on at once when it is the only thing to answer.
        if (ctx.soleChoice) ctx.advance();
      };
      el.addEventListener('click', onClick);
      const read = () => el.querySelector('.fmf-option[aria-pressed="true"]')?.dataset.value || undefined;
      return { valid: () => !block.required || !!read(), hint: () => '', summary: () => block.options.find((option) => option.id === read())?.label || '', value: read, destroy(){ el.removeEventListener('click', onClick); } };
    }
  });

  // End buttons are drawn by the style's footer as the run's end choices; the block itself draws nothing.
  F.registerBlock('buttons', { mount(){ return fixed; } });
  // An outcome ends the run when its step is left; nothing to draw.
  F.registerBlock('outcome', { mount(){ return fixed; } });

  F.registerBlock('group', {
    css: `.fmf-group{display:flex;flex-direction:column;gap:12px}
.fmf-group[data-layout="row"]>.fmf-group-body{display:flex;flex-wrap:wrap;gap:12px}
.fmf-group>h4{margin:0;font-size:13px;font-weight:850;color:#344054}
.fmf-group-body{display:flex;flex-direction:column;gap:12px}`,
    mount(el, ctx){
      const { block, esc } = ctx;
      el.innerHTML = `<section class="fmf-group" data-block="${esc(block.id)}" data-layout="${esc(block.layout || 'stack')}">${block.title ? `<h4>${esc(block.title)}</h4>` : ''}<div class="fmf-group-body"></div></section>`;
      const body = el.querySelector('.fmf-group-body');
      for (const child of block.blocks || []) ctx.mount(child, body);
      return fixed;
    }
  });
})();
