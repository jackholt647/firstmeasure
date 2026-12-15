(function () {
  "use strict";

  /*
   * The FirstMate API pages. Everything about operations is read from the live public reference
   * (/v1/api/reference), never copied into the page. A key typed into the Connect page only fills in the
   * snippets on screen: it is never sent, stored or logged, and it is cleared when the page is left.
   */
  const PRODUCTION_ORIGIN = "https://app.1m8.ai";
  const onOurHost = /(^|\.)1m8\.ai$/.test(location.hostname);
  const origin = onOurHost ? location.origin : PRODUCTION_ORIGIN;
  const apiBase = origin + "/v1/api";
  const mcpUrl = apiBase + "/mcp";
  const PAGE_SIZE = 40;

  function byId(id) { return document.getElementById(id); }

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "text") node.textContent = value;
      else if (key === "className") node.className = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? "" : String(value));
    }
    for (const child of [].concat(children || [])) if (child) node.append(child);
    return node;
  }

  function note(text, kind) { return el("p", { className: kind === "error" ? "status-box error" : "download-note", text }); }

  /** The reference is public and cached; one request serves every widget on a page. */
  let referencePromise = null;
  function loadReference() {
    if (!referencePromise) {
      referencePromise = fetch("/v1/api/reference?summary=1", { headers: { Accept: "application/json" } })
        .then((response) => { if (!response.ok) throw new Error("HTTP " + response.status); return response.json(); });
    }
    return referencePromise;
  }

  function fillOrigins() {
    document.querySelectorAll("[data-mcp-url]").forEach((node) => { node.textContent = mcpUrl; });
    document.querySelectorAll("[data-api-base]").forEach((node) => { node.textContent = apiBase; });
    document.querySelectorAll("a[data-origin-link]").forEach((link) => {
      link.href = link.getAttribute("href").replace(PRODUCTION_ORIGIN, origin);
    });
  }

  function copyButton(getText) {
    const button = el("button", { className: "button copy-button", type: "button", text: "Copy" });
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(getText());
        button.textContent = "Copied";
      } catch (_error) {
        button.textContent = "Select and copy";
      }
      setTimeout(() => { button.textContent = "Copy"; }, 1600);
    });
    return button;
  }

  function codeBlock(label, text) {
    return el("div", { className: "snippet" }, [
      el("div", { className: "snippet-head" }, [el("span", { text: label }), copyButton(() => text)]),
      el("pre", {}, el("code", { text }))
    ]);
  }

  // ------------------------------------------------------------------ Overview: the agent's tools
  function setupTools() {
    const host = byId("fmTools");
    if (!host) return;
    loadReference().then((reference) => {
      host.replaceChildren(...reference.tools.map((tool) => el("div", { className: "endpoint-card" }, [
        el("div", { className: "endpoint-title" }, [el("span", { className: "badge " + (tool.read_only ? "get" : "post"), text: tool.read_only ? "Reads" : "Changes" }), el("h3", {}, el("code", { text: tool.name }))]),
        el("p", { text: tool.description })
      ])));
    }).catch(() => host.replaceChildren(note("The tool list could not be loaded. The agent gets it from the server when it connects.", "error")));
  }

  // ------------------------------------------------------------------ Connect: one tab per client
  // The snippets are the shared ones Settings › API & agents shows (window.FirstMateAgentSetup); the documentation
  // adds notes, keep-the-key-out-of-files alternatives and a REST tab (window.FirstMateSetupNotes).
  const TAB_ORDER = ["claude-code", "claude-app", "codex", "cursor", "antigravity", "chatgpt", "http", "mcp", "curl"];

  function setupConnect() {
    const tabs = byId("clientTabs");
    const panel = byId("clientPanel");
    if (!tabs || !panel) return;
    const shared = window.FirstMateAgentSetup;
    const extras = window.FirstMateSetupNotes || { notes: {}, rest: null };
    if (!shared) { panel.replaceChildren(note("The setup could not be loaded. Reload the page.", "error")); return; }
    const keyInput = byId("fmKeyInput");
    let oauthLive = false;
    const key = () => (keyInput && keyInput.value.trim()) || shared.KEY_PLACEHOLDER;

    function entries() {
      const list = shared.setups({ client: "other", origin, key: key() }).map((setup) => ({ id: setup.id, title: setup.title, steps: setup.steps }));
      if (extras.rest) list.push({ id: extras.rest.id, title: extras.rest.title, steps: extras.rest.steps.map((text) => ({ text })), rest: true });
      return list.sort((a, b) => (TAB_ORDER.indexOf(a.id) + 1 || 99) - (TAB_ORDER.indexOf(b.id) + 1 || 99));
    }
    const ids = entries().map((entry) => entry.id);
    let selected = (location.hash.match(/client=([a-z-]+)/) || [])[1];
    if (!ids.includes(selected)) selected = ids[0];

    function render() {
      const entry = entries().find((item) => item.id === selected);
      const extra = entry.rest ? extras.rest : (extras.notes[entry.id] || { notes: [], blocks: () => [] });
      tabs.querySelectorAll("[role=tab]").forEach((tab) => {
        const active = tab.dataset.client === selected;
        tab.setAttribute("aria-selected", String(active));
        tab.tabIndex = active ? 0 : -1;
      });
      const children = [el("h3", { text: entry.title })];
      if (entry.id === "chatgpt") {
        children.push(el("div", { className: oauthLive ? "callout success" : "callout warning", text: oauthLive
          ? "ChatGPT signs in with FirstMate instead of a key. Add the server URL as a custom MCP server and choose OAuth; see Install the MCP server."
          : "ChatGPT connects only with a sign-in, not a key. Connect with FirstMate sign-in is not available yet." }));
      }
      const steps = el("ol", { className: "client-steps" });
      for (const step of entry.steps) {
        const item = el("li", { text: step.text });
        if (step.code) item.append(codeBlock(step.language || "text", step.code));
        steps.append(item);
      }
      for (const text of extra.notes || []) steps.append(el("li", { text }));
      children.push(steps, ...(extra.blocks ? extra.blocks({ url: mcpUrl, key: key() }) : []).map((block) => codeBlock(block.label, block.text)));
      if (entry.id === "cursor" && typeof shared.cursorInstallLink === "function") {
        children.push(el("p", { text: "Or install it with a click and sign in with FirstMate instead of a key:" }), cursorButton(shared.cursorInstallLink(origin)));
      }
      if (extra.source) children.push(el("p", { className: "download-note" }, ["Checked against ", el("a", { href: extra.source, rel: "noopener", target: "_blank", text: entry.title + " documentation" }), " on " + (extras.checked || "") + "."]));
      children.push(el("p", { className: "download-note", text: shared.keepSecret() }));
      panel.replaceChildren(...children);
      panel.setAttribute("aria-labelledby", "tab-" + entry.id);
    }

    tabs.replaceChildren(...entries().map((entry) => el("button", {
      className: "tab", type: "button", role: "tab", id: "tab-" + entry.id, "data-client": entry.id, "aria-controls": "clientPanel", text: entry.title,
      onclick: () => { selected = entry.id; history.replaceState(null, "", "#client=" + entry.id); render(); }
    })));
    tabs.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      const next = ids[(ids.indexOf(selected) + (event.key === "ArrowRight" ? 1 : ids.length - 1)) % ids.length];
      selected = next; render(); byId("tab-" + next).focus();
    });
    if (keyInput) {
      keyInput.addEventListener("input", render);
      byId("fmKeyToggle").addEventListener("click", () => {
        const hidden = keyInput.type === "password";
        keyInput.type = hidden ? "text" : "password";
        byId("fmKeyToggle").textContent = hidden ? "Hide" : "Show";
      });
      window.addEventListener("pagehide", () => { keyInput.value = ""; });
    }
    render();

    // Connect with FirstMate sign-in shows itself here once the server publishes OAuth metadata for the MCP server
    // (the copy under /v1 reaches the API on every host, whatever the web server does with /.well-known).
    fetch("/v1/api/oauth/protected-resource", { headers: { Accept: "application/json" } })
      .then((response) => (response.ok ? response.json() : null))
      .then((metadata) => {
        if (!metadata || !Array.isArray(metadata.authorization_servers) || !metadata.authorization_servers.length) return;
        oauthLive = true;
        const status = byId("oauthStatus");
        if (status) status.replaceChildren("Clients that support it, such as ChatGPT, Claude, Codex and Cursor, can connect with a FirstMate sign-in instead of a key. FirstMate shows what the agent may do and asks you to approve it. ", el("a", { href: "install.html", text: "Install the MCP server" }), " has the steps.");
        render();
      })
      .catch(() => {});
  }

  /** Cursor's own "Add to Cursor" link: opens Cursor, which asks the person before it installs the server. */
  function cursorButton(link) {
    return el("p", { className: "cursor-install" }, [
      el("a", { className: "button primary", href: link, text: "Add to Cursor" }),
      el("span", { className: "field-help", text: " Opens Cursor, which asks you before it adds the server. Then sign in next to firstmate in Cursor Settings › MCP." })
    ]);
  }

  // ------------------------------------------------------------------ Install: the sign-in setup for each client
  function setupInstall() {
    const tabs = byId("installTabs");
    const panel = byId("installPanel");
    if (!tabs || !panel) return;
    const shared = window.FirstMateAgentSetup;
    if (!shared || typeof shared.installs !== "function") { panel.replaceChildren(note("The setup could not be loaded. Reload the page.", "error")); return; }
    const entries = shared.installs({ origin });
    const ids = entries.map((entry) => entry.id);
    let selected = (location.hash.match(/client=([a-z-]+)/) || [])[1];
    if (!ids.includes(selected)) selected = ids[0];
    const stepList = (steps) => {
      const list = el("ol", { className: "client-steps" });
      for (const step of steps) {
        const item = el("li", { text: step.text });
        if (step.code) item.append(codeBlock(step.language || "text", step.code));
        if (step.link) item.append(cursorButton(step.link));
        list.append(item);
      }
      return list;
    };
    function render() {
      const entry = entries.find((item) => item.id === selected);
      tabs.querySelectorAll("[role=tab]").forEach((tab) => {
        const active = tab.dataset.client === selected;
        tab.setAttribute("aria-selected", String(active));
        tab.tabIndex = active ? 0 : -1;
      });
      const children = [el("h3", { text: entry.title })];
      children.push(el("p", { className: "download-note", text: entry.who === "agent"
        ? "You can run this yourself, or ask your agent to. Either way, you approve the sign-in."
        : "Only you can add this, in the app. An agent cannot add a connector for you." }));
      children.push(el("h4", { text: "Add the server" }), stepList(entry.steps));
      children.push(el("h4", { text: "Sign in" }), stepList(entry.signIn));
      if (entry.key && entry.key.length) {
        children.push(el("p", { className: "download-note" }, ["Prefer a key? See ", el("a", { href: "connect.html#client=" + entry.id, text: entry.title + " with a key" }), "."]));
      }
      panel.replaceChildren(...children);
      panel.setAttribute("aria-labelledby", "itab-" + entry.id);
    }
    tabs.replaceChildren(...entries.map((entry) => el("button", {
      className: "tab", type: "button", role: "tab", id: "itab-" + entry.id, "data-client": entry.id, "aria-controls": "installPanel", text: entry.title,
      onclick: () => { selected = entry.id; history.replaceState(null, "", "#client=" + entry.id); render(); }
    })));
    tabs.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      selected = ids[(ids.indexOf(selected) + (event.key === "ArrowRight" ? 1 : ids.length - 1)) % ids.length];
      render(); byId("itab-" + selected).focus();
    });
    render();
  }

  // ------------------------------------------------------------------ Limits: the restricted list, live
  function setupRestricted() {
    const host = byId("restrictedList");
    if (!host) return;
    loadReference().then((reference) => {
      const groups = new Map();
      for (const operation of reference.operations.filter((entry) => entry.exposure === "restricted")) {
        const reason = String(operation.exposure_reason || "Off for connected agents.").replace(/ FirstMate support can turn it on for your organization\.$/, "");
        groups.set(reason, [...(groups.get(reason) || []), operation]);
      }
      if (!groups.size) return host.replaceChildren(note("Nothing is restricted right now."));
      host.replaceChildren(...[...groups.entries()].sort((a, b) => b[1].length - a[1].length).map(([reason, operations]) => el("details", { className: "restricted-group" }, [
        el("summary", {}, [el("strong", { text: reason }), el("span", { className: "download-note", text: " " + operations.length + (operations.length === 1 ? " action" : " actions") })]),
        el("ul", {}, operations.map((operation) => el("li", {}, [
          el("a", { href: "reference.html#" + operation.kind + ":" + operation.id }, el("code", { text: operation.id })),
          document.createTextNode(operation.description ? " " + operation.description : "")
        ])))
      ])));
    }).catch(() => host.replaceChildren(note("The list could not be loaded right now.", "error")));
  }

  // ------------------------------------------------------------------ Reference: search and detail
  function schemaBlock(label, schema) {
    if (schema === undefined || schema === null) return null;
    if (typeof schema === "object" && !Array.isArray(schema) && !Object.keys(schema).length) return null;
    return codeBlock(label, JSON.stringify(schema, null, 2));
  }

  function lifecycleBadge(lifecycle) {
    const stability = lifecycle && typeof lifecycle === "object" ? String(lifecycle.stability || "beta") : "beta";
    const deprecated = lifecycle && lifecycle.deprecated;
    if (deprecated) return el("span", { className: "badge", text: "Deprecated" });
    return el("span", { className: "badge " + (stability === "stable" ? "get" : "test"), text: stability === "stable" ? "Stable" : "Beta" });
  }

  function deprecationNote(lifecycle) {
    const deprecated = lifecycle && lifecycle.deprecated;
    if (!deprecated) return null;
    const parts = ["Deprecated."];
    if (deprecated.sunset) parts.push("Works until " + deprecated.sunset + ".");
    if (deprecated.replacement) parts.push("Use " + deprecated.replacement + " instead.");
    return el("div", { className: "callout warning", text: parts.join(" ") });
  }

  function operationCard(operation) {
    const anchor = operation.kind + ":" + operation.id;
    const details = el("div", { className: "operation-detail", hidden: true });
    const card = el("article", { className: "endpoint-card operation-card", id: anchor }, [
      el("div", { className: "endpoint-title" }, [
        el("span", { className: "badge " + (operation.kind === "data" ? "get" : "post"), text: operation.kind === "data" ? "Data" : operation.effect === "read" ? "Action · reads" : operation.effect === "external" ? "Action · reaches outside" : "Action · changes" }),
        el("h3", {}, el("code", { text: operation.id })),
        el("span", { className: "operation-version", text: "v" + operation.version }),
        lifecycleBadge(operation.lifecycle),
        operation.exposure === "restricted" ? el("span", { className: "badge danger-badge", text: "Restricted" }) : null
      ]),
      el("p", { text: operation.description || "No description yet." }),
      el("button", { className: "button operation-toggle", type: "button", "aria-expanded": "false", text: "Show schemas" }),
      details
    ]);
    const toggle = card.querySelector(".operation-toggle");
    toggle.addEventListener("click", () => {
      const open = details.hidden;
      details.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      toggle.textContent = open ? "Hide schemas" : "Show schemas";
      if (open && !details.dataset.loaded) loadDetail(operation, details);
    });
    return card;
  }

  function loadDetail(operation, host) {
    host.dataset.loaded = "1";
    host.replaceChildren(note("Loading…"));
    fetch("/v1/api/reference/" + operation.kind + "/" + encodeURIComponent(operation.id), { headers: { Accept: "application/json" } })
      .then((response) => { if (!response.ok) throw new Error("HTTP " + response.status); return response.json(); })
      .then(({ operation: full }) => {
        const facts = [
          ["Call it with", operation.kind === "data" ? (full.listable ? "firstmate_read or firstmate_list · POST /data/read or /data/list" : "firstmate_read · POST /data/read") : "firstmate_invoke · POST /actions/invoke"],
          ["Targets", (full.scopes || []).join(", ") || "organization"],
          ["Permission", (full.permissions || []).join(", ").replace(/\|/g, " or ") || "Any member"],
          ["Versions", (full.versions || [full.version]).join(", ")]
        ];
        if (full.exposure === "restricted") facts.push(["Restricted", full.exposure_reason || "Off for connected agents."]);
        if (full.idempotency && full.idempotency !== "none") facts.push(["Idempotency", "Send an Idempotency-Key (HTTP) or idempotency_key (MCP)."]);
        host.replaceChildren(...[
          deprecationNote(full.lifecycle),
          el("table", { className: "facts" }, el("tbody", {}, facts.map(([label, value]) => el("tr", {}, [el("th", { text: label }), el("td", { text: value })])))),
          schemaBlock("Arguments (args)", full.args_schema),
          schemaBlock("Value", full.schema),
          schemaBlock("Input", full.input_schema),
          schemaBlock("Output", full.output_schema)
        ].filter(Boolean));
      })
      .catch(() => { host.dataset.loaded = ""; host.replaceChildren(note("The schemas could not be loaded. Try again.", "error")); });
  }

  function setupReference() {
    const list = byId("refList");
    if (!list) return;
    const query = byId("refQuery"), kind = byId("refKind"), area = byId("refArea"), exposure = byId("refExposure"), count = byId("refCount"), more = byId("refMore");
    let operations = [], shown = PAGE_SIZE;

    function matches() {
      const words = query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      return operations.filter((operation) => (!kind.value || operation.kind === kind.value) && (!area.value || operation.area === area.value)
        && (!exposure.value || operation.exposure === exposure.value)
        && words.every((word) => (operation.id + " " + operation.description).toLowerCase().includes(word)));
    }

    function render() {
      const found = matches();
      count.textContent = found.length === operations.length ? operations.length + " operations." : found.length + " of " + operations.length + " operations match.";
      list.replaceChildren(...found.slice(0, shown).map(operationCard));
      if (!found.length) list.append(note("Nothing matches. Try fewer words."));
      more.hidden = found.length <= shown;
    }

    const reset = () => { shown = PAGE_SIZE; render(); };
    [query, kind, area, exposure].forEach((control) => control.addEventListener(control === query ? "input" : "change", reset));
    more.addEventListener("click", () => { shown += PAGE_SIZE; render(); });

    loadReference().then((reference) => {
      operations = reference.operations;
      const areas = [...new Set(operations.map((operation) => operation.area))].sort();
      area.append(...areas.map((name) => el("option", { value: name, text: name })));
      const hash = decodeURIComponent(location.hash.slice(1));
      const linked = operations.find((operation) => operation.kind + ":" + operation.id === hash);
      if (linked) query.value = linked.id;
      render();
      if (linked) {
        const card = byId(hash);
        if (card) { card.scrollIntoView(); card.querySelector(".operation-toggle").click(); }
      }
    }).catch(() => { count.textContent = ""; list.replaceChildren(note("The catalog could not be loaded right now. Try again in a moment.", "error")); });
  }

  // ------------------------------------------------------------------ Changelog
  function setupChangelog() {
    const host = byId("changelogList");
    if (!host) return;
    fetch("/v1/api/reference/changelog", { headers: { Accept: "application/json" } })
      .then((response) => { if (!response.ok) throw new Error("HTTP " + response.status); return response.json(); })
      .then((changelog) => {
        const entries = Array.isArray(changelog.entries) ? changelog.entries : [];
        if (!entries.length) return host.replaceChildren(note("Nothing has changed yet. Every operation starts as beta; new stable versions, deprecations and removals will be listed here."));
        // Newest first, one card per day.
        const days = new Map();
        for (const entry of entries) {
          const day = String(entry.date || entry.released_at || entry.at || "Undated");
          days.set(day, [...(days.get(day) || []), entry]);
        }
        const labels = { added: "Stable", deprecated: "Deprecated", removed: "Removed", changed: "Changed", version: "New version" };
        host.replaceChildren(el("div", { className: "endpoint-list" }, [...days.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([day, changes]) => el("div", { className: "endpoint-card" }, [
          el("div", { className: "endpoint-title" }, el("h3", { text: day })),
          el("ul", { className: "changelog-items" }, changes.map((change) => {
            const id = String(change.operation || change.id || "");
            const kind = change.kind === "data" ? "data" : "action";
            const type = String(change.change || change.type || "");
            return el("li", {}, [
              type ? el("span", { className: "badge " + (type === "added" ? "get" : type === "deprecated" || type === "removed" ? "danger-badge" : "test"), text: labels[type] || type }) : null,
              id ? document.createTextNode(" ") : null,
              id ? el("a", { href: "reference.html#" + kind + ":" + id }, el("code", { text: id + (change.version ? "@" + change.version : "") })) : null,
              document.createTextNode(" " + String(change.detail || change.message || change.description || ""))
            ]);
          }))
        ]))));
      })
      .catch(() => host.replaceChildren(note("The changelog could not be loaded right now.", "error")));
  }

  fillOrigins();
  setupTools();
  setupConnect();
  setupInstall();
  setupRestricted();
  setupReference();
  setupChangelog();
})();
