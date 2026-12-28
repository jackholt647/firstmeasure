/* libraries/flows/agentic-feedback-widgets.js
 * The agentic feedback setup's widgets (GP-517; flow_template/feedback_setup, docs/architecture/guided-experiences.md,
 * "Feedback setup"): the widget source `feedback` for the agentic player (agentic.js loads this file before the
 * conversation draws). `config.section`:
 *
 *   review_pages  the company's public review pages the agent found (feedback_review_pages_find: its Google profile from
 *                 its name and address, and Yelp, Facebook, BBB and the like), each with Use this, which saves it as a
 *                 review page (feedback.review_destination.save) and says so as the person; a field for a link of their
 *                 own; and "None of these are mine". Read through feedback-setup.review_profiles.
 *   summary       Feedback as it stands, drawn again after every change the agent makes: when requests go out, how,
 *                 the text message as a customer gets it, who is offered a public review and where. "Looks good" says so.
 */
(function(root){
  'use strict';
  if (root.FirstMateAgenticFeedbackWidgets) return;
  const VERSION = '20261205-gp517';
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const text = (value) => String(value ?? '').trim();
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const array = (value) => Array.isArray(value) ? value : [];
  const fill = (template, values) => String(template).replace(/\{(\w+)\}/g, (match, name) => (values && name in values ? String(values[name]) : match));
  const t = (key, fallback, values) => { const value = fill(fallback, values); return root.PlatformLanguage?.text?.('flows', key, value, values) ?? value; };
  const ICONS = { google:'fab fa-google', yelp:'fab fa-yelp', facebook:'fab fa-facebook', bbb:'fas fa-certificate', angi:'fas fa-house-chimney', houzz:'fab fa-houzz', nextdoor:'fas fa-users', trustpilot:'fas fa-star' };
  const siteOf = (label) => text(label).toLowerCase().replace(/[^a-z]/g, '');

  function injectStyles(){
    if (document.getElementById('fmafb-css')) return;
    const style = document.createElement('style'); style.id = 'fmafb-css';
    style.textContent = `
.fmafb{display:flex;flex-direction:column;gap:14px;padding:4px 2px 12px;color:#101828;font-size:14px}
.fmafb h3{margin:0;font-size:15px;font-weight:750}
.fmafb p{margin:0;color:#475467;line-height:1.5}
.fmafb-state{display:flex;align-items:center;gap:10px;min-height:120px;justify-content:center;color:#475467;text-align:center}
.fmafb-spin{width:18px;height:18px;border-radius:50%;border:2px solid #d0d5dd;border-top-color:var(--primary,#d93025);animation:fmafbSpin .8s linear infinite;flex:none}
@keyframes fmafbSpin{to{transform:rotate(360deg)}}
.fmafb-cards{display:flex;flex-direction:column;gap:10px}
.fmafb-card{display:flex;align-items:center;gap:12px;padding:12px 14px;border:1px solid #e4e7ec;border-radius:14px;background:#fff}
.fmafb-card[data-used=true]{border-color:var(--primary,#d93025);box-shadow:0 0 0 1px var(--primary,#d93025)}
.fmafb-icon{flex:none;width:40px;height:40px;border-radius:12px;display:grid;place-items:center;background:#f2f4f7;color:#344054;font-size:18px}
.fmafb-icon .fa-google{color:#4285f4}.fmafb-icon .fa-yelp{color:#d32323}.fmafb-icon .fa-facebook{color:#1877f2}
.fmafb-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:2px}
.fmafb-main strong{font-size:14px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmafb-main small{color:#667085;font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmafb-stars{color:#f5a524;font-size:12.5px;font-weight:700}
.fmafb-actions{display:flex;gap:6px;flex:none}
.fmafb-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:36px;padding:0 14px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;font:inherit;font-size:13px;font-weight:650;color:#344054;cursor:pointer;text-decoration:none;white-space:nowrap}
.fmafb-btn.primary{border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:var(--on-primary,#fff)}
.fmafb-btn:disabled{opacity:.55;cursor:default}
.fmafb-btn:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
.fmafb-own{display:flex;gap:8px}
.fmafb-own input{flex:1 1 auto;min-width:0;height:40px;border:1px solid #d0d5dd;border-radius:10px;padding:0 12px;font:inherit;font-size:14px;outline:none}
.fmafb-own input:focus{border-color:var(--primary,#d93025);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.14)}
.fmafb-link{align-self:flex-start;border:0;background:none;padding:0;font:inherit;font-size:13px;font-weight:650;color:#475467;text-decoration:underline;cursor:pointer}
.fmafb-error{color:#b42318;font-size:13px}
.fmafb-error:empty{display:none}
.fmafb-rows{display:flex;flex-direction:column;border:1px solid #eaecf0;border-radius:14px;background:#fff;overflow:hidden}
.fmafb-row{display:grid;grid-template-columns:32px minmax(0,1fr);gap:10px;padding:12px 14px;border-top:1px solid #f2f4f7;align-items:start}
.fmafb-row:first-child{border-top:0}
.fmafb-row>i{width:32px;height:32px;border-radius:10px;display:grid;place-items:center;background:rgba(var(--primary-rgb,217,48,37),.08);color:var(--primary,#d93025);font-size:14px}
.fmafb-row b{display:block;font-size:12px;font-weight:700;color:#667085;text-transform:uppercase;letter-spacing:.04em;margin-bottom:2px}
.fmafb-row span{color:#101828;line-height:1.45;overflow-wrap:anywhere}
.fmafb-chips{display:flex;flex-wrap:wrap;gap:6px}
.fmafb-chip{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:999px;background:#f2f4f7;font-size:12.5px;font-weight:650;color:#344054}
.fmafb-bubble{max-width:92%;border-radius:16px 16px 16px 4px;background:#e9ecf0;padding:10px 12px;color:#101828;font-size:13px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere}
.fmafb-changed{animation:fmafbFlash 1.2s ease}
@keyframes fmafbFlash{0%{background:rgba(var(--primary-rgb,217,48,37),.12)}100%{background:transparent}}
@media(max-width:560px){.fmafb-card{flex-wrap:wrap}.fmafb-actions{width:100%}.fmafb-actions .fmafb-btn{flex:1 1 auto}}
@media(prefers-reduced-motion:reduce){.fmafb *{animation:none!important}}`;
    document.head.append(style);
  }

  // ---- The publication layer, as the portal has it.
  const api = () => root.PlatformAPI || root.parent?.PlatformAPI || null;
  async function read(orgId, exportName){
    const P = api();
    if (!P?.publication?.read) throw new Error(t('agentic_feedback_unavailable', 'This can’t be loaded here.'));
    const result = await P.publication.read(orgId, { provider:'feedback-setup', export:exportName, target:{ scope:'organization', organizationId:orgId } });
    const value = result?.result ?? result;
    if (value?.status && value.status !== 'ready') throw new Error(text(value.message) || t('agentic_feedback_read_failed', 'This couldn’t be loaded.'));
    return object(value?.value);
  }
  async function invoke(orgId, action, input){
    const P = api();
    if (!P?.publication?.invoke) throw new Error(t('agentic_feedback_unavailable', 'This can’t be saved here.'));
    return P.publication.invoke(orgId, action, { scope:'organization', organizationId:orgId }, input, { idempotencyKey:`${action}:${Date.now()}:${Math.random().toString(36).slice(2)}` });
  }
  const sample = (value) => text(value).replace(/\{\{\s*customer_first_name\s*\}\}/g, 'Sarah').replace(/\{\{\s*customer_name\s*\}\}/g, 'Sarah Mitchell')
    .replace(/\{\{\s*company_name\s*\}\}/g, t('agentic_feedback_sample_company', 'your company')).replace(/\{\{\s*project_title\s*\}\}/g, t('agentic_feedback_sample_project', 'the roof replacement')).replace(/\{\{\s*link\s*\}\}/g, 'https://1m8.ai/l/…');

  // ---- Review pages
  function mountReviewPages(el, ctx){
    injectStyles();
    let gone = false, search = null, used = '', busy = false;
    const orgId = text(ctx.orgId);
    function draw(){
      if (gone) return;
      if (!search) { el.innerHTML = `<div class="fmafb"><div class="fmafb-state"><span class="fmafb-spin" aria-hidden="true"></span>${esc(t('agentic_feedback_searching', 'Looking for your review pages…'))}</div></div>`; return; }
      const pages = array(search.profiles);
      const status = text(search.status);
      const lead = status === 'found'
        ? t('agentic_feedback_found_lead', 'Is one of these yours? Happy customers will be sent to the one you pick.')
        : text(search.message) || t('agentic_feedback_none', 'I couldn’t find a review page for your company.');
      el.innerHTML = `<div class="fmafb">
        <h3>${esc(t('agentic_feedback_pages_title', 'Your review pages'))}</h3>
        <p>${esc(lead)}</p>
        ${pages.length ? `<div class="fmafb-cards">${pages.map((page, index) => {
          const stars = page.rating ? `<span class="fmafb-stars">★ ${esc(Number(page.rating).toFixed(1))}${page.reviews ? ` · ${esc(t('agentic_feedback_reviews', '{n} reviews', { n:page.reviews }))}` : ''}</span>` : '';
          return `<div class="fmafb-card" data-used="${used === page.review_url}"><span class="fmafb-icon" aria-hidden="true"><i class="${esc(ICONS[text(page.site)] || 'fas fa-star')}"></i></span>
            <span class="fmafb-main"><strong>${esc(page.label)} · ${esc(page.name || search.company?.name || '')}</strong><small>${esc(page.address || '')}</small>${stars}</span>
            <span class="fmafb-actions"><a class="fmafb-btn" href="${esc(page.profile_url)}" target="_blank" rel="noopener">${esc(t('agentic_feedback_view', 'View'))}</a>
            <button type="button" class="fmafb-btn primary" data-use="${index}" ${busy || used === page.review_url ? 'disabled' : ''}>${used === page.review_url ? `<i class="fas fa-check" aria-hidden="true"></i>${esc(t('agentic_feedback_using', 'Added'))}` : esc(t('agentic_feedback_use', 'Use this'))}</button></span></div>`;
        }).join('')}</div>` : ''}
        <form class="fmafb-own" data-own><input type="url" inputmode="url" placeholder="${esc(t('agentic_feedback_own_placeholder', 'Or paste your review link'))}" aria-label="${esc(t('agentic_feedback_own_label', 'Your review link'))}"><button type="submit" class="fmafb-btn" ${busy ? 'disabled' : ''}>${esc(t('agentic_feedback_add', 'Add'))}</button></form>
        <p class="fmafb-error" data-error></p>
        ${pages.length ? `<button type="button" class="fmafb-link" data-none>${esc(t('agentic_feedback_not_mine', 'None of these are mine'))}</button>` : ''}
      </div>`;
      el.querySelectorAll('[data-use]').forEach((button) => button.addEventListener('click', () => use(pages[Number(button.dataset.use)])));
      el.querySelector('[data-own]')?.addEventListener('submit', (event) => { event.preventDefault(); const value = text(event.target.querySelector('input')?.value); if (value) own(value); });
      el.querySelector('[data-none]')?.addEventListener('click', () => ctx.say?.(t('agentic_feedback_say_not_mine', 'None of these are mine.')));
    }
    const fail = (error) => { const line = el.querySelector('[data-error]'); if (line) line.textContent = text(error?.message) || t('agentic_feedback_save_failed', 'That didn’t save. Try again.'); };
    async function save(url, label){
      busy = true; draw();
      try { await invoke(orgId, 'feedback.review_destination.save', { url, ...(label ? { label } : {}) }); used = url; return true; }
      catch (error) { busy = false; draw(); fail(error); return false; }
      finally { busy = false; draw(); }
    }
    async function use(page){
      if (!page || busy) return;
      if (await save(page.review_url, page.label)) ctx.say?.(t('agentic_feedback_say_use', 'Use my {site} page ({name}).', { site:page.label, name:page.name || search.company?.name || '' }), { review_page_saved:page.review_url });
    }
    async function own(value){
      let url = value; if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
      try { new URL(url); } catch (_) { fail(new Error(t('agentic_feedback_bad_link', 'That doesn’t look like a link.'))); return; }
      if (await save(url, '')) ctx.say?.(t('agentic_feedback_say_own', 'I added my own review link: {url}', { url }), { review_page_saved:url });
    }
    function load(){ search = null; draw(); read(orgId, 'review_profiles').then((value) => { search = value; draw(); }, (error) => { search = { status:'unavailable', profiles:[], message:text(error?.message) }; draw(); }); }
    load();
    return { refresh(){ load(); }, destroy(){ gone = true; } };
  }

  // ---- Summary
  function mountSummary(el, ctx){
    injectStyles();
    let gone = false, value = null, flash = false;
    const orgId = text(ctx.orgId);
    function draw(){
      if (gone) return;
      if (!value) { el.innerHTML = `<div class="fmafb"><div class="fmafb-state"><span class="fmafb-spin" aria-hidden="true"></span></div></div>`; return; }
      const names = { sms:t('agentic_feedback_sms', 'Text message'), email:t('agentic_feedback_email', 'Email'), portal:t('agentic_feedback_portal', 'Customer portal') };
      const review = object(value.review), survey = object(value.survey), messages = object(value.messages);
      const mode = text(review.mode), pages = array(review.destinations).filter((entry) => text(entry.url) && entry.enabled !== false);
      const who = mode === 'never' ? t('agentic_feedback_private', 'Nobody: all feedback stays private')
        : mode === 'always' ? t('agentic_feedback_everyone', 'Everyone who leaves feedback')
          : t('agentic_feedback_threshold', 'Customers who rate you {n} stars or more', { n:Number(review.threshold) || 4 });
      const channels = array(value.channels);
      el.innerHTML = `<div class="fmafb ${flash ? 'fmafb-changed' : ''}">
        <h3>${esc(t('agentic_feedback_summary_title', 'Your feedback setup'))}</h3>
        <div class="fmafb-rows">
          <div class="fmafb-row"><i class="fas fa-clock" aria-hidden="true"></i><div><b>${esc(t('agentic_feedback_when', 'When'))}</b><span>${esc(value.enabled === false ? t('agentic_feedback_off', 'Off: no requests go out') : value.timing_label)}</span></div></div>
          <div class="fmafb-row"><i class="fas fa-paper-plane" aria-hidden="true"></i><div><b>${esc(t('agentic_feedback_how', 'How'))}</b><span class="fmafb-chips">${channels.map((key) => `<span class="fmafb-chip">${esc(names[key] || key)}</span>`).join('') || '—'}</span></div></div>
          ${channels.includes('sms') || !channels.length ? `<div class="fmafb-row"><i class="fas fa-comment-sms" aria-hidden="true"></i><div><b>${esc(t('agentic_feedback_text', 'The text they get'))}</b>${text(messages.sms_text) ? `<div class="fmafb-bubble">${esc(sample(messages.sms_text))}</div>` : `<span>${esc(t('se_text_none', 'No text is written yet, so none is sent.'))}</span>`}</div></div>`
            : channels.includes('email') ? `<div class="fmafb-row"><i class="fas fa-envelope" aria-hidden="true"></i><div><b>${esc(t('agentic_feedback_email_subject', 'The email they get'))}</b><span>${esc(sample(messages.email_subject))}</span></div></div>` : ''}
          <div class="fmafb-row"><i class="fas fa-star" aria-hidden="true"></i><div><b>${esc(t('agentic_feedback_question', 'They’re asked'))}</b><span>${esc(text(survey.question))} (${esc(t('agentic_feedback_scale', '{n} stars', { n:Number(survey.scale) || 5 }))})</span></div></div>
          <div class="fmafb-row"><i class="fas fa-thumbs-up" aria-hidden="true"></i><div><b>${esc(t('agentic_feedback_reviews_who', 'Asked for a public review'))}</b><span>${esc(who)}</span>${mode !== 'never' ? `<span class="fmafb-chips" style="margin-top:6px">${pages.map((entry) => `<span class="fmafb-chip"><i class="${esc(entry.icon || ICONS[siteOf(entry.label)] || 'fas fa-star')}" aria-hidden="true"></i>${esc(entry.label)}</span>`).join('') || `<span>${esc(t('agentic_feedback_no_pages', 'No review page yet'))}</span>`}</span>` : ''}</div></div>
        </div>
        <button type="button" class="fmafb-btn primary" data-good style="align-self:flex-start">${esc(t('agentic_feedback_looks_good', 'Looks good'))}</button>
      </div>`;
      flash = false;
      el.querySelector('[data-good]')?.addEventListener('click', () => ctx.say?.(t('agentic_feedback_say_good', 'Looks good.')));
    }
    function load(changed){ read(orgId, 'settings').then((next) => { value = next; flash = !!changed; draw(); }, (error) => { if (!gone) el.innerHTML = `<div class="fmafb"><p class="fmafb-error">${esc(text(error?.message))}</p></div>`; }); }
    draw(); load(false);
    return { refresh(){ load(true); }, destroy(){ gone = true; } };
  }

  const sectionOf = (ref) => text(object(ref?.config).section);
  const handles = new Set();
  const SOURCES = {
    feedback:{
      mount(element, ctx){
        const handle = sectionOf(ctx?.widget) === 'summary' ? mountSummary(element, ctx) : mountReviewPages(element, ctx);
        const entry = { ...handle, section:sectionOf(ctx?.widget), destroy(){ handles.delete(entry); handle.destroy?.(); } };
        handles.add(entry);
        return entry;
      },
      // The agent changed Feedback (feedback/assistant.ts pushes a render with `set`): every open widget of the section reads again.
      apply(render, ctx){ for (const entry of handles) if (entry.section === sectionOf(ctx?.widget)) entry.refresh?.(render); }
    }
  };

  const A = root.FirstMateAgenticFlow;
  if (typeof A?.registerSource === 'function') for (const [name, definition] of Object.entries(SOURCES)) A.registerSource(name, definition);
  else { const queue = root.__fmAgenticSources = root.__fmAgenticSources || []; for (const entry of Object.entries(SOURCES)) queue.push(entry); }
  root.FirstMateAgenticFeedbackWidgets = { version:VERSION, sources:SOURCES };
})(window);
