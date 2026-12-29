/* libraries/flows/sms-agreement.js
 * Everything a texting registration sends to the carriers that FirstMate filled in, drawn to be scanned, with the one
 * checkbox that agrees to it (GP-747; docs/architecture/sms-compliance.md). The server writes the document
 * (messaging/registration_agreement.ts, `agreement` on a registration); both setups draw it here: Phone Settings'
 * workflow (settings/sms-registration.js) and the agent's Review (agentic-sms-widgets.js).
 *
 *   FirstMateSmsAgreement.html(agreement, { checked, locked, disabled, attrs, also })   the list, then the checkbox
 *   FirstMateSmsAgreement.agree({ request, agreement })                           stores it; `request(path, options)`
 *
 * `attrs` go on the checkbox, whose change the host listens to; `also` is a sentence of the host's beside it. Locked: already with the carriers, read only.
 */
(function(root){
  'use strict';
  if (root.FirstMateSmsAgreement) return;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const t = (key, fallback) => root.PlatformLanguage?.text?.('flows', `sms_agree_${key}`, fallback) ?? fallback;
  const HEADS = () => ({
    program:t('program', 'What you text about'), consent:t('consent', 'How customers agree'), examples:t('examples', 'Example texts'),
    replies:t('replies', 'Automatic replies'), first_text:t('first_text', 'First text to each customer'), pages:t('pages', 'Your pages'), answers:t('answers', 'Also told to the carriers')
  });
  const ORDER = ['program', 'consent', 'examples', 'replies', 'first_text', 'pages', 'answers'];

  function styles(){
    if (document.getElementById('fmsa-css')) return;
    const style = document.createElement('style'); style.id = 'fmsa-css';
    style.textContent = `
.fmsa{container-type:inline-size;min-width:0;color:var(--fm-text,#101828);font-size:13px;line-height:1.5;font-weight:400}
.fmsa *{box-sizing:border-box}
.fmsa-row{display:grid;grid-template-columns:150px minmax(0,1fr);gap:4px 20px;padding:14px 0;border-top:1px solid var(--fm-border,#eaecf0)}
.fmsa-row:first-child{border-top:0;padding-top:2px}
.fmsa-row h4{margin:0;font-size:13px;line-height:1.5;font-weight:650;color:var(--fm-text,#101828)}
.fmsa-row>div{min-width:0;display:grid;gap:8px;overflow-wrap:anywhere}
.fmsa-row p{margin:0;color:var(--fm-text-2,#344054);font-size:13px;line-height:1.5}
.fmsa-quote{padding-left:12px;border-left:2px solid var(--fm-border-strong,#d0d5dd)}
.fmsa-texts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(230px,100%),1fr));gap:8px}
.fmsa .fmsa-text{justify-self:start;max-width:100%;padding:9px 13px;border-radius:16px 16px 16px 5px;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text,#101828)}
.fmsa-reply{display:grid;grid-template-columns:52px minmax(0,1fr);gap:10px;align-items:start}
.fmsa-reply b{padding-top:9px;font-size:11.5px;font-weight:700;letter-spacing:.03em;color:var(--fm-text-3,#667085)}
.fmsa-first{color:var(--fm-text-3,#667085)}.fmsa-first b{display:block;font-weight:600;color:var(--fm-text,#101828)}
.fmsa-links{display:flex;flex-wrap:wrap;gap:4px 18px}.fmsa-links a{color:var(--fm-text-2,#344054);text-underline-offset:3px}
.fmsa-answers{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(200px,100%),1fr));gap:2px 24px;margin:0}
.fmsa-answers div{display:flex;justify-content:space-between;gap:12px}.fmsa-answers div[data-wide]{grid-column:1/-1;justify-content:flex-start}
.fmsa-answers dt{flex:none;color:var(--fm-text-3,#667085)}.fmsa-answers dd{margin:0;font-weight:600}
.fmsa-agree{display:flex;align-items:flex-start;gap:12px;margin-top:4px;padding:14px 16px;border-radius:12px;background:rgba(var(--primary-rgb,217,48,37),.06);cursor:pointer;font-size:13.5px;line-height:1.5;color:var(--fm-text,#101828)}
.fmsa .fmsa-agree input{flex:none;width:20px;height:20px;min-height:0;margin:1px 0 0;accent-color:var(--primary,#d93025);cursor:inherit}
.fmsa-agree:has(input:disabled){cursor:default}
@container (max-width:520px){.fmsa-row{grid-template-columns:minmax(0,1fr)}.fmsa-reply{grid-template-columns:minmax(0,1fr);gap:4px}.fmsa-reply b{padding:0}}`;
    document.head.appendChild(style);
  }

  const words = (entry) => esc(t(entry.id, entry.label));
  const draw = {
    program:(items) => items.map((entry) => `<p>${esc(entry.text)}</p>`).join(''),
    consent:(items) => items.map((entry) => `<p ${entry.id === 'consent_wording' ? 'class="fmsa-quote"' : ''}>${esc(entry.text)}</p>`).join(''),
    examples:(items) => `<div class="fmsa-texts">${items.map((entry) => `<p class="fmsa-text">${esc(entry.text)}</p>`).join('')}</div>`,
    replies:(items) => items.map((entry) => `<div class="fmsa-reply"><b>${esc(entry.label)}</b><p class="fmsa-text">${esc(entry.text)}</p></div>`).join(''),
    first_text:(items) => items.map((entry) => `<p class="fmsa-text fmsa-first">${esc(t('your_message', 'Your message'))}<b>${esc(entry.text)}</b></p>`).join(''),
    pages:(items) => `<div class="fmsa-links">${items.map((entry) => `<a href="${esc(/^https:\/\//i.test(entry.text) ? entry.text : '#')}" target="_blank" rel="noopener noreferrer">${words(entry)}</a>`).join('')}</div>`,
    answers:(items) => `<dl class="fmsa-answers">${items.map((entry) => `<div ${entry.text.length > 24 ? 'data-wide' : ''}><dt>${words(entry)}</dt><dd>${esc({ Yes:t('yes', 'Yes'), No:t('no', 'No') }[entry.text] || entry.text)}</dd></div>`).join('')}</dl>`
  };

  function html(agreement, { checked = false, locked = false, disabled = false, attrs = '', also = '' } = {}){
    if (!agreement?.hash || !Array.isArray(agreement.items)) return '';
    styles();
    const heads = HEADS();
    const rows = ORDER.map((group) => [group, agreement.items.filter((entry) => entry.group === group)]).filter(([, items]) => items.length);
    return `<div class="fmsa" data-sms-agreement="${esc(agreement.hash)}">
      ${rows.map(([group, items]) => `<section class="fmsa-row" data-group="${group}"><h4>${esc(heads[group])}</h4><div>${draw[group](items)}</div></section>`).join('')}
      ${locked && !agreement.agreed ? '' : `<label class="fmsa-agree"><input type="checkbox" ${attrs} ${checked || (locked && agreement.agreed) ? 'checked' : ''} ${locked || disabled ? 'disabled' : ''}><span>${esc([agreement.attestation, also].filter(Boolean).join(' '))}</span></label>`}
    </div>`;
  }

  /** Stores the agreement to exactly what was shown. Resolves the registration as the server has it now. */
  async function agree({ request, agreement }){
    if (!agreement?.hash) throw new Error(t('not_loaded', 'Read what goes to the carriers first.'));
    return (await request('/agreement', { method:'POST', body:{ hash:agreement.hash, agreed:true } }))?.profile;
  }

  root.FirstMateSmsAgreement = { html, agree };
})(window);
