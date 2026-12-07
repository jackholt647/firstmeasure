/* public/libraries/custom-fields/firstmate-custom-fields.js
 * Branch-scoped custom-field definitions and project/contact value helpers.
 *
 * THE SHARED SURFACES (use these for anything new that has custom fields)
 * -----------------------------------------------------------------------
 * Three mounts cover every field type in public/v1/custom_fields/contracts.ts. They are framework free, take their
 * data as arguments, call back with results and never fetch: the page reads and writes through publication and hands
 * the results in. They lay themselves out from the width of their container (one column when narrow, two when wide)
 * and show titles only: every description or hint is a tooltip (`data-fm-tooltip`).
 *
 * references (shared by all three): the things reference fields point at, supplied by the page.
 *   { users:[{id,name}], groups:[{id,name}], companies:[{id,name}],
 *     departments:[{id,name|label,color,icon?,status?}],
 *     contacts:[{label,reference:{contact_id,project_id},kind?:'human'|'org'}],
 *     media:[{label,reference:{media_id},content_type?}] }
 *
 * (a) FirstMateCustomFields.mountDefinitionsEditor(container, options) -> handle
 *     The definitions of ONE home (one role, group type, company type or department): add, reorder, edit, retire a
 *     field; choose its type and choices; required, default, private, read only.
 *     options: { fields,                 the home's definitions, e.g. custom-fields-homes.definitions value.fields
 *                entity, home,           stamped on every definition returned ({kind,id})
 *                types?,                 allowed type values (default: every manually editable type)
 *                references?, readOnly?, title?,
 *                onChange?(fields),      after every edit
 *                onSave?(fields) }       async; when given, a Save button is shown and awaits it
 *     handle:  { getFields(), setFields(fields), validate() -> {valid,errors}, setErrors({path:message}),
 *                isDirty(), destroy() }
 *
 * (b) FirstMateCustomFields.mountValuesForm(container, options) -> handle
 *     The values of ONE record, grouped by where each field comes from (by role, say).
 *     options: { resolved,               a custom-fields-<entity>.resolved value: {homes,unassigned,fields,values}
 *                -- or -- groups:[{id,label,tooltip?,fields:[definition]}], values,
 *                references?, readOnly?, unassignedLabel?, emptyText?,
 *                onChange?({values,changes}),
 *                onSave?(changes, values) }   async; when given, a Save button is shown. changes maps full dotted
 *                                             paths to new values: the input of custom-fields.<entity>.write
 *     handle:  { getValues(), getChanges(), validate() -> {valid,errors,values}, setErrors({path:message}),
 *                setValues(values), destroy() }
 *
 * (c) FirstMateCustomFields.renderValue(definition, value, options?) -> HTML string
 *     Compact read-only rendering for lists, summaries and hover cards: chips for references and choices (a
 *     department chip uses the department's color and icon), links for email, phone and web addresses, a dash when
 *     empty. options: { references?, max? (chips shown before "+N", default 3) }.
 *     renderValueText(definition, value, options?) -> the same as plain text.
 *     mountValue(container, definition, value, options?) -> { update(value) }.
 *
 * The older entry points below (renderEditor, mountSettings, mountUserValues ...) load and save for themselves and
 * stay for the screens that use them.
 */
