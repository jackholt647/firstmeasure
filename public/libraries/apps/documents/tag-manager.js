const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const request = (org, path = '', method = 'GET', body) => {
  const options = { method, ...(body === undefined ? {} : { body }) };
  const resource = `/organizations/${encodeURIComponent(org)}/tags${path}`;
  if (window.DocumentsAPI?.request) return window.DocumentsAPI.request(resource, options);
  const base = new URL(window.PlatformAPI.baseUrl().replace(/\/platform\/?$/, '/documents'), location.href).href.replace(/\/$/, '');
  return window.PlatformAPI.request(`${base}${resource}`, options);
};

const lt = (key, fallback, values) => globalThis.PlatformLanguage?.text?.('documents', key, fallback, values) ?? fallback.replace(/\{(\w+)\}/g, (_, name) => String(values?.[name] ?? ''));

/** The tags of one record (a project's document, a marketing piece) in a small window: the same field its settings have, saved as it is changed. */
export function openTagManager(org, options = {}) {
  const title = lt('tags_title', 'Tags');
  const dialog = document.createElement('dialog');
  dialog.className = 'fmdx-tag-dialog';
  dialog.setAttribute('aria-label', title);
  dialog.innerHTML = `<header><strong>${esc(title)}</strong><button type="button" data-close aria-label="${esc(lt('m_3742924668fb10', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></header><div data-field></div>`;
  const close = () => {
    if (dialog.dataset.closing !== undefined) return;
    dialog.dataset.closing = '';
    setTimeout(() => dialog.close(), matchMedia('(prefers-reduced-motion:reduce)').matches ? 0 : 160);
  };
  dialog.querySelector('[data-close]').addEventListener('click', close);
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
  dialog.addEventListener('click', (event) => { if (event.target === dialog) close(); });
  dialog.addEventListener('close', () => dialog.remove(), { once:true });
  document.body.append(dialog);
  dialog.showModal();
  mountTagField(dialog.querySelector('[data-field]'), org, options);
  dialog.querySelector('input')?.focus();
}

/**
 * A template's or workflow's own tag field (its settings): the chosen tags as chips, and a box that finds an
 * existing tag or makes a new one. Every change is saved through options.save(tagIds) at once.
 */
