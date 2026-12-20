// Uses the template editor the way a restless person would: picks things, drags and resizes them, types, switches
// modes, zooms, scrolls, undoes. After every step, and while things move, what is drawn over the page must belong to
// what is selected and fit it, and an item must stay exactly where it was let go. A step is a name and four numbers,
// so a run can be repeated, cut shorter and replayed. (docs/architecture/document-templates.md, "Selection")
import type { Page } from "playwright-core";

export type Step = { op: string; n: number[] };
const OPS: [string, number][] = [["pick", 10], ["anywhere", 4], ["value", 9], ["words", 5], ["empty", 2], ["drag", 12], ["resize", 12], ["layout", 12], ["type", 3], ["mode", 4], ["zoom", 3], ["scroll", 3], ["undo", 3], ["redo", 2], ["tray", 2], ["lines", 2], ["keys", 4], ["also", 3], ["insert", 2], ["escape", 1]];

/** How often each kind of step had something to do, so that a run that does nothing cannot pass for a good one. */
export const done: Record<string, number> = {};
const did = (name: string) => { done[name] = (done[name] || 0) + 1; };

/** The same numbers for the same seed, everywhere. */
export function dice(seed: number) {
  let at = seed >>> 0;
  return () => { at = (at + 0x6d2b79f5) >>> 0; let t = at; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export function plan(seed: number, length: number): Step[] {
  const roll = dice(seed), total = OPS.reduce((sum, [, weight]) => sum + weight, 0);
  return Array.from({ length }, () => { let at = roll() * total; const op = OPS.find(([, weight]) => (at -= weight) < 0)![0]; return { op, n: [roll(), roll(), roll(), roll()] }; });
}

/** What the page is asked, in one place. Runs in the browser. */
export async function teach(page: Page) {
  await page.evaluate(() => {
    const w = window as any, editor = w.handle.editor, M = w.FMDocModel;
    const stage = () => document.querySelector(".fmde-stage")!, pages = () => [...stage().querySelectorAll(".fmdoc-page")];
    const plain = (id: string) => id.replace(/::part\d+$/, "").replace(/__r\d+$/, "");
    const frames = (count: number) => new Promise<void>((done) => { const next = () => count-- > 0 ? requestAnimationFrame(next) : done(); next(); });
    const canvas = () => document.querySelector(".fmde-canvas")!.getBoundingClientRect();
    const box = (id: string) => {
      const element = [...stage().querySelectorAll(`[data-node-id="${CSS.escape(id)}"],[data-node-id="${CSS.escape(id)}::part0"]`)].find((item) => !item.closest('[data-chrome="true"]') && item.getClientRects().length);
      const pageEl = element?.closest(".fmdoc-page"); if (!element || !pageEl) return null;
      const at = element.getBoundingClientRect(), on = pageEl.getBoundingClientRect(), scale = on.width / (pageEl as HTMLElement).offsetWidth;
      return { page: pages().indexOf(pageEl), x: (at.left - on.left) / scale, y: (at.top - on.top) / scale, w: at.width / scale, h: at.height / scale, pw: on.width / scale, ph: on.height / scale };
    };
    const items = () => {
      const seen = new Set<string>(), found: Element[] = [];
      for (const element of stage().querySelectorAll("[data-node-id][data-node-type]")) {
        const id = plain(element.getAttribute("data-node-id")!), hit = M.findNode(editor.getDocument(), id);
        if (seen.has(id) || !hit || element.closest('[data-chrome="true"]') || !/^(widget|image|table|repeater|component_ref|shape)$/.test(hit.node.type) && hit.node.anchor !== "page") continue;
        if (element.parentElement?.closest("[data-node-type=widget],[data-node-type=table],[data-node-type=repeater],[data-node-type=component_ref]")) continue;
        seen.add(id); if (element.getClientRects().length) found.push(element);
      }
      return found;
    };
    // As it was when the button went down: the pages may still be gliding into place.
    addEventListener("pointerdown", (event) => { w.__down = new Map(); for (const element of stage().querySelectorAll("[data-node-id]")) { const id = plain(element.getAttribute("data-node-id")!), at = element.getBoundingClientRect(); if (at.width && (!w.__down.has(id) || event.clientY >= at.top && event.clientY <= at.bottom && event.clientX >= at.left && event.clientX <= at.right)) w.__down.set(id, { fx: (event.clientX - at.left) / at.width, fy: (event.clientY - at.top) / at.height }); } }, true);
    // Read as the button comes up: near an edge the pages go on scrolling until then.
    addEventListener("pointerup", () => { const line = stage().querySelector(".fmde-doc-guide-drop"); w.__line = line ? w.__t.order(editor.selection()[0]) : null; }, true);
    w.__t = {
      frames, box, problems: () => editor.outlineProblems(), doc: () => JSON.stringify(editor.getDocument()), mode: () => editor.getMode(), selection: () => editor.selection(), steps: () => editor.outlineSteps(),
      free: (id: string) => { const hit = M.findNode(editor.getDocument(), id); return !!hit && hit.node.anchor === "page"; },
      pages: () => pages().length,
      /** Remembers where each selected item is held, as a part of it. */
grab(ids: string[]) { w.__grab = ids.map((id) => w.__down?.get(id)); },
      /** What is wrong with the item in the hand: not under it, or words selected. "none" while nothing is carried. */
      carried(x: number, y: number) {
        const held = [...document.querySelectorAll(".fmde-lift-item")]; if (!held.length) return "none";
        if (getSelection()!.toString()) return `text is selected: ${getSelection()!.toString().slice(0, 40)}`;
        if (document.querySelector(".fmde-header-chip")?.getClientRects().length) return "header options are open";
        if (held.length !== w.__grab.length) return "";
        for (const [index, item] of held.entries()) { const at = item.getBoundingClientRect(), hold = w.__grab[index], away = hold && Math.hypot(at.left + hold.fx * at.width - x, at.top + hold.fy * at.height - y); if (away > 1) return `the point held is ${away.toFixed(1)}px from the cursor at ${editor.zoom()}`; }
        return "";
      },
      /** The text's paragraphs and the items between them, in order, and how many are above the line that shows where the held one goes. */
      order(self: string) {
        const found = new Map<string, { top: number; bottom: number; left: number; width: number }>();
        for (const piece of stage().querySelectorAll('[data-chain] > [data-node-id],[data-fmdoc-paginate] > [data-node-id],[data-page-region="body"] > [data-node-id]')) {
          if (piece.closest('[data-chrome="true"],[data-page-region^=header],[data-page-region^=footer]') || !piece.getClientRects().length) continue;
          const blocks = piece.getAttribute("data-node-type") === "text" ? [...piece.querySelectorAll("[data-block-id]")] : [];
          for (const part of blocks.length ? blocks : [piece]) { const key = blocks.length ? part.getAttribute("data-block-id")! : plain(piece.getAttribute("data-node-id")!); if (M.findNode(editor.getDocument(), key)?.node.anchor !== "page") { const at = part.getBoundingClientRect(); found.set(key, { top: found.get(key)?.top ?? at.top, bottom: at.bottom, left: at.left, width: at.width }); } }
        }
        const keys = [...found.keys()], line = stage().querySelector(".fmde-doc-guide-drop")?.getBoundingClientRect(), rest = keys.filter((key) => key !== self);
        return { rest, at: rest.slice(0, keys.indexOf(self)).length, line: line ? rest.flatMap((key, index) => { const is = found.get(key)!, y = line.top + line.height / 2; return Math.abs(is.left - line.left) > 2 || Math.abs(is.width - line.width) > 2 ? [] : Math.abs(is.top - y) < 2 ? [index] : Math.abs(is.bottom - y) < 2 ? [index + 1] : []; }) : null };
      },
      line: () => w.__line,
      resting: () => !document.querySelector(".fmde-lift,.fmde-carrying,.fmde-settling"),
      /** How many filled-in values the document has. */
      values() { let count = 0; const look = (value: any) => { if (Array.isArray(value)) value.forEach(look); else if (value && typeof value === "object") { if (Array.isArray(value.runs)) for (const run of value.runs) count += (String(run.text || "").match(/\{\{/g) || []).length + (run.bind ? 1 : 0); Object.values(value).forEach(look); } }; look(editor.getDocument()); return count; },
      /** A filled-in value a person could click, after scrolling it into view. */
      async value(pick: number) {
        const list = [...stage().querySelectorAll<HTMLElement>(".fmde-docedit .fmdoc-run--sample")].filter((item) => item.getClientRects().length && item.textContent!.trim() && !item.hasAttribute("data-fmdoc-token-tail") && !item.closest('[data-chrome="true"],[data-node-type=widget]')), element = list[Math.floor(pick * list.length)]; if (!element) return null;
        const view = canvas(); let at = element.getClientRects()[0]!; if (at.top < view.top + 30 || at.bottom > view.bottom - 30) { element.scrollIntoView({ block: "center" }); await frames(2); at = element.getClientRects()[0]!; }
        const x = at.left + at.width / 2, y = at.top + at.height / 2; return document.elementFromPoint(x, y) === element ? { x, y, expr: element.getAttribute("data-fmdoc-token") } : null;
      },
      held: () => { const sel = getSelection()!, part = sel.rangeCount && sel.getRangeAt(0).cloneContents(); return { boxes: document.querySelectorAll(".fmde-fieldbox").length, values: part ? part.querySelectorAll(".fmdoc-run--sample:not([data-fmdoc-token-tail])").length : 0 }; },
      clip(type: string) { const data = type === "paste" ? w.__clip : new DataTransfer(); if (type !== "paste") w.__clip = data; const node = getSelection()!.anchorNode!; (node.nodeType === 1 ? node as Element : node.parentElement!).dispatchEvent(new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true })); },
      /** A point on an item that a person could click, after scrolling it into view. */
      async point(pick: number, kind: string, dx: number, dy: number) {
        const list = kind === "words" ? [...stage().querySelectorAll(".fmdoc-text [data-block-id]")].filter((item) => item.getClientRects().length && item.textContent!.trim() && !item.closest('[data-chrome="true"],[data-node-type=widget]')) : items();
        const element = list[Math.floor(pick * list.length)]; if (!element) return null;
        const rect = () => element.getBoundingClientRect(), view = canvas();
        if (rect().top < view.top + 40 || rect().bottom > view.bottom - 40) { element.scrollIntoView({ block: "center" }); await frames(2); }
        const at = rect(), x = at.left + at.width * (0.1 + dx * 0.8), y = at.top + at.height * (0.1 + dy * 0.8), top = document.elementFromPoint(x, y);
        return { x: Math.min(Math.max(x, view.left + 5), view.right - 20), y: Math.min(Math.max(y, view.top + 5), view.bottom - 20), id: plain(element.closest("[data-node-id]")!.getAttribute("data-node-id")!), over: !!top && stage().contains(top) };
      },
      middle(id: string) {
        const outline = [...document.querySelectorAll(".fmde-selbox.single,.fmde-doc-object-chrome:not(.fmde-doc-object-group-member)")][0] || stage().querySelector(`[data-node-id="${CSS.escape(id)}"]`);
        if (!outline) return null; const view = canvas();
        if (outline.getBoundingClientRect().top < view.top + 30 || outline.getBoundingClientRect().bottom > view.bottom - 30) outline.scrollIntoView({ block: "center" });
        const at = outline.getBoundingClientRect(), tries = [[.5, .5], [.2, .5], [.8, .5], [.5, .2], [.5, .8], [.1, .1], [.9, .9], [.1, .9], [.9, .1]];
        for (const [fx, fy] of tries) { const x = at.left + at.width * fx!, y = at.top + at.height * fy!; if (x > view.left && x < view.right - 16 && y > view.top && y < view.bottom - 16) { const top = document.elementFromPoint(x, y); if (top && stage().contains(top) && !top.closest("button,input,.fmde-handle,.fmde-doc-object-resize")) return { x, y }; } }
        return null;
      },
      async handle(pick: number) {
        const list = [...document.querySelectorAll(".fmde-selbox .fmde-handle,.fmde-doc-object-resize:not(.fmde-resize-locked),.fmde-img-handle")]; const element = list[Math.floor(pick * list.length)]; if (!element) return null;
        const view = canvas(), inside = () => { const at = element.getBoundingClientRect(); return at.top > view.top + 8 && at.bottom < view.bottom - 18 && at.left > view.left + 2 && at.right < view.right - 16; };
        if (!inside()) { element.scrollIntoView({ block: "center" }); await frames(2); }
        const now = element.isConnected ? element : [...document.querySelectorAll(".fmde-selbox .fmde-handle,.fmde-doc-object-resize:not(.fmde-resize-locked),.fmde-img-handle")][Math.floor(pick * list.length)]; if (!now) return null;
        const at = now.getBoundingClientRect(), x = at.left + at.width / 2, y = at.top + at.height / 2;
        return x > view.left && x < view.right - 16 && y > view.top && y < view.bottom - 16 && document.elementFromPoint(x, y) === now ? { x, y, name: now.className } : null;
      },
      /** A point in the text area of a page in view that is neither words nor an item, and what a click there should do. */
      blank(a: number, b: number) {
        const view = canvas(), bodies = [...stage().querySelectorAll('[data-page-region="body"], .fmdoc-page')].filter((element) => { const at = element.getBoundingClientRect(); return at.bottom > view.top + 40 && at.top < view.bottom - 40 && at.width > 40; });
        const body = bodies.find((element) => element.matches('[data-page-region="body"]')) || bodies[0]; if (!body) return null;
        const at = body.getBoundingClientRect(), x = at.left + 4 + a * (at.width - 8), y = Math.max(at.top, view.top + 40) + 4 + b * (Math.min(at.bottom, view.bottom - 40) - Math.max(at.top, view.top + 40) - 8);
        const hit = document.elementFromPoint(x, y) as HTMLElement | null;
        if (!hit || !stage().contains(hit) || hit.closest('.fmde-docedit,.fmdoc-block,.fmdoc-text,[data-node-type="text"],[data-node-type="component_ref"],[data-node-type="widget"],[data-node-type="image"],[data-node-type="table"],[data-node-type="repeater"],[data-node-type="shape"],[data-chrome],.fmde-after-slot,[data-fmdoc-interactive]')) return null;
        const region = hit.closest("[data-page-region]"); if (region && region.getAttribute("data-page-region") !== "body") return null;
        return { x, y };
      },
      caret: () => { const active = document.activeElement; return !!active && !!active.closest(".fmde-docedit,.fmde-after-slot"); },
      empty(a: number, b: number) { const view = canvas(); return { x: view.left + 6 + a * 30, y: view.top + 60 + b * (view.height - 120) }; },
      insert(a: number, b: number) {
        const node = M.createNode(a < 0.5 ? "shape" : "image", { props: a < 0.5 ? { shape: "rect" } : { media: { url: "/libraries/brand-kit/none.png" }, fit: "contain" }, frame: { x: 60 + b * 300, y: 80 + a * 400, w: 120, h: 70, z: 1 }, anchor: "page" });
        editor.apply({ type: "node.insert", node, page_id: editor.getDocument().pages[0].id });
      },
      scroll(a: number, b: number) { const element = document.querySelector(".fmde-canvas")!; element.scrollTop = a * (element.scrollHeight - element.clientHeight); element.scrollLeft = b * 40; },
      lines(a: number) { const range = [...document.querySelectorAll<HTMLInputElement>(".fmde-tray-range input")].at(-1); if (!range?.getClientRects().length) return false; range.value = String(Number(range.min) + Math.round(a * (Number(range.max) - Number(range.min)))); range.dispatchEvent(new Event("input", { bubbles: true })); range.dispatchEvent(new Event("change", { bubbles: true })); return true; },
      /** The document as a customer sees it: the same renderer, on its own, from what would be saved. */
      async customer(ids: string[]) {
        const holder = document.createElement("div"); holder.style.cssText = "position:absolute;left:-9000px;top:0"; document.body.append(holder);
        const view = w.FMDocRenderer.render(holder, { document: w.handle.editor.getDocument(), mode: "static", applyThemeMargins: false }); await view.ready; await frames(3);
        const found = ids.map((id) => { const element = [...holder.querySelectorAll(`[data-node-id="${CSS.escape(id)}"]`)][0] as HTMLElement, pageEl = element?.closest(".fmdoc-page") as HTMLElement; if (!element || !pageEl) return null; const at = element.getBoundingClientRect(), on = pageEl.getBoundingClientRect(); return { id, x: at.left - on.left, y: at.top - on.top, w: at.width, h: at.height }; });
        view.destroy?.(); holder.remove(); return found;
      }
    };
  });
}

type Box = { page: number; x: number; y: number; w: number; h: number; pw: number; ph: number } | null;
const ask = <T>(page: Page, name: string, ...args: unknown[]): Promise<T> => page.evaluate(([name, args]: any[]) => (window as any).__t[name](...args), [name, args]) as Promise<T>;
const off = (a: NonNullable<Box>, b: NonNullable<Box>) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.w - b.w), Math.abs(a.h - b.h));