(function(){
  const root = window;
  if (root.FirstMateCustomFields?.__initialized) return;

  const MODULE_ID = 'custom_fields';
  const VALUE_KEY = 'custom_field_values';
  const PROJECT_COMPAT_VALUE_KEY = 'custom_fields';
  const CONTACT_VALUE_KEY = 'contact_custom_field_values';
  const caches = new Map();
  const loading = new Map();
  const assignableCaches = new Map();
  const assignableLoading = new Map();
  const departmentCaches = new Map();
  // GP-448: the cached definitions are shared by every reader, never cloned per call. Each cache entry is frozen
  // (so no reader can change what another sees), and definitionsFor normalizes once per entry and hands out
  // shallow copies, which callers such as hydrateAssignableDefinitions may set top-level properties on.
  const definitionMemo = new WeakMap();
  const NO_SCHEMA = Object.freeze({});
  const EMPTY_FIELDS = Object.freeze([]);
  // Definitions definitionsFor handed out are already normalized: the read-only helpers below take them as they are.
  const normalizedDefinitions = new WeakSet();
  const readDefinition = (definition) => normalizedDefinitions.has(definition) ? definition : normalizeDefinition(definition);
  const handOut = (list) => list.map((definition) => { const copy = { ...definition }; normalizedDefinitions.add(copy); return copy; });

  const cleanText = (value) => String(value ?? '').trim();
  const projectAssignmentsEnabled = () => {
    const flags = root.Portal?.appFlags || root.PlatformAPI?.appFlags;
    return flags?.value?.('platform', 'project_assignments', true) !== false;
  };
  const objectValue = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const clone = (value) => {
    // Primitives and empty containers need no structured clone (normalizing a definition asks for several).
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value) ? !value.length : Object.getPrototypeOf(value) === Object.prototype && !Object.keys(value).length) return Array.isArray(value) ? [] : {};
    try { return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value)); }
    catch (_) { return Array.isArray(value) ? value.slice() : { ...objectValue(value) }; }
  };
  const deepFreeze = (value) => {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); Object.values(value).forEach(deepFreeze); }
    return value;
  };
  const escapeHtml = (value) => cleanText(value).replace(/[&<>"']/g, (match) => ({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
  }[match]));
  const slug = (value, fallback = 'field') => cleanText(value || fallback)
    .toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64) || fallback;
  const uid = () => `cf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
  const TYPE_CATALOG = [
    { value:'text', label:(globalThis.PlatformLanguage?.text("custom-fields","m_e9a41937fd46ec","Short text") ?? "Short text"), dataType:'string', icon:'fa-font', hint:'Names, codes, and short answers' },
    { value:'multiline', label:(globalThis.PlatformLanguage?.text("custom-fields","m_4cea0cfc5349a4","Long text") ?? "Long text"), dataType:'string', icon:'fa-align-left', hint:'Notes and longer descriptions' },
    { value:'email', label:(globalThis.PlatformLanguage?.text("custom-fields","m_2fbb4b11eb7b6f","Email address") ?? "Email address"), dataType:'string', icon:'fa-envelope', hint:'Validated email address' },
    { value:'platform_phone', label:'Platform phone number', dataType:'object', icon:'fa-phone', managed:true, hint:'A phone number issued and assigned by the platform phone system' },
    { value:'phone', label:(globalThis.PlatformLanguage?.text("custom-fields","m_7ed66a4e107033","Phone number") ?? "Phone number"), dataType:'string', icon:'fa-phone', hint:'Phone number with a call-friendly input' },
    { value:'url', label:(globalThis.PlatformLanguage?.text("custom-fields","m_98de1ec0d6d171","Web address") ?? "Web address"), dataType:'string', icon:'fa-link', hint:'A website or shared link' },
    { value:'number', label:(globalThis.PlatformLanguage?.text("custom-fields","m_3e7027aa9d65ed","Number") ?? "Number"), dataType:'number', icon:'fa-hashtag', hint:'Amounts and measurements' },
    { value:'integer', label:(globalThis.PlatformLanguage?.text("custom-fields","m_bef35d39862f43","Whole number") ?? "Whole number"), dataType:'number', icon:'fa-hashtag', hint:'A count without fractional values' },
    { value:'object', label:(globalThis.PlatformLanguage?.text("custom-fields","m_6b8036f0a8ff49","Structured dictionary") ?? "Structured dictionary"), dataType:'object', icon:'fa-table-list', hint:'Named subfields with individual types and rules' },
    { value:'array', label:(globalThis.PlatformLanguage?.text("custom-fields","m_57ded27157600a","Structured array") ?? "Structured array"), dataType:'array', icon:'fa-list', hint:'Repeated typed values or records' },
    { value:'currency', label:(globalThis.PlatformLanguage?.text("custom-fields","m_c267b6350b9781","Currency") ?? "Currency"), dataType:'number', icon:'fa-dollar-sign', hint:'Money shown in your selected currency' },
    { value:'percentage', label:(globalThis.PlatformLanguage?.text("custom-fields","m_d47e6db8f73d11","Percentage") ?? "Percentage"), dataType:'number', icon:'fa-percent', hint:'A number displayed as a percent' },
    { value:'slider', label:(globalThis.PlatformLanguage?.text("custom-fields","m_4e136d1d9a48e4","Slider") ?? "Slider"), dataType:'number', icon:'fa-sliders', hint:'Choose a number from a clear range' },
    { value:'date', label:(globalThis.PlatformLanguage?.text("custom-fields","m_2a0b11100c22a4","Date") ?? "Date"), dataType:'date', icon:'fa-calendar-day', hint:'A calendar date' },
    { value:'timezone', label:'Time zone', dataType:'timezone', icon:'fa-globe', hint:'An IANA zone such as America/Chicago' },
    { value:'datetime', label:(globalThis.PlatformLanguage?.text("custom-fields","m_080462873352f2","Date and time") ?? "Date and time"), dataType:'datetime', icon:'fa-clock', hint:'A calendar date with time' },
    { value:'boolean', label:(globalThis.PlatformLanguage?.text("custom-fields","m_07e0b1a0e797b1","Checkbox") ?? "Checkbox"), dataType:'boolean', icon:'fa-square-check', hint:'A simple yes or no checkbox' },
    { value:'toggle', label:(globalThis.PlatformLanguage?.text("custom-fields","m_867842cf82c293","On / off toggle") ?? "On / off toggle"), dataType:'boolean', icon:'fa-toggle-on', hint:'A prominent enabled or disabled switch' },
    { value:'select', label:(globalThis.PlatformLanguage?.text("custom-fields","m_6d81716465f7cf","Dropdown") ?? "Dropdown"), dataType:'string', icon:'fa-caret-down', hint:'Choose one option from a list' },
    { value:'radio', label:(globalThis.PlatformLanguage?.text("custom-fields","m_ec47b303b76d48","Choice cards") ?? "Choice cards"), dataType:'string', icon:'fa-list-check', hint:'Show all choices for quick selection' },
    { value:'multiselect', label:(globalThis.PlatformLanguage?.text("custom-fields","m_1ce8dae577783a","Multiple choice") ?? "Multiple choice"), dataType:'array', icon:'fa-check-double', hint:'Choose several options' },
    { value:'tags', label:(globalThis.PlatformLanguage?.text("custom-fields","m_562d2cd3a48b8f","Tags") ?? "Tags"), dataType:'array', icon:'fa-tags', hint:'Enter a flexible list of labels' },
    { value:'list', label:(globalThis.PlatformLanguage?.text("custom-fields","m_db473980ea71b2","List") ?? "List"), dataType:'array', icon:'fa-list-ul', hint:'One reusable item per line' },
    { value:'key_value', label:(globalThis.PlatformLanguage?.text("custom-fields","m_4b6b1f71964f1c","Key-value list") ?? "Key-value list"), dataType:'object', icon:'fa-table-list', hint:'Store named values such as model and serial number' },
    { value:'json', label:(globalThis.PlatformLanguage?.text("custom-fields","m_09a4af5714d1dd","Advanced JSON") ?? "Advanced JSON"), dataType:'json', icon:'fa-code', hint:'Store any valid JSON value' },
    { value:'organization_user', label:(globalThis.PlatformLanguage?.text("custom-fields","m_9a881bf9de0cda","Organization user") ?? "Organization user"), dataType:'reference', icon:'fa-user', hint:'Choose an eligible person in your organization' },
    { value:'resource_group', label:(globalThis.PlatformLanguage?.text("custom-fields","m_197e1c249e46fb","User group") ?? "User group"), dataType:'reference', icon:'fa-people-group', hint:'Choose an eligible group' },
    { value:'organization_connection', label:(globalThis.PlatformLanguage?.text("custom-fields","m_a01a5d5c41786f","External connection") ?? "External connection"), dataType:'reference', icon:'fa-building-user', hint:'Choose an eligible connected organization' },
    { value:'assignable_subject', label:(globalThis.PlatformLanguage?.text("custom-fields","m_3487c754d297d0","Person or group") ?? "Person or group"), dataType:'reference', icon:'fa-user-group', hint:'Choose an eligible person, group or outside company' },
    { value:'department', label:'Department', dataType:'reference', icon:'fa-sitemap', hint:'Choose one of your departments' },
    { value:'formula', label:(globalThis.PlatformLanguage?.text("custom-fields","m_e3bf3ce1400b44","Calculated number") ?? "Calculated number"), dataType:'number', icon:'fa-calculator', hint:'Calculate a value from other numeric fields' }
  ];
  const CONTACT_TYPES=['contact','human_contact','org_contact'];
  const MEDIA_TYPES=['media','photo','video','audio'];
  TYPE_CATALOG.push(...[
    ['contact','Contact (human or org)','Choose any saved contact','fa-address-book'],
    ['human_contact','Human contact','Choose a saved human contact','fa-user'],
    ['org_contact','Org contact','Choose a saved non-human contact','fa-building'],
    ['media','Media','Choose media from the associated library','fa-photo-film'],
    ['photo','Photo','Choose an image from the associated library','fa-image'],
    ['video','Video','Choose a video from the associated library','fa-video'],
    ['audio','Audio','Choose an audio recording from the associated library; it plays in place','fa-file-audio']
  ].map(([value,label,hint,icon])=>({value,label,hint,icon,dataType:'reference'})));
  const PROJECT_DEFAULT_FIELDS=[{entity:'project',key:'cover_photo',path:'cover_photo',type:'photo',cardinality:'one',label:'Cover photo',order:-1,builtin:true}];
  const CONTACT_DEFAULT_FIELDS=[
    {entity:'contact',key:'relationships.employer',type:'org_contact',label:'Employer',order:0,builtin:true},
    {entity:'contact',key:'relationships.spouse',type:'human_contact',label:'Spouse',order:1,builtin:true},
    {entity:'contact',key:'profile_photo',type:'photo',label:'Profile photo',order:2,builtin:true}
  ];
  const TYPE_BY_VALUE = new Map(TYPE_CATALOG.map((item) => [item.value, item]));
  const optionValue = (item) => cleanText(typeof item === 'object' ? item.value ?? item.label : item);
  const optionalNumber = (value, positive = false) => {
    if (value == null || cleanText(value) === '') return null;
    const number = Number(value);
    return Number.isFinite(number) && (!positive || number > 0) ? number : null;
  };
  const normalizeOptions = (input) => (Array.isArray(input) ? input : cleanText(input).split(/[\n,]/))
    .map((item) => {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const value = optionValue(item);
        return value ? { value, label:cleanText(item.label || value), color:cleanText(item.color) } : null;
      }
      const value = cleanText(item);
      return value ? { value, label:value, color:'' } : null;
    }).filter(Boolean);
  const defaultForType = (type) => {
    if(type === 'platform_phone') return null;
    const dataType = TYPE_BY_VALUE.get(type)?.dataType || 'string';
    if (dataType === 'boolean') return false;
    if (dataType === 'array') return [];
    if (dataType === 'object' || dataType === 'json') return {};
    if (dataType === 'reference') return null;
    return '';
  };
  const coerceDefault = (value, type) => {
    const dataType = TYPE_BY_VALUE.get(type)?.dataType || 'string';
    if (value == null || value === '') return clone(defaultForType(type));
    if (dataType === 'boolean') return value === true || value === 1 || value === '1' || String(value).toLowerCase() === 'true';
    if (dataType === 'number') {
      const number = Number(value);
      return Number.isFinite(number) ? number : '';
    }
    if (type === 'array') return Array.isArray(value) ? clone(value) : [];
    if (dataType === 'array') return Array.isArray(value) ? value.map((item) => cleanText(item)).filter(Boolean) : cleanText(value).split(/[\n,]/).map(cleanText).filter(Boolean);
    if (dataType === 'object') return objectValue(value);
    if (dataType === 'json') return clone(value);
    if (dataType === 'reference') {
      if (Array.isArray(value)) return value.map(objectValue).filter((item) => cleanText(item.contact_id || item.media_id || item.department_id || item.subject_id || item.id));
      const reference = objectValue(value);
      return cleanText(reference.contact_id || reference.media_id || reference.department_id || reference.subject_id || reference.id) ? reference : null;
    }
    return cleanText(value);
  };
  const currentOrgId = () => cleanText(root.__APP?.userOrgId || root.__APP?.orgId || root.Portal?.cfg?.userOrgId);
  const currentBranchId = () => cleanText(root.Portal?.branchModules?.currentBranchId?.() || root.__APP?.userBranchId || 'default') || 'default';
  const cacheKey = (orgId = currentOrgId(), branchId = currentBranchId()) => `${cleanText(orgId)}::${cleanText(branchId) || 'default'}`;

  const normalizePath = (value, fallback = 'field') => cleanText(value || fallback)
    .toLowerCase().split('.')
    .map((segment) => segment.replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64))
    .filter(Boolean).slice(0, 12).join('.') || fallback;
  const valueAtPath = (value, path) => normalizePath(path).split('.').reduce((current, segment) => (
    current && typeof current === 'object' && !Array.isArray(current) ? current[segment] : undefined
  ), value);
  const setValueAtPath = (value, path, nextValue) => {
    const result = clone(objectValue(value));
    const segments = normalizePath(path).split('.');
    let cursor = result;
    segments.slice(0, -1).forEach((segment) => {
      cursor[segment] = clone(objectValue(cursor[segment]));
      cursor = cursor[segment];
    });
    cursor[segments[segments.length - 1]] = nextValue;
    return result;
  };
  const deepMerge = (left, right) => {
    const result = { ...objectValue(left) };
    Object.entries(objectValue(right)).forEach(([key, value]) => {
      result[key] = value && typeof value === 'object' && !Array.isArray(value) && result[key] && typeof result[key] === 'object' && !Array.isArray(result[key])
        ? deepMerge(result[key], value)
        : value;
    });
    return result;
  };

  function validFormat(format, value) {
    if (format === 'email') return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
    if (format === 'phone') return /^[+\d\s().-]+$/.test(value) && value.replace(/\D/g,'').length >= 7 && value.replace(/\D/g,'').length <= 15;
    if (format === 'url') { try { return ['http:','https:'].includes(new URL(value).protocol); } catch { return false; } }
    if (format === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
    if (format === 'timezone') { if (!value || value.length > 100 || /^[+-]/.test(value)) return false; try { new Intl.DateTimeFormat('en', {timeZone:value}); return true; } catch { return false; } }
    if (format === 'datetime') return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/.test(value) && validFormat('date',value.slice(0,10)) && Number.isFinite(Date.parse(value));
    return false;
  }

  function schemaError(schema, value, path = 'Value', depth = 0) {
    if (depth > 12) return `${path} is nested too deeply.`;
    if (schema === false) return `${path} is not allowed.`;
    const s = objectValue(schema), type = s.type;
    const matches = (t) => t === 'null' ? value === null : t === 'array' ? Array.isArray(value) : t === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value) : t === 'integer' ? Number.isInteger(value) : t === 'number' ? typeof value === 'number' && Number.isFinite(value) : typeof value === t;
    if (type && !(Array.isArray(type) ? type : [type]).some(matches)) return `${path} must be ${Array.isArray(type) ? type.join(' or ') : type}.`;
    if (s.enum && !s.enum.some(v => JSON.stringify(v) === JSON.stringify(value))) return `${path} must be one of the declared choices.`;
    if ('const' in s && JSON.stringify(s.const) !== JSON.stringify(value)) return `${path} must match its fixed value.`;
    if (typeof value === 'number') {
      if (s.minimum != null && value < s.minimum || s.maximum != null && value > s.maximum || s.exclusiveMinimum != null && value <= s.exclusiveMinimum || s.exclusiveMaximum != null && value >= s.exclusiveMaximum) return `${path} is outside its allowed range.`;
      if (s.multipleOf && Math.abs(value / s.multipleOf - Math.round(value / s.multipleOf)) > 1e-8) return `${path} does not match its step.`;
    }
    if (typeof value === 'string') {
      if (s.minLength != null && [...value].length < s.minLength || s.maxLength != null && [...value].length > s.maxLength) return `${path} has an invalid length.`;
      if (s.format && !validFormat(s.format,value)) return `${path} must be a valid ${s.format}.`;
    }
    if (Array.isArray(value)) {
      if (s.minItems != null && value.length < s.minItems || s.maxItems != null && value.length > s.maxItems) return `${path} has an invalid number of items.`;
      for (let i=0;i<value.length;i++) { const error = schemaError(s.items ?? {},value[i],`${path}[${i+1}]`,depth+1); if (error) return error; }
    } else if (value && typeof value === 'object') {
      if (s.minProperties != null && Object.keys(value).length < s.minProperties || s.maxProperties != null && Object.keys(value).length > s.maxProperties) return `${path} has an invalid number of entries.`;
      for (const key of s.required || []) if (!Object.hasOwn(value,key)) return `${path}.${key} is required.`;
      for (const [key,v] of Object.entries(value)) {
        if (['__proto__','constructor','prototype'].includes(key)) return `${path} contains a reserved key.`;
        const error = schemaError(objectValue(s.properties)[key] ?? s.additionalProperties ?? {},v,`${path}.${key}`,depth+1); if (error) return error;
      }
    }
    return '';
  }

  function structuredHtml(schema, value, disabled = false, depth = 0) {
    if (depth > 12) return `<span>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_a3a60eac02d6c7","Maximum nesting reached.") ?? "Maximum nesting reached.")}</span>`;
    const s = objectValue(schema), off = disabled ? ' disabled' : '';
    const attrs = `data-cf-node="${escapeHtml(s.type || 'json')}" data-node-schema="${escapeHtml(JSON.stringify(s))}"`;
    if (s.type === 'object' || s.type === 'array') {
      const entries = s.type === 'array' ? (Array.isArray(value) ? value : []).map((v,i) => [String(i),v]) : Object.entries({ ...Object.fromEntries(Object.keys(objectValue(s.properties)).map(k => [k, undefined])), ...objectValue(value) });
      const rows = entries.map(([key,v]) => {
        const fixed = s.type === 'object' && Object.hasOwn(objectValue(s.properties),key);
        const child = s.type === 'array' ? s.items || {} : objectValue(s.properties)[key] || s.additionalProperties || {};
        return `<div data-cf-node-row style="display:grid;gap:6px;padding:8px;border:1px solid #e4e7ec;border-radius:8px">${s.type === 'object' ? `<label>${fixed ? escapeHtml(child.title || key) : 'Key'}<input data-node-key value="${escapeHtml(key)}"${fixed ? ' type="hidden"' : ''}${off}></label>` : `<span>${((v0) => globalThis.PlatformLanguage?.htmlText("custom-fields","m_a2e8a87d54d82e",`Item ${v0}`,{v0}) ?? `Item ${v0}`)(Number(key)+1)}</span>`}${structuredHtml(child,v,disabled,depth+1)}${!fixed && !disabled ? `<button type="button" data-node-remove>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_f643f568915438","Remove") ?? "Remove")}</button>` : ''}</div>`;
      }).join('');
      return `<div ${attrs} style="display:grid;gap:8px">${rows}${!disabled && (s.type === 'array' || s.additionalProperties !== false) ? `<button type="button" data-node-add>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_17807234c6caba","Add entry") ?? "Add entry")}</button>` : ''}</div>`;
    }
    if (s.type === 'boolean') return `<input ${attrs} type="checkbox"${value === true ? ' checked' : ''}${off}>`;
    if (s.enum) return `<select ${attrs}${off}><option value="">${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_fe069e3d7b9c51","Select…") ?? "Select…")}</option>${s.enum.map(v => `<option value="${escapeHtml(JSON.stringify(v))}"${JSON.stringify(v) === JSON.stringify(value) ? ' selected' : ''}>${escapeHtml(v)}</option>`).join('')}</select>`;
    if (!s.type || Array.isArray(s.type) || s.type === 'null') return `<textarea ${attrs}${off} placeholder="${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_be0c75317a1197","JSON value") ?? "JSON value")}">${value === undefined ? '' : escapeHtml(JSON.stringify(value,null,2))}</textarea>`;
    const type = ['number','integer'].includes(s.type) ? 'number' : ({date:'date',datetime:'datetime-local',email:'email',phone:'tel',url:'url'}[s.format] || 'text');
    return `<input ${attrs} type="${type}" step="${s.type === 'integer' ? 1 : s.multipleOf || 'any'}"${s.minimum != null ? ` min="${s.minimum}"` : ''}${s.maximum != null ? ` max="${s.maximum}"` : ''} value="${escapeHtml(value ?? '')}"${off}>`;
  }

  function structuredValue(node) {
    if (!node) return undefined;
    delete node.dataset.nodeInvalid;
    const schema = JSON.parse(node.dataset.nodeSchema || '{}'), type = node.dataset.cfNode;
    if (['object','array'].includes(type)) {
      const rows = [...node.children].filter(child => child.hasAttribute('data-cf-node-row'));
      if (type === 'array') return rows.map(row => structuredValue([...row.children].find(c => c.hasAttribute('data-cf-node'))));
      const entries = rows.map(row => [row.querySelector('[data-node-key]').value,structuredValue([...row.children].find(c => c.hasAttribute('data-cf-node')))]);
      const names = entries.map(([key]) => key);
      if (new Set(names).size !== names.length || names.some(key => !key || ['__proto__','constructor','prototype'].includes(key))) node.dataset.nodeInvalid = 'Dictionary keys must be unique, nonempty, and nonreserved.';
      return Object.fromEntries(entries.filter(([key,v]) => key && v !== undefined));
    }
    if (type === 'boolean') return node.checked;
    if (schema.enum) return node.value ? JSON.parse(node.value) : undefined;
    if (['number','integer'].includes(type)) return node.value === '' ? undefined : Number(node.value);
    if (type === 'json' || type === 'null' || Array.isArray(schema.type)) { try { return node.value.trim() ? JSON.parse(node.value) : undefined; } catch { node.dataset.nodeInvalid = 'Enter a valid JSON value.'; return node.value; } }
    return node.value === '' ? undefined : node.value;
  }

  function wireStructured(container) {
    if (container.dataset.cfStructuredWired) return;
    container.dataset.cfStructuredWired = '1';
    container.addEventListener('click',event => {
      const remove = event.target.closest('[data-node-remove]');
      if (remove) { remove.closest('[data-cf-node-row]').remove(); return; }
      const add = event.target.closest('[data-node-add]'); if (!add) return;
      const parent = add.parentElement, schema = JSON.parse(parent.dataset.nodeSchema), value = structuredValue(parent);
      if (schema.type === 'array') value.push(null);
      else { let key='new_key', n=1; while (Object.hasOwn(value,key)) key=`new_key_${++n}`; value[key]=null; }
      parent.outerHTML = structuredHtml(schema,value);
    });
  }

  async function mountOrganizationValues(container, options) {
    const orgId = options.orgId || currentOrgId(), target = {scope:'organization',organizationId:orgId};
    injectSettingsCss();
    injectEditorCss();
    container.innerHTML = `<div data-cf-org-editor role="status">${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_381d3151ab93af","Loading value…") ?? "Loading value…")}</div>`;
    const pane = container.querySelector('[data-cf-org-editor]');
    try {
      const [contractResult,valueResult] = await Promise.all(['contract','values'].map(name => root.PlatformAPI.publication.read(orgId,{provider:'custom-fields-organization',export:name,target})));
      const contract = contractResult.result || contractResult, values = valueResult.result || valueResult;
      if (contract.status !== 'ready' || values.status !== 'ready') throw Error(contract.message || values.message || 'Fields could not be loaded.');
      let revision = contract.value.recordRevision;
      const definitions = contract.value.fields.filter(f => !options.fieldPath || f.path === options.fieldPath).map(f => normalizeDefinition({...f, read_only:f.writable !== true || f.read_only}));
      if (!definitions.length) { pane.innerHTML = `<p class="cf-help">${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_18b0668b09a1f2","Save this field to enter its value.") ?? "Save this field to enter its value.")}</p>`; return; }

      await renderEditor(pane,{custom_field_values:values.value},'organization',{...options, location:'all', hideWhenEmpty:false, definitions,onSave:async(next) => {
        const changes = Object.fromEntries(contract.value.fields.filter(f => f.writable && (!options.fieldPath || f.path === options.fieldPath)).map(f => [f.path,valueAtPath(next.custom_field_values,f.path)]).filter(([,v]) => v !== undefined));
        if (!Object.keys(changes).length) return;
        const response = await root.PlatformAPI.publication.invoke(orgId,'custom-fields.organization.write',target,{values:changes,expectedRevision:revision},{idempotencyKey:uid()});
        revision = (response.result || response).value.revision;
      }});
      const heading = pane.querySelector('.fm-cf-panel-head'); if (heading) heading.remove();
      const save = pane.querySelector('[data-fm-cf-save]'); if (save) { save.textContent = (globalThis.PlatformLanguage?.text("custom-fields","m_3fee877037bebf","Save value") ?? "Save value"); save.className = 'cf-btn primary'; if (!contract.value.fields.some(f => f.writable && (!options.fieldPath || f.path === options.fieldPath))) save.hidden = true; }
    } catch(error) { pane.innerHTML = `<p class="cf-help" role="alert">${escapeHtml(error.message)}</p><button type="button" class="cf-btn" data-cf-retry>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_ef39ad5e614a24","Try again") ?? "Try again")}</button>`; pane.querySelector('[data-cf-retry]').onclick = () => mountOrganizationValues(container,options); }
  }

  function normalizeDefinition(input = {}, index = 0){
    const source = objectValue(input);
    const entity = ['contact', 'organization', 'user', 'branch', 'department', 'division', 'team', 'company'].includes(source.entity) ? source.entity : 'project';
    const requestedType = cleanText(source.type || source.presentation || source.widget);
    const type = TYPE_BY_VALUE.has(requestedType) ? requestedType : 'text';
    const typeInfo = TYPE_BY_VALUE.get(type);
    const label = cleanText(source.label || source.name || `Custom field ${index + 1}`) || `Custom field ${index + 1}`;
    const key = normalizePath(source.path || source.key || label, `field_${index + 1}`);
    const backgroundOnly = source.background_only === true;
    const numeric = typeInfo.dataType === 'number' || typeInfo.dataType === 'boolean';
    const layout = ['half', 'full'].includes(source.layout) ? source.layout : (['object', 'array', 'multiline', 'radio', 'multiselect', 'tags', 'list', 'key_value', 'json'].includes(type) ? 'full' : 'half');
    return {
      id: cleanText(source.id) || uid(),
      key,
      path:key,
      formula_key: `custom_${key.replace(/\./g, '_')}`,
      label,
      description: cleanText(source.description),
      entity,
      type,
      data_type: typeInfo.dataType,
      builtin:source.builtin===true,
      // The role, group type, company type or department a people field is defined on. Saving must keep it.
      ...(objectValue(source.home).kind ? { home:{ kind:cleanText(source.home.kind), id:cleanText(source.home.id) } } : {}),
      ...(Array.isArray(source.homes) ? { homes:source.homes.map(objectValue) } : {}),
      ...(type === 'department' && Array.isArray(source.department_choices) ? { department_choices:source.department_choices } : {}),
      ...(Array.isArray(source.assignable_subjects) ? { assignable_subjects:source.assignable_subjects } : {}),
      reference_choices:Array.isArray(source.reference_choices)?source.reference_choices:[],
      reference_error:cleanText(source.reference_error),
      schema:clone(objectValue(source.schema)),
      private:source.private === true,
      read_permission:cleanText(source.read_permission),
      write_permission:cleanText(source.write_permission),
      required: source.required === true,
      enabled: source.enabled !== false,
      read_only: source.read_only === true || !!source.calculation || ['formula','platform_phone'].includes(type),
      calculation:source.calculation ? clone(source.calculation) : null,
      placeholder: cleanText(source.placeholder),
      default_value: coerceDefault(source.default_value, type),
      options: normalizeOptions(source.options),
      formula: cleanText(source.formula),
      formula_available: numeric && (source.formula_available == null ? true : source.formula_available === true),
      layout,
      currency: cleanText(source.currency || 'USD').toUpperCase().slice(0, 3) || 'USD',
      min: optionalNumber(source.min),
      max: optionalNumber(source.max),
      step: optionalNumber(source.step, true),
      min_length: optionalNumber(source.min_length),
      max_length: optionalNumber(source.max_length, true),
      pattern: cleanText(source.pattern),
      cardinality:source.cardinality === 'many' ? 'many' : 'one',
      group_path:cleanText(source.group_path || source.group) ? normalizePath(source.group_path || source.group) : (key.includes('.') ? key.split('.').slice(0, -1).join('.') : ''),
      assignment_policy:objectValue(source.assignment_policy),
      default_from:objectValue(source.default_from),
      ui:objectValue(source.ui),
      sources:(Array.isArray(source.sources) ? source.sources : []).map(objectValue),
      background_only: backgroundOnly,
      show_in_overview: backgroundOnly ? false : source.show_in_overview !== false,
      show_in_scope: entity === 'project' && !backgroundOnly && source.show_in_scope === true,
      scope_mode: source.scope_mode === 'selected' ? 'selected' : 'all',
      scopes: (Array.isArray(source.scopes) ? source.scopes : cleanText(source.scopes).split(','))
        .map((item) => cleanText(item).toLowerCase()).filter(Boolean),
      order: Number.isFinite(Number(source.order)) ? Number(source.order) : index
    };
  }

  // Share the typed editor and revision-checked writer with both user dialogs.
  // The dialog's existing Save changes button owns the save lifecycle.
  function mountUserValues(container, options = {}) {
    const orgId = options.orgId || currentOrgId();
    const target = {scope:'organization',organizationId:orgId,id:options.userId};
    let record, definitions = [], initial = {}, revision, failure, ready;
    const loadValues = async () => {
      failure = null;
      container.hidden = false;
      container.innerHTML = '<div role="status">Loading custom fields…</div>';
      try {
        const [contractResult,valuesResult] = await Promise.all(['contract','values'].map(name => root.PlatformAPI.publication.read(orgId,{provider:'custom-fields-user',export:name,target})));
        const contract = contractResult.result || contractResult, values = valuesResult.result || valuesResult;
        if (contract.status !== 'ready' || values.status !== 'ready') throw Error(contract.message || values.message || 'Custom fields could not be loaded.');
        revision = contract.value.recordRevision;
        definitions = contract.value.fields.filter(f => f.show_in_overview !== false && !f.background_only).map(f => normalizeDefinition({...f,read_only:f.writable !== true || f.read_only}));
        record = {id:options.userId,custom_field_values:values.value};
        initial = clone(values.value);
        await renderEditor(container,record,'user',{...options,branchId:'default',definitions,showSave:false});
        container.hidden = !definitions.length;
      } catch(error) {
        failure = error;
        container.innerHTML = `<div role="alert">${escapeHtml(error.message)}</div><button type="button" data-user-fields-retry>Try again</button>`;
        container.querySelector('[data-user-fields-retry]').onclick = () => { ready = loadValues(); };
      }
    };
    ready = loadValues();
    return {ready, async save() {
      await ready;
      if (failure) throw failure;
      if (!definitions.length) return;
      const validation = validateEditor(container,record,'user',definitions);
      if (!validation.valid) throw Error(validation.first.message);
      const changes = Object.fromEntries(definitions.filter(f => !f.read_only && f.type !== 'formula').map(f => [f.path,valueAtPath(validation.values,f.path)]).filter(([path,value]) => value !== undefined && JSON.stringify(value) !== JSON.stringify(valueAtPath(initial,path))));
      if (!Object.keys(changes).length) return;
      const response = await root.PlatformAPI.publication.invoke(orgId,'custom-fields.user.write',target,{values:changes,expectedRevision:revision},{idempotencyKey:uid()});
      const result = response.result || response;
      if (result.status && result.status !== 'succeeded') throw Error(result.message || 'Custom fields could not be saved.');
      revision = result.value.revision;
      initial = clone(validation.values);
      record = applyValues(record,'user',validation.values);
      root.dispatchEvent(new CustomEvent('fm:custom-fields:values-updated',{detail:{entityType:'user',entity:record,values:initial}}));
    }};
  }

  function normalizeModule(input = {}){
    const source = objectValue(input);
    const declared=Array.isArray(source.fields)?source.fields:[];
    const fields = [...[...CONTACT_DEFAULT_FIELDS,...PROJECT_DEFAULT_FIELDS].filter(builtin=>!declared.some(f=>f.entity===builtin.entity && (f.path || f.key)===builtin.key)),...declared]
      .map(normalizeDefinition)
      .sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
    return { version: 3, fields };
  }

  async function load(options = {}){
    const orgId = cleanText(options.orgId || currentOrgId());
    const branchId = cleanText(options.branchId || currentBranchId()) || 'default';
    const key = cacheKey(orgId, branchId);
    if (!options.force && caches.has(key)) return clone(caches.get(key));
    if (!options.force && loading.has(key)) return clone(await loading.get(key));
    const promise = (async () => {
      let settings = normalizeModule({});
      try {
        if (!orgId || !root.PlatformAPI?.branchModules?.get) throw new Error('Custom fields API is unavailable.');
        const result = await root.PlatformAPI.branchModules.get(orgId, branchId, MODULE_ID);
        settings = normalizeModule(result?.module?.data || result?.data || result || {});
        if (branchId !== 'default') {
          const company = await root.PlatformAPI.branchModules.get(orgId, 'default', MODULE_ID).catch(error => { if (Number(error.status) === 404) return {}; throw error; });
          const companyFields = normalizeModule(company?.module?.data || company?.data || {}).fields.filter(f => ['organization','user','branch','department','division','team'].includes(f.entity));
          settings.fields = [...settings.fields.filter(f => !['organization','user','branch','department','division','team'].includes(f.entity)), ...companyFields];
        }
      } catch (error) {
        if (Number(error?.status || 0) !== 404) throw error;
      }
      caches.set(key, deepFreeze(clone(settings)));
      root.dispatchEvent(new CustomEvent('fm:custom-fields:definitions-loaded', { detail:{ orgId, branchId, fields:clone(settings.fields) } }));
      return settings;
    })();
    loading.set(key, promise);
    try { return clone(await promise); }
    finally { loading.delete(key); }
  }

  async function saveDefinitions(fields, options = {}){
    const orgId = cleanText(options.orgId || currentOrgId());
    const branchId = cleanText(options.branchId || currentBranchId()) || 'default';
    if (!orgId || !root.PlatformAPI?.branchModules?.save) throw new Error('Custom fields API is unavailable.');
    const settings = normalizeModule({ fields });
    if (branchId !== 'default') {
      const company = await root.PlatformAPI.branchModules.get(orgId, 'default', MODULE_ID).catch(error => { if (Number(error.status) === 404) return {}; throw error; });
      const retained = normalizeModule(company?.module?.data || company?.data || {}).fields.filter(f => !['organization','user','branch','department','division','team'].includes(f.entity));
      const priorOrg = normalizeModule(company?.module?.data || company?.data || {}).fields.filter(f => ['organization','user','branch','department','division','team'].includes(f.entity));
      const nextOrg = settings.fields.filter(f => ['organization','user','branch','department','division','team'].includes(f.entity));
      if (JSON.stringify(priorOrg) !== JSON.stringify(nextOrg)) await root.PlatformAPI.branchModules.save(orgId, 'default', MODULE_ID, { version:4, fields:[...retained, ...nextOrg] });
    }
    await root.PlatformAPI.branchModules.save(orgId, branchId, MODULE_ID, { ...settings, fields:settings.fields.filter(f => branchId === 'default' || !['organization','user','branch','department','division','team'].includes(f.entity)) }, {
      kind:'branch_custom_fields', source:options.source || 'custom_fields_settings'
    });
    caches.set(cacheKey(orgId, branchId), deepFreeze(clone(settings)));
    root.dispatchEvent(new CustomEvent('fm:custom-fields:definitions-updated', { detail:{ orgId, branchId, fields:clone(settings.fields) } }));
    return clone(settings);
  }

  // The cached definitions themselves: frozen and shared. Read-only callers inside this file use them directly.
  function sharedFields(options = {}){
    return caches.get(cacheKey(options.orgId, options.branchId))?.fields || EMPTY_FIELDS;
  }

  function cachedFields(options = {}){
    return sharedFields(options).map((field) => ({ ...field }));
  }

  function projectSchema(entity = {}){
    const schema = objectValue(objectValue(entity).custom_field_schema);
    return {
      version:Number(schema.version || 0),
      groups:(Array.isArray(schema.groups) ? schema.groups : []).map((group, index) => ({
        ...objectValue(group),
        path:normalizePath(group?.path || group?.key || `group_${index + 1}`),
        label:cleanText(group?.label || group?.name || group?.path || group?.key || `Group ${index + 1}`),
        order:Number.isFinite(Number(group?.order)) ? Number(group.order) : index,
        collapsed_by_default:group?.collapsed_by_default !== false
      })),
      fields:(Array.isArray(schema.fields || schema.definitions) ? (schema.fields || schema.definitions) : []).map(normalizeDefinition)
    };
  }

  function definitionsFor(entityType, entity = {}, options = {}){
    if (options.definitions) return handOut(buildDefinitions(entityType, entity, options.definitions));
    // Once per cached entry, entity type and project schema (project header pills ask on every render).
    const settings = caches.get(cacheKey(options.orgId, options.branchId));
    const memoKey = settings || NO_SCHEMA;
    const rawSchema = objectValue(entity).custom_field_schema;
    const schemaKey = entityType === 'project' && rawSchema && typeof rawSchema === 'object' ? rawSchema : NO_SCHEMA;
    let byEntity = definitionMemo.get(memoKey);
    if (!byEntity) definitionMemo.set(memoKey, byEntity = new Map());
    let bySchema = byEntity.get(entityType);
    if (!bySchema) byEntity.set(entityType, bySchema = new WeakMap());
    let list = bySchema.get(schemaKey);
    if (!list) bySchema.set(schemaKey, list = buildDefinitions(entityType, entity, settings?.fields || EMPTY_FIELDS));
    return handOut(list);
  }

  function buildDefinitions(entityType, entity, definitions){
    const fields = [...definitions].filter(f => f.entity === entityType);
    if (entityType === 'project') fields.push(...PROJECT_DEFAULT_FIELDS.filter(builtin=>!fields.some(f=>(f.path || f.key)===builtin.path)),...projectSchema(entity).fields);
    const byPath = new Map();
    fields.forEach((field, index) => {
      const normalized = normalizeDefinition(field, index);
      const existing = byPath.get(normalized.path);
      byPath.set(normalized.path, existing ? {
        ...existing,
        ...normalized,
        sources:[...(existing.sources || []), ...(normalized.sources || [])]
      } : normalized);
    });
    return [...byPath.values()].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
  }

  function scopeTokens(entity = {}){
    const values = new Set();
    const add = (value) => {
      const text = cleanText(value).toLowerCase();
      if (text) values.add(text);
    };
    add(entity.project_type);
    add(entity.scope_template_id);
    add(entity.scope_template_key);
    const scopes = [entity.scope, entity.project_scope].map(objectValue);
    scopes.forEach((scope) => {
      add(scope.id); add(scope.key); add(scope.name); add(scope.template_id); add(scope.template_key); add(scope.template_name);
      (Array.isArray(scope.pieces) ? scope.pieces : []).forEach((piece) => {
        add(piece?.id); add(piece?.key); add(piece?.name); add(piece?.template_id); add(piece?.template_key); add(piece?.template_name); add(piece?.scope_template_id); add(piece?.scope_template_name);
      });
      (Array.isArray(scope.root_items) ? scope.root_items : []).forEach((item) => {
        add(item?.id); add(item?.key); add(item?.name); add(item?.scope_template_id); add(item?.scope_template_name);
      });
    });
    return values;
  }

  function appliesTo(definition, entity = {}){
    const def = readDefinition(definition);
    if (!def.enabled) return false;
    if (def.entity !== 'project' || def.scope_mode !== 'selected') return true;
    if (!def.scopes.length) return false;
    const tokens = scopeTokens(entity);
    return def.scopes.some((scope) => tokens.has(scope));
  }

  function rawValues(entity = {}, entityType = 'project'){
    const source = objectValue(entity);
    if (entityType === 'contact') {
      return { ...objectValue(source[CONTACT_VALUE_KEY]), ...objectValue(source[VALUE_KEY]) };
    }
    return { ...objectValue(source[PROJECT_COMPAT_VALUE_KEY]), ...objectValue(source[VALUE_KEY]) };
  }

  function numericValue(value){
    if (value === true) return 1;
    if (value === false || value == null || value === '') return 0;
    const parsed = Number(String(value).replace(/[$,%\s]/g, ''));
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function evaluateCalculated(definition, entity = {}, definitions = sharedFields(), seen = new Set()){
    const expression = cleanText(definition?.formula);
    if (!expression) return 0;
    const definitionKey = normalizePath(definition?.key);
    if (seen.has(definitionKey)) return 0;
    const nextSeen = new Set(seen).add(definitionKey);
    const values = rawValues(entity, definition?.entity);
    const byKey = new Map(definitions.map((field) => [field.key, field]));
    const replaced = expression.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_, key) => {
      const referenced = byKey.get(normalizePath(key));
      if (referenced?.type === 'formula') return String(evaluateCalculated(referenced, entity, definitions, nextSeen));
      return String(numericValue(valueAtPath(values, normalizePath(key))));
    });
    if (!/^[\d\s.+\-*/()%]+$/.test(replaced)) return 0;
    try {
      const result = Number(new Function(`return Number(${replaced}) || 0;`)());
      return Number.isFinite(result) ? result : 0;
    } catch (_) { return 0; }
  }

  const calculatedFieldValues = new WeakMap();
  function valueFor(definition, entity = {}, definitions){
    const def = readDefinition(definition);
    if(def.calculation)return calculatedFieldValues.get(entity)?.get(def.path);
    if (def.type === 'formula') return evaluateCalculated(def, entity, definitions || sharedFields());
    const values = rawValues(entity, def.entity);
    return valueAtPath(values, def.path) ?? clone(def.default_value);
  }

  function fieldsFor(entityType, entity = {}, options = {}){
    const location = cleanText(options.location || 'overview');
    return definitionsFor(entityType, entity, options).filter((definition) => {
      if (definition.entity !== entityType || !appliesTo(definition, entity)) return false;
      if (entityType === 'project' && definition.group_path === 'assignments' && !projectAssignmentsEnabled()) return false;
      if (location === 'all') return true;
      if (definition.background_only) return false;
      if (location === 'scope') return definition.show_in_scope === true;
      return definition.show_in_overview !== false;
    });
  }

  function valuesForFormula(entity = {}, options = {}){
    const definitions = definitionsFor('project', entity, options);
    return Object.fromEntries(definitions
      .filter((definition) => definition.entity === 'project' && definition.formula_available && appliesTo(definition, entity))
      .map((definition) => [definition.formula_key, numericValue(valueFor(definition, entity, definitions))]));
  }

  function formulaFields(options = {}){
    return sharedFields(options)
      .filter((definition) => definition.entity === 'project' && definition.formula_available && definition.enabled)
      .map((definition) => ({ key:definition.formula_key, label:definition.label, customFieldId:definition.id, customFieldKey:definition.key }));
  }

  function formatValue(definition, value){
    if (value == null || value === '') return 'Not set';
    const def = readDefinition(definition);
    if(CONTACT_TYPES.includes(def.type) || MEDIA_TYPES.includes(def.type))return (Array.isArray(value)?value:[value]).filter(Boolean).map(ref=>(def.reference_choices || []).find(item=>JSON.stringify(item.reference)===JSON.stringify(ref))?.label || ref.contact_id || ref.media_id).join(', ') || 'Not set';
    if (def.type === 'department') return (Array.isArray(value) ? value : [value]).map(objectValue).map((reference) => { const id = cleanText(reference.department_id); const found = (def.department_choices || []).find((item) => cleanText(item.id) === id); return cleanText(found?.name || found?.label || id); }).filter(Boolean).join(', ') || 'Not set';
    if (def.type === 'platform_phone') return (Array.isArray(value) ? value : [value]).map((reference) => cleanText(objectValue(reference).phone_number)).filter(Boolean).join(', ') || 'Not set';
    if (def.data_type === 'reference') {
      const references = (Array.isArray(value) ? value : [value]).map(objectValue);
      const knownSubjects = [...assignableCaches.values()].flat();
      const labels = references.map((reference) => {
        const subjectType = cleanText(reference.subject_type);
        const subjectId = cleanText(reference.subject_id || reference.id);
        const subject = knownSubjects.find((candidate) => cleanText(candidate.subject_type) === subjectType && cleanText(candidate.id || candidate.resource_id) === subjectId);
        return cleanText(reference.name || reference.label || reference.subject_name || subject?.name || subject?.label || subject?.email || subjectId);
      }).filter(Boolean);
      return labels.length ? labels.join(', ') : 'Not set';
    }
    if (def.data_type === 'boolean') return value === true || value === 1 || value === '1' ? 'Yes' : 'No';
    if (def.type === 'currency') return new Intl.NumberFormat(undefined, { style:'currency', currency:def.currency || 'USD', maximumFractionDigits:2 }).format(numericValue(value));
    if (def.type === 'percentage') return `${numericValue(value).toLocaleString(undefined, { maximumFractionDigits:2 })}%`;
    if (def.data_type === 'number') return numericValue(value).toLocaleString(undefined, { maximumFractionDigits:4 });
    if (definition.type === 'date') {
      const date = new Date(`${value}T00:00:00`);
      return Number.isFinite(date.getTime()) ? date.toLocaleDateString(globalThis.PlatformLanguage?.formatLocale?.()) : cleanText(value);
    }
    if (definition.type === 'datetime') {
      const date = new Date(value);
      return Number.isFinite(date.getTime()) ? date.toLocaleString(globalThis.PlatformLanguage?.formatLocale?.()) : cleanText(value);
    }
    if (Array.isArray(value)) return value.length ? value.map(cleanText).filter(Boolean).join(', ') : 'Not set';
    if (value && typeof value === 'object') {
      if (definition.type === 'key_value') {
        const pairs = Object.entries(value).filter(([, item]) => item != null && item !== '');
        return pairs.length ? pairs.map(([key, item]) => `${key}: ${cleanText(item)}`).join(' · ') : 'Not set';
      }
      try { return JSON.stringify(value); } catch (_) { return 'Not set'; }
    }
    const option = def.options.find((item) => item.value === cleanText(value));
    return option?.label || cleanText(value) || 'Not set';
  }

  function injectEditorCss(){
    if (document.getElementById('fm-custom-fields-css')) return;
    const style = document.createElement('style');
    style.id = 'fm-custom-fields-css';
    style.textContent = `
      .fm-cf-panel{border-top:1px solid rgba(15,23,42,.08);padding:14px 15px;display:grid;gap:12px;background:#fff}
      .fm-cf-panel-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}.fm-cf-panel-head strong{font-size:13px;font-weight:1000;color:#101828}.fm-cf-panel-head span{display:block;margin-top:3px;font-size:11px;font-weight:800;color:#667085}
      .fm-cf-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.fm-cf-field{display:grid;gap:5px;min-width:0}.fm-cf-field.wide,.fm-cf-field[data-layout="full"]{grid-column:1/-1}.fm-cf-field>label{font-size:10px;font-weight:1000;text-transform:uppercase;letter-spacing:.05em;color:#667085}.fm-cf-field>label em{color:#b42318;font-style:normal}
      .fm-cf-input{width:100%;min-width:0;box-sizing:border-box;border:1px solid rgba(15,23,42,.13);border-radius:9px;background:#fff;min-height:38px;padding:8px 10px;font-family:inherit;font-size:13px;font-weight:400;line-height:1.4;color:#101828;outline:none}.fm-cf-input:focus{border-color:rgba(var(--primary-rgb,217,48,37),.5);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.09)}textarea.fm-cf-input{min-height:70px;resize:vertical}.fm-cf-check{display:flex;align-items:center;gap:8px;min-height:38px;font-size:12px;font-weight:850;color:#344054}.fm-cf-formula{min-height:38px;border:1px solid #e4e7ec;border-radius:9px;background:#f8fafc;padding:9px 10px;font-size:12px;font-weight:950;color:#344054}
      .fm-cf-toggle{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:40px;border:1px solid #e4e7ec;border-radius:10px;padding:7px 9px;font-size:12px;font-weight:900;color:#344054}.fm-cf-switch{position:relative;width:38px;height:22px;flex:0 0 auto}.fm-cf-switch input{position:absolute;opacity:0}.fm-cf-switch span{position:absolute;inset:0;border-radius:999px;background:#d0d5dd;transition:.18s}.fm-cf-switch span:after{content:"";position:absolute;width:16px;height:16px;left:3px;top:3px;border-radius:50%;background:#fff;box-shadow:0 1px 3px #10182833;transition:.18s}.fm-cf-switch input:checked+span{background:var(--primary,#d93025)}.fm-cf-switch input:checked+span:after{transform:translateX(16px)}
      .fm-cf-options{display:flex;flex-wrap:wrap;gap:7px}.fm-cf-choice{position:relative}.fm-cf-choice input{position:absolute;opacity:0;pointer-events:none}.fm-cf-choice span{display:inline-flex;align-items:center;gap:6px;border:1px solid #d0d5dd;border-radius:9px;padding:8px 10px;background:#fff;color:#475467;font-size:11px;font-weight:900;cursor:pointer}.fm-cf-choice input:checked+span{border-color:var(--primary,#d93025);background:rgba(var(--primary-rgb,217,48,37),.07);color:var(--primary,#d93025);box-shadow:0 0 0 2px rgba(var(--primary-rgb,217,48,37),.08)}
      .fm-cf-kv{display:grid;gap:7px}.fm-cf-kv-row{display:grid;grid-template-columns:minmax(0,.8fr) minmax(0,1.2fr) 30px;gap:6px}.fm-cf-kv-remove,.fm-cf-kv-add{border:1px solid #d0d5dd;border-radius:8px;background:#fff;color:#475467;cursor:pointer}.fm-cf-kv-add{justify-self:start;min-height:32px;padding:0 10px;font-size:10px;font-weight:950}.fm-cf-invalid{border-color:#f04438!important;box-shadow:0 0 0 3px rgba(240,68,56,.08)!important}.fm-cf-error{font-size:10px;font-weight:850;color:#b42318}
      .fm-cf-field{align-content:start}[data-cf-node] input,[data-cf-node] select,[data-cf-node] textarea{box-sizing:border-box;width:100%;min-height:34px;border:1px solid #d0d5dd;border-radius:6px;padding:6px;font:inherit}[data-cf-node] input[type=checkbox]{width:auto;min-height:0}[data-node-add],[data-node-remove]{border:1px solid #d0d5dd;border-radius:6px;background:#f8fafc;padding:6px 10px;cursor:pointer;font:inherit}.fm-cf-save{justify-self:start;border:0;border-radius:9px;background:var(--primary,#d93025);color:var(--on-primary,#fff);min-height:36px;padding:0 13px;font-size:11px;font-weight:1000;cursor:pointer}.fm-cf-save:disabled{opacity:.6}.fm-cf-status{font-size:11px;font-weight:850;color:#667085}
      .fm-cf-empty{font-size:12px;font-weight:850;color:#98a2b3}.fm-contact-left .fm-cf-panel{padding:0;border-top:0}.fm-contact-left .fm-cf-grid{grid-template-columns:1fr}.fm-contact-left .fm-cf-panel-head span{display:none}
      .fm-cf-flat{display:contents}.fm-cf-flat .fm-cf-field.wide{grid-column:auto}
      #fmContactCustomFields{display:contents}
      #rProjectCustomFields{display:grid;gap:7px;margin-top:3px}
      #rProjectCustomFields:empty{display:none}
      #rProjectCustomFields .r-group{gap:4px}
      #rProjectCustomFields .r-group>label{display:block;font-size:10px;font-weight:1000;color:#667085;letter-spacing:.04em;text-transform:uppercase}
      #rProjectCustomFields .r-inp{min-height:30px;padding:5px 7px;font-size:12px}
      #rProjectCustomFields textarea.r-inp{min-height:58px;resize:vertical}
      .fm-cf-media{display:grid;gap:5px;min-width:0}.fm-cf-media-tiles{display:flex;flex-wrap:wrap;gap:8px}.fm-cf-media-tile{position:relative;width:132px;max-width:100%}.fm-cf-media-face{box-sizing:border-box;width:100%;aspect-ratio:4/3;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;padding:0;border:1px solid #d0d5dd;border-radius:8px;background:#f8fafc;color:#475467;overflow:hidden;font:inherit;font-size:11px;font-weight:800;text-align:center;cursor:pointer;position:relative}button.fm-cf-media-face:hover{border-color:rgba(var(--primary-rgb,217,48,37),.4)}.fm-cf-media-face img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}.fm-cf-media-face img+span{position:absolute;left:0;right:0;bottom:0;padding:14px 7px 5px;background:linear-gradient(transparent,rgba(16,24,40,.72));color:#fff;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.fm-cf-media-face>i{font-size:18px;color:#98a2b3}.fm-cf-media-face>span{max-width:100%;padding:0 6px;box-sizing:border-box;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fm-cf-media-face small{font-size:10px;font-weight:800;color:var(--primary-readable,var(--primary,#d93025))}.fm-cf-media-tile.is-empty .fm-cf-media-face{border-style:dashed}.fm-cf-media-tile.is-missing .fm-cf-media-face{border-color:#fda29b;color:#b42318}.fm-cf-media-remove{position:absolute;top:5px;right:5px;width:22px;height:22px;display:grid;place-items:center;padding:0;border:0;border-radius:999px;background:rgba(16,24,40,.62);color:#fff;font-size:11px;cursor:pointer}.fm-cf-media-remove:hover{background:rgba(16,24,40,.85)}.fm-cf-media-tile.is-audio{width:min(100%,320px)}.fm-cf-audio{box-sizing:border-box;display:grid;gap:4px;padding:8px 34px 8px 10px;border:1px solid #d0d5dd;border-radius:8px;background:#f8fafc;min-width:0}.fm-cf-audio-label{display:flex;align-items:center;gap:6px;font-size:11px;font-weight:800;color:#475467;min-width:0}.fm-cf-audio-label span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fm-cf-audio .fm-an-player{width:100%;min-width:0}.fm-cf-media-tile.is-audio .fm-cf-media-remove{top:8px}
      .fm-cf-group{border:1px solid rgba(15,23,42,.10);border-radius:12px;background:#fff;overflow:hidden;box-shadow:0 1px 2px rgba(15,23,42,.03)}.fm-cf-group:not(:last-child){margin-bottom:14px}.fm-cf-group>summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:8px;min-height:38px;box-sizing:border-box;padding:9px 11px;color:#344054;font-size:11px;font-weight:1000;outline:none;transition:background .15s ease,box-shadow .15s ease}.fm-cf-group>summary:hover{background:#f8fafc}.fm-cf-group>summary:focus-visible{box-shadow:inset 0 0 0 2px rgba(var(--primary-rgb,217,48,37),.28)}.fm-cf-group>summary::-webkit-details-marker{display:none}.fm-cf-group[open]>summary{border-bottom:1px solid rgba(15,23,42,.07);background:#fbfcfd}.fm-cf-group-title{min-width:0;overflow:hidden;text-overflow:ellipsis}.fm-cf-group-chevron{margin-left:auto;color:#7b8797;font-size:9px!important;transition:transform .16s ease}.fm-cf-group[open]>summary .fm-cf-group-chevron{transform:rotate(180deg)}.fm-cf-group-fields{padding:12px;display:grid;gap:12px;background:#fff}.fm-cf-group-fields>.fm-cf-field,.fm-cf-group-fields>.r-group{gap:6px!important}.fm-cf-label{display:flex!important;align-items:center;gap:6px;margin:0!important}.fm-cf-help-tip{display:inline-grid;place-items:center;width:16px;height:16px;flex:0 0 auto;border-radius:999px;color:#7b8797;font-size:9px;cursor:help;outline:none}.fm-cf-help-tip:hover,.fm-cf-help-tip:focus-visible{background:#eef2f6;color:#344054}.fm-cf-source-tip{margin-left:1px}.fm-cf-select-wrap{position:relative;display:block}.fm-cf-select-wrap>select{appearance:none;padding-right:32px!important;cursor:pointer}.fm-cf-select-chevron{position:absolute;right:11px;top:50%;transform:translateY(-50%);pointer-events:none;color:#667085;font-size:9px}.fm-cf-input[multiple]{min-height:88px;padding:4px}.fm-cf-input[multiple] option{padding:5px 6px;border-radius:5px}
      @media(max-width:700px){.fm-cf-grid{grid-template-columns:1fr}.fm-cf-field.wide,.fm-cf-field[data-layout="full"]{grid-column:auto}.fm-cf-kv-row{grid-template-columns:1fr 1fr 30px}}
    `;
    document.head.appendChild(style);
  }

  // ---- Media fields: thumbnail tiles; a click opens the project media picker (Portal.PhotoFeed) ----
  // The value rides in a hidden input; the tiles are painted from it and from the choices kept on the wrapper,
  // so a value set from elsewhere (the Photos app's Set cover) repaints with setMediaValue. A single-media field
  // may have a default photo (options.defaultMedia[path], e.g. a project's cover shows its satellite image): an
  // empty value shows that photo, and the picker offers it first; choosing it clears the reference.
  const MEDIA_DEFAULT_ID = '__default__';
  const mediaRefs = (value) => (Array.isArray(value) ? value : [value]).filter((item) => cleanText(objectValue(item).media_id));
  const mediaChoices = (wrap) => { try { return JSON.parse(wrap.dataset.choices || '[]'); } catch (_) { return []; } };
  function readMediaInput(input){
    try { return mediaRefs(input.value ? JSON.parse(input.value) : null); } catch (_) { return []; }
  }
  function mediaThumbUrl(orgId, mediaId){
    try { return cleanText(root.PlatformAPI?.media?.thumbnailUrl?.(orgId, mediaId, 320)); } catch (_) { return ''; }
  }
  function mediaFileUrl(orgId, mediaId){
    try { return cleanText(root.PlatformAPI?.media?.fileUrl?.(orgId, mediaId)) || `/v1/platform/organizations/${encodeURIComponent(orgId)}/media/${encodeURIComponent(mediaId)}/file`; } catch (_) { return ''; }
  }
  /** An audio reference plays in place through the shared player (libraries/audio-player) on our own media route
   *  (byte ranges, the caller's session), never a third-party URL. */
  function audioPlayerHtml(orgId, mediaId, label){
    const src = orgId && mediaId ? mediaFileUrl(orgId, mediaId) : '';
    const player = src && root.FirstMateAudioPlayer ? root.FirstMateAudioPlayer.html({ url:src, label:label || 'Recording' }) : '';
    return `<div class="fm-cf-audio"><span class="fm-cf-audio-label"><i class="fas fa-file-audio" aria-hidden="true"></i><span>${escapeHtml(label || 'Recording')}</span></span>${player}</div>`;
  }
  function mediaTilesHtml(wrap, refs, choices){
    const type = wrap.type, readOnly = wrap.readOnly, fallback = !wrap.many && !refs.length ? wrap.fallback : null;
    const icon = type === 'video' ? 'fa-video' : type === 'photo' ? 'fa-image' : type === 'audio' ? 'fa-file-audio' : 'fa-photo-film';
    const tiles = refs.map((reference) => {
      const mediaId = cleanText(reference.media_id), found = choices.find((item) => item.media_id === mediaId);
      if (type === 'audio' || cleanText(found?.content_type).startsWith('audio/')) {
        const label = found?.label || 'Recording';
        return `<div class="fm-cf-media-tile is-audio">${audioPlayerHtml(wrap.orgId, mediaId, label)}${readOnly ? '' : `<button type="button" class="fm-cf-media-remove" data-fm-cf-media-remove="${escapeHtml(mediaId)}" aria-label="${escapeHtml(`Remove ${label}`)}"><i class="fas fa-xmark" aria-hidden="true"></i></button>`}</div>`;
      }
      const video = type === 'video' || cleanText(found?.content_type).startsWith('video/');
      const thumb = found && !video ? mediaThumbUrl(wrap.orgId, mediaId) : '';
      const label = found ? (found.label || 'Media') : 'Unavailable';
      const face = `${thumb ? `<img src="${escapeHtml(thumb)}" alt="" loading="lazy">` : `<i class="fas ${found ? icon : 'fa-triangle-exclamation'}" aria-hidden="true"></i>`}<span>${escapeHtml(label)}</span>`;
      return `<div class="fm-cf-media-tile${found ? '' : ' is-missing'}">${readOnly ? `<span class="fm-cf-media-face">${face}</span>` : `<button type="button" class="fm-cf-media-face" data-fm-cf-media-open aria-label="${escapeHtml(`Change ${label}`)}">${face}</button><button type="button" class="fm-cf-media-remove" data-fm-cf-media-remove="${escapeHtml(mediaId)}" aria-label="${escapeHtml(`Remove ${label}`)}"><i class="fas fa-xmark" aria-hidden="true"></i></button>`}</div>`;
    });
    if (fallback) {
      const backups = (fallback.fallbacks || []).filter(Boolean);
      const face = `<img src="${escapeHtml(fallback.src)}" alt="" loading="lazy"${backups.length ? ` data-fm-cf-fallbacks="${escapeHtml(JSON.stringify(backups))}"` : ''}>${fallback.label ? `<span>${escapeHtml(fallback.label)}</span>` : ''}`;
      tiles.push(`<div class="fm-cf-media-tile">${readOnly ? `<span class="fm-cf-media-face">${face}</span>` : `<button type="button" class="fm-cf-media-face" data-fm-cf-media-open aria-label="${escapeHtml(`Change ${fallback.label || 'photo'}`)}">${face}</button>`}</div>`);
    } else if (!refs.length || (wrap.many && !readOnly)) {
      const empty = `<i class="fas ${refs.length ? 'fa-plus' : icon}" aria-hidden="true"></i><span>${readOnly ? 'None' : type === 'photo' ? 'Choose a photo' : type === 'video' ? 'Choose a video' : type === 'audio' ? 'Choose a recording' : 'Choose media'}</span>`;
      tiles.push(`<div class="fm-cf-media-tile is-empty">${readOnly ? `<span class="fm-cf-media-face">${empty}</span>` : `<button type="button" class="fm-cf-media-face" data-fm-cf-media-open>${empty}</button>`}</div>`);
    }
    return tiles.join('');
  }
  // A default photo may name backup URLs (a satellite image not fetched yet falls back to a static map):
  // when one fails to load, the next is tried. Image errors do not bubble, so listen in the capture phase.
  if (root.document?.addEventListener && !root.__fmCfMediaFallbacks) {
    root.__fmCfMediaFallbacks = true;
    root.document.addEventListener('error', (event) => {
      const img = event.target;
      if (!img || img.tagName !== 'IMG' || !img.dataset?.fmCfFallbacks) return;
      let backups = [];
      try { backups = JSON.parse(img.dataset.fmCfFallbacks) || []; } catch (_) {}
      const next = backups.shift();
      if (backups.length) img.dataset.fmCfFallbacks = JSON.stringify(backups); else delete img.dataset.fmCfFallbacks;
      if (next) img.src = next;
    }, true);
  }
  function mediaWrapState(node){
    let fallback = null;
    try { fallback = node.dataset.default ? JSON.parse(node.dataset.default) : null; } catch (_) {}
    return { type:node.dataset.type, many:node.dataset.many === '1', fallback, readOnly:node.dataset.readOnly === '1', orgId:node.dataset.org || currentOrgId() };
  }
  function mediaFieldHtml(def, value, attrs, options = {}){
    const many = def.cardinality === 'many', refs = mediaRefs(value);
    const stored = many ? (refs.length ? refs : '') : (refs[0] || '');
    const choices = (def.reference_choices || []).map((item) => ({ media_id:cleanText(item.reference?.media_id), label:cleanText(item.label), content_type:cleanText(item.content_type) })).filter((item) => item.media_id);
    const given = !many ? objectValue((options.defaultMedia || {})[def.path] || (options.defaultMedia || {})[def.key]) : {};
    const fallback = cleanText(given.src) ? { src:cleanText(given.src), label:cleanText(given.label), fallbacks:(Array.isArray(given.fallbacks) ? given.fallbacks : []).map(cleanText).filter(Boolean) } : null;
    const state = { type:def.type, many, fallback, readOnly:!!def.read_only, orgId:cleanText(options.orgId) || currentOrgId() };
    return `<div class="fm-cf-media" data-fm-cf-media data-type="${escapeHtml(def.type)}" data-many="${many ? '1' : '0'}"${fallback ? ` data-default="${escapeHtml(JSON.stringify(fallback))}"` : ''} data-read-only="${state.readOnly ? '1' : '0'}" data-org="${escapeHtml(state.orgId)}" data-label="${escapeHtml(def.label)}" data-choices="${escapeHtml(JSON.stringify(choices))}"><input type="hidden" ${attrs} data-many="${many ? '1' : '0'}" value="${escapeHtml(stored ? JSON.stringify(stored) : '')}"><div class="fm-cf-media-tiles">${mediaTilesHtml(state, refs, choices)}</div>${def.reference_error ? `<span class="fm-cf-error">${escapeHtml(def.reference_error)}</span>` : ''}</div>`;
  }
  function paintMediaField(wrap){
    const input = wrap.querySelector(':scope > input[data-fm-cf-input]'), tiles = wrap.querySelector(':scope > .fm-cf-media-tiles');
    if (input && tiles) tiles.innerHTML = mediaTilesHtml(mediaWrapState(wrap), readMediaInput(input), mediaChoices(wrap));
  }
  /** Sets a media field's value (one reference, a list, or null) and repaints its tiles. `choice` names media the field has not listed yet. */
  function setMediaValue(input, value, choice = null){
    const wrap = input?.closest?.('[data-fm-cf-media]');
    if (!wrap) return false;
    const added = (Array.isArray(choice) ? choice : [choice]).filter((item) => cleanText(item?.media_id));
    if (added.length) {
      const choices = mediaChoices(wrap);
      added.forEach((item) => { if (!choices.some((known) => known.media_id === cleanText(item.media_id))) choices.push({ media_id:cleanText(item.media_id), label:cleanText(item.label || item.file_name) || 'Media', content_type:cleanText(item.content_type || item.mime_type) }); });
      wrap.dataset.choices = JSON.stringify(choices);
    }
    const refs = mediaRefs(value);
    input.value = input.dataset.many === '1' ? (refs.length ? JSON.stringify(refs) : '') : (refs[0] ? JSON.stringify(refs[0]) : '');
    paintMediaField(wrap);
    return true;
  }
  function mediaHostOptions(wrap){
    for (let node = wrap; node; node = node.parentElement) if (node.__fmCfMediaOptions) return node.__fmCfMediaOptions;
    return {};
  }
  function openMediaPicker(wrap){
    const input = wrap.querySelector(':scope > input[data-fm-cf-input]');
    const feed = root.Portal?.PhotoFeed;
    if (!input || input.disabled || !feed?.openProjectMediaPicker) return null;
    const state = mediaWrapState(wrap), host = mediaHostOptions(wrap), choices = mediaChoices(wrap);
    const label = cleanText(wrap.dataset.label) || 'Media';
    const commit = (picked) => {
      setMediaValue(input, state.many ? picked.map((item) => ({ media_id:item.media_id })) : (picked[0] ? { media_id:picked[0].media_id } : null), picked);
      input.dispatchEvent(new Event('change', { bubbles:true }));
    };
    return feed.openProjectMediaPicker({
      id:'custom-field-media-picker',
      projectId:cleanText(host.projectId),
      title:label,
      subtitle:'Choose from this project’s media.',
      photos:[
        ...(state.fallback && !state.many ? [{ id:MEDIA_DEFAULT_ID, src:state.fallback.src, thumb:state.fallback.src, label:state.fallback.label || label, alt:state.fallback.label || label, content_type:'image/jpeg', mime_type:'image/jpeg' }] : []),
        ...choices.map((item) => ({ id:item.media_id, media_id:item.media_id, label:item.label, file_name:item.label, content_type:item.content_type, mime_type:item.content_type }))
      ],
      selectedIds:readMediaInput(input).length ? readMediaInput(input).map((item) => cleanText(item.media_id)) : (state.fallback && !state.many ? [MEDIA_DEFAULT_ID] : []),
      multiple:state.many,
      imageOnly:state.type === 'photo',
      accept:state.type === 'photo' ? 'image/*' : state.type === 'video' ? 'video/*' : state.type === 'audio' ? 'audio/*' : 'image/*,video/*,audio/*',
      ...(typeof host.uploadMedia === 'function' ? { onUpload:async (files) => {
        const added = (await host.uploadMedia(files)) || [];
        return { photos:added, selectedIds:added.map((photo) => cleanText(photo?.media_id)).filter(Boolean) };
      } } : {}),
      onConfirm:(chosen) => {
        // The default photo is what an empty value shows: choosing it clears the reference.
        if (!state.many && (chosen || []).some((photo) => cleanText(photo?.id) === MEDIA_DEFAULT_ID)) { commit([]); return; }
        const picked = (chosen || []).map((photo) => ({ media_id:cleanText(photo?.media_id), label:cleanText(photo?.file_name || photo?.label), content_type:cleanText(photo?.content_type || photo?.mime_type) })).filter((item) => item.media_id);
        // An upload still in progress has no library id yet; keep the picker open until it does.
        if (!picked.length) return false;
        if (state.type === 'photo' && picked.some((item) => item.content_type && !item.content_type.startsWith('image/'))) return false;
        if (state.type === 'audio' && picked.some((item) => item.content_type && !item.content_type.startsWith('audio/'))) return false;
        commit(picked);
      }
    });
  }
  if (root.document?.addEventListener && !root.__fmCfMediaClicks) {
    root.__fmCfMediaClicks = true;
    root.document.addEventListener('click', (event) => {
      const remove = event.target.closest?.('[data-fm-cf-media-remove]'), open = event.target.closest?.('[data-fm-cf-media-open]');
      const wrap = (remove || open)?.closest?.('[data-fm-cf-media]');
      if (!wrap || wrap.dataset.readOnly === '1') return;
      event.preventDefault();
      if (open) { openMediaPicker(wrap); return; }
      const input = wrap.querySelector(':scope > input[data-fm-cf-input]');
      if (!input || input.disabled) return;
      const kept = readMediaInput(input).filter((item) => cleanText(item.media_id) !== remove.dataset.fmCfMediaRemove);
      setMediaValue(input, input.dataset.many === '1' ? kept : (kept[0] || null));
      input.dispatchEvent(new Event('change', { bubbles:true }));
    });
  }

  function inputHtml(definition, value, options = {}){
    const inputClass = cleanText(options.inputClass) || 'fm-cf-input';
    const def = normalizeDefinition(definition);
    if(def.calculation)return `<div class="fm-cf-formula" data-fm-cf-calculated="${escapeHtml(def.key)}">${escapeHtml(value===undefined?'Not set':formatValue(def,value))}</div>`;
    const bounds = `${def.step == null ? (def.type === 'integer' ? ' step="1"' : ' step="any"') : ''}${def.min != null ? ` min="${def.min}"` : ''}${def.max != null ? ` max="${def.max}"` : ''}${def.step != null ? ` step="${def.step}"` : ''}`;
    const textBounds = `${def.min_length != null ? ` minlength="${def.min_length}"` : ''}${def.max_length != null ? ` maxlength="${def.max_length}"` : ''}${def.pattern ? ` pattern="${escapeHtml(def.pattern)}"` : ''}`;
    const placeholder = def.placeholder ? ` placeholder="${escapeHtml(def.placeholder)}"` : '';
    const attrs = `class="${escapeHtml(inputClass)}" data-fm-cf-input="${escapeHtml(def.key)}" data-fm-cf-type="${escapeHtml(def.type)}"${placeholder}${def.read_only ? ' disabled' : ''}`;
    if (['object', 'array'].includes(def.type)) return `<div ${attrs} data-cf-schema="${escapeHtml(JSON.stringify({ ...def.schema, type:def.type }))}">${structuredHtml({ ...def.schema, type:def.type }, value, def.read_only)}</div>`;
    if (def.type === 'formula') return `<div class="fm-cf-formula" data-fm-cf-calculated="${escapeHtml(def.key)}">${escapeHtml(formatValue(def, value))}</div>`;
    if(CONTACT_TYPES.includes(def.type) || MEDIA_TYPES.includes(def.type)){
      const choices=def.reference_choices || [],selected=new Set((Array.isArray(value)?value:[value]).filter(Boolean).map(item=>JSON.stringify(item)));
      const optionsHtml=choices.map(item=>`<option value="${escapeHtml(JSON.stringify(item.reference))}"${selected.has(JSON.stringify(item.reference))?' selected':''}>${escapeHtml(item.label)}</option>`).join('');
      const stale=[...selected].filter(saved=>!choices.some(item=>JSON.stringify(item.reference)===saved)).map(saved=>`<option value="${escapeHtml(saved)}" selected>Saved reference (unavailable)</option>`).join('');
      if(CONTACT_TYPES.includes(def.type))return `<div data-contact-picker style="position:relative"><select ${attrs}${def.cardinality==='many'?' multiple':''} hidden style="display:none"><option value=""></option>${optionsHtml}${stale}</select><div data-contact-selected style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px"></div><input class="${escapeHtml(inputClass)}" data-contact-search type="search" placeholder="Search contacts…" aria-label="Search ${escapeHtml(def.label)}" autocomplete="off"${def.read_only?' disabled':''}><div data-contact-results hidden style="max-height:200px;overflow:auto;border:1px solid #e4e7ec;border-radius:8px;background:#fff;margin-top:6px"></div></div>`;
      return mediaFieldHtml(def, value, attrs, options);
    }
    if (def.type === 'department') return departmentPickerHtml(def, value, inputClass);
    if (def.data_type === 'reference') {
      const selected = new Set((Array.isArray(value) ? value : [value]).map(objectValue)
        .map((reference) => `${cleanText(reference.subject_type)}:${cleanText(reference.subject_id || reference.id)}`));
      const subjects = Array.isArray(def.assignable_subjects) ? def.assignable_subjects : [];
      const subjectOptions = subjects.map((subject) => {
        const subjectType = cleanText(subject.subject_type);
        const subjectId = cleanText(subject.id || subject.resource_id);
        const optionValue = `${subjectType}:${subjectId}`;
        const typeLabel = subjectType === 'resource_group' ? 'Group' : subjectType === 'organization_connection' ? 'Connection' : 'Person';
        return `<option value="${escapeHtml(optionValue)}"${selected.has(optionValue) ? ' selected' : ''}>${escapeHtml(subject.name || subject.label || subject.email || subjectId)} · ${typeLabel}</option>`;
      }).join('');
      const select = `<select ${attrs}${def.cardinality === 'many' ? ' multiple size="4"' : ''}><option value="">${subjects.length ? 'Select…' : 'No eligible assignees'}</option>${subjectOptions}</select>`;
      return def.cardinality === 'many' ? select : `<span class="fm-cf-select-wrap">${select}<i class="fas fa-chevron-down fm-cf-select-chevron" aria-hidden="true"></i></span>`;
    }
    if (def.type === 'boolean') return `<label class="fm-cf-check"><input type="checkbox" data-fm-cf-input="${escapeHtml(def.key)}" data-fm-cf-type="boolean"${value === true || value === 1 || value === '1' ? ' checked' : ''}${def.read_only ? ' disabled' : ''}> <span>${escapeHtml(def.placeholder || (globalThis.PlatformLanguage?.text("custom-fields","m_549ccd0e27a3d4","Yes") ?? "Yes"))}</span></label>`;
    if (def.type === 'toggle') return `<label class="fm-cf-toggle"><span>${escapeHtml(def.placeholder || (globalThis.PlatformLanguage?.text("custom-fields","m_f2c77321e731f4","Off / On") ?? "Off / On"))}</span><span class="fm-cf-switch"><input type="checkbox" data-fm-cf-input="${escapeHtml(def.key)}" data-fm-cf-type="toggle"${value === true || value === 1 || value === '1' ? ' checked' : ''}${def.read_only ? ' disabled' : ''}><span></span></span></label>`;
    if (def.type === 'timezone') { const listId=`fm-timezones-${Math.random().toString(36).slice(2)}`; const zones = [...new Set(['UTC', ...(Intl.supportedValuesOf?.('timeZone') || []), ...(value ? [String(value)] : [])])]; return `<input ${attrs} list="${listId}" value="${escapeHtml(value || '')}" placeholder="America/Chicago"><datalist id="${listId}">${zones.map(zone=>`<option value="${escapeHtml(zone)}">`).join('')}</datalist>`; }
    if (def.type === 'select') return `<span class="fm-cf-select-wrap"><select ${String(attrs)}><option value="">${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_fe069e3d7b9c51","Select…") ?? "Select…")}</option>${String(def.options.map((option) => `<option value="${escapeHtml(option.value)}"${cleanText(value) === option.value ? ' selected' : ''}>${escapeHtml(option.label)}</option>`).join(''))}</select><i class="fas fa-chevron-down fm-cf-select-chevron" aria-hidden="true"></i></span>`;
    if (def.type === 'radio') return `<div class="fm-cf-options">${def.options.map((option) => `<label class="fm-cf-choice"><input type="radio" name="fm_cf_${escapeHtml(def.id)}" value="${escapeHtml(option.value)}" data-fm-cf-input="${escapeHtml(def.key)}" data-fm-cf-type="radio"${cleanText(value) === option.value ? ' checked' : ''}${def.read_only ? ' disabled' : ''}><span>${escapeHtml(option.label)}</span></label>`).join('')}</div>`;
    if (def.type === 'multiselect') {
      const selected = new Set(Array.isArray(value) ? value.map(cleanText) : []);
      return `<div class="fm-cf-options">${def.options.map((option) => `<label class="fm-cf-choice"><input type="checkbox" value="${escapeHtml(option.value)}" data-fm-cf-input="${escapeHtml(def.key)}" data-fm-cf-type="multiselect"${selected.has(option.value) ? ' checked' : ''}${def.read_only ? ' disabled' : ''}><span>${escapeHtml(option.label)}</span></label>`).join('')}</div>`;
    }
    if (def.type === 'platform_phone') {
      const entries = Array.isArray(value) ? value : [value];
      return entries.filter(Boolean).map(ref => `<input type="tel" class="${escapeHtml(inputClass)}" value="${escapeHtml(ref.phone_number || '')}" disabled aria-label="${escapeHtml(def.label)}"><span class="cf-help">Managed by the phone system</span>`).join('') || '<span class="cf-help">Assigned by the phone system</span>';
    }
    if (def.type === 'multiline') return `<textarea ${attrs}${textBounds}>${escapeHtml(value)}</textarea>`;
    if (['tags', 'list'].includes(def.type)) return `<textarea ${attrs}>${escapeHtml((Array.isArray(value) ? value : []).join(def.type === 'tags' ? ', ' : '\n'))}</textarea>`;
    if (def.type === 'key_value') {
      const entries = Object.entries(objectValue(value));
      const rows = (entries.length ? entries : [['', '']]).map(([key, item]) => `<div class="fm-cf-kv-row"><input class="${String(escapeHtml(inputClass))}" data-fm-cf-kv-key value="${String(escapeHtml(key))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_8cf345002184e5","Name") ?? "Name")}"><input class="${String(escapeHtml(inputClass))}" data-fm-cf-kv-value value="${String(escapeHtml(typeof item === 'object' ? JSON.stringify(item) : item))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_ec6b76d100b0ec","Value") ?? "Value")}"><button type="button" class="fm-cf-kv-remove" data-fm-cf-kv-remove aria-label="${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_a916bae1ac393b","Remove row") ?? "Remove row")}"><i class="fas fa-xmark"></i></button></div>`).join('');
      return `<div class="fm-cf-kv" data-fm-cf-input="${String(escapeHtml(def.key))}" data-fm-cf-type="key_value">${String(rows)}<button type="button" class="fm-cf-kv-add" data-fm-cf-kv-add><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_8e13db264d4c9f"," Add row") ?? " Add row")}</button></div>`;
    }
    if (def.type === 'json') {
      let json = ''; try { json = JSON.stringify(value, null, 2); } catch (_) {}
      return `<textarea ${attrs} spellcheck="false">${escapeHtml(json)}</textarea>`;
    }
    const htmlType = def.type === 'date' ? 'date' : def.type === 'datetime' ? 'datetime-local' : ['integer', 'number', 'currency', 'percentage', 'slider'].includes(def.type) ? (def.type === 'slider' ? 'range' : 'number') : ['email', 'url'].includes(def.type) ? def.type : def.type === 'phone' ? 'tel' : 'text';
    return `<input type="${htmlType}" ${attrs}${['integer', 'number', 'currency', 'percentage', 'slider'].includes(def.type) ? (bounds || ' step="any"') : textBounds} value="${escapeHtml(value)}">`;
  }

  function editorValues(container, entity = {}, entityType = 'project'){
    const values = rawValues(entity, entityType);
    const processed = new Set();
    container?.querySelectorAll?.('[data-fm-cf-input]').forEach((input) => {
      if (input.disabled || input.hasAttribute?.('disabled')) return;
      const key = normalizePath(input.dataset.fmCfInput);
      const type = input.dataset.fmCfType || 'text';
      if (!key || (processed.has(`${key}:${type}`) && !['radio', 'multiselect'].includes(type))) return;
      processed.add(`${key}:${type}`);
      let nextValue;
      if (['object', 'array'].includes(type)) nextValue = structuredValue(input.firstElementChild);
      else if (['boolean', 'toggle'].includes(type)) nextValue = !!input.checked;
      else if (['integer', 'number', 'currency', 'percentage', 'slider'].includes(type)) nextValue = input.value === '' ? '' : Number(input.value);
      else if (type === 'radio') nextValue = container.querySelector(`[data-fm-cf-input="${CSS.escape(key)}"][data-fm-cf-type="radio"]:checked`)?.value || '';
      else if (type === 'multiselect') nextValue = [...container.querySelectorAll(`[data-fm-cf-input="${CSS.escape(key)}"][data-fm-cf-type="multiselect"]:checked`)].map((item) => item.value);
      else if (type === 'tags') nextValue = input.value.split(',').map(cleanText).filter(Boolean);
      else if (type === 'list') nextValue = input.value.split('\n').map(cleanText).filter(Boolean);
      else if (type === 'key_value') nextValue = Object.fromEntries([...input.querySelectorAll('.fm-cf-kv-row')].map((row) => [cleanText(row.querySelector('[data-fm-cf-kv-key]')?.value), cleanText(row.querySelector('[data-fm-cf-kv-value]')?.value)]).filter(([name]) => name));
      else if (type === 'json') {
        try { nextValue = input.value.trim() ? JSON.parse(input.value) : null; input.dataset.jsonInvalid = 'false'; } catch (_) { nextValue = input.value; input.dataset.jsonInvalid = 'true'; }
      } else if (MEDIA_TYPES.includes(type) && input.type === 'hidden') {
        const picked = readMediaInput(input);
        nextValue = input.dataset.many === '1' ? picked : (picked[0] || null);
      } else if (CONTACT_TYPES.includes(type) || MEDIA_TYPES.includes(type)) {
        const picked=(input.multiple?[...input.selectedOptions].map(option=>option.value):[input.value]).filter(Boolean).map(value=>JSON.parse(value));
        nextValue=input.multiple?picked:(picked[0] || null);
      } else if (type === 'department') {
        const picked = [...input.querySelectorAll('[data-dept-id]')].map((chip) => ({ department_id:chip.dataset.deptId }));
        nextValue = input.dataset.many === '1' ? picked : (picked[0] || null);
      } else if (['organization_user', 'resource_group', 'organization_connection', 'assignable_subject'].includes(type)) {
        const selectedOptions = input.multiple ? [...input.selectedOptions].map((option) => option.value).filter(Boolean) : [input.value].filter(Boolean);
        const references = selectedOptions.map((identity) => {
          const separator = identity.indexOf(':');
          const subjectType = identity.slice(0, separator);
          const subjectId = identity.slice(separator + 1);
          const option = [...input.options].find((candidate) => candidate.value === identity);
          return { subject_type:subjectType, subject_id:subjectId, name:cleanText(option?.textContent?.split(' · ')[0]) };
        });
        nextValue = input.multiple ? references : (references[0] || null);
      } else nextValue = input.value;
      Object.assign(values, setValueAtPath(values, key, nextValue));
    });
    return values;
  }

  function applyValues(entity = {}, entityType = 'project', values = {}){

    let merged = deepMerge(rawValues(entity, entityType), values);
    for (const field of definitionsFor(entityType,entity)) { const value = valueAtPath(values,field.path); if (value !== undefined) merged = setValueAtPath(merged,field.path,value); }
    return { ...entity, [VALUE_KEY]:merged, [entityType === 'contact' ? CONTACT_VALUE_KEY : PROJECT_COMPAT_VALUE_KEY]:{ ...merged } };
  }

  function emptyValue(value){
    return value == null || value === '' || (Array.isArray(value) && !value.length) || (value && typeof value === 'object' && !Array.isArray(value) && !Object.keys(value).length);
  }

  function validateEditor(container, entity = {}, entityType = 'project', definitions = null){
    if (!container) return { valid:true, values:rawValues(entity, entityType), errors:[] };
    container.querySelectorAll('.fm-cf-invalid').forEach((element) => element.classList.remove('fm-cf-invalid'));
    container.querySelectorAll('[data-fm-cf-error]').forEach((element) => element.remove());
    const fields = definitions || fieldsFor(entityType, entity, { location:'overview' });
    const values = editorValues(container, entity, entityType);
    const errors = [];
    fields.forEach((definition) => {
      if (definition.type === 'formula' || definition.read_only) return;
      const value = valueAtPath(values, definition.path);
      let message = '';
      const structuredError = container.querySelector(`[data-fm-cf-input="${CSS.escape(definition.key)}"] [data-node-invalid]`);
      if (structuredError) message = structuredError.dataset.nodeInvalid;
      // An unset field is checked by `required` below, not by its shape (GP-567: an empty optional list blocked every save).
      if (!message && ['object', 'array', 'json'].includes(definition.type) && value != null && value !== '') message = schemaError({ ...definition.schema, ...(definition.type !== 'json' ? {type:definition.type} : {}) }, value);
      if (!message && definition.required && (value == null || value === '' || Array.isArray(value) && !value.length)) message = `${definition.label} is required.`;
      else if (definition.type === 'json' && container.querySelector(`[data-fm-cf-input="${CSS.escape(definition.key)}"]`)?.dataset.jsonInvalid === 'true') message = `${definition.label} must be valid JSON.`;
      else if (definition.data_type === 'number' && value !== '') {
        if (definition.type === 'integer' && !Number.isInteger(value)) message = `${definition.label} must be a whole number.`;
        else if (!Number.isFinite(Number(value))) message = `${definition.label} must be a number.`;
        else if (definition.min != null && Number(value) < definition.min) message = `${definition.label} must be at least ${definition.min}.`;
        else if (definition.max != null && Number(value) > definition.max) message = `${definition.label} must be no more than ${definition.max}.`;
      } else if (typeof value === 'string' && value) {
        if (definition.min_length != null && value.length < definition.min_length) message = `${definition.label} is too short.`;
        else if (definition.max_length != null && value.length > definition.max_length) message = `${definition.label} is too long.`;
        else if (definition.pattern) {
          try { if (!new RegExp(definition.pattern).test(value)) message = `${definition.label} does not match the expected format.`; } catch (_) {}
        }
      }
      if (!message && value != null && value !== '') message = schemaError(definition.schema,value,definition.label);
      if (!message && typeof value === 'string' && value && ['date','datetime','timezone','email','phone','url'].includes(definition.type) && !validFormat(definition.type,value)) message = `${definition.label} must be a valid ${definition.type}.`;
      if (!message) { const native = container.querySelector(`[data-fm-cf-input="${CSS.escape(definition.key)}"]`); if (native?.validity && !native.validity.valid) message = native.validationMessage; }
      if (!message) return;
      errors.push({ key:definition.key, message });
      const input = container.querySelector(`[data-fm-cf-input="${CSS.escape(definition.key)}"]`);
      input?.classList?.add('fm-cf-invalid');
      const field = input?.closest?.('.fm-cf-field,.r-group,.fm-contact-field');
      field?.insertAdjacentHTML?.('beforeend', `<span class="fm-cf-error" data-fm-cf-error>${escapeHtml(message)}</span>`);
    });
    return { valid:errors.length === 0, values, errors, first:errors[0] || null };
  }

  function assignmentPolicyForDefinition(definition){
    const def = normalizeDefinition(definition);
    if (Object.keys(def.assignment_policy).length) return def.assignment_policy;
    const subjectTypes = def.type === 'assignable_subject'
      ? ['organization_user', 'resource_group', 'organization_connection']
      : [def.type];
    return { allow_unassigned:def.required !== true, rules:[{ subject_types:subjectTypes }] };
  }

  async function hydrateAssignableDefinitions(definitions, options = {}){
    const references = definitions.filter((definition) => definition.data_type === 'reference');
    if (!references.length) return definitions;
    const orgId = cleanText(options.orgId || currentOrgId());
    const branchId = cleanText(options.branchId || currentBranchId()) || 'default';
    await Promise.all(references.map(async (definition) => {
      if (definition.type === 'department') {
        // The caller may hand the departments in; otherwise the catalog is read once per organization.
        if (Array.isArray(options.departments)) { definition.department_choices = options.departments; return; }
        if (!departmentCaches.has(orgId)) departmentCaches.set(orgId, Promise.resolve(root.PlatformAPI?.workforce?.departments?.(orgId)).then((result) => result?.departments || result?.catalog?.departments || []).catch(() => []));
        definition.department_choices = await departmentCaches.get(orgId);
        return;
      }
      if(CONTACT_TYPES.includes(definition.type) || MEDIA_TYPES.includes(definition.type)){
        try{
          if(CONTACT_TYPES.includes(definition.type)){
            const kind=definition.type==='human_contact'?'human':definition.type==='org_contact'?'org':'either';
            const result=await root.PlatformAPI.contacts.options(orgId,kind);
            definition.reference_choices=(result.contacts || []).map(contact=>({label:contact.name,reference:{contact_id:contact.contact_id}}));
          }else{
            const entity=options.entity || {},id=cleanText(entity.id || entity.contact_id);
            let result;
            if(options.entityType==='contact' && id)result=await root.PlatformAPI.contacts.media(orgId,id);
            else if(options.entityType==='project' && id)result=await root.PlatformAPI.media.list(orgId,{project_id:id});
            else if(options.entityType==='user' && id){result=await root.PlatformAPI.media.list(orgId);result={media:(result.media || []).filter(media=>media.owner?.type==='user' && media.owner?.id===id)};}
            else result={media:[]};
            const trashed = new Set((Array.isArray(entity.photos)?entity.photos:[]).filter(p=>p.in_trash || p.trashed_at || p.deleted_at || p.metadata?.in_trash || p.metadata?.trashed_at || p.metadata?.deleted_at).map(p=>cleanText(p.media_id || p.mediaId || p.id)));
            definition.reference_choices=(result.media || []).filter(media=>!trashed.has(cleanText(media.id))).filter(media=>definition.type==='media' || cleanText(media.content_type).startsWith(definition.type==='photo'?'image/':'video/')).map(media=>({label:media.file_name,reference:{media_id:media.id},content_type:cleanText(media.content_type)}));
          }
        }catch(error){definition.reference_error=error.message || 'References are unavailable.';definition.reference_choices=[];}
        return;
      }
      const policy = assignmentPolicyForDefinition(definition);
      const key = `${orgId}:${branchId}:${JSON.stringify(policy)}`;
      let subjects = assignableCaches.get(key);
      if (!subjects && root.PlatformAPI?.workforce?.resolveAssignableSubjects && orgId) {
        // Editors that render at the same time share one request per policy.
        if (!assignableLoading.has(key)) assignableLoading.set(key, root.PlatformAPI.workforce.resolveAssignableSubjects(orgId, branchId, policy, {
          scope_template_id:cleanText(definition.sources?.[0]?.scope_template_id)
        }).catch(() => ({ subjects:[] })).then((result) => {
          // Shared by every definition with this policy, not copied: readers only list and look up subjects.
          const list = Array.isArray(result?.subjects) ? result.subjects : [];
          assignableCaches.set(key, list);
          assignableLoading.delete(key);
          return list;
        }));
        subjects = await assignableLoading.get(key);
      }
      definition.assignable_subjects = subjects || EMPTY_FIELDS;
    }));
    return definitions;
  }

  function wireContactPickers(container){
    container.querySelectorAll('[data-contact-picker]').forEach(picker=>{
      const select=picker.querySelector('select'),search=picker.querySelector('[data-contact-search]'),results=picker.querySelector('[data-contact-results]'),chosen=picker.querySelector('[data-contact-selected]');
      const update=()=>{
        chosen.innerHTML=[...select.selectedOptions].filter(option=>option.value).map(option=>`<button type="button" style="display:inline-flex;align-items:center;gap:8px;padding:6px 9px;border:1px solid #e4e7ec;border-radius:8px;background:#f8fafc;color:#344054;font:inherit;cursor:pointer" data-remove-reference="${escapeHtml(option.value)}"${select.disabled?' disabled':''}>${escapeHtml(option.textContent)} <span aria-hidden="true">×</span></button>`).join('');
        chosen.querySelectorAll('button').forEach(button=>button.onclick=()=>{for(const option of select.options)if(option.value===button.dataset.removeReference)option.selected=false;select.dispatchEvent(new Event('change',{bubbles:true}));update();});
      };
      const show=()=>{
        const query=search.value.trim().toLowerCase();results.hidden=false;
        const matches=[...select.options].filter(option=>option.value && !option.selected && option.textContent.toLowerCase().includes(query)).slice(0,20);
        results.innerHTML=matches.length?matches.map(option=>`<button type="button" data-reference="${escapeHtml(option.value)}" style="display:block;width:100%;padding:10px 12px;border:0;background:transparent;text-align:left;font:inherit;cursor:pointer">${escapeHtml(option.textContent)}</button>`).join(''):'<div style="padding:10px;color:#667085">No matching contacts</div>';
        results.querySelectorAll('button').forEach(button=>button.onclick=()=>{if(!select.multiple)select.value=button.dataset.reference;else for(const option of select.options)if(option.value===button.dataset.reference)option.selected=true;search.value='';results.hidden=true;select.dispatchEvent(new Event('change',{bubbles:true}));update();});
      };
      search.addEventListener('input',event=>{event.stopPropagation();show();});search.addEventListener('focus',show);search.addEventListener('keydown',event=>{if(event.key==='Escape')results.hidden=true;if(event.key==='Enter'){event.preventDefault();results.querySelector('button')?.click();}});
      picker.addEventListener('focusout',()=>setTimeout(()=>{if(!picker.contains(document.activeElement))results.hidden=true;},0));update();
    });
  }
  async function renderEditor(container, entity = {}, entityType = 'project', options = {}){
    if (!container) return null;
    injectEditorCss();
    const location = cleanText(options.location || 'overview');
    if (!caches.has(cacheKey(options.orgId, options.branchId))) {
      container.innerHTML = options.flat === true ? '' : `<div class="fm-cf-panel"><div class="fm-cf-empty">${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_b7b7212c084051","Loading custom fields…") ?? "Loading custom fields…")}</div></div>`;
      await load(options).catch((error) => {
        container.innerHTML = options.flat === true ? '' : `<div class="fm-cf-panel"><div class="fm-cf-empty">${escapeHtml(error?.message || 'Custom fields are unavailable.')}</div></div>`;
      });
    }
    const definitions = fieldsFor(entityType, entity, { ...options, location }).filter(def=>!(options.excludePaths || []).includes(def.path));
    if(definitions.some(f=>f.calculation) && root.PlatformAPI?.publication){
      const orgId=options.orgId || currentOrgId(),projectId=String(entity.project_id || entity.id || '');
      const target={scope:entityType==='project'?'project':'organization',organizationId:orgId,...(entityType==='project'?{projectId}:{id:entity.id})};
      const resolved=new Map();
      for(const field of definitions.filter(f=>f.calculation)){
        try { const result=await root.PlatformAPI.publication.read(orgId,{provider:'custom-fields-'+entityType,export:'values',target,args:{field:field.path},path:'/'+field.path.split('.').map(v=>v.replace(/~/g,'~0').replace(/\//g,'~1')).join('/')});if(result.status==='ready')resolved.set(field.path,result.value); }catch(_){}
      }
      calculatedFieldValues.set(entity,resolved);
    }
    await hydrateAssignableDefinitions(definitions, {...options,entity,entityType});
    if (!definitions.length) {
      container.innerHTML = options.hideWhenEmpty === false ? `<div class="fm-cf-panel"><div class="fm-cf-empty">${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_a1bfa740917210","No custom fields apply here.") ?? "No custom fields apply here.")}</div></div>` : '';
      return { entity, definitions:[] };
    }
    const values = rawValues(entity, entityType);
    // Media tiles open the project picker; the caller may hand it an upload path.
    container.__fmCfMediaOptions = { projectId:cleanText(entity.platform_project_id || entity.project_id || entity.id), uploadMedia:options.uploadMedia };
    const fieldHtml = (definition) => {
      const value = valueFor(definition, entity, definitions);
      const fieldClass = cleanText(options.fieldClass) || 'fm-cf-field';
      const description = cleanText(definition.description);
      const help = description ? `<span class="fm-cf-help-tip" tabindex="0" role="img" aria-label="${((v0) => globalThis.PlatformLanguage?.htmlText("custom-fields","m_05919cc51cd244",`About ${v0}`,{v0}) ?? `About ${v0}`)(escapeHtml(definition.label))}" data-fm-tooltip="${String(escapeHtml(description))}"><i class="fas fa-circle-info" aria-hidden="true"></i></span>` : '';
      return `<div class="${escapeHtml(fieldClass)}${definition.layout === 'full' ? ' wide' : ''}" data-layout="${escapeHtml(definition.layout)}" data-custom-field-path="${escapeHtml(definition.path)}"><label class="fm-cf-label"><span>${escapeHtml(definition.label)}${definition.required ? ' <em>*</em>' : ''}</span>${help}</label>${inputHtml(definition, value, options)}</div>`;
    };
    const schema = projectSchema(entity);
    const groupedPaths = new Set(definitions.map((definition) => definition.group_path).filter(Boolean));
    const groups = schema.groups.filter((group) => groupedPaths.has(group.path));
    groupedPaths.forEach((path) => {
      if (!groups.some((group) => group.path === path)) groups.push({ path, label:path.split('.').pop().replace(/[_-]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase()), collapsed_by_default:!(entityType==='contact' && path==='relationships'), order:0 });
    });
    const groupedFields = new Set();
    const groupHtml = groups.sort((a, b) => Number(a.order || 0) - Number(b.order || 0)).map((group) => {
      const children = definitions.filter((definition) => definition.group_path === group.path);
      children.forEach((definition) => groupedFields.add(definition.path));
      const sourceTip = group.sources?.length ? `<span class="fm-cf-help-tip fm-cf-source-tip" tabindex="0" role="img" aria-label="${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_c580f7786ef337","Scope-provided fields") ?? "Scope-provided fields")}" data-fm-tooltip="These fields are provided by the active project scope."><i class="fas fa-circle-info" aria-hidden="true"></i></span>` : '';
      return `<details class="fm-cf-group" data-custom-field-group="${escapeHtml(group.path)}"${group.collapsed_by_default === false ? ' open' : ''}><summary>${group.icon ? `<i class="fas ${escapeHtml(group.icon)}"></i>` : '<i class="fas fa-user-group"></i>'}<span class="fm-cf-group-title">${escapeHtml(group.label)}</span>${sourceTip}<i class="fas fa-chevron-down fm-cf-group-chevron" aria-hidden="true"></i></summary><div class="fm-cf-group-fields">${children.map(fieldHtml).join('')}</div></details>`;
    }).join('');
    const fieldsHtml = definitions.filter((definition) => !groupedFields.has(definition.path)).map(fieldHtml).join('');
    container.innerHTML = options.flat === true ? `<div class="fm-cf-flat">${groupHtml}${fieldsHtml}</div>` : `<section class="fm-cf-panel">
      <div class="fm-cf-panel-head"><div><strong>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_2d1233007f5250","Custom fields") ?? "Custom fields")}</strong><span>${String(entityType === 'organization' ? 'Organization-wide information' : entityType === 'user' ? 'Additional user information' : entityType === 'contact' ? 'Contact-specific information' : 'Project-specific information and formula variables')}</span></div></div>
      <div class="fm-cf-grid">${String(groupHtml)}${String(fieldsHtml)}</div>
      ${String(options.showSave === false ? '' : `<div><button type="button" class="fm-cf-save" data-fm-cf-save>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_afe31578587330","Save custom fields") ?? "Save custom fields")}</button> <span class="fm-cf-status" data-fm-cf-status></span></div>`)}
    </section>`;
    container.querySelectorAll('.fm-cf-help-tip').forEach((tip) => tip.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
    }));
    container.querySelectorAll('[data-fm-cf-kv-add]').forEach((button) => button.addEventListener('click', () => {
      button.insertAdjacentHTML('beforebegin', `<div class="fm-cf-kv-row"><input class="${String(escapeHtml(cleanText(options.inputClass) || 'fm-cf-input'))}" data-fm-cf-kv-key placeholder="${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_8cf345002184e5","Name") ?? "Name")}"><input class="${String(escapeHtml(cleanText(options.inputClass) || 'fm-cf-input'))}" data-fm-cf-kv-value placeholder="${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_ec6b76d100b0ec","Value") ?? "Value")}"><button type="button" class="fm-cf-kv-remove" data-fm-cf-kv-remove aria-label="${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_a916bae1ac393b","Remove row") ?? "Remove row")}"><i class="fas fa-xmark"></i></button></div>`);
      button.closest('.fm-cf-kv')?.dispatchEvent?.(new Event('change', { bubbles:true }));
    }));
    if (container.dataset.fmCfEvents !== '1') {
      container.dataset.fmCfEvents = '1';
      container.addEventListener('click', (event) => {
        const remove = event.target.closest?.('[data-fm-cf-kv-remove]');
        if (remove && container.contains(remove)) {
          const wrapper = remove.closest('.fm-cf-kv');
          remove.closest('.fm-cf-kv-row')?.remove();
          wrapper?.dispatchEvent?.(new Event('change', { bubbles:true }));
        }
      });
      container.addEventListener('input', (event) => {
        const wrapper = event.target.closest?.('.fm-cf-kv[data-fm-cf-input]');
        if (wrapper && event.target !== wrapper) wrapper.dispatchEvent(new Event('change', { bubbles:true }));
      });
    }
    wireContactPickers(container);
    wireStructured(container);
    const saveButton = container.querySelector('[data-fm-cf-save]');
    saveButton?.addEventListener('click', async () => {
      const validation = validateEditor(container, entity, entityType, definitions);
      const status = container.querySelector('[data-fm-cf-status]');
      if (!validation.valid) {
        if (status) status.textContent = validation.first.message;
        container.querySelector(`[data-fm-cf-input="${CSS.escape(validation.first.key)}"]`)?.focus?.();
        return;
      }
      const next = applyValues(entity, entityType, validation.values);
      saveButton.disabled = true;
      if (status) status.textContent = (globalThis.PlatformLanguage?.text("custom-fields","m_ea600c018fb36c","Saving…") ?? "Saving…");
      try {
        if (typeof options.onSave === 'function') await options.onSave(next);
        else if (entityType === 'project' && root.Portal?.ProjectStore?.saveRemote) await root.Portal.ProjectStore.saveRemote(next);
        entity = next;
        if (status) status.textContent = (globalThis.PlatformLanguage?.text("custom-fields","m_47bbabb50774cf","Saved.") ?? "Saved.");
        root.dispatchEvent(new CustomEvent('fm:custom-fields:values-updated', { detail:{ entityType, entity:next, values:rawValues(next, entityType) } }));
      } catch (error) {
        if (status) status.textContent = error?.message || 'Could not save custom fields.';
      } finally { saveButton.disabled = false; }
    });
    return { entity, definitions, values };
  }

  function scopeEntries(entity = {}, options = {}){
    const definitions = fieldsFor('project', entity, { ...options, location:'scope' });
    return definitions.map((definition) => ({
      key:definition.key,
      label:definition.label,
      value:valueFor(definition, entity, definitions),
      display:formatValue(definition, valueFor(definition, entity, definitions)),
      definition
    }));
  }

  function injectSettingsCss(){
    if (document.getElementById('fm-custom-field-settings-css')) return;
    const style = document.createElement('style');
    style.id = 'fm-custom-field-settings-css';
    style.textContent = `
      .cf-settings{display:grid;gap:14px}.cf-settings-head{display:grid;gap:10px;min-width:0}.cf-settings-head>div:first-child{min-width:0}.cf-settings-head h3{margin:0;font-size:18px}.cf-settings-head p{margin:5px 0 0;color:#667085;font-size:12px;font-weight:800;line-height:1.45}.cf-adds{display:flex;gap:7px;flex-wrap:wrap}.cf-btn{border:1px solid #d0d5dd;border-radius:9px;background:#fff;color:#344054;min-height:36px;padding:0 11px;font-family:inherit;font-size:13px;font-weight:600;line-height:1.2;cursor:pointer}.cf-btn.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}.cf-btn.danger{color:#b42318}.cf-layout{display:grid;grid-template-columns:minmax(250px,.7fr) minmax(420px,1.3fr);gap:12px;align-items:start}.cf-list,.cf-editor{border:1px solid #e4e7ec;border-radius:12px;background:#fff;overflow:hidden}.cf-list{display:grid}.cf-card{border:0;border-bottom:1px solid #eaecf0;background:#fff;padding:12px;text-align:left;cursor:pointer;display:grid;gap:4px}.cf-card:last-child{border-bottom:0}.cf-card.active{background:rgba(var(--primary-rgb,217,48,37),.06);box-shadow:inset 3px 0 var(--primary,#d93025)}.cf-card strong{font-size:13px;color:#101828}.cf-card span{font-size:10px;font-weight:900;color:#667085;text-transform:uppercase}.cf-editor{padding:14px;display:grid;gap:12px}.cf-form-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.cf-row{display:grid;gap:5px}.cf-row.wide{grid-column:1/-1}.cf-row>label{font-size:11px;font-weight:1000;color:#475467}.cf-in{width:100%;box-sizing:border-box;border:1px solid #d0d5dd;border-radius:9px;min-height:38px;padding:8px 10px;font-family:inherit;font-size:13px;font-weight:400;line-height:1.4}.cf-toggles{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.cf-toggle{border:1px solid #e4e7ec;border-radius:9px;padding:9px;display:flex;align-items:flex-start;gap:8px;font-size:11px;font-weight:850;color:#344054}.cf-help{font-size:11px;font-weight:800;color:#667085;line-height:1.4}.cf-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.cf-empty{padding:22px;color:#667085;font-size:12px;font-weight:850;text-align:center}.cf-badge{display:inline-flex;width:max-content;border-radius:999px;background:#f2f4f7;padding:4px 7px;font-size:9px!important}.cf-badge.project{background:#eef2ff;color:#3730a3}.cf-badge.contact{background:#ecfdf3;color:#047857}
      .cf-row[hidden],.cf-toggle[hidden],.cf-section[hidden]{display:none!important}
      .cf-settings{--cf-ink:#182230;--cf-muted:#667085;--cf-line:#e4e7ec}.cf-settings-head{border:1px solid var(--cf-line);border-radius:16px;padding:18px;background:linear-gradient(135deg,#fff 0%,#f8fafc 100%);grid-template-columns:minmax(0,1fr) auto;align-items:center}.cf-settings-head h3{font-size:22px;color:var(--cf-ink);letter-spacing:-.02em}.cf-settings-head p{max-width:700px}.cf-kicker{color:var(--primary,#d93025);font-size:10px;font-weight:1000;letter-spacing:.09em;text-transform:uppercase;margin-bottom:5px}.cf-adds .cf-btn{box-shadow:0 1px 2px #10182812}.cf-layout{grid-template-columns:minmax(260px,.72fr) minmax(520px,1.55fr);gap:16px}.cf-list-shell{border:1px solid var(--cf-line);border-radius:14px;background:#fff;overflow:hidden;position:sticky;top:12px}.cf-list-title{display:flex;align-items:center;justify-content:space-between;padding:13px 14px;border-bottom:1px solid var(--cf-line);font-size:11px;font-weight:1000;color:var(--cf-muted)}.cf-list{border:0;border-radius:0;max-height:680px;overflow:auto}.cf-card{grid-template-columns:34px minmax(0,1fr);column-gap:9px;padding:11px 12px;align-items:center}.cf-card-icon{grid-row:1/4;width:32px;height:32px;border-radius:9px;background:#f2f4f7;display:grid;place-items:center;color:#475467;font-size:12px}.cf-card.active .cf-card-icon{background:rgba(var(--primary-rgb,217,48,37),.12);color:var(--primary,#d93025)}.cf-card strong,.cf-card span{grid-column:2}.cf-card strong{font-size:12px}.cf-card-meta{text-transform:none!important}.cf-editor{padding:0;border-radius:14px}.cf-editor-head{padding:16px 18px;border-bottom:1px solid var(--cf-line);display:flex;align-items:flex-start;justify-content:space-between;gap:14px}.cf-editor-head h4{margin:0;font-size:16px;color:var(--cf-ink)}.cf-editor-head p{margin:4px 0 0;font-size:11px;font-weight:750;color:var(--cf-muted)}.cf-editor-body{padding:16px 18px;display:grid;gap:16px}.cf-section{display:grid;gap:10px}.cf-section-title{display:flex;align-items:center;gap:8px;color:#344054;font-size:11px;font-weight:1000}.cf-section-title i{width:24px;height:24px;border-radius:7px;background:#f2f4f7;display:grid;place-items:center;color:#667085}.cf-type-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px}.cf-type-choice{position:relative}.cf-type-choice input{position:absolute;opacity:0}.cf-type-choice span{height:100%;box-sizing:border-box;border:1px solid var(--cf-line);border-radius:10px;padding:9px;display:grid;grid-template-columns:22px 1fr;gap:2px 7px;align-items:center;cursor:pointer;background:#fff}.cf-type-choice i{grid-row:1/3;color:#667085}.cf-type-choice strong{font-size:10px;color:#344054}.cf-type-choice small{font-size:9px;line-height:1.25;color:#98a2b3}.cf-type-choice input:checked+span{border-color:var(--primary,#d93025);background:rgba(var(--primary-rgb,217,48,37),.05);box-shadow:0 0 0 2px rgba(var(--primary-rgb,217,48,37),.07)}.cf-type-choice input:checked+span i,.cf-type-choice input:checked+span strong{color:var(--primary,#d93025)}.cf-preview{border:1px dashed #cfd4dc;border-radius:12px;padding:13px;background:#f8fafc}.cf-preview-label{font-size:9px;font-weight:1000;color:#98a2b3;text-transform:uppercase;letter-spacing:.06em;margin-bottom:8px}.cf-preview .fm-cf-field{max-width:520px}.cf-advanced{border:1px solid var(--cf-line);border-radius:11px;overflow:hidden}.cf-advanced summary{cursor:pointer;list-style:none;padding:11px 12px;font-size:11px;font-weight:1000;color:#475467;display:flex;align-items:center;justify-content:space-between}.cf-advanced summary::-webkit-details-marker{display:none}.cf-advanced-body{padding:0 12px 12px}.cf-actions{position:sticky;bottom:0;background:#fff;border-top:1px solid var(--cf-line);padding:12px 18px;z-index:2}.cf-toggle{background:#fff;transition:.15s}.cf-toggle:has(>input:checked){border-color:rgba(var(--primary-rgb,217,48,37),.28);background:rgba(var(--primary-rgb,217,48,37),.035)}.cf-empty-state{padding:48px 24px;text-align:center}.cf-empty-state i{width:48px;height:48px;border-radius:14px;background:#f2f4f7;display:grid;place-items:center;margin:0 auto 12px;color:#667085}.cf-empty-state strong{display:block;color:#344054;font-size:14px}.cf-empty-state span{display:block;color:#98a2b3;font-size:11px;margin-top:5px}
      .cf-choice-builder{display:grid;gap:8px}.cf-choice-head{display:grid;grid-template-columns:26px minmax(0,1fr) minmax(110px,.65fr) 34px;gap:7px;padding:0 2px;color:#667085;font-size:9px;font-weight:1000;text-transform:uppercase;letter-spacing:.05em}.cf-choice-row{display:grid;grid-template-columns:26px minmax(0,1fr) minmax(110px,.65fr) 34px;gap:7px;align-items:center;border:1px solid var(--cf-line);border-radius:11px;padding:8px;background:#fff}.cf-choice-grip{color:#98a2b3;text-align:center}.cf-choice-row .cf-in{min-height:34px;padding:6px 8px}.cf-choice-remove{width:32px;height:32px;border:0;border-radius:8px;background:#fff1f0;color:#b42318;cursor:pointer}.cf-choice-add{justify-self:start}.cf-choice-empty{border:1px dashed #d0d5dd;border-radius:11px;padding:15px;text-align:center;color:#98a2b3;font-size:11px;font-weight:850}
      @media(max-width:1180px){.cf-layout{grid-template-columns:1fr}.cf-form-grid,.cf-toggles{grid-template-columns:1fr}.cf-row.wide{grid-column:auto}}
      @media(max-width:760px){.cf-settings-head{grid-template-columns:1fr}.cf-type-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.cf-editor-head{padding:14px}.cf-editor-body{padding:14px}.cf-actions{padding:12px 14px}.cf-choice-head{display:none}.cf-choice-row{grid-template-columns:20px minmax(0,1fr) 32px}.cf-choice-row [data-cf-option-value]{grid-column:2}.cf-choice-remove{grid-column:3;grid-row:1/3}}
    `;
    style.textContent += `
      .cf-settings{gap:16px;max-width:1160px;margin:0 auto;padding:4px;color:#182230;font-size:14px}
      .cf-settings .cf-settings-head{display:flex;justify-content:space-between;gap:20px;padding:0;border:0;border-radius:0;background:none}
      .cf-settings .cf-settings-head h3{font-size:20px;font-weight:650;line-height:1.3}.cf-settings .cf-settings-head p{font-size:13px;font-weight:400;margin-top:6px}
      .cf-settings .cf-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:36px;min-height:36px;min-width:0;width:auto;flex:none;padding:0 12px;border-radius:8px;font-family:inherit;font-size:13px;font-weight:600;line-height:1;white-space:nowrap;box-shadow:none}
      .cf-settings button:focus-visible,.cf-settings input:focus-visible,.cf-settings select:focus-visible{outline:2px solid #d93025;outline-offset:3px}
      .cf-scope-bar{display:flex;flex-wrap:wrap;gap:0 20px;border-bottom:1px solid #e4e7ec}.cf-settings .cf-scope-tab{display:flex;align-items:center;gap:8px;height:42px;padding:0 2px;border:0;border-bottom:2px solid transparent;border-radius:0;background:none;color:#667085;font:inherit;font-size:13px;font-weight:500;cursor:pointer}.cf-settings .cf-scope-tab[aria-selected=true]{border-bottom-color:var(--primary,#d93025);color:#182230;font-weight:600}.cf-scope-tab span{font-size:11px;padding:2px 6px;background:#f2f4f7;border-radius:5px;color:#667085}.cf-scope-description{margin:0;font-size:13px;color:#667085;line-height:1.5}
      .cf-settings .cf-layout{grid-template-columns:260px minmax(0,1fr);gap:20px}.cf-settings .cf-layout.is-empty{grid-template-columns:1fr}.cf-layout.is-empty .cf-list-shell{display:none}.cf-settings .cf-detail{display:grid;gap:16px;min-width:0}.cf-settings .cf-list-shell{border-radius:10px}.cf-settings .cf-list-title{font-size:12px;font-weight:600;padding:12px}.cf-settings .cf-card{width:100%;font-family:inherit}.cf-settings .cf-card .cf-badge{display:none}.cf-settings .cf-card-icon{grid-column:1;grid-row:1/3}.cf-settings .cf-card strong{grid-row:1;font-size:13px;font-weight:600}.cf-settings .cf-card-meta{grid-row:2;font-size:12px;font-weight:400}.cf-settings .cf-empty-state{padding:28px 18px}.cf-settings .cf-empty-state i{display:none}.cf-settings .cf-empty-state strong{font-size:14px;font-weight:600}.cf-settings .cf-empty-state span{font-size:13px;color:#667085;line-height:1.5}.cf-settings .cf-editor-head{padding:14px 16px}.cf-settings .cf-editor-head p{font-size:12px;font-weight:400}.cf-settings .cf-editor-body{padding:16px;gap:20px}.cf-settings .cf-section-title{font-size:13px;font-weight:600}.cf-settings .cf-section-title i{display:none}.cf-settings .cf-row>label{font-size:12px;font-weight:500}.cf-settings .cf-help{font-size:12px;font-weight:400}.cf-settings .cf-toggle{font-size:12px;font-weight:400;line-height:1.5}.cf-settings .cf-toggle strong{font-weight:500}.cf-settings .cf-in{font-family:inherit;font-size:13px;font-weight:400}.cf-settings .cf-actions{position:static;padding:12px 16px}.cf-settings .cf-value-card{border:1px solid #e4e7ec;border-radius:10px;padding:16px}.cf-definition{border:1px solid #e4e7ec;border-radius:10px;overflow:hidden}.cf-definition>summary{padding:14px 16px;cursor:pointer;font-weight:600;font-size:13px}.cf-definition>summary span{font-weight:400;color:#667085;margin-left:10px}.cf-definition .cf-editor{border:0;border-top:1px solid #e4e7ec;border-radius:0}.cf-value-title{font-size:14px;font-weight:600;margin-bottom:12px}.cf-settings .cf-value-card .fm-cf-panel{padding:0;border:0;box-shadow:none;background:none}.cf-settings .cf-value-card .fm-cf-grid{grid-template-columns:1fr}.cf-settings .cf-value-card .fm-cf-field{grid-column:1/-1}.cf-settings .cf-value-card input,.cf-settings .cf-value-card textarea,.cf-settings .cf-value-card select{font-family:inherit;font-size:14px;font-weight:400}.cf-settings [hidden]{display:none!important}
      @media(max-width:760px){.cf-settings .cf-layout{grid-template-columns:1fr}.cf-settings .cf-list-shell{position:static}.cf-settings .cf-list{max-height:220px}.cf-settings .cf-settings-head{align-items:flex-start}.cf-settings .cf-settings-head h3{font-size:18px}.cf-settings .cf-form-grid,.cf-settings .cf-toggles{grid-template-columns:1fr}.cf-scope-bar{gap:0 16px}}
`;
    document.head.appendChild(style);
  }

  async function mountSettings(container, options = {}){
    if (!container) return;
    injectSettingsCss();
    injectEditorCss();
    container.innerHTML = `<div class="cf-settings" data-settings-autosave="off"><div class="cf-empty">${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_b7b7212c084051","Loading custom fields…") ?? "Loading custom fields…")}</div></div>`;
    let settings;
    try { settings = await load(options); }
    catch (error) { container.innerHTML = `<div class="cf-empty">${escapeHtml(error?.message || 'Custom fields are unavailable.')}</div>`; return; }
    let fields = settings.fields;
    let scope = options.entity || 'project';
    let selectedId = fields.find(f => f.entity === scope)?.id || '';
    const drafts = new Set();

    const render = () => {
      const visible = fields.filter(field => field.entity === scope);
      const selected = fields.find((field) => field.id === selectedId) || null;
      const selectedType = selected ? TYPE_BY_VALUE.get(selected.type) : null;
      const optionTypes = new Set(['select', 'radio', 'multiselect']);
      const numericTypes = new Set(['integer', 'number', 'currency', 'percentage', 'slider']);
      container.innerHTML = `<div class="cf-settings" data-settings-autosave="off">
        <div class="cf-settings-head"><div><h3>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_2d1233007f5250","Custom fields") ?? "Custom fields")}</h3><p>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_de761ed0e7c3f1","Manage the information saved for your organization, projects, contacts, and users.") ?? "Manage the information saved for your organization, projects, contacts, and users.")}</p></div><button type="button" class="cf-btn primary" data-cf-add="${scope}"><span aria-hidden="true">+</span>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_d20af8e8ec43c2"," Add field") ?? " Add field")}</button></div>
        <div class="cf-scope-bar" role="tablist" aria-label="${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_c201cfcf3ec944","Field scope") ?? "Field scope")}">${[['project','Projects'],['contact','Contacts'],['user','Users'],['organization','Organization']].map(([id,label]) => `<button type="button" role="tab" aria-selected="${scope === id}" class="cf-scope-tab" data-cf-scope="${id}">${label}<span>${fields.filter(f => f.entity === id).length}</span></button>`).join('')}</div>
        <p class="cf-scope-description">${scope === 'organization' ? 'Shared company information. Add a field, then enter its value here.' : `Define the fields people fill in on individual ${scope === 'project' ? 'projects' : scope === 'user' ? 'users' : 'contacts'}.`}</p>
        <div class="cf-layout${visible.length ? '' : ' is-empty'}"><aside class="cf-list-shell"><div class="cf-list-title"><span>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_b6878598aff8e0","Your fields") ?? "Your fields")}</span><span>${String(visible.length)}</span></div><div class="cf-list">${String(visible.length ? visible.map((field) => {
          const type = TYPE_BY_VALUE.get(field.type) || TYPE_BY_VALUE.get('text');
          return `<button type="button" class="cf-card${field.id === selectedId ? ' active' : ''}" data-cf-select="${escapeHtml(field.id)}"><span class="cf-card-icon"><i class="fas ${escapeHtml(type.icon)}"></i></span><span class="cf-badge ${field.entity}">${escapeHtml(field.entity)}</span><strong>${escapeHtml(field.label)}</strong><span class="cf-card-meta">${escapeHtml(type.label)}${field.enabled ? '' : ' · Paused'}</span></button>`;
        }).join('') : `<div class="cf-empty-state"><i class="fas fa-wand-magic-sparkles"></i><strong>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_760d07fa7dc65f","No fields yet") ?? "No fields yet")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_3518958e29f544","Use Add field to create your first field.") ?? "Use Add field to create your first field.")}</span></div>`)}</div></aside>
        <div class="cf-detail">${selected?.entity === 'organization' ? `<section class="cf-value-card"><div class="cf-value-title">${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_9a288b62f4362e","Current value") ?? "Current value")}</div><div data-cf-value-host></div></section>` : ''}${String(selected ? `${selected.entity === 'organization' ? `<details class="cf-definition"${drafts.has(selectedId) ? ' open' : ''}><summary>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_a98c12675bc2ba","Field settings ") ?? "Field settings ")}<span>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_034318a364da0f","Name, type, and validation") ?? "Name, type, and validation")}</span></summary>` : ''}<form class="cf-editor" data-cf-editor>
          <div class="cf-editor-head"><div><h4>${escapeHtml(selected.label)}</h4><p>${escapeHtml(selectedType.hint)}</p></div><span class="cf-badge ${selected.entity}">${escapeHtml(selected.entity)}</span></div>
          <div class="cf-editor-body">
            <section class="cf-section"><div class="cf-section-title"><i class="fas fa-pen"></i>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_f070f5aa3901f5"," What should people see?") ?? " What should people see?")}</div><div class="cf-form-grid">
              <div class="cf-row"><label>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_e41c9b6634e3aa","Field name") ?? "Field name")}</label><input class="cf-in" name="label" value="${escapeHtml(selected.label)}" placeholder="${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_8e1fd88e019325","Example: Roof material") ?? "Example: Roof material")}" required></div>
              <div class="cf-row"><label>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_30d69f0bb84476","Used on") ?? "Used on")}</label><select class="cf-in" name="entity"><option value="project"${selected.entity === 'project' ? ' selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_19156e80fc8a6e","Projects") ?? "Projects")}</option><option value="organization"${selected.entity === 'organization' ? ' selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_84b7f792c9d048","Organization") ?? "Organization")}</option><option value="user"${selected.entity === 'user' ? ' selected' : ''}>Users</option><option value="contact"${selected.entity === 'contact' ? ' selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_6fe082da60f3b0","Contacts") ?? "Contacts")}</option></select></div>
              <div class="cf-row wide"><label>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_67b299ee8d0d62","Helpful description ") ?? "Helpful description ")}<span class="cf-help">${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_82710819dd8da8","(optional)") ?? "(optional)")}</span></label><input class="cf-in" name="description" value="${escapeHtml(selected.description)}" placeholder="${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_ccd3ead388103e","Explain what to enter or why it matters") ?? "Explain what to enter or why it matters")}"></div>
              <div class="cf-row wide"><label>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_f0ebd864567d9e","Placeholder or toggle wording ") ?? "Placeholder or toggle wording ")}<span class="cf-help">${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_82710819dd8da8","(optional)") ?? "(optional)")}</span></label><input class="cf-in" name="placeholder" value="${escapeHtml(selected.placeholder)}" placeholder="${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_5a60afabbd0833","Example answer or short instruction") ?? "Example answer or short instruction")}"></div>
            </div></section>
            <section class="cf-section"><div class="cf-section-title"><i class="fas fa-shapes"></i>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_817b5495dbf621"," How should people answer?") ?? " How should people answer?")}</div><select class="cf-in" name="type"${selected.type === 'platform_phone' ? ' disabled' : ''} aria-label="${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_d71bdb1b5e587a","Field type") ?? "Field type")}">${TYPE_CATALOG.filter(type => !type.managed || selected.type === type.value).map(type => `<option value="${escapeHtml(type.value)}"${selected.type === type.value ? ' selected' : ''}>${escapeHtml(type.label)}</option>`).join('')}</select></section>
            <section class="cf-section" data-cf-options-row${optionTypes.has(selected.type) ? '' : ' hidden'}><div class="cf-section-title"><i class="fas fa-list"></i>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_c77ecb33d21e44"," Choices") ?? " Choices")}</div><div class="cf-choice-builder"><div class="cf-choice-head"><span></span><span>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_12f838600d730e","Choice shown to people") ?? "Choice shown to people")}</span><span>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_2c078b4e5e3896","Saved value ") ?? "Saved value ")}<em>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_82710819dd8da8","(optional)") ?? "(optional)")}</em></span><span></span></div><div data-cf-option-list>${selected.options.length ? selected.options.map((option) => `<div class="cf-choice-row" data-cf-option-row><span class="cf-choice-grip"><i class="fas fa-grip-vertical"></i></span><input class="cf-in" data-cf-option-label value="${escapeHtml(option.label)}" placeholder="${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_13ecdbd26d94c0","Choice name") ?? "Choice name")}"><input class="cf-in" data-cf-option-value value="${option.label === option.value ? '' : escapeHtml(option.value)}" placeholder="${escapeHtml(slug(option.label, 'saved_value'))}"><button type="button" class="cf-choice-remove" data-cf-option-remove aria-label="${((v3) => globalThis.PlatformLanguage?.htmlText("custom-fields","m_f2da0f4d54d9d9",`Remove ${v3}`,{v3}) ?? `Remove ${v3}`)(escapeHtml(option.label))}"><i class="fas fa-trash"></i></button></div>`).join('') : `<div class="cf-choice-empty" data-cf-choice-empty>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_cfbf5fb58f8468","Add the first choice below.") ?? "Add the first choice below.")}</div>`}</div><button type="button" class="cf-btn cf-choice-add" data-cf-option-add><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_9843402d556eeb"," Add choice") ?? " Add choice")}</button><span class="cf-help">${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_9c08edb112c438","The saved value is filled automatically from the choice name unless you provide one.") ?? "The saved value is filled automatically from the choice name unless you provide one.")}</span></div></section>
            <section class="cf-section" data-cf-formula-row${selected.type === 'formula' ? '' : ' hidden'}><div class="cf-section-title"><i class="fas fa-calculator"></i>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_3116869bf8a647"," Calculation") ?? " Calculation")}</div><div class="cf-row"><label>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_f10e6b2e02d839","Formula") ?? "Formula")}</label><input class="cf-in" name="formula" value="${escapeHtml(selected.formula)}" placeholder="${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_3adc861bca73f6","{{labor_hours}} * {{hourly_rate}}") ?? "{{labor_hours}} * {{hourly_rate}}")}"><span class="cf-help">${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_bb19a5edd19102","Use another numeric field’s key inside double braces. Basic arithmetic and parentheses are supported.") ?? "Use another numeric field’s key inside double braces. Basic arithmetic and parentheses are supported.")}</span></div></section>
            <section class="cf-section" data-cf-number-row${numericTypes.has(selected.type) ? '' : ' hidden'}><div class="cf-section-title"><i class="fas fa-ruler-combined"></i>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_e401a18d1f0811"," Number limits ") ?? " Number limits ")}<span class="cf-help">${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_82710819dd8da8","(optional)") ?? "(optional)")}</span></div><div class="cf-form-grid"><div class="cf-row"><label>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_a98b9d676a49f1","Minimum") ?? "Minimum")}</label><input class="cf-in" type="number" step="any" name="min" value="${selected.min ?? ''}"></div><div class="cf-row"><label>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_47cfe16c393bbc","Maximum") ?? "Maximum")}</label><input class="cf-in" type="number" step="any" name="max" value="${selected.max ?? ''}"></div><div class="cf-row"><label>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_87cb6fb0a41c03","Step") ?? "Step")}</label><input class="cf-in" type="number" step="any" min="0" name="step" value="${selected.step ?? ''}" placeholder="${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_61708f5a2ce411","Any") ?? "Any")}"></div><div class="cf-row" data-cf-currency${selected.type === 'currency' ? '' : ' hidden'}><label>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_c267b6350b9781","Currency") ?? "Currency")}</label><select class="cf-in" name="currency">${['USD','CAD','EUR','GBP','AUD'].map((currency) => `<option value="${currency}"${selected.currency === currency ? ' selected' : ''}>${currency}</option>`).join('')}</select></div></div></section>
            <section class="cf-section" data-cf-schema-row${['object','array','json'].includes(selected.type) ? '' : ' hidden'}><div class="cf-section-title">${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_05fb7dcb3179a3","Subfields and item rules") ?? "Subfields and item rules")}</div><label>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_0e91ac64aa1bcc","JSON Schema") ?? "JSON Schema")}<textarea class="cf-in" name="schema" rows="8" spellcheck="false">${escapeHtml(JSON.stringify(selected.schema,null,2))}</textarea></label><span class="cf-help">Dictionary example: {"properties":{"count":{"type":"integer","minimum":0}},"required":["count"],"additionalProperties":false}. Array example: {"items":{"type":"object","properties":{"name":{"type":"string"}}}}. Formats: date, datetime, timezone, email, phone, url.</span></section>
            <section class="cf-section"><div class="cf-section-title"><i class="fas fa-eye"></i>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_a48897118cb076"," Preview") ?? " Preview")}</div><div class="cf-preview"><div class="cf-preview-label">${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_5b36a7157336fc","People will see") ?? "People will see")}</div><div class="fm-cf-field" data-cf-preview><label>${escapeHtml(selected.label)}${selected.required ? ' <em>*</em>' : ''}</label>${inputHtml(selected, selected.default_value)}</div></div></section>
            <section class="cf-section"><div class="cf-section-title"><i class="fas fa-location-dot"></i> <span data-cf-display-heading>${selected.entity === 'organization' ? 'Field behavior' : 'Where should it appear?'}</span></div><div class="cf-toggles">
              <label class="cf-toggle" data-cf-overview-toggle${selected.entity === 'organization' ? ' hidden' : ''}><input type="checkbox" name="show_in_overview"${selected.show_in_overview ? ' checked' : ''}> <span><strong data-cf-overview-label>${selected.entity === 'user' ? 'User details' : selected.entity === 'contact' ? 'Contact details' : 'Project details'}</strong><br><span data-cf-overview-help>${selected.entity === 'user' ? 'Show this field while viewing and editing a user.' : selected.entity === 'contact' ? 'Show this field while viewing and editing a contact.' : 'Show this field while viewing and editing a project.'}</span></span></label>
              <label class="cf-toggle" data-cf-scope-toggle${selected.entity === 'project' ? '' : ' hidden'}><input type="checkbox" name="show_in_scope"${selected.show_in_scope ? ' checked' : ''}> <span><strong>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_737026ffd48d0a","Scope workspace") ?? "Scope workspace")}</strong><br>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_51346fc718fb3c","Show a read-only value alongside measurements.") ?? "Show a read-only value alongside measurements.")}</span></label>
              <label class="cf-toggle"><input type="checkbox" name="background_only"${selected.background_only ? ' checked' : ''}> <span><strong>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_bbcc1c701ee884","Store in the background") ?? "Store in the background")}</strong><br>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_5b23cea3dc5736","Keep integration data without showing an input.") ?? "Keep integration data without showing an input.")}</span></label>
              <label class="cf-toggle" data-cf-formula-toggle${['integer', 'number', 'currency', 'percentage', 'slider', 'boolean', 'toggle', 'formula'].includes(selected.type) ? '' : ' hidden'}><input type="checkbox" name="formula_available"${selected.formula_available ? ' checked' : ''}> <span><strong>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_10bd4359b657f4","Available in calculations") ?? "Available in calculations")}</strong><br>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_a524481aeb415c","Use ") ?? "Use ")}<code>${escapeHtml(selected.formula_key)}</code>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_efe46e192e9efa"," in project formulas.") ?? " in project formulas.")}</span></label>
              <label class="cf-toggle"><input type="checkbox" name="required"${selected.required ? ' checked' : ''}> <span><strong>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_ae555ec13b612d","Answer required") ?? "Answer required")}</strong><br>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_b0099c7536de33","Prompt for an answer when this field is shown.") ?? "Prompt for an answer when this field is shown.")}</span></label>
              <label class="cf-toggle"><input type="checkbox" name="read_only"${selected.read_only ? ' checked' : ''}${selected.type === 'formula' ? ' disabled' : ''}> <span><strong>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_65ed6dd2cd3755","Read only") ?? "Read only")}</strong><br>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_b47971b986d6f1","Show the value without allowing manual changes.") ?? "Show the value without allowing manual changes.")}</span></label>
              <label class="cf-toggle"><input type="checkbox" name="enabled"${selected.enabled ? ' checked' : ''}> <span><strong>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_d73cb459adbb79","Field is active") ?? "Field is active")}</strong><br>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_0273e24524d849","Turn this off to hide it without deleting data.") ?? "Turn this off to hide it without deleting data.")}</span></label>
            </div></section>
            <details class="cf-advanced"><summary><span><i class="fas fa-gear"></i>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_ad2fdd51513838"," Advanced setup") ?? " Advanced setup")}</span><i class="fas fa-chevron-down"></i></summary><div class="cf-advanced-body"><div class="cf-form-grid">
              <div class="cf-row"><label>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_a70257a3773b55","Read permission (optional)") ?? "Read permission (optional)")}</label><input class="cf-in" name="read_permission" value="${escapeHtml(selected.read_permission)}"></div><div class="cf-row"><label>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_6a55e0cf2d90e8","Write permission (optional)") ?? "Write permission (optional)")}</label><input class="cf-in" name="write_permission" value="${escapeHtml(selected.write_permission)}"></div><label class="cf-toggle"><input type="checkbox" name="private"${selected.private ? ' checked' : ''}>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_20b337b2d236d1"," Private publication (company settings permission unless a read permission is specified)") ?? " Private publication (company settings permission unless a read permission is specified)")}</label><div class="cf-row"><label>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_f303576609f833","Minimum length") ?? "Minimum length")}</label><input class="cf-in" type="number" min="0" name="min_length" value="${selected.min_length ?? ''}"></div><div class="cf-row"><label>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_d260f7efa1371a","Maximum length") ?? "Maximum length")}</label><input class="cf-in" type="number" min="1" name="max_length" value="${selected.max_length ?? ''}"></div><div class="cf-row"><label>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_6b51a8a26cde66","Validation pattern (optional)") ?? "Validation pattern (optional)")}</label><input class="cf-in" name="pattern" value="${escapeHtml(selected.pattern)}"></div><div class="cf-row"><label>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_1e626e43ebe1a7","Stable data path") ?? "Stable data path")}</label><input class="cf-in" name="key" value="${escapeHtml(selected.key)}" pattern="[a-z0-9_-]+(.[a-z0-9_-]+)*" required><span class="cf-help">${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_d1dcac9d0b262a","Dots create nested groups, such as ") ?? "Dots create nested groups, such as ")}<code>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_c9af278c1e5a3d","assignments.estimator") ?? "assignments.estimator")}</code>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_1f7b0d62df0233",". Avoid changing this after launch.") ?? ". Avoid changing this after launch.")}</span></div>
              <div class="cf-row"><label>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_11dd4e12ef3854","Field width") ?? "Field width")}</label><select class="cf-in" name="layout"><option value="half"${selected.layout === 'half' ? ' selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_6cf6e1c920f030","Half row") ?? "Half row")}</option><option value="full"${selected.layout === 'full' ? ' selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_7e336e8ad529f7","Full row") ?? "Full row")}</option></select></div>
              <div class="cf-row" data-cf-scope-mode${selected.entity === 'project' ? '' : ' hidden'}><label>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_e659fc78c53999","Which project scopes?") ?? "Which project scopes?")}</label><select class="cf-in" name="scope_mode"><option value="all"${selected.scope_mode === 'all' ? ' selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_9878efb1fc52a8","All scopes") ?? "All scopes")}</option><option value="selected"${selected.scope_mode === 'selected' ? ' selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_e7bcd589e08dd7","Only selected scopes") ?? "Only selected scopes")}</option></select></div>
              <div class="cf-row" data-cf-scopes${selected.entity === 'project' && selected.scope_mode === 'selected' ? '' : ' hidden'}><label>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_57ae77c753c6bf","Scope IDs, keys, or names") ?? "Scope IDs, keys, or names")}</label><input class="cf-in" name="scopes" value="${escapeHtml(selected.scopes.join(', '))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_da7c1c116de3fd","roofing, siding") ?? "roofing, siding")}"></div>
            </div></div></details>
          </div>
          <div class="cf-actions"><button type="submit" class="cf-btn primary"><i class="fas fa-check"></i>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_bfcbd339764266"," Save changes") ?? " Save changes")}</button><button type="button" class="cf-btn danger" data-cf-delete><i class="fas fa-trash"></i>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_ddcb58dfb35c6f"," Delete field") ?? " Delete field")}</button><span class="cf-help" data-cf-status></span></div>
        </form>${selected.entity === 'organization' ? '</details>' : ''}` : `<div class="cf-editor"><div class="cf-empty-state"><strong>${visible.length ? 'Select a field' : 'No ' + scope + ' fields yet'}</strong><span>${visible.length ? 'Choose a field to edit its settings.' : 'Use Add field to name the information you want to save.'}</span></div></div>`)}</div></div>
      </div>`;

      container.querySelectorAll('[data-cf-scope]').forEach(button => button.addEventListener('click', () => { scope = button.dataset.cfScope; selectedId = fields.find(f => f.entity === scope)?.id || ''; render(); }));
      const valueHost = container.querySelector('[data-cf-value-host]');
      if (valueHost) {
        if (drafts.has(selectedId)) valueHost.innerHTML = `<p class="cf-help">${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_671579c4c003f4","Save the field below, then enter its value here.") ?? "Save the field below, then enter its value here.")}</p>`;
        else mountOrganizationValues(valueHost, {...options, fieldPath:selected.path});
      }
      container.querySelectorAll('[data-cf-select]').forEach((button) => button.addEventListener('click', () => { selectedId = button.dataset.cfSelect; render(); }));
      container.querySelectorAll('[data-cf-add]').forEach((button) => button.addEventListener('click', () => {
        const entity = ['contact','organization','user'].includes(button.dataset.cfAdd) ? button.dataset.cfAdd : 'project';
        const field = normalizeDefinition({ id:uid(), entity, label:((v0) => globalThis.PlatformLanguage?.text("custom-fields","m_0b54d9361ff7b4",`New ${v0} field`,{v0}) ?? `New ${v0} field`)(entity), key:`new_${entity}_field_${fields.length + 1}`, type:'text', show_in_overview:true, order:fields.length });
        fields.push(field); drafts.add(field.id); selectedId = field.id; render();
      }));
      const form = container.querySelector('[data-cf-editor]');
      let publishedCalculationEditor=null;
      if(form && root.FirstMatePriorityFields && selected.type!=='platform_phone' && !selected.builtin){
        const section=document.createElement('section');section.className='cf-section';section.innerHTML=`<label class="cf-toggle"><input type="checkbox" name="published_calculation" ${selected.calculation?'checked':''}><span><strong>Calculate from published variables</strong><br>Define this field from one variable, the first available value, or arithmetic across sources.</span></label><div data-published-calculation ${selected.calculation?'':'hidden'}></div>`;
        form.querySelector('[data-cf-formula-row]')?.before(section);
        const calculationHost=section.querySelector('[data-published-calculation]');
        const prepare=async()=>{
          calculationHost.hidden=!form.elements.published_calculation.checked;if(calculationHost.hidden || publishedCalculationEditor)return;
          calculationHost.textContent='Loading declared variables…';
          try{const result=await root.FirstMatePriorityFields.catalog(options.orgId || currentOrgId(),options.branchId || currentBranchId(),selected.entity || 'project');if(calculationHost.isConnected)publishedCalculationEditor=root.FirstMatePriorityFields.calculationEditor(calculationHost,result.entries,selected.calculation);}catch(error){calculationHost.textContent=error.message||'Variables could not be loaded.';}
        };
        form.elements.published_calculation.onchange=prepare;prepare();
      }
      const optionList = form?.querySelector('[data-cf-option-list]');
      const optionRows = () => [...(optionList?.querySelectorAll('[data-cf-option-row]') || [])];
      const readOptionRows = () => optionRows().map((row) => {
        const label = cleanText(row.querySelector('[data-cf-option-label]')?.value);
        const savedValue = cleanText(row.querySelector('[data-cf-option-value]')?.value);
        return label ? { label, value:savedValue || label } : null;
      }).filter(Boolean);
      const addOptionRow = (option = {}) => {
        if (!optionList) return;
        optionList.querySelector('[data-cf-choice-empty]')?.remove();
        const label = cleanText(option.label);
        const value = cleanText(option.value);
        optionList.insertAdjacentHTML('beforeend', `<div class="cf-choice-row" data-cf-option-row><span class="cf-choice-grip"><i class="fas fa-grip-vertical"></i></span><input class="cf-in" data-cf-option-label value="${String(escapeHtml(label))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_13ecdbd26d94c0","Choice name") ?? "Choice name")}"><input class="cf-in" data-cf-option-value value="${String(escapeHtml(value && value !== label ? value : ''))}" placeholder="${String(escapeHtml(slug(label, 'saved_value')))}"><button type="button" class="cf-choice-remove" data-cf-option-remove aria-label="${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_ed53c026108fd8","Remove choice") ?? "Remove choice")}"><i class="fas fa-trash"></i></button></div>`);
        const rows = optionRows();
        rows[rows.length - 1]?.querySelector('[data-cf-option-label]')?.focus?.();
      };
      const syncConditionalRows = () => {
        if (!form) return;
        const type = form.elements.type.value;
        const entity = form.elements.entity.value;
        const scopeMode = form.elements.scope_mode.value;
        const typeInfo = TYPE_BY_VALUE.get(type) || TYPE_BY_VALUE.get('text');
        form.querySelector('[data-cf-schema-row]').hidden = !['object','array','json'].includes(type);
        form.querySelector('[data-cf-options-row]').hidden = !['select', 'radio', 'multiselect'].includes(type);
        form.querySelector('[data-cf-formula-row]').hidden = type !== 'formula';
        form.querySelector('[data-cf-number-row]').hidden = !['integer', 'number', 'currency', 'percentage', 'slider'].includes(type);
        form.querySelector('[data-cf-currency]').hidden = type !== 'currency';
        form.querySelector('[data-cf-scope-mode]').hidden = entity !== 'project';
        form.querySelector('[data-cf-scopes]').hidden = entity !== 'project' || scopeMode !== 'selected';
        form.querySelector('[data-cf-scope-toggle]').hidden = entity !== 'project';
        form.querySelector('[data-cf-overview-toggle]').hidden = entity === 'organization';
        form.querySelector('[data-cf-overview-label]').textContent = entity === 'user' ? 'User details' : entity === 'contact' ? 'Contact details' : 'Project details';
        form.querySelector('[data-cf-overview-help]').textContent = ((v0) => globalThis.PlatformLanguage?.text("custom-fields","m_c5a59651e9ca2f",`Show this field while viewing and editing a ${v0}.`,{v0}) ?? `Show this field while viewing and editing a ${v0}.`)(entity === 'user' ? 'user' : entity === 'contact' ? 'contact' : 'project');
        form.querySelector('[data-cf-display-heading]').textContent = entity === 'organization' ? 'Field behavior' : 'Where should it appear?';
        form.querySelector('[data-cf-formula-toggle]').hidden = !['integer', 'number', 'currency', 'percentage', 'slider', 'boolean', 'toggle', 'formula'].includes(type);
        const label = cleanText(form.elements.label.value) || 'Untitled field';
        const draft = normalizeDefinition({
          ...selected,
          label,
          type,
          placeholder:form.elements.placeholder.value,
          options:readOptionRows(),
          min:form.elements.min.value,
          max:form.elements.max.value,
          step:form.elements.step.value,
          currency:form.elements.currency.value,
          required:form.elements.required.checked,
          read_only:form.elements.read_only.checked
        });
        const preview = form.querySelector('[data-cf-preview]');
        if (preview) preview.innerHTML = `<label>${escapeHtml(label)}${draft.required ? ' <em>*</em>' : ''}</label>${inputHtml(draft, draft.default_value)}`;
        preview?.querySelectorAll('input,select,textarea,button').forEach(control => { control.disabled = true; });
        const subtitle = form.querySelector('.cf-editor-head p');
        if (subtitle) subtitle.textContent = typeInfo.hint;
      };
      form?.querySelectorAll('[name="type"]').forEach((input) => input.addEventListener('change', () => {
        if (['integer', 'number', 'currency', 'percentage', 'slider', 'boolean', 'toggle', 'formula'].includes(form.elements.type.value)) form.elements.formula_available.checked = true;
        if (form.elements.type.value === 'formula') form.elements.read_only.checked = true;
        if (['select', 'radio', 'multiselect'].includes(form.elements.type.value) && !optionRows().length) addOptionRow();
        syncConditionalRows();
      }));
      ['label', 'placeholder', 'min', 'max', 'step', 'currency', 'required', 'read_only'].forEach((name) => form?.elements[name]?.addEventListener('input', syncConditionalRows));
      form?.querySelector('[data-cf-option-add]')?.addEventListener('click', () => { addOptionRow(); syncConditionalRows(); });
      optionList?.addEventListener('input', (event) => {
        if (!event.target.matches('[data-cf-option-label],[data-cf-option-value]')) return;
        const row = event.target.closest('[data-cf-option-row]');
        const label = cleanText(row?.querySelector('[data-cf-option-label]')?.value);
        const saved = row?.querySelector('[data-cf-option-value]');
        if (saved) saved.placeholder = slug(label, 'saved_value');
        syncConditionalRows();
      });
      optionList?.addEventListener('click', (event) => {
        const remove = event.target.closest?.('[data-cf-option-remove]');
        if (!remove) return;
        remove.closest('[data-cf-option-row]')?.remove();
        if (!optionRows().length) optionList.innerHTML = `<div class="cf-choice-empty" data-cf-choice-empty>${(globalThis.PlatformLanguage?.htmlText("custom-fields","m_cfbf5fb58f8468","Add the first choice below.") ?? "Add the first choice below.")}</div>`;
        syncConditionalRows();
      });
      form?.elements.entity?.addEventListener('change', syncConditionalRows);
      form?.elements.scope_mode?.addEventListener('change', syncConditionalRows);
      form?.addEventListener('submit', async (event) => {
        event.preventDefault();
        const data = new FormData(form);
        const key = selected?.builtin ? selected.key : normalizePath(data.get('key') || data.get('label'));
        if (fields.some((field) => field.id !== selectedId && field.key === key && field.entity === data.get('entity'))) {
          form.querySelector('[data-cf-status]').textContent = (globalThis.PlatformLanguage?.text("custom-fields","m_b6dffbcdc9e835","That key is already used for this record type.") ?? "That key is already used for this record type."); return;
        }
        const current = fields.find((field) => field.id === selectedId);
        let schema; try { schema = JSON.parse(String(data.get('schema') || '{}')); if (!schema || typeof schema !== 'object' || Array.isArray(schema)) throw Error(); } catch { form.querySelector('[data-cf-status]').textContent = (globalThis.PlatformLanguage?.text("custom-fields","m_f128466a8caddb","The schema must be valid JSON.") ?? "The schema must be valid JSON."); return; }
        if(form.elements.published_calculation?.checked && !publishedCalculationEditor){form.querySelector('[data-cf-status]').textContent='Wait for the declared variables to load before saving.';return;}
        const next = normalizeDefinition({
          ...current, schema, private:form.elements.private.checked, read_permission:data.get('read_permission'), write_permission:data.get('write_permission'), min_length:data.get('min_length'), max_length:data.get('max_length'), pattern:data.get('pattern'),
          calculation:form.elements.published_calculation ? (form.elements.published_calculation.checked ? publishedCalculationEditor.get() : null) : current?.calculation,
          label:data.get('label'), key, path:key, entity:data.get('entity') || current?.entity, type:data.get('type') || current?.type, description:data.get('description'), placeholder:data.get('placeholder'),
          options:readOptionRows(), formula:data.get('formula'), scope_mode:data.get('scope_mode'), scopes:cleanText(data.get('scopes')).split(','),
          layout:data.get('layout'), currency:data.get('currency'), min:data.get('min'), max:data.get('max'), step:data.get('step'),
          show_in_overview:form.elements.show_in_overview.checked, show_in_scope:form.elements.show_in_scope.checked,
          background_only:form.elements.background_only.checked, formula_available:form.elements.formula_available.checked,
          required:form.elements.required.checked, read_only:form.elements.read_only.checked, enabled:form.elements.enabled.checked
        }, fields.indexOf(current));
        fields = fields.map((field) => field.id === selectedId ? next : field);
        const button = form.querySelector('[type="submit"]'); button.disabled = true;
        form.querySelector('[data-cf-status]').textContent = (globalThis.PlatformLanguage?.text("custom-fields","m_ea600c018fb36c","Saving…") ?? "Saving…");
        try { fields = (await saveDefinitions(fields, options)).fields; drafts.delete(selectedId); scope = next.entity; render(); root.Portal?.ui?.showToast?.((globalThis.PlatformLanguage?.text("custom-fields","m_4bb4688766e904","Saved") ?? "Saved"), (globalThis.PlatformLanguage?.text("custom-fields","m_d66c043b6a8789","Custom field updated.") ?? "Custom field updated."), true); }
        catch (error) { button.disabled = false; form.querySelector('[data-cf-status]').textContent = error?.message || 'Could not save.'; }
      });
      if([...CONTACT_DEFAULT_FIELDS,...PROJECT_DEFAULT_FIELDS].some(row=>row.entity===selected?.entity && row.key===selected?.key)){
        form.querySelector('[data-cf-delete]')?.remove();['type','entity','enabled',...(selected.entity==='project'?['cardinality']:[])].forEach(name=>{if(form.elements[name]){form.elements[name].disabled=true;}});if(form.elements.key)form.elements.key.readOnly=true;
      }
      form?.querySelector('[data-cf-delete]')?.addEventListener('click', async () => {
        const okay = root.Portal?.ui?.confirm ? await root.Portal.ui.confirm(((v0) => globalThis.PlatformLanguage?.text("custom-fields","m_e95c0ed36ba264",`Delete “${v0}”? Existing stored values will be retained but hidden.`,{v0}) ?? `Delete “${v0}”? Existing stored values will be retained but hidden.`)(selected?.label)) : root.confirm(((v0) => globalThis.PlatformLanguage?.text("custom-fields","m_d0987286fd2869",`Delete “${v0}”?`,{v0}) ?? `Delete “${v0}”?`)(selected?.label));
        if (!okay) return;
        fields = fields.filter((field) => field.id !== selectedId);
        selectedId = '';
        try { fields = (await saveDefinitions(fields, options)).fields; render(); }
        catch (error) { root.Portal?.ui?.showToast?.((globalThis.PlatformLanguage?.text("custom-fields","m_cf2c70cfda409b","Delete failed") ?? "Delete failed"), error?.message || 'Could not delete custom field.', false); }
      });
      syncConditionalRows();
    };
    render();
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The shared surfaces: a department picker, compact read-only values, a values form for one record and a
  // definitions editor for one home. Their contract is documented at the top of this file. None of them fetches.
  // ---------------------------------------------------------------------------------------------------------------
  const CHOICE_TYPES = new Set(['select', 'radio', 'multiselect']);
  const NUMBER_TYPES = new Set(['number', 'integer', 'currency', 'percentage', 'slider']);
  const SUBJECT_TYPES = ['organization_user', 'resource_group', 'organization_connection'];
  const MANY_TYPES = new Set([...SUBJECT_TYPES, 'assignable_subject', 'department', ...CONTACT_TYPES, ...MEDIA_TYPES]);
  const SCHEMA_TYPES = new Set(['object', 'array', 'json']);
  const NO_DEFAULT_TYPES = new Set(['formula', 'platform_phone', ...CONTACT_TYPES, ...MEDIA_TYPES]);
  const SUBJECT_LISTS = { organization_user:'users', resource_group:'groups', organization_connection:'companies' };
  const SUBJECT_ICONS = { organization_user:'fa-user', resource_group:'fa-people-group', organization_connection:'fa-building' };
  const safeColor = (value, fallback = '#64748b') => /^#[0-9a-fA-F]{3,8}$/.test(cleanText(value)) ? cleanText(value) : fallback;
  const safeIcon = (value) => /^fa-[a-z0-9-]+$/.test(cleanText(value)) ? cleanText(value) : '';
  // A hint is never visible text: it is a tooltip on a small icon, and the icon's accessible name.
  const tipHtml = (text, icon = 'fa-circle-info') => cleanText(text) ? `<span class="fm-cf-help-tip" tabindex="0" role="img" aria-label="${escapeHtml(text)}" data-fm-tooltip="${escapeHtml(text)}"><i class="fas ${icon}" aria-hidden="true"></i></span>` : '';
  const EMPTY_HTML = '<span class="fm-cfv-empty" role="img" aria-label="Not set">&mdash;</span>';

  let surfaceCssInjected = false;
  function injectSurfaceCss(){
    if (surfaceCssInjected || document.getElementById('fm-custom-fields-surfaces-css')) { surfaceCssInjected = true; return; }
    surfaceCssInjected = true;
    const style = document.createElement('style');
    style.id = 'fm-custom-fields-surfaces-css';
    style.textContent = `
      .fm-cfv{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap;max-width:100%;min-width:0;font-size:12px;line-height:1.4;color:#101828;vertical-align:middle}
      .fm-cfv-empty{color:#98a2b3}
      .fm-cfv-text,.fm-cfv a{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%;min-width:0}
      .fm-cfv a{color:inherit;text-decoration:underline;text-decoration-color:rgba(15,23,42,.28);text-underline-offset:2px}
      .fm-cfv-chip{--fm-chip:#64748b;display:inline-flex;align-items:center;gap:5px;max-width:100%;min-width:0;box-sizing:border-box;border:1px solid color-mix(in srgb,var(--fm-chip) 35%,#fff);background:color-mix(in srgb,var(--fm-chip) 12%,#fff);border-radius:999px;padding:2px 8px;font-size:11px;font-weight:700;line-height:1.5;color:#1d2939}
      .fm-cfv-chip-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
      .fm-cfv-dot{width:7px;height:7px;border-radius:50%;background:var(--fm-chip);flex:0 0 auto}
      .fm-cfv-chip>i{color:var(--fm-chip);font-size:10px;flex:0 0 auto}
      .fm-cfv-chip[data-missing]{border-style:dashed;color:#667085}
      .fm-cfv-more{--fm-chip:#98a2b3;cursor:default}
      .fm-cfv-chip-x{border:0;background:transparent;margin:0;padding:0 0 0 2px;cursor:pointer;color:#667085;font:inherit;line-height:1}
      .fm-cfv-chip-x:hover,.fm-cfv-chip-x:focus-visible{color:#101828}
      .fm-cfv-audio{display:grid;gap:6px;width:min(100%,320px)}.fm-cfv-audio .fm-cf-audio{box-sizing:border-box;display:grid;gap:4px;padding:8px 10px;border:1px solid #d0d5dd;border-radius:8px;background:#f8fafc;min-width:0}.fm-cfv-audio .fm-cf-audio-label{display:flex;align-items:center;gap:6px;font-size:11px;font-weight:800;color:#475467;min-width:0}.fm-cfv-audio .fm-cf-audio-label span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fm-cfv-audio .fm-an-player{width:100%;min-width:0}
      .fm-cfv-bool{display:inline-flex;align-items:center;gap:5px}.fm-cfv-bool i{font-size:10px;color:#667085}.fm-cfv-bool[data-on="true"] i{color:#067647}
      .fm-cf-dept{display:grid;gap:6px;min-width:0}.fm-cf-dept-chips{display:flex;flex-wrap:wrap;gap:5px;min-width:0}.fm-cf-dept-chips:empty{display:none}
      .fm-cf-options:empty::before{content:"No choices";font-size:12px;color:#98a2b3}
      .fm-cfx,.fm-cfd{container-type:inline-size;display:grid;gap:14px;min-width:0}
      .fm-cfx-group{display:grid;gap:8px;min-width:0;margin:0;padding:0;border:0}
      .fm-cfx-group-title{display:flex;align-items:center;gap:6px;margin:0;font-size:12px;font-weight:800;color:#344054}
      .fm-cfx-grid,.fm-cfd-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;min-width:0}
      @container (min-width:520px){.fm-cfx-grid,.fm-cfd-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
      .fm-cfx-ro{min-height:38px;box-sizing:border-box;display:flex;align-items:center;border:1px solid #eaecf0;border-radius:9px;background:#f9fafb;padding:6px 10px;min-width:0}
      .fm-cfx-empty,.fm-cfd-empty{font-size:12px;color:#98a2b3;padding:6px 0}
      .fm-cfx-foot,.fm-cfd-foot{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
      .fm-cfx-range{display:flex;align-items:center;gap:8px;min-width:0}.fm-cfx-range input{flex:1 1 auto;min-width:0;padding:0}.fm-cfx-range output{font-size:12px;font-weight:700;min-width:3ch;text-align:right;color:#344054}
      .fm-cfd-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}.fm-cfd-head strong{font-size:13px;font-weight:800;color:#101828;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fm-cfd-list{list-style:none;margin:0;padding:0;display:grid;gap:6px}
      .fm-cfd-row{border:1px solid #e4e7ec;border-radius:10px;background:#fff;min-width:0}
      .fm-cfd-row[data-open]{border-color:#d0d5dd;box-shadow:0 1px 2px rgba(16,24,40,.06)}.fm-cfd-row[data-invalid]{border-color:#f04438}.fm-cfd-row[data-dragover]{outline:2px dashed rgba(var(--primary-rgb,217,48,37),.5);outline-offset:1px}
      .fm-cfd-summary{display:flex;align-items:center;gap:6px;padding:5px 8px;min-width:0}
      .fm-cfd-grip{cursor:grab;color:#98a2b3;padding:4px 2px;flex:0 0 auto}.fm-cfd-type{width:20px;text-align:center;color:#667085;font-size:12px;flex:0 0 auto}
      .fm-cfd-title{flex:1 1 auto;min-width:0;border:0;background:transparent;text-align:left;font:inherit;font-size:13px;font-weight:700;color:#101828;padding:6px 2px;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-radius:6px}
      .fm-cfd-title:focus-visible,.fm-cfd-icon:focus-visible,.fm-cfd-btn:focus-visible{outline:2px solid rgba(var(--primary-rgb,217,48,37),.45);outline-offset:1px}
      .fm-cfd-badge{color:#b42318;font-weight:800;font-size:12px;flex:0 0 auto}.fm-cfd-badge i{color:#667085;font-size:10px}
      .fm-cfd-actions,.fm-cfd-confirm{display:inline-flex;align-items:center;gap:2px;flex:0 0 auto}
      .fm-cfd-icon{width:28px;height:28px;border:0;border-radius:7px;background:transparent;color:#667085;cursor:pointer;padding:0}.fm-cfd-icon:hover:not(:disabled){background:#f2f4f7;color:#101828}.fm-cfd-icon:disabled{opacity:.35;cursor:default}
      .fm-cfd-btn{border:1px solid #d0d5dd;border-radius:8px;background:#fff;color:#344054;min-height:30px;padding:0 10px;font:inherit;font-size:11px;font-weight:800;cursor:pointer;white-space:nowrap}.fm-cfd-btn.danger{border-color:#fda29b;color:#b42318}.fm-cfd-btn:disabled{opacity:.6}
      .fm-cfd-detail{border-top:1px solid #eaecf0;padding:10px}
      .fm-cfd-toggles{display:flex;flex-wrap:wrap;gap:6px 14px;grid-column:1/-1}.fm-cfd-toggle{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:700;color:#344054}
      .fm-cfd-choices{display:grid;gap:6px}.fm-cfd-choice{display:grid;grid-template-columns:minmax(0,1fr) 28px;gap:6px;align-items:center}
      .fm-cfd-retired{font-size:12px;color:#667085}.fm-cfd-retired summary{cursor:pointer;font-weight:700}.fm-cfd-retired ul{list-style:none;margin:6px 0 0;padding:0;display:grid;gap:4px}.fm-cfd-retired li{display:flex;justify-content:space-between;align-items:center;gap:8px;min-width:0}.fm-cfd-retired li span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    `;
    document.head.appendChild(style);
  }

  function chipHtml(item){
    const label = cleanText(item.label), color = safeColor(item.color), icon = safeIcon(item.icon);
    const mark = icon ? `<i class="fas ${icon}" aria-hidden="true"></i>` : item.dot === false ? '' : '<span class="fm-cfv-dot" aria-hidden="true"></span>';
    const remove = item.removable ? `<button type="button" class="fm-cfv-chip-x" data-dept-remove aria-label="Remove ${escapeHtml(label)}">&times;</button>` : '';
    return `<span class="fm-cfv-chip${item.more ? ' fm-cfv-more' : ''}"${item.attrs ? ` ${item.attrs}` : ''}${item.missing ? ' data-missing="true"' : ''} style="--fm-chip:${color}"${cleanText(item.tooltip) ? ` data-fm-tooltip="${escapeHtml(item.tooltip)}"` : ''}>${mark}<span class="fm-cfv-chip-text">${escapeHtml(label)}</span>${remove}</span>`;
  }

  // ---- Departments: the reference type, its picker and its chip ----
  function departmentChoice(choices, idValue){
    const id = cleanText(idValue), found = (Array.isArray(choices) ? choices : []).find((item) => cleanText(item?.id) === id);
    return found
      ? { id, label:cleanText(found.name || found.label || id), color:safeColor(found.color), icon:safeIcon(found.icon), missing:false }
      : { id, label:id, color:'#98a2b3', icon:'', missing:true, tooltip:'This department no longer exists' };
  }
  function departmentPickerInner(choices, ids, many, disabled, label, inputClass){
    const chips = ids.map((id) => chipHtml({ ...departmentChoice(choices, id), attrs:`data-dept-id="${escapeHtml(id)}"`, removable:!disabled })).join('');
    if (disabled) return `<span class="fm-cf-dept-chips">${chips || EMPTY_HTML}</span>`;
    const open = choices.filter((item) => cleanText(item.status) !== 'archived' && !ids.includes(cleanText(item.id)));
    const prompt = !choices.length ? 'No departments' : many ? (ids.length ? 'Add another…' : 'Choose departments…') : (ids.length ? 'Change…' : 'Choose a department…');
    return `<span class="fm-cf-dept-chips">${chips}</span><span class="fm-cf-select-wrap"><select class="${escapeHtml(inputClass)}" data-dept-add aria-label="${escapeHtml(label)}"><option value="">${prompt}</option>${open.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name || item.label || item.id)}</option>`).join('')}</select><i class="fas fa-chevron-down fm-cf-select-chevron" aria-hidden="true"></i></span>`;
  }
  function departmentPickerHtml(def, value, inputClass = 'fm-cf-input'){
    injectSurfaceCss();
    const ids = (Array.isArray(value) ? value : [value]).map(objectValue).map((reference) => cleanText(reference.department_id)).filter(Boolean);
    const choices = (def.department_choices || []).map(objectValue).map((item) => ({ id:cleanText(item.id), name:cleanText(item.name || item.label || item.id), color:safeColor(item.color), icon:safeIcon(item.icon), status:cleanText(item.status) })).filter((item) => item.id);
    const many = def.cardinality === 'many';
    return `<div class="fm-cf-dept" data-fm-cf-input="${escapeHtml(def.key)}" data-fm-cf-type="department" data-many="${many ? '1' : '0'}" data-label="${escapeHtml(def.label)}" data-input-class="${escapeHtml(inputClass)}" data-dept-choices="${escapeHtml(JSON.stringify(choices))}"${def.read_only ? ' disabled' : ''}>${departmentPickerInner(choices, many ? ids : ids.slice(0, 1), many, def.read_only, def.label, inputClass)}</div>`;
  }
  function refreshDepartmentPicker(picker, ids){
    let choices = [];
    try { choices = JSON.parse(picker.dataset.deptChoices || '[]'); } catch (_) {}
    picker.innerHTML = departmentPickerInner(choices, ids, picker.dataset.many === '1', picker.hasAttribute('disabled'), picker.dataset.label || '', picker.dataset.inputClass || 'fm-cf-input');
    picker.dispatchEvent(new Event('change', { bubbles:true }));
    picker.querySelector('[data-dept-add]')?.focus?.();
  }
  // One listener serves every picker on the page, whichever screen rendered it.
  const pageDocument = typeof document !== 'undefined' && document.addEventListener ? document : null;
  pageDocument?.addEventListener('change', (event) => {
    const select = event.target?.closest?.('[data-dept-add]');
    const picker = select?.closest('.fm-cf-dept');
    if (!picker || !select.value) return;
    const ids = [...picker.querySelectorAll('[data-dept-id]')].map((chip) => chip.dataset.deptId);
    refreshDepartmentPicker(picker, picker.dataset.many === '1' ? [...ids, select.value] : [select.value]);
  });
  pageDocument?.addEventListener('click', (event) => {
    const remove = event.target?.closest?.('[data-dept-remove]');
    const picker = remove?.closest('.fm-cf-dept');
    if (!picker || picker.hasAttribute('disabled')) return;
    const gone = remove.closest('[data-dept-id]')?.dataset.deptId;
    refreshDepartmentPicker(picker, [...picker.querySelectorAll('[data-dept-id]')].map((chip) => chip.dataset.deptId).filter((id) => id !== gone));
  });

  // ---- References handed in by the page ----
  function normalizeReferences(input){
    const source = objectValue(input), rows = (value) => (Array.isArray(value) ? value : []).map(objectValue);
    return { users:rows(source.users), groups:rows(source.groups), companies:rows(source.companies), departments:rows(source.departments), contacts:rows(source.contacts), media:rows(source.media) };
  }
  /** A normalized definition carrying the choices its reference type needs, taken from `references`. */
  function withReferences(definition, references){
    const def = normalizeDefinition(definition);
    if (!references) return def;
    const refs = normalizeReferences(references);
    if (def.type === 'department') { if (refs.departments.length || !(def.department_choices || []).length) def.department_choices = refs.departments; }
    else if (CONTACT_TYPES.includes(def.type)) { if (refs.contacts.length) def.reference_choices = refs.contacts.filter((item) => def.type === 'contact' || !item.kind || item.kind === (def.type === 'human_contact' ? 'human' : 'org')); }
    else if (MEDIA_TYPES.includes(def.type)) { if (refs.media.length) def.reference_choices = refs.media.filter((item) => def.type === 'media' || !item.content_type || cleanText(item.content_type).startsWith(def.type === 'photo' ? 'image/' : def.type === 'audio' ? 'audio/' : 'video/')); }
    else if (def.data_type === 'reference') {
      def.assignable_subjects = (def.type === 'assignable_subject' ? SUBJECT_TYPES : [def.type]).flatMap((kind) => refs[SUBJECT_LISTS[kind]].map((row) => ({ subject_type:kind, id:cleanText(row.id), name:cleanText(row.name || row.label || row.email || row.id) })));
    }
    return def;
  }

  // ---- (c) Compact read-only values ----
  const displayEmpty = (value) => value == null || value === '' || (Array.isArray(value) && !value.length) || (typeof value === 'object' && !Array.isArray(value) && !Object.keys(value).length);
  /** The chips a value is shown as, or null when this type is not shown as chips. */
  function valueChips(def, value){
    const many = (Array.isArray(value) ? value : [value]).filter((item) => item != null && item !== '');
    if (def.type === 'department') return many.map((reference) => departmentChoice(def.department_choices, objectValue(reference).department_id));
    if (CONTACT_TYPES.includes(def.type) || MEDIA_TYPES.includes(def.type)) {
      const icon = CONTACT_TYPES.includes(def.type) ? (def.type === 'org_contact' ? 'fa-building' : 'fa-address-book') : def.type === 'video' ? 'fa-video' : def.type === 'photo' ? 'fa-image' : def.type === 'audio' ? 'fa-file-audio' : 'fa-photo-film';
      return many.map((reference) => { const found = (def.reference_choices || []).find((item) => JSON.stringify(item.reference) === JSON.stringify(reference)); return { label:found?.label || 'Unavailable', icon, missing:!found, tooltip:found ? '' : 'This saved reference is unavailable' }; });
    }
    if (def.type === 'platform_phone') return null;
    if (def.data_type === 'reference') return many.map(objectValue).map((reference) => {
      const kind = cleanText(reference.subject_type) || (def.type === 'assignable_subject' ? '' : def.type), id = cleanText(reference.subject_id || reference.id);
      const known = [...(def.assignable_subjects || []), ...[...assignableCaches.values()].flat()].find((subject) => cleanText(subject.subject_type) === kind && cleanText(subject.id || subject.resource_id) === id);
      return { label:cleanText(known?.name || known?.label || reference.name || reference.label || reference.subject_name || known?.email || id), icon:SUBJECT_ICONS[kind] || 'fa-user', missing:!known && !cleanText(reference.name || reference.label || reference.subject_name) };
    });
    if (['select', 'radio', 'multiselect'].includes(def.type)) return many.map((item) => { const option = def.options.find((candidate) => candidate.value === cleanText(item)); return { label:option?.label || cleanText(item), color:option?.color || '#64748b', dot:!!option?.color }; });
    if (['tags', 'list'].includes(def.type)) return many.map((item) => ({ label:cleanText(item), dot:false }));
    return null;
  }
  function renderValueText(definition, value, options = {}){
    const def = withReferences(definition, options.references);
    if (displayEmpty(value)) return '';
    const chips = valueChips(def, value);
    if (chips) return chips.map((chip) => chip.label).filter(Boolean).join(', ');
    if (def.type === 'array') return `${value.length} ${value.length === 1 ? 'item' : 'items'}`;
    if (def.type === 'object' || (def.type === 'json' && typeof value === 'object')) return Array.isArray(value) ? `${value.length} ${value.length === 1 ? 'item' : 'items'}` : `${Object.keys(value).length} ${Object.keys(value).length === 1 ? 'entry' : 'entries'}`;
    const text = formatValue(def, value);
    return text === 'Not set' ? '' : text;
  }
  function renderValue(definition, value, options = {}){
    injectSurfaceCss();
    const def = withReferences(definition, options.references);
    const wrap = (inner) => `<span class="fm-cfv" data-fm-cfv-type="${escapeHtml(def.type)}">${inner}</span>`;
    if (displayEmpty(value)) return wrap(EMPTY_HTML);
    if (def.type === 'audio') {
      const orgId = cleanText(options.orgId) || currentOrgId();
      const refs = (Array.isArray(value) ? value : [value]).map(objectValue).filter((item) => cleanText(item.media_id));
      if (!refs.length) return wrap(EMPTY_HTML);
      return `<span class="fm-cfv fm-cfv-audio" data-fm-cfv-type="audio">${refs.map((reference) => audioPlayerHtml(orgId, cleanText(reference.media_id), (def.reference_choices || []).find((item) => JSON.stringify(item.reference) === JSON.stringify({ media_id:cleanText(reference.media_id) }))?.label || def.label)).join('')}</span>`;
    }
    const chips = valueChips(def, value);
    if (chips) {
      if (!chips.length) return wrap(EMPTY_HTML);
      const max = Number(options.max) > 0 ? Math.floor(Number(options.max)) : 3, rest = chips.slice(max);
      return wrap(`${chips.slice(0, max).map(chipHtml).join('')}${rest.length ? chipHtml({ label:`+${rest.length}`, dot:false, more:true, tooltip:rest.map((chip) => chip.label).join(', ') }) : ''}`);
    }
    if (def.data_type === 'boolean') { const on = value === true || value === 1 || value === '1'; return wrap(`<span class="fm-cfv-bool" data-on="${on}"><i class="fas ${on ? 'fa-check' : 'fa-xmark'}" aria-hidden="true"></i><span>${on ? 'Yes' : 'No'}</span></span>`); }
    if (def.type === 'email') return wrap(`<a href="mailto:${escapeHtml(value)}">${escapeHtml(value)}</a>`);
    if (def.type === 'phone' || def.type === 'platform_phone') {
      const numbers = (def.type === 'phone' ? [value] : (Array.isArray(value) ? value : [value]).map((reference) => objectValue(reference).phone_number)).map(cleanText).filter(Boolean);
      // FM-546: a phone field calls through the FirstMate phone (calling-runtime.js), tel: being the fallback; the
      // organization's own lines (platform_phone) keep plain tel: links.
      const call = (number) => def.type === 'phone' ? ` data-fm-customer-call="${escapeHtml(number)}"` : '';
      return wrap(numbers.map((number) => `<a href="tel:${escapeHtml(number.replace(/[^+\d]/g, ''))}"${call(number)}>${escapeHtml(number)}</a>`).join(', ') || EMPTY_HTML);
    }
    if (def.type === 'url') {
      let link = null; try { link = new URL(cleanText(value)); } catch (_) {}
      if (link && ['http:', 'https:'].includes(link.protocol)) return wrap(`<a href="${escapeHtml(link.href)}" target="_blank" rel="noopener noreferrer" data-fm-tooltip="${escapeHtml(link.href)}">${escapeHtml(link.host + (link.pathname === '/' ? '' : link.pathname))}</a>`);
    }
    const text = renderValueText(def, value, options);
    if (!text) return wrap(EMPTY_HTML);
    let full = '';
    if (SCHEMA_TYPES.has(def.type) || def.type === 'key_value') { try { full = JSON.stringify(value).slice(0, 400); } catch (_) {} }
    else if (text.length > 40 || def.type === 'multiline') full = text.slice(0, 600);
    return wrap(`<span class="fm-cfv-text"${full ? ` data-fm-tooltip="${escapeHtml(full)}"` : ''}>${escapeHtml(text.replace(/\s+/g, ' '))}</span>`);
  }
  function mountValue(container, definition, value, options = {}){
    if (!container) return null;
    const update = (next) => { container.innerHTML = renderValue(definition, next, options); };
    update(value);
    return { update };
  }

  // ---- Shared wiring for mounted editors ----
  function wireEditorBehaviour(scope){
    wireStructured(scope);
    wireContactPickers(scope);
    scope.querySelectorAll('input[type="range"][data-fm-cf-input]').forEach((range) => {
      if (range.parentElement?.classList.contains('fm-cfx-range')) return;
      const holder = document.createElement('span'); holder.className = 'fm-cfx-range';
      range.replaceWith(holder);
      // A range always holds a number. Until someone moves it, a field with nothing stored stays unset.
      const unset = range.getAttribute('value') === '';
      const output = document.createElement('output'); output.textContent = unset ? '—' : range.value;
      if (unset) range.dataset.fmCfxUnset = '1';
      holder.append(range, output);
      range.addEventListener('input', () => { delete range.dataset.fmCfxUnset; output.textContent = range.value; });
    });
    if (scope.dataset.fmCfxKv === '1') return;
    scope.dataset.fmCfxKv = '1';
    scope.addEventListener('click', (event) => {
      const add = event.target.closest?.('[data-fm-cf-kv-add]'), remove = event.target.closest?.('[data-fm-cf-kv-remove]');
      if (add && scope.contains(add)) {
        add.insertAdjacentHTML('beforebegin', `<div class="fm-cf-kv-row"><input class="fm-cf-input" data-fm-cf-kv-key placeholder="Name" aria-label="Name"><input class="fm-cf-input" data-fm-cf-kv-value placeholder="Value" aria-label="Value"><button type="button" class="fm-cf-kv-remove" data-fm-cf-kv-remove aria-label="Remove row"><i class="fas fa-xmark"></i></button></div>`);
        add.closest('.fm-cf-kv')?.dispatchEvent(new Event('change', { bubbles:true }));
      } else if (remove && scope.contains(remove)) {
        const wrapper = remove.closest('.fm-cf-kv');
        remove.closest('.fm-cf-kv-row')?.remove();
        wrapper?.dispatchEvent(new Event('change', { bubbles:true }));
      }
    });
  }
  const blankFor = (def, value) => emptyValue(value) || (def.data_type === 'boolean' && value === false);
  // A person, group or company reference is the same reference whatever display name came along with it.
  const referenceIdentity = (def, value) => {
    if (def.data_type !== 'reference' || value == null) return value;
    const one = (reference) => { const item = objectValue(reference); return item.subject_type || item.subject_id ? `${cleanText(item.subject_type)}:${cleanText(item.subject_id || item.id)}` : item; };
    return Array.isArray(value) ? value.map(one) : one(value);
  };
  const sameFor = (def, a, b) => (blankFor(def, a) && blankFor(def, b)) || JSON.stringify(referenceIdentity(def, a)) === JSON.stringify(referenceIdentity(def, b));

  // ---- (b) The values form for one record ----
  function valueGroups(options){
    if (Array.isArray(options.groups)) return { groups:options.groups.map(objectValue).map((group) => ({ id:cleanText(group.id), label:cleanText(group.label), tooltip:cleanText(group.tooltip), fields:(Array.isArray(group.fields) ? group.fields : []).map(objectValue) })), values:objectValue(options.values) };
    const resolved = objectValue(options.resolved), fields = (Array.isArray(resolved.fields) ? resolved.fields : []).map(objectValue);
    const byPath = new Map(fields.map((field) => [field.path, field])), placed = new Set(), groups = [];
    for (const home of (Array.isArray(resolved.homes) ? resolved.homes : []).map(objectValue)) {
      // A field two of the record's homes declare is shown once, under the first.
      const own = (Array.isArray(home.fields) ? home.fields : []).filter((path) => byPath.has(path) && !placed.has(path)).map((path) => { placed.add(path); return byPath.get(path); });
      if (own.length) groups.push({ id:`${cleanText(home.kind)}:${cleanText(home.id)}`, label:cleanText(home.name || home.id), tooltip:'', fields:own });
    }
    const rest = fields.filter((field) => !placed.has(field.path));
    if (rest.length) groups.push({ id:'unassigned', label:cleanText(options.unassignedLabel) || (groups.length ? 'Other' : ''), tooltip:'', fields:rest });
    return { groups, values:objectValue(resolved.values ?? options.values) };
  }
  function mountValuesForm(container, options = {}){
    if (!container) return null;
    injectEditorCss(); injectSurfaceCss();
    const readOnly = options.readOnly === true;
    let { groups, values } = valueGroups(options);
    let initial = clone(values), prepared = [];
    const locked = (def) => readOnly || def.read_only || !!def.calculation || ['formula', 'platform_phone'].includes(def.type);
    const lockReason = (def) => def.type === 'platform_phone' ? 'Assigned by the phone system' : def.calculation || def.type === 'formula' ? 'Calculated' : 'Read only';
    const prepare = (field) => {
      const def = withReferences({ ...field, read_only:field.read_only === true || field.writable === false }, options.references);
      def.also = (Array.isArray(field.homes) ? field.homes : []).slice(1).map((home) => cleanText(home.name || home.id)).filter(Boolean);
      return def;
    };
    const shownValue = (def) => { const stored = valueAtPath(values, def.path); return stored === undefined ? clone(def.default_value) : stored; };
    const fieldHtml = (def) => {
      const fixed = locked(def), value = shownValue(def);
      const tips = `${tipHtml(def.description)}${def.also.length ? tipHtml(`Also from ${def.also.join(', ')}`, 'fa-layer-group') : ''}${def.private ? tipHtml('Private', 'fa-eye-slash') : ''}${fixed && !readOnly ? tipHtml(lockReason(def), 'fa-lock') : ''}`;
      const body = fixed ? `<div class="fm-cfx-ro" data-fm-cfx-readonly="${escapeHtml(def.path)}">${renderValue(def, value, options)}</div>` : inputHtml(def, value);
      return `<div class="fm-cf-field fm-cfx-field${def.layout === 'full' ? ' wide' : ''}" data-layout="${escapeHtml(def.layout)}" data-custom-field-path="${escapeHtml(def.path)}" data-fm-cfx-type="${escapeHtml(def.type)}"><label class="fm-cf-label"><span>${escapeHtml(def.label)}${def.required && !fixed ? ' <em role="img" aria-label="Required">*</em>' : ''}</span>${tips}</label>${body}</div>`;
    };
    const editable = () => prepared.flatMap((group) => group.defs).filter((def) => !locked(def));
    const fieldNode = (path) => [...container.querySelectorAll('[data-custom-field-path]')].find((node) => node.dataset.customFieldPath === path) || null;
    const getValues = () => editorValues(container.querySelector('[data-fm-cfx]'), { custom_field_values:clone(values) }, 'organization');
    const untouchedRange = (def) => def.type === 'slider' && !!fieldNode(def.path)?.querySelector('[data-fm-cfx-unset]');
    const getChanges = () => {
      const current = getValues(), changes = {};
      for (const def of editable()) {
        if (untouchedRange(def)) continue;
        const next = valueAtPath(current, def.path);
        if (!sameFor(def, next, valueAtPath(initial, def.path)) && !(valueAtPath(initial, def.path) === undefined && sameFor(def, next, def.default_value))) changes[def.path] = next === '' || next === undefined ? null : next;
      }
      return changes;
    };
    const setErrors = (messages = {}) => {
      for (const [path, message] of Object.entries(objectValue(messages))) {
        const node = fieldNode(path); if (!node) continue;
        node.querySelectorAll('[data-fm-cf-error]').forEach((old) => old.remove());
        node.querySelector('[data-fm-cf-input]')?.classList.add('fm-cf-invalid');
        node.insertAdjacentHTML('beforeend', `<span class="fm-cf-error" data-fm-cf-error role="alert">${escapeHtml(message)}</span>`);
      }
    };
    const validate = () => {
      const scope = container.querySelector('[data-fm-cfx]');
      const result = validateEditor(scope, { custom_field_values:clone(values) }, 'organization', editable());
      const errors = result.errors.map((error) => ({ path:error.key, message:error.message }));
      for (const def of editable()) if (def.required && untouchedRange(def)) { errors.push({ path:def.path, message:`${def.label} is required.` }); setErrors({ [def.path]:`${def.label} is required.` }); }
      scope?.querySelectorAll('[aria-invalid]').forEach((node) => node.removeAttribute('aria-invalid'));
      scope?.querySelectorAll('.fm-cf-invalid').forEach((node) => node.setAttribute('aria-invalid', 'true'));
      return { valid:!errors.length, values:result.values, errors };
    };
    const render = () => {
      prepared = groups.map((group) => ({ ...group, defs:group.fields.map(prepare).filter((def) => def.enabled !== false && !def.background_only) })).filter((group) => group.defs.length);
      if (!prepared.length) { container.innerHTML = `<div class="fm-cfx" data-fm-cfx><div class="fm-cfx-empty">${escapeHtml(options.emptyText || 'No fields')}</div></div>`; return; }
      const canSave = typeof options.onSave === 'function' && editable().length > 0;
      container.innerHTML = `<div class="fm-cfx" data-fm-cfx>${prepared.map((group) => `<section class="fm-cfx-group" data-fm-cfx-group="${escapeHtml(group.id)}"${group.label ? ` aria-label="${escapeHtml(group.label)}"` : ''}>${group.label ? `<h4 class="fm-cfx-group-title"><span>${escapeHtml(group.label)}</span>${tipHtml(group.tooltip)}</h4>` : ''}<div class="fm-cfx-grid">${group.defs.map(fieldHtml).join('')}</div></section>`).join('')}${canSave ? '<div class="fm-cfx-foot"><button type="button" class="fm-cf-save" data-fm-cfx-save>Save</button><span class="fm-cf-status" data-fm-cfx-status role="status"></span></div>' : ''}</div>`;
      const scope = container.querySelector('[data-fm-cfx]');
      // Titles are the accessible names of their controls.
      scope.querySelectorAll('[data-custom-field-path]').forEach((node) => { const title = node.querySelector('.fm-cf-label span')?.textContent.replace(/\s*\*$/, '') || ''; node.querySelectorAll('input,select,textarea').forEach((control) => { if (!control.getAttribute('aria-label')) control.setAttribute('aria-label', title); }); });
      wireEditorBehaviour(scope);
      scope.querySelector('[data-fm-cfx-save]')?.addEventListener('click', save);
    };
    const notify = () => { if (typeof options.onChange === 'function') options.onChange({ values:getValues(), changes:getChanges() }); };
    async function save(){
      const button = container.querySelector('[data-fm-cfx-save]'), status = container.querySelector('[data-fm-cfx-status]');
      const checked = validate();
      if (!checked.valid) { status.textContent = checked.errors[0].message; fieldNode(checked.errors[0].path)?.querySelector('input,select,textarea,button')?.focus?.(); return; }
      const changes = getChanges();
      if (!Object.keys(changes).length) { status.textContent = 'No changes'; return; }
      button.disabled = true; status.textContent = 'Saving…';
      try {
        await options.onSave(changes, checked.values);
        values = checked.values; initial = clone(values);
        status.textContent = 'Saved';
      } catch (error) {
        status.textContent = error?.message || 'Could not save';
        const path = error?.details?.path || error?.path;
        if (path) setErrors({ [path]:error.message });
      } finally { button.disabled = false; }
    }
    const onEdit = (event) => { if (event.target.closest?.('[data-fm-cfx]')) notify(); };
    container.addEventListener('input', onEdit);
    container.addEventListener('change', onEdit);
    render();
    return {
      getValues, getChanges, validate, setErrors,
      setValues(next){ values = objectValue(next); initial = clone(values); render(); },
      destroy(){ container.removeEventListener('input', onEdit); container.removeEventListener('change', onEdit); container.innerHTML = ''; }
    };
  }

  // ---- (a) The definitions editor for one home ----
  function mountDefinitionsEditor(container, options = {}){
    if (!container) return null;
    injectEditorCss(); injectSurfaceCss();
    const readOnly = options.readOnly === true;
    const allowed = TYPE_CATALOG.filter((type) => !type.managed && (!Array.isArray(options.types) || options.types.includes(type.value)));
    const info = (type) => TYPE_BY_VALUE.get(type) || TYPE_BY_VALUE.get('text');
    let rows = [], retired = [], openId = '', errors = new Map(), baseline = '', sequence = 0, dragId = '', notice = '';
    const toRow = (raw, persisted) => {
      const source = objectValue(raw), def = normalizeDefinition(source, sequence);
      return { id:`cfd_${++sequence}`, raw:clone(source), def, persisted, pathTouched:persisted, confirming:false, schemaText:JSON.stringify(objectValue(source.schema), null, 2) };
    };
    const output = (row, index) => {
      const def = row.def, out = { ...row.raw };
      for (const key of ['value_schema', 'writable', 'homes', 'all_read_permissions', 'all_write_permissions', 'home_kind', 'department_choices', 'reference_choices', 'assignable_subjects']) delete out[key];
      Object.assign(out, { path:def.path, key:def.path, label:cleanText(def.label), type:def.type, description:def.description, required:def.required, private:def.private, read_only:def.read_only, order:index });
      const keep = (name, wanted, value) => { if (wanted) out[name] = value; else delete out[name]; };
      keep('placeholder', !!def.placeholder, def.placeholder);
      keep('cardinality', MANY_TYPES.has(def.type), def.cardinality);
      keep('options', CHOICE_TYPES.has(def.type), def.options.map((option) => option.label === option.value && !option.color ? option.value : { value:option.value, label:option.label, ...(option.color ? { color:option.color } : {}) }));
      for (const name of ['min', 'max', 'step']) keep(name, NUMBER_TYPES.has(def.type) && def[name] != null, def[name]);
      keep('currency', def.type === 'currency', def.currency);
      keep('formula', def.type === 'formula', def.formula);
      let schema = objectValue(row.raw.schema); try { const parsed = JSON.parse(row.schemaText || '{}'); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) schema = parsed; } catch (_) {}
      keep('schema', SCHEMA_TYPES.has(def.type) && Object.keys(schema).length > 0, schema);
      keep('default_value', !NO_DEFAULT_TYPES.has(def.type) && !blankFor(def, def.default_value), clone(def.default_value));
      if (options.entity) out.entity = options.entity;
      if (objectValue(options.home).kind) out.home = { kind:options.home.kind, id:options.home.id };
      return out;
    };
    const getFields = () => rows.map(output);
    const rowOf = (node) => rows.find((row) => row.id === node?.closest?.('[data-cfd-row]')?.dataset.cfdRow) || null;
    const freshPath = (label) => {
      const base = normalizePath(label, 'field'), taken = new Set([...rows, ...retired].map((row) => row.def.path));
      let path = base, n = 1; while (taken.has(path)) path = `${base}_${++n}`;
      return path;
    };

    const control = (row, name, title, tooltip, inner, wide = false) => `<div class="fm-cf-field fm-cfd-field${wide ? ' wide' : ''}" data-cfd-field="${name}"><label class="fm-cf-label"><span>${escapeHtml(title)}</span>${tipHtml(tooltip)}</label>${inner}${errors.get(row.id)?.[name] ? `<span class="fm-cf-error" data-fm-cf-error role="alert">${escapeHtml(errors.get(row.id)[name])}</span>` : ''}</div>`;
    const toggle = (name, title, tooltip, on, off) => `<label class="fm-cfd-toggle"><input type="checkbox" name="${name}"${on ? ' checked' : ''}${off ? ' disabled' : ''}><span>${escapeHtml(title)}</span>${tipHtml(tooltip)}</label>`;
    const detailHtml = (row) => {
      const def = row.def, off = readOnly ? ' disabled' : '', text = (name, value, extra = '') => `<input class="fm-cf-input" name="${name}" value="${escapeHtml(value ?? '')}" aria-label="${escapeHtml(name)}"${extra}${off}>`;
      const managed = !allowed.some((type) => type.value === def.type);
      const typeOptions = [...(managed ? [info(def.type)] : []), ...allowed].map((type) => `<option value="${escapeHtml(type.value)}"${type.value === def.type ? ' selected' : ''}>${escapeHtml(type.label)}</option>`).join('');
      const parts = [
        control(row, 'label', 'Title', '', `<input class="fm-cf-input" name="label" value="${escapeHtml(def.label)}" maxlength="120" aria-label="Title"${off}>`),
        control(row, 'path', 'Key', 'The stable name values are stored under. It cannot change once the field is saved.', `<input class="fm-cf-input" name="path" value="${escapeHtml(def.path)}" spellcheck="false" autocapitalize="off" aria-label="Key"${row.persisted || readOnly ? ' disabled' : ''}>`),
        control(row, 'type', 'Type', info(def.type).hint, `<span class="fm-cf-select-wrap"><select class="fm-cf-input" name="type" aria-label="Type"${managed || readOnly ? ' disabled' : ''}>${typeOptions}</select><i class="fas fa-chevron-down fm-cf-select-chevron" aria-hidden="true"></i></span>`),
        control(row, 'description', 'Hint', 'Shown as a tooltip beside the title', `<input class="fm-cf-input" name="description" value="${escapeHtml(def.description)}" maxlength="400" aria-label="Hint"${off}>`)
      ];
      if (CHOICE_TYPES.has(def.type)) parts.push(control(row, 'options', 'Choices', 'What people can pick, in this order', `<div class="fm-cfd-choices" data-cfd-choices>${def.options.map((option, index) => `<div class="fm-cfd-choice" data-cfd-choice><input class="fm-cf-input" name="choice" value="${escapeHtml(option.label)}" data-choice-value="${escapeHtml(option.label === option.value ? '' : option.value)}" data-choice-color="${escapeHtml(option.color)}" aria-label="Choice ${index + 1}"${off}>${readOnly ? '<span></span>' : `<button type="button" class="fm-cfd-icon" data-cfd-choice-remove aria-label="Remove choice ${index + 1}"><i class="fas fa-xmark" aria-hidden="true"></i></button>`}</div>`).join('')}${def.options.length ? '' : '<div class="fm-cfd-empty">No choices yet</div>'}${readOnly ? '' : '<div><button type="button" class="fm-cfd-btn" data-cfd-choice-add><i class="fas fa-plus" aria-hidden="true"></i> Add choice</button></div>'}</div>`, true));
      if (NUMBER_TYPES.has(def.type)) {
        parts.push(control(row, 'min', 'Minimum', '', `<input class="fm-cf-input" type="number" step="any" name="min" value="${def.min ?? ''}" aria-label="Minimum"${off}>`));
        parts.push(control(row, 'max', 'Maximum', '', `<input class="fm-cf-input" type="number" step="any" name="max" value="${def.max ?? ''}" aria-label="Maximum"${off}>`));
        parts.push(control(row, 'step', 'Step', 'Values must be a multiple of this', `<input class="fm-cf-input" type="number" step="any" min="0" name="step" value="${def.step ?? ''}" aria-label="Step"${off}>`));
        if (def.type === 'currency') parts.push(control(row, 'currency', 'Currency', '', `<span class="fm-cf-select-wrap"><select class="fm-cf-input" name="currency" aria-label="Currency"${off}>${['USD', 'CAD', 'EUR', 'GBP', 'AUD'].map((code) => `<option value="${code}"${def.currency === code ? ' selected' : ''}>${code}</option>`).join('')}</select><i class="fas fa-chevron-down fm-cf-select-chevron" aria-hidden="true"></i></span>`));
      }
      if (def.type === 'formula') parts.push(control(row, 'formula', 'Formula', 'Put another numeric field’s key inside double braces, for example {{hours}} * {{rate}}', text('formula', def.formula), true));
      if (SCHEMA_TYPES.has(def.type)) parts.push(control(row, 'schema', 'Structure', 'A JSON Schema for the parts of this value: properties, items, required and limits', `<textarea class="fm-cf-input" name="schema" rows="6" spellcheck="false" aria-label="Structure"${off}>${escapeHtml(row.schemaText)}</textarea>`, true));
      if (!NO_DEFAULT_TYPES.has(def.type) && !SCHEMA_TYPES.has(def.type)) parts.push(control(row, 'default_value', 'Default', 'Used until someone enters a value', `<div data-cfd-default>${inputHtml(withReferences({ ...def, id:`${row.id}_default`, key:'default', path:'default', required:false, read_only:readOnly, calculation:null }, options.references), def.default_value)}</div>`, def.layout === 'full'));
      parts.push(`<div class="fm-cfd-toggles">${toggle('required', 'Required', 'A value must be entered when this record’s fields are saved', def.required, readOnly || ['formula', 'platform_phone'].includes(def.type))}${MANY_TYPES.has(def.type) ? toggle('many', 'Several', 'Let people choose more than one', def.cardinality === 'many', readOnly) : ''}${toggle('private', 'Private', 'Only people who manage company settings can see it', def.private, readOnly)}${toggle('read_only', 'Read only', 'People can see the value and cannot change it', def.read_only, readOnly || ['formula', 'platform_phone'].includes(def.type) || !!def.calculation)}</div>`);
      const general = errors.get(row.id)?._;
      return `<div class="fm-cfd-detail" data-cfd-detail>${general ? `<div class="fm-cf-error" data-fm-cf-error role="alert">${escapeHtml(general)}</div>` : ''}<div class="fm-cfd-grid">${parts.join('')}</div></div>`;
    };
    const rowHtml = (row, index) => {
      const def = row.def, type = info(def.type), open = row.id === openId, title = cleanText(def.label) || 'Untitled field';
      const badge = (label, inner) => `<span class="fm-cfd-badge" role="img" aria-label="${escapeHtml(label)}" data-fm-tooltip="${escapeHtml(label)}">${inner}</span>`;
      const badges = `${def.required ? badge('Required', '*') : ''}${def.private ? badge('Private', '<i class="fas fa-eye-slash" aria-hidden="true"></i>') : ''}${def.read_only ? badge('Read only', '<i class="fas fa-lock" aria-hidden="true"></i>') : ''}`;
      const actions = readOnly ? '' : row.confirming
        ? `<span class="fm-cfd-confirm"><button type="button" class="fm-cfd-btn danger" data-cfd-retire-confirm aria-label="Retire ${escapeHtml(title)}" data-fm-tooltip="Saved values are kept and no longer shown">Retire</button><button type="button" class="fm-cfd-btn" data-cfd-retire-cancel>Keep</button></span>`
        : `<span class="fm-cfd-actions"><button type="button" class="fm-cfd-icon" data-cfd-up aria-label="Move ${escapeHtml(title)} up" data-fm-tooltip="Move up"${index === 0 ? ' disabled' : ''}><i class="fas fa-arrow-up" aria-hidden="true"></i></button><button type="button" class="fm-cfd-icon" data-cfd-down aria-label="Move ${escapeHtml(title)} down" data-fm-tooltip="Move down"${index === rows.length - 1 ? ' disabled' : ''}><i class="fas fa-arrow-down" aria-hidden="true"></i></button><button type="button" class="fm-cfd-icon" data-cfd-retire aria-label="${row.persisted ? 'Retire' : 'Remove'} ${escapeHtml(title)}" data-fm-tooltip="${row.persisted ? 'Retire this field' : 'Remove this field'}"><i class="fas ${row.persisted ? 'fa-box-archive' : 'fa-trash'}" aria-hidden="true"></i></button></span>`;
      return `<li class="fm-cfd-row" data-cfd-row="${row.id}" data-cfd-path="${escapeHtml(def.path)}"${open ? ' data-open="true"' : ''}${errors.has(row.id) ? ' data-invalid="true"' : ''}><div class="fm-cfd-summary">${readOnly ? '' : '<span class="fm-cfd-grip" draggable="true" data-cfd-grip role="img" aria-label="Drag to reorder" data-fm-tooltip="Drag to reorder"><i class="fas fa-grip-vertical" aria-hidden="true"></i></span>'}<span class="fm-cfd-type" role="img" aria-label="${escapeHtml(type.label)}" data-fm-tooltip="${escapeHtml(`${type.label}: ${type.hint}`)}"><i class="fas ${type.icon}" aria-hidden="true"></i></span><button type="button" class="fm-cfd-title" data-cfd-open aria-expanded="${open}">${escapeHtml(title)}</button>${badges}${actions}</div>${open ? detailHtml(row) : ''}</li>`;
    };
    const render = (focus) => {
      const canSave = typeof options.onSave === 'function' && !readOnly;
      container.innerHTML = `<div class="fm-cfd" data-fm-cfd>
        <div class="fm-cfd-head"><strong>${escapeHtml(options.title || 'Fields')}</strong>${readOnly ? '' : '<button type="button" class="fm-cfd-btn" data-cfd-add><i class="fas fa-plus" aria-hidden="true"></i> Add field</button>'}</div>
        ${rows.length ? `<ol class="fm-cfd-list" data-cfd-list>${rows.map(rowHtml).join('')}</ol>` : '<div class="fm-cfd-empty" data-cfd-empty>No fields yet</div>'}
        ${retired.length ? `<details class="fm-cfd-retired" data-cfd-retired open><summary>Retiring (${retired.length})</summary><ul>${retired.map((row) => `<li data-cfd-retired-row="${row.id}"><span>${escapeHtml(row.def.label)}</span><button type="button" class="fm-cfd-btn" data-cfd-restore aria-label="Restore ${escapeHtml(row.def.label)}">Restore</button></li>`).join('')}</ul></details>` : ''}
        ${canSave || notice ? `<div class="fm-cfd-foot">${canSave ? '<button type="button" class="fm-cf-save" data-cfd-save>Save</button>' : ''}<span class="fm-cf-status" data-cfd-status role="status">${escapeHtml(notice)}</span></div>` : ''}
      </div>`;
      const scope = container.querySelector('[data-fm-cfd]');
      scope.querySelectorAll('[data-cfd-default]').forEach(wireEditorBehaviour);
      if (focus) [...scope.querySelectorAll('[data-cfd-row]')].find((node) => node.dataset.cfdRow === focus.row)?.querySelector(focus.selector)?.focus?.();
    };
    const changed = () => { notice = ''; if (typeof options.onChange === 'function') options.onChange(getFields()); };
    const readChoices = (node) => normalizeOptions([...node.closest('[data-cfd-row]').querySelectorAll('[data-cfd-choice] input')].map((input) => ({ label:cleanText(input.value), value:cleanText(input.dataset.choiceValue) || cleanText(input.value), color:input.dataset.choiceColor })).filter((option) => option.label));
    const readDefault = (row, node) => { row.def.default_value = coerceDefault(valueAtPath(editorValues(node.closest('[data-cfd-default]'), {}, 'organization'), 'default'), row.def.type); };

    const onInput = (event) => {
      const target = event.target, row = rowOf(target);
      if (!row || readOnly || !target.closest('[data-cfd-detail]')) return;
      const def = row.def, name = target.name;
      if (target.closest('[data-cfd-default]')) readDefault(row, target);
      else if (name === 'label') {
        def.label = target.value;
        if (!row.pathTouched) { def.path = def.key = freshPathFor(row, target.value); const path = target.closest('[data-cfd-row]').querySelector('[name="path"]'); if (path) path.value = def.path; target.closest('[data-cfd-row]').dataset.cfdPath = def.path; }
        const title = target.closest('[data-cfd-row]').querySelector('[data-cfd-open]'); if (title) title.textContent = cleanText(def.label) || 'Untitled field';
      }
      else if (name === 'path') { row.pathTouched = true; def.path = def.key = cleanText(target.value); target.closest('[data-cfd-row]').dataset.cfdPath = def.path; }
      else if (name === 'description') def.description = cleanText(target.value);
      else if (name === 'formula') def.formula = cleanText(target.value);
      else if (name === 'schema') row.schemaText = target.value;
      else if (['min', 'max', 'step'].includes(name)) def[name] = optionalNumber(target.value, name === 'step');
      else if (name === 'choice') def.options = readChoices(target);
      else return;
      changed();
    };
    const freshPathFor = (row, label) => { const others = new Set([...rows, ...retired].filter((other) => other !== row).map((other) => other.def.path)); const base = normalizePath(label, 'field'); let path = base, n = 1; while (others.has(path)) path = `${base}_${++n}`; return path; };
    const onChange = (event) => {
      const target = event.target, row = rowOf(target);
      if (!row || readOnly || !target.closest('[data-cfd-detail]')) return;
      const def = row.def, name = target.name;
      if (target.closest('[data-cfd-default]')) { readDefault(row, target); changed(); return; }
      if (name === 'type') {
        row.def = normalizeDefinition({ ...output(row, rows.indexOf(row)), type:target.value, default_value:undefined, read_only:false });
        errors.delete(row.id);
      }
      else if (name === 'required') def.required = target.checked;
      else if (name === 'private') def.private = target.checked;
      else if (name === 'read_only') def.read_only = target.checked;
      else if (name === 'many') { def.cardinality = target.checked ? 'many' : 'one'; def.default_value = coerceDefault(undefined, def.type); }
      else if (name === 'currency') def.currency = target.value;
      else return;
      changed();
      render({ row:row.id, selector:`[name="${name}"]` });
    };
    const move = (row, delta) => { const from = rows.indexOf(row), to = from + delta; if (to < 0 || to >= rows.length) return false; rows.splice(to, 0, rows.splice(from, 1)[0]); return true; };
    const onClick = (event) => {
      const target = event.target, hit = (selector) => target.closest?.(selector);
      if (!hit('[data-fm-cfd]')) return;
      if (hit('[data-cfd-save]')) { save(); return; }
      if (readOnly && !hit('[data-cfd-open]')) return;
      if (hit('[data-cfd-add]')) {
        const row = toRow({ label:'New field', type:allowed.some((type) => type.value === 'text') ? 'text' : allowed[0]?.value, path:freshPath('New field') }, false);
        rows.push(row); openId = row.id; changed(); render({ row:row.id, selector:'[name="label"]' });
        container.querySelector(`[data-cfd-row="${row.id}"] [name="label"]`)?.select?.();
        return;
      }
      const restore = hit('[data-cfd-restore]');
      if (restore) { const id = restore.closest('[data-cfd-retired-row]').dataset.cfdRetiredRow, row = retired.find((entry) => entry.id === id); retired = retired.filter((entry) => entry !== row); rows.push(row); changed(); render(); return; }
      const row = rowOf(target); if (!row) return;
      if (hit('[data-cfd-open]')) { openId = openId === row.id ? '' : row.id; render({ row:row.id, selector:'[data-cfd-open]' }); }
      else if (hit('[data-cfd-up]')) { if (move(row, -1)) { changed(); render({ row:row.id, selector:rows.indexOf(row) === 0 ? '[data-cfd-down]' : '[data-cfd-up]' }); } }
      else if (hit('[data-cfd-down]')) { if (move(row, 1)) { changed(); render({ row:row.id, selector:rows.indexOf(row) === rows.length - 1 ? '[data-cfd-up]' : '[data-cfd-down]' }); } }
      else if (hit('[data-cfd-retire]')) {
        if (row.persisted) { row.confirming = true; render({ row:row.id, selector:'[data-cfd-retire-confirm]' }); }
        else { rows = rows.filter((entry) => entry !== row); errors.delete(row.id); changed(); render(); }
      }
      else if (hit('[data-cfd-retire-cancel]')) { row.confirming = false; render({ row:row.id, selector:'[data-cfd-retire]' }); }
      else if (hit('[data-cfd-retire-confirm]')) { row.confirming = false; rows = rows.filter((entry) => entry !== row); retired.push(row); errors.delete(row.id); if (openId === row.id) openId = ''; changed(); render(); }
      else if (hit('[data-cfd-choice-add]')) { row.def.options = [...readChoices(target), { value:'', label:'', color:'' }]; const count = row.def.options.length; render(); const inputs = container.querySelectorAll(`[data-cfd-row="${row.id}"] [data-cfd-choice] input`); inputs[count - 1]?.focus(); row.def.options = row.def.options.filter((option) => option.label); }
      else if (hit('[data-cfd-choice-remove]')) { hit('[data-cfd-choice]').remove(); row.def.options = readChoices(container.querySelector(`[data-cfd-row="${row.id}"] [data-cfd-choices]`)); changed(); render({ row:row.id, selector:'[data-cfd-choice-add]' }); }
    };
    const onDragStart = (event) => { const row = event.target.closest?.('[data-cfd-grip]') && rowOf(event.target); if (!row) return; dragId = row.id; event.dataTransfer?.setData('text/plain', row.id); if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'; };
    const onDragOver = (event) => { const over = dragId && event.target.closest?.('[data-cfd-row]'); if (!over) return; event.preventDefault(); container.querySelectorAll('[data-dragover]').forEach((node) => node.removeAttribute('data-dragover')); over.setAttribute('data-dragover', 'true'); };
    const onDrop = (event) => {
      const over = dragId && rowOf(event.target), dragged = rows.find((row) => row.id === dragId); dragId = '';
      if (!over || !dragged || over === dragged) { container.querySelectorAll('[data-dragover]').forEach((node) => node.removeAttribute('data-dragover')); return; }
      event.preventDefault();
      rows = rows.filter((row) => row !== dragged); rows.splice(rows.indexOf(over) + (event.offsetY > (event.target.closest('[data-cfd-row]').offsetHeight / 2) ? 1 : 0), 0, dragged);
      changed(); render();
    };
    const validate = () => {
      errors = new Map();
      const seen = [];
      rows.forEach((row) => {
        const def = row.def, found = {};
        if (!cleanText(def.label)) found.label = 'Give the field a title.';
        if (!/^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/.test(def.path) || def.path.split('.').length > 12 || def.path.split('.').some((part) => part.length > 64)) found.path = 'Use lowercase letters, numbers, _ or -, with dots between parts.';
        else {
          const clash = seen.find((other) => other === def.path || other.startsWith(`${def.path}.`) || def.path.startsWith(`${other}.`));
          if (clash) found.path = clash === def.path ? 'Another field here already uses this key.' : 'This key overlaps another field’s key.';
          seen.push(def.path);
        }
        if (CHOICE_TYPES.has(def.type)) {
          if (!def.options.length) found.options = 'Add at least one choice.';
          else if (new Set(def.options.map((option) => option.value)).size !== def.options.length) found.options = 'Each choice must be different.';
        }
        if (def.type === 'formula' && !cleanText(def.formula)) found.formula = 'Enter the formula.';
        if (NUMBER_TYPES.has(def.type) && def.min != null && def.max != null && def.min > def.max) found.max = 'The maximum is below the minimum.';
        if (SCHEMA_TYPES.has(def.type)) { try { const parsed = JSON.parse(row.schemaText || '{}'); if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('shape'); } catch (_) { found.schema = 'Enter a JSON object.'; } }
        if (!NO_DEFAULT_TYPES.has(def.type) && !blankFor(def, def.default_value)) {
          const value = def.default_value;
          if (['select', 'radio'].includes(def.type) && !def.options.some((option) => option.value === cleanText(value))) found.default_value = 'The default must be one of the choices.';
          else if (def.type === 'multiselect' && value.some((item) => !def.options.some((option) => option.value === cleanText(item)))) found.default_value = 'The default must be among the choices.';
          else if (NUMBER_TYPES.has(def.type) && (!Number.isFinite(Number(value)) || (def.type === 'integer' && !Number.isInteger(Number(value))) || (def.min != null && Number(value) < def.min) || (def.max != null && Number(value) > def.max))) found.default_value = 'The default is outside what this field allows.';
          else if (typeof value === 'string' && ['date', 'datetime', 'timezone', 'email', 'phone', 'url'].includes(def.type) && !validFormat(def.type, value)) found.default_value = `The default must be a valid ${info(def.type).label.toLowerCase()}.`;
        }
        if (Object.keys(found).length) errors.set(row.id, found);
      });
      const list = rows.flatMap((row) => Object.entries(errors.get(row.id) || {}).map(([field, message]) => ({ path:row.def.path, field, message })));
      if (errors.size && !errors.has(openId)) openId = rows.find((row) => errors.has(row.id)).id;
      render();
      return { valid:!errors.size, errors:list };
    };
    const setErrors = (messages = {}) => {
      const unknown = [];
      for (const [path, message] of Object.entries(objectValue(messages))) {
        const row = rows.find((entry) => entry.def.path === path);
        if (row) { errors.set(row.id, { ...errors.get(row.id), _:message }); openId = row.id; } else unknown.push(message);
      }
      if (unknown.length) notice = unknown.join(' ');
      render();
    };
    const settle = () => { rows.forEach((row) => { row.persisted = true; row.pathTouched = true; }); retired = []; errors = new Map(); baseline = JSON.stringify(getFields()); };
    async function save(){
      const checked = validate();
      if (!checked.valid) { notice = checked.errors[0].message; render(); return; }
      const fields = getFields();
      notice = 'Saving…'; render();
      const button = container.querySelector('[data-cfd-save]'); if (button) button.disabled = true;
      try {
        const next = await options.onSave(fields);
        if (Array.isArray(next)) { rows = next.map((field) => toRow(field, true)); openId = ''; }
        settle(); notice = 'Saved'; render();
      } catch (error) {
        notice = error?.message || 'Could not save';
        const path = error?.details?.path || error?.path;
        if (path && rows.some((row) => row.def.path === path)) setErrors({ [path]:error.message }); else render();
      }
    }
    const setFields = (fields) => { rows = (Array.isArray(fields) ? fields : []).map((field) => toRow(field, true)); retired = []; errors = new Map(); openId = ''; notice = ''; baseline = JSON.stringify(getFields()); render(); };
    const listeners = [['input', onInput], ['change', onChange], ['click', onClick], ['dragstart', onDragStart], ['dragover', onDragOver], ['drop', onDrop]];
    listeners.forEach(([type, handler]) => container.addEventListener(type, handler));
    setFields(options.fields);
    return {
      getFields, setFields, validate, setErrors,
      isDirty:() => JSON.stringify(getFields()) !== baseline,
      destroy(){ listeners.forEach(([type, handler]) => container.removeEventListener(type, handler)); container.innerHTML = ''; }
    };
  }

  root.FirstMateCustomFields = {
    __initialized:true,
    MODULE_ID,
    VALUE_KEY,
    PROJECT_COMPAT_VALUE_KEY,
    CONTACT_VALUE_KEY,
    TYPE_CATALOG:clone(TYPE_CATALOG),
    schemaError, validFormat, structuredHtml, structuredValue, inputHtml, wireStructured, mountOrganizationValues, mountUserValues,
    mountDefinitionsEditor, mountValuesForm, renderValue, renderValueText, mountValue, withReferences,
    normalizeDefinition,
    normalizeModule,
    normalizePath,
    load,
    saveDefinitions,
    cachedFields,
    definitionsFor,
    projectSchema,
    fieldsFor,
    formulaFields,
    valuesForFormula,
    valueFor,
    rawValues,
    valueAtPath,
    setValueAtPath,
    editorValues,
    setMediaValue,
    validateEditor,
    applyValues,
    renderEditor,
    formatValue,
    scopeEntries,
    mountSettings,
    appliesTo,
    scopeTokens
  };
  load().catch(() => null);
})();
