/* public/libraries/apps/documents/marketing.js
 *
 * Template Studio's Marketing tab (docs/architecture/marketing-suite.md): the designs, making a piece from one (for the
 * company, a job, or one or several people), and the piece itself, open in the document editor. studio.js loads this
 * file when the tab or a piece is first opened and keeps the folder, its uploads and the way around.
 */
const TE = () => window.FirstMateTemplateEditor;
const api = () => window.DocumentsAPI;
const FOLDER = 'docfld_marketing';
const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const arr = (value) => (Array.isArray(value) ? value : []);
const text = (value) => String(value ?? '').trim();
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
const lt = (key, fallback, vars) => {
  let value = globalThis.PlatformLanguage?.text('documents', key, fallback, vars) ?? fallback;
  for (const [name, replacement] of Object.entries(vars || {})) value = String(value).replace(`{${name}}`, String(replacement));
  return value;
};
const toast = (words, good = false) => window.Portal?.ui?.showToast?.(lt('mkt_title', 'Marketing'), words, good);
const failed = (error, fallback) => toast(text(error?.data?.message || error?.message) || fallback, false);
const icon = (name) => `<i class="fas ${name}" aria-hidden="true"></i>`;
const make = (html) => { const holder = document.createElement('template'); holder.innerHTML = html.trim(); return holder.content.firstElementChild; };
const FROM = () => ({ company: lt('mkt_from_company', 'Your company'), project: lt('mkt_from_project', 'From a project'), user: lt('mkt_from_user', 'From your team') });
const sizeOf = (design) => text(design.size);

