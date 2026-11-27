/* libraries/flows/styles/modal.js
 * The `modal` style (v1 `surface: 'modal'`): a window of its own with a close button, the card frame inside. Data:
 * the `flow_style` library entry `modal`; parameters `size` (s 480, m 620 as v1, l 800, full) and `header`.
 */
(function(){
  const F = window.FirstMateFlows;
  if (!F?.registerStyle) return;
  F.registerStyle('modal', {
    css: `.fm-flow-modal{position:fixed;inset:0;z-index:2147483300;display:grid;place-items:center;background:rgba(16,24,40,.45);padding:16px}
.fm-flow-modal-shell{width:min(620px,100%);max-height:calc(100dvh - 32px);display:flex;flex-direction:column;background:#fff;border-radius:18px;box-shadow:0 24px 60px rgba(16,24,40,.3);overflow:hidden}
.fm-flow-modal-shell[data-size="s"]{width:min(480px,100%)}
.fm-flow-modal-shell[data-size="l"]{width:min(800px,100%)}
.fm-flow-modal-shell[data-size="full"]{width:100%;height:calc(100dvh - 32px)}
.fm-flow-modal-top{display:flex;justify-content:flex-end;padding:10px 10px 0}
.fm-flow-modal-close{width:34px;height:34px;border:0;border-radius:10px;background:transparent;color:#667085;cursor:pointer;font-size:16px}
.fm-flow-modal-close:hover{background:#f2f4f7}
.fm-flow-modal-body{padding:0 22px 22px;overflow:auto}
@media (max-width:560px){.fm-flow-modal{padding:0;align-items:end}.fm-flow-modal-shell{border-radius:18px 18px 0 0;max-height:92dvh}}`,
    /** The window the modal surface plays in: `{ modal, shell, body, close }`. Escape and the X close it. */
    window(options){
      const root = window, { esc, L } = options;
      const modal = document.createElement('div');
      modal.className = 'fm-flow-modal';
      modal.dataset.flow = options.flowId;
      modal.innerHTML = `<div class="fm-flow-modal-shell" role="dialog" aria-modal="true" aria-label="${esc(options.label)}"><div class="fm-flow-modal-top"><button type="button" class="fm-flow-modal-close" aria-label="${esc(L('close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></div><div class="fm-flow-modal-body" data-flow-mount></div></div>`;
      document.body.appendChild(modal);
      const remove = () => { options.onClose?.(); modal.remove(); };
      const handle = root.Portal?.modals?.register?.(modal, { id: `flow-${options.flowId}`, closeOnBackdrop: false, onClose: remove });
      const close = () => (handle?.close ? handle.close('close') : remove());
      modal.querySelector('.fm-flow-modal-close').addEventListener('click', close);
      if (!handle) modal.addEventListener('keydown', (event) => { if (event.key === 'Escape') close(); });
      return { modal, shell: modal.querySelector('.fm-flow-modal-shell'), body: modal.querySelector('[data-flow-mount]'), close };
    },
    mount(host, ctx){
      const frame = F.frames.card(host, ctx);
      const shell = ctx.window?.shell || host.closest('.fm-flow-modal-shell');
      if (shell) { if (ctx.params?.size && ctx.params.size !== 'm') shell.dataset.size = ctx.params.size; else delete shell.dataset.size; }
      return Object.assign(frame, { surfaceEl: shell || host });
    }
  });
})();
