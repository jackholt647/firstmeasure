/* The company's brand in one band (logo, colors, fonts), shared by Settings › Company and Template Studio's Brand tab,
 * and its one browser model (PlatformBrandKit.model), which every page that shows the brand reads and changes. The logo shape and fill apply to the logo
 * itself (clipped, no padding); logo_display keeps its stored keys (shape, rounded_corners, background_color). */
(function(root){
  'use strict';
  const DEFAULT_FONTS = ['Montserrat','Inter','Roboto','Open Sans','Lato','Poppins','Source Sans 3','Arial'];
  const SCRIPT_URL = document.currentScript?.src || '';
  const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const hex = (value, fallback = '#FFFFFF') => /^#[0-9a-f]{6}$/i.test(String(value || '')) ? String(value).toUpperCase() : fallback;
  const displayValue = (value) => ({
    background_color: hex(value?.background_color || value?.backgroundColor, '#FFFFFF'),
    shape: value?.shape === 'circle' ? 'circle' : 'square',
    rounded_corners: value?.rounded_corners !== false && value?.roundedCorners !== false
  });
  const mix = (color, other, share) => `#${[1, 3, 5].map((at) => Math.round(parseInt(color.slice(at, at + 2), 16) * (1 - share) + parseInt(other.slice(at, at + 2), 16) * share).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
  /** The six colors of a brand: the two it chose, then the supporting ones stored, or shades of the two where none are. */
  function paletteOf(primary, secondary, stored){
    const p = hex(primary, '#D93025'), s = hex(secondary, '#202124'), own = Array.isArray(stored) ? stored : [];
    const shades = [p, s, mix(p, '#FFFFFF', .68), mix(p, '#000000', .28), mix(s, '#FFFFFF', .62), mix(s, '#000000', .24)];
    return shades.map((shade, index) => index < 2 ? shade : hex(own[index], shade));
  }
  function selectShape(current, choice){
    return {...displayValue(current),shape:choice === 'circle' ? 'circle' : 'square',rounded_corners:choice === 'rounded_square'};
  }
  const DEFAULT_LOGO = '/images/logo_red.png';
  function logoFromBranding(branding, orgId){
    const value = branding && typeof branding === 'object' ? branding : {};
    const canonical = String(value.logo || '').trim();
    if (canonical === DEFAULT_LOGO) return '';
    if (/^(https?:|blob:|data:|\/v1\/)/i.test(canonical)) return canonical;
    const direct = value.logo_node_url || value.logoNodeUrl || value.logo_url || value.logoUrl || value.companyLogo || value.brandLogo;
    if (direct) return String(direct).trim() === DEFAULT_LOGO ? '' : String(direct).trim();
    const mediaId = value.logo_media_id || value.logoMediaId || value.logo_media || value.logoMedia;
    if (mediaId && orgId && root.PlatformAPI?.media?.fileUrl) return root.PlatformAPI.media.fileUrl(orgId, mediaId, 'original');
    return canonical;
  }
  function resolveLogo(orgId, ...brandings){
    let logo = '';
    for (const branding of brandings) {
      const candidate = logoFromBranding(branding, orgId);
      if (!candidate) continue;
      if (logo && /(^|\/)organizations\/[^/?#]+\/logo\.png(?:[?#].*)?$/i.test(candidate)
          && (logo.includes('/v1/platform/') || /^https?:\/\//i.test(logo) || logo.startsWith('/v1/'))) continue;
      logo = candidate;
    }
    return logo;
  }
  function ensureStyles(){
    if (document.getElementById('fm-brand-kit-css')) return;
    const link = document.createElement('link');
    link.id = 'fm-brand-kit-css'; link.rel = 'stylesheet';
    const url = new URL('brand-kit.css', SCRIPT_URL || window.location.href);
    if (SCRIPT_URL.includes('?')) url.search = SCRIPT_URL.slice(SCRIPT_URL.indexOf('?'));
    link.href = url.toString(); document.head.appendChild(link);
  }
  const L = (key, fallback, vars) => {
    let value = root.PlatformLanguage?.text('brand-kit', key, fallback, vars) ?? fallback;
    for (const [name, replacement] of Object.entries(vars || {})) value = String(value).replace(`{${name}}`, String(replacement));
    return value;
  };
  // Named t(key, fallback) so that the Settings search index can read the band's words.
  const t = (key, fallback) => escape(L(key, fallback));
  // The logo opens its own row (other logos, shape, fill) under the band, and closes it again, wherever a band is drawn.
  function openLogo(kit, open = !kit.classList.contains('is-logo-open')){
    const button = kit.querySelector('[data-brand-logo]'), drawer = kit.querySelector('.fmbk-drawer');
    if (!button || !drawer) return;
    kit.classList.toggle('is-logo-open', open);
    button.setAttribute('aria-expanded', String(open));
    drawer.inert = !open;
  }
  if (typeof document !== 'undefined' && !root.__fmBrandKitLogoTaps) {
    root.__fmBrandKitLogoTaps = true;
    document.addEventListener('click', (event) => { const button = event.target?.closest?.('.fm-brand-kit [data-brand-logo]'); if (button) openLogo(button.closest('.fm-brand-kit')); });
  }
  /**
   * The band: logo, colors and fonts in one row, each changed in place. The same in Template Studio's Brand tab
   * (prefix ds) and Settings › Company (prefix cs), which finds its fields by these ids.
   */
  function markup(options = {}){
    ensureStyles();
    const prefix = /^[a-z][a-z0-9]*$/i.test(options.prefix || '') ? options.prefix : 'brand';
    const id = (name) => `${prefix}${name}`;
    const fonts = Array.from(new Set([...(options.fonts || []), ...DEFAULT_FONTS])).filter(Boolean);
    const fontOptions = fonts.map((font) => `<option value="${escape(font)}">${escape(font)}</option>`).join('');
    const color = (name, key, fallback) => `<div class="fmbk-color"><input type="color" class="cs-color" id="${id(name)}" aria-label="${t(key, fallback)}"><span><label for="${id(`${name}Hex`)}">${t(key, fallback)}</label><span class="fmbk-hex" id="${id(`${name}Chip`)}"><span class="hash">#</span><input id="${id(`${name}Hex`)}" maxlength="6" autocomplete="off" spellcheck="false"></span></span></div>`;
    const shapes = [['square', 'fmbk-square', 'logo_shape_square', 'Square'], ['rounded_square', 'fmbk-rounded', 'logo_shape_rounded', 'Rounded'], ['circle', 'fmbk-circle', 'logo_shape_circle', 'Circle']];
    return `<div class="fm-brand-kit" data-brandkit-root="${prefix}"><div class="fmbk-card">
      <div class="fmbk-band">
        <button type="button" class="fmbk-logo" data-brand-logo data-settings-autosave="off" aria-expanded="false" aria-controls="${id('LogoDrawer')}" aria-label="${t('m_a63c5a4c25569b', 'Logo')}"><span class="logo-stage" id="${id('LogoStage')}"><img id="${id('LogoPreviewImg')}" data-company-logo-preview alt=""><i class="fas fa-image" aria-hidden="true"></i></span><i class="fas fa-chevron-down" aria-hidden="true"></i></button>
        <div class="fmbk-colors" role="group" aria-label="${t('m_6bb25348173069', 'Color palette')}">${color('Primary', 'palette_primary', 'Primary')}${color('Secondary', 'palette_secondary', 'Secondary')}${options.extendedPalette !== false ? `<div class="brand-palette-strip" id="${id('PaletteStrip')}"></div>` : ''}</div>
        ${options.showFonts !== false ? `<div class="fmbk-fonts"><label><span>${t('font_headings', 'Headings')}</span><select id="${id('TitleFont')}" aria-label="${t('m_2d5dcb0d47abfa', 'Title font family')}"><option value="">${t('font_same', 'Same as text')}</option>${fontOptions}</select></label><label><span>${t('font_text', 'Text')}</span><select id="${id('BrandFont')}" aria-label="${t('m_a7c7218cc9ff52', 'Default font family')}">${fontOptions}</select></label></div>` : ''}
      </div>
      <div class="fmbk-drawer" id="${id('LogoDrawer')}" inert><div><div class="fmbk-logos">
        <label class="fmbk-btn" for="${id('LogoFile')}"><i class="fas fa-upload" aria-hidden="true"></i><span>${t('m_ac8bf335945352', ' Replace logo')}</span><input type="file" id="${id('LogoFile')}" accept="image/*"></label>
        ${options.advancedLogos !== false ? `<div class="alternate-logo-list" id="${id('AlternateLogoList')}"></div>
        <label class="fmbk-btn is-icon" for="${id('AlternateLogoFiles')}" title="${t('logo_add', 'Add a logo')}"><i class="fas fa-plus" aria-hidden="true"></i><input type="file" id="${id('AlternateLogoFiles')}" accept="image/*" multiple aria-label="${t('logo_add', 'Add a logo')}"></label>
        <span class="fmbk-grow"></span>
        <div class="fmbk-shapes" role="radiogroup" aria-label="${t('logo_shape', 'Logo shape')}">${shapes.map(([value, look, key, label]) => `<label title="${t(key, label)}"><input type="radio" name="${id('LogoShape')}" value="${value}" aria-label="${t(key, label)}"><i class="${look}" aria-hidden="true"></i></label>`).join('')}</div>
        <div class="fmbk-color"><input type="color" class="cs-color" id="${id('LogoBackground')}" aria-label="${t('logo_fill', 'Logo fill')}"><span><label for="${id('LogoBackgroundHex')}">${t('logo_fill', 'Logo fill')}</label><span class="fmbk-hex"><input id="${id('LogoBackgroundHex')}" maxlength="7" autocomplete="off" spellcheck="false"></span></span></div>` : ''}
      </div></div></div>
    </div></div>`;
  }
  function paletteTextColor(color){
    const value = hex(color, '#000000').slice(1);
    const r = parseInt(value.slice(0,2),16), g = parseInt(value.slice(2,4),16), b = parseInt(value.slice(4,6),16);
    return (r*299 + g*587 + b*114)/1000 > 160 ? '#172033' : '#FFFFFF';
  }
  function renderPalette(container, prefix, palette){
    const strip = container.querySelector(`#${prefix}PaletteStrip`);
    if (!strip) return;
    strip.innerHTML = (palette || []).slice(0,6).map((color,index) => {
      const titleKey = index === 0 ? 'palette_primary_title' : index === 1 ? 'palette_secondary_title' : 'palette_support_title';
      const titleFallback = index === 0 ? 'Primary: {color}' : index === 1 ? 'Secondary: {color}' : 'Support {number}: {color}';
      const editKey = index === 0 ? 'palette_edit_primary' : index === 1 ? 'palette_edit_secondary' : 'palette_edit_support';
      const editFallback = index === 0 ? 'Edit primary color' : index === 1 ? 'Edit secondary color' : 'Edit support {number} color';
      const values = { number:index-1, color };
      const fallback = text => text.replace(/\{(number|color)\}/g,(_,key)=>String(values[key]));
      const title = globalThis.PlatformLanguage?.text('brand-kit',titleKey,fallback(titleFallback),values) ?? fallback(titleFallback);
      const edit = globalThis.PlatformLanguage?.text('brand-kit',editKey,fallback(editFallback),values) ?? fallback(editFallback);
      return `<label class="brand-palette-swatch ${index < 2 ? 'blessed' : ''}" style="--swatch:${escape(color)};--swatch-text:${paletteTextColor(color)}" title="${escape(title)}"><input type="color" data-palette-direct="${index}" value="${escape(color)}" aria-label="${escape(edit)}"><span>${escape(color)}</span></label>`;
    }).join('');
  }
  function renderLogoAppearance(container, prefix, value){
    const display = displayValue(value);
    const stage = container.querySelector(`#${prefix}LogoStage`);
    if (stage) { stage.style.setProperty('--logo-bg',display.background_color); stage.style.setProperty('--logo-radius',display.rounded_corners ? '14px' : '0px'); stage.classList.toggle('circle',display.shape === 'circle'); }
    const background = container.querySelector(`#${prefix}LogoBackground`);
    const backgroundHex = container.querySelector(`#${prefix}LogoBackgroundHex`);
    if (background) background.value = display.background_color;
    if (backgroundHex) backgroundHex.value = display.background_color;
    container.querySelectorAll(`input[name="${prefix}LogoShape"]`).forEach((input) => { input.checked = input.value === (display.shape === 'circle' ? 'circle' : display.rounded_corners ? 'rounded_square' : 'square'); });

  }
  function fill(container, prefix, value, options = {}){
    const root = container.querySelector(`[data-brandkit-root="${prefix}"]`) || container;
    const palette = Array.isArray(value.palette) ? value.palette : [];
    for (const [name,index] of [['Primary',0],['Secondary',1]]) {
      const color = hex(palette[index] || value[name.toLowerCase()],index ? '#202124' : '#D93025');
      const picker = root.querySelector(`#${prefix}${name}`), text = root.querySelector(`#${prefix}${name}Hex`);
      if (picker) picker.value = color;
      if (text) text.value = color.slice(1);
    }
    if (!options.keepPalette) renderPalette(root,prefix,palette);
    else root.querySelectorAll('[data-palette-direct]').forEach((input)=>{const color=hex(palette[Number(input.dataset.paletteDirect)]);input.value=color;const swatch=input.closest('.brand-palette-swatch');swatch?.style.setProperty('--swatch',color);swatch?.style.setProperty('--swatch-text',paletteTextColor(color));const text=swatch?.querySelector('span');if(text)text.textContent=color;});
    const font = root.querySelector(`#${prefix}BrandFont`);
    if (font) { if (value.font && !Array.from(font.options).some((option) => option.value === value.font)) font.add(new Option(value.font,value.font)); font.value = value.font || 'Montserrat'; }
    const titleFont = root.querySelector(`#${prefix}TitleFont`);
    if (titleFont) { if (value.title_font && !Array.from(titleFont.options).some((option) => option.value === value.title_font)) titleFont.add(new Option(value.title_font,value.title_font)); titleFont.value=value.title_font || ''; }
    const img = root.querySelector(`#${prefix}LogoPreviewImg`);
    if (img) { if (value.logo) { img.src = value.logo; img.style.display = ''; } else { img.removeAttribute('src'); img.style.display = 'none'; } }
    renderLogoAppearance(root,prefix,value.logo_display);
  }
  function bind(container, options){
    const prefix = options.prefix;
    const root = container.querySelector(`[data-brandkit-root="${prefix}"]`) || container;
    const model = options.value;
    const emit = () => options.onChange?.({ palette:[...model.palette], font:model.font, title_font:model.title_font || '', logo_display:{...displayValue(model.logo_display)} });
    const update = (index,color) => { model.palette[index] = hex(color,model.palette[index]); model.primary=model.palette[0]; model.secondary=model.palette[1]; fill(root,prefix,model,{keepPalette:true}); emit(); };
    fill(root,prefix,model);
    for (const [name,index] of [['Primary',0],['Secondary',1]]) {
      root.querySelector(`#${prefix}${name}`)?.addEventListener('input',(event)=>update(index,event.target.value));
      root.querySelector(`#${prefix}${name}Hex`)?.addEventListener('change',(event)=>update(index,`#${event.target.value.replace(/[^0-9a-f]/gi,'').slice(0,6)}`));
    }
    root.querySelector(`#${prefix}PaletteStrip`)?.addEventListener('input',(event)=>{ const input=event.target.closest('[data-palette-direct]'); if(input) update(Number(input.dataset.paletteDirect),input.value); });
    root.querySelector(`#${prefix}BrandFont`)?.addEventListener('change',(event)=>{ model.font=event.target.value; emit(); });
    const background = root.querySelector(`#${prefix}LogoBackground`);
    const backgroundHex = root.querySelector(`#${prefix}LogoBackgroundHex`);
    root.querySelector(`#${prefix}TitleFont`)?.addEventListener('change',(event)=>{model.title_font=event.target.value; emit();});
    background?.addEventListener('input',()=>{ model.logo_display={...displayValue(model.logo_display),background_color:background.value}; renderLogoAppearance(root,prefix,model.logo_display); emit(); });
    backgroundHex?.addEventListener('change',()=>{ model.logo_display={...displayValue(model.logo_display),background_color:hex(backgroundHex.value, '#FFFFFF')}; renderLogoAppearance(root,prefix,model.logo_display); emit(); });
    root.querySelectorAll(`input[name="${prefix}LogoShape"]`).forEach((input)=>input.addEventListener('change',()=>{ if(!input.checked)return; model.logo_display=selectShape(model.logo_display,input.value); renderLogoAppearance(root,prefix,model.logo_display); emit(); }));
    root.querySelector(`#${prefix}LogoFile`)?.addEventListener('change',async(event)=>{ const file=event.target.files?.[0]; if(file) await options.onLogoUpload?.(file); event.target.value=''; });
    root.querySelector(`#${prefix}AlternateLogoFiles`)?.addEventListener('change',async(event)=>{ const files=Array.from(event.target.files || []); if(files.length) await options.onAlternateUpload?.(files); event.target.value=''; });
    return { refresh:() => fill(root,prefix,model) };
  }
  function renderAlternates(container, prefix, items, options = {}){
    const list = container.querySelector(`#${prefix}AlternateLogoList`);
    if (!list) return;
    const logos = (items || []).filter((item) => {
      const purpose = String(item?.metadata?.purpose || item?.metadata?.branding_purpose || '').toLowerCase();
      const slot = String(item?.owner?.slot || item?.slot || '').toLowerCase();
      return purpose.includes('logo') || slot.includes('logo');
    }).map((item,index) => root.PlatformAPI?.brandingMedia?.imageRef?.(options.orgId || root.Portal?.cfg?.userOrgId || root.__APP?.orgId, item, { label:item?.metadata?.label || item?.file_name || `Alternate logo ${index+1}` }) || {
      src:item?.src || item?.url || '', thumb:item?.thumb || item?.src || item?.url || '', label:item?.metadata?.label || item?.file_name || `Alternate logo ${index+1}`
    });
    list.innerHTML = logos.map((logo,index) => { const name = L('logo_use', 'Use {name}', { name: logo.label || L('m_a63c5a4c25569b', 'Logo') }); return `<button type="button" class="alternate-logo-item ${logo.src === options.primary ? 'selected' : ''}" data-brand-primary="${index}" aria-pressed="${logo.src === options.primary}" title="${escape(name)}" aria-label="${escape(name)}"><img src="${escape(logo.thumb || logo.src)}" alt="" loading="lazy"></button>`; }).join('');
    list.querySelectorAll('[data-brand-primary]').forEach((button)=>button.addEventListener('click', async()=>{
      button.disabled=true;
      try { await options.onSelect?.(logos[Number(button.dataset.brandPrimary)]); } catch(error) { options.onError?.(error); } finally { button.disabled=false; }
    }));
  }
  async function saveLogo(orgId, branchId, logo, mediaId){
    const api=root.PlatformAPI;
    const global=await api.orgs.portalState(orgId);
    const globalData=global?.global?.data || {};
    const fields={logo,logo_node_url:logo,...(mediaId ? {logo_media_id:mediaId} : {})};
    await api.orgs.patchGlobal(orgId,{branding:{...globalData.branding,...fields}});
    const branchResult=await api.branches.get(orgId,branchId);
    const branch=branchResult?.document?.data || branchResult?.data || {};
    await api.branches.save(orgId,branchId,{...branch,branding:{...branch.branding,...fields}},{source:'brand_kit'});
    const styleResult=await api.branchModules.get(orgId,branchId,'presentation_style');
    const style=styleResult?.data || {};
    await api.branchModules.save(orgId,branchId,'presentation_style',{...style,branding:{...style.branding,...fields}},{kind:'branch_presentation_style',source:'brand_kit'});
  }
  // ---------------------------------------------------------------- the model
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const first = (...values) => values.map((value) => String(value ?? '').trim()).find(Boolean) || '';
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const MODELS = new Map();
  const brandTopic = 'branding';
  /** What a branch's look is made of, from the layers it is stored in: organization, branch, the branch's style. */
  async function readBrand(orgId, branchId){
    const api = root.PlatformAPI;
    if (!api?.branches?.get || !api?.branchModules?.get) throw new Error(L('load_failed', 'Could not load your brand.'));
    const [portal, branchResult, styleResult] = await Promise.all([api.orgs.portalState(orgId), api.branches.get(orgId, branchId), api.branchModules.get(orgId, branchId, 'presentation_style')]);
    const branch = object(object(object(branchResult).document).data || object(branchResult).data), style = object(object(styleResult).data);
    const layers = [object(object(object(object(portal).global).data).branding), object(object(object(object(portal).organization).data).branding), object(branch.branding), object(style.branding)];
    const merged = (key) => Object.assign({}, ...layers.map((layer) => object(layer[key])));
    const colors = merged('colors'), typography = merged('typography');
    const primary = hex(colors.primary || colors.accent, '#D93025'), secondary = hex(colors.secondary, '#202124');
    const palette = paletteOf(primary, secondary, colors.palette);
    const branding = Object.assign({}, ...layers);
    return {
      branding: { ...branding, colors: { ...colors, primary, secondary } }, style,
      value: { primary, secondary, palette, font: first(typography.document_font_family, object(style.proposal_defaults).font_family, style.proposal_font_family, 'Montserrat'),
        title_font: first(typography.display_font_family, typography.heading_font_family), logo_display: displayValue(branding.logo_display), logo: resolveLogo(orgId, ...layers) }
    };
  }
  /** Saves what a person sees over what is stored now, so other company edits made meanwhile stay. */
  async function writeBrand(orgId, branchId, value){
    const api = root.PlatformAPI;
    const [branchResult, styleResult] = await Promise.all([api.branches.get(orgId, branchId), api.branchModules.get(orgId, branchId, 'presentation_style')]);
    const colors = { primary: value.palette[0], secondary: value.palette[1], accent: value.palette[0], palette: value.palette };
    const typography = { document_font_family: value.font, body_font_family: value.font, display_font_family: value.title_font || '', heading_font_family: value.title_font || '' };
    const merge = (data) => ({ ...data, branding: { ...object(data.branding), colors: { ...object(object(data.branding).colors), ...colors }, typography: { ...object(object(data.branding).typography), ...typography }, logo_display: displayValue(value.logo_display) } });
    const branch = merge(object(object(object(branchResult).document).data || object(branchResult).data)), style = merge(object(object(styleResult).data));
    await api.branches.save(orgId, branchId, branch, { source: 'brand_kit' });
    await api.branchModules.save(orgId, branchId, 'presentation_style', style, { kind: 'branch_presentation_style', source: 'brand_kit' });
    return style;
  }
  /**
   * One brand per organization and branch on this page: { value, status, branding, ready, change(patch), selectLogo,
   * upload, subscribe(fn), release() }. A change shows at once and is saved a moment later; a save that did not get
   * through is tried again by itself (libraries/editor-frame).
   */
  function model(orgId, branchId = 'default'){
    const key = `${orgId}:${branchId}`, known = MODELS.get(key);
    if (known) { known.refs += 1; return known; }
    const listeners = new Set();
    let saver = null, unsubscribe = () => {}, uploads = Promise.resolve();
    const entry = {
      refs: 1, orgId, branchId, value: null, branding: {}, style: {}, logos: null, status: 'loading', error: '',
      subscribe(fn){ listeners.add(fn); return () => listeners.delete(fn); },
      /** patch: { palette?, font?, title_font?, logo_display? } or { primary, secondary }. */
      change(patch){
        if (!entry.value) return;
        const next = { ...entry.value, ...clone(patch) };
        next.palette = [...(patch.palette || entry.value.palette)];
        if (patch.primary) next.palette[0] = hex(patch.primary, next.palette[0]);
        if (patch.secondary) next.palette[1] = hex(patch.secondary, next.palette[1]);
        next.primary = next.palette[0]; next.secondary = next.palette[1];
        show(next); emit('local');
        saver ? saver.touch() : void entry.ready.then(() => saver?.touch());
      },
      flush: () => saver?.flush() || Promise.resolve(),
      retry: () => saver?.retry(),
      async loadLogos(){ const result = await root.PlatformAPI.brandingMedia.list(orgId, { imageOnly: true }); entry.logos = Array.isArray(result?.media) ? result.media : []; emit('logos'); },
      async selectLogo(logo){
        await entry.flush();
        await saveLogo(orgId, branchId, logo.src, logo.media_id);
        show({ ...entry.value, logo: logo.src }); announce(); emit('local');
      },
      /** The first picture becomes the logo when `use` is set; otherwise they join the others. */
      upload(files, use = false){
        return uploads = uploads.catch(() => {}).then(async () => {
          for (const file of files) {
            const kind = use ? 'logo' : 'alternate_logo';
            const result = await root.PlatformAPI.brandingMedia.upload(orgId, file, { slot: kind, purpose: kind, ...(use ? {} : { metadata: { label: file.name } }) });
            if (use) { const logo = root.PlatformAPI.brandingMedia.imageRef(orgId, result.media); if (!logo?.media_id) throw new Error(L('logo_failed', 'The logo could not be uploaded.')); await entry.selectLogo(logo); break; }
          }
          await entry.loadLogos();
        });
      },
      release(){
        entry.refs -= 1;
        if (entry.refs > 0) return;
        MODELS.delete(key); unsubscribe(); void saver?.destroy();
      }
    };
    const emit = (reason) => { for (const fn of [...listeners]) { try { fn(reason); } catch (error) { console.warn('[brand-kit]', error); } } };
    function show(value){ entry.value = value; entry.branding = { ...entry.branding, logo: value.logo, colors: { ...object(entry.branding.colors), primary: value.palette[0], secondary: value.palette[1], accent: value.palette[0], palette: value.palette } }; }
    /** The portal around it wears the brand too, and the pictures drawn with it are drawn again. */
    function announce(){ const { logo, primary, secondary } = entry.value; root.__applyTheme?.({ ...object(root.Portal?.currentTheme), logo, primary, secondary }); }
    async function read(reason){
      const found = await readBrand(orgId, branchId);
      if (saver?.dirty) return;
      const same = entry.value && JSON.stringify(entry.value) === JSON.stringify(found.value);
      entry.branding = found.branding; entry.style = found.style; entry.value = found.value;
      if (!same || reason === 'loaded') emit(reason);
    }
    entry.ready = (async () => {
      const [frame] = await Promise.all([Promise.resolve(root.FirstMateEditorFrame || root.FirstMateEmbeddableApps?.need('FirstMateEditorFrame')).catch(() => null), read('loaded')]);
      saver = (frame || root.FirstMateEditorFrame)?.saver({ after: 500, save: async () => { entry.style = await writeBrand(orgId, branchId, clone(entry.value)); },
        onState: (state, error) => { entry.status = state; entry.error = first(error?.message); if (state === 'saved') announce(); emit('status'); } }) || null;
      entry.status = 'saved'; emit('status');
      if (root.PlatformRealtime?.subscribe) unsubscribe = root.PlatformRealtime.subscribe(orgId, brandTopic, () => { void read('remote').catch(() => {}); }, { onResync: () => { void read('remote').catch(() => {}); } });
    })();
    entry.ready.catch((error) => { entry.status = 'error'; entry.error = first(error?.message); MODELS.delete(key); emit('status'); });
    MODELS.set(key, entry);
    return entry;
  }

  /** The band drawn on a model. mount(host, { orgId, branchId, prefix }) -> { model, destroy() } */
  function mount(host, options = {}){
    const prefix = options.prefix || 'ds', brand = model(options.orgId, options.branchId);
    let editor = null, destroyed = false;
    const fail = (error) => { try { root.Portal?.ui?.showToast?.(L('branding', 'Brand'), first(error?.message) || L('save_failed', 'Not saved.'), false); } catch (_) { /* no toast here */ } };
    const logos = () => renderAlternates(host, prefix, brand.logos || [], { orgId: options.orgId, primary: brand.value?.logo, onSelect: brand.selectLogo, onError: fail });
    const state = () => {
      const chip = host.querySelector('[data-brand-state]');
      if (!chip) return;
      const wrong = ['retrying', 'error', 'conflict'].includes(brand.status);
      chip.hidden = !wrong; chip.title = brand.error;
    };
    function draw(){
      host.innerHTML = markup({ prefix, advancedLogos: true, extendedPalette: true });
      host.querySelector('.fmbk-band').insertAdjacentHTML('beforeend', `<button type="button" class="fmbk-btn is-wrong" data-brand-state hidden><i class="fas fa-rotate-right" aria-hidden="true"></i><span>${t('retry', 'Not saved. Try again')}</span></button>`);
      host.querySelector('[data-brand-state]').addEventListener('click', () => { void brand.retry(); });
      const value = clone(brand.value);
      editor = bind(host, { prefix, value, onChange: (patch) => brand.change(patch), onError: fail,
        onLogoUpload: (file) => brand.upload([file], true).catch(fail), onAlternateUpload: (files) => brand.upload(files).catch(fail) });
      editor.value = value;
      state(); logos();
      if (!brand.logos) brand.loadLogos().catch(fail);
    }
    /** Someone else changed it, or the logo did: the fields follow, the one being typed in stays. */
    function follow(){
      if (!editor) { draw(); return; }
      const active = document.activeElement;
      const typing = active && host.contains(active) && active.matches('.fmbk-hex input') ? [active, active.value] : null;
      Object.assign(editor.value, clone(brand.value)); editor.refresh();
      if (typing) typing[0].value = typing[1];
      logos();
    }
    host.innerHTML = '<div class="fm-brand-kit is-waiting" role="status"></div>';
    ensureStyles();
    const off = brand.subscribe((reason) => { if (destroyed || !brand.value) return; if (reason === 'status') state(); else if (reason === 'logos') logos(); else follow(); });
    if (brand.value) draw();
    brand.ready.then(() => { if (!destroyed && !editor) draw(); }, (error) => {
      if (destroyed) return;
      host.innerHTML = `<div class="fm-brand-kit is-failed"><span>${t('load_failed', 'Could not load your brand.')}</span><button type="button" class="fmbk-btn"><i class="fas fa-rotate-right" aria-hidden="true"></i><span>${t('try_again', 'Try again')}</span></button></div>`;
      host.querySelector('button').addEventListener('click', () => { const again = mount(host, options); handle.destroy = again.destroy; handle.model = again.model; });
      console.warn('[brand-kit]', error);
    });
    const handle = { model: brand, destroy(){ if (destroyed) return; destroyed = true; off(); brand.release(); } };
    return handle;
  }
  root.PlatformBrandKit = { markup, fill, bind, renderPalette, renderLogoAppearance, renderAlternates, displayValue, palette:paletteOf, selectShape, resolveLogo, saveLogo, model, mount, fonts:DEFAULT_FONTS };
})(window);
