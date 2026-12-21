/* Shared Company Information and Template Studio Branding controls. The logo shape and fill apply to the logo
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
  // GP-684: a card's ⓘ (Company font, Logo) is the page's shared tooltip, which opens on hover or keyboard focus only.
  // A touch has neither, so a tap (any click) on one shows its tip; the next press anywhere closes it.
  if (typeof document !== 'undefined' && !root.__fmBrandKitTipTaps) {
    root.__fmBrandKitTipTaps = true;
    document.addEventListener('click', (event) => {
      const tip = event.target?.closest?.('.fm-brand-kit .company-settings-card-help');
      const ui = root.PlatformUI;
      if (!tip || typeof ui?.showTooltip !== 'function') return;
      // The shared tooltip moves a native title into data-fm-tooltip when the button is drawn; do it here if not yet.
      if (!tip.hasAttribute('data-fm-tooltip') && tip.getAttribute('title')) { tip.setAttribute('data-fm-tooltip', tip.getAttribute('title')); tip.removeAttribute('title'); }
      ui.showTooltip(tip, { force: true });
    });
  }
  function markup(options = {}){
    ensureStyles();
    const prefix = /^[a-z][a-z0-9]*$/i.test(options.prefix || '') ? options.prefix : 'brand';
    const id = (name) => `${prefix}${name}`;
    const extendedPalette = options.extendedPalette !== false;
    const advancedLogos = options.advancedLogos !== false;
    const fonts = Array.from(new Set([...(options.fonts || []), ...DEFAULT_FONTS])).filter(Boolean);
    return `<div class="fm-brand-kit" data-brandkit-root="${prefix}">
      <div class="company-brand-row">
        <div class="company-brand-stack">
        <section class="company-settings-card">
          <div class="company-settings-card-head"><strong>${(globalThis.PlatformLanguage?.htmlText("brand-kit","m_6bb25348173069","Color palette") ?? "Color palette")}</strong></div>
          <div class="company-settings-card-body">
            <div class="brand-color-main">
              <div class="brand-color-control"><input type="color" class="cs-color" id="${id('Primary')}"><div class="brand-color-copy"><label for="${id('PrimaryHex')}">${(globalThis.PlatformLanguage?.htmlText("brand-kit","palette_primary","Primary") ?? "Primary")}</label><span class="cs-chip" id="${id('PrimaryChip')}"><span class="hash">#</span><input id="${id('PrimaryHex')}" maxlength="6" autocomplete="off" spellcheck="false"></span></div></div>
              <div class="brand-color-control"><input type="color" class="cs-color" id="${id('Secondary')}"><div class="brand-color-copy"><label for="${id('SecondaryHex')}">${(globalThis.PlatformLanguage?.htmlText("brand-kit","palette_secondary","Secondary") ?? "Secondary")}</label><span class="cs-chip" id="${id('SecondaryChip')}"><span class="hash">#</span><input id="${id('SecondaryHex')}" maxlength="6" autocomplete="off" spellcheck="false"></span></div></div>
            </div>
            ${extendedPalette ? `<div class="brand-palette-strip" id="${id('PaletteStrip')}" aria-label="${(globalThis.PlatformLanguage?.htmlText("brand-kit","m_629cca6181934e","Six-color company palette") ?? "Six-color company palette")}"></div>` : ''}<div class="palette-inline-footer"><button type="button" class="palette-regenerate" id="${id('GeneratePalette')}"><i class="fas fa-rotate"></i>${(globalThis.PlatformLanguage?.htmlText("brand-kit","m_695aa2f7da3152"," Regenerate palette from logo") ?? " Regenerate palette from logo")}</button></div>
          </div>
        </section>
        ${options.showFonts !== false ? `<section class="company-settings-card company-font-card"><div class="company-settings-card-head"><strong>Company font</strong><button type="button" class="company-settings-card-help" title="The default family is used for document body text and titles. Optionally choose a separate title family for headings." aria-label="About company fonts">ⓘ</button></div><div class="company-settings-card-body"><label class="cs-field"><span>Default font family</span><select id="${id('BrandFont')}">${fonts.map((font) => `<option value="${escape(font)}">${escape(font)}</option>`).join('')}</select></label><label class="brand-title-toggle"><input type="checkbox" id="${id('SeparateTitleFont')}"> Use a separate title font</label><label class="cs-field" id="${id('TitleFontField')}" hidden><span>Title font family</span><select id="${id('TitleFont')}">${fonts.map((font) => `<option value="${escape(font)}">${escape(font)}</option>`).join('')}</select></label></div></section>` : ''}
        </div>
        <section class="company-settings-card">
          <div class="company-settings-card-head"><strong>${(globalThis.PlatformLanguage?.htmlText("brand-kit","m_a63c5a4c25569b","Logo") ?? "Logo")}</strong><button type="button" class="company-settings-card-help" title="${(globalThis.PlatformLanguage?.htmlText("brand-kit","m_b8391ad75bc163","Manage primary and alternate logos and their appearance. Transparent PNG or SVG works best.") ?? "Manage primary and alternate logos and their appearance. Transparent PNG or SVG works best.")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("brand-kit","m_85de3f0cdfc46a","About company logos") ?? "About company logos")}">ⓘ</button></div>
          <div class="company-settings-card-body">
            <div class="logo-editor"><div class="logo-stage" id="${id('LogoStage')}"><img id="${id('LogoPreviewImg')}" data-company-logo-preview alt="${(globalThis.PlatformLanguage?.htmlText("brand-kit","m_fc3b468d1ec4eb","Current company logo") ?? "Current company logo")}"></div><div class="logo-main-controls"><strong>${(globalThis.PlatformLanguage?.htmlText("brand-kit","m_2c8fc5e11eaf62","Current logo") ?? "Current logo")}</strong><div class="cs-file"><label class="cs-btn ghost" for="${id('LogoFile')}"><i class="fas fa-upload"></i>${(globalThis.PlatformLanguage?.htmlText("brand-kit","m_ac8bf335945352"," Replace logo") ?? " Replace logo")}</label><input type="file" id="${id('LogoFile')}" accept="image/*"></div></div></div>
            ${advancedLogos ? `<div class="alternate-logos"><div class="alternate-logos-head"><span class="alternate-logos-title">${(globalThis.PlatformLanguage?.htmlText("brand-kit","m_c0838c60ccd34f","Alternate logos ") ?? "Alternate logos ")}</span><label class="alternate-logo-add" for="${id('AlternateLogoFiles')}"><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("brand-kit","m_8803dece55359d"," Add") ?? " Add")}<input type="file" id="${id('AlternateLogoFiles')}" accept="image/*" multiple></label></div><div class="alternate-logo-list" id="${id('AlternateLogoList')}"><span class="alternate-logo-empty">${(globalThis.PlatformLanguage?.htmlText("brand-kit","m_036dda0aa72306","No alternate logos yet.") ?? "No alternate logos yet.")}</span></div></div>
              <details open class="company-advanced" id="${id('LogoAdvanced')}"><summary>${(globalThis.PlatformLanguage?.htmlText("brand-kit","m_e3681835cc6b25","Advanced logo appearance") ?? "Advanced logo appearance")}</summary><div class="company-advanced-body"><div class="logo-advanced-grid"><label class="cs-field"><span>${(globalThis.PlatformLanguage?.htmlText("brand-kit","logo_fill","Logo fill") ?? "Logo fill")}</span><div class="logo-background"><input type="color" id="${id('LogoBackground')}"><input type="text" id="${id('LogoBackgroundHex')}" maxlength="7" spellcheck="false" autocomplete="off"></div></label><div class="cs-field"><span>${(globalThis.PlatformLanguage?.htmlText("brand-kit","logo_shape","Logo shape") ?? "Logo shape")}</span><div class="logo-options" role="radiogroup" aria-label="${(globalThis.PlatformLanguage?.htmlText("brand-kit","logo_shape","Logo shape") ?? "Logo shape")}">${[['square','Square'],['rounded_square','Rounded square'],['circle','Circle']].map(([value,label])=>`<label class="logo-choice"><input type="radio" name="${id('LogoShape')}" value="${value}"><span>${label}</span></label>`).join('')}</div></div></div></div></details>` : ''}
          </div>
        </section>
      </div>
    </div>`;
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
    if (titleFont) { if (value.title_font && !Array.from(titleFont.options).some((option) => option.value === value.title_font)) titleFont.add(new Option(value.title_font,value.title_font)); titleFont.value=value.title_font || value.font || 'Montserrat'; }
    const toggle = root.querySelector(`#${prefix}SeparateTitleFont`);
    if (toggle) toggle.checked=!!value.title_font;
    const field = root.querySelector(`#${prefix}TitleFontField`);
    if (field) field.hidden=!value.title_font;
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
    root.querySelector(`#${prefix}SeparateTitleFont`)?.addEventListener('change',(event)=>{model.title_font=event.target.checked ? model.font : ''; fill(root,prefix,model); emit();});
    root.querySelector(`#${prefix}TitleFont`)?.addEventListener('change',(event)=>{model.title_font=event.target.value; emit();});
    background?.addEventListener('input',()=>{ model.logo_display={...displayValue(model.logo_display),background_color:background.value}; renderLogoAppearance(root,prefix,model.logo_display); emit(); });
    backgroundHex?.addEventListener('change',()=>{ model.logo_display={...displayValue(model.logo_display),background_color:hex(backgroundHex.value, '#FFFFFF')}; renderLogoAppearance(root,prefix,model.logo_display); emit(); });
    root.querySelectorAll(`input[name="${prefix}LogoShape"]`).forEach((input)=>input.addEventListener('change',()=>{ if(!input.checked)return; model.logo_display=selectShape(model.logo_display,input.value); renderLogoAppearance(root,prefix,model.logo_display); emit(); }));
    root.querySelector(`#${prefix}LogoFile`)?.addEventListener('change',async(event)=>{ const file=event.target.files?.[0]; if(file) await options.onLogoUpload?.(file); event.target.value=''; });
    root.querySelector(`#${prefix}GeneratePalette`)?.addEventListener('click',async()=>{
      try {
        const colors=await options.onGeneratePalette?.(model.logo);
        if(Array.isArray(colors) && colors.length){
          colors.slice(0,6).forEach((color,index)=>{model.palette[index]=hex(color);});
          model.primary=model.palette[0]; model.secondary=model.palette[1];
          fill(root,prefix,model); emit();
        }
      } catch (error) { options.onError?.(error); }
    });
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
    list.innerHTML = logos.length ? logos.map((logo,index) => `<button type="button" class="alternate-logo-item ${logo.src === options.primary ? 'selected' : ''}" data-brand-primary="${index}" title="Use ${escape(logo.label || 'logo')} as primary" aria-label="Use ${escape(logo.label || 'logo')} as primary"><img src="${escape(logo.thumb || logo.src)}" alt="${escape(logo.label || 'Logo')}"><span>${logo.src === options.primary ? 'Primary' : 'Use primary'}</span></button>`).join('') : '<span class="alternate-logo-empty">No alternate logos yet.</span>';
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
  async function extractPalette(source){
    if (!source) throw new Error('Upload a logo first.');
    const image = new Image(); image.crossOrigin = 'anonymous';
    await new Promise((resolve,reject) => { image.onload=resolve; image.onerror=()=>reject(new Error('Could not read colors from this logo.')); image.src=source; });
    const scale = Math.min(1,180/Math.max(image.naturalWidth || 1,image.naturalHeight || 1));
    const width=Math.max(1,Math.round((image.naturalWidth || 1)*scale)), height=Math.max(1,Math.round((image.naturalHeight || 1)*scale));
    const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
    const context=canvas.getContext('2d',{willReadFrequently:true});
    if (!context) throw new Error('Color extraction is unavailable in this browser.');
    context.drawImage(image,0,0,width,height);
    const pixels=context.getImageData(0,0,width,height).data;
    const buckets=new Map();
    for(let i=0;i<pixels.length;i+=4){
      if(pixels[i+3]<120)continue;
      const r=pixels[i],g=pixels[i+1],b=pixels[i+2],high=Math.max(r,g,b),low=Math.min(r,g,b);
      if((r>244&&g>244&&b>244)||(high>226&&high&&(high-low)/high<.16))continue;
      const entry={r:Math.min(255,Math.round(r/20)*20),g:Math.min(255,Math.round(g/20)*20),b:Math.min(255,Math.round(b/20)*20)};
      const key=`${entry.r},${entry.g},${entry.b}`;
      const current=buckets.get(key)||{...entry,count:0};current.count+=1;buckets.set(key,current);
    }
    const ranked=Array.from(buckets.values()).sort((a,b)=>b.count-a.count),distinct=[];
    for(const entry of ranked){ if(distinct.length>=6)break; if(distinct.every((chosen)=>Math.sqrt((entry.r-chosen.r)**2+(entry.g-chosen.g)**2+(entry.b-chosen.b)**2)>=42))distinct.push(entry); }
    return distinct.map(({r,g,b})=>`#${[r,g,b].map((value)=>value.toString(16).padStart(2,'0')).join('')}`.toUpperCase());
  }
  root.PlatformBrandKit = { markup, fill, bind, renderPalette, renderLogoAppearance, renderAlternates, extractPalette, displayValue, selectShape, resolveLogo, saveLogo, fonts:DEFAULT_FONTS };
})(window);