export async function drag(page: Page, from: { x: number; y: number }, dx: number, dy: number, during: () => Promise<void>, wrong: string[] = [], roll = 0) {
  await page.mouse.move(from.x, from.y); await page.mouse.down(); await ask(page, "grab", await ask(page, "selection"));
  const under = async (when: string, x: number, y: number) => { const said = await ask<string>(page, "carried", x, y); if (said && said !== "none") wrong.push(`${when}: ${said}`); };
  for (let step = 1; step <= 4; step++) {
    const x = from.x + dx * step / 4, y = from.y + dy * step / 4;
    await page.mouse.move(x, y); await under(`move ${step}`, x, y);
    if (step === 2) await during();
    if (step === 3 && roll) { await page.mouse.wheel(0, (roll - 0.5) * 900); await ask(page, "frames", 4); await under("after the wheel", x, y); }
    if (step === 3 && roll > 0.8) { await page.evaluate((zoom) => (window as any).handle.editor.zoom(zoom), 0.5 + roll / 2); await ask(page, "frames", 3); await under("after a zoom", x, y); }
  }
  await ask(page, "frames", 2);
}
export async function settled(page: Page) { await page.waitForFunction(() => (window as any).__t.resting(), null, { timeout: 5000 }); await ask(page, "frames", 3); await page.waitForTimeout(40); await ask(page, "frames", 2); }

