(function () {
  "use strict";
  const esc = (v) =>
    String(v ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  const enc = encodeURIComponent;
  async function request(org, path, body) {
    const session = String(
      window.__APP?.platformSessionCookieName || "fm_platform_session",
    );
    const csrf = document.cookie
      .split(";")
      .map((s) => s.trim())
      .find((s) => s.startsWith(session + "_csrf="));
    const response = await fetch(
      `/v1/integrations/organizations/${enc(org)}${path}`,
      {
        method: body === undefined ? "GET" : "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(body !== undefined
            ? {
                "X-CSRF-Token": csrf
                  ? decodeURIComponent(csrf.slice(csrf.indexOf("=") + 1))
                  : "",
              }
            : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      },
    );
    const result = await response.json();
    if (!response.ok)
      throw new Error(result.message || "Could not complete this request.");
    return result;
  }
  function styles() {
    if (document.getElementById("fm-connections-style")) return;
    const style = document.createElement("style");
    style.id = "fm-connections-style";
    style.textContent = `.ic-root [data-lead-history],.ic-root .ic-row{overflow-wrap:anywhere;min-width:0}.ic-root form[data-review-form]{display:grid;gap:8px}
    .ic-root{--ic-line:#e4e7ec;color:#182230;font:inherit;width:100%;height:100%;min-height:0;overflow:hidden;display:grid;grid-template-columns:minmax(0,1fr);max-width:none;margin:0}.ic-root *{box-sizing:border-box}.ic-header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:16px}.ic-root h2:not(.ic-chat *){font-size:24px;letter-spacing:-.6px;margin:0}.ic-root h3:not(.ic-chat *){font-size:17px;margin:0 0 6px}.ic-muted{color:#667085}.ic-root p:not(.ic-chat *){margin:5px 0 14px}.ic-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.ic-root button:not(.ic-chat *),.ic-credentials button{font:inherit;border:1px solid #d0d5dd;border-radius:9px;padding:9px 14px;background:white;color:#344054;cursor:pointer}.ic-root button:not(.ic-chat *):hover,.ic-credentials button:hover{background:#f8fafc}.ic-root button:not(.ic-chat *):disabled,.ic-credentials button:disabled{opacity:.55;cursor:wait}.ic-root .ic-primary:not(.ic-chat *),.ic-credentials .ic-primary{background:var(--primary,#175cd3);border-color:transparent;color:var(--on-primary,#fff)}.ic-root button:not(.ic-chat *):focus-visible,.ic-root input:not(.ic-chat *):focus-visible,.ic-credentials input:focus-visible{outline:3px solid #84adff;outline-offset:2px}.ic-root input:not(.ic-chat *),.ic-root textarea:not(.ic-chat *),.ic-root select:not(.ic-chat *),.ic-credentials input{font:inherit;width:100%;padding:10px 12px;border:1px solid #d0d5dd;border-radius:8px;background:white;color:#182230}.ic-root textarea:not(.ic-chat *){min-height:160px;resize:vertical}.ic-root label:not(.ic-chat *),.ic-credentials label{display:grid;gap:5px;margin:12px 0}.ic-search{max-width:420px;margin-bottom:20px}.ic-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:16px}.ic-card{border:1px solid var(--ic-line);border-radius:14px;padding:20px;background:white;text-align:left;box-shadow:0 2px 4px #10182804}.ic-grid button.ic-card{padding:20px;text-align:left}.ic-brand{display:flex;align-items:center;gap:12px;margin-bottom:14px}.ic-logo{height:44px;width:44px;border-radius:11px;background:#eef4ff;color:#3538cd;display:grid;place-items:center;font-size:20px;font-weight:700;object-fit:contain;padding:5px}.ic-badge{display:inline-block;border-radius:20px;padding:3px 9px;font-size:12px;background:#f2f4f7;color:#475467}.ic-badge.active{background:#ecfdf3;color:#027a48}.ic-badge.failed,.ic-error{background:#fef3f2;color:#b42318}.ic-status{padding:8px 0}.ic-status:empty{display:none}.ic-error{padding:12px;border-radius:8px}.ic-empty{padding:32px 20px;text-align:center;border:1px dashed #d0d5dd;border-radius:16px;background:#fafbfc}.ic-empty .ic-logo{margin:0 auto 16px;height:60px;width:60px;font-size:26px}.ic-tabs{display:flex;gap:5px;border-bottom:1px solid var(--ic-line);margin:24px 0 20px;overflow:auto}.ic-tabs button{border:0;border-radius:0;white-space:nowrap}.ic-tabs button[aria-selected=true]{color:var(--primary,#175cd3);border-bottom:2px solid var(--primary,#175cd3);font-weight:650}.ic-row{display:flex;justify-content:space-between;gap:15px;padding:15px 0;border-bottom:1px solid var(--ic-line)}.ic-row:last-child{border:0}.ic-row input[type=checkbox]{width:18px;height:18px}.ic-main{min-width:0;min-height:0;overflow:auto;overscroll-behavior:contain;padding:16px}.ic-workspace{grid-template-columns:minmax(300px,1fr) minmax(360px,46%)}.ic-chat{height:100%;min-height:0;position:relative;border-left:1px solid var(--ic-line);overflow:hidden;background:white}.ic-chat:empty{display:none}.ic-root details:not(.ic-chat *){margin:12px 0}.ic-root summary:not(.ic-chat *){cursor:pointer;color:#475467}.ic-root pre:not(.ic-chat *){white-space:pre-wrap;overflow-wrap:anywhere;max-height:350px;overflow:auto;background:#f8fafc;padding:14px;border-radius:8px}.ic-credentials{border:1px solid #d0d5dd;border-radius:12px;padding:18px;background:#fff;color:#182230;font:14px/1.5 system-ui;max-width:520px;margin:12px 0}.ic-credentials h3{margin:0 0 6px}.ic-credentials [role=status]{margin-top:10px}.ic-credentials .ic-destination{overflow-wrap:anywhere;color:#475467}.ic-library{margin-top:18px}.ic-root .ic-small{font-size:12px}.ic-upload{max-width:350px}
    .ic-root .ic-primary:not(.ic-chat *):hover,.ic-root .ic-primary:not(.ic-chat *):active,.ic-credentials .ic-primary:hover,.ic-credentials .ic-primary:active{background:var(--primary,#175cd3);color:var(--on-primary,#fff);filter:brightness(.9)}
    #tab_company_settings[data-cs-tab=connections],#tab_company_settings[data-cs-tab=connections]>.cs-wrap,#tab_company_settings[data-cs-tab=connections] .cs-layout,#tab_company_settings[data-cs-tab=connections] .cs-main{height:100%;min-height:0;overflow:hidden;box-sizing:border-box}
    .cs-main>.cs-card:has(>#csPaneConnections.active){height:100%;min-height:0;overflow:hidden;padding:0}
    #csPaneConnections.active{display:grid;height:100%;min-height:0}#csPaneConnections:not(.active){display:none}
    @media(max-width:900px){.ic-workspace{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr)}.ic-workspace>.ic-main{max-height:35dvh;padding:12px}.ic-chat{border-left:0;border-top:1px solid var(--ic-line)}.ic-header{align-items:flex-start;flex-wrap:wrap}.ic-root h2:not(.ic-chat *){font-size:21px}.ic-row{flex-wrap:wrap}}

  `;
    style.textContent += `
    /* Lead intake uses the same bounded workspace as Connections. Settings marks the open category and lead pane on the
       tab (data-cs-tab, .cs-lead-email: company.js), GP-446. */
    #tab_company_settings.cs-lead-email[data-cs-tab=forms],#tab_company_settings.cs-lead-email[data-cs-tab=forms]>.cs-wrap,#tab_company_settings.cs-lead-email[data-cs-tab=forms] .cs-layout,#tab_company_settings.cs-lead-email[data-cs-tab=forms] .cs-main{height:100%;min-height:0;overflow:hidden;box-sizing:border-box}
    .cs-main>.cs-card:has(>#csPaneForms.active>#liPanelEmail.active){height:100%;min-height:0;overflow:hidden;padding:0}
    #csPaneForms.active:has(>#liPanelEmail.active){display:flex;flex-direction:column;height:100%;min-height:0;overflow:hidden}
    #liPanelEmail.active{display:flex;flex:1;height:auto;min-height:0;overflow:hidden}
    #liPanelEmail>[data-lead-sources-panel]{flex:1;min-height:0;min-width:0}
    .il-root{display:flex;flex-direction:column}.il-home{display:grid;grid-template-columns:minmax(0,1fr) minmax(340px,44%);flex:1;min-height:0;overflow:hidden}
    .il-main{overflow:auto;min-width:0;min-height:0;padding:18px 20px;overscroll-behavior:contain}.il-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:16px}.il-heading h2{font-size:20px;letter-spacing:-.4px}.il-heading p{margin:2px 0 0;font-size:12px}
    .il-root button:not(.ic-chat *){width:auto;flex:0 0 auto;align-self:start;padding:7px 11px;font-size:12px;font-weight:600;line-height:1.5;white-space:normal}.il-root .il-heading button{white-space:nowrap;align-self:center}
    .lsa-choose{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0 0}.lsa-choose label,.lsa-check{display:flex;flex-direction:column;gap:3px;font-size:11px;font-weight:700;color:var(--ic-muted,#667085)}.lsa-check{flex-direction:row;align-items:center;gap:6px;margin-top:8px;font-weight:600}.lsa-choose select,.lsa-choose input{min-width:180px}.lsa-error{color:#b42318}.lsa-connect{display:flex;flex-wrap:wrap;gap:8px}
    .il-section{padding:14px 0;border-top:1px solid var(--ic-line)}.il-section-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px}.il-section-head h3{font-size:14px;margin:0}.il-root p:not(.ic-chat *).ic-muted{font-size:12px;margin:4px 0 10px}
    .il-inbox .cs-row{display:flex!important;flex-direction:column;align-items:stretch;gap:6px;padding:0;margin:0;border:0;background:none}.il-inbox .cs-row[hidden]{display:none!important}.il-inbox .cs-lbl{font-size:13px;font-weight:650;display:flex;align-items:center;gap:6px}.il-inbox .li-emailBox{min-width:0;width:100%;padding:0;border:0;border-radius:0;background:none}.il-inbox .li-emailCopyBox{display:flex;align-items:center;gap:8px;border:1px solid var(--ic-line);border-radius:8px;padding:6px 8px;background:#f8fafc}.il-inbox .li-emailText{flex:1;min-width:0;overflow-wrap:anywhere;font-size:13px;padding:2px 4px;font-weight:600;line-height:1.4}.il-root .il-inbox button.li-copyIcon{align-self:center;display:grid;place-items:center;width:28px;height:28px;padding:0;border:0;border-radius:50%;background:transparent}.il-inbox .li-muted{font-size:12px;margin:4px 0 0}.il-inbox .li-actions{display:flex;gap:6px;flex-wrap:wrap;margin:4px 0 0}.il-inbox{padding-bottom:16px}.il-inbox #liStatus:empty{display:none}
    .il-source-list{display:flex;flex-direction:column;gap:6px}.il-root button:not(.ic-chat *).il-source{display:flex;align-items:center;gap:10px;width:100%;padding:9px 10px;text-align:left;border-color:var(--ic-line)}.il-source strong{flex:1;min-width:0;overflow-wrap:anywhere;font-size:12px}.il-source .ic-badge{font-size:11px;font-weight:400;white-space:nowrap}
    .il-root .ic-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px 12px;padding:12px 0;align-items:start}.il-root .ic-row p{margin:5px 0 0;font-size:11px}.il-delivery-title{display:flex;align-items:center;gap:8px;min-width:0}.il-delivery-title .ic-badge{flex-shrink:0;white-space:nowrap}.il-delivery-id{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#475467;font-size:12px}.il-delivery-actions{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}.il-root form[data-review-form]{grid-column:1/-1;padding:12px;background:#f8fafc;border-radius:9px}.il-root form[data-review-form] label{margin:0;font-size:12px}.il-root form[data-review-form] input,.il-root form[data-review-form] select{padding:7px 9px}.il-empty{padding:14px 0;color:#667085;font-size:12px}.il-mobile-nav{display:none}.il-detail{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}.il-detail-toolbar{padding:8px 16px;border-bottom:1px solid var(--ic-line)}.il-detail-host{flex:1;min-height:0}.il-root [hidden]{display:none!important}.il-chat-note{padding:20px;color:#667085;font-size:13px}
    @media(max-width:900px){.il-home{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr)}.il-mobile-nav{display:flex;gap:4px;padding:8px 12px;border-bottom:1px solid var(--ic-line)}.il-mobile-nav button[aria-selected=true]{background:#eef4ff;color:var(--primary,#175cd3);border-color:#b2ccff}.il-home>.ic-chat{border:0}.il-root[data-mobile-view=sources] .il-home>.ic-chat{display:none}.il-root[data-mobile-view=assistant] .il-main{display:none}.il-main{padding:12px}.il-heading{gap:8px}.il-root .ic-row{grid-template-columns:minmax(0,1fr)}.il-delivery-actions{justify-content:flex-start}.il-heading h2{font-size:18px}}
`;
    document.head.append(style);
  }
  async function mountCredential(container, org, requestId, options = {}) {
    styles();
    container.classList.add("ic-credentials");
    container.textContent = "Loading secure form…";
    try {
      const { request: r } = await request(
        org,
        `/credential-requests/${enc(requestId)}`,
      );
      container.innerHTML = `<h3>Connect ${esc(r.name)}</h3><p class="ic-destination">Credentials will be used for <strong>${esc(r.destination)}</strong>.</p><p>These values are stored securely and are never sent to the assistant.</p><form autocomplete="off">${r.fields.map((f) => `<label>${esc(f.label)}<input name="${esc(f.key)}" aria-label="${esc(f.label)}" type="${f.secret ? "password" : "text"}" ${f.required ? "required" : ""} maxlength="16000" autocomplete="off" spellcheck="false"></label>`).join("")}<button class="ic-primary" type="submit">Save credentials securely</button></form><div role="status" aria-live="polite"></div>`;
      if(options.signal?.aborted){container.replaceChildren();return;}
      options.signal?.addEventListener('abort',()=>container.replaceChildren(),{once:true});
      if(options.allowFile){for(const field of r.fields){const input=container.querySelector(`[name="${CSS.escape(field.key)}"]`);const file=document.createElement('input');file.type='file';file.setAttribute('aria-label','Upload '+field.label+' securely');file.onchange=async()=>{const selected=file.files[0];if(!selected)return;if(selected.size>16000){container.querySelector('[role=status]').textContent='Choose a credential file up to 16 KB.';file.value='';return;}input.value=await selected.text();file.value='';};input.after(file);}}
      container.querySelector("form").onsubmit = async (event) => {
        event.preventDefault();
        const form = event.currentTarget,
          button = form.querySelector("button"),
          status = container.querySelector("[role=status]");
        button.disabled = true;
        status.textContent = "Saving…";
        const values = Object.fromEntries(new FormData(form));
        try {
          const kind=options.valueType||'string';
          if(!['string','ssh-key'].includes(kind))for(const value of Object.values(values)){let parsed;try{parsed=JSON.parse(value);}catch{throw Error('Enter valid JSON for the secure value.');}if(kind==='number'&&typeof parsed!=='number'||kind==='integer'&&!Number.isInteger(parsed)||kind==='boolean'&&typeof parsed!=='boolean'||kind==='array'&&!Array.isArray(parsed)||kind==='object'&&(!parsed||typeof parsed!=='object'||Array.isArray(parsed)))throw Error('The secure value does not match its declared type.');}
          await request(org, `/credential-requests/${enc(requestId)}`, {
            values,
          });
          form.reset();
          if(!options.signal?.aborted)options.onSaved?.({credential_request_id:requestId,stored:true});
          form.remove();
          status.textContent =
            "Credentials saved securely. You can ask the assistant to test the connection.";
          window.dispatchEvent(new CustomEvent("fm:connection-updated"));
        } catch (error) {
          status.textContent = error.message;
          button.disabled = false;
        } finally {
          for (const key of Object.keys(values)) values[key] = "";
        }
      };
    } catch (error) {
      container.textContent = error.message;
    }
  }
  async function mount(root, { orgId, leadSetup = false, connectionId = "" } = {}) {
    styles();
    root.classList.add("ic-root");
    root.dataset.settingsAutosave = "off";
    let items = [],
      current = null,
      tab = "overview",
      assistant = null,
      disposed = false;
    const status = (message, error = false) => {
      const el = root.querySelector("[data-status]");
      if (el) {
        el.textContent = message;
        el.classList.toggle("ic-error", error);
      }
    };
    const guarded = (fn) => async () => {
      try {
        await fn();
      } catch (error) {
        status(error.message, true);
      }
    };
    const logo = (c) =>
      c.logo && /^data:image\/(png|jpeg|webp);base64,/.test(c.logo)
        ? `<img class="ic-logo" src="${esc(c.logo)}" alt="">`
        : `<span class="ic-logo" aria-hidden="true">${esc(c.name.slice(0, 1).toUpperCase())}</span>`;
    function shell(withAssistant = false) {
      assistant?.destroy();
      assistant = null;
      root.classList.toggle("ic-workspace", withAssistant);
      root.innerHTML = `<div class="ic-main"><div data-main></div><div class="ic-status" data-status role="status" aria-live="polite"></div><div data-content></div></div>${withAssistant ? '<aside class="ic-chat" data-chat aria-label="Connection assistant"></aside>' : ""}`;
    }
    async function refresh() {
      const result = await request(orgId, "/connections");
      if (disposed) return;
      items = result.connections;
      current ? await detail(current.connection.id) : home();
    }
    function home() {
      current = null;
      shell();
      root.querySelector("[data-main]").innerHTML =
        `<header class="ic-header"><div><h2>Connections</h2><p class="ic-muted">Bring your tools, data, and workflows together.</p></div><button class="ic-primary" data-new>＋ New connection</button></header><input class="ic-search" data-search aria-label="Search connections" placeholder="Search your connections…">`;
      const content = root.querySelector("[data-content]");
      const cards = (query) => {
        const filtered = items.filter((c) =>
          c.name.toLowerCase().includes(query),
        );
        content.innerHTML = filtered.length
          ? `<div class="ic-grid">${filtered.map((c) => `<button class="ic-card" data-id="${esc(c.id)}"><div class="ic-brand">${logo(c)}<h3>${esc(c.name)}</h3></div><p class="ic-muted">${esc(c.description || "Connect data and automate your workflows.")}</p><span class="ic-badge ${c.enabled ? "active" : ""}">${c.enabled ? "Active" : c.activeVersion ? "Paused" : "Setup in progress"}</span></button>`).join("")}</div>`
          : `<div class="ic-empty"><span class="ic-logo">↗</span><h3>${items.length ? "No matches" : "Your tools, connected"}</h3><p class="ic-muted">${items.length ? "Try a different name." : "Tell the assistant what you want to connect. It will guide setup, collect credentials securely, and help build your workflows."}</p><button class="ic-primary" data-new>Set up a connection</button></div>`;
        content
          .querySelectorAll("[data-id]")
          .forEach((b) => (b.onclick = guarded(() => detail(b.dataset.id))));
        content.querySelector("[data-new]")?.addEventListener(
          "click",
          guarded(() => setup("setup")),
        );
      };
      cards("");
      root.querySelector("[data-search]").oninput = (e) =>
        cards(e.target.value.toLowerCase());
      root.querySelector("[data-main] [data-new]").onclick = guarded(() =>
        setup("setup"),
      );
    }
    async function setup(key, prompt = "") {
      shell(true);
      root.querySelector("[data-main]").innerHTML =
        `<header class="ic-header"><div><button data-back>← Connections</button><h2 style="margin-top:12px">${key === "setup" ? "Connect a tool" : "Connection assistant"}</h2><p class="ic-muted">Describe the service and what you want it to do.</p></div></header>`;
      root.querySelector("[data-content]").innerHTML =
        `<div class="ic-card"><h3>Start with what you need</h3><p class="ic-muted">An existing connector, setup guidance, or a custom API—we’ll find the right starting point.</p><p>API keys and passwords belong in the secure form the assistant opens, never in a message.</p></div><div class="ic-library"><label>Find a service<input data-library-search placeholder="CompanyCam, a supplier, or another API"></label><div data-library></div></div>`;
      root.querySelector("[data-back]").onclick = guarded(refresh);
      const library = root.querySelector("[data-library]");
      let searchGeneration = 0;
      const search = async (q) => {
        const n = ++searchGeneration,
          { entries } = await request(orgId, `/library?q=${enc(q)}`);
        if (n !== searchGeneration || !library.isConnected) return;
        library.innerHTML =
          entries
            .map(
              (e) =>
                `<button class="ic-card" style="display:block;width:100%;margin:10px 0" data-service="${esc(e.name)}"><strong>${esc(e.name)}</strong><br><span class="ic-muted ic-small">${e.connector ? "Connector available" : "Setup guidance available"}</span></button>`,
            )
            .join("") ||
          '<p class="ic-muted">No saved guide yet. The assistant can investigate this API.</p>';
        library
          .querySelectorAll("[data-service]")
          .forEach(
            (b) =>
              (b.onclick = () =>
                assistant?.setDraft(`Help me connect ${b.dataset.service}.`)),
          );
      };
      root.querySelector("[data-library-search]").oninput = (e) =>
        search(e.target.value).catch((error) => status(error.message, true));
      await search("");
      if (!window.PlatformAssistant?.mountSurface) {
        status(
          "The assistant is unavailable for this account. Check assistant access in settings.",
          true,
        );
        return;
      }
      const chat = root.querySelector("[data-chat]");
      assistant = window.PlatformAssistant.mountSurface(chat, {
        orgId,
        suggestions: [
          "Help me connect CompanyCam.",
          "Connect a custom API.",
          "Explain what my connections do.",
        ],
        welcome:
          "Connect a service, bring in its data, and automate work across your tools.",
        loadContext: async () => {
          const { thread } = await request(
            orgId,
            `/connections/${enc(key)}/conversation`,
            {},
          );
          return {
            main_thread: thread,
            threads: [thread],
            agents: [],
            dashboard: [],
          };
        },
      });
      await assistant.ready;
      if (prompt) assistant.setDraft(prompt);
    }
    async function detail(key) {
      const data = await request(orgId, `/connections/${enc(key)}`);
      if (disposed) return;
      current = data;
      shell();
      const c = data.connection;
      root.querySelector("[data-main]").innerHTML =
        `<button data-back>← All connections</button><header class="ic-header" style="margin-top:20px"><div class="ic-brand">${logo(c)}<div><h2>${esc(c.name)}</h2><span class="ic-badge ${c.enabled ? "active" : ""}">${c.enabled ? "Active" : c.activeVersion ? "Paused" : "Draft"}</span></div></div><div class="ic-actions"><button data-assistant>Ask assistant</button><button data-refresh>Refresh</button></div></header><p class="ic-muted">${esc(c.description || data.definition.description)}</p><nav class="ic-tabs" role="tablist">${["overview", "data", "automations", "access", "activity", "setup"].map((t) => `<button role="tab" aria-selected="${tab === t}" data-tab="${t}">${t[0].toUpperCase() + t.slice(1)}</button>`).join("")}</nav>`;
      root.querySelector("[data-back]").onclick = () => {
        current = null;
        refresh().catch((e) => status(e.message, true));
      };
      root.querySelector("[data-assistant]").onclick = guarded(() =>
        setup(key),
      );
      root.querySelector("[data-refresh]").onclick = guarded(() => detail(key));
      root.querySelectorAll("[data-tab]").forEach(
        (b) =>
          (b.onclick = () => {
            tab = b.dataset.tab;
            detail(key).catch((e) => status(e.message, true));
          }),
      );
      renderTab();
    }
    function renderTab() {
      const area = root.querySelector("[data-content]"),
        {
          connection: c,
          definition: d,
          automations,
          resources,
          runs,
          summary,
        } = current;
      const ask = (prompt) => setup(c.id, prompt);
      if (d.leadImport) { area.insertAdjacentHTML("beforebegin", `<div class="ic-card" data-intake-summary><h3>Lead intake</h3><p>${esc(d.leadImport.mode === "webhook" ? "Webhook delivery" : "API polling")} · ${esc(d.leadImport.provider || d.name)} · ${esc(d.leadImport.branchId)}</p>${current.webhookUrl ? `<label>Webhook URL<input readonly value="${esc(new URL(current.webhookUrl,location.origin).href)}"></label>` : ""}<p>Activating this draft enables lead creation. Pausing stops intake.</p></div>`); }
      if (tab === "overview") {
        const uses = current.uses || automations;
        const valid =
          summary &&
          uses.every((a) => summary.versions?.[a.id] === a.revision) &&
          Object.keys(summary.versions || {}).length === uses.length;
        const groups = valid
          ? summary.groups
          : uses.map((a) => ({
              description: a.description || a.title,
              ruleIds: [a.id],
            }));
        area.innerHTML = `<div class="ic-card"><h3>What this connection does</h3>${
          groups.length
            ? groups
                .map(
                  (g) =>
                    `<details><summary>${esc(g.description)}</summary>${g.ruleIds
                      .map((id) => {
                        const a = uses.find((x) => x.id === id);
                        return a
                          ? `<p>${esc(a.title)} · ${a.enabled ? "Active" : "Paused"}<br><span class="ic-muted">${esc(a.events.join(", ") || "Scheduled")}</span></p>`
                          : "";
                      })
                      .join("")}</details>`,
                )
                .join("")
            : '<p class="ic-muted">No automations yet. Your published data and actions can also be used in documents, calculations, and Stats.</p>'
        }<button data-explain>Explain or add a workflow</button></div><div class="ic-grid" style="margin-top:18px"><div class="ic-card"><h3>${d.resources.length} data sources</h3><p class="ic-muted">Available through the shared data layer.</p></div><div class="ic-card"><h3>${c.enabledOperations.length} enabled operations</h3><p class="ic-muted">Access is checked on every request.</p></div></div>`;
        area.querySelector("[data-explain]").onclick = guarded(() =>
          ask(
            "Inspect this connection, explain where it is used, and update its grouped usage descriptions.",
          ),
        );
      } else if (tab === "data") {
        area.innerHTML = `<div class="ic-card"><h3>Published data</h3>${
          d.resources
            .map((r) => {
              const s = resources.find((x) => x.id === c.id + ":" + r.id),
                health = (current.health || []).find(
                  (x) => x.id === c.id + ":" + r.id,
                );
              return `<div class="ic-row"><div><strong>${esc(r.title)}</strong><p class="ic-muted">${esc(r.description)}</p><span class="ic-small">${r.mode === "live" ? "Fetched when requested" : s ? "Last complete sync: " + esc(new Date(s.observedAt).toLocaleString()) : "Waiting for first sync"}</span>${health ? `<p class="ic-error">${esc(health.message)} The last complete result remains available.</p>` : ""}</div>${r.mode === "sync" ? `<button data-sync="${esc(r.id)}" ${!c.enabled ? "disabled" : ""}>Sync now</button>` : ""}</div>`;
            })
            .join("") ||
          '<p class="ic-muted">Ask the assistant to publish a data source.</p>'
        }</div>`;
        area.querySelectorAll("[data-sync]").forEach(
          (b) =>
            (b.onclick = guarded(async () => {
              b.disabled = true;
              status("Synchronizing…");
              try {
                const response = await request(
                  orgId,
                  `/connections/${enc(c.id)}/sync`,
                  { resource: b.dataset.sync },
                );
                await detail(c.id);
                status(
                  response.result.ran
                    ? "Sync step completed. Larger imports continue in the background."
                    : "A sync is already running or waiting to retry. Your last complete result remains available.",
                );
              } finally {
                b.disabled = false;
              }
            })),
        );
      } else if (tab === "automations") {
        area.innerHTML = `<div class="ic-actions" style="margin-bottom:16px"><button class="ic-primary" data-add>Add automation with assistant</button></div><div class="ic-card">${automations.map((a) => `<div class="ic-row"><div><strong>${esc(a.title)}</strong><p class="ic-muted">${esc(a.description)}</p><span class="ic-badge ${a.enabled ? "active" : ""}">${a.enabled ? "Active" : "Paused"}</span><details><summary>View rule</summary><p>${esc(a.events.join(", ") || "Scheduled")}</p><pre>${esc(a.source)}</pre></details></div><button data-edit="${esc(a.id)}">Edit with assistant</button></div>`).join("") || '<p class="ic-muted">Use an event, a schedule, and a few instructions to connect your workflows.</p>'}</div>`;
        area.querySelector("[data-add]").onclick = guarded(() =>
          ask(
            "Help me create an automation using this connection. Ask what should trigger it and what it should do.",
          ),
        );
        area
          .querySelectorAll("[data-edit]")
          .forEach(
            (b) =>
              (b.onclick = guarded(() =>
                ask(`Help me review and edit automation ${b.dataset.edit}.`),
              )),
          );
      } else if (tab === "activity") {
        area.innerHTML = `<div class="ic-card"><h3>Recent runs</h3>${runs.map((r) => `<div class="ic-row"><div><strong>${esc(r.title || d.operations.find((o) => o.id === r.operation)?.title || r.kind)}</strong><p class="ic-muted">${esc(new Date(r.createdAt).toLocaleString())}</p>${r.message ? `<p>${esc(r.message)}</p>` : ""}</div><span class="ic-badge ${r.state === "succeeded" ? "active" : r.state === "running" ? "" : "failed"}">${esc(r.state)}</span></div>`).join("") || '<p class="ic-muted">No requests yet. Start with a read-only test.</p>'}</div>`;
        if(d.leadImport)area.insertAdjacentHTML("beforeend",`<div class="ic-card"><h3>Lead deliveries</h3>${(current.leadDeliveries||[]).map(r=>`<div class="ic-row"><div><strong>${esc(r.state)}</strong> · ${esc(r.external_id)}<p>${esc(r.reason||"")}</p><span>${esc(r.attempts)} attempts · ${esc(r.project_id||"")}</span></div></div>`).join("")||"<p>No lead deliveries yet.</p>"}</div>`);
      } else if (tab === "access") {
        area.innerHTML = `<div class="ic-card"><h3>Available operations</h3><p class="ic-muted">Choose what this connection can do. Write operations can change the external service.</p>${d.operations.map((o) => `<label class="ic-row" style="display:flex"><div><strong>${esc(o.title)}</strong><p class="ic-muted">${esc(o.description)}</p><span class="ic-badge">${o.effect === "read" ? "Read data" : "Change external data"}</span></div><input type="checkbox" data-operation="${esc(o.id)}" ${c.enabledOperations.includes(o.id) ? "checked" : ""}></label>`).join("")}<button class="ic-primary" data-enable>${c.activeVersion !== c.draftVersion ? "Activate reviewed draft" : "Save access & enable"}</button><p class="ic-small ic-muted">Owner and authorized company administrators manage this connection. Individual grants can be configured with the assistant.</p><button data-grants>Manage individual access with assistant</button></div>`;
        area.querySelector("[data-enable]").onclick = guarded(async () => {
          if(d.leadImport && !await (window.PlatformUI?.confirm?.("Enable this connection to create projects from incoming leads?",{title:"Enable lead intake",okLabel:"Enable"}) || Promise.resolve(window.confirm("Enable this connection to create projects from incoming leads?"))))return;
          const operations = [
            ...area.querySelectorAll("[data-operation]:checked"),
          ].map((x) => x.dataset.operation);
          await request(orgId, `/connections/${enc(c.id)}/activate`, {
            expectedRevision: c.revision,
            operations,
            grants: c.grants,
          });
          await detail(c.id);
          status("Connection enabled with the selected operations.");
        });
        area.querySelector("[data-grants]").onclick = guarded(() =>
          ask(
            "Help me configure individual read and action grants for this connection.",
          ),
        );
      } else {
        area.innerHTML = `<div class="ic-card"><h3>Connection setup</h3><p class="ic-muted">${esc(new URL(d.baseUrl).origin)} · ${esc(d.auth.kind === "none" ? "No credentials required" : d.auth.kind + " authentication")}</p><div class="ic-actions">${(d.credentialFields || []).length > 0 ? "<button data-credentials>Enter or replace credentials</button>" : ""}${d.auth.kind === "oauth2" ? "<button data-oauth>Authorize account</button>" : ""}<button data-test>Test a read operation</button>${c.enabled ? "<button data-pause>Pause connection</button>" : ""}<button data-disconnect>Disconnect & remove credentials</button></div><div data-credential-host></div><div data-sample></div><label>Display name<input data-name value="${esc(c.name)}"></label><label>Logo<input class="ic-upload" type="file" data-logo accept="image/png,image/jpeg,image/webp"></label><button data-appearance>Save appearance</button><details><summary>Advanced connector definition</summary><p class="ic-muted">Saved as a new draft. Review before activation.</p><textarea data-definition aria-label="Connector definition" spellcheck="false">${esc(JSON.stringify(d, null, 2))}</textarea><button data-draft>Save draft</button></details></div>`;
        area.querySelector("[data-credentials]")?.addEventListener(
          "click",
          guarded(async () => {
            const result = await request(
              orgId,
              `/connections/${enc(c.id)}/credentials`,
              {},
            );
            await mountCredential(
              area.querySelector("[data-credential-host]"),
              orgId,
              result.request.id,
            );
          }),
        );
        area.querySelector("[data-test]").onclick = guarded(async () => {
          const op = d.operations.find((o) => o.effect === "read");
          if (!op)
            throw Error("Ask the assistant to add a read operation first.");
          status("Testing a read operation…");
          const sample = await request(
            orgId,
            `/connections/${enc(c.id)}/preview`,
            { operation: op.id, input: {} },
          );
          area.querySelector("[data-sample]").innerHTML =
            `<details open><summary>Read-only test response</summary><pre>${esc(JSON.stringify(sample.sample, null, 2))}</pre></details>`;
          status("Read-only test succeeded.");
        });
        area.querySelector("[data-oauth]")?.addEventListener(
          "click",
          guarded(async () => {
            const popup = window.open("about:blank", "_blank");
            if (popup) popup.opener = null;
            try {
              const result = await request(
                orgId,
                `/connections/${enc(c.id)}/oauth`,
                {},
              );
              if (popup) popup.location.href = result.url;
              else
                throw new Error(
                  "Allow pop-ups for this site, then authorize again.",
                );
            } catch (error) {
              popup?.close();
              throw error;
            }
          }),
        );
        area.querySelector("[data-pause]")?.addEventListener(
          "click",
          guarded(async () => {
            await request(orgId, `/connections/${enc(c.id)}/pause`, {
              expectedRevision: c.revision,
            });
            await detail(c.id);
          }),
        );
        area.querySelector("[data-disconnect]").onclick = guarded(async () => {
          if (
            !window.confirm(
              "Disconnect this account and remove stored credentials? Imported data and run history will be retained.",
            )
          )
            return;
          await request(orgId, `/connections/${enc(c.id)}/pause`, {
            expectedRevision: c.revision,
            disconnect: true,
          });
          await detail(c.id);
        });
        area.querySelector("[data-draft]").onclick = guarded(async () => {
          await request(orgId, "/connections", {
            id: c.id,
            expectedRevision: c.revision,
            definition: JSON.parse(
              area.querySelector("[data-definition]").value,
            ),
          });
          await detail(c.id);
          status("Draft saved. Review operations in Access before activating.");
        });
        area.querySelector("[data-appearance]").onclick = guarded(async () => {
          const file = area.querySelector("[data-logo]").files[0];
          let logo;
          if (file) {
            if (file.size > 1000000) throw Error("Choose an image under 1 MB.");
            logo = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(reader.result);
              reader.onerror = reject;
              reader.readAsDataURL(file);
            });
          }
          await request(orgId, `/connections/${enc(c.id)}/appearance`, {
            name: area.querySelector("[data-name]").value,
            logo,
            expectedRevision: c.revision,
          });
          await detail(c.id);
        });
      }
    }
    if(leadSetup)await setup("setup","Help me connect a lead source. Find its official delivery protocol, configure webhook or API polling and a lead mapping, preview a redacted sample, and explain the provider-side setup before enabling intake.");
    else if(connectionId)await detail(connectionId);
    else await refresh();
    return {
      destroy() {
        disposed = true;
        assistant?.destroy();
      },
      refresh,
    };
  }
  async function mountLeadSources(root,{orgId,branchId="default",inboxElement=null}={}){
    styles();root.classList.add("ic-root","il-root");root.dataset.settingsAutosave="off";root.dataset.mobileView="sources";
    root.innerHTML=`<nav class="il-mobile-nav" aria-label="Lead import workspace"><button type="button" data-view="sources" aria-selected="true">Sources & deliveries</button><button type="button" data-view="assistant" aria-selected="false">Assistant</button></nav><div class="il-home" data-lead-home><div class="il-main"><header class="il-heading"><div><h2>Lead import</h2></div><button type="button" class="ic-primary" data-connect>＋ Connect source</button></header><section class="il-inbox" data-inbox></section><section class="il-section"><div class="il-section-head"><h3>Connected sources <span class="fm-ui-help" tabindex="0" role="button" aria-label="About connected lead sources" data-fm-tooltip="Connect a provider through a webhook or its API. The assistant guides setup, mapping and sample testing.">i</span></h3></div><div class="il-source-list" data-lead-sources><p class="ic-muted">Loading sources…</p></div></section><section class="il-section" data-google-lsa></section><section class="il-section"><div class="il-section-head"><h3>Recent deliveries <span class="fm-ui-help" tabindex="0" role="button" aria-label="About lead deliveries" data-fm-tooltip="Deliveries appear here after a source sends a lead. Review uncertain outcomes before retrying an import.">i</span></h3><button type="button" data-history-refresh aria-label="Refresh deliveries">Refresh</button></div><div data-lead-history aria-live="polite"></div></section></div><aside class="ic-chat" data-chat aria-label="Lead import assistant"><div class="il-chat-note">Loading assistant…</div></aside></div><section class="il-detail" data-lead-detail hidden><div class="il-detail-toolbar"><button type="button" data-back-leads>← Lead import</button></div><div class="il-detail-host" data-detail-host></div></section>`;
    if(inboxElement)root.querySelector('[data-inbox]').append(inboxElement);
    else root.querySelector('[data-inbox]').hidden=true;
    let next="",items=[],generation=0,disposed=false,assistant=null,detailController=null;
    const switchView=view=>{root.dataset.mobileView=view;root.querySelectorAll('[data-view]').forEach(b=>b.setAttribute('aria-selected',String(b.dataset.view===view)));};
    root.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>switchView(b.dataset.view));
    const connectAllowed=!!window.PlatformAPI?.appFlags?.has?.('platform','connections');
    const chat=root.querySelector('[data-chat]');
    if(connectAllowed&&window.PlatformAssistant?.mountSurface){
      chat.replaceChildren();
      assistant=window.PlatformAssistant.mountSurface(chat,{orgId,
        suggestions:["Connect a lead provider.","Set up a lead webhook.","Import leads from an API."],
        welcome:"Tell me where your leads come from. We can set up a webhook or API connection, map the lead fields, and test a sample together.",
        loadContext:async()=>{const {thread}=await request(orgId,'/connections/setup/conversation',{});return {main_thread:thread,threads:[thread],agents:[],dashboard:[]};}
      });
      Promise.resolve(assistant.ready).catch(error=>{if(!disposed)chat.textContent=error.message;});
    }else chat.innerHTML='<div class="il-chat-note">'+(connectAllowed?'The assistant is unavailable for this account. Check assistant access in settings.':'Enable Connections to set up webhook and API lead sources.')+'</div>';
    if(!assistant)root.querySelector('[data-connect]').disabled=true;
    async function openSource(id){
      detailController?.destroy();root.querySelector('[data-lead-home]').hidden=true;root.querySelector('[data-lead-detail]').hidden=false;root.querySelector('.il-mobile-nav').hidden=true;
      detailController=await mount(root.querySelector('[data-detail-host]'),{orgId,connectionId:id});
      if(disposed)detailController.destroy();
    }
    root.querySelector('[data-back-leads]').onclick=()=>{detailController?.destroy();detailController=null;root.querySelector('[data-detail-host]').replaceChildren();root.querySelector('[data-lead-home]').hidden=false;root.querySelector('[data-lead-detail]').hidden=true;root.querySelector('.il-mobile-nav').hidden=false;loadSources();refresh();};
    async function refresh(more=false){
      const n=++generation,area=root.querySelector('[data-lead-history]');
      try{
        const response=await fetch(`/v1/email/organizations/${enc(orgId)}/branch/${enc(branchId)}/lead-import/deliveries?limit=25${more&&next?'&after='+enc(next):''}`,{credentials:"include"});
        const data=await response.json();if(!response.ok)throw new Error(data.message||'Could not load deliveries.');
        if(disposed||n!==generation||!area.isConnected)return;
        items=more?[...items,...data.items]:data.items;next=data.next;
        area.innerHTML=items.map(r=>`<div class="ic-row"><div><div class="il-delivery-title"><strong class="ic-badge ${r.state==='imported'?'active':r.state==='failed'||r.state==='uncertain'?'failed':''}">${esc(r.state)}</strong><span class="il-delivery-id" title="${esc(r.external_id)}">${esc(r.external_id)}</span></div><p class="ic-muted">${esc(r.source_id)} · ${esc(new Date(r.updated_at).toLocaleString())} · ${esc(r.attempts)} attempts${r.reason?'<br>'+esc(r.reason):''}</p></div><div class="il-delivery-actions">${r.project_id?`<button type="button" data-project="${esc(r.project_id)}">Open project</button>`:''}${r.state==='uncertain'?`<button type="button" data-review="${esc(r.id)}">Review</button>`:''}</div></div>`).join('')||'<div class="il-empty">No deliveries yet.</div>';
        if(next)area.insertAdjacentHTML('beforeend','<button type="button" data-more>Load more</button>');
        area.querySelector('[data-more]')?.addEventListener('click',()=>refresh(true));
        area.querySelectorAll('[data-project]').forEach(b=>b.onclick=()=>window.FirstMateProjectWindows?.open({id:b.dataset.project}));
        area.querySelectorAll('[data-review]').forEach(b=>b.onclick=async()=>{
          const row=b.closest('.ic-row');
          if(row.querySelector('[data-review-form]'))return;
          row.insertAdjacentHTML('beforeend','<form data-review-form><label>Outcome<select name="decision"><option value="imported">Project and workflow verified</option><option value="dismissed">Dismiss delivery</option></select></label><label>Review note<input name="note" required maxlength="1000"></label><div class="ic-actions"><button type="submit">Save review</button><button type="button" data-cancel>Cancel</button></div></form>');
          const form=row.querySelector('[data-review-form]');form.querySelector('[data-cancel]').onclick=()=>form.remove();
          form.onsubmit=async event=>{event.preventDefault();const values=Object.fromEntries(new FormData(form));
            try{const session=String(window.__APP?.platformSessionCookieName||'fm_platform_session'),cookie=document.cookie.split('; ').find(v=>v.startsWith(session+'_csrf='));const response=await fetch(`/v1/email/organizations/${enc(orgId)}/lead-deliveries/${enc(b.dataset.review)}/review`,{method:'POST',credentials:'include',headers:{'content-type':'application/json','x-platform-csrf':decodeURIComponent(cookie?.slice(cookie.indexOf('=')+1)||'')},body:JSON.stringify(values)});if(!response.ok)throw new Error((await response.json()).message||'Review failed.');await refresh();}catch(error){area.textContent=error.message;}
          };
        });
      }catch(error){if(!disposed&&n===generation&&area.isConnected)area.textContent=error.message;}
    }
    root.querySelector('[data-history-refresh]').onclick=()=>refresh();
    root.querySelector('[data-connect]').onclick=async()=>{
      switchView('assistant');
      if(assistant){await assistant.ready;assistant.setDraft("Help me connect a lead source for branch "+branchId+". Find its delivery protocol, configure webhook or API polling and a lead mapping, preview a redacted sample, and explain the provider-side setup before enabling intake.");chat.querySelector('textarea')?.focus();}
    };
    async function loadSources(){
      const area=root.querySelector('[data-lead-sources]');
      if(!connectAllowed){root.querySelector('[data-connect]').disabled=true;area.textContent='Enable Connections to connect a lead source.';return;}
      try{const data=await request(orgId,'/connections');if(disposed)return;area.innerHTML=data.connections.filter(c=>c.leadSource).map(c=>`<button type="button" class="il-source" data-source="${esc(c.id)}"><strong>${esc(c.name)}</strong><span class="ic-badge ${c.enabled?'active':''}">${c.enabled?'Active':'Paused / draft'}</span><span aria-hidden="true">›</span></button>`).join('')||'<div class="il-empty">No connected sources.</div>';area.querySelectorAll('[data-source]').forEach(b=>b.onclick=()=>openSource(b.dataset.source).catch(error=>{area.textContent=error.message;}));}catch(error){if(!disposed)area.textContent=error.message;}
    }
    const onConnectionUpdated=()=>{loadSources();refresh();};
    window.addEventListener('fm:connection-updated',onConnectionUpdated);
    loadSources();
    const lsa=mountGoogleLsa(root.querySelector('[data-google-lsa]'),{orgId,branchId,onImported:()=>refresh()});
    await refresh();
    return {destroy(){disposed=true;generation++;lsa.destroy();assistant?.destroy();detailController?.destroy();window.removeEventListener('fm:connection-updated',onConnectionUpdated);},refresh};
  }
  // Google Local Services Ads (integrations/google-lsa.ts): each account signs in with Google, picks the Ads
  // account, and the platform worker imports its leads; call recordings play in the lead's project.
  function mountGoogleLsa(host,{orgId,branchId="default",onImported=()=>{}}={}){
    let state=null,disposed=false,busy=false;
    const call=async(method,path,body)=>{
      const session=String(window.__APP?.platformSessionCookieName||"fm_platform_session"),cookie=document.cookie.split(";").map(v=>v.trim()).find(v=>v.startsWith(session+"_csrf="));
      const response=await fetch(`/v1/integrations/organizations/${enc(orgId)}/google-lsa${path}`,{method,credentials:"same-origin",headers:{...(body!==undefined?{"Content-Type":"application/json"}:{}),...(method!=="GET"?{"X-CSRF-Token":cookie?decodeURIComponent(cookie.slice(cookie.indexOf("=")+1)):""}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});
      const result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(result.message||"Could not complete this request.");return result;
    };
    const when=v=>v?new Date(v).toLocaleString():"never";
    const statusText=a=>!a.enabled?(a.status==="choose_account"?"Choose an account":a.status==="authorizing"?"Waiting for Google sign-in":"Paused"):a.lastError?"Needs attention":"Importing";
    const accountHtml=a=>{
      const choices=(a.accessibleCustomers||[]).filter(c=>!c.manager||c.id===a.customerId);
      const managers=(a.accessibleCustomers||[]).filter(c=>c.manager);
      const counts=a.counts||{};
      return `<div class="ic-row lsa-account" data-lsa="${esc(a.id)}"><div><div class="il-delivery-title"><strong>${esc(a.name)}</strong>${a.mode==="sample"?' <span class="ic-badge">Sample data</span>':''} <span class="ic-badge ${a.enabled&&!a.lastError?'active':a.lastError?'failed':''}">${esc(statusText(a))}</span></div>
        <p class="ic-muted">${a.customerId?`Google Ads account ${esc(a.customerId.replace(/(\d{3})(\d{3})(\d{4})/,"$1-$2-$3"))}${a.loginCustomerId?` through manager ${esc(a.loginCustomerId.replace(/(\d{3})(\d{3})(\d{4})/,"$1-$2-$3"))}`:''} · `:''}Last checked ${esc(when(a.lastPollAt))} · ${esc(counts.leads||0)} leads, ${esc(counts.recordings||0)} recordings${counts.skipped?`, ${esc(counts.skipped)} skipped`:''}${a.lastError?`<br><span class="lsa-error">${esc(a.lastError)}</span>`:''}</p>
        ${a.mode==="google"&&(a.status==="choose_account"||!a.enabled)?`<div class="lsa-choose"><label>Google Ads account<select data-lsa-customer><option value="">Choose…</option>${choices.map(c=>`<option value="${esc(c.id)}"${c.id===a.customerId?' selected':''}>${esc(c.name||c.id)} (${esc(c.id)})</option>`).join('')}<option value="__other">Another account under a manager…</option></select></label><label data-lsa-other hidden>Account ID<input data-lsa-customer-id inputmode="numeric" placeholder="123-456-7890" value=""></label><label data-lsa-manager ${managers.length?'':'hidden'}>Manager account<select data-lsa-login><option value="">None</option>${managers.map(c=>`<option value="${esc(c.id)}"${c.id===a.loginCustomerId?' selected':''}>${esc(c.name||c.id)} (${esc(c.id)})</option>`).join('')}</select></label></div>`:''}
        <label class="lsa-check"><input type="checkbox" data-lsa-feedback${a.feedback?.enabled?' checked':''}> Tell Google when a lead is won or lost <span class="fm-ui-help" tabindex="0" role="button" aria-label="About lead feedback" data-fm-tooltip="Sends Google's lead feedback once per lead when its opportunity is won (booked) or lost. Only outcomes after you turn this on are sent.">i</span></label></div>
        <div class="il-delivery-actions">${a.enabled?`<button type="button" data-lsa-poll>Import now</button><button type="button" data-lsa-pause>Pause</button>`:a.customerId?`<button type="button" data-lsa-resume>Start importing</button>`:''}${a.mode==="google"?`<button type="button" data-lsa-reauth>${a.status==="authorizing"?'Sign in with Google':'Reconnect'}</button>`:''}<button type="button" data-lsa-remove>Disconnect</button></div></div>`;
    };
    const render=()=>{
      if(disposed||!host.isConnected)return;
      const accounts=state?.accounts||[],configured=!!state?.configured?.oauth;
      host.innerHTML=`<div class="il-section-head"><h3>Google Local Services Ads <span class="fm-ui-help" tabindex="0" role="button" aria-label="About Google Local Services Ads" data-fm-tooltip="Sign in with the Google account that manages your Local Services ads. New calls, messages and bookings arrive as leads with the source Google LSA, and call recordings play in the lead's project.">i</span></h3>${accounts.length?'<button type="button" data-lsa-add>Add account</button>':''}</div>
        <div class="il-source-list">${accounts.map(accountHtml).join('')||`<div class="il-empty">${configured?'Connect the Google account that runs your Local Services ads.':'Google sign-in for Local Services Ads is not set up on this server yet.'}</div>`}</div>
        <div class="ic-actions lsa-connect" ${accounts.length?'hidden':''}><button type="button" class="ic-primary" data-lsa-connect ${configured?'':'disabled'}>Connect Google Local Services Ads</button>${state?.samplesAllowed?'<button type="button" data-lsa-sample>Try with sample data</button>':''}</div>
        <p class="ic-muted" data-lsa-status aria-live="polite"></p>`;
      const status=m=>{const n=host.querySelector('[data-lsa-status]');if(n)n.textContent=m||'';};
      const act=async(work,message)=>{if(busy)return;busy=true;status(message||'Working…');try{await work();status('');}catch(error){status(error.message);}finally{busy=false;}};
      const openGoogle=url=>{const w=window.open(url,"fm-google-lsa","width=520,height=680");if(!w)location.assign(url);};
      host.querySelector('[data-lsa-connect]')?.addEventListener('click',()=>act(async()=>{const r=await call("POST","",{mode:"google",branchId});await load();if(r.authorizeUrl)openGoogle(r.authorizeUrl);},'Opening Google sign-in…'));
      host.querySelector('[data-lsa-sample]')?.addEventListener('click',()=>act(async()=>{const r=await call("POST","",{mode:"sample",branchId});await call("POST",`/${enc(r.account.id)}/poll`,{});await load();onImported();},'Importing sample leads…'));
      host.querySelector('[data-lsa-add]')?.addEventListener('click',()=>{host.querySelector('.lsa-connect').hidden=false;});
      host.querySelectorAll('[data-lsa]').forEach(row=>{
        const key=row.dataset.lsa,a=accounts.find(x=>x.id===key),patch=body=>call("PATCH",`/${enc(key)}`,{...body,expectedRevision:a.revision});
        row.querySelector('[data-lsa-customer]')?.addEventListener('change',e=>{const other=e.target.value==="__other";row.querySelector('[data-lsa-other]').hidden=!other;row.querySelector('[data-lsa-manager]').hidden=!other&&!row.querySelector('[data-lsa-login]')?.options.length;});
        row.querySelector('[data-lsa-resume]')?.addEventListener('click',()=>act(async()=>{
          const pick=row.querySelector('[data-lsa-customer]')?.value||a.customerId,customerId=pick==="__other"?row.querySelector('[data-lsa-customer-id]').value:pick,loginCustomerId=row.querySelector('[data-lsa-login]')?.value||"";
          await patch({customerId,loginCustomerId,enabled:true});await call("POST",`/${enc(key)}/poll`,{});await load();onImported();},'Starting the import…'));
        row.querySelector('[data-lsa-customer]')&&!row.querySelector('[data-lsa-resume]')&&row.querySelector('.il-delivery-actions').insertAdjacentHTML('afterbegin','<button type="button" data-lsa-save>Start importing</button>');
        row.querySelector('[data-lsa-save]')?.addEventListener('click',()=>act(async()=>{const pick=row.querySelector('[data-lsa-customer]').value,customerId=pick==="__other"?row.querySelector('[data-lsa-customer-id]').value:pick;await patch({customerId,loginCustomerId:row.querySelector('[data-lsa-login]')?.value||"",enabled:true});await call("POST",`/${enc(key)}/poll`,{});await load();onImported();},'Starting the import…'));
        row.querySelector('[data-lsa-poll]')?.addEventListener('click',()=>act(async()=>{await call("POST",`/${enc(key)}/poll`,{});await load();onImported();},'Checking Google for new leads…'));
        row.querySelector('[data-lsa-pause]')?.addEventListener('click',()=>act(async()=>{await patch({enabled:false});await load();}));
        row.querySelector('[data-lsa-reauth]')?.addEventListener('click',()=>act(async()=>{openGoogle((await call("POST",`/${enc(key)}/authorize`,{})).url);},'Opening Google sign-in…'));
        row.querySelector('[data-lsa-feedback]')?.addEventListener('change',e=>act(async()=>{await patch({feedback:{enabled:e.target.checked}});await load();}));
        row.querySelector('[data-lsa-remove]')?.addEventListener('click',()=>act(async()=>{
          const ok=await (window.PlatformUI?.confirm?window.PlatformUI.confirm('Disconnect this Google account? Leads already imported stay, with their recordings.',{title:'Disconnect Google LSA',okLabel:'Disconnect'}):Promise.resolve(window.confirm('Disconnect this Google account?')));
          if(!ok)return;await call("DELETE",`/${enc(key)}`);await load();}));
      });
    };
    async function load(){try{state=await call("GET","");}catch(error){state={accounts:[],configured:{},error:error.message};}render();if(state?.error)host.querySelector('[data-lsa-status]').textContent=state.error;}
    const onMessage=e=>{if(e.origin===location.origin&&/^fm-google-lsa-/.test(String(e.data?.type||'')))load();};
    window.addEventListener('message',onMessage);
    load();
    return {destroy(){disposed=true;window.removeEventListener('message',onMessage);},reload:load};
  }
  window.FirstMateConnections = { mount, mountCredential, mountLeadSources, request };
})();

