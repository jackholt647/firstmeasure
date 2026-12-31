/* public/libraries/apps/settings/scope-events.js
 *
 * What sets a project scope off: each event it listens for as a row that opens into what then happens, and what it could
 * listen for or do besides. Read from the scope's own definition (v1/scopes/event-map.ts); nothing is changed here. Hosted
 * by Settings › Project Scopes (scopes.js) and drawn with what scope-artifacts.js shares.
 */
(function (root) {
  'use strict';
  const active = (event) => event.connections.some((entry) => entry.enabled && entry.kind !== 'timer');
  function mount(host, options) {
    const { esc, words, array, json, t, fa, facts, conditions, styles, timing } = root.FirstMateScopeArtifacts.shared;
    styles();
    const FILTERS = () => [['connected', t('ev_used', 'In use')], ['unused', t('ev_unused', 'Not used')], ['actions', t('ev_actions', 'What it can do')]];
    let data = null, selected = options.event || '', query = '', filter = 'connected';
    const idOf = (entry) => entry.name || entry.id;
    /** What it is given: words and numbers as they are, anything bigger folded under them. */
    function parameters(input, help = {}) {
      const all = Object.entries(input || {}), small = all.filter(([, value]) => value === null || typeof value !== 'object'), rest = Object.fromEntries(all.filter(([, value]) => value !== null && typeof value === 'object'));
      return `${facts(small.map(([key, value]) => [words(key).replace(/ ids?$/, ''), value === true ? t('yes', 'Yes') : value === false ? t('no', 'No') : String(value ?? '') || help[key] || '']))}${Object.keys(rest).length ? `<details><summary>${esc(t('more', 'More'))}</summary><pre>${esc(json(rest))}</pre></details>` : ''}`;
    }
    const effect = (entry) => `<article class="sa-rule ${options.rule && options.rule === entry.id ? 'is-linked' : ''}" data-se-rule="${esc(entry.id)}"><b>${esc(entry.label)}</b>${entry.enabled && entry.registered !== false && entry.source !== 'Organization rule' ? '' : `<span class="sa-chips">${entry.source === 'Organization rule' ? `<span class="fmst-chip">${esc(t('company_rule', 'For the whole company'))}</span>` : ''}${entry.enabled ? '' : `<span class="fmst-chip">${esc(t('off', 'Off'))}</span>`}${entry.registered === false ? `<span class="fmst-chip bad">${esc(t('cannot_run', 'Cannot run'))}</span>` : ''}</span>`}
        <p class="sa-quiet">${esc([timing(entry.when, selected), entry.source === 'Organization rule' ? '' : entry.location].filter(Boolean).join(' · '))}</p>${conditions(entry.conditions)}${parameters(entry.input, entry.input_help)}
        ${array(entry.artifacts).length || entry.next_event ? `<div class="sa-links">${array(entry.artifacts).map((artifact) => `<button type="button" class="sa-link" data-se-artifact="${esc(artifact.id)}">${esc(artifact.title)}${fa('fa-arrow-right')}</button>`).join('')}${entry.next_event ? `<button type="button" class="sa-link" data-se-jump="${esc(entry.next_event)}">${esc(t('then_event', 'What that sets off'))}${fa('fa-arrow-right')}</button>` : ''}</div>` : ''}
        <details><summary>${esc(t('behind', 'Behind it'))}</summary><div class="sa-part">${entry.description ? `<p class="sa-quiet">${esc(entry.description)}</p>` : ''}${entry.note ? `<p class="sa-quiet">${esc(entry.note)}</p>` : ''}<pre>${esc(json(entry.raw))}</pre></div></details></article>`;
    function detail() {
      host.querySelector('[data-sa-detail]')?.remove();
      let row = null;
      host.querySelectorAll('[data-se-select]').forEach((one) => { const on = one.dataset.seSelect === selected; one.setAttribute('aria-expanded', String(on)); if (on) row = one; });
      if (!row) return;
      const library = filter === 'actions', entry = (library ? data.actions : data.events).find((one) => idOf(one) === selected), el = document.createElement('div');
      const uses = library ? data.events.filter((event) => event.connections.some((one) => one.automation === entry.id)) : [];
      el.className = 'sa-detail'; el.dataset.saDetail = '';
      el.innerHTML = `${entry.description ? `<p class="sa-quiet">${esc(entry.description)}</p>` : ''}${library
        ? `${uses.length ? `<section class="sa-part"><h4>${esc(t('ev_happens_on', 'Happens on'))}</h4><div class="sa-links">${uses.map((event) => `<button type="button" class="sa-link" data-se-jump="${esc(event.name)}">${esc(event.label)}${fa('fa-arrow-right')}</button>`).join('')}</div></section>` : ''}${Object.keys(entry.input || {}).length ? `<section class="sa-part"><h4>${esc(t('ev_takes', 'What it takes'))}</h4>${parameters(entry.input)}</section>` : ''}`
        : `${entry.connections.map(effect).join('')}${Object.keys(entry.payload || {}).length ? `<details><summary>${esc(t('ev_carries', 'What it carries'))}</summary>${parameters(entry.payload)}</details>` : ''}`}<p class="sa-quiet">${esc(idOf(entry))}</p>`;
      row.after(el);
      el.querySelectorAll('[data-se-artifact]').forEach((button) => button.addEventListener('click', () => { const artifact = array(data.artifacts).find((one) => one.id === button.dataset.seArtifact); if (artifact) options.onArtifact?.(artifact); }));
      el.querySelectorAll('[data-se-jump]').forEach((button) => button.addEventListener('click', () => { query = ''; host.querySelector('.sa-search').value = ''; open(button.dataset.seJump); options.onSelect?.(selected); }));
      el.querySelector('.is-linked')?.scrollIntoView({ block:'nearest' });
    }
    /** Shows one event, in the list it is in. */
    function open(name) {
      selected = name;
      const event = data.events.find((one) => one.name === name);
      if (event) filter = event.connections.length ? 'connected' : 'unused';
      draw();
      [...host.querySelectorAll('[data-se-select]')].find((row) => row.dataset.seSelect === name)?.scrollIntoView({ block:'nearest' });
    }
    function draw() {
      const library = filter === 'actions', terms = query.toLowerCase().split(/\s+/).filter(Boolean);
      const entries = (library ? data.actions : data.events).filter((entry) => (library || (filter === 'connected') === entry.connections.length > 0) && terms.every((term) => `${json(entry)} ${words(json(entry))}`.toLowerCase().includes(term))).sort((a, b) => a.label.localeCompare(b.label));
      host.querySelectorAll('[data-se-filter]').forEach((button) => button.setAttribute('aria-checked', String(button.dataset.seFilter === filter)));
      host.querySelector('[data-se-list]').innerHTML = entries.map((entry) => {
        const then = library ? '' : [...new Set(entry.connections.map((one) => one.label))].slice(0, 3).join(' · ');
        return `<button type="button" class="fmst-row ${library || active(entry) ? '' : 'is-off'}" data-se-select="${esc(idOf(entry))}" aria-expanded="false"><span class="fmst-row-icon">${fa(library ? 'fa-gear' : 'fa-bolt')}</span><span class="fmst-row-text"><b>${esc(entry.label)}</b>${then ? `<small>${esc(then)}</small>` : ''}</span>${!library && entry.connections.length > 1 ? `<span class="fmst-value">${entry.connections.length}</span>` : ''}<span class="fmst-go">${fa('fa-chevron-down')}</span></button>`;
      }).join('') || `<div class="fmst-empty">${fa('fa-bolt')}<b>${esc(t('nothing_found', 'Nothing found'))}</b></div>`;
      detail();
    }
    async function load() {
      host.innerHTML = `<div class="fmst-wait" role="status">${fa('fa-circle-notch fa-spin')}</div>`;
      try {
        data = await root.PlatformAPI.scopes.eventMap(options.orgId, options.branchId, options.templateId);
        if (!host.isConnected) return;
        host.innerHTML = `<div class="sa-root"><div class="sa-tools"><label class="fmst-input">${fa('fa-magnifying-glass')}<input type="search" class="sa-search" placeholder="${esc(t('find_here', 'Search'))}" aria-label="${esc(t('find_here', 'Search'))}"></label><span class="fmst-seg" role="radiogroup" aria-label="${esc(t('show', 'Show'))}">${FILTERS().map(([id, label]) => `<button type="button" role="radio" data-se-filter="${id}">${esc(label)}</button>`).join('')}</span></div><div class="fmst-card sa-list" data-se-list></div></div>`;
        host.querySelector('.sa-search').addEventListener('input', (event) => { event.stopPropagation(); query = event.target.value; draw(); });
        host.querySelectorAll('[data-se-filter]').forEach((button) => button.addEventListener('click', () => { filter = button.dataset.seFilter; selected = ''; draw(); options.onSelect?.(''); }));
        host.querySelector('[data-se-list]').addEventListener('click', (event) => { const row = event.target.closest('[data-se-select]'); if (!row) return; selected = row.dataset.seSelect === selected ? '' : row.dataset.seSelect; options.rule = ''; detail(); options.onSelect?.(filter === 'actions' ? '' : selected); });
        // A link that names only the rule opens the event it is on.
        const from = selected || (options.rule && data.events.find((one) => one.connections.some((entry) => entry.id === options.rule))?.name);
        if (from) open(from); else draw();
      } catch (error) {
        if (!host.isConnected) return;
        host.innerHTML = `<div class="fmst-empty" role="alert">${fa('fa-triangle-exclamation')}<b>${esc(error?.message || t('not_loaded', 'This could not be loaded.'))}</b><button type="button" class="fmst-btn">${esc(t('try_again', 'Try again'))}</button></div>`;
        host.querySelector('button').addEventListener('click', load);
      }
    }
    void load();
    return { canLeave:async () => true };
  }
  root.FirstMateScopeEvents = { mount };
})(window);
