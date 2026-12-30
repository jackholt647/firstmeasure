/** Activity (docs/architecture/feed-views.md, "Activity"): what happened, newest first, by day. */
(function(){
  'use strict';
  const V = window.FirstMateViewKinds; if (!V || V.has('activity')) return;
  const { esc, text, L } = V;
  const STYLES = `
.vka-line{display:grid;grid-template-columns:32px minmax(0,1fr) auto;align-items:center;gap:12px;width:100%;padding:8px 10px;border:0;border-radius:10px;background:none;color:inherit;font:inherit;text-align:left}
.vka-line:hover{background:var(--vk-hover)}
.vka-icon{display:grid;place-items:center;width:32px;height:32px;border-radius:50%;background:var(--fm-surface-3,#e4e7ec);color:var(--vk-muted)}
.vka-line time{color:var(--vk-muted);font-size:12px;font-variant-numeric:tabular-nums}
.vka-what{min-width:0;overflow-wrap:anywhere}
.vka-what small{color:var(--vk-muted);font-size:12px}
`;
  const ICONS = { money:'fa-dollar-sign', documents:'fa-file-lines', schedule:'fa-calendar-day', work:'fa-list-check', other:'fa-bolt' };
  function mount(root, host){
    const pager = V.pager(host, { limit: 40 });
    root.innerHTML = `<div class="fmvk-scroll" tabindex="-1"><div data-days></div><div class="fmvk-wait" data-wait><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i></div><div class="fmvk-end" data-end></div></div>`;
    const scroll = root.querySelector('.fmvk-scroll'), days = root.querySelector('[data-days]'), wait = root.querySelector('[data-wait]');
    let asked = '', dead = false;
    const words = (item) => text(item.type).replace(/[._]/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
    const lineHtml = (item) => `<div class="vka-line" data-key="${esc(item.id)}"><span class="vka-icon"><i class="fas ${ICONS[item.category] || ICONS.other}" aria-hidden="true"></i></span><span class="vka-what">${item.actor_name ? `<b>${esc(item.actor_name)}</b> ` : ''}${esc(words(item))}${item.count > 1 ? ` × ${item.count}` : item.subject ? ` · ${esc(item.subject)}` : ''}<br><small>${esc(item.project_title || '')}</small></span><time datetime="${esc(item.at)}">${esc(V.clock(item.at))}</time></div>`;
    function draw(){
      if (dead) return;
      const html = V.byDay(pager.items).map((day) => `<section data-key="${esc(day.key)}"><h3 class="fmvk-day">${esc(V.dayLabel(day.key))}</h3>${day.items.map(lineHtml).join('')}</section>`).join('');
      const patch = window.PlatformUI?.patchChildren;
      if (patch && days.childElementCount) patch(days, html, { key: (node) => node.dataset?.key ?? null }); else days.innerHTML = html;
      wait.hidden = pager.done || !!pager.error;
      if (!pager.items.length && !pager.loading) days.innerHTML = `<div class="fmvk-empty"><i class="fas ${pager.error ? 'fa-triangle-exclamation' : 'fa-bolt'}" aria-hidden="true"></i><span>${esc(pager.error ? L('load_failed', 'This could not be loaded.') : L('no_activity', 'No activity'))}</span></div>`;
    }
    const question = () => JSON.stringify([host.definition().filter || null, host.search(), host.scope]);
    async function load(){ asked = question(); wait.hidden = false; if (await pager.load() && !dead) { scroll.scrollTop = 0; draw(); near.again(); } }
    const near = V.whenNear(scroll, root.querySelector('[data-end]'), async () => { if ((await pager.more()).length && !dead) { draw(); near.again(); } });
    load();
    return { update(){ if (question() !== asked) load(); }, async refresh(){ if (await pager.refresh()) draw(); }, focus: () => scroll.focus({ preventScroll:true }), destroy(){ dead = true; near.stop(); } };
  }
  V.register('activity', { styles: STYLES, mount });
})();
