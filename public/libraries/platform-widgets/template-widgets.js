/* Document template widgets (docs/architecture/document-templates.md): a template in the document editor, beside any
 * conversation with the assistant ("let's edit the roof proposal template"), as platform widgets.
 *
 *   documents.template_editor    the document, items open their settings    config { template_id, theme? }
 *                                theme: shown in it, not chosen (its id, or "default")
 *   documents.template_document  the document alone             config { template_id }
 *   documents.template_panel     the template's own settings alone          config { template_id }
 *
 * Registered at page start (a widget kind must be known before anything asks for it); the editor itself
 * (apps/documents/template-editor.js, the Template Studio's own) waits until one is drawn and is loaded with
 * FirstMateEmbeddableApps.need().
 */
(function(global){
  'use strict';
  if (global.FirstMateTemplateWidgets) return;
  const clean = (value) => String(value ?? '').trim();
  const esc = (value) => clean(value).replace(/[&<>"]/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]));
  const L = (key, fallback) => global.PlatformLanguage?.text?.('documents', key, fallback) ?? fallback;
  const library = () => global.FirstMateTemplateEditor?.mountEditor ? Promise.resolve(global.FirstMateTemplateEditor)
    : Promise.resolve(global.FirstMateEmbeddableApps?.need ? global.FirstMateEmbeddableApps.need('FirstMateTemplateEditor') : null).then((found) => found?.mountEditor ? found : global.FirstMateTemplateEditor);
  const note = (root, message) => { root.innerHTML = `<div style="padding:24px;color:var(--fm-text-3,#667085)">${esc(message)}</div>`; };

  function widget(mount){
    return (root, { data, config = {}, reference }) => {
      const orgId = clean(reference?.target?.organizationId) || clean(global.__APP?.userOrgId);
      let handle = null, alive = true;
      const open = (templateId) => library().then((editor) => {
        if (!alive) return;
        if (!editor?.mountEditor) throw new Error(L('template_editor_library_missing', 'The document editor could not be loaded. Reload the page to try again.'));
        handle = mount(editor, root, { orgId, templateId, padded: true });
        if (clean(config.theme)) handle.focus({ theme: clean(config.theme) });
        return handle.ready;
      }).catch((error) => { if (alive && !handle) note(root, error?.message || L('template_editor_load_failed', 'The template could not be opened.')); });
      let ready;
      if (clean(config.template_id)) ready = open(clean(config.template_id));
      else {
        // Without a template (a dashboard): pick one of the company's.
        const templates = Array.isArray(data?.templates) ? data.templates : [];
        if (!templates.length) note(root, L('template_widgets_none', 'No document templates yet.'));
        else {
          root.innerHTML = `<div style="padding:12px;display:grid;gap:6px;overflow:auto;max-height:100%">${templates.map((template) => `<button type="button" data-template="${esc(template.id)}" style="text-align:left;padding:10px 12px;border:1px solid var(--fm-border,#e4e7ec);border-radius:10px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);font:inherit;font-weight:600;cursor:pointer">${esc(template.name)}</button>`).join('')}</div>`;
          root.querySelectorAll('[data-template]').forEach((button) => button.addEventListener('click', () => void open(button.dataset.template)));
        }
      }
      return { ready, destroy(){ alive = false; handle?.destroy?.(); root.innerHTML = ''; } };
    };
  }
  const editor = widget((library_, root, options) => library_.mountEditor(root, options));
  const documentOnly = widget((library_, root, options) => library_.mountEditor(root, { ...options, panel: false }));
  const panel = widget((library_, root, options) => library_.mountPanel(root, options));

  function registerRenderers(){
    const widgets = global.FirstMateWidgets;
    if (!widgets?.attachRenderer) return false;
    widgets.attachRenderer('documents.template_editor', '1', editor);
    widgets.attachRenderer('documents.template_document', '1', documentOnly);
    widgets.attachRenderer('documents.template_panel', '1', panel);
    return true;
  }
  if (!registerRenderers()) global.addEventListener('load', registerRenderers, { once: true });
  global.FirstMateTemplateWidgets = { editor, document: documentOnly, panel };
})(window);