const CSS = `
.fmkt-about{margin:0 0 12px;color:var(--fm-text-3,#667085);font-size:13px}
.fmkt-phone{box-sizing:border-box;width:100%;height:42px;padding:0 12px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:10px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);font:inherit;font-size:16px}
.fmkt-row-h{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;margin:0 0 10px}.fmkt-row-h .fmkt-h{margin:0}
.fmkt-h{margin:0 0 10px;font-size:12.5px;font-weight:650;color:var(--fm-text-3,#667085)}
.fmkt-grid .fmdx-thumb{padding:14px}.fmkt-grid .fmdx-thumb img,.fmkt-grid .fmdx-thumb img.wide{align-self:center;border-radius:3px;max-height:100%}.fmkt-grid .fmdx-thumb img:not(.wide){height:100%}
.fmkt-grid .fmdx-tile-info small i{margin-right:5px;color:var(--primary-readable,var(--primary,#1570ef))}
.fmdx-modal.fmkt{width:min(1120px,100%);height:min(90dvh,820px);max-height:none;padding:0;gap:0;overflow:hidden;display:grid;grid-template-columns:minmax(0,1fr) 400px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828)}
.fmkt-stage{position:relative;min-width:0;min-height:0;overflow:auto;display:flex;flex-direction:column;align-items:center;gap:22px;padding:28px;background:color-mix(in srgb,var(--primary,#1570ef) 7%,var(--fm-surface,#fff))}
.fmkt-stage>:first-child{margin-top:auto}.fmkt-stage>:last-child{margin-bottom:auto}
.fmkt-sheet{flex:none;box-shadow:0 2px 5px rgba(16,24,40,.12),0 14px 40px rgba(16,24,40,.18);background:#fff;overflow:hidden;pointer-events:none}
.fmkt-stage.is-busy .fmkt-sheet{opacity:.55;transition:opacity .2s ease .15s}
.fmkt-side{min-width:0;min-height:0;display:flex;flex-direction:column;border-left:1px solid var(--fm-border,#e4e7ec)}
.fmkt-head{padding:20px 60px 14px 20px}.fmkt .fmkt-head h2{padding:0;font-size:17px;font-weight:800;line-height:1.25;color:inherit}.fmkt-head small{display:block;margin-top:3px;font-size:12.5px;color:var(--fm-text-3,#667085)}
.fmkt-side [data-choices]{flex:1}.fmkt-form{min-height:0;overflow:auto;padding:4px 20px 20px;display:flex;flex-direction:column;gap:20px}
.fmkt-form section{display:flex;flex-direction:column;gap:9px}.fmkt-form h3{margin:0;font-size:12.5px;font-weight:750;display:flex;justify-content:space-between;align-items:center;gap:8px}
.fmkt-foot{display:flex;gap:8px;justify-content:flex-end;padding:14px 20px;border-top:1px solid var(--fm-border,#e4e7ec)}
.fmkt-search{position:relative}.fmkt-search i{position:absolute;left:12px;top:12px;font-size:12px;color:var(--fm-text-3,#667085)}
.fmkt input[type=search],.fmkt select,.fmkt input[type=text],.fmkt textarea{width:100%;height:38px;padding:0 12px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:10px;background:var(--fm-surface,#fff);color:inherit;font:inherit;font-size:13px}.fmkt input[type=search]{padding-left:33px}.fmkt textarea{height:auto;padding:9px 12px;resize:vertical;line-height:1.4}
.fmkt :is(input,select,button):focus-visible{outline:2px solid var(--primary,#1570ef);outline-offset:1px}
.fmkt-rows{display:flex;flex-direction:column;max-height:300px;overflow:auto;border:1px solid var(--fm-border,#e4e7ec);border-radius:12px}
.fmkt-row{appearance:none;border:0;background:transparent;font:inherit;color:inherit;text-align:left;display:flex;align-items:center;gap:11px;padding:9px 11px;cursor:pointer;min-width:0}.fmkt-row+.fmkt-row{border-top:1px solid var(--fm-border,#eef0f3)}
.fmkt-row:hover,.fmkt-row[aria-checked=true]{background:color-mix(in srgb,var(--primary,#1570ef) 7%,var(--fm-surface,#fff))}
.fmkt-row>span:nth-child(2){flex:1;min-width:0}.fmkt-row strong,.fmkt-row small{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.fmkt-row strong{font-size:13px;font-weight:700}.fmkt-row small{margin-top:1px;font-size:11.5px;color:var(--fm-text-3,#667085)}
.fmkt-pic{flex:none;width:42px;height:42px;border-radius:9px;display:grid;place-items:center;overflow:hidden;background:color-mix(in srgb,var(--primary,#1570ef) 13%,var(--fm-surface,#fff));color:var(--primary-readable,var(--primary,#1570ef));font-size:13px;font-weight:800}.fmkt-pic img{width:100%;height:100%;object-fit:cover}.fmkt-row.is-person .fmkt-pic{border-radius:50%;width:36px;height:36px}
.fmkt-tick{flex:none;width:20px;height:20px;border-radius:6px;border:1.5px solid var(--fm-border,#cfd5de);display:grid;place-items:center;font-size:10px;color:transparent}.fmkt-row[aria-checked=true] .fmkt-tick{background:var(--primary,#1570ef);border-color:transparent;color:var(--on-primary,#fff)}
.fmkt-link{appearance:none;border:0;background:transparent;padding:2px;font:inherit;font-size:12.5px;font-weight:700;color:var(--primary-readable,var(--primary,#1570ef));cursor:pointer}
.fmkt-slots{display:flex;flex-wrap:wrap;gap:10px}.fmkt-slot{appearance:none;border:0;background:transparent;padding:0;font:inherit;font-size:12px;font-weight:650;color:inherit;cursor:pointer;text-align:left;width:calc(50% - 5px)}
.fmkt-slot span{display:block;aspect-ratio:3/2;border-radius:11px;overflow:hidden;margin-bottom:5px;border:2px solid transparent;background:color-mix(in srgb,var(--primary,#1570ef) 10%,var(--fm-surface,#fff))}.fmkt-slot img{width:100%;height:100%;object-fit:cover;display:block}
.fmkt-slot[aria-expanded=true] span{border-color:var(--primary,#1570ef)}
.fmkt-strip{display:grid;grid-template-columns:repeat(4,1fr);gap:7px;max-height:214px;overflow:auto;padding:2px}.fmkt-strip button{position:relative;appearance:none;padding:0;border:2px solid transparent;border-radius:10px;overflow:hidden;aspect-ratio:1;cursor:pointer;background:color-mix(in srgb,var(--primary,#1570ef) 10%,var(--fm-surface,#fff));color:var(--primary-readable,var(--primary,#1570ef));font:inherit;font-size:11px;font-weight:700;display:grid;place-items:center;align-content:center;gap:5px}.fmkt-strip img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}.fmkt-strip button[aria-pressed=true]{border-color:var(--primary,#1570ef)}
.fmkt-ok{display:flex;gap:11px;align-items:flex-start;padding:13px;border-radius:12px;border:1.5px solid color-mix(in srgb,var(--primary,#1570ef) 35%,transparent);background:color-mix(in srgb,var(--primary,#1570ef) 6%,var(--fm-surface,#fff));font-size:13px;line-height:1.45;cursor:pointer}.fmkt-ok input{flex:none;width:18px;height:18px;margin:1px 0 0;accent-color:var(--primary,#1570ef)}
.fmkt-note{padding:11px 13px;border-radius:12px;font-size:12.5px;line-height:1.45;background:color-mix(in srgb,#f79009 12%,var(--fm-surface,#fff));display:flex;gap:9px}.fmkt-note i{color:#b54708;margin-top:3px}
.fmkt-reach{appearance:none;display:inline-flex;align-items:center;gap:7px;height:28px;padding:0 11px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:999px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);font:inherit;font-size:12.5px;font-weight:600;cursor:pointer}.fmkt-reach i{font-size:11px;color:var(--primary-readable,var(--primary,#1570ef))}.fmkt-reach:hover{border-color:var(--primary,#1570ef)}
.fmkt-list [data-mine]:not([hidden])+[data-designs]:not(:empty){margin-top:24px}.fmkt-list [hidden]{display:none!important}
.fmkt-none{padding:22px 14px;text-align:center;font-size:13px;color:var(--fm-text-3,#667085)}
.fmdx-modal.fmkt-print{width:min(500px,100%);padding:22px;gap:14px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828)}.fmkt-print h2{font-size:17px;color:inherit}
.fmkt-formats{display:flex;flex-direction:column;gap:8px}.fmkt-formats label{display:flex;gap:13px;align-items:center;padding:12px 14px;border:1.5px solid var(--fm-border,#e4e7ec);border-radius:13px;cursor:pointer}.fmkt-formats label:has(>:checked){border-color:var(--primary,#1570ef);background:color-mix(in srgb,var(--primary,#1570ef) 6%,var(--fm-surface,#fff))}.fmkt-formats input{accent-color:var(--primary,#1570ef);margin:0}.fmkt-formats strong{display:block;font-size:13.5px}.fmkt-formats small{font-size:12px;color:var(--fm-text-3,#667085)}
.fmkt-mark{flex:none;width:34px;height:34px;color:var(--primary-readable,var(--primary,#1570ef))}
.fmdx-modal.fmkt .fmdx-btn:not(.primary),.fmdx-modal.fmkt>.fmdx-modal-close,.fmdx-modal.fmkt-print>.fmdx-modal-close{background:var(--fm-surface,#fff);color:var(--fm-text,#101828);border-color:var(--fm-border-strong,#d0d5dd)}
.fmkt-screen{height:100%;min-height:0;display:flex;flex-direction:column}
.fmkt-setup.fmkt-form{flex:none;overflow:visible;padding:2px 0 8px}
.fmkt-tiles{display:flex;flex-wrap:wrap;gap:10px}
.fmkt-tile{appearance:none;border:0;background:transparent;padding:0;font:inherit;color:inherit;cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:6px;width:calc(33.333% - 7px);min-width:0}
.fmkt-tile-pic{display:block;flex:none;overflow:hidden;border-radius:6px;background:#fff;box-shadow:0 0 0 1px var(--fm-border,#e4e7ec),0 2px 6px rgba(16,24,40,.12);pointer-events:none;outline:2.5px solid transparent;outline-offset:2px}
.fmkt-tile[aria-checked=true] .fmkt-tile-pic{outline-color:var(--primary,#1570ef)}
.fmkt-tile-name{font-size:12px;font-weight:650;text-align:center;line-height:1.25;color:var(--fm-text-2,#344054)}.fmkt-tile[aria-checked=true] .fmkt-tile-name{color:var(--primary-readable,var(--primary,#1570ef))}
.fmkt-tile:focus-visible{outline:none}.fmkt-tile:focus-visible .fmkt-tile-pic{outline-color:var(--primary,#1570ef)}
.fmkt-ask{display:flex;flex-direction:column;gap:9px}.fmkt-ask small{font-size:12px;color:var(--fm-text-3,#667085)}
.fmkt-form section[data-asks]{gap:20px}.fmkt-form [hidden]{display:none!important}
@media(max-width:900px){.fmdx-modal.fmkt{grid-template-columns:1fr;grid-template-rows:minmax(150px,34%) minmax(0,1fr);height:min(94dvh,900px)}.fmkt-side{border-left:0;border-top:1px solid var(--fm-border,#e4e7ec)}.fmkt-stage{flex-direction:row;padding:16px;gap:14px}.fmkt-stage>:first-child{margin:auto 0 auto auto}.fmkt-stage>:last-child{margin:auto auto auto 0}.fmkt-stage>:only-child{margin:auto}.fmkt-head{padding:14px 56px 10px 16px}.fmkt-form{padding:4px 16px 16px}}
`;
function styles() {
  TE()?.styles?.();
  if (document.getElementById('fmktCss')) return;
  const style = document.createElement('style');
  style.id = 'fmktCss';
  style.textContent = CSS;
  document.head.append(style);
}

// ---- the designs ------------------------------------------------------------------------------------------------

/**
 * The designs, under whatever the folder holds. options: orgId, openPiece(item), editDesign(design), menu(trigger,
 * entries), shows(row) (what the list's search and Shown menu leave), drawn() after each drawing. Answers { rows, count,
 * shown, draw, refresh, destroy } once the list is read; `count` 0 means the suite is not on.
 */