/** Does one step; says what went wrong, or "". */
export async function act(page: Page, step: Step): Promise<string> {
  const [a, b, c, d] = step.n as [number, number, number, number], wrong: string[] = [];
  const check = async (when: string) => { const found = await ask<string[]>(page, "problems"); if (found.length) wrong.push(`${when}: ${found.join("; ")}`); };
  const gesture = async (kind: string, from: { x: number; y: number } | null, dx: number, dy: number) => {
    if (!from) { did(`${kind}: nothing to hold`); return; }
    let ids = await ask<string[]>(page, "selection"); const before = await ask<string>(page, "doc"), start = await Promise.all(ids.map((id) => ask<Box>(page, "box", id)));
    const loose = await Promise.all(ids.map((id) => ask<boolean>(page, "free", id)));
    const inText = kind === "moving" && ids.length === 1 && !loose[0] && await ask(page, "mode") === "doc" ? ids[0]! : "";
    await drag(page, from, dx, dy, async () => { await ask(page, "frames", 1); await check(`while ${kind}`); }, wrong, kind === "moving" && a < 0.5 ? a * 2 : 0);
    // Something in front of it was taken hold of instead: nothing is said about the first.
    const held = await ask<string[]>(page, "selection"); if (held.join() !== ids.join()) ids = [];
    const released = await Promise.all(ids.map((id) => ask<Box>(page, "box", id)));
    const pagesHeld = await ask(page, "pages"); await page.mouse.up(); await settled(page);
    const order = inText ? await ask<{ rest: string[]; at: number; line: number[] | null } | null>(page, "line") : null;
    if (order?.line && ids.length) { const now = await ask<typeof order>(page, "order", inText); did("dropped in the text"); if (!order.line.includes(now!.at) || now!.rest.join() !== order.rest.join()) wrong.push(`the line showed place ${order.line}, ${inText} is at ${now!.at}`); }
    const after = await ask<string>(page, "doc"), landed = await Promise.all(ids.map((id) => ask<Box>(page, "box", id)));
    for (let at = 0; at < ids.length; at++) {
      const was = released[at], is = landed[at], first = start[at], id = ids[at]!; if (!was || !is) { if (was && !is) wrong.push(`${id} is gone after ${kind}`); continue; }
      if (!(await ask<boolean>(page, "free", id))) continue;
      // Beside words that move, because something in the text was resized with it: it goes with them.
      const carried = kind === "resizing" && loose.includes(false) && await page.evaluate((id) => !!(window as any).FMDocModel.findNode((window as any).handle.editor.getDocument(), id)?.node.props?.near, id);
      if (!carried && (off(was, is) > 1 || was.page !== is.page)) wrong.push(`${id} let go at ${JSON.stringify(was)} landed at ${JSON.stringify(is)} of ${pagesHeld} then ${await ask(page, "pages")} pages`);
      if (is.x >= is.pw || is.y >= is.ph || is.x + is.w <= 0 || is.y + is.h <= 0) wrong.push(`${id} is off its page: ${JSON.stringify(is)}`);
      if (kind === "moving" && first && loose[at] && (Math.abs(first.w - is.w) > 1 || Math.abs(first.h - is.h) > 1)) wrong.push(`${id} changed size by moving: ${JSON.stringify(first)} ${JSON.stringify(is)}`);
    }
    did(after !== before ? `${kind} in ${await ask(page, "mode")}${landed.some((box, at) => box && start[at] && box.page !== start[at]!.page) ? " to another page" : ""}` : `${kind}: no change`);
    if (after !== before) {
      const handle = (name: string) => page.evaluate((name) => (window as any).handle.editor[name](), name);
      await handle("undo"); await settled(page); if (await ask<string>(page, "doc") !== before) wrong.push(`undo after ${kind} did not put everything back`);
      await handle("redo"); await settled(page); if (await ask<string>(page, "doc") !== after) wrong.push(`redo after ${kind} is not what was done`);
    }
  };
  const selection = await ask<string[]>(page, "selection"), far = () => [(b - 0.5) * 700, (c - 0.5) * 900] as const;
  if (step.op === "pick" || step.op === "words") { const at = await ask<any>(page, "point", a, step.op, b, c); if (at?.over) { did(step.op); await page.mouse.click(at.x, at.y); await page.waitForTimeout(30); await check("while the tray opens"); } }
  if (step.op === "value" && await ask(page, "mode") === "doc") {
    const at = await ask<any>(page, "value", a), kind = ["look", "beside", "away", "nearly", "copy", "more"][Math.floor(b * 6)]!;
    if (at) {
      did(`value ${kind}`); await page.mouse.click(at.x, at.y); await settled(page);
      const held = await ask<any>(page, "held"), was = await ask<string>(page, "doc"), had = await ask<number>(page, "values"); let more = 0;
      if (held.boxes < 1 || held.values !== 1) wrong.push(`a click on ${at.expr} took ${JSON.stringify(held)}`);
      if (kind === "look") await page.keyboard.press(["Control+b", "Control+i", "Control+u"][Math.floor(c * 3)]!);
      if (kind === "beside") { await page.keyboard.press(c < 0.5 ? "ArrowLeft" : "ArrowRight"); await page.keyboard.type("x"); }
      if (kind === "away") { await page.keyboard.press(c < 0.5 ? "Backspace" : "Delete"); more = -1; }
      if (kind === "nearly") { await page.keyboard.press(c < 0.5 ? "ArrowLeft" : "ArrowRight"); await page.keyboard.press(c < 0.5 ? "Delete" : "Backspace"); await settled(page); if (await ask<string>(page, "doc") !== was) wrong.push(`one press beside ${at.expr} changed the document`); if (!(await ask<any>(page, "held")).boxes) wrong.push(`one press beside ${at.expr} did not take hold of it`); }
      if (kind === "copy") { await ask(page, "clip", c < 0.5 ? "copy" : "cut"); await settled(page); if (c < 0.5) await page.keyboard.press("ArrowRight"); await ask(page, "clip", "paste"); more = c < 0.5 ? 1 : 0; }
      if (kind === "more") { for (let press = 0; press < 1 + Math.floor(c * 5); press++) await page.keyboard.press(d < 0.5 ? "Shift+ArrowRight" : "Shift+ArrowLeft"); await settled(page); await check("with more selected"); await page.keyboard.press("Control+i"); }
      // What is typed is written down after a short pause.
      for (let wait = 0; wait < 20 && kind !== "nearly" && await ask<string>(page, "doc") === was; wait++) await page.waitForTimeout(50);
      await settled(page); const now = await ask<string>(page, "doc"), has = await ask<number>(page, "values");
      if (has !== had + more) wrong.push(`${kind} (${c}) on ${at.expr}: ${had} filled-in values became ${has}`);
      if (now !== was) {
        for (let press = 0; press < 6 && await ask<string>(page, "doc") !== was; press++) { await page.evaluate(() => (window as any).handle.editor.undo()); await settled(page); }
        if (await ask<string>(page, "doc") !== was) wrong.push(`undo after ${kind} (${c}) on ${at.expr} did not put everything back`);
        await check("after undo"); await page.evaluate(() => (window as any).handle.editor.redo());
      } else if (kind !== "nearly" && kind !== "more" && !(kind === "copy" && c >= 0.5 /* cut and put straight back */)) wrong.push(`${kind} (${c}) on ${at.expr} changed nothing`);
    }
  }
  if (step.op === "also") { const at = await ask<any>(page, "point", a, "items", b, c); if (at?.over) { await page.keyboard.down("Shift"); await page.mouse.click(at.x, at.y); await page.keyboard.up("Shift"); } }
  // Anywhere in the text area that is not words or an item, in Doc: the caret goes to the nearest place in the text, and
  // what is typed or a page break there is one step.
  if (step.op === "anywhere" && await ask(page, "mode") === "doc" && !selection.length) {
    const at = await ask<any>(page, "blank", a, b);
    if (at) {
      // Words typed a moment ago are written when the typing pauses: before, not as part of this click.
      await page.waitForTimeout(250); await settled(page);
      const was = await ask<string>(page, "doc"); await page.mouse.click(at.x, at.y); await settled(page);
      if (await ask<boolean>(page, "caret")) {
        did("anywhere");
        if (await ask<string>(page, "doc") !== was) { wrong.push(`a click at ${at.x},${at.y} changed the document`); if (process.env.EDITOR_DIFF) { const now = await ask<string>(page, "doc"); let i = 0; while (i < was.length && was[i] === now[i]) i++; console.log("DIFF", was.slice(Math.max(0, i - 400), i + 300), "\n----\n", now.slice(Math.max(0, i - 400), i + 300)); } }
        if (c < 0.5) await page.keyboard.type("z"); else await page.keyboard.press("Control+Enter");
        await page.waitForTimeout(250); await settled(page); await check(c < 0.5 ? "typed after a click in the page" : "a page break after a click in the page");
        if (await ask<string>(page, "doc") === was) wrong.push(`${c < 0.5 ? "typing" : "a page break"} after a click at ${at.x},${at.y} changed nothing`);
        else { await page.evaluate(() => (window as any).handle.editor.undo()); await settled(page); if (await ask<string>(page, "doc") !== was) wrong.push(`one undo did not take back ${c < 0.5 ? "the typing" : "the page break"} after a click in the page`); }
      } else wrong.push(`a click at ${at.x},${at.y} in the page put no caret anywhere`);
    }
  }
  if (step.op === "empty") { const at = await ask<any>(page, "empty", a, b); await page.mouse.click(at.x, at.y); }
  if (step.op === "drag" && selection.length) { await page.evaluate((zoom) => (window as any).handle.editor.zoom(zoom), [0.5, 0.71, 1, 1.5][Math.floor(d * 1000) % 4]!); await settled(page); }
  if (step.op === "drag" && selection.length) await gesture("moving", await ask(page, "middle", selection[0]), ...(d < 0.3 ? [far()[0] / 8, far()[1] / 8] as const : far()));
  if (step.op === "resize" && selection.length) await gesture("resizing", await ask(page, "handle", a), (b - 0.5) * (d < 0.5 ? 120 : 500), (c - 0.5) * (d < 0.5 ? 120 : 500));
  if (step.op === "layout" && selection.length === 1) {
    const id = selection[0]!, wanted = ["flow", "inline", "front", "behind"][Math.floor(a * 4)], button = page.locator(`[data-widget-layout=${wanted}]:visible`).first();
    if (await button.count()) {
      did(`layout ${wanted}`);
      const before = await ask<Box>(page, "box", id), was = await ask<string>(page, "doc"); await button.dispatchEvent("click"); await settled(page); const after = await ask<Box>(page, "box", id);
      if (!after) wrong.push(`${id} is gone after ${wanted}`);
      // Text that only ran on to this page because of the item no longer does: there is no such page to be on.
      else if (before && before.page >= await ask<number>(page, "pages")) did(`layout ${wanted}: its page went`);
      else if (before && (wanted === "front" || wanted === "behind") && before.y + before.h <= before.ph + 1 && before.x >= -1 && before.x + before.w <= before.pw + 1 && Math.max(Math.abs(before.x - after.x), Math.abs(before.y - after.y)) > 1 && !/__r/.test(id)) wrong.push(`${wanted} moved ${id}: ${JSON.stringify(before)} to ${JSON.stringify(after)}`);
      const now = await ask<string>(page, "doc"); if (now !== was) { await page.evaluate(() => (window as any).handle.editor.undo()); await settled(page); if (await ask<string>(page, "doc") !== was) wrong.push(`undo after ${wanted} did not put everything back`); await page.evaluate(() => (window as any).handle.editor.redo()); await settled(page); }
    }
  }
  if (step.op === "type") { const at = await ask<any>(page, "point", a, "words", b, c); if (at?.over) { if (await ask(page, "mode") === "visual") await page.mouse.dblclick(at.x, at.y); else await page.mouse.click(at.x, at.y); await page.keyboard.type(d < 0.5 ? "ab" : "c "); if (await ask(page, "mode") === "visual") await page.keyboard.press("Escape"); } }
  if (step.op === "mode") { await page.evaluate((mode) => (window as any).handle.editor.setMode(mode), ["doc", "visual", "doc", "visual", "preview"][Math.floor(a * 5)]); await ask(page, "frames", 1); await check("just after the mode"); }
  if (step.op === "zoom") await page.evaluate((zoom) => (window as any).handle.editor.zoom(zoom), [0.5, 0.75, 1, 1.4, "fit-width"][Math.floor(a * 5)]);
  if (step.op === "scroll") await ask(page, "scroll", a, b);
  if (step.op === "undo" || step.op === "redo") await page.evaluate((name) => (window as any).handle.editor[name](), step.op);
  if (step.op === "tray") { const close = page.locator(".fmde-tray-x:visible").last(); if (await close.count()) { await close.evaluate((button: HTMLElement) => button.click()).catch(() => {}); for (let at = 0; at < 3; at++) { await ask(page, "frames", 2); await check("while the tray closes"); } } }
  if (step.op === "lines") await ask(page, "lines", a);
  if (step.op === "insert") await ask(page, "insert", a, b);
  if (step.op === "escape") await page.keyboard.press("Escape");
  if (step.op === "keys" && selection.length && !(await page.evaluate(() => !!document.activeElement?.closest("input,select,textarea,[contenteditable=true]")))) {
    const id = selection[0]!, before = await ask<Box>(page, "box", id); await page.keyboard.press(a < 0.5 ? "ArrowDown" : "ArrowRight", { delay: 5 }); await settled(page); const after = await ask<Box>(page, "box", id);
    if (before && after && await ask<boolean>(page, "free", id) && Math.abs(after.x - before.x) + Math.abs(after.y - before.y) > 4) wrong.push(`an arrow key moved ${id} from ${JSON.stringify(before)} to ${JSON.stringify(after)}`);
  }
  await settled(page); await check("after");
  return [...new Set(wrong)].join(" | ");
}

/** Where the free items are, in the editor and for a customer: the same place. */
export async function sameForCustomer(page: Page): Promise<string> {
  const ids = await page.evaluate(() => { const found: string[] = []; (window as any).FMDocModel.walkNodes((window as any).handle.editor.getDocument(), (node: any) => { if (node.anchor === "page" && !node.props?.near) found.push(node.id); }); return found; });
  await page.evaluate(() => (window as any).handle.editor.setMode("preview")); await settled(page);
  const here = await Promise.all(ids.map((id) => ask<Box>(page, "box", id))), there = await ask<any[]>(page, "customer", ids);
  return ids.map((id, at) => { const a = here[at], b = there[at]; return a && b && Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) > 1 ? `${id} is at ${JSON.stringify(a)} here and ${JSON.stringify(b)} for a customer` : ""; }).filter(Boolean).join(" | ");
}
