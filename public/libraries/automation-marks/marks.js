/**
 * Automation marks: the one icon system for what starts an automation (its trigger) and what it does (its topic), so
 * a row reads at a glance. Used by the CRM overview's pipeline boards; the Automations app may reuse it. Every mapping
 * from an automation to a mark lives here and nowhere else.
 *
 * An automation is the map's item ({ phase: enter|during|exit, trigger: { kind, event, label }, topic, then[] }) or an
 * inventory entry ({ trigger, topic, words: { then } }); both read the same.
 *
 *   FirstMateAutomationMarks.trigger(a) -> key        enter | delivered | viewed | signed | reply | timer | schedule |
 *                                                       arrives | exit | event
 *   FirstMateAutomationMarks.topic(a)   -> key        text | email | call | task | notify | document | payment | move |
 *                                                       feedback | post | other
 *   FirstMateAutomationMarks.html(a, L) -> '<span class="fam-marks">…</span>' (two marks, trigger then topic)
 *   FirstMateAutomationMarks.mark('trigger'|'topic', key, L) -> one mark
 *   FirstMateAutomationMarks.legend(L)  -> [{ group: 'trigger'|'topic', title, items: [{ key, icon, label }] }]
 *   FirstMateAutomationMarks.legendHtml(L) -> the legend drawn
 * Labels are language keys (`am_*`) with English fallbacks.
 */
