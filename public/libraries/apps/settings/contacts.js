/* public/libraries/apps/settings/contacts.js
 * Contacts settings: mass contact import (vCard / CSV), import history, and contact settings (tags and preferences).
 * Mounted by company settings and the contacts app as window.FirstMateContactsSettings.mount(host, options).
 * options.tabsHost: render the Import / History / Settings tabs there instead of above the page, styled by
 * options.tabsStyle: 'bottom' (a phone sheet's bottom bar, the default) or 'header' (a header row).
 * options.onView(view): told which tab shows, on mount and on every change.
 */
(function(root){
  'use strict';

  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const text = (...values) => String(values.find((value) => value != null && String(value).trim()) ?? '').trim();
  const array = (value) => Array.isArray(value) ? value : [];
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};

  // GP-568: three views. Contact tags and preferences were two tabs of one option each; they are one Settings view,
  // and the old route values still open it.
  const VIEWS = ['import','history','settings'];
  const viewOf = (value) => ['tags','preferences'].includes(value) ? 'settings' : VIEWS.includes(value) ? value : '';
  const lt = (key, fallback, values) => globalThis.PlatformLanguage?.text("settings", key, fallback, values) ?? fallback;

  const MAPPING_FIELD_LABELS = {
    name: 'Full name', first_name: 'First name', middle_name: 'Middle name', last_name: 'Last name',
    email: 'Email', phone: 'Phone', address: 'Address (full)', street: 'Street', city: 'City',
    state: 'State / region', postal_code: 'Postal code', country: 'Country', company: 'Company',
    notes: 'Notes', birthday: 'Birthday', tags: 'Tags / groups', photo_source:'Profile photo URL', contact_kind:'Contact type (human / org)', ignore: 'Do not import'
  };

  function dateLabel(value){
    const ms = Date.parse(text(value));
    return Number.isFinite(ms)
      ? new Date(ms).toLocaleDateString(undefined, { month:'short', day:'numeric', year:'numeric' })
      : '';
  }

  function injectCss(){
    if (document.getElementById('fmContactsSettingsCss')) return;
    const style = document.createElement('style');
    style.id = 'fmContactsSettingsCss';
    style.textContent = `
      .cti-page{color:#17212b}.cti-page *{box-sizing:border-box}
      .cti-page button,.cti-page input,.cti-page select{font-family:inherit}
      /* GP-568: Import, History and Settings. Above the page in company settings; in the contacts workspace header (header) or a phone sheet's bottom bar (bottom). */
      .cti-subtabs{display:flex;gap:4px;border-bottom:1px solid #eaecf0;margin:0 0 20px}
      .cti-subtab{appearance:none;border:0;border-bottom:2px solid transparent;background:transparent;padding:10px 12px;display:inline-flex;align-items:center;gap:7px;font-size:13px;font-weight:600;line-height:1.2;color:#667085;cursor:pointer;white-space:nowrap}
      .cti-subtab:hover{color:#101828}
      .cti-subtab.active{color:#101828;border-bottom-color:var(--primary-readable,var(--primary,#d93025))}
      .cti-subtab>i{display:none}
      .cti-subtabs-header{margin:0;border:0;align-items:stretch}.cti-subtabs-header .cti-subtab{padding:0 12px}
      .cti-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 14px;min-width:0}
      .cti-toolbar-title{min-width:0;display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
      .cti-toolbar-title strong{font-size:15px;font-weight:700;color:#101828;overflow-wrap:anywhere}.cti-toolbar-title span{font-size:12px;color:#667085;overflow-wrap:anywhere}
      .cti-actions{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end}
      .cti-btn{appearance:none;border:1px solid #d0d5dd;background:#fff;color:#344054;border-radius:8px;min-height:36px;padding:0 12px;font-size:13px;font-weight:600;line-height:1.2;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:7px}
      .cti-btn:hover{background:#f9fafb}.cti-btn.primary{border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:var(--on-primary,#fff)}.cti-btn.primary:hover{filter:brightness(.95);background:var(--primary,#d93025)}
      .cti-btn.danger{color:#b42318}.cti-btn.ghost{border-color:transparent;background:transparent;padding:0 8px}.cti-btn.ghost:hover{background:#f2f4f7}.cti-btn:disabled{opacity:.55;cursor:not-allowed}
      .cti-icon-btn{appearance:none;border:0;background:transparent;width:32px;height:32px;border-radius:8px;display:inline-grid;place-items:center;color:#98a2b3;cursor:pointer;flex:none}.cti-icon-btn:hover{background:#f2f4f7;color:#b42318}
      .cti-info{appearance:none;border:0;background:transparent;padding:0 2px;color:#98a2b3;cursor:help;font-size:12px;vertical-align:baseline}.cti-info:hover,.cti-info:focus-visible{color:#475467}
      .cti-section{padding:0 0 18px;margin:0 0 18px;border-bottom:1px solid #f2f4f7}.cti-section:last-child{border-bottom:0;margin-bottom:0}
      .cti-section-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 0 10px}
      .cti-section h4{margin:0;font-size:14px;font-weight:700;color:#101828;display:flex;align-items:center;gap:6px}
      .cti-note{margin:0 0 10px;font-size:12px;color:#667085;line-height:1.45}
      .cti-drop{border:1.5px dashed #d0d5dd;border-radius:12px;background:#fcfcfd;padding:36px 24px;text-align:center;cursor:pointer;transition:border-color .14s ease,background .14s ease}
      .cti-drop:hover,.cti-drop.dragging{border-color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217,48,37),.03)}
      .cti-drop>i{font-size:24px;color:var(--primary-readable,var(--primary,#d93025))}.cti-drop strong{display:block;margin-top:10px;font-size:14px;font-weight:700;color:#344054}.cti-drop>span{display:block;margin-top:4px;font-size:12px;color:#667085}
      .cti-sources{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:12px;font-size:12px;color:#667085}
      .cti-source{display:inline-flex;align-items:center;gap:6px;border:1px solid #eaecf0;border-radius:999px;background:#fff;padding:4px 10px;color:#344054;font-weight:600;cursor:help}.cti-source i{color:#98a2b3}
      .cti-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-bottom:18px}
      .cti-stat{border:1px solid #eaecf0;border-radius:10px;background:#fff;padding:10px 12px;border-left:3px solid #98a2b3}.cti-stat.new{border-left-color:#12b76a}.cti-stat.duplicate{border-left-color:#f79009}.cti-stat.invalid{border-left-color:#d92d20}
      .cti-stat span{display:block;color:#667085;font-size:11px;font-weight:600}.cti-stat strong{display:block;margin-top:4px;font-size:20px;line-height:1;font-weight:700;font-variant-numeric:tabular-nums}
      .cti-field{display:grid;gap:6px;min-width:0}.cti-field>span{font-size:12px;font-weight:600;color:#475467}
      .cti-input,.cti-select{width:100%;min-height:36px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;color:#101828;padding:0 10px;font-size:13px;outline:none}
      .cti-input:focus,.cti-select:focus{border-color:var(--primary-readable,var(--primary,#d93025));box-shadow:0 0 0 2px rgba(var(--primary-rgb,217,48,37),.11)}
      .cti-option-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
      .cti-option{appearance:none;border:1px solid #d0d5dd;border-radius:9px;background:#fff;padding:10px 12px;text-align:left;display:flex;flex-direction:column;gap:3px;cursor:pointer;color:#344054}
      .cti-option strong{font-size:13px;font-weight:700}.cti-option span{font-size:12px;line-height:1.35;color:#667085}
      .cti-option.active{border-color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217,48,37),.05);box-shadow:0 0 0 1px var(--primary-readable,var(--primary,#d93025))}
      .cti-option.active strong{color:var(--primary-readable,var(--primary,#d93025))}
      .cti-tag-row{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.cti-tag-row .cti-select{width:auto;min-width:160px}
      .cti-tag{display:inline-flex;align-items:center;gap:6px;border:1px solid #eaecf0;border-radius:999px;background:#f9fafb;color:#344054;font-size:12px;font-weight:600;padding:4px 10px;line-height:1.2}
      .cti-tag button{border:0;background:none;color:#98a2b3;cursor:pointer;padding:0;display:inline-flex;font-size:10px}.cti-tag button:hover{color:#b42318}
      .cti-map-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:8px}
      .cti-map-row{border:1px solid #eaecf0;border-radius:8px;background:#fcfcfd;padding:8px;display:grid;gap:6px}
      .cti-map-row>strong{font-size:12px;font-weight:600;color:#344054;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .cti-table-wrap{border:1px solid #eaecf0;border-radius:9px;overflow:auto;max-height:380px}
      .cti-table{width:100%;border-collapse:collapse;font-size:12px}
      .cti-table th{position:sticky;top:0;background:#f9fafb;border-bottom:1px solid #eaecf0;padding:8px 10px;text-align:left;color:#667085;font-size:11px;font-weight:600;white-space:nowrap}
      .cti-table td{border-bottom:1px solid #f2f4f7;padding:8px 10px;color:#344054;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .cti-table tr:last-child td{border-bottom:0}
      .cti-badge{display:inline-flex;align-items:center;gap:5px;border-radius:999px;padding:3px 9px;font-size:11px;font-weight:600;white-space:nowrap}
      .cti-badge.new{background:#ecfdf3;color:#067647}.cti-badge.duplicate{background:#fffaeb;color:#b54708}.cti-badge.invalid{background:#fef3f2;color:#b42318}
      .cti-badge.committed{background:#ecfdf3;color:#067647}.cti-badge.pending{background:#eff8ff;color:#175cd3}.cti-badge.undone{background:#f2f4f7;color:#475467}
      .cti-warnings{display:grid;gap:6px;margin-bottom:14px}
      .cti-warning{border:1px solid #fedf89;border-radius:8px;background:#fffcf5;padding:8px 11px;color:#b54708;font-size:12px}
      .cti-check{display:flex;align-items:flex-start;gap:9px;font-size:13px;color:#344054;line-height:1.4;cursor:pointer}.cti-check input{margin:2px 0 0;width:16px;height:16px;flex:none;accent-color:var(--primary,#d93025)}
      .cti-check small{display:block;font-size:12px;color:#667085}
      .cti-checks{display:grid;gap:12px}
      .cti-footer{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:4px}
      .cti-status{font-size:12px;color:#667085;min-height:16px}
      .cti-history{border:1px solid #eaecf0;border-radius:10px;overflow:hidden}
      .cti-history-row{display:grid;grid-template-columns:minmax(200px,1.4fr) minmax(150px,1fr) minmax(120px,1fr) auto;gap:12px;align-items:center;background:#fff;padding:12px 14px}
      .cti-history-row+.cti-history-row{border-top:1px solid #f2f4f7}
      .cti-history-main strong{display:block;font-size:13px;font-weight:600;color:#101828;overflow-wrap:anywhere}
      .cti-history-main span{display:block;margin-top:2px;font-size:12px;color:#667085;overflow-wrap:anywhere}
      .cti-history-counts{font-size:12px;color:#475467;line-height:1.5}
      .cti-history-row>.cti-actions{align-items:center}
      .cti-tag-table{display:grid;gap:6px;margin-bottom:10px}
      .cti-settings{max-width:640px}
      .cti-tag-line{display:grid;grid-template-columns:minmax(0,320px) auto auto;justify-content:start;align-items:center;gap:14px}
      .cti-tag-line .cti-check{align-items:center}.cti-tag-line .cti-check input{margin:0}
      .cti-empty{padding:28px 16px;text-align:center;color:#667085;font-size:13px}
      .cti-loading{display:grid;place-items:center;min-height:200px;color:#667085;font-size:13px}
      .cti-error{border:1px solid #fecdca;border-radius:8px;background:#fef3f2;padding:10px 12px;margin-bottom:12px;color:#b42318;font-size:12px}
      .cti-done{display:grid;place-items:center;text-align:center;padding:40px 20px}
      .cti-done i.fa-circle-check{font-size:32px;color:#12b76a}.cti-done h4{margin:12px 0 4px;font-size:17px;font-weight:700}.cti-done p{margin:0 0 16px;color:#667085;font-size:13px}
      .cti-done .cti-warning{margin-bottom:8px;text-align:left}
      @media(max-width:900px){.cti-option-grid{grid-template-columns:1fr}.cti-stats{grid-template-columns:repeat(2,minmax(0,1fr))}.cti-history-row{grid-template-columns:minmax(0,1fr) auto}.cti-history-counts,.cti-history-row>.cti-tag-row{grid-column:1/-1}.cti-history-row>.cti-actions{grid-column:2;grid-row:1;flex-direction:column;align-items:flex-end}}
      @media(max-width:820px){
        .cti-page{padding:0 12px 20px;max-width:100%;font-size:14px}
        .cti-subtabs{position:sticky;top:0;z-index:2;display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:0;margin:0 -12px 16px;padding:0 8px;background:#fff}
        .cti-subtab{min-width:0;min-height:44px;padding:10px 4px;justify-content:center;font-size:12px}
        .cti-subtabs-header{position:static;margin:0;padding:0;background:transparent}.cti-subtabs-header .cti-subtab{min-height:40px}
        /* A phone import sheet shows the tabs as a bottom bar: icon over label. */
        .cti-subtabs.cti-subtabs-bottom{position:static;margin:0;padding:0 4px;border-bottom:0;border-top:1px solid #eaecf0}
        .cti-subtabs-bottom .cti-subtab{flex-direction:column;gap:4px;min-height:58px;padding:9px 4px 8px;border-bottom:0;font-size:11px}
        .cti-subtabs-bottom .cti-subtab>i{display:inline-block;font-size:19px;line-height:1}
        .cti-subtabs-bottom .cti-subtab.active{color:var(--primary-readable,var(--primary,#d93025))}
        .cti-btn{min-height:44px;border-radius:10px}
        .cti-input,.cti-select{min-height:44px;font-size:16px;border-radius:10px}
        .cti-drop{padding:26px 14px;border-radius:14px}
        .cti-map-grid{grid-template-columns:minmax(0,1fr)}.cti-map-row>strong{white-space:normal;overflow-wrap:anywhere}
        .cti-table-wrap{border:0;max-height:none;overflow:visible;border-radius:0}
        .cti-table,.cti-table tbody{display:block;width:100%}.cti-table thead{display:none}
        .cti-table tr{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;border:1px solid #eaecf0;border-radius:12px;padding:12px;margin-bottom:8px}
        .cti-table td{display:block;min-width:0;max-width:none;padding:0;border:0;white-space:normal;overflow:visible;overflow-wrap:anywhere}
        .cti-table td::before{content:attr(data-label);display:block;margin-bottom:4px;font-size:10px;font-weight:600;color:#98a2b3}
        .cti-table td:first-child,.cti-table td:nth-child(2),.cti-table td:last-child{grid-column:1/-1}.cti-table td:first-child::before{display:none}.cti-table td:nth-child(2){font-size:15px;font-weight:600}
        .cti-table td:empty{display:none}
        .cti-footer{align-items:stretch;flex-wrap:wrap;gap:8px}.cti-footer>.cti-actions{width:100%}.cti-footer>.cti-actions>.cti-btn{flex:1}.cti-status:empty{display:none}
        .cti-tag-line{grid-template-columns:minmax(0,1fr) auto auto;gap:8px}
        .cti-check input{width:20px;height:20px}
        .cti-done{padding:28px 0}.cti-done .cti-actions{width:100%;flex-direction:column}
      }

    `;
    document.head.appendChild(style);
  }

  function mount(host, options = {}){
    if (!host || host.dataset.contactsMounted === '1') return;
    host.dataset.contactsMounted = '1';
    injectCss();
    const orgId = options.orgId;
    const toast = options.showToast || (() => {});
    const api = root.PlatformAPI?.contactImports;
    const canManageTags = root.Portal?.util?.hasPerm?.('manage_company_settings') === true;
    const routeScope = options.routeScope === 'contacts' ? 'contacts' : 'company_settings';
    const routeViewKey = routeScope === 'contacts' ? 'contactsSettingsView' : 'settingsView';
    const routedView = String(root.Portal?.navigation?.read?.()?.[routeViewKey] || options.initialSubtab || '').trim();
    const state = {
      subtab: viewOf(routedView) || 'import',
      step: 'upload',
      file: null,
      preview: null,
      mappingDraft: null,
      tags: [],
      catalog: [],
      trackTimeZones: false,
      autoAttachExact: true,
      importPhotos: false,
      catalogError: '',
      duplicateAction: 'skip',
      busy: false,
      status: '',
      commitResult: null,
      imports: [],
      historyLoaded: false,
      historyLoading: false,
      historyError: ''
    };

    host.innerHTML = '<div class="cti-page"></div>';
    const page = host.querySelector('.cti-page');

    function setSubtab(next, opts = {}){
      const value = viewOf(next) || 'import';
      state.subtab = value;
      if (opts.updateRoute !== false && !root.Portal?.navigation?.applying) {
        const patch = routeScope === 'contacts'
          ? { tab:'contacts', contactsWorkspace:options.workspace || 'settings', contactsSettingsView:value }
          : { tab:'company_settings', sub:'contacts', settingsView:value, settingsEntity:'' };
        root.Portal?.navigation?.push?.(patch, { source:'contacts-settings-view', ownedKeys:[routeViewKey] });
      }
      render();
    }

    function subTabs(){
      const tabs = [['import','file-import',lt('contacts_tab_import','Import')], ['history','clock-rotate-left',lt('contacts_tab_history','History')],
        ...(canManageTags ? [['settings','gear',lt('contacts_tab_settings','Settings')]] : [])];
      return `<div class="cti-subtabs" role="tablist">${tabs.map(([id,icon,label]) => `<button class="cti-subtab ${state.subtab===id?'active':''}" data-cti-subtab="${id}" type="button" role="tab" aria-selected="${state.subtab===id}"><i class="fas fa-${icon}" aria-hidden="true"></i><span>${esc(label)}</span></button>`).join('')}</div>`;
    }
    // A short explanation behind an info icon: a tooltip on hover, and on a tap.
    const info = (textValue) => `<button type="button" class="cti-info" data-cti-info="${esc(textValue)}" data-fm-tooltip="${esc(textValue)}" aria-label="${esc(textValue)}"><i class="fas fa-circle-info" aria-hidden="true"></i></button>`;
    function bindSubTabs(){
      host.querySelectorAll('[data-cti-subtab]').forEach((button) => button.addEventListener('click', () => setSubtab(button.dataset.ctiSubtab)));
    }

    function setStatus(message){
      state.status = message || '';
      const status = host.querySelector('[data-cti-status]');
      if (status) status.textContent = state.status;
    }

    // ------------------------------------------------------------------ upload

    async function handleFile(file){
      if (!file || state.busy) return;
      if (!api?.preview) {
        toast((globalThis.PlatformLanguage?.text("settings","m_bbf2b4e48b69c0","Import unavailable") ?? "Import unavailable"), (globalThis.PlatformLanguage?.text("settings","m_b7c4c76a03f928","The contact import API is not available in this session.") ?? "The contact import API is not available in this session."), false);
        return;
      }
      state.busy = true;
      state.file = file;
      render();
      try {
        state.preview = await api.preview(orgId, file);
        state.mappingDraft = { ...object(state.preview.mapping) };
        state.step = 'preview';
        state.duplicateAction = 'skip';
        state.commitResult = null;
      } catch (error) {
        const details = object(error?.data?.details);
        toast((globalThis.PlatformLanguage?.text("settings","m_dd1bae6fa76896","Could not read the file") ?? "Could not read the file"), error?.message || 'The file could not be parsed.', false);
        if (array(details.warnings).length) state.status = array(details.warnings).join(' ');
        state.file = null;
      } finally {
        state.busy = false;
        render();
      }
    }

    async function rerunPreview(){
      if (!state.file || state.busy) return;
      state.busy = true;
      setStatus('Re-reading the file with the updated mapping...');
      const previous = state.preview;
      try {
        // Discard the superseded pending preview so it does not pile up in history.
        if (previous?.import_id) await api.discard(orgId, previous.import_id).catch(() => null);
        state.preview = await api.preview(orgId, state.file, { mapping: state.mappingDraft || {} });
        state.mappingDraft = { ...object(state.preview.mapping) };
        setStatus('');
      } catch (error) {
        toast((globalThis.PlatformLanguage?.text("settings","m_c8a554315bb49c","Mapping failed") ?? "Mapping failed"), error?.message || 'The columns could not be re-mapped.', false);
      } finally {
        state.busy = false;
        render();
      }
    }

    async function discardPreview(){
      const importId = state.preview?.import_id;
      if (importId) await api.discard(orgId, importId).catch(() => null);
      state.step = 'upload';
      state.file = null;
      state.preview = null;
      state.mappingDraft = null;
      state.tags = [];
      state.commitResult = null;
      render();
    }

    // ------------------------------------------------------------------- tags

    function addTag(value){
      const tag = text(value).replace(/\s+/g, ' ').slice(0, 80);
      if (!state.catalog.some(row=>row.id===tag && row.enabled!==false && row.id!=='org') || state.tags.some((existing) => existing.toLowerCase() === tag.toLowerCase())) return;
      state.tags = [...state.tags, tag];
      render();
      host.querySelector('[data-cti-tag-input]')?.focus();
    }
    function removeTag(tag){
      state.tags = state.tags.filter((existing) => existing !== tag);
      render();
    }

    // ------------------------------------------------------------------ commit

    async function commitImport(){
      if (!state.preview?.import_id || state.busy) return;
      state.busy = true;
      setStatus('Importing contacts... This can take a moment for large books.');
      render();
      try {
        state.commitResult = await api.commit(orgId, state.preview.import_id, {
          tags: state.tags,
          duplicateAction: state.duplicateAction,
          import_photos: state.importPhotos
        });
        state.step = 'done';
        state.historyLoaded = false;
        toast((globalThis.PlatformLanguage?.text("settings","m_fe965f26decf0a","Contacts imported") ?? "Contacts imported"), ((v0) => globalThis.PlatformLanguage?.text("settings","m_0081c49ea5fa05",`${v0} contacts were created.`,{v0}) ?? `${v0} contacts were created.`)(Number(state.commitResult?.counts?.created || 0)), true);
        root.dispatchEvent(new CustomEvent('fm:projects:refresh', { detail: { redraw: true } }));
      } catch (error) {
        toast((globalThis.PlatformLanguage?.text("settings","m_af4a70201dbeb1","Import failed") ?? "Import failed"), error?.message || 'The import could not be committed.', false);
      } finally {
        state.busy = false;
        setStatus('');
        render();
      }
    }

    // ----------------------------------------------------------------- markup

    function uploadMarkup(){
      const H = (key, fallback) => globalThis.PlatformLanguage?.htmlText("settings", key, fallback) ?? fallback;
      const T = (key, fallback) => globalThis.PlatformLanguage?.text("settings", key, fallback) ?? fallback;
      // GP-568: where to export from stays one hover away on each source; no page title or blurb.
      const sources = [
        ['fab fa-apple', H("m_bcb79a20aeb319","Apple Contacts"), T("m_9f5e0b71577398","Select contacts, then File > Export > Export vCard (.vcf).")],
        ['fab fa-google', H("m_56fadcddead076","Google Contacts"), T("m_2cf379758e466f","Export as Google CSV or vCard from contacts.google.com.")],
        ['fas fa-envelope', H("m_e956f072a7a2a7","Outlook &amp; everything else"), T("m_70443ebd875827","Outlook CSV, Yahoo CSV, or any spreadsheet with name, email, and phone columns.")]
      ];
      return `
        <div class="cti-drop" data-cti-drop role="button" tabindex="0" aria-label="${H("m_b57aeb22381727","Choose a contact file")}">
          <i class="fas fa-file-import" aria-hidden="true"></i>
          <strong>${esc(state.busy ? T('contacts_reading_file','Reading file…') : T('contacts_drop_file','Drop a contact file here or choose one'))}</strong>
          <span>${H("m_875b636e51160c",".vcf (vCard), .csv, or .tsv · up to 25,000 contacts per file")}</span>
          <input type="file" data-cti-file accept=".vcf,.csv,.tsv,.txt,text/vcard,text/csv,text/plain" hidden>
        </div>
        <div class="cti-sources">${sources.map(([icon, label, how]) => `<span class="cti-source" tabindex="0" data-cti-info="${esc(how)}" data-fm-tooltip="${esc(how)}"><i class="${icon}" aria-hidden="true"></i>${label}</span>`).join('')}</div>
        ${String(state.status ? `<div class="cti-warnings" style="margin-top:14px"><div class="cti-warning">${esc(state.status)}</div></div>` : '')}
      `;
    }

    function mappingMarkup(){
      const preview = state.preview;
      if (preview.format !== 'csv' || !array(preview.headers).length) return '';
      const fields = array(preview.mapping_fields).length ? preview.mapping_fields : Object.keys(MAPPING_FIELD_LABELS);
      return `
        <div class="cti-section">
          <div class="cti-section-head"><h4>${(globalThis.PlatformLanguage?.htmlText("settings","m_a5b45045826851","Column mapping") ?? "Column mapping")}${info(globalThis.PlatformLanguage?.text("settings","m_101cc692b62f6e","Columns were matched automatically. Adjust any that were missed, then re-run the preview.") ?? "Columns were matched automatically. Adjust any that were missed, then re-run the preview.")}</h4>
            <button class="cti-btn" type="button" data-cti-remap ${String(state.busy ? 'disabled' : '')}><i class="fas fa-rotate" aria-hidden="true"></i>${esc(lt("contacts_remap","Apply mapping"))}</button></div>
          <div class="cti-map-grid">
            ${String(preview.headers.map((header, index) => `
              <label class="cti-map-row">
                <strong title="${esc(header)}">${esc(header || `Column ${index + 1}`)}</strong>
                <select class="cti-select" data-cti-map="${index}">
                  ${fields.map((field) => `<option value="${esc(field)}" ${text(state.mappingDraft?.[String(index)]) === field ? 'selected' : ''}>${esc(MAPPING_FIELD_LABELS[field] || field)}</option>`).join('')}
                </select>
              </label>
            `).join(''))}
          </div>
        </div>
      `;
    }

    function previewMarkup(){
      const preview = state.preview;
      const summary = object(preview.summary);
      const rows = array(preview.rows);
      const sample = rows.slice(0, 15);
      const duplicateOptions = [
        ['skip', 'Skip duplicates', 'Leave existing contacts untouched. Recommended.'],
        ['update', 'Update existing', 'Fill blank fields on the matched contact and add the tags below.'],
        ['create', 'Import anyway', 'Create separate new contacts even when a match exists.']
      ];
      return `
        <div class="cti-toolbar">
          <div class="cti-toolbar-title"><strong>${String(esc(text(state.file?.name) || preview.source_label || 'Contact file'))}</strong><span>${String(esc(preview.source_label || ''))}</span></div>
          <div class="cti-actions">
            <button class="cti-btn" type="button" data-cti-cancel ${String(state.busy ? 'disabled' : '')}><i class="fas fa-arrow-left" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_579e54971fc141"," Start over") ?? " Start over")}</button>
          </div>
        </div>
        ${String(array(preview.warnings).length ? `<div class="cti-warnings">${preview.warnings.map((warning) => `<div class="cti-warning">${esc(warning)}</div>`).join('')}</div>` : '')}
        <div class="cti-stats">
          <div class="cti-stat"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_896170f0b5552d","Contacts in file") ?? "Contacts in file")}</span><strong>${String(Number(summary.total || 0))}</strong></div>
          <div class="cti-stat new"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_96834d2fc9c9a5","New") ?? "New")}</span><strong>${String(Number(summary.new_count || 0))}</strong></div>
          <div class="cti-stat duplicate"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_8e10e9eec3f012","Duplicates") ?? "Duplicates")}</span><strong>${String(Number(summary.duplicate_count || 0))}</strong></div>
          <div class="cti-stat invalid"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_5fdd400f627557","Unreadable") ?? "Unreadable")}</span><strong>${String(Number(summary.invalid_count || 0))}</strong></div>
        </div>
        ${String(mappingMarkup())}
        ${String(Number(summary.duplicate_count || 0) ? `
        <div class="cti-section">
          <div class="cti-section-head"><h4>${(globalThis.PlatformLanguage?.htmlText("settings","m_8e10e9eec3f012","Duplicates") ?? "Duplicates")}</h4></div>
          <p class="cti-note">${((v0,v1) => globalThis.PlatformLanguage?.htmlText("settings","m_dbbdf490d785ff",`${v0} contact${v1} in this file match contacts you already have (by email, phone, or name).`,{v0,v1}) ?? `${v0} contact${v1} in this file match contacts you already have (by email, phone, or name).`)(Number(summary.duplicate_count || 0),Number(summary.duplicate_count || 0) === 1 ? '' : 's')}</p>
          <div class="cti-option-grid">
            ${duplicateOptions.map(([id, label, description]) => `
              <button class="cti-option ${state.duplicateAction === id ? 'active' : ''}" data-cti-duplicate="${id}" type="button"><strong>${label}</strong><span>${description}</span></button>
            `).join('')}
          </div>
        </div>` : '')}
        <div class="cti-section">
          <div class="cti-section-head"><h4>${(globalThis.PlatformLanguage?.htmlText("settings","m_bc4c06df6d4499","Tag these contacts") ?? "Tag these contacts")}</h4></div>
          <div class="cti-tag-row">
            ${String(state.tags.map((tag) => `<span class="cti-tag" data-cti-tag="${esc(tag)}">${esc(tag)}<button type="button" aria-label="${((v2) => globalThis.PlatformLanguage?.htmlText("settings","m_69337ba9a988cf",`Remove tag ${v2}`,{v2}) ?? `Remove tag ${v2}`)(esc(tag))}"><i class="fas fa-times"></i></button></span>`).join(''))}
            <select class="cti-select" data-cti-managed-tag aria-label="Add managed tag"><option value="">Add tag…</option>${state.catalog.filter(row=>row.id!=='org' && row.enabled!==false && !state.tags.includes(row.id)).map(row=>`<option value="${esc(row.id)}">${esc(row.label)}</option>`).join('')}</select>
          </div>
        </div>
        <div class="cti-section">
          <div class="cti-section-head"><h4>${(globalThis.PlatformLanguage?.htmlText("settings","m_afff48796c3165","Preview") ?? "Preview")}</h4><span class="cti-status">${((v12,v13) => globalThis.PlatformLanguage?.htmlText("settings","m_152570a89b70d1",`The first ${v12} of ${v13} contacts read from the file.`,{v12,v13}) ?? `The first ${v12} of ${v13} contacts read from the file.`)(sample.length,Number(summary.total || 0))}</span></div>
          <div class="cti-table-wrap">
            <table class="cti-table">
              <thead><tr><th>${(globalThis.PlatformLanguage?.htmlText("settings","m_1352cafa75b8da","Status") ?? "Status")}</th><th>${(globalThis.PlatformLanguage?.htmlText("settings","m_8cf345002184e5","Name") ?? "Name")}</th><th>${(globalThis.PlatformLanguage?.htmlText("settings","m_5d2b9327181e33","Email") ?? "Email")}</th><th>${(globalThis.PlatformLanguage?.htmlText("settings","m_ed04c65845180f","Phone") ?? "Phone")}</th><th>${(globalThis.PlatformLanguage?.htmlText("settings","m_53d803cdbe9ab1","Address") ?? "Address")}</th><th>${(globalThis.PlatformLanguage?.htmlText("settings","m_562d2cd3a48b8f","Tags") ?? "Tags")}</th><th>${(globalThis.PlatformLanguage?.htmlText("settings","m_25ccde60a3236c","Detail") ?? "Detail")}</th></tr></thead>
              <tbody>
                ${String(sample.map((row) => {
                  const contact = object(row.contact);
                  return `<tr>
                    <td><span class="cti-badge ${esc(row.status)}">${esc(row.status === 'new' ? 'New' : row.status === 'duplicate' ? 'Duplicate' : 'Unreadable')}</span></td>
                    <td title="${esc(contact.name)}">${esc(contact.name)}</td>
                    <td title="${esc(contact.email)}">${esc(contact.email)}</td>
                    <td>${esc(contact.phone)}</td>
                    <td title="${esc(contact.address)}">${esc(contact.address)}</td>
                    <td title="${esc(array(contact.tags).join(', '))}">${esc(array(contact.tags).slice(0, 3).join(', '))}${array(contact.tags).length > 3 ? '…' : ''}</td>
                    <td title="${esc(row.reason)}">${esc(row.reason)}</td>
                  </tr>`;
                }).join(''))}
              </tbody>
            </table>
          </div>
        </div>
        <div class="cti-section"><label class="cti-check"><input type="checkbox" data-cti-import-photos ${state.importPhotos?'checked':''}><span>${esc(lt("contacts_import_photos","Import profile photos"))} ${info(lt("contacts_import_photos_help","Embedded vCard photos and mapped HTTPS photo URLs are added to each contact’s media library. Photo failures are reported separately."))}</span></label></div>
        <div class="cti-footer">
          <span class="cti-status" data-cti-status>${String(esc(state.status))}</span>
          <div class="cti-actions">
            <button class="cti-btn primary" type="button" data-cti-commit ${String(state.busy ? 'disabled' : '')}>
              <i class="fas fa-file-import" aria-hidden="true"></i>
              ${String(state.busy ? 'Importing…' : `Import ${Number(summary.new_count || 0) + (state.duplicateAction !== 'skip' ? Number(summary.duplicate_count || 0) : 0)} contact${(Number(summary.new_count || 0) + (state.duplicateAction !== 'skip' ? Number(summary.duplicate_count || 0) : 0)) === 1 ? '' : 's'}`)}
            </button>
          </div>
        </div>
      `;
    }

    function doneMarkup(){
      const counts = object(state.commitResult?.counts);
      const parts = [
        `${Number(counts.created || 0)} created`,
        Number(counts.updated || 0) ? `${Number(counts.updated)} updated` : '',
        Number(counts.skipped || 0) ? `${Number(counts.skipped)} skipped` : '',
        Number(counts.invalid || 0) ? `${Number(counts.invalid)} unreadable` : '',
        Number(counts.photos_imported || 0) ? `${counts.photos_imported} photos imported` : '',
        Number(counts.photos_failed || 0) ? `${counts.photos_failed} photos failed` : '',
        Number(counts.failed || 0) ? `${Number(counts.failed)} failed` : ''
      ].filter(Boolean).join(' · ');
      return `
        <div class="cti-done">
          <div>
            <i class="fas fa-circle-check"></i>
            <h4>${(globalThis.PlatformLanguage?.htmlText("settings","m_8a7ec9254c9426","Import complete") ?? "Import complete")}</h4>
            <p>${String(esc(parts))}${String(state.tags.length ? ` · tagged ${state.tags.map((tag) => `"${tag}"`).join(', ')}` : '')}</p>
            ${array(state.commitResult?.photo_errors).map(error=>`<div class="cti-warning">Photo in row ${Number(error.row_index)+1}: ${esc(error.message)}</div>`).join('')}
            ${array(state.commitResult?.ignored_tags).length?`<div class="cti-warning">Tags not in the managed catalog were skipped: ${esc(state.commitResult.ignored_tags.join(', '))}</div>`:''}
            <div class="cti-actions" style="justify-content:center">
              <button class="cti-btn" type="button" data-cti-again><i class="fas fa-file-import"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_a2d721c1b88e56"," Import another file") ?? " Import another file")}</button>
              <button class="cti-btn" type="button" data-cti-history><i class="fas fa-clock-rotate-left"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_bcea80956c5d70"," View import history") ?? " View import history")}</button>
              <button class="cti-btn primary" type="button" data-cti-open-contacts><i class="fas fa-address-book"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_cf7d1de3c1d5f9"," Open My Contacts") ?? " Open My Contacts")}</button>
            </div>
          </div>
        </div>
      `;
    }

    function historyMarkup(){
      if (state.historyLoading) return `<div class="cti-loading"><span><i class="fas fa-spinner fa-spin"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_f0125556e9c81e"," Loading imports…") ?? " Loading imports…")}</span></div>`;
      if (state.historyError) return `<div class="cti-error">${esc(state.historyError)}</div>`;
      const imports = state.imports.filter((record) => text(record.status) !== 'pending');
      if (!imports.length) return `<div class="cti-empty">${esc(lt("contacts_history_empty","No imports yet."))}</div>`;
      return `<div class="cti-history">${imports.map((record) => {
        const counts = object(record.counts);
        const summary = object(record.summary);
        const status = text(record.status);
        const undoCounts = object(record.undo_counts);
        return `
          <div class="cti-history-row" data-cti-import="${esc(record.id)}">
            <div class="cti-history-main">
              <strong>${esc(text(record.filename, record.source_label, 'Contact import'))}</strong>
              <span>${esc(text(record.source_label))} · ${esc(dateLabel(record.created_at) || '')}${text(record.actor_email) ? ` · ${esc(record.actor_email)}` : ''}</span>
            </div>
            <div class="cti-history-counts">
              ${status === 'committed' ? `${Number(counts.created || 0)} created · ${Number(counts.updated || 0)} updated · ${Number(counts.skipped || 0)} skipped` : ''}
              ${status === 'undone' ? `Undone · ${Number(undoCounts.removed || 0)} removed${Number(undoCounts.kept || 0) ? `, ${Number(undoCounts.kept)} kept (in use)` : ''}` : ''}
              ${status === 'pending' ? `${Number(summary.total || 0)} contacts previewed` : ''}
            </div>
            <div class="cti-tag-row">${array(record.tags).map((tag) => `<span class="cti-tag">${esc(tag)}</span>`).join('') || `<span class="cti-history-counts">${(globalThis.PlatformLanguage?.htmlText("settings","m_5e2e4552539fe2","No tags") ?? "No tags")}</span>`}</div>
            <div class="cti-actions">
              <span class="cti-badge ${esc(status)}">${esc(status === 'committed' ? 'Imported' : status === 'undone' ? 'Undone' : 'Pending')}</span>
              ${status === 'committed' ? `<button class="cti-btn danger" type="button" data-cti-undo="${String(esc(record.id))}"><i class="fas fa-rotate-left"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_d085255851a912"," Undo") ?? " Undo")}</button>` : ''}
            </div>
          </div>
        `;
      }).join('')}</div>`;
    }

    // ----------------------------------------------------------------- render

    function bindImport(){
      host.querySelector('[data-cti-managed-tag]')?.addEventListener('change',event=>addTag(event.target.value));
      host.querySelector('[data-cti-import-photos]')?.addEventListener('change',event=>{state.importPhotos=event.target.checked;});
      const drop = host.querySelector('[data-cti-drop]');
      const fileInput = host.querySelector('[data-cti-file]');
      if (drop && fileInput) {
        drop.addEventListener('click', event => { if (event.target !== fileInput && !state.busy) fileInput.click(); });
        drop.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); fileInput.click(); } });
        drop.addEventListener('dragover', (event) => { event.preventDefault(); drop.classList.add('dragging'); });
        drop.addEventListener('dragleave', () => drop.classList.remove('dragging'));
        drop.addEventListener('drop', (event) => {
          event.preventDefault();
          drop.classList.remove('dragging');
          handleFile(event.dataTransfer?.files?.[0]);
        });
        fileInput.addEventListener('change', () => handleFile(fileInput.files?.[0]));
      }
      host.querySelector('[data-cti-cancel]')?.addEventListener('click', discardPreview);
      host.querySelector('[data-cti-remap]')?.addEventListener('click', rerunPreview);
      host.querySelectorAll('[data-cti-map]').forEach((select) => select.addEventListener('change', () => {
        state.mappingDraft = { ...(state.mappingDraft || {}), [select.dataset.ctiMap]: select.value };
      }));
      host.querySelectorAll('[data-cti-duplicate]').forEach((button) => button.addEventListener('click', () => {
        state.duplicateAction = button.dataset.ctiDuplicate;
        render();
      }));
      host.querySelectorAll('[data-cti-tag] button').forEach((button) => button.addEventListener('click', () => removeTag(button.closest('[data-cti-tag]')?.dataset.ctiTag || '')));
      host.querySelectorAll('[data-cti-tag-suggest]').forEach((button) => button.addEventListener('click', () => addTag(button.dataset.ctiTagSuggest)));
      const tagInput = host.querySelector('[data-cti-tag-input]');
      tagInput?.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ',') {
          event.preventDefault();
          addTag(tagInput.value);
        }
      });
      tagInput?.addEventListener('blur', () => { if (text(tagInput.value)) addTag(tagInput.value); });
      host.querySelector('[data-cti-commit]')?.addEventListener('click', commitImport);
      host.querySelector('[data-cti-again]')?.addEventListener('click', () => { discardPreview(); });
      host.querySelector('[data-cti-history]')?.addEventListener('click', () => setSubtab('history'));
      host.querySelector('[data-cti-open-contacts]')?.addEventListener('click', () => {
        root.Portal?.navigation?.navigate?.({ tab:'contacts', sub:null, settingsView:null, settingsEntity:null }, { source:'contacts-import-open', ownedKeys:['tab'] });
      });
    }

    async function loadHistory(force = false){
      if (state.historyLoading || (state.historyLoaded && !force)) return;
      state.historyLoading = true;
      state.historyError = '';
      render();
      try {
        const result = await api.list(orgId);
        state.imports = array(result?.imports).map(object);
        state.historyLoaded = true;
      } catch (error) {
        state.historyError = error?.message || 'Could not load the import history.';
      } finally {
        state.historyLoading = false;
        render();
      }
    }

    async function undoImport(importId){
      const record = state.imports.find((entry) => text(entry.id) === importId);
      const created = Number(object(record?.counts).created || 0);
      // The portal's confirm is an in-page dialog that answers with a promise (a plain browser answers at once).
      if (!(await window.confirm(((v0,v1) => globalThis.PlatformLanguage?.text("settings","m_dece32d56f75bf",`Undo this import? Up to ${v0} contact${v1} created by it will be removed. Contacts that gained projects or events since are kept.`,{v0,v1}) ?? `Undo this import? Up to ${v0} contact${v1} created by it will be removed. Contacts that gained projects or events since are kept.`)(created,created === 1 ? '' : 's')))) return;
      try {
        const result = await api.undo(orgId, importId);
        toast((globalThis.PlatformLanguage?.text("settings","m_ad137533e957ef","Import undone") ?? "Import undone"), ((v0,v1) => globalThis.PlatformLanguage?.text("settings","m_b43558c1aef5bc",`${v0} contacts were removed${v1}.`,{v0,v1}) ?? `${v0} contacts were removed${v1}.`)(Number(result?.removed || 0),Number(result?.kept || 0) ? `; ${Number(result.kept)} were kept because they are in use` : ''), true);
        root.dispatchEvent(new CustomEvent('fm:projects:refresh', { detail: { redraw: true } }));
        await loadHistory(true);
      } catch (error) {
        toast((globalThis.PlatformLanguage?.text("settings","m_2141d8323a5cba","Could not undo the import") ?? "Could not undo the import"), error?.message || 'Please try again.', false);
      }
    }

    function bindHistory(){
      host.querySelectorAll('[data-cti-undo]').forEach((button) => button.addEventListener('click', () => undoImport(button.dataset.ctiUndo)));
      host.querySelector('[data-cti-refresh-history]')?.addEventListener('click', () => loadHistory(true));
    }

    // GP-568: Settings is tags and preferences on one page with one Save.
    function settingsMarkup(){
      const orgTerm = root.PlatformTerminology?.get?.('contacts.org','Org') || 'Org';
      const rows = state.catalog.filter(row=>row.id!=='org');
      return `<div class="cti-settings">${state.catalogError?`<div class="cti-error">${esc(state.catalogError)}</div>`:''}
        <div class="cti-section">
          <div class="cti-section-head"><h4>${esc(lt("contacts_tags_heading","Tags"))}${info(lt("contacts_tags_help",`Tags people can put on contacts. Removing a tag here leaves it on contacts that have it. The built-in ${orgTerm} tag follows the contact type; rename it in Terminology.`,{v0:orgTerm}))}</h4></div>
          <div class="cti-tag-table">${rows.map(row=>`<div class="cti-tag-line" data-catalog-id="${esc(row.id)}"><input class="cti-input" data-catalog-label value="${esc(row.label)}" maxlength="80" aria-label="${esc(lt("contacts_tag_name","Tag name"))}"><label class="cti-check"><input type="checkbox" data-catalog-enabled ${row.enabled!==false?'checked':''}><span>${esc(lt("contacts_tag_available","Available"))}</span></label><button class="cti-icon-btn" type="button" data-catalog-remove="${esc(row.id)}" aria-label="${esc(lt("contacts_tag_remove",`Remove ${row.label} tag`,{v0:row.label}))}" data-fm-tooltip="${esc(lt("contacts_tag_remove_short","Remove"))}"><i class="fas fa-trash-can" aria-hidden="true"></i></button></div>`).join('') || `<div class="cti-note">${esc(lt("contacts_tags_none","No tags yet."))}</div>`}</div>
          <button class="cti-btn ghost" type="button" data-catalog-add><i class="fas fa-plus" aria-hidden="true"></i>${esc(lt("contacts_tag_add","Add tag"))}</button>
        </div>
        <div class="cti-section">
          <div class="cti-section-head"><h4>${esc(lt("contacts_preferences_heading","Preferences"))}</h4></div>
          <div class="cti-checks">
            <label class="cti-check"><input type="checkbox" data-cti-time-zones ${state.trackTimeZones?'checked':''}><span>${esc(lt("contacts_pref_time_zones","Track each contact’s time zone"))}<small>${esc(lt("contacts_pref_time_zones_hint","Adds a time zone field to the contact editor."))}</small></span></label>
            <label class="cti-check"><input type="checkbox" data-cti-auto-attach ${state.autoAttachExact?'checked':''}><span>${esc(lt("contacts_pref_auto_attach","Reuse contacts with the same email or phone"))}<small>${esc(lt("contacts_pref_auto_attach_hint","A new lead or contact with a known email or phone number uses that contact instead of creating another."))}</small></span></label>
          </div>
        </div>
        <div class="cti-footer"><span class="cti-status" data-cti-status></span><div class="cti-actions"><button class="cti-btn primary" type="button" data-cti-save-settings>${esc(lt("contacts_settings_save","Save"))}</button></div></div></div>`;
    }
    async function saveSettings(button){
      collectCatalog();
      const timeZones = page.querySelector('[data-cti-time-zones]'), autoAttach = page.querySelector('[data-cti-auto-attach]');
      if (timeZones) state.trackTimeZones = timeZones.checked;
      if (autoAttach) state.autoAttachExact = autoAttach.checked;
      button.disabled = true;
      try {
        const result = await root.PlatformAPI.contacts.saveSettings(orgId, { version:2, tags:state.catalog, track_time_zones:state.trackTimeZones, auto_attach_exact:state.autoAttachExact });
        state.catalog = result.settings.tags;
        state.trackTimeZones = result.settings.track_time_zones === true;
        state.autoAttachExact = result.settings.auto_attach_exact !== false;
        state.catalogError = '';
        root.dispatchEvent(new CustomEvent('fm:contact-tags:updated'));
        root.dispatchEvent(new CustomEvent('fm:contact-settings:updated', { detail:{ track_time_zones:state.trackTimeZones } }));
        toast(lt("contacts_settings_title","Contact settings"), lt("contacts_settings_saved","Saved."), true);
      } catch (error) {
        state.catalogError = error.message;
      } finally {
        render();
      }
    }
    function bindCatalog(){
      const keepPreferences = () => {
        const timeZones = page.querySelector('[data-cti-time-zones]'), autoAttach = page.querySelector('[data-cti-auto-attach]');
        if (timeZones) state.trackTimeZones = timeZones.checked;
        if (autoAttach) state.autoAttachExact = autoAttach.checked;
      };
      host.querySelectorAll('[data-catalog-remove]').forEach(button=>button.addEventListener('click',()=>{collectCatalog();keepPreferences();state.catalog=state.catalog.filter(row=>row.id!==button.dataset.catalogRemove);render();}));
      host.querySelector('[data-catalog-add]')?.addEventListener('click',()=>{
        collectCatalog();keepPreferences();state.catalog.push({id:'tag_'+crypto.randomUUID().replaceAll('-','').slice(0,16),label:lt('contacts_tag_new','New tag'),enabled:true});render();
        const inputs=page.querySelectorAll('[data-catalog-label]');const last=inputs[inputs.length-1];last?.focus();last?.select();
      });
      host.querySelector('[data-cti-save-settings]')?.addEventListener('click',event=>saveSettings(event.currentTarget));
    }
    function collectCatalog(){
      host.querySelectorAll('[data-catalog-id]').forEach(row=>{
        const tag=state.catalog.find(tag=>tag.id===row.dataset.catalogId);if(tag){tag.label=row.querySelector('[data-catalog-label]').value.trim();tag.enabled=row.querySelector('[data-catalog-enabled]').checked;}
      });
    }
    function renderContent(){
      if (state.subtab === 'settings' && canManageTags) {
        page.innerHTML = subTabs() + settingsMarkup();
        bindSubTabs();
        bindCatalog();
        return;
      }
      if (state.subtab === 'settings') state.subtab = 'import';
      if (!api) {
        page.innerHTML = (String(subTabs()) + "<div class=\"cti-error\">" + (globalThis.PlatformLanguage?.htmlText("settings","m_4d69c2b47d6b55","Contact imports are unavailable — the platform API client is missing.") ?? "Contact imports are unavailable — the platform API client is missing.") + "</div>");
        bindSubTabs();
        return;
      }
      if (state.subtab === 'history') {
        page.innerHTML = String(subTabs()) + String(historyMarkup());
        bindSubTabs();
        bindHistory();
        if (!state.historyLoaded && !state.historyLoading && !state.historyError) loadHistory();
        return;
      }
      const body = state.step === 'preview' && state.preview ? previewMarkup() : state.step === 'done' ? doneMarkup() : uploadMarkup();
      page.innerHTML = `${subTabs()}${body}`;
      bindSubTabs();
      bindImport();
    }

    let shownView = '';
    function render(){
      root.PlatformUI?.hideTooltip?.();
      renderContent();
      if (options.tabsHost) {
        const tabs = page.querySelector(':scope > .cti-subtabs');
        tabs?.classList.add(options.tabsStyle === 'header' ? 'cti-subtabs-header' : 'cti-subtabs-bottom');
        options.tabsHost.replaceChildren(...(tabs ? [tabs] : []));
      }
      if (shownView !== state.subtab) { shownView = state.subtab; options.onView?.(state.subtab); }
      // An info icon shows its explanation on a tap too (a phone has no hover).
      host.querySelectorAll('[data-cti-info]').forEach((element) => element.addEventListener('click', (event) => {
        event.preventDefault();
        root.PlatformUI?.showTooltip?.(element, { text:element.dataset.ctiInfo, delay:0 });
      }));
      page.querySelectorAll('.cti-table').forEach(table => {
        const labels = Array.from(table.querySelectorAll('th'), cell => cell.textContent.trim());
        table.querySelectorAll('tbody tr').forEach(row => Array.from(row.cells).forEach((cell,index) => { cell.dataset.label = labels[index] || ''; }));
      });
    }

    render();
    root.PlatformAPI?.contacts?.settings(orgId).then(result=>{state.catalog=result.settings?.tags || [];state.trackTimeZones=result.settings?.track_time_zones===true;state.autoAttachExact=result.settings?.auto_attach_exact!==false;render();}).catch(error=>{state.catalogError=error.message;render();});

    const unregisterRoute = root.Portal?.navigation?.registerHandler?.(`contacts-settings-view:${routeScope}:${options.instanceId || 'default'}`, {
      priority: 450,
      apply: (route) => {
        const matches = routeScope === 'contacts'
          ? route.tab === 'contacts' && ['import','settings'].includes(route.contactsWorkspace)
          : route.tab === 'company_settings' && route.sub === 'contacts';
        if (!matches) return;
        const next = viewOf(route[routeViewKey]) || viewOf(options.initialSubtab) || 'import';
        if (next !== state.subtab) setSubtab(next, { updateRoute: false });
      }
    });
    return {
      destroy(){
        if (typeof unregisterRoute === 'function') unregisterRoute();
        delete host.dataset.contactsMounted;
        host.innerHTML = '';
        options.tabsHost?.replaceChildren();
      }
    };
  }

  root.FirstMateContactsSettings = { mount };
})(window);
