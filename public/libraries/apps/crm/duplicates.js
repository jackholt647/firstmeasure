/* public/libraries/apps/crm/duplicates.js
 *
 * Records that may be the same person or the same sale (docs/architecture/contacts.md, "Duplicates"): a badge with how
 * many, shown only when there are some, and the window where each pair is merged or told apart.
 *
 *   FirstMateCrmDuplicates.badge(element, { orgId, onDone })   draws the badge (nothing at none) in a header
 *   FirstMateCrmDuplicates.open({ orgId, onDone })             the merge window
 */
(function(){
  'use strict';
  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const L = (key, fallback, values) => {
    const message = globalThis.PlatformLanguage?.text?.('crm', key, fallback, values) ?? fallback;
    return values ? String(message).replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match) : message;
  };
  const contacts = () => window.PlatformAPI?.contacts;
  const toast = (message, ok = true) => (window.Portal?.ui || window.PlatformUI)?.showToast?.(ok ? L('done', 'Done') : L('not_done', 'Not done'), message, ok);
  const calm = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  const FRESH = 60_000;
  const known = new Map(); // orgId -> { at, list, pending }

  /** The open pairs, read at most once a minute; contacts first, as merging two people can show two sales to be one. */
  function read(orgId, again = false){
    const last = known.get(orgId);
    if (!again && last && (last.pending || Date.now() - last.at < FRESH)) return last.pending || Promise.resolve(last.list);
    const pending = Promise.all(['contact', 'project'].map((kind) => contacts().duplicates(orgId, kind).then((r) => arr(r.duplicates))))
      .then((lists) => { const list = lists.flat(); known.set(orgId, { at: Date.now(), list }); return list; }, (error) => { known.delete(orgId); throw error; });
    known.set(orgId, { at: 0, list: last?.list || [], pending });
    return pending;
  }
  const badges = new Set();
  function drawBadge(badge){
    const n = known.get(badge.orgId)?.list.length || 0, label = L('duplicates', 'Duplicates');
    if (badge.el.dataset.n === String(n)) return;
    badge.el.dataset.n = String(n);
    badge.el.innerHTML = n ? `<button type="button" class="crm-btn crm-dups-badge" aria-haspopup="dialog" aria-label="${esc(`${label}: ${n}`)}" title="${esc(label)}"><i class="fas fa-clone" aria-hidden="true"></i><b>${n}</b></button>` : '';
  }
  function badge(el, { orgId, onDone } = {}){
    if (!el || !contacts()?.duplicates) return;
    for (const old of badges) if (!old.el.isConnected) badges.delete(old);
    const own = { el, orgId }; badges.add(own);
    el.addEventListener('click', (event) => { if (event.target.closest('button')) open({ orgId, onDone }); });
    drawBadge(own);
    read(orgId).then(() => { if (el.isConnected) drawBadge(own); }, () => {});
  }

  /** A phone number the way it is said: (312) 555-0142. One that is not ten digits stays as written. */
  const phone = (v) => { const d = text(v).replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : text(v); };
  const day = (v) => { const at = Date.parse(text(v)); return Number.isFinite(at) ? new Date(at).toLocaleDateString(undefined, { month:'short', day:'numeric', year:'numeric' }) : ''; };
  /** One record of a pair: its name and the lines that tell it apart, each [icon, words, what it is]. */
  async function describe(orgId, kind, id){
    if (kind === 'contact') {
      const c = (await contacts().get(orgId, id).catch(() => null))?.contact || {};
      return { title: text(c.name || c.email || c.phone) || id, lines: [['fa-phone', phone(c.phone), 'phone'], ['fa-envelope', text(c.email), 'email'], ['fa-location-dot', text(c.address?.formatted || c.address?.line1 || c.address), 'address'], ['fa-clock', day(c.created_at), 'added']] };
    }
    const p = (await window.PlatformAPI.projects.get(orgId, id).catch(() => null))?.document?.data || {}, title = text(p.title || p.address) || id;
    return { title, lines: [['fa-user', text(p.customer_name), 'contact'], ['fa-location-dot', text(p.address) === title ? '' : text(p.address), 'address'], ['fa-clock', day(p.created_at), 'added']] };
  }
  function open({ orgId, onDone } = {}){
    const chrome = window.AppChrome;
    if (typeof chrome?.settingsModal !== 'function') return;
    let changed = false;
    chrome.settingsModal({
      id:'crm-duplicates', title: L('duplicates', 'Duplicates'), icon:'fa-clone', size:'small', animated:true,
      onClose: () => { if (changed) onDone?.(); },
      render(body, _tab, modal){
        const root = document.createElement('div'); root.className = 'crm-dups';
        root.innerHTML = '<div class="crm-loading" role="status"></div>'; body.append(root);
        let rows = [];
        const none = (title, detail = '') => { root.innerHTML = `<div class="crm-dups-none"><i class="fas fa-${detail ? 'triangle-exclamation' : 'check'}" aria-hidden="true"></i><b>${esc(title)}</b>${detail ? `<span>${esc(detail)}</span>` : ''}</div>`; };
        // What both have the same is what made them a pair: it is marked on both.
        const alike = (d, name) => { const of = (side) => text(side.lines.find((line) => line[2] === name)?.[1]).toLowerCase(); return name !== 'added' && !!of(d.a) && of(d.a) === of(d.b); };
        const side = (d, i, which) => `<div class="crm-dup-side"><b>${esc(d[which].title)}</b><ul>${d[which].lines.filter((line) => line[1]).map(([icon, words, name]) => `<li${alike(d, name) ? ' class="is-same"' : ''}><i class="fas ${icon}" aria-hidden="true"></i><span>${esc(words)}</span></li>`).join('')}</ul><button type="button" class="crm-btn" data-keep="${i}:${which}" aria-label="${esc(`${L('dup_keep', 'Keep this')}: ${d[which].title}`)}">${esc(L('dup_keep', 'Keep this'))}</button></div>`;
        const draw = () => { root.innerHTML = rows.map((d, i) => `<div class="crm-dup" data-pair="${i}"><div><section><header><i class="fas ${d.kind === 'project' ? 'fa-briefcase' : 'fa-user'}" aria-hidden="true"></i><span>${esc(d.kind === 'project' ? L('same_sale', 'Possibly one sale that came in twice') : L('same_person', 'Possibly the same person'))}</span><button type="button" class="crm-btn ghost" data-dismiss="${i}">${esc(L('not_duplicates', 'Not the same'))}</button></header><div class="crm-dup-pair">${side(d, i, 'a')}${side(d, i, 'b')}</div></section></div></div>`).join(''); };
        const load = async (again) => {
          const list = (await read(orgId, again)).slice(0, 50);
          for (const own of badges) drawBadge(own);
          rows = await Promise.all(list.map(async (d) => ({ ...d, a: await describe(orgId, d.kind, d.first_id), b: await describe(orgId, d.kind, d.second_id) })));
          if (rows.length) draw(); else if (changed) modal.close(); else none(L('no_dups', 'No duplicates to review'));
        };
        root.addEventListener('click', async (event) => {
          const b = event.target.closest('[data-keep], [data-dismiss]'); if (!b) return;
          const [i, which] = (b.dataset.keep || b.dataset.dismiss).split(':'), d = rows[Number(i)];
          try {
            if (!which) await contacts().dismissDuplicate(orgId, d.kind, d.first_id, d.second_id);
            else {
              const kept = which === 'a' ? d.first_id : d.second_id, merged = which === 'a' ? d.second_id : d.first_id;
              if (!(await window.PlatformUI.confirm(L('merge_confirm', 'Merge these? This cannot be undone.'), { okLabel: L('merge', 'Merge') }))) return;
              if (d.kind === 'contact') await contacts().merge(orgId, kept, merged, {}); else await contacts().mergeProjects(orgId, kept, merged);
            }
            changed = true; toast(which ? L('merged', 'Merged') : L('dismissed', 'Dismissed'));
            b.closest('.crm-dup').classList.add('is-leaving');
            if (!calm()) await new Promise((done) => setTimeout(done, 200));
            await load(true);
          } catch (error) { toast(error?.message || L('failed', 'That did not work.'), false); }
        });
        load(true).catch((error) => none(L('dups_failed', 'Duplicates could not be loaded'), error?.message));
      }
    });
  }
  window.FirstMateCrmDuplicates = { badge, open };
})();
