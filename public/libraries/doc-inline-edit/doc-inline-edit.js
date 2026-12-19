/**
 * Click to edit on a rendered document — FMDocInlineEdit (GP-330).
 *
 * A light face of editing a document as sent
 * (docs/architecture/document-as-sent-editing.md), on a page the host has
 * already drawn with FMDocRenderer (static mode) from a traced resolution
 * (POST /documents/:id/resolve { trace: true }). Nothing here is a second
 * editor: every save is the same as-sent write the server already owns, and
 * the host redraws the page from the fresh resolution it returns.
 *
 *   - A value from the document's data (a line's name, quantity, price, a
 *     param) is typed over in place: Enter or leaving it saves, Escape puts
 *     it back. POST .../as-sent { writes: [{ path, text, parsed }] }.
 *   - Text the template wrote is edited in place and saved as a text override
 *     with its bindings kept live: POST .../as-sent { text: { node_id,
 *     blocks, base } }. Shift+Enter starts a new paragraph.
 *   - Totals and other calculated values are not typed: a tip says they
 *     follow the lines.
 *   - A photo is replaced by uploading another (PlatformAPI.media.upload, the
 *     upload the document editor uses). A photo from the document's data
 *     (params.*) is written there; any other photo of the template is set on
 *     this document only, as an override of its image node.
 *
 *   FMDocInlineEdit.attach(host, {
 *     orgId, documentId, payload,          // payload: the traced resolution on the page
 *     render(payload),                     // the host redraws the page from a fresh resolution
 *     onSaved?(document),                  // the saved document record, when the server returns one
 *     api?: DocumentsAPI.documents, media?: PlatformAPI.media
 *   }) -> { destroy() }
 *
 * The host's page must be inside `host` ([data-viewer-stage], or host itself).
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FMDocInlineEdit = api;
})(typeof window !== "undefined" ? window : globalThis, function (root) {
  "use strict";

  const NS = "documents";
  const t = (key, fallback, values) => {
    const filled = String(fallback).replace(/\{(\w+)\}/g, (match, name) => (values && values[name] !== undefined ? String(values[name]) : match));
    const lang = root.PlatformLanguage;
    const text = lang && typeof lang.text === "function" ? lang.text(NS, key, filled, values) : null;
    return String(text || filled).replace(/\{(\w+)\}/g, (match, name) => (values && values[name] !== undefined ? String(values[name]) : match));
  };
  const model = () => root.FMDocModel;
  const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  const cleanText = (value) => String(value === null || value === undefined ? "" : value).trim();

  const STYLE = `
.fmie-on [data-fmie-text]{cursor:text;border-radius:2px;transition:box-shadow .12s}
.fmie-on [data-fmie-text]:hover{box-shadow:0 0 0 1px rgba(37,99,235,.5)}
.fmie-on [data-fmie-text][contenteditable=true]{outline:2px solid #2563eb;outline-offset:2px;box-shadow:none}
.fmie-on .fmdoc-run[data-binding-kind=input]{cursor:text;border-radius:2px;transition:background-color .12s}
.fmie-on .fmdoc-run[data-binding-kind=input]:hover{background:rgba(37,99,235,.1);box-shadow:inset 0 -1px 0 rgba(37,99,235,.6)}
.fmie-on .fmdoc-run[data-fmie-editing]{background:#fff;outline:2px solid #2563eb;outline-offset:1px;border-radius:2px;box-shadow:none}
.fmie-on .fmdoc-run[data-fmie-invalid]{outline-color:#d92d20}
.fmie-on .fmdoc-run[data-binding-kind=derived],.fmie-on .fmdoc-run[data-binding-kind=calculated]{cursor:help}
.fmie-on [data-fmie-photo]{cursor:pointer}
.fmie-on [data-fmie-photo]:hover{outline:2px solid rgba(37,99,235,.7);outline-offset:-2px}
.fmie-on [data-fmie-photo]:hover::after{content:"";position:absolute;inset:0;background:rgba(37,99,235,.08);pointer-events:none}
.fmie-on[data-fmie-busy] .fmdoc-page{opacity:.6;pointer-events:none;transition:opacity .15s}
.fmie-note{position:absolute;left:50%;bottom:16px;z-index:6;transform:translateX(-50%);width:max-content;max-width:calc(100% - 32px);box-sizing:border-box;padding:7px 14px;border-radius:14px;background:#1f2733;color:#fff;font:600 12.5px/1.35 inherit;text-align:center;box-shadow:0 6px 18px rgba(15,23,42,.25);pointer-events:none;opacity:0;transition:opacity .18s}
.fmie-note.on{opacity:1}
.fmie-note.error{background:#b42318}
.fmie-tip{position:fixed;z-index:2147483600;max-width:280px;padding:8px 10px;border-radius:8px;background:#1f2733;color:#fff;font:500 12.5px/1.4 inherit;box-shadow:0 8px 24px rgba(15,23,42,.3);pointer-events:none}
@media (prefers-reduced-motion:reduce){.fmie-note,.fmie-on [data-fmie-text]{transition:none}}
`;

  function ensureStyle(doc) {
    if (!doc || doc.getElementById("fmie-style")) return;
    const style = doc.createElement("style");
    style.id = "fmie-style";
    style.textContent = STYLE;
    doc.head.appendChild(style);
  }

  /** nodeId -> resolved node, for every node of a resolved definition. */
  function indexNodes(payload) {
    const definition = payload && payload.resolved_definition;
    const nodes = new Map();
    const visit = (node) => {
      if (!isObject(node)) return;
      if (node.id && !nodes.has(String(node.id))) nodes.set(String(node.id), node);
      (node.children || []).forEach(visit);
    };
    if (definition && definition.root) visit(definition.root);
    ((definition && definition.pages) || []).forEach((page) => (page.children || []).forEach(visit));
    // What a library widget draws is made of the same nodes.
    Object.values((payload && payload.widget_data) || {}).forEach((data) => { if (data && data.view) visit(data.view); });
    return nodes;
  }

  const RUN_TRACE_KEYS = ["text", "bind", "literal", "pinned", "binding", "bound"];
  function runStyle(run) {
    const out = {};
    for (const [key, value] of Object.entries(run || {})) if (RUN_TRACE_KEYS.indexOf(key) === -1) out[key] = clone(value);
    return out;
  }
  const sameStyle = (a, b) => JSON.stringify(runStyle(a)) === JSON.stringify(runStyle(b));

  /** Blocks of a text node without trace data (to tell whether anything changed). */
  function comparableBlocks(blocks) {
    return JSON.stringify((blocks || []).map((block) => Object.assign({}, block, {
      runs: (block.runs || []).map((run) => (isObject(run.binding) && run.binding.kind !== "pinned" ? { bind: run.binding.expr } : Object.assign(runStyle(run), { text: String(run.text || "") }, isObject(run.binding) ? { pinned: run.binding.value } : {})))
    })));
  }

  /**
   * Read an edited text node back into blocks. Block and run elements carry
   * data-block-index / data-run-index (FMDocRenderer). A bound run is copied
   * from the model, so its value stays live; typed text is literal text in
   * the style of the run it was typed into. A nested div/p (a new paragraph)
   * starts a new block; blocks the renderer skipped keep their place.
   */
  function readBlocks(nodeEl, node) {
    const original = (node.props && node.props.blocks) || [];
    const out = [];
    const seenBlocks = new Set();
    let previousBase = original[0] || { runs: [] };
    const newBlockFrom = (base) => {
      const block = clone(base) || {};
      delete block.id;
      block.runs = [];
      return block;
    };
    const mergeRuns = (runs) => {
      const merged = [];
      for (const run of runs) {
        const last = merged[merged.length - 1];
        if (last && !last.binding && !run.binding && sameStyle(last, run)) last.text += run.text;
        else merged.push(run);
      }
      return merged;
    };
    const readInto = (el, block, blockBase) => {
      const cursor = { block, runs: [] };
      const flush = () => { cursor.block.runs = (cursor.block.runs || []).concat(mergeRuns(cursor.runs)); cursor.runs = []; };
      const seenBound = new Set();
      const walk = (parent, base) => {
        parent.childNodes.forEach((child) => {
          if (child.nodeType === 3) { if (child.textContent) cursor.runs.push(Object.assign(runStyle(base), { text: child.textContent })); return; }
          if (child.nodeType !== 1) return;
          const tag = child.tagName.toLowerCase();
          if (tag === "br") return;
          const runIndex = child.getAttribute("data-run-index");
          if (runIndex !== null && child.classList.contains("fmdoc-run")) {
            const modelRun = (blockBase.runs || [])[Number(runIndex)] || {};
            const binding = isObject(modelRun.binding) ? modelRun.binding : null;
            if (binding && binding.kind !== "pinned") {
              // A value split over two lines or pages is one run.
              if (cursor.block === block && seenBound.has(runIndex)) return;
              seenBound.add(runIndex);
              cursor.runs.push(clone(modelRun));
              return;
            }
            if (binding) {
              const kept = Object.assign(runStyle(modelRun), { text: child.textContent, binding: clone(binding) });
              if (kept.text) cursor.runs.push(kept);
              return;
            }
            walk(child, modelRun);
            return;
          }
          if (tag === "div" || tag === "p") {
            flush();
            const fresh = newBlockFrom(blockBase);
            out.push(fresh);
            cursor.block = fresh;
          }
          walk(child, base);
        });
      };
      walk(el, (blockBase.runs || [])[0] || {});
      flush();
    };
    Array.from(nodeEl.childNodes).forEach((child) => {
      if (child.nodeType === 3) {
        if (!child.textContent.trim()) return;
        const fresh = newBlockFrom(previousBase);
        fresh.runs = [Object.assign(runStyle((previousBase.runs || [])[0]), { text: child.textContent })];
        out.push(fresh);
        return;
      }
      if (child.nodeType !== 1) return;
      const indexAttr = child.getAttribute("data-block-index");
      const index = indexAttr === null ? -1 : Number(indexAttr);
      const base = index >= 0 && original[index] ? original[index] : previousBase;
      const block = index >= 0 && original[index] && !seenBlocks.has(index) ? Object.assign(clone(base), { runs: [] }) : newBlockFrom(base);
      if (index >= 0) { seenBlocks.add(index); block.__index = index; }
      out.push(block);
      readInto(child, block, base);
      previousBase = base;
    });
    original.forEach((block, index) => {
      if (seenBlocks.has(index)) return;
      const at = out.findIndex((candidate) => typeof candidate.__index === "number" && candidate.__index > index);
      const kept = Object.assign(clone(block), { __index: index });
      if (at === -1) out.push(kept); else out.splice(at, 0, kept);
    });
    out.forEach((block) => { delete block.__index; });
    return out;
  }

  function bindingLabel(binding) {
    const path = String((binding && binding.path) || "");
    const last = path.split(".").filter((part) => !/^\d+$/.test(part)).pop() || "";
    return last.replace(/_cents$/, "").replace(/_/g, " ");
  }

  /**
   * Where a new photo for this image goes: the document's own data when the
   * photo is bound to it, else an override of the template's image node.
   * A photo inside rows made from other data has nowhere to go.
   */
  function photoTarget(node) {
    if (!isObject(node) || node.type !== "image") return null;
    const bound = isObject(node.media_binding) ? node.media_binding : null;
    if (bound && bound.kind === "input" && /^params\.[^.]+/.test(cleanText(bound.path))) return { kind: "param", path: cleanText(bound.path) };
    if (!node.generated && cleanText(node.id)) return { kind: "override", nodeId: cleanText(node.id) };
    return null;
  }

  /** params with value set at a dotted params.* path: { key, value } for a patch of that one params key. */
  function paramsPatch(params, path, value) {
    const segments = path.split(".").slice(1);
    const key = segments[0];
    if (segments.length === 1) return { key, value };
    const top = clone(isObject(params) ? params[key] : undefined);
    if (!isObject(top) && !Array.isArray(top)) return null;
    let at = top;
    for (const segment of segments.slice(1, -1)) {
      if (!isObject(at[segment]) && !Array.isArray(at[segment])) return null;
      at = at[segment];
    }
    at[segments[segments.length - 1]] = value;
    return { key, value: top };
  }

  /** Override list with this image's photo set on this document (other overrides kept). */
  function photoOverrides(overrides, nodeId, media) {
    const replaced = (op) => isObject(op) && op.op === "node.set" && op.node_id === nodeId && (op.prop === "props.media" || op.prop === "bind.props");
    return (Array.isArray(overrides) ? overrides : []).filter((op) => !replaced(op)).concat([
      // The template may bind this photo (the company logo): the chosen one wins in this document.
      { op: "node.set", node_id: nodeId, prop: "bind.props", value: {}, source: "as_sent" },
      { op: "node.set", node_id: nodeId, prop: "props.media", value: media, source: "as_sent" }
    ]);
  }

  function attach(host, options) {
    const opts = options || {};
    const doc = host.ownerDocument || root.document;
    const win = doc.defaultView || root;
    ensureStyle(doc);
    const stage = host.querySelector("[data-viewer-stage]") || host;
    stage.classList.add("fmie-on");
    if (win.getComputedStyle(host).position === "static") host.style.position = "relative";
    const note = doc.createElement("div");
    note.className = "fmie-note";
    note.setAttribute("role", "status");
    note.setAttribute("aria-live", "polite");
    host.appendChild(note);
    const documentsApi = () => opts.api || (root.DocumentsAPI && root.DocumentsAPI.documents);
    const mediaApi = () => opts.media || (root.PlatformAPI && root.PlatformAPI.media);
    let payload = opts.payload || null;
    let nodes = indexNodes(payload);
    let busy = false;
    let editing = null; // { kind: 'run'|'text', el, ... }
    let tip = null;
    let noteTimer = 0;
    let gone = false;
    const touch = !!(win.matchMedia && win.matchMedia("(pointer: coarse)").matches);

    const say = (text, kind) => {
      clearTimeout(noteTimer);
      note.textContent = text || "";
      note.classList.toggle("error", kind === "error");
      note.classList.toggle("on", !!text);
      if (text && kind !== "busy") noteTimer = setTimeout(() => note.classList.remove("on"), kind === "error" ? 5000 : kind === "hint" ? 3500 : 1800);
    };
    const errorText = (error) => cleanText((error && (error.message || (error.data && error.data.message))) || error) || t("ie_save_failed", "Could not save.");

    const closeTip = () => { if (tip) { tip.remove(); tip = null; } };
    const showTip = (target, text) => {
      closeTip();
      tip = doc.createElement("div");
      tip.className = "fmie-tip";
      tip.textContent = text;
      doc.body.appendChild(tip);
      const box = target.getBoundingClientRect();
      const width = tip.offsetWidth;
      tip.style.left = Math.max(8, Math.min(win.innerWidth - width - 8, box.left + box.width / 2 - width / 2)) + "px";
      tip.style.top = (box.bottom + 8 + tip.offsetHeight > win.innerHeight ? box.top - tip.offsetHeight - 8 : box.bottom + 8) + "px";
      const shown = tip;
      setTimeout(() => { if (tip === shown) closeTip(); }, 3200);
    };

    function bindingOf(span) {
      const nodeEl = span.closest("[data-node-id]");
      const blockEl = span.closest("[data-block-index]");
      if (!nodeEl || !blockEl) return null;
      const node = nodes.get(nodeEl.getAttribute("data-node-id"));
      const block = node && node.props && (node.props.blocks || [])[Number(blockEl.getAttribute("data-block-index"))];
      const run = block && (block.runs || [])[Number(span.getAttribute("data-run-index"))];
      return run && isObject(run.binding) ? run.binding : null;
    }

    /** Mark what can be clicked on the page as it is drawn now. */
    function decorate() {
      if (gone || editing) return;
      stage.querySelectorAll("[data-node-id]").forEach((el) => {
        const node = nodes.get(el.getAttribute("data-node-id"));
        if (!node) return;
        if (node.type === "text" && !node.generated && isObject(node.as_sent)) {
          el.setAttribute("data-fmie-text", "");
          el.title = touch ? t("ie_text_tip_touch", "Tap to edit this text") : t("ie_text_tip", "Click to edit this text");
        } else if (node.type === "image" && photoTarget(node)) {
          el.setAttribute("data-fmie-photo", "");
          if (win.getComputedStyle(el).position === "static") el.style.position = "relative";
          el.title = touch ? t("ie_photo_tip_touch", "Tap to use a different photo") : t("ie_photo_tip", "Click to use a different photo");
        }
      });
      stage.querySelectorAll(".fmdoc-run[data-binding-kind]").forEach((span) => {
        const binding = bindingOf(span);
        if (!binding) return;
        if (binding.kind === "input") span.title = t("ie_input_tip", "{label}: click to change it", { label: bindingLabel(binding) || t("ie_value", "Value") });
        else if (binding.kind === "derived" || binding.kind === "calculated") span.title = t("ie_derived_tip", "Calculated: it follows the lines. Change a quantity or price to change it.");
      });
    }

    function render(next) {
      if (!next || !next.resolved_definition) return;
      payload = next;
      nodes = indexNodes(payload);
      // Keep the page where it was while it is drawn again.
      stage.style.minHeight = stage.offsetHeight + "px";
      try { opts.render && opts.render(payload); } catch (error) { say(errorText(error), "error"); }
      decorate();
    }

    async function save(task, busyText) {
      if (busy) return false;
      busy = true;
      stage.setAttribute("data-fmie-busy", "");
      say(busyText || t("ie_saving", "Saving…"), "busy");
      try {
        const result = await task();
        if (result && isObject(result.document) && typeof opts.onSaved === "function") opts.onSaved(result.document);
        const offline = result && isObject(result.offline) && result.offline.pending;
        render(result);
        // Without a connection the edit waits on the device: never say it is saved.
        say(offline ? t("ie_saved_device", "Saved on this device. Totals update when you reconnect.") : t("ie_saved", "Saved"));
        return true;
      } catch (error) {
        say(errorText(error), "error");
        render(payload);
        return false;
      } finally {
        busy = false;
        stage.removeAttribute("data-fmie-busy");
      }
    }

    // ------------------------------------------------------------ values
    function editRun(span) {
      const binding = bindingOf(span);
      if (!binding || busy) return;
      const M = model();
      const shown = span.textContent;
      const initial = M.boundInputText(binding);
      span.setAttribute("data-fmie-editing", "");
      try { span.setAttribute("contenteditable", "plaintext-only"); } catch (e) { /* older engines */ }
      if (span.contentEditable !== "plaintext-only") span.setAttribute("contenteditable", "true");
      span.textContent = initial;
      editing = { kind: "run", el: span, binding, shown, initial };
      span.focus();
      const range = doc.createRange();
      range.selectNodeContents(span);
      const selection = win.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }

    function endRun(current) {
      current.el.removeAttribute("contenteditable");
      current.el.removeAttribute("data-fmie-editing");
      current.el.removeAttribute("data-fmie-invalid");
      if (editing === current) editing = null;
    }

    async function commitRun(current) {
      const text = current.el.textContent.replace(/\s+/g, " ").trim();
      if (text === current.initial.trim()) { current.el.textContent = current.shown; endRun(current); decorate(); return; }
      const parsed = model().parseBoundInput(text, current.binding);
      if (!parsed.ok) {
        current.el.setAttribute("data-fmie-invalid", "");
        say(t("ie_number_expected", "Type a number."), "error");
        current.el.focus();
        return;
      }
      endRun(current);
      // `parsed` is the value as stored: the server works it out itself; an edit kept on the device uses it.
      await save(() => documentsApi().editAsSent(opts.orgId, opts.documentId, { writes: [{ path: current.binding.path, text, parsed: parsed.value }] }));
    }

    function cancelRun(current) {
      current.el.textContent = current.shown;
      endRun(current);
      decorate();
    }

    // -------------------------------------------------------------- text
    function editText(el) {
      if (busy) return;
      const nodeId = el.getAttribute("data-node-id");
      const node = nodes.get(nodeId);
      if (!node) return;
      const parts = Array.from(stage.querySelectorAll(`[data-node-id="${CSS.escape(nodeId)}"]`));
      if (parts.length > 1) {
        // Text that continues onto the next page is gathered where it starts and edited as one.
        el = parts[0];
        for (const part of parts.slice(1)) {
          Array.from(part.childNodes).forEach((child) => {
            const index = child.nodeType === 1 ? child.getAttribute("data-block-index") : null;
            const blocks = el.querySelectorAll(":scope > [data-block-index]");
            const last = blocks[blocks.length - 1];
            if (index !== null && last && last.getAttribute("data-block-index") === index) Array.from(child.childNodes).forEach((grand) => last.appendChild(grand));
            else el.appendChild(child);
          });
          part.style.visibility = "hidden";
        }
      }
      editing = { kind: "text", el, node, nodeId, before: comparableBlocks(node.props && node.props.blocks) };
      el.querySelectorAll(".fmdoc-run[data-binding-kind]").forEach((span) => { if (span.getAttribute("data-binding-kind") !== "pinned") span.setAttribute("contenteditable", "false"); });
      el.setAttribute("contenteditable", "true");
      el.setAttribute("spellcheck", "true");
      el.removeAttribute("title");
      el.focus();
    }

    async function commitText(current) {
      if (editing === current) editing = null;
      const blocks = readBlocks(current.el, current.node);
      current.el.removeAttribute("contenteditable");
      if (comparableBlocks(blocks) === current.before) { render(payload); return; }
      const base = (isObject(current.node.as_sent) && current.node.as_sent.fingerprint) || null;
      await save(() => documentsApi().editAsSent(opts.orgId, opts.documentId, { text: { node_id: current.nodeId, blocks: model().boundBlocksToTemplate(blocks), base } }));
    }

    function cancelText(current) {
      if (editing === current) editing = null;
      current.el.removeAttribute("contenteditable");
      render(payload);
    }

    const commit = () => { const current = editing; if (!current) return; if (current.kind === "run") return commitRun(current); return commitText(current); };
    const cancel = () => { const current = editing; if (!current) return; if (current.kind === "run") cancelRun(current); else cancelText(current); };

    // ------------------------------------------------------------ photos
    function pickPhoto(el) {
      const node = nodes.get(el.getAttribute("data-node-id"));
      const target = photoTarget(node);
      if (!target || busy) return;
      const input = doc.createElement("input");
      input.type = "file";
      input.accept = "image/*";
      input.style.display = "none";
      doc.body.appendChild(input);
      input.addEventListener("change", () => {
        const file = input.files && input.files[0];
        input.remove();
        if (file) void replacePhoto(target, file);
      }, { once: true });
      input.click();
      // A picker closed without a file leaves the input behind until the next pick; tidy it then.
      setTimeout(() => { if (input.isConnected && !(input.files && input.files.length)) input.remove(); }, 60000);
    }

    async function replacePhoto(target, file) {
      const media = mediaApi();
      if (!media || typeof media.upload !== "function") { say(t("ie_upload_unavailable", "Uploading is not available here."), "error"); return; }
      await save(async () => {
        const uploaded = await media.upload(opts.orgId, file, { ownerType: "document", ownerId: opts.documentId, collection: "documents" });
        const item = (uploaded && uploaded.media) || uploaded;
        const mediaId = cleanText(item && item.id);
        if (!mediaId) throw new Error(t("ie_upload_failed", "The photo was not uploaded."));
        const ref = { media_id: mediaId, variant: "original" };
        const api = documentsApi();
        const current = await api.get(opts.orgId, opts.documentId);
        const record = (current && (current.document || current.doc)) || current || {};
        const patch = { expected_revision: Number(record.revision || 0) || undefined };
        if (target.kind === "param") {
          const change = paramsPatch(record.params, target.path, ref);
          if (!change) throw new Error(t("ie_photo_moved", "This photo changed since the page was drawn. Try again."));
          patch.params = { [change.key]: change.value };
        } else {
          patch.overrides = photoOverrides(record.overrides, target.nodeId, ref);
        }
        const saved = await api.patch(opts.orgId, opts.documentId, patch);
        const view = await api.resolve(opts.orgId, opts.documentId, { trace: true });
        const offline = !!(uploaded && uploaded.queued) || !!(view && isObject(view.offline) && view.offline.pending);
        return Object.assign({}, view, { document: (saved && (saved.document || saved.doc)) || undefined }, offline ? { offline: Object.assign({}, view && view.offline, { pending: true }) } : {});
      }, t("ie_uploading", "Uploading the photo…"));
    }

    // ----------------------------------------------------------- events
    const onReady = () => { stage.style.minHeight = ""; decorate(); };
    const onClick = (event) => {
      const target = event.target instanceof win.Element ? event.target : null;
      if (!target || gone) return;
      if (editing) {
        if (editing.el.contains(target)) return;
        void commit();
        return;
      }
      if (busy) return;
      const span = target.closest(".fmdoc-run[data-binding-kind]");
      const kind = span && span.getAttribute("data-binding-kind");
      if (kind === "input" && bindingOf(span)) { event.preventDefault(); closeTip(); editRun(span); return; }
      if ((kind === "derived" || kind === "calculated") && bindingOf(span)) {
        event.preventDefault();
        showTip(span, t("ie_derived_info", "This is calculated from the lines, so it always matches them. Change a quantity or price and it updates."));
        return;
      }
      const textEl = target.closest("[data-fmie-text]");
      if (textEl) { event.preventDefault(); closeTip(); editText(textEl); return; }
      const photo = target.closest("[data-fmie-photo]");
      if (photo) { event.preventDefault(); closeTip(); pickPhoto(photo); return; }
      closeTip();
    };
    // Escape and Enter are caught in window capture while editing: the portal's modal stack closes the window on
    // Escape from document capture (GP-22).
    const onKey = (event) => {
      if (!editing || !editing.el.contains(event.target)) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); cancel(); return; }
      if (event.key === "Enter" && !event.isComposing) {
        if (editing.kind === "text" && event.shiftKey) {
          event.preventDefault();
          try { doc.execCommand("insertParagraph", false, null); } catch (e) { /* older engines */ }
          return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        void commit();
      }
    };
    const onFocusOut = (event) => {
      const current = editing;
      if (!current) return;
      const next = event.relatedTarget;
      if (next && current.el.contains(next)) return;
      setTimeout(() => { if (editing === current && !current.el.contains(doc.activeElement)) void commit(); }, 0);
    };
    const onScroll = () => closeTip();
    stage.addEventListener("fmdoc:ready", onReady);
    stage.addEventListener("click", onClick);
    stage.addEventListener("focusout", onFocusOut);
    win.addEventListener("keydown", onKey, true);
    win.addEventListener("scroll", onScroll, true);
    decorate();
    say(touch ? t("ie_hint_touch", "Tap any text, value or photo to change it.") : t("ie_hint", "Click any text, value or photo to change it."), "hint");

    return {
      /** A fresh resolution (someone else changed the document: the assistant, GP-373), drawn and made editable again. */
      update(next) { if (!gone && !editing) render(next); },
      destroy() {
        if (gone) return;
        // Leaving with an edit open saves it, as leaving the field would.
        if (editing) void commit();
        gone = true;
        clearTimeout(noteTimer);
        closeTip();
        stage.removeEventListener("fmdoc:ready", onReady);
        stage.removeEventListener("click", onClick);
        stage.removeEventListener("focusout", onFocusOut);
        win.removeEventListener("keydown", onKey, true);
        win.removeEventListener("scroll", onScroll, true);
        stage.classList.remove("fmie-on");
        note.remove();
      }
    };
  }

  return { attach, readBlocks, comparableBlocks, photoTarget, photoOverrides, paramsPatch };
});
