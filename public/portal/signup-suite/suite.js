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
        offers: {},
        // The launch page's own view state, kept across redraws: the plan details and Advanced open or not, and
        // whether a Fully set up launch opens its tab only when the sample data is ready (remembered).
        ui: { details: false, advanced: false, wait: (() => { try { return localStorage.getItem('ss_wait_until_ready') === '1'; } catch (_) { return false; } })() },
        launched: null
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
        if (tab === 'launch') return 'configured';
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
        document.body.classList.toggle('ss-on-launch', state.route.tab === 'launch');
        if (!state.data) {
            const note = el('div', 'ss-empty', state.loadError ? `The Signup Suite could not load: ${state.loadError}` : 'Loading…');
            main.appendChild(note);
            document.body.classList.add('ss-detail');
            return;
        }
        const id = shownId();
        document.body.classList.toggle('ss-detail', !!id && state.route.tab !== 'launch');
        if (state.route.tab === 'launch') { renderLaunchSide(side); renderLaunch(main, id || 'configured'); }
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

    // The Launch tab's rail: what was launched lately, with a Fully set up launch's sample data progress, so it is
    // plain which organizations are ready to use. The three launch kinds are a switch above the form.
    function renderLaunchSide(side) {
        if (state.data && state.data.masters) side.appendChild(masterCard(state.data.masters));
        const head = el('div', 'ss-side-heading');
        head.appendChild(el('span', '', 'Recent launches'));
        if (instances().length) head.appendChild(button('All', 'ss-link-btn', () => go('#instances')));
        side.appendChild(head);
        const recent = instances().slice(0, 12);
        if (!recent.length) { side.appendChild(el('div', 'ss-empty ss-rail-empty', 'Nothing launched yet. What you launch shows here, with its sample data progress.')); return; }
        for (const instance of recent) side.appendChild(recentItem(instance));
    }

    // The master demo companies (v1/signup-suite/master.ts): each Fully set up default is built once (about an hour),
    // rebuilt overnight or when the generator changes, and every launch that matches copies it in about a minute. The
    // card says which master each launch copies, which is building, and what the last sweep did, with Rebuild.
    function masterCard(masters) {
        const root = el('section', 'ss-master');
        const head = el('div', 'ss-master-head');
        head.appendChild(icon('fa-clone'));
        head.appendChild(el('strong', '', 'Master companies'));
        root.appendChild(head);
        if (!masters.copies) root.appendChild(el('div', 'ss-hint', 'Copies need PostgreSQL: every launch here builds live.'));
        for (const target of masters.targets || []) {
            const row = el('div', 'ss-master-row');
            row.appendChild(el('div', 'ss-master-label', target.label));
            const parts = [];
            if (target.master) parts.push(`built ${atTime(target.master.finished_at || target.master.built_at)}${target.master.current ? '' : ' (older generator)'}`);
            else parts.push('none yet');
            if (target.building) parts.push(target.building.stopped ? `stopped at ${target.building.done}/${target.building.total} by a release, resumes by itself` : target.building.total ? `building ${target.building.done}/${target.building.total}` : 'building (setting up)');
            row.appendChild(el('div', `ss-master-count${target.master ? ' ok' : ''}`, parts.join(' · ')));
            for (const failed of (target.failed || []).slice(0, 1)) row.appendChild(el('div', 'ss-hint', `Last build failed: ${failed.error || 'see the instance'}`));
            root.appendChild(row);
        }
        if (!(masters.targets || []).length) root.appendChild(el('div', 'ss-hint', 'No default Fully set up preset to keep a master of.'));
        const foot = el('div', 'ss-master-foot');
        const sweep = masters.last_sweep;
        foot.appendChild(el('span', 'ss-hint', sweep ? `Last check ${atTime(sweep.at)}: ${sweep.result}` : 'Rebuilt overnight and when the generator changes; copies keep the last good one meanwhile.'));
        foot.appendChild(button('Rebuild', 'ss-link-btn', () => guarded(async () => {
            const answer = await api('/master/rebuild', { method: 'POST', body: {} });
            state.data.masters = answer.masters;
            toast(answer.masters.last_sweep ? answer.masters.last_sweep.result : 'Rebuild asked.');
            render();
        })));
        root.appendChild(foot);
        watchMasters();
        return root;
    }

    function atTime(iso) {
        const t = Date.parse(iso || '');
        return isFinite(t) ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'at an unknown time';
    }

    // While a master builds, the card is read again every 60 s while this page is seen, and patched alone.
    let masterTimer = 0;
    function watchMasters() {
        const masters = state.data && state.data.masters;
        const busy = masters && (masters.targets || []).some((target) => target.building);
        if (!busy || masterTimer) return;
        const next = () => {
            if (document.hidden) { document.addEventListener('visibilitychange', next, { once: true }); return; }
            api('/master').then((answer) => {
                masterTimer = 0;
                const before = JSON.stringify(state.data.masters);
                state.data.masters = answer.masters;
                const node = document.querySelector('.ss-master');
                if (node && before !== JSON.stringify(answer.masters)) node.replaceWith(masterCard(answer.masters));
                else watchMasters();
            }, () => { masterTimer = 0; });
        };
        masterTimer = setTimeout(next, 60000);
    }

    function recentItem(instance) {
        const suite = objectOf(instance.suite);
        const item = el('div', 'ss-recent');
        item.tabIndex = 0;
        item.setAttribute('role', 'button');
        item.title = 'Open its journey';
        item.addEventListener('click', () => go(routeHash('instances', instance.id)));
        item.addEventListener('keydown', (event) => { if (event.key === 'Enter') go(routeHash('instances', instance.id)); });
        const top = el('div', 'ss-recent-top');
        const name = el('div', 'ss-recent-name');
        name.appendChild(icon(LAUNCH[suite.layer] ? LAUNCH[suite.layer].icon : 'fa-building'));
        name.appendChild(el('span', '', instance.org_name || instance.org_id));
        top.appendChild(name);
        const open = iconButton('fa-arrow-up-right-from-square', 'Open (sign in as its owner)', () => guarded(() => openInstance(instance)));
        open.addEventListener('click', (event) => event.stopPropagation());
        top.appendChild(open);
        item.appendChild(top);
        const meta = el('div', 'ss-recent-meta');
        meta.appendChild(el('span', '', `${LAUNCH[suite.layer] ? LAUNCH[suite.layer].title : 'Sandbox'} · ${ago(instance.created_at)}`));
        item.appendChild(meta);
        if (showsHistory(instance)) item.appendChild(historyNode(instance.id, { compact: true }));
        return item;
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
        const wrap = el('div', 'ss-panel-body');
        const profiles = companyProfiles();
        const profile = effectiveProfile(layer);
        const profileSelect = select(profiles.map((entry) => ({ value: entry.id, label: entry.label })), profile.id,
            (value) => { d.profile = value; schedulePlan(layer); render(); }, 'Company profile');
        profileSelect.id = 'ss-profile';
        wrap.appendChild(ssField('Company profile', profileSelect, 'ss-profile'));
        if (profile.description) wrap.appendChild(el('div', 'ss-hint ss-clamp', profile.description));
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
            btn.title = on ? `${trade.label} jobs are made. Click to leave them out.` : `${trade.label} is off: its jobs are left out. Click to turn it on.`;
            btn.appendChild(icon(on ? 'fa-check' : (trade.icon || 'fa-plus')));
            btn.appendChild(el('span', '', trade.label));
            btn.addEventListener('click', () => { d.trades[trade.id] = !on; schedulePlan(layer); render(); });
            box.appendChild(btn);
        }
        const tradesField = el('div', 'ss-field');
        tradesField.appendChild(el('div', 'ss-field-label', 'Trades'));
        tradesField.appendChild(box);
        wrap.appendChild(tradesField);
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

    // What a logo file is: its own type, or (some files come with none) its extension.
    function logoType(file) {
        const named = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml' };
        if (/^image\/(png|jpeg|webp|gif|svg\+xml)$/.test(file.type || '')) return file.type;
        const ext = String(file.name || '').toLowerCase().split('.').pop();
        return named[ext] || '';
    }

    async function takeLogo(layer, file) {
        const d = draft(layer);
        const max = (state.data && state.data.logo_max_bytes) || 4 * 1024 * 1024;
        d.org.error = '';
        if (!file) return;
        const type = logoType(file);
        if (!type) { d.org.error = 'Choose a PNG, JPEG, WebP, GIF or SVG image.'; render(); return; }
        if (file.size > max) { d.org.error = `A logo is at most ${Math.round(max / 1048576)} MB.`; render(); return; }
        d.org.reading = true;
        render();
        try {
            const [data, colors] = await Promise.all([readFileBase64(file), loadLogoColors().then((reader) => reader.fromFile(file)).catch(() => null)]);
            if (d.org.logo && d.org.logo.url) URL.revokeObjectURL(d.org.logo.url);
            d.org.logo = { filename: file.name || 'logo', content_type: type, data_base64: data, url: URL.createObjectURL(file) };
            d.org.colors = colors;
        } catch (error) {
            d.org.error = String(error.message || error);
        } finally {
            d.org.reading = false;
            render();
        }
    }

    // A field with its own label (the sandbox's .sbx-field styles every label inside it, which broke the logo box).
    function ssField(label, control, forId) {
        const wrap = el('div', 'ss-field');
        const lab = el('label', 'ss-field-label', label);
        if (forId) lab.htmlFor = forId;
        wrap.appendChild(lab);
        wrap.appendChild(control);
        return wrap;
    }

    function organizationEditor(layer) {
        const d = draft(layer);
        const wrap = el('div', 'ss-panel-body');
        const name = input(d.org.name, { placeholder: 'Leave empty for a random test name', ariaLabel: 'Organization name', className: 'ss-input', onInput: (value) => { d.org.name = value; } });
        name.id = 'ss-org-name';
        name.maxLength = 120;
        wrap.appendChild(ssField('Name', name, 'ss-org-name'));
        // The logo: a button that opens the file picker, and a drop target. Never a label around the input.
        const file = el('input');
        file.type = 'file';
        file.accept = 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.png,.jpg,.jpeg,.webp,.gif,.svg';
        file.hidden = true;
        file.addEventListener('change', () => { const chosen = file.files && file.files[0]; file.value = ''; takeLogo(layer, chosen); });
        const row = el('div', 'ss-logo-row');
        const pick = el('button', `ss-logo-pick${d.org.logo ? ' has-logo' : ''}${d.org.reading ? ' busy' : ''}`);
        pick.type = 'button';
        pick.setAttribute('aria-label', d.org.logo ? 'Change the logo' : 'Upload a logo');
        pick.title = d.org.logo ? 'Change the logo (or drop an image here)' : 'Upload a logo (or drop an image here)';
        if (d.org.logo) {
            const img = el('img');
            img.src = d.org.logo.url;
            img.alt = '';
            pick.appendChild(img);
        } else pick.appendChild(icon(d.org.reading ? 'fa-spinner fa-spin' : 'fa-image'));
        pick.addEventListener('click', () => file.click());
        // The whole row (the box and the text beside it) takes a dropped image.
        row.addEventListener('dragover', (event) => { event.preventDefault(); row.classList.add('drag'); });
        row.addEventListener('dragleave', (event) => { if (!row.contains(event.relatedTarget)) row.classList.remove('drag'); });
        row.addEventListener('drop', (event) => {
            event.preventDefault();
            row.classList.remove('drag');
            const dropped = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
            if (dropped) takeLogo(layer, dropped);
        });
        row.appendChild(pick);
        row.appendChild(file);
        const side = el('div', 'ss-logo-side');
        if (d.org.logo) {
            side.appendChild(el('div', 'ss-logo-file', d.org.logo.filename));
            if (d.org.colors) {
                const swatches = el('div', 'ss-logo-colors');
                swatches.title = 'Brand colors read from the logo, as signup reads them';
                for (const color of [d.org.colors.primary, d.org.colors.secondary]) {
                    const swatch = el('span', 'ss-swatch');
                    const dot = el('i', 'ss-swatch-dot');
                    dot.style.background = color;
                    swatch.appendChild(dot);
                    swatch.appendChild(el('code', '', color));
                    swatches.appendChild(swatch);
                }
                side.appendChild(swatches);
            } else side.appendChild(el('div', 'ss-hint', 'No colors could be read; the default colors stay.'));
            const actions = el('div', 'ss-logo-actions');
            actions.appendChild(button('Change', 'ss-link-btn', () => file.click()));
            actions.appendChild(button('Remove', 'ss-link-btn', () => { if (d.org.logo && d.org.logo.url) URL.revokeObjectURL(d.org.logo.url); d.org.logo = null; d.org.colors = null; render(); }));
            side.appendChild(actions);
        } else {
            const choose = button(d.org.reading ? 'Reading…' : 'Upload a logo', 'ss-btn-small', () => file.click(), 'fa-arrow-up-from-bracket');
            side.appendChild(choose);
            side.appendChild(el('div', 'ss-hint', 'Optional. PNG, JPEG, SVG… or drop it here. The app’s colors follow it.'));
        }
        row.appendChild(side);
        const logoField = el('div', 'ss-field');
        logoField.appendChild(el('div', 'ss-field-label', 'Logo'));
        logoField.appendChild(row);
        if (d.org.error) logoField.appendChild(el('div', 'ss-warn', d.org.error));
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

    // The one-line, plain-English summary of what a launch will make; the full plan is behind Details.
    function minutesText(minutes) {
        if (!minutes) return '';
        if (minutes < 50) return `about ${minutes} min to build`;
        if (minutes <= 75) return 'about an hour to build';
        return `about ${Math.round(minutes / 30) / 2} hours to build`;
    }

    function summaryParts(layer) {
        const d = draft(layer);
        const entry = state.plans[layer] || {};
        const plan = entry.plan;
        const preset = presetById(d.preset_id);
        const parts = [];
        if (layer === 'configured') {
            const preview = entry.preview;
            const categories = plan && plan.setup.synthetic ? Object.values(objectOf(plan.setup.synthetic.categories)).some(Boolean) : false;
            if (companyProfiles().length && (categories || !plan)) {
                const profile = effectiveProfile(layer);
                parts.push(profile.label.split(' — ')[0]);
                const on = tradeList().filter((trade) => effectiveTrades(layer)[trade.id]).map((trade) => trade.label);
                parts.push(on.length ? on.join(', ') : 'no trades');
                if (preview && preview.projects) parts.push(`~${preview.projects} projects`);
                if (preview && preview.copy && preview.copy.waits) parts.push(`waits for the master being rebuilt with newer demo changes${preview.copy.waits.total ? ` (${preview.copy.waits.done}/${preview.copy.waits.total} projects)` : ''}, then copies it`);
                else if (preview && preview.copy && preview.copy.ready) parts.push('copies the master: opens in about a minute');
                else if (preview && preview.minutes) parts.push(`no master for this choice, building: ${minutesText(preview.minutes).replace(' to build', '')}`);
            } else parts.push(preset ? preset.data.title : 'No preset', 'no sample data');
            if (plan && plan.setup.setups.length) parts.push(plural(plan.setup.setups.length, 'setup') + ' finished');
            parts.push('tutorials off');
        } else if (layer === 'org') {
            parts.push(preset ? preset.data.title : 'No preset');
            if (plan) {
                const flags = Object.keys(plan.signup.app_flags).length;
                if (flags) parts.push(plural(flags, 'flag') + ' set');
                parts.push(plan.signup.app_offers ? (plan.signup.app_offers.length ? `${plural(plan.signup.app_offers.length, 'app')} offered` : 'every app on') : 'the configuration’s offered apps');
            }
            parts.push('lands right after signup');
        } else {
            parts.push(preset ? preset.data.title : 'No incoming data');
            if (plan && plan.incoming.sources.length) parts.push(plural(plan.incoming.sources.length, 'source'));
            parts.push('you walk the signup pages');
        }
        if (plan) parts.push(workflowTitle(plan.workflow_id));
        return parts;
    }

    function renderSummary(layer) {
        const host = document.getElementById('ss-summary-text');
        if (!host) return;
        const entry = state.plans[layer] || {};
        host.textContent = summaryParts(layer).join(' · ');
        host.classList.toggle('ss-muted', !!entry.loading && !entry.plan);
        const error = document.getElementById('ss-summary-error');
        if (error) { error.hidden = !entry.error; error.textContent = entry.error || ''; }
    }

    function renderLaunch(main, layer) {
        const info = LAUNCH[layer];
        const d = draft(layer);
        const page = el('div', 'ss-launch');
        main.appendChild(page);

        // Head: what to launch (the three kinds as one switch) and the Launch button, always in view.
        const head = el('div', 'ss-launch-head');
        const titles = el('div', 'ss-launch-titles');
        titles.appendChild(el('h2', 'ss-title', 'Launch a test organization'));
        titles.appendChild(el('p', 'ss-sub', info.blurb));
        head.appendChild(titles);
        const kinds = el('div', 'ss-kinds');
        kinds.setAttribute('role', 'tablist');
        kinds.setAttribute('aria-label', 'What to launch');
        for (const kind of LAUNCH_ORDER) {
            const k = LAUNCH[kind];
            const btn = el('button', `ss-kind${kind === layer ? ' active' : ''}`);
            btn.type = 'button';
            btn.setAttribute('role', 'tab');
            btn.setAttribute('aria-selected', kind === layer ? 'true' : 'false');
            btn.dataset.layer = kind;
            btn.title = k.blurb;
            btn.appendChild(icon(k.icon));
            btn.appendChild(el('span', '', k.title));
            btn.addEventListener('click', () => go(`#launch/${kind}`));
            kinds.appendChild(btn);
        }
        head.appendChild(kinds);
        page.appendChild(head);

        if (state.launched && state.launched.layer === layer) page.appendChild(launchedPanel(state.launched));

        const sheet = el('section', 'ss-sheet');
        page.appendChild(sheet);

        // Preset: compact choices, titles only (the id is the tooltip).
        const presetRow = el('div', 'ss-preset-row');
        presetRow.appendChild(el('div', 'ss-field-label', 'Start from'));
        const own = presets().filter((preset) => preset.data && preset.data.layer === info.needs)
            .sort((a, b) => ((b.data.tags || []).includes('default') ? 1 : 0) - ((a.data.tags || []).includes('default') ? 1 : 0));
        const choices = el('div', 'ss-pills');
        choices.setAttribute('role', 'radiogroup');
        choices.setAttribute('aria-label', 'Preset');
        const choose = (value) => { d.preset_id = value; delete state.plans[layer]; render(); schedulePlan(layer, 0); };
        const pill = (value, label, tip) => {
            const node = el('button', `ss-pill${d.preset_id === value ? ' active' : ''}`);
            node.type = 'button';
            node.setAttribute('role', 'radio');
            node.setAttribute('aria-checked', d.preset_id === value ? 'true' : 'false');
            node.dataset.preset = value;
            node.title = tip;
            node.appendChild(el('span', '', label));
            node.addEventListener('click', () => choose(value));
            choices.appendChild(node);
        };
        for (const preset of own) pill(preset.id, preset.data.title || preset.id, `${preset.id}${preset.data.description ? `\n\n${preset.data.description}` : ''}`);
        pill('', 'No preset', 'Start empty');
        presetRow.appendChild(choices);
        if (!own.length) presetRow.appendChild(el('div', 'ss-hint', `No ${PRESET_LABEL[info.needs].toLowerCase()} presets saved yet. ${presetHelpText()}`));
        sheet.appendChild(presetRow);

        // What this launch is made of: the organization (name, logo) and, Fully set up, the company.
        const showOrg = layer !== 'signup' && state.data && state.data.logo_max_bytes;
        const showCompany = layer === 'configured' && companyProfiles().length;
        if (showOrg || showCompany) {
            const panels = el('div', 'ss-panels');
            if (showOrg) panels.appendChild(panel('Organization', 'fa-building', organizationEditor(layer)));
            if (showCompany) panels.appendChild(panel('Sample company', 'fa-helmet-safety', companyEditor(layer)));
            sheet.appendChild(panels);
        } else if (layer === 'signup') {
            sheet.appendChild(el('p', 'ss-sheet-note', 'The organization is made from the preset’s configuration and you walk its signup pages yourself: name, logo and the rest are asked there.'));
        }

        // Summary and launch.
        const bar = el('div', 'ss-launch-bar');
        const summary = el('div', 'ss-summary');
        summary.appendChild(icon(info.icon));
        const text = el('span', 'ss-summary-text');
        text.id = 'ss-summary-text';
        summary.appendChild(text);
        const toggle = el('button', 'ss-link-btn ss-details-btn', state.ui.details ? 'Hide details' : 'Details');
        toggle.type = 'button';
        toggle.setAttribute('aria-expanded', state.ui.details ? 'true' : 'false');
        toggle.addEventListener('click', () => { state.ui.details = !state.ui.details; render(); });
        summary.appendChild(toggle);
        bar.appendChild(summary);
        const go_ = el('div', 'ss-launch-actions');
        if (layer === 'configured') {
            const wait = el('label', 'ss-wait');
            const box = el('input');
            box.type = 'checkbox';
            box.checked = state.ui.wait;
            box.addEventListener('change', () => { state.ui.wait = box.checked; try { localStorage.setItem('ss_wait_until_ready', box.checked ? '1' : '0'); } catch (_) { /* fine */ } });
            wait.appendChild(box);
            wait.appendChild(el('span', '', 'Open when the sample data is ready'));
            wait.title = 'The new tab waits with the build’s progress and opens the organization when it is done, so nothing is edited while it is written.';
            go_.appendChild(wait);
        }
        const launchBtn = button(`Launch`, 'sbx-btn-primary ss-launch-btn', () => guarded(() => launchNow(layer, launchBtn)), 'fa-rocket');
        launchBtn.title = 'Opens in a new tab';
        go_.appendChild(launchBtn);
        bar.appendChild(go_);
        sheet.appendChild(bar);
        const error = el('div', 'ss-error');
        error.id = 'ss-summary-error';
        error.hidden = true;
        sheet.appendChild(error);
        const details = el('div', 'ss-plan-body ss-details');
        details.id = 'ss-plan-body';
        details.hidden = !state.ui.details;
        sheet.appendChild(details);

        // Everything else, rarely changed: one Advanced section, closed unless opened.
        const advanced = el('details', 'ss-advanced-all');
        advanced.open = state.ui.advanced;
        advanced.addEventListener('toggle', () => { state.ui.advanced = advanced.open; });
        const sum = el('summary', '');
        sum.appendChild(el('span', 'ss-adv-title', 'Advanced'));
        sum.appendChild(el('span', 'ss-adv-sub', layer === 'signup' ? 'Configuration, label, incoming sources and variables'
            : layer === 'org' ? 'Configuration, label, incoming data, signup variables, flags, offered apps'
            : 'Configuration, label, incoming data, signup variables, flags, offered apps, setups, sample data parts'));
        advanced.appendChild(sum);
        const adv = el('div', 'ss-adv-body');
        const workflowOptions = [{ value: '', label: `From the preset (${presetWorkflow(d.preset_id)})` }]
            .concat(((state.data && state.data.workflows) || []).map((workflow) => ({ value: workflow.id, label: `${workflow.title} (${workflow.id})` })));
        const basics = el('div', 'ss-adv-grid');
        basics.appendChild(field('Sandbox configuration', select(workflowOptions, d.workflow_id, (value) => { d.workflow_id = value; render(); schedulePlan(layer); }, 'Sandbox configuration'),
            'Its signup pages, base flags and setup steps.'));
        basics.appendChild(field('Label', input(d.label, { placeholder: 'Optional, e.g. “ad X, variant 3”', onInput: (value) => { d.label = value; } }), 'Kept on the instance.'));
        adv.appendChild(basics);
        if (d.preset_id) adv.appendChild(chainNode(d.preset_id));
        const incoming = card('Incoming', 'fa-arrow-right-to-bracket', 'What we knew before signup: where they came from.');
        incoming.body.appendChild(sourcesEditor(layer));
        incoming.body.appendChild(variablesEditor(layer, 'incomingVars', 'incoming', 'Incoming variables'));
        adv.appendChild(incoming.root);
        if (layer !== 'signup') {
            const signup = card('Signup', 'fa-user-plus', 'What signup produced. Signup is closed after this, as if they finished it.');
            signup.body.appendChild(variablesEditor(layer, 'signupVars', 'signup', 'Signup variables'));
            signup.body.appendChild(flagsEditor(layer));
            signup.body.appendChild(offersEditor(layer));
            adv.appendChild(signup.root);
        }
        if (layer === 'configured') {
            const setup = card('Setup', 'fa-list-check', 'Setups finished with their selections, and which parts of the sample data are made.');
            setup.body.appendChild(setupsEditor(layer));
            setup.body.appendChild(syntheticEditor(layer));
            adv.appendChild(setup.root);
        }
        advanced.appendChild(adv);
        page.appendChild(advanced);

        renderPlan(layer);
        renderSummary(layer);
        if (!state.plans[layer]) schedulePlan(layer, 0);
    }

    function panel(title, iconName, body) {
        const root = el('section', 'ss-panel');
        const head = el('div', 'ss-panel-head');
        head.appendChild(icon(iconName));
        head.appendChild(el('h3', '', title));
        root.appendChild(head);
        root.appendChild(body);
        return root;
    }

    // After a launch: which organization it made and, Fully set up, how far its sample data is, with Open.
    function launchedPanel(launched) {
        const root = el('div', 'ss-launched');
        const top = el('div', 'ss-launched-top');
        const what = el('div', 'ss-launched-what');
        what.appendChild(icon('fa-circle-check'));
        what.appendChild(el('strong', '', launched.org_name || 'Launched'));
        what.appendChild(el('span', 'ss-muted', launched.copied ? ' copied from the master: its tab opens it in about a minute' : launched.wait ? ' launched; its tab opens it when the sample data is ready' : ' launched in a new tab'));
        top.appendChild(what);
        const actions = el('div', 'ss-launched-actions');
        const instance = instances().find((entry) => entry.id === launched.instance_id);
        if (instance) actions.appendChild(button('Open', '', () => guarded(() => openInstance(instance)), 'fa-arrow-up-right-from-square'));
        if (instance) actions.appendChild(button('Journey', 'ss-link-btn', () => go(routeHash('instances', instance.id))));
        actions.appendChild(iconButton('fa-xmark', 'Dismiss', () => { state.launched = null; render(); }));
        top.appendChild(actions);
        root.appendChild(top);
        if (launched.layer === 'configured' && launched.instance_id) root.appendChild(historyNode(launched.instance_id));
        return root;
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
            entry.preview = payload.preview || null;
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

    // ---- Sample data progress (a Fully set up launch's demo history) -------
    //
    // development/demo-history writes about an hour of history after the organization opens. Its progress is read
    // per instance from /instances/:id/demo-history while it runs: polled every few seconds while this page is seen
    // (a hidden page waits), stopping when the run is over. Every node showing an instance's progress is patched in
    // place from the one reading, so a redraw never restarts anything.
    const histories = new Map();

    function minutesLeft(h) {
        const started = Date.parse(h.started_at || '');
        if (h.status !== 'running' || !Number.isFinite(started) || !h.total || h.done < 5) return null;
        return Math.max(1, Math.round(((Date.now() - started) / h.done) * (h.total - h.done) / 60000));
    }

    // Report copies and job photos are the steps a repair retries (development/demo-history repairableFailures).
    function repairable(h) { return ['report', 'complete', 'photos.samples'].reduce((n, k) => n + (Number(h.failures && h.failures[k] && h.failures[k].count) || 0), 0); }

    // A copy of the master: rows written of the rows planned, then its files (platform/org-copy CopyProgress). Rows
    // are most of the time, files the rest; a copy still planning has no progress yet.
    function copyPercent(p) {
        if (!p) return 0;
        if (p.phase === 'rows' || !p.phase) return p.rows_total ? Math.floor((p.rows_done / p.rows_total) * 90) : 0;
        if (p.phase === 'ledger') return 90;
        if (p.phase === 'files') return 90 + (p.files_total ? Math.floor((p.files_done / p.files_total) * 9) : 9);
        return p.phase === 'complete' ? 100 : 99;
    }

    function copyLine(p) {
        if (!p) return 'Planning the copy…';
        const n = (value) => Number(value || 0).toLocaleString();
        if (p.phase === 'rows' || !p.phase) return `Copying ${n(p.rows_done)} / ${n(p.rows_total)} rows${p.table ? ` (${String(p.table).replace(/_/g, ' ')})` : ''} · ${copyPercent(p)}%`;
        if (p.phase === 'ledger') return `Copying the signing ledger · ${copyPercent(p)}%`;
        if (p.phase === 'files') return `Copying files ${n(p.files_done)} / ${n(p.files_total)} · ${copyPercent(p)}%`;
        return 'Finishing the copy · 99%';
    }

    const copying = (h) => !!(h && h.status === 'idle' && h.setup && h.setup.copy && h.setup.status !== 'complete');

    function historyText(h) {
        if (!h) return { line: 'Checking sample data…', tone: '' };
        if (copying(h)) {
            const p = h.setup.progress;
            if (h.setup.status === 'running' && h.setup.waiting) return { line: `Waiting for the master with the latest demo changes${h.setup.waiting.total ? `: ${h.setup.waiting.done}/${h.setup.waiting.total} projects built` : ''}`, tone: 'running', hint: 'The copy starts by itself when the master is ready.' };
            if (h.setup.status === 'running') return { line: copyLine(p), tone: 'running', hint: Number(h.setup.attempt) > 1 ? 'Server restarted, picking up again where it was.' : 'A restart doesn’t lose it: the copy continues where it was.' };
            if (h.setup.status === 'stopped') return { line: `Copy stopped at ${copyPercent(p)}%`, tone: 'warn', hint: 'Resume continues it where it stopped.' };
            if (h.setup.status === 'failed') return { line: 'Copy failed', tone: 'failed', hint: h.setup.error || '' };
        }
        // The launch's setup (the demo company) runs before the history starts.
        if (h.status === 'idle' && h.setup && h.setup.status === 'running') return { line: 'Setting up the company…', tone: 'running', hint: 'The sample data starts after it. Don’t edit the organization yet.' };
        if (h.status === 'idle' && h.setup && h.setup.status === 'failed') return { line: 'Setup failed', tone: 'failed', hint: h.setup.error || '' };
        if (h.status === 'running') {
            const left = minutesLeft(h);
            return { line: `${h.repair ? 'Retrying failed steps' : 'Building sample data'}: ${h.total ? `${h.done}/${h.total} projects` : 'starting'}${left ? ` · about ${left} min left` : ''}`, tone: 'running', hint: h.repair ? '' : 'Don’t edit the organization yet.' };
        }
        if (h.status === 'complete') return { line: `Sample data ready: ${h.total} projects${h.seconds ? ` in ${Math.round(h.seconds / 60)} min` : ''}`, tone: repairable(h) ? 'warn' : 'done', hint: repairable(h) ? `${repairable(h)} report or photo steps failed.` : '' };
        if (h.status === 'failed') return { line: h.total ? `Sample data stopped at ${h.done}/${h.total}` : 'Sample data stopped before it started', tone: 'failed', hint: h.error || '' };
        return { line: 'No sample data', tone: 'idle' };
    }

    function paintHistory(node, h) {
        const id = node.dataset.historyFor;
        const t = historyText(h);
        node.className = `ss-history ${t.tone}${node.dataset.compact ? ' compact' : ''}`;
        node.hidden = !!node.dataset.compact && (!h || (h.status === 'idle' && !(h.setup && h.setup.status !== 'complete')));
        const signature = JSON.stringify([t, h && h.done, h && h.total, h && h.status, h && h.setup && h.setup.status, h && h.setup && h.setup.progress && copyPercent(h.setup.progress)]);
        if (node.dataset.signature === signature) return;
        node.dataset.signature = signature;
        node.replaceChildren();
        const line = el('div', 'ss-history-line');
        line.appendChild(icon(t.tone === 'running' ? 'fa-spinner fa-spin' : t.tone === 'done' ? 'fa-circle-check' : t.tone === 'failed' ? 'fa-circle-exclamation' : t.tone === 'warn' ? 'fa-triangle-exclamation' : 'fa-database'));
        line.appendChild(el('span', '', t.line));
        node.appendChild(line);
        if (copying(h) && h.setup.status !== 'failed') {
            // The copy's bar: moving while it plans, then rows and files done of planned.
            const p = h.setup.progress;
            const track = el('div', `ss-progress${p ? '' : ' indeterminate'}`);
            const fill = el('i');
            if (p) fill.style.width = `${copyPercent(p)}%`;
            track.appendChild(fill);
            track.setAttribute('role', 'progressbar');
            track.setAttribute('aria-valuemin', '0');
            track.setAttribute('aria-valuemax', '100');
            if (p) track.setAttribute('aria-valuenow', String(copyPercent(p)));
            node.appendChild(track);
        }
        if (h && h.total && (h.status === 'running' || h.status === 'failed')) {
            const track = el('div', 'ss-progress');
            const fill = el('i');
            fill.style.width = `${Math.min(100, Math.round((h.done / h.total) * 100))}%`;
            track.appendChild(fill);
            track.setAttribute('role', 'progressbar');
            track.setAttribute('aria-valuemin', '0');
            track.setAttribute('aria-valuemax', String(h.total));
            track.setAttribute('aria-valuenow', String(h.done));
            node.appendChild(track);
        }
        if (!node.dataset.compact && t.hint) node.appendChild(el('div', 'ss-hint', t.hint));
        // A stopped run (a dev release restarts its worker) resumes where it stopped; a finished run whose report
        // copies or photos failed retries just those.
        if (!node.dataset.compact && h && (h.status === 'failed' || (h.status === 'complete' && repairable(h)))) {
            node.appendChild(button(h.status === 'failed' ? 'Resume' : 'Retry failed steps', 'ss-btn-small', () => guarded(async () => {
                await api(`/instances/${encodeURIComponent(id)}/demo-history/resume`, { method: 'POST', body: {} });
                watchHistory(id, true);
            }), 'fa-rotate-right'));
        }
        // A copy can be stopped between chunks (it keeps what it wrote) and resumed where it stopped.
        if (!node.dataset.compact && copying(h) && (h.setup.status === 'running' || h.setup.status === 'stopped')) {
            const stop = h.setup.status === 'running';
            node.appendChild(button(stop ? 'Stop' : 'Resume', 'ss-btn-small', () => guarded(async () => {
                if (stop && !window.confirm('Stop copying this company? It keeps what it has copied; Resume continues it.')) return;
                await api(`/instances/${encodeURIComponent(id)}/copy/${stop ? 'stop' : 'resume'}`, { method: 'POST', body: {} });
                watchHistory(id, true);
            }), stop ? 'fa-circle-stop' : 'fa-rotate-right'));
        }
        // A running build can be stopped: it keeps the projects it made, and Resume continues it.
        if (!node.dataset.compact && h && h.status === 'running' && !h.repair) {
            node.appendChild(button('Stop', 'ss-btn-small', () => guarded(async () => {
                if (!window.confirm('Stop building this organization’s sample data? It keeps what it has made; Resume continues it.')) return;
                await api(`/instances/${encodeURIComponent(id)}/demo-history/stop`, { method: 'POST', body: {} });
                watchHistory(id, true);
            }), 'fa-circle-stop'));
        }
    }

    // An instance whose sample data is (or may still be) being written: the list says so (a newer server puts it in
    // demo_history); a Fully set up launch from the last few hours is asked about directly.
    function showsHistory(instance) {
        if (instance.demo_history) return instance.demo_history.status !== 'idle';
        const known = histories.get(instance.id);
        if (known) return known.status !== 'idle';
        return objectOf(instance.suite).layer === 'configured' && Date.now() - Date.parse(instance.created_at || '') < 3 * 3600 * 1000;
    }

    function historyNode(id, options = {}) {
        const node = el('div', 'ss-history');
        node.dataset.historyFor = id;
        if (options.compact) node.dataset.compact = '1';
        const known = histories.get(id) || (instances().find((entry) => entry.id === id) || {}).demo_history || null;
        paintHistory(node, known);
        watchHistory(id);
        return node;
    }

    function watchHistory(id, now) {
        const entry = histories.get(id);
        if (entry && entry.polling && !now) return;
        const tick = async () => {
            let h = null;
            try { const answer = await api(`/instances/${encodeURIComponent(id)}/demo-history`); h = answer.history ? { ...answer.history, ...(answer.setup ? { setup: answer.setup } : {}) } : null; } catch (_) { h = histories.get(id) || null; }
            if (h) {
                histories.set(id, h);
                const instance = instances().find((item) => item.id === id);
                if (instance && h.status !== 'idle') instance.demo_history = h;
            }
            for (const node of document.querySelectorAll(`[data-history-for="${CSS.escape(id)}"]`)) paintHistory(node, h);
            if (!h || !(h.status === 'running' || (h.setup && (h.setup.status === 'running' || (h.setup.copy && h.setup.status === 'stopped'))))) { historyPolls.delete(id); return; }
            const next = () => { if (document.hidden) { document.addEventListener('visibilitychange', next, { once: true }); return; } tick(); };
            historyPolls.set(id, setTimeout(next, 5000));
        };
        clearTimeout(historyPolls.get(id));
        historyPolls.set(id, 0);
        tick();
    }
    const historyPolls = new Map();

    function renderPlan(layer) {
        renderSummary(layer);
        const host = document.getElementById('ss-plan-body');
        if (!host || state.route.tab !== 'launch' || (shownId() || 'configured') !== layer) return;
        host.innerHTML = '';
        const entry = state.plans[layer];
        if (!entry || (!entry.plan && entry.loading)) { host.appendChild(el('div', 'ss-hint', 'Working out the plan…')); return; }
        const plan = entry.plan;
        if (!plan) return;
        const rows = el('dl', 'ss-plan');
        const add = (label, value, muted) => {
            const dt = el('dt', '', label);
            const dd = el('dd', muted ? 'ss-muted' : '');
            if (value instanceof Node) dd.appendChild(value); else dd.textContent = value;
            rows.appendChild(dt);
            rows.appendChild(dd);
        };
        add('Preset chain', plan.chain && plan.chain.length ? plan.chain.join(' → ') : 'no preset', !(plan.chain && plan.chain.length));
        add('Configuration', `${workflowTitle(plan.workflow_id)} (${plan.workflow_id})`);
        const listText = (object) => { const keys = Object.entries(objectOf(object)); return keys.length ? keys.map(([key, value]) => `${key} = ${show(value)}`).join('\n') : 'none'; };
        add('Sources', plan.incoming.sources.length ? plan.incoming.sources.map((source) => source.label ? `${source.id} (${source.label})` : source.id).join(', ') : 'none', !plan.incoming.sources.length);
        add('Incoming variables', listText(plan.incoming.variables), !Object.keys(plan.incoming.variables).length);
        if (layer !== 'signup') {
            add('Signup variables', listText(plan.signup.variables), !Object.keys(plan.signup.variables).length);
            add('Flags', listText(plan.signup.app_flags), !Object.keys(plan.signup.app_flags).length);
            add('Offered apps', plan.signup.app_offers ? (plan.signup.app_offers.join(', ') || 'none: every app on') : 'the configuration’s own', !plan.signup.app_offers);
        }
        if (layer === 'configured') {
            add('Setups finished', plan.setup.setups.map((item) => item.experience_id).join(', ') || 'none', !plan.setup.setups.length);
            const cats = plan.setup.synthetic ? Object.entries(objectOf(plan.setup.synthetic.categories)).filter(([, on]) => on).map(([id]) => id) : [];
            add('Sample data parts', cats.length ? cats.join(', ') : 'none', !cats.length);
            add('Setup actions', plan.setup.steps.length ? plan.setup.steps.map((step) => step.action).join(', ') : 'none', !plan.setup.steps.length);
        }
        for (const dd of rows.querySelectorAll('dd')) dd.classList.add('ss-pre-line');
        host.appendChild(rows);
        const raw = el('details', 'ss-raw');
        raw.appendChild(el('summary', '', 'Request and plan JSON'));
        raw.appendChild(pre({ request: launchBody(layer), plan }));
        host.appendChild(raw);
    }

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

    // "Open when the sample data is ready": the new tab (opened on the click, so it is not blocked) waits with the
    // build's progress, reading it itself, and goes to the organization when the history is done or stops.
    function holdTab(tab, instanceId, orgName, copied) {
        if (!tab || tab.closed) return false;
        try {
            const doc = tab.document;
            const route = `${API}/instances/${encodeURIComponent(instanceId)}/demo-history`;
            const open = `${API}/instances/${encodeURIComponent(instanceId)}/open`;
            const intro = copied ? 'A copy of the master company is being made. This tab opens it when it is ready; a server restart doesn’t lose it.' : 'The sample data is being written. This tab opens the organization when it is ready, so nothing is edited meanwhile.';
            const name = String(orgName || 'The organization').replace(/[<>&"]/g, '');
            doc.open();
            doc.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Building ${name}…</title><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{margin:0;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#202124;background:#f6f7f9;display:grid;place-items:center;min-height:100vh}
*{box-sizing:border-box}main{background:#fff;border:1px solid #e3e6ea;border-radius:14px;padding:28px 32px;width:min(460px,92vw);box-shadow:0 8px 30px rgba(0,0,0,.06)}
h1{font-size:19px;margin:0 0 4px}p{margin:0;color:#5f6368}.bar{height:8px;background:#eef0f3;border-radius:99px;overflow:hidden;margin:18px 0 10px}
.bar i{display:block;height:100%;width:0;background:#d93025;transition:width .6s}.bar.moving i{width:30%;animation:slide 1.4s ease-in-out infinite}@keyframes slide{from{transform:translateX(-100%)}to{transform:translateX(340%)}}@media (prefers-reduced-motion:reduce){.bar.moving i{animation:none;width:100%;opacity:.35}}.row{display:flex;justify-content:space-between;font-size:13px;color:#5f6368}
a{color:#1a73e8;font-size:13px}</style></head><body><main><h1>Building ${name}</h1><p>${intro}</p>
<div class="bar" id="bar"><i id="fill"></i></div><div class="row"><span id="count">Starting…</span><span id="left"></span></div><p style="margin-top:16px">${copied ? '' : '<a href="/portal/" id="now">Open it now anyway</a>'}</p></main>
<script>(function(){var route=${JSON.stringify(route)},open=${JSON.stringify(open)},began=Date.now();
function n(v){return Number(v||0).toLocaleString();}function pct(q){if(!q)return 0;if(q.phase==="rows"||!q.phase)return q.rows_total?Math.floor(q.rows_done/q.rows_total*90):0;if(q.phase==="ledger")return 90;if(q.phase==="files")return 90+(q.files_total?Math.floor(q.files_done/q.files_total*9):9);return q.phase==="complete"?100:99;}
function copyTick(s){var bar=document.getElementById("bar"),fill=document.getElementById("fill"),count=document.getElementById("count"),left=document.getElementById("left"),q=s.progress;
var since=Date.parse(s.started_at||"");var secs=Math.max(0,Math.round((Date.now()-(isFinite(since)?since:began))/1000));left.textContent=(secs>=60?Math.floor(secs/60)+" min ":"")+(secs%60)+" s";
if(s.status==="failed"){bar.className="bar";fill.style.width="0";count.textContent="The copy failed: "+(s.error||"")+" See the Signup Suite.";left.textContent="";document.title="Copy failed";return;}
if(s.status==="stopped"){bar.className="bar";fill.style.width=pct(q)+"%";count.textContent="Stopped at "+pct(q)+"%. Resume it from the Signup Suite.";document.title="Stopped · Building ${name}";setTimeout(tick,5000);return;}
if(s.waiting){bar.className="bar moving";count.textContent="Waiting for the master with the latest demo changes"+(s.waiting.total?": "+s.waiting.done+"/"+s.waiting.total+" projects built":"")+". The copy starts by itself.";setTimeout(tick,10000);return;}
if(!q){bar.className="bar moving";count.textContent=s.attempt>1?"Server restarted, picking up again…":"Planning the copy…";}else{bar.className="bar";fill.style.width=pct(q)+"%";
count.textContent=(s.attempt>1?"Server restarted, picking up again. ":"")+(q.phase==="rows"||!q.phase?"Copying "+n(q.rows_done)+" / "+n(q.rows_total)+" rows"+(q.table?" ("+String(q.table).replace(/_/g," ")+")":"")+" · "+pct(q)+"%":q.phase==="files"?"Copying files "+n(q.files_done)+" / "+n(q.files_total)+" · "+pct(q)+"%":q.phase==="ledger"?"Copying the signing ledger · 90%":"Finishing the copy · 99%");document.title=pct(q)+"% · Building ${name}";}
setTimeout(tick,3000);}function go(){fetch(open,{method:"POST",credentials:"include",headers:{Accept:"application/json","Content-Type":"application/json"},body:"{}"}).then(function(r){return r.json()}).then(function(p){if(p&&p.ok)location.replace(p.redirect||"/portal/");else{document.getElementById("count").textContent=(p&&p.error)||"It could not be opened. See the Signup Suite.";}}).catch(function(){setTimeout(go,5000);});}function tick(){fetch(route,{credentials:"include"}).then(function(r){return r.json()}).then(function(p){var h=p&&p.history||{};
if(h.status==="idle"&&p.setup&&p.setup.copy&&p.setup.status!=="complete"){copyTick(p.setup);return;}
if(h.status==="idle"&&p.setup&&p.setup.status==="running"){document.getElementById("count").textContent="Setting up the company…";setTimeout(tick,5000);return;}
if(h.status==="running"){var pct=h.total?Math.round(h.done/h.total*100):0;document.getElementById("fill").style.width=pct+"%";document.getElementById("count").textContent=h.total?h.done+" of "+h.total+" projects":"Starting…";
var s=Date.parse(h.started_at||"");if(h.done>=5&&h.total&&isFinite(s)){var m=Math.max(1,Math.round((Date.now()-s)/h.done*(h.total-h.done)/60000));document.getElementById("left").textContent="about "+m+" min left";}
document.title=pct+"% · Building ${name}";setTimeout(tick,5000);return;}
if(h.status==="idle"&&p.setup&&p.setup.status==="failed"){document.getElementById("count").textContent="Setup failed: "+(p.setup.error||"")+" See the Signup Suite.";return;}
if(h.status==="failed"){document.getElementById("count").textContent="Stopped at "+h.done+" of "+(h.total||"…")+": "+(h.error||"")+" Resume it from the Signup Suite.";return;}
if(p.setup&&p.setup.copy){go();return;}location.replace("/portal/");}).catch(function(){setTimeout(tick,8000);});}tick();})();<\/script></body></html>`);
            doc.close();
            return true;
        } catch (error) { return false; }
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
        const wait = layer === 'configured' && state.ui.wait;
        btn.disabled = true;
        btn.classList.add('busy');
        btn.querySelector('span').textContent = 'Launching…';
        const tab = pendingTab('Launching a test organization…');
        try {
            const payload = await api('/launch', { method: 'POST', body });
            const errors = (payload.setup_report || []).filter((entry) => entry && entry.error);
            if (payload.name_suffixed) toast(`That name was taken: launched as “${payload.org_name}”.`);
            else if (payload.copied) toast('Copying the master company: its tab opens it in about a minute.');
            else if (errors.length) toast(`Launched; ${errors.length} setup item${errors.length === 1 ? '' : 's'} did not finish (see the instance).`);
            const instance = payload.instance || {};
            // A copy of the master signs in when it is made; built now, its setup goes on in the background, then its history.
            const building = layer === 'configured' && (payload.setup === 'running' || (payload.setup_report || []).some((entry) => entry && entry.synthetic && !entry.synthetic.error));
            const held = payload.copied ? holdTab(tab, instance.id, payload.org_name || instance.org_name, true) : wait && building && holdTab(tab, instance.id, payload.org_name || instance.org_name);
            if (!held && payload.copied) closeTab(tab);
            else if (!held) sendTab(tab, payload.redirect || '/portal/');
            state.launched = { layer, instance_id: instance.id, org_name: payload.org_name || instance.org_name || '', wait: held, copied: payload.copied === true };
            // This tab stays on the launch form (GP-280); the rail and the launched panel show the new organization.
            state.views = {};
            state.data = await api('/state').catch(() => state.data);
            render();
        } catch (error) {
            closeTab(tab);
            throw error;
        } finally {
            btn.disabled = false;
            btn.classList.remove('busy');
            const label_ = btn.querySelector('span');
            if (label_) label_.textContent = 'Launch';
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
            if (showsHistory(instance)) item.appendChild(historyNode(instance.id, { compact: true }));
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

    // With a person, signs in as them (their apps, permissions and styles) instead of the owner.
    async function openInstance(instance, person) {
        const tab = pendingTab(person ? `Signing in as ${person.name}…` : `Opening ${instance.org_name || 'the organization'}…`);
        try {
            const payload = await api(`/instances/${encodeURIComponent(instance.id)}/open`, { method: 'POST', body: person ? { user_id: person.id } : {} });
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

    function demoHistoryNode(id) { return historyNode(id); }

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
        if (!suite.master && !(suite.copy && objectOf(suite.setup).status !== 'complete')) main.appendChild(controlsSection(instance));
        if (!suite.master) main.appendChild(peopleSection(instance));

        const entry = state.views[id];
        if (!entry || entry.loading) { if (!entry) loadView(id); main.appendChild(el('div', 'ss-hint', 'Loading the journey…')); return; }
        if (entry.error) { main.appendChild(el('div', 'ss-error', entry.error)); return; }
        main.appendChild(timeline(entry.view, instance));
    }

    // ---- Controls: demo mode and leads, for running a demo from a window that is not shared ----------------------

    const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));
    const CUSTOM_FIELDS = [['name', 'Name', 'Jordan Rivera'], ['phone', 'Phone', '(555) 010-0123'], ['email', 'Email', 'jordan@example.com'], ['address', 'Address', '123 Main St, Springfield, IL 62704'], ['note', 'Note', 'Wants a roof inspection after the storm']];

    function controlsSection(instance) {
        const id = instance.id;
        state.controls = state.controls || {};
        const entry = state.controls[id] || (state.controls[id] = { form: { count: 1, source_id: '', fields: null, custom: {}, specific: false }, results: [] });
        // A section like People and the timeline's: open until folded, and kept as it was across redraws.
        const part = section('Controls', 'fa-sliders', '', entry.open !== false, '');
        const root = part.root;
        root.classList.add('ss-controls');
        root.addEventListener('toggle', () => { entry.open = root.open; });
        root.querySelector('.ss-tl-heading').appendChild(el('span', 'ss-muted ss-controls-sub', 'Run a demo from here: nothing below signs this window in.'));
        const body = el('div', 'ss-controls-body');
        part.body.appendChild(body);
        const draw = () => {
            body.replaceChildren();
            if (entry.error) { body.appendChild(el('div', 'ss-error', entry.error)); body.appendChild(button('Try again', '', () => { entry.error = ''; entry.options = null; draw(); load(); })); return; }
            if (!entry.options) { body.appendChild(el('div', 'ss-hint', 'Loading…')); return; }
            body.appendChild(modeRow());
            body.appendChild(leadsBlock());
        };
        // The page redraws often (state reloads, history polls): answers are drawn into the panel shown now.
        entry.draw = draw;
        const load = () => {
            if (entry.loading) return;
            entry.loading = true;
            api(`/instances/${encodeURIComponent(id)}/controls`).then((answer) => {
                entry.options = answer.leads; entry.demo = answer.demo_mode === true;
                if (!entry.form.fields) entry.form.fields = Object.fromEntries((answer.leads.fields || []).map((f) => [f.id, !!f.default]));
            }, (error) => { entry.error = String(error && error.message || error); }).then(() => { entry.loading = false; entry.draw(); });
        };

        function modeRow() {
            const row = el('div', 'ss-ctl-row');
            const text = el('div', 'ss-ctl-text');
            text.appendChild(el('div', 'ss-ctl-title', 'Mode'));
            text.appendChild(el('div', 'ss-hint', entry.demo
                ? 'Demo: no dev tray, no flow chooser (agentic flows open), no Refresh pill or dev notices. Pages already open pick it up when they next load.'
                : 'Dev: everything for development shows (dev tray, flow chooser, Refresh pill).'));
            row.appendChild(text);
            const seg = el('div', 'ss-seg');
            seg.setAttribute('role', 'radiogroup');
            seg.setAttribute('aria-label', 'Mode');
            for (const [value, label, iconName] of [[false, 'Dev', 'fa-code'], [true, 'Demo', 'fa-display']]) {
                const btn = el('button', `ss-seg-btn${entry.demo === value ? ' active' : ''}`);
                btn.type = 'button';
                btn.setAttribute('role', 'radio');
                btn.setAttribute('aria-checked', String(entry.demo === value));
                btn.appendChild(icon(iconName)); btn.appendChild(el('span', '', ` ${label}`));
                btn.disabled = !!entry.saving;
                btn.addEventListener('click', () => {
                    if (entry.demo === value || entry.saving) return;
                    entry.saving = true; entry.draw();
                    guarded(async () => {
                        try {
                            const answer = await api(`/instances/${encodeURIComponent(id)}/demo-mode`, { method: 'POST', body: { demo: value } });
                            entry.demo = answer.demo_mode === true;
                            toast(entry.demo ? `${instance.org_name || 'The company'} is in demo mode` : `${instance.org_name || 'The company'} is in dev mode`);
                        } finally { entry.saving = false; entry.draw(); }
                    });
                });
                seg.appendChild(btn);
            }
            row.appendChild(seg);
            return row;
        }

        function leadsBlock() {
            const options = entry.options, form = entry.form;
            const block = el('div', 'ss-ctl-leads');
            block.appendChild(el('div', 'ss-ctl-title', 'Issue leads'));
            block.appendChild(el('div', 'ss-hint', 'Each arrives as a real lead does: intake routing and the company\'s new-lead rules run. Made-up phones are 555-01xx and emails @example.com.'));
            const grid = el('div', 'ss-ctl-grid');
            const sourceSelect = el('select', 'ss-select');
            sourceSelect.setAttribute('aria-label', 'Lead source');
            sourceSelect.appendChild(new Option('Random source', ''));
            for (const source of options.sources || []) sourceSelect.appendChild(new Option(source.label, source.id));
            sourceSelect.value = form.source_id;
            sourceSelect.addEventListener('change', () => { form.source_id = sourceSelect.value; form.request = null; });
            const sourceField = field('Source', sourceSelect);
            grid.appendChild(sourceField);
            const count = input(String(form.count), { type: 'number', ariaLabel: 'How many leads' });
            count.min = '1'; count.max = String(options.max || 25); count.inputMode = 'numeric';
            count.addEventListener('input', () => { form.count = Math.round(Number(count.value)); form.request = null; sync(); });
            grid.appendChild(field('How many', count));
            block.appendChild(grid);

            const checks = el('div', 'ss-multi');
            for (const f of options.fields || []) {
                const lab = el('label', 'ss-check');
                const box = el('input'); box.type = 'checkbox'; box.checked = !!form.fields[f.id];
                box.addEventListener('change', () => { form.fields[f.id] = box.checked; form.request = null; sync(); });
                lab.appendChild(box); lab.appendChild(icon(f.icon)); lab.appendChild(el('span', '', f.label));
                checks.appendChild(lab);
            }
            block.appendChild(checks);

            const specific = el('details', 'ss-ctl-specific');
            specific.open = !!form.specific;
            specific.addEventListener('toggle', () => { form.specific = specific.open; form.request = null; sync(); });
            const summary = el('summary', '', 'Specific lead: type its details');
            specific.appendChild(summary);
            const customGrid = el('div', 'ss-ctl-grid');
            for (const [key, label, placeholder] of CUSTOM_FIELDS) {
                const box = input(form.custom[key] || '', { placeholder, ariaLabel: label, tag: key === 'note' ? 'textarea' : 'input' });
                if (key === 'phone') box.inputMode = 'tel';
                if (key === 'email') { box.type = 'email'; box.inputMode = 'email'; }
                box.addEventListener('input', () => { form.custom[key] = box.value; form.request = null; });
                const wrap = field(label, box);
                if (key === 'address' || key === 'note') wrap.classList.add('ss-ctl-wide');
                customGrid.appendChild(wrap);
            }
            specific.appendChild(customGrid);
            specific.appendChild(el('div', 'ss-hint', 'Blank fields are made up. A real phone or email you type can be called, texted or emailed by the company\'s rules.'));
            block.appendChild(specific);

            const actions = el('div', 'ss-ctl-actions');
            const issue = button('Issue lead', 'sbx-btn-primary', () => issueLeads(), 'fa-user-plus');
            actions.appendChild(issue);
            for (const n of [1, 3, 5]) actions.appendChild(button(`${n} random`, '', () => issueLeads({ count: n, random: true }), 'fa-shuffle'));
            block.appendChild(actions);
            const report = el('div', 'ss-ctl-results');
            report.setAttribute('role', 'status');
            report.setAttribute('aria-live', 'polite');
            block.appendChild(report);
            drawResults(report);

            function sync() {
                const n = form.count, max = Number(options.max) || 25;
                const anything = ['name', 'phone', 'email', 'address', 'note'].some((key) => form.fields[key]);
                issue.querySelector('span').textContent = n > 1 ? `Issue ${n} leads` : 'Issue lead';
                issue.disabled = !!entry.busy || !(n >= 1 && n <= max) || !anything;
                sourceField.hidden = !form.fields.source;
                actions.querySelectorAll('button').forEach((btn) => { if (btn !== issue) btn.disabled = !!entry.busy; });
            }
            sync();
            entry.sync = sync;
            return block;
        }

        function drawResults(report) {
            report.replaceChildren();
            if (entry.busy) report.appendChild(el('div', 'ss-hint', 'Issuing…'));
            if (entry.leadError) report.appendChild(el('div', 'ss-error', entry.leadError));
            for (const batch of entry.results.slice(0, 6)) {
                const group = el('div', 'ss-ctl-batch');
                const top = el('div', 'ss-ctl-batch-top');
                top.appendChild(el('strong', '', batch.created === 1 ? '1 lead issued' : `${batch.created} leads issued`));
                top.appendChild(timeNode(batch.at));
                group.appendChild(top);
                for (const lead of batch.leads) {
                    const line = el('div', 'ss-ctl-lead');
                    line.appendChild(el('span', 'ss-ctl-lead-name', lead.name || lead.title || lead.project_id));
                    line.appendChild(el('span', 'ss-muted', [lead.source && `Source: ${lead.source}`, lead.routed ? `Routed to ${lead.routed}` : lead.new_lead && 'New lead, no scope yet', lead.matched && 'matched an existing contact'].filter(Boolean).join(' · ')));
                    group.appendChild(line);
                }
                report.appendChild(group);
            }
        }

        // `random`: the quick buttons, made-up leads from a random source whatever the form says.
        async function issueLeads(quick) {
            if (entry.busy) return;
            const form = entry.form;
            const custom = {};
            if (!quick && form.specific) for (const [key] of CUSTOM_FIELDS) { const value = String(form.custom[key] || '').trim(); if (value) custom[key] = value; }
            const fields = { ...form.fields };
            for (const key of Object.keys(custom)) fields[key] = true;
            if (quick) fields.source = true;
            const payload = { count: quick ? quick.count : form.count, fields, source_id: quick || !fields.source ? '' : form.source_id, custom };
            // A retry of the same form (after an error) makes only the leads still missing; quick buttons are always new.
            const requestId = quick ? uuid() : (form.request ||= uuid());
            entry.busy = true; entry.leadError = '';
            entry.draw();
            try {
                const answer = await api(`/instances/${encodeURIComponent(id)}/leads`, { method: 'POST', body: { ...payload, request_id: requestId } });
                if (!quick) form.request = null;
                entry.results.unshift({ at: new Date().toISOString(), created: answer.created, leads: answer.leads || [] });
            } catch (error) {
                entry.leadError = `${String(error && error.message || error)}${quick ? '' : ' You can retry safely.'}`;
            } finally {
                entry.busy = false;
                entry.draw();
            }
        }

        draw();
        if (!entry.options && !entry.error) load();
        return root;
    }

    // Everyone in the company who can sign in, each with Sign in as (to see it as a crew member, a salesperson…).
    function peopleSection(instance) {
        const part = section('People', 'fa-users', '', false, '');
        part.root.classList.add('ss-people');
        let loaded = false;
        const load = () => {
            if (loaded) return;
            loaded = true;
            part.body.replaceChildren(el('div', 'ss-hint', 'Loading people…'));
            api(`/instances/${encodeURIComponent(instance.id)}/people`).then((answer) => {
                const people = answer.people || [];
                const count = part.root.querySelector('.ss-tl-heading');
                if (count) count.appendChild(el('span', 'ss-tl-count', String(people.length)));
                part.body.replaceChildren();
                if (!people.length) { part.body.appendChild(el('div', 'ss-muted', 'Nobody yet.')); return; }
                for (const person of people) {
                    const row = el('div', 'ss-person');
                    const who = el('div', 'ss-person-who');
                    who.appendChild(el('div', 'ss-person-name', person.name + (person.owner ? ' (owner)' : '')));
                    const detail = [person.title, (person.roles || []).join(', ')].filter(Boolean).join(' · ');
                    if (detail) who.appendChild(el('div', 'ss-person-detail', detail));
                    row.appendChild(who);
                    row.appendChild(button('Sign in as', '', () => guarded(() => openInstance(instance, person.owner ? null : person)), 'fa-right-to-bracket'));
                    part.body.appendChild(row);
                }
            }, (error) => { loaded = false; part.body.replaceChildren(el('div', 'ss-error', String(error && error.message || error))); });
        };
        part.root.addEventListener('toggle', () => { if (part.root.open) load(); });
        return part.root;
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