export async function mountDesigns(host, options) {
  styles();
  const { orgId } = options;
  let rows = [], shown = [], gone = false, phone = true;
  const read = async () => { const result = await api().marketing.designs(orgId); rows = arr(result?.designs); phone = result?.phone !== false; };
  const card = (design) => `<div class="fmdx-tile" data-mkt="${esc(design.id)}">
    <button type="button" class="fmdx-tile-open" data-mkt-make><span class="fmdx-thumb" data-mkt-picture></span><span class="fmdx-tile-info"><strong>${esc(design.name)}</strong><small>${esc([sizeOf(design), FROM()[design.made_from]].filter(Boolean).join(' · '))}</small></span></button>
    ${options.editDesign ? `<button type="button" class="fmdx-icon-btn" data-card-menu aria-label="${esc(lt('mkt_design_actions', 'Design actions'))}"><i class="fas fa-ellipsis"></i></button>` : ''}</div>`;
  const draw = () => {
    if (gone || !host.isConnected) return;
    shown = rows.filter((design) => options.shows?.(design) !== false);
    const ask = rows.length && !phone ? `<button type="button" class="fmkt-reach" data-mkt-phone title="${esc(lt('mkt_no_company_phone', 'Your company has no phone number yet.'))}">${icon('fa-phone')}${esc(lt('mkt_phone_title', 'Add your phone number'))}</button>` : '';
    host.innerHTML = shown.length ? `<div class="fmkt-row-h"><h2 class="fmkt-h">${esc(lt('mkt_designs', 'Make something'))}</h2>${ask}</div><div class="fmdx-tile-grid fmkt-grid">${shown.map(card).join('')}</div>` : '';
    host.querySelector('[data-mkt-phone]')?.addEventListener('click', () => addPhone({ orgId, onDone: () => { phone = true; void read().then(() => { if (!gone) draw(); }, () => {}); } }));
    for (const tile of host.querySelectorAll('[data-mkt]')) {
      const design = rows.find((row) => row.id === tile.dataset.mkt);
      api().thumbnails.paint(tile.querySelector('[data-mkt-picture]'), orgId, 'template', design);
      tile.querySelector('[data-mkt-make]').addEventListener('click', () => void openMaker({ orgId, design, onDone: options.openPiece }));
      tile.querySelector('[data-card-menu]')?.addEventListener('click', (event) => { event.stopPropagation(); options.menu(event.currentTarget, [
        { icon: 'fa-plus', label: lt('mkt_use', 'Use this design'), onSelect: () => void openMaker({ orgId, design, onDone: options.openPiece }) },
        { icon: 'fa-pen', label: lt('mkt_edit_design', 'Edit the design'), onSelect: () => options.editDesign(design) },
        ...(options.copyDesign ? [{ icon: 'fa-copy', label: lt('mkt_copy_design', 'Copy as a new design'), onSelect: () => options.copyDesign(design) }] : [])
      ]); });
    }
    options.drawn?.();
  };
  await read().catch((error) => { rows = []; console.warn('[marketing] designs', error); });
  draw();
  const off = api().thumbnails.follow(orgId, (drawn) => {
    if (gone) return;
    if (!drawn) { void read().then(draw, () => {}); return; }
    const design = drawn.kind === 'template' && rows.find((row) => row.id === drawn.id);
    if (!design || drawn.draft) return;
    design.thumbnail = drawn.thumbnail;
    const tile = [...host.querySelectorAll('[data-mkt]')].find((entry) => entry.dataset.mkt === design.id);
    if (tile) api().thumbnails.paint(tile.querySelector('[data-mkt-picture]'), orgId, 'template', design);
  });
  return { get rows() { return rows; }, get count() { return rows.length; }, get shown() { return shown.length; }, draw, refresh: () => read().then(draw), destroy() { gone = true; off?.(); } };
}

// ---- making a piece, and changing what it is about ----------------------------------------------------------------

/** Every page of a filled-in design, as large as there is room for. */
function drawPages(stage, drawn) {
  const pages = arr(drawn?.document?.pages), M = window.FMDocModel, paper = M.paperDimensions(drawn.document), narrow = window.matchMedia('(max-width:900px)').matches;
  const px = 96 / 72, many = Math.max(1, pages.length), wide = stage.clientWidth - (narrow ? 32 : 56), tall = stage.clientHeight - (narrow ? 32 : 56);
  const side = paper.h_pt > paper.w_pt * 1.2 && !narrow, gap = 22 * (many - 1);
  const scale = Math.min((side ? (wide - gap) / many : narrow && many > 1 ? wide * 0.92 : wide) / (paper.w_pt * px), (side || narrow ? tall : (tall - gap) / many) / (paper.h_pt * px), 1.9);
  stage.style.flexDirection = side ? 'row' : '';
  stage.style.alignItems = 'center';
  const sheets = pages.map((page) => {
    const sheet = make('<div class="fmkt-sheet"></div>');
    sheet.style.width = `${Math.round(paper.w_pt * px * scale)}px`; sheet.style.height = `${Math.round(paper.h_pt * px * scale)}px`;
    return [sheet, page];
  });
  stage.replaceChildren(...sheets.map(([sheet]) => sheet));
  if (side) for (const [sheet, index] of sheets.map(([sheet], index) => [sheet, index])) { sheet.style.marginLeft = index ? '0' : 'auto'; sheet.style.marginRight = index === sheets.length - 1 ? 'auto' : '0'; }
  for (const [sheet, page] of sheets) window.FMDocRenderer.render(sheet, { document: { ...drawn.document, pages: [page] }, theme: drawn.theme, themeContext: drawn.themeContext, widgetData: drawn.widgetData, mode: 'static', scale });
}

/**
 * What a piece is about and looks like: whom it is for, its look, its options and its photos. The same controls make a
 * new piece (openMaker, with a preview and Create) and change one that is open (the editor's settings tray, `live`,
 * where a choice is saved as it is made). Everything asked comes from the design's declaration
 * (documents/marketing/declaration.ts); nothing here knows a particular design.
 *
 * options: orgId; design (a new piece from it) or piece (what marketing.piece answers); slot (this photo's choices are
 * open); projectId; changed(state) with { ready, drawn, busy }; live: { save(change) -> piece, state(id, error) }.
 * Answers { send(), showSlot(key), update(piece), destroy() }.
 */
