/* The form editor (docs/architecture/forms.md, "The form editor"; docs/architecture/visual-editors.md).
 *
 * A website form is edited on the form itself. The frame around it is the one every visual editor has
 * (libraries/editor-frame); the canvas is the public form runtime visitors load (libraries/forms-embed, playing the form
 * as a flow where the company's forms do), asked to draw every step and block; and one tray holds the settings of
 * whatever was clicked. Trying the form out is the same runtime on the same draft, with nothing sent.
 *
 *   FirstMateFormEditor.open(host, options) -> { ready, show(place), flush(), close(), form }
 *
 * options: orgId, form, context (GET /v1/forms/.../context), branding ({ primary, font, logo }), roles, place, tab,
 *   back ({ label, run }), confirm(message, options), toast(title, body, ok), openProject(id), onForm(form),
 *   duplicate(form), remove(form).
 *
 * A place is what the tray shows: `form`, `intro`, `step:<id>`, `item:<id>`, `buttons`, `done`, `prices`, `embed`,
 * `issues`. What a block has to set is `KINDS`, one entry per block kind: a new kind adds its entry, never a mode.
 */
(function(root){
  'use strict';
  if (root.FirstMateFormEditor) return;
  const doc = root.document;
  const DONE = '@done';
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
  const clean = (value) => String(value ?? '').trim();
  const clone = (value) => JSON.parse(JSON.stringify(value));
  /** Copy goes through the language catalog (settings namespace); new wording needs a new key. */
  const T = (key, english, values) => {
    const text = root.PlatformLanguage?.text?.('settings', key, english, values) ?? english;
    return values && text === english ? english.replace(/\{(\w+)\}/g, (match, name) => (name in values ? String(values[name]) : match)) : text;
  };
  const calm = () => !!root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const uid = (prefix) => `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
  const slug = (value, fallback) => clean(value).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^([0-9])/, 'q_$1').slice(0, 40) || fallback;
  /** A stored field key as a person reads it: roof_size_sqft is "Roof size sqft". */
  const inWords = (key) => clean(key).split('.').pop().replace(/[_-]+/g, ' ').replace(/^./, (char) => char.toUpperCase());
  const getPath = (target, path) => path.split('.').reduce((value, key) => value == null ? undefined : value[key], target);
  function setPath(target, path, value){
    const keys = path.split('.'), last = keys.pop();
    const parent = keys.reduce((node, key) => node[key], target);
    if (value === undefined) delete parent[last]; else parent[last] = value;
  }
  const HEX = /^#[0-9a-f]{6}$/i;
  // The website editor's widths.
  const WIDTHS = { desktop: '', tablet: '820px', phone: '390px' };
  const QUESTIONS = ['text', 'paragraph', 'number', 'select', 'multi_select', 'boolean', 'date'];
  const NUMERIC_OPS = ['gt', 'gte', 'lt', 'lte'];
  const LIMITS = { steps: 20, items: 24 };
  const EASE = 'cubic-bezier(.2,.8,.25,1)';

  // ----------------------------------------------------------------- styles
  function styles(){
    if (doc.getElementById('ffeCss')) return;
    const style = doc.createElement('style');
    style.id = 'ffeCss';
    style.textContent = `
.ffe,.ffe *{box-sizing:border-box}
.ffe{flex:1;min-height:0;min-width:0;position:relative;display:grid;grid-template-columns:minmax(0,1fr) 320px;grid-template-rows:minmax(0,1fr);gap:18px;padding-top:12px;color:var(--fm-app-text,var(--fm-text,#101828));font-size:12.5px;transition:grid-template-columns .28s ${EASE},margin-left .28s ${EASE}}
.ffe[data-tray=closed],.ffe[data-size=sheet],.ffe:not([data-mode=edit]){grid-template-columns:minmax(0,1fr) 0px;gap:0}
.ffe-stage{min-width:0;min-height:0;display:flex;flex-direction:column}
.ffe-strip{flex:none;display:flex;align-items:center;gap:4px;align-self:center;max-width:100%;padding:3px;margin-bottom:8px;overflow-x:auto;scrollbar-width:none;border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828)}
.ffe-strip::-webkit-scrollbar{display:none}.ffe:not([data-mode=edit]) .ffe-strip{display:none}
.ffe-chip{appearance:none;border:0;flex:none;height:30px;max-width:190px;padding:0 11px;border-radius:9px;background:transparent;color:var(--fm-text-2,#475467);font:inherit;font-weight:700;display:inline-flex;align-items:center;gap:7px;cursor:pointer;transition:background .18s,color .18s}
.ffe-chip span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ffe-chip i{font-size:11px;opacity:.75}
.ffe-chip:hover{background:var(--fm-hover,#f2f4f7)}.ffe-chip[aria-current=page]{background:var(--primary,#1570ef);color:var(--on-primary,#fff)}.ffe-chip[disabled]{opacity:.4;cursor:default}
.ffe-chip.is-target{box-shadow:inset 0 0 0 2px var(--primary-readable,#1570ef)}.ffe-chip i.bad{color:var(--fm-danger,#d92d20);opacity:1}.ffe-chip[aria-current=page] i.bad{color:inherit}
.ffe-chip.is-lifted{position:relative;z-index:2;box-shadow:0 6px 16px rgba(16,24,40,.22);background:var(--fm-surface,#fff);color:var(--fm-text,#101828)}
.ffe-chip.is-add{width:30px;padding:0;justify-content:center}
.ffe-scroll{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;outline:none;padding:6px 22px 56px;scrollbar-width:thin}.ffe-scroll[hidden]{display:none}
.ffe-page{position:relative;color-scheme:light;margin:0 auto;width:100%;max-width:var(--ffe-width,100%);transition:max-width .28s ${EASE}}
.ffe-page>[hidden]{display:none!important}.ffe-over{position:absolute;inset:0;pointer-events:none;z-index:2;user-select:none}.ffe[data-drag] .ffe-over>:not(.ffe-drop){opacity:0}
.ffe-box{position:absolute;border-radius:9px;transition:opacity .14s}.ffe-box[hidden]{display:block;opacity:0;visibility:hidden}
.ffe-box.is-hover{box-shadow:0 0 0 1.5px color-mix(in srgb,var(--primary-readable,#1570ef) 42%,transparent)}
.ffe-box.is-on{box-shadow:0 0 0 2px var(--primary-readable,#1570ef)}
.ffe-box.is-glow{animation:ffe-glow 1.5s ease-out both}@keyframes ffe-glow{0%{box-shadow:0 0 0 2px var(--primary-readable,#1570ef),0 0 0 0 color-mix(in srgb,var(--primary-readable,#1570ef) 45%,transparent)}35%{box-shadow:0 0 0 2px var(--primary-readable,#1570ef),0 0 26px 8px color-mix(in srgb,var(--primary-readable,#1570ef) 38%,transparent)}100%{box-shadow:0 0 0 2px transparent,0 0 0 0 transparent}}
.ffe-acts{position:absolute;right:6px;top:-26px;display:flex;gap:1px;padding:2px;border-radius:10px;background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);box-shadow:0 4px 14px rgba(16,24,40,.16);pointer-events:auto}
.ffe-box[hidden] .ffe-acts{pointer-events:none}.ffe-acts:empty{display:none}
.ffe-ib{appearance:none;border:0;background:transparent;color:var(--fm-text-2,#475467);width:30px;height:30px;flex:none;border-radius:8px;display:inline-grid;place-items:center;font-size:12px;cursor:pointer;transition:background .15s,color .15s,opacity .15s}
.ffe-ib:hover:not([disabled]){background:var(--fm-hover,#f2f4f7);color:var(--fm-text,#101828)}.ffe-ib[disabled]{opacity:.35;cursor:default}.ffe-ib.is-grip{cursor:grab;touch-action:none}.ffe-ib.is-danger:hover:not([disabled]){color:var(--fm-danger,#d92d20)}
.ffe-ib[aria-pressed=true]{background:color-mix(in srgb,var(--primary,#1570ef) 14%,transparent);color:var(--primary-readable,#1570ef)}
.ffe-acts .ffe-ib{width:26px;height:26px}
.ffe-gap{position:absolute;height:24px;display:grid;place-items:center;pointer-events:auto;cursor:pointer}
.ffe-gap.is-narrow:not(.is-empty,.is-last){justify-items:end}
.ffe-gap::before{content:"";position:absolute;left:0;right:0;top:11px;height:2px;border-radius:2px;background:var(--primary-readable,#1570ef);opacity:0;transform:scaleX(.9);transition:opacity .15s,transform .2s}
.ffe-plus{appearance:none;position:relative;border:0;width:24px;height:24px;padding:0;border-radius:50%;display:grid;place-items:center;background:var(--primary,#1570ef);color:var(--on-primary,#fff);font-size:11px;cursor:pointer;opacity:0;transform:scale(.7);transition:opacity .15s,transform .2s ${EASE};box-shadow:0 2px 6px rgba(16,24,40,.2)}
.ffe-gap:is(:hover,:focus-within,.is-on)::before{opacity:.55;transform:none}.ffe-gap:is(:hover,:focus-within,.is-on,.is-last) .ffe-plus{opacity:1;transform:none}
@media (hover:none){.ffe-plus{opacity:.85;transform:scale(.9)}}
.ffe-gap.is-empty{height:auto;border-radius:12px;border:1.5px dashed color-mix(in srgb,var(--primary-readable,#1570ef) 45%,transparent)}.ffe-gap.is-empty::before{display:none}.ffe-gap.is-empty .ffe-plus{opacity:1;transform:none;width:32px;height:32px;font-size:14px}
.ffe-mark{position:absolute;display:grid;place-items:center;width:22px;height:22px;padding:0;border:0;border-radius:50%;font-size:10px;pointer-events:auto;cursor:pointer;background:var(--fm-surface,#fff);color:var(--primary-readable,#1570ef);box-shadow:0 0 0 1px var(--fm-border,#e4e7ec),0 1px 4px rgba(16,24,40,.12)}.ffe-mark.is-bad{color:#fff;background:var(--fm-danger,#d92d20);box-shadow:none}
.ffe-drop{position:absolute;height:4px;margin-top:-2px;border-radius:4px;background:var(--primary-readable,#1570ef);transition:top .12s ease}.ffe-drop[hidden]{display:none}
.ffe-paused{appearance:none;align-self:center;flex:none;margin-bottom:8px;border:0;height:30px;padding:0 12px;border-radius:999px;font:inherit;font-weight:700;display:inline-flex;gap:7px;align-items:center;cursor:pointer;background:color-mix(in srgb,#f79009 18%,var(--fm-surface,#fff));color:var(--fm-text,#101828)}.ffe-paused[hidden]{display:none}
.ffe-full{flex:1;min-height:0;overflow:auto;padding:2px 2px 24px}.ffe-full[hidden]{display:none}.ffe-full .ffs{max-width:1080px;margin:0 auto}
.ffe-wait{margin:60px auto;width:26px;height:26px;border-radius:50%;border:3px solid var(--fm-border,#e4e7ec);border-top-color:var(--primary,#1570ef);animation:ffe-spin .8s linear infinite}@keyframes ffe-spin{to{transform:rotate(1turn)}}
.ffe-error{padding:60px 20px;text-align:center;font-weight:650}
/* the tray */
.ffe-side{min-width:0;min-height:0;overflow:clip;overflow-clip-margin:24px;transition:opacity .2s ease}
.ffe:is([data-tray=closed],:not([data-mode=edit])) .ffe-side{opacity:0;pointer-events:none;visibility:hidden;transition:opacity .2s ease,visibility 0s .2s}
.ffe-tray{width:320px;height:100%;min-height:0;display:flex;flex-direction:column;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);border:1px solid var(--fm-border,#e4e7ec);border-radius:16px;overflow:hidden;box-shadow:0 1px 2px rgba(16,24,40,.04),0 6px 18px rgba(16,24,40,.06)}
.ffe-thead{flex:none;display:flex;align-items:center;gap:8px;padding:9px 8px 7px 14px}.ffe-thead>i{width:16px;text-align:center;font-size:13px;color:var(--primary-readable,#1570ef)}
.ffe-thead b{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13.5px;font-weight:800}
.ffe-fields{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;padding:4px 14px 18px;display:flex;flex-direction:column;gap:12px;scrollbar-width:thin}.ffe-fields>*{flex:none}
.ffe-fields.is-new>*{animation:ffe-rise .22s ${EASE} both}@keyframes ffe-rise{from{opacity:0;transform:translateY(7px)}}
.ffe[data-size=sheet] .ffe-side{position:absolute;left:0;right:0;bottom:0;z-index:5;overflow:visible;visibility:visible;opacity:1;transition:transform .3s ${EASE},visibility 0s;pointer-events:none}
.ffe[data-size=sheet]:is([data-tray=closed],:not([data-mode=edit])) .ffe-side{transform:translateY(calc(100% + 24px));visibility:hidden;transition:transform .24s ease,visibility 0s .24s}
.ffe[data-size=sheet] .ffe-tray{width:100%;height:auto;max-height:min(56vh,440px);border-radius:18px 18px 0 0;border-bottom:0;box-shadow:0 -10px 30px rgba(16,24,40,.16);pointer-events:auto}
.ffe[data-size=sheet]:is([data-tray=closed],:not([data-mode=edit])) .ffe-tray{pointer-events:none}
.ffe[data-size=sheet] .ffe-thead{padding-top:16px;position:relative;touch-action:none}.ffe[data-size=sheet] .ffe-thead::before{content:"";position:absolute;top:6px;left:50%;width:36px;height:4px;margin-left:-18px;border-radius:4px;background:var(--fm-border-strong,#d0d5dd)}
.ffe[data-size=sheet] .ffe-scroll{padding:6px 8px 72px}.ffe[data-size=sheet][data-tray=open] .ffe-scroll{padding-bottom:min(60vh,470px)}
.ffe[data-size=sheet] :is(.ffe-in,.ffe-sel){height:42px;font-size:16px}.ffe[data-size=sheet] .ffe-ib{width:36px;height:36px}.ffe[data-size=sheet] .ffe-acts .ffe-ib{width:32px;height:32px}.ffe[data-size=sheet] .ffe-acts{top:-36px}.ffe[data-size=sheet]{overflow:clip}
.ffe-f{display:flex;flex-direction:column;gap:5px;min-width:0}.ffe-f>span:first-child,.ffe-lab{font-size:11.5px;font-weight:650;color:var(--fm-text-2,#475467)}
.ffe-in,.ffe-sel{width:100%;min-width:0;height:34px;border:1px solid var(--fm-border,#d0d5dd);border-radius:9px;padding:0 10px;background:var(--fm-surface,#fff);color:inherit;font:inherit;font-size:13px;outline:none;transition:border-color .15s,box-shadow .15s}
.ffe-in:focus,.ffe-sel:focus{border-color:var(--primary-readable,#1570ef);box-shadow:0 0 0 3px color-mix(in srgb,var(--primary-readable,#1570ef) 16%,transparent)}.ffe-in[aria-invalid=true]{border-color:var(--fm-danger,#d92d20)}
.ffe textarea.ffe-in{height:auto;min-height:36px;padding:8px 10px;line-height:1.4;resize:none;field-sizing:content;max-height:220px}.ffe textarea.ffe-code{font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;resize:vertical;min-height:96px}
.ffe-two{display:grid;grid-template-columns:1fr 1fr;gap:10px}.ffe-three{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.ffe-sw{display:flex;align-items:center;gap:10px;min-height:26px;font-weight:650;cursor:pointer}.ffe-sw.is-under{margin:-6px 0 2px 16px;font-weight:500}.ffe-sw span{flex:1}.ffe-sw input{appearance:none;flex:none;width:34px;height:20px;margin:0;border-radius:99px;background:var(--fm-border-strong,#d0d5dd);position:relative;cursor:pointer;transition:background .2s}.ffe-sw input::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(16,24,40,.3);transition:transform .2s ${EASE}}.ffe-sw input:checked{background:var(--primary,#1570ef)}.ffe-sw input:checked::after{transform:translateX(14px)}
.ffe-seg{display:flex;gap:2px;padding:2px;border:1px solid var(--fm-border,#e4e7ec);border-radius:10px}.ffe-seg button{appearance:none;border:0;flex:1 1 auto;min-width:0;height:28px;padding:0 6px;border-radius:8px;background:transparent;color:var(--fm-text-2,#475467);font:inherit;font-size:12px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer;transition:background .18s,color .18s}.ffe-seg button:hover{background:var(--fm-hover,#f2f4f7)}.ffe-seg button[aria-pressed=true]{background:var(--primary,#1570ef);color:var(--on-primary,#fff)}
.ffe-btn{appearance:none;border:1px solid var(--fm-border,#d0d5dd);background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);height:32px;padding:0 12px;border-radius:9px;font:inherit;font-weight:700;display:inline-flex;align-items:center;justify-content:center;gap:7px;cursor:pointer;text-decoration:none;white-space:nowrap;transition:background .15s,filter .15s}.ffe-btn:hover:not([disabled]){background:var(--fm-hover,#f9fafb)}.ffe-btn[disabled]{opacity:.45;cursor:default}.ffe-btn.is-primary{border-color:transparent;background:var(--primary,#1570ef);color:var(--on-primary,#fff)}.ffe-btn.is-primary:hover:not([disabled]){background:var(--primary,#1570ef);filter:brightness(.94)}.ffe-btn.is-danger{color:var(--fm-danger,#d92d20)}.ffe-fields>.ffe-btn{align-self:flex-start}
.ffe-btn.is-quiet{align-self:flex-start;border-color:transparent;background:transparent;justify-content:flex-start;padding:0 8px;margin-left:-8px;color:var(--primary-readable,#1570ef)}
.ffe :is(.ffe-chip,.ffe-ib,.ffe-plus,.ffe-btn,.ffe-mark,.ffe-tile,.ffe-ghead,.ffe-pick,.ffe-issue):focus-visible,.ffe-seg button:focus-visible,.ffe-swatch:focus-within,.ffe-tools .ffe-ib:focus-visible{outline:2px solid var(--primary-readable,#1570ef);outline-offset:1px}
.ffe-group{border-radius:11px;margin:0 -8px;transition:background .2s}.ffe-fields>.ffe-group+.ffe-group{margin-top:-8px}.ffe-group.is-open{background:var(--fm-surface-2,#f8f9fb)}
.ffe-ghead{appearance:none;border:0;background:transparent;width:100%;min-height:38px;padding:0 8px;border-radius:11px;display:flex;align-items:center;gap:10px;color:inherit;font:inherit;text-align:left;cursor:pointer}.ffe-ghead:hover{background:var(--fm-hover,#f2f4f7)}.ffe[data-size=sheet] .ffe-ghead{min-height:44px}
.ffe-ghead>i:first-child{width:16px;text-align:center;font-size:12px;color:var(--primary-readable,#1570ef)}.ffe-ghead b{font-weight:750;flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ffe-ghead small{flex:1;min-width:20px;text-align:right;font-size:11.5px;color:var(--fm-text-3,#667085);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ffe-ghead .chev{font-size:10px;color:var(--fm-text-3,#98a2b3);transition:transform .25s}.ffe-group.is-open>.ffe-ghead .chev{transform:rotate(90deg)}
.ffe-gbody{display:grid;grid-template-rows:0fr;visibility:hidden;transition:grid-template-rows .28s ${EASE},visibility 0s .28s}.ffe-group.is-open>.ffe-gbody{grid-template-rows:1fr;visibility:visible;transition:grid-template-rows .28s ${EASE},visibility 0s}.ffe-gbody>div{min-height:0;min-width:0;overflow:hidden}.ffe-gin{display:flex;flex-direction:column;gap:12px;padding:4px 8px 14px}
.ffe-rows{display:flex;flex-direction:column;gap:6px}.ffe-opt{display:grid;grid-template-columns:20px minmax(0,1fr) auto;gap:2px 4px;align-items:center;border-radius:10px}.ffe-opt.is-lifted{position:relative;z-index:2;background:var(--fm-surface,#fff);box-shadow:0 6px 16px rgba(16,24,40,.2)}.ffe-opt>span{display:flex}.ffe-opt .ffe-ib{width:28px;height:28px}.ffe .ffe-opt .is-grip{width:20px}.ffe-more{grid-column:2/-1;display:grid;gap:6px;padding:4px 0 6px}
.ffe-rule{display:grid;gap:6px;padding:8px;border:1px solid var(--fm-border,#e4e7ec);border-radius:10px;background:var(--fm-surface,#fff)}.ffe-rule>div:first-child{display:flex;gap:6px;align-items:center}
.ffe-picks{display:flex;flex-wrap:wrap;gap:6px}.ffe-pick{appearance:none;border:1px solid var(--fm-border,#d0d5dd);border-radius:999px;min-height:28px;padding:3px 11px;background:var(--fm-surface,#fff);color:inherit;font:inherit;font-size:12px;font-weight:650;cursor:pointer;transition:background .15s,color .15s,border-color .15s}.ffe-pick:hover{background:var(--fm-hover,#f2f4f7)}.ffe-pick[aria-pressed=true]{border-color:transparent;background:color-mix(in srgb,var(--primary,#1570ef) 16%,var(--fm-surface,#fff));color:var(--primary-readable,#1570ef)}
.ffe-swatches{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.ffe-swatch{position:relative;display:flex;flex-direction:column;align-items:center;gap:6px;font-size:11.5px;font-weight:650;border-radius:10px;padding:6px 2px;cursor:pointer}.ffe-swatch:hover{background:var(--fm-hover,#f2f4f7)}.ffe-swatch i{width:30px;height:30px;border-radius:50%;box-shadow:inset 0 0 0 1px rgba(16,24,40,.16)}.ffe-swatch input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}
.ffe-tiles{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px}.ffe[data-size=sheet] .ffe-tiles{grid-template-columns:repeat(auto-fill,minmax(98px,1fr))}.ffe-tile{appearance:none;border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;background:var(--fm-surface,#fff);color:inherit;min-height:64px;padding:9px 2px;font:inherit;font-size:11px;font-weight:700;line-height:1.2;overflow-wrap:anywhere;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;text-align:center;cursor:pointer;transition:border-color .15s,transform .15s,box-shadow .15s}.ffe-tile i{font-size:16px;color:var(--primary-readable,#1570ef)}.ffe-tile:hover{border-color:var(--primary-readable,#1570ef);transform:translateY(-1px);box-shadow:0 4px 12px rgba(16,24,40,.1)}
.ffe-code-box{display:flex;flex-direction:column;gap:8px}.ffe-code-box>div{display:flex;gap:8px;flex-wrap:wrap}
.ffe-issue{appearance:none;border:0;width:100%;text-align:left;font:inherit;font-weight:600;color:inherit;background:color-mix(in srgb,var(--fm-danger,#d92d20) 9%,transparent);border-radius:10px;padding:10px 12px;display:flex;gap:10px;line-height:1.35;cursor:pointer}.ffe-issue i{color:var(--fm-danger,#d92d20);margin-top:2px}
.ffe-tools{display:flex;align-items:center;gap:1px;flex:none}.ffe-tools+.ffe-tools:not([hidden]){padding-left:5px;border-left:1px solid var(--fm-border,#e4e7ec)}.ffe-tools[hidden]{display:none}
@container efr (max-width:760px){.ffe-tools.is-widths{display:none}}
@media (prefers-reduced-motion:reduce){.ffe,.ffe *,.ffe *::before,.ffe *::after{animation:none!important;transition:none!important}}
`;
    doc.head.append(style);
  }
  /** What editing adds inside the form's own shadow root: words to type in, controls that do not answer, room to drop. */
  const CANVAS_CSS = `
.ff :is(input,select,textarea,.fm-availability,.ff-map){pointer-events:none}
.ff [data-word]{outline:none;cursor:text}.ff .ff-choice,.ff .ff-consent,.ff .ff-btn{cursor:default}
.ff-step[data-empty]{min-height:136px;align-content:start}
:host([data-still]) :is(.ff-step,.ff-done,.ff-progress i){animation:none!important;transition:none!important}
:host([data-drag]){user-select:none}:host([data-drag]) .ff{overflow:visible}
[data-lift]{position:relative;z-index:5;pointer-events:none;background:var(--ff-bg);border-radius:10px;box-shadow:0 0 0 8px var(--ff-bg),0 14px 34px 6px rgba(16,24,40,.24)}`;

  let runtimeLoading = null;
  /** The public form runtime, as a visitor's page loads it. */
  function ensureRuntime(){
    if (root.FirstMateForms) return Promise.resolve();
    return runtimeLoading ||= new Promise((resolve, reject) => {
      const script = doc.createElement('script');
      script.src = '/libraries/forms-embed/firstmate-forms-embed.js?v=gp746f';
      script.dataset.auto = 'false';
      script.onload = resolve;
      script.onerror = () => { runtimeLoading = null; script.remove(); reject(new Error(T('fe_no_runtime', 'The form could not be drawn.'))); };
      doc.head.append(script);
    });
  }
  /** A property seen from above, for a measurement block nobody has measured anything with yet. */
  const SAMPLE_ROOF = `data:image/svg+xml;base64,${root.btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200"><rect width="320" height="200" fill="#a9c49a"/><rect x="0" y="164" width="320" height="36" fill="#c9ccd1"/><rect x="214" y="104" width="34" height="62" fill="#dadce0"/><g stroke="#fff" stroke-width="2"><path d="M82 48h128v84H82z" fill="#7d8794"/><path d="M82 48l42 42h44l42-42z" fill="#8f99a6"/><path d="M82 132l42-42h44l42 42z" fill="#6b7480"/></g><g fill="#6f9a63"><circle cx="44" cy="52" r="18"/><circle cx="274" cy="60" r="22"/><circle cx="40" cy="130" r="13"/></g></svg>')}`;

  // ---------------------------------------------------------------- reorder
  /**
   * Drags one entry of a row or a column to another place. `entries()` are the elements in order, `box` the one that is
   * dragged, `event` the press on it. The others make room as it passes them; done(from, to) once it is let go.
   */
  function reorder(event, { entries, axis, box, done }){
    const list = entries(), from = list.indexOf(box), side = axis === 'x', at = side ? 'clientX' : 'clientY';
    if (from < 0 || event.button > 0) return;
    const start = event[at], rects = list.map((el) => el.getBoundingClientRect()), edge = side ? 'left' : 'top', size = side ? 'width' : 'height';
    let to = from, moving = false;
    const move = (next) => {
      const by = next[at] - start;
      if (!moving && Math.abs(by) < 5) return;
      if (!moving) { moving = true; box.classList.add('is-lifted'); }
      next.preventDefault();
      box.style.transform = side ? `translateX(${by}px)` : `translateY(${by}px)`;
      const middle = rects[from][edge] + rects[from][size] / 2 + by;
      to = rects.reduce((count, rect, index) => index !== from && middle > rect[edge] + rect[size] / 2 ? count + 1 : count, 0);
      list.forEach((el, index) => {
        if (el === box) return;
        const shift = index > from && index <= to ? -1 : index < from && index >= to ? 1 : 0;
        el.style.transition = calm() ? '' : 'transform .18s ease';
        el.style.transform = shift ? `translate${side ? 'X' : 'Y'}(${shift * rects[from][size]}px)` : '';
      });
    };
    const end = (next) => {
      root.removeEventListener('pointermove', move); root.removeEventListener('pointerup', end); root.removeEventListener('pointercancel', end);
      for (const el of list) { el.style.transform = ''; el.style.transition = ''; }
      box.classList.remove('is-lifted');
      if (!moving) return;
      // The click that ends a drag is not a click on what was dragged.
      const swallow = (click) => { click.stopPropagation(); click.preventDefault(); };
      root.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => root.removeEventListener('click', swallow, true), 0);
      if (next.type === 'pointerup' && to !== from) done(from, to);
    };
    root.addEventListener('pointermove', move, { passive: false }); root.addEventListener('pointerup', end); root.addEventListener('pointercancel', end);
  }

  // ----------------------------------------------------------------- editor
  function open(host, options){
    styles();
    const EF = root.FirstMateEditorFrame, api = root.FormsAPI;
    const { orgId, context } = options;
    let form = options.form, draft = clone(form.definition), name = form.name;
    const view = { mode: 'edit', width: 'desktop', page: draft.steps[0]?.id || '', place: 'form', tray: 'open', adding: null, issues: [], publishing: false };
    const groups = new Set(['colors']);
    const autoKeys = new Set();
    const listeners = new Set();
    const history = { undo: [], redo: [], key: '', at: 0 };
    const times = new Map();
    let ui = null, canvas = null, live = null, submissions = null, workspace = null, closed = false, drag = null, hovered = '';

    const tell = () => { for (const listener of listeners) listener(); drawTools(); };
    const $ = (selector) => ui?.body.querySelector(selector) || null;
    const isSheet = () => ui?.body.dataset.size === 'sheet';

    // --------------------------------------------------------------- draft
    const items = () => draft.steps.flatMap((step) => step.items);
    function find(id){
      for (const [stepIndex, step] of draft.steps.entries()) {
        const index = step.items.findIndex((item) => item.id === id);
        if (index >= 0) return { step, stepIndex, index, item: step.items[index], path: `steps.${stepIndex}.items.${index}` };
      }
      return null;
    }
    const stepOf = (id) => { const index = draft.steps.findIndex((step) => step.id === id); return index < 0 ? null : { index, step: draft.steps[index], path: `steps.${index}` }; };
    /** A place as [what, id]: ['item', 'roof_type'], ['form', '']. */
    const parts = (place) => { const at = place.indexOf(':'); return at < 0 ? [place, ''] : [place.slice(0, at), place.slice(at + 1)]; };
    const selectedItem = () => { const [what, id] = parts(view.place); return what === 'item' ? find(id) : null; };
    const meta = (kind) => context.blocks.find((block) => block.kind === kind) || { label: kind, icon: 'fa-square' };
    const canPrice = () => context.capabilities?.instant_estimate === true;
    const single = (kind) => ['contact', 'appointment'].includes(kind);
    const stepName = (step, index) => clean(step.title) || T('fe_step', 'Step {n}', { n: index + 1 });
    const itemName = (item) => clean(item.kind === 'content' ? item.heading || item.body : item.label) || meta(item.kind).label;
    // What the server puts on the page for visitors (forms/service.ts withBrand), so a form is never drawn in anything else.
    const companyFont = () => [context.brand?.font, options.branding?.font].map(clean).find((value) => /^[A-Za-z0-9 ]+$/.test(value)) || 'Montserrat';
    const companyColor = () => [context.brand?.primary, options.branding?.primary].map(clean).find((value) => HEX.test(value)) || '';
    /** What is saved and drawn: the draft with the company's current brand applied wherever the form follows it. */
    function branded(){
      const next = clone(draft), style = next.presentation.style;
      if (style.use_company_colors && companyColor()) style.primary_color = companyColor();
      if (style.use_company_font !== false) style.font_family = companyFont();
      style.logo_url = style.logo_enabled ? clean(context.brand?.logo) || clean(options.branding?.logo) : '';
      return next;
    }

    // -------------------------------------------------------------- saving
    const saver = EF.saver({
      after: 700,
      async save(){
        const sent = JSON.stringify(draft);
        took(await api.update(orgId, form.id, { name, definition: branded(), expected_revision: form.revision }));
        // The server filled in what was left out: the draft is what is stored, so a change made elsewhere is told apart.
        if (JSON.stringify(draft) === sent) draft = clone(form.definition);
      },
      onState: () => tell()
    });
    function took(saved){
      form = { ...saved, submissions: form.submissions || saved.submissions };
      options.onForm?.(form);
      const paused = $('.ffe-paused');
      if (paused) paused.hidden = form.status !== 'paused';
    }
    const flush = async () => { await saver.flush(); return !saver.dirty; };
    const source = {
      get name(){ return name; },
      async rename(next){ name = clean(next); saver.touch(); await saver.flush(); if (saver.state === 'error') throw saver.error; },
      state(){
        const version = Number(form.published?.version) || 0;
        if (saver.state !== 'saved') return { id: saver.state, version, text: saver.error?.code === 'validation_error' ? T('fe_invalid', 'Something is empty or not valid') : saver.error?.message };
        return { id: form.published && !form.has_unpublished_changes ? 'published' : 'draft', version };
      },
      subscribe(listener){ listeners.add(listener); return () => listeners.delete(listener); },
      retry: () => saver.retry(),
      /** Someone else saved it too: take theirs (one undo brings this back), or save this over it. */
      async settle(mine){
        const fresh = await api.get(orgId, form.id);
        if (mine) { form = { ...form, revision: fresh.revision }; return saver.settle(true); }
        await saver.settle(false);
        replace(fresh);
      }
    };

    // ------------------------------------------------------------- history
    const mark = () => ({ definition: JSON.stringify(draft), page: view.page, place: view.place });
    /**
     * The one way the draft changes. Changes with the same `key` in a row are one undo (typing). `still`: the canvas
     * already shows it. `flip`: blocks glide to their new places.
     */
    function change(run, { key = '', still = false, flip = false } = {}){
      const before = mark();
      run(draft);
      if (JSON.stringify(draft) === before.definition) return false;
      const now = Date.now();
      if (!key || key !== history.key || now - history.at > 1500) history.undo.push(before);
      if (history.undo.length > 100) history.undo.shift();
      Object.assign(history, { redo: [], key, at: now });
      saver.touch();
      drawStrip();
      if (!still) paint({ flip });
      return true;
    }
    function travel(from, to){
      const entry = history[from].pop();
      if (!entry) return;
      history[to].push(mark());
      history.key = '';
      draft = JSON.parse(entry.definition);
      saver.touch();
      go(entry.page, entry.place, { keep: true, flip: true });
    }
    const undo = () => travel('undo', 'redo');
    const redo = () => travel('redo', 'undo');

    /** A draft saved elsewhere (the assistant, another person): one undo, shown where it changed. */
    function replace(fresh){
      const before = mark(), was = JSON.parse(before.definition);
      draft = clone(fresh.definition);
      name = fresh.name;
      took(fresh);
      tell();
      if (JSON.stringify(draft) === before.definition) return;
      // All the assistant saves for one request is one undo.
      const turn = window.FirstMateEditorFrame?.turn?.() || '';
      if (!turn || history.key !== turn) history.undo.push(before);
      Object.assign(history, { redo: [], key: turn });
      view.issues = [];
      const at = changedPlace(was, draft);
      go(at.page || view.page, at.place, { keep: true, flip: true });
      if (view.mode === 'edit') void settled.then(() => reveal(true)); else if (view.mode === 'try') void startTrying();
      drawTools();
    }
    function changedPlace(was, now){
      const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
      const known = new Map(was.steps.flatMap((step) => step.items).map((item) => [item.id, item]));
      for (const step of now.steps) for (const item of step.items) if (!same(known.get(item.id), item)) return { page: step.id, place: `item:${item.id}` };
      for (const step of now.steps) {
        const old = was.steps.find((entry) => entry.id === step.id);
        if (!old || old.title !== step.title || old.description !== step.description || old.items.length !== step.items.length || !same(old.visible_when, step.visible_when)) return { page: step.id, place: `step:${step.id}` };
      }
      if (now.calculation && !same(was.calculation, now.calculation)) return { page: DONE, place: 'prices' };
      if (!same(was.presentation.success, now.presentation.success)) return { page: DONE, place: 'done' };
      if (was.presentation.headline !== now.presentation.headline || was.presentation.subheadline !== now.presentation.subheadline) return { page: now.steps[0].id, place: 'intro' };
      return { place: 'form' };
    }
    async function sync(){
      await saver.flush();
      if (closed || saver.dirty) return;
      try {
        const fresh = await api.get(orgId, form.id);
        if (!closed && !saver.dirty && fresh.revision !== form.revision) replace(fresh);
      } catch (_) { /* the next turn or change reads it again */ }
    }

    // -------------------------------------------------------------- canvas
    const transport = {
      availability(item, date, address){
        const own = find(item.id)?.item || item, key = [own.preset_id, own.min_notice_hours, own.horizon_days, date, address].join('|');
        if (!own.preset_id) return Promise.resolve({ date, slots: [] });
        // Every drawing asks again: one answer serves every drawing of the same day.
        if (!times.has(key)) times.set(key, api.preview.availability(orgId, { item: { preset_id: own.preset_id, min_notice_hours: own.min_notice_hours, horizon_days: own.horizon_days }, date, address }).catch((error) => { times.delete(key); throw error; }));
        return times.get(key);
      },
      measure: (item, address) => api.preview.measurement(orgId, { source: item.source, address, tint: branded().presentation.style.primary_color }),
      submit: (payload) => api.preview.submit(orgId, { definition: branded(), answers: payload.answers, measurements: payload.measurements })
    };
    function sampleMeasurement(id){
      const fields = context.measurement_sources.find((entry) => entry.id === find(id)?.item.source)?.fields || [];
      const sample = (field, index) => field.type === 'number' ? `${(/sq/i.test(field.unit || '') ? 2400 : 24 - index * 6).toLocaleString()}${field.unit ? ` ${field.unit}` : ''}` : clean(field.values?.[0]) || '\u2013';
      return { address: '123 Main Street', formatted_address: '123 Main Street', measured: true, loading: false, preview: { image: SAMPLE_ROOF }, facts: fields.slice(0, 3).map((field, index) => ({ label: field.label, value: sample(field, index) })) };
    }
    /** The thank-you page as a visitor may get it: the price table worked out for a typical size, a time tomorrow. */
    function sampleResult(){
      const result = { success: draft.presentation.success }, calculation = draft.calculation;
      if (calculation?.mode === 'pricing') {
        const { quantity, options: choices, round_to, currency, disclaimer } = calculation.pricing;
        const size = quantity.param ? (Number(quantity.fallback) || 2000) * (1 + (Number(quantity.waste_percent) || 0) / 100) : 0;
        const round = (value) => Math.round(value / (round_to || 1)) * (round_to || 1);
        const priced = choices.map((option) => {
          const low = Math.max(option.minimum || 0, round((option.flat_low || 0) + size * (option.low_rate || 0)));
          return { ...option, low, high: Math.max(low, round((option.flat_high || 0) + size * (option.high_rate || 0))) };
        });
        result.estimate = { currency, options: priced, low: Math.min(...priced.map((option) => option.low)), high: Math.max(...priced.map((option) => option.high)), disclaimer,
          ...(quantity.param ? { quantity: { value: Math.round(size), unit: quantity.unit, label: quantity.label } } : {}) };
      } else if (calculation) result.estimate = { currency: clean(calculation.parameters?.currency) || 'USD', low: 8500, high: 11000 };
      if (items().some((item) => item.kind === 'appointment')) {
        const day = new Date(Date.now() + 86400000);
        day.setHours(10, 0, 0, 0);
        result.appointment = { status: 'booked', label: day.toLocaleString(root.PlatformLanguage?.formatLocale?.(), { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }) };
      }
      return result;
    }
    const formRoot = () => $('[data-form]')?.shadowRoot || null;
    const wrapEl = () => formRoot()?.querySelector('.ff') || null;
    const itemEls = (step) => [...(wrapEl()?.querySelectorAll(step ? `[data-step="${CSS.escape(step)}"]>[data-item]` : '[data-item]') || [])];

    async function startCanvas(){
      const target = $('[data-form]');
      try { await ensureRuntime(); }
      catch (error) { target.innerHTML = `<div class="ffe-error">${esc(error.message)}</div>`; return; }
      if (closed || !target.isConnected) return;
      canvas = root.FirstMateForms.render({ definition: branded(), name, target, transport, asFlow: context.plays_as_flows === true, edit: { painted, measurement: sampleMeasurement } });
      await canvas.ready;
      if (closed || !target.isConnected) return;
      const style = doc.createElement('style');
      style.textContent = CANVAS_CSS;
      target.shadowRoot.append(style);
      const wrap = wrapEl();
      wrap.addEventListener('click', onCanvasClick, true);
      wrap.addEventListener('pointerdown', onCanvasDown);
      // On a phone words are typed in the tray, where the keyboard does not cover them.
      wrap.addEventListener('mousedown', (event) => { if (isSheet()) event.preventDefault(); });
      wrap.addEventListener('pointermove', (event) => { if (event.pointerType === 'mouse' && !drag) hover(placeOf(event.target)); });
      wrap.addEventListener('pointerleave', () => hover(''));
      wrap.addEventListener('focusin', (event) => { if (event.target.dataset?.word && !drag) { const place = placeOf(event.target); if (place !== view.place) select(place); } });
      // Words left empty go from the form, or come back where they cannot be.
      wrap.addEventListener('focusout', (event) => { const path = event.target.dataset?.word; if (path && clean(event.target.textContent) !== clean(getPath(draft, path)) || path && !clean(event.target.textContent)) repaint(); });
      wrap.addEventListener('input', onWord);
      wrap.addEventListener('keydown', onWordKey);
      wrap.addEventListener('paste', (event) => { event.preventDefault(); doc.execCommand('insertText', false, event.clipboardData.getData('text/plain')); });
      new ResizeObserver(() => drawOver()).observe(wrap);
      // Words measured before the form's font arrived are measured again.
      doc.fonts?.addEventListener?.('loadingdone', drawOver);
      paint({ still: false });
    }
    function paint({ flip = false, still = true } = {}){
      if (!canvas?.draw || !ui || view.mode !== 'edit') return;
      const target = $('[data-form]'), before = flip && !calm() ? new Map(itemEls().map((el) => [el.dataset.item, el.getBoundingClientRect().top])) : null;
      // The time picker arrives a moment after the words around it: the page keeps its height until then, so nothing jumps.
      target.style.minHeight = `${target.offsetHeight}px`;
      clearTimeout(paint.timer);
      paint.timer = setTimeout(() => { target.style.minHeight = ''; }, 500);
      target.toggleAttribute('data-still', still);
      canvas.draw(branded(), name, { step: view.page, result: view.page === DONE ? sampleResult() : null });
      if (before) settled = Promise.all(itemEls().map((el) => {
        const was = before.get(el.dataset.item), by = was === undefined ? 0 : was - el.getBoundingClientRect().top;
        return was === undefined ? el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: 'ease-out' }).finished
          : Math.abs(by) > 1 ? el.animate([{ transform: `translateY(${by}px)` }, { transform: 'none' }], { duration: 260, easing: EASE }).finished : null;
        // Measured on the way, a block is not where it ends up.
      })).catch(() => {}).then(drawOver);
    }
    let frame = 0, settled = Promise.resolve();
    const repaint = () => { frame ||= requestAnimationFrame(() => { frame = 0; if (!closed) paint(); }); };

    /** The runtime drew: its words can be typed in, its buttons are only looked at. */
    function painted(wrap){
      const word = (el, path) => {
        if (!el) return;
        el.dataset.word = path;
        el.setAttribute('contenteditable', 'plaintext-only');
        if (el.contentEditable !== 'plaintext-only') el.setAttribute('contenteditable', 'true');
        el.setAttribute('spellcheck', 'false');
        el.tabIndex = -1;
      };
      // Only a label's own text is typed in, not the "Optional" beside it.
      const labelText = (label) => {
        const text = label?.firstChild;
        if (text?.nodeType !== 3) return null;
        const span = doc.createElement('span');
        text.replaceWith(span);
        span.append(text);
        return span;
      };
      for (const button of wrap.querySelectorAll('.ff-foot button')) {
        // Typing in a real button presses it.
        const span = doc.createElement('span');
        for (const { name: key, value } of button.attributes) if (!['type', 'disabled'].includes(key)) span.setAttribute(key, value);
        span.textContent = button.textContent;
        const index = draft.steps.findIndex((step) => step.id === view.page), last = draft.presentation.layout === 'page' || index === draft.steps.length - 1;
        word(span, `presentation.${button.hasAttribute('data-back') ? 'back_label' : last ? 'submit_label' : index <= 0 && draft.presentation.start_label ? 'start_label' : 'next_label'}`);
        button.replaceWith(span);
      }
      for (const control of wrap.querySelectorAll('input,select,textarea,button,a')) control.tabIndex = -1;
      word(wrap.querySelector('.ff-head h2'), 'presentation.headline');
      word(wrap.querySelector('.ff-head .ff-sub'), 'presentation.subheadline');
      word(wrap.querySelector('.ff-fine'), 'presentation.fine_print');
      for (const section of wrap.querySelectorAll('[data-step]')) {
        const at = stepOf(section.dataset.step);
        if (!at) continue;
        section.toggleAttribute('data-empty', !at.step.items.length);
        word(section.querySelector('.ff-step-head h3'), `${at.path}.title`);
        word(section.querySelector('.ff-step-head .ff-sub'), `${at.path}.description`);
      }
      for (const el of wrap.querySelectorAll('[data-item]')) {
        const at = find(el.dataset.item);
        if (!at || at.item.kind === 'contact') continue;
        if (at.item.kind === 'content') { word(el.querySelector('h3'), `${at.path}.heading`); word(el.querySelector('p'), `${at.path}.body`); continue; }
        if (at.item.kind === 'consent') { word(el.querySelector('.ff-consent>span'), `${at.path}.label`); continue; }
        word(labelText(el.querySelector(':scope>.ff-label')), `${at.path}.label`);
        word(el.querySelector(':scope>.ff-help'), `${at.path}.description`);
        if (at.item.kind === 'select' || at.item.kind === 'multi_select') el.querySelectorAll('.ff-choice').forEach((choice, index) => {
          word(choice.querySelector('b'), `${at.path}.options.${index}.label`);
          word(choice.querySelector('small'), `${at.path}.options.${index}.description`);
        });
      }
      const done = wrap.querySelector('.ff-done');
      if (done) {
        word(done.querySelector('h2'), 'presentation.success.title');
        word(done.querySelector(':scope>p:not(.ff-sub,.ff-note)'), 'presentation.success.body');
        word(done.querySelector('.ff-cta'), 'presentation.success.cta_label');
        if (draft.calculation?.mode === 'pricing') {
          word(done.querySelector('.ff-note'), 'calculation.pricing.disclaimer');
          done.querySelectorAll('.ff-option').forEach((option, index) => {
            word(option.querySelector('b'), `calculation.pricing.options.${index}.label`);
            word(option.querySelector('small'), `calculation.pricing.options.${index}.description`);
          });
        }
      }
      drawOver();
    }

    function placeOf(target){
      const item = target.closest?.('[data-item]');
      if (item) return `item:${item.dataset.item}`;
      if (target.closest('.ff-head')) return 'intro';
      if (target.closest('.ff-step-head')) return `step:${target.closest('[data-step]').dataset.step}`;
      if (target.closest('.ff-foot span,.ff-fine')) return 'buttons';
      if (target.closest('.ff-done')) {
        if (draft.calculation && target.closest('.ff-range,.ff-options,.ff-done>.ff-sub,.ff-note')) return 'prices';
        if (target.closest('h2,p,.ff-cta,.ff-check,.ff-when')) return 'done';
      }
      return 'form';
    }
    /** The elements a place stands for on the page shown. */
    function placeEls(place){
      const [what, id] = parts(place);
      const selector = {
        item: () => `[data-item="${CSS.escape(id)}"]`, step: () => `[data-step="${CSS.escape(id)}"] .ff-step-head`,
        intro: () => '.ff-head', buttons: () => '.ff-foot>*,.ff-fine', prices: () => '.ff-range,.ff-options,.ff-done>.ff-sub',
        done: () => '.ff-done>*'
      }[what]?.();
      return selector ? [...(wrapEl()?.querySelectorAll(selector) || [])] : [];
    }
    function boxOf(els, pad = 7){
      const page = $('.ffe-page')?.getBoundingClientRect(), rects = els.map((el) => el.getBoundingClientRect()).filter((rect) => rect.width || rect.height);
      if (!page || !rects.length) return null;
      const left = Math.min(...rects.map((r) => r.left)), top = Math.min(...rects.map((r) => r.top)), right = Math.max(...rects.map((r) => r.right)), bottom = Math.max(...rects.map((r) => r.bottom));
      return { left: left - page.left - pad, top: top - page.top - pad, width: right - left + pad * 2, height: bottom - top + pad * 2 };
    }
    const lay = (el, box) => { el.hidden = !box; if (box) Object.assign(el.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` }); };
    function hover(place){
      hovered = place;
      const el = $('.ffe-box.is-hover');
      if (el) lay(el, place && place !== view.place ? boxOf(placeEls(place)) : null);
    }

    /** What lies over the form: the frame of what is selected, "+" between blocks, and marks on what has rules. */
    function drawOver(){
      const over = $('.ffe-over');
      if (!over || drag || view.mode !== 'edit') return;
      const box = boxOf(placeEls(view.place)), on = over.querySelector('.ffe-box.is-on'), at = selectedItem();
      lay(on, box);
      hover(hovered);
      const acts = !at || !box ? '' : [
        ['grip', 'fa-grip-vertical', T('fe_drag', 'Drag to move'), false, ' is-grip'], ['up', 'fa-arrow-up', T('fe_up', 'Move up'), !at.stepIndex && !at.index],
        ['down', 'fa-arrow-down', T('fe_down', 'Move down'), at.stepIndex === draft.steps.length - 1 && at.index === at.step.items.length - 1],
        ['copy', 'fa-copy', T('fe_duplicate', 'Duplicate'), single(at.item.kind) || at.step.items.length >= LIMITS.items], ['trash', 'fa-trash', T('fe_delete', 'Delete'), false, ' is-danger']
      // Over the form the sheet's own head has these two.
      ].filter(([act]) => !isSheet() || !['copy', 'trash'].includes(act)).map(([act, icon, label, off, tone = '']) => small(`item-${act}`, icon, label, off ? 'disabled' : '', tone)).join('');
      drawHtml(on.querySelector('.ffe-acts'), acts);

      const page = $('.ffe-page').getBoundingClientRect(), bad = new Set(view.issues.map((issue) => issue.item_id).filter(Boolean)), extras = [];
      const px = (value) => `${Math.round(value)}px`;
      const plus = (step, index, style, tone = '') => {
        const adding = view.adding?.step === step && view.adding.index === index;
        extras.push(`<div class="ffe-gap${tone}${page.width < 560 ? ' is-narrow' : ''}${adding ? ' is-on' : ''}" style="${style}" data-act="add" data-step="${esc(step)}" data-index="${index}"><button type="button" class="ffe-plus" title="${esc(T('fe_add', 'Add'))}" aria-label="${esc(T('fe_add', 'Add'))}"><i class="fas fa-plus" aria-hidden="true"></i></button></div>`);
      };
      for (const section of wrapEl()?.querySelectorAll('[data-step]') || []) {
        const id = section.dataset.step, area = section.getBoundingClientRect(), els = itemEls(id), across = `left:${px(area.left - page.left)};width:${px(area.width)};`;
        if (!els.length) {
          const head = section.querySelector('.ff-step-head')?.getBoundingClientRect(), top = head ? head.bottom + 14 : area.top;
          plus(id, 0, `${across}top:${px(top - page.top)};height:${px(Math.max(80, area.bottom - top))}`, ' is-empty');
          continue;
        }
        const rects = els.map((el) => el.getBoundingClientRect());
        els.forEach((el, index) => {
          const rect = rects[index], before = rects[index - 1]?.bottom ?? rect.top - 22, item = find(el.dataset.item)?.item;
          plus(id, index, `${across}top:${px((before + rect.top) / 2 - page.top - 12)}`);
          // What is selected has its rules in the tray.
          const marks = item?.id === at?.item.id ? [] : [...(bad.has(item?.id) ? [['is-bad', 'fa-exclamation', T('fe_needs', 'Needs attention')]] : []), ...(item?.visible_when?.length ? [['', 'fa-code-branch', ruleWords(item.visible_when)]] : [])];
          marks.forEach(([tone, icon, label], n) => extras.push(`<button type="button" class="ffe-mark ${tone}" style="left:${px(rect.right - page.left - 22 - n * 26)};top:${px(rect.top - page.top - 2)}" data-act="mark" data-id="${esc(item.id)}" title="${esc(label)}" aria-label="${esc(label)}"><i class="fas ${icon}" aria-hidden="true"></i></button>`));
        });
        if (els.length < LIMITS.items) plus(id, els.length, `${across}top:${px(rects.at(-1).bottom - page.top + 2)}`, ' is-last');
      }
      const done = wrapEl()?.querySelector('.ff-done');
      if (done && wordTiles().length) { const area = done.getBoundingClientRect(); plus(DONE, 0, `left:${px(area.left - page.left + 24)};width:${px(area.width - 48)};top:${px(area.bottom - page.top - 34)}`, ' is-last'); }
      drawHtml(over.querySelector('[data-extras]'), extras.join(''));
    }
    /** Writes markup only when it changed, so a press on what is there is never lost to a drawing. */
    function drawHtml(el, html){
      if (el.drawnAs === html) return;
      el.drawnAs = html;
      el.innerHTML = html;
    }
    /** Scrolls what is selected into the part of the page the tray leaves free; `glow` lights it once. */
    function reveal(glow = false){
      const scroll = $('.ffe-scroll'), els = placeEls(view.place);
      if (!scroll) return;
      if (els[0]) {
        const area = scroll.getBoundingClientRect(), rect = els[0].getBoundingClientRect(), covered = isSheet() && view.tray === 'open' ? $('.ffe-tray').offsetHeight : 0;
        const top = area.top + (isSheet() ? 48 : 36), bottom = area.bottom - covered - 24;
        const by = rect.top < top || rect.height > bottom - top ? rect.top - top : rect.bottom > bottom ? rect.bottom - bottom : 0;
        if (Math.abs(by) > 2) scroll.scrollBy({ top: by, behavior: calm() ? 'auto' : 'smooth' });
      }
      if (!glow) return;
      const box = boxOf(els.length ? els : [wrapEl()].filter(Boolean));
      if (!box) return;
      const light = doc.createElement('div');
      light.className = 'ffe-box is-glow';
      lay(light, box);
      $('.ffe-over').append(light);
      setTimeout(() => light.remove(), 1600);
    }

    // ----------------------------------------------------------- selection
    function select(place, { add = null } = {}){
      const [what, id] = parts(place);
      if ((what === 'item' && !find(id)) || (what === 'step' && !stepOf(id)) || (what === 'prices' && !draft.calculation)) place = 'form';
      view.adding = add;
      view.place = place;
      setTray('open');
      drawStrip();
      drawTray(true);
      drawOver();
    }
    /** Another page of the form, with something on it selected. `keep`: the tray stays as it is, open or closed. */
    function go(page, place, { keep = false, flip = false } = {}){
      const known = page === DONE || stepOf(page) ? page : draft.steps[0].id, moved = known !== view.page, tray = view.tray;
      view.page = known;
      select(place || (known === DONE ? 'done' : `step:${known}`));
      if (keep) setTray(tray);
      paint({ flip: flip && !moved, still: !moved });
      if (!moved) return;
      const section = draft.presentation.layout === 'page' && known !== DONE ? wrapEl()?.querySelector(`[data-step="${CSS.escape(known)}"]`) : null;
      if (section) section.scrollIntoView({ block: 'start', behavior: calm() ? 'auto' : 'smooth' });
      else $('.ffe-scroll')?.scrollTo({ top: 0 });
    }
    /** Goes to a place wherever it is on the form. */
    function show(place){
      const [what, id] = parts(clean(place));
      if (what === 'try' || what === 'submissions') { setMode(what); return; }
      setMode('edit');
      const page = { item: () => find(id)?.step.id, step: () => stepOf(id) && id, done: () => DONE, prices: () => DONE, intro: () => draft.steps[0].id, buttons: () => draft.steps.at(-1).id }[what]?.();
      if (page) go(page, what === 'prices' && !draft.calculation ? 'done' : place); else select(PLACES[what] && !id && what !== 'item' && what !== 'step' ? what : 'form');
      requestAnimationFrame(() => reveal());
    }
    function setTray(next){
      if (!ui) return;
      view.tray = next;
      ui.body.dataset.tray = next;
      if (next === 'closed') view.adding = null;
      drawTools();
    }

    function onCanvasClick(event){
      event.preventDefault();
      event.stopPropagation();
      if (drag) return;
      const place = placeOf(event.target);
      // Beside a question's words is the question too: the caret goes to their end.
      const word = event.target.closest('[data-word]') || (event.target.matches('.ff-label') && event.target.querySelector('[data-word]'));
      if (!word || isSheet()) $('.ffe-scroll').focus({ preventScroll: true });
      else if (word !== event.target.closest('[data-word]')) { word.focus({ preventScroll: true }); const caret = root.getSelection(); caret?.selectAllChildren(word); caret?.collapseToEnd(); }
      if (place !== view.place || view.adding || view.tray !== 'open') select(place);
      // The sheet covers the lower half: what was tapped stays in sight.
      if (isSheet()) requestAnimationFrame(() => reveal());
    }
    function onCanvasDown(event){
      if (event.pointerType !== 'mouse' || event.button || formRoot().activeElement?.contains(event.target)) return;
      const el = event.target.closest('[data-item]');
      if (el) armDrag(event, el.dataset.item);
    }
    function onWord(event){
      const path = event.target.dataset?.word;
      if (!path) return;
      const text = event.target.innerText.replace(/\u00a0/g, ' ');
      put(path, /\.body$/.test(path) ? text.replace(/\n$/, '') : text.replace(/\s*\n\s*/g, ' '), { still: true });
      const twin = $(`.ffe-fields [data-path="${CSS.escape(path)}"]`);
      if (twin) twin.value = getPath(draft, path) ?? '';
      drawTrayName();
      drawOver();
    }
    function onWordKey(event){
      const path = event.target.dataset?.word;
      if (!path || event.key !== 'Enter' || /\.body$/.test(path)) return;
      event.preventDefault();
      event.stopPropagation();
      event.target.blur();
      $('.ffe-scroll').focus({ preventScroll: true });
    }

    // ---------------------------------------------------------------- drag
    /** The places a block can be put on the page shown. */
    function slots(except){
      return [...(wrapEl()?.querySelectorAll('[data-step]') || [])].flatMap((section) => {
        const step = section.dataset.step, area = section.getBoundingClientRect(), rects = itemEls(step).filter((el) => el.dataset.item !== except).map((el) => el.getBoundingClientRect());
        if (!rects.length) return [{ step, index: 0, y: area.top + area.height / 2, area }];
        return [...rects.map((rect, index) => ({ step, index, area, y: index ? (rects[index - 1].bottom + rect.top) / 2 : rect.top - 10 })), { step, index: rects.length, area, y: rects.at(-1).bottom + 10 }];
      });
    }
    /** A press on a block that may become a drag: over the page's blocks, or onto another step in the strip. */
    function armDrag(event, id){
      const start = { x: event.clientX, y: event.clientY }, scroll = $('.ffe-scroll'), line = $('.ffe-drop'), chips = () => ui.body.querySelectorAll('.ffe-chip');
      let spots = [], scrolled = 0, timer = 0, last = event;
      const lift = () => {
        const el = itemEls().find((entry) => entry.dataset.item === id);
        if (!el) return false;
        // The keys (undo, the arrows) belong to the form after a drag too.
        $('.ffe-scroll').focus({ preventScroll: true });
        root.getSelection()?.removeAllRanges();
        spots = slots(id);
        scrolled = scroll.scrollTop;
        drag = { el, spot: null, chip: null };
        el.dataset.lift = '';
        $('[data-form]').dataset.drag = '';
        ui.body.dataset.drag = '';
        timer = setInterval(() => {
          const area = scroll.getBoundingClientRect(), by = last.clientY < area.top + 44 && last.clientY > area.top - 6 ? -9 : last.clientY > area.bottom - 44 ? 9 : 0;
          if (by) { scroll.scrollTop += by; follow(); }
        }, 16);
        return true;
      };
      const follow = () => {
        const gone = scroll.scrollTop - scrolled, { clientX: x, clientY: y } = last;
        drag.el.style.transform = `translate(${x - start.x}px,${y - start.y + gone}px)`;
        const chip = doc.elementFromPoint(x, y)?.closest?.('.ffe-chip[data-page]');
        drag.chip = chip && chip.dataset.page !== DONE ? chip : null;
        for (const el of chips()) el.classList.toggle('is-target', el === drag.chip);
        const away = (spot) => Math.abs(spot.y - gone - y);
        drag.spot = drag.chip ? null : spots.reduce((best, spot) => !best || away(spot) < away(best) ? spot : best, null);
        const page = $('.ffe-page').getBoundingClientRect();
        line.hidden = !drag.spot;
        if (drag.spot) Object.assign(line.style, { left: `${drag.spot.area.left - page.left}px`, width: `${drag.spot.area.width}px`, top: `${drag.spot.y - gone - page.top}px` });
      };
      const move = (at) => {
        last = at;
        if (!drag && (Math.hypot(at.clientX - start.x, at.clientY - start.y) < 6 || !lift())) return;
        at.preventDefault();
        follow();
      };
      const end = (at) => {
        root.removeEventListener('pointermove', move); root.removeEventListener('pointerup', end); root.removeEventListener('pointercancel', end); root.removeEventListener('keydown', key, true);
        clearInterval(timer);
        if (!drag || !ui) return;
        const { el, spot, chip } = drag, from = el.getBoundingClientRect(), dropped = at.type === 'pointerup';
        el.style.transform = '';
        delete el.dataset.lift; delete $('[data-form]').dataset.drag; delete ui.body.dataset.drag;
        line.hidden = true;
        for (const entry of chips()) entry.classList.remove('is-target');
        view.place = `item:${id}`;
        if (dropped && chip) { if (moveItem(id, chip.dataset.page, Infinity)) go(chip.dataset.page, `item:${id}`); }
        else {
          if (dropped && spot) moveItem(id, spot.step, spot.index);
          const landed = itemEls().find((entry) => entry.dataset.item === id), rect = landed?.getBoundingClientRect();
          if (landed && !calm()) landed.animate([{ transform: `translate(${from.left - rect.left}px,${from.top - rect.top}px)` }, { transform: 'none' }], { duration: 220, easing: EASE });
        }
        // The click that ends the drag must not select what lies under it.
        setTimeout(() => { drag = null; if (ui) select(`item:${id}`); }, 0);
      };
      const key = (press) => { if (press.key === 'Escape' && drag) { press.preventDefault(); press.stopPropagation(); end({ type: 'cancel' }); } };
      root.addEventListener('pointermove', move, { passive: false }); root.addEventListener('pointerup', end); root.addEventListener('pointercancel', end); root.addEventListener('keydown', key, true);
    }

    // -------------------------------------------------------------- blocks
    /** Puts a block at `index` among the other blocks of a step. */
    function moveItem(id, step, index){
      return change((now) => {
        const at = find(id), to = now.steps.find((entry) => entry.id === step);
        if (!at || !to || (to !== at.step && to.items.length >= LIMITS.items)) return;
        const [item] = at.step.items.splice(at.index, 1);
        to.items.splice(Math.min(index, to.items.length), 0, item);
      }, { flip: true });
    }
    function nudge(by){
      const at = selectedItem();
      if (!at) return;
      const index = at.index + by, step = index < 0 ? draft.steps[at.stepIndex - 1] : index >= at.step.items.length ? draft.steps[at.stepIndex + 1] : at.step;
      if (!step || !moveItem(at.item.id, step.id, step === at.step ? index : by < 0 ? Infinity : 0)) return;
      if (step !== at.step) go(step.id, view.place); else drawTray();
      requestAnimationFrame(() => reveal());
    }
    function freshKey(wanted, used = items().map((item) => item.param)){
      let key = wanted;
      for (let index = 2; used.includes(key); index += 1) key = `${wanted.replace(/_\d+$/, '')}_${index}`;
      return key;
    }
    const freshId = (wanted, kind) => find(wanted) ? uid(kind) : wanted;
    const newOption = (n) => ({ value: `option_${n}`, label: T('fe_option', 'Option {n}', { n }), description: '', image_url: '' });
    function newItem(kind){
      const param = freshKey({ contact: 'contact', address: 'address', appointment: 'appointment', property_measurement: 'measurement', consent: 'consent', paragraph: 'message' }[kind] || 'question');
      const id = freshId(param, kind);
      const item = { id, kind, description: '', placeholder: '', options: [], visible_when: [], maps_to: '', min_notice_hours: 2, horizon_days: 45,
        fields: { name: { enabled: true, required: true }, email: { enabled: true, required: false }, phone: { enabled: true, required: true } },
        label: { contact: '', content: '', consent: T('fe_consent_label', 'I agree to be contacted about my request.'), appointment: T('fe_booking_label', 'Choose a day and time'), address: T('fe_address_label', 'Address'), property_measurement: T('fe_measure_label', 'Measurements') }[kind] ?? T('fe_question_label', 'New question'),
        required: kind === 'appointment' || kind === 'consent' };
      if (meta(kind).writes) { item.param = param; if (QUESTIONS.includes(kind)) autoKeys.add(id); }
      if (kind === 'select' || kind === 'multi_select') item.options = [newOption(1), newOption(2)];
      if (kind === 'appointment') item.preset_id = context.appointment_types.find((type) => type.bookable_online)?.id || '';
      if (kind === 'property_measurement') { item.source = context.measurement_sources[0]?.id || ''; item.address_param = items().find((entry) => entry.kind === 'address')?.param; }
      if (kind === 'content') Object.assign(item, { heading: T('fe_heading', 'Heading'), body: '', image_url: '' });
      return item;
    }
    function addItem(kind){
      const at = view.adding || { step: view.page, index: Infinity }, step = stepOf(at.step)?.step;
      if (!step || step.items.length >= LIMITS.items) return;
      const item = newItem(kind);
      change(() => { step.items.splice(Math.min(at.index, step.items.length), 0, item); }, { flip: true });
      select(`item:${item.id}`);
      reveal();
      // A new question is named first: its words are ready to be typed over.
      const words = isSheet() ? null : placeEls(view.place)[0]?.querySelector('[data-word]');
      if (!words) return;
      words.focus({ preventScroll: true });
      const range = doc.createRange(), picked = root.getSelection();
      range.selectNodeContents(words);
      picked.removeAllRanges(); picked.addRange(range);
    }
    function copyItem(){
      const at = selectedItem();
      if (!at) return;
      const copy = clone(at.item);
      if (copy.param) copy.param = freshKey(copy.param);
      copy.id = freshId(copy.param || uid(copy.kind), copy.kind);
      change(() => { at.step.items.splice(at.index + 1, 0, copy); }, { flip: true });
      select(`item:${copy.id}`);
      reveal();
    }
    function removeItem(){
      const at = selectedItem();
      if (!at) return;
      const next = at.step.items[at.index + 1] || at.step.items[at.index - 1];
      change(() => { at.step.items.splice(at.index, 1); }, { flip: true });
      select(next ? `item:${next.id}` : `step:${at.step.id}`);
    }

    // --------------------------------------------------------------- steps
    function addStep(){
      if (draft.steps.length >= LIMITS.steps) return;
      const step = { id: uid('step'), title: '', description: '', visible_when: [], items: [] };
      change((now) => { now.steps.push(step); }, { still: true });
      go(step.id);
      select(`step:${step.id}`, { add: { step: step.id, index: 0 } });
    }
    function copyStep(id){
      const at = stepOf(id);
      if (!at || draft.steps.length >= LIMITS.steps) return;
      const copy = { ...clone(at.step), id: uid('step'), items: [] };
      for (const item of clone(at.step.items).filter((entry) => !single(entry.kind))) {
        copy.items.push({ ...item, id: uid(item.kind), ...(item.param ? { param: freshKey(item.param, [...items(), ...copy.items].map((entry) => entry.param)) } : {}) });
      }
      change((now) => { now.steps.splice(at.index + 1, 0, copy); }, { still: true });
      go(copy.id);
    }
    function removeStep(id){
      const at = stepOf(id);
      if (!at || draft.steps.length === 1) return;
      const next = draft.steps[at.index + 1] || draft.steps[at.index - 1];
      // Undo brings it back, so nothing is asked.
      change((now) => { now.steps.splice(at.index, 1); }, { still: true });
      go(next.id);
    }

    /** Words and parts that are there once, offered by "+" while they are missing. */
    function wordTiles(){
      const { presentation, calculation } = draft, at = stepOf(view.page), onePage = presentation.layout === 'page';
      const words = (id, icon, label, place, run) => ({ id, icon, label, run(){ change(run); select(place); reveal(true); } });
      const price = !calculation && canPrice() ? [{ id: 'price', icon: 'fa-calculator', label: T('fe_estimate', 'Price estimate'), run: addPrices }] : [];
      if (view.page === DONE) return [...price,
        ...(presentation.success.body ? [] : [words('body', 'fa-align-left', T('fe_message', 'Message'), 'done', (now) => { now.presentation.success.body = T('fe_message_text', 'We will be in touch shortly.'); })]),
        ...(presentation.success.cta_label && /^https:\/\//i.test(presentation.success.cta_url) ? [] : [words('cta', 'fa-hand-pointer', T('fe_button', 'Button'), 'done', (now) => { Object.assign(now.presentation.success, { cta_label: presentation.success.cta_label || T('fe_cta_text', 'Visit our website'), cta_url: 'https://' }); })])];
      return [
        ...(presentation.headline || (at?.index && !onePage) ? [] : [words('headline', 'fa-heading', T('fe_form_title', 'Form title'), 'intro', (now) => { now.presentation.headline = name; })]),
        ...(!at || at.step.title || (onePage && draft.steps.length < 2) ? [] : [words('title', 'fa-text-height', T('fe_step_title', 'Step title'), `step:${at.step.id}`, (now) => { now.steps[at.index].title = T('fe_step', 'Step {n}', { n: at.index + 1 }); })]),
        ...(presentation.fine_print || (at && at.index < draft.steps.length - 1 && !onePage) ? [] : [words('fine', 'fa-asterisk', T('fe_fine_print', 'Fine print'), 'buttons', (now) => { now.presentation.fine_print = T('fe_fine_print', 'Fine print'); })]),
        ...price
      ];
    }
    /** What the size is called beside the price: the answer's own words, unless they ask something. */
    const sizeName = (from) => from && !/\?\s*$/.test(from.name) ? from.name : T('fe_size', 'Size');
    const newPrice = (label) => ({ id: uid('option'), label, description: '', low_rate: 0, high_rate: 0, flat_low: 0, flat_high: 0, minimum: 0, visible_when: [] });
    function addPrices(){
      const size = sources().find((entry) => entry.kind === 'number');
      change((now) => { now.calculation = { mode: 'pricing', pricing: { currency: 'USD', quantity: { param: size?.param || '', label: sizeName(size), unit: size?.unit || '', fallback: 0, waste_percent: 0 }, options: [newPrice(T('fe_standard', 'Standard'))], adjustments: [], round_to: 50, disclaimer: T('fe_disclaimer', 'This is a preliminary estimate. Final pricing is confirmed after we review the details with you.') } }; }, { still: true });
      groups.add('price:0');
      go(DONE, 'prices');
      requestAnimationFrame(() => reveal(true));
    }

    // --------------------------------------------------------------- rules
    /** Answers a rule or a price can go by: the questions before a block or step (all without one), and what was measured. */
    function sources(before = ''){
      const list = [];
      for (const step of draft.steps) {
        if (step.id === before) return list;
        for (const item of step.items) {
          if (item.id === before) return list;
          if (!item.param) continue;
          if (QUESTIONS.includes(item.kind)) list.push({ param: item.param, name: itemName(item), label: itemName(item), kind: item.kind, options: item.options || [], unit: item.unit });
          if (item.kind === 'property_measurement') for (const field of context.measurement_sources.find((entry) => entry.id === item.source)?.fields || []) {
            list.push({ param: `${item.param}.${field.key}`, name: field.label, label: T('fe_measured', '{label} (measured)', { label: field.label }), kind: field.type === 'number' ? 'number' : 'select', options: (field.values || []).map((entry) => ({ value: entry, label: entry })), unit: field.unit });
          }
        }
      }
      return list;
    }
    const is = () => ['eq', T('fe_op_is', 'is')], answered = () => [['answered', T('fe_op_answered', 'is answered')], ['empty', T('fe_op_empty', 'is empty')]];
    function opsOf(kind){
      if (kind === 'boolean') return [['answered', T('fe_op_yes', 'is yes')], ['empty', T('fe_op_no', 'is not yes')]];
      if (kind === 'number') return [is(), ['gt', T('fe_op_gt', 'is more than')], ['gte', T('fe_op_gte', 'is at least')], ['lt', T('fe_op_lt', 'is less than')], ['lte', T('fe_op_lte', 'is at most')], ...answered()];
      return [is(), ['neq', T('fe_op_not', 'is not')], ['in', T('fe_op_in', 'is any of')], ...answered()];
    }
    /** Every operator a rule may have been given, whatever it asks about. */
    const opWords = (op, kind) => [...opsOf(kind), ...opsOf('text'), ...opsOf('number')].find(([id]) => id === op) || [op, op];
    const blankRule = (from) => ({ param: from.param, op: from.kind === 'boolean' ? 'answered' : from.kind === 'number' ? 'gte' : 'eq', ...(from.kind === 'boolean' ? {} : { value: from.options?.length ? from.options[0].value : from.kind === 'number' ? 0 : '' }) });
    /** Rules in words, as a mark or a group's line says them. */
    function ruleWords(list){
      const known = sources();
      return list.map((rule) => {
        const from = known.find((entry) => entry.param === rule.param);
        const said = ['answered', 'empty'].includes(rule.op) ? '' : [rule.value].flat().filter((entry) => entry !== undefined && entry !== '').map((entry) => from?.options?.find((option) => String(option.value) === String(entry))?.label ?? entry).join(', ');
        return [from?.label || rule.param, opWords(rule.op, from?.kind)[1], said].filter(Boolean).join(' ');
      }).join(' \u00b7 ');
    }

    // -------------------------------------------------------------- fields
    const value = (path) => getPath(draft, path) ?? '';
    const field = (label, control) => `<label class="ffe-f"><span>${esc(label)}</span>${control}</label>`;
    const fieldset = (label, control) => `<div class="ffe-f" role="group" aria-label="${esc(label)}"><span>${esc(label)}</span>${control}</div>`;
    const input = (path, attrs = '') => `<input class="ffe-in" data-path="${path}" value="${esc(value(path))}" ${attrs}>`;
    const number = (path, attrs = '') => `<input class="ffe-in" type="number" inputmode="decimal" data-path="${path}" data-type="number" value="${esc(value(path))}" ${attrs}>`;
    const area = (path, attrs = '') => `<textarea class="ffe-in" rows="1" data-path="${path}" ${attrs}>${esc(value(path))}</textarea>`;
    const toggle = (path, label, redraw = false, tone = '') => `<label class="ffe-sw${tone}"><span>${esc(label)}</span><input type="checkbox" role="switch" data-path="${path}" data-type="bool"${redraw ? ' data-redraw' : ''}${value(path) ? ' checked' : ''}></label>`;
    const optionList = (list, now) => list.map(([id, label, off]) => `<option value="${esc(id)}"${String(now) === String(id) ? ' selected' : ''}${off ? ' disabled' : ''}>${esc(label)}</option>`).join('');
    const choose = (path, list, attrs = '') => `<select class="ffe-sel" data-path="${path}" ${attrs}>${optionList(list, value(path))}</select>`;
    const segments = (path, list) => `<div class="ffe-seg">${list.map(([id, label]) => `<button type="button" data-act="set" data-to="${path}" data-value="${esc(id)}" aria-pressed="${(value(path) || list[0][0]) === id}">${esc(label)}</button>`).join('')}</div>`;
    const button = (act, icon, label, attrs = '', tone = ' is-quiet') => `<button type="button" class="ffe-btn${tone}" data-act="${act}" ${attrs}><i class="fas ${icon}" aria-hidden="true"></i>${esc(label)}</button>`;
    const small = (act, icon, label, attrs = '', tone = '') => `<button type="button" class="ffe-ib${tone}" data-act="${act}" title="${esc(label)}" aria-label="${esc(label)}" ${attrs}><i class="fas ${icon}" aria-hidden="true"></i></button>`;
    const group = (id, icon, label, summary, body) => `<section class="ffe-group${groups.has(id) ? ' is-open' : ''}" data-group="${esc(id)}"><button type="button" class="ffe-ghead" data-act="group" aria-expanded="${groups.has(id)}"><i class="fas ${icon}" aria-hidden="true"></i><b>${esc(label)}</b><small>${esc(summary)}</small><i class="fas fa-chevron-right chev" aria-hidden="true"></i></button><div class="ffe-gbody"><div><div class="ffe-gin">${body}</div></div></div></section>`;
    const picks = (path, chosen, all = '') => `<div class="ffe-picks">${all ? `<button type="button" class="ffe-pick" data-act="pick" data-to="${path}" data-value="" aria-pressed="${!chosen.length}">${esc(all)}</button>` : ''}${roles().map((role) => `<button type="button" class="ffe-pick" data-act="pick" data-to="${path}" data-value="${esc(role.id)}" aria-pressed="${chosen.includes(role.id)}">${esc(role.label)}</button>`).join('')}</div>`;
    const roles = () => (options.roles || []).length ? options.roles : [{ id: 'inside_sales', label: 'Inside Sales' }, { id: 'sales_appointments', label: 'Sales Appointments' }];

    /** The one rule editor: when something is shown, offered or applied. Every rule must hold. `before`: see sources. */
    function rules(path, before = ''){
      const now = getPath(draft, path) || [], list = sources(before);
      const row = (rule, index) => {
        const from = list.find((entry) => entry.param === rule.param), at = `data-rule="${path}" data-index="${index}"`, ops = opsOf(from?.kind), chosen = [rule.value].flat().map(String);
        const answer = ['answered', 'empty'].includes(rule.op) ? '' : from?.options?.length
          ? `<div class="ffe-picks">${from.options.map((option) => `<button type="button" class="ffe-pick" data-act="rule-value" ${at} data-value="${esc(option.value)}" aria-pressed="${chosen.includes(String(option.value))}">${esc(option.label)}</button>`).join('')}</div>`
          : `<input class="ffe-in" ${at} data-part="value" ${from?.kind === 'number' ? 'type="number" inputmode="decimal"' : from?.kind === 'date' ? 'type="date"' : ''} value="${esc(rule.op === 'in' ? chosen.join(', ') : rule.value ?? '')}" aria-label="${esc(T('fe_value', 'Value'))}">`;
        return `<div class="ffe-rule"><div><select class="ffe-sel" ${at} data-part="param" aria-label="${esc(T('fe_answer', 'Answer'))}">${optionList([...(from ? [] : [[rule.param, rule.param]]), ...list.map((entry) => [entry.param, entry.label])], rule.param)}</select>${small('rule-remove', 'fa-xmark', T('fe_delete', 'Delete'), at)}</div>
          <select class="ffe-sel" ${at} data-part="op" aria-label="${esc(T('fe_rule', 'Rule'))}">${optionList(ops.some(([id]) => id === rule.op) ? ops : [...ops, opWords(rule.op)], rule.op)}</select>${answer}</div>`;
      };
      return `${now.length ? `<div class="ffe-rows">${now.map(row).join('')}</div>` : ''}${list.length ? button('rule-add', 'fa-plus', now.length ? T('fe_and', 'And') : T('fe_add_rule', 'Add a rule'), `data-to="${path}" data-before="${esc(before)}"`) : `<span class="ffe-lab">${esc(T('fe_no_answers', 'No question comes before this'))}</span>`}`;
    }
    const showWhen = (path, before) => group(`when:${before}`, 'fa-code-branch', T('fe_show_when', 'Show when'), value(path).length ? ruleWords(value(path)) : T('fe_always', 'Always'), rules(path, before));

    // ------------------------------------------- what each block has to set
    const LABEL = ({ path }) => field(T('fe_question', 'Question'), area(`${path}.label`));
    const HELP = ({ path }) => field(T('fe_help', 'Help text'), area(`${path}.description`));
    const HINT = ({ path }) => field(T('fe_placeholder', 'Example answer'), input(`${path}.placeholder`));
    const LIMIT = ({ path }) => `<div class="ffe-three">${field(T('fe_min', 'Lowest'), number(`${path}.min`))}${field(T('fe_max', 'Highest'), number(`${path}.max`))}${field(T('fe_unit', 'Unit'), input(`${path}.unit`))}</div>`;
    const CHOICES = ({ path, item }) => `${fieldset(T('fe_choices', 'Choices'), `<div class="ffe-rows" data-sort="${path}.options">${item.options.map((option, index) => {
      const at = `${path}.options.${index}`, more = `option:${item.id}:${index}`, isOpen = groups.has(more);
      return `<div class="ffe-opt">${small('sort', 'fa-grip-vertical', T('fe_drag', 'Drag to move'), 'tabindex="-1"', ' is-grip')}${input(`${at}.label`, `aria-label="${esc(T('fe_choice', 'Choice'))}"`)}<span>${small('option-more', 'fa-ellipsis', T('fe_more', 'More'), `data-more="${esc(more)}" aria-pressed="${isOpen}"`)}${small('list-remove', 'fa-xmark', T('fe_delete', 'Delete'), `data-to="${path}.options" data-index="${index}"${item.options.length === 1 ? ' disabled' : ''}`)}</span>${isOpen ? `<div class="ffe-more">${area(`${at}.description`, `placeholder="${esc(T('fe_description', 'Description'))}"`)}${input(`${at}.image_url`, `inputmode="url" placeholder="${esc(T('fe_image', 'Picture address (https://)'))}"`)}</div>` : ''}</div>`;
    }).join('')}</div>${button('option-add', 'fa-plus', T('fe_add_choice', 'Add choice'), `data-to="${path}.options"`)}`)}${fieldset(T('fe_show_as', 'Show as'), segments(`${path}.style`, [['cards', T('fe_cards', 'Cards')], ['list', T('fe_list', 'List')], ['dropdown', T('fe_dropdown', 'Dropdown')]]))}`;
    const KINDS = {
      text: [LABEL, HELP, HINT], paragraph: [LABEL, HELP, HINT], address: [LABEL, HELP, HINT], date: [LABEL, HELP], boolean: [LABEL, HELP], number: [LABEL, HELP, LIMIT],
      select: [LABEL, HELP, CHOICES], multi_select: [LABEL, HELP, CHOICES],
      contact: [({ path, item }) => [['name', T('fe_name', 'Name')], ['email', T('fe_email', 'Email')], ['phone', T('fe_phone', 'Phone')]].map(([key, label]) => toggle(`${path}.fields.${key}.enabled`, label, true) + (item.fields[key].enabled ? toggle(`${path}.fields.${key}.required`, T('fe_required', 'Required'), false, ' is-under') : '')).join('')],
      consent: [({ path }) => field(T('fe_checkbox_text', 'Checkbox text'), area(`${path}.label`)) + toggle(`${path}.sms_opt_in`, T('fe_sms_opt_in', 'Also agrees to text messages'))],
      content: [({ path }) => field(T('fe_heading', 'Heading'), input(`${path}.heading`)) + field(T('fe_text', 'Text'), area(`${path}.body`)) + field(T('fe_image', 'Picture address (https://)'), input(`${path}.image_url`, 'inputmode="url"'))],
      appointment: [LABEL, HELP, ({ path }) => field(T('fe_appointment_type', 'Appointment type'), choose(`${path}.preset_id`, [['', T('fe_choose', 'Choose\u2026')], ...context.appointment_types.map((type) => [type.id, type.label, !type.bookable_online])]))
        + `<div class="ffe-two">${field(T('fe_notice', 'Notice (hours)'), number(`${path}.min_notice_hours`, 'min="0" max="720" step="1"'))}${field(T('fe_horizon', 'Days ahead'), number(`${path}.horizon_days`, 'min="1" max="365" step="1"'))}</div>`],
      property_measurement: [({ path, item }) => field(T('fe_title', 'Title'), input(`${path}.label`)) + field(T('fe_measure', 'Measure'), choose(`${path}.source`, context.measurement_sources.map((entry) => [entry.id, entry.label])))
        + field(T('fe_address_from', 'Address from'), choose(`${path}.address_param`, [['', T('fe_choose', 'Choose\u2026')], ...items().slice(0, items().indexOf(item)).filter((entry) => entry.kind === 'address').map((entry) => [entry.param, itemName(entry)])]))]
    };

    // -------------------------------------------------------------- places
    const HEADERS = () => segments('presentation.style.header', [['plain', T('fe_simple', 'Simple')], ['band', T('fe_band', 'Color')], ['centered', T('fe_centered', 'Centered')]]);
    const onOff = (on) => on ? T('fe_on', 'On') : T('fe_off', 'Off');
    const actionLink = (path) => `<div class="ffe-two">${field(T('fe_button', 'Button'), input(`${path}.cta_label`))}${field(T('fe_link', 'Link'), input(`${path}.cta_url`, 'placeholder="https://" inputmode="url"'))}</div>`;
    const link = () => `${root.location.origin}/libraries/forms-embed/form.html?k=${encodeURIComponent(form.public_key)}`;
    const PLACES = {
      item(id){
        const at = find(id), { item, path } = at, about = meta(item.kind), plain = ['content', 'consent', 'contact', 'property_measurement'].includes(item.kind);
        return { icon: about.icon, title: about.label, acts: small('item-copy', 'fa-copy', T('fe_duplicate', 'Duplicate'), single(item.kind) ? 'disabled' : '') + small('item-trash', 'fa-trash', T('fe_delete', 'Delete'), '', ' is-danger'),
          body: (KINDS[item.kind] || [LABEL]).map((draw) => draw(at)).join('')
            + (QUESTIONS.includes(item.kind) ? field(T('fe_type', 'Answer type'), `<select class="ffe-sel" data-kind="${esc(id)}">${optionList(QUESTIONS.map((kind) => [kind, meta(kind).label]), item.kind)}</select>`) : '')
            + (plain ? '' : toggle(`${path}.required`, T('fe_required', 'Required')))
            + showWhen(`${path}.visible_when`, id)
            + (item.param && !plain && item.kind !== 'appointment' ? group('answer', 'fa-database', T('fe_saves', 'Where the answer goes'), inWords(item.maps_to), field(T('fe_project_field', 'Project field'), input(`${path}.maps_to`)) + field(T('fe_answer_key', 'Answer key'), input(`${path}.param`, 'data-param'))) : '') };
      },
      step(id){
        const at = stepOf(id);
        return { icon: 'fa-file-lines', title: stepName(at.step, at.index), acts: small('step-copy', 'fa-copy', T('fe_duplicate', 'Duplicate')) + small('step-trash', 'fa-trash', T('fe_delete', 'Delete'), draft.steps.length === 1 ? 'disabled' : '', ' is-danger'),
          body: field(T('fe_title', 'Title'), input(`${at.path}.title`)) + field(T('fe_text', 'Text'), area(`${at.path}.description`)) + showWhen(`${at.path}.visible_when`, id) };
      },
      intro: () => ({ icon: 'fa-heading', title: T('fe_form_title', 'Form title'), body: field(T('fe_title', 'Title'), area('presentation.headline')) + field(T('fe_text', 'Text'), area('presentation.subheadline')) + fieldset(T('fe_header', 'Header'), HEADERS()) + toggle('presentation.style.logo_enabled', T('fe_logo', 'Company logo')) }),
      buttons: () => ({ icon: 'fa-hand-pointer', title: T('fe_buttons', 'Buttons'), body: field(T('fe_submit', 'Send'), input('presentation.submit_label'))
        + (draft.presentation.layout === 'steps' && draft.steps.length > 1 ? `<div class="ffe-two">${field(T('fe_next', 'Next'), input('presentation.next_label'))}${field(T('fe_back', 'Back'), input('presentation.back_label'))}</div>${field(T('fe_first', 'First step'), input('presentation.start_label', `placeholder="${esc(value('presentation.next_label'))}"`))}` : '')
        + field(T('fe_fine_print', 'Fine print'), area('presentation.fine_print')) }),
      done(){
        const mail = draft.settings.customer_email, told = draft.settings.notify_role_ids;
        return { icon: 'fa-circle-check', title: T('fe_thanks', 'Thank you'), body: field(T('fe_title', 'Title'), input('presentation.success.title')) + field(T('fe_message', 'Message'), area('presentation.success.body')) + actionLink('presentation.success')
          + (draft.calculation ? button('go', 'fa-calculator', T('fe_estimate', 'Price estimate'), 'data-place="prices"') : '')
          + group('notify', 'fa-bell', T('fe_tell', 'Who is told'), roles().filter((role) => told.includes(role.id)).map((role) => role.label).join(', ') || T('fe_nobody', 'Nobody'), picks('settings.notify_role_ids', told))
          + group('mail', 'fa-envelope', T('fe_confirmation', 'Confirmation email'), onOff(mail.enabled), toggle('settings.customer_email.enabled', T('fe_send_email', 'Send to the customer'), true)
            + (mail.enabled ? field(T('fe_subject', 'Subject'), input('settings.customer_email.subject', `placeholder="${esc(value('presentation.success.title'))}"`)) + field(T('fe_message', 'Message'), area('settings.customer_email.intro', `placeholder="${esc(value('presentation.success.body'))}"`)) + actionLink('settings.customer_email') : '')) };
      },
      prices(){
        const about = { icon: 'fa-calculator', title: T('fe_estimate', 'Price estimate'), acts: small('prices-trash', 'fa-trash', T('fe_delete', 'Delete'), '', ' is-danger') };
        if (draft.calculation.mode === 'code') return { ...about, body: field(T('fe_code', 'Calculation'), `<textarea class="ffe-in ffe-code" data-path="calculation.source" spellcheck="false">${esc(draft.calculation.source)}</textarea>`)
          + field(T('fe_parameters', 'Values (JSON)'), `<textarea class="ffe-in ffe-code" data-json="calculation.parameters" spellcheck="false">${esc(JSON.stringify(draft.calculation.parameters, null, 2))}</textarea>`) + button('prices-table', 'fa-table', T('fe_use_table', 'Use a price table')) };
        const base = 'calculation.pricing', { quantity, options: choices, adjustments, currency, round_to } = draft.calculation.pricing, by = !!quantity.param;
        const money = (amount) => { try { return new Intl.NumberFormat(root.PlatformLanguage?.formatLocale?.(), { style: 'currency', currency, maximumFractionDigits: amount % 1 ? 2 : 0 }).format(amount || 0); } catch (_) { return String(amount || 0); } };
        const [low, high] = by ? ['low_rate', 'high_rate'] : ['flat_low', 'flat_high'];
        const remove = (path, index) => button('list-remove', 'fa-trash', T('fe_delete', 'Delete'), `data-to="${path}" data-index="${index}"`);
        return { ...about, body: field(T('fe_priced_by', 'Priced by'), choose(`${base}.quantity.param`, [['', T('fe_flat', 'One price')], ...sources().filter((entry) => entry.kind === 'number' || entry.param === quantity.param).map((entry) => [entry.param, entry.label])], 'data-size-of'))
          + (by ? `<div class="ffe-three">${field(T('fe_called', 'Called'), input(`${base}.quantity.label`))}${field(T('fe_unit', 'Unit'), input(`${base}.quantity.unit`))}${field(T('fe_if_empty', 'If empty'), number(`${base}.quantity.fallback`, 'min="0"'))}</div>` : '')
          + choices.map((option, index) => { const at = `${base}.options.${index}`; return group(`price:${index}`, 'fa-tag', option.label, `${money(option[low])} \u2013 ${money(option[high])}${by && quantity.unit ? ` / ${quantity.unit}` : ''}`, field(T('fe_name', 'Name'), input(`${at}.label`))
            + `<div class="ffe-three">${field(T('fe_from', 'From'), number(`${at}.${low}`, 'min="0" step="any"'))}${field(T('fe_to', 'To'), number(`${at}.${high}`, 'min="0" step="any"'))}${field(T('fe_minimum', 'At least'), number(`${at}.minimum`, 'min="0" step="any"'))}</div>`
            + field(T('fe_description', 'Description'), area(`${at}.description`)) + fieldset(T('fe_offer_when', 'Offer when'), rules(`${at}.visible_when`)) + (choices.length > 1 ? remove(`${base}.options`, index) : '')); }).join('')
          + button('price-add', 'fa-plus', T('fe_add_price', 'Add price'))
          + adjustments.map((entry, index) => { const at = `${base}.adjustments.${index}`; return group(`adjust:${index}`, 'fa-percent', entry.label, `${entry.percent > 0 ? '+' : ''}${entry.percent}%`, `<div class="ffe-two">${field(T('fe_name', 'Name'), input(`${at}.label`))}${field('%', number(`${at}.percent`, 'min="-90" max="500" step="1"'))}</div>`
            + fieldset(T('fe_apply_when', 'Apply when'), rules(`${at}.when`)) + remove(`${base}.adjustments`, index)); }).join('')
          + button('adjust-add', 'fa-plus', T('fe_add_adjustment', 'Add adjustment')) + field(T('fe_note', 'Note under the price'), area(`${base}.disclaimer`))
          + group('money', 'fa-coins', T('fe_rounding', 'Rounding and currency'), `${currency} \u00b7 ${round_to}`, `<div class="ffe-three">${field(T('fe_currency', 'Currency'), input(`${base}.currency`, 'maxlength="3"'))}${field(T('fe_round_to', 'Round to'), number(`${base}.round_to`, 'min="1"'))}${by ? field(T('fe_waste', 'Waste %'), number(`${base}.quantity.waste_percent`, 'min="0" max="100"')) : ''}</div>${button('prices-code', 'fa-code', T('fe_use_code', 'Write it as code'))}`) };
      },
      form(){
        const { style, layout } = draft.presentation, shown = branded().presentation.style, staff = draft.settings.staff, own = style.use_company_font === false;
        const swatch = (key, label) => `<label class="ffe-swatch"><i style="background:${esc(shown[key])}"></i>${esc(label)}<input type="color" data-color="${key}" value="${esc(shown[key])}" aria-label="${esc(label)}"></label>`;
        const fonts = [...context.fonts, ...(own && !context.fonts.includes(style.font_family) ? [style.font_family] : [])];
        return { icon: 'fa-sliders', title: T('fe_settings', 'Settings'), body:
          group('colors', 'fa-droplet', T('fe_colors', 'Colors'), style.use_company_colors ? T('fe_company', 'Company') : T('fe_own', 'Own'), `<div class="ffe-swatches">${swatch('primary_color', T('fe_accent', 'Accent'))}${swatch('text_color', T('fe_text', 'Text'))}${swatch('background_color', T('fe_background', 'Background'))}</div>${style.use_company_colors ? '' : button('company-colors', 'fa-rotate-left', T('fe_company_colors', 'Company colors'))}`)
          + group('font', 'fa-font', T('fe_font', 'Font'), own ? style.font_family : T('fe_company', 'Company'), `<select class="ffe-sel" data-font aria-label="${esc(T('fe_font', 'Font'))}">${optionList([['', T('fe_company_font', 'Company font ({font})', { font: companyFont() })], ...fonts.map((font) => [font, font])], own ? style.font_family : '')}</select>`)
          + group('shape', 'fa-vector-square', T('fe_shape', 'Header and corners'), '', fieldset(T('fe_header', 'Header'), HEADERS()) + fieldset(T('fe_corners', 'Corners'), segments('presentation.style.corners', [['soft', T('fe_soft', 'Soft')], ['round', T('fe_round', 'Round')], ['square', T('fe_square', 'Square')]])) + toggle('presentation.style.logo_enabled', T('fe_logo', 'Company logo')))
          + group('steps', 'fa-list-ol', T('fe_steps', 'Steps'), layout === 'page' ? T('fe_one_page', 'One page') : T('fe_one_by_one', 'One by one'), segments('presentation.layout', [['steps', T('fe_one_by_one', 'One by one')], ['page', T('fe_one_page', 'One page')]]) + (layout === 'steps' ? fieldset(T('fe_progress', 'Progress'), segments('presentation.progress', [['bar', T('fe_bar', 'Bar')], ['dots', T('fe_dots', 'Dots')], ['none', T('fe_none', 'None')]])) : ''))
          + group('team', 'fa-user-tie', T('fe_team', 'Filled in by your team'), onOff(staff.enabled), toggle('settings.staff.enabled', T('fe_new_menu', 'In the New menu'), true) + (staff.enabled ? field(T('fe_menu_name', 'Name there'), input('settings.staff.label', `maxlength="60" placeholder="${esc(name)}"`)) + fieldset(T('fe_for', 'For'), picks('settings.staff.role_ids', staff.role_ids, T('fe_everyone', 'Everyone'))) + toggle('settings.staff.only', T('fe_team_only', 'Not on the website')) : ''))
          + group('tracking', 'fa-tag', T('fe_tracking', 'Tracking'), draft.settings.tracking_key, input('settings.tracking_key', `placeholder="homepage" aria-label="${esc(T('fe_tracking', 'Tracking'))}"`)) };
      },
      embed(){
        const about = { icon: 'fa-code', title: T('fe_add_to_website', 'Add to website') };
        if (!form.published) return { ...about, body: button('publish', 'fa-rocket', T('fe_publish_first', 'Publish to get the code'), '', ' is-primary') };
        const code = `<script src="${root.location.origin}/libraries/forms-embed/firstmate-forms-embed.js" data-form="${form.public_key}"></script>`;
        return { ...about, body: `<div class="ffe-code-box"><span class="ffe-lab">${esc(T('fe_code_label', 'Code for your website'))}</span><textarea class="ffe-in ffe-code" readonly data-copy="code" aria-label="${esc(T('fe_code_label', 'Code for your website'))}">${esc(code)}</textarea><div>${button('copy', 'fa-copy', T('fe_copy', 'Copy'), 'data-what="code"', ' is-primary')}</div></div>
          <div class="ffe-code-box"><span class="ffe-lab">${esc(T('fe_link', 'Link'))}</span><input class="ffe-in" readonly data-copy="link" value="${esc(link())}" aria-label="${esc(T('fe_link', 'Link'))}"><div>${button('copy', 'fa-copy', T('fe_copy', 'Copy'), 'data-what="link"', '')}<a class="ffe-btn" href="${esc(link())}" target="_blank" rel="noopener"><i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i>${esc(T('fe_open', 'Open'))}</a></div></div>
          ${field(T('fe_websites', 'Only on these websites'), `<textarea class="ffe-in" rows="1" data-domains placeholder="${esc(T('fe_any_website', 'Any website'))}">${esc((form.embed?.allowed_domains || []).join(', '))}</textarea>`)}${button('rotate', 'fa-key', T('fe_new_code', 'New code'), '', ' is-danger')}` };
      },
      issues: () => ({ icon: 'fa-triangle-exclamation', title: T('fe_finish', 'Finish these first'), body: view.issues.map((issue) => `<button type="button" class="ffe-issue" data-act="go" data-place="${esc(issue.item_id && find(issue.item_id) ? `item:${issue.item_id}` : issue.step_id && stepOf(issue.step_id) ? `step:${issue.step_id}` : 'form')}"${issue.field === 'visible_when' ? ' data-open="when"' : ''}><i class="fas fa-circle-exclamation" aria-hidden="true"></i><span>${esc(issue.message)}</span></button>`).join('') || `<span class="ffe-lab">${esc(T('fe_nothing_left', 'Nothing left to finish'))}</span>` })
    };
    /** "+": every block the registry has and this company may use, then the words that are missing here. */
    function addTray(){
      const sections = [], tile = (icon, label, attrs) => `<button type="button" class="ffe-tile" ${attrs}><i class="fas ${esc(icon)}" aria-hidden="true"></i>${esc(label)}</button>`;
      if (view.adding.step !== DONE) for (const block of context.blocks) {
        if (!block.available || (single(block.kind) && items().some((item) => item.kind === block.kind))) continue;
        let section = sections.find((entry) => entry.name === block.group);
        if (!section) sections.push(section = { name: block.group, tiles: [] });
        section.tiles.push(tile(block.icon, block.label, `data-act="add-block" data-kind="${esc(block.kind)}"`));
      }
      const words = wordTiles();
      if (words.length) sections.push({ name: T('fe_on_page', 'On this page'), tiles: words.map((entry) => tile(entry.icon, entry.label, `data-act="add-words" data-id="${entry.id}"`)) });
      return { icon: 'fa-plus', title: T('fe_add', 'Add'), body: sections.map((section) => `<span class="ffe-lab">${esc(section.name)}</span><div class="ffe-tiles">${section.tiles.join('')}</div>`).join('') };
    }

    // ---------------------------------------------------------------- tray
    const trayNow = () => { if (view.adding) return addTray(); const [what, id] = parts(view.place); return (PLACES[what] || PLACES.form)(id); };
    /** `fresh`: something else is in it. Otherwise it is the same settings again, and keeps its scroll and the caret. */
    function drawTray(fresh = false){
      const fields = $('.ffe-fields');
      if (!fields) return;
      const now = trayNow(), active = fields.contains(doc.activeElement) ? doc.activeElement : null, scroll = fields.scrollTop;
      const same = active && ['data-path', 'data-rule', 'data-part', 'data-index', 'data-act', 'data-to', 'data-value', 'data-kind', 'data-font', 'data-color'].filter((key) => active.hasAttribute(key)).map((key) => `[${key}="${CSS.escape(active.getAttribute(key))}"]`).join('');
      const caret = active?.matches('textarea,input:not([type])') ? active.selectionStart : null;
      $('.ffe-thead').innerHTML = `<i class="fas ${esc(now.icon)}" aria-hidden="true"></i><b>${esc(now.title)}</b>${now.acts || ''}${small('tray-close', 'fa-xmark', T('fe_close', 'Close'))}`;
      fields.innerHTML = now.body;
      fields.classList.toggle('is-new', fresh);
      fields.scrollTop = fresh ? 0 : scroll;
      const again = same && !fresh ? fields.querySelector(same) : null;
      again?.focus({ preventScroll: true });
      if (again && caret !== null) again.setSelectionRange(caret, caret);
    }
    /** The tray's title follows the words it is about while they are typed. */
    function drawTrayName(){
      const title = $('.ffe-thead b');
      if (title && !view.adding) title.textContent = trayNow().title;
    }
    /** A group's own line follows what is typed inside it. */
    function drawSummary(el){
      const section = el.closest('[data-group]');
      if (!section) return;
      const again = doc.createElement('div');
      again.innerHTML = trayNow().body;
      const next = again.querySelector(`[data-group="${CSS.escape(section.dataset.group)}"]>.ffe-ghead`);
      if (next) for (const part of ['b', 'small']) section.querySelector(`:scope>.ffe-ghead ${part}`).textContent = next.querySelector(part).textContent;
    }

    // --------------------------------------------------------------- strip
    function drawStrip(){
      const strip = $('.ffe-strip');
      if (!strip) return;
      const bad = new Set(view.issues.map((issue) => find(issue.item_id || '')?.step.id));
      const chip = (id, label, icon = '') => `<button type="button" class="ffe-chip" data-page="${esc(id)}"${view.page === id ? ' aria-current="page"' : ''} title="${esc(label)}">${bad.has(id) ? '<i class="fas fa-circle-exclamation bad" aria-hidden="true"></i>' : icon ? `<i class="fas ${icon}" aria-hidden="true"></i>` : ''}<span>${esc(label)}</span></button>`;
      const focused = strip.contains(doc.activeElement) ? doc.activeElement.dataset.page : '', was = strip.drawnAs;
      drawHtml(strip, `${draft.steps.map((step, index) => chip(step.id, stepName(step, index), step.visible_when.length ? 'fa-code-branch' : '')).join('')}${chip(DONE, T('fe_thanks', 'Thank you'), 'fa-circle-check')}<button type="button" class="ffe-chip is-add" data-act="step-add" title="${esc(T('fe_add_step', 'Add step'))}" aria-label="${esc(T('fe_add_step', 'Add step'))}"${draft.steps.length >= LIMITS.steps ? ' disabled' : ''}><i class="fas fa-plus" aria-hidden="true"></i></button>`);
      if (strip.drawnAs === was) return;
      const current = strip.querySelector('[aria-current]');
      if (current) strip.scrollLeft = current.offsetLeft - strip.offsetLeft - (strip.clientWidth - current.offsetWidth) / 2;
      if (focused) strip.querySelector(`[data-page="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    }

    // ------------------------------------------------------------- writing
    /** Writes one value. What follows from it (an answer key named after its question, a choice's value) follows here. */
    function put(path, next, { still = false } = {}){
      // These cannot be empty: the last words stay until there are new ones.
      if (/\.(options|adjustments)\.\d+\.label$/.test(path) && !clean(next)) return;
      change((now) => {
        setPath(now, path, next);
        const choice = /^(steps\.\d+\.items\.\d+\.options)\.(\d+)\.label$/.exec(path);
        if (choice) {
          const list = getPath(now, choice[1]), option = list[Number(choice[2])], wanted = slug(next, option.value);
          const used = JSON.stringify([now.calculation, now.steps.map((step) => [step.visible_when, step.items.map((item) => item.visible_when)])]).includes(JSON.stringify(option.value));
          if (!used && !list.some((entry) => entry !== option && entry.value === wanted)) option.value = wanted;
        }
        const label = /^(steps\.\d+\.items\.\d+)\.label$/.exec(path), item = label && getPath(now, label[1]);
        if (item && autoKeys.has(item.id)) {
          const wanted = slug(next, item.param);
          if (!items().some((entry) => entry !== item && entry.param === wanted)) renameKey(now, item, wanted);
        }
      }, { key: `put:${path}`, still: true });
      if (!still) repaint();
    }
    /** Renames a block's answer key and everything that points at it: rules, prices and measurements. */
    function renameKey(now, item, next){
      const previous = item.param;
      if (next === previous) return;
      const rewrite = (node) => {
        if (Array.isArray(node)) { node.forEach(rewrite); return; }
        if (!node || typeof node !== 'object') return;
        for (const [key, child] of Object.entries(node)) {
          if (key === 'param' && typeof child === 'string' && node !== item) { if (child === previous) node.param = next; else if (child.startsWith(`${previous}.`)) node.param = next + child.slice(previous.length); }
          else if (key === 'address_param' && child === previous) node.address_param = next;
          else rewrite(child);
        }
      };
      rewrite(now);
      item.param = next;
    }
    function setRule(el){
      const { rule: path, part } = el.dataset, index = Number(el.dataset.index), next = el.value;
      change((now) => {
        const list = getPath(now, path), rule = list[index], from = sources().find((entry) => entry.param === (part === 'param' ? next : rule.param));
        if (part === 'param') { if (from) list[index] = blankRule(from); return; }
        if (part === 'value') { rule.value = rule.op === 'in' ? next.split(',').map(clean).filter(Boolean) : from?.kind === 'number' ? Number(next) || 0 : next; return; }
        const first = [rule.value].flat()[0] ?? from?.options?.[0]?.value ?? '';
        rule.op = next;
        if (['answered', 'empty'].includes(next)) delete rule.value;
        else rule.value = next === 'in' ? [first].filter((entry) => entry !== '') : NUMERIC_OPS.includes(next) || from?.kind === 'number' ? Number(first) || 0 : first;
      }, { key: part === 'value' ? `rule:${path}:${index}` : '', still: true });
      drawOver();
      if (part === 'value') drawSummary(el); else drawTray();
    }
    /** A question asked another way keeps its words, its key and everything that goes by it. */
    function setKind(id, kind){
      change(() => { const { item } = find(id); item.kind = kind; if (['select', 'multi_select'].includes(kind) && !item.options.length) item.options = [newOption(1), newOption(2)]; });
      drawTray();
    }
    const amend = (run) => { change(run, { still: true }); drawTray(); drawOver(); };
    const edit = (run) => { change(run); drawTray(); };

    function onInput(event){
      const el = event.target, last = event.type === 'change', pick = el.tagName === 'SELECT';
      if (pick && !last) return;
      if (el.dataset.rule) { setRule(el); return; }
      if (el.dataset.kind && pick) { setKind(el.dataset.kind, el.value); return; }
      if (el.dataset.font !== undefined) { edit((now) => { const { style } = now.presentation; style.use_company_font = !el.value; if (el.value) style.font_family = el.value; }); return; }
      if (el.dataset.domains !== undefined) { if (last) void saveForm({ embed: { allowed_domains: el.value } }); return; }
      if (el.dataset.color) {
        // The first change to any color gives the form its own, starting from what is on screen.
        change((now) => { const { style } = now.presentation; if (style.use_company_colors) { style.primary_color = companyColor() || style.primary_color; style.use_company_colors = false; } style[el.dataset.color] = el.value; }, { key: `color:${el.dataset.color}`, still: true });
        repaint();
        if (last) drawTray(); else el.parentElement.querySelector('i').style.background = el.value;
        return;
      }
      if (el.dataset.json) {
        try { const next = JSON.parse(el.value || '{}'); el.removeAttribute('aria-invalid'); change((now) => setPath(now, el.dataset.json, next), { key: el.dataset.json, still: true }); } catch (_) { el.setAttribute('aria-invalid', 'true'); }
        return;
      }
      const path = el.dataset.path;
      if (!path) return;
      if (el.dataset.param !== undefined) {
        const next = slug(el.value, ''), item = getPath(draft, path.replace(/\.param$/, ''));
        if (!last) return;
        if (next && !items().some((entry) => entry !== item && entry.param === next)) { autoKeys.delete(item.id); change((now) => renameKey(now, item, next), { still: true }); }
        drawTray();
        return;
      }
      let next = el.dataset.type === 'bool' ? el.checked : el.value;
      if (el.dataset.type === 'number') {
        // Lowest and highest may be left out; every other empty number is 0, or the least it can be.
        next = el.value === '' ? (/\.(min|max)$/.test(path) ? undefined : 0) : Number(el.value);
        if (next !== undefined) { if (!Number.isFinite(next)) return; if (el.min !== '') next = Math.max(Number(el.min), next); if (el.max !== '') next = Math.min(Number(el.max), next); if (el.step === '1') next = Math.round(next); }
      }
      if (path.endsWith('.currency')) { next = clean(next).toUpperCase(); if (!/^[A-Z]{3}$/.test(next)) return; }
      if ((getPath(draft, path) ?? '') !== (next ?? '')) {
        if (el.dataset.sizeOf !== undefined) {
          const from = sources().find((entry) => entry.param === next);
          edit((now) => { const { quantity } = now.calculation.pricing; quantity.param = next; if (from) Object.assign(quantity, { label: sizeName(from), unit: from.unit || quantity.unit }); });
          return;
        }
        put(path, next);
      }
      if (el.dataset.redraw !== undefined) { if (last) drawTray(); return; }
      drawSummary(el);
      drawTrayName();
      if (last && el.dataset.type !== 'bool' && !pick) el.value = value(path);
    }

    const ACTS = {
      add: (el) => { select(view.place, { add: { step: el.dataset.step, index: Number(el.dataset.index) } }); },
      'add-block': (el) => addItem(el.dataset.kind),
      'add-words': (el) => wordTiles().find((tile) => tile.id === el.dataset.id)?.run(),
      mark(el){ groups.add(`when:${el.dataset.id}`); select(`item:${el.dataset.id}`); if (isSheet()) requestAnimationFrame(() => reveal()); },
      'item-up': () => nudge(-1), 'item-down': () => nudge(1), 'item-copy': copyItem, 'item-trash': removeItem,
      'step-add': addStep, 'step-copy': () => copyStep(parts(view.place)[1]), 'step-trash': () => removeStep(parts(view.place)[1]),
      'tray-close'(){ if (view.adding && !isSheet()) select(view.place); else { setTray('closed'); drawOver(); } },
      go(el){ const { place, open: part } = el.dataset; if (part) groups.add(`${part}:${parts(place)[1]}`); show(place); },
      group(el){ const section = el.closest('[data-group]'), id = section.dataset.group, on = !groups.has(id); if (on) groups.add(id); else groups.delete(id); section.classList.toggle('is-open', on); el.setAttribute('aria-expanded', String(on)); },
      set: (el) => edit((now) => setPath(now, el.dataset.to, el.dataset.value)),
      pick: (el) => amend((now) => { const list = getPath(now, el.dataset.to), id = el.dataset.value; setPath(now, el.dataset.to, !id ? [] : list.includes(id) ? list.filter((entry) => entry !== id) : [...list, id]); }),
      'option-add'(el){
        edit((now) => { const list = getPath(now, el.dataset.to); let n = list.length + 1; while (list.some((option) => option.value === `option_${n}`)) n += 1; list.push(newOption(n)); });
        const added = [...ui.body.querySelectorAll('[data-sort]>.ffe-opt>.ffe-in')].at(-1);
        added?.focus(); added?.select();
      },
      'option-more'(el){ const id = el.dataset.more; if (groups.has(id)) groups.delete(id); else groups.add(id); drawTray(); },
      'list-remove': (el) => edit((now) => { getPath(now, el.dataset.to).splice(Number(el.dataset.index), 1); }),
      'rule-add': (el) => amend((now) => { getPath(now, el.dataset.to).push(blankRule(sources(el.dataset.before).at(-1))); }),
      'rule-remove': (el) => amend((now) => { getPath(now, el.dataset.rule).splice(Number(el.dataset.index), 1); }),
      'rule-value': (el) => amend((now) => { const rule = getPath(now, el.dataset.rule)[Number(el.dataset.index)], id = el.dataset.value, list = [rule.value].flat().map(String); rule.value = rule.op !== 'in' ? id : list.includes(id) ? list.filter((entry) => entry !== id) : [...list, id]; }),
      'company-colors': () => edit((now) => { Object.assign(now.presentation.style, { use_company_colors: true, text_color: '#111827', background_color: '#ffffff' }); }),
      'price-add'(){ const at = draft.calculation.pricing.options.length; groups.add(`price:${at}`); edit((now) => { now.calculation.pricing.options.push(newPrice(T('fe_option', 'Option {n}', { n: at + 1 }))); }); },
      'adjust-add'(){ const at = draft.calculation.pricing.adjustments.length; groups.add(`adjust:${at}`); edit((now) => { now.calculation.pricing.adjustments.push({ id: uid('adjust'), label: T('fe_adjustment', 'Adjustment'), percent: 10, when: [] }); }); },
      'prices-trash'(){ change((now) => { now.calculation = null; }); select('done'); },
      'prices-code': () => edit((now) => { now.calculation = { mode: 'code', parameters: { currency: now.calculation.pricing.currency, rate_low: 4, rate_high: 6 }, source: "// inputs: the visitor's answers. parameters: the values below.\nconst size = Number(inputs.size) || 0;\nif (!size) throw new Error('A size is required.');\nreturn { outputs: { estimate: {\n  currency: parameters.currency,\n  low: Math.round(size * parameters.rate_low),\n  high: Math.round(size * parameters.rate_high)\n} } };\n" }; }),
      'prices-table': addPrices,
      async copy(el){
        const from = $(`[data-copy="${el.dataset.what}"]`);
        try { await root.navigator.clipboard.writeText(from.value); } catch (_) { from.select(); return; }
        el.innerHTML = `<i class="fas fa-check" aria-hidden="true"></i>${esc(T('fe_copied', 'Copied'))}`;
        setTimeout(() => { el.innerHTML = `<i class="fas fa-copy" aria-hidden="true"></i>${esc(T('fe_copy', 'Copy'))}`; }, 1400);
      },
      async rotate(){ if (await options.confirm(T('fe_new_code_ask', 'The code and link in use now stop working.'), { title: T('fe_new_code', 'New code'), okLabel: T('fe_new_code', 'New code') })) void write(() => api.rotateKey(orgId, form.id)); },
      publish: () => void publish(),
      resume: () => void saveForm({ enabled: true })
    };
    function onClick(event){
      const chip = event.target.closest('.ffe-chip[data-page]');
      // On a phone a step is shown first; a tap on the one shown opens its settings.
      if (chip) { const { page } = chip.dataset, look = isSheet() && page !== view.page; go(page); if (look) { setTray('closed'); drawOver(); } return; }
      const el = event.target.closest('[data-act]');
      if (el && ui.body.contains(el)) { const run = ACTS[el.dataset.act]; if (run && !el.disabled) { event.preventDefault(); void run(el); } return; }
      // Beside the form is the form's own ground.
      if (view.mode === 'edit' && event.target.closest('.ffe-scroll') && !event.target.closest('.ffe-over,[data-form]')) { $('.ffe-scroll').focus({ preventScroll: true }); select('form'); if (isSheet()) setTray('closed'); }
    }
    function onDown(event){
      const chip = event.target.closest('.ffe-chip[data-page]'), sort = event.target.closest('[data-act="sort"]');
      // With a finger the strip scrolls; a step is moved there with a mouse or a pen.
      if (chip && chip.dataset.page !== DONE && event.pointerType !== 'touch') reorder(event, { axis: 'x', box: chip, entries: () => [...ui.body.querySelectorAll('.ffe-chip[data-page]')].slice(0, -1), done: (from, to) => change((now) => { now.steps.splice(to, 0, now.steps.splice(from, 1)[0]); }) });
      if (event.target.closest('[data-act="item-grip"]') && selectedItem()) armDrag(event, selectedItem().item.id);
      if (sort) { const list = sort.closest('[data-sort]'); reorder(event, { axis: 'y', box: sort.closest('.ffe-opt'), entries: () => [...list.children], done: (from, to) => edit((now) => { const entries = getPath(now, list.dataset.sort); entries.splice(to, 0, entries.splice(from, 1)[0]); }) }); }
      if (isSheet() && event.target.closest('.ffe-thead') && !event.target.closest('button')) dragSheet(event);
    }
    /** The sheet follows the finger down, and closes when it is let go low enough. */
    function dragSheet(event){
      const side = $('.ffe-side'), start = event.clientY;
      let by = 0;
      const move = (at) => { by = Math.max(0, at.clientY - start); side.style.transition = 'none'; side.style.transform = `translateY(${by}px)`; };
      const end = () => {
        root.removeEventListener('pointermove', move); root.removeEventListener('pointerup', end); root.removeEventListener('pointercancel', end);
        side.style.transition = '';
        requestAnimationFrame(() => { side.style.transform = ''; if (by > 70 && ui) { setTray('closed'); drawOver(); } });
      };
      root.addEventListener('pointermove', move); root.addEventListener('pointerup', end); root.addEventListener('pointercancel', end);
    }
    /** A key pressed with nothing focused (the button that was pressed is gone) is the editor's while nothing lies over it. */
    function onPage(event){
      if (event.composedPath()[0] !== doc.body || !ui) return false;
      const area = $('.ffe-stage').getBoundingClientRect(), top = doc.elementFromPoint(area.left + area.width / 2, area.top + area.height / 2);
      return !!top && ui.el.contains(top);
    }
    /** Escape leaves what is being typed, then what is being added or chosen; after that it belongs to the window around the editor, which would hear it first. */
    function onEscape(event){
      if (closed || drag || event.key !== 'Escape' || event.defaultPrevented || view.mode !== 'edit' || !(event.composedPath().includes(ui?.body) || onPage(event))) return;
      const typing = event.composedPath()[0].matches?.('input,textarea,select,[contenteditable]');
      if (!typing && !view.adding && view.place === 'form') return;
      event.preventDefault(); event.stopPropagation();
      if (typing) { event.composedPath()[0].blur(); $('.ffe-scroll').focus({ preventScroll: true }); }
      else if (view.adding) ACTS['tray-close']();
      else { select('form'); if (isSheet()) setTray('closed'); }
    }
    function onLooseKey(event){ if (onPage(event)) onKey(event); }
    function onKey(event){
      if (closed || view.mode !== 'edit' || event.defaultPrevented) return;
      const path = event.composedPath(), key = event.key.toLowerCase(), typing = path[0]?.matches?.('input,textarea,select,[contenteditable]');
      if ((event.ctrlKey || event.metaKey) && !event.altKey && (key === 'z' || key === 'y')) { event.preventDefault(); formRoot()?.activeElement?.blur(); if (key === 'y' || event.shiftKey) redo(); else undo(); return; }
      // "Select all" with nothing being typed would mark the words of the whole page.
      if (!typing && key === 'a' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); return; }
      if (typing || !path.includes($('.ffe-stage')) || path[0].matches?.('.ffe-chip')) return;
      const at = selectedItem();
      if (at && (key === 'delete' || key === 'backspace')) { event.preventDefault(); removeItem(); return; }
      if (key !== 'arrowup' && key !== 'arrowdown') return;
      event.preventDefault();
      const by = key === 'arrowup' ? -1 : 1;
      if (at && event.altKey) { nudge(by); return; }
      const all = itemEls().map((el) => el.dataset.item), next = all[at ? all.indexOf(at.item.id) + by : by > 0 ? 0 : all.length - 1];
      if (next) { select(`item:${next}`); reveal(); }
    }

    // ------------------------------------------- publishing, and beside the draft
    /** A write beside the draft (pausing, websites, the code): after the draft's own save. */
    async function write(run){
      if (!(await flush())) return;
      try { took(await run()); tell(); drawTray(); }
      catch (error) { options.toast(T('fe_failed', 'That did not work'), error.message, false); }
    }
    const saveForm = (patch) => write(() => api.update(orgId, form.id, patch));
    async function publish(){
      if (view.publishing) return;
      view.publishing = true;
      tell();
      const first = !form.published;
      try {
        if (!(await flush())) { options.toast(T('fe_not_published', 'Not published'), source.state().text || '', false); return; }
        took(await api.publish(orgId, form.id, form.revision));
        view.issues = [];
        drawStrip(); drawOver();
        options.toast(T('fe_published', 'Published'), name, true);
        // The code to put it on a website exists from now on.
        if (first && !(draft.settings.staff.enabled && draft.settings.staff.only)) show('embed'); else drawTray();
      } catch (error) {
        const issues = error.data?.details?.issues;
        view.issues = Array.isArray(issues) && issues.length ? issues : [{ message: error.message }];
        const at = view.issues.find((issue) => issue.item_id && find(issue.item_id));
        if (at) show(`item:${at.item_id}`);
        show('issues');
      } finally { view.publishing = false; tell(); }
    }

    // --------------------------------------------------------------- modes
    async function startTrying(){
      const stage = $('[data-live]'), target = doc.createElement('div');
      live?.destroy();
      live = null;
      try { await ensureRuntime(); } catch (error) { stage.innerHTML = `<div class="ffe-error">${esc(error.message)}</div>`; return; }
      if (closed || view.mode !== 'try') return;
      stage.replaceChildren(target);
      live = root.FirstMateForms.render({ definition: branded(), name, target, transport, asFlow: context.plays_as_flows === true });
    }
    function setMode(mode){
      if (mode === view.mode || !ui) return;
      view.mode = mode;
      ui.body.dataset.mode = mode;
      live?.destroy(); live = null;
      submissions?.destroy(); submissions = null;
      const full = $('.ffe-full');
      $('[data-form]').hidden = $('.ffe-over').hidden = mode !== 'edit';
      $('[data-live]').hidden = mode !== 'try';
      $('.ffe-scroll').hidden = mode === 'submissions';
      full.hidden = mode !== 'submissions';
      if (mode === 'try') { $('[data-live]').innerHTML = '<div class="ffe-wait" role="status"></div>'; $('.ffe-scroll').scrollTop = 0; void startTrying(); }
      if (mode === 'submissions') { full.classList.add('efr-enter'); submissions = root.FirstMateFormsWidgets?.mountSubmissions(full, { orgId, formId: form.id, heading: false, openProject: options.openProject }) || null; }
      if (mode === 'edit') paint();
      ui.head.drawModes?.();
      drawTools();
    }
    function drawTools(){
      if (!ui?.tools) return;
      const { tools } = ui, press = (id, on) => tools[id].setAttribute('aria-pressed', String(on));
      tools.undo.disabled = !history.undo.length;
      tools.redo.disabled = !history.redo.length;
      press('settings', view.tray === 'open');
      for (const id of Object.keys(WIDTHS)) press(id, view.width === id);
      ui.editing.hidden = view.mode !== 'edit'; ui.restart.hidden = view.mode !== 'try'; ui.widths.hidden = view.mode === 'submissions';
    }
    function buildTools(host){
      ui.tools = {};
      const make = (id, icon, label, run) => {
        const el = doc.createElement('button');
        el.type = 'button'; el.className = 'ffe-ib'; el.title = label; el.dataset.tool = id;
        el.setAttribute('aria-label', label);
        el.innerHTML = `<i class="fas ${icon}" aria-hidden="true"></i>`;
        el.addEventListener('click', run);
        return ui.tools[id] = el;
      };
      const row = (...els) => { const el = doc.createElement('div'); el.className = 'ffe-tools'; el.append(...els); host.append(el); return el; };
      const width = (id) => () => { view.width = id; $('.ffe-page').style.setProperty('--ffe-width', WIDTHS[id] || '100%'); drawTools(); };
      ui.widths = row(make('desktop', 'fa-desktop', T('fe_desktop', 'Computer'), width('desktop')), make('tablet', 'fa-tablet-alt', T('fe_tablet', 'Tablet'), width('tablet')), make('phone', 'fa-mobile-alt', T('fe_phone_width', 'Phone'), width('phone')));
      ui.widths.classList.add('is-widths');
      ui.restart = row(make('restart', 'fa-backward-step', T('fe_restart', 'Start over'), () => live?.reset()));
      ui.editing = row(make('undo', 'fa-rotate-left', T('fe_undo', 'Undo'), undo), make('redo', 'fa-rotate-right', T('fe_redo', 'Redo'), redo),
        make('settings', 'fa-sliders', T('fe_settings', 'Settings'), () => { if (view.tray === 'open') { setTray('closed'); drawOver(); } else select(isSheet() ? 'form' : view.place); }));
      drawTools();
    }

    // ------------------------------------------------------------- opening
    function mount(el, shell){
      const teamOnly = () => draft.settings.staff.enabled && draft.settings.staff.only;
      const head = EF.head({
        source, kind: 'form', icon: 'fa-clipboard-list', start: shell.start, title: shell.title, onHead: shell.onHead, untitled: T('fe_untitled', 'Untitled form'), nameLabel: T('fe_form_name', 'Form name'),
        actions: () => [{ id: 'publish', label: T('fe_publish', 'Publish'), icon: 'fa-rocket', primary: true, busy: view.publishing, disabled: view.publishing || (!!form.published && !form.has_unpublished_changes && saver.state === 'saved'), run: publish }],
        menu: () => [
          ...(teamOnly() ? [] : [{ label: T('fe_add_to_website', 'Add to website'), icon: 'fa-code', run: () => show('embed') }]),
          ...(form.status === 'live' && !teamOnly() ? [{ label: T('fe_open_live', 'Open the live form'), icon: 'fa-arrow-up-right-from-square', run: () => root.open(link(), '_blank', 'noopener') }] : []),
          { label: T('fe_duplicate', 'Duplicate'), icon: 'fa-copy', run: async () => { if (await flush()) void options.duplicate(form); } },
          ...(form.published ? [form.status === 'paused' ? { label: T('fe_resume', 'Resume'), icon: 'fa-play', run: ACTS.resume } : { label: T('fe_pause', 'Pause'), icon: 'fa-pause', run: () => void saveForm({ enabled: false }) }] : []),
          '-', { label: T('fe_delete', 'Delete'), icon: 'fa-trash', danger: true, run: () => void options.remove(form) }
        ]
      });
      const body = doc.createElement('div');
      body.className = 'ffe efr-under';
      Object.assign(body.dataset, { mode: 'edit', tray: view.tray, size: 'side' });
      body.innerHTML = `<div class="ffe-stage"><div class="ffe-strip" role="toolbar" aria-label="${esc(T('fe_steps', 'Steps'))}"></div>
          <button type="button" class="ffe-paused" data-act="resume" title="${esc(T('fe_resume', 'Resume'))}"${form.status === 'paused' ? '' : ' hidden'}><i class="fas fa-play" aria-hidden="true"></i>${esc(T('fe_paused', 'Paused'))}</button>
          <div class="ffe-scroll" tabindex="0" role="region" aria-label="${esc(T('fe_canvas', 'Form'))}"><div class="ffe-page" style="--ffe-width:${WIDTHS[view.width] || '100%'}"><div data-form></div><div data-live hidden></div>
            <div class="ffe-over"><div class="ffe-box is-hover" hidden></div><div data-extras></div><div class="ffe-box is-on" hidden><span class="ffe-acts"></span></div><div class="ffe-drop" hidden></div></div></div></div>
          <div class="ffe-full" hidden></div></div>
        <div class="ffe-side"><aside class="ffe-tray" aria-label="${esc(T('fe_settings', 'Settings'))}"><header class="ffe-thead"></header><div class="ffe-fields"></div></aside></div>`;
      el.append(body);
      ui = { el, body, head };
      view.mode = 'edit';
      head.row(el, { modes: [{ id: 'edit', label: T('fe_edit', 'Edit'), icon: 'fa-pen' }, { id: 'try', label: T('fe_try', 'Try it'), icon: 'fa-play' }, { id: 'submissions', label: T('fe_submissions', 'Submissions'), icon: 'fa-inbox' }], mode: () => view.mode, onMode: setMode, tools: buildTools });
      body.addEventListener('click', onClick);
      body.addEventListener('pointerdown', onDown);
      body.addEventListener('input', onInput);
      body.addEventListener('change', onInput);
      el.addEventListener('keydown', onKey);
      root.addEventListener('keydown', onEscape, true);
      doc.addEventListener('keydown', onLooseKey);
      let size = '';
      const watch = new ResizeObserver(() => {
        const now = body.clientWidth < 760 ? 'sheet' : 'side';
        if (now !== size) {
          size = body.dataset.size = now;
          // Beside the form the tray is there from the start; over it only once something is chosen.
          setTray(now === 'side' || view.place !== 'form' ? 'open' : 'closed');
        }
        drawOver();
      });
      watch.observe(body);
      // The page can grow by itself: a calendar or a picture arrives after it was drawn.
      watch.observe($('[data-form]'));
      // A block is dragged by the editor, also when words on the page are marked.
      body.addEventListener('dragstart', (drag) => drag.preventDefault());
      drawStrip();
      drawTray();
      void startCanvas();
      return {
        refresh: (set) => { const part = clean(set?.show) || clean(set?.place); if (part) show(part); },
        destroy(){
          watch.disconnect();
          root.removeEventListener('keydown', onEscape, true);
          doc.removeEventListener('keydown', onLooseKey);
          doc.fonts?.removeEventListener?.('loadingdone', drawOver);
          canvas?.destroy(); live?.destroy(); submissions?.destroy();
          canvas = live = submissions = null;
          head.destroy();
          ui = null;
        }
      };
    }
    /** What the assistant is told about what is on screen. */
    function about(){
      const at = selectedItem(), step = stepOf(view.page), [what] = parts(view.place);
      const showing = { edit: 'the form, being edited', try: 'the form, being tried out', submissions: 'submissions' }[view.mode];
      const page = view.page === DONE ? 'thank-you page' : step ? `step ${step.index + 1}: ${stepName(step.step, step.index)}`.slice(0, 180) : '';
      if (at) return { form_id: form.id, showing, page, selected_id: at.item.id, selected_kind: at.item.kind, selected_name: itemName(at.item).slice(0, 80) };
      const selected = { intro: 'the form title', step: 'the step', buttons: 'the buttons', done: 'the thank-you message', prices: 'the price estimate', embed: 'the code for the website', issues: 'what is left to finish' }[what];
      return { form_id: form.id, showing, page, ...(selected ? { selected_kind: what, selected_name: selected } : {}) };
    }
    async function start(){
      const token = start.token = {};
      const opened = await EF.workspace(host, {
        orgId, kind: 'form', flowId: 'form_build', subject: { form_id: form.id }, chatWidth: 28, tab: options.tab, back: options.back, context: about,
        widget: { id: 'preview', label: () => T('fe_canvas', 'Form'), layout: 'expanded', mount },
        onTurn: (phase) => { if (phase === 'sent') void saver.flush(); },
        onReply: () => void sync(),
        redraw: () => { workspace?.close(); workspace = null; void start(); }
      });
      if (closed || start.token !== token) opened.close(); else workspace = opened;
    }
    // Opening a form writes nothing: visitors get the company's brand as it is now anyway (forms/service.ts withBrand).
    const ready = start().then(() => { if (options.place && !closed) show(options.place); });
    return {
      ready, show, flush,
      get form(){ return form; },
      /** `drop`: the form is gone, so nothing more is saved. */
      close({ drop = false } = {}){
        if (closed) return Promise.resolve();
        if (drop) void saver.settle(false);
        closed = true;
        const saved = saver.destroy().then(() => { if (saver.dirty) options.toast(T('fe_not_saved', 'The last changes were not saved'), name, false); });
        workspace?.close();
        host.replaceChildren();
        return saved;
      }
    };
  }

  root.FirstMateFormEditor = { open };
})(window);
