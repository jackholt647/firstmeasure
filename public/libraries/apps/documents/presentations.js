/* public/libraries/apps/documents/presentations.js
 *
 * Template Studio's Presentations tab (docs/architecture/presentation-modules.md, "The Presentations tab"): what a card
 * says and what its menu does, what New starts from, and a presentation open in its editor (presentation-editor.js) in
 * the studio's own place. studio.js loads this file when the tab is first opened and keeps the list, the search, the
 * address and the way back.
 */
const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const arr = (value) => (Array.isArray(value) ? value : []);
const text = (value) => String(value ?? '').trim();
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
const lt = (key, fallback, vars) => {
  let value = globalThis.PlatformLanguage?.text('documents', key, fallback, vars) ?? fallback;
  for (const [name, replacement] of Object.entries(vars || {})) value = String(value).replace(`{${name}}`, String(replacement));
  return value;
};
const counted = (n, one, many) => n === 1 ? lt(...one) : lt(...many, { n });
const slidesOf = (row) => counted(Number(row.slides), ['pres_slide_one', '1 slide'], ['pres_slides', '{n} slides']);

/** The second line of a card: how many slides, what is out of the ordinary, and how many proposals show it (named in the tooltip). */
export function cardDetails(row) {
  const used = arr(row.used_by);
  return {
    parts: [Number(row.slides) ? slidesOf(row) : '', row.status === 'archived' ? lt('list_archived', 'Archived') : row.has_draft ? lt('theme_widgets_unpublished', 'Unpublished changes') : '',
      used.length ? counted(used.length, ['pres_proposal_one', '1 proposal'], ['pres_proposals', '{n} proposals']) : ''],
    title: used.map((proposal) => text(proposal.name)).filter(Boolean).join('\n')
  };
}

/**
 * host: { orgId, api (DocumentsAPI), menu(trigger, items), restore(row) -> a menu item, rename({ title, value, onSave }),
 *   modal(html, options), toast(words, good), failed(error, words), confirm(words), open(id, thread), reload() }
 */