function mountChoices(host, { orgId, design, piece, slot = '', projectId = '', live = null, changed = () => {} }) {
  let was = piece ? obj(piece.piece) : {};
  const from = piece ? was.made_from : design.made_from, templateId = piece ? was.template_id : design.id;
  const declared = piece ? obj(piece.declaration) : design, looks = arr(declared.variants), asks = arr(declared.options).filter((option) => option.kind !== 'photo');
  const s = { project: projectId || text(was.project_id), job: piece?.job || null, people: arr(was.user_ids).slice(), photos: piece ? { ...obj(was.photos) } : undefined, slot, sure: false, available: arr(piece?.available), fields: arr(piece?.photos), confirm: '',
    variant: text(was.variant) || text(looks[0]?.id), values: { ...obj(was.values) }, replace: false };
  let consented = new Set(arr(was.consent).flatMap((entry) => arr(entry.media_ids)));
  host.classList.add('fmkt-form');
  host.innerHTML = '<section data-who hidden></section><section data-looks hidden></section><section data-asks hidden></section><section data-photos hidden></section><div data-sure></div>';
  let gone = false, turn = 0, timer = 0, drawn = null, stale = false, replacing = false, dirty = false, chain = Promise.resolve();
  const $ = (selector) => host.querySelector(selector);

  const ready = () => (from === 'project' ? !!s.project : from === 'user' ? s.people.length > 0 : true);
  const asked = () => ({ ...(from !== 'user' && s.project ? { project_id: s.project } : {}), ...(from === 'user' ? { user_ids: s.people } : {}), ...(s.photos ? { photos: s.photos } : {}),
    ...(looks.length > 1 ? { variant: s.variant } : {}), ...(asks.length ? { values: s.values } : {}) });
  const needsWord = () => Object.values(obj(s.photos)).some((photo) => photo.media_id && !consented.has(photo.media_id));
  const may = () => ready() && !(needsWord() && !s.sure) && !(replacing && !s.replace);
  const sync = () => { if (!gone) changed({ ready: may() && !!drawn && !stale, busy: stale, drawn }); };
  async function preview() {
    const mine = ++turn;
    try {
      const result = await api().marketing.preview(orgId, { template_id: templateId, ...asked(), tiles: tiled, ...(piece ? { version: Number(was.template_version) || undefined } : {}) });
      if (gone || mine !== turn) return;
      drawn = result.drawn; stale = false; s.available = arr(result.available); s.fields = arr(result.photos); s.photos = { ...obj(result.piece.photos) }; s.confirm = text(result.confirm);
      drawPhotos(); drawSure(); if (result.tiles) drawTiles(arr(result.tiles));
      commit();
    } catch (error) { if (!gone && mine === turn) { stale = false; failed(error, lt('mkt_preview_failed', 'The preview could not be drawn.')); } }
    finally { sync(); }
  }
  // An answer still on its way is about the choice before this one: it must not put that one's photos back.
  // Tiles show each look and choice with everything else as chosen, so they are drawn again when the subject or photos change.
  let tiled = looks.length > 1 || asks.some((option) => option.kind === 'choice');
  const pictures = tiled;
  const later = (wait = 120) => { turn += 1; stale = true; dirty = true; tiled = pictures; clearTimeout(timer); timer = setTimeout(() => { void preview(); tiled = false; }, wait); sync(); };

  // ---- its look and its options: small pictures for each look and each choice, words in a box
  const looksEl = $('[data-looks]'), asksEl = $('[data-asks]');
  const tileGroup = (title, option) => `<h3>${esc(title)}</h3><div class="fmkt-tiles" role="radiogroup" aria-label="${esc(title)}" data-tiles="${esc(option)}"></div>`;
  function drawTiles(tiles) {
    const groups = [['variant', lt('mkt_style', 'Style'), looksEl], ...asks.filter((option) => option.kind === 'choice').map((option) => [option.key, option.label, asksEl.querySelector(`[data-choice="${window.CSS.escape(option.key)}"]`)])];
    for (const [option, , host] of groups) {
      const list = host?.querySelector('.fmkt-tiles');
      if (!list) continue;
      const mine = tiles.filter((tile) => tile.option === option), now = option === 'variant' ? s.variant : text(s.values[option] ?? asks.find((entry) => entry.key === option)?.default);
      list.replaceChildren(...mine.map((tile) => {
        const button = make(`<button type="button" class="fmkt-tile" role="radio" aria-checked="${tile.value === now}" data-value="${esc(tile.value)}"><span class="fmkt-tile-pic"></span><span class="fmkt-tile-name">${esc(tile.label)}</span></button>`);
        const pic = button.querySelector('.fmkt-tile-pic'), paper = window.FMDocModel.paperDimensions(tile.drawn.document), px = 96 / 72, box = paper.h_pt > paper.w_pt * 1.4 ? 170 : 92;
        // A wide piece is as wide as its column, never wider: three to a row. A tall one is taller, so its layout reads.
        const room = list.clientWidth ? (list.clientWidth - 20) / 3 : box * 1.2, scale = Math.min(room / (paper.w_pt * px), box / (paper.h_pt * px));
        pic.style.width = `${Math.round(paper.w_pt * px * scale)}px`; pic.style.height = `${Math.round(paper.h_pt * px * scale)}px`;
        window.FMDocRenderer.render(pic, { document: tile.drawn.document, theme: tile.drawn.theme, themeContext: tile.drawn.themeContext, widgetData: tile.drawn.widgetData, mode: 'static', scale });
        button.addEventListener('click', () => {
          // Back to the look it has: nothing would be replaced after all.
          if (option === 'variant' && replacing && tile.value === text(was.variant)) { replacing = false; s.replace = false; $('[data-sure]').innerHTML = ''; }
          if (option === 'variant') s.variant = tile.value; else s.values = { ...s.values, [option]: tile.value };
          list.querySelectorAll('.fmkt-tile').forEach((entry) => entry.setAttribute('aria-checked', String(entry === button)));
          // The other pictures show the rest as chosen, so they follow this choice too.
          later(60);
        });
        return button;
      }));
    }
  }
  if (looks.length > 1) { looksEl.hidden = false; looksEl.innerHTML = tileGroup(lt('mkt_style', 'Style'), 'variant'); }
  if (asks.length) {
    asksEl.hidden = false;
    asksEl.innerHTML = asks.map((option) => option.kind === 'choice'
      ? `<div class="fmkt-ask" data-choice="${esc(option.key)}">${tileGroup(option.label, option.key)}${option.help ? `<small>${esc(option.help)}</small>` : ''}</div>`
      : `<label class="fmkt-ask"><h3>${esc(option.label)}</h3>${Number(option.lines) > 1 ? `<textarea rows="${Math.min(4, Number(option.lines))}" maxlength="${Number(option.max) || 80}" data-words="${esc(option.key)}"></textarea>` : `<input type="text" maxlength="${Number(option.max) || 80}" data-words="${esc(option.key)}">`}${option.help ? `<small>${esc(option.help)}</small>` : ''}</label>`).join('');
    asksEl.querySelectorAll('[data-words]').forEach((input) => {
      const key = input.dataset.words, option = asks.find((entry) => entry.key === key);
      input.value = s.values[key] ?? text(option?.default);
      input.addEventListener('input', () => { s.values = { ...s.values, [key]: input.value }; later(450); });
    });
  }

  // ---- whom it is about
  const who = $('[data-who]');
  async function search(list, find, row) {
    const mine = (list._turn = (list._turn || 0) + 1);
    const rows = await find().catch((error) => { failed(error, ''); return []; });
    if (gone || mine !== list._turn) return null;
    list.replaceChildren(...(rows.length ? rows.map(row) : [make(`<div class="fmkt-none">${esc(lt('mkt_nothing_found', 'Nothing found.'))}</div>`)]));
    return rows;
  }
  const searchBox = (placeholder) => `<label class="fmkt-search">${icon('fa-magnifying-glass')}<input type="search" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}"></label><div class="fmkt-rows"></div>`;
  function drawJob() {
    who.hidden = false;
    who.innerHTML = `<h3>${esc(lt('mkt_which_job', 'Which project?'))}</h3>${searchBox(lt('mkt_find_job', 'Find a project'))}`;
    const list = who.querySelector('.fmkt-rows'), input = who.querySelector('input');
    const run = () => void search(list, async () => arr((await api().marketing.jobs(orgId, input.value)).jobs), (job) => { const row = jobRow(job); row.addEventListener('click', () => { s.project = job.id; s.job = job; s.photos = undefined; s.sure = false; drawChosenJob(); later(); }); return row; });
    let wait = 0; input.addEventListener('input', () => { clearTimeout(wait); wait = setTimeout(run, 180); });
    run();
  }
  function drawChosenJob() {
    who.hidden = false;
    const job = s.job || { name: lt('mkt_this_job', 'This project'), photos: s.available.length, area: '' };
    who.innerHTML = `<h3>${esc(lt('mkt_project', 'Project'))}<button type="button" class="fmkt-link">${esc(lt('mkt_change', 'Change'))}</button></h3><div class="fmkt-rows"></div>`;
    const row = jobRow(job); row.disabled = true; row.style.cursor = 'default';
    who.querySelector('.fmkt-rows').append(row);
    who.querySelector('.fmkt-link').addEventListener('click', drawJob);
  }
  function drawPeople() {
    who.hidden = false;
    who.innerHTML = `<h3><span>${esc(lt('mkt_whose_card', 'Whose card?'))}</span><button type="button" class="fmkt-link" hidden></button></h3>${searchBox(lt('mkt_find_person', 'Find a person'))}`;
    const list = who.querySelector('.fmkt-rows'), input = who.querySelector('input'), everyone = who.querySelector('.fmkt-link');
    let found = [];
    const mark = () => {
      list.querySelectorAll('[data-person]').forEach((row) => row.setAttribute('aria-checked', String(s.people.includes(row.dataset.person))));
      everyone.hidden = found.length < 2 || found.length > 60;
      everyone.textContent = found.every((person) => s.people.includes(person.id)) ? lt('mkt_clear', 'Clear') : lt('mkt_everyone', 'Choose all {count}', { count: found.length });
    };
    const run = async () => {
      found = await search(list, async () => arr((await api().marketing.people(orgId, input.value)).people), (person) => {
        const row = personRow(orgId, person);
        row.addEventListener('click', () => { const on = !s.people.includes(person.id); s.people = on ? [person.id, ...s.people] : s.people.filter((id) => id !== person.id); mark(); later(); });
        return row;
      }) || found;
      mark();
    };
    everyone.addEventListener('click', () => { const all = found.map((person) => person.id); s.people = all.every((id) => s.people.includes(id)) ? s.people.filter((id) => !all.includes(id)) : [...new Set([...s.people, ...all])].slice(0, 60); mark(); later(); });
    let wait = 0; input.addEventListener('input', () => { clearTimeout(wait); wait = setTimeout(() => void run(), 180); });
    void run();
  }

  // ---- its photos
  const photosEl = $('[data-photos]');
  function drawPhotos() {
    photosEl.hidden = !s.fields.length || (from === 'project' && !s.project);
    if (photosEl.hidden) return;
    const open = s.fields.find((field) => field.key === s.slot), chosen = (key) => text(obj(obj(s.photos)[key]).media_id);
    photosEl.innerHTML = `<h3>${esc(lt('mkt_photos', 'Photos'))}</h3><div class="fmkt-slots">${s.fields.map((field) => `<button type="button" class="fmkt-slot" data-slot="${esc(field.key)}" aria-expanded="${field.key === s.slot}"><span><img src="${esc(thumb(obj(field.photo).url))}" alt=""></span>${esc(field.label)}</button>`).join('')}</div>
      ${open ? `<div class="fmkt-strip">${s.available.map((photo) => `<button type="button" data-photo="${esc(photo.media_id)}" aria-pressed="${chosen(open.key) === photo.media_id}" title="${esc(photo.label)}"><img src="${esc(photo.thumb_url)}" alt="${esc(photo.label)}" loading="lazy"></button>`).join('')}<button type="button" data-more>${icon('fa-images')}${esc(lt('mkt_more_photos', 'More'))}</button><button type="button" data-library aria-pressed="${!chosen(open.key)}">${icon('fa-house-chimney')}${esc(lt('mkt_stock_photo', 'Stock photo'))}</button></div>` : ''}`;
    const set = (id) => { const next = { ...obj(s.photos) }; if (id) next[open.key] = { media_id: id }; else delete next[open.key]; s.photos = next; s.sure = false; later(); drawPhotos(); drawSure(); };
    photosEl.querySelectorAll('[data-slot]').forEach((button) => button.addEventListener('click', () => { s.slot = s.slot === button.dataset.slot ? '' : button.dataset.slot; drawPhotos(); }));
    photosEl.querySelectorAll('[data-photo]').forEach((button) => button.addEventListener('click', () => set(button.dataset.photo)));
    photosEl.querySelector('[data-library]')?.addEventListener('click', () => set(''));
    photosEl.querySelector('[data-more]')?.addEventListener('click', async () => {
      const media = await TE().pickDocumentMedia({ organizationId: orgId, ownerType: 'document_folder_item', ownerId: text(piece?.item?.id) || 'marketing' }).catch((error) => { failed(error, ''); return null; });
      if (media?.media_id) set(media.media_id);
    });
  }
  const thumb = (url) => (/\/media\/[^?]+\/file/.test(url) ? url.replace(/variant=[^&]*/, 'variant=thumb_640') : url);

  function drawSure() {
    const sureEl = $('[data-sure]');
    if (replacing) { sync(); return; }
    if (!needsWord()) { sureEl.innerHTML = ''; sync(); return; }
    if (!sureEl.firstChild) {
      sureEl.innerHTML = `<label class="fmkt-ok"><input type="checkbox"><span></span></label>`;
      sureEl.querySelector('input').addEventListener('change', (event) => { s.sure = event.target.checked; dirty = dirty || s.sure; sync(); commit(); });
    }
    sureEl.querySelector('span').textContent = s.confirm || text(piece?.confirm);
    sureEl.querySelector('input').checked = s.sure;
    sync();
  }

  /** What was chosen, saved. A new look starts the piece again from its design: said before anything the person changed is replaced. */
  async function send() {
    const change = { ...asked(), ...(s.sure ? { photo_permission: { confirmed: true } } : {}) };
    try { return piece ? await live.save({ ...change, ...(s.replace ? { replace_edits: true } : {}) }) : await api().marketing.create(orgId, { template_id: templateId, ...change }); }
    catch (error) {
      if (text(error?.data?.error) !== 'marketing_piece_edited' || s.replace) throw error;
      $('[data-sure]').innerHTML = `<label class="fmkt-ok"><input type="checkbox" data-replace><span>${esc(lt('mkt_replace_edits', 'This piece was changed in the editor. The new style starts it again from the design, and those changes are replaced.'))}</span></label>`;
      $('[data-replace]').addEventListener('change', (event) => { s.replace = event.target.checked; dirty = true; sync(); commit(); });
      replacing = true; sync();
      return null;
    }
  }
  // An open piece keeps each choice as it is made, one save at a time; what cannot be kept yet waits for its answer here.
  const retry = live ? window.FirstMateEditorFrame.retrier(() => { dirty = true; commit(); }) : null;
  function commit() {
    if (!live || gone || !dirty || stale || !may()) return;
    dirty = false;
    live.state('saving');
    chain = chain.then(send).then((saved) => {
      retry.ok(); live.state('saved');
      if (saved && !gone) { replacing = false; s.replace = false; s.sure = false; take(saved); drawSure(); }
    }).catch((error) => {
      dirty = true;
      const again = retry.failed(error);
      live.state(again ? 'retrying' : 'error', error);
      if (!again) failed(error, lt('mkt_save_failed', 'It could not be saved.'));
    });
  }
  function take(next) {
    was = obj(next.piece);
    consented = new Set(arr(was.consent).flatMap((entry) => arr(entry.media_ids)));
  }

  if (from === 'user') drawPeople();
  else if (from === 'project') { if (s.project) drawChosenJob(); else drawJob(); }
  sync();
  // An open piece already says what it has: only its small pictures are still to be drawn.
  if (!piece || pictures) void preview(); else { drawPhotos(); drawSure(); }
  return {
    send,
    showSlot(key) { s.slot = key; drawPhotos(); $(`[data-slot="${window.CSS.escape(key)}"]`)?.scrollIntoView({ block: 'nearest' }); },
    /** Changed somewhere else (the assistant): shown as it now is, unless a choice made here is still waiting. */
    update(next) {
      if (dirty || stale || replacing) { take(next); return; }
      take(next); piece = next;
      Object.assign(s, { project: text(was.project_id), job: s.project === text(was.project_id) ? s.job : null, people: arr(was.user_ids).slice(), photos: { ...obj(was.photos) }, available: arr(next.available), fields: arr(next.photos), variant: text(was.variant) || s.variant, values: { ...obj(was.values) } });
      if (from === 'project') drawChosenJob(); else if (from === 'user') drawPeople();
      asksEl.querySelectorAll('[data-words]').forEach((input) => { if (input !== document.activeElement) input.value = s.values[input.dataset.words] ?? text(asks.find((entry) => entry.key === input.dataset.words)?.default); });
      drawPhotos(); drawSure();
      if (pictures) { tiled = true; void preview(); tiled = false; }
    },
    retry() { retry?.now(); },
    /** Closed a moment after a choice: it is still kept. */
    destroy() { if (gone) return; clearTimeout(timer); if (dirty) { stale = false; commit(); } gone = true; retry?.destroy(); }
  };
}