export function mountTagField(host, org, options = {}) {
  let selected = [...new Set(options.tags || [])];
  let tags = [];
  let query = '';
  let active = 0;
  let busy = false;
  let refocusing = false;
  const field = document.createElement('div');
  field.className = 'fmdx-tag-field';
  host.replaceChildren(field);
  const labelFor = id => tags.find(t => t.id === id)?.label || id;
  const matches = () => {
    const q = query.trim().toLowerCase();
    const found = tags.filter(t => !t.archived && !selected.includes(t.id) && (!q || t.label.toLowerCase().includes(q)));
    const exact = tags.some(t => t.label.toLowerCase() === q);
    return [...found.slice(0, 8).map(t => ({ id:t.id, label:t.label })), ...(q && !exact ? [{ create:query.trim(), label:lt('tags_create', 'Create “{name}”', { name:query.trim() }) }] : [])];
  };
  const status = text => { const el = field.querySelector('[data-tag-status]'); if (el) el.textContent = text || ''; };
  async function commit(next) {
    const before = selected;
    selected = next; draw(true);
    busy = true; status(lt('tags_saving', 'Saving…'));
    try { await options.save?.([...selected]); status(''); }
    catch (error) { selected = before; draw(true); status(error?.message || lt('tags_save_failed', 'Could not save tags.')); }
    finally { busy = false; }
  }
  async function choose(option) {
    if (!option || busy) return;
    query = ''; active = 0;
    if (option.create) {
      try {
        busy = true; status(lt('tags_saving', 'Saving…'));
        const { tag } = await request(org, '', 'POST', { label:option.create });
        tags.push(tag); busy = false;
        await commit([...selected, tag.id]);
      } catch (error) { busy = false; status(error?.message || lt('tags_save_failed', 'Could not save tags.')); }
      return;
    }
    await commit([...selected, option.id]);
  }
  function draw(keepFocus) {
    const input = field.querySelector('input');
    const hadFocus = keepFocus || document.activeElement === input;
    const options = hadFocus ? matches() : [];
    if (active >= options.length) active = 0;
    field.innerHTML = `<div class="fmdx-tag-box">${selected.map(id => `<span class="fmdx-tag-chip">${esc(labelFor(id))}<button type="button" data-remove="${esc(id)}" aria-label="${esc(lt('tags_remove', 'Remove {name}', { name:labelFor(id) }))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></span>`).join('')}<input type="text" role="combobox" aria-expanded="${options.length ? 'true' : 'false'}" aria-autocomplete="list" aria-label="${esc(lt('tags_add_label', 'Add a tag'))}" placeholder="${esc(selected.length ? '' : lt('tags_add_placeholder', 'Add a tag…'))}" maxlength="80" value="${esc(query)}"></div>${options.length ? `<div class="fmdx-tag-options" role="listbox">${options.map((o, i) => `<button type="button" role="option" data-option="${i}" aria-selected="${i === active}"${o.create ? ' class="create"' : ''}>${o.create ? '<i class="fas fa-plus" aria-hidden="true"></i>' : '<i class="fas fa-tag" aria-hidden="true"></i>'}${esc(o.label)}</button>`).join('')}</div>` : ''}<div class="fmdx-tag-status" data-tag-status role="status"></div>`;
    const box = field.querySelector('input');
    box.addEventListener('input', () => { query = box.value; active = 0; draw(true); });
    box.addEventListener('focus', () => { if (!refocusing) draw(true); });
    box.addEventListener('blur', () => setTimeout(() => { if (!field.contains(document.activeElement)) { query = box.value; draw(false); } }, 120));
    box.addEventListener('keydown', event => {
      const list = matches();
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); active = (active + (event.key === 'ArrowDown' ? 1 : -1) + list.length) % Math.max(1, list.length); draw(true); }
      else if (event.key === 'Enter') { event.preventDefault(); choose(list[active]); }
      else if (event.key === 'Escape') { query = ''; draw(false); box.blur(); }
      else if (event.key === 'Backspace' && !box.value && selected.length) commit(selected.slice(0, -1));
    });
    field.querySelectorAll('[data-option]').forEach(button => button.addEventListener('mousedown', event => { event.preventDefault(); choose(matches()[Number(button.dataset.option)]); }));
    field.querySelectorAll('[data-remove]').forEach(button => button.addEventListener('click', () => commit(selected.filter(id => id !== button.dataset.remove))));
    if (hadFocus) { refocusing = true; box.focus(); box.setSelectionRange(box.value.length, box.value.length); refocusing = false; }
  }
  draw(false);
  request(org).then(result => { tags = (result?.tags || []).slice(); draw(document.activeElement === field.querySelector('input')); })
    .catch(error => status(error?.message || lt('tags_load_failed', 'Tags could not load.')));
  return { setTags(next) { selected = [...new Set(next || [])]; draw(false); } };
}