export function presentationActions(host) {
  const { orgId, api } = host;
  const act = async (work, words) => { try { await work(); await host.reload(); } catch (error) { host.failed(error, words); } };
  const make = (deck) => async (name) => {
    const made = obj((await api.presentations.create(orgId, { ...(text(name) ? { name: text(name) } : {}), ...(deck ? { deck_id: deck.deck_id } : {}) })).presentation);
    return (thread) => host.open(text(made.id), thread);
  };
  /** What New makes: FirstMate's decks by their first slide, and a blank one (the studio's makeOptions). */
  async function makeOptions() {
    const decks = arr((await api.presentations.decks(orgId)).decks);
    return [
      ...decks.map((deck) => ({ id: text(deck.deck_id), label: text(deck.name), note: slidesOf(deck), picture: deck, pictureKind: 'presentation', make: make(deck) })),
      { id: 'blank', label: lt('pres_blank', 'Blank presentation'), icon: 'fa-desktop', make: make(null) }
    ];
  }
  return {
    makeOptions,
    menu(trigger, row) {
      if (row.status === 'archived') { host.menu(trigger, [host.restore(row)]); return; }
      const id = text(row.id), name = text(row.name) || lt('present_untitled', 'Untitled'), used = arr(row.used_by).length;
      host.menu(trigger, [
        { icon: 'fa-pen', label: lt('m_5b9378df7220c1', 'Edit'), onSelect: () => host.open(id) },
        { icon: 'fa-i-cursor', label: lt('m_e32e6dab52dcf9', 'Rename'), onSelect: () => host.rename({ title: lt('pres_rename', 'Rename presentation'), value: name, onSave: async (value) => { await api.presentations.patch(orgId, id, { name: value }); await host.reload(); } }) },
        { icon: 'fa-copy', label: lt('m_24fc1d3519ef6a', 'Duplicate'), onSelect: () => act(() => api.presentations.duplicate(orgId, id), lt('pres_duplicate_failed', 'The presentation could not be duplicated.')) },
        ...(row.version ? [{ icon: 'fa-tv', label: lt('pres_showroom', 'Showroom screen'), onSelect: () => showroom(host, id) }] : []),
        { icon: 'fa-box-archive', label: lt('m_5546a92389e386', 'Archive'), danger: true, onSelect: async () => {
          const words = used ? lt('pres_archive_used', 'Archive “{name}”? Proposals that show it keep showing it.', { name }) : lt('pres_archive', 'Archive “{name}”?', { name });
          if (await host.confirm(words)) await act(() => api.presentations.patch(orgId, id, { status: 'archived' }), lt('pres_archive_failed', 'The presentation could not be archived.'));
        } }
      ]);
    },
    /** New without the assistant: the same choices in a window. */
    async newDialog() {
      const options = await makeOptions().catch((error) => { host.failed(error, lt('studio_make_failed', 'That could not be made.')); return null; });
      if (!options) return;
      const modal = host.modal(`<h2><i class="fas fa-desktop"></i> ${esc(lt('studio_make_presentation', 'New presentation'))}</h2><div class="fmdx-make"><div class="fmdx-pick-grid fmdx-make-grid is-slides">${options.map(optionCard).join('')}</div></div>`, { className: 'fmdx-modal-wide' });
      paintOptions(modal.el, options, host);
      modal.el.addEventListener('click', async (event) => {
        const card = event.target.closest('[data-make-option]'), option = card && options.find((entry) => entry.id === card.dataset.makeOption);
        if (!option) return;
        const cards = [...modal.el.querySelectorAll('[data-make-option]')];
        cards.forEach((entry) => { entry.disabled = true; });
        try { const open = await option.make(''); modal.close(); open(); }
        catch (error) { cards.forEach((entry) => { entry.disabled = false; }); host.failed(error, lt('studio_make_failed', 'That could not be made.')); }
      });
    }
  };
}
/** A link that plays the published presentation round and round, for a screen nobody can leave it on. */
async function showroom(host, id) {
  const { orgId, api } = host;
  let links = [], url = '', busy = false;
  const modal = host.modal('<div data-showroom></div>', { className: 'narrow' }), box = modal.el.querySelector('[data-showroom]');
  const draw = () => {
    box.innerHTML = `<h2><i class="fas fa-tv"></i> ${esc(lt('pres_showroom', 'Showroom screen'))}</h2>
      ${url ? `<div class="fmdx-showroom-code" role="img" aria-label="${esc(lt('pres_showroom_code', 'Code to scan with the screen'))}">${globalThis.FMDocWidgets?.qr?.svg(url, { color: '#111827' }) || ''}</div><p class="fmdx-showroom-url">${esc(url)}</p>`
        : `<p>${esc(lt('pres_showroom_about', 'It plays by itself, starts over when nobody touches it, and always shows what is published.'))}</p>`}
      <div class="fmdx-modal-foot">${links.length ? `<button type="button" class="fmdx-btn" data-showroom-off ${busy ? 'disabled' : ''}>${esc(links.length === 1 ? lt('pres_showroom_off', 'Turn off the link') : lt('pres_showroom_off_all', 'Turn off all {n} links', { n: links.length }))}</button>` : ''}
      <button type="button" class="fmdx-btn primary" ${url ? 'data-showroom-copy' : 'data-showroom-make'} ${busy ? 'disabled' : ''}>${esc(url ? lt('pres_showroom_copy', 'Copy link') : lt('pres_showroom_make', 'Get a link'))}</button></div>`;
  };
  const run = async (work, words) => { if (busy) return; busy = true; draw(); try { await work(); links = arr((await api.presentations.showroom.list(orgId, id)).links); } catch (error) { host.failed(error, words); } busy = false; draw(); };
  modal.el.addEventListener('click', (event) => {
    if (event.target.closest('[data-showroom-make]')) void run(async () => { url = text((await api.presentations.showroom.create(orgId, id)).url); }, lt('pres_showroom_failed', 'The link could not be made.'));
    else if (event.target.closest('[data-showroom-off]')) void run(async () => { await api.presentations.showroom.off(orgId, id); url = ''; }, lt('pres_showroom_off_failed', 'The link could not be turned off.'));
    else if (event.target.closest('[data-showroom-copy]')) Promise.resolve(navigator.clipboard?.writeText(url)).then(() => host.toast(lt('pres_showroom_copied', 'Copied.'), true), () => {});
  });
  draw();
  links = arr((await api.presentations.showroom.list(orgId, id).catch(() => ({}))).links);
  if (modal.el.isConnected && !busy) draw();
}
const optionCard = (option) => `<button type="button" class="fmdx-pick-card" data-make-option="${esc(option.id)}">${option.picture ? '<span class="fmdx-thumb" data-make-picture></span>' : `<span class="fmdx-pick-icon"><i class="fas ${esc(option.icon)}" aria-hidden="true"></i></span>`}<strong>${esc(option.label)}</strong>${option.note ? `<small>${esc(option.note)}</small>` : ''}</button>`;
function paintOptions(root, options, { api, orgId }) {
  for (const card of root.querySelectorAll('[data-make-option]:has([data-make-picture])')) api.thumbnails.paint(card.querySelector('[data-make-picture]'), orgId, 'presentation', options.find((option) => option.id === card.dataset.makeOption).picture);
}