/** The window that makes a piece: the choices beside it as it will be printed. onDone(item) once it is made. */
export async function openMaker({ orgId, design, projectId = '', onDone }) {
  styles();
  if (!window.FMDocRenderer?.render || !window.FMDocModel) { toast(lt('mkt_not_loaded', 'Reload the page and try again.')); return; }
  let choices = null, drawn = null;
  const modal = TE().openModal(`<div class="fmkt-stage" data-stage></div><div class="fmkt-side"><header class="fmkt-head"><h2>${esc(design.name)}</h2><small>${esc([design.product, design.size].filter(Boolean).join(', '))}</small></header>
    <div data-choices></div>
    <footer class="fmkt-foot"><button type="button" class="fmdx-btn" data-cancel>${esc(lt('mkt_cancel', 'Cancel'))}</button><button type="button" class="fmdx-btn primary" data-save disabled>${esc(lt('mkt_create', 'Create'))}</button></footer></div>`, { className: 'fmkt', onClose: () => { choices?.destroy(); observer.disconnect(); } });
  const stage = modal.el.querySelector('[data-stage]'), save = modal.el.querySelector('[data-save]');
  const observer = new ResizeObserver(() => { if (drawn) drawPages(stage, drawn); });
  observer.observe(stage);
  modal.el.querySelector('[data-cancel]').addEventListener('click', modal.close);
  choices = mountChoices(modal.el.querySelector('[data-choices]'), { orgId, design, projectId, changed(now) {
    stage.classList.toggle('is-busy', now.busy);
    save.disabled = !now.ready;
    if (now.drawn && now.drawn !== drawn) { drawn = now.drawn; drawPages(stage, drawn); }
  } });
  save.addEventListener('click', async () => {
    save.disabled = true;
    try { const made = await choices.send(); modal.close(); onDone?.(made.item); }
    catch (error) { save.disabled = false; failed(error, lt('mkt_save_failed', 'It could not be saved.')); }
  });
}

