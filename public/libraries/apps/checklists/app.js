/* public/libraries/apps/checklists/app.js
 * Office-side project checklist workspace. Shows every field checklist for a
 * project (crew and supervisor), who completed each item, and full editing.
 * Desktop-first layout; fully usable on mobile.
 */
(function(){
  const runtime = window.FirstMateEmbeddableApps;
  const Portal = window.Portal;
  if (!runtime?.registerApp || !Portal) return;

  const clean = (value) => String(value ?? '').trim();
  const arr = (value) => Array.isArray(value) ? value : [];
  const obj = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const esc = (value) => runtime.escapeHtml ? runtime.escapeHtml(value) : clean(value).replace(/[&<>"']/g, '');
  const first = (...values) => values.find((value) => clean(value)) ?? '';
  const showToast = (title, message, ok = true) => Portal.ui?.showToast?.(title, message, ok);
  // Haptics first (FM-449): the phone's tap fires before anything waits on the network, and is never waited on.
  const haptic = () => { try { window.PhoneFeatures?.haptic?.()?.catch?.(() => {}); } catch (_) {} };
  // A button whose answer has to come from the server shows it is working the moment it is tapped (FM-449).
  const busy = (button) => {
    if (!button) return () => {};
    const icon = button.querySelector('i');
    const iconClass = icon?.className;
    const html = icon ? '' : button.innerHTML;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    if (icon) icon.className = 'fas fa-circle-notch fa-spin';
    else button.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i>';
    return () => {
      button.disabled = false;
      button.removeAttribute('aria-busy');
      if (icon) icon.className = iconClass;
      else button.innerHTML = html;
    };
  };
  // A switch flips the moment it is tapped and says which way it now points; a failed save re-renders it back.
  const flipSwitch = (button) => {
    const on = !button.classList.contains('on');
    button.classList.toggle('on', on);
    button.setAttribute('aria-pressed', String(on));
    return on;
  };
  // A photo or video requirement on an item (its "Require media" switch), and the one "Require photos" gives every item.
  const isMediaRequirement = (entry) => clean(entry?.kind) === 'media'
    || ['photo','video'].includes(clean(entry?.kind))
    || arr(entry?.allowed_kinds).some((kind) => ['photo','video'].includes(clean(kind)));
  const PHOTO_REQUIREMENT = Object.freeze({ id:'required_media', kind:'media', allowed_kinds:Object.freeze(['photo']), min_count:1 });
  const statusError = (error, fallback) => clean(error?.data?.message || error?.message || fallback || 'Something went wrong.');
  const shortDate = (value) => {
    const date = new Date(clean(value));
    return Number.isFinite(date.getTime()) ? date.toLocaleDateString([], { month:'short', day:'numeric' }) : '';
  };
  const orgId = (context = {}) => clean(context.orgId || window.__APP?.userOrgId || window.__APP?.orgId);
  const projectId = (context = {}) => clean(context.projectId || context.project?.id || context.entityId);
  const userId = (context = {}) => clean(context.currentUser?.id || Portal.currentUser?.id || window.__APP?.userId);
  const labelize = (value) => clean(value).replace(/[_-]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
  const records = (value, ...keys) => {
    if (Array.isArray(value)) return value;
    for (const key of keys) if (Array.isArray(value?.[key])) return value[key];
    return [];
  };
  const assignmentEligibility = (policyValue, legacyRoleIds = []) => {
    const policy = obj(policyValue);
    const tokens = new Set(arr(legacyRoleIds).map((id) => `role:${clean(id)}`).filter((token) => token !== 'role:'));
    const customRules = [];
    arr(policy.rules).forEach((ruleValue) => {
      const rule = obj(ruleValue);
      const complex = arr(rule.subject_ids).length || arr(rule.kind_ids).length || arr(rule.assignment_tag_ids).length || arr(rule.capability_scope_ids).length;
      if (complex) { customRules.push(rule); return; }
      arr(rule.role_ids).forEach((id) => tokens.add(`role:${clean(id)}`));
      arr(rule.group_kind_ids).forEach((id) => tokens.add(`group:${clean(id)}`));
      if (!arr(rule.role_ids).length && !arr(rule.group_kind_ids).length) {
        arr(rule.subject_types).forEach((type) => tokens.add(`subject:${clean(type)}`));
      }
    });
    return { tokens:[...tokens].filter((token) => !token.endsWith(':')), customRules };
  };
  const assignmentRuleForToken = (token, index) => {
    const separator = token.indexOf(':');
    const type = token.slice(0, separator);
    const id = token.slice(separator + 1);
    if (type === 'role') return { id:`eligible_role_${id}`, subject_types:['organization_user'], role_ids:[id] };
    if (type === 'group') return { id:`eligible_group_${id}`, subject_types:['resource_group'], group_kind_ids:[id] };
    if (type === 'subject') return { id:`eligible_${id}_${index + 1}`, subject_types:[id] };
    return null;
  };

  const RATING_ICONS = { good:'fa-check', neutral:'fa-minus', bad:'fa-xmark' };
  const RATING_WORDS = { good:'Good', neutral:'Okay', bad:'Needs work' };
  const renderMarkdown = raw => window.FMMarkdown.render(raw);
  const formatMarkdown = (textarea, format) => {
    const value = textarea.value;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const selected = value.slice(start, end);
    const replace = (text, selectStart, selectEnd) => {
      textarea.setRangeText(text, start, end, 'end');
      textarea.focus();
      textarea.setSelectionRange(start + selectStart, start + selectEnd);
      textarea.dispatchEvent(new Event('input', { bubbles:true }));
    };
    const wrap = (before, after, placeholder) => {
      const content = selected || placeholder;
      replace(`${before}${content}${after}`, before.length, before.length + content.length);
    };
    const prefixLines = (prefix) => {
      const lineStart = value.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
      const nextBreak = value.indexOf('\n', end);
      const lineEnd = nextBreak < 0 ? value.length : nextBreak;
      const block = value.slice(lineStart, lineEnd);
      const lines = block.split('\n');
      const replacement = lines.map((line, index) => `${typeof prefix === 'function' ? prefix(index) : prefix}${line}`).join('\n');
      textarea.setSelectionRange(lineStart, lineEnd);
      textarea.setRangeText(replacement, lineStart, lineEnd, 'select');
      textarea.focus();
      textarea.dispatchEvent(new Event('input', { bubbles:true }));
    };
    if (format === 'bold') wrap('**', '**', 'bold text');
    else if (format === 'italic') wrap('*', '*', 'italic text');
    else if (format === 'strike') wrap('~~', '~~', 'struck text');
    else if (format === 'code') wrap('`', '`', 'code');
    else if (format === 'link') {
      const label = selected || 'link text';
      const replacement = `[${label}](https://)`;
      replace(replacement, label.length + 3, replacement.length - 1);
    } else if (format === 'heading') prefixLines('### ');
    else if (format === 'bullet') prefixLines('- ');
    else if (format === 'number') prefixLines((index) => `${index + 1}. `);
    else if (format === 'quote') prefixLines('> ');
  };

  const css = `
    .fmcl-panel{height:100%;min-height:0;overflow:hidden}
    .fmcl-shell{height:100%;min-height:0;overflow:hidden;background:#f5f7fa;color:#101828;font-family:inherit}
    .fmcl-page{width:100%;height:100%;min-height:0;box-sizing:border-box;display:flex;flex-direction:column}
    .fmcl-head{display:flex;align-items:center;justify-content:space-between;gap:14px;flex:none;flex-wrap:wrap;padding:14px 18px;background:transparent}.fmcl-head-title{min-width:0;display:flex;align-items:center;gap:11px}.fmcl-head-title>i{width:36px;height:36px;border-radius:10px;background:var(--primary,#d93025);color:var(--on-primary,#fff);display:grid;place-items:center;font-size:15px}.fmcl-head-title strong{font-size:18px;line-height:1.15;font-weight:1000}.fmcl-head-actions{margin-left:auto;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
    .fmcl-content{min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-gutter:stable;display:grid;gap:16px;align-content:start;padding:14px 18px 18px}
    .fmcl-sub{margin:5px 0 0;color:#667085;font-size:12px;font-weight:800}
    .fmcl-btn{min-height:38px;border:1px solid rgba(15,23,42,.12);border-radius:11px;background:#fff;color:#344054;padding:0 13px;display:inline-flex;align-items:center;justify-content:center;gap:7px;font:inherit;font-size:12px;font-weight:1000;cursor:pointer;box-sizing:border-box;transition:border-color .15s,color .15s,background .15s}
    .fmcl-btn:hover{border-color:rgba(var(--primary-rgb,217,48,37),.35);color:var(--primary-readable,var(--primary,#d93025))}
    .fmcl-btn.primary{border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:var(--on-primary,#fff)}
    .fmcl-btn.ghost{background:transparent;border-color:transparent}
    .fmcl-btn.danger{color:#b42318;border-color:#fecdca}
    .fmcl-btn.voice{background:#101828;color:#fff;border-color:#101828}.fmcl-btn.new-checklist{width:38px;padding:0}.fmcl-btn.new-audio{width:38px;background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff);padding:0}
    .fmcl-btn:disabled{opacity:.45;cursor:not-allowed}
    .fmcl-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;align-items:start}
    .fmcl-masonry-source{display:contents}
    .fmcl-masonry-column{min-width:0;display:flex;flex-direction:column;gap:14px}
    .fmcl-card{position:relative;width:100%;display:block;min-width:0;border:1px solid rgba(15,23,42,.085);border-radius:18px;background:#fff;box-shadow:0 10px 26px rgba(15,23,42,.05);padding:15px;box-sizing:border-box}.fmcl-card.menu-open{z-index:30}
    .fmcl-cl-head{display:flex;align-items:center;gap:11px}
    .fmcl-cl-icon{width:38px;height:38px;border:0;border-radius:12px;background:rgba(var(--primary-rgb,217,48,37),.09);color:var(--primary-readable,var(--primary,#d93025));display:grid;place-items:center;font-size:13px;flex:none;padding:0;cursor:pointer;transition:background .15s,transform .15s}.fmcl-cl-icon:hover{background:rgba(var(--primary-rgb,217,48,37),.15)}
    .fmcl-cl-copy{min-width:0;flex:1}
    .fmcl-list-title{display:block;width:100%;height:30px;margin:0 -7px;box-sizing:border-box;border:1px solid transparent;border-radius:8px;background:transparent;color:#101828;padding:0 6px;font:inherit;font-size:14px;font-weight:1000;outline:none;cursor:text;text-overflow:ellipsis;transition:border-color .15s,background .15s,box-shadow .15s}.fmcl-list-title:hover{border-color:#d0d5dd;background:#fff}.fmcl-list-title:focus{border-color:var(--primary,#d93025);background:#fff;box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.08)}.fmcl-list-title.untitled{border-color:#d0d5dd;color:#98a2b3;font-style:italic}.fmcl-list-title::placeholder{color:#98a2b3;opacity:1}
    .fmcl-cl-copy span{display:block;margin-top:2px;color:#667085;font-size:10px;font-weight:850}
    .fmcl-cl-copy .fmcl-default-tag{display:inline-flex;align-items:center;gap:4px;margin:1px 0 0;padding:1px 7px;border-radius:999px;background:#f2f4f7;color:#667085;font-size:9px;font-weight:850;letter-spacing:.02em;cursor:default}.fmcl-cl-copy .fmcl-default-tag i{font-size:8px;color:#98a2b3}
    /* GP-502: the tags under a checklist's title (Default, the sign-off, Deleted) are one wrapping row of small pills. */
    .fmcl-cl-copy .fmcl-cl-tags{display:flex;flex-wrap:wrap;align-items:center;gap:3px 5px;min-width:0;margin:1px 0 0;color:inherit;font-size:inherit}.fmcl-cl-tags>*{flex:none}
    .fmcl-count{font-size:11px;font-weight:1000;color:#475467;font-variant-numeric:tabular-nums}
    .fmcl-pills{display:flex;gap:5px;flex-wrap:wrap;margin-top:10px;align-items:center}
    .fmcl-pill{display:inline-flex;align-items:center;gap:5px;border-radius:999px;background:#f2f4f7;color:#475467;padding:4px 9px;font-size:9px;font-weight:1000;text-transform:uppercase;letter-spacing:.03em;border:0;cursor:default}
    .fmcl-pill.blue{background:#eff8ff;color:#175cd3}
    .fmcl-pill.purple{background:#fdf4ff;color:#9f1ab1}
    .fmcl-pill.toggle{cursor:pointer;transition:background .15s,color .15s}
    .fmcl-pill.toggle.on{background:#ecfdf3;color:#067647}
    .fmcl-card-actions{display:flex;align-items:center;gap:4px 9px;flex-wrap:wrap;margin-top:8px;padding-top:7px;border-top:1px solid #f0f1f3}.fmcl-menu-wrap{position:relative;display:inline-flex;min-width:0}
    .fmcl-status-tag{display:inline-flex;align-items:center;border-radius:999px;background:#f2f4f7;color:#667085;padding:5px 9px;font-size:9px;font-weight:1000;text-transform:uppercase;letter-spacing:.04em}
    .fmcl-config-btn{min-width:0;min-height:25px;border:0;border-radius:6px;background:transparent;color:#475467;padding:0 3px;display:inline-flex;align-items:center;gap:5px;white-space:nowrap;font:inherit;font-size:9px;font-weight:950;cursor:pointer}
    .fmcl-config-btn:hover,.fmcl-config-btn.open{color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217,48,37),.05)}
    .fmcl-config-btn.customer.on{color:#067647}
    .fmcl-config-btn i:last-child{font-size:8px;color:#98a2b3}
    .fmcl-cl-tools{margin-left:auto;display:flex;align-items:center;gap:7px;flex:none}.fmcl-icon-btn.voice-update{width:42px;height:42px;border-radius:12px;border-color:rgba(var(--primary-rgb,217,48,37),.24);background:rgba(var(--primary-rgb,217,48,37),.08);color:var(--primary-readable,var(--primary,#d93025));font-size:16px}@media(hover:hover){.fmcl-icon-btn.voice-update:hover{border-color:var(--primary,#d93025);color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217,48,37),.13)}}
    .fmcl-assignment{display:none;position:absolute;z-index:40;top:calc(100% + 5px);left:0;width:min(450px,calc(100vw - 54px));border:1px solid #e4e7ec;border-radius:11px;background:#fff;padding:8px;gap:7px;box-shadow:0 14px 32px rgba(15,23,42,.16)}
    .fmcl-assignment.open{display:grid}
    .fmcl-assignment-top{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px 18px;margin-bottom:2px}.fmcl-assignment-stack{display:grid;gap:11px}.fmcl-assignment-field{display:grid;gap:5px;min-width:0}
    .fmcl-setting-row{display:flex;align-items:center;justify-content:space-between;gap:12px;border:1px solid #e4e7ec;border-radius:10px;background:#fff;padding:9px 10px}.fmcl-setting-row>span{min-width:0}.fmcl-setting-row strong{display:block;font-size:10px}.fmcl-setting-row small{display:block;margin-top:2px;color:#667085;font-size:8px;font-weight:800;line-height:1.4}
    .fmcl-switch{width:38px;height:22px;flex:none;border:0;border-radius:999px;background:#d0d5dd;padding:3px;cursor:pointer;transition:background .18s}.fmcl-switch:before{content:"";display:block;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(16,24,40,.24);transition:transform .18s}.fmcl-switch.on{background:#12b76a}.fmcl-switch.on:before{transform:translateX(16px)}.fmcl-switch:disabled{opacity:.42;cursor:not-allowed}
    .fmcl-cl-copy .fmcl-signature{display:inline-flex;align-items:center;gap:4px;max-width:140px;margin:1px 0 0;padding:1px 7px;border:0;border-radius:999px;background:#fffaeb;color:#b54708;font:inherit;font-size:9px;font-weight:850;line-height:inherit;letter-spacing:.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:default}.fmcl-cl-copy .fmcl-signature i{font-size:8px}.fmcl-cl-copy .fmcl-signature.signed{background:#ecfdf3;color:#027a48}
    .fmcl-cl-copy button.fmcl-signature{cursor:pointer}.fmcl-cl-copy button.fmcl-signature:hover,.fmcl-cl-copy button.fmcl-signature.open{background:#fef0c7}
    .fmcl-sign{display:grid;gap:8px;margin:2px 0 10px;border:1px solid #fedf89;border-radius:12px;background:#fffcf5;padding:10px}.fmcl-sign strong{display:flex;align-items:center;gap:6px;color:#101828;font-size:12px;font-weight:1000}.fmcl-sign-note{display:flex;align-items:center;gap:7px;color:#93370d;font-size:12px;font-weight:800}.fmcl-sign input{min-height:40px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;padding:0 11px;font:inherit;font-size:14px;color:#101828;box-sizing:border-box;width:100%}.fmcl-sign canvas{display:block;width:100%;height:150px;border:1px dashed #98a2b3;border-radius:10px;background:#fff;touch-action:none;cursor:crosshair;box-sizing:border-box}.fmcl-sign-actions{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap}
    .fmcl-assignees{display:flex;gap:5px;flex-wrap:wrap}
    .fmcl-assignee{border:1px solid #d0d5dd;border-radius:999px;background:#fff;color:#344054;padding:5px 8px;font:inherit;font-size:9px;font-weight:950;cursor:pointer}
    .fmcl-assignee i{margin-left:4px;color:#98a2b3}
    .fmcl-compact-field{min-width:0;display:grid;gap:5px}.fmcl-compact-label{display:flex;align-items:center;gap:5px;color:#475467;font-size:9px;font-weight:1000;text-transform:uppercase;letter-spacing:.035em}.fmcl-help{color:#98a2b3;font-size:9px;cursor:help}.fmcl-compact-toggle{height:34px;border:1px solid #e4e7ec;border-radius:9px;background:#fff;padding:0 9px;display:flex;align-items:center;justify-content:space-between;gap:8px;color:#344054;font-size:10px;font-weight:950}.fmcl-eligibility{display:flex;align-items:center;gap:5px;flex-wrap:wrap}.fmcl-type-chip{border:1px solid #b2ddff;border-radius:999px;background:#eff8ff;color:#175cd3;padding:5px 8px;display:inline-flex;align-items:center;gap:5px;font:inherit;font-size:9px;font-weight:950}.fmcl-type-chip button{border:0;background:none;color:inherit;padding:0;cursor:pointer}.fmcl-field-editing{display:inline-flex;align-items:center;gap:8px;color:#475467;font-size:9px;font-weight:950}.fmcl-field-editing .fmcl-switch{transform:scale(.9);transform-origin:right center}
    .fmcl-expand-picker{position:relative;width:27px;height:29px;z-index:1;transition:width .24s cubic-bezier(.22,1,.36,1),z-index 0s .24s}.fmcl-expand-picker.open{width:min(220px,100%);z-index:12;transition:width .24s cubic-bezier(.22,1,.36,1),z-index 0s}.fmcl-expand-trigger{width:100%;height:29px;border:1px dashed #98a2b3;border-radius:999px;background:#fff;color:#667085;padding:0;display:flex;align-items:center;justify-content:center;gap:7px;overflow:hidden;cursor:pointer;font:inherit;font-size:9px;font-weight:950;white-space:nowrap;transition:border-color .2s,background .2s,color .2s}.fmcl-expand-trigger i{flex:none;transition:transform .24s}.fmcl-expand-trigger span{max-width:0;opacity:0;overflow:hidden;transition:max-width .24s cubic-bezier(.22,1,.36,1),opacity .14s}.fmcl-expand-picker.open .fmcl-expand-trigger{justify-content:flex-start;padding:0 10px;border-style:solid;border-color:#b2ddff;background:#eff8ff;color:#175cd3}.fmcl-expand-picker.open .fmcl-expand-trigger i{transform:rotate(45deg)}.fmcl-expand-picker.open .fmcl-expand-trigger span{max-width:160px;opacity:1}.fmcl-picker-options{position:absolute;top:calc(100% + 5px);left:0;width:100%;max-height:190px;overflow:auto;box-sizing:border-box;border:1px solid #e4e7ec;border-radius:10px;background:#fff;padding:4px;box-shadow:0 12px 26px rgba(15,23,42,.16);opacity:0;transform:translateY(-5px) scale(.98);transform-origin:top left;pointer-events:none;transition:opacity .16s,transform .2s cubic-bezier(.22,1,.36,1)}.fmcl-expand-picker.open .fmcl-picker-options{opacity:1;transform:none;pointer-events:auto}.fmcl-picker-options button,.fmcl-picker-empty{width:100%;min-height:30px;border:0;border-radius:7px;background:transparent;color:#344054;padding:6px 8px;display:flex;align-items:center;text-align:left;font:inherit;font-size:9px;font-weight:900;cursor:pointer}.fmcl-picker-options button:hover{background:#f2f4f7;color:#101828}.fmcl-picker-empty{color:#98a2b3;cursor:default}
    .fmcl-customer{display:none;position:absolute;z-index:40;top:calc(100% + 5px);left:0;width:min(320px,calc(100vw - 54px));border:1px solid #e4e7ec;border-radius:11px;background:#fff;padding:8px;box-shadow:0 14px 32px rgba(15,23,42,.16)}
    .fmcl-customer.open{display:block}
    .fmcl-customer-controls{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:7px}.fmcl-customer-controls.disabled>*:not(:first-child){opacity:.45;pointer-events:none}
    .fmcl-customer-levels{display:flex;align-items:center;gap:5px;flex-wrap:wrap}.fmcl-customer-levels button{min-height:26px;border:1px solid #d0d5dd;border-radius:999px;background:#fff;color:#667085;padding:0 9px;font:inherit;font-size:9px;font-weight:950;cursor:pointer;white-space:nowrap}.fmcl-customer-levels button.on{border-color:#b2ddff;background:#eff8ff;color:#175cd3}
    .fmcl-icon-btn{width:32px;height:32px;border:1px solid #e4e7ec;border-radius:9px;background:#fff;color:#667085;display:grid;place-items:center;cursor:pointer;transition:color .15s,border-color .15s}
    @media(hover:hover){.fmcl-icon-btn:hover{color:#101828;border-color:#c7ced6}}
    .fmcl-icon-btn.danger{color:#b42318}
    .fmcl-items{margin-top:7px;display:grid;grid-template-columns:minmax(0,1fr);gap:3px}
    .fmcl-item{border:1px solid #e4e7ec;border-radius:8px;background:#fff;transition:border-color .2s,background .25s}
    .fmcl-item.done{background:#fbfefc}
    .fmcl-item.bad{border-color:#fecdca}
    .fmcl-item-main{min-height:29px;box-sizing:border-box;display:flex;align-items:center;gap:4px;padding:3px 5px}
    .fmcl-check{width:18px;height:18px;flex:none;border:2px solid #d0d5dd;border-radius:5px;background:#fff;display:grid;place-items:center;color:#fff;font-size:8px;cursor:pointer;padding:0;transition:background .18s,border-color .18s,transform .12s}
    .fmcl-check:active{transform:scale(.88)}
    .fmcl-item.done .fmcl-check{background:#12b76a;border-color:#12b76a}
    .fmcl-check i{opacity:0;transform:scale(.4);transition:opacity .15s,transform .22s cubic-bezier(.34,1.56,.64,1)}
    .fmcl-item.done .fmcl-check i{opacity:1;transform:scale(1)}
    .fmcl-item.done .fmcl-check.fmcl-pop{animation:fmcl-check-pop .34s cubic-bezier(.34,1.56,.64,1)}
    @keyframes fmcl-check-pop{0%{transform:scale(.8)}55%{transform:scale(1.2)}100%{transform:scale(1)}}
    .fmcl-item.removing,.fmcl-card.removing{opacity:0;transform:scale(.97);pointer-events:none;transition:opacity .18s,transform .18s}
    .fmcl-item.pending{opacity:.6}
    .fmcl-item-copy{min-width:0;flex:1}
    .fmcl-item-copy strong{display:block;font-size:10px;font-weight:950;line-height:1.2}
    .fmcl-item-title{display:flex;align-items:center;gap:3px}.fmcl-title-edit-trigger{width:18px;height:18px;border:0;background:transparent;color:#98a2b3;display:grid;place-items:center;cursor:pointer;opacity:0;font-size:9px;transition:opacity .15s,color .15s}.fmcl-item:hover .fmcl-title-edit-trigger,.fmcl-title-edit-trigger:focus{opacity:1}.fmcl-title-edit-trigger:hover{color:#344054}
    .fmcl-inline-title{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:5px;align-items:center}.fmcl-inline-title input{width:100%;height:31px;border:1px solid #b2ddff;border-radius:8px;padding:0 8px;font:inherit;font-size:12px;font-weight:900;box-sizing:border-box}.fmcl-inline-title button{width:28px;height:28px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;color:#475467;cursor:pointer}
    .fmcl-item.done.is-todo .fmcl-item-copy strong{color:#98a2b3;text-decoration:line-through}
    .fmcl-item-copy span{display:block;margin-top:2px;color:#667085;font-size:9px;font-weight:850}
    .fmcl-evidence{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:0 11px 9px;padding-top:1px}
    .fmcl-evidence-chip{border:1px solid #e4e7ec;border-radius:999px;background:#f8fafc;color:#475467;min-height:27px;padding:0 9px;display:inline-flex;align-items:center;gap:6px;font:inherit;font-size:9px;font-weight:950;cursor:pointer}
    .fmcl-evidence-chip.met{border-color:#abefc6;background:#ecfdf3;color:#067647}
    .fmcl-evidence-chip i{font-size:10px}
    .fmcl-evidence-count{font-variant-numeric:tabular-nums}
    .fmcl-evidence-recorder:empty{display:none}
    .fmcl-item-action{width:23px;height:23px;border:0;background:transparent;border-radius:6px;padding:0;font-size:10px}.fmcl-item-action:hover{border-color:transparent;background:#f2f4f7}.fmcl-item-tools{display:flex;gap:0;opacity:.48;transition:opacity .15s}.fmcl-item:hover .fmcl-item-tools,.fmcl-item-tools:focus-within{opacity:1}.fmcl-evidence-button.active{background:#fffaeb;color:#b54708}.fmcl-evidence-button.has-files:not(.active){color:#067647}.fmcl-evidence-dot{width:5px;height:5px;border-radius:50%;background:#f79009}
    .fmcl-evidence-drawer{display:none;border-top:1px solid #eaecf0;background:#f8fafc;padding:11px}.fmcl-evidence-drawer.open{display:grid;grid-template-columns:minmax(0,1fr);gap:10px}.fmcl-evidence-title{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}.fmcl-evidence-title strong{font-size:11px}.fmcl-evidence-title span{display:block;margin-top:2px;color:#667085;font-size:9px;font-weight:800}
    .fmcl-requirement-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:7px}.fmcl-requirement-row{border:1px solid #e4e7ec;border-radius:10px;background:#fff;padding:9px}.fmcl-requirement-main{display:flex;align-items:center;justify-content:space-between;gap:10px}.fmcl-requirement-main strong{font-size:10px}.fmcl-requirement-main span{display:block;margin-top:2px;color:#667085;font-size:8px;font-weight:800}.fmcl-media-kinds{display:flex;gap:8px;margin-top:8px;padding-top:8px;border-top:1px solid #eaecf0}.fmcl-check-option{display:flex;align-items:center;gap:5px;color:#475467;font-size:9px;font-weight:900}.fmcl-check-option input{accent-color:var(--primary,#d93025)}
    .fmcl-evidence-actions{display:flex;align-items:center;gap:7px;flex-wrap:wrap}.fmcl-evidence-files{display:flex;gap:5px;flex-wrap:wrap}.fmcl-file-chip{border:1px solid #d0d5dd;border-radius:999px;background:#fff;color:#475467;padding:5px 8px;font-size:8px;font-weight:900}
    /* Rating (GP-458): three small circles in the title row, before the item's actions button, each faintly tinted in
       its colour until chosen and then filled. */
    .fmcl-rate{display:inline-flex;flex:none;align-items:center;gap:4px}
    .fmcl-rate button{width:20px;height:20px;border:0;border-radius:50%;display:grid;place-items:center;font-size:9px;cursor:pointer;padding:0;transition:background .18s,color .18s,transform .12s}
    .fmcl-rate button:active{transform:scale(.9)}
    .fmcl-rate button[data-fmcl-rate=good]{background:#dcfae6;color:#079455}.fmcl-rate button[data-fmcl-rate=neutral]{background:#fef0c7;color:#dc6803}.fmcl-rate button[data-fmcl-rate=bad]{background:#fee4e2;color:#d92d20}
    .fmcl-rate button.on[data-fmcl-rate=good]{background:#12b76a;color:#fff}
    .fmcl-rate button.on[data-fmcl-rate=neutral]{background:#f79009;color:#fff}
    .fmcl-rate button.on[data-fmcl-rate=bad]{background:#d92d20;color:#fff}
    .fmcl-note-line{display:flex;gap:7px;align-items:flex-start;margin:0 11px 9px;padding:8px 10px;border-radius:10px;background:#f8fafc;color:#475467;font-size:11px;font-weight:800;line-height:1.45;cursor:pointer}.fmcl-note-line>i{margin-top:3px;flex:none}.fmcl-note-line .fmcl-markdown{min-width:0;flex:1}
    .fmcl-item.bad .fmcl-note-line{background:#fef3f2;color:#b42318}
    .fmcl-drawer{display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:0fr;transition:grid-template-rows .28s cubic-bezier(.22,1,.36,1)}
    .fmcl-drawer.open{grid-template-rows:1fr}
    .fmcl-drawer>div{min-width:0;overflow:hidden}
    .fmcl-drawer-inner{display:grid;gap:8px;padding:2px 11px 11px}
    .fmcl-note-editor{overflow:hidden;border:1px solid #d0d5dd;border-radius:11px;background:#fff;box-shadow:0 1px 2px rgba(16,24,40,.03);transition:border-color .15s,box-shadow .15s}.fmcl-note-editor:focus-within{border-color:var(--primary,#d93025);box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),.08)}
    .fmcl-md-toolbar{min-height:34px;padding:3px 5px;display:flex;align-items:center;gap:2px;border-bottom:1px solid #eaecf0;background:#f8fafc}.fmcl-md-tools{display:flex;align-items:center;gap:1px;min-width:0;overflow-x:auto}.fmcl-md-tools[hidden]{display:none}.fmcl-md-tool{width:27px;height:27px;flex:none;border:0;border-radius:6px;background:transparent;color:#667085;display:grid;place-items:center;padding:0;font-size:10px;cursor:pointer}.fmcl-md-tool:hover,.fmcl-md-tool:focus-visible{background:#e9edf3;color:#101828;outline:none}.fmcl-md-tool strong,.fmcl-md-tool em{font-size:11px}.fmcl-md-divider{width:1px;height:17px;background:#d0d5dd;margin:0 3px;flex:none}.fmcl-md-modes{margin-left:auto;display:inline-flex;flex:none;padding:2px;border-radius:7px;background:#eaecf0}.fmcl-md-mode{height:23px;border:0;border-radius:5px;background:transparent;color:#667085;padding:0 7px;font:inherit;font-size:8px;font-weight:950;cursor:pointer}.fmcl-md-mode.on{background:#fff;color:#101828;box-shadow:0 1px 2px rgba(16,24,40,.12)}
    .fmcl-note-editor textarea{display:block;width:100%;box-sizing:border-box;border:0;padding:10px 11px;background:#fff;color:#101828;font:inherit;font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;font-size:11px;font-weight:600;line-height:1.55;min-height:94px;resize:vertical;outline:none}.fmcl-note-editor textarea::placeholder{color:#98a2b3;font-family:inherit}
    .fmcl-md-preview{min-height:94px;box-sizing:border-box;padding:10px 11px;background:#fff}.fmcl-md-empty{height:72px;display:grid;place-items:center;color:#98a2b3;font-size:10px;font-weight:800}
    .fmcl-markdown{overflow-wrap:anywhere}.fmcl-markdown p{margin:0 0 5px}.fmcl-markdown p:last-child{margin-bottom:0}.fmcl-markdown ul,.fmcl-markdown ol{margin:2px 0 6px;padding-left:20px}.fmcl-markdown li{margin:1px 0}.fmcl-markdown h3,.fmcl-markdown h4,.fmcl-markdown h5,.fmcl-markdown h6{margin:5px 0 3px;color:#101828;font-size:1em;line-height:1.3}.fmcl-markdown h3{font-size:1.16em}.fmcl-markdown strong{font-weight:1000}.fmcl-markdown a{color:#175cd3;text-decoration:underline;text-underline-offset:2px}.fmcl-markdown code{border-radius:4px;background:#eaecf0;padding:1px 4px;color:#344054;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:.92em}.fmcl-markdown pre{overflow:auto;margin:4px 0 6px;border-radius:7px;background:#101828;padding:8px;color:#f2f4f7}.fmcl-markdown pre code{background:transparent;color:inherit;padding:0}.fmcl-markdown blockquote{margin:3px 0 6px;border-left:3px solid #b2ddff;padding:3px 0 3px 8px;color:#475467}.fmcl-markdown hr{height:1px;border:0;background:#e4e7ec;margin:7px 0}.fmcl-markdown .fmcl-md-task{display:flex;align-items:flex-start;gap:5px;list-style:none;margin-left:-16px}.fmcl-markdown .fmcl-md-task i{margin-top:3px;color:#667085}
    .fmcl-md-help{display:flex;align-items:center;gap:5px;color:#98a2b3;font-size:9px;font-weight:800;margin-right:auto}.fmcl-md-help i{font-size:9px}
    .fmcl-drawer-hint{color:#b42318;font-size:10px;font-weight:900}
    .fmcl-drawer-actions{display:flex;justify-content:flex-end;gap:7px}
    .fmcl-card-body{display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:1fr;opacity:1;transition:grid-template-rows .26s cubic-bezier(.22,1,.36,1),opacity .18s ease}.fmcl-card-body-inner{min-height:0;overflow:visible}.fmcl-card.collapsed .fmcl-card-body{grid-template-rows:0fr;opacity:0}.fmcl-card.collapsed .fmcl-card-body-inner{overflow:hidden}
    .fmcl-card.deleted{background:#f8fafc;border-style:dashed;box-shadow:none}.fmcl-card.deleted .voice-update,.fmcl-card.deleted .fmcl-menu-wrap,.fmcl-card.deleted [data-fmcl-cl-delete],.fmcl-card.deleted .fmcl-add,.fmcl-card.deleted .fmcl-item-action,.fmcl-card.deleted .fmcl-title-edit-trigger{display:none}.fmcl-card.deleted .fmcl-check,.fmcl-card.deleted .fmcl-rate{pointer-events:none;opacity:.65}.fmcl-card.deleted .fmcl-list-title{cursor:default;color:#667085}.fmcl-cl-copy .fmcl-deleted-tag{display:inline-flex;align-items:center;gap:5px;margin:2px 0 0 0;color:#b42318;font-size:9px;font-weight:950}
    .fmcl-add{margin-top:8px;display:flex;gap:6px;align-items:center}
    .fmcl-add input{flex:1;min-width:0;height:36px;box-sizing:border-box;border:1px solid #d0d5dd;border-radius:10px;padding:0 11px;font:inherit;font-size:12px;font-weight:850;outline:none}
    .fmcl-add input:focus{border-color:var(--primary,#d93025);box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),.08)}
    .fmcl-item-type-toggle{height:32px;display:inline-flex;align-items:center;border:1px solid #d0d5dd;border-radius:9px;background:#f2f4f7;padding:2px;box-sizing:border-box}.fmcl-item-type-toggle button{height:26px;border:0;border-radius:7px;background:transparent;color:#667085;padding:0 8px;font:inherit;font-size:9px;font-weight:950;cursor:pointer}.fmcl-item-type-toggle button.on{background:#fff;color:#101828;box-shadow:0 1px 3px rgba(16,24,40,.13)}
    .fmcl-tabs{display:flex;align-items:center;gap:6px;overflow-x:auto;flex:none;margin:12px 18px 0;padding:1px 0 3px;scrollbar-width:thin}
    .fmcl-tab{height:34px;max-width:210px;flex:none;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#667085;padding:0 11px;display:inline-flex;align-items:center;gap:6px;font:inherit;font-size:10px;font-weight:950;white-space:nowrap;cursor:pointer}
    .fmcl-tab span{overflow:hidden;text-overflow:ellipsis}.fmcl-tab.active{border-color:#101828;background:#101828;color:#fff}
    .fmcl-grid.detail{display:block}.fmcl-grid.detail .fmcl-card{display:block;width:100%}.fmcl-card.detail .fmcl-items{grid-template-columns:repeat(2,minmax(0,1fr));align-items:start}.fmcl-card.detail .fmcl-add{max-width:620px}
    .fmcl-empty-voice{min-height:180px;margin-top:9px;border:1px dashed rgba(var(--primary-rgb,217,48,37),.32);border-radius:14px;background:linear-gradient(145deg,rgba(var(--primary-rgb,217,48,37),.035),#fff);display:grid;place-items:center;padding:18px;box-sizing:border-box}.fmcl-empty-voice-inner{display:grid;justify-items:center;gap:10px;text-align:center;color:#475467;font-size:12px;font-weight:900}.fmcl-empty-voice-button{width:72px;height:72px;border:0;border-radius:22px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:27px;cursor:pointer;box-shadow:0 13px 28px rgba(var(--primary-rgb,217,48,37),.22)}.fmcl-empty-voice-mount{width:100%}.fmcl-empty-voice:has(>:where(.fmcl-empty-voice-mount)>:is(.fm-an-inline,.fm-as-processing)) .fmcl-empty-voice-inner{display:none}
    .fmcl-field{display:grid;gap:5px;color:#667085;font-size:9px;font-weight:1000;text-transform:uppercase;letter-spacing:.05em}
    .fmcl-field input,.fmcl-field select{height:38px;box-sizing:border-box;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#101828;padding:0 10px;font:inherit;font-size:12px;font-weight:850;text-transform:none;letter-spacing:0;outline:none}
    .fmcl-state{min-height:150px;display:grid;place-items:center;color:#667085;text-align:center;padding:24px}
    .fmcl-state>div{display:grid;justify-items:center;gap:8px}
    .fmcl-voice-mount:empty{display:none}
    .fmcl-voice-mount{margin-top:10px}
    .fm-as-processing{min-height:54px;border:1px solid #d0d5dd;border-radius:13px;background:#fff;display:flex;align-items:center;justify-content:center;gap:9px;color:#344054;font-size:11px;font-weight:950}
    .fmcl-spinner{width:24px;height:24px;border:3px solid #e4e7ec;border-top-color:var(--primary,#d93025);border-radius:999px;animation:fmcl-spin .8s linear infinite}
    @keyframes fmcl-spin{to{transform:rotate(360deg)}}
    @media(max-width:900px){.fmcl-card.detail .fmcl-items{grid-template-columns:minmax(0,1fr)}}
    @media(max-width:760px){.fmcl-grid{grid-template-columns:1fr}.fmcl-card-actions{flex-wrap:wrap;position:relative}.fmcl-card-actions .fmcl-menu-wrap{position:static}.fmcl-assignment,.fmcl-customer{right:0;width:auto;box-sizing:border-box}.fmcl-assignment-top{justify-content:space-between}}
    .fmcl-btn.fmcl-settings-btn{width:38px;padding:0}
    .fmcl-settings .fmcl-head-title>div{min-width:0;display:grid;gap:2px}.fmcl-settings .fmcl-head-title .fmcl-sub{margin:0}
    .fmcl-set-back{width:36px;height:36px;flex:none}
    .fmcl-set-hint{margin:0;color:#667085;font-size:11px;font-weight:750;line-height:1.45}
    .fmcl-set-defaults{display:grid;gap:8px;margin:0;padding:0;list-style:none}
    .fmcl-set-default{display:flex;align-items:center;gap:10px;padding:9px 10px;border:1px solid #eaecf0;border-radius:11px}.fmcl-set-default>i{width:30px;height:30px;border-radius:9px;background:#f2f4f7;color:#475467;display:grid;place-items:center;font-size:12px;flex:none}
    .fmcl-set-default-copy{min-width:0;flex:1;display:grid;gap:2px}.fmcl-set-default-copy strong{font-size:12px;font-weight:950;color:#101828;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fmcl-set-default-copy span{color:#667085;font-size:10px;font-weight:800}
    .fmcl-set-empty{padding:14px;border:1px dashed #d0d5dd;border-radius:11px;color:#667085;font-size:11px;font-weight:800;text-align:center}
    .fmcl-def{display:grid;grid-template-columns:minmax(220px,290px) minmax(0,1fr);gap:16px;align-items:start;max-width:1180px;width:100%;margin:0 auto}
    .fmcl-def-side{border:1px solid rgba(15,23,42,.085);border-radius:18px;background:#fff;box-shadow:0 10px 26px rgba(15,23,42,.05);padding:12px;display:grid;gap:10px;position:sticky;top:0}
    .fmcl-def-side-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:2px 2px 0}.fmcl-def-side-head h3{margin:0;font-size:13px;font-weight:1000;color:#101828}.fmcl-def-side-head .fmcl-btn{min-height:32px;padding:0 11px;font-size:11px}
    .fmcl-def-rows{display:grid;gap:4px}
    .fmcl-def-row{width:100%;display:flex;align-items:center;gap:10px;padding:8px 9px;border:1px solid transparent;border-radius:11px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;transition:background .15s,border-color .15s}
    .fmcl-def-row>i:first-child{width:30px;height:30px;border-radius:9px;background:#f2f4f7;color:#475467;display:grid;place-items:center;font-size:12px;flex:none}
    .fmcl-def-row:hover{background:#f9fafb}.fmcl-def-row.active{border-color:rgba(var(--primary-rgb,217,48,37),.28);background:rgba(var(--primary-rgb,217,48,37),.05)}.fmcl-def-row.active>i:first-child{background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025))}
    .fmcl-def-chevron{margin-left:auto;color:#98a2b3;font-size:10px;display:none}
    .fmcl-def-adopt{border-top:1px solid #f0f1f3;padding-top:8px}.fmcl-def-adopt summary{cursor:pointer;color:#475467;font-size:11px;font-weight:950;padding:4px 2px}.fmcl-def-adopt .fmcl-set-defaults{margin-top:8px}.fmcl-def-adopt .fmcl-set-default{flex-wrap:wrap}.fmcl-def-adopt .fmcl-btn{min-height:30px;font-size:11px}
    .fmcl-def-card{display:grid;grid-template-columns:minmax(0,1fr);gap:4px}.fmcl-def-card .fmcl-cl-icon{cursor:default}.fmcl-def-card .fmcl-cl-copy{display:flex;align-items:center;gap:8px}.fmcl-def-card .fmcl-list-title{flex:1;min-width:0;margin:0}
    .fmcl-def-back{display:none;flex:none}
    .fmcl-def-options{flex-wrap:wrap;gap:10px 22px}.fmcl-def-customer{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}.fmcl-def-editor,.fmcl-def-side{min-width:0}
    .fmcl-def-items{grid-template-columns:minmax(0,1fr) !important}
    .fmcl-def-item .fmcl-item-main{gap:8px;padding:3px 5px 3px 9px}
    .fmcl-def-num{width:18px;flex:none;color:#98a2b3;font-size:10px;font-weight:950;text-align:right;font-variant-numeric:tabular-nums}
    .fmcl-def-item-title{flex:1;min-width:0;height:28px;border:1px solid transparent;border-radius:7px;background:transparent;color:#101828;padding:0 6px;font:inherit;font-size:12px;font-weight:850;outline:none}.fmcl-def-item-title:hover{border-color:#e4e7ec}.fmcl-def-item-title:focus{border-color:var(--primary,#d93025);background:#fff;box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.08)}
    .fmcl-def-type{display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 8px;border-radius:999px;background:#fffaeb;color:#b54708;font-size:9px;font-weight:950;flex:none}
    .fmcl-def-item .fmcl-item-action:disabled{opacity:.3;cursor:default}
    .fmcl-def-add{width:38px;padding:0;flex:none}
    .fmcl-def-card>.fmcl-set-hint{margin-top:8px}
    .fmcl-def-none{background:#fff}
    .fmcl-def-advanced{white-space:nowrap}
    .fmcl-shop-thumb{width:26px;height:26px;flex:none;border-radius:6px;background:#f2f4f7 center/cover no-repeat;color:#98a2b3;display:grid;place-items:center;font-size:10px;margin-left:3px}
    .fmcl-shop-item .fmcl-item-main{gap:7px}.fmcl-item-copy small.fmcl-shop-details{display:block;margin-top:2px;color:#667085;font-size:9px;font-weight:750;line-height:1.3}
    .fmcl-shop-qty{flex:none;max-width:40%;padding:0 4px;color:#344054;font-size:11px;font-weight:950;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums}.fmcl-item.done .fmcl-shop-qty{color:#98a2b3}
    .fmcl-shop-group{display:flex;align-items:baseline;gap:6px;min-width:0;margin:6px 2px 1px;color:#344054;font-size:10px}.fmcl-items>.fmcl-shop-group{grid-column:1/-1}.fmcl-shop-group:first-child{margin-top:0}.fmcl-shop-group i{color:#98a2b3;font-size:9px}.fmcl-shop-group strong{font-weight:1000;white-space:nowrap}.fmcl-shop-group span{min-width:0;color:#667085;font-size:9px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .fmcl-def-shopping{margin-top:10px}
    @media(max-width:760px){.fmcl-def{grid-template-columns:minmax(0,1fr)}.fmcl-def-card .fmcl-cl-icon{display:none}.fmcl-def-card .fmcl-cl-head{gap:8px}.fmcl-def-side{position:static}.fmcl-def.showing-editor .fmcl-def-side,.fmcl-def:not(.showing-editor) .fmcl-def-editor{display:none}.fmcl-def-back{display:grid}.fmcl-def-chevron{display:block}.fmcl-def-item .fmcl-item-tools{opacity:1}}
    .fmcl-phone-tool,.fmcl-cl-copy .fmcl-progress{display:none}
    .fmcl-more-menu,.fmcl-item-menu{display:none;position:absolute;z-index:40;top:calc(100% + 6px);right:0;min-width:210px;border:1px solid #e4e7ec;border-radius:12px;background:#fff;padding:5px;box-shadow:0 14px 32px rgba(15,23,42,.16)}:is(.fmcl-more-menu,.fmcl-item-menu).open{display:grid;gap:2px}:is(.fmcl-more-menu,.fmcl-item-menu) button{min-height:44px;border:0;border-radius:9px;background:transparent;color:#344054;padding:0 12px;display:flex;align-items:center;gap:11px;text-align:left;font:inherit;font-size:14px;font-weight:850;white-space:nowrap;cursor:pointer}:is(.fmcl-more-menu,.fmcl-item-menu) button i{width:16px;color:#667085;text-align:center}:is(.fmcl-more-menu,.fmcl-item-menu) button:hover,:is(.fmcl-more-menu,.fmcl-item-menu) button:active{background:#f2f4f7}:is(.fmcl-more-menu,.fmcl-item-menu) button.danger,:is(.fmcl-more-menu,.fmcl-item-menu) button.danger i{color:#b42318}.fmcl-card.menu-open{z-index:30}
    /* Item actions (GP-435): one three-dots button per item, its menu the same as the checklist's More menu. */
    .fmcl-item-tools.fmcl-menu-wrap{position:relative;flex:none;opacity:1}.fmcl-item-more{position:relative;color:#667085}.fmcl-item-more.has-note{color:#175cd3}.fmcl-item-more.has-files{color:#067647}.fmcl-item-more.open{background:#f2f4f7;color:#101828}.fmcl-item-more .fmcl-evidence-dot{position:absolute;top:3px;right:3px}
    .fmcl-item-menu.up{top:auto;bottom:calc(100% + 6px)}.fmcl-more-menu button i.fmcl-more-state{margin-left:auto;padding-left:14px;width:auto;color:var(--primary-readable,#2563eb)}.fmcl-item-menu-count{margin-left:auto;padding-left:14px;color:#667085;font-size:12px;font-weight:900;font-variant-numeric:tabular-nums}.fmcl-item.menu-open{position:relative;z-index:2}
    @media(min-width:761px){.fmcl-item-menu{min-width:170px}.fmcl-item-menu button{min-height:34px;font-size:12px}}
    /* Phone (GP-276): one header row, a three-button checklist head (dictate, More, options), the who-completes and
       customer-access row behind the options button, and larger type and touch targets. */
    @media(max-width:760px){
      .fmcl-head{flex-wrap:nowrap;gap:8px;padding:10px 12px}.fmcl-head-title>i{width:32px;height:32px;font-size:14px}.fmcl-head-title strong{font-size:16px;white-space:nowrap}.fmcl-head:not(.has-list):has(>:where(.fmcl-head-actions,app-slot)>[data-fmcl-department]) .fmcl-head-title{display:none}
      .fmcl-head-actions{flex:1;min-width:0;flex-wrap:nowrap;justify-content:flex-end;gap:7px}.fmcl-head-actions .fmcl-btn{min-height:40px}.fmcl-head-actions .fmcl-settings-btn,.fmcl-head-actions .new-checklist,.fmcl-head-actions .new-audio{width:40px;flex:none}.fmcl-head-actions .new-audio{font-size:15px}
      /* Checklist settings (GP-436): the title and subtitle shrink with an ellipsis and See Advanced Controls is its
         icon, so the header never runs under the button. */
      .fmcl-settings .fmcl-head-title{flex:1;min-width:0}.fmcl-settings .fmcl-head-title>i{flex:none}.fmcl-settings .fmcl-head-title strong,.fmcl-settings .fmcl-head-title .fmcl-sub{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fmcl-settings .fmcl-head-actions{flex:none}.fmcl-settings .fmcl-def-advanced{width:40px;padding:0;justify-content:center}.fmcl-settings .fmcl-def-advanced span{display:none}
      .fmcl-head-actions [data-fmcl-department]{order:-1;flex:1 1 auto;min-width:0;max-width:100%;padding:0 8px;font-size:13px;font-weight:850;text-overflow:ellipsis;white-space:nowrap;overflow:hidden}
      .fmcl-tabs{margin:2px 12px 0;scrollbar-width:none}.fmcl-tabs::-webkit-scrollbar{display:none}.fmcl-tab{height:38px;padding:0 13px;border-radius:11px;font-size:13px}
      .fmcl-content{gap:12px;padding:12px 12px 18px}.fmcl-masonry-column{gap:12px}
      .fmcl-card{padding:14px;border-radius:16px}
      .fmcl-cl-head{align-items:flex-start;gap:9px}.fmcl-cl-icon{width:36px;height:36px;border-radius:11px}
      .fmcl-cl-copy{display:flex;flex-wrap:wrap;align-items:center;gap:1px 7px}.fmcl-cl-copy .fmcl-cl-tags{gap:3px 7px;margin:0}.fmcl-list-title{flex:1 0 100%;height:36px;margin:0 0 0 -6px;font-size:17px}
      .fmcl-cl-copy .fmcl-default-tag[data-fmcl-default]{gap:0;margin:0;padding:0 1px;background:none;font-size:0}.fmcl-cl-copy .fmcl-default-tag[data-fmcl-default] i{font-size:12px;color:#98a2b3}
      .fmcl-cl-copy .fmcl-progress{display:inline-block;margin:0;color:#475467;font-size:13px;font-weight:850;font-variant-numeric:tabular-nums}
      .fmcl-cl-head .fmcl-cl-tools{gap:6px}.fmcl-cl-head .fmcl-cl-tools [data-fmcl-document],.fmcl-cl-head .fmcl-cl-tools [data-fmcl-send-crew]{display:none}
      .fmcl-cl-head .fmcl-icon-btn,.fmcl-icon-btn.voice-update{width:40px;height:40px;border-radius:12px;font-size:15px}.fmcl-menu-wrap.fmcl-phone-tool{display:inline-flex}.fmcl-icon-btn.fmcl-phone-tool{display:grid}
      .fmcl-icon-btn.open{border-color:var(--primary,#d93025);background:rgba(var(--primary-rgb,217,48,37),.08);color:var(--primary-readable,var(--primary,#d93025))}
      .fmcl-card-actions .fmcl-count,.fmcl-card-actions [data-fmcl-cl-delete]{display:none}.fmcl-card:not(.options-open) .fmcl-card-actions .fmcl-menu-wrap{display:none}.fmcl-card:not(.options-open) .fmcl-card-actions{display:none}
      .fmcl-card.options-open .fmcl-card-actions{display:grid;gap:7px;margin-top:10px;padding-top:10px}.fmcl-card-actions .fmcl-cl-tools{display:none}
      .fmcl-card-actions .fmcl-config-btn{width:100%;min-height:42px;border:1px solid #e4e7ec;border-radius:11px;padding:0 12px;gap:9px;font-size:14px;font-weight:850}.fmcl-card-actions .fmcl-config-btn i:last-child{margin-left:auto;font-size:11px}
      .fmcl-cl-copy .fmcl-signature{margin:0;padding:2px 8px;font-size:11px}.fmcl-cl-copy .fmcl-signature i{font-size:10px}
      .fmcl-compact-label{font-size:11px}.fmcl-field-editing{font-size:13px}.fmcl-customer-levels button{min-height:38px;padding:0 13px;font-size:13px}.fmcl-type-chip,.fmcl-assignee{padding:7px 10px;font-size:12px}.fmcl-expand-picker,.fmcl-expand-trigger{height:34px}.fmcl-expand-picker:not(.open){width:34px}.fmcl-expand-trigger{font-size:12px}.fmcl-picker-options button,.fmcl-picker-empty{min-height:40px;font-size:13px}
      .fmcl-items{gap:6px;margin-top:10px}.fmcl-item{border-radius:11px}
      .fmcl-item-main{min-height:50px;gap:8px;padding:6px 6px 6px 10px}.fmcl-check{width:26px;height:26px;border-radius:7px;font-size:12px}
      .fmcl-item-copy strong{font-size:15px;font-weight:800;line-height:1.3}.fmcl-item-copy span,.fmcl-item-copy small.fmcl-shop-details{font-size:12px}
      .fmcl-item-tools{opacity:.75}.fmcl-item-action{width:36px;height:36px;font-size:14px}.fmcl-title-edit-trigger{width:28px;height:28px;font-size:12px}
      .fmcl-rate{gap:6px}.fmcl-rate button{width:26px;height:26px;font-size:11px}
      .fmcl-note-line{font-size:13px}.fmcl-evidence-chip{min-height:36px;font-size:12px}.fmcl-note-editor textarea{font-size:15px}
      .fmcl-card-body{grid-template-columns:minmax(0,1fr)}.fmcl-add{margin-top:12px;gap:7px}.fmcl-add input{width:0;height:44px;font-size:16px}.fmcl-item-type-toggle{height:44px}.fmcl-item-type-toggle button{height:38px;padding:0 10px;font-size:12px}.fmcl-add .fmcl-btn{width:44px;min-height:44px;padding:0;flex:none}
      .fmcl-shop-qty{font-size:13px}.fmcl-shop-group{font-size:12px}.fmcl-shop-group span{font-size:11px}
    }
    /* Phone (GP-418): nothing may be wider than the screen. Every grid that holds a card's rows sizes its one column
       minmax(0,1fr) (above), the list scrolls only up and down, and the rows that carried too much in one line
       (shopping items, the note toolbar) take a second line instead of pushing the card sideways. A rating item keeps
       its three small circles in the title row (GP-458): the title wraps instead. */
    @media(max-width:760px){
      .fmcl-shell{-webkit-tap-highlight-color:transparent}
      .fmcl-content{overflow-x:hidden;scrollbar-gutter:auto;scroll-padding-top:12px}
      .fmcl-tabs{padding-right:24px;-webkit-mask-image:linear-gradient(90deg,#000 calc(100% - 28px),transparent);mask-image:linear-gradient(90deg,#000 calc(100% - 28px),transparent)}
      .fmcl-shop-group{align-items:flex-start;margin:8px 2px 2px}.fmcl-shop-group i{margin-top:3px}.fmcl-shop-group span{white-space:normal;line-height:1.35}
      /* Every checklist (GP-431, GP-452): full-width rows split by thin lines instead of a bordered card each, the
         check and the actions button on the card's edges. The settings item editor keeps its rows. */
      .fmcl-items:not(.fmcl-def-items){gap:0;margin-top:6px}
      .fmcl-item:not(.fmcl-def-item){border:0;border-bottom:1px solid #eaecf0;border-radius:0;background:transparent}.fmcl-item:not(.fmcl-def-item):last-child{border-bottom:0}
      .fmcl-item.is-todo:not(.fmcl-def-item)>.fmcl-item-main{padding:8px 0}.fmcl-item:not(.fmcl-def-item) .fmcl-drawer-inner{padding:2px 0 12px}.fmcl-item:not(.fmcl-def-item) .fmcl-evidence-drawer{margin-bottom:10px;border:0;border-radius:12px}
      /* Shopping lists (GP-431): a small picture, the amount as one plain line under the name (the material's details
         stay off the phone) and the item's actions button (GP-435). */
      .fmcl-shop-item .fmcl-item-main{display:grid;grid-template-columns:auto auto minmax(0,1fr) auto;grid-template-areas:"check thumb copy tools" "check thumb qty tools";column-gap:0;row-gap:1px;min-height:0;padding:8px 0}
      .fmcl-shop-item .fmcl-check{grid-area:check;margin-right:11px}.fmcl-shop-item .fmcl-shop-thumb{grid-area:thumb;width:28px;height:28px;margin:0 10px 0 0;border-radius:7px;font-size:11px}.fmcl-shop-item .fmcl-item-copy{grid-area:copy;align-self:end;margin-right:4px}.fmcl-shop-item .fmcl-item-tools{grid-area:tools}
      .fmcl-shop-item .fmcl-item-copy small.fmcl-shop-details{display:none}.fmcl-shop-item .fmcl-item-action{width:32px}
      .fmcl-shop-item .fmcl-shop-qty{grid-area:qty;justify-self:start;align-self:start;max-width:100%;margin-right:4px;padding:0;color:#475467;font-size:13px;font-weight:750;line-height:1.3}
      .fmcl-item:not(.is-todo)>.fmcl-item-main{display:grid;grid-template-columns:minmax(0,1fr) auto auto;grid-template-areas:"copy rate tools";align-items:center;column-gap:6px;padding:9px 6px 10px 12px}.fmcl-item:not(.is-todo,.fmcl-def-item)>.fmcl-item-main{padding:9px 0 10px}
      .fmcl-item:not(.is-todo) .fmcl-item-copy{grid-area:copy}.fmcl-item:not(.is-todo) .fmcl-item-tools{grid-area:tools}
      .fmcl-item:not(.is-todo) .fmcl-rate{grid-area:rate}
      .fmcl-drawer-inner{padding:2px 10px 12px}
      .fmcl-md-toolbar{flex-wrap:wrap;gap:4px;padding:5px}.fmcl-md-modes{order:-1;width:100%;margin:0;display:grid;grid-template-columns:1fr 1fr;border-radius:9px;box-sizing:border-box}.fmcl-md-mode{height:32px;border-radius:7px;font-size:13px}
      .fmcl-md-tools{flex:1 1 100%;justify-content:space-between;overflow:visible}.fmcl-md-tool{width:32px;height:36px;font-size:13px}.fmcl-md-tool strong,.fmcl-md-tool em{font-size:14px}.fmcl-md-divider{margin:0}
      .fmcl-md-preview{font-size:14px}.fmcl-md-help{font-size:11px}.fmcl-drawer-actions{align-items:center;flex-wrap:wrap}.fmcl-drawer-actions .fmcl-btn{min-height:42px;font-size:14px}.fmcl-drawer-hint{font-size:13px}
      .fmcl-evidence-drawer{padding:12px 10px}.fmcl-evidence-title strong{font-size:14px}.fmcl-evidence-title span{font-size:12px;line-height:1.35}.fmcl-evidence-title .fmcl-icon-btn{width:38px;height:38px;flex:none}
      .fmcl-requirement-row{padding:11px 12px}.fmcl-requirement-main strong{font-size:13px}.fmcl-requirement-main span span{font-size:12px;line-height:1.35}.fmcl-check-option{font-size:13px}.fmcl-media-kinds{flex-wrap:wrap;gap:8px 14px}
      .fmcl-evidence-actions .fmcl-btn{min-height:42px;font-size:14px}.fmcl-evidence-drawer .fmcl-sub{font-size:12px}.fmcl-file-chip{padding:7px 10px;font-size:12px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;box-sizing:border-box}.fmcl-evidence-chip{max-width:100%}
      .fmcl-inline-title input{height:40px;font-size:16px}.fmcl-inline-title button{width:40px;height:40px}
    }
    /* Phone (GP-459), like Ops lists: the list on screen heads the tab (its title and progress, the options filter and
       dictate) beside New, Send and Download, then More at the far right (GP-460); the card has no head of its own and
       the strip of lists sits at the bottom. */
    .fmcl-head.has-list{position:relative}.fmcl-send-menu{z-index:60;min-width:190px}
    @media(max-width:760px){
      .fmcl-head.has-list{gap:5px;padding:8px 10px 8px 12px}
      .fmcl-head-list{flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:2px}
      .fmcl-head-list .fmcl-cl-copy{flex:0 1 auto;min-width:0;display:grid;gap:0}
      .fmcl-head-list .fmcl-list-title{min-width:4ch;max-width:100%;height:27px;margin:0;padding:0 4px 0 0;field-sizing:content;font-size:17px;font-weight:1000;text-overflow:ellipsis}
      .fmcl-head-list .fmcl-cl-copy .fmcl-cl-tags{flex-wrap:nowrap;gap:5px;overflow:hidden}.fmcl-head-list .fmcl-cl-copy .fmcl-signature{order:-1;padding:0 6px;font-size:10px}
      .fmcl-head-list .fmcl-cl-copy .fmcl-progress{display:block;flex:0 1 auto;min-width:0;margin:0;color:#667085;font-size:12px;font-weight:800;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .fmcl-head-list .fmcl-cl-copy .fmcl-default-tag[data-fmcl-default]{display:none}
      @media(max-width:400px){.fmcl-head-list .fmcl-cl-copy .fmcl-signature{gap:0;padding:1px 5px;font-size:0}.fmcl-head-list .fmcl-cl-copy .fmcl-signature i{font-size:10px}}
      .fmcl-head.has-list>.fmcl-menu-wrap{flex:none;margin-left:-3px}
      .fmcl-head.has-list>.fmcl-menu-wrap .fmcl-more-btn{width:26px;height:38px;border:0;background:transparent;color:#475467;font-size:15px}
      .fmcl-head.has-list>.fmcl-menu-wrap .fmcl-more-menu{left:auto;right:0}
      .fmcl-head-list .fmcl-cl-tools{margin-left:auto;gap:5px}
      .fmcl-head.has-list .fmcl-head-actions{flex:none;gap:5px}
      .fmcl-head.has-list :is(.fmcl-icon-btn,.fmcl-head-actions .fmcl-btn){width:38px;height:38px;min-height:38px;padding:0;border-radius:11px;font-size:15px}
      .fmcl-head.has-list .fmcl-icon-btn.voice-update{width:38px;height:38px}
      .fmcl-head.has-list .fmcl-icon-btn.voice-update{border-color:#e4e7ec;background:#fff;color:#667085}
      .fmcl-head.has-list .fmcl-btn[data-fmcl-department]{order:0;flex:0 1 64px;width:64px;min-width:44px;max-width:64px;padding:0 6px;font-size:12px}
      .fmcl-card.no-head .fmcl-card-actions{margin-top:0;padding-top:0;border-top:0}.fmcl-card.no-head .fmcl-items{margin-top:0}
      .fmcl-tabs.at-bottom{margin:auto 0 0;padding:6px 24px 6px 10px;gap:4px;border-top:1px solid #eaecf0;background:#fff}
      .fmcl-tabs.at-bottom .fmcl-tab{height:32px;border:0;border-radius:999px;background:#f2f4f7;color:#667085;padding:0 12px;font-size:12px;font-weight:800}
      .fmcl-tabs.at-bottom .fmcl-tab.active{background:var(--primary,#d93025);color:var(--on-primary,#fff);box-shadow:0 4px 12px rgba(var(--primary-rgb,217,48,37),.24)}
      .fmcl-tabs.at-bottom .fmcl-tab i{font-size:11px}
    }
    /* Phone (GP-461), like Ops lists: the list on screen sits on a track between its neighbours (inert peeks one gap to
       either side) and a sideways drag moves the track with translate. The list scrolls only up and down, so the
       drag is never taken over by the browser (GP-437). */
    @media(max-width:760px){
      .fmcl-swipe{position:relative;flex:1 1 auto;min-height:0;display:flex;flex-direction:column;overflow:hidden;touch-action:pan-y}
      .fmcl-swipe-track{position:relative;flex:1 1 auto;min-height:0;display:flex;flex-direction:column;transition:translate .34s cubic-bezier(.22,1,.36,1)}
      .fmcl-swipe-track>.fmcl-content{flex:1 1 auto;touch-action:pan-y}
      .fmcl-swipe.is-dragging .fmcl-swipe-track{transition:none}.fmcl-swipe.is-dragging{user-select:none;-webkit-user-select:none}
      .fmcl-peek{position:absolute;top:0;bottom:0;width:100%;box-sizing:border-box;overflow:hidden;display:grid;align-content:start;padding:8px 12px 18px;pointer-events:none}
      .fmcl-peek.before{right:100%}.fmcl-peek.after{left:100%}
      /* With the list's title in the header there is little above the list: the header, the gap under it and the top of
         the card are trimmed; the first row's own padding is the card's top. */
      .fmcl-head.has-list{padding-bottom:4px}
      .fmcl-swipe-track>.fmcl-content{padding-top:8px;scroll-padding-top:8px}
      .fmcl-card.no-head{padding-top:4px}
    }
  `;
  Portal.util?.injectCSS?.('checklists_app', css);

  // A shopping list from Order materials (GP-231) is a project checklist whose items carry the material: its picture,
  // the amount to pick up and the supplier it comes from (v1/materials/ordering.ts). It draws as a checklist, with
  // those beside each item and the items grouped by supplier.
  const SHOPPING_SOURCE = 'materials_shopping_list';
  const isShoppingList = (checklist) => clean(obj(checklist?.metadata).source) === SHOPPING_SOURCE;
  const shoppingAmount = (item) => {
    const meta = obj(item?.metadata);
    const quantity = Number(meta.quantity);
    return `${Number.isFinite(quantity) && quantity > 0 ? Number(quantity.toFixed(2)) : ''} ${clean(meta.unit)}`.trim();
  };
  const shoppingImage = (item) => {
    const url = clean(obj(item?.metadata).image_url);
    return /^(https?:\/\/|\/)/.test(url) && url.length <= 2000 ? url : '';
  };
  // A list with no pictures draws no thumbnails at all (GP-431): a grey box beside every line only takes room.
  const shoppingThumbHtml = (checklist, item) => {
    if (!arr(checklist?.items).some(shoppingImage)) return '';
    const safe = shoppingImage(item);
    return `<span class="fmcl-shop-thumb"${safe ? ` style="background-image:url('${esc(safe.replaceAll("'", '%27'))}')"` : ''} aria-hidden="true">${safe ? '' : '<i class="fas fa-box"></i>'}</span>`;
  };
  // Supplier headings go between the items only when the list has more than one supplier: a single heading above the
  // whole list (often just the material list's name, "Materials") says nothing the title does not (GP-453).
  const shoppingSuppliers = (items) => new Set(items.map((item) => clean(obj(item?.metadata).supplier))).size;
  const shoppingGroupHtml = (items, index) => {
    const meta = obj(items[index]?.metadata);
    const supplier = clean(meta.supplier);
    if (!supplier || (index > 0 && clean(obj(items[index - 1]?.metadata).supplier) === supplier)) return '';
    const address = clean(meta.supplier_address);
    return `<div class="fmcl-shop-group"><i class="fas fa-store" aria-hidden="true"></i><strong>${esc(supplier)}</strong>${address ? `<span>${esc(address)}</span>` : ''}</div>`;
  };

  function stateHtml(kind = 'loading', message = ''){
    if (kind === 'loading') return `<div class="fmcl-state"><div><span class="fmcl-spinner"></span><strong>${esc(message || 'Loading checklists')}</strong></div></div>`;
    return `<div class="fmcl-state"><div><i class="fas ${kind === 'error' ? 'fa-triangle-exclamation' : 'fa-list-check'}" style="font-size:24px;color:${kind === 'error' ? '#b42318' : '#98a2b3'}"></i><strong>${esc(message || 'Nothing here yet.')}</strong></div></div>`;
  }

  function mountChecklists(context = {}){
    const outer = context.roots?.main || context.mainRoot || context.root;
    const root = outer?.querySelector?.('[data-fmcl-app]') || outer;
    if (!root) return { destroy(){} };
    let destroyed = false;
    let data = null;
    // Evidence kept on this device until it uploads carries the offline UI's mark (docs/architecture/offline.md).
    const markWaitingEvidence = () => root.querySelectorAll('[data-offline-record]:not([data-offline-marked])').forEach((node) => {
      node.setAttribute('data-offline-marked', '');
      let badge = null;
      try { badge = window.PlatformOfflineUI?.waitingBadge?.({ record:node.dataset.offlineRecord, compact:true }) || null; } catch (_) { badge = null; }
      if (badge) node.append(badge);
    });
    if (typeof MutationObserver === 'function') new MutationObserver(markWaitingEvidence).observe(root, { childList:true, subtree:true });
    let focusChecklistId = '';
    let departmentId = '';
    let preferredChecklistId = '';
    let scrollNewChecklistToTop = false;
    // The view whose tab the strip last showed: a re-render keeps the strip where it was and scrolls it only when the view changes (GP-454).
    let tabsShownView = '';
    // Phone swipe between lists (GP-461): the finger's drag, and where the next render starts the list it brings on
    // screen (px from rest) so it glides on from where the finger left it.
    let swipeDrag = null;
    let swipeGlide = null;
    let swipeFrame = 0;
    let swipeSuppressUntil = 0;
    let swipeSettleUntil = 0;
    let resizeTimer = 0;
    let activeView = clean(Portal.navigation?.read?.()?.checklistView) || 'all';
    const noteState = {};
    const assignmentState = {};
    const customerState = {};
    const checklistState = {};
    const signState = {};
    const state = (id) => noteState[id] || (noteState[id] = {
      open:false,
      draft:null,
      pendingRating:'',
      hint:false,
      focus:false,
      preview:false,
      evidenceOpen:false,
      editingTitle:false,
      titleDraft:''
    });
    const assignment = (id) => assignmentState[id] || (assignmentState[id] = { open:false, loading:false, loaded:false, eligibilityPickerOpen:false, personPickerOpen:false, subjects:[], catalog:[], roles:[], error:'' });
    const customerUi = (id) => customerState[id] || (customerState[id] = { open:false });
    const checklistUi = (id) => checklistState[id] || (checklistState[id] = { collapsed:false });
    // The add row's Task/Rating choice (GP-457): what this list mostly holds until the person picks, then their pick,
    // kept across redraws (adding an item, rating one, a reload).
    const newItemType = (checklist) => {
      const chosen = checklistUi(checklist.id).newType;
      if (chosen) return chosen;
      const types = arr(checklist.items).map((item) => clean(item.item_type) === 'rating' ? 'rating' : 'todo');
      return types.filter((type) => type === 'rating').length * 2 > types.length ? 'rating' : 'todo';
    };
    // The sign-off panel a "To sign" button opens: the name typed and the signature drawn so far survive a re-render.
    const signUi = (id) => signState[id] || (signState[id] = { open:false, name:null, image:'' });
    // Order materials' shopping lists are checklists too (GP-231): shown unless the organization turned them off in
    // Checklist settings.
    const checklists = () => arr(data?.checklists).filter(list => (!departmentId || !arr(list.department_ids).length || arr(list.department_ids).includes(departmentId))
      && (data?.show_shopping_lists !== false || !isShoppingList(list)));
    const deletedChecklists = () => arr(data?.deleted_checklists);
    const orderedChecklists = () => checklists().map((checklist, index) => ({ checklist, index })).sort((left, right) => {
      if (left.checklist.id === preferredChecklistId) return -1;
      if (right.checklist.id === preferredChecklistId) return 1;
      const leftCreated = Date.parse(first(left.checklist.created_at, left.checklist.createdAt)) || 0;
      const rightCreated = Date.parse(first(right.checklist.created_at, right.checklist.createdAt)) || 0;
      return rightCreated - leftCreated || left.index - right.index;
    }).map((entry) => entry.checklist);

    const itemSubtitle = (item) => {
      if (!item.completed) return '';
      const label = item.item_type === 'rating' ? (RATING_WORDS[item.rating] || 'Rated') : 'Done';
      const who = clean(item.completed_by_name) || clean(item.completed_by_user_id);
      return [label, who, shortDate(item.completed_at)].filter(Boolean).join(' · ');
    };

    const patchItem = async (checklistId, itemId, patch) => {
      const result = await window.CrewAPI.projects.updateItemInChecklist(orgId(context), projectId(context), checklistId, itemId, patch);
      const list = checklists().find((entry) => entry.id === checklistId);
      const index = arr(list?.items).findIndex((entry) => entry.id === itemId);
      if (list && index >= 0) {
        const previous = list.items[index];
        const updated = { ...obj(result.item) };
        updated.completed_by_name = updated.completed_by_user_id && updated.completed_by_user_id === userId(context)
          ? clean(first(Portal.currentUser?.name, 'You'))
          : (updated.completed_by_user_id === previous.completed_by_user_id ? previous.completed_by_name : '');
        list.items[index] = updated;
      }
      render();
    };

    // Checking or rating an item shows at once (FM-449): the row is repainted in place, so the check animates, and the
    // save runs behind it. Saves of one item go out in order; a failed one puts the row back as it was and says why.
    const findItem = (checklistId, itemId) => {
      const list = checklists().find((entry) => entry.id === checklistId);
      const index = arr(list?.items).findIndex((entry) => entry.id === itemId);
      return { list, index, item:index >= 0 ? list.items[index] : null };
    };
    const paintItem = (checklistId, itemId, pop = false) => {
      const { list, item } = findItem(checklistId, itemId);
      const row = [...root.querySelectorAll('[data-fmcl-item]')].find((node) => node.dataset.fmclItem === `${checklistId}::${itemId}`);
      if (!item || !row) return;
      row.classList.toggle('done', !!item.completed);
      row.classList.toggle('bad', item.item_type === 'rating' && item.rating === 'bad');
      row.querySelectorAll('[data-fmcl-rate]').forEach((button) => button.classList.toggle('on', item.rating === button.dataset.fmclRate));
      const copy = row.querySelector('.fmcl-item-copy');
      let subtitle = copy?.querySelector(':scope > span');
      const text = itemSubtitle(item);
      if (text && !subtitle && copy) subtitle = copy.appendChild(document.createElement('span'));
      if (subtitle) { if (text) subtitle.textContent = text; else subtitle.remove(); }
      const check = row.querySelector('[data-fmcl-toggle]');
      if (check && pop) { check.classList.remove('fmcl-pop'); void check.offsetWidth; check.classList.add('fmcl-pop'); }
      const count = row.closest('[data-fmcl-list]')?.querySelector('.fmcl-count');
      const doneItems = arr(list.items).filter((entry) => entry.completed).length;
      if (count) count.textContent = `${doneItems}/${arr(list.items).length}`;
      const progress = row.closest('[data-fmcl-list]')?.querySelector('[data-fmcl-progress]');
      if (progress) progress.innerHTML = progressText(doneItems, arr(list.items).length);
    };
    // Closes every open item actions menu (GP-435) but the given item's, in place: no redraw, so the tap that closed
    // it still lands.
    // A card, and an item, with an open menu is lifted over its neighbours: classes, not :has(), which slows every
    // style recalculation in the project window (GP-440). Drawn with the markup; kept here when a menu opens in place.
    const syncMenuClasses = () => {
      root.querySelectorAll('[data-fmcl-item]').forEach((row) => row.classList.toggle('menu-open', !!row.querySelector('.fmcl-item-menu.open')));
      root.querySelectorAll('.fmcl-card').forEach((card) => card.classList.toggle('menu-open', !!card.querySelector('.fmcl-assignment.open,.fmcl-customer.open,.fmcl-more-menu.open,.fmcl-item-menu.open')));
    };
    const closeItemMenus = (exceptId = '') => {
      Object.entries(noteState).forEach(([id, entry]) => { if (id !== exceptId) entry.menuOpen = false; });
      root.querySelectorAll('[data-fmcl-item]').forEach((row) => {
        if (exceptId && row.dataset.fmclItem.endsWith(`::${exceptId}`)) return;
        row.querySelector('.fmcl-item-menu.open')?.classList.remove('open');
        const button = row.querySelector('[data-fmcl-item-more].open');
        if (button) { button.classList.remove('open'); button.setAttribute('aria-expanded', 'false'); }
      });
      syncMenuClasses();
    };
    const withChoice = (before, patch) => {
      const next = { ...before, ...patch };
      if (next.item_type === 'rating') next.completed = !!clean(next.rating);
      if (next.completed && !before.completed) Object.assign(next, { completed_by_user_id:userId(context), completed_by_name:clean(first(Portal.currentUser?.name, 'You')), completed_at:new Date().toISOString() });
      if (!next.completed) Object.assign(next, { completed_by_user_id:'', completed_by_name:'', completed_at:'' });
      return next;
    };
    // Saves of one item go one at a time and only the answer to the newest choice is shown, so a quick tick and untick
    // ends as the person left it (PlatformLatestWrite, GP-249). A failed newest choice puts the item back as the server
    // last had it and says why.
    const confirmedItems = {};
    const fromServer = (item, current) => {
      const updated = { ...obj(item) };
      updated.completed_by_name = updated.completed_by_user_id && updated.completed_by_user_id === current?.completed_by_user_id ? current.completed_by_name : '';
      return updated;
    };
    let itemWrites = null;
    const itemWriter = () => itemWrites ||= window.PlatformLatestWrite.create({
      send: async (itemId, patch, checklistId) => {
        const result = await window.CrewAPI.projects.updateItemInChecklist(orgId(context), projectId(context), checklistId, itemId, patch);
        if (clean(result?.item?.id)) confirmedItems[itemId] = obj(result.item);
        return result;
      },
      saved: (itemId, result, checklistId) => {
        if (destroyed) return;
        const current = findItem(checklistId, itemId);
        if (!current.item || !clean(result?.item?.id)) return;
        current.list.items[current.index] = fromServer(result.item, current.item);
        paintItem(checklistId, itemId);
      },
      failed: (itemId, error, restore, checklistId) => {
        if (destroyed) return;
        const current = findItem(checklistId, itemId);
        if (current.item && confirmedItems[itemId]) current.list.items[current.index] = fromServer(confirmedItems[itemId], current.item);
        if ('metadata' in restore) render(); else paintItem(checklistId, itemId);
        showToast((globalThis.PlatformLanguage?.text("checklists","m_c0e1c0020eb1c5","Checklist") ?? "Checklist"), statusError(error), false);
      }
    });
    // A checklist's own switches (sign-off, field editing) save the same way; what is saved is read again after.
    let checklistWrites = null;
    const saveChecklistSwitch = (checklist, patch) => {
      checklistWrites ||= window.PlatformLatestWrite.create({
        send: (checklistId, fields) => window.CrewAPI.projects.updateChecklist(orgId(context), projectId(context), checklistId, fields),
        saved: () => { if (!destroyed) void load(); },
        failed: (checklistId, error) => {
          if (destroyed) return;
          showToast((globalThis.PlatformLanguage?.text("checklists","m_c0e1c0020eb1c5","Checklist") ?? "Checklist"), statusError(error), false);
          void load();
        }
      });
      const base = {};
      Object.keys(patch).forEach((field) => { base[field] = checklist[field]; });
      Object.assign(checklist, patch);
      return checklistWrites.set(checklist.id, patch, { base });
    };
    // A reload while a choice is still saving shows the choice, not what the server had a moment before.
    const keepChoices = () => checklists().forEach((list) => {
      Object.assign(list, checklistWrites?.pending(list.id) || {});
      arr(list.items).forEach((item, index) => {
        const pending = itemWrites?.pending(item.id);
        if (pending) list.items[index] = withChoice(item, pending);
      });
    });
    const saveItemNow = (checklistId, itemId, patch) => {
      const { list, index, item:before } = findItem(checklistId, itemId);
      if (!before) return;
      if (!itemWriter().busy(itemId)) confirmedItems[itemId] = before;
      const next = withChoice(before, patch);
      list.items[index] = next;
      paintItem(checklistId, itemId, next.completed && !before.completed);
      const base = {};
      Object.keys(patch).forEach((field) => { base[field] = before[field]; });
      return itemWriter().set(itemId, patch, { base, context:checklistId });
    };
    // "Require photos" (GP-579: a switch beside "Require signature", and an entry in the phone's More): the list asks for a photo on every item. On, each open item without a photo or
    // video requirement gets the entry its own "Require media" switch writes (an item already done is not asked after
    // the fact); off, every item's photo or video requirement goes. Each item's switch still changes its own afterwards,
    // and the server gives items added while it is on the requirement (`photos_required`, crew_storage).
    const setPhotosRequired = (checklist, on) => {
      saveChecklistSwitch(checklist, { photos_required:on });
      arr(checklist.items).forEach((item) => {
        const metadata = obj(item.metadata);
        const requirements = arr(metadata.required_attachments);
        const hasMedia = requirements.some(isMediaRequirement);
        if (on ? hasMedia || item.completed : !hasMedia) return;
        const next = on ? [...requirements, { ...PHOTO_REQUIREMENT, allowed_kinds:[...PHOTO_REQUIREMENT.allowed_kinds] }] : requirements.filter((entry) => !isMediaRequirement(entry));
        void saveItemNow(checklist.id, item.id, { metadata:{ ...metadata, required_attachments:next } });
      });
      render();
    };

    // One button per item (GP-435): its menu holds Camera (phones only, as in the Operations rail: photos go straight
    // onto the item as evidence), Attachment (the evidence drawer), Comment (the note editor) and Remove. A note,
    // required evidence or attached files still show on the button.
    const cameraAvailable = () => {
      try { return window.matchMedia('(pointer: coarse)').matches || window.top.matchMedia('(max-width: 760px)').matches; }
      catch (_) { return window.matchMedia?.('(pointer: coarse)')?.matches === true; }
    };
    const itemMenuHtml = (item, drawer, requirements, attachments) => {
      const entries = [
        cameraAvailable() ? `<button type="button" role="menuitem" data-fmcl-item-run="camera"><i class="fas fa-camera" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("checklists","m_4fc089007391b2","Camera") ?? "Camera")}</button>` : '',
        `<button type="button" role="menuitem" data-fmcl-item-run="attachment"><i class="fas fa-paperclip" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("checklists","m_d4ddf28b6201c9","Attachment") ?? "Attachment")}${attachments.length ? `<b class="fmcl-item-menu-count">${attachments.length}</b>` : ''}</button>`,
        `<button type="button" role="menuitem" data-fmcl-item-run="comment"><i class="fas ${item.note ? 'fa-comment' : 'fa-comment-medical'}" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("checklists","m_198a6682f7940c","Comment") ?? "Comment")}</button>`,
        `<button type="button" role="menuitem" class="danger" data-fmcl-item-run="remove"><i class="fas fa-trash" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("checklists","m_f643f568915438","Remove") ?? "Remove")}</button>`
      ].join('');
      const marks = [item.note ? 'has-note' : '', attachments.length ? 'has-files' : '', drawer.menuOpen ? 'open' : ''].filter(Boolean).join(' ');
      return `<span class="fmcl-item-tools fmcl-menu-wrap"><button class="fmcl-icon-btn fmcl-item-action fmcl-item-more ${marks}" type="button" data-fmcl-item-more aria-haspopup="menu" aria-expanded="${String(!!drawer.menuOpen)}" aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_fd0f574164b88e","Item actions") ?? "Item actions")}" title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_fd0f574164b88e","Item actions") ?? "Item actions")}"><i class="fas fa-ellipsis-vertical" aria-hidden="true"></i>${requirements.length ? '<span class="fmcl-evidence-dot"></span>' : ''}</button><span class="fmcl-item-menu ${drawer.menuOpen ? 'open' : ''}" role="menu">${entries}</span><input type="file" hidden multiple accept="image/*" capture="environment" data-fmcl-camera-input></span>`;
    };
    const itemHtml = (checklist, item) => {
      const rating = item.item_type === 'rating';
      const shopping = isShoppingList(checklist);
      const drawer = state(item.id);
      const classes = ['fmcl-item', item.completed ? 'done' : '', rating ? (item.rating === 'bad' ? 'bad' : '') : 'is-todo', shopping ? 'fmcl-shop-item' : '', drawer.menuOpen ? 'menu-open' : ''].filter(Boolean).join(' ');
      const control = rating
        ? `<div class="fmcl-rate">${['good','neutral','bad'].map((value) => `<button type="button" data-fmcl-rate="${value}" class="${item.rating === value ? 'on' : ''}" aria-label="${esc(RATING_WORDS[value])}"><i class="fas ${RATING_ICONS[value]}"></i></button>`).join('')}</div>`
        : '';
      const check = rating ? '' : `<button type="button" class="fmcl-check" data-fmcl-toggle aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_892c2703c8b0d7","Complete item") ?? "Complete item")}"><i class="fas fa-check"></i></button>`;
      const noteLine = item.note && !drawer.open ? `<div class="fmcl-note-line" data-fmcl-note-open><i class="fas fa-comment"></i><div class="fmcl-markdown">${renderMarkdown(item.note)}</div></div>` : '';
      const requireNote = (drawer.pendingRating || item.rating) === 'bad';
      const noteDraft = String(drawer.draft ?? item.note ?? '');
      const markdownTools = [
        ['heading', 'fa-heading', 'Heading'], ['bold', 'fa-bold', 'Bold (Ctrl+B)'], ['italic', 'fa-italic', 'Italic (Ctrl+I)'],
        ['strike', 'fa-strikethrough', 'Strike-through'], ['bullet', 'fa-list-ul', 'Bulleted list'], ['number', 'fa-list-ol', 'Numbered list'],
        ['quote', 'fa-quote-left', 'Quote'], ['code', 'fa-code', 'Inline code'], ['link', 'fa-link', 'Link (Ctrl+K)']
      ].map(([format, icon, label], index) => `${index === 4 || index === 7 ? '<span class="fmcl-md-divider"></span>' : ''}<button class="fmcl-md-tool" type="button" data-fmcl-md="${format}" aria-label="${label}" title="${label}" data-fm-tooltip="${label}"><i class="fas ${icon}"></i></button>`).join('');
      const editorBody = drawer.preview
        ? `<div class="fmcl-md-preview fmcl-markdown">${clean(noteDraft) ? renderMarkdown(noteDraft) : `<div class="fmcl-md-empty">${(globalThis.PlatformLanguage?.htmlText("checklists","m_62ba08942f1514","Nothing to preview yet.") ?? "Nothing to preview yet.")}</div>`}</div>`
        : `<textarea data-fmcl-note spellcheck="true" placeholder="${requireNote ? 'Describe what needs attention…' : 'Add a note using Markdown…'}">${esc(noteDraft)}</textarea>`;
      const drawerHtml = `<div class="fmcl-drawer ${String(drawer.open ? 'open' : '')}"><div><div class="fmcl-drawer-inner">
        <div class="fmcl-note-editor">
          <div class="fmcl-md-toolbar" role="toolbar" aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_d78d0fabcb7532","Note formatting") ?? "Note formatting")}"><div class="fmcl-md-tools" ${String(drawer.preview ? 'hidden' : '')}>${String(markdownTools)}</div><div class="fmcl-md-modes"><button class="fmcl-md-mode ${String(drawer.preview ? '' : 'on')}" type="button" data-fmcl-md-view="write">${(globalThis.PlatformLanguage?.htmlText("checklists","m_c760a381a3956a","Write") ?? "Write")}</button><button class="fmcl-md-mode ${String(drawer.preview ? 'on' : '')}" type="button" data-fmcl-md-view="preview">${(globalThis.PlatformLanguage?.htmlText("checklists","m_afff48796c3165","Preview") ?? "Preview")}</button></div></div>
          ${String(editorBody)}
        </div>
        ${String(drawer.hint ? `<div class="fmcl-drawer-hint">${(globalThis.PlatformLanguage?.htmlText("checklists","m_16bae870307854","A note is required before this item can be marked bad.") ?? "A note is required before this item can be marked bad.")}</div>` : '')}
        <div class="fmcl-drawer-actions"><span class="fmcl-md-help"><i class="fab fa-markdown"></i>${(globalThis.PlatformLanguage?.htmlText("checklists","m_e2760453b83d6f"," Markdown supported") ?? " Markdown supported")}</span><button class="fmcl-btn ghost" type="button" data-fmcl-note-cancel>${(globalThis.PlatformLanguage?.htmlText("checklists","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button class="fmcl-btn primary" type="button" data-fmcl-note-save>${String(drawer.pendingRating ? 'Save rating' : 'Save note')}</button></div>
      </div></div></div>`;
      const metadata = obj(item.metadata);
      const requirements = arr(metadata.required_attachments);
      const attachments = arr(metadata.attachments);
      const mediaRequirement = requirements.find((entry) => clean(entry.kind) === 'media' || arr(entry.allowed_kinds).some((kind) => ['photo','video'].includes(clean(kind))))
        || requirements.find((entry) => ['photo','video'].includes(clean(entry.kind)));
      const documentRequirement = requirements.find((entry) => clean(entry.kind) === 'document');
      const audioRequirement = requirements.find((entry) => clean(entry.kind) === 'audio');
      const mediaAllowed = mediaRequirement
        ? (arr(mediaRequirement.allowed_kinds).length ? arr(mediaRequirement.allowed_kinds).map(clean) : [clean(mediaRequirement.kind) === 'video' ? 'video' : 'photo', 'video'])
        : ['photo','video'];
      const countFor = (requirement) => requirement
        ? attachments.filter((attachment) => !requirement.id || !attachment.requirement_id || attachment.requirement_id === requirement.id).length
        : 0;
      const titleHtml = drawer.editingTitle
        ? `<div class="fmcl-inline-title"><input data-fmcl-title-input value="${String(esc(drawer.titleDraft || item.title))}" aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_6ba9f4c970b98a","Checklist item title") ?? "Checklist item title")}"><button type="button" data-fmcl-title-save aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_355f235735b2c7","Save item") ?? "Save item")}"><i class="fas fa-check"></i></button><button type="button" data-fmcl-title-cancel aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_7bb3394461ca4a","Cancel item edit") ?? "Cancel item edit")}"><i class="fas fa-xmark"></i></button></div>`
        : `<div class="fmcl-item-title"><strong>${String(esc(first(item.title, 'Checklist item')))}</strong><button class="fmcl-title-edit-trigger" type="button" data-fmcl-title-edit aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_a53b7016b47ef5","Edit item") ?? "Edit item")}"><i class="fas fa-pen"></i></button></div>`;
      const evidenceDrawer = `<div class="fmcl-evidence-drawer ${String(drawer.evidenceOpen ? 'open' : '')}" data-fmcl-evidence-drawer>
        <div class="fmcl-evidence-title"><div><strong>${(globalThis.PlatformLanguage?.htmlText("checklists","m_22d6acf47e2b46","Evidence and requirements") ?? "Evidence and requirements")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("checklists","m_5bb1ac146b4ed0","Choose accepted evidence types and attach proof from the same place.") ?? "Choose accepted evidence types and attach proof from the same place.")}</span></div><button class="fmcl-icon-btn" type="button" data-fmcl-evidence-close aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_c6a90fd1f43087","Close evidence settings") ?? "Close evidence settings")}"><i class="fas fa-xmark"></i></button></div>
        <div class="fmcl-requirement-grid">
          <div class="fmcl-requirement-row"><div class="fmcl-requirement-main"><span><strong>${(globalThis.PlatformLanguage?.htmlText("checklists","m_67ee91a7366dbe","Require media") ?? "Require media")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("checklists","m_170d8a175669ea","Customer or field user must attach a photo or video.") ?? "Customer or field user must attach a photo or video.")}</span></span><button class="fmcl-switch ${String(mediaRequirement ? 'on' : '')}" type="button" data-fmcl-requirement-toggle="media" aria-pressed="${String(!!mediaRequirement)}"></button></div>${String(mediaRequirement ? `<div class="fmcl-media-kinds"><label class="fmcl-check-option"><input type="checkbox" data-fmcl-media-kind="photo" ${mediaAllowed.includes('photo') ? 'checked' : ''}>${(globalThis.PlatformLanguage?.htmlText("checklists","m_118dadd0134a17"," Photos") ?? " Photos")}</label><label class="fmcl-check-option"><input type="checkbox" data-fmcl-media-kind="video" ${mediaAllowed.includes('video') ? 'checked' : ''}>${(globalThis.PlatformLanguage?.htmlText("checklists","m_541ac1617a8425"," Videos") ?? " Videos")}</label><span class="fmcl-sub" style="margin-left:auto">${((v2) => globalThis.PlatformLanguage?.htmlText("checklists","m_dc154253e89b9b",`${v2}/1 attached`,{v2}) ?? `${v2}/1 attached`)(countFor(mediaRequirement))}</span></div>` : '')}</div>
          <div class="fmcl-requirement-row"><div class="fmcl-requirement-main"><span><strong>${(globalThis.PlatformLanguage?.htmlText("checklists","m_3da85b9b7dac86","Require document") ?? "Require document")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("checklists","m_d45bc06e1c924d","PDF, Word, spreadsheet, or another document.") ?? "PDF, Word, spreadsheet, or another document.")}</span></span><button class="fmcl-switch ${String(documentRequirement ? 'on' : '')}" type="button" data-fmcl-requirement-toggle="document" aria-pressed="${String(!!documentRequirement)}"></button></div>${String(documentRequirement ? `<span class="fmcl-sub">${((v0) => globalThis.PlatformLanguage?.htmlText("checklists","m_e03dcbe5245216",`${v0}/1 attached`,{v0}) ?? `${v0}/1 attached`)(countFor(documentRequirement))}</span>` : '')}</div>
          <div class="fmcl-requirement-row"><div class="fmcl-requirement-main"><span><strong>${(globalThis.PlatformLanguage?.htmlText("checklists","m_d2e13e894b6086","Require audio") ?? "Require audio")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("checklists","m_7a5dae00b3de2b","A recorded voice explanation or uploaded audio file.") ?? "A recorded voice explanation or uploaded audio file.")}</span></span><button class="fmcl-switch ${String(audioRequirement ? 'on' : '')}" type="button" data-fmcl-requirement-toggle="audio" aria-pressed="${String(!!audioRequirement)}"></button></div>${String(audioRequirement ? `<span class="fmcl-sub">${((v0) => globalThis.PlatformLanguage?.htmlText("checklists","m_e03dcbe5245216",`${v0}/1 attached`,{v0}) ?? `${v0}/1 attached`)(countFor(audioRequirement))}</span>` : '')}</div>
        </div>
        <div class="fmcl-evidence-actions"><button class="fmcl-btn" type="button" data-fmcl-attach-evidence><i class="fas fa-paperclip"></i>${(globalThis.PlatformLanguage?.htmlText("checklists","m_175426b21cddb4"," Attach evidence") ?? " Attach evidence")}</button>${String(audioRequirement ? `<button class="fmcl-btn" type="button" data-fmcl-record-evidence><span class="fm-voice-icon" aria-hidden="true" style="display:inline-block;width:1em;height:1em;flex:none;vertical-align:-.125em;background:currentColor;mask:url(/libraries/voice-icons/record.svg) center/contain no-repeat;-webkit-mask:url(/libraries/voice-icons/record.svg) center/contain no-repeat"></span>${(globalThis.PlatformLanguage?.htmlText("checklists","m_8ff6951a5684a0"," Record audio") ?? " Record audio")}</button>` : '')}<input type="file" hidden data-fmcl-evidence-input><div class="fmcl-evidence-recorder" data-fmcl-evidence-recorder></div></div>
        ${String(attachments.length ? `<div class="fmcl-evidence-files">${attachments.map((attachment) => `<span class="fmcl-file-chip" data-offline-record="${esc(attachment.media_id)}"><i class="fas fa-paperclip"></i> ${esc(first(attachment.file_name, attachment.kind, 'Evidence'))}</span>`).join('')}</div>` : `<span class="fmcl-sub">${(globalThis.PlatformLanguage?.htmlText("checklists","m_94594916e042ac","No evidence attached yet.") ?? "No evidence attached yet.")}</span>`)}
      </div>`;
      return `<div class="${String(classes)}" data-fmcl-item="${String(esc(checklist.id))}::${String(esc(item.id))}"><div class="fmcl-item-main">${String(check)}${String(shopping ? shoppingThumbHtml(checklist, item) : '')}<div class="fmcl-item-copy">${String(titleHtml)}${String(shopping && clean(obj(item.metadata).details) ? `<small class="fmcl-shop-details">${esc(obj(item.metadata).details)}</small>` : '')}${String(itemSubtitle(item) ? `<span>${esc(itemSubtitle(item))}</span>` : '')}</div>${String(shopping && shoppingAmount(item) ? `<b class="fmcl-shop-qty">${esc(shoppingAmount(item))}</b>` : '')}${String(control)}${String(itemMenuHtml(item, drawer, requirements, attachments))}</div>${String(evidenceDrawer)}${String(noteLine)}${String(drawerHtml)}</div>`;
    };

    // Send to the crew app (checklists.crew_send): pick a group or a person; the checklist is assigned to them and its
    // project shows in their crew app.
    const sentLabel = (checklist) => {
      const sent = obj(obj(checklist.metadata).sent_to_crew);
      return clean(sent.sent_at) ? `Sent to the crew app ${shortDate(sent.sent_at)}. Send again or to someone else.` : 'Send to the crew app';
    };
    // Who a checklist can be sent to (groups and people), read once per visit to the tab.
    let crewSubjects = null;
    const crewTargets = () => crewSubjects || (crewSubjects = Promise.resolve(window.PlatformAPI?.workforce?.assignableResources?.(orgId(context), 'default', {}) || {})
      .then((result) => records(result, 'subjects', 'resources').filter((subject) => ['resource_group', 'organization_user'].includes(clean(subject.subject_type)) && clean(subject.id)))
      .catch((error) => { crewSubjects = null; throw error; }));
    const sendToCrew = async (checklist, button) => {
      const done = busy(button);
      let subjects = [];
      try {
        subjects = await crewTargets();
      } catch (error) {
        showToast((globalThis.PlatformLanguage?.text("checklists","m_6baf833ff896ca","Send to crew app") ?? "Send to crew app"), statusError(error, 'Could not load who to send it to.'), false);
        return;
      } finally { done(); }
      // Groups first, then people; whoever it is already assigned to leads.
      const assigned = new Set([...arr(checklist.assigned_resource_group_ids).map((id) => `resource_group:${id}`), ...arr(checklist.assigned_user_ids).map((id) => `organization_user:${id}`)]);
      const choices = subjects
        .map((subject) => ({ value:`${clean(subject.subject_type)}:${clean(subject.id)}`, label:first(subject.name, subject.title, subject.user?.name, subject.id), group:clean(subject.subject_type) === 'resource_group' }))
        .sort((left, right) => Number(assigned.has(right.value)) - Number(assigned.has(left.value)) || Number(right.group) - Number(left.group) || left.label.localeCompare(right.label))
        .slice(0, 12);
      if (!choices.length) return showToast((globalThis.PlatformLanguage?.text("checklists","m_6baf833ff896ca","Send to crew app") ?? "Send to crew app"), (globalThis.PlatformLanguage?.text("checklists","m_89991f9f77a63f","There is nobody to send it to yet. Add people or groups in People first.") ?? "There is nobody to send it to yet. Add people or groups in People first."), false);
      const picked = await (Portal.ui?.choose?.(`Send "${clean(checklist.title) || 'this checklist'}" to the crew app. It is assigned to who you pick, and the project shows in their app.`, [
        ...choices.map((choice, index) => ({ value:choice.value, label:choice.label, primary:index === 0 })),
        { value:'', label:(globalThis.PlatformLanguage?.text("checklists","m_cbef679b21abb4","Cancel") ?? "Cancel") }
      ], { title:(globalThis.PlatformLanguage?.text("checklists","m_6baf833ff896ca","Send to crew app") ?? "Send to crew app") }) || Promise.resolve(''));
      if (!picked) return;
      const [kind, ...rest] = String(picked).split(':');
      try {
        await window.CrewAPI.projects.sendChecklistToCrew(orgId(context), projectId(context), checklist.id, [{ kind, id:rest.join(':') }]);
        showToast((globalThis.PlatformLanguage?.text("checklists","m_09441671887cab","Sent to the crew app") ?? "Sent to the crew app"), ((v0) => globalThis.PlatformLanguage?.text("checklists","m_df1adb4300f56b",`${v0} will see this project and checklist in the crew app.`,{v0}) ?? `${v0} will see this project and checklist in the crew app.`)(choices.find((choice) => choice.value === picked)?.label || 'They'));
        await load();
      } catch (error) { showToast((globalThis.PlatformLanguage?.text("checklists","m_6baf833ff896ca","Send to crew app") ?? "Send to crew app"), statusError(error), false); }
    };

    // The Documents app being on (platform.documents) is what lets a checklist be written out as a document.
    const documentsOn = () => {
      const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
      if (!flags?.current?.()) return true;
      if (flags.has?.('platform', 'documents')) return true;
      return flags.value?.('platform', 'documents', false) === true;
    };
    const documentsTab = () => window.Portal?.modules?.projectDocsTab || window.Portal?.ProjectDocsTab;
    const openDocsTab = () => {
      const host = context.projectWorkspace || context.host || {};
      try { host.setActivePreviewTab?.('docs'); } catch (_) {}
      try { window.Portal?.navigation?.push?.({ projectTab:'docs' }, { source:'checklist-document', ownedKeys:['projectTab'] }); } catch (_) {}
    };
    const printPdf = (url) => {
      const frame = document.createElement('iframe');
      frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
      frame.src = url;
      frame.addEventListener('load', () => {
        try { frame.contentWindow.focus(); frame.contentWindow.print(); }
        catch (_) { window.open(url, '_blank', 'noopener'); }
        setTimeout(() => frame.remove(), 60000);
      });
      document.body.appendChild(frame);
    };
    // Writes the checklist out as a document (it is then in the Documents tab): its record and its PDF's address.
    const saveChecklistDocument = async (checklist) => {
      try {
        const record = obj((await window.CrewAPI.projects.checklistDocument(orgId(context), projectId(context), checklist.id))?.document);
        try { window.dispatchEvent(new CustomEvent('fm:documents:refresh', { detail:{ project_id:projectId(context), document_id:clean(record.id) } })); } catch (_) {}
        if (!clean(record.id)) return null;
        const pdfUrl = window.DocumentsAPI?.documents?.pdfUrl?.(orgId(context), record.id)
          || `${location.origin}/v1/documents/organizations/${encodeURIComponent(orgId(context))}/documents/${encodeURIComponent(record.id)}/pdf`;
        return { record, pdfUrl };
      } catch (error) {
        showToast((globalThis.PlatformLanguage?.text("checklists","m_bbb5f3d70ddd66","Checklist document") ?? "Checklist document"), statusError(error), false);
        return null;
      }
    };
    // Email: the documents' own send dialog (a portal link and the PDF), in the Documents tab.
    const emailDocument = async (saved) => {
      openDocsTab();
      const docs = documentsTab();
      const sent = await docs?.sendEngineDocument?.(saved.record).catch(() => false);
      if (!sent && !(await docs?.openEngineDocument?.(saved.record).catch(() => false))) window.open(saved.pdfUrl, '_blank', 'noopener');
    };
    // The document button: writes the checklist out as a document and offers to email it with the documents' own send
    // dialog, download its PDF or print it.
    const checklistDocument = async (checklist, button) => {
      const done = busy(button);
      const saved = await saveChecklistDocument(checklist).finally(done);
      if (!saved) return;
      const choice = await (Portal.ui?.choose?.(`${clean(checklist.title) || 'This checklist'} is saved in Documents${checklist.signature_required ? ', with a signature line' : ''}. What would you like to do with it?`, [
        { value:'email', label:(globalThis.PlatformLanguage?.text("checklists","m_5d2b9327181e33","Email") ?? "Email"), primary:true },
        { value:'download', label:(globalThis.PlatformLanguage?.text("checklists","m_871659bb2df660","Download") ?? "Download") },
        { value:'print', label:(globalThis.PlatformLanguage?.text("checklists","m_441fd948b74354","Print") ?? "Print") },
        { value:'close', label:(globalThis.PlatformLanguage?.text("checklists","m_8cb6b086a0e69c","Done") ?? "Done") }
      ], { title:(globalThis.PlatformLanguage?.text("checklists","m_bbb5f3d70ddd66","Checklist document") ?? "Checklist document"), defaultFocus:'email' }) || Promise.resolve('close'));
      if (choice === 'download') window.open(saved.pdfUrl, '_blank', 'noopener');
      else if (choice === 'print') printPdf(saved.pdfUrl);
      else if (choice === 'email') await emailDocument(saved);
    };

    // Send and Download in a phone's header (GP-459), the way Ops sends a list (materials/project.js sendKind,
    // send-sheet.js): Send opens a menu of sending to the crew app (only when there is someone to send it to), email
    // and, on a phone, its own share sheet with the PDF; Download saves the PDF. The PDF is the checklist's document.
    const nativePhone = () => {
      let features = null;
      try { features = window.top?.PhoneFeatures || null; } catch (_) {}
      features = features || window.PhoneFeatures || null;
      try { return features?.isNative?.() ? features : null; } catch (_) { return null; }
    };
    const shareAvailable = () => !!nativePhone() || (narrow() && typeof navigator.share === 'function');
    const checklistPdf = async (checklist, button) => {
      const done = busy(button);
      try {
        const saved = await saveChecklistDocument(checklist);
        if (!saved) return null;
        const response = await fetch(saved.pdfUrl, { credentials:'include' });
        if (!response.ok) throw new Error('The PDF could not be made.');
        const blob = await response.blob();
        const name = `${clean(checklist.title).replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Checklist'}.pdf`;
        return { blob:blob.type === 'application/pdf' ? blob : new Blob([blob], { type:'application/pdf' }), name };
      } catch (error) {
        showToast((globalThis.PlatformLanguage?.text("checklists","m_bbb5f3d70ddd66","Checklist document") ?? "Checklist document"), statusError(error), false);
        return null;
      } finally { done(); }
    };
    const savePdf = async (file) => {
      const native = nativePhone();
      if (native) return native.saveFile(file.blob, file.name);
      const url = URL.createObjectURL(file.blob);
      const link = document.createElement('a');
      link.href = url; link.download = file.name; link.rel = 'noopener';
      document.body.appendChild(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    };
    const downloadChecklist = async (checklist, button) => {
      const file = await checklistPdf(checklist, button);
      if (!file) return;
      try { await savePdf(file); }
      catch (error) { showToast((globalThis.PlatformLanguage?.text("checklists","m_bbb5f3d70ddd66","Checklist document") ?? "Checklist document"), statusError(error), false); }
    };
    // A browser lets a share sheet open only straight after a tap: when making the PDF took too long, it is kept and
    // the next tap of Share shares it at once.
    let readyToShare = null;
    const shareChecklist = async (checklist, button) => {
      const kept = readyToShare?.id === checklist.id && Date.now() - readyToShare.at < 120000 ? readyToShare.file : null;
      readyToShare = null;
      const file = kept || await checklistPdf(checklist, button);
      if (!file) return;
      try {
        const pdf = new File([file.blob], file.name, { type:'application/pdf' });
        if (nativePhone() || !navigator.canShare?.({ files:[pdf] })) { await savePdf(file); return; }
        await navigator.share({ files:[pdf], title:clean(checklist.title) || file.name });
      } catch (error) {
        if (error?.name === 'AbortError') return;
        if (error?.name === 'NotAllowedError') {
          readyToShare = { id:checklist.id, file, at:Date.now() };
          showToast((globalThis.PlatformLanguage?.text("checklists","m_53c8eaf4c128ad","The PDF is ready") ?? "The PDF is ready"), (globalThis.PlatformLanguage?.text("checklists","m_430c500be8ce19","Tap Send, then Share again to share it.") ?? "Tap Send, then Share again to share it."));
          return;
        }
        showToast((globalThis.PlatformLanguage?.text("checklists","m_bbb5f3d70ddd66","Checklist document") ?? "Checklist document"), statusError(error), false);
      }
    };
    const closeSendMenu = () => {
      const open = root.querySelector('.fmcl-send-menu');
      open?.remove();
      root.querySelectorAll('[data-fmcl-send][aria-expanded="true"]').forEach((button) => button.setAttribute('aria-expanded', 'false'));
      return !!open;
    };
    const openSendMenu = async (checklist, button) => {
      if (closeSendMenu() || !checklist || !button) return;
      let crew = [];
      if (data?.permissions?.crew_send === true) {
        const done = busy(button);
        try { crew = await crewTargets(); } catch (_) { crew = []; } finally { done(); }
      }
      const entries = [
        crew.length ? { run:'crew', icon:'fa-helmet-safety', label:(globalThis.PlatformLanguage?.htmlText("checklists","m_6baf833ff896ca","Send to crew app") ?? "Send to crew app") } : null,
        documentsOn() ? { run:'email', icon:'fa-envelope', label:(globalThis.PlatformLanguage?.htmlText("checklists","m_5d2b9327181e33","Email") ?? "Email") } : null,
        documentsOn() && shareAvailable() ? { run:'share', icon:'fa-share-nodes', label:(globalThis.PlatformLanguage?.htmlText("checklists","m_8cf67173c2dbd0","Share") ?? "Share") } : null
      ].filter(Boolean);
      const run = (what) => {
        if (what === 'crew') return void sendToCrew(checklist, button);
        if (what === 'share') return void shareChecklist(checklist, button);
        const done = busy(button);
        void saveChecklistDocument(checklist).finally(done).then((saved) => saved && emailDocument(saved));
      };
      if (!entries.length) return showToast((globalThis.PlatformLanguage?.text("checklists","m_6baf833ff896ca","Send to crew app") ?? "Send to crew app"), (globalThis.PlatformLanguage?.text("checklists","m_89991f9f77a63f","There is nobody to send it to yet. Add people or groups in People first.") ?? "There is nobody to send it to yet. Add people or groups in People first."), false);
      if (entries.length === 1) return run(entries[0].run);
      const head = button.closest('.fmcl-head');
      if (!head || !button.isConnected) return;
      const menu = document.createElement('div');
      menu.className = 'fmcl-more-menu fmcl-send-menu open';
      menu.setAttribute('role', 'menu');
      menu.innerHTML = entries.map((entry) => `<button type="button" role="menuitem" data-fmcl-send-run="${entry.run}"><i class="fas ${entry.icon}" aria-hidden="true"></i>${entry.label}</button>`).join('');
      head.appendChild(menu);
      const headBox = head.getBoundingClientRect();
      const box = button.getBoundingClientRect();
      menu.style.top = `${Math.round(box.bottom - headBox.top + 6)}px`;
      menu.style.right = `${Math.max(6, Math.round(headBox.right - box.right))}px`;
      button.setAttribute('aria-expanded', 'true');
      menu.querySelectorAll('[data-fmcl-send-run]').forEach((entry) => entry.addEventListener('click', () => { closeSendMenu(); run(entry.dataset.fmclSendRun); }));
    };
    // The list a phone's header heads.
    const headChecklist = () => {
      const id = clean(root.querySelector('[data-fmcl-head-of]')?.dataset.fmclHeadOf);
      return id ? checklists().find((entry) => entry.id === id) || null : null;
    };

    // A checklist that asks for a sign-off says whether it has one: who signed and when, or a "To sign" button that
    // opens the sign-off below the card's actions (a name and a drawn signature, once every item is done). It is a
    // small yellow tag beside "Default" under the title at every width (GP-502), not a button in the actions row.
    const signatureHtml = (checklist) => {
      if (!checklist.signature_required) return '';
      const signature = obj(checklist.crew_signature);
      if (clean(signature.signer_name)) return `<span class="fmcl-signature signed" title="${esc(`Signed by ${signature.signer_name}${signature.signed_at ? ` on ${shortDate(signature.signed_at)}` : ''}`)}"><i class="fas fa-signature"></i>${esc(signature.signer_name)}</span>`;
      const open = signUi(checklist.id).open;
      return `<button class="fmcl-signature ${open ? 'open' : ''}" type="button" data-fmcl-sign-open aria-expanded="${String(open)}" title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_fa5306953831ff","Sign off this checklist") ?? "Sign off this checklist")}"><i class="fas fa-signature"></i>${(globalThis.PlatformLanguage?.htmlText("checklists","m_0874ee51f73df9","To sign") ?? "To sign")}</button>`;
    };
    const signPanelHtml = (checklist) => {
      if (!checklist.signature_required || clean(obj(checklist.crew_signature).signer_name) || !signUi(checklist.id).open) return '';
      const items = arr(checklist.items);
      const left = items.filter((item) => !item.completed).length;
      const close = `<button class="fmcl-btn" type="button" data-fmcl-sign-cancel>${(globalThis.PlatformLanguage?.htmlText("checklists","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button>`;
      if (checklist.can_complete !== true) return `<div class="fmcl-sign" data-fmcl-sign><span class="fmcl-sign-note"><i class="fas fa-signature"></i>${(globalThis.PlatformLanguage?.htmlText("checklists","m_1a417aada28a3c","Only someone who can complete this checklist can sign it.") ?? "Only someone who can complete this checklist can sign it.")}</span><div class="fmcl-sign-actions">${close}</div></div>`;
      if (!items.length || left) return `<div class="fmcl-sign" data-fmcl-sign><span class="fmcl-sign-note"><i class="fas fa-signature"></i>${left ? `Sign here once every item is done (${left} to go).` : 'Add items to this checklist before signing it.'}</span><div class="fmcl-sign-actions">${close}</div></div>`;
      const name = clean(signUi(checklist.id).name ?? first(Portal.currentUser?.name, Portal.currentUser?.user?.name, Portal.currentUser?.identity?.name, window.__APP?.userName));
      return `<div class="fmcl-sign ready" data-fmcl-sign><strong><i class="fas fa-signature"></i>${(globalThis.PlatformLanguage?.htmlText("checklists","m_fa5306953831ff","Sign off this checklist") ?? "Sign off this checklist")}</strong><input data-fmcl-sign-name value="${esc(name)}" placeholder="${(globalThis.PlatformLanguage?.htmlText("checklists","m_2d2dbe7ed3c8d7","Your full name") ?? "Your full name")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_2d2dbe7ed3c8d7","Your full name") ?? "Your full name")}" autocomplete="name"><canvas data-fmcl-sign-pad aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_49c6fd54e8b59c","Draw your signature") ?? "Draw your signature")}"></canvas><div class="fmcl-sign-actions"><button class="fmcl-btn" type="button" data-fmcl-sign-clear>${(globalThis.PlatformLanguage?.htmlText("checklists","m_506191e24dd383","Clear") ?? "Clear")}</button>${close}<button class="fmcl-btn primary" type="button" data-fmcl-sign-save>${(globalThis.PlatformLanguage?.htmlText("checklists","m_df6b98fab3cda2","Sign") ?? "Sign")}</button></div></div>`;
    };

    // The signature pad: drawn with a finger or a mouse, kept as an image so a re-render redraws it, sent with the name.
    const bindSignature = (section, checklist) => {
      const pad = section.querySelector('[data-fmcl-sign-pad]');
      if (!pad) return;
      const ui = signUi(checklist.id);
      const ratio = window.devicePixelRatio || 1;
      pad.width = Math.max(1, pad.clientWidth * ratio);
      pad.height = Math.max(1, pad.clientHeight * ratio);
      const pen = pad.getContext('2d');
      const ink = () => { pen.setTransform(ratio, 0, 0, ratio, 0, 0); pen.lineWidth = 2.2; pen.lineCap = 'round'; pen.lineJoin = 'round'; pen.strokeStyle = '#101828'; };
      ink();
      if (ui.image) {
        const drawn = new Image();
        drawn.onload = () => { pen.setTransform(1, 0, 0, 1, 0, 0); pen.drawImage(drawn, 0, 0, pad.width, pad.height); ink(); };
        drawn.src = ui.image;
      }
      let drawing = false;
      const at = (event) => { const box = pad.getBoundingClientRect(); return [event.clientX - box.left, event.clientY - box.top]; };
      pad.addEventListener('pointerdown', (event) => { drawing = true; pad.setPointerCapture?.(event.pointerId); const [x, y] = at(event); pen.beginPath(); pen.moveTo(x, y); pen.lineTo(x + 0.01, y); pen.stroke(); event.preventDefault(); });
      pad.addEventListener('pointermove', (event) => { if (!drawing) return; const [x, y] = at(event); pen.lineTo(x, y); pen.stroke(); event.preventDefault(); });
      const stop = () => { if (!drawing) return; drawing = false; ui.image = pad.toDataURL('image/png'); };
      pad.addEventListener('pointerup', stop);
      pad.addEventListener('pointercancel', stop);
      const nameInput = section.querySelector('[data-fmcl-sign-name]');
      nameInput?.addEventListener('input', () => { ui.name = nameInput.value; });
      section.querySelector('[data-fmcl-sign-clear]')?.addEventListener('click', () => { pen.setTransform(1, 0, 0, 1, 0, 0); pen.clearRect(0, 0, pad.width, pad.height); ink(); ui.image = ''; });
      section.querySelector('[data-fmcl-sign-save]')?.addEventListener('click', async (event) => {
        const button = event.currentTarget;
        const name = clean(nameInput?.value);
        if (!name) { showToast((globalThis.PlatformLanguage?.text("checklists","m_c0e1c0020eb1c5","Checklist") ?? "Checklist"), (globalThis.PlatformLanguage?.text("checklists","m_f44bd4ca2b4882","Type your name to sign.") ?? "Type your name to sign."), false); nameInput?.focus(); return; }
        if (!ui.image) { showToast((globalThis.PlatformLanguage?.text("checklists","m_c0e1c0020eb1c5","Checklist") ?? "Checklist"), (globalThis.PlatformLanguage?.text("checklists","m_23b01ca5b00ffb","Draw your signature in the box.") ?? "Draw your signature in the box."), false); return; }
        const done = busy(button);
        try {
          const result = await window.CrewAPI.projects.signChecklist(orgId(context), projectId(context), checklist.id, { type:'drawn', signer_name:name, image_data:ui.image });
          checklist.crew_signature = obj(result?.checklist?.crew_signature);
          signState[checklist.id] = { open:false, name:null, image:'' };
          showToast((globalThis.PlatformLanguage?.text("checklists","m_c0e1c0020eb1c5","Checklist") ?? "Checklist"), (globalThis.PlatformLanguage?.text("checklists","m_ad1ad337116e8f","Signed.") ?? "Signed."));
          render();
        } catch (error) { done(); showToast((globalThis.PlatformLanguage?.text("checklists","m_c0e1c0020eb1c5","Checklist") ?? "Checklist"), statusError(error), false); }
      });
    };

    // On a phone (GP-276, GP-459) the list on screen heads the tab: its title and "x of y done", the options filter (who
    // completes, customer access), which opens the row that is always shown on a desktop, and dictate. New, Send and
    // Download follow in the header's actions, then More (require photos, checklist settings, delete) at the far right (GP-460).
    const progressText = (done, total) => ((v0, v1) => globalThis.PlatformLanguage?.htmlText("checklists","m_0d10302ea8e7d7",`${v0} of ${v1} done`,{v0,v1}) ?? `${v0} of ${v1} done`)(done, total);
    const listCopyHtml = (checklist, deleted = false) => {
      const items = arr(checklist.items);
      const doneCount = items.filter((item) => item.completed).length;
      const untitled = clean(checklist.title).toLowerCase() === 'untitled checklist';
      return `<div class="fmcl-cl-copy"><input class="fmcl-list-title ${String(untitled ? 'untitled' : '')}" data-fmcl-rename value="${String(untitled ? '' : esc(checklist.title))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("checklists","m_9054974500fee9","Untitled…") ?? "Untitled…")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_3bf1f1282b3808","Checklist title") ?? "Checklist title")}" title="${String(deleted ? 'Deleted checklist' : 'Click to rename')}" ${String(deleted ? 'readonly' : '')}><span class="fmcl-cl-tags">${String(!deleted && clean(checklist.source_key).startsWith('setup:') ? `<span class="fmcl-default-tag" data-fmcl-default title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_a56d2946747d1a","One of your default checklists: projects get it automatically. Edit the defaults in Checklist settings (the gear above).") ?? "One of your default checklists: projects get it automatically. Edit the defaults in Checklist settings (the gear above).")}"><i class="fas fa-thumbtack" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("checklists","m_f59e6b09f14267","Default") ?? "Default")}</span>` : '')}${String(deleted ? '' : `<span class="fmcl-progress" data-fmcl-progress>${progressText(doneCount, items.length)}</span>`)}${String(deleted ? '' : signatureHtml(checklist))}${String(deleted ? `<span class="fmcl-deleted-tag"><i class="fas fa-trash"></i>${((v0) => globalThis.PlatformLanguage?.htmlText("checklists","m_5f680e6eb92fdb",` Deleted ${v0}`,{v0}) ?? ` Deleted ${v0}`)(esc(shortDate(checklist.deleted_at)))}</span>` : '')}</span></div>`;
    };
    const voiceUpdateHtml = () => `<button class="fmcl-icon-btn voice-update" type="button" data-fmcl-voice-update aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_b794aea060fc8f","Update checklist by voice") ?? "Update checklist by voice")}" title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_8f89b708111629","Update by voice") ?? "Update by voice")}"><span class="fm-voice-icon" aria-hidden="true" style="display:inline-block;width:1em;height:1em;flex:none;vertical-align:-.125em;background:currentColor;mask:url(/libraries/voice-icons/dictation.svg) center/contain no-repeat;-webkit-mask:url(/libraries/voice-icons/dictation.svg) center/contain no-repeat"></span></button>`;
    const phoneMoreHtml = (checklist) => {
      const ui = checklistUi(checklist.id);
      const entries = [
        `<button type="button" role="menuitemcheckbox" aria-checked="${String(!!checklist.photos_required)}" data-fmcl-more-run="photos-required" title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_9726ad34d5f556","Every item needs a photo before it can be checked off. Each item can still change its own requirement.") ?? "Every item needs a photo before it can be checked off. Each item can still change its own requirement.")}"><i class="fas fa-camera" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("checklists","m_d180aa12bc3cf5","Require photos") ?? "Require photos")}${checklist.photos_required ? '<i class="fas fa-check fmcl-more-state" aria-hidden="true"></i>' : ''}</button>`,
        canManageDefaults() ? `<button type="button" data-fmcl-more-run="settings"><i class="fas fa-gear" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("checklists","m_5d1f0c6c509647","Checklist settings") ?? "Checklist settings")}</button>` : '',
        `<button type="button" class="danger" data-fmcl-more-run="cl-delete"><i class="fas fa-trash" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("checklists","m_0b91b01a0b286a","Delete checklist") ?? "Delete checklist")}</button>`
      ].join('');
      return `<span class="fmcl-menu-wrap fmcl-phone-tool"><button class="fmcl-icon-btn fmcl-more-btn ${ui.moreOpen ? 'open' : ''}" type="button" data-fmcl-more aria-haspopup="menu" aria-expanded="${String(!!ui.moreOpen)}" aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_ead6d3b487e677","More") ?? "More")}" title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_ead6d3b487e677","More") ?? "More")}"><i class="fas fa-ellipsis-vertical" aria-hidden="true"></i></button><span class="fmcl-more-menu ${ui.moreOpen ? 'open' : ''}" role="menu">${entries}</span></span>`;
    };
    const phoneOptionsHtml = (checklist) => {
      const ui = checklistUi(checklist.id);
      return `<button class="fmcl-icon-btn fmcl-options-btn fmcl-phone-tool ${ui.optionsOpen ? 'open' : ''}" type="button" data-fmcl-options aria-expanded="${String(!!ui.optionsOpen)}" aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_8861fd2daaa620","Who completes and customer access") ?? "Who completes and customer access")}" title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_8861fd2daaa620","Who completes and customer access") ?? "Who completes and customer access")}"><i class="fas fa-filter" aria-hidden="true"></i></button>`;
    };
    // The header's head for the list on a phone's screen: no second head on its card.
    const headListHtml = (checklist) => `<div class="fmcl-head-title fmcl-head-list" data-fmcl-head-of="${esc(checklist.id)}">${listCopyHtml(checklist)}<span class="fmcl-cl-tools">${phoneOptionsHtml(checklist)}${voiceUpdateHtml()}</span></div>`;

    const checklistHtml = (checklist, detail = false, order = 0, deleted = false, headInHeader = false) => {
      const items = arr(checklist.items);
      const doneCount = items.filter((item) => item.completed).length;
      const assignmentUi = assignment(checklist.id);
      const policy = obj(checklist.assignment_policy);
      const assignedUsers = arr(checklist.assigned_user_ids);
      const assignedRoles = arr(checklist.assigned_role_ids);
      const assignedGroups = arr(checklist.assigned_resource_group_ids);
      const specificCount = assignedUsers.length + assignedGroups.length;
      const currentUserAssigned = assignedUsers.length === 1 && assignedUsers[0] === userId(context) && !assignedGroups.length;
      const eligibility = assignmentEligibility(policy, assignedRoles);
      const roleRows = records(assignmentUi.roles, 'roles', 'access_roles', 'documents', 'items').map((entry) => ({ ...obj(entry?.data), ...obj(entry) }));
      const roleLabels = new Map(roleRows.map((role) => [clean(first(role.id, role.role_id)), first(role.name, role.label, labelize(first(role.id, role.role_id)))]).filter(([id]) => id));
      const groupKinds = new Map();
      arr(assignmentUi.catalog).filter((subject) => clean(subject.subject_type) === 'resource_group').forEach((subject) => {
        const id = clean(first(subject.group_kind_id, subject.kind_id));
        if (id && !groupKinds.has(id)) groupKinds.set(id, first(subject.group_kind_name, subject.kind_name, subject.group_kind_label, labelize(id)));
      });
      const tokenLabel = (token) => {
        const [type, id] = token.split(':');
        if (type === 'role') return first(roleLabels.get(id), labelize(id));
        if (type === 'group') return `Any ${first(groupKinds.get(id), labelize(id))}`;
        if (id === 'organization_user') return 'Any person';
        if (id === 'resource_group') return 'Any group';
        if (id === 'organization_connection') return 'Any subcontractor';
        return labelize(id);
      };
      const assignmentLabel = specificCount
        ? (currentUserAssigned ? "I'm assigned" : `${specificCount} assigned`)
        : eligibility.tokens.length === 1 ? tokenLabel(eligibility.tokens[0])
          : eligibility.tokens.length ? `${eligibility.tokens.length} eligible types` : 'Everyone';
      const selectedSubjects = new Set([...assignedUsers.map((id) => `organization_user:${id}`), ...assignedGroups.map((id) => `resource_group:${id}`)]);
      const subjectChoices = arr(assignmentUi.subjects)
        .filter((subject) => clean(subject.subject_type) === 'organization_user' && !selectedSubjects.has(`${subject.subject_type}:${subject.id}`))
        .map((subject) => ({ value:`${subject.subject_type}:${subject.id}`, label:subject.id === userId(context) ? "I'm assigned" : first(subject.name, subject.user?.name, subject.title, subject.id) }));
      const assigneeChips = [
        ...assignedUsers.map((id) => ({ type:'organization_user', id, label:id === userId(context) ? "I'm assigned" : first(obj(checklist.assigned_user_names)[id], id) })),
        ...assignedGroups.map((id) => ({ type:'resource_group', id, label:first(obj(checklist.assigned_resource_group_names)[id], id) }))
      ].map((entry) => `<button class="fmcl-assignee" type="button" data-fmcl-unassign="${esc(entry.type)}:${esc(entry.id)}">${esc(entry.label)}<i class="fas fa-xmark"></i></button>`).join('');
      const selectedTokens = new Set(eligibility.tokens);
      const eligibilityOptions = [
        ...roleRows.filter((role) => clean(first(role.status, 'active')) !== 'archived').map((role) => ({ token:`role:${clean(first(role.id, role.role_id))}`, label:first(role.name, role.label, labelize(first(role.id, role.role_id))) })),
        ...[...groupKinds].map(([id, label]) => ({ token:`group:${id}`, label:((v0) => globalThis.PlatformLanguage?.text("checklists","m_87360d11b84f32",`Any ${v0}`,{v0}) ?? `Any ${v0}`)(label) })),
        { token:'subject:organization_user', label:(globalThis.PlatformLanguage?.text("checklists","m_0c0dbcd34d342b","Any person") ?? "Any person") },
        { token:'subject:resource_group', label:(globalThis.PlatformLanguage?.text("checklists","m_7d1c70fae3b92e","Any group") ?? "Any group") },
        { token:'subject:organization_connection', label:(globalThis.PlatformLanguage?.text("checklists","m_0694300cbbf617","Any subcontractor") ?? "Any subcontractor") }
      ].filter((option, index, options) => option.token && !selectedTokens.has(option.token) && options.findIndex((entry) => entry.token === option.token) === index);
      const eligibilityChips = eligibility.tokens.map((token) => `<span class="fmcl-type-chip">${String(esc(tokenLabel(token)))}<button type="button" data-fmcl-eligibility-remove="${String(esc(token))}" aria-label="${((v2) => globalThis.PlatformLanguage?.htmlText("checklists","m_b44c243626b37c",`Remove ${v2}`,{v2}) ?? `Remove ${v2}`)(esc(tokenLabel(token)))}"><i class="fas fa-xmark"></i></button></span>`).join('');
      const customer = obj(checklist.customer_access);
      const customerPanel = customerUi(checklist.id);
      const sharedWithCustomer = customer.visible === true;
      const customerLevel = !sharedWithCustomer ? '' : customer.can_edit_items ? 'edit' : customer.can_complete ? 'complete' : 'view';
      const customerLabel = customerLevel ? `Customer can: ${customerLevel === 'view' ? 'View' : customerLevel === 'complete' ? 'Complete' : 'Edit'}` : 'No customer access';
      const untitled = clean(checklist.title).toLowerCase() === 'untitled checklist';
      const collapsed = checklistUi(checklist.id).collapsed;
      return `<section class="fmcl-card ${String(detail ? 'detail' : '')} ${String(headInHeader ? 'no-head' : '')} ${String(collapsed ? 'collapsed' : '')} ${String(checklistUi(checklist.id).optionsOpen ? 'options-open' : '')} ${String(deleted ? 'deleted' : '')} ${String(assignmentUi.open || customerPanel.open || checklistUi(checklist.id).moreOpen || arr(checklist.items).some((item) => noteState[item.id]?.menuOpen) ? 'menu-open' : '')}" data-fmcl-list="${String(esc(checklist.id))}" data-fmcl-customer-shared="${String(sharedWithCustomer)}" data-fmcl-order="${String(order)}" data-fmcl-deleted="${String(deleted)}">
        ${String(headInHeader ? '' : `<div class="fmcl-cl-head"><button class="fmcl-cl-icon" type="button" data-fmcl-collapse aria-expanded="${String(!collapsed)}" aria-label="${((v7) => globalThis.PlatformLanguage?.htmlText("checklists","m_ce48bcc0fd78ab",`${v7} checklist`,{v7}) ?? `${v7} checklist`)(collapsed ? 'Expand' : 'Collapse')}" title="${String(collapsed ? 'Expand checklist' : 'Collapse checklist')}"><i class="fas ${String(collapsed ? 'fa-chevron-down' : 'fa-chevron-up')}"></i></button>${listCopyHtml(checklist, deleted)}<span class="fmcl-cl-tools">${String(!deleted && data?.permissions?.crew_send === true ? `<button class="fmcl-icon-btn" type="button" data-fmcl-send-crew aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_6baf833ff896ca","Send to crew app") ?? "Send to crew app")}" title="${esc(sentLabel(checklist))}"><i class="fas fa-mobile-screen-button"></i></button>` : '')}${String(!deleted && documentsOn() ? `<button class="fmcl-icon-btn" type="button" data-fmcl-document aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_bbb5f3d70ddd66","Checklist document") ?? "Checklist document")}" title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_ca9dd8bc3670c2","Save to Documents, then email, download or print") ?? "Save to Documents, then email, download or print")}"><i class="fas fa-file-lines"></i></button>` : '')}${voiceUpdateHtml()}</span></div>`)}
        <div class="fmcl-card-body"><div class="fmcl-card-body-inner">
          <div class="fmcl-card-actions">
            <span class="fmcl-menu-wrap"><button class="fmcl-config-btn ${String(assignmentUi.open ? 'open' : '')}" type="button" data-fmcl-assign><i class="fas fa-user-group"></i>${((v16) => globalThis.PlatformLanguage?.htmlText("checklists","m_467cf3556084e7",` Completes: ${v16} `,{v16}) ?? ` Completes: ${v16} `)(esc(assignmentLabel))}<i class="fas fa-chevron-down"></i></button><div class="fmcl-assignment ${String(assignmentUi.open ? 'open' : '')}" data-fmcl-assignment>
              <div class="fmcl-assignment-top"><div class="fmcl-field-editing"><span>${(globalThis.PlatformLanguage?.htmlText("checklists","m_b983a2145eb15f","Allow field editing") ?? "Allow field editing")}</span><button class="fmcl-switch ${String(checklist.crew_editable ? 'on' : '')}" type="button" data-fmcl-editable-v2 aria-pressed="${String(!!checklist.crew_editable)}"></button></div><div class="fmcl-field-editing" title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_85a2e67110feec","Whoever completes this checklist signs it once every item is done, here or in the crew app. Printed copies get a signature line.") ?? "Whoever completes this checklist signs it once every item is done, here or in the crew app. Printed copies get a signature line.")}"><span>${(globalThis.PlatformLanguage?.htmlText("checklists","m_bd11b7eff758d3","Require signature") ?? "Require signature")}</span><button class="fmcl-switch ${String(checklist.signature_required ? 'on' : '')}" type="button" data-fmcl-signature-required aria-pressed="${String(!!checklist.signature_required)}"></button></div><div class="fmcl-field-editing" title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_9726ad34d5f556","Every item needs a photo before it can be checked off. Each item can still change its own requirement.") ?? "Every item needs a photo before it can be checked off. Each item can still change its own requirement.")}"><span>${(globalThis.PlatformLanguage?.htmlText("checklists","m_d180aa12bc3cf5","Require photos") ?? "Require photos")}</span><button class="fmcl-switch ${String(checklist.photos_required ? 'on' : '')}" type="button" data-fmcl-photos-required aria-pressed="${String(!!checklist.photos_required)}"></button></div></div>
              <div class="fmcl-assignment-stack">
                <div class="fmcl-assignment-field"><span class="fmcl-compact-label">${(globalThis.PlatformLanguage?.htmlText("checklists","m_a3b601c625c54a","Eligible type") ?? "Eligible type")}</span><div class="fmcl-eligibility">${String(eligibilityChips || `<span class="fmcl-type-chip" data-fmcl-everyone>${(globalThis.PlatformLanguage?.htmlText("checklists","m_ba4c0181dbbab5","Everyone") ?? "Everyone")}</span>`)}${String(eligibility.customRules.length ? `<span class="fmcl-type-chip" title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_ef04a14ddff020","Additional filters are inherited from the scope definition.") ?? "Additional filters are inherited from the scope definition.")}">${(globalThis.PlatformLanguage?.htmlText("checklists","m_14b5d0674601b3","Scope filters") ?? "Scope filters")}</span>` : '')}<div class="fmcl-expand-picker ${String(assignmentUi.eligibilityPickerOpen ? 'open' : '')}" data-fmcl-picker="eligibility"><button class="fmcl-expand-trigger" type="button" data-fmcl-picker-toggle="eligibility" aria-expanded="${String(assignmentUi.eligibilityPickerOpen)}"><i class="fas fa-plus"></i><span>${(globalThis.PlatformLanguage?.htmlText("checklists","m_7ce48edf7d0424","Add eligible type") ?? "Add eligible type")}</span></button><div class="fmcl-picker-options">${String(assignmentUi.loading ? `<span class="fmcl-picker-empty">${(globalThis.PlatformLanguage?.htmlText("checklists","m_60869a53c82d79","Loading types…") ?? "Loading types…")}</span>` : `<button type="button" data-fmcl-eligibility-option="everyone">${(globalThis.PlatformLanguage?.htmlText("checklists","m_ba4c0181dbbab5","Everyone") ?? "Everyone")}</button>${eligibilityOptions.map((option) => `<button type="button" data-fmcl-eligibility-option="${esc(option.token)}">${esc(option.label)}</button>`).join('')}`)}</div></div></div></div>
                <div class="fmcl-assignment-field"><span class="fmcl-compact-label">${(globalThis.PlatformLanguage?.htmlText("checklists","m_6167d42c586703","Assign person") ?? "Assign person")}</span><div class="fmcl-eligibility">${String(assigneeChips || '')}<div class="fmcl-expand-picker ${String(assignmentUi.personPickerOpen ? 'open' : '')}" data-fmcl-picker="person"><button class="fmcl-expand-trigger" type="button" data-fmcl-picker-toggle="person" aria-expanded="${String(assignmentUi.personPickerOpen)}"><i class="fas fa-plus"></i><span>${(globalThis.PlatformLanguage?.htmlText("checklists","m_6167d42c586703","Assign person") ?? "Assign person")}</span></button><div class="fmcl-picker-options">${String(assignmentUi.loading ? `<span class="fmcl-picker-empty">${(globalThis.PlatformLanguage?.htmlText("checklists","m_e35d44ebe92c7e","Loading people…") ?? "Loading people…")}</span>` : subjectChoices.length ? subjectChoices.map((subject) => `<button type="button" data-fmcl-person-option="${esc(subject.value)}">${esc(subject.label)}</button>`).join('') : `<span class="fmcl-picker-empty">${(globalThis.PlatformLanguage?.htmlText("checklists","m_0559904744409b","No eligible people found") ?? "No eligible people found")}</span>`)}</div></div></div></div>
              </div>
              ${String(assignmentUi.error ? `<div class="fmcl-drawer-hint">${esc(assignmentUi.error)}</div>` : '')}
            </div></span>
            <span class="fmcl-menu-wrap"><button class="fmcl-config-btn customer ${String(sharedWithCustomer ? 'on' : '')} ${String(customerPanel.open ? 'open' : '')}" type="button" data-fmcl-customer><i class="fas fa-user-shield"></i> ${String(esc(customerLabel))} <i class="fas fa-chevron-down"></i></button><div class="fmcl-customer ${String(customerPanel.open ? 'open' : '')}" data-fmcl-customer-panel><div class="fmcl-compact-field"><span class="fmcl-compact-label">${(globalThis.PlatformLanguage?.htmlText("checklists","m_df7c812069f56a","Customer can") ?? "Customer can")}</span><div class="fmcl-customer-levels" role="group" aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_8081e27d7264bc","Customer checklist access") ?? "Customer checklist access")}"><button type="button" class="${String(!customerLevel ? 'on' : '')}" data-fmcl-customer-level="private">${(globalThis.PlatformLanguage?.htmlText("checklists","m_2d4ff8a83b1b5c","None") ?? "None")}</button><button type="button" class="${String(customerLevel === 'view' ? 'on' : '')}" data-fmcl-customer-level="view">${(globalThis.PlatformLanguage?.htmlText("checklists","m_f3c2eb85778751","Read-only") ?? "Read-only")}</button><button type="button" class="${String(customerLevel === 'complete' ? 'on' : '')}" data-fmcl-customer-level="complete">${(globalThis.PlatformLanguage?.htmlText("checklists","m_e8e493437c1a17","Complete") ?? "Complete")}</button><button type="button" class="${String(customerLevel === 'edit' ? 'on' : '')}" data-fmcl-customer-level="edit">${(globalThis.PlatformLanguage?.htmlText("checklists","m_5b9378df7220c1","Edit") ?? "Edit")}</button></div></div></div></span>
            <span class="fmcl-cl-tools"><span class="fmcl-count">${String(doneCount)}/${String(items.length)}</span><button class="fmcl-icon-btn danger" type="button" data-fmcl-cl-delete aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_0b91b01a0b286a","Delete checklist") ?? "Delete checklist")}"><i class="fas fa-trash"></i></button></span>
          </div>
          ${String(signPanelHtml(checklist))}
          <div class="fmcl-voice-mount" data-fmcl-voice-mount></div>
          ${String(items.length ? `<div class="fmcl-items">${((grouped) => items.map((item, index) => `${grouped ? shoppingGroupHtml(items, index) : ''}${itemHtml(checklist, item)}`).join(''))(isShoppingList(checklist) && shoppingSuppliers(items) > 1)}</div>` : `<div class="fmcl-empty-voice"><div class="fmcl-empty-voice-inner"><button class="fmcl-empty-voice-button" type="button" data-fmcl-empty-voice aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_2d8f75a3258628","Create the list with just your voice") ?? "Create the list with just your voice")}"><span class="fm-voice-icon" aria-hidden="true" style="display:inline-block;width:1em;height:1em;flex:none;vertical-align:-.125em;background:currentColor;mask:url(/libraries/voice-icons/dictation.svg) center/contain no-repeat;-webkit-mask:url(/libraries/voice-icons/dictation.svg) center/contain no-repeat"></span></button><span>${(globalThis.PlatformLanguage?.htmlText("checklists","m_274d5307ddcfc4","Create the list with just your voice.") ?? "Create the list with just your voice.")}</span></div><div class="fmcl-empty-voice-mount" data-fmcl-empty-voice-mount></div></div>`)}
          <div class="fmcl-add"><input data-fmcl-new-item placeholder="${(globalThis.PlatformLanguage?.htmlText("checklists","m_7b2113cc856add","Add an item…") ?? "Add an item…")}">${String(isShoppingList(checklist) ? '' : `<div class="fmcl-item-type-toggle" role="group" aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_ba5dd11f1bb044","Item type") ?? "Item type")}"><button class="${String(newItemType(checklist) === 'rating' ? '' : 'on')}" type="button" data-fmcl-new-item-type="todo" aria-pressed="${String(newItemType(checklist) !== 'rating')}">${(globalThis.PlatformLanguage?.htmlText("checklists","m_d2ab565901fd0a","Task") ?? "Task")}</button><button class="${String(newItemType(checklist) === 'rating' ? 'on' : '')}" type="button" data-fmcl-new-item-type="rating" aria-pressed="${String(newItemType(checklist) === 'rating')}">${(globalThis.PlatformLanguage?.htmlText("checklists","m_ff908def5f42c6","Rating") ?? "Rating")}</button></div>`)}<button class="fmcl-btn primary" type="button" data-fmcl-add-item><i class="fas fa-plus"></i></button></div>
        </div></div>
      </section>`;
    };

    const layoutChecklistGrid = () => {
      const grid = root.querySelector('.fmcl-grid:not(.detail)');
      if (!grid) return;
      const cards = [...grid.querySelectorAll('.fmcl-card')].sort((left, right) => Number(left.dataset.fmclOrder) - Number(right.dataset.fmclOrder));
      if (!cards.length) return;
      const columnCount = window.matchMedia('(max-width:760px)').matches ? 1 : 2;
      const columns = Array.from({ length:columnCount }, () => {
        const column = document.createElement('div');
        column.className = 'fmcl-masonry-column';
        return column;
      });
      const heights = columns.map(() => 0);
      cards.forEach((card, index) => {
        const height = card.getBoundingClientRect().height;
        const target = index === 0 ? 0 : heights.indexOf(Math.min(...heights));
        columns[target].appendChild(card);
        heights[target] += height + 14;
      });
      grid.replaceChildren(...columns);
    };

    // Checklist settings (GP-1, GP-72): the organization's default checklists, listed on the left and edited on the
    // right like a project checklist, without the ticking. Which stages each is added in is set in the Automations Hub
    // ("See Advanced Controls"). Opened by the gear in the header, inside this tab (`checklistView=settings`); read
    // and saved through the `checklist-defaults` provider and the `checklists.defaults.save` action.
    const defaults = { loading:false, error:'', value:null, selected:'', focus:'', newType:'todo', pending:0, queue:Promise.resolve() };
    const canManageDefaults = () => data?.management === true || data?.permissions?.manage === true;
    const defaultsTarget = () => ({ scope:'project', organizationId:orgId(context), projectId:projectId(context) });
    const loadDefaults = async () => {
      defaults.loading = true;
      defaults.error = '';
      if (activeView === 'settings' && data && !destroyed) render();
      try {
        const read = await window.PlatformAPI.publication.read(orgId(context), { provider:'checklist-defaults', export:'settings', target:defaultsTarget() });
        const result = read?.result || read;
        if (result?.status && result.status !== 'ready') throw new Error(result.message || 'Checklist settings could not be loaded.');
        defaults.value = obj(result?.value);
      } catch (error) {
        defaults.error = statusError(error, 'Checklist settings could not be loaded.');
      } finally {
        defaults.loading = false;
        if (activeView === 'settings' && data && !destroyed) render();
      }
    };
    // Saves run one after another, each against the revision the last one returned; a failure reloads what is saved.
    // Edits show at once; what the server returns replaces them only once no other save is waiting, so a quick second
    // edit is never undone on screen by the answer to the first.
    const saveDefaults = (input, after) => {
      defaults.pending += 1;
      defaults.queue = defaults.queue.catch(() => {}).then(async () => {
        const written = await window.PlatformAPI.publication.invoke(orgId(context), 'checklists.defaults.save', defaultsTarget(),
          { expected_revision:Number(defaults.value?.revision || 0), ...input },
          { idempotencyKey:globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}` });
        const result = written?.result || written;
        if (result?.status && !['succeeded', 'ready'].includes(result.status)) throw new Error(result.message || 'Checklist settings were not saved.');
        const value = obj(result?.value);
        defaults.pending -= 1;
        if (defaults.pending) defaults.value = { ...defaults.value, revision:value.revision };
        else defaults.value = value;
        if (typeof after === 'function') await after(value);
      }).catch((error) => {
        defaults.pending = Math.max(0, defaults.pending - 1);
        showToast((globalThis.PlatformLanguage?.text("checklists","m_5d1f0c6c509647","Checklist settings") ?? "Checklist settings"), statusError(error, 'Checklist settings were not saved.'), false);
        return loadDefaults();
      }).finally(() => { if (activeView === 'settings' && !destroyed) render(); });
      return defaults.queue;
    };
    const defaultLists = () => arr(defaults.value?.checklists);
    const findDefault = (key) => defaultLists().find((entry) => entry.key === key) || null;
    // On a phone the list and the editor take turns; on a wider screen the first default is open until one is picked.
    const narrow = () => window.matchMedia?.('(max-width:760px)').matches === true;
    const openDefaultKey = () => {
      if (findDefault(defaults.selected)) return defaults.selected;
      return narrow() ? '' : (defaultLists()[0]?.key || '');
    };
    const changeDefault = (key, changes) => {
      const entry = findDefault(key);
      if (!entry) return;
      Object.assign(entry, changes);
      render();
      void saveDefaults({ update:{ key, ...changes } });
    };
    const changeItems = (key, change) => {
      const entry = findDefault(key);
      if (!entry) return;
      const items = arr(entry.items).map((item) => ({ title:clean(item.title), item_type:item.item_type === 'rating' ? 'rating' : 'todo' }));
      change(items);
      changeDefault(key, { items:items.filter((item) => item.title) });
    };
    // The Automations Hub is a portal app: open it in the portal that holds this project window, and close the window.
    const hubHost = () => {
      let target = window;
      try { while (target.parent !== target && target.parent.Portal?.navigation) target = target.parent; } catch (_) { /* foreign parent */ }
      return target;
    };
    const hubAvailable = () => {
      const hasApp = hubHost().Portal?.currentUser?.hasApp;
      return !!hubHost().Portal?.navigation && (typeof hasApp !== 'function' || hasApp('portal.automations_hub'));
    };
    const openAutomationsHub = () => {
      const host = hubHost();
      const navigation = host.Portal?.navigation;
      (navigation?.navigate || navigation?.push)?.call(navigation, { tab:'automations_hub' }, { source:'checklist-settings-advanced', ownedKeys:['tab'] });
      try {
        const name = String(window.name || '');
        const windows = window.parent !== window ? window.parent.FirstMateProjectWindows : null;
        const token = name.startsWith('fm-project-window:') ? name.slice(18) : '';
        if (token && windows?.accepts?.(token, window)) windows.close(token);
      } catch (_) { /* not in a project window */ }
    };
    const openSettings = () => {
      activeView = 'settings';
      render();
      if (!defaults.value && !defaults.loading) void loadDefaults();
      if (!Portal.navigation?.applying) Portal.navigation?.push?.({ checklistView:'settings' }, { source:'project-checklist-view', ownedKeys:['checklistView'] });
    };
    const closeSettings = () => {
      activeView = 'all';
      render();
      if (!Portal.navigation?.applying) Portal.navigation?.push?.({ checklistView:null }, { source:'project-checklist-view', ownedKeys:['checklistView'] });
    };
    const itemCount = (count) => count === 1 ? '1 item' : `${count} items`;
    const defaultMeta = (entry) => [itemCount(arr(entry.items).length), entry.signature_required ? 'Sign-off' : '', entry.customer && entry.customer !== 'none' ? 'Customer sees it' : ''].filter(Boolean).join(' · ');
    const defaultEditorHtml = (entry) => {
      const items = arr(entry.items);
      const customer = entry.customer === 'complete' || entry.customer === 'view' ? entry.customer : 'none';
      const levels = [{ value:'none', label:(globalThis.PlatformLanguage?.text("checklists","m_c281ea265d6247","No access") ?? "No access") }, { value:'view', label:(globalThis.PlatformLanguage?.text("checklists","m_2b8e4c9b866e80","View") ?? "View") }, { value:'complete', label:(globalThis.PlatformLanguage?.text("checklists","m_e8e493437c1a17","Complete") ?? "Complete") }];
      const rows = items.map((item, index) => `<div class="fmcl-item fmcl-def-item ${item.item_type === 'rating' ? '' : 'is-todo'}" data-fmcl-def-item="${index}"><div class="fmcl-item-main">
          <span class="fmcl-def-num" aria-hidden="true">${index + 1}</span>
          <input class="fmcl-def-item-title" data-fmcl-def-field="item:${index}" value="${esc(item.title)}" aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_5be12a31e41de3","Item") ?? "Item")}" maxlength="300">
          ${item.item_type === 'rating' ? `<span class="fmcl-def-type" title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_ced420c92bde61","People rate this item Good, Okay or Needs work") ?? "People rate this item Good, Okay or Needs work")}"><i class="fas fa-star-half-stroke" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("checklists","m_ff908def5f42c6","Rating") ?? "Rating")}</span>` : ''}
          <span class="fmcl-item-tools"><button class="fmcl-icon-btn fmcl-item-action" type="button" data-fmcl-def-move="-1" aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_f51d0d563b4d76","Move up") ?? "Move up")}" title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_f51d0d563b4d76","Move up") ?? "Move up")}" ${index === 0 ? 'disabled' : ''}><i class="fas fa-arrow-up"></i></button><button class="fmcl-icon-btn fmcl-item-action" type="button" data-fmcl-def-move="1" aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_8dda6677ff0f34","Move down") ?? "Move down")}" title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_8dda6677ff0f34","Move down") ?? "Move down")}" ${index === items.length - 1 ? 'disabled' : ''}><i class="fas fa-arrow-down"></i></button><button class="fmcl-icon-btn fmcl-item-action" type="button" data-fmcl-def-item-remove aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_79a02ecd535f66","Remove item") ?? "Remove item")}" title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_79a02ecd535f66","Remove item") ?? "Remove item")}"><i class="fas fa-xmark"></i></button></span>
        </div></div>`).join('');
      return `<section class="fmcl-card detail fmcl-def-card" data-fmcl-def-editor="${esc(entry.key)}">
        <div class="fmcl-cl-head"><button class="fmcl-icon-btn fmcl-def-back" type="button" data-fmcl-def-close aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_ee46d9fb237b0a","All default checklists") ?? "All default checklists")}" title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_ee46d9fb237b0a","All default checklists") ?? "All default checklists")}"><i class="fas fa-arrow-left"></i></button><span class="fmcl-cl-icon" aria-hidden="true"><i class="fas fa-list-check"></i></span><div class="fmcl-cl-copy"><input class="fmcl-list-title" data-fmcl-def-field="title" value="${esc(entry.title)}" aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_3bf1f1282b3808","Checklist title") ?? "Checklist title")}" maxlength="160"><span class="fmcl-default-tag"><i class="fas fa-thumbtack" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("checklists","m_f59e6b09f14267","Default") ?? "Default")}</span></div><span class="fmcl-cl-tools"><button class="fmcl-icon-btn danger" type="button" data-fmcl-def-remove aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_ddee911886da7c","Stop using this default") ?? "Stop using this default")}" title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_650753184df105","Stop adding this checklist to new projects") ?? "Stop adding this checklist to new projects")}"><i class="fas fa-trash"></i></button></span></div>
        <div class="fmcl-card-actions fmcl-def-options">
          <div class="fmcl-field-editing" title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_7918c0153eb156","Whoever completes this checklist signs it once every item is done.") ?? "Whoever completes this checklist signs it once every item is done.")}"><span>${(globalThis.PlatformLanguage?.htmlText("checklists","m_3ece8cdfdc8f9b","Sign-off") ?? "Sign-off")}</span><button class="fmcl-switch ${entry.signature_required ? 'on' : ''}" type="button" data-fmcl-def-sign aria-pressed="${String(!!entry.signature_required)}" aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_3ece8cdfdc8f9b","Sign-off") ?? "Sign-off")}"></button></div>
          <div class="fmcl-def-customer"><span class="fmcl-compact-label">${(globalThis.PlatformLanguage?.htmlText("checklists","m_df7c812069f56a","Customer can") ?? "Customer can")}</span><div class="fmcl-customer-levels" role="group" aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_df7c812069f56a","Customer can") ?? "Customer can")}">${levels.map((level) => `<button type="button" class="${customer === level.value ? 'on' : ''}" data-fmcl-def-customer="${level.value}" aria-pressed="${String(customer === level.value)}">${esc(level.label)}</button>`).join('')}</div></div>
        </div>
        ${items.length ? `<div class="fmcl-items fmcl-def-items">${rows}</div>` : `<div class="fmcl-set-empty">${(globalThis.PlatformLanguage?.htmlText("checklists","m_b52a1341da2a7d","No items yet. Add the first one below.") ?? "No items yet. Add the first one below.")}</div>`}
        <div class="fmcl-add"><input data-fmcl-def-new-item placeholder="${(globalThis.PlatformLanguage?.htmlText("checklists","m_7b2113cc856add","Add an item…") ?? "Add an item…")}" maxlength="300"><div class="fmcl-item-type-toggle" role="group" aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_ba5dd11f1bb044","Item type") ?? "Item type")}"><button class="${defaults.newType === 'rating' ? '' : 'on'}" type="button" data-fmcl-def-new-type="todo" aria-pressed="${String(defaults.newType !== 'rating')}">${(globalThis.PlatformLanguage?.htmlText("checklists","m_d2ab565901fd0a","Task") ?? "Task")}</button><button class="${defaults.newType === 'rating' ? 'on' : ''}" type="button" data-fmcl-def-new-type="rating" aria-pressed="${String(defaults.newType === 'rating')}">${(globalThis.PlatformLanguage?.htmlText("checklists","m_ff908def5f42c6","Rating") ?? "Rating")}</button></div><button class="fmcl-btn primary fmcl-def-add" type="button" data-fmcl-def-add aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_4d801afb3ef0c9","Add item") ?? "Add item")}" title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_4d801afb3ef0c9","Add item") ?? "Add item")}"><i class="fas fa-plus"></i></button></div>
        <p class="fmcl-set-hint">${(globalThis.PlatformLanguage?.htmlText("checklists","m_ae84485ae82566","New projects get this checklist as it is here. Projects that already have it keep their own copy.") ?? "New projects get this checklist as it is here. Projects that already have it keep their own copy.")}</p>
      </section>`;
    };
    // Shopping lists made in Order materials show in this tab unless this is turned off (GP-231).
    const shoppingSettingHtml = (value) => {
      if (typeof value?.show_shopping_lists !== 'boolean') return '';
      const on = value.show_shopping_lists !== false;
      return `<div class="fmcl-setting-row fmcl-def-shopping"><span><strong><i class="fas fa-basket-shopping" aria-hidden="true"></i> Show shopping lists</strong></span><button class="fmcl-switch ${on ? 'on' : ''}" type="button" data-fmcl-show-shopping aria-pressed="${String(on)}" aria-label="Show shopping lists"></button></div>`;
    };
    const settingsHtml = () => {
      const value = defaults.value;
      const advanced = hubAvailable() ? `<button class="fmcl-btn fmcl-def-advanced" type="button" data-fmcl-advanced aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_1f82a9db4e55ee","See Advanced Controls") ?? "See Advanced Controls")}" title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_378fe929a360bf","Which stages of each pipeline add these checklists, and every other automation") ?? "Which stages of each pipeline add these checklists, and every other automation")}"><i class="fas fa-diagram-project" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("checklists","m_1f82a9db4e55ee","See Advanced Controls") ?? "See Advanced Controls")}</span></button>` : '';
      const head = `<header class="fmcl-head"><div class="fmcl-head-title"><button class="fmcl-icon-btn fmcl-set-back" type="button" data-fmcl-settings-close aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_f022d992b0b768","Back to checklists") ?? "Back to checklists")}" title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_f022d992b0b768","Back to checklists") ?? "Back to checklists")}"><i class="fas fa-arrow-left"></i></button><i class="fas fa-sliders"></i><div><strong>${(globalThis.PlatformLanguage?.htmlText("checklists","m_5d1f0c6c509647","Checklist settings") ?? "Checklist settings")}</strong><p class="fmcl-sub">${(globalThis.PlatformLanguage?.htmlText("checklists","m_387824e7b68078","The checklists every new project starts with") ?? "The checklists every new project starts with")}</p></div></div><div class="fmcl-head-actions">${advanced}</div></header>`;
      if (!value) {
        const body = defaults.error
          ? `<div class="fmcl-state"><div><i class="fas fa-triangle-exclamation" style="font-size:24px;color:#b42318"></i><strong>${esc(defaults.error)}</strong><button class="fmcl-btn" type="button" data-fmcl-settings-retry>${(globalThis.PlatformLanguage?.htmlText("checklists","m_ef39ad5e614a24","Try again") ?? "Try again")}</button></div></div>`
          : stateHtml('loading', 'Loading checklist settings');
        return `<div class="fmcl-shell"><div class="fmcl-page fmcl-settings" data-fmcl-settings-panel>${head}<div class="fmcl-content">${body}</div></div></div>`;
      }
      const lists = defaultLists();
      const openKey = openDefaultKey();
      const open = findDefault(openKey);
      const defaultKeys = new Set(lists.map((entry) => clean(entry.source_key)));
      const candidates = checklists().filter((checklist) => !defaultKeys.has(clean(checklist.source_key)));
      const listHtml = lists.length
        ? `<div class="fmcl-def-rows" role="list">${lists.map((entry) => `<button class="fmcl-def-row ${entry.key === openKey ? 'active' : ''}" type="button" role="listitem" data-fmcl-def-open="${esc(entry.key)}" aria-current="${String(entry.key === openKey)}"><i class="fas fa-list-check" aria-hidden="true"></i><span class="fmcl-set-default-copy"><strong>${esc(entry.title)}</strong><span>${esc(defaultMeta(entry))}</span></span><i class="fas fa-chevron-right fmcl-def-chevron" aria-hidden="true"></i></button>`).join('')}</div>`
        : `<div class="fmcl-set-empty">${(globalThis.PlatformLanguage?.htmlText("checklists","m_4ae111c6fc7f79","No default checklists yet.") ?? "No default checklists yet.")}</div>`;
      const adopt = candidates.length
        ? `<details class="fmcl-def-adopt"><summary>${(globalThis.PlatformLanguage?.htmlText("checklists","m_33e591a7801d92","Make one of this project's checklists a default") ?? "Make one of this project's checklists a default")}</summary><ul class="fmcl-set-defaults">${candidates.map((checklist) => `<li class="fmcl-set-default"><i class="fas fa-clipboard-list"></i><div class="fmcl-set-default-copy"><strong>${esc(checklist.title || (globalThis.PlatformLanguage?.text("checklists","m_fe7779543e8858","Untitled checklist") ?? "Untitled checklist"))}</strong><span>${esc(itemCount(arr(checklist.items).length))}</span></div><button class="fmcl-btn" type="button" data-fmcl-set-adopt="${esc(checklist.id)}"><i class="fas fa-thumbtack"></i><span>${(globalThis.PlatformLanguage?.htmlText("checklists","m_3746f0e0bded17","Make default") ?? "Make default")}</span></button></li>`).join('')}</ul></details>`
        : '';
      const side = `<aside class="fmcl-def-side"><div class="fmcl-def-side-head"><h3>${(globalThis.PlatformLanguage?.htmlText("checklists","m_248b0ab76b63a4","Default checklists") ?? "Default checklists")}</h3><button class="fmcl-btn primary" type="button" data-fmcl-def-new title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_b70354af94995d","Start a new default checklist") ?? "Start a new default checklist")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_05523fba86481f","New default checklist") ?? "New default checklist")}"><i class="fas fa-plus" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("checklists","m_96834d2fc9c9a5","New") ?? "New")}</span></button></div>${listHtml}${adopt}${shoppingSettingHtml(value)}</aside>`;
      const editor = `<div class="fmcl-def-editor">${open ? defaultEditorHtml(open) : (lists.length ? `<div class="fmcl-set-empty fmcl-def-none">${(globalThis.PlatformLanguage?.htmlText("checklists","m_a6e985d454b190","Pick a default checklist to edit it.") ?? "Pick a default checklist to edit it.")}</div>` : `<div class="fmcl-set-empty fmcl-def-none">${(globalThis.PlatformLanguage?.htmlText("checklists","m_f331b29f9416fd","Start a default checklist with New, or make one of this project's checklists a default.") ?? "Start a default checklist with New, or make one of this project's checklists a default.")}</div>`)}</div>`;
      return `<div class="fmcl-shell"><div class="fmcl-page fmcl-settings" data-fmcl-settings-panel>${head}<div class="fmcl-content"><div class="fmcl-def ${findDefault(defaults.selected) ? 'showing-editor' : ''}">${side}${editor}</div></div></div></div>`;
    };
    const bindSettings = () => {
      root.querySelector('[data-fmcl-settings-close]')?.addEventListener('click', closeSettings);
      root.querySelector('[data-fmcl-settings-retry]')?.addEventListener('click', () => void loadDefaults());
      root.querySelector('[data-fmcl-advanced]')?.addEventListener('click', openAutomationsHub);
      root.querySelector('[data-fmcl-show-shopping]')?.addEventListener('click', (event) => {
        const on = flipSwitch(event.currentTarget);
        if (defaults.value) defaults.value.show_shopping_lists = on;
        if (data) data.show_shopping_lists = on;
        void saveDefaults({ show_shopping_lists:on }, (value) => { if (data) data.show_shopping_lists = value.show_shopping_lists !== false; });
      });
      root.querySelectorAll('[data-fmcl-def-open]').forEach((button) => button.addEventListener('click', () => { defaults.selected = clean(button.dataset.fmclDefOpen); render(); }));
      root.querySelector('[data-fmcl-def-close]')?.addEventListener('click', () => { defaults.selected = ''; render(); });
      root.querySelector('[data-fmcl-def-new]')?.addEventListener('click', (event) => {
        const done = busy(event.currentTarget);
        void saveDefaults({ create:{ title:(globalThis.PlatformLanguage?.text("checklists","m_fe7779543e8858","Untitled checklist") ?? "Untitled checklist") } }, async (value) => {
          defaults.selected = clean(value?.created?.key);
          defaults.focus = 'title';
        }).finally(done);
      });
      const editor = root.querySelector('[data-fmcl-def-editor]');
      const key = clean(editor?.dataset.fmclDefEditor);
      if (editor) {
        const title = editor.querySelector('[data-fmcl-def-field="title"]');
        title?.addEventListener('change', () => {
          const next = clean(title.value);
          if (!next) { title.value = clean(findDefault(key)?.title); return; }
          if (next !== clean(findDefault(key)?.title)) changeDefault(key, { title:next });
        });
        title?.addEventListener('keydown', (event) => { if (event.key === 'Enter') title.blur(); });
        editor.querySelector('[data-fmcl-def-sign]')?.addEventListener('click', (event) => changeDefault(key, { signature_required:flipSwitch(event.currentTarget) }));
        editor.querySelectorAll('[data-fmcl-def-customer]').forEach((button) => button.addEventListener('click', () => changeDefault(key, { customer:clean(button.dataset.fmclDefCustomer) })));
        editor.querySelectorAll('[data-fmcl-def-item]').forEach((row) => {
          const index = Number(row.dataset.fmclDefItem);
          const input = row.querySelector('[data-fmcl-def-field]');
          input?.addEventListener('change', () => {
            const next = clean(input.value);
            if (next === clean(arr(findDefault(key)?.items)[index]?.title)) return;
            // An item emptied out is taken off the list.
            changeItems(key, (items) => { if (next) items[index].title = next; else items.splice(index, 1); });
          });
          input?.addEventListener('keydown', (event) => { if (event.key === 'Enter') input.blur(); });
          row.querySelectorAll('[data-fmcl-def-move]').forEach((button) => button.addEventListener('click', () => changeItems(key, (items) => {
            const to = index + Number(button.dataset.fmclDefMove);
            if (to < 0 || to >= items.length) return;
            const [moved] = items.splice(index, 1);
            items.splice(to, 0, moved);
          })));
          row.querySelector('[data-fmcl-def-item-remove]')?.addEventListener('click', () => changeItems(key, (items) => { items.splice(index, 1); }));
        });
        const newItem = editor.querySelector('[data-fmcl-def-new-item]');
        const addItem = () => {
          const text = clean(newItem?.value);
          if (!text) { newItem?.focus(); return; }
          newItem.value = '';
          defaults.focus = 'new-item';
          changeItems(key, (items) => { items.push({ title:text, item_type:defaults.newType === 'rating' ? 'rating' : 'todo' }); });
        };
        newItem?.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); addItem(); } });
        editor.querySelector('[data-fmcl-def-add]')?.addEventListener('click', addItem);
        editor.querySelectorAll('[data-fmcl-def-new-type]').forEach((button) => button.addEventListener('click', () => {
          defaults.newType = clean(button.dataset.fmclDefNewType);
          editor.querySelectorAll('[data-fmcl-def-new-type]').forEach((other) => { other.classList.toggle('on', other === button); other.setAttribute('aria-pressed', String(other === button)); });
          newItem?.focus();
        }));
        editor.querySelector('[data-fmcl-def-remove]')?.addEventListener('click', async (event) => {
          const button = event.currentTarget;
          const entry = findDefault(key);
          const approved = await (Portal.ui?.confirm?.(((v0) => globalThis.PlatformLanguage?.text("checklists","m_980cb65630546e",`Stop adding "${v0}" to projects? Projects that have it keep it.`,{v0}) ?? `Stop adding "${v0}" to projects? Projects that have it keep it.`)(clean(entry?.title))) || Promise.resolve(window.confirm(((v0) => globalThis.PlatformLanguage?.text("checklists","m_980cb65630546e",`Stop adding "${v0}" to projects? Projects that have it keep it.`,{v0}) ?? `Stop adding "${v0}" to projects? Projects that have it keep it.`)(clean(entry?.title)))));
          if (!approved) return;
          busy(button);
          defaults.selected = '';
          await saveDefaults({ remove:[key] });
        });
      }
      root.querySelectorAll('[data-fmcl-set-adopt]').forEach((button) => button.addEventListener('click', async () => {
        busy(button);
        await saveDefaults({ add_from_checklist_id:clean(button.dataset.fmclSetAdopt) }, async (value) => {
          defaults.selected = clean(value?.added?.key);
          showToast((globalThis.PlatformLanguage?.text("checklists","m_5d1f0c6c509647","Checklist settings") ?? "Checklist settings"), (globalThis.PlatformLanguage?.text("checklists","m_1103d5f7be003c","It is a default now: new projects get it.") ?? "It is a default now: new projects get it."), true);
          await load();
        });
      }));
    };
    // A save re-draws the page: what is being typed, and where, survives it.
    const renderSettings = () => {
      const active = document.activeElement;
      const field = active && root.contains(active) ? active.getAttribute('data-fmcl-def-field') || (active.hasAttribute('data-fmcl-def-new-item') ? 'new-item' : '') : '';
      const typed = field ? { field, value:active.value, start:active.selectionStart, end:active.selectionEnd } : null;
      const scroll = [...root.querySelectorAll('.fmcl-content, .fmcl-def-side, .fmcl-def-editor')].map((node) => node.scrollTop);
      root.innerHTML = settingsHtml();
      bindSettings();
      [...root.querySelectorAll('.fmcl-content, .fmcl-def-side, .fmcl-def-editor')].forEach((node, index) => { node.scrollTop = scroll[index] || 0; });
      const find = (name) => name === 'new-item' ? root.querySelector('[data-fmcl-def-new-item]') : root.querySelector(`[data-fmcl-def-field="${name}"]`);
      if (defaults.focus) {
        const node = find(defaults.focus);
        defaults.focus = '';
        node?.focus({ preventScroll:true });
        if (node && node.matches('[data-fmcl-def-field="title"]')) node.select();
      } else if (typed) {
        const node = find(typed.field);
        if (node) { node.value = typed.value; node.focus({ preventScroll:true }); try { node.setSelectionRange(typed.start, typed.end); } catch (_) {} }
      }
    };

    const showView = (next, glide = null) => {
      if (next === activeView) return;
      activeView = next;
      swipeGlide = glide;
      render();
      if (!Portal.navigation?.applying) {
        Portal.navigation?.push?.(
          { checklistView:next === 'all' ? null : next },
          { source:'project-checklist-view', ownedKeys:['checklistView'] }
        );
      }
    };

    // ---- Phone: swiping between lists (GP-461), the Ops lists' drag (materials/project.js bindPhoneLists) ----------
    // A mostly sideways drag over the list moves it and its neighbours with the finger; letting go past a quarter of
    // the width, or with a flick, rolls on to the neighbour. An upward or downward drag is left to the list's scrolling.
    // A drag only writes: the track's own translate and the strip's scroll, from tab positions measured once when the
    // drag starts, at most once a frame (docs/architecture/frontend-performance.md).
    const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
    // Where the strip scrolls to bring a tab to its middle, kept within what it can scroll.
    const swipeStripLeft = (strip, tab) => {
      const box = strip.getBoundingClientRect();
      const rect = tab.getBoundingClientRect();
      const max = Math.max(0, strip.scrollWidth - strip.clientWidth);
      return Math.max(0, Math.min(max, rect.left - box.left + strip.scrollLeft + rect.width / 2 - strip.clientWidth / 2));
    };
    const paintSwipe = () => {
      swipeFrame = 0;
      const drag = swipeDrag;
      if (drag?.axis !== 'x') return;
      const track = root.querySelector('.fmcl-swipe-track');
      if (track) track.style.translate = `${drag.offset}px 0`;
      if (!drag.strip?.isConnected) return;
      const progress = Math.max(-1, Math.min(1, -drag.offset / drag.width));
      const neighbour = progress < 0 ? drag.stripBefore : progress > 0 ? drag.stripAfter : drag.stripFrom;
      drag.strip.scrollLeft = drag.stripFrom + Math.abs(progress) * (neighbour - drag.stripFrom);
    };
    // After a render: a drag still under the finger keeps its place on the new track; a list brought on by a swipe or
    // a tap starts where the finger left it (or one width to its side) and glides to rest. `glide` is { from, centerTab }.
    const paintSwipeAfterRender = (glide) => {
      const swipe = root.querySelector('[data-fmcl-swipe]');
      const track = swipe?.firstElementChild;
      if (!track) return;
      if (swipeDrag?.axis === 'x') {
        swipe.classList.add('is-dragging');
        track.style.translate = `${swipeDrag.offset}px 0`;
        swipeDrag.strip = root.querySelector('.fmcl-tabs');
        return;
      }
      if (!glide || reducedMotion()) return;
      swipe.classList.add('is-dragging');
      track.style.translate = `${glide.from}px 0`;
      void track.offsetWidth;
      swipe.classList.remove('is-dragging');
      track.style.translate = '';
      swipeSettleUntil = performance.now() + 340;
    };
    const onSwipeDown = (event) => {
      swipeDrag = null;
      if (!event.isPrimary || event.button > 0 || performance.now() < swipeSettleUntil || !(event.target instanceof Element)) return;
      const swipe = event.target.closest('[data-fmcl-swipe]');
      if (!swipe || !narrow() || event.target.closest('input,textarea,select,canvas,[contenteditable],.fmcl-note-editor,.fmcl-sign,.fmcl-item-menu,.fmcl-more-menu,.fmcl-assignment,.fmcl-customer,[data-fmcl-no-swipe]')) return;
      swipeDrag = { id:event.pointerId, x:event.clientX, y:event.clientY, width:swipe.clientWidth || 1, axis:'', offset:0, samples:[[event.timeStamp, event.clientX]] };
    };
    const onSwipeMove = (event) => {
      const drag = swipeDrag;
      if (!drag || event.pointerId !== drag.id) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (!drag.axis) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        if (Math.abs(dx) <= Math.abs(dy) * 1.2) { swipeDrag = null; return; }
        drag.axis = 'x';
        drag.before = !!root.querySelector('.fmcl-peek.before');
        drag.after = !!root.querySelector('.fmcl-peek.after');
        const strip = root.querySelector('.fmcl-tabs');
        const tab = strip?.querySelector('.fmcl-tab.active');
        if (tab) {
          drag.strip = strip;
          drag.stripFrom = strip.scrollLeft;
          drag.stripBefore = drag.before && tab.previousElementSibling ? swipeStripLeft(strip, tab.previousElementSibling) : drag.stripFrom;
          drag.stripAfter = drag.after && tab.nextElementSibling ? swipeStripLeft(strip, tab.nextElementSibling) : drag.stripFrom;
        }
        root.querySelector('[data-fmcl-swipe]')?.classList.add('is-dragging');
        try { root.setPointerCapture(event.pointerId); } catch (_) {}
      }
      // Past the first or last list the drag only gives a little.
      drag.offset = (dx > 0 && !drag.before) || (dx < 0 && !drag.after) ? dx * 0.3 : dx;
      drag.samples.push([event.timeStamp, event.clientX]);
      if (drag.samples.length > 8) drag.samples.shift();
      if (!swipeFrame) swipeFrame = requestAnimationFrame(paintSwipe);
    };
    const onSwipeEnd = (event) => {
      const drag = swipeDrag;
      if (!drag || event.pointerId !== drag.id) return;
      swipeDrag = null;
      if (swipeFrame) { cancelAnimationFrame(swipeFrame); swipeFrame = 0; }
      if (drag.axis !== 'x') return;
      swipeSuppressUntil = performance.now() + 400;
      let step = 0;
      if (event.type !== 'pointercancel') {
        const [time, x] = drag.samples.find(([t]) => event.timeStamp - t < 120) || drag.samples[0];
        const velocity = (event.clientX - x) / Math.max(1, event.timeStamp - time);
        if (Math.abs(velocity) > 0.35 && Math.sign(velocity) === Math.sign(drag.offset)) step = velocity < 0 ? 1 : -1;
        else if (Math.abs(drag.offset) > drag.width * 0.25) step = drag.offset < 0 ? 1 : -1;
      }
      const next = step ? clean(root.querySelector(`.fmcl-peek.${step > 0 ? 'after' : 'before'} [data-fmcl-list]`)?.dataset.fmclList) : '';
      if (next) return showView(next, { from:drag.offset + step * drag.width, centerTab:true });
      // Not far enough: the list rolls back.
      const swipe = root.querySelector('[data-fmcl-swipe]');
      swipe?.classList.remove('is-dragging');
      if (swipe?.firstElementChild) swipe.firstElementChild.style.translate = '';
    };
    // A drag that started on a button is not a tap on it.
    const onSwipeClick = (event) => {
      if (performance.now() < swipeSuppressUntil) { event.preventDefault(); event.stopImmediatePropagation(); }
    };

    const render = () => {
      if (activeView === 'settings' && canManageDefaults()) {
        tabsShownView = '';
        renderSettings();
        return;
      }
      const lists = orderedChecklists();
      const deletedLists = deletedChecklists();
      // Deleted is a tab only while something is deleted; a stale or emptied Deleted view shows the lists (GP-455).
      const deletedView = activeView === 'deleted' && deletedLists.length > 0;
      // "All checklists" is a desktop view: on a phone it opens the first checklist instead (GP-434).
      const phone = narrow();
      const selectedChecklist = deletedView ? null : lists.find((checklist) => checklist.id === activeView) || (phone ? lists[0] : null) || null;
      const effectiveView = deletedView ? 'deleted' : selectedChecklist ? selectedChecklist.id : 'all';
      const visibleLists = deletedView ? deletedLists : lists;
      // A phone heads the tab with the list on screen, its Send and Download beside it (GP-459).
      const headList = phone && selectedChecklist ? selectedChecklist : null;
      const headItems = arr(headList?.items).length > 0;
      const canSend = !!headList && headItems && (documentsOn() || data?.permissions?.crew_send === true);
      const canDownload = !!headList && headItems && documentsOn();
      const scrollTop = root.querySelector('.fmcl-content')?.scrollTop || 0;
      const tabsScrollLeft = root.querySelector('.fmcl-tabs')?.scrollLeft || 0;
      // What is being typed into a list's "Add an item" box survives a re-render (one lands while an add saves).
      const newItemDrafts = [...root.querySelectorAll('[data-fmcl-list]')]
        .map((section) => [section.dataset.fmclList, section.querySelector('[data-fmcl-new-item]')])
        .filter(([, input]) => input && (input.value || input === document.activeElement))
        .map(([id, input]) => ({ id, value:input.value, focused:input === document.activeElement }));
      // The strip of lists: under the header on a desktop, at the bottom on a phone like Ops lists (GP-459).
      // Phone (GP-461): the lists either side of the one on screen are drawn beside it, inert, so a sideways swipe
      // brings them in with the finger like Ops lists. Every render draws them, so a refresh keeps the peek.
      const swipeIndex = headList ? lists.indexOf(headList) : -1;
      const peekHtml = (checklist, side) => checklist ? `<div class="fmcl-peek ${side}" inert aria-hidden="true"><div class="fmcl-grid detail"><div class="fmcl-masonry-source">${checklistHtml(checklist, true, 0, false, true)}</div></div></div>` : '';
      const viewChanged = effectiveView !== tabsShownView;
      const glide = swipeGlide;
      swipeGlide = null;
      const listStrip = `<nav class="fmcl-tabs ${phone ? 'at-bottom' : ''}" aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_93a4e0ee487531","Checklist views") ?? "Checklist views")}">${phone ? '' : `<button class="fmcl-tab ${String(effectiveView === 'all' ? 'active' : '')}" type="button" data-fmcl-view="all"><i class="fas fa-border-all"></i><span>${(globalThis.PlatformLanguage?.htmlText("checklists","m_d47c4b894a4794","All checklists") ?? "All checklists")}</span></button>`}${String(lists.map((checklist) => `<button class="fmcl-tab ${effectiveView === checklist.id ? 'active' : ''}" type="button" data-fmcl-view="${esc(checklist.id)}" title="${esc(checklist.title)}"><i class="fas fa-list-check"></i><span>${esc(checklist.title)}</span></button>`).join(''))}${deletedLists.length ? `<button class="fmcl-tab ${String(effectiveView === 'deleted' ? 'active' : '')}" type="button" data-fmcl-view="deleted"><i class="fas fa-trash-can"></i><span>${((v5) => globalThis.PlatformLanguage?.htmlText("checklists","m_97f3e87e187ab6",`Deleted${v5}`,{v5}) ?? `Deleted${v5}`)(` (${deletedLists.length})`)}</span></button>` : ''}</nav>`;
      root.innerHTML = `<div class="fmcl-shell"><div class="fmcl-page">
        <header class="fmcl-head ${headList ? 'has-list' : ''}">${headList ? headListHtml(headList) : `<div class="fmcl-head-title"><i class="fas fa-list-check"></i><strong>${((v0,v1) => globalThis.PlatformLanguage?.htmlText("checklists","m_4d94794c7ce022",`${v0} checklist${v1}`,{v0,v1}) ?? `${v0} checklist${v1}`)(lists.length,lists.length === 1 ? '' : 's')}</strong></div>`}<div class="fmcl-head-actions">${canManageDefaults() && !headList ? `<button class="fmcl-btn fmcl-settings-btn" type="button" data-fmcl-settings-open title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_5d1f0c6c509647","Checklist settings") ?? "Checklist settings")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_5d1f0c6c509647","Checklist settings") ?? "Checklist settings")}"><i class="fas fa-gear" aria-hidden="true"></i></button>` : ''}${data?.department_context?.show_selector ? `<select class="fmcl-btn" aria-label="${esc(data.department_context.department_label || 'Department')}" data-fmcl-department><option value="">${esc('All available ' + (data.department_context.departments_label || 'departments'))}</option>${arr(data.department_context.departments).map(d => `<option value="${esc(d.id)}" ${d.id === departmentId ? 'selected' : ''}>${esc(d.label)}</option>`).join('')}</select>` : ''}${canSend ? `<button class="fmcl-btn primary fmcl-send-btn" type="button" data-fmcl-send aria-haspopup="menu" aria-expanded="false" title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_c23a056552a09f","Send") ?? "Send")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_c23a056552a09f","Send") ?? "Send")}"><i class="fas fa-paper-plane" aria-hidden="true"></i></button>` : ''}${canDownload ? `<button class="fmcl-btn primary fmcl-download-btn" type="button" data-fmcl-download title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_4944e59816b60a","Download PDF") ?? "Download PDF")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_4944e59816b60a","Download PDF") ?? "Download PDF")}"><i class="fas fa-download" aria-hidden="true"></i></button>` : ''}<button class="fmcl-btn primary new-checklist" type="button" data-fmcl-new-toggle title="${(globalThis.PlatformLanguage?.htmlText("checklists","m_00fcd79c65b45e"," New checklist") ?? " New checklist").trim()}" aria-label="${(globalThis.PlatformLanguage?.htmlText("checklists","m_00fcd79c65b45e"," New checklist") ?? " New checklist").trim()}"><i class="fas fa-plus" aria-hidden="true"></i></button></div>${headList ? phoneMoreHtml(headList) : ''}</header>
        ${phone ? '' : listStrip}
        ${swipeIndex >= 0 ? `<div class="fmcl-swipe" data-fmcl-swipe><div class="fmcl-swipe-track">${peekHtml(lists[swipeIndex - 1], 'before')}` : ''}<div class="fmcl-content">
          ${String(visibleLists.length ? `<div class="fmcl-grid ${selectedChecklist ? 'detail' : ''}"><div class="fmcl-masonry-source">${selectedChecklist ? checklistHtml(selectedChecklist, true, 0, false, !!headList) : visibleLists.map((checklist, index) => checklistHtml(checklist, false, index, deletedView)).join('')}</div></div>` : stateHtml('empty', deletedView ? 'No deleted checklists.' : 'No checklists yet. Create the first one.'))}
        </div>${swipeIndex >= 0 ? `${peekHtml(lists[swipeIndex + 1], 'after')}</div></div>` : ''}
        ${phone ? listStrip : ''}
      </div></div>`;
      mountChecklistsSlot();
      layoutChecklistGrid();
      bind();
      newItemDrafts.forEach((draft) => {
        const input = [...root.querySelectorAll('[data-fmcl-list]')].find((section) => section.dataset.fmclList === draft.id)?.querySelector('[data-fmcl-new-item]');
        if (!input) return;
        input.value = draft.value;
        if (draft.focused) input.focus({ preventScroll:true });
      });
      const content = root.querySelector('.fmcl-content');
      // Another list on a phone starts at its top, as its peek showed it.
      if (content) content.scrollTop = scrollNewChecklistToTop || (phone && viewChanged) ? 0 : scrollTop;
      scrollNewChecklistToTop = false;
      const tabs = root.querySelector('.fmcl-tabs');
      if (tabs) {
        tabs.scrollLeft = tabsScrollLeft;
        // A newly picked list's tab is brought fully into view by scrolling the strip alone (never scrollIntoView,
        // which also moves the page and the project window), clear of the phone strip's right-edge fade.
        const activeTab = viewChanged ? tabs.querySelector('.fmcl-tab.active') : null;
        // A swipe rolls the strip on to centre the list's tab, as the drag was taking it there.
        if (activeTab && glide?.centerTab) tabs.scrollTo({ left:swipeStripLeft(tabs, activeTab), behavior:reducedMotion() ? 'auto' : 'smooth' });
        else if (activeTab) {
          const strip = tabs.getBoundingClientRect();
          const tab = activeTab.getBoundingClientRect();
          const fade = phone ? 28 : 0;
          if (tab.left < strip.left) tabs.scrollLeft += tab.left - strip.left - 6;
          else if (tab.right > strip.right - fade) tabs.scrollLeft += Math.min(tab.right - strip.right + fade + 6, tab.left - strip.left);
        }
        tabsShownView = effectiveView;
      }
      paintSwipeAfterRender(glide);
      const focused = Object.entries(noteState).find(([, value]) => value.focus);
      if (focused) {
        const node = root.querySelector(`[data-fmcl-item$="::${focused[0]}"] [data-fmcl-note]`);
        noteState[focused[0]].focus = false;
        if (node) { node.focus(); node.setSelectionRange(node.value.length, node.value.length); }
      }
      if (focusChecklistId) {
        const title = root.querySelector(`[data-fmcl-head-of="${focusChecklistId}"] [data-fmcl-rename], [data-fmcl-list="${focusChecklistId}"] [data-fmcl-rename]`);
        focusChecklistId = '';
        if (title) { title.focus(); title.select(); title.scrollIntoView({ block:'nearest', behavior:'smooth' }); }
      }
    };

    const runVoice = async (mount, checklist = null) => {
      if (!window.FirstMateAudioStructure?.recordAndProcess) {
        return showToast((globalThis.PlatformLanguage?.text("checklists","m_47ee337f6aeaeb","Checklist voice") ?? "Checklist voice"), (globalThis.PlatformLanguage?.text("checklists","m_67d159766a452e","The structured audio library is not available.") ?? "The structured audio library is not available."), false);
      }
      try {
        await ensureProjectSaved();
        const result = await window.FirstMateAudioStructure.recordAndProcess({
          mount,
          url:window.CrewAPI.projects.voiceChecklistUrl(orgId(context), projectId(context)),
          processingLabel:checklist ? 'Applying checklist updates…' : 'Building checklist…',
          fields:checklist ? {
            mode:'update',
            checklist_id:checklist.id
          } : {
            mode:'create',
            title:'',
            audience:'crew',
            crew_editable:false
          }
        });
        const applied = arr(result.data?.applied).length;
        showToast((globalThis.PlatformLanguage?.text("checklists","m_47ee337f6aeaeb","Checklist voice") ?? "Checklist voice"), checklist ? `${applied} checklist change${applied === 1 ? '' : 's'} applied.` : 'Checklist created from your recording.');
        await load();
      } catch (error) {
        if (!/cancelled/i.test(clean(error?.message))) showToast((globalThis.PlatformLanguage?.text("checklists","m_47ee337f6aeaeb","Checklist voice") ?? "Checklist voice"), statusError(error), false);
      }
    };

    const createBlankChecklist = async (startVoice = false, button = null) => {
      const done = busy(button);
      try {
        await ensureProjectSaved();
        const result = await window.CrewAPI.projects.createChecklist(orgId(context), projectId(context), {
          title:(globalThis.PlatformLanguage?.text("checklists","m_fe7779543e8858","Untitled checklist") ?? "Untitled checklist"),
          audience:'crew',
          kind:'todo',
          crew_editable:false,
          assignment_policy:{ schema_version:1, mode:'any', allow_unassigned:false, rules:[] },
          assigned_user_ids:[userId(context)].filter(Boolean),
          customer_access:{ schema_version:1, visible:false, can_complete:false, can_edit_items:false, voice_mode:'off' }
        });
        const createdId = clean(result?.checklist?.id);
        preferredChecklistId = createdId;
        scrollNewChecklistToTop = true;
        if (activeView !== 'all') {
          activeView = 'all';
          if (!Portal.navigation?.applying) Portal.navigation?.push?.({ checklistView:null }, { source:'project-checklist-new', ownedKeys:['checklistView'] });
        }
        // A phone shows the new list with its dictate button (GP-459): no keyboard over it; tap the title to name it.
        focusChecklistId = startVoice || narrow() ? '' : createdId;
        await load();
        const checklist = checklists().find((entry) => entry.id === createdId);
        const section = root.querySelector(`[data-fmcl-list="${createdId}"]`);
        section?.scrollIntoView?.({ block:'nearest', behavior:'smooth' });
        if (startVoice && checklist && section) {
          const mount = section.querySelector('[data-fmcl-empty-voice-mount]');
          if (mount) void runVoice(mount, checklist);
        }
      } catch (error) { done(); showToast((globalThis.PlatformLanguage?.text("checklists","m_c0e1c0020eb1c5","Checklist") ?? "Checklist"), statusError(error), false); }
    };

    const fetchAssignmentOptions = async (ui, policyValue, force = false) => {
      if (!force && (ui.loaded || ui.loading)) return;
      ui.loading = true;
      render();
      try {
        const workforce = window.PlatformAPI?.workforce;
        const [resolved, catalog, roles] = await Promise.all([
          workforce?.resolveAssignableSubjects?.(orgId(context), 'default', obj(policyValue), {}) || Promise.resolve({}),
          workforce?.assignableResources?.(orgId(context), 'default', {}) || Promise.resolve({}),
          workforce?.accessRoles?.(orgId(context), {}) || Promise.resolve({})
        ]);
        ui.subjects = records(resolved, 'subjects');
        ui.catalog = records(catalog, 'subjects', 'resources');
        ui.roles = records(roles, 'roles', 'access_roles', 'documents', 'items');
        ui.loaded = true;
        ui.error = '';
      } catch (error) {
        ui.error = statusError(error, 'Could not load assignment options.');
      } finally {
        ui.loading = false;
        render();
      }
    };

    // ---- The Checklists head as a slot (docs/architecture/slots.md; point P44 of the shell inventory) -----------------
    // `project.checklists.header.end` holds the head's actions, adopted from the template as they are: the settings
    // gear (shown to those who manage checklist defaults, as before: a permission, listed in slots.md), the department
    // picker (the app's control), New checklist and New from Audio. The gear is first today, so it stays first
    // (`pinned: first`, an exception to Settings-last until its look is converged). The buttons' clicks are the slot's.
    const CHECKLISTS_SLOT = 'project.checklists.header.end';
    const CHECKLISTS_PARTS = [['[data-fmcl-settings-open]', 'settings'], ['[data-fmcl-department]', 'department'], ['[data-fmcl-send]', 'send'], ['[data-fmcl-download]', 'download'], ['[data-fmcl-new-toggle]', 'new_checklist'], ['[data-fmcl-new-audio]', 'new_audio']];
    const mountChecklistsSlot = () => {
      const slots = window.AppSlots;
      const row = root.querySelector('.fmcl-head > .fmcl-head-actions');
      if (!row || !slots?.has?.(CHECKLISTS_SLOT)) return;
      const legacy = (id) => slots.legacy(CHECKLISTS_SLOT, id);
      const button = (event) => event?.target?.closest?.('button');
      slots.handler('checklists.settings', { ...legacy('settings'), run: () => openSettings() });
      slots.handler('checklists.new', { ...legacy('new_checklist'), run: (ctx, item, event) => void createBlankChecklist(false, button(event)) });
      slots.handler('checklists.new_audio', { ...legacy('new_audio'), run: (ctx, item, event) => void createBlankChecklist(true, button(event)) });
      slots.handler('checklists.send', { ...legacy('send'), run: (ctx, item, event) => void openSendMenu(headChecklist(), button(event)) });
      slots.handler('checklists.download', { ...legacy('download'), run: (ctx, item, event) => { const list = headChecklist(); if (list) void downloadChecklist(list, button(event)); } });
      slots.adopt(row, CHECKLISTS_SLOT, { part: (element) => CHECKLISTS_PARTS.find(([selector]) => element.matches(selector))?.[1] || '' });
    };

    const bind = () => {
      root.querySelector('[data-fmcl-settings-open]:not(app-slot *)')?.addEventListener('click', openSettings);
      root.querySelector('[data-fmcl-new-toggle]:not(app-slot *)')?.addEventListener('click', (event) => void createBlankChecklist(false, event.currentTarget));
      root.querySelector('[data-fmcl-send]:not(app-slot *)')?.addEventListener('click', (event) => void openSendMenu(headChecklist(), event.currentTarget));
      root.querySelector('[data-fmcl-download]:not(app-slot *)')?.addEventListener('click', (event) => { const list = headChecklist(); if (list) void downloadChecklist(list, event.currentTarget); });
      root.querySelector('[data-fmcl-department]')?.addEventListener('change', event => { departmentId = event.target.value; activeView = 'all'; render(); });
      root.querySelectorAll('[data-fmcl-view]').forEach((button) => button.addEventListener('click', () => {
        const next = clean(button.dataset.fmclView) || 'all';
        // On a phone a tapped list slides in from its side of the strip (GP-461).
        const tabs = [...root.querySelectorAll('.fmcl-tabs [data-fmcl-view]')];
        const step = Math.sign(tabs.indexOf(button) - tabs.findIndex((tab) => tab.classList.contains('active')));
        const width = root.querySelector('[data-fmcl-swipe]')?.clientWidth || 0;
        showView(next, width && step && next !== 'deleted' ? { from:step * width } : null);
      }));
      // The lists beside the one on screen are only its peek (GP-461): nothing in them is bound.
      root.querySelectorAll('[data-fmcl-list]:not(.fmcl-peek *)').forEach((section) => {
        const checklistId = section.dataset.fmclList;
        // On a phone the list's head is the tab's header (GP-459): its controls are bound from there.
        const head = [...root.querySelectorAll('[data-fmcl-head-of]')].find((node) => node.dataset.fmclHeadOf === checklistId) || section;
        const deleted = section.dataset.fmclDeleted === 'true';
        const checklist = (deleted ? deletedChecklists() : checklists()).find((entry) => entry.id === checklistId);
        if (!checklist) return;
        section.querySelector('[data-fmcl-collapse]')?.addEventListener('click', (event) => {
          const collapsed = !checklistUi(checklistId).collapsed;
          checklistUi(checklistId).collapsed = collapsed;
          const bodyInner = section.querySelector('.fmcl-card-body-inner');
          if (bodyInner) bodyInner.style.overflow = 'hidden';
          section.classList.toggle('collapsed', collapsed);
          event.currentTarget.setAttribute('aria-expanded', String(!collapsed));
          event.currentTarget.setAttribute('aria-label', ((v0) => globalThis.PlatformLanguage?.text("checklists","m_ebff9265511202",`${v0} checklist`,{v0}) ?? `${v0} checklist`)(collapsed ? 'Expand' : 'Collapse'));
          event.currentTarget.title = ((v0) => globalThis.PlatformLanguage?.text("checklists","m_ebff9265511202",`${v0} checklist`,{v0}) ?? `${v0} checklist`)(collapsed ? 'Expand' : 'Collapse');
          const icon = event.currentTarget.querySelector('i');
          icon?.classList.toggle('fa-chevron-down', collapsed);
          icon?.classList.toggle('fa-chevron-up', !collapsed);
          window.setTimeout(() => {
            if (!collapsed && bodyInner) bodyInner.style.overflow = '';
            if (!destroyed) layoutChecklistGrid();
          }, 280);
        });
        if (deleted) return;
        // A checklist added, or signed off, without a connection.
        const listWaiting = window.PlatformOfflineUI?.waitingBadge?.({ record:checklistId, compact:true });
        if (listWaiting) head.querySelector('.fmcl-cl-tools')?.prepend(listWaiting);
        const titleInput = head.querySelector('[data-fmcl-rename]');
        const saveTitle = async () => {
          const title = clean(titleInput?.value);
          if (!title || title === checklist.title) { if (!title && clean(checklist.title).toLowerCase() !== 'untitled checklist') titleInput.value = checklist.title; return; }
          try { await window.CrewAPI.projects.updateChecklist(orgId(context), projectId(context), checklistId, { title }); await load(); }
          catch (error) { showToast((globalThis.PlatformLanguage?.text("checklists","m_c0e1c0020eb1c5","Checklist") ?? "Checklist"), statusError(error), false); render(); }
        };
        titleInput?.addEventListener('blur', () => void saveTitle());
        titleInput?.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') { event.preventDefault(); titleInput.blur(); }
          if (event.key === 'Escape') { titleInput.value = clean(checklist.title).toLowerCase() === 'untitled checklist' ? '' : checklist.title; titleInput.blur(); }
        });
        // Phone head (GP-276): More opens a menu whose entries press the buttons the desktop shows; the options button
        // shows the who-completes and customer-access row. More sits at the header's far right (GP-460).
        const moreHost = head.closest('.fmcl-head') || head;
        const moreButton = moreHost.querySelector('[data-fmcl-more]');
        const moreMenu = moreHost.querySelector('.fmcl-more-menu');
        const setMoreOpen = (open) => {
          checklistUi(checklistId).moreOpen = open;
          moreButton?.classList.toggle('open', open);
          moreButton?.setAttribute('aria-expanded', String(open));
          moreMenu?.classList.toggle('open', open);
          syncMenuClasses();
        };
        moreButton?.addEventListener('click', () => setMoreOpen(!checklistUi(checklistId).moreOpen));
        moreHost.querySelectorAll('[data-fmcl-more-run]').forEach((entry) => entry.addEventListener('click', () => {
          setMoreOpen(false);
          if (entry.dataset.fmclMoreRun === 'settings') { openSettings(); return; }
          section.querySelector(`[data-fmcl-${entry.dataset.fmclMoreRun}]`)?.click();
        }));
        head.querySelector('[data-fmcl-options]')?.addEventListener('click', (event) => {
          const open = !checklistUi(checklistId).optionsOpen;
          checklistUi(checklistId).optionsOpen = open;
          section.classList.toggle('options-open', open);
          event.currentTarget.classList.toggle('open', open);
          event.currentTarget.setAttribute('aria-expanded', String(open));
        });
        section.querySelector('[data-fmcl-send-crew]')?.addEventListener('click', (event) => { event.stopPropagation(); void sendToCrew(checklist, event.currentTarget); });
        section.querySelector('[data-fmcl-document]')?.addEventListener('click', (event) => { event.stopPropagation(); void checklistDocument(checklist, event.currentTarget); });
        section.querySelector('[data-fmcl-signature-required]')?.addEventListener('click', (event) => {
          saveChecklistSwitch(checklist, { signature_required: flipSwitch(event.currentTarget) });
        });
        section.querySelector('[data-fmcl-photos-required]')?.addEventListener('click', (event) => {
          setPhotosRequired(checklist, flipSwitch(event.currentTarget));
        });
        head.querySelector('[data-fmcl-sign-open]')?.addEventListener('click', (event) => {
          event.stopPropagation();
          const ui = signUi(checklistId);
          ui.open = !ui.open;
          render();
          if (ui.open) root.querySelector(`[data-fmcl-list="${checklistId}"] [data-fmcl-sign]`)?.scrollIntoView({ block:'nearest', behavior:'smooth' });
        });
        section.querySelectorAll('[data-fmcl-sign-cancel]').forEach((button) => button.addEventListener('click', () => { signUi(checklistId).open = false; render(); }));
        bindSignature(section, checklist);
        section.querySelector('[data-fmcl-editable-v2]')?.addEventListener('click', (event) => {
          saveChecklistSwitch(checklist, { crew_editable: flipSwitch(event.currentTarget) });
        });
        section.querySelector('[data-fmcl-assign]')?.addEventListener('click', async () => {
          const ui = assignment(checklistId);
          const opening = !ui.open;
          Object.values(assignmentState).forEach((entry) => { entry.open = false; entry.eligibilityPickerOpen = false; entry.personPickerOpen = false; });
          Object.values(customerState).forEach((entry) => { entry.open = false; });
          ui.open = opening;
          render();
          if (ui.open) void fetchAssignmentOptions(ui, checklist.assignment_policy);
        });
        section.querySelector('[data-fmcl-customer]')?.addEventListener('click', () => {
          const ui = customerUi(checklistId);
          const opening = !ui.open;
          Object.values(assignmentState).forEach((entry) => { entry.open = false; entry.eligibilityPickerOpen = false; entry.personPickerOpen = false; });
          Object.values(customerState).forEach((entry) => { entry.open = false; });
          ui.open = opening;
          render();
        });
        const updateCustomerAccess = async (level) => {
          const customerAccess = level === 'edit'
            ? { schema_version:1, visible:true, can_complete:true, can_edit_items:true, voice_mode:'edit' }
            : level === 'complete'
              ? { schema_version:1, visible:true, can_complete:true, can_edit_items:false, voice_mode:'complete' }
              : level === 'view'
                ? { schema_version:1, visible:true, can_complete:false, can_edit_items:false, voice_mode:'off' }
                : { schema_version:1, visible:false, can_complete:false, can_edit_items:false, voice_mode:'off' };
          try {
            await window.CrewAPI.projects.updateChecklist(orgId(context), projectId(context), checklistId, { customer_access:customerAccess });
            await load();
          } catch (error) { showToast((globalThis.PlatformLanguage?.text("checklists","m_9b4db3060b8d82","Customer checklist") ?? "Customer checklist"), statusError(error), false); render(); }
        };
        section.querySelectorAll('[data-fmcl-customer-level]').forEach((button) => button.addEventListener('click', () => {
          const level = button.dataset.fmclCustomerLevel;
          section.querySelectorAll('[data-fmcl-customer-level]').forEach((candidate) => candidate.classList.toggle('on', candidate === button));
          const trigger = section.querySelector('[data-fmcl-customer]');
          const label = level === 'private' ? 'No customer access' : `Customer can: ${level === 'view' ? 'View' : level === 'complete' ? 'Complete' : 'Edit'}`;
          if (trigger) {
            trigger.classList.toggle('on', level !== 'private');
            trigger.innerHTML = `<i class="fas fa-user-shield"></i> ${esc(label)} <i class="fas fa-chevron-down"></i>`;
          }
          void updateCustomerAccess(level);
        }));
        section.querySelector('[data-fmcl-customer-remove]')?.addEventListener('click', () => void updateCustomerAccess('private'));
        const updateEligibility = async (tokens) => {
          const current = assignmentEligibility(checklist.assignment_policy, checklist.assigned_role_ids);
          const rules = [
            ...current.customRules,
            ...tokens.map(assignmentRuleForToken).filter(Boolean)
          ];
          const policy = { schema_version:1, mode:'any', ...obj(checklist.assignment_policy), allow_unassigned:true, rules };
          try {
            await window.CrewAPI.projects.updateChecklist(orgId(context), projectId(context), checklistId, {
              assignment_policy:policy,
              assigned_user_ids:[],
              assigned_resource_group_ids:[],
              assigned_role_ids:[]
            });
            const ui = assignment(checklistId);
            ui.loaded = false;
            ui.subjects = [];
            await fetchAssignmentOptions(ui, policy, true);
            await load();
          } catch (error) { showToast((globalThis.PlatformLanguage?.text("checklists","m_acc392633ac82a","Checklist assignment") ?? "Checklist assignment"), statusError(error), false); render(); }
        };
        // A pick shows as a chip at once, before the save and the reload behind it.
        const pendingChip = (picker, className, label) => {
          const chip = document.createElement('span');
          chip.className = `${className} pending`;
          chip.textContent = label;
          picker?.before(chip);
        };
        section.querySelectorAll('[data-fmcl-picker-toggle]').forEach((button) => button.addEventListener('click', () => {
          const kind = button.dataset.fmclPickerToggle;
          const ui = assignment(checklistId);
          const opening = kind === 'eligibility' ? !ui.eligibilityPickerOpen : !ui.personPickerOpen;
          ui.eligibilityPickerOpen = kind === 'eligibility' && opening;
          ui.personPickerOpen = kind === 'person' && opening;
          section.querySelectorAll('[data-fmcl-picker]').forEach((picker) => {
            const open = picker.dataset.fmclPicker === kind && opening;
            picker.classList.toggle('open', open);
            picker.querySelector('[data-fmcl-picker-toggle]')?.setAttribute('aria-expanded', String(open));
          });
        }));
        section.querySelectorAll('[data-fmcl-eligibility-option]').forEach((button) => button.addEventListener('click', () => {
          const value = clean(button.dataset.fmclEligibilityOption);
          if (!value) return;
          assignment(checklistId).eligibilityPickerOpen = false;
          const picker = button.closest('[data-fmcl-picker]');
          picker?.classList.remove('open');
          picker?.parentElement?.querySelectorAll(value === 'everyone' ? '.fmcl-type-chip' : '[data-fmcl-everyone]').forEach((chip) => chip.remove());
          pendingChip(picker, 'fmcl-type-chip', button.textContent);
          const current = assignmentEligibility(checklist.assignment_policy, checklist.assigned_role_ids);
          void updateEligibility(value === 'everyone' ? [] : [...new Set([...current.tokens, value])]);
        }));
        section.querySelectorAll('[data-fmcl-eligibility-remove]').forEach((button) => button.addEventListener('click', () => {
          button.closest('.fmcl-type-chip')?.remove();
          const current = assignmentEligibility(checklist.assignment_policy, checklist.assigned_role_ids);
          void updateEligibility(current.tokens.filter((token) => token !== button.dataset.fmclEligibilityRemove));
        }));
        section.querySelectorAll('[data-fmcl-person-option]').forEach((button) => button.addEventListener('click', async () => {
          const value = clean(button.dataset.fmclPersonOption);
          if (!value) return;
          assignment(checklistId).personPickerOpen = false;
          const picker = button.closest('[data-fmcl-picker]');
          picker?.classList.remove('open');
          pendingChip(picker, 'fmcl-assignee', button.textContent);
          const separator = value.indexOf(':');
          const type = value.slice(0, separator);
          const id = value.slice(separator + 1);
          const policy = { schema_version:1, mode:'any', ...obj(checklist.assignment_policy), allow_unassigned:false };
          const patch = type === 'organization_user'
            ? { assignment_policy:policy, assigned_user_ids:[...new Set([...arr(checklist.assigned_user_ids), id])] }
            : { assignment_policy:policy, assigned_resource_group_ids:[...new Set([...arr(checklist.assigned_resource_group_ids), id])] };
          try {
            await window.CrewAPI.projects.updateChecklist(orgId(context), projectId(context), checklistId, patch);
            await load();
          } catch (error) { showToast((globalThis.PlatformLanguage?.text("checklists","m_acc392633ac82a","Checklist assignment") ?? "Checklist assignment"), statusError(error), false); render(); }
        }));
        section.querySelectorAll('[data-fmcl-unassign]').forEach((button) => button.addEventListener('click', async () => {
          button.remove();
          const value = clean(button.dataset.fmclUnassign);
          const separator = value.indexOf(':');
          const type = value.slice(0, separator);
          const id = value.slice(separator + 1);
          const nextUsers = type === 'organization_user' ? arr(checklist.assigned_user_ids).filter((entry) => entry !== id) : arr(checklist.assigned_user_ids);
          const nextGroups = type === 'resource_group' ? arr(checklist.assigned_resource_group_ids).filter((entry) => entry !== id) : arr(checklist.assigned_resource_group_ids);
          const nextRoles = type === 'role' ? arr(checklist.assigned_role_ids).filter((entry) => entry !== id) : arr(checklist.assigned_role_ids);
          const policy = { schema_version:1, mode:'any', ...obj(checklist.assignment_policy), allow_unassigned:!nextUsers.length && !nextGroups.length && !nextRoles.length };
          const patch = type === 'organization_user'
            ? { assignment_policy:policy, assigned_user_ids:nextUsers }
            : type === 'resource_group'
              ? { assignment_policy:policy, assigned_resource_group_ids:nextGroups }
              : { assignment_policy:policy, assigned_role_ids:nextRoles };
          try {
            await window.CrewAPI.projects.updateChecklist(orgId(context), projectId(context), checklistId, patch);
            await load();
          } catch (error) { showToast((globalThis.PlatformLanguage?.text("checklists","m_acc392633ac82a","Checklist assignment") ?? "Checklist assignment"), statusError(error), false); render(); }
        }));
        head.querySelector('[data-fmcl-voice-update]')?.addEventListener('click', () => {
          const mount = section.querySelector('[data-fmcl-voice-mount]');
          if (mount) void runVoice(mount, checklist);
        });
        section.querySelector('[data-fmcl-empty-voice]')?.addEventListener('click', () => {
          const mount = section.querySelector('[data-fmcl-empty-voice-mount]');
          if (mount) void runVoice(mount, checklist);
        });
        section.querySelector('[data-fmcl-cl-delete]')?.addEventListener('click', async () => {
          const approved = await (Portal.ui?.confirm?.(((v0) => globalThis.PlatformLanguage?.text("checklists","m_a06b02f7ca731a",`Delete "${v0}" and its items?`,{v0}) ?? `Delete "${v0}" and its items?`)(checklist.title)) || Promise.resolve(window.confirm(((v0) => globalThis.PlatformLanguage?.text("checklists","m_a06b02f7ca731a",`Delete "${v0}" and its items?`,{v0}) ?? `Delete "${v0}" and its items?`)(checklist.title))));
          if (!approved) return;
          section.classList.add('removing');
          try {
            await window.CrewAPI.projects.removeChecklist(orgId(context), projectId(context), checklistId);
            if (activeView === checklistId) {
              activeView = 'all';
              if (!Portal.navigation?.applying) Portal.navigation?.replace?.({ checklistView:null }, { source:'project-checklist-deleted', ownedKeys:['checklistView'] });
            }
            await load();
          }
          catch (error) { showToast((globalThis.PlatformLanguage?.text("checklists","m_c0e1c0020eb1c5","Checklist") ?? "Checklist"), statusError(error), false); render(); }
        });
        // A new item shows in the list at once, and the box is ready for the next one, while it saves.
        section.querySelector('[data-fmcl-add-item]')?.addEventListener('click', async () => {
          const input = section.querySelector('[data-fmcl-new-item]');
          const title = clean(input?.value);
          if (!title) return;
          const itemType = section.querySelector('[data-fmcl-new-item-type].on')?.dataset.fmclNewItemType || 'todo';
          input.value = '';
          const pending = document.createElement('div');
          pending.className = `fmcl-item pending${itemType === 'rating' ? '' : ' is-todo'}`;
          pending.innerHTML = `<div class="fmcl-item-main">${itemType === 'rating' ? '' : '<span class="fmcl-check"></span>'}<div class="fmcl-item-copy"><div class="fmcl-item-title"><strong>${esc(title)}</strong></div></div></div>`;
          section.querySelector('.fmcl-items')?.append(pending);
          try {
            await window.CrewAPI.projects.addItemToChecklist(orgId(context), projectId(context), checklistId, { title, item_type:itemType });
            await load();
          } catch (error) {
            pending.remove();
            const box = root.querySelector(`[data-fmcl-list="${checklistId}"] [data-fmcl-new-item]`);
            if (box && !clean(box.value)) box.value = title;
            showToast((globalThis.PlatformLanguage?.text("checklists","m_c0e1c0020eb1c5","Checklist") ?? "Checklist"), statusError(error), false);
          }
        });
        section.querySelector('[data-fmcl-new-item]')?.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') section.querySelector('[data-fmcl-add-item]')?.click();
        });
        section.querySelectorAll('[data-fmcl-new-item-type]').forEach((button) => {
          // A tap leaves the item box focused, so the phone keyboard stays up and the row does not move under the finger.
          button.addEventListener('pointerdown', (event) => event.preventDefault());
          button.addEventListener('click', () => {
            checklistUi(checklistId).newType = clean(button.dataset.fmclNewItemType) === 'rating' ? 'rating' : 'todo';
            section.querySelectorAll('[data-fmcl-new-item-type]').forEach((candidate) => {
              const selected = candidate === button;
              candidate.classList.toggle('on', selected);
              candidate.setAttribute('aria-pressed', String(selected));
            });
          });
        });
        section.querySelectorAll('[data-fmcl-item]').forEach((row) => {
          const [, itemId] = String(row.dataset.fmclItem).split('::');
          const item = arr(checklist.items).find((entry) => entry.id === itemId);
          if (!item) return;
          const drawer = state(itemId);
          // A change to this item made without a connection: the offline UI's mark, until the server has it.
          const waiting = window.PlatformOfflineUI?.waitingBadge?.({ record:itemId, compact:true });
          if (waiting) row.querySelector('.fmcl-item-main')?.insertBefore(waiting, row.querySelector('.fmcl-item-tools'));
          const itemMetadata = obj(item.metadata);
          const itemRequirements = arr(itemMetadata.required_attachments);
          // Switches show at once and save like a tick: one save at a time, the newest choice wins (GP-249).
          const saveRequirements = (next) => {
            const saving = saveItemNow(checklistId, itemId, { metadata:{ ...itemMetadata, required_attachments:next } });
            render();
            return saving;
          };
          // Item actions (GP-435): the three-dots button opens the menu; its entries close it and act.
          const itemMenu = row.querySelector('.fmcl-item-menu');
          const setItemMenuOpen = (open) => {
            const button = row.querySelector('[data-fmcl-item-more]');
            drawer.menuOpen = open;
            button?.classList.toggle('open', open);
            button?.setAttribute('aria-expanded', String(open));
            itemMenu?.classList.toggle('open', open);
            // The list's scroll box ends under its last card and clips the menu: near its bottom the menu opens
            // upwards, or, with no room above either, scrolls into view.
            itemMenu?.classList.remove('up');
            if (open && itemMenu) {
              const box = (row.closest('.fmcl-content') || document.documentElement).getBoundingClientRect();
              const bottom = Math.min(window.innerHeight, box.bottom), top = Math.max(0, box.top);
              const buttonTop = (button?.getBoundingClientRect().top ?? row.getBoundingClientRect().top);
              if (itemMenu.getBoundingClientRect().bottom > bottom - 8) {
                if (buttonTop - itemMenu.offsetHeight - 6 >= top + 8) itemMenu.classList.add('up');
                else itemMenu.scrollIntoView({ block:'nearest' });
              }
            }
            syncMenuClasses();
          };
          row.querySelector('[data-fmcl-item-more]')?.addEventListener('click', () => {
            const open = !drawer.menuOpen;
            closeItemMenus(itemId);
            setItemMenuOpen(open);
          });
          const takeItemPhotos = () => {
            const media = itemRequirements.find(isMediaRequirement);
            const upload = async (file) => {
              const result = await window.CrewAPI.projects.attachChecklistEvidence(orgId(context), projectId(context), checklistId, itemId, file, clean(media?.id));
              return result?.media_id ? result : { ...obj(result), media_id:clean(obj(result?.attachment).media_id) };
            };
            if (typeof window.FirstMateCamera?.open === 'function') {
              window.FirstMateCamera.open({
                orgId:orgId(context), projectId:projectId(context), projectTitle:clean(item.title), upload,
                onDone:(entries) => { if (arr(entries).length) void Promise.all(arr(entries).map((entry) => entry.settled)).finally(() => { if (!destroyed) void load(); }); }
              });
              return;
            }
            row.querySelector('[data-fmcl-camera-input]')?.click();
          };
          row.querySelector('[data-fmcl-camera-input]')?.addEventListener('change', async (event) => {
            const input = event.currentTarget;
            const files = [...(input.files || [])];
            input.value = '';
            if (!files.length) return;
            const media = itemRequirements.find(isMediaRequirement);
            try {
              for (const file of files) await window.CrewAPI.projects.attachChecklistEvidence(orgId(context), projectId(context), checklistId, itemId, file, clean(media?.id));
            } catch (error) {
              showToast((globalThis.PlatformLanguage?.text("checklists","m_63be2d7b4a99b1","Checklist evidence") ?? "Checklist evidence"), statusError(error), false);
            }
            await load();
          });
          row.querySelectorAll('[data-fmcl-item-run]').forEach((entry) => entry.addEventListener('click', () => {
            setItemMenuOpen(false);
            const action = entry.dataset.fmclItemRun;
            if (action === 'camera') return takeItemPhotos();
            if (action === 'attachment') { drawer.evidenceOpen = !drawer.evidenceOpen; return render(); }
            if (action === 'comment') { drawer.open = !drawer.open; drawer.pendingRating = ''; drawer.hint = false; drawer.preview = false; drawer.focus = drawer.open; return render(); }
            if (action === 'remove') void removeItem();
          }));
          row.querySelector('[data-fmcl-evidence-close]')?.addEventListener('click', () => {
            drawer.evidenceOpen = false;
            render();
          });
          row.querySelectorAll('[data-fmcl-requirement-toggle]').forEach((button) => button.addEventListener('click', () => {
            const kind = button.dataset.fmclRequirementToggle;
            const matches = (entry) => kind === 'media' ? isMediaRequirement(entry) : clean(entry.kind) === kind;
            const alreadyRequired = !flipSwitch(button);
            const remaining = itemRequirements.filter((entry) => !matches(entry));
            if (alreadyRequired) return void saveRequirements(remaining);
            const requirement = kind === 'media'
              ? { id:'required_media', kind:'media', allowed_kinds:['photo','video'], min_count:1, label:(globalThis.PlatformLanguage?.text("checklists","m_4e8ae664ddfee4","Photo or video evidence") ?? "Photo or video evidence") }
              : kind === 'document'
                ? { id:'required_document', kind:'document', min_count:1, label:(globalThis.PlatformLanguage?.text("checklists","m_934b5501b29644","Required document") ?? "Required document") }
                : { id:'required_audio', kind:'audio', min_count:1, label:(globalThis.PlatformLanguage?.text("checklists","m_a512b58093caca","Voice explanation") ?? "Voice explanation") };
            void saveRequirements([...remaining, requirement]);
          }));
          row.querySelectorAll('[data-fmcl-media-kind]').forEach((checkbox) => checkbox.addEventListener('change', () => {
            const media = itemRequirements.find(isMediaRequirement);
            if (!media) return;
            const checked = [...row.querySelectorAll('[data-fmcl-media-kind]:checked')].map((input) => input.dataset.fmclMediaKind);
            const remaining = itemRequirements.filter((entry) => !isMediaRequirement(entry));
            if (!checked.length) return void saveRequirements(remaining);
            void saveRequirements([...remaining, { ...media, id:clean(media.id) || 'required_media', kind:'media', allowed_kinds:checked, min_count:Number(media.min_count) || 1 }]);
          }));
          row.querySelector('[data-fmcl-attach-evidence]')?.addEventListener('click', () => {
            const input = row.querySelector('[data-fmcl-evidence-input]');
            if (!input) return;
            const media = itemRequirements.find(isMediaRequirement);
            const accepted = [];
            if (media) {
              const allowed = arr(media.allowed_kinds).length ? arr(media.allowed_kinds) : ['photo','video'];
              if (allowed.includes('photo')) accepted.push('image/*');
              if (allowed.includes('video')) accepted.push('video/*');
            }
            if (itemRequirements.some((entry) => clean(entry.kind) === 'audio')) accepted.push('audio/*');
            if (itemRequirements.some((entry) => clean(entry.kind) === 'document')) accepted.push('.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt');
            input.accept = accepted.length ? accepted.join(',') : 'image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt';
            input.click();
          });
          row.querySelector('[data-fmcl-record-evidence]')?.addEventListener('click', async () => {
            if (!window.FirstMateAudioNotes?.recordInline) return showToast((globalThis.PlatformLanguage?.text("checklists","m_63be2d7b4a99b1","Checklist evidence") ?? "Checklist evidence"), (globalThis.PlatformLanguage?.text("checklists","m_b26212316ddd4d","Audio recording is not available.") ?? "Audio recording is not available."), false);
            const audioRequirement = itemRequirements.find((entry) => clean(entry.kind) === 'audio');
            const mount = row.querySelector('[data-fmcl-evidence-recorder]');
            try {
              const recording = await window.FirstMateAudioNotes.recordInline({ mount, maxSeconds:600 });
              mount.innerHTML = `<div class="fm-as-processing"><i class="fas fa-circle-notch fa-spin"></i><span>${(globalThis.PlatformLanguage?.htmlText("checklists","m_9dcf317e5e0b3b","Attaching voice explanation...") ?? "Attaching voice explanation...")}</span></div>`;
              const wav = await window.FirstMateAudioNotes.toWavFile(recording.file, 16_000);
              await window.CrewAPI.projects.attachChecklistEvidence(orgId(context), projectId(context), checklistId, itemId, wav, clean(audioRequirement?.id));
              await load();
            } catch (error) {
              if (!/cancelled/i.test(clean(error?.message))) showToast((globalThis.PlatformLanguage?.text("checklists","m_63be2d7b4a99b1","Checklist evidence") ?? "Checklist evidence"), statusError(error), false);
              if (mount) mount.innerHTML = '';
            }
          });
          row.querySelector('[data-fmcl-evidence-input]')?.addEventListener('change', async (event) => {
            event.stopImmediatePropagation();
            const input = event.currentTarget;
            const file = input.files?.[0];
            if (!file) return;
            const mime = clean(file.type).toLowerCase();
            const extension = clean(file.name).split('.').pop().toLowerCase();
            const kind = mime.startsWith('image/') ? 'photo'
              : mime.startsWith('video/') ? 'video'
                : mime.startsWith('audio/') ? 'audio'
                  : ['pdf','doc','docx','xls','xlsx','csv','txt'].includes(extension) ? 'document' : 'any';
            const requirement = kind === 'photo' || kind === 'video'
              ? itemRequirements.find((entry) => isMediaRequirement(entry) && (!arr(entry.allowed_kinds).length || arr(entry.allowed_kinds).includes(kind)))
              : itemRequirements.find((entry) => clean(entry.kind) === kind);
            input.disabled = true;
            try {
              await window.CrewAPI.projects.attachChecklistEvidence(orgId(context), projectId(context), checklistId, itemId, file, clean(requirement?.id));
              await load();
            } catch (error) {
              showToast((globalThis.PlatformLanguage?.text("checklists","m_63be2d7b4a99b1","Checklist evidence") ?? "Checklist evidence"), statusError(error), false);
              input.disabled = false;
              input.value = '';
            }
          });
          row.querySelectorAll('[data-fmcl-evidence]').forEach((button) => button.addEventListener('click', async () => {
            const requirementId = button.dataset.fmclEvidence;
            const kind = button.dataset.kind || 'any';
            if (kind === 'audio' && window.FirstMateAudioNotes?.recordInline) {
              const mount = row.querySelector('[data-fmcl-evidence-recorder]');
              try {
                const recording = await window.FirstMateAudioNotes.recordInline({ mount, maxSeconds:600 });
                mount.innerHTML = `<div class="fm-as-processing"><i class="fas fa-circle-notch fa-spin"></i><span>${(globalThis.PlatformLanguage?.htmlText("checklists","m_0960411ba118b7","Attaching voice explanation…") ?? "Attaching voice explanation…")}</span></div>`;
                const wav = await window.FirstMateAudioNotes.toWavFile(recording.file, 16_000);
                await window.CrewAPI.projects.attachChecklistEvidence(orgId(context), projectId(context), checklistId, itemId, wav, requirementId);
                await load();
              } catch (error) {
                if (!/cancelled/i.test(clean(error?.message))) showToast((globalThis.PlatformLanguage?.text("checklists","m_63be2d7b4a99b1","Checklist evidence") ?? "Checklist evidence"), statusError(error), false);
                if (mount) mount.innerHTML = '';
              }
              return;
            }
            const input = row.querySelector('[data-fmcl-evidence-input]');
            if (!input) return;
            input.dataset.requirementId = requirementId;
            input.accept = kind === 'photo' ? 'image/*' : kind === 'video' ? 'video/*' : kind === 'audio' ? 'audio/*' : kind === 'document' ? '.pdf,.doc,.docx,.xls,.xlsx,.txt' : 'image/*,video/*,audio/*,.pdf,.doc,.docx';
            input.click();
          }));
          // The row is repainted without a render, so read the item as it is now, not as it was when this was bound.
          const currentItem = () => findItem(checklistId, itemId).item || item;
          row.querySelector('[data-fmcl-toggle]')?.addEventListener('click', () => saveItemNow(checklistId, itemId, { completed: !currentItem().completed }));
          row.querySelectorAll('[data-fmcl-rate]').forEach((button) => button.addEventListener('click', () => {
            const value = button.dataset.fmclRate;
            const current = currentItem();
            if (current.rating === value) return saveItemNow(checklistId, itemId, { rating: '' });
            if (value === 'bad' && !clean(drawer.draft ?? current.note)) {
              drawer.open = true; drawer.pendingRating = 'bad'; drawer.hint = false; drawer.focus = true; render(); return;
            }
            saveItemNow(checklistId, itemId, { rating: value });
          }));
          row.querySelectorAll('[data-fmcl-note-open]').forEach((button) => button.addEventListener('click', () => {
            drawer.open = !drawer.open; drawer.pendingRating = ''; drawer.hint = false; drawer.preview = false; drawer.focus = drawer.open; render();
          }));
          row.querySelectorAll('.fmcl-note-line a').forEach((link) => link.addEventListener('click', (event) => event.stopPropagation()));
          row.querySelector('[data-fmcl-title-edit]')?.addEventListener('click', () => {
            drawer.editingTitle = true;
            drawer.titleDraft = clean(item.title);
            render();
            setTimeout(() => root.querySelector(`[data-fmcl-item$="::${itemId}"] [data-fmcl-title-input]`)?.focus(), 0);
          });
          row.querySelector('[data-fmcl-title-input]')?.addEventListener('input', (event) => { drawer.titleDraft = event.currentTarget.value; });
          row.querySelector('[data-fmcl-title-input]')?.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') row.querySelector('[data-fmcl-title-save]')?.click();
            if (event.key === 'Escape') row.querySelector('[data-fmcl-title-cancel]')?.click();
          });
          row.querySelector('[data-fmcl-title-save]')?.addEventListener('click', async () => {
            const title = clean(drawer.titleDraft);
            if (!title) return showToast((globalThis.PlatformLanguage?.text("checklists","m_acae62bc1e44fc","Checklist item") ?? "Checklist item"), (globalThis.PlatformLanguage?.text("checklists","m_ce722f06631579","Enter an item title.") ?? "Enter an item title."), false);
            drawer.editingTitle = false;
            const { list, index, item:previous } = findItem(checklistId, itemId);
            if (previous) { list.items[index] = { ...previous, title }; render(); }
            try { await patchItem(checklistId, itemId, { title }); }
            catch (error) {
              const current = findItem(checklistId, itemId);
              if (previous && current.item) current.list.items[current.index] = previous;
              drawer.editingTitle = true; showToast((globalThis.PlatformLanguage?.text("checklists","m_acae62bc1e44fc","Checklist item") ?? "Checklist item"), statusError(error), false); render();
            }
          });
          row.querySelector('[data-fmcl-title-cancel]')?.addEventListener('click', () => {
            drawer.editingTitle = false;
            drawer.titleDraft = '';
            render();
          });
          row.querySelector('[data-fmcl-note]')?.addEventListener('input', (event) => { drawer.draft = event.currentTarget.value; });
          row.querySelector('[data-fmcl-note]')?.addEventListener('keydown', (event) => {
            if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
            const format = event.key.toLowerCase() === 'b' ? 'bold' : event.key.toLowerCase() === 'i' ? 'italic' : event.key.toLowerCase() === 'k' ? 'link' : '';
            if (!format) return;
            event.preventDefault();
            formatMarkdown(event.currentTarget, format);
          });
          row.querySelectorAll('[data-fmcl-md]').forEach((button) => button.addEventListener('click', () => {
            const textarea = row.querySelector('[data-fmcl-note]');
            if (textarea) formatMarkdown(textarea, button.dataset.fmclMd);
          }));
          row.querySelectorAll('[data-fmcl-md-view]').forEach((button) => button.addEventListener('click', () => {
            const preview = button.dataset.fmclMdView === 'preview';
            if (drawer.preview === preview) return;
            const textarea = row.querySelector('[data-fmcl-note]');
            if (textarea) drawer.draft = textarea.value;
            drawer.preview = preview;
            drawer.focus = !preview;
            render();
          }));
          row.querySelector('[data-fmcl-note-cancel]')?.addEventListener('click', () => {
            drawer.open = false; drawer.draft = null; drawer.pendingRating = ''; drawer.hint = false; drawer.preview = false; render();
          });
          row.querySelector('[data-fmcl-note-save]')?.addEventListener('click', async () => {
            const note = clean(drawer.draft ?? currentItem().note);
            if ((drawer.pendingRating || currentItem().rating) === 'bad' && !note) { drawer.hint = true; render(); return; }
            const patch = { note };
            if (drawer.pendingRating) patch.rating = drawer.pendingRating;
            const { list, index, item:previous } = findItem(checklistId, itemId);
            const draft = drawer.draft;
            const pendingRating = drawer.pendingRating;
            drawer.open = false; drawer.draft = null; drawer.pendingRating = ''; drawer.hint = false; drawer.preview = false;
            if (previous) {
              const shown = { ...previous, note };
              if (patch.rating) Object.assign(shown, { rating:patch.rating, completed:true });
              if (patch.rating && !previous.completed) Object.assign(shown, { completed_by_user_id:userId(context), completed_by_name:clean(first(Portal.currentUser?.name, 'You')), completed_at:new Date().toISOString() });
              list.items[index] = shown;
            }
            render();
            try { await patchItem(checklistId, itemId, patch); }
            catch (error) {
              const current = findItem(checklistId, itemId);
              if (previous && current.item) current.list.items[current.index] = previous;
              drawer.open = true; drawer.draft = draft; drawer.pendingRating = pendingRating;
              showToast((globalThis.PlatformLanguage?.text("checklists","m_c0e1c0020eb1c5","Checklist") ?? "Checklist"), statusError(error), false); render();
            }
          });
          const removeItem = async () => {
            const approved = await (Portal.ui?.confirm?.((globalThis.PlatformLanguage?.text("checklists","m_3dd0af0b6f7be5","Delete this checklist item?") ?? "Delete this checklist item?")) || Promise.resolve(window.confirm((globalThis.PlatformLanguage?.text("checklists","m_3dd0af0b6f7be5","Delete this checklist item?") ?? "Delete this checklist item?"))));
            if (!approved) return;
            row.classList.add('removing');
            try { await window.CrewAPI.projects.removeItemFromChecklist(orgId(context), projectId(context), checklistId, itemId); await load(); }
            catch (error) { showToast((globalThis.PlatformLanguage?.text("checklists","m_c0e1c0020eb1c5","Checklist") ?? "Checklist"), statusError(error), false); render(); }
          };
        });
      });
    };

    // A new project that is not saved yet (GP-468): the server has nothing for it, so the tab opens on an empty list
    // and the first write saves the project through the project window's first-write hook (host.ensureProject).
    const draftData = () => ({ ok:true, draft:true, project_id:projectId(context), management:false, permissions:{ view:true, complete:true, supervise:false, manage:true, crew_send:false }, checklists:[], deleted_checklists:[] });
    const projectHost = () => context.projectWorkspace || context.host || {};
    const ensureProjectSaved = async () => {
      if (projectId(context) && data?.draft !== true) return;
      const ensure = projectHost().ensureProject || window.ensureActiveProject;
      if (typeof ensure !== 'function') throw new Error((globalThis.PlatformLanguage?.text("project-request","project_save_failed","Project could not be saved.") ?? "Project could not be saved."));
      const project = await ensure();
      const id = clean(project?.id || projectHost().getProject?.()?.id);
      if (!id) throw new Error((globalThis.PlatformLanguage?.text("project-request","project_save_failed","Project could not be saved.") ?? "Project could not be saved."));
      context.projectId = id;
      if (data) data = { ...data, draft:false, project_id:id };
    };
    const load = async () => {
      try {
        data = projectId(context) && data?.draft !== true ? await window.CrewAPI.projects.checklists(orgId(context), projectId(context)) : draftData();
        keepChoices();
        if (activeView === 'settings' && canManageDefaults() && !defaults.value && !defaults.loading) void loadDefaults();
        if (!destroyed) render();
      } catch (error) {
        if (error?.status === 404 && clean(error?.data?.code || error?.data?.error) === 'project_not_found') { data = draftData(); if (!destroyed) render(); return; }
        if (!destroyed) root.innerHTML = `<div class="fmcl-shell">${stateHtml('error', statusError(error, 'Could not load checklists.'))}</div>`;
      }
    };
    const unregisterRoute = Portal.navigation?.registerHandler?.(`project-checklists-view:${context.instanceId || projectId(context)}`, {
      priority:650,
      apply:(route) => {
        if (clean(route.project) !== projectId(context) || route.projectTab !== 'checklists') return;
        const next = clean(route.checklistView) || 'all';
        if (next === activeView) return;
        activeView = next;
        if (next === 'settings' && !defaults.value && !defaults.loading) void loadDefaults();
        if (data && !destroyed) render();
      }
    });
    root.innerHTML = `<div class="fmcl-shell">${stateHtml()}</div>`;
    // Haptics first, for every control on the tab: this capturing listener runs before any control's own handler.
    const onTap = (event) => {
      if (event.target instanceof Element && event.target.closest('button, select, input[type="checkbox"], [data-fmcl-note-open]')) haptic();
    };
    root.addEventListener('click', onSwipeClick, true);
    root.addEventListener('click', onTap, true);
    root.addEventListener('pointerdown', onSwipeDown);
    root.addEventListener('pointermove', onSwipeMove);
    root.addEventListener('pointerup', onSwipeEnd);
    root.addEventListener('pointercancel', onSwipeEnd);
    let wasNarrow = narrow();
    const onResize = () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        if (destroyed) return;
        // Crossing the phone width adds or removes the "All checklists" view.
        if (narrow() !== wasNarrow) {
          wasNarrow = narrow();
          if (data && activeView !== 'settings') render();
        }
        layoutChecklistGrid();
        window.requestAnimationFrame(() => { if (!destroyed) layoutChecklistGrid(); });
      }, 80);
    };
    const closeOpenMenus = () => {
      let changed = false;
      Object.values(assignmentState).forEach((entry) => {
        if (entry.open) { entry.open = false; changed = true; }
        entry.eligibilityPickerOpen = false;
        entry.personPickerOpen = false;
      });
      Object.values(customerState).forEach((entry) => { if (entry.open) { entry.open = false; changed = true; } });
      Object.values(checklistState).forEach((entry) => { if (entry.moreOpen) { entry.moreOpen = false; changed = true; } });
      closeSendMenu();
      closeItemMenus();
      if (changed && !destroyed) render();
    };
    const onDocumentPointerDown = (event) => {
      const target = event.target;
      if (target instanceof Element && target.closest('.fmcl-menu-wrap,.fmcl-send-menu,[data-fmcl-send]') && root.contains(target)) return;
      window.setTimeout(closeOpenMenus, 0);
    };
    const onDocumentKeyDown = (event) => { if (event.key === 'Escape') closeOpenMenus(); };
    // The checklists setup adds the lists it preloads on the server: show them before its tour points at them.
    const guideWindows = [...new Set([window, (() => { try { return window.top; } catch (_) { return null; } })()].filter(Boolean))];
    const onGuideEnded = (event) => { if (['checklists.setup', 'checklists.tab_tutorial'].includes(clean(event?.detail?.id)) && !destroyed) void load(); };
    guideWindows.forEach((target) => { try { target.addEventListener('fm:guides:ended', onGuideEnded); target.addEventListener('fm:guides:playing', onGuideEnded); } catch (_) {} });
    window.addEventListener('resize', onResize);
    document.addEventListener('pointerdown', onDocumentPointerDown);
    document.addEventListener('keydown', onDocumentKeyDown);
    load();
    return { destroy(){ destroyed = true; root.removeEventListener('click', onTap, true); root.removeEventListener('click', onSwipeClick, true); root.removeEventListener('pointerdown', onSwipeDown); root.removeEventListener('pointermove', onSwipeMove); root.removeEventListener('pointerup', onSwipeEnd); root.removeEventListener('pointercancel', onSwipeEnd); if (swipeFrame) cancelAnimationFrame(swipeFrame); guideWindows.forEach((target) => { try { target.removeEventListener('fm:guides:ended', onGuideEnded); target.removeEventListener('fm:guides:playing', onGuideEnded); } catch (_) {} }); window.clearTimeout(resizeTimer); window.removeEventListener('resize', onResize); document.removeEventListener('pointerdown', onDocumentPointerDown); document.removeEventListener('keydown', onDocumentKeyDown); if (typeof unregisterRoute === 'function') unregisterRoute(); root.innerHTML = ''; } };
  }

  runtime.registerApp({
    id: 'project.checklists',
    kind: 'project_modal_app',
    title: (globalThis.PlatformLanguage?.text("checklists","m_4890d3d11dc3eb","Checklists") ?? "Checklists"),
    label: (globalThis.PlatformLanguage?.text("checklists","m_4890d3d11dc3eb","Checklists") ?? "Checklists"),
    icon: 'fa-list-check',
    order: 95,
    visible: true,
    surfaces: ['project_modal'],
    regions: ['main'],
    requiresContext: ['project'],
    panelHtml: () => '<div class="fmcl-panel" data-fmcl-app></div>',
    mount: mountChecklists
  });
})();
