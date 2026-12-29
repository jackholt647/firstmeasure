/* public/libraries/apps/documents/document-editor.js
 * One document being edited (docs/architecture/visual-editors.md, "One document"): the editor its template has, with the
 * document's own values on the page and its own place to save. What a template is edited with is template-editor.js.
 *
 *   FirstMateDocumentEditor.store(io)          what is open, and its saving; destroy() when done
 *   .mount(root, { store, head, ... })         the document in the document editor's open layout
 *   .headOf(store, options)                    its head in the editor frame, for a view that is not the editor
 *
 * io, where the document lives: { orgId, id, kind ('document' | 'folder_document'), load() -> { record, template, answer },
 *   get() -> record, patch(body) -> record, resolve() -> answer, write(writes) -> { document, ...answer },
 *   catalog() -> the catalog, onRecord(record), onAnswer(answer) }. `template` is the definition the document's own
 *   changes (record.overrides) lie over; without one (a folder's document) the record's definition is the document, is
 *   saved whole and has no values of its own: it shows a realistic job's, as a template does. `answer` is the traced resolution (POST /documents/:id/resolve { trace: true }).
 *
 * What a save sends is what differs from what was last saved, whichever way it was changed (typing, dragging, a value,
 * undo): its data (`params`), its own layout and words (`overrides`, FMDocModel.diffDocument) and its theme. The template
 * is never written.
 */