const photoCount = (count) => (count === 1 ? lt('mkt_photo_one', '1 photo') : count ? lt('mkt_photo_many', '{count} photos', { count }) : lt('mkt_photo_none', 'No photos'));
const jobRow = (job) => make(`<button type="button" class="fmkt-row"><span class="fmkt-pic">${job.thumb_url ? `<img src="${esc(job.thumb_url)}" alt="" loading="lazy">` : icon('fa-house')}</span><span><strong>${esc(job.name)}</strong><small>${esc([job.area, photoCount(job.photos)].filter(Boolean).join(' · '))}</small></span></button>`);
const MISSING = () => ({ title: lt('mkt_no_title', 'no job title'), phone: lt('mkt_no_phone', 'no phone'), email: lt('mkt_no_email', 'no email') });
function personRow(orgId, person) {
  const gaps = arr(person.missing).map((key) => MISSING()[key]).filter(Boolean), picture = person.photo ? window.PlatformAPI?.media?.imageUrl?.(orgId, person.photo, 'thumb_320') : '';
  return make(`<button type="button" role="checkbox" class="fmkt-row is-person" data-person="${esc(person.id)}"><span class="fmkt-pic">${picture ? `<img src="${esc(picture)}" alt="">` : esc(text(person.name).split(/\s+/).map((part) => part[0]).slice(0, 2).join('').toUpperCase())}</span><span><strong>${esc(person.name)}</strong><small>${esc([person.title, ...gaps.filter((gap) => gap !== MISSING().title || !person.title)].filter(Boolean).join(', '))}</small></span><span class="fmkt-tick">${icon('fa-check')}</span></button>`);
}

/** Asks for the company's phone number, which every piece prints. */
export function addPhone({ orgId, onDone }) {
  styles();
  const modal = TE().openModal(`<h2>${esc(lt('mkt_phone_title', 'Add your phone number'))}</h2><form data-phone><p class="fmkt-about">${esc(lt('mkt_phone_about', 'It goes on everything you print, and on your documents.'))}</p>
    <input class="fmkt-phone" type="tel" autocomplete="tel" maxlength="40" required aria-label="${esc(lt('mkt_phone_label', 'Company phone number'))}" placeholder="(555) 555-0100">
    <div class="fmdx-modal-foot"><button type="submit" class="fmdx-btn primary">${esc(lt('mkt_phone_save', 'Save'))}</button></div></form>`, { className: 'fmkt-print' });
  const form = modal.el.querySelector('form'), input = form.querySelector('input'), button = form.querySelector('button');
  input.focus();
  form.addEventListener('submit', async (event) => {
    event.preventDefault(); button.disabled = true;
    try { await api().marketing.addPhone(orgId, text(input.value)); modal.close(); onDone?.(); } catch (error) { button.disabled = false; failed(error, lt('mkt_save_failed', 'It could not be saved.')); }
  });
}

// ---- the file to print ----------------------------------------------------------------------------------------------

const MARKS = {
  trim: '<rect x="7" y="5" width="20" height="24" rx="1" fill="currentColor" opacity=".25" stroke="currentColor" stroke-width="2"/>',
  bleed: '<rect x="4" y="2" width="26" height="30" rx="1" fill="currentColor" opacity=".25"/><rect x="8" y="6" width="18" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="3 2"/>',
  marks: '<rect x="9" y="7" width="16" height="20" fill="currentColor" opacity=".25"/><path d="M9 1v4M25 1v4M9 29v4M25 29v4M2 7h4M2 27h4M28 7h4M28 27h4" stroke="currentColor" stroke-width="1.8"/>'
};
export async function openPrint({ orgId, itemId, name, size = '', changed = () => {} }) {
  styles();
  const formats = [['trim', lt('mkt_format_trim', 'Exact size'), size], ['bleed', lt('mkt_format_bleed', 'With bleed'), lt('mkt_format_bleed_for', 'What most print shops ask for')], ['marks', lt('mkt_format_marks', 'With crop marks'), lt('mkt_format_marks_for', 'Bleed, and where to cut')]];
  const modal = TE().openModal(`<h2>${esc(lt('mkt_download', 'Download to print'))}</h2>
    <div data-stop></div>
    <div class="fmkt-formats">${formats.map(([id, label, about], index) => `<label><svg class="fmkt-mark" viewBox="0 0 34 34" aria-hidden="true">${MARKS[id]}</svg><span style="flex:1"><strong>${esc(label)}</strong><small data-about="${id}">${esc(about)}</small></span><input type="radio" name="fmktFormat" value="${id}" ${index === 1 ? 'checked' : ''}></label>`).join('')}</div>
    <div data-notes></div>
    <div class="fmdx-modal-foot"><button type="button" class="fmdx-btn primary" data-go disabled>${icon('fa-spinner fa-spin')}<span>${esc(lt('mkt_download_go', 'Download'))}</span></button></div>`, { className: 'fmkt-print' });
  // It opens at once; what has to be known first arrives under it, and only then can it be downloaded.
  const note = (words) => `<div class="fmkt-note">${icon('fa-triangle-exclamation')}<span>${esc(words)}</span></div>`, go = modal.el.querySelector('[data-go]');
  const check = await api().marketing.check(orgId, itemId).catch((error) => { failed(error, lt('mkt_check_failed', 'It could not be checked.')); modal.close(); return null; });
  if (!check || !modal.el.isConnected) return;
  const stopped = arr(check.private_words), needs = arr(check.permission_needed);
  modal.el.querySelector('[data-about="trim"]').textContent = check.size;
  if (stopped.length) modal.el.querySelector('[data-stop]').innerHTML = note(lt('mkt_private', 'This is public, and it has {words} on it. Take that out first.', { words: stopped.join(', ') }));
  modal.el.querySelector('[data-notes]').innerHTML = `${arr(check.warnings).map((warning) => note(warning.text)).join('')}${needs.length ? `<label class="fmkt-ok"><input type="checkbox" data-sure><span>${esc(lt('mkt_permission', 'The homeowner said we may use these photos, and no house number, license plate or face can be seen.'))}</span></label>` : ''}`;
  go.innerHTML = `${icon('fa-download')}<span>${esc(check.people > 1 ? lt('mkt_download_many', 'Download {count} cards', { count: check.people }) : lt('mkt_download_go', 'Download'))}</span>`;
  go.disabled = stopped.length > 0 || needs.length > 0;
  const sure = modal.el.querySelector('[data-sure]');
  sure?.addEventListener('change', () => { go.disabled = !sure.checked || stopped.length > 0; });
  go.addEventListener('click', async () => {
    const words = go.innerHTML;
    go.disabled = true; go.innerHTML = `${icon('fa-spinner fa-spin')}<span>${esc(lt('mkt_making', 'Making your PDF'))}</span>`;
    try {
      if (needs.length) { await api().marketing.change(orgId, itemId, { photo_permission: { confirmed: true } }); changed(); }
      const response = await (globalThis.PlatformAPI?.fetch || fetch)(api().marketing.pdfUrl(orgId, itemId, modal.el.querySelector('[name=fmktFormat]:checked').value), { credentials: 'include' });
      if (!response.ok) throw new Error(text((await response.json().catch(() => ({})))?.message) || lt('mkt_print_failed', 'The PDF could not be made.'));
      const link = document.createElement('a'), file = /filename="?([^";]+)/.exec(response.headers.get('content-disposition') || '')?.[1];
      link.href = URL.createObjectURL(await response.blob()); link.download = file || `${text(name) || 'marketing'}.pdf`;
      document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(link.href), 4000);
      modal.close();
    } catch (error) { failed(error, lt('mkt_print_failed', 'The PDF could not be made.')); go.disabled = false; go.innerHTML = words; }
  });
}

