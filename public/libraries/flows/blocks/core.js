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

  /** What an answer shows besides its words (its icon, a line under it, its picture): only the styles that have room draw it. */
  const more = (option) => option.icon || option.description || option.image;
  const inner = (option, esc) => !more(option) ? esc(option.label) : `${option.image ? `<img class="fmf-option-x" src="${esc(option.image)}" alt="" loading="lazy">` : option.icon ? `<i class="fas ${esc(option.icon)} fmf-option-x" aria-hidden="true"></i>` : ''}<span class="fmf-option-l">${esc(option.label)}${option.description ? `<small class="fmf-option-x">${esc(option.description)}</small>` : ''}</span>`;
  const about = (block, esc) => block.description ? `<span class="fmf-about">${esc(block.description)}</span>` : '';
  const look = (block) => ['cards', 'list'].includes(block.display) ? ` data-look="${block.display}"` : '';
  const fieldCss = `.fmf-option-x,.fmf-about{display:none}
.fmf-field{display:flex;flex-direction:column;gap:6px}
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
      const drop = block.input === 'select' && block.display === 'dropdown';
      if (drop) el.innerHTML = `<div class="fmf-field" data-block="${esc(block.id)}"><label for="${id}">${esc(block.label)}${block.required ? ' <span aria-hidden="true" style="color:#b42318">*</span>' : ''}</label>${about(block, esc)}<select id="${id}" data-key="${esc(block.key)}"><option value="">${esc(block.placeholder || L('choose', 'Choose…'))}</option>${options.map((option) => `<option value="${esc(option.id)}" ${value === option.id ? 'selected' : ''}>${esc(option.label)}</option>`).join('')}</select></div>`;
      else if (pick) {
        const picked = (option) => block.input === 'multi' ? Array.isArray(value) && value.includes(option.id) : block.input === 'yes_no' ? (value === true ? 'yes' : value === false ? 'no' : '') === option.id : value === option.id;
        el.innerHTML = `<div class="fmf-field" data-block="${esc(block.id)}"><span class="fmf-label">${esc(block.label)}</span>${about(block, esc)}<div class="fmf-options"${look(block)}>${options.map((option) => `<button type="button" class="fmf-option" data-key="${esc(block.key)}" data-value="${esc(option.id)}" data-multi="${block.input === 'multi'}" aria-pressed="${picked(option)}">${inner(option, esc)}</button>`).join('')}</div></div>`;
      } else {
        const label = `<label for="${id}">${esc(block.label)}${block.required ? ' <span aria-hidden="true" style="color:#b42318">*</span>' : ''}</label>${about(block, esc)}`;
        const attrs = `id="${id}" data-key="${esc(block.key)}" data-input="${esc(block.input)}" placeholder="${esc(block.placeholder || '')}"`;
        if (block.input === 'paragraph' || block.input === 'address') el.innerHTML = `<div class="fmf-field" data-block="${esc(block.id)}">${label}<textarea ${attrs} rows="${block.input === 'address' ? 2 : 3}">${esc(value ?? '')}</textarea></div>`;
        else {
          const type = { number: 'number', money: 'number', percent: 'number', date: 'date', phone: 'tel', email: 'email' }[block.input] || 'text';
          const range = block.input === 'money' ? 'step="0.01"' : block.input === 'percent' ? 'min="0" max="100" step="any"' : '';
          el.innerHTML = `<div class="fmf-field" data-block="${esc(block.id)}">${label}<input type="${type}" ${attrs} value="${esc(value ?? '')}" ${range}></div>`;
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
      // As it is typed, not when the field is left: leaving it is often the press on Next, and redrawing the footer then loses that press.
      const onPick = () => ctx.change();
      el.addEventListener('click', onClick);
      el.addEventListener('keydown', onKey);
      el.addEventListener('input', onPick);
      const read = () => {
        if (drop) return el.querySelector('select').value || undefined;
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
        value: read, destroy(){ el.removeEventListener('click', onClick); el.removeEventListener('keydown', onKey); el.removeEventListener('input', onPick); }
      };
    }
  });

  /* The setups' shared choice row (`display: 'tiles'`), moved here from guided-setup.js: setup modules that draw their
     own choices use the same classes, so the setup styles load this family with every step. */
  const choiceCss = `
    /* GP-46: one layout for a step whose answer is one of a few choices, in every setup. The row is .gxs-choices with
       --gxs-n, how many there are; each choice is a .gxs-choice holding its .gxs-choice-icon, its .gxs-choice-text (a
       title and a line) and its .gxs-choice-tick. A desktop shows tall, near-square tiles side by side, evenly spaced
       (the room either side is the gap), narrower and shorter the more there are; a phone shows full-width rectangles,
       one above the other, sharing the sheet's height evenly. The setup keeps its own border, colours and ticked look.
       The row has as much room under it as over it (GP-220): above is the intro's 14px and the row's top, below the
       row's bottom and the step's 24px, so the tiles never sit tight on the footer or the sheet's edge. */
    .gxs-choices{--gxs-n:2;--gxs-gap:calc(10px + 24px / var(--gxs-n));display:grid;grid-template-columns:repeat(var(--gxs-n),minmax(0,calc(130px + 320px / var(--gxs-n))));justify-content:space-evenly;gap:var(--gxs-gap);padding:24px var(--gxs-gap) 16px}
    .gxs-choices>.gxs-choice{box-sizing:border-box;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;gap:16px;min-width:0;min-height:calc(170px + 160px / var(--gxs-n));padding:46px 22px 30px;text-align:center}
    .gxs-choices>.gxs-choice>.gxs-choice-icon{flex:none;width:64px;height:64px;margin:0;border-radius:18px;display:grid;place-items:center;font-size:27px}
    .gxs-choices>.gxs-choice>.gxs-choice-text{display:flex;flex-direction:column;align-items:center;gap:6px;min-width:0}
    .gxs-choices>.gxs-choice .gxs-choice-text strong{font-size:17px;line-height:1.25}
    .gxs-choices>.gxs-choice .gxs-choice-text small{font-size:13px;line-height:1.45;max-width:220px}
    .gxs-choices>.gxs-choice>.gxs-choice-tick{top:14px;right:14px;width:24px;height:24px}
    /* A phone (GP-46): the choices stacked, each as wide as the step, and between them they take the height the sheet
       has left (the step, and whatever holds the row inside it, grow to it); each is at least a comfortable tap and at
       most 220px tall, and a short row sits in the middle of the room. */
    @media(max-width:640px){
      .gxs-step:has(.gxs-choices) .gxs-body,.gxs-body :has(.gxs-choices){display:flex;flex-direction:column;flex:1 1 auto;min-height:0}
      .gxs-choices{grid-template-columns:minmax(0,1fr);grid-auto-rows:minmax(104px,1fr);gap:12px;flex:1 1 auto;max-height:calc(var(--gxs-n) * 232px);margin-block:auto;padding:4px 0 8px}
      .gxs-choices>.gxs-choice{flex-direction:row;align-items:center;gap:16px;min-height:0;padding:18px 52px 18px 18px;text-align:left}
      .gxs-choices>.gxs-choice>.gxs-choice-icon{width:52px;height:52px;border-radius:15px;font-size:22px}
      .gxs-choices>.gxs-choice>.gxs-choice-text{align-items:flex-start;gap:4px}
      .gxs-choices>.gxs-choice .gxs-choice-text strong{font-size:16px}
      .gxs-choices>.gxs-choice .gxs-choice-text small{max-width:none}
      .gxs-choices>.gxs-choice>.gxs-choice-tick{top:calc(50% - 12px);right:16px}
    }
  `;
  /** The tiles' own look (border, tick) for a `choice` block drawn as tiles; the row itself is choiceCss. */
  const tilesCss = `.fmf-tiles .gxs-choice{position:relative;border:1.5px solid #e4e7ec;background:#fff;border-radius:16px;font:inherit;color:#101828;cursor:pointer;transition:border-color .15s,box-shadow .15s}
.fmf-tiles .gxs-choice:hover{border-color:#d0d5dd}
.fmf-tiles .gxs-choice[aria-pressed="true"]{border-color:var(--primary,#d93025);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.12)}
.fmf-tiles .gxs-choice-icon{background:rgba(var(--primary-rgb,217,48,37),.08);color:var(--primary,#d93025)}
.fmf-tiles .gxs-choice-text small{color:#667085}
.fmf-tiles .gxs-choice-tick{position:absolute;border-radius:50%;border:1.5px solid #d0d5dd;display:grid;place-items:center;color:#fff;font-size:12px}
.fmf-tiles .gxs-choice[aria-pressed="true"] .gxs-choice-tick{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}`;
  F.tilesCss = choiceCss;

  F.registerBlock('choice', {
    css: fieldCss + choiceCss + tilesCss,
    mount(el, ctx){
      const { block, esc } = ctx, value = ctx.value;
      // `display: 'tiles'` (the setups' choice row, GP-46): tall tiles side by side, stacked on a phone.
      const tiles = block.display === 'tiles';
      el.innerHTML = tiles
        ? `<div class="fmf-tiles" data-block="${esc(block.id)}">${block.label ? `<span class="fmf-label">${esc(block.label)}</span>` : ''}<div class="gxs-choices" role="radiogroup" style="--gxs-n:${block.options.length}">${block.options.map((option) => `<button type="button" class="gxs-choice fmf-option" role="radio" data-key="${esc(block.key)}" data-value="${esc(option.id)}" aria-pressed="${value === option.id}" aria-checked="${value === option.id}">${option.icon ? `<span class="gxs-choice-icon"><i class="fas ${esc(option.icon)}" aria-hidden="true"></i></span>` : ''}<span class="gxs-choice-text"><strong>${esc(option.label)}</strong>${option.description ? `<small>${esc(option.description)}</small>` : ''}</span><span class="gxs-choice-tick" aria-hidden="true"><i class="fas fa-check"></i></span></button>`).join('')}</div></div>`
        : `<div class="fmf-field fmf-choice" data-block="${esc(block.id)}"><span class="fmf-label">${esc(block.label)}</span>${about(block, esc)}
          <div class="fmf-options"${look(block)} role="radiogroup">${block.options.map((option) => `<button type="button" class="fmf-option" role="radio" data-key="${esc(block.key)}" data-value="${esc(option.id)}" aria-pressed="${value === option.id}" aria-checked="${value === option.id}">${inner(option, esc)}</button>`).join('')}</div></div>`;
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
