/**
 * FMSetBuilder: making a visualization without code (docs/architecture/presentation-visuals.md, "Making your own").
 *
 * Full screen over the slide it came from. The picture is always live; beside it are its layers (what lies where, and
 * what it is made of), what the customer chooses, its views, and for a photo or a 3D file its parts. It starts as a copy
 * of any set, or on a house, a room, a photo or a 3D file, and saves itself as the company's own (`visual_library`).
 *
 *   const made = await FMSetBuilder.open({ orgId, id, from: element, theme });   // { id, name } or null when nothing changed
 *
 * Nothing here asks for an id: they are made from names. FirstMate's own sets are never changed: the first change to one
 * makes a copy.
 */
(function (root) {
  'use strict';
  const arr = (value) => (Array.isArray(value) ? value : []);
  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const text = (value) => String(value ?? '').trim();
  const copy = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const lt = (key, fallback, values) => { const said = root.PlatformLanguage?.text?.('visuals', key, fallback, values) ?? fallback; return values ? said.replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all) : said; };
  const el = (tag, cls, label) => { const node = document.createElement(tag); if (cls) node.className = cls; if (label !== undefined) node.textContent = label; if (tag === 'button') node.type = 'button'; return node; };
  const icon = (name) => { const node = el('i', name.startsWith('far ') ? name : `fas ${name}`); node.setAttribute('aria-hidden', 'true'); return node; };
  const button = (cls, name, mark, press) => { const node = el('button', cls); if (mark) node.append(icon(mark)); if (mark) { node.title = name; node.setAttribute('aria-label', name); } else node.textContent = name; node.addEventListener('click', press); return node; };
  const Maker = () => root.FMMaterialMaker, splitRef = (ref) => root.FMVisualLibrary.splitRef(ref);
  const calm = () => !!root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  // ------------------------------------------------------------- where a layer lies
  /** What a house can wear, in the words of the people who put it there. `on` is what choosing it first means. */
  const PLACES = () => [
    { id: 'roof', name: lt('on_roof', 'Roof'), on: { surface: 'roof', cover: 'all' }, how: { key: 'cover', list: [['all', lt('on_everywhere', 'Everywhere')], ['edges', lt('on_edges', 'Along edges')], ['joints', lt('on_joints', 'Deck seams')]] } },
    { id: 'walls', name: lt('on_walls', 'Walls'), on: { surface: 'walls', cover: 'all' }, how: { key: 'cover', list: [['all', lt('on_everywhere', 'Everywhere')], ['corners', lt('on_corners', 'Corners')], ['base', lt('on_base', 'Along the bottom')], ['around_openings', lt('on_around', 'Around openings')]] } },
    { id: 'openings', name: lt('on_openings', 'Windows and doors'), on: { surface: 'openings', piece: 'all', types: ['window'] }, how: { key: 'piece', list: [['all', lt('on_whole', 'Whole')], ['frame', lt('on_frame', 'Frame')], ['glass', lt('on_glass', 'Glass')], ['panel', lt('on_panel', 'Panel')], ['trim', lt('on_trim', 'Trim')]] } },
    { id: 'trim', name: lt('on_gutters', 'Gutters and trim'), on: { surface: 'trim', piece: 'gutters' }, how: { key: 'piece', list: [['gutters', lt('on_gutter', 'Gutters')], ['downspouts', lt('on_downspouts', 'Downspouts')], ['fascia', lt('on_fascia', 'Fascia')], ['soffit', lt('on_soffit', 'Soffit')], ['ridge_cap', lt('on_ridge_cap', 'Ridge cap')], ['ridge_vent', lt('on_ridge_vent', 'Ridge vent')], ['drip_edge', lt('on_drip_edge', 'Drip edge')]] } }
  ];
  const EDGES = () => [['eave', lt('edge_eave', 'Eaves')], ['rake', lt('edge_rake', 'Rakes')], ['valley', lt('edge_valley', 'Valleys')], ['ridge', lt('edge_ridge', 'Ridges')], ['hip', lt('edge_hip', 'Hips')], ['wall_side', lt('edge_wall_side', 'Side walls')], ['wall_head', lt('edge_wall_head', 'Head walls')], ['chimney', lt('edge_chimney', 'Chimneys')], ['skylight', lt('edge_skylight', 'Skylights')], ['transition', lt('edge_transition', 'Pitch changes')], ['parapet', lt('edge_parapet', 'Parapets')]];
  const TYPES = () => [['window', lt('type_window', 'Windows')], ['door', lt('type_door', 'Doors')], ['garage', lt('type_garage', 'Garage doors')], ['skylight', lt('type_skylight', 'Skylights')], ['vent', lt('type_vent', 'Vents')]];
  const STRIP = { edges: 36, joints: 4, corners: 4, base: 8, around_openings: 4 };
  /** A tap on the house, as the place a layer would lie: the nearest edge counts only where the layer already runs along edges. */
  function placeOf(event, now, house) {
    const hole = arr(obj(house).openings).find((entry) => entry.id === event.opening);
    const piece = text(event.piece), kind = text(event.surface) || (event.part ? 'parts' : event.opening ? 'openings' : event.wall ? 'walls' : event.face ? 'roof' : '');
    if (kind === 'parts') return { surface: 'parts', parts: [event.part] };
    if (kind === 'openings') return { surface: 'openings', types: [hole?.type || 'window'], piece: /^(frame|glass|panel|trim)$/.test(piece) && now?.surface === 'openings' && now.piece !== 'all' ? piece : 'all' };
    if (kind === 'trim' && piece) return { surface: 'trim', piece };
    if (kind === 'walls') return now?.surface === 'walls' ? now : { surface: 'walls', cover: 'all' };
    if (kind === 'roof') return now?.surface === 'roof' && now.cover === 'edges' && event.edge ? { ...now, edges: [event.edge] } : { surface: 'roof', cover: 'all' };
    return null;
  }

  // ----------------------------------------------------------------------- look
  const CSS = `
.fmsb{position:fixed;inset:0;z-index:2147483300;display:flex;flex-direction:column;gap:10px;box-sizing:border-box;padding:10px 12px 12px;padding-top:max(10px,env(safe-area-inset-top));background:var(--fm-bg,#f2f4f7);color:var(--fm-text,#101828);font-size:13px;-webkit-tap-highlight-color:transparent}
.fmsb.start .efr-tools{display:none}.fmsb.start .fmpk{--fmpk-ground:var(--fm-bg,#f2f4f7)}.fmsb *{box-sizing:border-box}.fmsb [hidden]{display:none!important}
.fmsb :is(button,input,select){font-family:inherit}
.fmsb-body{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) 372px;gap:12px}
.fmsb-stage{position:relative;min-width:0;min-height:0;border-radius:18px;overflow:hidden;background:linear-gradient(180deg,#eef2f7,#d9e0e8);color:#101828}
.fmsb-live{position:absolute;inset:0}
.fmsb-wait{position:absolute;right:12px;top:12px;z-index:4;display:grid;place-items:center;width:30px;height:30px;border-radius:50%;background:var(--fm-surface,#fff);box-shadow:0 1px 4px rgba(16,24,40,.18);color:var(--fm-text-muted,#475467);opacity:0;transition:opacity .2s;pointer-events:none}.busy>.fmsb-wait{opacity:1;transition-delay:.3s}
.fmsb-say{position:absolute;left:50%;top:14px;z-index:5;translate:-50% 0;display:flex;align-items:center;gap:8px;max-width:calc(100% - 28px);min-height:38px;padding:0 8px 0 15px;border-radius:19px;background:rgba(16,24,40,.88);color:#fff;font-weight:700;white-space:nowrap;animation:fmsb-drop .22s cubic-bezier(.2,.8,.25,1) both}
.fmsb-soon{height:15px;margin:17px 10px 22px;border-radius:8px;background:var(--fm-hover,#eceff4);animation:fmsb-soon 1s ease-in-out infinite alternate}@keyframes fmsb-soon{from{opacity:.45}}.fmsb-say.is-leaving{animation:fmsb-lift .16s ease both}.fmsb-say button{display:grid;place-items:center;min-width:28px;height:28px;padding:0 8px;border:0;border-radius:14px;background:rgba(255,255,255,.16);color:#fff;font-weight:700;font-size:12px;cursor:pointer}
.fmsb-side{min-width:0;min-height:0;border-radius:18px;background:var(--fm-surface,#fff);box-shadow:0 1px 2px rgba(16,24,40,.06),0 6px 20px rgba(16,24,40,.07);display:flex;flex-direction:column;overflow:hidden}
.fmsb-list{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;padding:10px;display:flex;flex-direction:column;gap:2px}
.fmsb-list.enter{animation:fmsb-in .22s ease both}
.fmsb-foot{flex:none;display:flex;gap:8px;padding:10px;border-top:1px solid var(--fm-border,#eaecf0)}.fmsb-foot:empty{display:none}
.fmsb .fmsb-add{flex:1;min-height:42px;border:0;border-radius:12px;background:color-mix(in srgb,var(--primary-readable,var(--primary,#1570ef)) 11%,transparent);color:var(--primary-readable,var(--primary,#1570ef));font-size:13px;font-weight:750;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px}
.fmsb-item{position:relative;border-radius:14px;transition:background .16s}
.fmsb-item.open{background:var(--fm-surface-2,#f7f8fa)}
.fmsb-item.drag{z-index:3;background:var(--fm-surface,#fff);box-shadow:0 12px 30px rgba(16,24,40,.2)}
.fmsb-row{display:flex;align-items:center;gap:9px;min-height:52px;padding:0 6px 0 2px;min-width:0}
.fmsb .fmsb-grip{flex:none;display:grid;place-items:center;width:26px;height:44px;border:0;border-radius:8px;background:none;color:var(--fm-text-3,#98a2b3);font-size:12px;cursor:grab;touch-action:none}
.fmsb .fmsb-sw{flex:none;width:36px;height:36px;padding:0;border:0;border-radius:10px;background:#d5dae1 center/cover;box-shadow:inset 0 0 0 1px rgba(16,24,40,.12);cursor:pointer}
.fmsb .fmsb-name{font-size:13.5px;font-weight:750;flex:1;min-width:0;min-height:44px;padding:0;border:0;background:none;color:inherit;text-align:left;cursor:pointer;display:flex;flex-direction:column;justify-content:center;gap:1px}
.fmsb-name b{font-size:13.5px;font-weight:750;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.fmsb-name small{font-weight:500;font-size:11.5px;color:var(--fm-text-3,#667085);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.fmsb-tag{flex:none;padding:3px 8px;border-radius:9px;background:var(--fm-surface-3,#eef0f3);color:var(--fm-text-2,#475467);font-size:11px;font-weight:700}
.fmsb .fmsb-ib{flex:none;display:grid;place-items:center;width:38px;height:38px;padding:0;border:0;border-radius:11px;background:transparent;color:var(--fm-text-2,#475467);font-size:13.5px;cursor:pointer;transition:background .14s}
.fmsb .fmsb-ib:hover{background:var(--fm-surface-3,#eef0f3)}.fmsb .fmsb-ib.on{color:var(--primary-readable,var(--primary,#1570ef))}.fmsb .fmsb-ib[disabled]{opacity:.35;cursor:default;background:none}
.fmsb-more{display:grid;grid-template-rows:0fr;transition:grid-template-rows .24s cubic-bezier(.2,.8,.25,1)}.open>.fmsb-more{grid-template-rows:1fr}
.fmsb-more>div{min-height:0;overflow:hidden;display:flex;flex-direction:column;gap:11px;padding:0 10px}.open>.fmsb-more>div{padding-bottom:12px}
.fmsb :is(.fmsb-in,select){width:100%;height:40px;padding:0 11px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:11px;background:var(--fm-surface,#fff);color:inherit;font-size:13.5px;font-weight:650}
.fmsb-in.num{width:84px;text-align:right}
.fmsb-line{display:flex;align-items:center;gap:8px;min-height:40px;min-width:0}.fmsb-line>span:first-child{flex:1;min-width:0;font-weight:650}
.fmsb-line .unit{color:var(--fm-text-3,#667085);font-weight:650}
.fmsb-chips{display:flex;flex-wrap:wrap;gap:6px}
.fmsb .fmsb-chip{min-height:34px;padding:0 12px;border:1px solid var(--fm-border,#dfe3e8);border-radius:17px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#475467);font-size:12.5px;font-weight:700;cursor:pointer;transition:background .14s,color .14s,border-color .14s}
.fmsb .fmsb-chip[aria-pressed=true]{border-color:transparent;background:color-mix(in srgb,var(--primary-readable,var(--primary,#1570ef)) 14%,var(--fm-surface,#fff));color:var(--primary-readable,var(--primary,#1570ef))}
.fmsb .fmsb-chip.aim{display:inline-flex;align-items:center;gap:7px}
.fmsb-chips.sub .fmsb-chip{min-height:30px;padding:0 10px;font-size:12px}
.fmsb-switch{position:relative;flex:none;width:42px;height:25px;margin:0;appearance:none;border:0;border-radius:13px;background:var(--fm-border-strong,#cbd2db);cursor:pointer;transition:background .18s}
.fmsb-switch::after{content:"";position:absolute;left:3px;top:3px;width:19px;height:19px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(16,24,40,.3);transition:translate .18s}
.fmsb-switch:checked{background:var(--primary,#1570ef)}.fmsb-switch:checked::after{translate:17px 0}
.fmsb-dots{display:flex;flex-wrap:wrap;gap:7px}
.fmsb .fmsb-dot{width:32px;height:32px;padding:0;border:0;border-radius:50%;box-shadow:inset 0 0 0 1px rgba(16,24,40,.16);background-size:cover;cursor:pointer}
.fmsb :is(.fmsb-dot,.fmsb-opt)[aria-pressed=true]{outline:2.5px solid var(--primary-readable,var(--primary,#1570ef));outline-offset:2px}
.fmsb-opts{display:grid;grid-template-columns:repeat(auto-fill,minmax(66px,1fr));gap:10px}
.fmsb .fmsb-opt{position:relative;display:block;width:100%;aspect-ratio:1.15;padding:0;border:0;border-radius:11px;background:#d5dae1 center/cover;box-shadow:inset 0 0 0 1px rgba(16,24,40,.12);cursor:pointer}
.fmsb-opt.add{display:grid;place-items:center;background:var(--fm-surface-3,#eef0f3);color:var(--fm-text-2,#475467)}
.fmsb-optbox{min-width:0;display:flex;flex-direction:column;gap:4px}.fmsb-optbox span{font-size:11px;font-weight:650;line-height:1.25;color:var(--fm-text-2,#475467);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.fmsb-opt .star{position:absolute;right:5px;top:5px;display:grid;place-items:center;width:20px;height:20px;border-radius:50%;background:rgba(255,255,255,.92);color:#b54708;font-size:9.5px}
.fmsb-title{padding:12px 8px 6px;font-size:12px;font-weight:800;color:var(--fm-text-2,#475467)}
.fmsb-choice{padding:10px 8px 16px;display:flex;flex-direction:column;gap:12px}.fmsb-choice+.fmsb-choice{border-top:1px solid var(--fm-border,#eaecf0)}
.fmsb .fmsb-quiet{width:100%;height:38px;padding:0 8px;margin-left:-8px;border:1px solid transparent;border-radius:9px;background:none;color:inherit;font-size:14px;font-weight:750}.fmsb .fmsb-quiet:is(:hover,:focus){border-color:var(--fm-border,#d0d5dd);background:var(--fm-surface,#fff);outline:none}
.fmsb-none{margin:auto;padding:24px;text-align:center;color:var(--fm-text-3,#667085);font-weight:600;line-height:1.45}
.fmsb :is(button,select,input):focus-visible{outline:2px solid var(--primary-readable,var(--primary,#1570ef));outline-offset:1px}
.fmsb-start{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin}
.fmsb-start>div{width:min(980px,100%);margin:0 auto;padding:14px 4px 40px;display:flex;flex-direction:column;gap:22px}
.fmsb-ways{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px}
.fmsb .fmsb-way{display:flex;align-items:center;gap:13px;min-height:76px;padding:0 18px;border:0;border-radius:18px;background:var(--fm-surface,#fff);color:inherit;font-size:14.5px;font-weight:750;text-align:left;box-shadow:0 1px 2px rgba(16,24,40,.06),0 6px 20px rgba(16,24,40,.07);cursor:pointer;transition:translate .16s,box-shadow .16s}
.fmsb .fmsb-way:hover{translate:0 -2px;box-shadow:0 2px 4px rgba(16,24,40,.08),0 12px 28px rgba(16,24,40,.12)}
.fmsb-way i{display:grid;place-items:center;flex:none;width:44px;height:44px;border-radius:13px;background:color-mix(in srgb,var(--primary-readable,var(--primary,#1570ef)) 12%,transparent);color:var(--primary-readable,var(--primary,#1570ef));font-size:17px}
.fmsb-pop{display:flex;flex-direction:column;gap:10px}.fmsb-two{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.fmsb .fmsb-way2,.fmsb-pop .fmsb-way2{display:flex;align-items:center;justify-content:center;gap:8px;min-height:42px;padding:0 10px;border:1px solid var(--fm-border,#dfe3e8);border-radius:12px;background:transparent;color:inherit;font:700 12.5px/1.2 inherit;font-family:inherit;cursor:pointer}
.fmsb .fmsb-way2:hover,.fmsb-pop .fmsb-way2:hover{background:var(--fm-surface-3,#f2f4f7)}
.fmsb-pop input{box-sizing:border-box;width:100%;height:42px;padding:0 12px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:11px;background:var(--fm-surface,#fff);color:inherit;font:650 14px/1 inherit;font-family:inherit}
.fmsb-pop .go{min-height:42px;border:0;border-radius:12px;background:var(--primary,#1570ef);color:var(--on-primary,#fff);font:750 13.5px/1 inherit;font-family:inherit;cursor:pointer}
@media (max-width:900px){.fmsb{padding:8px 8px 0;padding-top:max(8px,env(safe-area-inset-top));gap:8px}.fmsb-body{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(200px,46%) minmax(0,1fr);gap:8px}.fmsb-side{border-radius:18px 18px 0 0}.fmsb-foot{padding-bottom:max(10px,env(safe-area-inset-bottom))}}
@media (min-width:640px) and (max-width:900px){.fmsb-body{grid-template-rows:minmax(260px,54%) minmax(0,1fr)}}
@media (max-width:900px) and (max-height:520px){.fmsb-body{grid-template-columns:minmax(0,1fr) 300px;grid-template-rows:minmax(0,1fr)}}
@keyframes fmsb-in{from{opacity:0;translate:0 6px}}@keyframes fmsb-drop{from{opacity:0;translate:-50% -10px}}@keyframes fmsb-lift{to{opacity:0;translate:-50% -10px}}
@media (prefers-reduced-motion:reduce){.fmsb,.fmsb *{animation:none!important;transition:none!important}}`;
  function styles() { if (document.getElementById('fmsb-styles')) return; const style = document.createElement('style'); style.id = 'fmsb-styles'; style.textContent = CSS; document.head.appendChild(style); }

  // -------------------------------------------------------------------- a 3D file
  const times = (a, b) => { const out = Array(16).fill(0); for (let c = 0; c < 4; c += 1) for (let r = 0; r < 4; r += 1) for (let k = 0; k < 4; k += 1) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return out; };
  function placed(node) {
    if (node.matrix) return node.matrix;
    const [x, y, z, w] = node.rotation || [0, 0, 0, 1], [a, b, c] = node.scale || [1, 1, 1], [tx, ty, tz] = node.translation || [0, 0, 0];
    return [(1 - 2 * (y * y + z * z)) * a, 2 * (x * y + z * w) * a, 2 * (x * z - y * w) * a, 0, 2 * (x * y - z * w) * b, (1 - 2 * (x * x + z * z)) * b, 2 * (y * z + x * w) * b, 0, 2 * (x * z + y * w) * c, 2 * (y * z - x * w) * c, (1 - 2 * (x * x + y * y)) * c, 0, tx, ty, tz, 1];
  }
  /** What a .glb holds: its named meshes and how big it is. Refused when it needs anything outside itself. */
  async function readModel(file) {
    const buffer = await file.arrayBuffer(), view = new DataView(buffer), bad = () => new Error(lt('file_bad', 'This is not a .glb file.'));
    if (buffer.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(16, true) !== 0x4e4f534a) throw bad();
    let json; try { json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, view.getUint32(12, true)))); } catch (error) { throw bad(); }
    if ([...arr(json.buffers), ...arr(json.images)].some((entry) => typeof entry.uri === 'string' && !entry.uri.startsWith('data:'))) throw new Error(lt('file_outside', 'This 3D file needs other files. Export it as one .glb.'));
    const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity], names = [];
    const walk = (index, above, depth) => {
      const node = arr(json.nodes)[index]; if (!node || depth > 60) return;
      const at = times(above, placed(node)), mesh = arr(json.meshes)[node.mesh];
      if (mesh) {
        const name = text(node.name) || text(mesh.name); if (name && !names.includes(name)) names.push(name);
        arr(mesh.primitives).forEach((piece) => { const box = arr(json.accessors)[obj(piece.attributes).POSITION]; if (!box?.min || !box?.max) return; for (let c = 0; c < 8; c += 1) { const p = [0, 1, 2].map((axis) => (c >> axis & 1 ? box.max : box.min)[axis]); [0, 1, 2].forEach((axis) => { const value = at[axis] * p[0] + at[4 + axis] * p[1] + at[8 + axis] * p[2] + at[12 + axis]; low[axis] = Math.min(low[axis], value); high[axis] = Math.max(high[axis], value); }); } });
      }
      arr(node.children).forEach((child) => walk(child, at, depth + 1));
    };
    const scene = arr(json.scenes)[json.scene || 0] || arr(json.scenes)[0];
    (scene ? arr(scene.nodes) : arr(json.nodes).map((node, index) => index)).forEach((index) => walk(index, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 0));
    if (!names.length || !(high[0] > low[0])) throw new Error(lt('file_unnamed', 'Nothing in this 3D file has a name, so its parts cannot be told apart.'));
    return { names, wide: high[0] - low[0] };
  }

  // ---------------------------------------------------------------------- open
  function open(options) {
    styles();
    const opts = obj(options), library = root.FMVisualLibrary.of(opts.orgId), box = el('div', 'fmsb');
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', lt('builder', 'Visualization')); box.dataset.fmsb = '';
    if (opts.theme && typeof opts.theme === 'object') Object.entries(opts.theme).forEach(([name, value]) => { if (name.startsWith('--')) box.style.setProperty(name, value); });
    const before = document.activeElement;
    let current = null, shut = false, finish;
    const answer = new Promise((resolve) => { finish = resolve; });
    const rect = () => { const at = opts.from?.isConnected ? opts.from.getBoundingClientRect() : null; if (!at?.width) return null; return `inset(${Math.max(0, at.top)}px ${Math.max(0, root.innerWidth - at.right)}px ${Math.max(0, root.innerHeight - at.bottom)}px ${Math.max(0, at.left)}px round 14px)`; };
    const move = (out) => {
      if (calm()) return Promise.resolve();
      const from = rect(), frames = from ? [{ clipPath: from, opacity: .3 }, { clipPath: 'inset(0 0 0 0 round 0px)', opacity: 1 }] : [{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }];
      return box.animate(out ? frames.reverse() : frames, { duration: out ? 240 : 320, easing: 'cubic-bezier(.2,.8,.25,1)', fill: out ? 'forwards' : 'none' }).finished.catch(() => {});
    };
    const onKey = (event) => {
      if (shut || document.querySelector('.fmpk-pop:not(.is-leaving),.fmmm:not(.is-leaving),.efr-pop.is-open')) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!current?.escape?.()) close(); return; }
      current?.key?.(event);
      // What is under the builder never hears a key meant for it.
      event.stopPropagation();
    };
    root.addEventListener('keydown', onKey, true);
    async function close() {
      if (shut) return; shut = true;
      const made = await current?.done?.();
      root.removeEventListener('keydown', onKey, true);
      finish(made || null);
      await move(true);
      current?.destroy?.(); box.remove(); before?.focus?.({ preventScroll: true });
    }
    function show(next) { const old = current; current = null; old?.destroy?.(); box.replaceChildren(); current = next(box, { library, opts, close, show }); }
    document.body.append(box);
    if (opts.id) show((host, ctx) => builder(host, ctx, { id: opts.id })); else show(chooser);
    move(false);
    return answer;
  }

  /** The row every editor has. */
  const frame = (host, close, source, extra) => {
    const head = root.FirstMateEditorFrame.head({ source, icon: 'fa-cube', start: button('fmsb-ib', lt('back', 'Back'), 'fa-arrow-left', close), nameLabel: lt('name', 'Name'), actions: () => [{ id: 'done', label: lt('done', 'Done'), icon: 'fa-check', primary: true, hidden: !extra, run: close }], ...(extra?.menu ? { menu: extra.menu } : {}) });
    head.row(host, extra || {});
    return head;
  };

  // --------------------------------------------------------------------- where to begin
  function chooser(host, { library, opts, close, show }) {
    host.classList.add('start');
    const head = frame(host, close, { name: lt('new_title', 'New visualization'), state: () => ({ id: 'loading' }) }), scroll = el('div', 'fmsb-start'), wide = el('div'), ways = el('div', 'fmsb-ways'), find = el('div');
    host.append(scroll); scroll.append(wide); wide.append(ways, find);
    const way = (name, mark, id, press) => { const node = el('button', 'fmsb-way'); node.dataset.fmsbWay = id; node.append(icon(mark), el('span', '', name)); node.addEventListener('click', () => press(node)); return node; };
    const say = (error) => root.FirstMateEditorFrame.toast(text(error?.message) || lt('failed', 'That did not work.'), false);
    const trades = library.rows(['visual_set', 'visual_scene']).then((answer) => answer.trades).catch(() => []);
    let busy = false;
    const during = (node, work) => async () => { if (busy) return; busy = true; const mark = node?.querySelector('i'), was = mark?.className; if (mark) mark.className = 'fas fa-circle-notch fa-spin'; try { await work(); } catch (error) { say(error); } finally { busy = false; if (mark?.isConnected) mark.className = was; } };
    const begin = async (start, name) => { const entry = await library.start(start, { name, trades: await trades }); show((next, ctx) => builder(next, ctx, { id: entry.id, fresh: true })); };
    ways.append(
      way(lt('way_photo', 'A photo'), 'fa-image', 'photo', (node) => Maker().choosePhoto().then((file) => file && during(node, () => fromPhoto(file))())),
      way(lt('way_home', 'The customer’s home'), 'fa-house', 'home', (node) => during(node, () => begin({ from: 'scene', property: true }))()),
      way(lt('way_file', 'A 3D file'), 'fa-cube', 'file', (node) => chooseFile().then((file) => file && during(node, () => fromFile(node, file))()))
    );
    /** The photo is kept at a size that is quick to draw and still sharp on a wall. */
    async function fromPhoto(file) {
      const picture = await createImageBitmap(file, { imageOrientation: 'from-image' }), scale = Math.min(1, 2400 / Math.max(picture.width, picture.height)), canvas = el('canvas');
      canvas.width = Math.round(picture.width * scale); canvas.height = Math.round(picture.height * scale); canvas.getContext('2d').drawImage(picture, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', .9)), kept = await Maker().upload(library.orgId, blob, 'photo.webp'), name = text(file.name).replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ');
      const mine = await trades;
      show((next, ctx) => builder(next, ctx, { draft: { name: /^(img|dsc|photo|image|pxl|screenshot)?[\s\d]*$/i.test(name) || !name ? lt('photo_name', 'Your photo') : name.slice(0, 70), trades: mine, url: kept.url, media: kept.id, scene: { name: lt('photo_name', 'Your photo'), trades: [], tags: [], terms: [], about: '', shape: { type: 'photo', image: `media:${kept.id}`, credit: Maker().credit(), parts: [] }, parts: [], views: [] } } }));
    }
    async function fromFile(anchor, file) {
      const model = await readModel(file), name = text(file.name).replace(/\.glb$/i, '').replace(/[_-]+/g, ' ').slice(0, 70) || lt('way_file', 'A 3D file');
      const wide_ = await new Promise((resolve) => {
        let value = 0;
        root.FMPicker.popover(anchor, (card, shut) => {
          const pop = el('div', 'fmsb-pop'), line = el('div', 'fmsb-line'), input = el('input', 'fmsb-in num'), go = el('button', 'go', lt('start', 'Start'));
          input.type = 'number'; input.min = '.01'; input.step = 'any'; input.style.width = '100px'; input.value = String(Math.round(model.wide * 3.28084 * 100) / 100); input.setAttribute('aria-label', lt('file_wide', 'How wide is it really?'));
          go.addEventListener('click', () => { value = Number(input.value) || 0; shut(); }); input.addEventListener('keydown', (event) => { if (event.key === 'Enter') go.click(); });
          line.append(el('span', '', lt('file_wide', 'How wide is it really?')), input, el('span', 'unit', lt('unit_ft', 'ft'))); pop.append(line, go); card.append(pop);
        }, { label: lt('file_wide', 'How wide is it really?'), width: 330, onClose: () => resolve(value) });
      });
      if (!wide_) return;
      const kept = await Maker().upload(library.orgId, new Blob([file], { type: 'model/gltf-binary' }), file.name), taken = [], parts = {}, names = [];
      model.names.slice(0, 80).forEach((mesh) => { const id = Maker().keyOf(mesh, taken); taken.push(id); parts[id] = [mesh]; names.push({ id, name: Maker().words(mesh.replace(/[._-]+/g, '_')).slice(0, 60) }); });
      await begin({ from: 'file', scene: { name, shape: { type: 'file', file: `media:${kept.id}`, scale: wide_ / model.wide, parts, credit: Maker().credit() }, parts: names } }, name);
    }
    const picker = root.FMPicker.mount(find, {
      recentKey: 'builder', placeholder: lt('start_search', 'Or copy one, or start with an empty room or house'), fitsName: lt('start_fits', 'For your trade'),
      items: () => library.rows(['visual_set', 'visual_scene']).then((answer) => ({ ...answer, items: answer.items.map((row) => ({ ...row, icon: row.kind === 'visual_set' ? 'fa-cube' : 'fa-house', detail: row.kind === 'visual_scene' ? lt('start_empty', 'Empty') : row.own ? lt('start_yours', 'Yours') : '', paint: async (stage) => { const url = await library.still(row); if (!url || !stage.isConnected) return; const img = el('img'); img.alt = ''; img.src = url; stage.replaceChildren(img); } })) })),
      groups: [{ id: 'sets', name: lt('start_copy', 'Copy one'), kinds: ['visual_set'] }, { id: 'scenes', name: lt('start_scenes', 'Houses and rooms'), kinds: ['visual_scene'] }],
      onPick: (row) => { during(null, () => begin(row.kind === 'visual_set' ? { from: 'set', id: row.id } : { from: 'scene', id: row.id }))(); }
    });
    return { destroy() { host.classList.remove('start'); picker.destroy(); head.destroy(); } };
  }
  const chooseFile = () => Maker().chooseFile('.glb,model/gltf-binary');

  // ------------------------------------------------------------------------- the builder
  function builder(host, { library, opts, close, show }, from) {
    let set = null, scene = null, setId = '', sceneId = '', setRevision = 0, sceneRevision = 0, sceneOwn = false, sceneUrl = '', house = null;
    let setDirty = false, sceneDirty = false, changedAny = !!from.fresh, gone = false, head = null, mode = 'layers', openId = '', aiming = false, areas = null, live = null, chosen = {}, showing = 'finished', timer = null, materials = {}, brands = {}, rows = new Map(), sorted = [], lexicon = {}, area = '', areaMode = 'outline', drawingNow = false, starting = null;
    const listeners = new Set(), draft = from.draft || null;
    const tell = () => listeners.forEach((fn) => fn());
    const saver = root.FirstMateEditorFrame.saver({ after: 700, save, onState: tell });

    const body = el('div', 'fmsb-body'), stage = el('div', 'fmsb-stage'), side = el('div', 'fmsb-side'), list = el('div', 'fmsb-list'), foot = el('div', 'fmsb-foot'), wait = icon('fa-circle-notch');
    const liveHost = el('div', 'fmsb-live'); wait.className = 'fas fa-circle-notch fa-spin fmsb-wait'; stage.append(liveHost, wait); side.append(list, foot); body.append(stage, side); host.append(body);

    // ------------------------------------------------------------ what there is
    const isHouse = () => scene?.shape.type === 'house', isPhoto = () => scene?.shape.type === 'photo', canPart = () => sceneOwn && ['photo', 'file'].includes(scene?.shape.type);
    const partIds = () => { const shape = scene.shape; return shape.type === 'solids' ? [...new Set(shape.solids.map((solid) => solid.part))] : shape.type === 'file' ? Object.keys(shape.parts) : shape.type === 'photo' ? shape.parts.map((part) => part.id) : []; };
    const partName = (id) => arr(scene.parts).find((part) => part.id === id)?.name || Maker().words(id);
    const materialName = (ref) => { const { id, color } = splitRef(ref), row = rows.get(id) || materials[id]; if (!row) return ''; const tone = arr(row.colors).length > 1 && arr(row.colors).find((entry) => entry.id === color)?.name; return tone ? `${row.name} · ${tone}` : row.name; };
    const layer = (id) => set.layers.find((entry) => entry.id === id);
    const choice = (id) => set.choices.find((entry) => entry.id === id);
    /** As the server does it: what is named, then every material of its sorts that suits the set's trades. */
    const optionsOf = (entry) => { const named = new Set(entry.options.map((ref) => splitRef(ref).id)); return [...entry.options, ...(entry.sorts.length ? sorted.filter((row) => !named.has(row.id) && entry.sorts.includes(row.sort) && (!set.trades.length || !arr(row.trades).length || row.trades.some((trade) => set.trades.includes(trade)))).map((row) => row.id) : [])]; };
    const startOf = (entry) => full(entry.start || optionsOf(entry)[0]);
    const full = (ref) => { const { id, color } = splitRef(ref); return id ? `${id}#${color || arr((rows.get(id) || materials[id])?.colors)[0]?.id || ''}`.replace(/#$/, '') : ''; };
    const nowOf = (entry) => { const picked = chosen[entry.id]; return picked && optionsOf(entry).some((ref) => splitRef(ref).id === splitRef(picked).id) ? picked : startOf(entry); };
    const refOf = (entry) => (entry.choice ? nowOf(choice(entry.choice)) : full(entry.material));
    const looksLike = (ref) => { const { id } = splitRef(ref), row = rows.get(id); return row || { id, ...obj(materials[id]), hex: arr(obj(materials[id]).colors)[0]?.hex }; };
    const paint = (node, ref) => { if (ref) library.paintSwatch(node, looksLike(ref), splitRef(ref).color); };
    const free = (name, taken) => { if (!taken.includes(name)) return name; for (let at = 2; ; at += 1) if (!taken.includes(`${name} ${at}`)) return `${name} ${at}`; };
    async function loadRows() { const answer = await library.rows(['visual_material', 'visual_set']); sorted = answer.items.filter((row) => row.kind === 'visual_material'); rows = new Map(sorted.map((row) => [row.id, row])); lexicon = obj(answer.words); return answer; }
    /** Loads how these are drawn. Until then a material is its color. */
    const asking = new Map();
    function need(refs) {
      const missing = [...new Set(refs.map((ref) => splitRef(ref).id))].filter((id) => id && (!materials[id] || materials[id].early));
      return Promise.all(missing.map((id) => { if (!asking.has(id)) asking.set(id, library.entry('visual_material', id).then((entry) => { materials[id] = entry.drawn; }).finally(() => asking.delete(id))); return asking.get(id).catch(() => {}); })).then(() => missing.length > 0);
    }
    const early = (id) => { const row = rows.get(id); return row ? { early: true, name: row.name, trades: [], tags: [], terms: [], sort: row.sort, look: { type: 'color' }, colors: arr(row.colors).length ? row.colors : [{ id: 'natural', name: row.name, hex: row.hex || '#b9c0c9' }], finish: { roughness: .85, metalness: 0, relief: 1, opacity: 1, glow: 0 }, thickness_in: 0, matches: [] } : null; };

    // --------------------------------------------------------------- the picture
    function drawnScene() { const out = copy(scene); if (out.shape.type === 'photo') out.shape.image = sceneUrl; if (out.shape.type === 'file') out.shape.file = sceneUrl; return out; }
    function visual(change) {
      const now = copy(set), used = {};
      change?.(now);
      now.choices.forEach((entry) => { entry.options = optionsOf(entry); });
      [...now.choices.flatMap((entry) => [...entry.options, entry.start]), ...now.layers.map((entry) => entry.material)].filter(Boolean).forEach((ref) => { const { id } = splitRef(ref); used[id] = materials[id] || early(id) || { name: '', look: { type: 'color' }, colors: [{ id: 'natural', name: '', hex: '#b9c0c9' }] }; });
      return { id: setId || 'new', set: now, scene: drawnScene(), materials: { ...used }, brands, ...(house ? { house } : {}) };
    }
    const canDraw = () => set && scene && root.FMVisuals && set.layers.length;
    const upTo = (id) => { const now = layer(id); return now?.old ? [id] : id; };
    const command = (ask) => live?.command(ask);
    /** Shows what is being worked on: the picture up to an open layer, or the finished work. */
    function focus(look) {
      const id = mode === 'layers' && !aiming ? openId : '';
      showing = id ? upTo(id) : mode === 'views' ? set.start.show : 'finished';
      command({ do: 'layers', show: showing });
      if (id && look && isHouse()) command({ do: 'look', layer: id });
    }
    let drawnKey = '';
    function redraw(wait_ = 90) {
      clearTimeout(timer); if (!canDraw() || areas) return;
      // The photo itself until the layers on it are drawn, so nothing goes blank in between.
      if (isPhoto() && sceneUrl) stage.style.background = `url("${sceneUrl.replace(/["\\]/g, '\\$&')}") center/cover`;
      timer = setTimeout(async () => {
        const refs = [...set.layers.map(refOf), ...set.choices.map(nowOf)];
        if (refs.some((ref) => ref && !materials[splitRef(ref).id])) stage.classList.add('busy');
        await need(refs);
        if (gone || areas || !canDraw()) return;
        const next = visual(), key = JSON.stringify([next, set.choices.map(nowOf)]);
        if (key === drawnKey && live) { stage.classList.remove('busy'); return; }
        drawnKey = key; place(next);
      }, wait_);
    }
    function place(next) {
      const start = { show: showing, view: set.start.view, choices: Object.fromEntries(set.choices.map((entry) => [entry.id, nowOf(entry)])) };
      stage.classList.add('busy');
      live ||= root.FMVisualLibrary.picture(liveHost, { reduced: calm(), onEvent: heard });
      live.show(next, start).finally(() => { if (!gone) stage.classList.remove('busy'); });
    }
    /** A tap on the picture: where the layer being placed lies, or which layer to work on. */
    function heard(event) {
      if (event.type !== 'tap' || gone) return;
      if (aiming) {
        const entry = layer(openId), on = entry && placeOf(event, entry.on, scene.shape.house); if (!on) return;
        const parts = on.surface === 'parts' && entry.on.surface === 'parts' ? (entry.on.parts.includes(on.parts[0]) ? entry.on.parts.filter((id) => id !== on.parts[0]) : [...entry.on.parts, on.parts[0]]) : on.parts;
        if (on.surface === 'parts' && !parts.length) return;
        change(() => { entry.on = parts ? { surface: 'parts', parts } : { ...on }; }); if (on.surface !== 'parts') aim(false); drawList(); return;
      }
      if (mode === 'parts' && event.part) { area = event.part; drawList(); list.querySelector('.fmsb-item.open')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); return; }
      if (mode === 'layers' && event.layer && layer(event.layer)) { openId = event.layer; drawList(); list.querySelector('.fmsb-item.open')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
    }
    let said = null;
    function say(message, ...buttons) { said?.classList.add('is-leaving'); const old = said; if (old) setTimeout(() => old.remove(), 170); said = null; if (!message) return; said = el('div', 'fmsb-say'); said.setAttribute('role', 'status'); said.append(el('span', '', message), ...buttons); stage.append(said); }
    function aim(on) {
      aiming = !!on; focus();
      say(aiming ? (isHouse() ? lt('aim_house', 'Tap where it lies') : lt('aim_parts', 'Tap what it covers')) : '', ...(aiming ? [button('', lt('done', 'Done'), '', () => { aim(false); drawList(); })] : []));
      list.querySelectorAll('.aim').forEach((node) => node.setAttribute('aria-pressed', String(aiming)));
    }

    // ------------------------------------------------------------- changing and saving
    const past = [], ahead = [];
    let last = null, lastAt = 0;
    const snap = () => JSON.stringify({ set, scene });
    /** One change, one step back. `as`: typing in the same box is one step. */
    function change(work, as = '') {
      const was = snap(); work();
      if (snap() === was) return;
      if (!as || last !== as || Date.now() - lastAt > 1500) { past.push(was); if (past.length > 120) past.shift(); }
      last = as; lastAt = Date.now(); ahead.length = 0; touched(was);
    }
    function touched(was) {
      const { set: a, scene: b } = JSON.parse(was);
      if (!same(b, scene)) sceneDirty = true;
      if (!same(a, set)) setDirty = true;
      changedAny = true; steps(); if (!draftNow()) saver.touch(); tell(); redraw();
    }
    const draftNow = () => !!draft && !setId;
    function back(one, other) { if (!one.length) return; const was = snap(); other.push(was); ({ set, scene } = JSON.parse(one.pop())); last = null; if (!layer(openId)) openId = ''; if (areas) areas.set({ parts: scene.shape.parts }); touched(was); drawList(); }
    async function save() {
      if (!set) return;
      if (sceneDirty && sceneOwn) { const sent = JSON.stringify(scene), entry = await library.save('visual_scene', JSON.parse(sent), sceneId, sceneRevision); sceneRevision = entry.revision; if (JSON.stringify(scene) === sent) sceneDirty = false; }
      if (setDirty) { const sent = JSON.stringify(set), entry = await library.save('visual_set', JSON.parse(sent), setId, setRevision); setId = entry.id; setRevision = entry.revision; if (JSON.stringify(set) === sent) setDirty = false; }
      loadRows().catch(() => {});
    }
    const source = {
      get name() { return set?.name || draft?.name || ''; }, rename: async (name) => { if (set) change(() => { set.name = name.slice(0, 80); }); else if (draft) draft.name = name; },
      state: () => (draftNow() ? { id: 'loading' } : { id: !changedAny && !setId.startsWith('org.') ? 'loading' : saver.state, text: arr(saver.error?.data?.errors || saver.error?.details?.errors)[0] || saver.error?.message }),
      retry: () => saver.retry(), subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      async settle(mine) {
        if (!mine) { await saver.settle(false); setDirty = sceneDirty = false; past.length = ahead.length = 0; await load(setId); drawList(); drawnKey = ''; redraw(0); return; }
        const entries = await Promise.all([setId ? library.entry('visual_set', setId) : null, sceneOwn ? library.entry('visual_scene', sceneId) : null]);
        setRevision = entries[0]?.revision || setRevision; sceneRevision = entries[1]?.revision || sceneRevision; await saver.settle(true);
      }
    };
    async function load(id) {
      const entry = await library.entry('visual_set', id), [bundle, answer, own] = await Promise.all([library.set(id), loadRows(), library.entry('visual_scene', entry.data.scene)]);
      set = copy(entry.data); scene = copy(own.data); sceneId = entry.data.scene; sceneOwn = own.own; sceneRevision = own.revision; sceneUrl = own.drawn.shape.image || own.drawn.shape.file || '';
      materials = { ...bundle.materials }; brands = { ...bundle.brands }; house = bundle.house || null;
      if (entry.own) { setId = id; setRevision = entry.revision; } else { setId = ''; set.name = free(set.name, answer.items.filter((row) => row.own && row.kind === 'visual_set').map((row) => row.name)); }
    }

    // --------------------------------------------------------------------- pieces
    const chips = (options_, now, press, cls = '') => { const node = el('div', `fmsb-chips ${cls}`); options_.forEach(([id, name]) => { const chip = el('button', 'fmsb-chip', name); chip.dataset.fmsbPick = id; chip.setAttribute('aria-pressed', String(Array.isArray(now) ? now.includes(id) : now === id)); chip.addEventListener('click', () => press(id)); node.append(chip); }); return node; };
    const line = (label, ...children) => { const node = el('label', 'fmsb-line'); node.append(el('span', '', label), ...children); return node; };
    const toggle = (label, on, press, id) => { const input = el('input', 'fmsb-switch'); input.type = 'checkbox'; input.checked = on; if (id) input.dataset.fmsbSwitch = id; input.setAttribute('role', 'switch'); input.addEventListener('change', () => press(input.checked)); return line(label, input); };
    const nameBox = (value, label, save_, cls = 'fmsb-in') => { const input = el('input', cls); input.type = 'text'; input.value = value; input.maxLength = 60; input.setAttribute('aria-label', label); input.placeholder = label; input.addEventListener('input', () => { if (text(input.value)) save_(text(input.value)); }); input.addEventListener('blur', () => { if (!text(input.value)) input.value = value; }); return input; };
    const number = (value, label, unit, save_) => { const input = el('input', 'fmsb-in num'); input.type = 'number'; input.min = '.1'; input.step = 'any'; input.inputMode = 'decimal'; input.value = value ? String(Math.round(value * 100) / 100) : ''; input.setAttribute('aria-label', label); input.addEventListener('change', () => { const now = Number(input.value); if (now > 0) save_(now); }); return line(label, input, el('span', 'unit', unit)); };

    /** A material by looking: what there is, a photo of a sample, or a plain color. */
    function pickMaterial(anchor, { layerId, sort, onPick }) {
      const taken = (entry) => { if (!entry) return; materials[entry.id] = entry.drawn; rows.set(entry.id, { id: entry.id, kind: 'visual_material', own: true, name: entry.data.name, sort: entry.data.sort, trades: entry.data.trades, colors: entry.data.colors, hex: entry.data.colors[0]?.hex, image: entry.drawn.look.type === 'image' && !entry.drawn.look.tint ? entry.drawn.look.image : '', stamp: String(entry.revision) }); sorted = [...rows.values()]; onPick(`${entry.id}#${entry.data.colors[0]?.id || ''}`.replace(/#$/, '')); };
      root.FMPicker.popover(anchor, (card, shut) => {
        const pop = el('div', 'fmsb-pop'), two = el('div', 'fmsb-two'), photo = el('button', 'fmsb-way2'), plain = el('button', 'fmsb-way2');
        photo.append(icon('fa-camera'), el('span', '', lt('material_photo', 'Photo of a sample'))); plain.append(icon('fa-palette'), el('span', '', lt('material_plain', 'Plain color')));
        photo.dataset.fmsbSample = '';
        photo.addEventListener('click', async () => { const file = await Maker().choosePhoto(); if (!file) return; shut(); taken(await Maker().open({ orgId: library.orgId, file, trades: set.trades, sort, name: '', preview: layerId ? (material, color) => { const next = visual((now) => { const entry = now.layers.find((one) => one.id === layerId); if (entry) { delete entry.choice; entry.material = `preview#${color}`; } }); next.materials.preview = material; const at = next.set.layers.findIndex((one) => one.id === layerId); next.set.layers = next.set.layers.filter((one, index) => index <= at && !one.old || one.id === layerId); return next; } : undefined })); });
        plain.addEventListener('click', async () => { shut(); taken(await Maker().plain(anchor, { orgId: library.orgId, trades: set.trades, sort })); });
        two.append(photo, plain); pop.append(two); card.append(pop);
        return root.FMPicker.mount(card, { small: true, recentKey: 'material', placeholder: lt('material_search', 'Find a material'), groups: [], fitsName: lt('material_fits', 'Fits here'),
          slide: () => ({ text: `${layer(layerId)?.name || ''} ${sort || ''}`, estimate: [], here: [] }),
          items: () => library.rows(['visual_material', 'visual_set']).then((answer) => ({ ...answer, items: answer.items.filter((row) => row.kind === 'visual_material' && (row.sort !== 'air' || sort === 'air')).map((row) => ({ ...row, detail: row.brand || '', paint: (node) => { node.replaceChildren(); library.paintSwatch(node, row); } })) })),
          onPick: (row) => { shut(); onPick(full(row.id)); } });
      }, { label: lt('material_search', 'Find a material'), width: 380 });
    }
    function colorDots(ref, press) {
      const { id, color } = splitRef(ref), colors = arr(looksLike(ref).colors); if (colors.length < 2) return null;
      const node = el('div', 'fmsb-dots');
      colors.forEach((entry) => { const dot = el('button', 'fmsb-dot'); dot.style.background = entry.hex; library.paintSwatch(dot, looksLike(ref), entry.id); dot.title = entry.name; dot.setAttribute('aria-label', entry.name); dot.setAttribute('aria-pressed', String(entry.id === color)); dot.addEventListener('click', () => press(`${id}#${entry.id}`)); node.append(dot); });
      return node;
    }

    // ---------------------------------------------------------------------- layers
    const whereOf = (on) => {
      if (on.surface === 'parts') return [...new Set(on.parts.map((id) => (isPhoto() ? partName(id).replace(/ \d+$/, '') : partName(id))))].join(', ');
      const place_ = PLACES().find((entry) => entry.id === on.surface), how = place_?.how.list.find(([id]) => id === (on[place_.how.key] || 'all'))?.[1];
      if (on.surface === 'roof') return on.cover === 'edges' || on.cover === 'line' ? EDGES().filter(([id]) => arr(on.edges).includes(id)).map(([, name]) => name).join(', ') : on.cover === 'joints' ? how : place_.name;
      if (on.surface === 'openings') { const types = arr(on.types).length ? TYPES().filter(([id]) => on.types.includes(id)).map(([, name]) => name).join(', ') : place_.name; return on.piece && on.piece !== 'all' ? `${types} · ${how}` : types; }
      return on.surface === 'trim' ? how : on.cover && on.cover !== 'all' ? `${place_.name} · ${how}` : place_?.name || '';
    };
    function whereFields(entry) {
      const on = entry.on, out = [], put = (next) => { change(() => { entry.on = next; }); drawList(); };
      const aimer = el('button', 'fmsb-chip aim'); aimer.append(icon('fa-crosshairs'), el('span', '', lt('aim', 'Tap the picture'))); aimer.setAttribute('aria-pressed', String(aiming)); aimer.dataset.fmsbAim = ''; aimer.addEventListener('click', () => aim(!aiming));
      if (!isHouse()) { const parts = chips(partIds().map((id) => [id, partName(id)]), on.parts, (id) => { const next = on.parts.includes(id) ? on.parts.filter((one) => one !== id) : [...on.parts, id]; if (next.length) put({ surface: 'parts', parts: next }); }); parts.prepend(aimer); return [parts]; }
      const places = chips(PLACES().map((one) => [one.id, one.name]), on.surface, (id) => { if (id !== on.surface) put(copy(PLACES().find((one) => one.id === id).on)); }); places.append(aimer); out.push(places);
      const { how } = PLACES().find((one) => one.id === on.surface), now = on[how.key] || 'all';
      if (on.surface === 'openings') out.push(chips(TYPES(), arr(on.types), (id) => { const types = arr(on.types).includes(id) ? on.types.filter((one) => one !== id) : [...arr(on.types), id]; if (types.length) put({ ...on, types }); }, 'sub'));
      out.push(chips(how.list, now, (id) => { const next = { ...on, [how.key]: id }; ['edges', 'width_in', 'past_wall_in', 'sheet'].forEach((name) => delete next[name]); if (STRIP[id] && on.surface !== 'openings') next.width_in = STRIP[id]; if (id === 'edges') next.edges = ['eave']; put(next); }, 'sub'));
      if (['edges', 'line'].includes(on.cover)) out.push(chips(EDGES(), arr(on.edges), (id) => { const edges = arr(on.edges).includes(id) ? on.edges.filter((one) => one !== id) : [...arr(on.edges), id]; if (edges.length) put({ ...on, edges }); }, 'sub'));
      if (on.cover && on.cover !== 'all') out.push(number(on.width_in || STRIP[on.cover], lt('width', 'Width'), lt('unit_in', 'in'), (value) => change(() => { entry.on = { ...entry.on, width_in: Math.min(240, value) }; })));
      return out;
    }
    function putMaterial(entry, ref) {
      change(() => { if (entry.choice) { const list_ = choice(entry.choice), { id } = splitRef(ref); if (!optionsOf(list_).some((one) => splitRef(one).id === id)) list_.options.push(id); list_.start = ref; chosen[list_.id] = ref; } else entry.material = ref; });
      drawList();
    }
    /** A layer the customer decides: a choice of its own, named after it, starting with what it is made of now. */
    function letChoose(entry, on) {
      change(() => {
        if (on) { const id = Maker().keyOf(entry.name, set.choices.map((one) => one.id)), ref = full(entry.material); set.choices.push({ id, name: entry.name, options: [splitRef(ref).id], sorts: [], start: ref }); entry.choice = id; delete entry.material; }
        else { const list_ = choice(entry.choice); entry.material = nowOf(list_); delete entry.choice; if (!set.choices.length || !set.layers.some((one) => one.choice === list_.id)) set.choices = set.choices.filter((one) => one !== list_); }
      });
      drawList();
    }
    function layerItem(entry) {
      const item = el('div', `fmsb-item${openId === entry.id ? ' open' : ''}`), row = el('div', 'fmsb-row'), grip = button('fmsb-grip', lt('drag', 'Move'), 'fa-grip-vertical', () => {}), swatch = el('button', 'fmsb-sw'), name = el('button', 'fmsb-name'), title = el('b', '', entry.name), ref = refOf(entry);
      item.dataset.fmsbLayer = entry.id; paint(swatch, ref); swatch.title = materialName(ref); swatch.setAttribute('aria-label', lt('made_of', 'Made of')); swatch.dataset.fmsbMaterial = entry.id;
      swatch.addEventListener('click', () => pickMaterial(swatch, { layerId: entry.id, sort: looksLike(ref).sort, onPick: (next) => putMaterial(entry, next) }));
      name.append(title, el('small', '', [materialName(ref), whereOf(entry.on)].filter((one) => one && one !== entry.name).join(' · '))); name.setAttribute('aria-expanded', String(openId === entry.id));
      name.addEventListener('click', () => { if (aiming) aim(false); openId = openId === entry.id ? '' : entry.id; drawList(true); });
      row.append(grip, swatch, name); if (entry.old) row.append(el('span', 'fmsb-tag', lt('before', 'Before'))); if (entry.choice) { const tag = el('span', 'fmsb-tag'); tag.append(icon('fa-hand-pointer')); tag.title = lt('customer_chooses', 'The customer chooses'); row.append(tag); }
      const more = el('div', 'fmsb-more'), inner = el('div'); more.append(inner); more.inert = openId !== entry.id;
      if (openId === entry.id) {
        const top = el('div', 'fmsb-line'); top.append(nameBox(entry.name, lt('name', 'Name'), (value) => { change(() => { entry.name = value; }, `name:${entry.id}`); title.textContent = value; }), button('fmsb-ib', lt('copy', 'Copy'), 'fa-copy', () => { const twin = copy(entry); twin.name = free(entry.name, set.layers.map((one) => one.name)); twin.id = Maker().keyOf(twin.name, set.layers.map((one) => one.id)); change(() => { set.layers.splice(set.layers.indexOf(entry) + 1, 0, twin); }); openId = twin.id; drawList(); }));
        const out = button('fmsb-ib', lt('remove', 'Remove'), 'fa-trash', () => { change(() => { set.layers = set.layers.filter((one) => one !== entry); set.choices = set.choices.filter((one) => one.id !== entry.choice || set.layers.some((other) => other.choice === one.id)); }); openId = ''; drawList(true); }); out.disabled = set.layers.length < 2; top.append(out);
        inner.append(top, ...whereFields(entry), ...[colorDots(ref, (next) => putMaterial(entry, next))].filter(Boolean), toggle(lt('customer_chooses', 'The customer chooses'), !!entry.choice, (on) => letChoose(entry, on), 'choose'), toggle(lt('was_there', 'Was there before'), !!entry.old, (on) => { change(() => { if (on) entry.old = true; else delete entry.old; }); drawList(); }, 'old'));
      }
      item.append(row, more); dragged(item, grip, entry);
      return item;
    }
    /** Layers are listed as they lie: the last put down is on top. */
    function dragged(item, grip, entry) {
      const shift = (by) => { const at = set.layers.indexOf(entry), to = Math.max(0, Math.min(set.layers.length - 1, at + by)); if (at === to) return; change(() => { set.layers.splice(at, 1); set.layers.splice(to, 0, entry); }); drawList(); list.querySelector(`[data-fmsb-layer="${entry.id}"] .fmsb-grip`)?.focus(); };
      grip.addEventListener('keydown', (event) => { if (event.key === 'ArrowUp') { event.preventDefault(); shift(1); } if (event.key === 'ArrowDown') { event.preventDefault(); shift(-1); } });
      grip.addEventListener('pointerdown', (event) => {
        if (event.button) return; event.preventDefault(); grip.setPointerCapture(event.pointerId);
        const items = [...list.querySelectorAll('.fmsb-item')], boxes = items.map((node) => node.getBoundingClientRect()), at = items.indexOf(item), y = event.clientY; let to = at;
        item.classList.add('drag'); items.forEach((node) => { if (node !== item) node.style.transition = 'translate .16s'; });
        const move = (now) => { const by = now.clientY - y, middle = boxes[at].top + boxes[at].height / 2 + by; item.style.translate = `0 ${by}px`; to = boxes.reduce((found, one, index) => (index < at && middle < one.top + one.height / 2 && index < found ? index : index > at && middle > one.top + one.height / 2 && index > found ? index : found), at); items.forEach((node, index) => { if (node !== item) node.style.translate = index > at && index <= to ? `0 ${-boxes[at].height - 2}px` : index < at && index >= to ? `0 ${boxes[at].height + 2}px` : ''; }); };
        const up = () => { grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up); item.style.transition = 'translate .16s'; const land = to > at ? boxes[to].bottom - boxes[at].bottom : boxes[to].top - boxes[at].top; item.style.translate = `0 ${land}px`; setTimeout(() => { if (to !== at) { change(() => { const from_ = set.layers.indexOf(entry), goal = set.layers.length - 1 - to; set.layers.splice(from_, 1); set.layers.splice(goal, 0, entry); }); } drawList(); }, calm() ? 0 : 160); };
        grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
      });
    }
    function addLayer(anchor) {
      const on = isHouse() ? { surface: 'roof', cover: 'all' } : { surface: 'parts', parts: [partIds().find((id) => !set.layers.some((entry) => arr(entry.on.parts).includes(id))) || partIds()[0]] };
      const covered = isHouse() ? '' : partName(on.parts[0]);
      pickMaterial(anchor, { layerId: '', sort: '', onPick: (ref) => {
        const name = free((covered || looksLike(ref).name || lt('layer', 'Layer')).slice(0, 54), set.layers.map((entry) => entry.name)), id = Maker().keyOf(name, set.layers.map((entry) => entry.id));
        change(() => { set.layers.push({ id, name, about: '', on, material: ref }); }); openId = id; drawList(true); aim(true);
      } });
    }

    // --------------------------------------------------------------------- choices
    function choiceItem(entry) {
      const node = el('div', 'fmsb-choice'), now = nowOf(entry), opts_ = optionsOf(entry), grid = el('div', 'fmsb-opts'), sort = looksLike(entry.options[0] || opts_[0]).sort;
      node.dataset.fmsbChoice = entry.id;
      const see = (ref) => { chosen[entry.id] = full(ref); redraw(0); drawList(); }; // looking at one is not starting with it: that is the star
      opts_.forEach((ref) => {
        const box = el('div', 'fmsb-optbox'), tile = el('button', 'fmsb-opt'), id = splitRef(ref).id, on = splitRef(now).id === id, shown = on ? now : full(ref);
        paint(tile, shown); tile.setAttribute('aria-pressed', String(on)); tile.setAttribute('aria-label', materialName(id)); tile.dataset.fmsbOption = id; tile.addEventListener('click', () => see(ref));
        if (splitRef(startOf(entry)).id === id) { const star = el('span', 'star'); star.append(icon('fa-star')); star.title = lt('starts_with', 'Starts with this'); tile.append(star); }
        const row = looksLike(ref), name = row.name || '', by = `${row.brand || ''} `; box.append(tile, el('span', '', by.length > 1 && name.startsWith(by) ? name.slice(by.length) : name)); grid.append(box);
      });
      const box = el('div', 'fmsb-optbox'), add = button('fmsb-opt add', lt('add_option', 'Add an option'), 'fa-plus', () => pickMaterial(add, { layerId: set.layers.find((one) => one.choice === entry.id)?.id, sort, onPick: (ref) => { const { id } = splitRef(ref); change(() => { if (!optionsOf(entry).some((one) => splitRef(one).id === id)) entry.options.push(id); }); see(ref); } })); box.append(add); grid.append(box);
      const top = el('div', 'fmsb-line'), starts = startOf(entry) === now, star = button(`fmsb-ib${starts ? ' on' : ''}`, lt('start_with', 'Start with this one'), starts ? 'fa-star' : 'far fa-star', () => { change(() => { entry.start = now; }); drawList(); }), id = splitRef(now).id, named = entry.options.find((ref) => splitRef(ref).id === id);
      const out = button('fmsb-ib', lt('remove_option', 'Take this one out'), 'fa-trash', () => { change(() => { entry.options = entry.options.filter((ref) => ref !== named); if (splitRef(entry.start).id === id) delete entry.start; }); delete chosen[entry.id]; drawList(); }); out.disabled = !named || opts_.length < 2;
      top.append(nameBox(entry.name, lt('name', 'Name'), (value) => change(() => { entry.name = value; }, `choice:${entry.id}`), 'fmsb-quiet'), star, out);
      node.append(top, grid, ...[colorDots(now, see)].filter(Boolean));
      if (sort) node.append(toggle(lt('every_sort', 'Every {sort}, new ones too', { sort: Maker().words(sort).toLowerCase() }), entry.sorts.includes(sort), (on) => { change(() => { entry.sorts = on ? [...entry.sorts, sort] : entry.sorts.filter((one) => one !== sort); if (!on && !entry.options.length) entry.options = [id]; }); drawList(); }, 'sort'));
      return node;
    }
    function addChoice(anchor) {
      const left = set.layers.filter((entry) => !entry.choice); if (!left.length) return;
      root.FirstMateEditorFrame.menu(anchor, left.slice().reverse().map((entry) => ({ label: entry.name, icon: 'fa-layer-group', run: () => letChoose(entry, true) })));
    }

    // ----------------------------------------------------------------------- views
    const allViews = () => [...set.views, ...arr(scene.views).filter((view) => !set.views.some((own) => own.id === view.id))];
    function viewItem(view) {
      const own = set.views.includes(view), item = el('div', 'fmsb-item'), row = el('div', 'fmsb-row'), starts = set.start.view === view.id;
      item.dataset.fmsbView = view.id; row.style.paddingLeft = '8px';
      row.append(button('fmsb-ib', lt('look', 'Look from here'), 'fa-eye', () => command({ do: 'look', view: view.id })), own ? nameBox(view.name, lt('name', 'Name'), (value) => change(() => { view.name = value; }, `view:${view.id}`), 'fmsb-quiet') : button('fmsb-name', view.name, '', () => command({ do: 'look', view: view.id })),
        button(`fmsb-ib${starts ? ' on' : ''}`, lt('start_here', 'Starts here'), starts ? 'fa-star' : 'far fa-star', () => { change(() => { if (starts) delete set.start.view; else set.start.view = view.id; }); drawList(); }));
      if (own) row.append(button('fmsb-ib', lt('remove', 'Remove'), 'fa-trash', () => { change(() => { set.views = set.views.filter((one) => one !== view); if (set.start.view === view.id) delete set.start.view; }); drawList(); }));
      item.append(row); return item;
    }
    function addView() {
      const camera = obj(live?.camera()), name = free(lt('view', 'View'), allViews().map((view) => view.name)), view = { id: Maker().keyOf(name, allViews().map((one) => one.id)), name };
      ['around', 'above', 'fill'].forEach((key) => { if (Number.isFinite(camera[key])) view[key] = Math.round(camera[key] * 100) / 100; });
      if (view.around !== undefined) view.around = ((view.around % 360) + 360) % 360; if (view.above !== undefined) view.above = Math.max(-20, Math.min(90, view.above)); if (view.fill !== undefined) view.fill = Math.max(.1, Math.min(3, view.fill)); if (arr(camera.at).length === 3) view.at = camera.at.map((value) => Math.round(value * 100) / 100);
      change(() => { set.views.push(view); }); drawList(); const input = list.querySelector(`[data-fmsb-view="${view.id}"] input`); input?.focus(); input?.select();
    }

    // -------------------------------------------------------------- parts of a photo or a file
    function partItem(id) {
      const item = el('div', `fmsb-item${area === id ? ' open' : ''}`), row = el('div', 'fmsb-row'), shape = arr(scene.shape.parts), part = isPhoto() ? shape.find((entry) => entry.id === id) : null, name = el('button', 'fmsb-name'), title = el('b', '', partName(id));
      item.dataset.fmsbPart = id; row.style.paddingLeft = '10px'; name.append(title); name.addEventListener('click', () => { area = area === id ? '' : id; areaMode = 'outline'; areas?.set({ selected: area, mode: areaMode }); if (!isPhoto()) command({ do: 'look', part: id }); drawList(true); }); row.append(name);
      const more = el('div', 'fmsb-more'), inner = el('div'); more.append(inner); more.inert = area !== id;
      if (area === id) {
        const top = el('div', 'fmsb-line'), rename = (value) => { change(() => { const known = scene.parts.find((entry) => entry.id === id); if (known) known.name = value; else scene.parts.push({ id, name: value }); set?.layers.forEach((entry) => { if (entry.on.surface === 'parts' && same(entry.on.parts, [id]) && entry.name === title.textContent) entry.name = value; }); }, `part:${id}`); title.textContent = value; };
        top.append(nameBox(partName(id), lt('name', 'Name'), rename)); inner.append(top);
        if (part) {
          const used = !!set?.layers.some((entry) => arr(entry.on.parts).includes(id)), out = button('fmsb-ib', lt('remove', 'Remove'), 'fa-trash', () => { change(() => { scene.shape.parts = scene.shape.parts.filter((entry) => entry.id !== id); scene.parts = scene.parts.filter((entry) => entry.id !== id); set.layers = set.layers.flatMap((entry) => { if (entry.on.surface !== 'parts') return [entry]; const parts = entry.on.parts.filter((one) => one !== id); return parts.length ? [{ ...entry, on: { surface: 'parts', parts } }] : []; }); set.choices = set.choices.filter((one) => set.layers.some((entry) => entry.choice === one.id)); }); area = ''; areas?.set({ parts: scene.shape.parts, selected: '' }); drawList(true); });
          out.disabled = !set || shape.length < 2 || (used && set.layers.every((entry) => same(entry.on.parts, [id]))); top.append(out);
          inner.append(chips([['outline', lt('area_outline', 'Outline')], ['flat', lt('area_flat', 'Perspective')]], areaMode, (next) => { areaMode = next; if (next === 'flat' && !part.quad) change(() => { part.quad = root.FMPhotoTools.squared(part.outlines[0]); }); areas?.set({ parts: scene.shape.parts, mode: next }); drawList(); }));
          if (areaMode === 'flat') inner.append(number(part.w, lt('area_wide', 'Really wide'), lt('unit_ft', 'ft'), (value) => change(() => { part.w = value; })), number(part.h, lt('area_tall', 'Really tall'), lt('unit_ft', 'ft'), (value) => change(() => { part.h = value; })));
          else { const front = toggle(lt('area_front', 'Keep what stands in front'), !part.whole, (on) => change(() => { if (on) delete part.whole; else part.whole = true; }), 'front'); front.title = lt('area_front_tip', 'A shrub or a railing stays as it is in the photo'); inner.append(front, button('fmsb-way2', lt('area_more', 'Outline another piece of it'), '', () => areas?.start(id))); }
        }
      }
      item.append(row, more); return item;
    }
    function outline(on) {
      if (!on) { if (areas) { areas.destroy(); areas = null; areaHost?.remove(); areaHost = null; say(''); drawnKey = ''; redraw(0); } return; }
      if (areas || !isPhoto()) return;
      clearTimeout(timer); areaHost = el('div', 'fmsb-live'); areaHost.style.background = '#11151c'; areaHost.style.zIndex = '2'; stage.append(areaHost);
      areas = root.FMPhotoTools.areas(areaHost, { url: sceneUrl, parts: scene.shape.parts, selected: area, mode: areaMode,
        onChange(parts) { change(() => { scene.shape.parts = parts; }); }, onSelect(id) { area = id; areaMode = 'outline'; drawList(); },
        onDrawing(count, started) { const was = drawingNow; drawingNow = !!areas?.drawing || !!started; if (drawingNow !== was || count) saying(count); if (drawingNow !== was) drawList(); },
        onDrawn(points, quad, ratio) { named(points, quad, ratio); }, onReady() { if (scene.shape.parts.length) return; if (draftNow() && draft.media && !draft.looked) findAreas(); else areas.start(); } });
    }
    let areaHost = null, finding = null;
    const FOUND = { roof: () => lt('part_roof', 'Roof'), siding: () => lt('part_siding', 'Siding'), brick: () => lt('part_brick', 'Brick'), stone: () => lt('part_stone', 'Stone'), wall: () => lt('part_wall', 'Wall'), window: () => lt('part_window', 'Window'), door: () => lt('part_front_door', 'Front door'), garage: () => lt('part_garage', 'Garage door'), trim: () => lt('part_trim', 'Trim'), gutter: () => lt('part_gutter', 'Gutter'), deck: () => lt('part_deck', 'Deck'), driveway: () => lt('part_drive', 'Driveway'), cabinet: () => lt('part_cabinets', 'Cabinets'), counter: () => lt('part_counter', 'Counter'), backsplash: () => lt('part_backsplash', 'Backsplash'), floor: () => lt('part_floor', 'Floor'), tub: () => lt('part_tub', 'Tub'), shower: () => lt('part_shower', 'Shower wall') };
    /** A new photo is looked at first: its roof, walls and windows are outlined, and what the company does is dressed. */
    async function findAreas() {
      const mine = finding = new AbortController(), by = () => { stop(); areas?.start(); }, stop = () => { mine.abort(); if (finding === mine) finding = null; areas?.look(false); };
      draft.looked = true; stopFinding = stop; areas.look(true); drawList();
      say(lt('area_finding', 'Finding what can change'), button('', lt('area_by_hand', 'Outline it myself'), '', by));
      try {
        const found = await library.photoAreas(draft.media); if (mine.signal.aborted || gone) return;
        finding = null; areas?.look(false); say('');
        if (!found.areas.length) { areas?.start(); return; }
        change(() => { scene.shape.parts = found.areas; scene.parts = found.parts.map((part) => { const word = FOUND[found.kinds[part.id]]?.(), nth = part.name.match(/ \d+$/)?.[0] || ''; return { ...part, name: word ? word + nth : part.name }; }); });
        areas?.found(scene.shape.parts); drawList(true);
        const shown = new Promise((resolve) => setTimeout(resolve, opts.reduced ? 0 : 1900));
        await begin(); await shown;
        if (!gone && set && mode === 'parts' && !area && !drawingNow) setMode('layers');
      } catch (error) { if (mine.signal.aborted || gone) return; finding = null; areas?.look(false); root.FirstMateEditorFrame.toast(text(error?.message) || lt('failed', 'That did not work.'), false); areas?.start(); }
    }
    let stopFinding = () => {};
    const saying = (count) => { if (!drawingNow) { say(''); return; } say(count > 2 ? lt('area_close', 'Tap the first corner to finish') : lt('area_tap', 'Tap its corners, one after the other'), ...(count ? [button('', lt('undo', 'Undo'), 'fa-rotate-left', () => areas.undo())] : []), ...(count > 2 ? [button('', lt('done', 'Done'), '', () => areas.finish())] : scene.shape.parts.length ? [button('', lt('cancel', 'Cancel'), 'fa-xmark', () => areas.stop())] : [])); };
    const NAMES = () => [lt('part_roof', 'Roof'), lt('part_siding', 'Siding'), lt('part_wall', 'Wall'), lt('part_floor', 'Floor'), lt('part_counter', 'Counter'), lt('part_cabinets', 'Cabinets'), lt('part_door', 'Door'), lt('part_drive', 'Driveway')];
    /** A new area gets a name, and a layer to wear. */
    function named(points, quad, ratio) {
      let add = null; // an outline somebody drew is never thrown away: closed without a name it is "Area"
      root.FMPicker.popover(areas?.hold(points) || stage, (card, shut) => {
        const pop = el('div', 'fmsb-pop'), input = el('input'), go = el('button', 'go', lt('add', 'Add')), taken = scene.parts.map((part) => part.name), picks = el('div', 'fmsb-chips');
        input.type = 'text'; input.maxLength = 60; input.placeholder = lt('area_name', 'What is this?'); input.setAttribute('aria-label', input.placeholder); input.dataset.fmsbAreaName = '';
        add = (closed) => { const name = free(text(input.value) || lt('area', 'Area'), taken), id = Maker().keyOf(name, partIds()), w = 20; done = true; if (closed !== true) shut(); change(() => { scene.shape.parts.push({ id, outlines: [points], quad, w, h: Math.max(.5, Math.round(w / Math.max(.05, ratio) * 10) / 10) }); scene.parts.push({ id, name }); if (set) { const wears = root.FMFind.wears(name, sorted, set.trades, lexicon), base = copy(set.layers.at(-1)); set.layers.push({ id: Maker().keyOf(name, set.layers.map((entry) => entry.id)), name, about: '', on: { surface: 'parts', parts: [id] }, material: wears ? wears.id : base.choice ? refOf(base) : base.material }); } }); area = id; areaMode = 'outline'; areas?.set({ parts: scene.shape.parts, selected: id }); drawList(true); begin(); };
        NAMES().filter((name) => !taken.includes(name)).forEach((name) => { const chip = el('button', 'fmsb-way2', name); chip.style.minHeight = '36px'; chip.addEventListener('click', () => { input.value = name; add(); }); picks.append(chip); });
        go.addEventListener('click', () => add()); input.addEventListener('keydown', (event) => { if (event.key === 'Enter') add(); });
        pop.append(input, picks, go); card.append(pop); if (root.innerWidth > 900) setTimeout(() => input.focus(), 40);
      }, { label: lt('area_name', 'What is this?'), width: 320, onClose() { areas?.hold(null); if (!done) add?.(true); } });
      let done = false;
    }
    /** The first area makes it something to show: the scene and the set on it are saved, and go on saving by themselves. */
    async function begin() {
      if (!draftNow() || starting) return;
      stage.classList.add('busy');
      try {
        const sent = JSON.stringify({ ...scene, name: draft.name });
        starting = library.start({ from: 'photo', scene: JSON.parse(sent) }, { name: draft.name, trades: draft.trades });
        const entry = await starting, mine = scene, was = JSON.parse(sent);
        await load(entry.id); if (gone) return;
        mine.name = scene.name; if (!same({ ...mine }, was)) { scene = mine; sceneDirty = true; saver.touch(); }
        changedAny = true; past.length = 0; steps(); tell(); modes();
      } catch (error) { root.FirstMateEditorFrame.toast(text(error.message), false); } finally { starting = null; stage.classList.remove('busy'); drawList(); }
    }

    // ------------------------------------------------------------------------ the panel
    function drawList(enter) {
      if (gone) return;
      const at = list.scrollTop;
      foot.replaceChildren(); let nodes = [];
      const adder = (name, press, id) => { const node = el('button', 'fmsb-add'); node.append(icon('fa-plus'), el('span', '', name)); node.dataset.fmsbAdd = id; node.addEventListener('click', () => press(node)); foot.append(node); return node; };
      if (mode === 'parts') { nodes = partIds().map(partItem); if (finding) nodes = [0, 1, 2, 3].map((at) => { const row = el('div', 'fmsb-soon'); row.style.animationDelay = `${at * 120}ms`; row.style.width = `${58 - at * 9}%`; return row; }); else if (isPhoto()) { if (!drawingNow) adder(lt('add_area', 'Another area'), () => areas?.start(), 'area'); if (!nodes.length) nodes = [el('div', 'fmsb-none', lt('area_first', 'Outline what can change: a roof, a wall, a floor.'))]; } }
      else if (!set) nodes = [];
      else if (mode === 'layers') { nodes = set.layers.slice().reverse().map(layerItem); adder(lt('add_layer', 'Layer'), addLayer, 'layer'); }
      else if (mode === 'choices') { nodes = set.choices.map(choiceItem); if (!nodes.length) nodes = [el('div', 'fmsb-none', lt('no_choices', 'Nothing for the customer to choose yet'))]; if (set.layers.some((entry) => !entry.choice)) adder(lt('add_choice', 'Choice'), addChoice, 'choice'); }
      else {
        nodes = allViews().map(viewItem); adder(lt('add_view', 'This view'), addView, 'view');
        const old = set.layers.some((entry) => entry.old), starts = [['finished', lt('show_finished', 'Finished')], ['layers', lt('show_layers', 'First layer')], ...(isHouse() ? [['cutaway', lt('show_cutaway', 'Cut open')]] : []), ...(old ? [['before', lt('before', 'Before')]] : [])];
        nodes.push(el('div', 'fmsb-title', lt('opens_with', 'Opens with')), chips(starts, set.start.show, (id) => { change(() => { set.start.show = id; }); focus(); drawList(); }));
        if (isHouse()) { const row = toggle(lt('on_their_home', 'On the customer’s own home'), set.source === 'property', (on) => change(() => { set.source = on ? 'property' : 'scene'; }), 'property'); row.style.padding = '12px 8px 0'; row.title = lt('on_their_home_tip', 'Uses the home’s measured model. This house stands in when there is none.'); nodes.push(row); }
      }
      list.replaceChildren(...nodes); list.scrollTop = at;
      if (enter) focus(true);
    }
    function setMode(next) {
      if (mode === next) return;
      if (next !== 'parts' && !set) return;
      if (aiming) aim(false);
      mode = next; if (areas && next !== 'parts') { drawingNow = false; outline(false); } if (next === 'parts') outline(true);
      list.classList.remove('enter'); drawList(); void list.offsetWidth; list.classList.add('enter'); list.scrollTop = 0; focus(); head.drawModes?.();
    }

    // ------------------------------------------------------------------------- the row
    let undoB = null, redoB = null;
    const steps = () => { if (undoB) undoB.disabled = !past.length; if (redoB) redoB.disabled = !ahead.length; };
    function modes() {
      head?.destroy(); host.querySelector('.efr-bar')?.remove();
      head = frame(host, close, source, {
        modes: [...(canPart() ? [{ id: 'parts', label: isPhoto() ? lt('mode_areas', 'Areas') : lt('mode_parts', 'Parts'), icon: isPhoto() ? 'fa-draw-polygon' : 'fa-shapes' }] : []), { id: 'layers', label: lt('mode_layers', 'Layers'), icon: 'fa-layer-group' }, { id: 'choices', label: lt('mode_choices', 'Choices'), icon: 'fa-swatchbook' }, { id: 'views', label: lt('mode_views', 'Views'), icon: 'fa-eye' }],
        mode: () => mode, onMode: setMode,
        tools(bar) { undoB = button('efr-btn is-icon', lt('undo', 'Undo'), 'fa-rotate-left', () => back(past, ahead)); redoB = button('efr-btn is-icon', lt('redo', 'Redo'), 'fa-rotate-right', () => back(ahead, past)); bar.append(undoB, redoB); steps(); },
        ...(setId ? { menu: () => [{ label: lt('duplicate', 'Make a copy'), icon: 'fa-copy', run: async () => { await saver.flush(); const entry = await library.start({ from: 'set', id: setId }); show((next, ctx) => builder(next, ctx, { id: entry.id, fresh: true })); } }, '-', { label: lt('delete', 'Delete'), icon: 'fa-trash', danger: true, run: remove }] } : {})
      });
    }
    async function remove() {
      const ask = (root.PlatformLanguage?.text?.('documents', 'msg_delete_sure', 'Delete “{name}”?', { name: set.name }) ?? 'Delete “{name}”?').replace('{name}', set.name);
      const sure = await (root.Portal?.ui?.confirm ? root.Portal.ui.confirm(ask) : Promise.resolve(root.confirm(ask)));
      if (!sure) return;
      try { await saver.flush(); await library.remove(setId); setId = ''; setDirty = sceneDirty = changedAny = false; deleted = true; close(); } catch (error) { root.FirstMateEditorFrame.toast(text(error.message), false); }
    }
    let deleted = false;

    (async () => {
      stage.classList.add('busy');
      try {
        if (draft) { scene = draft.scene; sceneOwn = true; sceneUrl = draft.url; mode = 'parts'; await loadRows(); }
        else await load(from.id);
        if (gone) return;
        if (!draft) { showing = 'finished'; redraw(0); }
        modes(); drawList(true); if (draft) { stage.classList.remove('busy'); outline(true); }
      } catch (error) { if (!gone) { stage.classList.remove('busy'); if (!head) head = frame(host, close, { name: lt('builder', 'Visualization'), state: () => ({ id: 'loading' }) }); list.replaceChildren(el('div', 'fmsb-none', text(error.message))); } }
    })();
    return {
      escape() { if (areas?.drawing) { if (scene.shape.parts.length) areas.stop(); else return false; return true; } if (aiming) { aim(false); return true; } return false; },
      key(event) { const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(event.target?.tagName || '') && event.target.type !== 'checkbox'; if ((event.ctrlKey || event.metaKey) && !typing && /^[zy]$/i.test(event.key)) { event.preventDefault(); if (/y/i.test(event.key) || event.shiftKey) back(ahead, past); else back(past, ahead); } },
      async done() { if (starting) await starting.catch(() => {}); if (!changedAny || !set) return null; await saver.flush(); return setId && !deleted ? { id: setId, name: set.name } : null; },
      destroy() { gone = true; stopFinding(); clearTimeout(timer); saver.destroy(); head?.destroy(); areas?.destroy(); live?.destroy(); }
    };
  }

  root.FMSetBuilder = { open, readModel, placeOf };
})(typeof globalThis !== 'undefined' ? globalThis : this);
