/** Team (docs/architecture/feed-views.md, "Team"): the posts people write, pinned ones first. */
(function(){
  'use strict';
  const V = window.FirstMateViewKinds; if (!V || V.has('team')) return;
  const { esc, text, arr, L } = V;
  const STYLES = `
.vkt-posts{display:grid;gap:12px;width:min(680px,100%);margin:0 auto;padding-top:12px}
.vkt-post{padding:14px 16px;border:1px solid var(--vk-line);border-radius:14px;background:var(--vk-surface)}
.vkt-post header{display:flex;gap:8px;align-items:baseline;margin-bottom:6px}
.vkt-post time{color:var(--vk-muted);font-size:12px}
.vkt-post p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
`;
  function mount(root, host){
    const pager = V.pager(host, { limit: 20 });
    root.innerHTML = `<div class="fmvk-scroll" tabindex="-1"><div class="vkt-posts" data-posts></div><div class="fmvk-wait" data-wait><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i></div><div class="fmvk-end" data-end></div></div>`;
    const scroll = root.querySelector('.fmvk-scroll'), posts = root.querySelector('[data-posts]'), wait = root.querySelector('[data-wait]');
    let asked = '', dead = false;
    const postHtml = ({ id, at, post }) => `<article class="vkt-post" data-key="${esc(id)}"><header><b>${esc(text(post?.author?.name))}</b><time datetime="${esc(at)}">${esc(`${V.dayLabel(V.dayKey(at))} ${V.clock(at)}`)}</time></header><p>${esc(text(post?.text))}</p></article>`;
    function draw(){
      if (dead) return;
      const all = [...arr(pager.first?.pinned), ...pager.items], html = all.map(postHtml).join(''), patch = window.PlatformUI?.patchChildren;
      if (patch && posts.childElementCount) patch(posts, html, { key: (node) => node.dataset?.key ?? null }); else posts.innerHTML = html;
      wait.hidden = pager.done || !!pager.error;
      if (!all.length && !pager.loading) posts.innerHTML = `<div class="fmvk-empty"><i class="fas ${pager.error ? 'fa-triangle-exclamation' : 'fa-users'}" aria-hidden="true"></i><span>${esc(pager.error ? L('load_failed', 'This could not be loaded.') : L('no_posts', 'No posts'))}</span></div>`;
    }
    const question = () => JSON.stringify([host.definition().filter || null, host.search(), host.scope]);
    async function load(){ asked = question(); wait.hidden = false; if (await pager.load() && !dead) { scroll.scrollTop = 0; draw(); near.again(); } }
    const near = V.whenNear(scroll, root.querySelector('[data-end]'), async () => { if ((await pager.more()).length && !dead) { draw(); near.again(); } });
    load();
    return { update(){ if (question() !== asked) load(); }, async refresh(){ if (await pager.refresh()) draw(); }, focus: () => scroll.focus({ preventScroll:true }), destroy(){ dead = true; near.stop(); } };
  }
  V.register('team', { styles: STYLES, mount });
})();
