/* libraries/flows/styles/call-script.js
 * The `call_script` style (v1 `surface: 'call'`): the card frame inside a call, a larger title, and a call flow's lines
 * marked "Say" and set as words to read out. Data: the `flow_style` library entry `call_script`; parameters `header`
 * and `say_label` (whether lines carry the "Say" mark; on by default, as v1).
 */
(function(){
  const F = window.FirstMateFlows;
  if (!F?.registerStyle) return;
  F.registerStyle('call_script', {
    css: `.fmf[data-style="call_script"]{gap:16px}
.fmf[data-style="call_script"] .fmf-head h3{font-size:19px}
.fmf[data-style="call_script"][data-kind="call"] .fmf-say{background:none;border-left:3px solid var(--primary,#d93025);border-radius:0;padding:0 0 0 12px;font-size:16px}
.fmf[data-style="call_script"][data-kind="call"] .fmf-say::before{content:attr(data-say);display:block;font-size:10.5px;font-weight:900;letter-spacing:.06em;text-transform:uppercase;color:var(--primary,#d93025);margin:0 0 2px}
.fmf[data-style="call_script"][data-kind="call"][data-say-label="false"] .fmf-say::before{content:none}`,
    mount(host, ctx){ return F.frames.card(host, ctx); }
  });
})();
