/* libraries/flows/blocks/public.js
 * Renderers for the blocks of a public flow (server: v1/flows/blocks/public.ts and core.ts; flows-build-plan.md,
 * phase 3): `contact_details`, `consent`, `appointment`, `property_measurement`, and `ask` and `say` as a website form
 * draws them. Moved from the forms embed (libraries/forms-embed/firstmate-forms-embed.js), markup unchanged, so a
 * form played as a flow looks exactly as it did; the embed keeps its own copy until phase 5 retires it.
 *
 * A block is drawn from the item it was decoded from (`FirstMatePublicBlocks.item(block)`: kind, param, options with
 * their values...), then exactly as the embed drew that item. The public page style
 * (libraries/flows/styles/public-page.js) owns the state, the navigation and binding; this file owns what a block
 * looks like, its CSS and the browser's own checks (the server repeats all of them).
 *
 * In the platform's flow player (an editor preview) the public kinds register as blocks of their own: contact details
 * and consent can be filled in; an appointment and a measurement only say what the visitor sees.
 *
 * Keep this file ASCII-only (use \u escapes): it is served to pages of any character encoding.
 */
(function(){
  const root = window;
  const clean = (value) => String(value ?? '').trim();
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
  const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
  // Only plain http(s), same-site or inline image URLs, and nothing that could break out of a CSS url().
  const safeUrl = (value) => /^(https?:\/\/|data:image\/|\/[^/])/i.test(clean(value)) && !/[\s'"()<>\\]/.test(clean(value)) ? clean(value) : '';

  if (!root.FirstMatePublicBlocks) {
    /** A flow block as the form item it was decoded from (v1/flows/decode/form-v1.ts, read backwards). */
    const ASK_KIND = { address: 'address', text: 'text', paragraph: 'paragraph', number: 'number', select: 'select', multi: 'multi_select', yes_no: 'boolean', date: 'date', phone: 'text', email: 'text', money: 'number', percent: 'number' };
    function item(block){
      const kind = block.kind === 'say' ? 'content' : block.kind === 'contact_details' ? 'contact' : block.kind === 'ask' ? (ASK_KIND[block.input] || 'text') : block.kind;
      return {
        id: block.id, kind, param: block.key, label: block.label || '', description: block.description || '', placeholder: block.placeholder || '', required: !!block.required,
        options: (block.options || []).map((option) => ({ value: option.value ?? option.id, label: option.label, description: option.description || '', image_url: option.image || '' })),
        style: block.display || 'cards', min: block.min, max: block.max, unit: block.unit || '',
        fields: block.fields, sms_opt_in: !!block.sms_opt_in, address_param: block.address_key, source: block.source,
        heading: block.heading || '', body: block.kind === 'say' ? (block.text || '') : '', image_url: block.image || '', horizon_days: block.horizon_days
      };
    }

    const CSS = `
.ff-item{display:grid;gap:8px;min-width:0}
.ff-label{font-size:14px;font-weight:600;line-height:1.35;color:var(--ff-text)}
.ff-label em{font-style:normal;color:var(--ff-muted);font-weight:500;font-size:12.5px;margin-left:6px}
.ff-help{font-size:13px;color:var(--ff-muted);margin-top:-2px}
.ff input[type=text],.ff input[type=email],.ff input[type=tel],.ff input[type=number],.ff input[type=date],.ff textarea,.ff select{
  width:100%;min-height:48px;font:inherit;font-size:15px;color:#111827;background:#fff;border:1px solid color-mix(in srgb,var(--ff-text) 20%,var(--ff-bg));border-radius:var(--ff-field-radius);padding:12px 14px;outline:none;
  box-shadow:0 1px 2px rgba(16,24,40,.04);transition:border-color .15s,box-shadow .15s;-webkit-appearance:none;appearance:none}
.ff select{padding-right:40px;background:#fff url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8'%3E%3Cpath d='M1 1.5l5 5 5-5' fill='none' stroke='%23667085' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") no-repeat right 15px center}
.ff ::placeholder{color:color-mix(in srgb,var(--ff-text) 40%,var(--ff-bg));opacity:1}
.ff textarea{min-height:112px;resize:vertical;line-height:1.5}
.ff input:hover,.ff textarea:hover,.ff select:hover{border-color:color-mix(in srgb,var(--ff-text) 34%,var(--ff-bg))}
.ff input:focus,.ff textarea:focus,.ff select:focus{border-color:var(--ff-primary);box-shadow:0 0 0 4px var(--ff-ring,color-mix(in srgb,var(--ff-primary) 18%,transparent))}
.ff [aria-invalid=true]{border-color:#e5484d!important}
.ff [aria-invalid=true]:focus{box-shadow:0 0 0 4px rgba(229,72,77,.16)}
.ff-unit{display:flex;align-items:center;gap:10px}
.ff-unit span{color:var(--ff-muted);font-size:14px;white-space:nowrap}
.ff-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px 14px}
.ff-grid .ff-span{grid-column:1/-1}
.ff-choices{display:grid;gap:10px}
.ff-choices.cards{grid-template-columns:repeat(2,minmax(0,1fr))}
.ff-choice{position:relative;display:flex;align-items:center;gap:12px;min-height:52px;padding:13px 16px;border:1px solid color-mix(in srgb,var(--ff-text) 16%,var(--ff-bg));border-radius:var(--ff-field-radius);background:#fff;color:#111827;cursor:pointer;
  box-shadow:0 1px 2px rgba(16,24,40,.04);transition:border-color .15s,box-shadow .15s,background .15s}
.ff-choice:hover{border-color:color-mix(in srgb,var(--ff-primary) 55%,var(--ff-line));background:color-mix(in srgb,var(--ff-primary) 3%,#fff)}
.ff-choice input{position:absolute;opacity:0;pointer-events:none}
.ff-choice .ff-mark{flex:0 0 auto;width:20px;height:20px;border:1.5px solid color-mix(in srgb,var(--ff-text) 30%,#fff);border-radius:99px;display:grid;place-items:center;background:#fff;transition:border-color .15s,background .15s}
.ff-choice:has(small) {align-items:flex-start}.ff-choice:has(small) .ff-mark{margin-top:1px}
.ff-choice.multi .ff-mark{border-radius:6px}
.ff-choice:has(> input:checked){border-color:var(--ff-primary);background:var(--ff-soft);box-shadow:0 0 0 1px var(--ff-primary)}
.ff-choice:has(> input:checked) .ff-mark{border-color:var(--ff-primary);background:var(--ff-primary)}
.ff-choice:has(> input:checked) .ff-mark::after{content:"";width:8px;height:8px;border-radius:99px;background:var(--ff-on-primary)}
.ff-choice.multi:has(> input:checked) .ff-mark::after{width:10px;height:5px;border-radius:0;background:none;border-left:2px solid var(--ff-on-primary);border-bottom:2px solid var(--ff-on-primary);transform:rotate(-45deg) translateY(-1px)}
.ff-choice:has(> input:focus-visible){outline:3px solid color-mix(in srgb,var(--ff-primary) 35%,transparent);outline-offset:2px}
.ff-choice b{display:block;font-weight:600;font-size:14.5px;line-height:1.35}
.ff-choice small{display:block;margin-top:3px;font-size:12.5px;color:#667085;line-height:1.4}
.ff-choice.image{flex-direction:column;align-items:stretch;padding:0;overflow:hidden}
.ff-choice.image .ff-pic{width:100%;aspect-ratio:16/10;background:#e5e7eb center/cover no-repeat}
.ff-choice.image .ff-cap{display:flex;gap:10px;padding:12px 14px 14px;width:100%}
.ff-yesno{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.ff-yesno label{justify-content:center;align-items:center;font-weight:600}
.ff-consent{display:flex;gap:12px;align-items:flex-start;font-size:14px;line-height:1.5;color:color-mix(in srgb,var(--ff-text) 82%,var(--ff-bg));cursor:pointer;padding:14px 16px;border-radius:var(--ff-field-radius);background:color-mix(in srgb,var(--ff-text) 3%,var(--ff-bg))}
.ff-consent input{width:20px;height:20px;margin:1px 0 0;accent-color:var(--ff-primary);flex:0 0 auto;cursor:pointer}
.ff-content img{max-width:100%;border-radius:var(--ff-field-radius);margin-top:8px}
.ff-content p{white-space:pre-line;color:var(--ff-muted)}
.ff-error{display:flex;align-items:center;gap:6px;font-size:13px;font-weight:600;color:#d92d20}
.ff-error::before{content:"!";flex:0 0 auto;width:16px;height:16px;border-radius:99px;background:#d92d20;color:#fff;font-size:11px;font-weight:800;line-height:16px;text-align:center}
.ff-measure{display:grid;gap:14px}
.ff-map{position:relative;aspect-ratio:16/10;border-radius:calc(var(--ff-field-radius) + 2px);overflow:hidden;background:#e8edf3;display:grid;place-items:center;border:1px solid var(--ff-line)}
.ff-map img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.ff-map img.mask{opacity:.55;mix-blend-mode:multiply}
.ff-map .ff-pin{position:absolute;left:12px;bottom:12px;right:12px;width:fit-content;max-width:calc(100% - 24px);padding:8px 12px;border-radius:10px;background:rgba(255,255,255,.95);box-shadow:0 4px 14px rgba(16,24,40,.16);color:#111827;font-size:12.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ff-map .ff-wait{position:relative;font-size:14px;font-weight:600;color:#475467;padding:0 20px;text-align:center}
.ff-skeleton{background:linear-gradient(100deg,#e8edf3 40%,#f4f6f9 50%,#e8edf3 60%);background-size:200% 100%;animation:ff-shimmer 1.3s linear infinite}
@keyframes ff-shimmer{to{background-position:-200% 0}}
.ff-facts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
.ff-fact{padding:14px 16px;border:1px solid color-mix(in srgb,var(--ff-primary) 16%,var(--ff-bg));border-radius:var(--ff-field-radius);background:var(--ff-soft)}
.ff-fact small{display:block;font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--ff-muted)}
.ff-fact strong{display:block;margin-top:4px;font-size:19px;line-height:1.2;font-weight:700}
.ff-note{font-size:13px;line-height:1.5;color:var(--ff-muted)}
.ff-picked{display:flex;align-items:center;gap:10px;padding:12px 14px;border-radius:var(--ff-field-radius);background:var(--ff-soft);border:1px solid color-mix(in srgb,var(--ff-primary) 22%,var(--ff-bg));font-size:14px;font-weight:600;color:var(--ff-text)}
.ff-picked::before{content:"";flex:0 0 auto;width:20px;height:20px;border-radius:99px;background:var(--ff-primary) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M6 12.5l4 4L18 8' fill='none' stroke='white' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") center/14px no-repeat}
.ff .fm-availability{margin-top:2px}
.ff :is(.fm-availability,#ff-x) .fmle-booking{grid-template-columns:minmax(0,1.35fr) minmax(200px,.85fr);gap:0;border:1px solid color-mix(in srgb,var(--ff-text) 14%,var(--ff-bg));border-radius:calc(var(--ff-field-radius) + 4px);overflow:hidden;background:#fff}
.ff :is(.fm-availability,#ff-x) .fmle-calendar,.ff :is(.fm-availability,#ff-x) .fmle-time-panel{border:0;border-radius:0;padding:22px 22px 20px;background:transparent}
.ff :is(.fm-availability,#ff-x) .fmle-time-panel{border-left:1px solid color-mix(in srgb,var(--ff-text) 10%,var(--ff-bg));display:flex;flex-direction:column;min-width:0}
.ff :is(.fm-availability,#ff-x) .fmle-cal-head{font-size:15px;font-weight:700;margin-bottom:12px}
.ff :is(.fm-availability,#ff-x) [data-month-step]{width:36px;height:36px;padding:0;border-radius:99px;display:grid;place-items:center;font-size:20px;line-height:1;color:var(--ff-primary);background:var(--ff-soft);cursor:pointer;transition:background .15s}
.ff :is(.fm-availability,#ff-x) [data-month-step]:hover{background:color-mix(in srgb,var(--ff-primary) 16%,#fff)}
.ff :is(.fm-availability,#ff-x) .fmle-cal-grid{gap:4px 2px}
.ff :is(.fm-availability,#ff-x) .fmle-cal-dow{font-size:11px;font-weight:600;letter-spacing:.04em;color:var(--ff-muted);padding:4px 0 6px}
.ff :is(.fm-availability,#ff-x) .fmle-cal-day{justify-self:center;width:100%;max-width:44px;aspect-ratio:1;padding:0;border-radius:99px;border:0;font:inherit;font-size:14px;font-weight:700;color:var(--ff-primary);background:var(--ff-soft);cursor:pointer;transition:background .15s,color .15s}
.ff :is(.fm-availability,#ff-x) .fmle-cal-day:hover{background:color-mix(in srgb,var(--ff-primary) 16%,#fff)}
.ff :is(.fm-availability,#ff-x) .fmle-cal-day.muted,.ff :is(.fm-availability,#ff-x) .fmle-cal-day.past{background:transparent;color:color-mix(in srgb,var(--ff-text) 30%,#fff);font-weight:500}
.ff :is(.fm-availability,#ff-x) .fmle-cal-day.muted{visibility:hidden}
.ff :is(.fm-availability,#ff-x) .fmle-cal-day.active{background:var(--ff-primary);color:var(--ff-on-primary)}
.ff :is(.fm-availability,#ff-x) .fmle-time-title{font-size:14.5px;font-weight:700;text-align:left;margin:6px 0 14px}
.ff :is(.fm-availability,#ff-x) .fmle-slots{flex:1 1 0;height:auto;min-height:240px;padding:2px 6px 2px 2px;gap:8px;scroll-snap-type:none;-webkit-mask-image:none;mask-image:none;scrollbar-width:thin}
.ff :is(.fm-availability,#ff-x) .fmle-slot{flex:0 0 auto;min-height:48px;padding:12px 10px;border:1px solid color-mix(in srgb,var(--ff-primary) 45%,#fff);border-radius:var(--ff-field-radius);background:#fff;color:var(--ff-primary);font:inherit;font-size:15px;font-weight:700;cursor:pointer;transition:border-color .15s,box-shadow .15s}
.ff :is(.fm-availability,#ff-x) .fmle-slot:hover{border-color:var(--ff-primary);box-shadow:inset 0 0 0 1px var(--ff-primary)}
.ff :is(.fm-availability,#ff-x) .fmle-slot.active{background:var(--ff-primary);border-color:var(--ff-primary);color:var(--ff-on-primary);box-shadow:none}
.ff :is(.fm-availability,#ff-x) .fmle-slots>button[disabled]:not(.fmle-slot){border:0;background:transparent;color:var(--ff-muted);font:inherit;font-size:14px;font-weight:500;padding:18px 4px;text-align:center}
.ff :is(.fm-availability,#ff-x) .fmle-schedule-note{font-size:12.5px;font-weight:500;color:var(--ff-muted);margin-top:10px;min-height:0}
.ff :is(.fm-availability,#ff-x) .fmle-day-pill{flex:0 0 auto;min-width:64px;border-radius:12px;border:1px solid color-mix(in srgb,var(--ff-primary) 25%,#fff);background:#fff;color:var(--ff-primary);font:inherit;padding:10px 8px;cursor:pointer}
.ff :is(.fm-availability,#ff-x) .fmle-day-pill span{font-size:11px;font-weight:600;color:var(--ff-muted)}
.ff :is(.fm-availability,#ff-x) .fmle-day-pill b{font-size:19px;font-weight:700}
.ff :is(.fm-availability,#ff-x) .fmle-day-pill.past{opacity:.45}
.ff :is(.fm-availability,#ff-x) .fmle-day-pill.active{background:var(--ff-primary);border-color:var(--ff-primary);color:var(--ff-on-primary)}
.ff :is(.fm-availability,#ff-x) .fmle-day-pill.active span{color:var(--ff-on-primary);opacity:.85}
@container (max-width:680px){.ff :is(.fm-availability,#ff-x) .fmle-booking{grid-template-columns:minmax(0,1fr);border:0;border-radius:0;overflow:visible;background:transparent}.ff :is(.fm-availability,#ff-x) .fmle-time-panel{border:1px solid color-mix(in srgb,var(--ff-text) 12%,var(--ff-bg));border-radius:calc(var(--ff-field-radius) + 4px);padding:16px;margin-top:6px}
  .ff :is(.fm-availability,#ff-x) .fmle-slots{display:grid;grid-template-columns:1fr 1fr;align-content:start;height:252px;flex:none;min-height:0}.ff :is(.fm-availability,#ff-x) .fmle-slots>button[disabled]:not(.fmle-slot){grid-column:1/-1}.ff :is(.fm-availability,#ff-x) .fmle-time-title{margin-top:0}}
@container (max-width:560px){.ff-grid,.ff-choices.cards,.ff-facts{grid-template-columns:1fr}.ff input[type=text],.ff input[type=email],.ff input[type=tel],.ff input[type=number],.ff input[type=date],.ff textarea,.ff select{font-size:16px}}
.ff-suggest{margin-top:-3px;border:1px solid var(--ff-line);border-radius:var(--ff-field-radius);background:#fff;color:#111827;overflow:hidden;box-shadow:0 8px 24px rgba(15,23,42,.1)}
.ff-suggest-item{padding:10px 13px;font-size:14px;line-height:1.35;cursor:pointer;overflow-wrap:anywhere}
.ff-suggest-item b{font-weight:600}
.ff-suggest-item span{color:#6b7280}
.ff-suggest-item.on,.ff-suggest-item:hover{background:var(--ff-soft)}
.ff-suggest-by{padding:5px 13px 7px;font-size:11px;color:#6b7280;text-align:right}
.ff-spin{display:inline-block;width:14px;height:14px;margin-right:8px;vertical-align:-2px;border:2px solid currentColor;border-right-color:transparent;border-radius:99px;animation:ff-spin .7s linear infinite}
@keyframes ff-spin{to{transform:rotate(360deg)}}
`;

    /**
     * The markup of one block, as the embed draws its item. `view` is what the page knows: `answers` (by param),
     * `errors` (by block id), `measurements` (by block id) and `addressFor(item)`.
     */
    function markup(block, view){
      const entry = item(block);
      return (RENDER[entry.kind] || (() => ''))(entry, view);
    }
    const errorLine = (item, view) => view.errors[item.id] ? `<div class="ff-error" role="alert">${esc(view.errors[item.id])}</div>` : '';
    const invalid = (item, view) => view.errors[item.id] ? ' aria-invalid="true"' : '';
    const label = (item, forId) => item.label ? `<label class="ff-label"${forId ? ` for="${forId}"` : ''}>${esc(item.label)}${item.required ? '' : '<em>Optional</em>'}</label>` : '';
    const help = (item) => item.description ? `<div class="ff-help">${esc(item.description)}</div>` : '';
    const fieldId = (item, suffix = '') => `ff_${item.id}${suffix}`;

    const RENDER = {
      contact(item, view){
        const value = isObject(view.answers[item.param]) ? view.answers[item.param] : {};
        const fields = [
          ['name', 'Full name', 'text', 'name', 'Jane Doe'],
          ['email', 'Email', 'email', 'email', 'you@example.com'],
          ['phone', 'Phone', 'tel', 'tel', '(555) 555-5555']
        ].filter(([key]) => item.fields?.[key]?.enabled !== false);
        // The keyboard each field needs on a phone, and the browser's own autofill for it.
        const keys = { name: 'autocapitalize="words" spellcheck="false"', email: 'inputmode="email" autocapitalize="off" spellcheck="false"', phone: 'inputmode="tel"' };
        return `<div class="ff-item" data-item="${esc(item.id)}"><div class="ff-grid">${fields.map(([key, text, type, autocomplete, placeholder], index) => `
          <div class="ff-item ${fields.length % 2 && index === 0 ? 'ff-span' : ''}">
            <label class="ff-label" for="${fieldId(item, key)}">${text}${item.fields?.[key]?.required ? '' : '<em>Optional</em>'}</label>
            <input id="${fieldId(item, key)}" type="${type}" autocomplete="${autocomplete}" ${keys[key]} placeholder="${placeholder}" data-contact="${key}" value="${esc(key === 'phone' ? formatPhone(value[key] || '') : value[key] || '')}"${item.fields?.[key]?.required ? ' aria-required="true"' : ''}${invalid(item, view)}>
          </div>`).join('')}</div>${errorLine(item, view)}</div>`;
      },
      address(item, view){
        return `<div class="ff-item" data-item="${esc(item.id)}">${label(item, fieldId(item))}${help(item)}<input id="${fieldId(item)}" type="text" autocomplete="street-address" spellcheck="false" placeholder="${esc(item.placeholder || 'Street, city, state')}" data-value data-address value="${esc(view.answers[item.param] || '')}"${invalid(item, view)}>${errorLine(item, view)}</div>`;
      },
      text(item, view){
        return `<div class="ff-item" data-item="${esc(item.id)}">${label(item, fieldId(item))}${help(item)}<input id="${fieldId(item)}" type="text" placeholder="${esc(item.placeholder)}" data-value value="${esc(view.answers[item.param] || '')}"${invalid(item, view)}>${errorLine(item, view)}</div>`;
      },
      paragraph(item, view){
        return `<div class="ff-item" data-item="${esc(item.id)}">${label(item, fieldId(item))}${help(item)}<textarea id="${fieldId(item)}" placeholder="${esc(item.placeholder)}" data-value${invalid(item, view)}>${esc(view.answers[item.param] || '')}</textarea>${errorLine(item, view)}</div>`;
      },
      number(item, view){
        const input = `<input id="${fieldId(item)}" type="number" inputmode="decimal" ${item.min !== undefined ? `min="${esc(item.min)}"` : ''} ${item.max !== undefined ? `max="${esc(item.max)}"` : ''} placeholder="${esc(item.placeholder)}" data-value value="${esc(view.answers[item.param] ?? '')}"${invalid(item, view)}>`;
        return `<div class="ff-item" data-item="${esc(item.id)}">${label(item, fieldId(item))}${help(item)}${item.unit ? `<div class="ff-unit">${input}<span>${esc(item.unit)}</span></div>` : input}${errorLine(item, view)}</div>`;
      },
      date(item, view){
        return `<div class="ff-item" data-item="${esc(item.id)}">${label(item, fieldId(item))}${help(item)}<input id="${fieldId(item)}" type="date" data-value value="${esc(view.answers[item.param] || '')}"${invalid(item, view)}>${errorLine(item, view)}</div>`;
      },
      select(item, view){
        const current = view.answers[item.param];
        if (item.style === 'dropdown') {
          return `<div class="ff-item" data-item="${esc(item.id)}">${label(item, fieldId(item))}${help(item)}<select id="${fieldId(item)}" data-value${invalid(item, view)}><option value="">Choose\u2026</option>${item.options.map((option) => `<option value="${esc(option.value)}" ${current === option.value ? 'selected' : ''}>${esc(option.label)}</option>`).join('')}</select>${errorLine(item, view)}</div>`;
        }
        return choices(item, view, 'radio', (option) => current === option.value);
      },
      multi_select(item, view){
        const current = Array.isArray(view.answers[item.param]) ? view.answers[item.param] : [];
        return choices(item, view, 'checkbox', (option) => current.includes(option.value));
      },
      boolean(item, view){
        const current = view.answers[item.param];
        return `<div class="ff-item" data-item="${esc(item.id)}" role="radiogroup" aria-label="${esc(item.label)}">${label(item)}${help(item)}<div class="ff-yesno">${[[true, 'Yes'], [false, 'No']].map(([value, text]) => `<label class="ff-choice"><input type="radio" name="${fieldId(item)}" value="${value}" data-bool ${current === value ? 'checked' : ''}><span>${text}</span></label>`).join('')}</div>${errorLine(item, view)}</div>`;
      },
      consent(item, view){
        return `<div class="ff-item" data-item="${esc(item.id)}"><label class="ff-consent"><input type="checkbox" data-check ${view.answers[item.param] === true ? 'checked' : ''}${invalid(item, view)}><span>${esc(item.label || 'I agree to be contacted about my request.')}</span></label>${errorLine(item, view)}</div>`;
      },
      content(item){
        const image = safeUrl(item.image_url);
        return `<div class="ff-item ff-content" data-item="${esc(item.id)}">${item.heading ? `<h3>${esc(item.heading)}</h3>` : ''}${item.body ? `<p>${esc(item.body)}</p>` : ''}${image ? `<img src="${esc(image)}" alt="">` : ''}</div>`;
      },
      appointment(item, view){
        const picked = view.answers[item.param]?.label;
        return `<div class="ff-item" data-item="${esc(item.id)}">${label(item)}${help(item)}<div class="fm-availability" data-picker="${esc(item.id)}"><div class="ff-state">Loading available times\u2026</div></div>${picked ? `<div class="ff-picked">Selected: ${esc(picked)}</div>` : ''}${errorLine(item, view)}</div>`;
      },
      property_measurement(item, view){
        const measured = view.measurements[item.id];
        const address = view.addressFor(item);
        if (!address) return `<div class="ff-item" data-item="${esc(item.id)}"><div class="ff-note">Enter the property address first.</div></div>`;
        if (!measured || measured.address !== address || measured.loading) {
          return `<div class="ff-item ff-measure" data-item="${esc(item.id)}"><div class="ff-map ff-skeleton"><span class="ff-wait">Finding your property\u2026</span></div><div class="ff-facts">${[0, 1, 2].map(() => '<div class="ff-fact ff-skeleton" style="height:66px"></div>').join('')}</div></div>`;
        }
        const image = safeUrl(measured.preview?.image);
        const mask = safeUrl(measured.preview?.mask);
        return `<div class="ff-item ff-measure" data-item="${esc(item.id)}">
          ${image ? `<div class="ff-map"><img src="${esc(image)}" alt="Satellite view of the property">${mask ? `<img class="mask" src="${esc(mask)}" alt="">` : ''}<span class="ff-pin">${esc(measured.formatted_address || address)}</span></div>` : ''}
          ${measured.facts?.length ? `<div class="ff-facts">${measured.facts.map((fact) => `<div class="ff-fact"><small>${esc(fact.label)}</small><strong>${esc(fact.value)}</strong></div>`).join('')}</div>` : ''}
          <div class="ff-note">${esc(measured.measured ? 'These measurements are automatic and preliminary. We verify them before final pricing.' : (measured.message || 'We could not measure this property automatically. Continue and we will confirm the details with you.'))}</div>
        </div>`;
      }
    };
    function choices(item, view, type, checked){
      const images = item.style === 'cards' && item.options.some((option) => safeUrl(option.image_url));
      const mark = '<span class="ff-mark"></span>';
      return `<div class="ff-item" data-item="${esc(item.id)}" role="${type === 'radio' ? 'radiogroup' : 'group'}" aria-label="${esc(item.label)}">${label(item)}${help(item)}
        <div class="ff-choices ${item.style === 'cards' && item.options.length > 1 ? 'cards' : ''}">${item.options.map((option) => {
          const input = `<input type="${type}" name="${fieldId(item)}" value="${esc(option.value)}" data-choice ${checked(option) ? 'checked' : ''}>`;
          const text = `<span><b>${esc(option.label)}</b>${option.description ? `<small>${esc(option.description)}</small>` : ''}</span>`;
          return images
            ? `<label class="ff-choice image ${type === 'checkbox' ? 'multi' : ''}">${input}<span class="ff-pic" style="background-image:url('${esc(safeUrl(option.image_url))}')"></span><span class="ff-cap">${mark}${text}</span></label>`
            : `<label class="ff-choice ${type === 'checkbox' ? 'multi' : ''}">${input}${mark}${text}</label>`;
        }).join('')}</div>${errorLine(item, view)}</div>`;
    }

    /**
     * A phone number as the visitor types it: a North American number reads (303) 555-0142 (1 (303) 555-0142 with
     * the country code); anything starting with + or 0 is another country's and keeps what was typed.
     */
    function formatPhone(value){
      const text = String(value ?? '');
      if (/^\s*[+0]/.test(text) || /[a-z]/i.test(text)) return text;
      const all = text.replace(/\D/g, '');
      // No area code starts with 1, so a leading 1 is the country code.
      const country = all[0] === '1' ? '1 ' : '';
      const digits = country ? all.slice(1) : all;
      if (!digits || digits.length > 10) return text;
      if (digits.length < 4) return `${country}${digits.length === 3 && /\)\s*$/.test(text) ? `(${digits}) ` : digits}`;
      if (digits.length < 7) return `${country}(${digits.slice(0, 3)}) ${digits.slice(3)}`;
      return `${country}(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
    }
    /** Ten digits for a North American number (eleven with its leading 1); 7 to 15 for one written with + or 0. */
    function phoneValid(value){
      const text = clean(value).replace(/\s*(ext|x)\.?\s*\d{1,6}$/i, '');
      const digits = text.replace(/\D/g, '');
      if (/[a-z]/i.test(text)) return false;
      if (/^[+0]/.test(text)) return digits.length >= 7 && digits.length <= 15;
      return digits.length === 10 || (digits.length === 11 && digits[0] === '1');
    }

    /*
     * Google's address suggestions on an address field. Places loads on the first focus, with the public browser key
     * the form was served with (or the site's own Maps, when it already loads it); without either the field stays a
     * plain text box. Google's own dropdown cannot work inside the form's shadow root, so the predictions are drawn
     * here, as a list under the field, with Google's attribution. `onPlace(address)` gets the chosen address.
     */
    let placesLoading = null;
    function loadPlaces(key){
      const maps = root.google?.maps;
      if (maps?.places?.AutocompleteService) return Promise.resolve(maps.places);
      if (maps?.importLibrary) return maps.importLibrary('places');
      if (!key) return Promise.reject(new Error('No Maps key.'));
      return placesLoading ||= new Promise((resolve, reject) => {
        const callback = `__fmFormPlaces${Math.random().toString(36).slice(2)}`;
        root[callback] = () => { delete root[callback]; root.google?.maps?.places ? resolve(root.google.maps.places) : reject(new Error('Places did not load.')); };
        const script = document.createElement('script');
        script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&libraries=places&loading=async&callback=${callback}`;
        script.async = true;
        script.onerror = () => { placesLoading = null; script.remove(); reject(new Error('Places did not load.')); };
        document.head.append(script);
      });
    }
    function placesAutocomplete(input, { key, onPlace }){
      let service = null, token = null, places = null, timer = 0, asked = 0, active = -1, predictions = [], disposed = false, started = false, chosen = '';
      const list = document.createElement('div');
      list.className = 'ff-suggest';
      list.id = `${input.id}_suggest`;
      list.setAttribute('role', 'listbox');
      list.hidden = true;
      input.insertAdjacentElement('afterend', list);
      Object.entries({ role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': list.id }).forEach(([name, value]) => input.setAttribute(name, value));
      const close = () => { predictions = []; active = -1; list.hidden = true; list.innerHTML = ''; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); };
      const draw = () => {
        if (!predictions.length) return close();
        list.innerHTML = predictions.map((entry, index) => {
          const main = entry.structured_formatting?.main_text || entry.description;
          const rest = entry.structured_formatting?.secondary_text || '';
          return `<div class="ff-suggest-item${index === active ? ' on' : ''}" role="option" id="${esc(list.id)}_${index}" aria-selected="${index === active}" data-index="${index}"><b>${esc(main)}</b>${rest ? ` <span>${esc(rest)}</span>` : ''}</div>`;
        }).join('') + '<div class="ff-suggest-by" aria-hidden="true">powered by Google</div>';
        list.hidden = false;
        input.setAttribute('aria-expanded', 'true');
        if (active >= 0) input.setAttribute('aria-activedescendant', `${list.id}_${active}`); else input.removeAttribute('aria-activedescendant');
      };
      const pick = (index) => {
        const prediction = predictions[index];
        if (!prediction) return;
        close();
        token = null;
        input.value = chosen = prediction.description;
        onPlace(prediction.description);
      };
      const ask = () => {
        const text = clean(input.value);
        if (!service || text.length < 3) return close();
        const mine = ++asked;
        token ||= new places.AutocompleteSessionToken();
        service.getPlacePredictions({ input: text, types: ['address'], sessionToken: token }, (results) => {
          // Only while the visitor is still in the field (the form's shadow root knows its own focus).
          if (disposed || mine !== asked || input.getRootNode().activeElement !== input) return;
          predictions = (results || []).slice(0, 5);
          active = -1;
          draw();
        });
      };
      const start = () => {
        if (started) return;
        started = true;
        loadPlaces(key).then((library) => {
          if (disposed || !library?.AutocompleteService) return;
          places = library;
          service = new library.AutocompleteService();
          if (clean(input.value) && input.getRootNode().activeElement === input) ask();
        }).catch(() => {});
      };
      input.addEventListener('focus', start);
      input.addEventListener('input', () => { clearTimeout(timer); if (input.value !== chosen) timer = setTimeout(ask, 160); });
      input.addEventListener('blur', () => setTimeout(close, 120));
      input.addEventListener('keydown', (event) => {
        if (list.hidden) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          // Down from the field reaches the first suggestion; past either end goes back to what was typed.
          if (event.key === 'ArrowDown') active = active + 1 >= predictions.length ? -1 : active + 1;
          else active = active < 0 ? predictions.length - 1 : active - 1;
          draw();
        } else if (event.key === 'Enter' && active >= 0) { event.preventDefault(); pick(active); }
        else if (event.key === 'Escape') { event.preventDefault(); close(); }
      });
      // Pressing a suggestion must not take the focus away first (that would close the list).
      list.addEventListener('pointerdown', (event) => event.preventDefault());
      list.addEventListener('click', (event) => { const row = event.target.closest('[data-index]'); if (row) pick(Number(row.dataset.index)); });
      return {
        /** The suggestions are showing: Enter picks one rather than moving the form on. */
        get open(){ return !list.hidden && active >= 0; },
        destroy(){ disposed = true; clearTimeout(timer); list.remove(); }
      };
    }

    /** The browser's own check of one answer (the server repeats all of this): an error message, or ''. */
    function validate(block, value){
      const entry = item(block);
      if (!entry.param) return '';
      if (entry.kind === 'contact') {
        const contact = isObject(value) ? value : {};
        for (const [key, text] of [['name', 'your name'], ['email', 'your email address'], ['phone', 'your phone number']]) {
          const field = entry.fields?.[key];
          if (!field || field.enabled === false) continue;
          const answer = clean(contact[key]);
          if (!answer && field.required) return `Enter ${text}.`;
          if (answer && key === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(answer)) return 'Enter a valid email address.';
          if (answer && key === 'phone' && !phoneValid(answer)) return 'Enter a valid phone number, like (303) 555-0142.';
        }
        return '';
      }
      if (entry.kind === 'property_measurement') return '';
      if (entry.kind === 'consent') return value === true ? '' : 'Please check this box to continue.';
      if (entry.kind === 'boolean') return entry.required && value !== true && value !== false ? 'Choose yes or no.' : '';
      if (entry.kind === 'appointment') return entry.required && !value?.start_at ? 'Choose a day and time.' : '';
      if (entry.kind === 'number' && value !== undefined && value !== '') {
        if (!Number.isFinite(Number(value))) return 'Enter a number.';
        if (entry.min !== undefined && Number(value) < entry.min) return `Enter ${entry.min} or more.`;
        if (entry.max !== undefined && Number(value) > entry.max) return `Enter ${entry.max} or less.`;
      }
      if (entry.required && (value === undefined || value === '' || (Array.isArray(value) && !value.length))) {
        return entry.kind === 'select' || entry.kind === 'multi_select' ? 'Choose an option.' : entry.kind === 'address' ? 'Enter the address.' : 'This field is required.';
      }
      return '';
    }

    root.FirstMatePublicBlocks = Object.freeze({ css: CSS, item, markup, validate, formatPhone, phoneValid, placesAutocomplete, safeUrl, esc, clean, isObject });
  }

  // In the platform's flow player (previews in the editor), the public kinds are blocks of their own.
  const F = root.FirstMateFlows;
  if (!F?.registerBlock) return;
  const css = `.fmf-public{display:grid;gap:8px}.fmf-public label{display:grid;gap:4px;font-size:12px;font-weight:700;color:#344054}
.fmf-public input[type=text],.fmf-public input[type=email],.fmf-public input[type=tel]{font:inherit;font-weight:500;border:1px solid #d0d5dd;border-radius:8px;padding:8px 10px}
.fmf-public .fmf-consent{display:flex;gap:8px;align-items:flex-start;font-weight:500}.fmf-public-note{color:#667085;font-size:12px;font-weight:700;display:flex;gap:8px;align-items:center}`;
  const fixed = { valid: () => true, hint: () => '', summary: () => '', value: () => undefined, destroy(){} };
  F.registerBlock('contact_details', { css, mount(el, ctx){
    const block = ctx.block;
    const value = Object.assign({}, isObject(ctx.value) ? ctx.value : {});
    const fields = [['name', 'Full name', 'text'], ['email', 'Email', 'email'], ['phone', 'Phone', 'tel']].filter(([key]) => block.fields?.[key]?.enabled !== false);
    el.innerHTML = `<div class="fmf-public">${fields.map(([key, text, type]) => `<label>${esc(text)}<input type="${type}" data-key="${key}" value="${esc(value[key] || '')}"></label>`).join('')}</div>`;
    el.querySelectorAll('input').forEach((input) => input.addEventListener('input', () => { if (clean(input.value)) value[input.dataset.key] = clean(input.value); else delete value[input.dataset.key]; ctx.change(Object.keys(value).length ? { ...value } : undefined, [value.name, value.phone, value.email].filter(Boolean).join(', ')); }));
    const message = () => root.FirstMatePublicBlocks.validate(block, value);
    return { valid: () => !message(), hint: message, summary: () => [value.name, value.phone, value.email].filter(Boolean).join(', '), value: () => (Object.keys(value).length ? { ...value } : undefined), destroy(){} };
  } });
  F.registerBlock('consent', { css, mount(el, ctx){
    let checked = ctx.value === true;
    el.innerHTML = `<div class="fmf-public"><label class="fmf-consent"><input type="checkbox" ${checked ? 'checked' : ''}><span>${esc(ctx.block.label || 'I agree to be contacted about my request.')}</span></label></div>`;
    el.querySelector('input').addEventListener('change', (event) => { checked = event.target.checked; ctx.change(checked || undefined, checked ? 'Yes' : ''); });
    return { valid: () => checked, hint: () => (checked ? '' : 'Please check this box to continue.'), summary: () => (checked ? 'Yes' : ''), value: () => (checked || undefined), destroy(){} };
  } });
  const note = (icon, text) => ({ css, mount(el, ctx){ el.innerHTML = `<p class="fmf-public-note"><i class="fas ${icon}" aria-hidden="true"></i>${esc(ctx.block.label ? `${ctx.block.label}: ${text}` : text)}</p>`; return fixed; } });
  F.registerBlock('appointment', note('fa-calendar-check', 'visitors pick an open time here.'));
  F.registerBlock('property_measurement', note('fa-ruler-combined', 'the property at the address is measured here.'));
})();
