/* FirstMate app kit v1: the SDK and UI builders a custom app runs on (docs/architecture/app-studio.md, "The kit").
 * Loaded by shell.html inside the app's sandboxed frame, before the app's own code. It is the only way an app talks
 * to FirstMate: every `fm.*` call is a message to the portal page, which asks the server as the signed-in person.
 * The frame has no network, no cookies and no storage of its own, so nothing here can be bypassed to reach more.
 * FROZEN with the kit version: a change here is a new version folder, never an edit.
 */
(function () {
  'use strict';
  var boot = self.__fmBoot || {};
  try { delete self.__fmBoot; } catch (_) { self.__fmBoot = undefined; }
  var port = boot.port;
  var context = boot.context || {};
  var assets = boot.assets || {};
  var pending = new Map();
  var listeners = new Map();
  var sequence = 0;
  var root = null;

  // --- Errors an app can catch: `error.code` says what happened (for example "denied", "offline", "app_operation_undeclared").
  function FmError(code, message, status, details) {
    var error = new Error(message || code);
    error.name = 'FmError';
    error.code = code || 'error';
    error.status = status || 0;
    error.details = details || null;
    return error;
  }

  function post(message) { try { port.postMessage(message); } catch (_) { /* the host is gone */ } }

  function call(op, args) {
    return new Promise(function (resolve, reject) {
      var id = ++sequence;
      pending.set(id, { resolve: resolve, reject: reject });
      post({ t: 'call', id: id, op: op, args: args === undefined ? null : args });
    });
  }

  function emit(name, detail) {
    (listeners.get(name) || []).slice().forEach(function (handler) {
      try { handler(detail); } catch (error) { report('error', error); }
    });
  }

  // --- What the app says goes wrong reaches the person building it (and the assistant) in the development version.
  var reported = 0, reportWindow = Date.now();
  function report(level, value, extra) {
    var now = Date.now();
    if (now - reportWindow > 10000) { reportWindow = now; reported = 0; }
    if (++reported > 40) return;
    var message = value && value.message ? String(value.message) : String(value);
    var stack = value && value.stack ? String(value.stack).slice(0, 4000) : '';
    post({ t: 'log', level: level, message: message.slice(0, 2000), stack: stack, line: extra && extra.line || 0, column: extra && extra.column || 0 });
  }
  self.addEventListener('error', function (event) { report('error', event.error || event.message, { line: event.lineno, column: event.colno }); });
  self.addEventListener('unhandledrejection', function (event) { report('error', event.reason || 'Unhandled promise rejection'); });
  ['error', 'warn'].forEach(function (level) {
    var original = console[level] ? console[level].bind(console) : function () {};
    console[level] = function () {
      var parts = Array.prototype.slice.call(arguments);
      original.apply(null, parts);
      report(level === 'warn' ? 'warning' : 'error', parts.map(function (part) { return part && part.stack ? part.stack : typeof part === 'object' ? safeJson(part) : String(part); }).join(' '));
    };
  });
  function safeJson(value) { try { return JSON.stringify(value); } catch (_) { return String(value); } }

  // --- DOM builders. Text always goes in as text, never as markup, so data shown in an app cannot inject anything.
  function append(parent, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) { child.forEach(function (item) { append(parent, item); }); return; }
    parent.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  function el(tag, props, children) {
    var node = document.createElement(tag);
    Object.keys(props || {}).forEach(function (key) {
      var value = props[key];
      if (value === null || value === undefined || value === false) return;
      if (key === 'class') node.className = Array.isArray(value) ? value.filter(Boolean).join(' ') : String(value);
      else if (key === 'text') node.textContent = String(value);
      else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value);
      else if (key === 'dataset') Object.keys(value).forEach(function (name) { node.dataset[name] = String(value[name]); });
      else if (key.slice(0, 2) === 'on' && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
      else if (key === 'value' || key === 'checked' || key === 'disabled' || key === 'selected' || key === 'hidden') node[key] = value;
      else node.setAttribute(key, value === true ? '' : String(value));
    });
    append(node, children);
    return node;
  }
  function icon(name, extra) {
    return el('i', { class: ['fas', /^fa-[a-z0-9-]+$/.test(String(name || '')) ? name : 'fa-circle', extra], 'aria-hidden': 'true' });
  }
  function classes() { return Array.prototype.slice.call(arguments).filter(Boolean).join(' '); }

  function button(options) {
    var o = typeof options === 'string' ? { label: options } : options || {};
    var node = el('button', { type: o.type || 'button', class: classes('fm-button', o.primary && 'fm-primary', o.ghost && 'fm-ghost', o.danger && 'fm-danger', o.small && 'fm-small', o.block && 'fm-block', !o.label && o.icon && 'fm-icon-only'),
      disabled: !!o.disabled, title: o.title || null, 'aria-label': !o.label ? o.title || o.ariaLabel || null : null }, [o.icon ? icon(o.icon) : null, o.label ? el('span', { text: o.label }) : null]);
    if (typeof o.onClick === 'function') {
      node.addEventListener('click', function (event) {
        var result;
        try { result = o.onClick(event); } catch (error) { report('error', error); throw error; }
        // A handler that returns a promise shows the button as busy until it settles, so a slow action cannot be sent twice.
        if (result && typeof result.then === 'function') {
          node.dataset.busy = 'true';
          result.then(function () { delete node.dataset.busy; }, function (error) { delete node.dataset.busy; report('error', error); });
        }
      });
    }
    return node;
  }
  function field(options) {
    var o = options || {};
    return el('label', { class: 'fm-field' }, [o.label ? el('span', { class: 'fm-label', text: o.label }) : null, o.control, o.error ? el('span', { class: 'fm-error', text: o.error }) : o.hint ? el('span', { class: 'fm-hint', text: o.hint }) : null]);
  }
  function control(tag, kind, options) {
    var o = options || {};
    var node = el(tag, { class: kind, type: tag === 'input' ? o.type || 'text' : null, placeholder: o.placeholder || null, value: o.value === undefined ? '' : o.value, disabled: !!o.disabled, name: o.name || null,
      rows: tag === 'textarea' ? o.rows || 3 : null, maxlength: o.maxLength || null, min: o.min === undefined ? null : o.min, max: o.max === undefined ? null : o.max, step: o.step === undefined ? null : o.step,
      'aria-label': o.ariaLabel || null, 'aria-invalid': o.invalid ? 'true' : null });
    if (typeof o.onInput === 'function') node.addEventListener('input', function () { o.onInput(node.value, node); });
    if (typeof o.onChange === 'function') node.addEventListener('change', function () { o.onChange(node.value, node); });
    if (typeof o.onEnter === 'function') node.addEventListener('keydown', function (event) { if (event.key === 'Enter' && !event.shiftKey && tag !== 'textarea') { event.preventDefault(); o.onEnter(node.value, node); } });
    return node;
  }
  function wrapField(node, options) { return options && (options.label || options.hint || options.error) ? field({ label: options.label, hint: options.hint, error: options.error, control: node }) : node; }
  function input(options) { return wrapField(control('input', 'fm-input', options), options); }
  function textarea(options) { return wrapField(control('textarea', 'fm-textarea', options), options); }
  function search(options) { var o = Object.assign({ placeholder: 'Search' }, options || {}); return el('div', { class: 'fm-search' }, [icon('fa-magnifying-glass'), control('input', 'fm-input', Object.assign({}, o, { type: 'search', label: null }))]); }
  function select(options) {
    var o = options || {};
    var node = el('select', { class: 'fm-select', disabled: !!o.disabled, name: o.name || null, 'aria-label': o.ariaLabel || null }, (o.options || []).map(function (option) {
      var item = typeof option === 'object' ? option : { value: option, label: String(option) };
      return el('option', { value: item.value, selected: String(item.value) === String(o.value), text: item.label === undefined ? String(item.value) : item.label });
    }));
    if (typeof o.onChange === 'function') node.addEventListener('change', function () { o.onChange(node.value, node); });
    return wrapField(node, o);
  }
  function toggle(kind, options) {
    var o = options || {};
    var box = el('input', { type: 'checkbox', checked: !!o.checked, disabled: !!o.disabled });
    if (typeof o.onChange === 'function') box.addEventListener('change', function () { o.onChange(box.checked, box); });
    return el('label', { class: kind === 'switch' ? 'fm-switch' : 'fm-check' }, [box, kind === 'switch' ? el('span', { class: 'fm-switch-track' }) : null, o.label ? el('span', { text: o.label }) : null]);
  }
  function badge(text, tone) { return el('span', { class: classes('fm-badge', tone && 'fm-' + tone), text: text }); }
  function notice(options) {
    var o = typeof options === 'string' ? { text: options } : options || {};
    var icons = { success: 'fa-circle-check', warning: 'fa-triangle-exclamation', danger: 'fa-circle-exclamation' };
    return el('div', { class: classes('fm-notice', o.tone && 'fm-' + o.tone), role: o.tone === 'danger' ? 'alert' : 'status' }, [icon(o.icon || icons[o.tone] || 'fa-circle-info'), el('div', {}, [o.title ? el('strong', { text: o.title + ' ' }) : null, o.text || o.body || null])]);
  }
  function empty(options) {
    var o = options || {};
    return el('div', { class: 'fm-empty' }, [el('div', { class: 'fm-empty-icon' }, icon(o.icon || 'fa-inbox')), o.title ? el('p', { class: 'fm-empty-title', text: o.title }) : null, o.text ? el('p', { class: 'fm-empty-text', text: o.text }) : null, o.action || null]);
  }
  function loading(text) { return el('div', { class: 'fm-loading', role: 'status' }, [el('span', { class: 'fm-spinner' }), text === false ? null : el('span', { text: text || 'Loading' })]); }
  function card(options) {
    var o = options || {};
    return el('section', { class: classes('fm-card', o.class) }, [
      o.title || o.actions ? el('header', { class: 'fm-card-head' }, [el('div', {}, [o.title ? el('strong', { class: 'fm-card-title', text: o.title }) : null, o.subtitle ? el('span', { class: 'fm-card-subtitle', text: o.subtitle }) : null]), o.actions ? el('div', { class: 'fm-row' }, o.actions) : null]) : null,
      el('div', { class: 'fm-card-body' }, o.body),
      o.footer ? el('footer', { class: 'fm-card-foot' }, o.footer) : null
    ]);
  }
  function section(options) {
    var o = options || {};
    return el('section', { class: classes('fm-section', o.class) }, [
      o.title || o.actions ? el('header', { class: 'fm-section-head' }, [o.title ? el('h2', { class: 'fm-section-title', text: o.title }) : el('span'), o.actions ? el('div', { class: 'fm-section-actions' }, o.actions) : null]) : null,
      o.body
    ]);
  }
  function page(options) {
    var o = options || {};
    var body = el('div', { class: classes('fm-page-body', o.flush && 'fm-flush') }, o.body);
    var node = el('div', { class: 'fm-page' }, [
      el('header', { class: 'fm-page-header' }, [
        el('div', { class: 'fm-page-heading' }, [el('span', { class: 'fm-page-icon' }, icon(o.icon || context.app && context.app.icon || 'fa-cube')), el('div', { class: 'fm-grow' }, [el('h1', { class: 'fm-page-title', text: o.title || context.app && context.app.title || '' }), o.subtitle ? el('p', { class: 'fm-page-subtitle', text: o.subtitle }) : null])]),
        o.actions ? el('div', { class: 'fm-page-actions' }, o.actions) : null
      ]),
      body
    ]);
    node.body = body;
    return node;
  }
  function tabs(options) {
    var o = options || {};
    var selected = o.selected === undefined ? (o.items && o.items[0] && o.items[0].id) : o.selected;
    var node = el('div', { class: 'fm-tabs', role: 'tablist' });
    function draw() {
      node.replaceChildren();
      (o.items || []).forEach(function (item) {
        node.appendChild(el('button', { type: 'button', class: 'fm-tab', role: 'tab', 'aria-selected': String(item.id === selected), onClick: function () { if (item.id === selected) return; selected = item.id; draw(); if (o.onChange) o.onChange(item.id); } }, [item.icon ? icon(item.icon) : null, el('span', { text: item.label })]));
      });
    }
    draw();
    node.select = function (id) { selected = id; draw(); };
    return node;
  }
  function stat(options) {
    var o = options || {};
    return el('div', { class: 'fm-stat' }, [el('span', { class: 'fm-stat-label', text: o.label || '' }), el('span', { class: 'fm-stat-value', text: o.value === undefined || o.value === null ? '–' : o.value }), o.note ? el('span', { class: 'fm-stat-note', text: o.note }) : null]);
  }
  function list(options) {
    var o = options || {};
    var node = el('div', { class: 'fm-list' });
    node.update = function (items) {
      node.replaceChildren();
      if (!items || !items.length) { append(node, o.empty || empty({ title: 'Nothing here yet' })); return; }
      items.forEach(function (item) {
        var clickable = typeof (item.onClick || o.onItemClick) === 'function';
        node.appendChild(el(clickable ? 'button' : 'div', { type: clickable ? 'button' : null, class: 'fm-list-item', onClick: clickable ? function () { (item.onClick || o.onItemClick)(item); } : null }, [
          item.icon ? el('span', { class: 'fm-list-icon' }, icon(item.icon)) : null,
          el('span', { class: 'fm-list-main' }, [el('span', { class: 'fm-list-title', text: item.title === undefined ? '' : item.title }), item.text ? el('span', { class: 'fm-list-text', text: item.text }) : null]),
          item.end !== undefined && item.end !== null ? el('span', { class: 'fm-list-end' }, item.end) : null
        ]));
      });
    };
    node.update(o.items);
    return node;
  }
  function table(options) {
    var o = options || {};
    var columns = o.columns || [];
    var sort = o.sort || null;
    var rows = o.rows || [];
    var wrap = el('div', { class: 'fm-table-wrap' });
    function value(row, column) { return typeof column.value === 'function' ? column.value(row) : row == null ? undefined : row[column.key]; }
    function draw() {
      var ordered = rows.slice();
      var by = sort && columns.find(function (column) { return column.key === sort.key; });
      if (by) {
        ordered.sort(function (a, b) {
          var x = value(a, by), y = value(b, by);
          var result = x === y ? 0 : x === undefined || x === null ? 1 : y === undefined || y === null ? -1 : typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' });
          return sort.direction === 'desc' ? -result : result;
        });
      }
      wrap.replaceChildren();
      if (!ordered.length) { append(wrap, o.empty || empty({ title: 'Nothing to show' })); return; }
      wrap.appendChild(el('table', { class: 'fm-table' }, [
        el('thead', {}, el('tr', {}, columns.map(function (column) {
          var sortable = column.sortable !== false && !column.render || column.sortable === true;
          return el('th', { class: column.align === 'right' ? 'fm-num' : null, dataset: { sortable: String(!!sortable) }, style: column.width ? { width: column.width } : null,
            'aria-sort': sort && sort.key === column.key ? (sort.direction === 'desc' ? 'descending' : 'ascending') : null,
            onClick: sortable ? function () { sort = sort && sort.key === column.key ? { key: column.key, direction: sort.direction === 'asc' ? 'desc' : 'asc' } : { key: column.key, direction: 'asc' }; draw(); } : null },
            [column.label === undefined ? column.key : column.label, sort && sort.key === column.key ? icon(sort.direction === 'desc' ? 'fa-arrow-down' : 'fa-arrow-up', 'fm-sort') : null]);
        }))),
        el('tbody', {}, ordered.map(function (row) {
          return el('tr', { dataset: { clickable: String(typeof o.onRowClick === 'function') }, onClick: typeof o.onRowClick === 'function' ? function () { o.onRowClick(row); } : null }, columns.map(function (column) {
            var content = typeof column.render === 'function' ? column.render(row) : value(row, column);
            return el('td', { class: column.align === 'right' ? 'fm-num' : null }, content === undefined || content === null ? '' : content);
          }));
        }))
      ]));
    }
    draw();
    wrap.update = function (next) { rows = next || []; draw(); };
    return wrap;
  }
  function kv(pairs) {
    return el('dl', { class: 'fm-kv' }, (pairs || []).reduce(function (all, pair) { return all.concat([el('dt', { text: pair[0] }), el('dd', {}, pair[1] === undefined || pair[1] === null ? '–' : pair[1])]); }, []));
  }
  function dialog(options) {
    var o = options || {};
    var previous = document.activeElement;
    var overlay = el('div', { class: 'fm-overlay', role: 'presentation' });
    function close(result) {
      if (!overlay.isConnected) return;
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
      if (previous && previous.focus) try { previous.focus(); } catch (_) {}
      if (typeof o.onClose === 'function') o.onClose(result);
    }
    function onKey(event) { if (event.key === 'Escape' && o.dismissable !== false) { event.stopPropagation(); close(); } }
    var box = el('div', { class: classes('fm-dialog', o.wide && 'fm-wide'), role: 'dialog', 'aria-modal': 'true', 'aria-label': o.title || 'Dialog' }, [
      el('header', { class: 'fm-dialog-head' }, [el('h2', { class: 'fm-dialog-title', text: o.title || '' }), o.dismissable === false ? null : button({ icon: 'fa-xmark', ghost: true, small: true, title: 'Close', onClick: function () { close(); } })]),
      el('div', { class: 'fm-dialog-body' }, o.body),
      o.actions && o.actions.length ? el('footer', { class: 'fm-dialog-foot' }, o.actions.map(function (action) { return action instanceof Node ? action : button(Object.assign({}, action, { onClick: function (event) { return action.onClick ? action.onClick(close, event) : close(action.value); } })); })) : null
    ]);
    overlay.appendChild(box);
    overlay.addEventListener('mousedown', function (event) { if (event.target === overlay && o.dismissable !== false) close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(overlay);
    var focusable = box.querySelector('input, select, textarea, .fm-dialog-foot .fm-primary, button');
    if (focusable) focusable.focus();
    return { element: box, close: close };
  }
  function menu(anchor, items) {
    var node = el('div', { class: 'fm-menu', role: 'menu' });
    function close() { node.remove(); document.removeEventListener('mousedown', away, true); document.removeEventListener('keydown', onKey, true); }
    function away(event) { if (!node.contains(event.target)) close(); }
    function onKey(event) { if (event.key === 'Escape') { close(); if (anchor && anchor.focus) anchor.focus(); } }
    (items || []).forEach(function (item) {
      if (!item) return;
      if (item.separator) { node.appendChild(el('div', { class: 'fm-menu-sep' })); return; }
      node.appendChild(el('button', { type: 'button', role: 'menuitem', class: classes('fm-menu-item', item.danger && 'fm-danger'), disabled: !!item.disabled, onClick: function () { close(); if (item.onClick) item.onClick(); } }, [item.icon ? icon(item.icon) : null, el('span', { text: item.label })]));
    });
    document.body.appendChild(node);
    var rect = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: 8, right: 8, bottom: 8, top: 8 };
    var left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - node.offsetWidth - 8));
    var top = rect.bottom + 4 + node.offsetHeight > window.innerHeight ? Math.max(8, rect.top - node.offsetHeight - 4) : rect.bottom + 4;
    node.style.left = left + 'px';
    node.style.top = top + 'px';
    setTimeout(function () { document.addEventListener('mousedown', away, true); document.addEventListener('keydown', onKey, true); var first = node.querySelector('button:not([disabled])'); if (first) first.focus(); }, 0);
    return { close: close };
  }

  // --- Formatting in the person's locale
  function locale() { return context.locale || undefined; }
  var format = {
    number: function (value, options) { return value === null || value === undefined || isNaN(value) ? '–' : new Intl.NumberFormat(locale(), options).format(value); },
    money: function (value, currency) { return value === null || value === undefined || isNaN(value) ? '–' : new Intl.NumberFormat(locale(), { style: 'currency', currency: currency || context.currency || 'USD' }).format(value); },
    date: function (value, options) { var date = new Date(value); return !value || isNaN(date) ? '–' : new Intl.DateTimeFormat(locale(), options || { dateStyle: 'medium' }).format(date); },
    dateTime: function (value) { var date = new Date(value); return !value || isNaN(date) ? '–' : new Intl.DateTimeFormat(locale(), { dateStyle: 'medium', timeStyle: 'short' }).format(date); },
    relative: function (value) {
      var date = new Date(value); if (!value || isNaN(date)) return '–';
      var seconds = Math.round((date.getTime() - Date.now()) / 1000), units = [['year', 31536000], ['month', 2592000], ['day', 86400], ['hour', 3600], ['minute', 60]];
      var formatter = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
      for (var index = 0; index < units.length; index += 1) if (Math.abs(seconds) >= units[index][1]) return formatter.format(Math.round(seconds / units[index][1]), units[index][0]);
      return formatter.format(seconds, 'second');
    }
  };

  // --- Data, actions and storage. Each is one message to the host; the server decides.
  function splitOperation(id) {
    var at = String(id || '').lastIndexOf('.');
    if (at <= 0) throw FmError('bad_request', 'A data source is written "provider.export", for example "projects.record".');
    return { provider: id.slice(0, at), export: id.slice(at + 1) };
  }
  function targetOf(options) {
    var o = options || {};
    if (o.target) return o.target;
    var project = o.project || (o.project === undefined && o.scope === 'project' && context.project && context.project.id);
    return project ? { scope: 'project', projectId: String(project) } : { scope: 'organization' };
  }
  function sourceOf(id, options) {
    var o = options || {};
    var parts = splitOperation(id);
    var source = { provider: parts.provider, export: parts.export, target: targetOf(o) };
    if (o.args) source.args = o.args;
    if (o.path) source.path = o.path;
    return source;
  }
  function settle(result) {
    if (!result || result.status === 'ready') return result;
    if (result.status === 'missing') return null;
    throw FmError(result.status === 'denied' ? 'denied' : result.code || result.status || 'error', result.message || 'The data could not be read.', result.status === 'denied' ? 403 : 0, result);
  }
  var data = {
    /** One value. Resolves to the value, or null when there is none. Throws FmError (code "denied" when the person may not see it). */
    read: function (id, options) { return call('data.read', { source: sourceOf(id, options) }).then(function (result) { var ready = settle(result); return ready ? ready.value : null; }); },
    /** A page of a list: { items, nextCursor }. Pass `cursor` to continue. */
    list: function (id, options) {
      var o = options || {};
      return call('data.list', { source: sourceOf(id, o), limit: o.limit, cursor: o.cursor }).then(function (result) { var ready = settle(result); return { items: ready && ready.items || [], nextCursor: ready && ready.nextCursor || null }; });
    },
    /** Rows of a list that match: { where, orderBy, period, limit, fields }. Resolves to the rows' values. */
    select: function (id, options) {
      var o = options || {};
      var selection = {};
      ['where', 'orderBy', 'period', 'limit', 'asOf'].forEach(function (key) { if (o[key] !== undefined) selection[key] = o[key]; });
      return call('data.select', { source: sourceOf(id, o), selection: selection, fields: o.fields }).then(function (result) {
        var ready = settle(result);
        return (ready && ready.rows || []).map(function (row) { return o.withKeys ? row : row.value; });
      });
    }
  };
  var actions = {
    /** Run a published action. Resolves to its result. A retry with the same `idempotencyKey` never does it twice. */
    run: function (id, input, options) {
      var o = options || {};
      return call('actions.invoke', { action: String(id), input: input || {}, target: targetOf(o), version: o.version, idempotencyKey: o.idempotencyKey }).then(function (result) { return result && result.simulated ? Object.assign({ simulated: true }, result) : result ? result.value : null; });
    }
  };
  function scopeOf(options) { return options && options.scope === 'organization' ? 'organization' : 'user'; }
  var storage = {
    /** The app's own small store. `scope: "user"` (default) is this person's; `scope: "organization"` is shared by everyone who has the app. */
    get: function (key, options) { return call('storage.get', { scope: scopeOf(options), key: String(key) }).then(function (result) { return result && result.found ? result.value : (options && 'fallback' in options ? options.fallback : null); }); },
    set: function (key, value, options) { return call('storage.set', { scope: scopeOf(options), key: String(key), value: value === undefined ? null : value }).then(function () { return true; }); },
    delete: function (key, options) { return call('storage.delete', { scope: scopeOf(options), key: String(key) }).then(function () { return true; }); },
    keys: function (options) { return call('storage.list', { scope: scopeOf(options), prefix: options && options.prefix }).then(function (result) { return (result && result.keys || []).map(function (entry) { return entry.key; }); }); }
  };

  var operations = {};
  function refreshOperations() { operations = {}; (context.operations || []).forEach(function (operation) { operations[operation.id] = !!operation.allowed; }); }

  var fm = {
    /** Who and where: { surface, channel, app, viewer, organization, project, contact, device, theme, locale, online }. Kept current. */
    get context() { return context; },
    /** Whether this person can use a data source or action this app declared. Use it to hide what they cannot use. */
    can: function (operationId) { return operations[String(operationId)] === true; },
    permissions: { /** One of the app's own permissions (app.json "permissions"). */ has: function (key) { return !!(context.permissions && context.permissions[String(key)] === true); } },
    data: data,
    actions: actions,
    storage: storage,
    ui: {
      toast: function (message, options) { return call('ui.toast', { message: String(message), tone: options && options.tone || 'info', title: options && options.title || '' }); },
      alert: function (message, options) { return call('ui.alert', { message: String(message), title: options && options.title || '' }); },
      confirm: function (message, options) { return call('ui.confirm', { message: String(message), title: options && options.title || '', okLabel: options && options.okLabel || '', danger: !!(options && options.danger) }); },
      prompt: function (message, options) { return call('ui.prompt', { message: String(message), title: options && options.title || '', value: options && options.value || '' }); },
      /** Open FirstMate's own project or contact window. */
      openProject: function (projectId, options) { return call('ui.openProject', { projectId: String(projectId), tab: options && options.tab || '' }); },
      openContact: function (contactId) { return call('ui.openContact', { contactId: String(contactId) }); },
      /** A number on the tray's top bar button (0 clears it). Trays only. */
      setBadge: function (count) { return call('ui.setBadge', { count: Number(count) || 0 }); },
      /** Close this tray. Trays only. */
      close: function () { return call('ui.close', {}); }
    },
    media: {
      /** A picture from FirstMate (a project photo, a logo) as a URL an <img> in this app can show. Needs "media": true in app.json. */
      url: function (mediaId, options) { return call('media.url', { mediaId: String(mediaId), variant: options && options.variant || 'thumbnail' }).then(function (result) { return result && result.blob ? URL.createObjectURL(result.blob) : ''; }); }
    },
    /** One of the app's own picture files, by its path in the app ("assets/logo.png"), as a URL for an <img>. */
    asset: function (path) { return assets[String(path)] || ''; },
    on: function (name, handler) { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(handler); return function () { fm.off(name, handler); }; },
    off: function (name, handler) { var all = listeners.get(name) || []; var at = all.indexOf(handler); if (at >= 0) all.splice(at, 1); },
    format: format,
    /** A line in the development console (the person building, and the assistant, can read it). */
    log: function () { report('info', Array.prototype.slice.call(arguments).map(function (part) { return typeof part === 'object' ? safeJson(part) : String(part); }).join(' ')); },
    /** A new random id: for an idempotency key, or a key in fm.storage. */
    uid: function () { var bytes = new Uint8Array(16); crypto.getRandomValues(bytes); return Array.prototype.map.call(bytes, function (byte) { return (byte + 256).toString(16).slice(1); }).join(''); },
    Error: FmError,
    kit: 1
  };
  Object.defineProperty(fm, 'online', { get: function () { return context.online !== false; } });

  var ui = { el: el, icon: icon, button: button, input: input, textarea: textarea, select: select, search: search, field: field,
    checkbox: function (options) { return toggle('check', options); }, switch: function (options) { return toggle('switch', options); },
    badge: badge, notice: notice, empty: empty, loading: loading, card: card, section: section, page: page, tabs: tabs, stat: stat, list: list, table: table, kv: kv, dialog: dialog, menu: menu,
    row: function (children, extra) { return el('div', { class: classes('fm-row', extra) }, children); },
    stack: function (children, extra) { return el('div', { class: classes('fm-stack', extra) }, children); },
    grid: function (children, extra) { return el('div', { class: classes('fm-grid', extra) }, children); },
    spread: function (children) { return el('div', { class: 'fm-spread' }, children); },
    text: function (value, extra) { return el('span', { class: extra || null, text: value }); },
    muted: function (value) { return el('span', { class: 'fm-muted', text: value }); },
    /** Replace everything inside `node` with `children`. */
    render: function (node, children) { node.replaceChildren(); append(node, children); return node; },
    format: format };

  function applyTheme() {
    var theme = context.theme || {};
    var style = document.documentElement.style;
    [['primary', '--fm-primary'], ['primaryRgb', '--fm-primary-rgb'], ['primaryDark', '--fm-primary-dark'], ['primaryReadable', '--fm-primary-readable'], ['onPrimary', '--fm-on-primary'], ['secondary', '--fm-secondary']].forEach(function (pair) {
      if (typeof theme[pair[0]] === 'string' && /^[#0-9a-zA-Z(),. %]{3,40}$/.test(theme[pair[0]])) style.setProperty(pair[1], theme[pair[0]]);
    });
    document.documentElement.lang = context.locale || 'en';
    document.body.dataset.fmSurface = context.surface || '';
    document.body.dataset.fmDevice = context.device && context.device.type || 'desktop';
  }
  function loadFonts(fonts) {
    (fonts || []).forEach(function (font) {
      try { document.fonts.add(new FontFace(font.family, font.buffer, { weight: font.weight || 'normal', style: font.style || 'normal' })); } catch (error) { /* a missing font falls back to the system's */ }
    });
  }

  port.onmessage = function (message) {
    var data = message.data || {};
    if (data.t === 'result') {
      var waiting = pending.get(data.id);
      if (!waiting) return;
      pending.delete(data.id);
      if (data.ok) waiting.resolve(data.value); else waiting.reject(FmError(data.error && data.error.code, data.error && data.error.message, data.error && data.error.status, data.error && data.error.details));
      return;
    }
    if (data.t !== 'event') return;
    if (data.name === 'context') { context = Object.assign({}, context, data.detail || {}); refreshOperations(); applyTheme(); }
    emit(data.name, data.detail);
  };

  self.__fmKit = {
    /** Before the app's code: fonts, colours and the globals it imports. */
    prepare: function () {
      root = document.getElementById('fm-app');
      refreshOperations();
      applyTheme();
      loadFonts(boot.fonts);
      self.__fmKitModule = { __esModule: true, default: fm, fm: fm, ui: ui };
      self.fm = fm;
      self.ui = ui;
    },
    /** After the app's code: run the entry for the place this frame is in. */
    start: function () {
      var bootNode = document.getElementById('fm-boot');
      if (bootNode) bootNode.remove();
      var entry = boot.entry;
      Promise.resolve().then(function () {
        if (!self.__fmApp || !entry) throw new Error('This app has nothing to show here.');
        var module = self.__fmApp.require(entry);
        var start = module && (typeof module.default === 'function' ? module.default : typeof module.start === 'function' ? module.start : null);
        return start ? start({ fm: fm, ui: ui, root: root, surface: context.surface, context: context }) : null;
      }).then(function () { post({ t: 'started' }); }, function (error) {
        report('error', error);
        post({ t: 'started', failed: true });
        // Only the person building sees what went wrong; everyone else gets a plain line.
        root.replaceChildren(el('div', { class: 'fm-fatal', role: 'alert' }, context.channel === 'development' ? String(error && error.message || error) : 'This app could not start.'));
      });
    }
  };
})();
