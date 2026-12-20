// A card's earlier versions in Template Studio (docs/architecture/document-templates.md, "The list"): the card opens
// outward into a row of small page pictures (a workflow's: the icon it had), each with when it was published and by whom. A version can be looked at
// and rolled back to. Rolling back publishes the older version again as the newest one: no version is ever changed or
// removed, and documents keep the version they were made with.
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PLURAL = { template: 'templates', theme: 'themes', workflow: 'workflows' };

/**
 * options: { orgId, kind, row, text(key, fallback, vars), openModal, toast(message, ok), onClose(), onPublished() }.
 * Returns { el, row, refresh(row), drawn(event), close() }. The caller puts `el` in its grid.
 */
export function openVersions(options){
  const { orgId, kind, text } = options;
  const docs = window.DocumentsAPI, resource = docs[PLURAL[kind]];
  let row = options.row, versions = null, closed = false, look = null;
  const name = () => String(row.name || '').trim();
  const still = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const el = document.createElement('section');
  const compact = kind === 'workflow';
  el.className = compact ? 'fmdx-versions fmdx-versions-compact' : 'fmdx-versions';
  el.dataset.versionsOf = row.id;
  el.setAttribute('role', 'region');
  el.innerHTML = `<div class="fmdx-versions-clip"><div class="fmdx-versions-panel">
      <button type="button" class="fmdx-icon-btn" data-versions-close aria-label="${esc(text('versions_close', 'Close versions'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button>
      <ol class="fmdx-versions-row" data-versions-row></ol>
    </div></div>`;
  const list = el.querySelector('[data-versions-row]');
  const label = () => el.setAttribute('aria-label', text('versions_of', 'Versions of {name}', { name: name() }));
  label();

  const locale = () => window.PlatformLanguage?.formatLocale?.('en-US') || 'en-US';
  function when(version, full = false){
    const date = new Date(version.published_at);
    if (Number.isNaN(date.getTime())) return '';
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return date.toLocaleString(locale(), { month: 'short', day: 'numeric', ...(sameYear && !full ? {} : { year: 'numeric' }), hour: 'numeric', minute: '2-digit' });
  }
  const who = (version) => version.published_by_name || (version.published_by === 'system' ? 'FirstMate' : '');
  const picture = (version) => ({ id: version.picture_id || `${row.id}-version-${version.version}`, thumbnail: version.thumbnail });

  // Only what differs is written: a picture arriving or somebody publishing never redraws the row.
  function draw(){
    const known = new Map([...list.children].map((item) => [item.dataset.version, item]));
    versions.forEach((version, at) => {
      const key = String(version.version);
      let item = known.get(key);
      if (!item) {
        item = document.createElement('li');
        item.dataset.version = key;
        item.innerHTML = compact
          ? '<button type="button" class="fmdx-version fmdx-version-compact"><span data-version-picture></span><span class="fmdx-version-text"><strong></strong><small></small></span></button>'
          : '<button type="button" class="fmdx-version"><span data-version-picture></span><strong></strong><small></small></button>';
        item.firstChild.addEventListener('click', () => openLook(versions.find((entry) => String(entry.version) === key)));
      }
      known.delete(key);
      const button = item.firstChild, date = when(version), by = version.current ? [text('versions_latest', 'Latest'), who(version)].filter(Boolean).join(' · ') : who(version);
      const put = (node, value) => { if (node.textContent !== value) node.textContent = value; };
      put(button.querySelector('strong'), date);
      put(button.querySelector('small'), by);
      button.classList.toggle('current', version.current === true);
      button.setAttribute('aria-label', [text('version_number', 'Version {n}', { n: version.version }), date, by].filter(Boolean).join(', '));
      const shown = button.querySelector('[data-version-picture]');
      if (kind === 'workflow') docs.thumbnails.icon(shown, version.icon); else docs.thumbnails.paint(shown, orgId, kind, picture(version));
      if (list.children[at] !== item) list.insertBefore(item, list.children[at] || null);
    });
    known.forEach((item) => item.remove());
  }

  async function load(){
    try {
      const result = await resource.versions(orgId, row.id, { pictures: 1 });
      if (closed) return;
      versions = result.versions || [];
      draw();
    } catch (error) {
      if (!closed && !versions) list.innerHTML = `<li class="fmdx-versions-none">${esc(error?.message || text('versions_failed', 'The versions could not load.'))}</li>`;
    }
  }

  // ---- looking at one -----------------------------------------------------------------------------------------
  function openLook(version){
    if (!version) return;
    const title = [text('version_number', 'Version {n}', { n: version.version }), when(version, true), who(version)].filter(Boolean).join(' · ');
    // A workflow's version is its icon and its pages, by name; a template's or theme's is its pages as pictures.
    const body = kind === 'workflow'
      ? `<div class="fmdx-version-pages fmdx-version-flow" data-version-pages tabindex="0" aria-label="${esc(title)}"><span class="fmdx-version-icon" data-version-icon></span>${(version.steps || []).length ? `<ol class="fmdx-version-steps">${version.steps.map((step) => `<li>${esc(step)}</li>`).join('')}</ol>` : ''}</div>`
      : `<div class="fmdx-version-pages" data-version-pages tabindex="0" aria-label="${esc(title)}"><img alt="" data-version-small></div>`;
    const modal = options.openModal(`<h2>${esc(name())}</h2><p class="fmdx-version-sub">${esc(title)}</p>
      ${body}
      ${version.current ? '' : `<div class="fmdx-version-foot"><button type="button" class="fmdx-btn primary" data-version-rollback><i class="fas fa-rotate-left" aria-hidden="true"></i>${esc(text('version_rollback', 'Roll back to this version'))}</button></div>`}`,
    { className: 'fmdx-modal-wide fmdx-version-look', onClose: () => { look = null; } });
    look = modal;
    const pages = modal.el.querySelector('[data-version-pages]'), small = pages.querySelector('[data-version-small]');
    const shown = picture(version);
    if (kind === 'workflow') docs.thumbnails.icon(pages.querySelector('[data-version-icon]'), version.icon);
    else if (shown.thumbnail?.key) small.src = docs.thumbnails.url(orgId, kind, shown.id, shown.thumbnail.key); else small.remove();
    // The small picture is there at once; a template's full pages take its place when they are drawn.
    if (kind === 'template') {
      pages.setAttribute('aria-busy', 'true');
      resource.versionPages(orgId, row.id, version.version).then((result) => {
        if (look !== modal || !result.pages?.length) return;
        const images = result.pages.map((src) => Object.assign(new Image(), { alt: '', src }));
        return Promise.all(images.map((image) => image.decode().catch(() => {}))).then(() => { if (look === modal) pages.replaceChildren(...images); });
      }).catch(() => {}).finally(() => pages.removeAttribute('aria-busy'));
    }
    const button = modal.el.querySelector('[data-version-rollback]');
    button?.addEventListener('click', async () => {
      button.disabled = true;
      const done = await rollBack(version).catch((error) => { options.toast(error?.message || text('version_rollback_failed', 'That version could not be published.'), false); return false; });
      if (done) modal.close(); else button.disabled = false;
    });
  }

  async function rollBack(version){
    // Read now, not from the list: somebody may be editing it or have published since it was drawn.
    const now = kind === 'workflow' ? await resource.get(orgId, row.id) : await resource.editing(orgId, row.id);
    const item = now[kind] || now, current = Number(item.current_version || 0);
    const question = text('version_rollback_ask', 'Version {n} becomes the newest version of “{name}”. Existing documents keep the version they have, and no version is deleted.', { n: version.version, name: name() });
    const lost = now.has_draft === true ? ` ${text('version_rollback_draft', 'It also has unpublished changes, and they will be lost.')}` : '';
    const sure = await (window.PlatformUI?.confirm || window.Portal?.ui?.confirm || ((message) => Promise.resolve(window.confirm(message))))(question + lost, {
      title: text('version_rollback_title', 'Roll back?'), danger: !!lost,
      okLabel: lost ? text('version_rollback_lose', 'Discard changes and roll back') : text('version_rollback_ok', 'Roll back')
    });
    if (!sure) return false;
    const read = await resource.version(orgId, row.id, version.version);
    const definition = (read.version || read).definition;
    if (!definition || !Object.keys(definition).length) throw new Error(text('version_empty', 'That version has nothing in it.'));
    await resource.publish(orgId, row.id, { definition, expected_version: current });
    options.toast(text('version_rolled_back', 'Rolled back. Version {n} is the newest again.', { n: version.version }), true);
    options.onPublished();
    return true;
  }

  function close(){
    if (closed) return;
    closed = true;
    el.classList.remove('open');
    const gone = () => el.remove();
    if (still() || !el.isConnected) gone();
    else { el.addEventListener('transitionend', (event) => { if (event.target === el) gone(); }); setTimeout(gone, 400); }
    options.onClose();
  }
  el.querySelector('[data-versions-close]').addEventListener('click', close);
  el.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.stopPropagation(); close(); } });
  void load();
  return {
    el, get row(){ return row; }, close,
    /** The item was read again: a newer version joins the row. */
    refresh(next){ const changed = Number(next.current_version) !== Number(row.current_version); row = next; label(); if (changed) void load(); },
    drawn(event){
      const version = versions?.find((entry) => picture(entry).id === event.id);
      if (!version || event.draft) return;
      version.thumbnail = event.thumbnail;
      draw();
    }
  };
}