(function(){
  'use strict';
  if (window.FirstMateDocumentEditor) return;
  const lt = (key, fallback, vars) => {
    let value = globalThis.PlatformLanguage?.text('documents', key, fallback, vars) ?? fallback;
    for (const [name, replacement] of Object.entries(vars || {})) value = String(value).replace(`{${name}}`, String(replacement));
    return value;
  };
  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const arr = (value) => (Array.isArray(value) ? value : []);
  const text = (value) => String(value ?? '').trim();
  const first = (...values) => values.map(text).find(Boolean) || '';
  const copy = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const M = () => window.FMDocModel;
  const TE = () => window.FirstMateTemplateEditor;
  const EF = () => window.FirstMateEditorFrame;
  const toast = (message, ok) => (window.Portal?.ui?.showToast || (() => {}))(lt('m_5d7c7ad6033624', 'Documents'), message, ok);
  const said = (error, fallback) => first(error?.data?.message, error?.message, fallback, lt('document_not_saved', 'It could not be saved.'));
  // Saved elsewhere than in the document's own changes to its template.
  const ASIDE = ['data', 'theme_ref'];
  const themeOf = (record) => (obj(record.theme_ref).implied === true ? '' : text(obj(record.theme_ref).theme_id));

  // ------------------------------------------------------------------- store
  function store(io){
    const listeners = new Set();
    let editor = null, left = null, previews = null, baseline = null, raw = null, params = {}, theme = '', typed = [], tries = 0, reading = 0, destroyed = false, quiet = false;
    const s = {
      io, orgId: io.orgId, kind: io.kind || 'document', record: null, template: null, answer: null, catalog: null, defaultThemeId: '', error: '', ready: null, loaded: false,
      /** What is typed over a value and not saved yet. */
      typed: (path) => typed.find((write) => write.path === path), typing: () => typed.length > 0,
      subscribe(fn){ listeners.add(fn); return () => listeners.delete(fn); },
      emit(reason){ for (const fn of [...listeners]) { try { fn(reason); } catch (error) { console.warn('[document-editor]', error); } } },
      can(capability){
        const caps = window.Portal?.capabilities?.current?.() || null;
        if (caps?.effective_by_key && Object.prototype.hasOwnProperty.call(caps.effective_by_key, capability)) return caps.effective_by_key[capability] === true;
        return obj(s.catalog?.capabilities)[capability] === true;
      },
      document: () => documentOf(s.record),
      get saver(){ return saver; },
      get dirty(){ return saver.dirty; },
      /** The editor this document is open in, and what puts its values on the page. */
      open(handle, values){
        editor = handle; left = null; previews = values;
        baseline = editor.getDocument(); params = copy(obj(baseline.data)); theme = themeIn(baseline);
        // The document as it was being typed when its editor closed is still saved.
        return () => { if (editor === handle) { left = editor.getDocument(); editor = null; previews = null; settle(); } };
      },
      settle, remote,
      flush(){ settle(); return saver.flush(); },
      retry: () => saver.retry(),
      /** Typed over a value where it shows: the server works out what follows from it. */
      write(write){
        typed = typed.filter((entry) => entry.path !== write.path).concat([write]);
        previews?.changed();
        saver.touch();
        return saver.flush();
      },
      /** The document's data changed somewhere on this page other than the page itself (its details): one undo step. */
      setParams(values){
        if (!editor || Object.keys(obj(values)).every((key) => M().sameValue(obj(editor.getDocument().data)[key], values[key]))) return Promise.resolve();
        editor.apply({ type: 'doc.set', prop: 'data', value: { ...obj(editor.getDocument().data), ...copy(values) } });
        settle();
        return saver.flush();
      },
      async rename(title){ took(await io.patch({ title })); },
      /** Changed elsewhere (the assistant, another page): read again, and what is unsaved here kept. */
      async refresh(){
        await saver.flush();
        const [record, answer] = await Promise.all([io.get(), io.resolve()]);
        if (!destroyed) adopt(record, answer);
      },
      /** What is saved now in place of what is on this page. */
      async theirs(){
        typed = []; await saver.settle(false);
        const [record, answer] = await Promise.all([io.get(), io.resolve()]);
        if (destroyed) return;
        took(record); raw = definitionOf(s.record); params = copy(obj(s.record.params)); theme = themeOf(s.record);
        if (editor) { quiet = true; try { editor.setDocument(documentOf(s.record), { source: 'agent' }); } finally { quiet = false; } baseline = editor.getDocument(); }
        answered(answer);
        s.emit('remote');
      },
      /** The answer alone, after something outside the document changed what it shows. */
      reread,
      destroy(){ destroyed = true; const last = saver.destroy(); listeners.clear(); return last; }
    };
    const saver = EF().saver({ save, onState: (id, error) => { s.error = id === 'error' || id === 'retrying' ? said(error) : ''; s.emit('status'); } });

    const definitionOf = (record) => (s.template ? M().applyOverrides(s.template, arr(record.overrides)).document : copy(obj(record.definition)));
    /** What the editor holds: the template with this document's own changes, its data and its theme. */
    function documentOf(record){
      const doc = definitionOf(record), chosen = themeOf(record);
      if (s.template) { doc.data = copy(obj(record.params)); doc.theme_ref = chosen ? { theme_id: chosen } : null; }
      return doc;
    }
    const themeIn = (doc) => text(obj(doc.theme_ref).theme_id);
    function took(record){
      if (!record || !record.id) return;
      s.record = { ...s.record, ...record };
      io.onRecord?.(s.record);
      s.emit('record');
    }
    /** The document's theme as it is pinned to it, which may be older than the one the organization has now. */
    function answered(answer){
      const before = s.answer;
      s.answer = obj(answer);
      const id = text(obj(s.record.theme_ref).theme_id), drawn = s.answer.theme;
      if (drawn && s.catalog) {
        if (!themeOf(s.record)) s.defaultThemeId = id || s.defaultThemeId;
        s.catalog = { ...s.catalog, themes: arr(s.catalog.themes).map((entry) => (first(entry.id, entry.theme_id) === id ? { ...entry, definition: drawn } : entry)) };
      }
      io.onAnswer?.(s.answer);
      const same = (key) => M().sameValue(obj(before)[key], s.answer[key]);
      if (!same('theme') || !same('theme_vars')) s.emit('theme');
      if (!same('scope') || !same('widget_data') || !same('widget_problems') || !M().sameValue(obj(obj(before).resolved_definition).computed_values, obj(s.answer.resolved_definition).computed_values)) previews?.changed();
      s.emit('answer');
    }
    async function reread(){
      const mark = ++reading;
      try { const answer = await io.resolve(); if (mark === reading && !destroyed) answered(answer); }
      catch (error) { console.warn('[document-editor] the document could not be worked out again', error); }
    }

    /** What the page has that was not saved: its data, its own layout and words, its theme. */
    const current = () => (editor ? editor.getDocument() : left);
    function pending(){
      const doc = current();
      if (!doc || !baseline) return null;
      if (!s.template) return M().sameValue(strip(doc), strip(baseline)) ? null : { doc, body: { definition: doc } };
      const body = {}, data = obj(doc.data), changed = {};
      for (const key of new Set([...Object.keys(params), ...Object.keys(data)])) if (!M().sameValue(params[key], data[key])) changed[key] = data[key] === undefined ? null : data[key];
      if (Object.keys(changed).length) body.params = changed;
      let ops = M().diffDocument(baseline, doc, { skip: ASIDE });
      // The editor tidies what it opens; what was changed on a part only it made is written against what is stored.
      if (ops.length && M().applyOverrides(raw, ops).skipped.length) ops = M().diffDocument(raw, doc, { skip: ASIDE });
      if (ops.length) body.overrides = ops.map(asSent);
      if (themeIn(doc) !== theme) body.theme_ref = themeIn(doc) ? { theme_id: themeIn(doc) } : null;
      return Object.keys(body).length ? { doc, body } : null;
    }
    const strip = (doc) => { const next = { ...doc }; delete next.computed_values; return next; };
    /** New words for a text of the template keep what the template said then, so a later change there is noticed. */
    function asSent(op){
      if (op.op !== 'node.set' || op.prop !== 'props.blocks') return op;
      const known = obj(M().findNode(s.template, op.node_id)).node;
      return known && known.type === 'text' ? { ...op, base: M().fingerprint(arr(obj(known.props).blocks)), source: 'as_sent' } : op;
    }
    /** The document's changes with new ones on top: a setting set again replaces what it was, and one put back to the template's is no change. */
    function joined(before, ops){
      const at = (op) => (/\.set$/.test(text(op.op)) ? [op.op, op.node_id || op.page_id || '', op.prop].join(' ') : ''), again = new Set(ops.map(at).filter(Boolean));
      let all = [...before.filter((op) => !again.has(at(op))), ...ops];
      const whole = M().applyOverrides(s.template, all).document;
      for (const op of ops) { const less = all.filter((entry) => entry !== op); if (at(op) && M().sameValue(M().applyOverrides(s.template, less).document, whole)) all = less; }
      return M().withOverrideIds(all);
    }
    function settle(){ if (!quiet && !saver.dirty && pending()) saver.touch(); }

    async function save(){
      while (typed.length) {
        const sending = typed.slice();
        let result = null;
        try { result = await io.write(sending); }
        catch (error) {
          const status = Number(error?.status);
          if (!status || status >= 500 || status === 429 || text(error?.data?.error || error?.code) === 'document_revision_conflict') throw Object.assign(error instanceof Error ? error : new Error(said(error)), { status: status === 409 ? 503 : error?.status });
          // Not something this document takes: the value goes back to what it was, and why is said.
          typed = typed.filter((entry) => !sending.includes(entry));
          previews?.changed();
          toast(said(error), false);
          continue;
        }
        typed = typed.filter((entry) => !sending.includes(entry));
        const mine = pending();
        took(obj(result.document));
        raw = s.template ? definitionOf(s.record) : raw;
        const now = obj(s.record.params), next = { ...obj(current()?.data) };
        for (const key of new Set([...Object.keys(params), ...Object.keys(now)])) if (!M().sameValue(params[key], now[key]) && !(mine && mine.body.params && key in mine.body.params)) { if (now[key] === undefined) delete next[key]; else next[key] = copy(now[key]); }
        params = copy(now);
        // The page shows the new figures in one step, which undo takes back.
        const answer = result.scope ? result : await io.resolve();
        quiet = true;
        try { if (editor) editor.apply({ type: 'doc.set', prop: 'data', value: next }); else if (left) left.data = next; } finally { quiet = false; }
        answered(answer);
      }
      const mine = pending();
      if (!mine) return;
      const body = { ...mine.body, expected_revision: Number(s.record.revision || 0) || undefined };
      if (body.overrides) body.overrides = joined(arr(s.record.overrides), body.overrides);
      let record;
      try { record = await io.patch(body); }
      catch (error) {
        if (Number(error?.status) !== 409 || tries >= 3) { tries = 0; throw error; }
        // Someone else saved first: theirs is taken in, and this page's changes go on top of it.
        tries += 1;
        adopt(await io.get(), null);
        return save();
      }
      tries = 0;
      took(record);
      baseline = mine.doc; params = copy(obj(mine.doc.data)); theme = themeIn(mine.doc);
      raw = definitionOf(s.record);
      void reread();
      // Typed on while it was being saved.
      if (pending()) setTimeout(() => settle(), 0);
    }

    /** Takes in what someone else saved, leaving what this page has not saved as it is. */
    function adopt(record, answer){
      if (!record || !record.id) return;
      const was = raw, before = s.record, mine = pending();
      took(record);
      if (s.template && JSON.stringify(obj(before.template_ref)) !== JSON.stringify(obj(s.record.template_ref))) { s.emit('template'); return; }
      raw = definitionOf(s.record);
      if (editor) {
        const own = !mine ? [] : s.template ? arr(mine.body.overrides) : M().diffDocument(baseline, mine.doc);
        const kept = new Set(M().withOverrideIds(own).map((op) => op.id)), doc = editor.getDocument(), known = new Set();
        M().walkNodes(doc, (node) => known.add(node.id));
        const ops = M().withOverrideIds(M().diffDocument(was, raw, { skip: s.template ? ASIDE : [] })).filter((op) => !kept.has(op.id) && !(op.op === 'node.insert' && known.has(obj(op.node).id)));
        const next = M().applyOverrides(doc, ops).document;
        if (s.template) {
          const now = obj(s.record.params), data = { ...obj(next.data) };
          for (const key of new Set([...Object.keys(params), ...Object.keys(now)])) if (!M().sameValue(params[key], now[key]) && !(mine?.body.params && key in mine.body.params)) { if (now[key] === undefined) delete data[key]; else data[key] = copy(now[key]); }
          next.data = data; params = copy(now);
          if (themeOf(s.record) !== theme && !(mine && 'theme_ref' in mine.body)) next.theme_ref = themeOf(s.record) ? { theme_id: themeOf(s.record) } : null;
          theme = themeOf(s.record);
        }
        if (answer) { quiet = true; try { answered(answer); } finally { quiet = false; } }
        if (!M().sameValue(doc, next)) editor.setDocument(next, { source: 'agent' });
        if (mine) baseline = M().applyOverrides(baseline, ops).document;
        else baseline = editor.getDocument();
      } else if (answer) answered(answer);
      s.emit('remote');
    }
    /** Someone else on this document changed it on their page: theirs to save, so it is not among this page's changes. */
    let after = 0;
    function remote(before, now){
      if (!s.template) return;
      const mine = M().diffDocument(before, baseline, { skip: ASIDE });
      baseline = M().applyOverrides(now, mine).document;
      const data = obj(now.data), had = obj(before.data);
      for (const key of new Set([...Object.keys(data), ...Object.keys(had)])) if (!M().sameValue(data[key], had[key])) params[key] = copy(data[key]);
      if (themeIn(before) !== themeIn(now)) theme = themeIn(now);
      clearTimeout(after);
      after = setTimeout(() => { if (!destroyed) void reread(); }, 1500);
    }

    s.ready = Promise.all([io.load(), Promise.resolve(io.catalog())]).then(([loaded, catalog]) => {
      s.record = obj(loaded.record); s.template = loaded.template || null; s.catalog = catalog || {};
      s.defaultThemeId = first(loaded.defaultThemeId, 'thm_margin');
      raw = definitionOf(s.record); params = copy(obj(s.record.params));
      answered(loaded.answer);
      s.loaded = true;
      s.emit('loaded');
      return s;
    }).catch((error) => { s.failed = said(error, lt('m_804ccab73a4f98', 'Couldn’t open this document')); s.emit('status'); throw error; });
    s.ready.catch(() => {});
    return s;
  }

  // -------------------------------------------------------------------- head
  /** Its name and how its save is going. options: { start, title, onHead, locked() -> words or '', actions(), menu(), note } */
  function headOf(s, options = {}){
    const folder = s.kind === 'folder_document';
    return EF().head({
      source: {
        get name(){ return s.record?.title; },
        ...(options.locked?.() ? {} : { rename: async (title) => { try { await s.rename(title); } catch (error) { toast(said(error, lt('document_rename_failed', 'Could not rename the document.')), false); } } }),
        state(){
          if (s.failed) return { id: 'error', text: s.failed };
          if (!s.loaded) return { id: 'loading' };
          return { id: s.saver.state, text: s.error };
        },
        subscribe: (fn) => s.subscribe(fn),
        settle: (mine) => (mine ? s.saver.settle(true) : s.theirs()),
        retry: () => s.retry()
      },
      kind: s.kind, icon: options.icon || (folder ? 'fa-folder-open' : 'fa-file-lines'), start: options.start, title: options.title, onHead: options.onHead,
      note: options.note || (options.locked?.() ? { icon: 'fa-lock', label: lt('document_locked', 'Locked'), tip: options.locked() }
        : { label: lt('document_only', 'This document only'), tip: folder ? lt('document_only_folder_tip', 'You are editing this copy. The template it was made from stays as it is.') : lt('document_only_tip', 'You are editing this document. Its template and other documents stay as they are.') }),
      nameLabel: lt('document_name', 'Document name'), untitled: lt('document_untitled', 'Untitled document'),
      actions: options.actions, menu: options.menu
    });
  }

  // ------------------------------------------------------------------ editor
  const isPhone = () => !!window.matchMedia?.('(max-width: 900px)').matches;
  const plain = (key) => { const words = key.replace(/_cents$|_id$/, '').replace(/_/g, ' ').trim(); return words.charAt(0).toUpperCase() + words.slice(1); };
  const LINE = () => ({ unit_price: lt('document_value_price', 'Unit price'), price: lt('document_value_price', 'Unit price'), rate: lt('document_value_price', 'Unit price'), quantity: lt('document_value_quantity', 'Quantity'), label: lt('document_value_name', 'Name'), name: lt('document_value_name', 'Name'), display_name: lt('document_value_name', 'Name'), description: lt('document_value_description', 'Description'), detail: lt('document_value_description', 'Description'), unit: lt('document_value_unit', 'Unit'), amount: lt('document_value_amount', 'Amount'), line_total: lt('document_value_amount', 'Amount'), total: lt('document_value_amount', 'Amount') });

  /**
   * The document in the document editor's open layout. options: store; head(frame) -> headOf's options; designer (may
   * change this document's layout: everyone else its words and values); editPolicy; agent ({ ask(task) }); paramDefs();
   * details ({ title, render(body, tools) -> cleanup }: the document's data that shows nowhere on the page); media,
   * upload, onDictate, documentActions, versionsApi, collab: the host's; profile, mode, modes: what the editor opens as,
   * for something that is not a document of pages; onReady(editor), onHead, start, title.
   */
  function mount(root, options){
    TE().styles();
    window.FMDocWidgetTray?.styles?.();
    const s = options.store;
    let destroyed = false, editor = null, header = null, theme = null, previews = null, widgets = null, typing = null, close = null, mode = '';
    root.innerHTML = `<div class="fmte${options.padded ? ' is-padded' : ''}"><div class="fmte-editor" data-fmte-editor data-document-editor>${waiting()}</div></div>`;
    const host = root.querySelector('[data-fmte-editor]');
    const failed = (message) => { host.innerHTML = `<div class="fmte-state"><i class="fas fa-triangle-exclamation"></i><strong>${esc(lt('m_804ccab73a4f98', 'Couldn’t open this document'))}</strong><span>${esc(message || '')}</span></div>`; };

    const defs = () => ({ ...obj(options.paramDefs?.()) });
    /** What a value is called: the detail it is asked for under, or what it is of its line. */
    function label(path){
      const parts = String(path).split('.'), key = parts.filter((part) => !/^\d+$/.test(part)).pop() || '';
      if (parts[0] === 'params' && parts.length === 2) return first(obj(defs()[key]).label, plain(key));
      return parts.some((part) => /^\d+$/.test(part)) ? LINE()[key] || plain(key) : '';
    }
    const SOURCES = { customer: () => lt('document_from_customer', 'From the customer. Change it on their contact.'), project: () => lt('document_from_project', 'From the project. Change it there.'), org: () => lt('document_from_company', 'Your company’s. Change it in Settings.'), document: () => '' };

    /** A document without a template has no values: what a template shows in their place. */
    function samples(){
      return TE().samplesFor({ orgId: s.orgId, templateId: s.io.id, paramRows: Object.entries(obj(obj(s.record.definition).params)).map(([key, def]) => ({ ...obj(def), key, extra: obj(def) })) }, widgets);
    }
    function valuesFor(){
      return window.FMDocDocumentValues.createController({
        M: M(), answer: () => s.answer, params: () => obj(s.record.params), paramDefs: defs, label, typed: (path) => s.typed(path), typing: () => s.typing(),
        about: (id) => arr(s.catalog?.widgets).find((widget) => first(widget.id, widget.widget_id) === id) || null,
        definitionFor: (id, version) => {
          const exact = widgets.known.get(`${id}@${version}`), latest = widgets.list.find((widget) => widget.id === id);
          return exact ? { ...exact, versions: latest?.versions || [version] } : null;
        },
        fetchViews: async (items) => {
          const result = await window.DocumentsAPI.widgets.previews(s.orgId, items);
          for (const [ref, definition] of Object.entries(obj(result?.definitions))) if (!widgets.known.has(ref)) { const [id, version] = ref.split('@'); widgets.known.set(ref, { id, version: Number(version), definition, custom: true }); }
          return result;
        }
      });
    }
    /** The colours a document was made in are its own; another theme being looked at brings its own. */
    const themeContext = {
      branding: obj(window.__APP?.orgBranding || window.Portal?.cfg?.branding),
      get overrides(){
        const shown = theme?.showing(), current = editor ? text(obj(editor.getDocument().theme_ref).theme_id) : themeOf(s.record);
        return { ...(shown || current !== themeOf(s.record) ? {} : obj(s.answer?.theme_vars)), ...obj(s.record.theme_overrides) };
      }
    };

    async function draw(){
      if (!s.template) { previews = samples(); try { await previews?.prefetch(s.record.definition, 5000); } catch (error) { console.warn('[document-editor] samples', error); } }
      if (destroyed) return;
      const open = window.FMVisualEditor?.mount || window.FMDocEditor?.mount;
      if (!open || !M() || !window.FMDocDocumentValues) { failed(lt('template_editor_library_missing', 'The document editor could not be loaded. Reload the page to try again.')); return; }
      host.innerHTML = '';
      const designer = options.designer === true, given = obj(options.head?.()), platform = arr(s.catalog?.widgets), mine = arr(widgets.list);
      header = headOf(s, { ...given, start: options.start, title: options.title, onHead: options.onHead, menu: () => [...(theme && editor?.toolsInMenu() ? [{ label: lt('template_theme', 'Theme'), icon: 'fa-palette', onClick: () => theme.open() }] : []), ...arr(given.menu?.())] });
      if (s.template) previews = valuesFor();
      const chosen = options.mode && options.mode !== 'doc' && designer ? options.mode : 'doc';
      const themes = arr(s.catalog?.themes), drawn = (id) => id && themes.find((entry) => first(entry.id, entry.theme_id) === id);
      const doc = s.document();
      editor = open(host, {
        ...(window.FMVisualEditor?.mount ? { chrome: { contentKind: 'document', orgId: s.orgId, upload: options.upload } } : {}),
        shell: header.shell({ tools: (element) => {
          const button = document.createElement('button');
          element.append(button);
          theme = TE().themeMenu(s, { button, editor: () => editor, ...(s.template ? { defaultLabel: lt('document_theme_default', 'Template default') } : {}), onList: options.onThemes });
        } }),
        document: doc,
        theme: s.answer?.theme || obj(drawn(themeOf(s.record)) || drawn(s.defaultThemeId) || themes[0]).definition || null,
        ...(s.template ? { themeChoice: true } : { defaultThemeId: s.defaultThemeId }), themeContext,
        profile: options.profile || (designer ? 'designer' : 'document'),
        mode: chosen,
        // A phone has no room for Preview (GP-686).
        allowedModes: (options.modes || (designer ? ['doc', 'visual', 'preview'] : ['doc', 'preview'])).filter((name) => name !== 'preview' || !isPhone()),
        agentEnabled: !!options.agent && s.can('documents.agent'),
        editPolicy: { ...obj(options.editPolicy), features: {
          ...obj(obj(options.editPolicy).features),
          // The words and the values are anyone's; the layout is a designer's.
          ...(designer ? { widget_insert: [...platform, ...mine].map((widget) => first(widget.id, widget.widget_id)).filter(Boolean) } : { free_transform: false, resize: false, z_order: false, group: false, shapes: false, page_manage: false, widget_insert: false, bind_edit: false })
        }, ...(designer ? {} : { base_profile: 'document', max_profile: 'document', unlock: { allowed: false } }) },
        catalog: { ...s.catalog, widgets: [...mine, ...platform] },
        capabilities: obj(s.catalog?.capabilities),
        ...(previews ? { samplePreviews: previews } : { resolveScope: TE().sampleScope() }),
        settingsTray: trayHost(designer),
        collaboration: { actor: TE().editorActor() },
        versionsApi: options.versionsApi || null,
        collab: options.collab || null,
        onRemote: (before, now) => s.remote(before, now),
        documentActions: { ...obj(options.documentActions), ...(options.agent ? { agent: ({ task } = {}) => options.agent.ask(text(task)) } : {}) },
        media: options.media, onDictate: options.onDictate, onRequestData: options.onRequestData,
        onChange: () => s.settle()
      });
      close = s.open(editor, previews);
      theme?.draw();
      if (s.template) typing = window.FMDocInlineEdit?.attachValues(host, {
        valueAt: previews.valueAt, elementOf: (value) => previews.elementOf(host, value),
        write: (write) => void s.write(write),
        label: (binding) => previews.label(binding.expr || binding.path, editor.getDocument()),
        source: (binding) => (SOURCES[String(binding.path || '').split('.')[0]] || (() => ''))(),
        // In Visual one click picks the item up, as it does everywhere there.
        opens: (event) => editor.getMode() !== 'preview' && (editor.getMode() === 'doc' ? event.type !== 'dblclick' : event.type === 'dblclick')
      });
      mode = editor.getMode();
      options.onReady?.(editor);
    }

    function trayHost(designer){
      const basics = [['customer.name', lt('field_customer_name', 'Customer name')], ['customer.email', lt('field_customer_email', 'Customer email')], ['customer.phone', lt('field_customer_phone', 'Customer phone')], ['project.address', lt('field_project_address', 'Project address')], ['org.name', lt('field_org_name', 'Company name')], ['org.phone', lt('field_org_phone', 'Company phone')]];
      return {
        words: !designer,
        takes: (event) => !!typing?.takes(event),
        hasLogo: !!first(obj(obj(s.answer?.scope).org).logo_url, widgets.organization.logo_url),
        ...(options.details ? { template: { title: options.details.title, render: (body, tools) => options.details.render(body, { ...tools, store: s }) } } : {}),
        ...(designer && options.variables ? { variables: options.variables } : {}),
        fields: (doc) => [
          ...Object.entries(defs()).map(([key, def]) => ({ path: `params.${key}`, label: first(obj(def).label, plain(key)), type: first(obj(def).type, 'string') })),
          ...Object.keys(obj(doc.computed)).map((key) => ({ path: `computed.${key}`, label: plain(key), type: /cents$|total|tax|deposit|amount/.test(key) ? 'currency' : 'number' })),
          ...basics.map(([path, name]) => ({ path, label: name, type: 'string' }))
        ],
        priceBookLines: (asked) => window.DocumentsAPI.widgets.priceBookLines(s.orgId, asked)
      };
    }

    /** The first Escape is the editor's: the tray, the words or the item being edited. The window it is in closes on the
     *  next one (Portal.modals leaves a prevented Escape alone). */
    function escape(event){
      if (event.key !== 'Escape' || event.defaultPrevented || !editor || !host.isConnected || !host.getClientRects().length) return;
      const at = document.activeElement, inside = !!at && at !== host && host.contains(at), tray = editor.tray?.();
      // A dialog over the editor has its own.
      const dialog = at?.closest?.('[data-fm-modal-id],[role=dialog],dialog');
      if (dialog && !dialog.contains(host)) return;
      const field = inside && (at.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName));
      if (field) { event.preventDefault(); if (!at.isContentEditable) at.blur(); return; }
      if (tray?.isOpen()) { event.preventDefault(); event.stopImmediatePropagation(); tray.close(); return; }
      if (editor.selection?.().length) event.preventDefault();
    }
    window.addEventListener('keydown', escape, true);

    const off = s.subscribe((reason) => {
      if (!editor || destroyed) return;
      if (reason === 'theme') editor.setThemes(arr(s.catalog.themes), s.answer?.theme || null);
      if (reason === 'theme' || reason === 'record' || reason === 'remote') theme?.draw();
    });
    s.ready.then(async () => {
      widgets = s.orgId ? TE().widgetsFor(s.orgId) : { known: new Map(), list: [], organization: {}, ready: Promise.resolve() };
      await widgets.ready;
      if (destroyed) return;
      try { await draw(); } catch (error) { console.warn('The document editor could not open', error); failed(said(error, '')); }
    }, () => { if (!destroyed) failed(s.failed); });

    return {
      store: s,
      get editor(){ return editor; },
      get theme(){ return theme; },
      get mode(){ return editor ? editor.getMode() : mode; },
      head: () => header,
      /** Opens the document's details, or one item's settings. */
      focus({ view, node } = {}){
        const tray = editor?.tray?.();
        if (!tray) return;
        if (view === 'details') { if (tray.subject()?.kind !== 'template' || !tray.isOpen()) tray.showTemplate(); return; }
        if (node && M().findNode(editor.getDocument(), node)) { editor.reveal(node); if (options.designer) tray.showNode(node); }
      },
      showing(){
        const tray = editor?.tray?.(), subject = tray?.isOpen() ? tray.subject() : null;
        const id = subject?.kind === 'node' ? subject.id : first(editor?.selection?.()[0]), node = id ? obj(M().findNode(editor.getDocument(), id)).node : null;
        const name = first(node?.name, obj([...arr(widgets?.list), ...arr(s.catalog?.widgets)].find((widget) => first(widget.id, widget.widget_id) === text(obj(node?.props).widget).split('@')[0])).name);
        return { ...(node ? { selected_id: id, selected_kind: text(node.type), ...(name ? { selected_name: name } : {}) } : {}), document_view: subject?.kind === 'template' ? 'details' : 'document' };
      },
      destroy(){
        if (destroyed) return;
        destroyed = true; off();
        window.removeEventListener('keydown', escape, true);
        typing?.destroy(); theme?.destroy();
        try { editor?.destroy?.(); close?.(); } catch (error) { console.warn('[document-editor]', error); }
        header?.destroy();
        root.innerHTML = '';
      }
    };
  }
  const waiting = () => `<div class="fmte-state"><div class="fmdx-spinner" style="margin:0 auto"></div><strong>${esc(lt('m_b86508131600f7', 'Opening document'))}</strong></div>`;

  window.FirstMateDocumentEditor = { store, mount, headOf };
})();
