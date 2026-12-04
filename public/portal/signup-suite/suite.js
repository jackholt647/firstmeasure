(function () {
    'use strict';

    /*
     * The Signup Suite (docs/architecture/signup-journey.md, "Signup Suite"): launch a test organization at a layer of
     * the signup funnel, list what was launched, read each one's journey back layer by layer, and see the presets.
     * Forked from the signup sandbox page (../signup-sandbox/sandbox.js), which stays as it is. Everything comes from
     * /v1/signup-suite; this page decides nothing about signup.
     */

    const API = `${location.origin}/v1/signup-suite`;
    const SANDBOX_API = `${location.origin}/v1/signup-sandbox`;

    const LAUNCH = {
        signup: { title: 'Into the signup flow', icon: 'fa-door-open', needs: 'incoming', example: 'came from ad X', blurb: 'Starts signup with an incoming dataset. You walk the configuration\'s signup pages yourself.' },
        org: { title: 'As a new org', icon: 'fa-building', needs: 'signup', example: 'camera-only org', blurb: 'Also lays on what signup produced (its variables, flags and offered apps) and closes signup. You land in the app as it is right after signup.' },
        configured: { title: 'Fully set up', icon: 'fa-circle-check', needs: 'configured', example: 'photos-only, set up', blurb: 'Also finishes setups and makes sample data. You land in a set-up app.' }
    };
    const LAUNCH_ORDER = ['signup', 'org', 'configured'];
    const PRESET_LAYERS = ['incoming', 'signup', 'configured'];
    const PRESET_LABEL = { incoming: 'Incoming', signup: 'Signup', configured: 'Configured' };
    const LAUNCH_FOR_PRESET = { incoming: 'signup', signup: 'org', configured: 'configured' };
    const RANK = { incoming: 0, signup: 1, configured: 2 };
    const PHONE = window.matchMedia('(max-width: 760px)');
    const CLI = 'node tools/config-library/cli.mjs';

    const state = {
        data: null,
        loadError: '',
        route: { tab: 'launch', id: '' },
        drafts: {},
        plans: {},
        views: {},
        flagQuery: '',
        setupQuery: '',
        synthetic: null,
        offers: {}
    };

    // ---- API ---------------------------------------------------------------

    function platformCsrf(cookieName) {
        if (!/^[A-Za-z0-9_-]{1,120}$/.test(String(cookieName || ''))) return '';
        const prefix = `${encodeURIComponent(cookieName)}=`;
        let jar = '';
        try { jar = document.cookie; } catch (_) { /* no cookies */ }
        const cookie = jar.split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix));
        try { return cookie ? decodeURIComponent(cookie.slice(prefix.length)) : ''; } catch (_) { return ''; }
    }

    async function api(path, options = {}) {
        const headers = { Accept: 'application/json' };
        if (options.body) headers['Content-Type'] = 'application/json';
        if (options.csrf) {
            const token = platformCsrf(state.data && state.data.csrf_cookie);
            if (token) headers['X-Platform-CSRF'] = token;
        }
        const res = await fetch(`${options.base || API}${path}`, {
            method: options.method || 'GET',
            credentials: 'include',
            headers,
            body: options.body ? JSON.stringify(options.body) : undefined
        });
        if (res.status === 401 && !options.csrf && !options.base) { location.replace('/portal/experimental-admin.php'); throw new Error('Admin login required.'); }
        let payload = null;
        try { payload = await res.json(); } catch (_) { /* non-JSON */ }
        if (!res.ok || !payload || payload.ok === false) {
            const error = new Error((payload && payload.error) || `Signup Suite request failed (${res.status}).`);
            error.status = res.status;
            throw error;
        }
        return payload;
    }

    async function loadState() {
        try {
            state.data = await api('/state');
            state.loadError = '';
        } catch (error) {
            state.loadError = String(error.message || error);
        }
        render();
    }

    async function refreshState() {
        state.data = await api('/state');
        render();
    }

    // ---- Small helpers -----------------------------------------------------

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    function icon(name) {
        const node = el('i', `fa-solid ${name}`);
        node.setAttribute('aria-hidden', 'true');
        return node;
    }

    function button(label, className, onClick, iconName) {
        const btn = el('button', `sbx-btn ss-btn ${className || ''}`.trim());
        btn.type = 'button';
        if (iconName) btn.appendChild(icon(iconName));
        if (label) btn.appendChild(el('span', '', label));
        btn.addEventListener('click', (event) => { event.stopPropagation(); onClick(event); });
        return btn;
    }

    function iconButton(iconName, title, onClick, className) {
        const btn = el('button', `ss-icon-btn ${className || ''}`.trim());
        btn.type = 'button';
        btn.title = title;
        btn.setAttribute('aria-label', title);
        btn.appendChild(icon(iconName));
        btn.addEventListener('click', (event) => { event.stopPropagation(); onClick(event); });
        return btn;
    }

    function chip(text, className) {
        return el('span', `ss-chip ${className || ''}`.trim(), text);
    }

    function toast(message) {
        const node = document.getElementById('sbx-toast');
        node.textContent = message;
        node.hidden = false;
        clearTimeout(toast.timer);
        toast.timer = setTimeout(() => { node.hidden = true; }, 3200);
    }

    async function guarded(work) {
        try { await work(); } catch (error) { toast(String(error.message || error)); }
    }

    function openModal(build) {
        const modal = document.getElementById('sbx-modal');
        modal.innerHTML = '';
        build(modal);
        document.getElementById('sbx-modal-backdrop').hidden = false;
        const first = modal.querySelector('input, select, textarea');
        if (first && !PHONE.matches) first.focus();
    }

    function closeModal() {
        document.getElementById('sbx-modal-backdrop').hidden = true;
    }

    function modalActions(modal, actions) {
        const row = el('div', 'sbx-modal-actions');
        for (const action of actions) {
            const btn = button(action.label, action.primary ? 'sbx-btn-primary' : (action.danger ? 'ss-btn-danger' : ''), action.onClick);
            row.appendChild(btn);
        }
        modal.appendChild(row);
        return row;
    }

    function field(label, input, hint) {
        const wrap = el('div', 'sbx-field');
        const lab = el('label', '', label);
        wrap.appendChild(lab);
        wrap.appendChild(input);
        if (hint) wrap.appendChild(el('div', 'ss-hint', hint));
        return wrap;
    }

    function input(value, attrs = {}) {
        const node = el(attrs.tag || 'input', attrs.className || '');
        if (attrs.type) node.type = attrs.type;
        if (attrs.placeholder) node.placeholder = attrs.placeholder;
        if (attrs.list) node.setAttribute('list', attrs.list);
        if (attrs.ariaLabel) node.setAttribute('aria-label', attrs.ariaLabel);
        node.value = value == null ? '' : String(value);
        if (attrs.onInput) node.addEventListener('input', () => attrs.onInput(node.value, node));
        if (attrs.onChange) node.addEventListener('change', () => attrs.onChange(node.value, node));
        return node;
    }

    function select(options, value, onChange, ariaLabel) {
        const node = el('select', 'ss-select');
        if (ariaLabel) node.setAttribute('aria-label', ariaLabel);
        for (const option of options) {
            if (option.group) {
                const group = el('optgroup');
                group.label = option.group;
                for (const inner of option.options) group.appendChild(optionNode(inner));
                node.appendChild(group);
            } else node.appendChild(optionNode(option));
        }
        node.value = value == null ? '' : String(value);
        node.addEventListener('change', () => onChange(node.value));
        return node;
    }

    function optionNode(option) {
        const node = el('option', '', option.label);
        node.value = option.value;
        return node;
    }

    function when(iso) {
        if (!iso) return '';
        const date = new Date(iso);
        if (Number.isNaN(date.getTime())) return String(iso);
        return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    }

    function ago(iso) {
        const date = new Date(iso);
        if (!iso || Number.isNaN(date.getTime())) return '';
        const seconds = Math.round((Date.now() - date.getTime()) / 1000);
        if (seconds < 60) return 'just now';
        if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
        if (seconds < 86400) return `${Math.round(seconds / 3600)} h ago`;
        return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    }

    function timeNode(iso) {
        const node = el('time', 'ss-time', when(iso));
        if (iso) { node.dateTime = iso; node.title = iso; }
        return node;
    }

    function show(value) {
        if (value === undefined) return '—';
        if (typeof value === 'string') return JSON.stringify(value);
        return JSON.stringify(value);
    }

    // A value typed in an editor: JSON when it parses (3, true, ["a"], {"k":1}, "quoted"), otherwise the text itself.
    function parseValue(raw) {
        const text = String(raw == null ? '' : raw);
        const trimmed = text.trim();
        if (!trimmed) return '';
        try { return JSON.parse(trimmed); } catch (_) { return text; }
    }

    function rawOf(value) {
        return typeof value === 'string' ? value : JSON.stringify(value);
    }

    function objectOf(value) {
        return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    }

    function plural(n, word) { return `${n} ${word}${n === 1 ? '' : 's'}`; }

    function pre(value) {
        return el('pre', 'ss-json', JSON.stringify(value, null, 2));
    }

    function presets() { return (state.data && state.data.presets) || []; }
    function presetById(id) { return presets().find((preset) => preset.id === id) || null; }
    function instances() { return (state.data && state.data.instances) || []; }
    function flagByKey(key) { return ((state.data && state.data.flags) || []).find((flag) => flag.key === key) || null; }
    function setupById(id) { return ((state.data && state.data.setups) || []).find((setup) => setup.id === id) || null; }
    function workflowTitle(id) {
        const workflow = ((state.data && state.data.workflows) || []).find((entry) => entry.id === id);
        return workflow ? workflow.title : id;
    }
    function declaredKeys() { return new Set(((state.data && state.data.variables) || []).map((variable) => variable.key)); }
    function declared(key) { return ((state.data && state.data.variables) || []).find((variable) => variable.key === key) || null; }

    function presetChain(id) {
        const chain = [];
        let next = id;
        while (next && chain.length < 10 && !chain.includes(next)) {
            chain.push(next);
            const preset = presetById(next);
            next = preset && preset.data ? preset.data.based_on : '';
        }
        return chain;
    }

    function sourceText(source) {
        const value = objectOf(source);
        const parts = [value.kind, value.tool || value.id || value.name, value.via].filter(Boolean);
        if (value.after_close) parts.push('after close');
        return parts.join(' · ') || 'unknown';
    }

    // ---- Routing -----------------------------------------------------------

    function parseRoute() {
        const [tab, ...rest] = String(location.hash || '').replace(/^#\/?/, '').split('/');
        const id = decodeURIComponent(rest.join('/') || '');
        if (tab === 'instance') return { tab: 'instances', id };
        if (tab === 'preset') return { tab: 'presets', id };
        if (tab === 'launch') return { tab: 'launch', id: LAUNCH[id] ? id : '' };
        if (tab === 'instances' || tab === 'presets') return { tab, id: '' };
        return { tab: 'launch', id: '' };
    }

    function go(hash) {
        if (location.hash === hash) { state.route = parseRoute(); render(); return; }
        location.hash = hash;
    }

    function routeHash(tab, id) {
        if (!id) return `#${tab}`;
        if (tab === 'instances') return `#instance/${encodeURIComponent(id)}`;
        if (tab === 'presets') return `#preset/${encodeURIComponent(id)}`;
        return `#${tab}/${encodeURIComponent(id)}`;
    }

    // On a desktop a list always has something open beside it; on a phone the list and the detail take turns.
    function shownId() {
        const { tab, id } = state.route;
        if (id || PHONE.matches) return id;
        if (tab === 'launch') return 'signup';
        if (tab === 'instances') return instances()[0] ? instances()[0].id : '';
        if (tab === 'presets') return presets()[0] ? presets()[0].id : '';
        return '';
    }

    // ---- Render ------------------------------------------------------------

    function render() {
        const side = document.getElementById('ss-side-body');
        const main = document.getElementById('ss-main');
        for (const tab of document.querySelectorAll('.ss-tab')) {
            const active = tab.dataset.tab === state.route.tab;
            tab.classList.toggle('active', active);
            tab.setAttribute('aria-selected', active ? 'true' : 'false');
        }
        renderCounts();
        side.innerHTML = '';
        main.innerHTML = '';
        if (!state.data) {
            const note = el('div', 'ss-empty', state.loadError ? `The Signup Suite could not load: ${state.loadError}` : 'Loading…');
            main.appendChild(note);
            document.body.classList.add('ss-detail');
            return;
        }
        const id = shownId();
        document.body.classList.toggle('ss-detail', !!id);
        if (state.route.tab === 'launch') { renderLaunchSide(side, id); if (id) renderLaunch(main, id); }
        if (state.route.tab === 'instances') { renderInstancesSide(side, id); if (id) renderInstance(main, id); else main.appendChild(emptyState('fa-building', 'No instance open', 'Launch an organization, then open it here to read its journey.')); }
        if (state.route.tab === 'presets') { renderPresetsSide(side, id); if (id) renderPreset(main, id); else main.appendChild(emptyState('fa-bookmark', 'No presets yet', presetHelpText())); }
    }

    function renderCounts() {
        const count = (tab, n) => {
            const node = document.querySelector(`.ss-tab[data-tab="${tab}"]`);
            let badge = node.querySelector('.ss-tab-count');
            if (!badge) { badge = el('span', 'ss-tab-count'); node.appendChild(badge); }
            badge.textContent = n ? String(n) : '';
        };
        count('instances', instances().length);
        count('presets', presets().length);
    }

    function emptyState(iconName, title, text) {
        const node = el('div', 'ss-empty-state');
        node.appendChild(icon(iconName));
        node.appendChild(el('h3', '', title));
        node.appendChild(el('p', '', text));
        return node;
    }

    function backBar(main, label, hash) {
        const bar = el('div', 'ss-back-bar');
        bar.appendChild(button(label, 'ss-back', () => go(hash), 'fa-chevron-left'));
        main.appendChild(bar);
    }

    function presetHelpText() {
        return `Save one from a launched instance (Save as preset), or with the CLI: ${CLI} put signup_suite_preset <id> preset.json.`;
    }

    // ---- Launch ------------------------------------------------------------

    function renderLaunchSide(side, activeLayer) {
        side.appendChild(el('div', 'ss-side-heading', 'Launch a test organization'));
        for (const layer of LAUNCH_ORDER) {
            const info = LAUNCH[layer];
            const card = el('button', `ss-entry${activeLayer === layer ? ' active' : ''}`);
            card.type = 'button';
            card.dataset.layer = layer;
            const head = el('div', 'ss-entry-head');
            head.appendChild(icon(info.icon));
            head.appendChild(el('span', 'ss-entry-title', info.title));
            card.appendChild(head);
            // Titles only; what each launch does is the tooltip (GP-280: the column was too much text).
            const count = presets().filter((preset) => preset.data && preset.data.layer === info.needs).length;
            card.title = `${info.blurb}\nFrom ${info.needs === 'incoming' ? 'an' : 'a'} ${PRESET_LABEL[info.needs].toLowerCase()} preset, e.g. “${info.example}” · ${count} saved`;
            card.addEventListener('click', () => go(`#launch/${layer}`));
            side.appendChild(card);
        }
    }

    // A preset tagged `default` is the one each launch starts on (the Fully set up demo company), else the first.
    function defaultPreset(layer) {
        const needs = LAUNCH[layer].needs;
        const match = presets().filter((preset) => preset.data && preset.data.layer === needs);
        const tagged = match.find((preset) => (preset.data.tags || []).includes('default'));
        return tagged ? tagged.id : match.length ? match[0].id : '';
    }

    function draft(layer) {
        if (!state.drafts[layer]) {
            state.drafts[layer] = {
                preset_id: defaultPreset(layer),
                workflow_id: '',
                label: '',
                sources: [],
                incomingVars: [],
                signupVars: [],
                flags: {},
                offersOn: false,
                offers: [],
                setups: {},
                synthetic: {},
                org: { name: '', logo: null, colors: null, reading: false, error: '' },
                profile: '',
                trades: {}
            };
        }
        return state.drafts[layer];
    }

    function rowsToObject(rows) {
        const out = {};
        for (const row of rows) {
            const key = String(row.key || '').trim();
            if (key) out[key] = parseValue(row.raw);
        }
        return out;
    }

    // The launch's own data, laid over the preset chain by the server.
    function launchBody(layer) {
        const d = draft(layer);
        const body = { layer };
        if (d.preset_id) body.preset_id = d.preset_id;
        if (d.workflow_id) body.workflow_id = d.workflow_id;
        const sources = d.sources.map((source) => ({ id: String(source.id || '').trim(), label: String(source.label || '').trim() }))
            .filter((source) => source.id).map((source) => source.label ? source : { id: source.id });
        const incomingVars = rowsToObject(d.incomingVars);
        if (sources.length || Object.keys(incomingVars).length) body.incoming = { sources, variables: incomingVars };
        if (layer !== 'signup') {
            const signupVars = rowsToObject(d.signupVars);
            const signup = {};
            if (Object.keys(signupVars).length) signup.variables = signupVars;
            if (Object.keys(d.flags).length) signup.app_flags = { ...d.flags };
            if (d.offersOn) signup.app_offers = d.offers.slice();
            if (Object.keys(signup).length) body.signup = signup;
        }
        if (layer === 'configured') {
            const setup = {};
            const setups = Object.entries(d.setups).map(([id, entry]) => {
                const out = { experience_id: id, selections: objectOf(parseValue(entry.raw || '{}')) };
                const definition = setupById(id);
                if (definition && definition.tab) out.tab = definition.tab;
                return out;
            });
            if (setups.length) setup.setups = setups;
            // Every category is sent: one left out would default to on.
            const categories = syntheticCategories();
            const picked = categories.some((category) => d.synthetic[category.id]);
            if (picked) {
                setup.synthetic = { company: 'roofing', categories: Object.fromEntries(categories.map((category) => [category.id, !!d.synthetic[category.id]])) };
            }
            // The company profile and its trades go with every Fully set up launch the server knows them for; with no
            // categories picked here, the preset's categories stay (the server lays them over).
            if (companyProfiles().length) {
                setup.synthetic = { ...(setup.synthetic || { company: 'roofing', categories: {} }), profile: effectiveProfile(layer).id, trades: effectiveTrades(layer) };
            }
            if (Object.keys(setup).length) body.setup = setup;
        }
        return body;
    }

    // ---- Company profile and trades (Fully set up) -----------------------------

    function companyProfiles() { return (state.data && state.data.company_profiles) || []; }
    function tradeList() { return (state.data && state.data.trades) || []; }
    function baseSynthetic(layer) {
        const base = fromPreset(layer);
        return (base && base.setup && base.setup.synthetic) || {};
    }
    function effectiveProfile(layer) {
        const profiles = companyProfiles();
        const id = draft(layer).profile || baseSynthetic(layer).profile;
        return profiles.find((profile) => profile.id === id) || profiles.find((profile) => profile.default) || profiles[0];
    }
    // Every trade of the profile, on unless this launch or its preset turned it off.
    function effectiveTrades(layer) {
        const d = draft(layer);
        const preset = objectOf(baseSynthetic(layer).trades);
        const out = {};
        for (const trade of tradeList()) {
            out[trade.id] = d.trades[trade.id] !== undefined ? d.trades[trade.id] : preset[trade.id] !== undefined ? preset[trade.id] === true : true;
        }
        return out;
    }

    function companyEditor(layer) {
        const d = draft(layer);
        const wrap = el('div', 'ss-editor');
        const profiles = companyProfiles();
        const profile = effectiveProfile(layer);
        wrap.appendChild(field('Company profile', select(profiles.map((entry) => ({ value: entry.id, label: entry.label })), profile.id,
            (value) => { d.profile = value; schedulePlan(layer); render(); }, 'Company profile'), profile.description || ''));
        const head = el('div', 'ss-editor-head');
        head.appendChild(el('h4', '', 'Trades'));
        wrap.appendChild(head);
        const trades = effectiveTrades(layer);
        const box = el('div', 'ss-trades');
        box.setAttribute('role', 'group');
        box.setAttribute('aria-label', 'Trades');
        for (const trade of tradeList().filter((entry) => !profile.trades || profile.trades.includes(entry.id))) {
            const on = trades[trade.id];
            const btn = el('button', `ss-trade${on ? ' active' : ''}`);
            btn.type = 'button';
            btn.dataset.trade = trade.id;
            btn.setAttribute('aria-pressed', on ? 'true' : 'false');
            if (trade.icon) btn.appendChild(icon(trade.icon));
            btn.appendChild(el('span', '', trade.label));
            btn.addEventListener('click', () => { d.trades[trade.id] = !on; schedulePlan(layer); render(); });
            box.appendChild(btn);
        }
        wrap.appendChild(box);
        const off = tradeList().filter((trade) => trades[trade.id] === false).map((trade) => trade.label.toLowerCase());
        wrap.appendChild(el('div', 'ss-hint', off.length === tradeList().length ? 'Every trade is off: the company is made with no jobs of any trade.'
            : off.length ? `${off.join(' and ')} ${off.length === 1 ? 'is' : 'are'} off: ${off.length === 1 ? 'its' : 'their'} jobs are left out, never turned into another trade.` : 'All trades on: mostly roofs, some with gutters, some siding.'));
        return wrap;
    }

    // ---- Organization name and logo --------------------------------------------

    function loadLogoColors() {
        if (window.PlatformLogoColors) return Promise.resolve(window.PlatformLogoColors);
        if (!loadLogoColors.promise) {
            loadLogoColors.promise = new Promise((resolve, reject) => {
                const script = document.createElement('script');
                script.src = '/libraries/logo-colors/logo-colors.js?v=1';
                script.onload = () => resolve(window.PlatformLogoColors);
                script.onerror = () => { loadLogoColors.promise = null; reject(new Error('The logo color reader did not load.')); };
                document.head.appendChild(script);
            });
        }
        return loadLogoColors.promise;
    }

    function readFileBase64(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || '').replace(/^data:[^,]*,/, ''));
            reader.onerror = () => reject(new Error('The logo could not be read.'));
            reader.readAsDataURL(file);
        });
    }

    async function takeLogo(layer, file) {
        const d = draft(layer);
        const max = (state.data && state.data.logo_max_bytes) || 4 * 1024 * 1024;
        d.org.error = '';
        if (!file) return;
        if (!/^image\/(png|jpeg|webp|gif|svg\+xml)$/.test(file.type)) { d.org.error = 'Choose a PNG, JPEG, WebP, GIF or SVG image.'; render(); return; }
        if (file.size > max) { d.org.error = `A logo is at most ${Math.round(max / 1048576)} MB.`; render(); return; }
        d.org.reading = true;
        render();
        try {
            const [data, colors] = await Promise.all([readFileBase64(file), loadLogoColors().then((reader) => reader.fromFile(file)).catch(() => null)]);
            if (d.org.logo && d.org.logo.url) URL.revokeObjectURL(d.org.logo.url);
            d.org.logo = { filename: file.name || 'logo', content_type: file.type, data_base64: data, url: URL.createObjectURL(file) };
            d.org.colors = colors;
        } catch (error) {
            d.org.error = String(error.message || error);
        } finally {
            d.org.reading = false;
            render();
        }
    }

    function organizationEditor(layer) {
        const d = draft(layer);
        const wrap = el('div', 'ss-editor');
        wrap.appendChild(field('Organization name', input(d.org.name, { placeholder: 'A random test name when left empty', ariaLabel: 'Organization name', onInput: (value) => { d.org.name = value; } }),
            'Names are unique: a name already in use gets a number (“Summit Roofing 2”), and the launch says so.'));
        const logoField = el('div', 'sbx-field');
        logoField.appendChild(el('label', '', 'Logo'));
        const row = el('div', 'ss-logo-row');
        const pick = el('label', `ss-logo-pick${d.org.logo ? ' has-logo' : ''}`);
        const file = el('input');
        file.type = 'file';
        file.accept = 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml';
        file.setAttribute('aria-label', 'Logo file');
        file.addEventListener('change', () => takeLogo(layer, file.files && file.files[0]));
        pick.appendChild(file);
        if (d.org.logo) {
            const img = el('img');
            img.src = d.org.logo.url;
            img.alt = 'Logo';
            pick.appendChild(img);
        } else {
            pick.appendChild(icon(d.org.reading ? 'fa-spinner fa-spin' : 'fa-cloud-arrow-up'));
            pick.appendChild(el('span', '', d.org.reading ? 'Reading…' : 'Upload a logo'));
        }
        row.appendChild(pick);
        if (d.org.logo) {
            const side = el('div', 'ss-logo-side');
            if (d.org.colors) {
                const swatches = el('div', 'ss-logo-colors');
                for (const [label, color] of [['Primary', d.org.colors.primary], ['Secondary', d.org.colors.secondary]]) {
                    const swatch = el('span', 'ss-swatch');
                    swatch.title = `${label} ${color}`;
                    const dot = el('i', 'ss-swatch-dot');
                    dot.style.background = color;
                    swatch.appendChild(dot);
                    swatch.appendChild(el('code', '', color));
                    swatches.appendChild(swatch);
                }
                side.appendChild(swatches);
                side.appendChild(el('div', 'ss-hint', 'Brand colors read from the logo, as signup reads them.'));
            } else side.appendChild(el('div', 'ss-hint', 'No colors could be read from this logo; the default colors stay.'));
            side.appendChild(button('Remove', 'ss-btn-small', () => { if (d.org.logo && d.org.logo.url) URL.revokeObjectURL(d.org.logo.url); d.org.logo = null; d.org.colors = null; render(); }, 'fa-xmark'));
            row.appendChild(side);
        }
        logoField.appendChild(row);
        if (d.org.error) logoField.appendChild(el('div', 'ss-warn', d.org.error));
        else if (!d.org.logo) logoField.appendChild(el('div', 'ss-hint', 'Optional. Stored where the branding setup keeps it; the app’s colors follow it.'));
        wrap.appendChild(logoField);
        return wrap;
    }

    function syntheticCategories() {
        return (state.synthetic && state.synthetic.categories) || [];
    }

    async function loadSynthetic() {
        if (state.synthetic) return;
        state.synthetic = { categories: [], loading: true };
        try {
            const payload = await api('/development', { base: SANDBOX_API });
            state.synthetic = { categories: payload.categories || [] };
        } catch (error) {
            state.synthetic = { categories: [], error: String(error.message || error) };
        }
        if (state.route.tab === 'launch' && shownId() === 'configured') render();
    }

    async function loadOffers(workflowId) {
        if (!workflowId || state.offers[workflowId]) return;
        state.offers[workflowId] = { loading: true, apps: [] };
        try {
            const payload = await api(`/workflows/${encodeURIComponent(workflowId)}/apps`, { base: SANDBOX_API });
            const apps = [];
            for (const group of payload.groups || []) for (const app of group.apps || []) if (app.offerable) apps.push({ id: app.id, title: app.title });
            state.offers[workflowId] = { apps };
        } catch (error) {
            state.offers[workflowId] = { apps: [], error: String(error.message || error) };
        }
        if (state.route.tab === 'launch' && shownId() !== 'signup') render();
    }

    // The configuration a preset chain names, or the default.
    function presetWorkflow(presetId) {
        for (const id of presetChain(presetId)) { const preset = presetById(id); if (preset && preset.data.workflow_id) return preset.data.workflow_id; }
        return 'swf_mvp_platform';
    }

    function effectiveWorkflow(layer) {
        const d = draft(layer);
        if (d.workflow_id) return d.workflow_id;
        const plan = state.plans[layer] && state.plans[layer].plan;
        if (plan && plan.workflow_id) return plan.workflow_id;
        for (const id of presetChain(d.preset_id)) { const preset = presetById(id); if (preset && preset.data.workflow_id) return preset.data.workflow_id; }
        return 'swf_mvp_platform';
    }

    function renderLaunch(main, layer) {
        const info = LAUNCH[layer];
        const d = draft(layer);
        backBar(main, 'Launch', '#launch');
        // The Launch button sits top right, beside the title, so a launch needs no scrolling past the plan (GP-280).
        const head = el('div', 'ss-head');
        const row = el('div', 'ss-head-row');
        const title = el('h2', 'ss-title');
        title.appendChild(icon(info.icon));
        title.appendChild(el('span', '', info.title));
        row.appendChild(title);
        const actions = el('div', 'ss-head-actions');
        const launchBtn = button(`Launch ${info.title.toLowerCase()}`, 'sbx-btn-primary ss-launch-btn', () => guarded(() => launchNow(layer, launchBtn)), 'fa-rocket');
        launchBtn.title = 'Opens in a new tab';
        actions.appendChild(launchBtn);
        row.appendChild(actions);
        head.appendChild(row);
        head.appendChild(el('p', 'ss-sub', info.blurb));
        main.appendChild(head);

        const grid = el('div', 'ss-launch-grid');
        const form = el('div', 'ss-launch-form');
        const aside = el('div', 'ss-launch-plan');
        grid.appendChild(form);
        grid.appendChild(aside);
        main.appendChild(grid);

        // Start from: only this launch's own presets, as buttons (GP-280); the configuration comes from the preset and
        // is changed only under Advanced.
        const start = card('Start from', 'fa-bookmark');
        const choose = (value) => { d.preset_id = value; delete state.plans[layer]; render(); schedulePlan(layer); };
        const own = presets().filter((preset) => preset.data && preset.data.layer === info.needs);
        const choices = el('div', 'ss-preset-choices');
        choices.setAttribute('role', 'radiogroup');
        choices.setAttribute('aria-label', 'Preset');
        const choice = (value, label, sub) => {
            const node = el('button', `ss-preset-choice${d.preset_id === value ? ' active' : ''}`);
            node.type = 'button';
            node.setAttribute('role', 'radio');
            node.setAttribute('aria-checked', d.preset_id === value ? 'true' : 'false');
            node.dataset.preset = value;
            node.appendChild(el('span', 'ss-preset-choice-title', label));
            if (sub) node.appendChild(el('span', 'ss-preset-choice-sub', sub));
            node.addEventListener('click', () => choose(value));
            choices.appendChild(node);
        };
        for (const preset of own) choice(preset.id, preset.data.title || preset.id, preset.id);
        choice('', 'No preset', 'start empty');
        start.body.appendChild(choices);
        if (!own.length) start.body.appendChild(el('div', 'ss-hint', `No ${PRESET_LABEL[info.needs].toLowerCase()} presets saved yet. ${presetHelpText()}`));
        if (d.preset_id) {
            const preset = presetById(d.preset_id);
            if (preset && preset.data.layer !== info.needs) start.body.appendChild(el('div', 'ss-warn', `${preset.data.title || preset.id} is ${preset.data.layer === 'incoming' ? 'an' : 'a'} ${preset.data.layer} preset, not ${info.needs === 'incoming' ? 'an' : 'a'} ${info.needs} one.`));
            start.body.appendChild(chainNode(d.preset_id));
        }
        const workflowOptions = [{ value: '', label: `From the preset (${presetWorkflow(d.preset_id)})` }]
            .concat(((state.data && state.data.workflows) || []).map((workflow) => ({ value: workflow.id, label: `${workflow.title} (${workflow.id})` })));
        const advanced = el('details', 'ss-sub-details ss-advanced');
        if (d.workflow_id) advanced.open = true;
        advanced.appendChild(el('summary', '', 'Advanced'));
        advanced.appendChild(field('Sandbox configuration', select(workflowOptions, d.workflow_id, (value) => { d.workflow_id = value; render(); schedulePlan(layer); }, 'Sandbox configuration'),
            'The configuration the organization is made from: its signup pages, base flags and setup steps.'));
        advanced.appendChild(field('Label', input(d.label, { placeholder: 'Optional, e.g. “ad X, variant 3”', onInput: (value) => { d.label = value; } })));
        start.body.appendChild(advanced);
        form.appendChild(start.root);

        // The organization's own name and logo, where the server takes them (logo_max_bytes says it does).
        if (layer !== 'signup' && state.data && state.data.logo_max_bytes) {
            const org = card('Organization', 'fa-building', 'What the company is called, and its logo.');
            org.body.appendChild(organizationEditor(layer));
            form.appendChild(org.root);
        }
        if (layer === 'configured' && companyProfiles().length) {
            const company = card('Company', 'fa-helmet-safety', 'What kind of company the sample data makes, and which of its trades it does.');
            company.body.appendChild(companyEditor(layer));
            form.appendChild(company.root);
        }

        // Incoming
        const incoming = card('Incoming', 'fa-arrow-right-to-bracket', 'What we knew before signup: where they came from.');
        incoming.body.appendChild(sourcesEditor(layer));
        incoming.body.appendChild(variablesEditor(layer, 'incomingVars', 'incoming', 'Incoming variables'));
        form.appendChild(incoming.root);

        if (layer !== 'signup') {
            const signup = card('Signup', 'fa-user-plus', 'What signup produced. Signup is closed after this, as if they finished it.');
            signup.body.appendChild(variablesEditor(layer, 'signupVars', 'signup', 'Signup variables'));
            signup.body.appendChild(flagsEditor(layer));
            signup.body.appendChild(offersEditor(layer));
            form.appendChild(signup.root);
        }
        if (layer === 'configured') {
            const setup = card('Setup', 'fa-list-check', 'How the app was set up.');
            setup.body.appendChild(setupsEditor(layer));
            setup.body.appendChild(syntheticEditor(layer));
            form.appendChild(setup.root);
        }

        // Plan and launch
        const planCard = card('Plan', 'fa-route', 'What this launch will use, with the preset chain resolved.');
        planCard.root.classList.add('ss-plan-card');
        const planBody = el('div', 'ss-plan-body');
        planBody.id = 'ss-plan-body';
        planCard.body.appendChild(planBody);
        aside.appendChild(planCard.root);
        renderPlan(layer);
        if (!state.plans[layer]) schedulePlan(layer, 0);
    }

    function card(title, iconName, sub) {
        const root = el('section', 'ss-card');
        const head = el('div', 'ss-card-head');
        if (iconName) head.appendChild(icon(iconName));
        head.appendChild(el('h3', '', title));
        root.appendChild(head);
        if (sub) root.appendChild(el('p', 'ss-card-sub', sub));
        const body = el('div', 'ss-card-body');
        root.appendChild(body);
        return { root, body };
    }

    function chainNode(presetId) {
        const chain = presetChain(presetId).reverse();
        const node = el('div', 'ss-chain');
        node.appendChild(el('span', 'ss-chain-label', chain.length > 1 ? 'Chain' : 'Preset'));
        chain.forEach((id, index) => {
            if (index) node.appendChild(icon('fa-chevron-right'));
            const preset = presetById(id);
            const link = el('a', 'ss-chain-item', id);
            link.href = routeHash('presets', id);
            if (preset) link.appendChild(chip(preset.data.layer, `layer-${preset.data.layer}`));
            else link.appendChild(chip('missing', 'bad'));
            node.appendChild(link);
        });
        return node;
    }

    // What the chosen preset chain already holds, shown under an editor so an edit is visibly an override.
    function fromPreset(layer) {
        const plan = state.plans[layer] && state.plans[layer].base;
        return plan || null;
    }

    function sourcesEditor(layer) {
        const d = draft(layer);
        const wrap = el('div', 'ss-editor');
        const head = el('div', 'ss-editor-head');
        head.appendChild(el('h4', '', 'Sources'));
        head.appendChild(button('Add source', 'ss-btn-small', () => { d.sources.push({ id: '', label: '' }); render(); }, 'fa-plus'));
        wrap.appendChild(head);
        const base = fromPreset(layer);
        if (base && base.incoming.sources.length) wrap.appendChild(presetValues(base.incoming.sources.map((source) => [source.id, source.label || ''])));
        if (!d.sources.length) wrap.appendChild(el('div', 'ss-hint', 'Named incoming sources, e.g. “companycam_replacer_ad”.'));
        d.sources.forEach((source, index) => {
            const row = el('div', 'ss-kv-row');
            row.appendChild(input(source.id, { placeholder: 'source id', ariaLabel: 'Source id', onInput: (value) => { source.id = value; schedulePlan(layer); } }));
            row.appendChild(input(source.label, { placeholder: 'label (optional)', ariaLabel: 'Source label', onInput: (value) => { source.label = value; schedulePlan(layer); } }));
            row.appendChild(iconButton('fa-xmark', 'Remove', () => { d.sources.splice(index, 1); render(); schedulePlan(layer); }));
            wrap.appendChild(row);
        });
        return wrap;
    }

    function presetValues(pairs) {
        const node = el('div', 'ss-preset-values');
        node.appendChild(el('div', 'ss-preset-values-label', 'From the preset'));
        for (const [key, value] of pairs) {
            const row = el('div', 'ss-preset-value');
            row.appendChild(el('code', '', key));
            if (value !== '') row.appendChild(el('span', '', value));
            node.appendChild(row);
        }
        return node;
    }

    function variablesEditor(layer, field, variableLayer, title) {
        const d = draft(layer);
        const rows = d[field];
        const wrap = el('div', 'ss-editor');
        const head = el('div', 'ss-editor-head');
        head.appendChild(el('h4', '', title));
        head.appendChild(button('Add variable', 'ss-btn-small', () => { rows.push({ key: '', raw: '' }); render(); }, 'fa-plus'));
        wrap.appendChild(head);
        const listId = `ss-vars-${variableLayer}`;
        if (!document.getElementById(listId)) {
            const list = el('datalist');
            list.id = listId;
            for (const variable of (state.data.variables || []).filter((entry) => entry.layer === variableLayer)) {
                const option = el('option');
                option.value = variable.key;
                option.label = variable.description || '';
                list.appendChild(option);
            }
            document.body.appendChild(list);
        }
        const base = fromPreset(layer);
        const baseVars = base ? objectOf(variableLayer === 'incoming' ? base.incoming.variables : base.signup.variables) : {};
        if (Object.keys(baseVars).length) wrap.appendChild(presetValues(Object.entries(baseVars).map(([key, value]) => [key, show(value)])));
        // Declared variables not used yet, one tap to add.
        const used = new Set(rows.map((row) => row.key).concat(Object.keys(baseVars)));
        const suggestions = (state.data.variables || []).filter((entry) => entry.layer === variableLayer && !used.has(entry.key));
        rows.forEach((row, index) => {
            const line = el('div', 'ss-kv-row');
            const key = input(row.key, { placeholder: 'key', list: listId, ariaLabel: 'Variable key', className: 'ss-kv-key', onInput: (value) => { row.key = value.trim(); describe(); schedulePlan(layer); } });
            const value = input(row.raw, { placeholder: 'value (JSON or text)', ariaLabel: 'Variable value', onInput: (value) => { row.raw = value; describe(); schedulePlan(layer); } });
            line.appendChild(key);
            line.appendChild(value);
            line.appendChild(iconButton('fa-xmark', 'Remove', () => { rows.splice(index, 1); render(); schedulePlan(layer); }));
            wrap.appendChild(line);
            const note = el('div', 'ss-kv-note');
            wrap.appendChild(note);
            function describe() {
                note.innerHTML = '';
                const k = String(row.key || '').trim();
                if (!k) return;
                const decl = declared(k);
                if (!decl) note.appendChild(chip('undeclared', 'warn'));
                else {
                    if (decl.layer !== variableLayer) note.appendChild(chip(`declared for ${decl.layer}`, 'warn'));
                    note.appendChild(el('span', '', decl.description || ''));
                    if (decl.example !== undefined && !row.raw) note.appendChild(el('span', 'ss-muted', ` e.g. ${show(decl.example)}`));
                }
                if (String(row.raw || '').trim()) {
                    const parsed = parseValue(row.raw);
                    note.appendChild(el('span', 'ss-type', Array.isArray(parsed) ? 'list' : parsed === null ? 'null' : typeof parsed));
                }
            }
            describe();
        });
        if (suggestions.length) {
            const tray = el('div', 'ss-suggest');
            tray.appendChild(el('span', 'ss-muted', 'Declared:'));
            for (const entry of suggestions) {
                const pill = el('button', 'ss-pill', entry.key);
                pill.type = 'button';
                pill.title = entry.description || '';
                pill.addEventListener('click', () => { rows.push({ key: entry.key, raw: entry.example === undefined ? '' : rawOf(entry.example) }); render(); schedulePlan(layer); });
                tray.appendChild(pill);
            }
            wrap.appendChild(tray);
        }
        wrap.appendChild(el('div', 'ss-hint', 'Free keys are allowed (lower case, digits, _ . -); undeclared ones are kept and marked. Values are JSON when they parse (3, true, ["a","b"]), otherwise text.'));
        return wrap;
    }

    function flagValueControl(flag, value, onChange) {
        if (flag && flag.type === 'boolean') {
            const seg = el('div', 'ss-seg');
            for (const [label, v] of [['On', true], ['Off', false]]) {
                const btn = el('button', `ss-seg-btn${value === v ? ' active' : ''}`, label);
                btn.type = 'button';
                btn.addEventListener('click', () => onChange(v));
                seg.appendChild(btn);
            }
            return seg;
        }
        if (flag && flag.type === 'select') {
            return select((flag.options || []).map(([v, label]) => ({ value: v, label })), value, onChange, flag.label);
        }
        if (flag && flag.type === 'multi_select') {
            const chosen = new Set(String(value || '').split(',').map((part) => part.trim()).filter(Boolean));
            const box = el('div', 'ss-multi');
            for (const [v, label] of flag.options || []) {
                const lab = el('label', 'ss-check');
                const check = el('input');
                check.type = 'checkbox';
                check.checked = chosen.has(v);
                check.addEventListener('change', () => { if (check.checked) chosen.add(v); else chosen.delete(v); onChange(Array.from(chosen).join(',')); });
                lab.appendChild(check);
                lab.appendChild(el('span', '', label));
                box.appendChild(lab);
            }
            return box;
        }
        if (flag && flag.type === 'number') return input(value, { type: 'number', ariaLabel: flag.label, onInput: (v) => onChange(v === '' ? 0 : Number(v)) });
        return input(value, { ariaLabel: flag ? flag.label : 'Value', onInput: (v) => onChange(v) });
    }

    function flagsEditor(layer) {
        const d = draft(layer);
        const wrap = el('div', 'ss-editor');
        const head = el('div', 'ss-editor-head');
        head.appendChild(el('h4', '', 'Flags to set'));
        wrap.appendChild(head);
        const base = fromPreset(layer);
        const baseFlags = base ? objectOf(base.signup.app_flags) : {};
        if (Object.keys(baseFlags).length) wrap.appendChild(presetValues(Object.entries(baseFlags).map(([key, value]) => [key, show(value)])));
        for (const [key, value] of Object.entries(d.flags)) {
            const flag = flagByKey(key);
            const row = el('div', 'ss-flag-row');
            const label = el('div', 'ss-flag-label');
            label.appendChild(el('div', 'ss-flag-title', flag ? flag.label : key));
            label.appendChild(el('code', 'ss-flag-key', key));
            row.appendChild(label);
            row.appendChild(flagValueControl(flag, value, (next) => { d.flags[key] = next; if (flag && flag.type === 'boolean') render(); schedulePlan(layer); }));
            row.appendChild(iconButton('fa-xmark', 'Remove', () => { delete d.flags[key]; render(); schedulePlan(layer); }));
            wrap.appendChild(row);
        }
        const search = input(state.flagQuery, { type: 'search', placeholder: 'Search flags to add (name, key, category)…', ariaLabel: 'Search flags', className: 'ss-search', onInput: (value) => { state.flagQuery = value; drawResults(); } });
        wrap.appendChild(search);
        const results = el('div', 'ss-picker');
        wrap.appendChild(results);
        function drawResults() {
            results.innerHTML = '';
            const query = state.flagQuery.trim().toLowerCase();
            if (!query) return;
            const words = query.split(/\s+/);
            const matches = (state.data.flags || []).filter((flag) => !(flag.key in d.flags))
                .filter((flag) => { const hay = `${flag.key} ${flag.label} ${flag.category} ${flag.description}`.toLowerCase(); return words.every((word) => hay.includes(word)); })
                .slice(0, 25);
            if (!matches.length) { results.appendChild(el('div', 'ss-hint', 'No flag matches.')); return; }
            for (const flag of matches) {
                const item = el('button', 'ss-picker-item');
                item.type = 'button';
                const text = el('div', 'ss-picker-text');
                text.appendChild(el('div', 'ss-flag-title', flag.label || flag.key));
                text.appendChild(el('div', 'ss-picker-meta', `${flag.key} · ${flag.category || flag.group || ''} · default ${show(flag.default)}`));
                item.appendChild(text);
                item.appendChild(icon('fa-plus'));
                item.title = flag.description || '';
                item.addEventListener('click', () => {
                    d.flags[flag.key] = flag.type === 'boolean' ? !(flag.default === true) : flag.type === 'select' ? ((flag.options || [])[0] || [''])[0] : flag.default ?? '';
                    state.flagQuery = '';
                    render();
                    schedulePlan(layer);
                });
                results.appendChild(item);
            }
        }
        drawResults();
        return wrap;
    }

    function offersEditor(layer) {
        const d = draft(layer);
        const wrap = el('div', 'ss-editor');
        const head = el('div', 'ss-editor-head');
        head.appendChild(el('h4', '', 'Offered apps'));
        wrap.appendChild(head);
        const toggle = el('label', 'ss-check');
        const check = el('input');
        check.type = 'checkbox';
        check.checked = d.offersOn;
        check.addEventListener('change', () => { d.offersOn = check.checked; render(); schedulePlan(layer); });
        toggle.appendChild(check);
        toggle.appendChild(el('span', '', 'Set the offered apps (left off, the preset\'s or the configuration\'s offers stay)'));
        wrap.appendChild(toggle);
        if (!d.offersOn) return wrap;
        const workflowId = effectiveWorkflow(layer);
        const catalog = state.offers[workflowId];
        if (!catalog) loadOffers(workflowId);
        const known = catalog ? catalog.apps : [];
        const box = el('div', 'ss-multi ss-offers');
        for (const app of known) {
            const lab = el('label', 'ss-check');
            const c = el('input');
            c.type = 'checkbox';
            c.checked = d.offers.includes(app.id);
            c.addEventListener('change', () => { d.offers = c.checked ? d.offers.concat(app.id) : d.offers.filter((id) => id !== app.id); schedulePlan(layer); });
            lab.appendChild(c);
            lab.appendChild(el('span', '', app.title));
            lab.title = app.id;
            box.appendChild(lab);
        }
        if (catalog && catalog.loading) wrap.appendChild(el('div', 'ss-hint', 'Loading apps…'));
        if (catalog && catalog.error) wrap.appendChild(el('div', 'ss-hint', `Could not list the apps (${catalog.error}); type app ids instead.`));
        wrap.appendChild(box);
        const extra = d.offers.filter((id) => !known.some((app) => app.id === id));
        wrap.appendChild(field('Other app ids (comma separated)', input(extra.join(', '), { placeholder: 'portal.photos, …', onChange: (value) => {
            const typed = value.split(',').map((part) => part.trim()).filter(Boolean);
            d.offers = d.offers.filter((id) => known.some((app) => app.id === id)).concat(typed);
            schedulePlan(layer);
        } })));
        return wrap;
    }

    function setupsEditor(layer) {
        const d = draft(layer);
        const wrap = el('div', 'ss-editor');
        const head = el('div', 'ss-editor-head');
        head.appendChild(el('h4', '', 'Setups to mark finished'));
        wrap.appendChild(head);
        const base = fromPreset(layer);
        if (base && base.setup.setups.length) wrap.appendChild(presetValues(base.setup.setups.map((entry) => [entry.experience_id, Object.keys(objectOf(entry.selections)).length ? show(entry.selections) : ''])));
        const search = input(state.setupQuery, { type: 'search', placeholder: 'Filter setups…', ariaLabel: 'Filter setups', className: 'ss-search', onInput: (value) => { state.setupQuery = value; draw(); } });
        wrap.appendChild(search);
        const list = el('div', 'ss-setup-list');
        wrap.appendChild(list);
        function draw() {
            list.innerHTML = '';
            const query = state.setupQuery.trim().toLowerCase();
            const all = (state.data.setups || []).filter((setup) => !query || `${setup.id} ${setup.title}`.toLowerCase().includes(query) || d.setups[setup.id]);
            for (const setup of all) {
                const chosen = d.setups[setup.id];
                const item = el('div', `ss-setup-item${chosen ? ' chosen' : ''}`);
                const lab = el('label', 'ss-check ss-setup-check');
                const check = el('input');
                check.type = 'checkbox';
                check.checked = !!chosen;
                check.addEventListener('change', () => {
                    if (check.checked) d.setups[setup.id] = { raw: '{}' }; else delete d.setups[setup.id];
                    draw();
                    schedulePlan(layer);
                });
                lab.appendChild(check);
                const text = el('span', 'ss-setup-text');
                text.appendChild(el('span', 'ss-setup-title', setup.title));
                text.appendChild(el('code', 'ss-setup-id', setup.tab ? `${setup.id} · ${setup.tab}` : setup.id));
                lab.appendChild(text);
                item.appendChild(lab);
                if (chosen) {
                    const selections = input(chosen.raw, { tag: 'textarea', className: 'ss-code', ariaLabel: `${setup.title} selections`, onInput: (value) => { chosen.raw = value; schedulePlan(layer); } });
                    selections.rows = 2;
                    item.appendChild(field('Selections (JSON, what the person would have chosen)', selections));
                }
                list.appendChild(item);
            }
            if (!all.length) list.appendChild(el('div', 'ss-hint', 'No setup matches.'));
        }
        draw();
        return wrap;
    }

    function syntheticEditor(layer) {
        const d = draft(layer);
        const wrap = el('div', 'ss-editor');
        const head = el('div', 'ss-editor-head');
        head.appendChild(el('h4', '', 'Synthetic data'));
        wrap.appendChild(head);
        if (!state.synthetic) loadSynthetic();
        const categories = syntheticCategories();
        if (state.synthetic && state.synthetic.loading) wrap.appendChild(el('div', 'ss-hint', 'Loading categories…'));
        if (state.synthetic && state.synthetic.error) {
            wrap.appendChild(el('div', 'ss-hint', `The categories could not be listed (${state.synthetic.error}). They are read from the sandbox's development tools, which need a signed-in sandbox organization: launch or open one, then come back.`));
        }
        const base = fromPreset(layer);
        const baseCats = base && base.setup.synthetic ? Object.entries(objectOf(base.setup.synthetic.categories)).filter(([, on]) => on).map(([id]) => id) : [];
        if (baseCats.length) wrap.appendChild(presetValues([[baseCats.join(', '), '']]));
        const box = el('div', 'ss-multi ss-cats');
        for (const category of categories) {
            const lab = el('label', 'ss-check');
            const check = el('input');
            check.type = 'checkbox';
            check.checked = !!d.synthetic[category.id];
            check.addEventListener('change', () => { d.synthetic[category.id] = check.checked; schedulePlan(layer); });
            lab.appendChild(check);
            if (category.icon) lab.appendChild(icon(category.icon));
            lab.appendChild(el('span', '', category.label));
            lab.title = category.description || '';
            box.appendChild(lab);
        }
        wrap.appendChild(box);
        if (categories.length) wrap.appendChild(el('div', 'ss-hint', 'A roofing company’s sample data, made as the owner after setup. Left all off, the preset’s choice stays.'));
        return wrap;
    }

    // ---- Plan --------------------------------------------------------------

    function schedulePlan(layer, delay = 350) {
        clearTimeout(schedulePlan.timers && schedulePlan.timers[layer]);
        schedulePlan.timers = schedulePlan.timers || {};
        schedulePlan.timers[layer] = setTimeout(() => fetchPlan(layer), delay);
    }

    async function fetchPlan(layer) {
        const body = launchBody(layer);
        const key = JSON.stringify(body);
        const entry = state.plans[layer] || (state.plans[layer] = {});
        entry.loading = true;
        entry.key = key;
        renderPlan(layer);
        let baseChanged = false;
        try {
            const presetId = body.preset_id || '';
            // The preset chain alone, so the editors can show what it already holds.
            const [payload, base] = await Promise.all([
                api('/launch/plan', { method: 'POST', body }),
                presetId && entry.baseFor !== presetId ? api('/launch/plan', { method: 'POST', body: { layer, preset_id: presetId } }) : null
            ]);
            if (entry.key !== key) return;
            entry.plan = payload.plan;
            entry.error = '';
            if (base) { entry.base = base.plan; entry.baseFor = presetId; baseChanged = true; }
            if (!presetId && entry.baseFor) { entry.base = null; entry.baseFor = ''; baseChanged = true; }
        } catch (error) {
            if (entry.key !== key) return;
            entry.error = String(error.message || error);
        }
        entry.loading = false;
        if (baseChanged && state.route.tab === 'launch' && shownId() === layer) render();
        else renderPlan(layer);
    }

    function renderPlan(layer) {
        const host = document.getElementById('ss-plan-body');
        if (!host || state.route.tab !== 'launch' || shownId() !== layer) return;
        host.innerHTML = '';
        const entry = state.plans[layer];
        if (!entry || (!entry.plan && entry.loading)) { host.appendChild(el('div', 'ss-hint', 'Working out the plan…')); return; }
        if (entry.error) { host.appendChild(el('div', 'ss-error', entry.error)); }
        const plan = entry.plan;
        if (!plan) return;
        if (entry.loading) host.appendChild(el('div', 'ss-plan-loading', 'Updating…'));
        const rows = el('dl', 'ss-plan');
        const add = (label, value, muted) => {
            const dt = el('dt', '', label);
            const dd = el('dd', muted ? 'ss-muted' : '');
            if (value instanceof Node) dd.appendChild(value); else dd.textContent = value;
            rows.appendChild(dt);
            rows.appendChild(dd);
        };
        add('Launch at', LAUNCH[layer].title);
        add('Chain', plan.chain && plan.chain.length ? plan.chain.join(' → ') : 'no preset', !(plan.chain && plan.chain.length));
        add('Configuration', `${workflowTitle(plan.workflow_id)} (${plan.workflow_id})`);
        const listText = (object) => { const keys = Object.entries(objectOf(object)); return keys.length ? keys.map(([key, value]) => `${key} = ${show(value)}`).join('\n') : 'none'; };
        add('Sources', plan.incoming.sources.length ? plan.incoming.sources.map((source) => source.label ? `${source.id} (${source.label})` : source.id).join(', ') : 'none', !plan.incoming.sources.length);
        add('Incoming variables', listText(plan.incoming.variables), !Object.keys(plan.incoming.variables).length);
        const unused = layer === 'signup';
        add('Signup variables', unused ? 'not used when launching into the signup flow' : listText(plan.signup.variables), unused || !Object.keys(plan.signup.variables).length);
        add('Flags', unused ? 'not used' : listText(plan.signup.app_flags), unused || !Object.keys(plan.signup.app_flags).length);
        if (!unused) add('Offered apps', plan.signup.app_offers ? (plan.signup.app_offers.join(', ') || 'none') : 'the configuration\'s own', !plan.signup.app_offers);
        const setupUnused = layer !== 'configured';
        add('Setups finished', setupUnused ? 'not used' : (plan.setup.setups.map((entry) => entry.experience_id).join(', ') || 'none'), setupUnused || !plan.setup.setups.length);
        if (!setupUnused) {
            const cats = plan.setup.synthetic ? Object.entries(objectOf(plan.setup.synthetic.categories)).filter(([, on]) => on).map(([id]) => id) : [];
            add('Synthetic data', cats.length ? cats.join(', ') : 'none', !cats.length);
            add('Setup actions', plan.setup.steps.length ? plan.setup.steps.map((step) => step.action).join(', ') : 'none', !plan.setup.steps.length);
        }
        for (const dd of rows.querySelectorAll('dd')) dd.classList.add('ss-pre-line');
        host.appendChild(rows);
        const raw = el('details', 'ss-raw');
        raw.appendChild(el('summary', '', 'Request and plan JSON'));
        raw.appendChild(pre({ request: launchBody(layer), plan }));
        host.appendChild(raw);
    }

    // A launched or opened organization goes to a new tab, so the Suite stays where it was (GP-280). The tab is opened
    // on the click itself, before the request, or the browser blocks it as a popup; if it is blocked anyway, this tab
    // goes there as before.
    function pendingTab(message) {
        const tab = window.open('', '_blank');
        if (!tab) return null;
        try {
            tab.document.title = message;
            tab.document.body.style.cssText = 'font: 15px system-ui, sans-serif; color: #555; padding: 32px;';
            tab.document.body.textContent = message;
        } catch (error) { /* still usable */ }
        return tab;
    }

    function sendTab(tab, url) {
        if (tab && !tab.closed) {
            tab.location.href = url;
            tab.focus();
        } else {
            location.assign(url);
        }
    }

    function closeTab(tab) {
        if (tab && !tab.closed) tab.close();
    }

    async function launchNow(layer, btn) {
        const body = launchBody(layer);
        const d = draft(layer);
        const label = d.label.trim();
        if (label) body.label = label;
        if (layer !== 'signup' && state.data && state.data.logo_max_bytes) {
            const organization = {};
            if (d.org.name.trim()) organization.name = d.org.name.trim();
            if (d.org.logo) organization.logo = { filename: d.org.logo.filename, content_type: d.org.logo.content_type, data_base64: d.org.logo.data_base64 };
            if (d.org.logo && d.org.colors) organization.colors = { primary: d.org.colors.primary, secondary: d.org.colors.secondary };
            if (Object.keys(organization).length) body.organization = organization;
        }
        btn.disabled = true;
        btn.classList.add('busy');
        btn.querySelector('span').textContent = 'Launching…';
        const tab = pendingTab('Launching a test organization…');
        try {
            const payload = await api('/launch', { method: 'POST', body });
            const errors = (payload.setup_report || []).filter((entry) => entry && entry.error);
            if (payload.name_suffixed) toast(`That name was taken: launched as “${payload.org_name}”.`);
            else if (errors.length) toast(`Launched; ${errors.length} setup item${errors.length === 1 ? '' : 's'} did not finish (see the instance).`);
            sendTab(tab, payload.redirect || '/portal/');
            // This tab stays on the launch form (GP-280); only the Instances count catches up.
            if (tab) {
                state.views = {};
                state.data = await api('/state').catch(() => state.data);
                renderCounts();
            }
        } catch (error) {
            closeTab(tab);
            throw error;
        } finally {
            btn.disabled = false;
            btn.classList.remove('busy');
            btn.querySelector('span').textContent = `Launch ${LAUNCH[layer].title.toLowerCase()}`;
        }
    }

    // ---- Instances ---------------------------------------------------------

    function layerChip(layer) {
        return chip(LAUNCH[layer] ? LAUNCH[layer].title : layer || 'sandbox', `launch-${layer}`);
    }

    function renderInstancesSide(side, activeId) {
        const head = el('div', 'ss-side-heading');
        head.appendChild(el('span', '', 'Launched organizations'));
        head.appendChild(iconButton('fa-rotate', 'Reload', () => guarded(async () => { state.views = {}; await refreshState(); })));
        side.appendChild(head);
        if (!instances().length) {
            side.appendChild(el('div', 'ss-empty', 'Nothing launched yet.'));
            side.appendChild(button('Launch one', '', () => go('#launch'), 'fa-rocket'));
            return;
        }
        for (const instance of instances()) {
            const suite = objectOf(instance.suite);
            const item = el('div', `ss-item${instance.id === activeId ? ' active' : ''}`);
            item.tabIndex = 0;
            item.setAttribute('role', 'button');
            item.addEventListener('click', () => go(routeHash('instances', instance.id)));
            item.addEventListener('keydown', (event) => { if (event.key === 'Enter') go(routeHash('instances', instance.id)); });
            const top = el('div', 'ss-item-top');
            top.appendChild(el('div', 'ss-item-title', instance.org_name || instance.org_id));
            top.appendChild(el('span', 'ss-item-time', ago(instance.created_at)));
            item.appendChild(top);
            const chips = el('div', 'ss-chip-row');
            chips.appendChild(layerChip(suite.layer));
            if (suite.preset_id) chips.appendChild(chip(suite.preset_id, 'preset'));
            chips.appendChild(instance.signup_closed_at ? chip('signup closed', 'ok') : chip('signup open', 'open'));
            item.appendChild(chips);
            const counts = instance.counts || {};
            const foot = el('div', 'ss-item-foot');
            foot.appendChild(el('div', 'ss-item-meta', `${plural(counts.variables || 0, 'variable')} · ${plural(counts.flags || 0, 'flag change')} · ${plural(counts.setups || 0, 'setup')}`));
            const actions = el('div', 'ss-item-actions');
            actions.appendChild(iconButton('fa-arrow-up-right-from-square', 'Open (sign in as its owner)', () => guarded(() => openInstance(instance))));
            actions.appendChild(iconButton('fa-bookmark', 'Save as preset', () => savePresetModal(instance)));
            actions.appendChild(iconButton('fa-trash', 'Delete', () => deleteModal(instance), 'danger'));
            foot.appendChild(actions);
            item.appendChild(foot);
            side.appendChild(item);
        }
    }

    async function openInstance(instance) {
        const tab = pendingTab(`Opening ${instance.org_name || 'the organization'}…`);
        try {
            const payload = await api(`/instances/${encodeURIComponent(instance.id)}/open`, { method: 'POST', body: {} });
            sendTab(tab, payload.redirect || '/portal/');
        } catch (error) {
            closeTab(tab);
            throw error;
        }
    }

    function deleteModal(instance) {
        openModal((modal) => {
            modal.appendChild(el('h2', '', `Delete ${instance.org_name || instance.org_id}?`));
            modal.appendChild(el('p', '', 'The test organization and its owner login are deleted. Presets saved from it stay.'));
            modalActions(modal, [
                { label: 'Cancel', onClick: closeModal },
                { label: 'Delete', danger: true, onClick: () => guarded(async () => {
                    await api(`/instances/${encodeURIComponent(instance.id)}`, { method: 'DELETE' });
                    closeModal();
                    delete state.views[instance.id];
                    toast('Deleted');
                    await refreshState();
                    if (state.route.id === instance.id) go('#instances');
                }) }
            ]);
        });
    }

    function savePresetModal(instance) {
        const closed = !!instance.signup_closed_at;
        const slug = String(instance.org_name || 'org').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'org';
        const form = { layer: closed ? (objectOf(instance.suite).layer === 'configured' ? 'configured' : 'signup') : 'incoming', id: '', title: '', description: '' };
        form.id = `${slug}-${form.layer}`;
        openModal((modal) => {
            modal.appendChild(el('h2', '', 'Save as preset'));
            modal.appendChild(el('p', 'ss-sub', `What ${instance.org_name || instance.org_id} went through, saved as a preset in the config library.`));
            const layerSelect = select(PRESET_LAYERS.map((layer) => ({ value: layer, label: `${PRESET_LABEL[layer]}${layer === 'incoming' ? ': its incoming dataset' : layer === 'signup' ? ': also signup\'s variables and the flags it changed' : ': also the setups it finished'}` })), form.layer, (value) => {
                if (form.id === `${slug}-${form.layer}`) { form.id = `${slug}-${value}`; idInput.value = form.id; }
                form.layer = value;
            }, 'Layer');
            if (!closed) for (const option of layerSelect.options) if (option.value !== 'incoming') option.disabled = true;
            modal.appendChild(field('Layer', layerSelect, closed ? '' : 'Signup is still open for this organization, so only its incoming dataset can be saved.'));
            const idInput = input(form.id, { placeholder: 'e.g. camera-only-org', onInput: (value) => { form.id = value.trim(); } });
            modal.appendChild(field('Preset id', idInput, '3 to 80 lower case letters, digits, _ or -. A new id: an existing preset is never replaced from here.'));
            modal.appendChild(field('Title', input('', { placeholder: `${instance.org_name} (${form.layer})`, onInput: (value) => { form.title = value; } })));
            modal.appendChild(field('Description', input('', { tag: 'textarea', placeholder: 'Optional', onInput: (value) => { form.description = value; } })));
            const status = el('div', 'ss-modal-status');
            modal.appendChild(status);
            modal.appendChild(el('div', 'ss-hint', `Or with the CLI: ${CLI} put signup_suite_preset <id> preset.json`));
            modalActions(modal, [
                { label: 'Cancel', onClick: closeModal },
                { label: 'Save preset', primary: true, onClick: async () => {
                    status.className = 'ss-modal-status';
                    status.textContent = 'Saving…';
                    try {
                        const payload = await api(`/instances/${encodeURIComponent(instance.id)}/snapshot`, { method: 'POST', csrf: true, body: { layer: form.layer, id: form.id, ...(form.title.trim() ? { title: form.title.trim() } : {}), ...(form.description.trim() ? { description: form.description.trim() } : {}) } });
                        closeModal();
                        toast(`Saved preset ${payload.preset.id}`);
                        await refreshState();
                        go(routeHash('presets', payload.preset.id));
                    } catch (error) {
                        status.className = 'ss-modal-status ss-error';
                        status.textContent = error.status === 401 || error.status === 403
                            ? `Not saved: ${error.message} Saving a preset is a config library write by a library editor. Launching or opening a test organization signs this browser in as its owner, who is not one: sign in to the portal as yourself again, or use the CLI.`
                            : `Not saved: ${error.message}`;
                    }
                } }
            ]);
        });
    }

    async function loadView(id) {
        const entry = state.views[id];
        if (entry && (entry.view || entry.loading)) return;
        state.views[id] = { loading: true };
        try {
            state.views[id] = { view: await api(`/instances/${encodeURIComponent(id)}`) };
        } catch (error) {
            state.views[id] = { error: String(error.message || error) };
        }
        if (state.route.tab === 'instances' && shownId() === id) render();
    }

    // A Fully set up launch writes its demo history after the launch (development/demo-history). While it runs the
    // instance view says how far it is: one line, patched in place, polled every few seconds while the page is seen,
    // stopping once the run is over or the line is gone.
    function demoHistoryNode(id) {
        const node = el('span', 'ss-demo-history');
        node.appendChild(el('span', '', 'Checking…'));
        // Report copies and job photos are the steps a repair retries (development/demo-history repairableFailures).
        const repairable = (h) => ['report', 'complete', 'photos.samples'].reduce((n, k) => n + (Number(h.failures?.[k]?.count) || 0), 0);
        const describe = (h) => h.status === 'running' ? `${h.repair ? 'Retrying failed steps' : 'Building'}… ${h.done}/${h.total || '…'} projects`
            : h.status === 'complete' ? `${h.total} projects${h.seconds ? ` in ${Math.round(h.seconds / 60)} min` : ''}${repairable(h) ? ` (${repairable(h)} report or photo steps failed)` : ''}`
            : h.status === 'failed' ? `Stopped: ${h.error || 'unknown error'} (Resume continues it)` : 'None';
        const tick = async () => {
            if (!node.isConnected && node.dataset.started) return;
            node.dataset.started = '1';
            let history = { status: 'idle' };
            try { history = (await api(`/instances/${encodeURIComponent(id)}/demo-history`)).history || history; } catch (_) { /* keep the last line */ }
            const text = describe(history);
            if (node.firstChild?.textContent !== text) {
                node.replaceChildren(el('span', '', text));
                // A stopped run (a dev release restarts its worker) resumes where it stopped.
                // A finished run whose report copies or photos failed retries just those.
                if (history.status === 'failed' || (history.status === 'complete' && repairable(history))) node.appendChild(button(history.status === 'failed' ? 'Resume' : 'Retry failed steps', '', () => guarded(async () => {
                    await api(`/instances/${encodeURIComponent(id)}/demo-history/resume`, { method: 'POST', body: {} });
                    tick();
                }), 'fa-rotate-right'));
            }
            if (history.status !== 'running') return;
            const next = () => { if (!node.isConnected) return; if (document.hidden) { document.addEventListener('visibilitychange', next, { once: true }); return; } tick(); };
            setTimeout(next, 4000);
        };
        setTimeout(tick, 0);
        return node;
    }

    function renderInstance(main, id) {
        const instance = instances().find((entry) => entry.id === id);
        backBar(main, 'Instances', '#instances');
        if (!instance) { main.appendChild(emptyState('fa-building', 'Not found', 'That instance is not in the list any more.')); return; }
        const suite = objectOf(instance.suite);
        const head = el('div', 'ss-head ss-instance-head');
        const titleRow = el('div', 'ss-head-row');
        const title = el('h2', 'ss-title');
        title.appendChild(icon(LAUNCH[suite.layer] ? LAUNCH[suite.layer].icon : 'fa-building'));
        title.appendChild(el('span', '', instance.org_name || instance.org_id));
        titleRow.appendChild(title);
        const actions = el('div', 'ss-head-actions');
        actions.appendChild(button('Open', 'sbx-btn-primary', () => guarded(() => openInstance(instance)), 'fa-arrow-up-right-from-square'));
        actions.appendChild(button('Save as preset', '', () => savePresetModal(instance), 'fa-bookmark'));
        actions.appendChild(button('Delete', 'ss-btn-danger', () => deleteModal(instance), 'fa-trash'));
        titleRow.appendChild(actions);
        head.appendChild(titleRow);
        const chips = el('div', 'ss-chip-row');
        chips.appendChild(layerChip(suite.layer));
        chips.appendChild(instance.signup_closed_at ? chip('signup closed', 'ok') : chip('signup open', 'open'));
        head.appendChild(chips);
        const facts = el('dl', 'ss-facts');
        const fact = (label, value) => { if (value === '' || value == null) return; facts.appendChild(el('dt', '', label)); const dd = el('dd'); if (value instanceof Node) dd.appendChild(value); else dd.textContent = value; facts.appendChild(dd); };
        fact('Launched', when(suite.launched_at || instance.created_at));
        if (suite.preset_id) fact('Preset', chainNode(suite.preset_id)); else fact('Preset', 'none');
        fact('Configuration', `${workflowTitle(instance.workflow_id)} (${instance.workflow_id})`);
        fact('Organization', instance.org_id);
        if (suite.layer === 'configured') fact('Demo history', demoHistoryNode(instance.id));
        head.appendChild(facts);
        main.appendChild(head);

        const entry = state.views[id];
        if (!entry || entry.loading) { if (!entry) loadView(id); main.appendChild(el('div', 'ss-hint', 'Loading the journey…')); return; }
        if (entry.error) { main.appendChild(el('div', 'ss-error', entry.error)); return; }
        main.appendChild(timeline(entry.view, instance));
    }

    // ---- Timeline ----------------------------------------------------------

    function section(title, iconName, at, open, countText) {
        const root = el('details', 'ss-tl-section');
        root.open = open;
        const summary = el('summary', 'ss-tl-summary');
        const left = el('span', 'ss-tl-heading');
        left.appendChild(icon(iconName));
        left.appendChild(el('span', '', title));
        if (countText) left.appendChild(el('span', 'ss-tl-count', countText));
        summary.appendChild(left);
        if (at) summary.appendChild(timeNode(at));
        summary.appendChild(icon('fa-chevron-down ss-tl-caret'));
        root.appendChild(summary);
        const body = el('div', 'ss-tl-body');
        root.appendChild(body);
        return { root, body };
    }

    function eventRow(at, iconName, main, detail, extra) {
        const row = el('div', 'ss-ev');
        row.appendChild(timeNode(at));
        const dot = el('span', 'ss-ev-dot');
        dot.appendChild(icon(iconName));
        row.appendChild(dot);
        const text = el('div', 'ss-ev-text');
        const line = el('div', 'ss-ev-main');
        if (main instanceof Node) line.appendChild(main); else line.textContent = main;
        if (extra) for (const node of extra) line.appendChild(node);
        text.appendChild(line);
        if (detail) text.appendChild(detail instanceof Node ? detail : el('div', 'ss-ev-detail', detail));
        row.appendChild(text);
        return row;
    }

    function varNode(key, value, previous, isDeclared) {
        const node = el('span', 'ss-var');
        node.appendChild(el('code', 'ss-key', key));
        if (previous !== undefined && previous !== null) {
            node.appendChild(el('span', 'ss-old', show(previous)));
            node.appendChild(el('span', 'ss-arrow', '→'));
        } else node.appendChild(el('span', 'ss-eq', '='));
        node.appendChild(el('span', 'ss-new', value === null ? 'removed' : show(value)));
        if (!isDeclared) node.appendChild(chip('undeclared', 'warn'));
        return node;
    }

    function flagNode(key, value, previous) {
        const node = el('span', 'ss-var');
        const flag = flagByKey(key);
        const keyNode = el('code', 'ss-key', key);
        if (flag) keyNode.title = flag.label;
        node.appendChild(keyNode);
        node.appendChild(el('span', 'ss-old', show(previous === null ? undefined : previous)));
        node.appendChild(el('span', 'ss-arrow', '→'));
        node.appendChild(el('span', 'ss-new', value === null ? 'unset' : show(value)));
        return node;
    }

    function kvTable(object, options = {}) {
        const entries = Object.entries(objectOf(object));
        if (!entries.length) return el('div', 'ss-muted', options.empty || 'none');
        const table = el('div', 'ss-kv');
        for (const [key, value] of entries.sort(([a], [b]) => a.localeCompare(b))) {
            const row = el('div', 'ss-kv-line');
            const k = el('code', 'ss-key', key);
            row.appendChild(k);
            row.appendChild(el('span', 'ss-new', show(value)));
            if (options.declared && !options.declared.has(key)) row.appendChild(chip('undeclared', 'warn'));
            table.appendChild(row);
        }
        return table;
    }

    function collapsible(title, content, open) {
        const node = el('details', 'ss-sub-details');
        node.open = !!open;
        node.appendChild(el('summary', '', title));
        node.appendChild(content);
        return node;
    }

    function timeline(view, instance) {
        const wrap = el('div', 'ss-timeline');
        const journey = view.journey;
        const events = (view.events || []).slice().sort((a, b) => String(a.at).localeCompare(String(b.at)));
        const known = new Set(((view.declared || []).map((variable) => variable.key)).concat(Array.from(declaredKeys())));
        if (!journey) {
            wrap.appendChild(el('div', 'ss-empty', 'Nothing was recorded for this organization.'));
            return wrap;
        }
        const startedAt = journey.signup_started_at;
        const closedAt = journey.signup_closed_at;
        const startEvent = events.filter((event) => event.type === 'signup.started').pop();
        const before = (event) => startedAt && String(event.at) < String((startEvent && startEvent.at) || startedAt);
        // The closed event is stamped a moment after signup_closed_at; it belongs to signup either way.
        const closeEvent = events.find((event) => event.type === 'signup.closed');
        const closeAt = closeEvent ? String(closeEvent.at) : closedAt;
        const afterClose = (event) => closeAt && event.type !== 'signup.closed' && String(event.at) > closeAt;

        // Organization created
        const created = events.filter((event) => event.type === 'organization.created');
        const early = events.filter((event) => event.type === 'flag.changed' && before(event));
        const org = section('Organization created', 'fa-building', created[0] ? created[0].at : journey.created_at, false, early.length ? plural(early.length, 'flag change') : '');
        for (const event of created) {
            const value = objectOf(event.value);
            const detail = el('div');
            detail.appendChild(collapsible(`Starting flags (${Object.keys(objectOf(value.flags)).length})`, kvTable(value.flags)));
            if (Array.isArray(value.app_offers) && value.app_offers.length) detail.appendChild(el('div', 'ss-ev-detail', `Offered apps: ${value.app_offers.join(', ')}`));
            org.body.appendChild(eventRow(event.at, 'fa-seedling', `Created (${value.origin || journey.origin || 'unknown'})`, detail));
        }
        for (const event of early) org.body.appendChild(eventRow(event.at, 'fa-toggle-on', flagNode(event.key, event.value, event.previous), null, [chip(sourceText(event.source), 'source')]));
        if (!created.length && !early.length) org.body.appendChild(el('div', 'ss-muted', 'Not recorded (made before the journey record existed).'));
        wrap.appendChild(org.root);

        // Incoming
        const incoming = objectOf(journey.incoming);
        const undeclaredIncoming = (view.undeclared && view.undeclared.incoming) || [];
        const inc = section('Incoming dataset', 'fa-arrow-right-to-bracket', startedAt, true, undeclaredIncoming.length ? `${undeclaredIncoming.length} undeclared` : '');
        const sources = Array.isArray(incoming.sources) ? incoming.sources : [];
        inc.body.appendChild(el('div', 'ss-label', 'Sources'));
        inc.body.appendChild(sources.length ? el('div', '', sources.map((source) => source.label ? `${source.id} (${source.label})` : source.id).join(', ')) : el('div', 'ss-muted', 'none'));
        inc.body.appendChild(el('div', 'ss-label', 'Variables'));
        inc.body.appendChild(kvTable(incoming.variables, { declared: known }));
        wrap.appendChild(inc.root);

        // Signup
        const signupEvents = events.filter((event) => !before(event) && !afterClose(event) && event.type !== 'organization.created');
        const flagsInSignup = signupEvents.filter((event) => event.type === 'flag.changed').length;
        const varsInSignup = signupEvents.filter((event) => event.type === 'variable.set').length;
        const sign = section('Signup', 'fa-user-plus', startedAt, true, `${plural(varsInSignup, 'variable')} · ${plural(flagsInSignup, 'flag change')}`);
        for (const event of signupEvents) {
            if (event.type === 'signup.started') {
                const value = objectOf(event.value);
                sign.body.appendChild(eventRow(event.at, 'fa-play', 'Signup started', collapsible(`Flags at the start (${Object.keys(objectOf(objectOf(value.flags).stored)).length})`, kvTable(objectOf(value.flags).stored)), [chip(sourceText(event.source), 'source')]));
            } else if (event.type === 'variable.set') {
                sign.body.appendChild(eventRow(event.at, 'fa-pen', varNode(event.key, event.value, event.previous, known.has(event.key)), null, [chip(sourceText(event.source), 'source')]));
            } else if (event.type === 'flag.changed') {
                sign.body.appendChild(eventRow(event.at, 'fa-toggle-on', flagNode(event.key, event.value, event.previous), null, [chip(sourceText(event.source), 'source')]));
            } else if (event.type === 'signup.closed') {
                sign.body.appendChild(eventRow(event.at, 'fa-flag-checkered', `Signup closed (${event.key || 'closed'})`, closeSnapshot(journey, known), [chip(sourceText(event.source), 'source')]));
            }
        }
        if (!closedAt) sign.body.appendChild(el('div', 'ss-open-note', 'Signup is still open: the person is in the signup flow, or never finished it.'));
        wrap.appendChild(sign.root);

        // Configuration (after signup closed)
        if (closedAt) {
            const later = events.filter((event) => afterClose(event));
            const conf = section('After signup', 'fa-sliders', later[0] ? later[0].at : '', true, plural(later.length, 'change'));
            for (const event of later) {
                if (event.type === 'flag.changed') conf.body.appendChild(eventRow(event.at, 'fa-toggle-on', flagNode(event.key, event.value, event.previous), null, [chip(sourceText(event.source), 'source')]));
                else if (event.type === 'variable.set') conf.body.appendChild(eventRow(event.at, 'fa-pen', varNode(event.key, event.value, event.previous, known.has(event.key)), null, [chip(sourceText(event.source), 'source')]));
            }
            if (!later.length) conf.body.appendChild(el('div', 'ss-muted', 'No flag changed after signup closed.'));
            wrap.appendChild(conf.root);
        }

        // Setups
        const setups = (view.setups || []).slice().sort((a, b) => String(a.started_at || a.finished_at).localeCompare(String(b.started_at || b.finished_at)));
        const finished = setups.filter((setup) => setup.status === 'completed').length;
        const setupSection = section('Setups', 'fa-list-check', '', true, `${finished} finished of ${setups.length}`);
        for (const setup of setups) {
            const definition = setupById(setup.experience_id);
            const label = el('span', 'ss-var');
            label.appendChild(el('span', '', definition ? definition.title : setup.experience_id));
            label.appendChild(chip(setup.status, setup.status === 'completed' ? 'ok' : setup.status === 'dismissed' || setup.status === 'skipped' ? 'muted' : 'open'));
            const detail = el('div', 'ss-ev-detail');
            const bits = [setup.experience_id];
            if (setup.subject_id) bits.push(`subject ${setup.subject_id}`);
            if (setup.variant_id) bits.push(`variant ${setup.variant_id}`);
            if (setup.step_id && setup.status !== 'completed') bits.push(`at step ${setup.step_id}`);
            if (setup.finished_at) bits.push(`finished ${when(setup.finished_at)}${setup.finished_by ? ` by ${setup.finished_by}` : ''}`);
            detail.appendChild(el('div', '', bits.join(' · ')));
            if (Object.keys(objectOf(setup.data)).length) detail.appendChild(collapsible('Selections', pre(setup.data)));
            setupSection.body.appendChild(eventRow(setup.started_at || setup.finished_at, setup.status === 'completed' ? 'fa-circle-check' : 'fa-hourglass-half', label, detail));
        }
        const report = Array.isArray(objectOf(instance.suite).setup_report) ? objectOf(instance.suite).setup_report : [];
        const failures = report.filter((entry) => entry && entry.error);
        for (const failure of failures) setupSection.body.appendChild(el('div', 'ss-error', `${failure.setup || failure.step || 'synthetic data'}: ${failure.error || (failure.synthetic && failure.synthetic.error)}`));
        if (!setups.length) setupSection.body.appendChild(el('div', 'ss-muted', 'No setup started yet.'));
        if (report.length) setupSection.body.appendChild(collapsible('Launch setup report', pre(report)));
        wrap.appendChild(setupSection.root);

        // Flags now against the closed snapshot
        wrap.appendChild(flagsNow(view, journey));
        return wrap;
    }

    function closeSnapshot(journey, known) {
        const close = objectOf(journey.close_state);
        const node = el('div', 'ss-snapshot');
        node.appendChild(collapsible(`Variables (${Object.keys(objectOf(close.variables)).length})`, kvTable(close.variables, { declared: known }), true));
        node.appendChild(collapsible(`Stored flags (${Object.keys(objectOf(close.stored)).length})`, kvTable(close.stored)));
        if (Object.keys(objectOf(close.overrides)).length) node.appendChild(collapsible(`Console overrides (${Object.keys(objectOf(close.overrides)).length})`, kvTable(close.overrides)));
        node.appendChild(collapsible(`Effective flags (${Object.keys(objectOf(close.effective)).length})`, kvTable(close.effective)));
        if (Array.isArray(close.app_offers)) node.appendChild(el('div', 'ss-ev-detail', `Offered apps: ${close.app_offers.join(', ') || 'none'}`));
        return node;
    }

    function diff(before, after) {
        const a = objectOf(before);
        const b = objectOf(after);
        const changes = [];
        for (const key of new Set(Object.keys(a).concat(Object.keys(b)))) {
            if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) changes.push({ key, before: a[key], after: b[key] });
        }
        return changes.sort((x, y) => x.key.localeCompare(y.key));
    }

    function flagsNow(view, journey) {
        const now = objectOf(view.current && view.current.flags);
        const closed = !!journey.signup_closed_at;
        const base = objectOf(closed ? journey.close_state : journey.start_state);
        const stored = diff(base.stored, now.stored);
        const effective = diff(base.effective, now.effective);
        const overrides = diff(base.overrides, now.overrides);
        const total = stored.length + overrides.length;
        const sec = section(`Flags now vs ${closed ? 'signup close' : 'signup start'}`, 'fa-code-compare', '', true, total ? `${total} changed` : 'unchanged');
        const block = (title, changes, open, size) => {
            const list = el('div', 'ss-kv');
            for (const change of changes) {
                const row = el('div', 'ss-kv-line');
                row.appendChild(flagNode(change.key, change.after === undefined ? null : change.after, change.before === undefined ? null : change.before));
                list.appendChild(row);
            }
            if (!changes.length) list.appendChild(el('div', 'ss-muted', 'No difference.'));
            sec.body.appendChild(collapsible(`${title}: ${plural(changes.length, 'change')} of ${size}`, list, open));
        };
        const keys = (a, b) => new Set(Object.keys(objectOf(a)).concat(Object.keys(objectOf(b)))).size;
        block('Stored flags', stored, true, keys(base.stored, now.stored));
        if (overrides.length) block('Console overrides', overrides, true, keys(base.overrides, now.overrides));
        block('Effective flags', effective, false, keys(base.effective, now.effective));
        if (view.current && view.current.onboarding_completed !== undefined) sec.body.appendChild(el('div', 'ss-ev-detail', `Onboarding wizard ${view.current.onboarding_completed ? 'finished' : 'not finished'}.`));
        return sec.root;
    }

    // ---- Presets -----------------------------------------------------------

    function renderPresetsSide(side, activeId) {
        const head = el('div', 'ss-side-heading');
        head.appendChild(el('span', '', 'Presets'));
        head.appendChild(iconButton('fa-rotate', 'Reload', () => guarded(refreshState)));
        side.appendChild(head);
        if (!presets().length) {
            side.appendChild(el('div', 'ss-empty', presetHelpText()));
            return;
        }
        for (const layer of PRESET_LAYERS) {
            const group = presets().filter((preset) => preset.data && preset.data.layer === layer);
            if (!group.length) continue;
            side.appendChild(el('div', 'ss-group-label', `${PRESET_LABEL[layer]} · launches ${LAUNCH[LAUNCH_FOR_PRESET[layer]].title.toLowerCase()}`));
            for (const preset of group) {
                const item = el('div', `ss-item${preset.id === activeId ? ' active' : ''}`);
                item.tabIndex = 0;
                item.setAttribute('role', 'button');
                item.addEventListener('click', () => go(routeHash('presets', preset.id)));
                item.addEventListener('keydown', (event) => { if (event.key === 'Enter') go(routeHash('presets', preset.id)); });
                item.appendChild(el('div', 'ss-item-title', preset.data.title || preset.id));
                const chain = presetChain(preset.id);
                item.appendChild(el('div', 'ss-item-meta', chain.length > 1 ? `${preset.id} ← ${chain.slice(1).join(' ← ')}` : preset.id));
                side.appendChild(item);
            }
        }
    }

    function renderPreset(main, id) {
        backBar(main, 'Presets', '#presets');
        const preset = presetById(id);
        if (!preset) { main.appendChild(emptyState('fa-bookmark', 'Not found', `There is no preset ${id}.`)); return; }
        const data = preset.data || {};
        const head = el('div', 'ss-head');
        const row = el('div', 'ss-head-row');
        const title = el('h2', 'ss-title');
        title.appendChild(icon('fa-bookmark'));
        title.appendChild(el('span', '', data.title || preset.id));
        row.appendChild(title);
        const actions = el('div', 'ss-head-actions');
        const launchLayer = LAUNCH_FOR_PRESET[data.layer] || 'signup';
        actions.appendChild(button(`Launch ${LAUNCH[launchLayer].title.toLowerCase()}`, 'sbx-btn-primary', () => {
            draft(launchLayer).preset_id = preset.id;
            delete state.plans[launchLayer];
            go(`#launch/${launchLayer}`);
        }, 'fa-rocket'));
        row.appendChild(actions);
        head.appendChild(row);
        const chips = el('div', 'ss-chip-row');
        chips.appendChild(chip(data.layer, `layer-${data.layer}`));
        for (const tag of data.tags || []) chips.appendChild(chip(tag));
        head.appendChild(chips);
        if (data.description) head.appendChild(el('p', 'ss-sub', data.description));
        const facts = el('dl', 'ss-facts');
        const fact = (label, value) => { facts.appendChild(el('dt', '', label)); const dd = el('dd'); if (value instanceof Node) dd.appendChild(value); else dd.textContent = value; facts.appendChild(dd); };
        fact('Id', preset.id);
        fact('Based on', data.based_on ? chainNode(preset.id) : 'nothing');
        fact('Configuration', `${workflowTitle(data.workflow_id)} (${data.workflow_id})`);
        fact('Revision', `${preset.revision}${preset.updated_at ? ` · ${when(preset.updated_at)}` : ''}${preset.updated_by ? ` · ${typeof preset.updated_by === 'object' ? preset.updated_by.id : preset.updated_by}` : ''}`);
        head.appendChild(facts);
        main.appendChild(head);

        const known = declaredKeys();
        const own = card('This preset’s own data', 'fa-layer-group', data.based_on ? `Laid over ${data.based_on}. The plan when launching shows the whole chain resolved.` : '');
        const incoming = objectOf(data.incoming);
        own.body.appendChild(el('div', 'ss-label', 'Incoming sources'));
        own.body.appendChild(el('div', '', (incoming.sources || []).map((source) => source.label ? `${source.id} (${source.label})` : source.id).join(', ') || '—'));
        own.body.appendChild(el('div', 'ss-label', 'Incoming variables'));
        own.body.appendChild(kvTable(incoming.variables, { declared: known }));
        if (data.signup) {
            own.body.appendChild(el('div', 'ss-label', 'Signup variables'));
            own.body.appendChild(kvTable(data.signup.variables, { declared: known }));
            own.body.appendChild(el('div', 'ss-label', 'Flags'));
            own.body.appendChild(kvTable(data.signup.app_flags));
            if (data.signup.app_offers) { own.body.appendChild(el('div', 'ss-label', 'Offered apps')); own.body.appendChild(el('div', '', data.signup.app_offers.join(', ') || 'none')); }
        }
        if (data.setup) {
            own.body.appendChild(el('div', 'ss-label', 'Setups finished'));
            own.body.appendChild(el('div', '', (data.setup.setups || []).map((entry) => entry.experience_id).join(', ') || 'none'));
            if (data.setup.synthetic) { own.body.appendChild(el('div', 'ss-label', 'Synthetic data')); own.body.appendChild(el('div', '', Object.entries(objectOf(data.setup.synthetic.categories)).filter(([, on]) => on).map(([key]) => key).join(', ') || 'none')); }
            if ((data.setup.steps || []).length) { own.body.appendChild(el('div', 'ss-label', 'Setup actions')); own.body.appendChild(el('div', '', data.setup.steps.map((step) => step.action).join(', '))); }
        }
        own.body.appendChild(collapsible('JSON', pre(data)));
        main.appendChild(own.root);

        const cli = card('Edit with the CLI', 'fa-terminal', 'Presets are config library entries (kind signup_suite_preset); edit them as data, live on dev at once.');
        cli.body.appendChild(el('pre', 'ss-json', [
            `${CLI} get signup_suite_preset ${preset.id} --out preset.json`,
            `${CLI} put signup_suite_preset ${preset.id} preset.json --note "…"`,
            `${CLI} history signup_suite_preset ${preset.id}`
        ].join('\n')));
        main.appendChild(cli.root);
    }

    // ---- Help --------------------------------------------------------------

    function helpModal() {
        openModal((modal) => {
            modal.appendChild(el('h2', '', 'Signup Suite'));
            const text = [
                'Launch a test organization at any layer of the signup funnel and read back what happened at each layer: the incoming dataset, each variable signup set, each flag change with its source, the state when signup closed, and the setups.',
                'Into the signup flow: starts signup with an incoming preset (“came from ad X”); you walk the signup pages. As a new org: also lays on a signup preset’s variables, flags and offered apps and closes signup. Fully set up: also finishes setups and makes sample data.',
                `Presets are config library entries, one layer each, and can be based on another preset so a variant holds only its difference. Save one from an instance (Save as preset, needs a config library editor), or with the CLI: ${CLI} put signup_suite_preset <id> preset.json.`,
                'Launching or opening an organization signs this browser in as its owner. The Suite itself stays open through the admin login. More: docs/architecture/signup-journey.md.'
            ];
            for (const paragraph of text) modal.appendChild(el('p', 'ss-help-p', paragraph));
            modalActions(modal, [{ label: 'Close', primary: true, onClick: closeModal }]);
        });
    }

    // ---- Boot --------------------------------------------------------------

    document.getElementById('ss-tabs').addEventListener('click', (event) => {
        const tab = event.target.closest('.ss-tab');
        if (tab) go(`#${tab.dataset.tab}`);
    });
    document.getElementById('ss-help-btn').addEventListener('click', helpModal);
    document.getElementById('sbx-modal-backdrop').addEventListener('click', (event) => { if (event.target.id === 'sbx-modal-backdrop') closeModal(); });
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !document.getElementById('sbx-modal-backdrop').hidden) closeModal(); });
    window.addEventListener('hashchange', () => { state.route = parseRoute(); render(); window.scrollTo(0, 0); });
    PHONE.addEventListener('change', render);
    state.route = parseRoute();
    render();
    loadState();
})();