/** Template Studio › Settings › Tags: the organization's whole tag list, where tags are added, renamed and archived. */
export async function mountTagSettings(host, org) {
  let tags = [];
  let editing = '';
  let message = '';
  const run = task => async () => { try { message = ''; await task(); } catch (error) {
    // Changed by someone else meanwhile: theirs is read again, and what was typed can be saved over it.
    if (Number(error?.status) === 409) { message = lt('tags_changed', 'Someone else just changed this tag. Try again.'); const typed = host.querySelector('[data-rename-form] input')?.value; await load().catch(() => {}); const input = host.querySelector('[data-rename-form] input'); if (input && typed !== undefined) input.value = typed; return; }
    message = error?.message || lt('tags_save_failed', 'Could not save tags.'); draw();
  } };
  async function load() { ({ tags } = await request(org)); tags = (tags || []).slice().sort((a, b) => Number(!!a.archived) - Number(!!b.archived) || String(a.label).localeCompare(String(b.label))); draw(); }
  function draw() {
    if (!host.isConnected) return;
    const live = tags.filter(t => !t.archived), archived = tags.filter(t => t.archived);
    const row = t => `<li class="fmdx-tags-row${t.archived ? ' archived' : ''}">${editing === t.id
      ? `<form data-rename-form="${esc(t.id)}" class="fmdx-tags-rename"><input name="label" value="${esc(t.label)}" maxlength="80" required aria-label="${esc(lt('tags_label', 'Tag label'))}"><button type="submit" class="fmdx-btn primary">${esc(lt('tags_save', 'Save'))}</button><button type="button" class="fmdx-btn" data-cancel>${esc(lt('tags_cancel', 'Cancel'))}</button></form>`
      : `<span class="fmdx-tags-name"><i class="fas fa-tag" aria-hidden="true"></i><strong>${esc(t.label)}</strong></span><span class="fmdx-tags-actions">${t.archived ? '' : `<button type="button" class="fmdx-btn" data-rename="${esc(t.id)}">${esc(lt('tags_rename', 'Rename'))}</button>`}<button type="button" class="fmdx-btn" data-archive="${esc(t.id)}">${esc(t.archived ? lt('tags_restore', 'Restore') : lt('tags_archive', 'Archive'))}</button></span>`}</li>`;
    host.innerHTML = `
      <form class="fmdx-tags-add" data-add><input name="label" maxlength="80" required placeholder="${esc(lt('tags_new_placeholder', 'New tag name'))}" aria-label="${esc(lt('tags_new_placeholder', 'New tag name'))}"><button type="submit" class="fmdx-btn primary"><i class="fas fa-plus" aria-hidden="true"></i>${esc(lt('tags_add', 'Add tag'))}</button></form>
      <p class="fmdx-tags-message" role="status">${esc(message)}</p>
      <ul class="fmdx-tags-list">${live.map(row).join('') || `<li class="fmdx-tags-empty">${esc(lt('tags_empty', 'No tags yet. Add one above.'))}</li>`}</ul>
      ${archived.length ? `<p class="fmdx-tags-sub">${esc(lt('tags_archived', 'Archived'))}</p><ul class="fmdx-tags-list">${archived.map(row).join('')}</ul>` : ''}`;
    host.querySelector('[data-add]').addEventListener('submit', event => { event.preventDefault(); const label = new FormData(event.target).get('label'); run(async () => { await request(org, '', 'POST', { label }); await load(); })(); });
    host.querySelectorAll('[data-rename]').forEach(el => el.addEventListener('click', () => { editing = el.dataset.rename; draw(); host.querySelector('[data-rename-form] input')?.select(); }));
    host.querySelector('[data-cancel]')?.addEventListener('click', () => { editing = ''; draw(); });
    host.querySelector('[data-rename-form]')?.addEventListener('submit', event => { event.preventDefault(); const t = tags.find(x => x.id === event.target.dataset.renameForm); const label = new FormData(event.target).get('label'); run(async () => { await request(org, `/${encodeURIComponent(t.id)}`, 'PATCH', { label, expected_revision:t.revision }); editing = ''; await load(); })(); });
    host.querySelectorAll('[data-archive]').forEach(el => el.addEventListener('click', run(async () => { const t = tags.find(x => x.id === el.dataset.archive); await request(org, `/${encodeURIComponent(t.id)}`, 'PATCH', { archived:!t.archived, expected_revision:t.revision }); await load(); })));
  }
  host.innerHTML = `<p class="fmdx-tags-message" role="status">${esc(lt('tags_loading', 'Loading tags…'))}</p>`;
  try { await load(); }
  catch (error) {
    host.innerHTML = `<p class="fmdx-tags-message" role="status">${esc(error?.message || lt('tags_load_failed', 'Tags could not load.'))}</p><button type="button" class="fmdx-btn" data-retry>${esc(lt('tags_retry', 'Retry'))}</button>`;
    host.querySelector('[data-retry]').addEventListener('click', () => mountTagSettings(host, org));
  }
}
