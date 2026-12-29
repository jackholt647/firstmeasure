/* FirstMate domain onboarding for Company Settings and Web Editor.
 * GP-207: the email path (openForEmail, the Communications setup) is drawn in the setup's tray as more of its pages, like
 * carrier registration (GP-138): no head, step rail or subtitles, the tray names each step, short tooltips instead of
 * explanations, and Back on its first page returns to the setup's email choices. Settings › Domains keeps the full-screen
 * workflow. An older copy already on the page (without `inline`) is replaced when this one loads. */
(function(){
  if (window.FirstMateDomainsSettings?.inline) return;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const clean = (value) => String(value ?? '').trim();
  const money = (value) => Number(value || 0).toLocaleString(undefined, { style:'currency', currency:'USD' });
  const cents = (value) => Math.round(Number(value || 0) * 100);
  // What someone typed into the search: a full domain, or a name to try on the common endings (FM-590).
  const searchNames = (value) => {
    const name = String(value ?? '').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').split(/[\/?#]/)[0].replace(/\s+/g, '');
    if (!name) return [];
    return name.includes('.') ? [name] : ['com', 'net', 'co'].map((ending) => `${name}.${ending}`);
  };
  // GP-217: other names worth offering beside a search, like a registrar does: the other common endings, a few small
  // variations on .com, and the company's city. Only those that come back available are shown.
  const suggestionNames = (value, searched = [], city = '') => {
    const typed = String(value ?? '').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').split(/[\/?#]/)[0];
    const words = typed.split('.')[0].split(/[\s_]+/).map((word) => word.replace(/[^a-z0-9-]/g, '')).filter(Boolean);
    const label = words.join('');
    if (!label) return [];
    const names = ['com', 'net', 'co', 'org'].map((ending) => `${label}.${ending}`);
    if (words.length > 1) names.push(`${words.join('-')}.com`);
    const place = String(city ?? '').toLowerCase().replace(/[^a-z]/g, '');
    if (place && place.length <= 16 && !label.includes(place)) names.push(`${label}${place}.com`);
    [['get', ''], ['', 'hq'], ['', 'co'], ['the', ''], ['', 'online']].forEach(([before, after]) => {
      if (!(before && label.startsWith(before)) && !(after && label.endsWith(after))) names.push(`${before}${label}${after}.com`);
    });
    const seen = new Set(searched);
    return names.filter((name) => {
      if (seen.has(name) || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z]{2,63}$/.test(name)) return false;
      seen.add(name);
      return true;
    }).slice(0, 9);
  };
  const obj = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const first = (...values) => {
    for (const value of values) {
      const text = clean(value);
      if (text) return text;
    }
    return '';
  };
  // A short explanation behind an (i), in place of a subtitle or a note (GP-207).
  const tip = (text) => `<span class="dm-tip" tabindex="0" role="img" aria-label="${esc(text)}" data-fm-tooltip="${esc(text)}"><i class="fas fa-circle-info" aria-hidden="true"></i></span>`;
  // GP-210: how to add a DNS record at the company that serves the domain's DNS. The server names that host from the
  // domain's nameservers (registration.dns_host: id, name, link to its DNS page); a host listed here gets its own steps
  // and field names, any other host general steps with its name and link, and an unknown one general steps.
  const DNS_GUIDES = {
    godaddy:{ add:'Select Add New Record and choose TXT.', name:'Name', value:'Value' },
    cloudflare:{ add:'Select Add record and choose TXT.', name:'Name', value:'Content' },
    namecheap:{ add:'Under Host Records, select Add New Record and choose TXT Record.', name:'Host', value:'Value', save:'Paste the values below, then select the check mark to save.' },
    squarespace:{ add:'Under Custom records, select Add record and choose TXT.', name:'Host', value:'Data' },
    wix:{ open:'Select ⋯ next to the domain, then Manage DNS Records.', add:'Under TXT, select Add Record.', name:'Host Name', value:'Value' },
    route53:{ open:'Open the hosted zone named after the domain.', add:'Select Create record and choose TXT.', name:'Record name', value:'Value' },
    ionos:{ open:'Select the domain, then DNS.', add:'Select Add record and choose TXT.', name:'Host name', value:'Value' },
    networksolutions:{ open:'Select the domain, then Advanced Tools › Advanced DNS Records › Manage.', add:'Select Add Record, choose TXT, and set Refers to as Other Host.', name:'Host Name', value:'TXT Value', save:'Paste the values below, then select Add.' },
    hostinger:{ open:'Select the domain, then DNS / Nameservers.', add:'Choose TXT as the type.', name:'Name', value:'TXT value' },
    digitalocean:{ add:'Choose TXT.', name:'Hostname', value:'Value' }
  };
  const dnsHostOf = (registration) => {
    const host = obj(registration?.dns_host);
    return { id:clean(host.id), name:clean(host.name), url:/^https:\/\//.test(clean(host.url)) ? clean(host.url) : '', nameservers:Array.isArray(host.nameservers) ? host.nameservers.map(clean).filter(Boolean) : [] };
  };
  const hostLink = (host, text) => host.url ? `<a href="${esc(host.url)}" target="_blank" rel="noopener noreferrer">${esc(text)} <i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></a>` : esc(text);
  // The record's name as a host's form wants it: most add the domain themselves.
  const relativeName = (name, domain) => { const full = clean(name).toLowerCase(), root = clean(domain).toLowerCase(); return root && full.endsWith(`.${root}`) ? full.slice(0, -root.length - 1) : full; };
  const copyButton = (value, label) => `<button type="button" class="dm-copy" data-copy="${esc(value)}" aria-label="${esc(`Copy ${label}`)}" data-fm-tooltip="${esc(`Copy ${label}`)}"><i class="fas fa-copy" aria-hidden="true"></i></button>`;
  function wireCopyButtons(container){
    container.querySelectorAll('[data-copy]').forEach((button) => button.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(button.dataset.copy || ''); } catch { return; }
      button.classList.add('done');
      button.querySelector('i')?.classList.replace('fa-copy', 'fa-check');
      setTimeout(() => { button.classList.remove('done'); button.querySelector('i')?.classList.replace('fa-check', 'fa-copy'); }, 1500);
    }));
  }
  function dnsSteps(host, guide, recordWord){
    const known = host.id && host.id !== 'firstmate' && host.name;
    const open = known
      ? `Open ${hostLink(host, `${host.name}’s DNS page`)} and sign in.${guide.open ? ` ${esc(guide.open)}` : host.url && !guide.add ? ' Find the domain’s DNS settings.' : ''}`
      : `Sign in where you bought the domain (or where its website is hosted) and open its DNS settings.${tip(host.nameservers[0] ? `Its DNS is served by ${host.nameservers[0]}: that company’s site is where to sign in. The page may be called DNS, DNS Zone or Manage DNS.` : 'The page may be called DNS, DNS Zone or Manage DNS.')}`;
    return [open, esc(guide.add || `Add a new ${recordWord}.`), esc(guide.save || 'Copy each value below into the matching field, then save.')];
  }
  // The verify step's TXT record, with the steps for the domain's host.
  function verificationGuideHtml(registration, domain){
    const verification = obj(registration?.verification);
    const host = dnsHostOf(registration);
    const guide = DNS_GUIDES[host.id] || {};
    const name = relativeName(verification.host, domain);
    const fullName = clean(verification.host);
    const where = host.name && host.id !== 'firstmate' ? ` at ${esc(host.name)}` : '';
    const row = (label, value, copyLabel, extra = '') => `<div class="dm-summary-row dm-record-row"><span>${esc(label)}${extra}</span><strong><code>${esc(value)}</code>${copyLabel ? copyButton(value, copyLabel) : ''}</strong></div>`;
    return `<div class="dm-stack" data-dns-guide="${esc(host.id || 'unknown')}">
      <span class="dm-label">Add this TXT record${where}${tip('DNS changes can take a few minutes, sometimes up to a day. You can leave and come back to check.')}</span>
      <ol class="dm-guide">${dnsSteps(host, guide, 'TXT record').map((step) => `<li>${step}</li>`).join('')}</ol>
      <div class="dm-summary">
        ${row('Type', 'TXT', '')}
        ${row(guide.name || 'Name / Host', name, 'name', name !== fullName ? tip(`If it asks for the full name, use ${fullName}.`) : '')}
        ${row(guide.value || 'Value', verification.value || '', 'value')}
      </div>
    </div>`;
  }
  // GP-210: where an email domain's records (or nameservers) go, under the email records card's lead.
  function emailRecordsHelpHtml(domain, nameserverChange){
    const host = dnsHostOf(domain);
    if (host.id === 'firstmate') return '';
    const guide = DNS_GUIDES[host.id] || {};
    if (nameserverChange) return host.name ? `<p class="dm-note" data-dns-guide="${esc(host.id)}">This domain’s DNS is at ${esc(host.name)} now. ${hostLink(host, `Open ${host.name}`)}, find its nameservers (usually beside DNS), choose custom nameservers and enter these two.</p>` : '';
    return `<ol class="dm-guide dm-guide-small" data-dns-guide="${esc(host.id || 'unknown')}">${dnsSteps(host, guide, 'record of the type shown').map((step) => `<li>${step}</li>`).join('')}<li>Most hosts add <code>${esc(domain.domain)}</code> to a name themselves: type only the part before it (or <code>@</code> for the domain itself).</li></ol>`;
  }
  let cssReady = false;

  function ensureCss(){
    if (cssReady) return;
    cssReady = true;
    const style = document.createElement('style');
    style.textContent = `
      .dm-rows{display:grid;gap:6px}.dm-row{display:flex;align-items:center;gap:11px;width:100%;min-width:0;border:1px solid var(--fm-border,#e4e7ec);border-radius:11px;background:var(--fm-surface,#fff);padding:10px 12px;color:var(--fm-text,#101828);font:inherit;text-align:left;cursor:pointer;transition:border-color .12s ease,background .12s ease}.dm-row:hover{border-color:var(--primary-readable,var(--primary,#d93025));background:var(--fm-surface-2,#fcfcfd)}.dm-row>i{flex:none;width:16px;color:var(--fm-text-3,#98a2b3);font-size:13px;text-align:center}.dm-row-main{display:grid;flex:1;min-width:0;gap:2px}.dm-row-main strong{overflow:hidden;font-size:13px;font-weight:800;text-overflow:ellipsis;white-space:nowrap}.dm-row-main small{overflow:hidden;color:var(--fm-text-3,#667085);font-size:11px;text-overflow:ellipsis;white-space:nowrap}.dm-row .dm-row-go{color:#c0c5cf;font-size:10px}.dm-row-add{border-style:dashed;color:var(--primary-readable,var(--primary,#d93025))}.dm-row-add>i{color:inherit}.dm-compact .dm-callout{font-size:11px;padding:10px 12px}.dm-compact.dm-page{gap:10px}
      .dm-page{color:var(--fm-text,#101828)}.dm-page *{box-sizing:border-box}.dm-page{display:grid;gap:18px}.dm-hero{display:flex;align-items:flex-start;justify-content:space-between;gap:18px}.dm-hero h3{margin:0;font-size:24px}.dm-hero p{max-width:720px;margin:4px 0 0;color:var(--fm-text-3,#667085);font-size:12px;line-height:1.55}.dm-detail-heading{display:flex;align-items:center;gap:10px;min-width:0}.dm-detail-heading>div{min-width:0}.dm-detail-back{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;flex:0 0 32px;border:0;border-radius:9px;background:transparent;color:var(--fm-text-3,#667085);font-size:14px;cursor:pointer}.dm-detail-back:hover{background:var(--fm-surface-3,#f2f4f7);color:var(--primary-readable,var(--primary,#d93025))}.dm-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:40px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;background:var(--fm-surface,#fff);padding:8px 13px;color:var(--fm-text-2,#344054);font:900 11px/1.2 inherit;cursor:pointer}.dm-btn.primary{border-color:var(--primary-readable,var(--primary,#d93025));background:var(--primary-readable,var(--primary,#d93025));color:#fff}.dm-btn.danger{border-color:var(--fm-danger,#b42318);background:#b42318;color:#fff}.dm-btn:disabled{opacity:.5;cursor:default}.dm-card{border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;background:var(--fm-surface,#fff);padding:16px;box-shadow:0 1px 3px rgba(16,24,40,.04)}.dm-card-head{display:flex;align-items:center;justify-content:space-between;gap:12px}.dm-card h4{margin:0;font-size:14px}.dm-note{margin:5px 0 0;color:var(--fm-text-3,#667085);font-size:10px;line-height:1.5}.dm-owned{display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:10px;margin-top:12px}.dm-owned-row{display:flex;min-width:0;min-height:190px;flex-direction:column;border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;background:var(--fm-surface,#fff);padding:14px;text-align:left}.dm-owned-row:hover{border-color:var(--fm-border-strong,#d0d5dd);box-shadow:0 7px 18px rgba(16,24,40,.05)}.dm-domain-card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;min-width:0}.dm-domain-card-title{min-width:0}.dm-owned-row strong{display:block;overflow:hidden;font-size:13px;text-overflow:ellipsis;white-space:nowrap}.dm-domain-meta{display:grid;gap:6px;margin-top:11px}.dm-domain-meta span{display:grid;grid-template-columns:12px minmax(0,1fr);align-items:start;gap:7px;min-width:0;color:var(--fm-text-3,#667085);font-size:10px;font-weight:750}.dm-domain-meta span i{width:12px;padding-top:1px;color:var(--fm-text-3,#98a2b3);text-align:center}.dm-domain-meta span b{min-width:0;color:var(--fm-text-2,#344054);line-height:1.35;overflow-wrap:anywhere}.dm-owned-row .dm-card-actions{margin-top:auto;padding-top:14px}.dm-card-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:12px}.dm-badge{display:inline-flex;max-width:100%;flex:0 0 auto;border-radius:999px;background:var(--fm-surface-3,#f2f4f7);padding:5px 8px;color:var(--fm-text-2,#475467);font-size:9px;font-weight:950;line-height:1.2;text-align:center;text-transform:uppercase;white-space:nowrap}.dm-badge.active,.dm-badge.ready_to_connect{background:var(--fm-success-soft,#ecfdf3);color:var(--fm-success,#067647)}.dm-badge.failed{background:var(--fm-danger-soft,#fef3f2);color:var(--fm-danger,#b42318)}.dm-manage-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;align-items:stretch}.dm-manage-card{display:grid;min-width:0;align-content:start;gap:12px;border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;background:var(--fm-surface,#fff);padding:15px}.dm-manage-card h4{display:flex;align-items:center;gap:8px;margin:0;font-size:13px}.dm-manage-card h4 i{color:var(--primary-readable,var(--primary,#d93025))}.dm-setting-row{display:flex;align-items:center;justify-content:space-between;gap:12px;border-top:1px solid var(--fm-border,#f2f4f7);padding-top:11px}.dm-setting-row:first-of-type{border-top:0;padding-top:0}.dm-setting-copy{min-width:0}.dm-setting-copy strong{font-size:11px}.dm-setting-copy p{margin:3px 0 0;color:var(--fm-text-3,#667085);font-size:9px;line-height:1.45;overflow-wrap:anywhere}.dm-switch{position:relative;width:38px;height:22px;flex:0 0 38px;border:0;border-radius:999px;background:var(--fm-border-strong,#d0d5dd);cursor:pointer}.dm-switch:after{position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:var(--fm-surface,#fff);box-shadow:0 1px 3px rgba(0,0,0,.2);content:"";transition:.15s}.dm-switch.on{background:#12b76a}.dm-switch.on:after{transform:translateX(16px)}.dm-switch:disabled{cursor:default;opacity:.65}.dm-textarea{width:100%;min-height:76px;resize:vertical;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;padding:9px 11px;color:var(--fm-text-2,#344054);font:750 11px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace}.dm-danger-zone{border-color:var(--fm-danger-line,#fecdca);background:var(--fm-surface,#fffafa)}.dm-workspace-head{margin-bottom:18px}.dm-workspace-head h3{margin:0;color:var(--fm-text,#101828);font-size:18px}.dm-workspace-head p{margin:5px 0 0;color:var(--fm-text-3,#667085);font-size:11px;font-weight:750}.dm-choice-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}.dm-choice{display:grid;gap:8px;min-height:160px;border:1.5px solid var(--fm-border,#e4e7ec);border-radius:13px;background:var(--fm-surface,#fff);padding:16px;text-align:left;cursor:pointer}.dm-choice:hover,.dm-choice.selected{border-color:var(--primary-readable,var(--primary,#d93025));box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.08)}.dm-choice .icon{display:grid;place-items:center;width:34px;height:34px;border-radius:9px;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#344054)}.dm-choice strong{font-size:13px}.dm-choice span{color:var(--fm-text-3,#667085);font-size:10px;line-height:1.5}.dm-field{display:grid;gap:5px}.dm-field>span{color:var(--fm-text-2,#475467);font-size:10px;font-weight:900}.dm-input,.dm-select{width:100%;height:40px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;background:var(--fm-surface,#fff);padding:0 11px;color:var(--fm-text-2,#344054);font:750 12px/1.4 inherit;outline:0}.dm-input:focus,.dm-select:focus{border-color:var(--primary-readable,var(--primary,#d93025));box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.09)}.dm-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:11px}.dm-wide{grid-column:1/-1}.dm-stack{display:grid;gap:14px}.dm-search-row{display:grid;grid-template-columns:minmax(0,1fr) 120px auto;gap:9px}.dm-results{display:grid;gap:8px}.dm-result{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:12px;border:1.5px solid var(--fm-border,#e4e7ec);border-radius:11px;padding:12px;cursor:pointer}.dm-result.selected{border-color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217,48,37),.035)}.dm-result strong{display:block;font-size:12px}.dm-result small{color:var(--fm-text-3,#667085);font-size:9px}.dm-price{font-size:14px;font-weight:950}.dm-callout{border:1px solid var(--fm-info-line,#b2ddff);border-radius:11px;background:var(--fm-info-soft,#eff8ff);padding:13px;color:var(--fm-info,#175cd3);font-size:10px;line-height:1.55}.dm-callout.warn{border-color:var(--fm-warning-line,#fec84b);background:var(--fm-warning-soft,#fffaeb);color:var(--fm-warning,#93370d)}.dm-callout.danger{border-color:var(--fm-danger-line,#fecdca);background:var(--fm-danger-soft,#fef3f2);color:var(--fm-danger,#912018)}.dm-summary{display:grid;gap:1px;border:1px solid var(--fm-border,#eaecf0);border-radius:11px;overflow:hidden;background:var(--fm-surface-3,#eaecf0)}.dm-summary-row{display:flex;justify-content:space-between;gap:15px;background:var(--fm-surface,#fff);padding:11px 12px;font-size:10px}.dm-summary-row span{color:var(--fm-text-3,#667085)}.dm-summary-row strong{text-align:right}.dm-check{display:flex;align-items:flex-start;gap:8px;color:var(--fm-text-2,#475467);font-size:10px;line-height:1.5}.dm-check input{margin-top:2px}.dm-loading{display:grid;place-items:center;min-height:260px;color:var(--fm-text-3,#667085);font-size:11px}.dm-success{text-align:center;padding:30px 10px}.dm-success .icon{display:grid;place-items:center;width:56px;height:56px;margin:0 auto 14px;border-radius:50%;background:var(--fm-success-soft,#ecfdf3);color:var(--fm-success,#067647);font-size:22px}.dm-success h3{margin:0;font-size:20px}.dm-success p{max-width:520px;margin:7px auto;color:var(--fm-text-3,#667085);font-size:11px;line-height:1.55}.dm-error{min-height:16px;color:var(--fm-danger,#b42318);font-size:10px;font-weight:800}@media(max-width:1020px){.dm-manage-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:680px){.dm-manage-grid{grid-template-columns:1fr}}@media(max-width:860px){.dm-choice-grid,.dm-grid,.dm-search-row{grid-template-columns:1fr}.dm-wide{grid-column:auto}}
      .dm-test-indicator{display:inline-flex;align-items:center;gap:5px;margin-bottom:8px;border:1px solid var(--fm-warning-line,#fedf89);border-radius:999px;background:var(--fm-warning-soft,#fffaeb);padding:4px 7px;color:var(--fm-warning,#93370d);font-size:8px;font-weight:950;letter-spacing:.04em;text-transform:uppercase}.dm-test-indicator i{font-size:7px}
      .dm-required{margin-left:5px;color:var(--fm-danger,#b42318);font-size:8px;font-style:normal;font-weight:950;text-transform:uppercase}.dm-field.invalid .dm-input{border-color:var(--fm-danger,#f04438);background:var(--fm-surface,#fffafa)}.dm-field-error{color:var(--fm-danger,#b42318);font-size:9px;font-weight:800}.dm-error-panel{display:flex;align-items:flex-start;gap:9px;margin:0 0 16px;border:1px solid var(--fm-danger-line,#fecdca);border-radius:10px;background:var(--fm-danger-soft,#fef3f2);padding:11px 12px;color:var(--fm-danger,#912018);font-size:10px;font-weight:800;line-height:1.5}.dm-error-panel i{margin-top:2px}
      .dm-site-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}.dm-site-tile{display:grid;align-content:start;gap:7px;min-height:120px;border:1.5px solid var(--fm-border,#e4e7ec);border-radius:12px;background:var(--fm-surface,#fff);padding:14px;color:var(--fm-text-2,#344054);text-align:left;cursor:pointer}.dm-site-tile:hover,.dm-site-tile.selected{border-color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217,48,37),.035);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.07)}.dm-site-tile .icon{display:grid;place-items:center;width:32px;height:32px;border-radius:9px;background:var(--fm-surface-3,#f2f4f7);color:var(--primary-readable,var(--primary,#d93025))}.dm-site-tile strong{font-size:12px}.dm-site-tile small{color:var(--fm-text-3,#667085);font-size:9px;line-height:1.4}.dm-email-builder{display:grid;grid-template-columns:minmax(120px,240px) auto;align-items:center;max-width:560px}.dm-email-builder .dm-input{border-radius:9px 0 0 9px}.dm-email-domain{display:flex;align-items:center;height:40px;border:1px solid var(--fm-border-strong,#d0d5dd);border-left:0;border-radius:0 9px 9px 0;background:var(--fm-surface-2,#f9fafb);padding:0 11px;color:var(--fm-text-2,#475467);font-size:11px;font-weight:900}
      .dm-records-card{grid-column:1/-1}.dm-records{width:100%;border-collapse:collapse;font-size:10px;table-layout:fixed}.dm-records th{padding:6px 8px;border-bottom:1px solid var(--fm-border,#e4e7ec);color:var(--fm-text-3,#667085);font-size:9px;font-weight:900;text-align:left;text-transform:uppercase}.dm-records td{padding:7px 8px;border-bottom:1px solid var(--fm-border,#f2f4f7);color:var(--fm-text-2,#344054);vertical-align:top;overflow-wrap:anywhere}.dm-records td code{font:600 10px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--fm-text,#101828)}.dm-records .dm-col-type{width:56px}.dm-records .dm-col-pri{width:64px}.dm-records .dm-col-status{width:96px}.dm-records-ns{display:grid;gap:4px;margin:0;padding:0;list-style:none}.dm-badge.found{background:var(--fm-success-soft,#ecfdf3);color:var(--fm-success,#067647)}.dm-badge.missing{background:var(--fm-warning-soft,#fffaeb);color:var(--fm-warning,#93370d)}.dm-badge.conflict{background:var(--fm-danger-soft,#fef3f2);color:var(--fm-danger,#b42318)}
      .dm-search-row{grid-template-columns:minmax(0,1fr) auto}.dm-result{cursor:default}.dm-result-buy{display:flex;align-items:center;gap:10px}.dm-result-buy .dm-btn{min-height:34px;padding:6px 11px}.dm-result[aria-disabled]{opacity:.65}
      .dm-cart{display:grid;gap:1px;border:1px solid var(--fm-border,#eaecf0);border-radius:11px;overflow:hidden;background:var(--fm-surface-3,#eaecf0)}.dm-cart-head{display:flex;align-items:center;justify-content:space-between;gap:10px;background:var(--fm-surface-2,#f9fafb);padding:10px 12px;font-size:11px}.dm-cart-row{display:grid;grid-template-columns:minmax(0,1fr) auto 28px;align-items:center;gap:10px;background:var(--fm-surface,#fff);padding:9px 12px;font-size:11px}.dm-cart-row>span:first-child{overflow-wrap:anywhere;font-weight:800}.dm-cart-total{font-size:12px}.dm-cart-remove{width:28px;height:28px;border:0;border-radius:8px;background:transparent;color:var(--fm-text-3,#667085);cursor:pointer}.dm-cart-remove:hover{background:var(--fm-surface-3,#f2f4f7);color:var(--fm-danger,#b42318)}
      @media(max-width:860px){.dm-search-row{grid-template-columns:minmax(0,1fr) auto}.dm-result{grid-template-columns:1fr}.dm-result-buy{justify-content:space-between}}
      @media(max-width:860px){.dm-site-grid{grid-template-columns:1fr}.dm-email-builder{grid-template-columns:minmax(100px,1fr) auto}}
      /* GP-210: steps for the domain's DNS host, and copyable record values. */
      .dm-guide{display:grid;gap:6px;margin:0;padding-left:20px;color:var(--fm-text-2,#344054);font-size:11px;line-height:1.5}.dm-guide li{padding-left:2px}.dm-guide a{color:var(--primary-readable,var(--primary,#d93025));font-weight:700;text-decoration:none;white-space:nowrap}.dm-guide a:hover{text-decoration:underline}.dm-guide a i{font-size:.8em}.dm-guide code{font:600 .95em/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}.dm-guide-small{margin-top:8px;color:var(--fm-text-3,#667085);font-size:10px}.dm-note a{color:var(--primary-readable,var(--primary,#d93025));font-weight:700}
      .dm-record-row{align-items:center}.dm-record-row span{display:flex;align-items:center;flex:0 0 auto}.dm-record-row strong{display:flex;align-items:center;justify-content:flex-end;gap:6px;min-width:0}.dm-record-row code{font:600 1em/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere;word-break:break-all;text-align:right}.dm-copy{display:inline-grid;place-items:center;flex:0 0 28px;width:28px;height:28px;border:1px solid var(--fm-border,#e4e7ec);border-radius:8px;background:var(--fm-surface,#fff);color:var(--fm-text-3,#667085);cursor:pointer}.dm-copy:hover{border-color:var(--fm-border-strong,#d0d5dd);color:var(--fm-text-2,#344054);background:var(--fm-surface-2,#f9fafb)}.dm-copy.done{color:var(--fm-success,#067647);border-color:var(--fm-success-line,#abefc6);background:var(--fm-success-soft,#ecfdf3)}
      /* GP-207: in a setup's tray, in the tray's sizes (the full-screen workflow's are smaller). */
      .dm-tip{display:inline-grid;place-items:center;width:20px;height:20px;margin-left:4px;border-radius:50%;color:var(--fm-text-3,#98a2b3);font-size:13px;vertical-align:middle;cursor:help}
      .dm-tip:hover,.dm-tip:focus-visible{color:var(--fm-text-2,#475467);background:var(--fm-surface-3,#f2f4f7);outline:none}
      .dm-label{display:block;color:var(--fm-text-2,#344054);font-size:13px;font-weight:600;line-height:1.5}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] .dm-stack{gap:16px}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] .dm-field{gap:7px}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] .dm-field>span{display:flex;align-items:center;color:var(--fm-text-2,#344054);font-size:13px;font-weight:600}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] .dm-input{height:44px;border-radius:10px;font-size:14px;font-weight:400}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] .dm-email-domain{height:44px;border-radius:0 10px 10px 0;font-size:14px;font-weight:600}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] .dm-email-builder .dm-input{border-radius:10px 0 0 10px}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] .dm-email-builder{max-width:none}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] [data-fm-step-body] .dm-btn{min-height:44px;border-radius:10px;padding:0 16px;font-size:14px;font-weight:650}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] [data-fm-step-body] .dm-result-buy .dm-btn{min-height:36px;padding:0 12px;font-size:13px}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] :is(.dm-callout,.dm-note,.dm-check,.dm-summary-row,.dm-error-panel,.dm-cart-head,.dm-cart-row){font-size:13px;font-weight:400}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] .dm-error-panel{font-weight:600}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] .dm-guide{gap:8px;font-size:14px}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] .dm-field-error{font-size:12px;font-weight:600}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] .dm-result{border-radius:14px;padding:12px 14px}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] .dm-result strong{font-size:14px}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] .dm-result small{font-size:12px}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] .dm-summary-row strong{font-weight:600;overflow-wrap:anywhere}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] .dm-success{padding:18px 0}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] .dm-success h3{font-size:18px}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] .dm-success p{font-size:13px}
      /* GP-217: a search keeps the search bar and cart; only the results wait. */
      .dm-searching{display:flex;align-items:center;justify-content:center;gap:8px;min-height:62px;border:1.5px dashed var(--fm-border,#e4e7ec);border-radius:11px;color:var(--fm-text-3,#667085);font-size:11px;font-weight:750}.dm-searching.more{min-height:46px}.dm-more-head{margin-top:6px;color:var(--fm-text-2,#475467);font-size:10px;font-weight:900;letter-spacing:.04em;text-transform:uppercase}.dm-see-more{justify-self:start;display:inline-flex;align-items:center;gap:6px;border:0;background:transparent;padding:4px 2px;color:var(--primary-readable,var(--primary,#d93025));font:800 11px/1.4 inherit;cursor:pointer}.dm-see-more:hover{text-decoration:underline}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] .dm-searching{border-radius:14px;font-size:14px;font-weight:500}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] .dm-more-head{font-size:12px}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] .dm-see-more{font-size:14px;font-weight:600}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] .dm-loading{min-height:160px;font-size:14px}
      .fm-wizard-inline[data-fm-wizard="domain-onboarding"] .dm-loading i{margin-right:8px}
      @media(max-width:560px){.fm-wizard-inline[data-fm-wizard="domain-onboarding"] .dm-grid{grid-template-columns:minmax(0,1fr)}}
    `;
    document.head.appendChild(style);
  }

  const domainSteps = (path) => path === 'existing'
    ? [{id:'choose',label:(globalThis.PlatformLanguage?.text("settings","m_797ea31cc00ed3","Choose a path") ?? "Choose a path")},{id:'domain',label:(globalThis.PlatformLanguage?.text("settings","m_63d6dcd088fd76","Domain details") ?? "Domain details")},{id:'review',label:(globalThis.PlatformLanguage?.text("settings","m_b0bb1e74e2a6d3","Review") ?? "Review")},{id:'verify',label:(globalThis.PlatformLanguage?.text("settings","m_e49e0037c107f5","Verify ownership") ?? "Verify ownership")},{id:'resources',label:(globalThis.PlatformLanguage?.text("settings","m_87a25ad6dd9349","Website & email") ?? "Website & email")},{id:'done',label:(globalThis.PlatformLanguage?.text("settings","m_e8e493437c1a17","Complete") ?? "Complete")}]
    : path === 'register'
    // FM-590: search and fill a cart, registrant, then one checkout for the whole cart.
    ? [{id:'choose',label:(globalThis.PlatformLanguage?.text("settings","m_797ea31cc00ed3","Choose a path") ?? "Choose a path")},{id:'domain',label:'Find domains'},{id:'contact',label:(globalThis.PlatformLanguage?.text("settings","m_32daa8835c1999","Registrant details") ?? "Registrant details")},{id:'checkout',label:'Checkout'},{id:'verify',label:(globalThis.PlatformLanguage?.text("settings","m_731c0ec8f6eb3c","Verification") ?? "Verification")},{id:'resources',label:(globalThis.PlatformLanguage?.text("settings","m_87a25ad6dd9349","Website & email") ?? "Website & email")},{id:'done',label:(globalThis.PlatformLanguage?.text("settings","m_e8e493437c1a17","Complete") ?? "Complete")}]
    : [{id:'choose',label:(globalThis.PlatformLanguage?.text("settings","m_797ea31cc00ed3","Choose a path") ?? "Choose a path")},{id:'domain',label:'Transfer details'},{id:'contact',label:(globalThis.PlatformLanguage?.text("settings","m_32daa8835c1999","Registrant details") ?? "Registrant details")},{id:'billing',label:(globalThis.PlatformLanguage?.text("settings","m_831d8d28763333","Billing") ?? "Billing")},{id:'review',label:(globalThis.PlatformLanguage?.text("settings","m_b0bb1e74e2a6d3","Review") ?? "Review")},{id:'verify',label:(globalThis.PlatformLanguage?.text("settings","m_731c0ec8f6eb3c","Verification") ?? "Verification")},{id:'resources',label:(globalThis.PlatformLanguage?.text("settings","m_87a25ad6dd9349","Website & email") ?? "Website & email")},{id:'done',label:(globalThis.PlatformLanguage?.text("settings","m_e8e493437c1a17","Complete") ?? "Complete")}];

  function splitPersonName(user = {}){
    const profile = obj(user.profile || user.workforce_profile);
    let firstName = first(user.first_name, user.firstName, profile.first_name, profile.firstName);
    let lastName = first(user.last_name, user.lastName, profile.last_name, profile.lastName);
    if (!firstName || !lastName) {
      const parts = first(user.name, user.display_name, user.displayName, profile.name).split(/\s+/).filter(Boolean);
      if (!firstName) firstName = parts.shift() || '';
      if (!lastName) lastName = parts.join(' ');
    }
    return { first_name:firstName, last_name:lastName };
  }

  function normalizedAddress(contact = {}){
    const addressValue = contact.business_address || contact.businessAddress || contact.address;
    const address = obj(addressValue || contact.location || contact.mailing_address);
    const result = {
      address1:first(address.address1, address.address_1, address.line1, address.street, contact.address1, contact.street),
      address2:first(address.address2, address.address_2, address.line2, contact.address2),
      city:first(address.city, address.locality, contact.city),
      state:first(address.state, address.region, address.province, contact.state, contact.region),
      postal_code:first(address.postal_code, address.postalCode, address.zip, address.zip_code, contact.postal_code, contact.postalCode, contact.zip),
      country:first(address.country_code, address.countryCode, address.country, contact.country_code, contact.country, 'US').toUpperCase()
    };
    const addressText = typeof addressValue === 'string' ? clean(addressValue) : '';
    if (addressText && !result.address1) {
      const parts = addressText.split(/\r?\n|,/).map(clean).filter(Boolean);
      result.address1 = parts[0] || addressText;
      if (parts.length >= 3) {
        let regionIndex = -1;
        let regionPostal = null;
        for (let index = parts.length - 1; index >= 2; index -= 1) {
          const match = parts[index].match(/^(.+?)\s+([A-Z0-9][A-Z0-9 -]{2,12})$/i);
          if (match) {
            regionIndex = index;
            regionPostal = match;
            break;
          }
        }
        if (regionPostal) {
          result.state = result.state || regionPostal[1];
          result.postal_code = result.postal_code || regionPostal[2];
          result.city = result.city || parts[regionIndex - 1];
          result.address2 = result.address2 || parts.slice(1, regionIndex - 1).join(', ');
          if (parts[regionIndex + 1]) result.country = parts[regionIndex + 1].length === 2 ? parts[regionIndex + 1].toUpperCase() : result.country;
        } else {
          result.city = result.city || parts[1];
          result.state = result.state || parts[2];
          if (parts[3]) result.country = parts[3].length === 2 ? parts[3].toUpperCase() : result.country;
        }
      }
    }
    return result;
  }

  async function loadRegistrantDefaults(orgId, supplied = {}){
    const branchId = first(window.Portal?.branchModules?.currentBranchId?.(), window.__APP?.userBranchId, 'default');
    const [portalResult, branchResult, usersResult] = await Promise.all([
      window.PlatformAPI?.orgs?.portalState?.(orgId).catch(() => null) || null,
      window.PlatformAPI?.branches?.get?.(orgId, branchId).catch(() => null) || null,
      window.PlatformAPI?.users?.list?.(orgId).catch(() => null) || null
    ]);
    const portalBranch = obj(portalResult?.branch?.data);
    const branch = obj(branchResult?.document?.data || branchResult?.data);
    const organization = obj(portalResult?.organization);
    const organizationData = obj(organization.data);
    const globalData = obj(portalResult?.global?.data);
    const contact = {
      ...obj(organizationData.contact),
      ...obj(globalData.contact),
      ...obj(portalBranch.contact),
      ...obj(branch.contact)
    };
    const users = Array.isArray(usersResult?.users) ? usersResult.users : [];
    const level = (user) => first(user?.org_permissions?.level, user?.org_permission_level, user?.permission_level, user?.role).toLowerCase().replace(/[\s-]+/g, '_');
    // GP-217: the person registering is whoever is signed in (they manage company settings); an owner's level is
    // 'owner' with super_admin among their access roles, so matching only the 'super_admin' level found nobody.
    const isAdministrator = (user) => ['owner','super_admin'].includes(level(user)) || (Array.isArray(user?.access_role_ids) && user.access_role_ids.includes('super_admin'));
    const people = users.filter((user) => !user?.deleted && !user?.disabled);
    const currentId = clean(window.__APP?.userId || window.__APP?.user_id);
    const currentEmail = clean(window.__APP?.userEmail).toLowerCase();
    const signedIn = { name:window.__APP?.userName, email:window.__APP?.userEmail };
    const administrator = people.find((user) => currentId && clean(user.id) === currentId)
      || people.find((user) => currentEmail && clean(user.email).toLowerCase() === currentEmail)
      || (currentEmail ? signedIn : null)
      || people.find(isAdministrator) || {};
    const person = splitPersonName({ ...administrator, name:first(administrator.name, administrator.display_name, currentEmail && clean(administrator.email).toLowerCase() === currentEmail ? signedIn.name : '') });
    const address = normalizedAddress(contact);
    const suppliedAddress = normalizedAddress({ address:supplied.address });
    return {
      first_name:first(supplied.first_name, person.first_name),
      last_name:first(supplied.last_name, person.last_name),
      org_name:first(supplied.org_name, organization.name, organizationData.name, branch.name, portalBranch.name),
      address1:first(supplied.address1, suppliedAddress.address1, address.address1),
      address2:first(supplied.address2, suppliedAddress.address2, address.address2),
      city:first(supplied.city, suppliedAddress.city, address.city),
      state:first(supplied.state, suppliedAddress.state, address.state),
      postal_code:first(supplied.postal_code, suppliedAddress.postal_code, address.postal_code),
      country:first(supplied.country, suppliedAddress.country, address.country, 'US').toUpperCase(),
      phone:first(supplied.phone, contact.phone, administrator.phone),
      email:first(supplied.email, contact.email, administrator.email, window.__APP?.userEmail)
    };
  }

  const contactLabels = {
    first_name:'First name',
    last_name:'Last name',
    org_name:'Organization',
    address1:'Street address',
    address2:'Address line 2',
    city:'City',
    state:'State / province',
    postal_code:'Postal code',
    country:'Country code',
    phone:'Phone',
    email:'Registrant email'
  };
  const requiredContactFields = ['first_name','last_name','address1','city','state','postal_code','country','phone','email'];

  function normalizeRegistrantPhone(value, country = 'US'){
    const raw = clean(value);
    const digits = raw.replace(/\D/g, '');
    if (raw.startsWith('+') && digits.length >= 7 && digits.length <= 15) return `+${digits}`;
    if (['US','CA'].includes(clean(country).toUpperCase())) {
      if (digits.length === 10) return `+1${digits}`;
      if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
    }
    return raw;
  }

  // GP-217: shown as +1 (206) 555-0100; Continue sends the E.164 form the registry needs.
  function displayRegistrantPhone(value, country = 'US'){
    const phone = normalizeRegistrantPhone(value, country);
    const match = phone.match(/^\+1(\d{3})(\d{3})(\d{4})$/);
    return match ? `+1 (${match[1]}) ${match[2]}-${match[3]}` : clean(value);
  }

  function validateContact(contact = {}){
    const errors = {};
    requiredContactFields.forEach((name) => {
      if (!clean(contact[name])) errors[name] = `${contactLabels[name]} is required.`;
    });
    const country = clean(contact.country).toUpperCase();
    if (country && !/^[A-Z]{2}$/.test(country)) errors.country = 'Use the two-letter country code, such as US or CA.';
    const phone = normalizeRegistrantPhone(contact.phone, country);
    if (clean(contact.phone) && !/^\+[1-9]\d{6,14}$/.test(phone)) errors.phone = 'Enter a complete phone number, including country code.';
    if (clean(contact.email) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean(contact.email))) errors.email = 'Enter a valid registrant email address.';
    return errors;
  }

  function domainRequestError(error, fallback){
    const issues = Array.isArray(error?.data?.details?.issues) ? error.data.details.issues : [];
    if (issues.length) {
      return issues.map((issue) => {
        const path = Array.isArray(issue.path) ? issue.path : [];
        const key = clean(path[path.length - 1]);
        const label = contactLabels[key] || key.replace(/_/g, ' ') || 'Request';
        return `${label}: ${clean(issue.message) || 'Invalid value'}`;
      }).join(' ');
    }
    return clean(error?.message) || fallback;
  }

  function contactFields(contact = {}, errors = {}){
    const field = (name,label,wide=false,placeholder='',type='text') => {
      const required = requiredContactFields.includes(name);
      const error = clean(errors[name]);
      return `<label class="dm-field ${wide?'dm-wide':''} ${error?'invalid':''}"><span>${esc(label)}${required?`<em class="dm-required">${(globalThis.PlatformLanguage?.htmlText("settings","m_db97f048cd99aa","Required") ?? "Required")}</em>`:''}</span><input class="dm-input" name="${esc(name)}" type="${type}" value="${esc(name === 'phone' ? displayRegistrantPhone(contact.phone, contact.country) : contact[name] || '')}"${name === 'phone' ? ' inputmode="tel" autocomplete="tel"' : ''} placeholder="${esc(placeholder)}" ${required?'required':''} ${error?'aria-invalid="true" aria-describedby="dm-error-'+esc(name)+'"':''}>${error?`<small class="dm-field-error" id="dm-error-${esc(name)}">${esc(error)}</small>`:''}</label>`;
    };
    return `<div class="dm-grid">
      ${field('first_name','First name')}${field('last_name','Last name')}${field('org_name','Organization (optional)',true)}
      ${field('address1','Street address',true)}${field('address2','Address line 2',true)}
      ${field('city','City')}${field('state','State / province')}${field('postal_code','Postal code')}${field('country','Country code',false,'US')}
      ${field('phone','Phone',false,'+1 (206) 555-0100','tel')}${field('email','Registrant email',false,'name@company.com','email')}
    </div>`;
  }

  function openWizard(options, initialPath = '', initialStep = ''){
    const orgId = clean(options.orgId);
    const orderTestMode = options.config?.order_test_mode === true;
    // Email only (the Communications setup, FM-513): no path choice, no website, and closing hands back to the setup.
    const forEmail = options.purpose === 'email';
    // GP-207: drawn in a setup's tray ({ container, setTitle, onStep, onOpen }). There it has no Review where nothing is
    // bought (Continue connects the domain) and no Complete page (the setup says where email stands once it closes).
    const inline = forEmail && options.inline?.container instanceof Element ? options.inline : null;
    const stepsFor = (path) => domainSteps(path).filter((entry) => !forEmail || entry.id !== 'choose')
      .filter((entry) => !inline || (entry.id !== 'done' && !(path === 'existing' && entry.id === 'review')))
      .map((entry) => forEmail && entry.id === 'resources' ? { ...entry, label:'Email address' } : entry);
    const state = {
      path: initialPath,
      step: initialPath ? 'domain' : 'choose',
      domain: clean(options.domain).toLowerCase(),
      quote: null,
      item: null,
      cart: [],
      checkout: null,
      purchased: [],
      attested: false,
      contact: { ...obj(options.registrantDefaults) },
      authCode: '',
      registration: options.registration || null,
      busy: false,
      // GP-217: a domain search (with its suggestions) runs beside the form rather than replacing it.
      searching: false,
      suggesting: false,
      suggestions: [],
      // Three suggestions show until "See more" (GP-217).
      moreShown: false,
      error: '',
      sites: [],
      websiteMode: '',
      websiteName: 'Main Website',
      defaultEmailLocalPart: 'info',
      connectedWebsiteId: '',
      fieldErrors: {},
      visitedSteps: new Set([initialPath ? 'domain' : 'choose'])
    };
    // Honor a deep-linked workflow_step when it exists for the current path.
    const requestedStep = clean(initialStep);
    if (requestedStep && requestedStep !== state.step) {
      const stepIds = domainSteps(state.path).map((entry) => entry.id);
      const requestedIndex = stepIds.indexOf(requestedStep);
      if (requestedIndex >= 0) {
        state.step = requestedStep;
        state.visitedSteps = new Set(stepIds.slice(0, requestedIndex + 1));
      }
    }
    let wizard = null;
    const root = () => wizard?.el || null;
    const render = () => wizard?.refresh?.();
    const close = () => wizard?.close?.();

    function go(step){
      if (!wizard || wizard.ctx.stepId === step) {
        state.error = '';
        if (step !== 'contact') state.fieldErrors = {};
        state.step = step;
        state.visitedSteps.add(step);
        render();
        return;
      }
      wizard.goTo(step);
    }
    function captureVisibleDraft(){
      const values = readVisibleFields();
      if (state.step === 'domain') {
        if (values.domain) state.domain = values.domain.toLowerCase();
        if (state.path === 'transfer' && values.auth_code) state.authCode = values.auth_code;
      }
      if (state.step === 'contact') state.contact = { ...state.contact, ...values };
      if (state.step === 'resources') {
        if (values.website_name) state.websiteName = values.website_name;
        if (values.default_email_local_part) state.defaultEmailLocalPart = values.default_email_local_part.toLowerCase();
      }
    }
    function nextStep(){
      const steps = stepsFor(state.path);
      return steps[Math.min(steps.length - 1, steps.findIndex((entry) => entry.id === state.step) + 1)]?.id || 'done';
    }
    function prevStep(){
      const steps = stepsFor(state.path);
      return steps[Math.max(0, steps.findIndex((entry) => entry.id === state.step) - 1)]?.id || 'choose';
    }
    function setBusy(value, error=''){ state.busy = value; state.error = error; render(); }

    function headerCopy(){
      return {
        choose:['Register a domain','Choose how you want to bring a domain into FirstMate.'],
        domain:[state.path==='register'?'Find your domains':state.path==='transfer'?'Transfer your domain':'Connect your domain',state.path==='register'?'Search a name, add it to your cart, and buy every domain in it at once.':state.path==='transfer'?'Enter the domain you already own and its transfer code.':'Verify a domain that will stay with its current provider.'],
        contact:['Registrant information','Use accurate owner information so the domain remains in good standing.'],
        billing:['Billing','Review how payment will fit into this workflow.'],
        checkout:['Checkout','One payment for every domain in your cart.'],
        review:['Review & confirm',state.path==='existing'?'Create the connection without moving the domain.':'Nothing is submitted until you confirm below.'],
        verify:['Verify the domain','Complete the required ownership or registrant verification.'],
        resources:forEmail?['Your email address','The name before the @.']:['Website & email','Choose the website and its default email address.'],
        done:forEmail?['Email address saved',`${state.defaultEmailLocalPart}@${state.domain}`]:['Domain setup complete','The domain has been added to FirstMate.']
      }[state.step] || ['Domain setup',''];
    }

    function stepComplete(id){
      if (id === 'choose') return !!state.path;
      if (id === 'domain') return state.path === 'register' ? state.cart.length > 0 || state.purchased.length > 0 : /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(state.domain) && (state.path !== 'transfer' || !!state.authCode);
      if (id === 'contact') return ['first_name','last_name','address1','city','state','postal_code','country','phone','email'].every((key) => clean(state.contact[key]));
      if (id === 'billing') return state.visitedSteps.has('review') || !!state.registration;
      if (id === 'review') return !!state.registration;
      if (id === 'checkout') return state.purchased.length > 0;
      if (id === 'verify') return !!(state.registration?.verified_at || state.registration?.status === 'ready_to_connect' || state.registration?.status === 'active');
      if (id === 'resources') return state.visitedSteps.has('done');
      return id === 'done' && state.step === 'done';
    }
    function stepStatus(id){
      const active = state.step === id;
      const isComplete = stepComplete(id);
      const visited = state.visitedSteps.has(id);
      return {
        state: active ? '' : isComplete ? 'done' : visited ? 'needs-attention' : '',
        label: active ? 'Current step' : isComplete ? 'Complete' : visited ? 'In progress' : 'Not started',
        icon: isComplete ? 'fa-check' : ''
      };
    }

    function searchButtonHtml(){
      return `<button class="dm-btn primary" type="submit" data-search-button ${state.searching ? 'disabled' : ''}><i class="fas ${state.searching ? 'fa-circle-notch fa-spin' : 'fa-magnifying-glass'}"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_df7ced82563784"," Search") ?? " Search")}</button>`;
    }
    // Every searched name that can go in the cart, each with the quote that priced it.
    function quotedItems(){
      return [...(state.quote?.items || []).map((item) => ({ ...item, quote_id:state.quote.id })), ...state.suggestions];
    }
    function resultHtml(item){
      const inCart = state.cart.some((entry) => entry.domain === item.domain);
      const renews = item.renewal_price && item.renewal_price !== item.price ? ` · renews at ${money(item.renewal_price)}` : '';
      return item.available
        ? `<div class="dm-result${inCart ? ' selected' : ''}" data-result="${esc(item.domain)}"><span><strong>${esc(item.domain)}</strong><small>${esc(`${item.premium ? 'Premium domain · ' : ''}Available · privacy free${renews}`)}</small></span><span class="dm-result-buy"><span class="dm-price">${money(item.price)} <small>/ year</small></span><button type="button" class="dm-btn${inCart ? '' : ' primary'}" data-cart-toggle="${esc(item.domain)}">${inCart ? '<i class="fas fa-check"></i> Added' : '<i class="fas fa-plus"></i> Add'}</button></span></div>`
        : `<div class="dm-result" aria-disabled="true"><span><strong>${esc(item.domain)}</strong><small>${esc(item.reason || 'Already registered')}</small></span><span class="dm-badge">Taken</span></div>`;
    }
    function foundHtml(){
      if (state.searching) return '<div class="dm-searching" role="status"><i class="fas fa-circle-notch fa-spin"></i>Checking availability…</div>';
      const items = state.quote?.items || [];
      const anyAvailable = items.some((item) => item.available);
      const more = state.suggesting
        ? '<div class="dm-searching more" role="status"><i class="fas fa-circle-notch fa-spin"></i>Finding more options…</div>'
        : state.suggestions.length ? `<span class="dm-more-head">${anyAvailable ? 'More options' : 'Available instead'}</span>${state.suggestions.slice(0, state.moreShown ? undefined : 3).map(resultHtml).join('')}${!state.moreShown && state.suggestions.length > 3 ? `<button type="button" class="dm-see-more" data-see-more>See ${state.suggestions.length - 3} more <i class="fas fa-chevron-down"></i></button>` : ''}` : '';
      return `${items.map(resultHtml).join('')}${more}`;
    }
    // Redraws only the results (and the search button) so typing in the search bar is never interrupted.
    function paintFound(){
      if (state.step !== 'domain') return;
      const found = root()?.querySelector('[data-found]');
      if (!found) { render(); return; }
      found.innerHTML = foundHtml();
      root().querySelector('[data-search-button]')?.replaceWith(Object.assign(document.createElement('template'), { innerHTML:searchButtonHtml() }).content.firstElementChild);
      wireResults(found);
    }
    let searchRun = 0;
    async function searchDomains(text){
      const names = searchNames(text);
      if (!names.length) return;
      const run = ++searchRun;
      Object.assign(state, { domain:text, quote:null, item:null, searching:true, suggesting:false, suggestions:[], moreShown:false, error:'' });
      render();
      try {
        const response = await window.DomainsAPI.quote(orgId, names, 1, 'register');
        if (run !== searchRun) return;
        state.quote = response.quote;
      } catch (error) {
        if (run !== searchRun) return;
        state.searching = false; state.error = domainRequestError(error, 'Could not search domains.'); render();
        return;
      }
      const more = suggestionNames(text, (state.quote?.items || []).map((item) => item.domain), state.contact.city);
      Object.assign(state, { searching:false, suggesting:more.length > 0 });
      paintFound();
      if (!more.length) return;
      // One quote each, so a name the registry refuses costs only itself.
      const quotes = await Promise.allSettled(more.map((name) => window.DomainsAPI.quote(orgId, [name], 1, 'register')));
      if (run !== searchRun) return;
      state.suggestions = quotes.flatMap((result) => result.status === 'fulfilled'
        ? (result.value?.quote?.items || []).filter((item) => item.available && !item.premium).map((item) => ({ ...item, quote_id:result.value.quote.id }))
        : []).slice(0, 6);
      state.suggesting = false;
      paintFound();
    }
    function wireResults(scope){
      scope.querySelector('[data-see-more]')?.addEventListener('click', () => { state.moreShown = true; paintFound(); });
      scope.querySelectorAll('[data-cart-toggle]').forEach((button)=>button.addEventListener('click',()=>{
        const domain=clean(button.dataset.cartToggle);
        const item=quotedItems().find((entry)=>entry.domain===domain&&entry.available);
        if (state.cart.some((entry)=>entry.domain===domain)) state.cart=state.cart.filter((entry)=>entry.domain!==domain);
        else if (item) state.cart=[...state.cart,item];
        cartChanged();
      }));
    }

    function bodyHtml(){
      if (state.busy) return `<div class="dm-loading"><span><i class="fas fa-circle-notch fa-spin"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_1171f9997c2e9d"," Working securely…") ?? " Working securely…")}</span></div>`;
      if (state.step === 'choose') return `<div class="dm-choice-grid">
        <button class="dm-choice ${String(state.path==='register'?'selected':'')}" data-path="register"><span class="icon"><i class="fas fa-magnifying-glass"></i></span><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_ace49b1ec21514","Register a new domain") ?? "Register a new domain")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_21c37b64d61db2","Search available names, see the annual price, and register one without leaving FirstMate.") ?? "Search available names, see the annual price, and register one without leaving FirstMate.")}</span></button>
        <button class="dm-choice ${String(state.path==='transfer'?'selected':'')}" data-path="transfer"><span class="icon"><i class="fas fa-arrow-right-arrow-left"></i></span><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_d7d9771f85e390","Transfer a domain") ?? "Transfer a domain")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_0f29ad8eda1299","Move a domain from another provider using its authorization code.") ?? "Move a domain from another provider using its authorization code.")}</span></button>
        <button class="dm-choice ${String(state.path==='existing'?'selected':'')}" data-path="existing"><span class="icon"><i class="fas fa-link"></i></span><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_bbc1cdea0b61c7","Use an existing domain") ?? "Use an existing domain")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_90012b00013e8d","Keep it where it is and connect it to a FirstMate website with DNS.") ?? "Keep it where it is and connect it to a FirstMate website with DNS.")}</span></button>
      </div>`;
      if (state.step === 'domain' && state.path === 'register') {
        const cart = state.cart.length ? `<div class="dm-cart" data-cart><div class="dm-cart-head"><strong>Your cart</strong><span class="dm-note">${state.cart.length === 1 ? '1 domain' : `${state.cart.length} domains`}</span></div>
          ${state.cart.map((item) => `<div class="dm-cart-row"><span>${esc(item.domain)}</span><span>${money(item.price)} / year</span><button type="button" class="dm-cart-remove" data-cart-remove="${esc(item.domain)}" aria-label="${esc(`Remove ${item.domain}`)}"><i class="fas fa-xmark"></i></button></div>`).join('')}
          <div class="dm-cart-row dm-cart-total"><span>Due today</span><strong>${money(cartTotal())}</strong><span></span></div></div>` : '';
        return `<div class="dm-stack">
        ${inline ? `<span class="dm-label">Search for a name${tip('Yearly price, privacy included. Add as many as you like and pay once.')}</span>` : ''}
        <form class="dm-search-row" data-search><input class="dm-input" name="domain" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_992a2b48510215","yourcompany.com") ?? "yourcompany.com")}" value="${esc(state.domain)}" aria-label="Domain name" required>${searchButtonHtml()}</form>
        ${inline ? '' : '<p class="dm-note">Prices are per year and include privacy at no charge. Add as many domains as you like; you pay for them all at once.</p>'}
        <div class="dm-results" data-found aria-live="polite">${foundHtml()}</div>
        ${cart}
      </div>`;
      }
      if (state.step === 'checkout' && !state.cart.length && state.purchased.length) return `<div class="dm-success"><div class="icon"><i class="fas fa-check"></i></div><h3>Payment received</h3><p>${esc(purchasedLine())}</p></div>`;
      if (state.step === 'checkout') {
        const open = state.checkout?.status === 'open';
        const paid = ['paid', 'fulfilling'].includes(state.checkout?.status);
        return `<div class="dm-stack"><div class="dm-summary">
          ${state.cart.map((item) => `<div class="dm-summary-row"><span>${esc(item.domain)}</span><strong>${money(item.price)} / year</strong></div>`).join('')}
          <div class="dm-summary-row"><span>Privacy</span><strong>Free</strong></div>
          <div class="dm-summary-row"><span>Due today${inline ? tip('Each domain renews every year, charged to this card a month before it expires. Turn renewal off any time in Settings › Domains.') : ''}</span><strong>${money(cartTotal())} USD</strong></div>
        </div>
        ${inline ? '' : `<div class="dm-callout">Each domain renews every year at ${state.cart.every((item) => !item.renewal_price || item.renewal_price === item.price) ? 'the same price' : 'its renewal price'}, charged to the card you pay with a month before it expires. You can turn renewal off for any domain in Settings › Domains.</div>`}
        ${orderTestMode ? inline ? `<div class="dm-callout warn"><strong>Test mode.</strong> Pay with card 4242 4242 4242 4242.</div>` : `<div class="dm-callout warn"><strong>Test mode.</strong> Pay with Stripe's test card 4242 4242 4242 4242. The registry order is simulated.</div>` : ''}
        ${open ? `<div class="dm-callout" data-pay-waiting><i class="fas fa-circle-notch fa-spin"></i> Finish paying on the Stripe page. This continues by itself once the payment goes through.</div>` : ''}
        ${paid ? `<div class="dm-callout"><i class="fas fa-circle-notch fa-spin"></i> Payment received. Registering your domains…</div>` : ''}
        <label class="dm-check"><input type="checkbox" data-attest ${state.attested ? 'checked' : ''} ${open || paid ? 'disabled' : ''}> <span>I confirm the registrant information is accurate, accept the domain registration terms, and authorize this payment and the yearly renewals.</span></label>
      </div>`;
      }
      if (state.step === 'domain' && state.path === 'transfer') return `<div class="dm-stack">
        <label class="dm-field"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_0583d77b73123f","Domain") ?? "Domain")}</span><input class="dm-input" name="domain" value="${String(esc(state.domain))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_992a2b48510215","yourcompany.com") ?? "yourcompany.com")}" required></label>
        <label class="dm-field"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_9aa8861c7c8cd7","Transfer authorization code") ?? "Transfer authorization code")}</span><input class="dm-input" name="auth_code" value="${String(esc(state.authCode))}" type="password" autocomplete="off" required></label>
        <div class="dm-callout"><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_55276993d9d6f3","Before continuing:") ?? "Before continuing:")}</strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_64d5141284d640"," unlock the domain at its current provider and request its transfer authorization code. Most transfers take several days after approval.") ?? " unlock the domain at its current provider and request its transfer authorization code. Most transfers take several days after approval.")}</div>
        ${String(state.item ? `<div class="dm-summary"><div class="dm-summary-row"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_4cf18dcb73c18f","Transfer price") ?? "Transfer price")}</span><strong>${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_4d60013fef9dbb",`${v0} USD`,{v0}) ?? `${v0} USD`)(money(state.item.price))}</strong></div><div class="dm-summary-row"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_0dbf10eeda5484","Term") ?? "Term")}</span><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_4b231e0cddf70e","1 year") ?? "1 year")}</strong></div></div>` : '')}
      </div>`;
      if (state.step === 'domain' && inline) return `<div class="dm-stack"><label class="dm-field"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_0583d77b73123f","Domain") ?? "Domain")}${tip('It stays where it is now. You’ll add one DNS record to show it’s yours.')}</span><input class="dm-input" name="domain" value="${esc(state.domain)}" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_992a2b48510215","yourcompany.com") ?? "yourcompany.com")}" autocomplete="off" required></label></div>`;
      if (state.step === 'domain') return `<div class="dm-stack"><label class="dm-field"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_0583d77b73123f","Domain") ?? "Domain")}</span><input class="dm-input" name="domain" value="${String(esc(state.domain))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_992a2b48510215","yourcompany.com") ?? "yourcompany.com")}" required></label><div class="dm-callout">${(globalThis.PlatformLanguage?.htmlText("settings","m_0c5ea6ccc9c380","The domain stays with its current provider. After review, we’ll give you one TXT record to add so FirstMate can verify ownership.") ?? "The domain stays with its current provider. After review, we’ll give you one TXT record to add so FirstMate can verify ownership.")}</div></div>`;
      if (state.step === 'contact') return contactFields(state.contact, state.fieldErrors);
      if (state.step === 'billing') return `<div class="dm-stack"><div class="dm-callout warn"><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_8f6d475b4c012b","Billing is not connected yet.") ?? "Billing is not connected yet.")}</strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_8503c67dd86572"," This onboarding flow includes the billing checkpoint, but no card is collected and no payment is processed by FirstMate in this version.") ?? " This onboarding flow includes the billing checkpoint, but no card is collected and no payment is processed by FirstMate in this version.")}</div><div class="dm-summary"><div class="dm-summary-row"><span>${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_b8751f2d4f8ddb",`${v0} total`,{v0}) ?? `${v0} total`)(state.path==='transfer'?'Transfer':'Registration')}</span><strong>${((v1) => globalThis.PlatformLanguage?.htmlText("settings","m_d4f554dfb70d83",`${v1} USD`,{v1}) ?? `${v1} USD`)(money(state.item?.price))}</strong></div><div class="dm-summary-row"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_5a3350b9db25e3","Payment status") ?? "Payment status")}</span><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_f56737918370dc","Deferred for this test workflow") ?? "Deferred for this test workflow")}</strong></div><div class="dm-summary-row"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_003d0cd4d5dd21","Renewal") ?? "Renewal")}</span><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_13fce6e531a8b0","Automatic renewal enabled") ?? "Automatic renewal enabled")}</strong></div></div></div>`;
      if (state.step === 'review') return `<div class="dm-stack"><div class="dm-summary">
        <div class="dm-summary-row"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_0583d77b73123f","Domain") ?? "Domain")}</span><strong>${String(esc(state.domain))}</strong></div>
        <div class="dm-summary-row"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_b06faf127e1505","Setup") ?? "Setup")}</span><strong>${String(state.path==='register'?'New registration':state.path==='transfer'?'Transfer':'Existing domain connection')}</strong></div>
        ${String(state.path==='existing'?'':`<div class="dm-summary-row"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_9403c7637d4905","Total") ?? "Total")}</span><strong>${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_4d60013fef9dbb",`${v0} USD`,{v0}) ?? `${v0} USD`)(money(state.item?.price))}</strong></div><div class="dm-summary-row"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_ebde2cac915f72","Registrant") ?? "Registrant")}</span><strong>${esc(`${state.contact.first_name||''} ${state.contact.last_name||''}`.trim())}</strong></div>`)}
        <div class="dm-summary-row"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_88ce17162a6464","Billing collected") ?? "Billing collected")}</span><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_2f0222913078f4","No") ?? "No")}</strong></div>
      </div><div class="dm-callout ${String(state.path==='existing'||orderTestMode?'':'danger')}">${String(state.path==='existing'?`<strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_d540cb574bf54c","No transfer or purchase.") ?? "No transfer or purchase.")}</strong> This creates a DNS verification record only.`:orderTestMode?`<strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_306264fc95bf71","Test mode.") ?? "Test mode.")}</strong> This simulates the ${state.path==='transfer'?'transfer':'registration'} and does not submit an order to OpenSRS or incur a domain charge.`:`<strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_2c10be3701f2a3","Final confirmation.") ?? "Final confirmation.")}</strong> Submitting can create a live ${state.path==='transfer'?'transfer order':'domain registration'} and incur the displayed domain cost even though FirstMate billing is not connected.`)}</div>
      <label class="dm-check"><input type="checkbox" data-attest> <span>${(globalThis.PlatformLanguage?.htmlText("settings","m_7e9b2776dcfade","I confirm the information is accurate, accept the domain registration terms, and authorize this request.") ?? "I confirm the information is accurate, accept the domain registration terms, and authorize this request.")}</span></label>
      </div>`;
      if (state.step === 'verify') {
        if (state.registration?.status === 'ready_to_connect' || state.registration?.verified_at) return `<div class="dm-success"><div class="icon"><i class="fas fa-check"></i></div><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_3e37522560abc5","Verification complete") ?? "Verification complete")}</h3>${forEmail?'':`<p>${(globalThis.PlatformLanguage?.htmlText("settings","m_a34714579052b0","Continue to choose the website and default email address for this domain.") ?? "Continue to choose the website and default email address for this domain.")}</p>`}</div>`;
        if (inline) return state.path === 'existing'
          ? verificationGuideHtml(state.registration, state.domain)
          : state.registration?.simulated
            ? `<div class="dm-stack"><div class="dm-callout warn"><strong>Test mode.</strong> Confirm the registration below.</div></div>`
            : `<div class="dm-stack"><span class="dm-label">Waiting for the registrar to confirm the owner${tip('We keep checking. You can leave and come back.')}</span></div>`;
        return state.path === 'existing'
          ? verificationGuideHtml(state.registration, state.domain)
          : state.registration?.simulated
            ? `<div class="dm-stack"><div class="dm-callout warn"><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_8b24faed53b69a","Test verification is pending.") ?? "Test verification is pending.")}</strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_74c889fbc5e08d"," In live mode FirstMate waits for the registrar to confirm the registrant. Use the test control below to simulate that confirmation and inspect the end-user experience.") ?? " In live mode FirstMate waits for the registrar to confirm the registrant. Use the test control below to simulate that confirmation and inspect the end-user experience.")}</div><p class="dm-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_7ced1188e01de2","No verification or reminder email is sent by this test workflow.") ?? "No verification or reminder email is sent by this test workflow.")}</p></div>`
            : `<div class="dm-stack"><div class="dm-callout"><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_93a318cf3fe7c1","Waiting for registrar confirmation.") ?? "Waiting for registrar confirmation.")}</strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_62a9f6ffb8e41b"," FirstMate will keep checking the registrant verification status. A reminder option becomes available only if it is still incomplete after one hour.") ?? " FirstMate will keep checking the registrant verification status. A reminder option becomes available only if it is still incomplete after one hour.")}</div><p class="dm-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_b4e522c39f6665","You can close this workflow and return later without losing progress.") ?? "You can close this workflow and return later without losing progress.")}</p></div>`;
      }
      if (state.step === 'resources' && forEmail) return `<div class="dm-stack"><label class="dm-field"><span>${esc('Email address')}${inline ? tip('The name before the @, like info or office.') : ''}</span><div class="dm-email-builder"><input class="dm-input" name="default_email_local_part" value="${esc(state.defaultEmailLocalPart)}" aria-label="${esc('Email name')}" required><span class="dm-email-domain">@${esc(state.domain)}</span></div></label></div>`;
      if (state.step === 'resources') {
        const sites = state.sites.filter((site)=>clean(site.site_kind)!=='customer_portal'&&clean(site.status)!=='archived');
        return `<div class="dm-stack"><div><h4 style="margin:0 0 5px;font-size:13px">${(globalThis.PlatformLanguage?.htmlText("settings","m_9dc897dcba7a79","Choose a website") ?? "Choose a website")}</h4><p class="dm-note" style="margin-bottom:10px">${(globalThis.PlatformLanguage?.htmlText("settings","m_d9cc78af9742bf","This domain will become the selected website’s primary domain.") ?? "This domain will become the selected website’s primary domain.")}</p><div class="dm-site-grid">${String(sites.map((site)=>`<button type="button" class="dm-site-tile ${state.websiteMode===`existing:${site.id}`?'selected':''}" data-website-choice="existing:${esc(site.id)}"><span class="icon"><i class="fas fa-window-maximize"></i></span><strong>${esc(site.name||'Website')}</strong><small>${esc(clean(site.status||'draft').replace(/_/g,' '))}</small></button>`).join(''))}<button type="button" class="dm-site-tile ${String(state.websiteMode==='create'?'selected':'')}" data-website-choice="create"><span class="icon"><i class="fas fa-plus"></i></span><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_a7b6365a404298","Create a new website") ?? "Create a new website")}</strong><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_30e9f05dba7fa9","Start a fresh hosted website for this domain.") ?? "Start a fresh hosted website for this domain.")}</small></button></div></div>
        ${String(state.websiteMode==='create'?`<label class="dm-field"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_e64a543b1d8328","New website name ") ?? "New website name ")}<em class="dm-required">${(globalThis.PlatformLanguage?.htmlText("settings","m_db97f048cd99aa","Required") ?? "Required")}</em></span><input class="dm-input" name="website_name" value="${esc(state.websiteName)}" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_99786b12078773","Main Website") ?? "Main Website")}" required></label>`:'')}
        <div><h4 style="margin:0 0 5px;font-size:13px">${(globalThis.PlatformLanguage?.htmlText("settings","m_715488f4d0b6d4","Default email address") ?? "Default email address")}</h4><p class="dm-note" style="margin-bottom:9px">${(globalThis.PlatformLanguage?.htmlText("settings","m_33079737eef674","FirstMate will use this address for incoming email and as the default sender for automated website email. Provider and DNS activation will be completed during email setup.") ?? "FirstMate will use this address for incoming email and as the default sender for automated website email. Provider and DNS activation will be completed during email setup.")}</p><label class="dm-field"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_4327ac34fcf20c","Email address ") ?? "Email address ")}<em class="dm-required">${(globalThis.PlatformLanguage?.htmlText("settings","m_db97f048cd99aa","Required") ?? "Required")}</em></span><div class="dm-email-builder"><input class="dm-input" name="default_email_local_part" value="${String(esc(state.defaultEmailLocalPart))}" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_e7e9c2f0efc1df","Default email name") ?? "Default email name")}" required><span class="dm-email-domain">@${String(esc(state.domain))}</span></div></label></div></div>`;
      }
      if (forEmail) return `<div class="dm-success"><div class="icon"><i class="fas fa-check"></i></div><h3>${esc(`${state.defaultEmailLocalPart}@${state.domain}`)}</h3><p>${esc(state.registration?.email_configuration_status==='active'?'Mail now sends from this address.':'Mail sends from this address once its email records are found. Settings › Domains lists them and checks them.')}</p></div>`;
      return `<div class="dm-success"><div class="icon"><i class="fas fa-check"></i></div><h3>${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_4ce45455f4515a",`${v0} is ready`,{v0}) ?? `${v0} is ready`)(esc(state.domain))}</h3><p>${String(state.registration?.website_id?'The domain and default email address are attached to your website. Open Web Editor to continue building.':'The domain setup has been saved.')}</p></div>`;
    }

    function footerActionsHtml(){
      if (state.busy) return '';
      if (state.step === 'checkout') {
        if (!state.cart.length && state.purchased.length) return `<button class="dm-btn primary" data-next>Continue <i class="fas fa-arrow-right"></i></button>`;
        if (state.checkout?.status === 'open') return `<button class="dm-btn" data-back>Back</button><button class="dm-btn" data-pay-check>Check payment</button><button class="dm-btn primary" data-pay-open><i class="fas fa-arrow-up-right-from-square"></i> Open payment page</button>`;
        if (['paid','fulfilling'].includes(state.checkout?.status)) return `<button class="dm-btn primary" data-pay-check>Check again</button>`;
        return `<button class="dm-btn" data-back>Back</button><button class="dm-btn primary" data-next><i class="fas fa-lock"></i> Pay ${money(cartTotal())}</button>`;
      }
      if (state.step === 'done' && forEmail) return `<button class="dm-btn primary" data-finish>${esc('Done')}</button>`;
      if (state.step === 'done') return `<button class="dm-btn primary" data-finish><i class="fas fa-arrow-up-right-from-square"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_c600b08bd97509"," Open Web Editor") ?? " Open Web Editor")}</button>`;
      if (state.step === 'verify') {
        const verified=state.registration?.verified_at||state.registration?.status==='ready_to_connect'||state.registration?.status==='active';
        const reminderAt=Date.parse(clean(state.registration?.verification_reminder_available_at));
        const reminderReady=Number.isFinite(reminderAt)&&reminderAt<=Date.now();
        if (verified) return `<button class="dm-btn" data-back>${(globalThis.PlatformLanguage?.htmlText("settings","m_121372231b5699","Back") ?? "Back")}</button><button class="dm-btn primary" data-next>${(globalThis.PlatformLanguage?.htmlText("settings","m_854c72abba5166","Continue ") ?? "Continue ")}<i class="fas fa-arrow-right"></i></button>`;
        if (state.registration?.simulated) return `<button class="dm-btn" data-back>${(globalThis.PlatformLanguage?.htmlText("settings","m_121372231b5699","Back") ?? "Back")}</button><button class="dm-btn primary" data-check><i class="fas fa-flask"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_357b27f0dd099b"," Complete test verification") ?? " Complete test verification")}</button>`;
        return `<button class="dm-btn" data-back>${(globalThis.PlatformLanguage?.htmlText("settings","m_121372231b5699","Back") ?? "Back")}</button>${String(state.path==='existing'?'':reminderReady?`<button class="dm-btn" data-resend>${(globalThis.PlatformLanguage?.htmlText("settings","m_4ce77002a418e4","Send reminder email") ?? "Send reminder email")}</button>`:'')}<button class="dm-btn primary" data-check><i class="fas fa-rotate"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_ffb92d3f243a29"," Check status") ?? " Check status")}</button>`;
      }
      return `${state.step==='choose'||(forEmail&&!inline&&state.step==='domain')?'':`<button class="dm-btn" data-back>${(globalThis.PlatformLanguage?.htmlText("settings","m_121372231b5699","Back") ?? "Back")}</button>`}<button class="dm-btn primary" data-next>${state.step==='review'?(state.path==='existing'?'Create connection':state.path==='transfer'?'Start transfer':'Register domain'):'Continue'} <i class="fas fa-arrow-right"></i></button>`;
    }

    function renderStep(container){
      const [title,subtitle] = headerCopy();
      const bought = state.step === 'verify' && state.purchased.length ? `<div class="dm-callout" data-purchased>${esc(purchasedLine())}</div>` : '';
      // In a setup's tray the tray names the step, and there is no subtitle (GP-207).
      if (inline) inline.setTitle?.(title);
      container.innerHTML = `${inline ? '' : `<div class="dm-workspace-head"><h3>${esc(title)}</h3><p>${esc(subtitle)}</p></div>`}${state.error?`<div class="dm-error-panel" role="alert"><i class="fas fa-circle-exclamation"></i><span>${esc(state.error)}</span></div>`:''}${bought}${bodyHtml()}`;
      wireCopyButtons(container);
      container.querySelectorAll('[data-path]').forEach((button) => button.addEventListener('click', () => {
        state.path=button.dataset.path;
        state.visitedSteps=new Set(['choose','domain']);
        go('domain');
      }));
      container.querySelector('[data-search]')?.addEventListener('submit', (event) => {
        event.preventDefault();
        searchDomains(clean(new FormData(event.currentTarget).get('domain')).toLowerCase());
      });
      wireResults(container);
      container.querySelector('input[name="phone"]')?.addEventListener('blur', (event) => {
        event.currentTarget.value = displayRegistrantPhone(event.currentTarget.value, container.querySelector('input[name="country"]')?.value || 'US');
      });
      container.querySelectorAll('[data-cart-remove]').forEach((button)=>button.addEventListener('click',()=>{
        const domain=clean(button.dataset.cartRemove);
        state.cart=state.cart.filter((entry)=>entry.domain!==domain);
        cartChanged();
      }));
      container.querySelectorAll('[data-domain]').forEach((button)=>button.addEventListener('click',()=>{ state.item=(state.quote?.items||[]).find((item)=>item.domain===button.dataset.domain)||null; state.domain=clean(button.dataset.domain); render(); }));
      container.querySelectorAll('[data-website-choice]').forEach((button)=>button.addEventListener('click',()=>{ captureVisibleDraft(); state.websiteMode=clean(button.dataset.websiteChoice); render(); }));
      container.querySelector('[name="website_name"]')?.addEventListener('input',(event)=>{ state.websiteName=event.currentTarget.value; });
      container.querySelector('[name="default_email_local_part"]')?.addEventListener('input',(event)=>{ state.defaultEmailLocalPart=event.currentTarget.value; });
    }

    function renderFooter(container){
      container.innerHTML = footerActionsHtml();
      // In a setup's tray, Back on the first page returns to the setup (GP-207).
      container.querySelector('[data-back]')?.addEventListener('click',()=>{ captureVisibleDraft(); if (inline && stepsFor(state.path)[0]?.id === state.step) { void wizard?.back?.(); return; } go(prevStep()); });
      container.querySelector('[data-next]')?.addEventListener('click',handleNext);
      container.querySelector('[data-finish]')?.addEventListener('click',finishWizard);
      container.querySelector('[data-check]')?.addEventListener('click',checkVerification);
      container.querySelector('[data-resend]')?.addEventListener('click',resendVerification);
      container.querySelector('[data-pay-open]')?.addEventListener('click',()=>openPayment(null));
      container.querySelector('[data-pay-check]')?.addEventListener('click',()=>checkPayment(false));
    }

    function readVisibleFields(){
      const values = {};
      root()?.querySelectorAll('input[name],select[name]').forEach((field)=>{ values[field.name]=clean(field.value); });
      return values;
    }
    async function handleNext(){
      state.error='';
      if (state.step==='choose') { if (!state.path) { state.error='Choose how you want to add the domain.'; render(); return; } go('domain'); return; }
      if (state.step==='domain') {
        const values=readVisibleFields();
        if (state.path==='register') {
          if (!state.cart.length && !state.purchased.length) { state.error='Search for a domain and add it to your cart.'; render(); return; }
          if (!state.cart.length) { go('verify'); return; }
        } else {
          state.domain=clean(values.domain).toLowerCase();
          if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(state.domain)) { state.error='Enter a valid domain name.'; render(); return; }
          if (inline && state.path==='existing') {
            setBusy(true);
            try { const response=await window.DomainsAPI.connect(orgId,state.domain); state.registration=response.registration; setBusy(false); go('verify'); }
            catch(error) { setBusy(false,domainRequestError(error,'The domain could not be connected.')); }
            return;
          }
          if (state.path==='transfer') {
            state.authCode=values.auth_code;
            if (!state.authCode) { state.error='Enter the transfer authorization code.'; render(); return; }
            setBusy(true);
            try {
              const response=await window.DomainsAPI.quote(orgId,[state.domain],1,'transfer');
              state.quote=response.quote; state.item=response.quote?.items?.[0];
              if (!state.item?.available) throw new Error('A transfer price is not available for this domain.');
              setBusy(false); go('contact'); return;
            } catch(error) { setBusy(false,error?.message||'Could not price this transfer.'); return; }
          }
        }
        go(nextStep()); return;
      }
      if (state.step==='contact') {
        const values=readVisibleFields();
        state.contact={ ...state.contact, ...values };
        state.contact.country=clean(state.contact.country).toUpperCase();
        state.contact.email=clean(state.contact.email).toLowerCase();
        state.contact.phone=normalizeRegistrantPhone(state.contact.phone,state.contact.country);
        state.fieldErrors=validateContact(state.contact);
        if (Object.keys(state.fieldErrors).length) {
          const missing=Object.keys(state.fieldErrors).map((key)=>contactLabels[key]||key).join(', ');
          state.error=`Please correct the highlighted registrant fields: ${missing}. Your entries have been preserved.`;
          render();
          return;
        }
        go(nextStep()); return;
      }
      if (state.step==='checkout') {
        if (!state.cart.length && state.purchased.length) { go('verify'); return; }
        await pay();
        return;
      }
      if (state.step==='billing') { go('review'); return; }
      if (state.step==='review') {
        const attested=root()?.querySelector('[data-attest]')?.checked===true;
        if (!attested) { state.error='Confirm the authorization before continuing.'; render(); return; }
        setBusy(true);
        try {
          let response;
          if (state.path==='register') response=await window.DomainsAPI.register(orgId,{quote_id:state.quote.id,domain:state.domain,contact:state.contact,accept_price:String(state.item.price),attestation:true,allow_premium:state.item.premium===true});
          else if (state.path==='transfer') response=await window.DomainsAPI.transfer(orgId,{quote_id:state.quote.id,domain:state.domain,auth_code:state.authCode,contact:state.contact,accept_price:String(state.item.price),attestation:true,allow_premium:state.item.premium===true});
          else response=await window.DomainsAPI.connect(orgId,state.domain);
          state.registration=response.registration;
          setBusy(false); go('verify'); return;
        } catch(error) { setBusy(false,domainRequestError(error,'The domain request could not be completed.')); return; }
      }
      if (state.step==='verify') {
        const verified=state.registration?.verified_at||state.registration?.status==='ready_to_connect'||state.registration?.status==='active';
        if (!verified) { state.error='Complete verification before continuing.'; render(); return; }
        await loadResources();
        go('resources');
        return;
      }
      if (state.step==='resources') {
        const values=readVisibleFields();
        state.websiteName=clean(values.website_name||state.websiteName);
        state.defaultEmailLocalPart=clean(values.default_email_local_part||state.defaultEmailLocalPart).toLowerCase();
        if (!forEmail&&!state.websiteMode) { state.error='Choose an existing website or create a new one.'; render(); return; }
        if (!forEmail&&state.websiteMode==='create'&&!state.websiteName) { state.error='Enter a name for the new website.'; render(); return; }
        if (!/^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/.test(state.defaultEmailLocalPart)) {
          state.error='Enter a valid default email name using letters, numbers, periods, underscores, or hyphens.';
          render();
          return;
        }
        const website=forEmail?{mode:'none'}:state.websiteMode==='create'?{mode:'create',name:state.websiteName}:{mode:'existing',id:state.websiteMode.slice(9)};
        setBusy(true);
        try {
          const response=await window.DomainsAPI.attachResources(orgId,state.domain,{website,default_email_local_part:state.defaultEmailLocalPart});
          state.registration=response.registration;
          state.connectedWebsiteId=clean(response.website_id||response.registration?.website_id);
          setBusy(false);
          if (inline) { void wizard?.close?.({ reason:'done' }); return; }
          go('done');
        } catch(error) { setBusy(false,error?.message||'Could not connect the domain resources.'); }
      }
    }
    // FM-590: the cart is paid on Stripe's page (a new tab, so this workflow and a setup around it stay put); this
    // watches the checkout until the domains are registered. Stripe's return page (Settings › Domains) finishes it too.
    let payTimer=null;
    function cartTotal(){ return (state.cart.reduce((sum,item)=>sum+cents(item.price),0)/100).toFixed(2); }
    function stopWatching(){ if (payTimer) clearInterval(payTimer); payTimer=null; }
    function cartChanged(){
      // A new cart is a new payment.
      if (state.checkout && state.checkout.status==='open') { stopWatching(); state.checkout=null; }
      if (state.checkout?.status==='fulfilled' || state.checkout?.status==='expired') state.checkout=null;
      state.error=''; render();
    }
    function purchasedLine(){
      const names=state.purchased.join(', ');
      return `Payment received. ${names} ${state.purchased.length===1?'is':'are'} yours, with privacy on and renewing every year.${state.refusedNote?` ${state.refusedNote}`:''}`;
    }
    function openPayment(tab){
      const url=clean(state.checkout?.url);
      if (!url) return;
      if (tab && !tab.closed) { try { tab.location.href=url; return; } catch(_error) {} }
      // A blocked tab (or the phone app) pays in this page; Stripe brings it back to Settings › Domains.
      if (!window.open(url,'_blank')) window.location.assign(url);
    }
    async function pay(){
      const attested=root()?.querySelector('[data-attest]')?.checked===true;
      if (!attested) { state.error='Confirm the authorization before paying.'; render(); return; }
      state.attested=true;
      if (state.checkout?.status==='open') { openPayment(null); watchPayment(); return; }
      // Opened now, while the click still allows a new tab; it is pointed at Stripe once the checkout exists.
      let tab=null;
      try { tab=window.open('','_blank'); } catch(_error) {}
      setBusy(true);
      try {
        const response=await window.DomainsAPI.checkout(orgId,{
          items:state.cart.map((item)=>({quote_id:item.quote_id,domain:item.domain})),
          contact:state.contact,
          accept_total:cartTotal(),
          attestation:true,
          allow_premium:state.cart.some((item)=>item.premium===true)
        });
        state.checkout=response.checkout;
        setBusy(false);
        openPayment(tab);
        watchPayment();
      } catch(error) {
        try { tab?.close(); } catch(_error) {}
        setBusy(false,domainRequestError(error,'Could not start the payment.'));
      }
    }
    function watchPayment(){ stopWatching(); payTimer=setInterval(()=>{ void checkPayment(true); },4000); }
    async function checkPayment(quiet){
      if (!state.checkout?.id) return;
      const before=state.checkout.status;
      try {
        const response=await window.DomainsAPI.refreshCheckout(orgId,state.checkout.id);
        state.checkout=response.checkout;
      } catch(error) {
        if (!quiet) { state.error=domainRequestError(error,'Could not check the payment.'); render(); }
        return;
      }
      const status=state.checkout.status;
      if (status==='fulfilled') { await finishPurchase(); return; }
      if (status==='expired') { stopWatching(); state.checkout=null; state.error='The payment page expired before anything was paid. Pay again to continue.'; render(); return; }
      if (!quiet) { state.error=status==='open'?'No payment yet. Finish paying on the Stripe page.':''; render(); }
      else if (status!==before && state.step==='checkout') render();
    }
    async function finishPurchase(){
      stopWatching();
      const items=Array.isArray(state.checkout?.items)?state.checkout.items:[];
      const bought=items.filter((item)=>item.status==='registered').map((item)=>item.domain);
      const refused=items.filter((item)=>item.status!=='registered').map((item)=>item.domain);
      state.refusedNote=refused.length?`${refused.join(', ')} could not be registered and ${refused.length===1?'was':'were'} refunded.`:'';
      state.purchased=[...new Set([...state.purchased,...bought])];
      state.cart=[];
      if (!bought.length) { state.error=state.refusedNote||'The domains could not be registered.'; render(); return; }
      state.domain=bought[0];
      const list=await window.DomainsAPI.list(orgId).catch(()=>({domains:[]}));
      state.registration=(Array.isArray(list?.domains)?list.domains:[]).find((entry)=>clean(entry.domain)===state.domain)||null;
      state.error='';
      go('verify');
    }
    async function checkVerification(){
      setBusy(true);
      try {
        const response=await window.DomainsAPI.checkVerification(orgId,state.domain);
        state.registration=response.registration;
        if (state.registration?.verified_at||state.registration?.status==='ready_to_connect'||state.registration?.status==='active') {
          await loadResources();
        }
        setBusy(false);
      } catch(error) { setBusy(false,error?.message||'Could not check verification.'); }
    }
    async function resendVerification(){
      setBusy(true);
      try { const response=await window.DomainsAPI.resendVerification(orgId,state.domain); state.registration=response.registration; setBusy(false); state.error='Verification reminder sent.'; render(); }
      catch(error) { setBusy(false,error?.message||'Could not send the verification reminder.'); }
    }
    async function loadResources(){
      if (forEmail) return;
      try {
        const sites=await (window.WebsitesAPI?.sites?.list?.(orgId).catch(()=>({sites:[]}))||{sites:[]});
        state.sites=Array.isArray(sites?.sites)?sites.sites:[];
        const available=state.sites.filter((site)=>clean(site.site_kind)!=='customer_portal'&&clean(site.status)!=='archived');
        if (!state.websiteMode) {
          const main=available.find((site)=>clean(site.name).toLowerCase()==='main website')||available[0];
          state.websiteMode=main?`existing:${main.id}`:'create';
        }
      } catch(_error) {}
    }
    async function finishWizard(){
      if (forEmail) { close(); return; }
      const websiteId=clean(state.connectedWebsiteId||state.registration?.website_id);
      if (!websiteId) {
        state.error='The website connection is missing. Go back to Website & email and select or create a website before opening Web Editor.';
        state.visitedSteps.add('resources');
        render();
        return;
      }
      const navigation=window.Portal?.navigation;
      if (!navigation?.push || !navigation?.applyCurrent) {
        state.error='Websites could not be opened. Refresh the portal and try again.';
        render();
        return;
      }
      navigation.push(
        { tab:'documents_studio', sub:'', workflow:'', workflow_step:'', studioSection:'websites', webSite:websiteId, webPage:'', webView:'', webDomains:'' },
        { source:'domain-onboarding-open-website', ownedKeys:['tab','studioSection','webSite'] }
      );
      await navigation.applyCurrent({ source:'domain-onboarding-open-website', force:true });
      wizard?.close?.({ fromRoute:true });
    }
    loadResources();
    wizard = window.FirstMateSetupWizard.open({
      id:'domain-onboarding',
      workflowKey:forEmail?'':'domain_onboarding',
      title:forEmail?'Email domain':(globalThis.PlatformLanguage?.text("settings","m_7e6427ce4061f4","Domains & Hosting") ?? "Domains & Hosting"),
      icon:'fa-globe',
      ...(inline ? { container:inline.container, backOut:true, ...(inline.footer ? { footer:inline.footer } : {}) } : {}),
      initialStepId:state.step,
      state,
      steps:() => stepsFor(state.path).map((entry) => ({
        id:entry.id,
        label:entry.label,
        render:(container) => renderStep(container),
        renderFooter:(container) => renderFooter(container),
        status:() => stepStatus(entry.id)
      })),
      subtitle:() => { const [title, subtitle] = headerCopy(); return `${title} · ${subtitle}`; },
      railNote:() => `${orderTestMode?`<span class="dm-test-indicator"><i class="fas fa-flask"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_1fbbd370250cd9"," Test mode") ?? " Test mode")}</span><br>`:''}Private registration, renewal protection, and domain lock are enabled where supported.`,
      stepNavigable:(stepId) => state.visitedSteps.has(stepId),
      canClose:(reason) => reason === 'button' || reason === 'route' || !state.busy,
      onBeforeStep:() => { if (root()) captureVisibleDraft(); },
      onStepChange:(stepId) => {
        state.error = '';
        if (stepId !== 'contact') state.fieldErrors = {};
        state.step = stepId;
        state.visitedSteps.add(stepId);
        inline?.onStep?.();
      },
      writeRoute:(patch, routeOptions) => {
        if (forEmail) return;
        if (options.writeRoute) { options.writeRoute(patch, routeOptions); return; }
        window.Portal?.navigation?.write?.({ tab:'company_settings', sub:'domains', ...patch }, { ...routeOptions, ownedKeys:['tab','sub','workflow','workflow_step'] });
      },
      closeRoute:forEmail?() => {}:options.closeRoute,
      onClose:(info) => { stopWatching(); options.onClose?.({ domain:state.domain, registration:state.registration, reason:clean(info?.reason) }); }
    });
    inline?.onOpen?.(wizard);
    return { close };
  }

  /**
   * The domain workflow for a company's email address (the Communications setup, FM-513): connect a domain the company
   * owns ('existing') or buy one ('register'), then choose its address; no website. Picks up a domain already started.
   * Resolves { domain, registration, reason } when it closes. GP-207: with `container` it is drawn there as more pages of
   * a setup (`setTitle(text)` names each, `onStep()` follows each change, `onOpen(controller)` hands over its back(),
   * depth() and close()); Back on its first page closes it with reason 'back', and saving the address with 'done'.
   */
  async function openForEmail(options = {}){
    ensureCss();
    const orgId = clean(options.orgId);
    const path = options.path === 'register' ? 'register' : 'existing';
    const [config, list, registrantDefaults] = await Promise.all([
      window.DomainsAPI.config(),
      window.DomainsAPI.list(orgId).catch(() => ({ domains:[] })),
      path === 'register' ? loadRegistrantDefaults(orgId) : {}
    ]);
    const registration = (Array.isArray(list?.domains) ? list.domains : []).find((entry) => clean(entry.domain) === clean(options.domain).toLowerCase()) || null;
    const verified = !!(registration?.verified_at || ['ready_to_connect','active'].includes(clean(registration?.status)));
    const resumePath = registration ? (clean(registration.acquisition_type) === 'existing' ? 'existing' : clean(registration.acquisition_type) === 'transfer' ? 'transfer' : 'register') : path;
    const inline = options.container instanceof Element ? { container:options.container, setTitle:options.setTitle, onStep:options.onStep, onOpen:options.onOpen, footer:options.footer instanceof Element ? options.footer : null } : null;
    return new Promise((resolve) => openWizard({ orgId, config:config || {}, registrantDefaults, purpose:'email', domain:registration?.domain || '', registration, inline, onClose:resolve }, resumePath, registration ? (verified ? 'resources' : 'verify') : ''));
  }

  async function legacyMount(options = {}){
    ensureCss();
    const pane=options.pane;
    const orgId=clean(options.orgId);
    if (!pane||!orgId) return;
    pane.innerHTML=`<div class="dm-card"><p class="dm-note"><i class="fas fa-circle-notch fa-spin"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_27be9dd638fd07"," Loading domains…") ?? " Loading domains…")}</p></div>`;
    try {
      const [configResult,listResult,registrantDefaults]=await Promise.all([
        window.DomainsAPI.config(),
        window.DomainsAPI.list(orgId),
        loadRegistrantDefaults(orgId, options.registrantDefaults)
      ]);
      const config=configResult||{};
      const domains=Array.isArray(listResult?.domains)?listResult.domains:[];
      pane.innerHTML=`<div class="dm-page"><div class="dm-hero"><div><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_7e6427ce4061f4","Domains & Hosting") ?? "Domains & Hosting")}</h3><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_b220ed6c45c214","Register, transfer, or connect domains, then attach them to a FirstMate website and default email address.") ?? "Register, transfer, or connect domains, then attach them to a FirstMate website and default email address.")}</p></div><button class="dm-btn primary" data-new-domain><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_36735857529693"," Add domain") ?? " Add domain")}</button></div>
        ${String(config.configured&&config.encryption_configured?'':`<div class="dm-callout warn"><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_310a794dc5d358","Domain purchasing is not configured.") ?? "Domain purchasing is not configured.")}</strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_0c9c4c4df16b0c"," Existing-domain connections remain available, but registration and transfer require server credentials and encryption.") ?? " Existing-domain connections remain available, but registration and transfer require server credentials and encryption.")}</div>`)}
        <section class="dm-card"><div class="dm-card-head"><div><h4>${(globalThis.PlatformLanguage?.htmlText("settings","m_7e3507920a3b24","Your domains") ?? "Your domains")}</h4><p class="dm-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_2704e3a346d938","Verification and website connection status update here.") ?? "Verification and website connection status update here.")}</p></div></div><div class="dm-owned">${String(domains.length?domains.map((domain)=>`<div class="dm-owned-row"><div><strong>${esc(domain.domain||'')}</strong><p class="dm-note">${esc(domain.simulated?'Simulated domain':domain.acquisition_type==='existing'?'Connected domain':domain.acquisition_type==='transfer'?'Domain transfer':'Registered domain')}${domain.website_id?' · Website connected':''}</p></div><span class="dm-badge ${esc(domain.status||'')}">${esc(clean(domain.status||'pending').replace(/_/g,' '))}</span></div>`).join(''):`<p class="dm-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_6e11ef5cf54adb","No domains have been added yet.") ?? "No domains have been added yet.")}</p>`)}</div></section></div>`;
      let wizard=null;
      const launch=(path='',step='')=>{ if (wizard||document.querySelector('[data-fm-wizard="domain-onboarding"]')) return; wizard=openWizard({...options,orgId,config,registrantDefaults,onComplete:async()=>{wizard=null;await mount(options);}},path,step); };
      pane.querySelector('[data-new-domain]')?.addEventListener('click',()=>launch());
      if (clean(options.route?.workflow)==='domain_onboarding') launch(clean(options.path||''),clean(options.route?.workflow_step||''));
    } catch(error) {
      pane.innerHTML=`<div class="dm-callout danger">${esc(error?.message||'Could not load Domains & Hosting.')}</div>`;
    }
  }

  async function mount(options = {}){
    ensureCss();
    const pane=options.pane;
    const orgId=clean(options.orgId);
    if(!pane||!orgId)return;
    pane.innerHTML=`<div class="dm-card"><p class="dm-note"><i class="fas fa-circle-notch fa-spin"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_a80f8f278ef5a0"," Loading domains...") ?? " Loading domains...")}</p></div>`;
    try{
      const [configResult,listResult,registrantDefaults]=await Promise.all([
        window.DomainsAPI.config(),
        window.DomainsAPI.list(orgId),
        loadRegistrantDefaults(orgId,options.registrantDefaults)
      ]);
      const config=configResult||{};
      let domains=Array.isArray(listResult?.domains)?listResult.domains:[];
      let selectedDomain='';
      let message='';
      let busy=false;
      let wizard=null;
      const typeLabel=(domain)=>domain.simulated?'Simulated domain':domain.acquisition_type==='existing'?'Connected at another registrar':domain.acquisition_type==='transfer'?'Transferred domain':'Registered domain';
      const dateLabel=(value)=>{
        const timestamp=Date.parse(clean(value));
        return Number.isFinite(timestamp)?new Date(timestamp).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'}):'Not available';
      };
      // FM-590: a bought domain renews through its yearly subscription.
      const renewalLabel=(domain)=>{
        const subscription=obj(domain.subscription);
        if(domain.billing_status==='past_due')return 'Renewal payment failed. Update the card to keep this domain.';
        if(domain.auto_renew===false||domain.billing_status==='renewal_ended')return `Renewal off. Expires ${dateLabel(domain.expires_at)}`;
        return `Renews ${dateLabel(subscription.renews_at)} · ${money(domain.renewal_price||domain.price)} / year`;
      };
      const confirmAction=async(text,title,okLabel)=>{
        if(window.PlatformUI?.confirm)return !!(await window.PlatformUI.confirm(text,{title,okLabel,danger:true}));
        if(window.Portal?.ui?.confirm)return !!(await window.Portal.ui.confirm(text));
        return window.confirm(text);
      };
      const launch=(path='',step='')=>{
        if(wizard||document.querySelector('[data-fm-wizard="domain-onboarding"]'))return;
        wizard=openWizard({...options,orgId,config,registrantDefaults,onComplete:async()=>{wizard=null;await mount(options);}},path,step);
      };
      const replaceDomain=(updated)=>{
        domains=domains.map((domain)=>clean(domain.domain)===clean(updated.domain)?{...domain,...updated,website:updated.website===undefined?domain.website:updated.website}:domain);
      };
      const reload=async()=>{
        const result=await window.DomainsAPI.list(orgId);
        domains=Array.isArray(result?.domains)?result.domains:[];
      };
      const domainCard=(domain)=>`<article class="dm-owned-row">
        <div class="dm-domain-card-head"><div class="dm-domain-card-title"><strong>${String(esc(domain.domain||''))}</strong><p class="dm-note">${String(esc(typeLabel(domain)))}</p></div><span class="dm-badge ${String(esc(domain.status||''))}">${String(esc(clean(domain.status||'pending').replace(/_/g,' ')))}</span></div>
        <div class="dm-domain-meta">
          <span><i class="fas fa-window-maximize"></i><b>${String(esc(domain.website?.name||'No website connected'))}</b></span>
          <span><i class="fas fa-envelope"></i><b>${String(esc(domain.default_email||'Email not configured'))}</b></span>
          <span><i class="fas fa-calendar"></i><b>${String(esc(domain.expires_at?`Expires ${dateLabel(domain.expires_at)}`:'Expiration unavailable'))}</b></span>
          ${domain.subscription?`<span data-domain-renewal><i class="fas fa-rotate"></i><b>${esc(renewalLabel(domain))}</b></span>`:''}
        </div>
        <div class="dm-card-actions"><button class="dm-btn" data-manage-domain="${String(esc(domain.domain))}"><i class="fas fa-sliders"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_773cb43b56c274"," Manage") ?? " Manage")}</button></div>
      </article>`;
      // Inside a card (Templates › Settings): one line per domain, whole row opens it, and Add domain last. No headings:
      // the card names the section.
      const dt=(key,fallback,vars)=>globalThis.PlatformLanguage?.text("settings",key,fallback,vars)??fallback;
      const compactRow=(domain)=>{
        const facts=[domain.website?.name||dt('dm_no_website','No website'),domain.expires_at?dt('dm_expires','Expires {date}',{date:dateLabel(domain.expires_at)}):''].filter(Boolean).join(' · ');
        return `<button type="button" class="dm-row" data-manage-domain="${esc(domain.domain)}"><i class="fas fa-globe" aria-hidden="true"></i><span class="dm-row-main"><strong>${esc(domain.domain||'')}</strong><small>${esc(facts)}</small></span><span class="dm-badge ${esc(domain.status||'')}">${esc(clean(domain.status||'pending').replace(/_/g,' '))}</span><i class="fas fa-chevron-right dm-row-go" aria-hidden="true"></i></button>`;
      };
      const compactHtml=()=>`<div class="dm-page dm-compact">
        ${config.configured&&config.encryption_configured?'':`<div class="dm-callout warn">${esc(dt('dm_connect_only','Only domains you already own can be connected here right now.'))}</div>`}
        ${message?`<div class="dm-callout" data-domains-message>${esc(message)}</div>`:''}
        <div class="dm-rows">${domains.map(compactRow).join('')}<button type="button" class="dm-row dm-row-add" data-new-domain><i class="fas fa-plus" aria-hidden="true"></i><span class="dm-row-main"><strong>${esc(dt('dm_add_domain','Add domain'))}</strong></span></button></div>
      </div>`;
      const listHtml=()=>options.compact?compactHtml():`<div class="dm-page">
        ${String(options.embedded?'':`<div class="dm-hero"><div><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_7e6427ce4061f4","Domains & Hosting") ?? "Domains & Hosting")}</h3><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_b220ed6c45c214","Register, transfer, or connect domains, then attach them to a FirstMate website and default email address.") ?? "Register, transfer, or connect domains, then attach them to a FirstMate website and default email address.")}</p></div><button class="dm-btn primary" data-new-domain><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_36735857529693"," Add domain") ?? " Add domain")}</button></div>`)}
        ${String(options.embedded?`<div class="dm-card-head"><div><h4>${(globalThis.PlatformLanguage?.htmlText("settings","m_7e3507920a3b24","Your domains") ?? "Your domains")}</h4><p class="dm-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_46f4295156601c","Manage website routing, renewal protection, nameservers, privacy, and transfers.") ?? "Manage website routing, renewal protection, nameservers, privacy, and transfers.")}</p></div><button class="dm-btn primary" data-new-domain><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_36735857529693"," Add domain") ?? " Add domain")}</button></div>`:'')}
        ${String(config.configured&&config.encryption_configured?'':`<div class="dm-callout warn"><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_310a794dc5d358","Domain purchasing is not configured.") ?? "Domain purchasing is not configured.")}</strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_0c9c4c4df16b0c"," Existing-domain connections remain available, but registration and transfer require server credentials and encryption.") ?? " Existing-domain connections remain available, but registration and transfer require server credentials and encryption.")}</div>`)}
        ${message&&!selectedDomain?`<div class="dm-callout" data-domains-message>${esc(message)}</div>`:''}
        <section class="dm-card"><div class="dm-card-head"><div><h4>${String(options.embedded?'Domain portfolio':'Your domains')}</h4><p class="dm-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_1e4516f36d3029","Each card shows the website currently served on that domain.") ?? "Each card shows the website currently served on that domain.")}</p></div></div>
          <div class="dm-owned">${String(domains.length?domains.map(domainCard).join(''):`<p class="dm-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_6e11ef5cf54adb","No domains have been added yet.") ?? "No domains have been added yet.")}</p>`)}</div>
        </section></div>`;
      // FM-516: the records a domain needs for FirstMate email, what the last check found, and a check button.
      const emailStatusLabel=(domain)=>({active:'Active',records_pending:'Waiting for records',cloudflare_onboarding_pending:'Setting up'})[clean(domain.email_configuration_status)]||'Pending setup';
      const recordStatusLabel={found:'Found',missing:'Missing',conflict:'Conflict'};
      const emailRecordsHtml=(domain)=>{
        if(!clean(domain.default_email))return '';
        const check=obj(domain.email_records_check);
        const checked=new Map((Array.isArray(check.records)?check.records:[]).map((record)=>[clean(record.key),record]));
        const records=Array.isArray(domain.email_records)?domain.email_records:[];
        const nameservers=Array.isArray(domain.nameservers)?domain.nameservers.map(clean).filter(Boolean):[];
        const external=domain.acquisition_type==='existing';
        const active=domain.email_configuration_status==='active';
        const nsCheck=obj(check.nameservers);
        const badge=(status)=>status?`<span class="dm-badge ${esc(status)}">${esc(recordStatusLabel[status]||status)}</span>`:`<span class="dm-badge">Not checked</span>`;
        const value=(record)=>clean(record.content)?`<code>${esc(record.content)}</code>`:'<span class="dm-note">Issued by Cloudflare when sending is set up</span>';
        const rows=records.map((record)=>{
          const result=obj(checked.get(clean(record.key)));
          const found=Array.isArray(result.found)&&result.status==='conflict'?`<div class="dm-note">Also found: ${esc(result.found.join(', '))}</div>`:'';
          return `<tr data-email-record="${esc(record.key)}"><td>${esc(record.type)}</td><td><code>${esc(record.name)}</code></td><td>${value(record)}${found}</td><td>${esc(record.priority??'')}</td><td>${badge(clean(result.status))}</td></tr>`;
        }).join('');
        const lead=active
          ?`Email on this domain is active: mail is sent from ${esc(domain.default_email)}.`
          :external&&nameservers.length
            ?'At the registrar where this domain is registered, change its nameservers to the two below. FirstMate then serves these records for you.'
            :external
              ?'Add these records with the DNS provider for this domain, then check them. Until they are found, mail is sent from your FirstMate Mail address.'
              :'FirstMate adds these records for you. Until they are found, mail is sent from your FirstMate Mail address.';
        const nsList=external&&nameservers.length?`<div class="dm-setting-row"><div class="dm-setting-copy"><strong>Nameservers</strong><ul class="dm-records-ns">${nameservers.map((name)=>`<li><code>${esc(name)}</code></li>`).join('')}</ul></div>${badge(clean(nsCheck.status))}</div>`:'';
        const checkedAt=Date.parse(clean(check.checked_at));
        return `<section class="dm-manage-card dm-records-card" data-email-records><h4><i class="fas fa-envelope-open-text"></i> Email records</h4>
          <p class="dm-note">${lead}${active?'':' DNS changes can take up to a day to appear.'}</p>
          ${external&&!active?emailRecordsHelpHtml(domain,nameservers.length>0):''}
          ${nsList}
          <table class="dm-records"><thead><tr><th class="dm-col-type">Type</th><th>Name</th><th>Value</th><th class="dm-col-pri">Priority</th><th class="dm-col-status">Status</th></tr></thead><tbody>${rows||'<tr><td colspan="5" class="dm-note">The records appear once this domain\'s email address is set up.</td></tr>'}</tbody></table>
          <div class="dm-card-actions"><button class="dm-btn primary" data-check-email-records ${busy?'disabled':''}><i class="fas fa-rotate"></i> Check records</button>${Number.isFinite(checkedAt)?`<span class="dm-note">Last checked ${esc(new Date(checkedAt).toLocaleString())}</span>`:''}</div>
        </section>`;
      };
      const detailHtml=(domain)=>{
        const external=domain.acquisition_type==='existing';
        const nameservers=Array.isArray(domain.nameservers)?domain.nameservers.join('\n'):'';
        return `<div class="dm-page">
          <div class="dm-hero"><div class="dm-detail-heading"><button class="dm-detail-back" data-domain-back aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_993cffffd61784","Back to all domains") ?? "Back to all domains")}" title="${(globalThis.PlatformLanguage?.htmlText("settings","m_993cffffd61784","Back to all domains") ?? "Back to all domains")}"><i class="fas fa-arrow-left"></i></button><div><h3>${String(esc(domain.domain))}</h3><p>${((v1,v2) => globalThis.PlatformLanguage?.htmlText("settings","m_bfcaea81bcc4ed",`${v1} &middot; ${v2}`,{v1,v2}) ?? `${v1} &middot; ${v2}`)(esc(typeLabel(domain)),esc(clean(domain.status||'pending').replace(/_/g,' ')))}</p></div></div>${String(domain.website_id?`<button class="dm-btn" data-open-website="${esc(domain.website_id)}"><i class="fas fa-arrow-up-right-from-square"></i>${((v1) => globalThis.PlatformLanguage?.htmlText("settings","m_5280d67fd63d3b",` Open ${v1}`,{v1}) ?? ` Open ${v1}`)(esc(domain.website?.name||'website'))}</button>`:'')}</div>
          ${String(message?`<div class="dm-callout" role="status"><i class="fas fa-circle-info"></i> ${esc(message)}</div>`:'')}
          ${String(busy?`<div class="dm-callout"><i class="fas fa-circle-notch fa-spin"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_45b749fc916282"," Saving domain changes...") ?? " Saving domain changes...")}</div>`:'')}
          <div class="dm-manage-grid">
            <section class="dm-manage-card"><h4><i class="fas fa-window-maximize"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_341b4942338454"," Website & email") ?? " Website & email")}</h4>
              <div class="dm-setting-row"><div class="dm-setting-copy"><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_902cd6598c5257","Connected website") ?? "Connected website")}</strong><p>${String(esc(domain.website?.name||'No website connected'))}</p></div>${String(domain.website_id?`<button class="dm-btn" data-open-website="${esc(domain.website_id)}">${(globalThis.PlatformLanguage?.htmlText("settings","m_c25cc66b28cc9d","Open") ?? "Open")}</button>`:`<span class="dm-badge">${(globalThis.PlatformLanguage?.htmlText("settings","m_cd62fc8a4b19b2","Not connected") ?? "Not connected")}</span>`)}</div>
              <div class="dm-setting-row"><div class="dm-setting-copy"><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_715488f4d0b6d4","Default email address") ?? "Default email address")}</strong><p>${String(esc(domain.default_email||'Not configured'))}</p></div><span class="dm-badge ${String(domain.email_configuration_status==='active'?'active':'')}">${String(esc(emailStatusLabel(domain)))}</span></div>
            </section>
