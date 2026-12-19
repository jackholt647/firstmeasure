// What a widget's code is given beside its inputs and settings (docs/architecture/document-widgets.md, "Code"). This
// text runs inside the sandbox in front of the widget's own code. `ui` returns ordinary document nodes, so the
// document renderer draws a widget like everything else on the page; `pricing` calls the platform's pricing code.

export const WIDGET_KIT = String.raw`
const __ids = { n: 0 };
const __node = (type, rest) => Object.assign({ id: 'w' + (++__ids.n), type, name: '', frame: { x: 0, y: 0, w: 0, h: 'auto', rotation: 0, z: 0, layout: 'flow' }, style: {}, locks: {}, bind: null, visible: true, props: {} }, rest);
const __colors = { primary: 'var(--fm-primary)', text: 'var(--fm-text)', muted: 'var(--fm-color-muted)', white: '#ffffff', line: '#d9dee7', soft: '#f5f7fa', tint: 'color-mix(in srgb, var(--fm-primary) 9%, white)' };
const __color = (value) => value === undefined || value === null || value === '' ? undefined : (__colors[value] || String(value));
const __pad = (pad) => { if (pad === undefined || pad === null) return [0, 0, 0, 0]; if (typeof pad === 'number') return [pad, pad, pad, pad]; return pad.length === 2 ? [pad[0], pad[1], pad[0], pad[1]] : pad; };
const __size = (node, o) => { if (o.width !== undefined) node.frame.w = o.width; if (o.height !== undefined) node.frame.h = o.height; if (o.grow) node.frame.grow = o.grow === true ? 1 : o.grow; return node; };
const __font = (o) => { const font = { family: o.font === 'display' ? 'var(--fm-display-font)' : 'var(--fm-body-font)', size_pt: o.size || 10, weight: o.weight || 400, color: __color(o.color) || 'var(--fm-text)' }; if (o.upper) font.transform = 'uppercase'; if (o.italic) font.italic = true; return font; };
// Text that shows a value of one of the document's own rows can be typed over where a person edits the document.
const __of = (of) => of && of[0] && typeof of[0].source_path === 'string' && of[0].source_path ? { binding: { kind: 'input', expr: '', path: of[0].source_path + '.' + of[1], value: of[0][of[1]] ?? null, format: of[2] || '' } } : {};
const __kids = (children) => (Array.isArray(children) ? children : [children]).flat(Infinity).filter(Boolean);
const __box = (direction, children, o = {}) => {
  const node = __node('frame', { children: __kids(children) });
  node.props = { background: null, clip: !!o.clip, overflow: 'visible', flow: { direction, gap: o.gap || 0, padding: __pad(o.pad), align: o.align || (direction === 'row' ? 'start' : 'stretch'), wrap: !!o.wrap, ...(o.justify ? { justify: o.justify } : {}) } };
  if (o.fill) node.style.fill = { type: 'solid', color: __color(o.fill) };
  if (o.border) node.style.stroke = { color: __color(o.border === true ? 'line' : o.border), width_pt: o.border_width || 0.75 };
  if (o.radius) node.style.radius = o.radius;
  return __size(node, o);
};
const ui = Object.freeze({
  text: (value, o = {}) => {
    const blocks = Array.isArray(value)
      ? [{ id: 'b' + (++__ids.n), type: 'paragraph', align: o.align || 'left', runs: value.map((run) => typeof run === 'object' && run ? { text: String(run.text ?? ''), weight: run.weight, italic: run.italic, color: __color(run.color), size_pt: run.size } : { text: String(run ?? '') }).map((run) => Object.fromEntries(Object.entries(run).filter((entry) => entry[1] !== undefined))) }]
      : o.of ? [{ id: 'b' + (++__ids.n), type: 'paragraph', align: o.align || 'left', runs: [{ text: String(value ?? ''), ...__of(o.of) }] }]
      : String(value ?? '').split('\n').map((text) => ({ id: 'b' + (++__ids.n), type: 'paragraph', align: o.align || 'left', runs: [{ text }] }));
    const node = __node('text', { anchor: 'flow' });
    node.style = { font: __font(o) };
    node.props = { blocks, valign: 'top', auto_fit: false, line_height: o.line_height || 1.35, letter_spacing: o.spacing || 0 };
    return __size(node, o);
  },
  stack: (children, o) => __box('column', children, o),
  row: (children, o) => __box('row', children, { gap: 8, ...(o || {}) }),
  rows: (children, o = {}) => __size(__node('repeater', { children: __kids(children).map((child, index) => o.header && index === 0 ? { ...child, component: 'row_header' } : child), props: { source: 'rows', component: 'row', layout: { direction: 'column', columns: o.columns || 1, gap_pt: o.gap || 0 }, break_rules: { repeat_header: !!o.header, min_rows_per_segment: 2 } } }), o),
  line: (o = {}) => { const node = __box('row', [], { gap: 0, fill: o.color || 'line' }); node.frame.h = o.weight || 0.75; if (o.width) node.frame.w = o.width; return node; },
  space: (height) => { const node = __box('row', [], { gap: 0 }); node.frame.h = height; return node; },
  bar: (share, o = {}) => {
    if (o.grow || o.start !== undefined) {
      const height = o.height || 8, radius = o.radius === undefined ? height / 2 : o.radius, start = Math.max(0, Math.min(1, Number(o.start) || 0)), part = Math.max(0, Math.min(1 - start, Number(share) || 0)), rest = 1 - start - part;
      const piece = (grow, fill) => grow > 0.0005 ? __box('row', [], { gap: 0, grow, height, ...(fill ? { fill, radius } : {}) }) : null;
      return __box('row', [piece(start), piece(part, o.color || 'primary'), piece(rest)], { width: o.grow ? undefined : o.width || 200, grow: o.grow, height, gap: 0, radius, ...(o.track === 'none' ? {} : { fill: o.track || 'soft' }), clip: true });
    }
    const width = o.width || 200, part = Math.max(0, Math.min(1, Number(share) || 0)), height = o.height || 8; const fill = __box('row', [], { gap: 0, width: Math.max(0.01, width * part), height, fill: o.color || 'primary', radius: height / 2 }); return __box('row', [fill], { width, height, gap: 0, fill: o.track || 'soft', radius: height / 2, clip: true });
  },
  image: (media, o = {}) => { if (!media) return null; const node = __node('image', {}); node.frame.w = o.width || 120; node.frame.h = o.height || 90; node.props = { media: typeof media === 'string' ? { url: media } : media, fit: o.fit || 'cover' }; if (o.radius) node.style.radius = o.radius; return node; },
  money: (cents, o = {}) => { const value = Math.round(Number(cents) || 0), whole = Math.floor(Math.abs(value) / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ','), rest = String(Math.abs(value) % 100).padStart(2, '0'); return (value < 0 ? '-$' : '$') + whole + (o.cents === false && rest === '00' ? '' : '.' + rest); },
  number: (value, places) => { const n = Number(value); if (value === null || value === '' || !Number.isFinite(n)) return ''; const fixed = places === undefined ? String(Math.round(n * 100) / 100) : n.toFixed(places); const [a, b] = fixed.split('.'); return a.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (b ? '.' + b : ''); },
  date: (value) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || '')); return m ? ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][Number(m[2]) - 1] + ' ' + Number(m[3]) + ', ' + m[1] : String(value || ''); }
});
const __pricing = (op, value) => api.actions.invoke('pricing', { op, ...value });
const pricing = Object.freeze({
  total: async (rows) => (await __pricing('total', { rows: rows || [] })).cents,
  line: async (row) => (await __pricing('line', { row })).cents,
  percent: async (cents, percent) => (await __pricing('percent', { cents, percent })).cents,
  schedule: async (rows, total_cents) => (await __pricing('schedule', { rows: rows || [], total_cents })).rows,
  document: async () => await __pricing('document', {})
});
const settings = state.settings || {};
`;

