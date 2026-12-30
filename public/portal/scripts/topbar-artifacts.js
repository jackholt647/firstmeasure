/* Lazy, extensible search providers for app-level artifacts outside projects/contacts. */
(function(root){
  const cache = new Map();
  const CACHE_MS = 60_000;
  const clean = (...values) => {
    for (const value of values) {
      const text = String(value ?? '').trim();
      if (text) return text;
    }
    return '';
  };
  const array = (value) => Array.isArray(value) ? value : [];
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const docs = (result, key) => array(result?.[key] || result?.documents || result?.items).map((entry) => ({ id:entry?.id, ...object(entry?.data), ...object(entry) }));
  const dateLabel = (value) => {
    const date = new Date(value || '');
    return Number.isFinite(date.getTime()) ? date.toLocaleString([], { dateStyle:'medium', timeStyle:'short' }) : '';
  };
  const money = (cents) => Number.isFinite(Number(cents)) ? new Intl.NumberFormat(undefined, { style:'currency', currency:'USD' }).format(Number(cents) / 100) : '';
  const row = (type, id, title, subtitle, fields, route, raw = {}) => ({
    type, id:clean(id), title:clean(title, TYPE_MAP[type]?.singular, 'Result'), subtitle:clean(subtitle),
    search_text:[title, subtitle, ...array(fields)].map(clean).filter(Boolean).join(' ').toLowerCase(), route, raw
  });

  const TYPES = [
    { id:'project', label:(globalThis.PlatformLanguage?.text("platform","m_19156e80fc8a6e","Projects") ?? "Projects"), singular:'Project', icon:'fa-folder-open' },
    { id:'contact', label:(globalThis.PlatformLanguage?.text("platform","m_6fe082da60f3b0","Contacts") ?? "Contacts"), singular:'Contact', icon:'fa-user' },
    { id:'equipment', label:(globalThis.PlatformLanguage?.text("platform","m_2813f320a63b94","Equipment") ?? "Equipment"), singular:'Equipment', icon:'fa-truck-pickup' },
    { id:'event', label:(globalThis.PlatformLanguage?.text("platform","m_8bd9547de561b6","Events") ?? "Events"), singular:'Event', icon:'fa-calendar-day' },
    { id:'document', label:(globalThis.PlatformLanguage?.text("platform","m_5d7c7ad6033624","Documents") ?? "Documents"), singular:'Document', icon:'fa-file-lines' },
    { id:'scope', label:(globalThis.PlatformLanguage?.text("platform","m_7b531fdbf47e2b","Scopes") ?? "Scopes"), singular:'Scope template', icon:'fa-layer-group' },
    { id:'channel', label:(globalThis.PlatformLanguage?.text("platform","m_dc8b4f6c066b30","Channels") ?? "Channels"), singular:'Channel', icon:'fa-hashtag' },
    { id:'setting', label:(globalThis.PlatformLanguage?.text("platform","m_7d461dc7d355cc","Settings") ?? "Settings"), singular:'Setting', icon:'fa-gear' },
    { id:'user', label:(globalThis.PlatformLanguage?.text("platform","m_50ab7fe67b1e45","Users") ?? "Users"), singular:'User', icon:'fa-user-group' },
    { id:'photo', label:(globalThis.PlatformLanguage?.text("platform","m_be4cfb58b9c4d7","Photos") ?? "Photos"), singular:'Photo', icon:'fa-image' }
  ];
  const TYPE_MAP = Object.fromEntries(TYPES.map((type) => [type.id, type]));

  const providers = {
    user: async ({ orgId }) => {
      const result = await root.PlatformAPI?.users?.list?.(orgId);
      return docs(result, 'users').filter((user) => !user.deleted).map((user) => row(
        'user', user.id, clean(user.name, user.display_name, user.email), clean(user.email, user.title, user.role),
        [user.phone, user.org_permission_level, user.status],
        { tab:'photos_feed', photosView:'activity', user:user.id }, user
      ));
    },
    equipment: async ({ orgId, branchId }) => {
      const result = await root.EquipmentAPI?.units?.(orgId, { branchId });
      return docs(result, 'units').map((unit) => row(
        'equipment', unit.id, clean(unit.name, unit.identifier, unit.serial_number),
        [clean(unit.identifier, unit.serial_number), clean(unit.status)].filter(Boolean).join(' · '),
        [unit.serial_number, unit.type_name, unit.category_name, unit.make, unit.model, unit.ownership],
        { tab:'equipment', equipmentView:'fleet', equipmentItem:unit.id }, unit
      ));
    },
    event: async ({ orgId }) => {
      const result = await root.PlatformAPI?.calendarEvents?.list?.(orgId);
      return docs(result, 'events').map((event) => {
        const start = clean(event.start_at, event.start, event.date);
        return row(
          'event', event.id, clean(event.title, event.project_title, 'Scheduled item'),
          [dateLabel(start), clean(event.project_title, event.project_address)].filter(Boolean).join(' · '),
          [event.description, event.status, event.kind, event.event_type, event.project_id],
          { tab:'scheduling', scheduleView:'day', date:start ? start.slice(0, 10) : '' }, event
        );
      });
    },
    invoice: async ({ orgId }) => {
      const result = await root.PaymentsAPI?.invoices?.listAll?.(orgId);
      return docs(result, 'invoices').map((invoice) => row(
        'document', `invoice:${invoice.id}`, clean(invoice.number, invoice.invoice_number, invoice.title, `Invoice ${invoice.id}`),
        ['Invoice', clean(invoice.project_title, invoice.customer_name), clean(invoice.status), money(invoice.total_cents ?? invoice.amount_cents)].filter(Boolean).join(' · '),
        [invoice.project_id, invoice.customer_email, invoice.due_at, invoice.memo],
        { tab:'financials', financeView:'in', financeRecord:`invoice:${invoice.id}` }, invoice
      ));
    },
    receipt: async ({ orgId }) => {
      const result = await root.PaymentsAPI?.receipts?.listFor?.(orgId, {});
      return docs(result, 'receipts').map((receipt) => row(
        'document', `receipt:${receipt.id}`, clean(receipt.title, receipt.merchant_name, receipt.file_name, `Receipt ${receipt.id}`),
        ['Receipt', clean(receipt.project_title, receipt.vendor), money(receipt.total_cents), clean(receipt.purchase_date)].filter(Boolean).join(' · '),
        [receipt.project_id, receipt.notes, receipt.status],
        { tab:'financials', financeView:'out', financeRecord:`receipt:${receipt.id}` }, receipt
      ));
    },
    // Document templates, opened in Doc Studio.
    document: async ({ orgId }) => {
      const result = await root.DocumentsAPI?.templates?.list?.(orgId);
      return docs(result, 'templates').map((item) => row('document', `template:${item.id}`, clean(item.name, item.title), 'Document template', [item.description, item.kind, item.status], { tab:'documents_studio', studioSection:'templates' }, item));
    },
    // Every company document, opened in the company Documents app's viewer (GP-69). Invoices are found as invoices
    // (they open in the Invoices app) wherever that search is offered.
    company_document: async ({ orgId }) => {
      const result = await root.DocumentsAPI?.documents?.listOrganization?.(orgId);
      // The viewer library says it best once loaded (with an app that uses it); until then the record's own words.
      const words = (value) => clean(value).replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
      const describe = (doc) => root.FMDocViewer?.describe?.(doc) || { typeLabel:words(doc.document_type), statusLabel:words(doc.status), totalCents:0, invoiceId:(object(doc.metadata).payment_invoice === true || /^doc_invoice_/.test(clean(doc.id))) ? 'invoice' : '' };
      return docs(result, 'documents')
        .filter((doc) => clean(doc.status).toLowerCase() !== 'void')
        .filter((doc) => !(offer.sources.has('invoice') && describe(doc).invoiceId))
        .map((doc) => {
          const described = describe(doc);
          const project = object(doc.project);
          return row(
            'document', doc.id, clean(doc.title, described.typeLabel, 'Document'),
            [described.typeLabel || 'Document', clean(project.title, project.address), described.statusLabel, described.totalCents ? money(described.totalCents) : ''].filter(Boolean).join(' · '),
            [project.address, doc.document_type, doc.status, doc.id],
            { tab:'documents', doc:doc.id }, doc
          );
        });
    },
    scope: async ({ orgId, branchId }) => {
      const result = await root.PlatformAPI?.scopes?.list?.(orgId, branchId, { includeDisabled:true });
      return docs(result, 'templates').map((scope) => row(
        'scope', scope.id, clean(scope.name, scope.title), clean(scope.description, scope.status),
        [scope.kind, scope.key],
        { tab:'company_settings', sub:'scope_templates', settingsView:'editor', settingsEntity:`scope:${scope.id}`, scopeTemplateView:'details' }, scope
      ));
    },
    channel: async ({ orgId }) => {
      const result = await root.ChannelsAPI?.channels?.list?.(orgId);
      return docs(result, 'channels').map((channel) => row(
        'channel', channel.id, clean(channel.name, channel.title), clean(channel.topic, channel.description),
        [channel.kind, channel.visibility], { tab:'channels', channel:channel.id }, channel
      ));
    }
  };

  async function providerRows(type, context){
    const provider = providers[type];
    if (!provider) return [];
    const key = `${context.orgId}:${context.branchId}:${type}`;
    const cached = cache.get(key);
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.rows;
    if (cached?.promise) return cached.promise;
    const promise = Promise.resolve(provider(context)).then((rows) => {
      cache.set(key, { at:Date.now(), rows:array(rows) });
      return array(rows);
    }).catch(() => {
      cache.set(key, { at:Date.now(), rows:[] });
      return [];
    });
    cache.set(key, { at:0, rows:[], promise });
    return promise;
  }

  function matches(row, query){
    const tokens = String(query || '').toLowerCase().trim().split(/\s+/).filter(Boolean);
    return tokens.length > 0 && tokens.every((token) => row.search_text.includes(token));
  }

  // What this person's organization has, from the server (platform/search/result-types.ts). Until it
  // has answered, or when it cannot, only the searches every organization has are offered.
  const FALLBACK_OFFER = Object.freeze({ types:['project','contact','setting'], sources:['project','contact','setting'] });
  let offer = { key:'', types:new Set(FALLBACK_OFFER.types), sources:new Set(FALLBACK_OFFER.sources), promise:null };

  function setOffer(key, value){
    offer = { key, types:new Set(array(value?.types).map((id) => clean(id))), sources:new Set(array(value?.sources).map((id) => clean(id))), promise:null };
    return offer;
  }

  async function loadOffered(options = {}){
    const orgId = clean(options.orgId);
    const branchId = clean(options.branchId, 'default');
    const key = `${orgId}:${branchId}`;
    if (offer.key === key && offer.promise) return offer.promise;
    if (offer.key === key && !options.refresh) return offer;
    const loader = root.PlatformAPI?.search?.types;
    if (!orgId || typeof loader !== 'function') return setOffer(key, FALLBACK_OFFER);
    const promise = Promise.resolve(loader(orgId, { branchId }))
      .then((result) => setOffer(key, Array.isArray(result?.types) ? result : FALLBACK_OFFER))
      .catch(() => setOffer(key, FALLBACK_OFFER));
    offer = { ...offer, key, promise };
    return promise;
  }

  // Switching an app or feature, or moving an app, changes what is offered: ask again on the next search.
  ['fm:capabilities:updated', 'fm:app-flags:updated'].forEach((name) => root.addEventListener?.(name, () => { offer = { ...offer, key:'' }; }));

  const offeredType = (id) => offer.types.has(clean(id));
  const available = () => TYPES.filter((type) => offeredType(type.id));

  async function search(query, options = {}){
    const active = new Set(array(options.types).filter(offeredType));
    const context = { orgId:clean(options.orgId), branchId:clean(options.branchId, 'default') };
    const providerTypes = Object.keys(providers)
      .filter((type) => offer.sources.has(type))
      .filter((type) => active.has(type) || (active.has('document') && ['invoice','receipt','company_document'].includes(type)));
    const groups = await Promise.all(providerTypes.map((type) => providerRows(type, context)));
    const settings = active.has('setting')
      ? (root.FirstMateSettingsSearch?.search?.(query, { limit:40 }) || []).map((setting) => row(
          'setting', setting.action || `${setting.section}:${setting.view || ''}`, setting.destinationTitle || setting.title, [setting.tab && setting.tab + ' settings', setting.matchSummary].filter(Boolean).join(' · '),
          [setting.keywords], null, { setting }
        ))
      : [];
    return [...groups.flat().filter((item) => matches(item, query)), ...settings].slice(0, Number(options.limit) || 80);
  }

  // Photos found by what is in them (v1/media-search): asked of the server for each search, not matched here.
  // A project photo opens in its project's Photos tab, an unpaired one in the Photos app.
  async function searchPhotos(query, options = {}){
    const orgId = clean(options.orgId);
    if (!orgId || !offer.sources.has('photo') || typeof root.PlatformAPI?.search?.photos !== 'function') return [];
    const answer = await root.PlatformAPI.search.photos(orgId, { query, limit:options.limit || 24, ...(options.signal ? { signal:options.signal } : {}) });
    if (!answer?.available) return [];
    return array(answer.results).map((photo) => row(
      'photo', photo.media_id, clean(photo.title, 'Photo'), clean(photo.project_title, photo.project_address), [],
      photo.project_id
        ? { project:photo.project_id, projectTab:'photos', projectNote:null, photo:photo.media_id, photoScope:'project' }
        : { tab:'photos_feed', photo:photo.media_id, photoScope:'feed' },
      photo
    ));
  }

  function open(result){
    if (result?.type === 'setting') return root.FirstMateSettingsSearch?.open?.(result.raw?.setting, { source:'global-artifact-search' }) === true;
    if (!result?.route || !root.Portal?.navigation?.navigate) return false;
    root.Portal.navigation.navigate(result.route, { source:`global-${result.type}-search`, ownedKeys:Object.keys(result.route) });
    return true;
  }

  root.FirstMateArtifactSearch = {
    TYPES:Object.freeze(TYPES), type:(id) => TYPE_MAP[id], search, searchPhotos, open, loadOffered, available, offered:offeredType,
    clearCache:() => { cache.clear(); offer = { ...offer, key:'' }; }
  };
})(window);
