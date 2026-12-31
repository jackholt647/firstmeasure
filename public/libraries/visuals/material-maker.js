/**
 * FMMaterialMaker: a material from a photo of a sample (docs/architecture/presentation-visuals.md, "Making your own").
 *
 * The sample's four corners, how wide it really is, and it is seen at once at that size where it will lie. More colors
 * are added by picking one, or by a photo of each. Saved as one `visual_material` of the company.
 *
 *   const entry = await FMMaterialMaker.open({ orgId, file, trades, sort, name, preview: (material) => bundle });
 *   // -> { id, data, drawn } or null
 *   const entry = await FMMaterialMaker.plain(anchor, { orgId, trades, sort });       // a plain color
 */
(function (root) {
  'use strict';
  const arr = (value) => (Array.isArray(value) ? value : []);
  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const text = (value) => String(value ?? '').trim();
  const lt = (key, fallback, values) => { const said = root.PlatformLanguage?.text?.('visuals', key, fallback, values) ?? fallback; return values ? said.replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all) : said; };
  const el = (tag, cls, label) => { const node = document.createElement(tag); if (cls) node.className = cls; if (label !== undefined) node.textContent = label; if (tag === 'button') node.type = 'button'; return node; };
  const icon = (name) => { const node = el('i', `fas ${name}`); node.setAttribute('aria-hidden', 'true'); return node; };
  const keyOf = (name, taken = []) => { const base = (text(name).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^[^a-z]+|_+$/g, '') || 'item').slice(0, 50); if (!taken.includes(base)) return base; for (let at = 2; ; at += 1) if (!taken.includes(`${base}_${at}`)) return `${base}_${at}`; };
  const words = (key) => { const said = text(key).replace(/_/g, ' '); return said.charAt(0).toUpperCase() + said.slice(1); };
  const company = () => text(root.__APP?.orgName) || text(root.Portal?.cfg?.orgName) || 'Your company';
  const credit = () => ({ owner: company().slice(0, 120), permission: 'ours' });

  const CSS = `
.fmmm{position:fixed;inset:0;z-index:2147483400;display:grid;place-items:center;padding:16px;background:rgba(16,24,40,.42);animation:fmmm-in .2s ease both;color:var(--fm-text,#101828)}
.fmmm-card{box-sizing:border-box;display:grid;grid-template:auto minmax(0,1fr) auto/minmax(0,1.15fr) minmax(0,1fr);width:min(1060px,100%);height:min(720px,100%);border-radius:20px;background:var(--fm-surface,#fff);overflow:hidden;box-shadow:0 30px 90px rgba(16,24,40,.4);animation:fmmm-up .28s cubic-bezier(.2,.8,.25,1) both}
.fmmm.is-leaving{animation:fmmm-out .18s ease both;pointer-events:none}.fmmm.is-leaving .fmmm-card{animation:fmmm-down .18s ease both}
.fmmm-head{grid-column:1/-1;display:flex;align-items:center;gap:8px;padding:10px 12px 10px 18px}
.fmmm-head input{flex:1;min-width:0;border:0;background:none;color:inherit;font:800 17px/1.3 inherit;font-family:inherit;padding:6px 0;outline:none}
.fmmm-photo{position:relative;background:#11151c;min-height:0}
.fmmm-live{position:relative;min-height:0;background:linear-gradient(180deg,#eef2f7,#dfe5ec)}
.fmmm-live>.fmmm-wait{position:absolute;right:12px;top:12px;color:#475467;opacity:0;transition:opacity .2s}.fmmm-live.busy>.fmmm-wait{opacity:1}
.fmmm-foot{grid-column:1/-1;display:flex;flex-wrap:wrap;align-items:center;gap:12px 18px;padding:12px 18px 16px}
.fmmm-field{display:flex;align-items:center;gap:7px;font-size:12.5px;font-weight:700;color:var(--fm-text-2,#475467);white-space:nowrap}
.fmmm :is(input[type=number],.fmmm-field input[type=text],select){box-sizing:border-box;height:36px;padding:0 9px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:10px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);font:700 13px/1 inherit;font-family:inherit}
.fmmm input[type=number]{width:70px}
.fmmm-colors{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.fmmm .fmmm-dot{width:32px;height:32px;padding:0;border:0;border-radius:50%;box-shadow:inset 0 0 0 1px rgba(16,24,40,.16);background-size:cover;cursor:pointer}
.fmmm .fmmm-dot.on{outline:2.5px solid var(--primary-readable,var(--fm-primary,#2563eb));outline-offset:2px}
.fmmm .fmmm-dot.add{display:grid;place-items:center;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#475467);font-size:12px}
.fmmm-ib{flex:none;display:grid;place-items:center;width:38px;height:38px;border:0;border-radius:11px;background:transparent;color:var(--fm-text-2,#475467);font-size:15px;cursor:pointer}.fmmm-ib:hover{background:var(--fm-surface-3,#f2f4f7)}
.fmmm-go{margin-left:auto;min-height:40px;padding:0 20px;border:0;border-radius:12px;background:var(--fm-primary,var(--primary,#2563eb));color:var(--on-primary,#fff);font:750 13.5px/1 inherit;font-family:inherit;cursor:pointer}.fmmm-go[disabled]{opacity:.5;cursor:default}
.fmmm-said{flex-basis:100%;color:var(--fm-danger,#b42318);font-size:12.5px;font-weight:600}.fmmm-said:empty{display:none}
.fmmm-pop{display:flex;flex-direction:column;gap:12px;font-size:13px}
.fmmm-pop :is(input[type=text],select){box-sizing:border-box;width:100%;height:40px;padding:0 11px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:10px;background:var(--fm-surface,#fff);color:inherit;font:650 13.5px/1 inherit;font-family:inherit}
.fmmm-pop input[type=color]{width:100%;height:64px;padding:0;border:0;border-radius:12px;background:none;cursor:pointer}.fmmm-pop input[type=color]::-webkit-color-swatch-wrapper{padding:0}.fmmm-pop input[type=color]::-webkit-color-swatch{border:0;border-radius:12px}
.fmmm-pop .fmmm-go{margin:0}.fmmm-pop .two{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.fmmm-pop .plain{min-height:40px;border:1px solid var(--fm-border,#e4e7ec);border-radius:11px;background:transparent;color:inherit;font:700 13px/1 inherit;font-family:inherit;cursor:pointer}
.fmmm-logo{height:64px;border:1.5px dashed var(--fm-border-strong,#d0d5dd);border-radius:12px;background:center/contain no-repeat;display:grid;place-items:center;color:var(--fm-text-3,#667085);font:650 12.5px/1 inherit;font-family:inherit;cursor:pointer}
@media (max-width:760px){.fmmm{padding:0}.fmmm-card{height:100%;border-radius:0;grid-template:auto minmax(0,1.1fr) minmax(0,.9fr) auto/minmax(0,1fr)}.fmmm-head{padding-top:max(10px,env(safe-area-inset-top))}.fmmm-foot{padding-bottom:max(16px,env(safe-area-inset-bottom));gap:10px 14px}.fmmm-go{flex:1 1 100%;margin:0}}
@keyframes fmmm-in{from{opacity:0}}@keyframes fmmm-out{to{opacity:0}}@keyframes fmmm-up{from{opacity:0;translate:0 18px;scale:.98}}@keyframes fmmm-down{to{opacity:0;translate:0 12px}}
@media (prefers-reduced-motion:reduce){.fmmm,.fmmm *{animation:none!important;transition:none!important}}`;
  function styles() { if (document.getElementById('fmmm-styles')) return; const style = document.createElement('style'); style.id = 'fmmm-styles'; style.textContent = CSS; document.head.appendChild(style); }

  /** One of the company's own pictures, kept beside its visualizations and never in its Photos. */
  async function upload(orgId, blob, name) {
    const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
    const answer = await root.PlatformAPI.media.upload(orgId, file, { ownerType: 'organization', ownerId: orgId, slot: 'visuals', collection: 'visuals', metadata: { visual: true } });
    const media = obj(answer.media || answer), id = text(media.id || media.media_id);
    if (!id) throw new Error(lt('upload_failed', 'The picture could not be saved.'));
    return { id, url: root.PlatformAPI.media.fileUrl(orgId, id) };
  }
  const blobOf = (canvas, type = 'image/webp') => new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The picture could not be read.'))), type, .9));
  /** One file from the device, or null. The input stays on the page until it answers: a loose one can be thrown away. */
  const chooseFile = (accept) => new Promise((resolve) => { const input = el('input'), end = (file) => { input.remove(); resolve(file); }; input.type = 'file'; input.accept = accept; input.style.display = 'none'; input.addEventListener('change', () => end(input.files?.[0] || null)); input.addEventListener('cancel', () => end(null)); document.body.append(input); input.click(); });
  const choosePhoto = () => chooseFile('image/*');

  /** The kinds of product there are, by the words people know them by, for "what is it". */
  async function sorts(library) { const { items } = await library.rows(['visual_material']); return [...new Set(items.map((row) => row.sort).filter(Boolean))].sort().map((id) => ({ id, name: words(id) })); }

  /** The company's brand: its name and logo, once, for every material that carries it. */
  function brandPopover(anchor, library, now, onPick) {
    root.FMPicker.popover(anchor, (card, close) => {
      const box = el('div', 'fmmm-pop'), select = el('select'), name = el('input'), logo = el('button', 'fmmm-logo', lt('maker_logo', 'Add a logo')), go = el('button', 'fmmm-go', lt('maker_brand_save', 'Use this brand'));
      let file = null, brands = [];
      name.type = 'text'; name.placeholder = lt('maker_brand_name', 'Brand'); name.value = company(); name.setAttribute('aria-label', name.placeholder);
      select.setAttribute('aria-label', name.placeholder);
      library.rows(['visual_brand']).then(({ items }) => { brands = items; select.replaceChildren(new Option(lt('maker_no_brand', 'No brand'), ''), ...items.map((row) => new Option(row.name, row.id)), new Option(lt('maker_new_brand', 'New brand…'), '+')); select.value = now || (items.some((row) => row.own) ? '' : '+'); show(); }).catch(() => {});
      const show = () => { const fresh = select.value === '+'; name.hidden = logo.hidden = !fresh; };
      select.addEventListener('change', show);
      logo.addEventListener('click', async () => { const chosen = await choosePhoto(); if (!chosen) return; file = chosen; logo.textContent = ''; logo.style.backgroundImage = `url("${URL.createObjectURL(chosen)}")`; });
      go.addEventListener('click', async () => {
        if (select.value !== '+') { onPick(brands.find((row) => row.id === select.value) || null); close(); return; }
        go.disabled = true;
        try {
          const picture = file ? await upload(library.orgId, file, file.name || 'logo') : null;
          const entry = await library.save('visual_brand', { name: text(name.value) || company(), ...(picture ? { logo: `media:${picture.id}` } : {}), credit: credit() });
          onPick({ id: entry.id, name: entry.data.name }); close();
        } catch (error) { go.disabled = false; go.textContent = text(error.message); }
      });
      box.append(select, name, logo, go); card.append(box); show();
    }, { label: lt('maker_brand_name', 'Brand'), width: 280 });
  }

  function plain(anchor, options) {
    styles();
    const opts = obj(options), library = root.FMVisualLibrary.of(opts.orgId);
    return new Promise((resolve) => {
      let made = null;
      root.FMPicker.popover(anchor, (card, close) => {
        const box = el('div', 'fmmm-pop'), color = el('input'), name = el('input'), go = el('button', 'fmmm-go', lt('maker_add', 'Add'));
        color.type = 'color'; color.value = '#8a97a6'; color.setAttribute('aria-label', lt('maker_color', 'Color')); name.type = 'text'; name.placeholder = lt('maker_color_name', 'Name of the color'); name.setAttribute('aria-label', name.placeholder);
        go.addEventListener('click', async () => {
          go.disabled = true;
          try { const said = text(name.value) || color.value.toUpperCase(); made = await saved(library, { name: said, sort: opts.sort || 'color', trades: arr(opts.trades), look: { type: 'color' }, colors: [{ id: keyOf(said), name: said, hex: color.value }] }); close(); } catch (error) { go.disabled = false; go.textContent = text(error.message); }
        });
        name.addEventListener('keydown', (event) => { if (event.key === 'Enter') go.click(); });
        box.append(color, name, go); card.append(box);
      }, { label: lt('maker_color', 'Color'), width: 260, onClose: () => resolve(made) });
    });
  }
  const saved = async (library, data) => { const entry = await library.save('visual_material', data); return { ...entry, drawn: (await library.entry('visual_material', entry.id)).drawn }; };

  function open(options) {
    styles();
    const opts = obj(options), library = root.FMVisualLibrary.of(opts.orgId), T = root.FMPhotoTools;
    return new Promise((resolve) => {
      const veil = el('div', 'fmmm'), card = el('div', 'fmmm-card'), head = el('div', 'fmmm-head'), name = el('input'), shut = el('button', 'fmmm-ib'), photo = el('div', 'fmmm-photo'), live = el('div', 'fmmm-live'), foot = el('div', 'fmmm-foot');
      const wide = el('input'), tall = el('input'), unit = el('select'), sort = el('input'), finish = el('select'), brand = el('button', 'fmmm-pill'), colors = el('div', 'fmmm-colors'), go = el('button', 'fmmm-go', lt('maker_add', 'Add')), said = el('div', 'fmmm-said'), list = el('datalist');
      let gone = false, made = null, ownTall = false, brandRow = null, timer = null, shown = null, first = null;
      // Each has a picture of its own or a color laid on the first one's; the first is the sample itself.
      const samples = [];
      let at = 0;
      const urls = [];
      const url = (blob) => { const made_ = URL.createObjectURL(blob); urls.push(made_); return made_; };

      card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'true'); card.setAttribute('aria-label', lt('maker_title', 'New material')); card.dataset.fmmm = '';
      name.type = 'text'; name.placeholder = lt('maker_name', 'What is it called?'); name.value = text(opts.name); name.dataset.fmmmName = ''; name.setAttribute('aria-label', lt('maker_name', 'What is it called?'));
      shut.append(icon('fa-xmark')); shut.setAttribute('aria-label', lt('close', 'Close')); head.append(name, shut);
      live.append(Object.assign(icon('fa-circle-notch fa-spin'), { className: 'fas fa-circle-notch fa-spin fmmm-wait' }));
      [wide, tall].forEach((input) => { input.type = 'number'; input.min = '0.1'; input.step = 'any'; input.inputMode = 'decimal'; });
      wide.value = '12'; wide.dataset.fmmmWide = ''; wide.setAttribute('aria-label', lt('maker_wide', 'Wide')); tall.setAttribute('aria-label', lt('maker_tall', 'Tall'));
      unit.append(new Option(lt('unit_in', 'in'), '12'), new Option(lt('unit_ft', 'ft'), '1')); unit.setAttribute('aria-label', lt('unit', 'Unit'));
      sort.type = 'text'; sort.setAttribute('list', 'fmmm-sorts'); sort.value = words(opts.sort || ''); sort.placeholder = lt('maker_sort', 'Shingle, siding, tile…'); sort.style.width = '150px'; sort.setAttribute('aria-label', lt('maker_kind', 'What it is')); list.id = 'fmmm-sorts';
      finish.append(new Option(lt('maker_matte', 'Matte'), '.92'), new Option(lt('maker_satin', 'Satin'), '.5'), new Option(lt('maker_gloss', 'Glossy'), '.16')); finish.setAttribute('aria-label', lt('maker_finish', 'Finish'));
      const field = (label, ...inputs) => { const node = el('label', 'fmmm-field'); node.append(el('span', '', label), ...inputs); return node; };
      const size = el('div', 'fmmm-field'); size.append(el('span', '', lt('maker_size', 'Really')), wide, el('span', '', '×'), tall, unit); size.title = lt('maker_size_tip', 'How wide and tall what is inside the corners is');
      const brandField = el('div', 'fmmm-field'), brandButton = el('button', 'fmmm-ib'); brandButton.append(icon('fa-tag')); brandButton.title = lt('maker_brand_name', 'Brand'); brandButton.setAttribute('aria-label', brandButton.title);
      const brandName = el('span'); brandField.append(brandButton, brandName);
      brandButton.addEventListener('click', () => brandPopover(brandButton, library, brandRow?.id, (row) => { brandRow = row; brandName.textContent = row?.name || ''; }));
      foot.append(size, field(lt('maker_kind', 'What it is'), sort, list), field(lt('maker_finish', 'Finish'), finish), brandField, colors, go, said);
      card.append(head, photo, live, foot); veil.append(card); document.body.append(veil);
      sorts(library).then((all) => list.append(...all.map((entry) => new Option(entry.name)))).catch(() => {});

      const feet = () => { const per = Number(unit.value) || 12, w = (Number(wide.value) || 12) / per; return { w, h: (Number(tall.value) || Number(wide.value) || 12) / per }; };
      const ratio = () => { const sample = samples[0]; return sample?.tool?.image.naturalWidth ? T.ratioOf(sample.tool.corners(), sample.tool.image.naturalWidth, sample.tool.image.naturalHeight) : 1; };
      const fitTall = () => { if (!ownTall) tall.value = String(Math.round((Number(wide.value) || 12) / ratio() * 100) / 100); };
      const soon = (wait = 260) => { live.classList.add('busy'); clearTimeout(timer); timer = setTimeout(() => show().catch(() => {}), wait); };

      function sampleOf(file) {
        const node = el('div'); node.style.cssText = 'position:absolute;inset:0';
        const sample = { node, tool: null, color: null, name: '' };
        photo.append(node);
        sample.tool = T.crop(node, { url: url(file), onReady() { fitTall(); soon(20); }, onChange() { sample.done = null; fitTall(); soon(); } });
        return sample;
      }
      /** The sample seen straight on, repeating, with its own gray for colors picked by hand. Worked out once per change. */
      function pictureOf(sample) {
        if (sample.done) return sample.done;
        const { canvas, kept } = T.seamless(T.flatten(sample.tool.image, sample.tool.corners(), 1024)), { hex, gray } = T.toned(canvas);
        return (sample.done = { canvas, gray, hex, kept, url: canvas.toDataURL('image/jpeg', .86), grayUrl: gray.toDataURL('image/jpeg', .86) });
      }
      function material(pictures) {
        const base = samples[0], done = pictureOf(base), { w, h } = feet(), taken = [];
        const look = (which, tint) => ({ type: 'image', image: pictures(which, tint), w: w * done.kept[0], h: h * done.kept[1], ...(tint ? { tint: true } : {}), credit: credit() });
        const list_ = samples.length > 1 || base.name ? samples.map((sample, index) => { const label = sample.name || (index ? `${lt('maker_color', 'Color')} ${index + 1}` : lt('maker_as_photo', 'As in the photo')), id = keyOf(label, taken); taken.push(id); return { id, name: label, hex: sample.color || pictureOf(sample).hex, ...(index ? { look: sample.color ? look(base, true) : look(sample, false) } : {}) }; }) : [{ id: 'natural', name: text(name.value) || lt('maker_as_photo', 'As in the photo'), hex: done.hex }];
        const said_ = text(name.value) || words(keyOf(sort.value || 'sample'));
        return { name: said_.slice(0, 120), sort: keyOf(sort.value || opts.sort || 'own'), trades: arr(opts.trades), ...(brandRow ? { brand: brandRow.id } : {}), look: look(base, false), colors: list_, finish: { roughness: Number(finish.value) } };
      }
      async function show() {
        if (gone || !samples[0]?.tool.image.naturalWidth) return;
        const now = material((sample, gray) => (gray ? pictureOf(sample).grayUrl : pictureOf(sample).url)); now.colors = arr(now.colors);
        first ||= opts.preview || await standIn(library);
        const visual = first(now, now.colors[Math.min(at, now.colors.length - 1)]?.id);
        if (gone || !visual || !root.FMVisuals) { live.classList.remove('busy'); return; }
        shown ||= root.FMVisualLibrary.picture(live, { reduced: true });
        await shown.show(visual); if (gone) return;
        live.classList.remove('busy');
        drawColors();
      }
      function drawColors() {
        colors.replaceChildren(...samples.map((sample, index) => {
          const dot = el('button', `fmmm-dot${index === at ? ' on' : ''}`); dot.title = sample.name || (index ? lt('maker_color', 'Color') : lt('maker_as_photo', 'As in the photo')); dot.setAttribute('aria-label', dot.title);
          if (sample.color) dot.style.background = `url("${pictureOf(samples[0]).grayUrl}") center/cover ${sample.color}`; else dot.style.backgroundImage = `url("${pictureOf(sample).url}")`;
          if (sample.color) dot.style.backgroundBlendMode = 'multiply';
          dot.addEventListener('click', () => { if (at === index) { edit(dot, sample, index); return; } at = index; samples.forEach((one) => { if (one.node) one.node.hidden = one !== (sample.node ? sample : samples[0]); }); soon(0); drawColors(); });
          return dot;
        }));
        const add = el('button', 'fmmm-dot add'); add.append(icon('fa-plus')); add.title = lt('maker_more_colors', 'Another color'); add.setAttribute('aria-label', add.title); add.addEventListener('click', () => edit(add, null, -1)); colors.append(add);
      }
      function edit(anchor, sample, index) {
        root.FMPicker.popover(anchor, (box_, close) => {
          const box = el('div', 'fmmm-pop'), color = el('input'), label = el('input'), done = el('button', 'fmmm-go', sample ? lt('maker_done', 'Done') : lt('maker_add', 'Add'));
          label.type = 'text'; label.placeholder = lt('maker_color_name', 'Name of the color'); label.value = sample?.name || ''; label.setAttribute('aria-label', label.placeholder);
          color.type = 'color'; color.value = sample?.color || '#6d7b8c'; color.setAttribute('aria-label', lt('maker_color', 'Color'));
          const keep = () => { if (sample) { sample.name = text(label.value); if (sample.color) sample.color = color.value; } else { samples.push({ color: color.value, name: text(label.value) }); at = samples.length - 1; } close(); soon(0); drawColors(); };
          done.addEventListener('click', keep); label.addEventListener('keydown', (event) => { if (event.key === 'Enter') keep(); });
          if (!sample || sample.color) box.append(color);
          box.append(label);
          if (!sample) { const two = el('div', 'two'), shoot = el('button', 'plain', lt('maker_its_photo', 'A photo of it')); shoot.addEventListener('click', async () => { const file = await choosePhoto(); if (!file) return; samples.forEach((one) => { if (one.node) one.node.hidden = true; }); const added = sampleOf(file); added.name = text(label.value); samples.push(added); at = samples.length - 1; close(); }); two.append(shoot, done); box.append(two); }
          else if (index) { const two = el('div', 'two'), out = el('button', 'plain', lt('remove', 'Remove')); out.addEventListener('click', () => { samples.splice(index, 1); sample.tool?.destroy(); at = 0; samples[0].node.hidden = false; close(); soon(0); drawColors(); }); two.append(out, done); box.append(two); }
          else box.append(done);
          box_.append(box);
        }, { label: lt('maker_color', 'Color'), width: 270 });
      }
      wide.addEventListener('input', () => { fitTall(); soon(); });
      tall.addEventListener('input', () => { ownTall = !!tall.value; soon(); });
      [unit, finish].forEach((node) => node.addEventListener('change', () => soon()));
      go.addEventListener('click', async () => {
        if (go.disabled) return; go.disabled = true; said.textContent = '';
        try {
          const pictures = new Map(), send = async (sample, gray) => { const done = pictureOf(sample), key = `${samples.indexOf(sample)}${gray ? 'g' : ''}`; if (!pictures.has(key)) pictures.set(key, `media:${(await upload(library.orgId, await blobOf(gray ? done.gray : done.canvas), `${keyOf(name.value || 'sample')}${gray ? '-gray' : ''}.webp`)).id}`); };
          for (const [index, sample] of samples.entries()) if (!sample.color) await send(sample, false); else if (index) await send(samples[0], true);
          made = await saved(library, material((sample, gray) => pictures.get(`${samples.indexOf(sample)}${gray ? 'g' : ''}`)));
          close();
        } catch (error) { go.disabled = false; said.textContent = text(error.message); }
      });
      const key = (event) => { if (event.key === 'Escape' && !document.querySelector('.fmpk-pop:not(.is-leaving)')) { event.preventDefault(); event.stopPropagation(); close(); } };
      document.addEventListener('keydown', key, true); shut.addEventListener('click', () => close());
      function close() {
        if (gone) return; gone = true; clearTimeout(timer); document.removeEventListener('keydown', key, true);
        veil.classList.add('is-leaving');
        setTimeout(() => { shown?.destroy(); samples.forEach((sample) => sample.tool?.destroy()); urls.forEach((one) => URL.revokeObjectURL(one)); veil.remove(); }, 200);
        resolve(made);
      }
      samples.push(sampleOf(opts.file)); fitTall();
      if (root.innerWidth > 760) name.focus();
    });
  }
  /** Seen on a sloped roof when there is nothing else to lay it on. */
  async function standIn(library) {
    const { items } = await library.rows(['visual_scene']), house = items.find((row) => row.shape === 'house'), scene = house && (await library.entry('visual_scene', house.id)).drawn;
    return (material, color) => scene && { id: 'preview', scene, brands: {}, materials: { preview: material }, set: { name: material.name, trades: [], choices: [], views: [], start: { show: 'finished' }, layers: [{ id: 'roof', name: material.name, on: { surface: 'roof', cover: 'all' }, material: `preview#${color}` }] } };
  }
  root.FMMaterialMaker = { open, plain, upload, choosePhoto, chooseFile, keyOf, words, credit };
})(typeof globalThis !== 'undefined' ? globalThis : this);