/** The same helpers, as the assistant is told about them. */
export const WIDGET_KIT_GUIDE = `ui.stack(children, {gap, pad, fill, border, radius, width, align}) and ui.row(children, {gap=8, pad, align, justify, ...}) lay out; pad is a number, [vertical, horizontal] or [top, right, bottom, left], in points.
ui.text(value, {size=10, weight=400, color, align, width, grow, font:'display', upper, italic, line_height}); value may be a list of runs [{text, weight, color, size}]. of:[row, 'quantity', 'qty'] (third: 'qty' for a quantity, 'money' for an amount, nothing for words) says the text is that field of one of the document's rows, so it can be typed over while a document is edited: use it for names, quantities, descriptions and amounts of the job's lines. A template's column can be narrower or wider than the picture, so never work out a width from the page: in a row, give every column but one a width and that one grow:true.
ui.rows(children, {gap, header:true, columns}) is the list that may break across pages: use it for every list of data. header:true repeats the first child at the top of each page.
ui.line({color, weight}), ui.space(points), ui.bar(share 0..1, {grow:true or width, height, color, start, track:'none'}) (start 0..1 is where the filled part begins, for a timeline: bars of one scale in rows whose other columns have the same widths; grow:true fills what the row has left, so it always fits), ui.image(media, {width, height, fit, radius}).
ui.money(cents), ui.number(value, places), ui.date(iso).
Colours: 'primary' (the company's), 'tint' (a light wash of it), 'text', 'muted', 'line', 'soft', 'white', or #hex. Use the named ones so the theme reaches the widget. A page is about 540 points wide.
Money, all awaited: pricing.total(rows), pricing.line(row), pricing.percent(cents, percent), pricing.schedule(rows, totalCents) (payment rows with percent or amount, back with amount_cents), pricing.document() ({subtotal_cents, adjustments_cents, tax_cents, total_cents}). Never add, multiply or take a percent of money yourself: the run is refused.`;