(function(){
  'use strict';
  if (window.FirstMateAutomationMarks) return;
  const text = (v) => String(v ?? '').trim();
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const plain = (L) => typeof L === 'function' ? L : (_key, fallback) => fallback;

  // What starts it. Order is the legend's order.
  const TRIGGERS = {
    enter: { icon: 'fa-right-to-bracket', label: ['am_t_enter', 'Entering the stage'] },
    delivered: { icon: 'fa-paper-plane', label: ['am_t_delivered', 'Document delivered'] },
    viewed: { icon: 'fa-eye', label: ['am_t_viewed', 'Document viewed'] },
    signed: { icon: 'fa-signature', label: ['am_t_signed', 'Document signed'] },
    reply: { icon: 'fa-reply', label: ['am_t_reply', 'A reply received'] },
    timer: { icon: 'fa-hourglass-half', label: ['am_t_timer', 'A timer or wait'] },
    schedule: { icon: 'fa-calendar-days', label: ['am_t_schedule', 'A schedule'] },
    arrives: { icon: 'fa-inbox', label: ['am_t_arrives', 'A lead arrives'] },
    exit: { icon: 'fa-right-from-bracket', label: ['am_t_exit', 'Leaving the stage, or a move'] },
    event: { icon: 'fa-bolt', label: ['am_t_event', 'Something else happens'] }
  };
  // What it does.
  const TOPICS = {
    text: { icon: 'fa-comment-sms', label: ['am_a_text', 'Text message'] },
    email: { icon: 'fa-envelope', label: ['am_a_email', 'Email'] },
    call: { icon: 'fa-phone', label: ['am_a_call', 'Call'] },
    task: { icon: 'fa-list-check', label: ['am_a_task', 'Task'] },
    notify: { icon: 'fa-bell', label: ['am_a_notify', 'Notify someone'] },
    document: { icon: 'fa-file-lines', label: ['am_a_document', 'Document'] },
    payment: { icon: 'fa-credit-card', label: ['am_a_payment', 'Payment'] },
    move: { icon: 'fa-diagram-next', label: ['am_a_move', 'Pipeline move'] },
    feedback: { icon: 'fa-star', label: ['am_a_feedback', 'Feedback'] },
    post: { icon: 'fa-bullhorn', label: ['am_a_post', 'Post'] },
    other: { icon: 'fa-gear', label: ['am_a_other', 'Other'] }
  };
  const thenWords = (a) => (Array.isArray(a?.then) ? a.then : Array.isArray(a?.words?.then) ? a.words.then : []).map(text).join(' ').toLowerCase();

  /** What starts it: the trigger's kind and event first, then its phase in the stage. */
  function trigger(a){
    const t = a?.trigger || {}, kind = text(t.kind), event = text(t.event).toLowerCase(), label = text(t.label).toLowerCase();
    if (kind === 'timer') return 'timer';
    if (kind === 'schedule') return 'schedule';
    if (kind === 'routing' || event === 'lead.received') return 'arrives';
    const doc = /document|proposal|estimate|contract|agreement|esign/.test(event);
    if (doc && /sign/.test(event)) return 'signed';
    if (doc && /view|open/.test(event)) return 'viewed';
    if (doc && /deliver|sent|send/.test(event)) return 'delivered';
    if (/repl(y|ied)|inbound|message\.received|\.received$/.test(event) || /\brepl(y|ies|ied)\b/.test(label)) return 'reply';
    if (a?.phase === 'enter' || kind === 'sequence') return 'enter';
    if (a?.phase === 'exit' || (Array.isArray(a?.moves) && a.moves.length)) return 'exit';
    return 'event';
  }
  /** What it does: the inventory's topic, a message read from its words (text, email or call). */
  function topic(a){
    const t = text(a?.topic), words = thenWords(a);
    if (t === 'messages') return /\bcall\b|phone/.test(words) ? 'call' : /e-?mail/.test(words) ? 'email' : 'text';
    return { tasks: 'task', notifications: 'notify', documents: 'document', payments: 'payment', pipeline: 'move', feedback: 'feedback' }[t]
      || (/\bcall\b/.test(words) ? 'call' : /e-?mail/.test(words) ? 'email' : /\btext\b|sms/.test(words) ? 'text' : 'other');
  }
  function mark(group, key, L){
    const l = plain(L), table = group === 'topic' ? TOPICS : TRIGGERS, def = table[key] || (group === 'topic' ? TOPICS.other : TRIGGERS.event);
    const label = l(def.label[0], def.label[1]);
    return `<span class="fam-mark is-${group} is-${esc(key)}" title="${esc(label)}"><i class="fas ${def.icon}" aria-hidden="true"></i><span class="fam-sr">${esc(label)}</span></span>`;
  }
  const html = (a, L) => `<span class="fam-marks">${mark('trigger', trigger(a), L)}${mark('topic', topic(a), L)}</span>`;
  function legend(L){
    const l = plain(L), list = (table) => Object.entries(table).map(([key, def]) => ({ key, icon: def.icon, label: l(def.label[0], def.label[1]) }));
    return [{ group: 'trigger', title: l('am_legend_when', 'When it runs'), items: list(TRIGGERS) }, { group: 'topic', title: l('am_legend_what', 'What it does'), items: list(TOPICS) }];
  }
  const legendHtml = (L) => `<div class="fam-legend">${legend(L).map((g) => `<section><h6>${esc(g.title)}</h6><ul>${g.items.map((it) => `<li>${mark(g.group, it.key, L)}<span>${esc(it.label)}</span></li>`).join('')}</ul></section>`).join('')}</div>`;

  // Trigger marks are outlined, topic marks filled, so the pair reads as "when, then".
  const STYLES = `
.fam-marks{display:inline-flex;align-items:center;gap:3px;flex:none}
.fam-mark{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:5px;font-size:9.5px;line-height:1;flex:none}
.fam-mark.is-trigger{border:1px solid var(--crm-line-strong,#d0d5dd);background:var(--fm-surface,#fff);color:var(--crm-muted,#536071)}
.fam-mark.is-topic{background:color-mix(in srgb,var(--fam-tint,#667085) 14%,var(--fm-surface,#fff));color:color-mix(in srgb,var(--fam-tint,#667085) 80%,var(--fm-text,#101828))}
.fam-mark.is-text,.fam-mark.is-email,.fam-mark.is-call{--fam-tint:#1570ef}
.fam-mark.is-task{--fam-tint:#6941c6}
.fam-mark.is-notify{--fam-tint:#dc6803}
.fam-mark.is-document{--fam-tint:#0e9384}
.fam-mark.is-payment{--fam-tint:#079455}
.fam-mark.is-move{--fam-tint:#c11574}
.fam-mark.is-feedback{--fam-tint:#ca8504}
.fam-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.fam-legend{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.fam-legend h6{margin:0 0 6px;font-size:11px;font-weight:800;color:var(--crm-muted,#667085);text-transform:uppercase;letter-spacing:.03em}
.fam-legend ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:5px}
.fam-legend li{display:flex;align-items:center;gap:7px;font-size:12px;color:var(--fm-text,#344054)}
`;
  function ensureStyles(){
    if (document.getElementById('fam-styles')) return;
    const style = document.createElement('style'); style.id = 'fam-styles'; style.textContent = STYLES; document.head.appendChild(style);
  }
  window.FirstMateAutomationMarks = Object.freeze({ trigger, topic, mark, html, legend, legendHtml, ensureStyles, TRIGGERS: Object.freeze(Object.keys(TRIGGERS)), TOPICS: Object.freeze(Object.keys(TOPICS)) });
})();
