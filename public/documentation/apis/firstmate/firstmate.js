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
  function setupConnect() {
    const tabs = byId("clientTabs");
    const panel = byId("clientPanel");
    const registry = window.FirstMateClients;
    if (!tabs || !panel || !registry) return;
    const keyInput = byId("fmKeyInput");
    let oauthLive = false;
    let selected = (location.hash.match(/client=([a-z-]+)/) || [])[1] || registry.clients[0].id;
    if (!registry.clients.some((client) => client.id === selected)) selected = registry.clients[0].id;

    const key = () => (keyInput && keyInput.value.trim()) || registry.keyPlaceholder;

    function render() {
      const client = registry.clients.find((entry) => entry.id === selected);
      tabs.querySelectorAll("[role=tab]").forEach((tab) => {
        const active = tab.dataset.client === selected;
        tab.setAttribute("aria-selected", String(active));
        tab.tabIndex = active ? 0 : -1;
      });
      const steps = el("ol", { className: "client-steps" }, client.steps.map((step) => el("li", { text: step })));
      const blocks = client.snippet({ url: mcpUrl, key: key() }).map((block) => codeBlock(block.label, block.text));
      const children = [el("h3", { text: client.label })];
      if (client.auth === "oauth") {
        children.push(el("div", { className: oauthLive ? "callout success" : "callout warning", text: oauthLive
          ? "Connect with FirstMate sign-in is available. Follow the steps below."
          : "This client needs Connect with FirstMate sign-in, which is not available yet." }));
      }
      children.push(steps, ...blocks);
      if (client.source) children.push(el("p", { className: "download-note" }, ["Checked against ", el("a", { href: client.source, rel: "noopener", target: "_blank", text: client.label + "'s documentation" }), " on " + client.checked + "."]));
      panel.replaceChildren(...children);
      panel.setAttribute("aria-labelledby", "tab-" + client.id);
    }

    tabs.replaceChildren(...registry.clients.map((client) => el("button", {
      className: "tab", type: "button", role: "tab", id: "tab-" + client.id, "data-client": client.id, "aria-controls": "clientPanel", text: client.label,
      onclick: () => { selected = client.id; history.replaceState(null, "", "#client=" + client.id); render(); }
    })));
    tabs.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      const ids = registry.clients.map((client) => client.id);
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

    // Connect with FirstMate sign-in shows itself here once the server publishes OAuth metadata for the MCP server.
    fetch("/.well-known/oauth-protected-resource/v1/api/mcp", { headers: { Accept: "application/json" } })
      .then((response) => (response.ok ? response.json() : null))
      .then((metadata) => {
        if (!metadata || !Array.isArray(metadata.authorization_servers) || !metadata.authorization_servers.length) return;
        oauthLive = true;
        const status = byId("oauthStatus");
        if (status) status.textContent = "Clients that support it, such as ChatGPT and Claude, can connect with a FirstMate sign-in instead of a key: add the server URL as a custom connector and choose to sign in. FirstMate shows what the agent may do and asks you to approve it.";
        render();
      })
      .catch(() => {});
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
        if (!entries.length) return host.replaceChildren(note("No operation has changed since the API started. Every operation is beta until it is marked stable; changes to stable operations will be listed here."));
        host.replaceChildren(el("div", { className: "endpoint-list" }, entries.map((entry) => {
          const title = [entry.date || entry.released_at || entry.at, entry.title].filter(Boolean).join(" · ") || "Change";
          const changes = Array.isArray(entry.changes) ? entry.changes : [entry];
          return el("div", { className: "endpoint-card" }, [
            el("div", { className: "endpoint-title" }, el("h3", { text: String(title) })),
            entry.summary ? el("p", { text: String(entry.summary) }) : null,
            el("ul", {}, changes.map((change) => el("li", {}, [
              change.type || change.change ? el("span", { className: "badge", text: String(change.type || change.change) }) : null,
              change.id ? el("code", { text: " " + change.id + (change.version ? "@" + change.version : "") }) : null,
              document.createTextNode(" " + String(change.message || change.description || change.note || ""))
            ])))
          ]);
        })));
      })
      .catch(() => host.replaceChildren(note("The changelog could not be loaded right now.", "error")));
  }

  fillOrigins();
  setupTools();
  setupConnect();
  setupRestricted();
  setupReference();
  setupChangelog();
})();