${String(emailRecordsHtml(domain))}
            <section class="dm-manage-card"><h4><i class="fas fa-shield-alt"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_12ca16778536e1"," Protection & renewal") ?? " Protection & renewal")}</h4>
              <div class="dm-setting-row"><div class="dm-setting-copy"><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_4d5a168f5fd12e","Domain privacy") ?? "Domain privacy")}</strong><p>${String(external?'Managed at the current registrar.':'Registrant information stays private where supported.')}</p></div><button class="dm-switch on" disabled aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_d391c915a7335b","Domain privacy enabled") ?? "Domain privacy enabled")}"></button></div>
              <div class="dm-setting-row"><div class="dm-setting-copy"><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_7acab65048e339","Auto-renew") ?? "Auto-renew")}</strong><p>${String(external?'Managed at the current registrar.':domain.subscription?esc(renewalLabel(domain)):'Renew automatically before expiration.')}</p></div><button class="dm-switch ${String(domain.auto_renew!==false?'on':'')}" data-domain-toggle="auto_renew" ${String(external||busy?'disabled':'')}></button></div>
              <div class="dm-setting-row"><div class="dm-setting-copy"><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_eb664d5a225fc1","Registrar lock") ?? "Registrar lock")}</strong><p>${String(external?'Managed at the current registrar.':'Blocks unauthorized transfers and registry changes.')}</p></div><button class="dm-switch ${String(domain.locked!==false?'on':'')}" data-domain-toggle="locked" ${String(external||busy?'disabled':'')}></button></div>
            </section>
            <section class="dm-manage-card"><h4><i class="fas fa-network-wired"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_f7e82cb670723d"," DNS & nameservers") ?? " DNS & nameservers")}</h4>
              <p class="dm-note">${String(external?'Update these with the registrar where this domain is registered.':'Assign two or more authoritative nameservers. DNS record editing will appear here when the Cloudflare API connection is authorized.')}</p>
              <textarea class="dm-textarea" data-domain-nameservers placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_7646ae24b6c57c","abby.ns.cloudflare.com&#10;mark.ns.cloudflare.com") ?? "abby.ns.cloudflare.com&#10;mark.ns.cloudflare.com")}" ${String(external||busy?'disabled':'')}>${String(esc(nameservers))}</textarea>
              <div class="dm-card-actions"><button class="dm-btn primary" data-save-nameservers ${String(external||busy?'disabled':'')}><i class="fas fa-floppy-disk"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_bba93a61b42863"," Save nameservers") ?? " Save nameservers")}</button></div>
            </section>
            <section class="dm-manage-card"><h4><i class="fas fa-address-card"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_62d1668cdfb9ec"," Registration") ?? " Registration")}</h4>
              <div class="dm-setting-row"><div class="dm-setting-copy"><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_95af41e20221e6","Expiration") ?? "Expiration")}</strong><p>${String(esc(dateLabel(domain.expires_at)))}</p></div></div>
              <div class="dm-setting-row"><div class="dm-setting-copy"><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_78ef82dff0cf42","Registrant contact") ?? "Registrant contact")}</strong><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_c3d10b3fb197a6","Protected from the public directory. Contact changes require registry verification.") ?? "Protected from the public directory. Contact changes require registry verification.")}</p></div></div>
            </section>
            <section class="dm-manage-card dm-danger-zone"><h4><i class="fas fa-arrow-right-arrow-left"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_0aa7532fd241c1"," Domain actions") ?? " Domain actions")}</h4>
              <p class="dm-note">${String(external?'Disconnecting removes the website assignment from FirstMate; it does not cancel the domain.':'Transfer out unlocks the domain and sends its authorization code to the private registrant contact. It does not cancel the domain.')}</p>
              <div class="dm-card-actions">${String(external?'':`<button class="dm-btn" data-transfer-out ${busy?'disabled':''}><i class="fas fa-paper-plane"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_e0769df0810a0d"," Transfer out") ?? " Transfer out")}</button>`)}<button class="dm-btn danger" data-disconnect ${String(busy?'disabled':'')}><i class="fas fa-link-slash"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_8a064cc0e8391e"," Disconnect from FirstMate") ?? " Disconnect from FirstMate")}</button></div>
            </section>
          </div></div>`;
      };
      // FM-590: Stripe's payment page returns here with its checkout; finish it (register the domains) and say so.
      const finishReturnedCheckout=async()=>{
        const url=new URL(window.location.href);
        const checkoutId=clean(url.searchParams.get('domain_checkout'));
        if(!checkoutId)return;
        const cancelled=url.searchParams.get('domain_checkout_cancelled')==='1';
        url.searchParams.delete('domain_checkout');url.searchParams.delete('domain_checkout_cancelled');
        try{window.history.replaceState(window.history.state,'',url.toString());}catch(_error){}
        message='Checking your payment…';render();
        try{
          const checkout=obj((await window.DomainsAPI.refreshCheckout(orgId,checkoutId))?.checkout);
          const bought=(Array.isArray(checkout.items)?checkout.items:[]).filter((item)=>item.status==='registered').map((item)=>item.domain);
          if(checkout.status==='fulfilled'&&bought.length){await reload();message=`Payment received. ${bought.join(', ')} ${bought.length===1?'is':'are'} yours, renewing every year. Open a domain to finish setting it up.`;}
          else if(checkout.status==='fulfilled')message='The payment was refunded: the registry would not register these domains.';
          else if(checkout.status==='open')message=cancelled?'Payment cancelled. Nothing was charged.':'The payment hasn’t gone through yet. Check again in a moment.';
          else if(checkout.status==='expired')message='The payment page expired. Nothing was charged.';
          else message='Payment received. Registering your domains…';
        }catch(error){message=error?.message||'Could not check the payment.';}
        render();
      };
      const render=()=>{
        const domain=domains.find((entry)=>clean(entry.domain)===selectedDomain);
        pane.innerHTML=domain?detailHtml(domain):listHtml();
        pane.querySelector('[data-new-domain]')?.addEventListener('click',()=>launch());
        pane.querySelectorAll('[data-manage-domain]').forEach((button)=>button.addEventListener('click',()=>{selectedDomain=clean(button.dataset.manageDomain);message='';render();}));
        pane.querySelector('[data-domain-back]')?.addEventListener('click',()=>{selectedDomain='';message='';render();});
        pane.querySelectorAll('[data-open-website]').forEach((button)=>button.addEventListener('click',()=>{
          const websiteId=clean(button.dataset.openWebsite);
          if(options.onOpenWebsite)options.onOpenWebsite(websiteId);
          else window.Portal?.navigation?.navigate?.({tab:'documents_studio',studioSection:'websites',webSite:websiteId,webPage:'',webDomains:''},{source:'domains-open-website',ownedKeys:['tab','studioSection','webSite']});
        }));
        pane.querySelectorAll('[data-domain-toggle]').forEach((button)=>button.addEventListener('click',async()=>{
          const domain=domains.find((entry)=>clean(entry.domain)===selectedDomain);
          if(!domain||busy)return;
          const key=clean(button.dataset.domainToggle);
          const next=domain[key]===false;
          if(key==='locked'&&!next&&!await confirmAction('Unlocking the domain makes it eligible for transfer. Continue?','Unlock domain','Unlock'))return;
          busy=true;message='';render();
          try{const response=await window.DomainsAPI.updateManagement(orgId,selectedDomain,{[key]:next});replaceDomain(response.registration);}
          catch(error){message=error?.message||'Could not update the domain.';}
          busy=false;render();
        }));
        pane.querySelector('[data-check-email-records]')?.addEventListener('click',async()=>{
          busy=true;message='';render();
          try{
            const response=await window.DomainsAPI.checkEmailRecords(orgId,selectedDomain);
            replaceDomain(response.registration);
            const waiting=(Array.isArray(response.records)?response.records:[]).filter((record)=>record.status!=='found').length+(response.nameservers?.status==='missing'?1:0);
            message=response.ready?`Email on ${selectedDomain} is active. Mail is now sent from ${clean(response.registration?.default_email)}.`:`${waiting} ${waiting===1?'record is':'records are'} not there yet. Mail keeps going out from FirstMate Mail until they are.`;
          }catch(error){message=error?.message||'Could not check the email records.';}
          busy=false;render();
        });
        pane.querySelector('[data-save-nameservers]')?.addEventListener('click',async()=>{
          const nameservers=clean(pane.querySelector('[data-domain-nameservers]')?.value).split(/\s+/).map(clean).filter(Boolean);
          if(nameservers.length<2){message='Enter at least two valid nameserver hostnames.';render();return;}
          busy=true;message='';render();
          try{const response=await window.DomainsAPI.updateManagement(orgId,selectedDomain,{nameservers});replaceDomain(response.registration);}
          catch(error){message=error?.message||'Could not update the nameservers.';}
          busy=false;render();
        });
        pane.querySelector('[data-transfer-out]')?.addEventListener('click',async()=>{
          if(!await confirmAction('FirstMate will unlock this domain and send the transfer authorization code to its private registrant contact. Continue?','Transfer domain out','Send authorization code'))return;
          busy=true;message='';render();
          try{const response=await window.DomainsAPI.requestTransferOut(orgId,selectedDomain);replaceDomain(response.registration);message=config.order_test_mode?'Test mode: the unlock and transfer email were simulated.':'The authorization code was sent to the registrant contact.';}
          catch(error){message=error?.message||'Could not prepare the domain transfer.';}
          busy=false;render();
        });
        pane.querySelector('[data-disconnect]')?.addEventListener('click',async()=>{
          if(!await confirmAction('Disconnect this domain from FirstMate? The registration itself will not be canceled.','Disconnect domain','Disconnect'))return;
          busy=true;message='';render();
          try{await window.DomainsAPI.disconnect(orgId,selectedDomain);await reload();selectedDomain='';}
          catch(error){message=error?.message||'Could not disconnect the domain.';}
          busy=false;render();
        });
      };
      render();
      if(clean(options.route?.workflow)==='domain_onboarding')launch(clean(options.path||''),clean(options.route?.workflow_step||''));
      void finishReturnedCheckout();
      return{refresh:reload,open:launch};
    }catch(error){
      pane.innerHTML=`<div class="dm-callout danger">${esc(error?.message||'Could not load Domains & Hosting.')}</div>`;
    }
  }

  window.FirstMateDomainsSettings={ mount, open:openWizard, openForEmail, inline:true };
})();
