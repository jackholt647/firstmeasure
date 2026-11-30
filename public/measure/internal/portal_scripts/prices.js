/* Prices: server-authorized configuration, preview and optimistic saves. */
(function () {
  const cfg = () => window.Portal?.cfg || window.PORTAL_CFG || {};
  const fields = [
    ['base_fee', 'Starting rush fee', '$', 0, 100, .1, '1–3-hour rush before multipliers.'],
    ['busy_adder', 'Busy-period increase', '$', 0, 100, .1, 'Added gradually as the estimated wait rises.'],
    ['fee_multiplier', 'Fee multiplier', '×', 0, 20, .01, 'Applies to both rush tiers.'],
    ['fast_multiplier', 'Under-one-hour multiplier', '×', 1, 20, .01, 'Extra multiplier for the fastest tier.'],
    ['rush_adder', '1–3-hour flat adder', '$', 0, 100, .01, 'Added after the multiplier.'],
    ['fast_adder', 'Under-one-hour flat adder', '$', 0, 100, .01, 'Must be at least the 1–3-hour adder.'],
    ['wait_min_minutes', 'Increase starts at', 'min', 0, 1440, 1, 'Wait at which the busy increase starts.'],
    ['wait_max_minutes', 'Maximum reached at', 'min', 1, 2880, 1, 'Wait at which the full busy increase applies.']
  ];
  const workloadFields = [
    ['workload_base_minutes', 'Off-peak wait', 'min', 180, 1440, 1, 'Before the buffer; minimum 3 hours to preserve rush ordering.'],
    ['workload_peak_minutes', 'Peak wait', 'min', 180, 1440, 1, 'Before the buffer; the existing small daily variation is retained.'],
    ['workload_buffer_minutes', 'Delivery buffer', 'min', 0, 720, 1, 'Added to the workload estimate.'],
    ['turnaround_max_minutes', 'Maximum total turnaround', 'min', 180, 2880, 1, 'Includes the buffer. Set 480 for 8 hours; additional structures still add time.'],
    ['ramp_start_minute', 'Ramp-up starts', 'Pacific', 0, 1439, 1, 'Demand begins rising.'],
    ['peak_start_minute', 'Peak starts', 'Pacific', 1, 1439, 1, 'Start of the busy period.'],
    ['peak_end_minute', 'Peak ends', 'Pacific', 2, 1439, 1, 'Demand begins falling.'],
    ['ramp_end_minute', 'Wind-down ends', 'Pacific', 3, 1440, 1, 'Return to off-peak wait. 24:00 means midnight at the end of the day.']
  ];
  const exteriorFields = [
    ['exteriors_base_price','Full house standard / property (up to 5 structures)','$',0,1000,.01,'12-hour delivery. Includes roof and gutters.'],
    ['exteriors_same_day_fee','Full house under 6 hours / property','$',0,1000,.01,'Added to the standard full-house price.'],
    ['exteriors_priority_fee','Full house under 3 hours / property','$',0,1000,.01,'Added to the standard full-house price.']
  ];
  const allFields = [...fields, ...workloadFields, ...exteriorFields];
  const isTime = key => key.endsWith('_minute');
  function inputValue(key, value) {
    if (!isTime(key)) return Number(value);
    const match = /^(\d{2}):(\d{2})$/.exec(value);
    return match && Number(match[2]) < 60 && (Number(match[1]) < 24 || value === '24:00') ? Number(match[1]) * 60 + Number(match[2]) : NaN;
  }
  function displayValue(key, value) {
    return isTime(key) ? String(Math.floor(value / 60)).padStart(2, '0') + ':' + String(value % 60).padStart(2, '0') : value;
  }
  let root, saved, csrf, previewTimer, previewSequence = 0, dirty = false, busy = false;
  const esc = value => Portal.escapeHtml(String(value));
  const base = () => String(cfg().endpoints.firstmeasure).replace(/\/$/, '') + '/admin/prices/';
  async function api(path = '', method = 'GET', body) {
    if (method !== 'GET') {
      const response = await fetch(String(cfg().endpoints.platform).replace(/\/$/, '') + '/auth/session', { credentials: 'include', cache: 'no-store' });
      const session = await response.json();
      if (!response.ok || !session.csrf_token) throw new Error('Your session expired. Sign in again.');
      csrf = session.csrf_token;
    }
    const response = await fetch(base() + path, { method, credentials: 'include', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...(csrf ? { 'X-Platform-CSRF': csrf } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const data = await response.json();
    if (!response.ok || !data.success) throw new Error(data.message || data.error?.message || data.error || 'Unable to load prices.');
    return data;
  }
  function values() { return Object.fromEntries(allFields.map(([key]) => [key, inputValue(key, root.querySelector(`[name="${key}"]`).value)])); }
  function message(text, error = false) { const el = root.querySelector('[data-message]'); el.textContent = text; el.dataset.error = String(error); }
  function buttons() { root.querySelector('[data-save]').disabled = busy || !dirty; root.querySelector('[data-reload]').disabled = busy; root.querySelector('[data-defaults]').disabled = busy || !saved; }
  async function preview() {
    const sequence = ++previewSequence;
    try {
      if (!root.querySelector('form').checkValidity()) throw new Error('Enter valid values to preview prices.');
      const data = await api('preview', 'POST', values());
      if (sequence !== previewSequence) return;
      root.querySelector('[data-preview]').innerHTML = `<table><caption>Report price · no add-ons</caption><thead><tr><th>Wait</th><th>Standard</th><th>1–3 hour</th><th>Under 1 hour</th></tr></thead><tbody>${data.samples.map(row => `<tr><th>${esc(row.wait_minutes)} min</th>${row.residential.map(price => `<td>$${Number(price).toFixed(2)}</td>`).join('')}</tr>`).join('')}</tbody></table><p class="prices-note">Commercial / multifamily, per structure at full busy-fee threshold: ${data.samples[2].commercial.map(price => '$' + Number(price).toFixed(2)).join(' / ')}.</p>`;
      root.querySelector('[data-current]').textContent = 'Current estimated wait: ' + data.current.options[0].estimated_wait_minutes + ' min';
      root.querySelector('[data-timeline]').innerHTML = `<h3>Next 24 hours · Pacific time</h3><div class="prices-timeline">${data.timeline.map(row => `<div><small>${esc(row.pacific_label)}</small><strong>${esc(row.wait_minutes)} min</strong><small>1–3-hour price $${Number(row.rush_price).toFixed(2)}</small></div>`).join('')}</div>`;
    } catch (error) { if (sequence === previewSequence) {
      root.querySelector('[data-preview]').textContent = error.message;
      root.querySelector('[data-current]').textContent = '';
      root.querySelector('[data-timeline]').textContent = '';
    } }
  }
  function populate(config) { allFields.forEach(([key]) => { root.querySelector(`[name="${key}"]`).value = displayValue(key, config[key]); }); }
  function fieldMarkup(list) {
    return list.map(([key,label,unit,min,max,step,hint]) => `<label>${esc(label)}<div class="prices-input"><input required type="${isTime(key) ? 'text' : 'number'}" name="${key}" ${isTime(key) ? 'pattern="([01][0-9]|2[0-3]):[0-5][0-9]|24:00" placeholder="HH:MM"' : `min="${min}" max="${max}" step="${step}"`}><span>${unit}</span></div><small>${esc(hint)}</small></label>`).join('');
  }
  async function load() {
    busy = true; buttons(); message('Loading prices…');
    try {
      const data = await api(); saved = data; populate(data.config); dirty = false;
      root.querySelector('fieldset').disabled = false;
      message(data.updated_at ? `Saved by ${data.updated_by || 'admin'} · ${new Date(data.updated_at).toLocaleString()} · revision ${data.revision}` : 'Original pricing defaults · no changes saved');
      await preview();
    } catch (error) { root.querySelector('fieldset').disabled = true; message(error.message, true); }
    finally { busy = false; buttons(); }
  }
  function init() {
    if (!cfg().flags?.can_manage_prices || !window.Portal) return;
    const host = document.getElementById('portalPluginViews'); if (!host) return;
    const style = document.createElement('style');
    style.textContent = `.prices-section{grid-column:1/-1;margin:0;font-size:17px}.prices-section.prices-note{font-size:13px}.prices-timeline{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}.prices-timeline>div{padding:10px;background:#f0f5ff;border-radius:8px}.prices-timeline strong,.prices-timeline small{display:block}.prices-timeline small{font-size:11px;color:#52627a}.prices-timeline strong{margin:6px 0;font-size:15px}.prices-page{max-width:1160px;margin:auto;padding:28px;color:#17263b}.prices-page h1{font-size:30px;letter-spacing:-1px;margin:0 0 8px}.prices-page p{line-height:1.5}.prices-note{color:#64748b;font-size:13px}.prices-layout{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(320px,1fr);gap:22px;margin-top:24px}.prices-card{background:#fff;border:1px solid #dce3ed;border-radius:18px;padding:24px;box-shadow:0 4px 20px #14253d06}.prices-fields{display:grid;grid-template-columns:1fr 1fr;gap:22px 18px;border:0;padding:0;margin:0}.prices-fields label{font-size:13px;font-weight:700;display:block}.prices-input{display:flex;align-items:center;border:1px solid #c9d4e3;border-radius:9px;margin-top:8px;padding-right:12px;background:#fafcff}.prices-input:focus-within{outline:2px solid #2b6cec;outline-offset:2px}.prices-input input{min-width:0;width:100%;border:0;background:transparent;padding:11px;font-size:17px;color:#17263b}.prices-input span{font-size:13px;color:#64748b}.prices-fields small{display:block;font-weight:400;line-height:1.4;color:#64748b;margin-top:6px}.prices-page button{border-radius:9px;padding:10px 15px;border:1px solid #c9d4e3;background:white;color:#253753;cursor:pointer;font-weight:700}.prices-page button:disabled{opacity:.45;cursor:not-allowed}.prices-page [data-save]{background:#245de3;border-color:#245de3;color:white}.prices-actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:24px}.prices-page table{width:100%;font-size:13px;border-collapse:collapse}.prices-page caption{text-align:left;font-weight:700;margin-bottom:14px}.prices-page th,.prices-page td{padding:12px 5px;text-align:right;border-bottom:1px solid #e6ecf4}.prices-page th:first-child{text-align:left}.prices-formula{background:#f0f5ff;border-radius:10px;padding:14px;font-size:13px;line-height:1.8}.prices-page [data-message]{margin-top:16px;font-size:13px;min-height:20px}.prices-page [data-error=true]{color:#b42318}@media(max-width:850px){.prices-layout{grid-template-columns:1fr}.prices-page{padding:16px}}@media(max-width:430px){.prices-fields{grid-template-columns:1fr}}`;
    document.head.appendChild(style);
    root = document.createElement('section'); root.id = 'view-prices'; root.style.display = 'none';
    root.innerHTML = `<div class="prices-page"><h1>Prices</h1><p class="prices-note">Expedite pricing · full internal admins only</p><div class="prices-layout"><form class="prices-card"><fieldset class="prices-fields" disabled><h2 class="prices-section">Pricing formula</h2>${fieldMarkup(fields)}<h2 class="prices-section">Full house reports</h2>${fieldMarkup(exteriorFields)}<h2 class="prices-section">Workload &amp; turnaround</h2><p class="prices-section prices-note">Daily Pacific-time schedule. Times use 24-hour HH:MM and must increase within the same day.</p>${fieldMarkup(workloadFields)}</fieldset><div class="prices-actions"><button type="submit" data-save disabled>Save prices &amp; schedule</button><button type="button" data-defaults disabled>Use original defaults</button><button type="button" data-reload>Reload saved</button></div><div data-message role="status" aria-live="polite"></div></form><aside class="prices-card"><h2 style="margin-top:0;font-size:18px">Preview before saving</h2><p data-current class="prices-note"></p><div data-preview aria-live="polite">Loading preview…</div><div class="prices-formula">Rush fee = (starting fee + busy increase) × multiplier + flat adder.<br>Under-one-hour rush also applies its extra multiplier.</div><p class="prices-note">The busy increase uses the existing Pacific-time wait estimate, not live queue counts. Pricing wait thresholds affect the surcharge. Workload settings affect new standard estimates and delivery windows; rush windows stay fixed. The starting fee plus busy increase rounds to $0.10 before multipliers; final fees round to cents.</p><p class="prices-note">Standard reports stay $7 residential / $12 per commercial or multifamily structure. Saved changes apply to new quotes; existing charged orders are not repriced.</p><div data-timeline></div></aside></div></div>`;
    host.appendChild(root); Portal.registerPlugin({ id: 'prices', title: 'Prices', iconClass: 'fas fa-dollar-sign' });
    const international=document.createElement('section');international.className='prices-card';international.style.marginTop='22px';
    international.innerHTML='<h2>Outside the US and Canada</h2><p>Report prices in euros, as charged. USD accounts ordering for properties there pay the ECB euro rate, rounded to whole dollars for base reports and gutters. Roof rush fees are the US tiers’ numbers in euros; Full Exterior has its own prices below. Expedite workload and delivery windows run on the property’s or organization’s European time zone.</p><fieldset class="prices-fields" data-international-fields disabled><label>Residential report (€)<div class="prices-input"><input type="number" name="intl_residential" min="0.01" max="1000" step="0.01" required></div></label><label>Commercial / multifamily, per structure (€)<div class="prices-input"><input type="number" name="intl_per_structure" min="0.01" max="1000" step="0.01" required></div></label><label>Gutter add-on (€)<div class="prices-input"><input type="number" name="intl_gutters" min="0" max="1000" step="0.01" required></div></label><label>Full Exterior standard, per structure (€)<div class="prices-input"><input type="number" name="intl_exteriors_base" min="0.01" max="1000" step="0.01" required></div></label><label>Full Exterior under 6 hours, added per structure (€)<div class="prices-input"><input type="number" name="intl_exteriors_same_day_fee" min="0" max="1000" step="0.01" required></div></label><label>Full Exterior under 3 hours, added per structure (€)<div class="prices-input"><input type="number" name="intl_exteriors_priority_fee" min="0" max="1000" step="0.01" required></div></label><label>Default expedite time zone<div class="prices-input"><input name="intl_time_zone" required placeholder="Europe/London"></div></label><label><input type="checkbox" name="intl_vat_included"> Show prices as "VAT included"</label></fieldset><div class="prices-actions"><button type="button" data-save-international disabled>Save international prices</button></div><p data-international-status role="status"></p>';
    root.querySelector('.prices-page').append(international);
    let commercial=null;const intlFields=international.querySelector('[data-international-fields]'),saveInternational=international.querySelector('[data-save-international]'),internationalStatus=international.querySelector('[data-international-status]'),intl=name=>international.querySelector(`[name="${name}"]`);
    function showInternational(prices){intl('intl_residential').value=prices.residential;intl('intl_per_structure').value=prices.per_structure;intl('intl_gutters').value=prices.gutters;intl('intl_exteriors_base').value=prices.exteriors_base;intl('intl_exteriors_same_day_fee').value=prices.exteriors_same_day_fee;intl('intl_exteriors_priority_fee').value=prices.exteriors_priority_fee;intl('intl_time_zone').value=prices.expedite_time_zone;intl('intl_vat_included').checked=!!prices.vat_included;internationalStatus.textContent=`€${prices.residential} residential · €${prices.per_structure} per structure · €${prices.gutters} gutters · Full Exterior €${prices.exteriors_base} +€${prices.exteriors_same_day_fee} / +€${prices.exteriors_priority_fee}${prices.vat_included?' · VAT included':''} · ${prices.expedite_time_zone} · revision ${commercial.revision}`;}
    async function loadInternational(){try{commercial=await api('commercial');showInternational(commercial.config.international_prices||commercial.defaults.international_prices);intlFields.disabled=false;saveInternational.disabled=false;}catch(error){internationalStatus.textContent=error.message;}}
    saveInternational.onclick=async()=>{if(intlFields.querySelector('input:invalid')){internationalStatus.textContent='Enter valid prices and a time zone.';return;}saveInternational.disabled=true;try{const international_prices={...commercial.config.international_prices,residential:Number(intl('intl_residential').value),per_structure:Number(intl('intl_per_structure').value),gutters:Number(intl('intl_gutters').value),exteriors_base:Number(intl('intl_exteriors_base').value),exteriors_same_day_fee:Number(intl('intl_exteriors_same_day_fee').value),exteriors_priority_fee:Number(intl('intl_exteriors_priority_fee').value),vat_included:intl('intl_vat_included').checked,expedite_time_zone:intl('intl_time_zone').value.trim()};commercial=await api('commercial','PUT',{revision:commercial.revision,config:{...commercial.config,international_prices}});showInternational(commercial.config.international_prices);}catch(error){internationalStatus.textContent=error.message;await loadInternational();}finally{saveInternational.disabled=false;}};
    void loadInternational();
    // Reassign an organization's billing profile while it has no credit history or Stripe charges.
    const reassign=document.createElement('section');reassign.className='prices-card';reassign.style.marginTop='22px';
    reassign.innerHTML='<h2>Reassign billing profile</h2><p>Gives an organization the currency, prices and units of a signup from another country. Only possible before any credit ledger entry or Stripe charge.</p><label>Organization ID <input data-reassign-org placeholder="org_…"></label> <label>Country <input data-reassign-country maxlength="2" placeholder="FR" style="width:4em;text-transform:uppercase"></label> <button type="button" data-reassign-check>Check</button> <button type="button" data-reassign-save disabled>Reassign</button><p data-reassign-status aria-live="polite"></p>';
    root.querySelector('.prices-page').append(reassign);
    const reassignOrg=reassign.querySelector('[data-reassign-org]'),reassignCountry=reassign.querySelector('[data-reassign-country]'),reassignSave=reassign.querySelector('[data-reassign-save]'),reassignStatus=reassign.querySelector('[data-reassign-status]');
    const profileText=p=>`${p.country||'unknown'} · ${p.currency} · ${p.measurement_system} · ${p.locale}`;
    const reassignPath=()=>'organizations/'+encodeURIComponent(reassignOrg.value.trim())+'/commercial-profile';
    reassignOrg.oninput=()=>{reassignSave.disabled=true;reassignStatus.textContent='';};
    reassign.querySelector('[data-reassign-check]').onclick=async()=>{reassignSave.disabled=true;try{const data=await api(reassignPath());reassignSave.disabled=!data.reassignable;reassignStatus.textContent='Current: '+profileText(data.profile)+(data.reassignable?' · can be reassigned':' · locked ('+(data.locked_reason==='credits_ledger'?'credit history':'Stripe charges')+')');}catch(error){reassignStatus.textContent=error.message;}};
    reassignSave.onclick=async()=>{const country=reassignCountry.value.trim().toUpperCase();if(!/^[A-Z]{2}$/.test(country)){reassignStatus.textContent='Enter a two-letter country code.';return;}if(!window.confirm(`Reassign ${reassignOrg.value.trim()} to the ${country} billing profile?`))return;reassignSave.disabled=true;try{const data=await api(reassignPath(),'POST',{country});reassignStatus.textContent='Reassigned: '+profileText(data.previous)+' → '+profileText(data.profile);}catch(error){reassignStatus.textContent=error.message;reassignSave.disabled=false;}};
    root.querySelector('form').addEventListener('input', () => { dirty = true; buttons(); message('Unsaved changes'); ++previewSequence; clearTimeout(previewTimer); previewTimer = setTimeout(preview, 300); });
    root.querySelector('form').addEventListener('submit', async event => {
      event.preventDefault(); if (busy || !saved) return;
      busy = true; buttons(); root.querySelector('fieldset').disabled = true;
      try { const data = await api('', 'PUT', { revision: saved.revision, config: values() }); saved = data; dirty = false; message(`Prices saved · revision ${data.revision}`); }
      catch (error) { message(error.message, true); }
      finally { busy = false; root.querySelector('fieldset').disabled = false; buttons(); }
    });
    root.querySelector('[data-defaults]').onclick = () => { populate(saved.defaults); dirty = true; buttons(); message('Original defaults staged—save to apply.'); void preview(); };
    root.querySelector('[data-reload]').onclick = () => { if (!dirty || window.confirm('Discard unsaved changes and reload?')) void load(); };
    const original = Portal.switchView.bind(Portal);
    Portal.switchView = async function (id, button) { await original(id, button); if (id === 'prices' && !saved) await load(); };
    window.addEventListener('beforeunload', event => { if (dirty) { event.preventDefault(); event.returnValue = ''; } });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