// ---- a piece, open -----------------------------------------------------------------------------------------------------

/**
 * A piece in the document editor, with the assistant beside it (the editor frame's workspace; the agentic flow
 * marketing_piece_edit, documents/marketing/piece-flow.ts): its own words and layout, with whom it is about filled in.
 * Setup, the editor's settings tray, is what it is about and looks like. options: orgId, itemId, agent (the assistant is
 * on here), back() (the way out, after everything typed is saved), changed(). Answers { ready, flush, editor, destroy }.
 */
export function openPiece(root, options) {
  styles();
  const { orgId, itemId } = options;
  let piece = null, editor = null, samples = null, gone = false, baseline = '', off = null, head = null, workspace = null, place = null, setup = null, keeping = '', slot = '';
  root.innerHTML = '<div class="fmkt-screen" data-studio-item-screen></div>';
  const EF = window.FirstMateEditorFrame, listeners = new Set(), tell = () => { for (const fn of listeners) fn(); };
  const read = () => api().marketing.piece(orgId, itemId);
  // What was chosen in Setup travels in the open document (never in the saved one), so undo and redo take a choice back
  // as they take back a word: one step, whether a person or the assistant made it.
  const chosen = (from) => { const now = obj(from.piece); return { variant: text(now.variant), values: obj(now.values), photos: obj(now.photos), project_id: text(now.project_id), user_ids: arr(now.user_ids) }; };
  const opened = () => { const doc = structuredClone(piece.item.definition); doc.metadata = { ...obj(doc.metadata), piece_setup: chosen(piece) }; return doc; };
  const bare = (doc) => { const { piece_setup: _setup, ...metadata } = obj(doc.metadata); return JSON.stringify({ ...doc, metadata }); };
  let undone = null, matched = '';
  const saver = EF.saver({ after: 900, onState: tell, save: async () => {
    if (undone) {
      const back = undone, { project_id, user_ids, ...rest } = back, from = piece.piece.made_from;
      // A choice that was never made goes back to what the design says.
      for (const option of arr(obj(piece.declaration).options)) if (option.key in obj(piece.piece.values) && !(option.key in rest.values)) rest.values = { ...rest.values, [option.key]: text(option.default) };
      const next = await api().marketing.change(orgId, itemId, { ...rest, ...(from !== 'user' && project_id ? { project_id } : {}), ...(from === 'user' && user_ids.length ? { user_ids } : {}), replace_edits: true });
      if (undone === back) { undone = null; matched = JSON.stringify(back); }
      piece = { ...piece, ...next };
      samples?.changed(); setup?.update(piece);
    }
    const result = await api().folders.items.patch(orgId, FOLDER, itemId, { definition: JSON.parse(baseline), expected_revision: Number(piece.item.revision) || undefined });
    piece.item = { ...piece.item, ...obj(result.item || result) }; options.changed?.();
  } });
  const source = {
    get name() { return text(piece?.item?.name); },
    async rename(name) { await flush(); const result = await api().marketing.change(orgId, itemId, { name }); piece.item = { ...piece.item, ...result.item }; options.changed?.(); },
    state: () => ({ id: !piece ? 'loading' : saver.state === 'saved' && keeping ? keeping : saver.state, text: saver.state === 'error' ? text(saver.error?.message) : '' }),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    retry: () => (keeping ? setup?.retry() : saver.retry()),
    /** Changed elsewhere: theirs is read again, or this is saved over it. */
    async settle(mine) {
      const next = await read();
      if (mine) { piece.item = { ...piece.item, revision: next.item.revision }; return saver.settle(true); }
      await saver.settle(false); return reload();
    }
  };
  const settle = (doc = editor?.getDocument()) => {
    if (!doc) return;
    const next = bare(doc), setupThen = obj(doc.metadata).piece_setup, back = !!setupThen && ![undone ? '' : matched, JSON.stringify(undone || chosen(piece))].includes(JSON.stringify(setupThen));
    if (back) { undone = setupThen; matched = ''; }
    if (next === baseline && !back) return;
    baseline = next; saver.touch();
    if (back) void saver.flush();
  };
  const flush = async () => { if (editor) settle(); await saver.flush(); };
  /** Read again after a change made with Setup, by the assistant or somewhere else: shown in place, and one undo step. */
  async function reload(own = false) {
    const next = await read().catch(() => null);
    if (!next || gone || saver.dirty) return;
    if (Number(next.item.revision) === Number(piece.item.revision) && !own) return;
    const restyled = JSON.stringify(next.theme) !== JSON.stringify(piece.theme), drawn = JSON.stringify([next.item.definition, chosen(next)]) !== JSON.stringify([piece.item.definition, chosen(piece)]);
    piece = next;
    tell();
    if (!own) setup?.update(piece);
    if (!editor) return;
    if (restyled) { mount(); return; }
    if (drawn) { matched = ''; editor.setDocument(opened(), { source: 'agent' }); baseline = bare(editor.getDocument()); }
    samples?.changed();
  }
  // The prompt is the editor's, never something on the page: what is printed has no empty place and no reminder on it.
  const reachable = () => !piece || !!text(piece.data.org.phone) || (piece.piece.made_from === 'user' && !!text(piece.data.params.person_phone));
  const back = () => void flush().finally(() => options.back());
  const header = () => EF.head({
    ...place.frame, source, kind: 'marketing_piece', icon: 'fa-bullhorn', nameLabel: lt('mkt_name', 'Name'), untitled: lt('mkt_untitled', 'Untitled'), menu: () => [],
    actions: () => [
      { id: 'phone', label: lt('mkt_phone_title', 'Add your phone number'), icon: 'fa-phone', tip: lt('mkt_no_company_phone', 'Your company has no phone number yet.'), hidden: reachable(),
        run: () => addPhone({ orgId, onDone: () => { options.changed?.(); void flush().then(async () => { const next = await read().catch(() => null); if (next && !gone) { piece = next; mount(); } }); } }) },
      { id: 'print', label: lt('mkt_download_go', 'Download'), icon: 'fa-download', primary: true, run: () => void flush().then(() => openPrint({ orgId, itemId, name: piece.item.name, size: piece.size, changed: () => void reload(true) })) }
    ]
  });
  /** Setup in the editor's tray: the choices that made the piece, each kept as it is made. */
  function renderSetup(body) {
    const el = make('<div class="fmkt fmkt-setup"></div>');
    body.append(el);
    const mine = setup = mountChoices(el, { orgId, piece, slot, live: {
      state(id) { keeping = id === 'saving' || id === 'retrying' ? id : ''; tell(); },
      async save(change) {
        await flush();
        const saved = await api().marketing.change(orgId, itemId, change);
        options.changed?.();
        // Something typed while this was being saved is kept: it goes on top of it.
        if (saver.dirty && change.variant === piece.piece.variant) { piece.item = { ...piece.item, revision: saved.item.revision }; await saver.flush(); }
        else if (saver.dirty) await saver.settle(false);
        await reload(true);
        return saved;
      }
    } });
    slot = '';
    return () => { mine.destroy(); if (setup === mine) setup = null; };
  }
  /** What is selected, as the assistant is told ("make this bigger"). */
  function selected() {
    const ids = editor?.selection?.() || [], node = ids.length ? window.FMDocModel.findNode(editor.getDocument(), ids[0])?.node : null;
    if (!node) return {};
    const words = text(place?.el.querySelector(`.fmde-stage [data-node-id="${window.CSS.escape(ids[0])}"]`)?.innerText).replace(/\s+/g, ' ');
    return { selected_id: ids.join(','), selected_kind: text(node.type), selected_name: (words || text(node.name) || text(node.type)).slice(0, 80) };
  }
  /** A photo on the page is changed in Setup, at that photo. */
  function pick(key) {
    if (setup) { setup.showSlot(key); return; }
    slot = key;
    editor.tray()?.showOther('template');
  }
  function mount() {
    if (!place || !piece || gone) return;
    const open = window.FMVisualEditor?.mount || window.FMDocEditor?.mount, tray = !!setup;
    try { editor?.destroy?.(); } catch (error) { /* drawn again below */ }
    head?.destroy(); head = header();
    place.el.innerHTML = '';
    const M = window.FMDocModel;
    samples = window.FMDocSamplePreviews?.createController({ M, previews: window.FMDocWidgetPreviews, org: { id: orgId, name: text(piece.data.org.name) }, exact: () => piece.data }) || null;
    editor = open(place.el, {
      ...(window.FMVisualEditor?.mount ? { chrome: { contentKind: 'document', orgId, palette: EF.palette('marketing_piece'), upload: { ownerType: 'document_folder_item', ownerId: itemId, collection: 'documents' } } } : {}),
      shell: head.shell({ panel: 'closed' }),
      document: opened(), theme: piece.theme, themeContext: { overrides: piece.theme_vars },
      profile: 'designer', mode: 'visual', allowedModes: ['visual'], agentEnabled: !!place.frame.agent,
      editPolicy: { features: { widget_insert: ['doc.qr'], bind_edit: false } },
      catalog: { widgets: [] }, samplePreviews: samples,
      settingsTray: { hasLogo: !!text(piece.data.org.logo_url), template: { title: lt('mkt_setup', 'Setup'), render: renderSetup }, fields: () => [], sections: () => {}, record: { keys: () => [], read: () => ({}), write: () => {} } },
      pickPicture: (path) => pick(path.slice('params.'.length)),
      ...(place.frame.agent ? { documentActions: { agent: ({ task } = {}) => place.frame.agent.ask(text(task)) } } : {}),
      collaboration: { actor: TE().editorActor() },
      media: { pick: () => TE().pickDocumentMedia({ organizationId: orgId, ownerType: 'document_folder_item', ownerId: itemId }),
        url(ref, variant) { const media = typeof ref === 'string' ? { media_id: ref } : obj(ref); return media.url || (media.media_id ? window.PlatformAPI?.media?.fileUrl?.(orgId, media.media_id, variant || 'original') : '') || ''; } },
      onChange: (doc) => settle(doc)
    });
    baseline = bare(editor.getDocument());
    if (tray) editor.tray()?.showOther('template');
  }
  function unmount() { settle(); head?.destroy(); head = null; setup?.destroy(); setup = null; try { editor?.destroy?.(); } catch (error) { /* already gone */ } editor = null; place = null; }
  const failure = (error) => { place.el.innerHTML = `<div class="fmte-state"><strong>${esc(text(error?.message) || lt('mkt_open_failed', 'It could not be opened.'))}</strong><button type="button" class="fmte-btn">${icon('fa-arrow-left')}${esc(lt('mkt_title', 'Marketing'))}</button></div>`; place.el.querySelector('button').addEventListener('click', () => options.back()); };
  let broken = null;
  const ready = read().then((found) => {
    if (gone) return;
    piece = found; mount();
    // Changed by someone else, or by the assistant: a new picture of it is made each time it is saved.
    off = api().thumbnails.follow(orgId, (drawn) => { if (!gone && saver.state === 'saved' && !keeping && (!drawn || (drawn.kind === 'item' && drawn.id === itemId))) void reload(); });
  }, (error) => { broken = error; if (!gone && place) failure(error); });
  async function openWorkspace() {
    const opened = await EF.workspace(root.firstElementChild, {
      orgId, tab: 'documents_studio', kind: 'marketing_piece', flowId: 'marketing_piece_edit', agent: options.agent !== false, subject: { piece_id: itemId }, ready, thread: text(options.thread),
      back: { label: lt('mkt_title', 'Marketing'), run: back },
      widget: { id: 'piece', label: () => lt('mkt_piece', 'This piece'),
        mount(el, frame) {
          const box = make('<div class="fmte fmkt-screen"><div class="fmte-editor" data-host><div class="fmte-state"><div class="fmdx-spinner" style="margin:0 auto"></div></div></div></div>');
          el.append(box);
          place = { el: box.firstElementChild, frame };
          if (piece) mount(); else if (broken) failure(broken);
          return { refresh() {}, destroy: unmount };
        } },
      // The assistant reads the piece as it is saved, and what it changed is read back when its answer is there.
      onTurn: (phase) => { if (phase === 'sent') void flush(); },
      onReply: () => { if (!gone && !saver.dirty) void reload(); },
      context: selected,
      redraw: () => void flush().finally(() => { if (gone) return; workspace?.close(); void openWorkspace(); })
    });
    workspace = opened;
    if (gone) opened.close();
  }
  void openWorkspace();
  return { ready, flush, get editor() { return editor; }, destroy() { if (gone) return; settle(); void saver.destroy(); gone = true; off?.(); workspace?.close(); if (place) unmount(); root.innerHTML = ''; } };
}
