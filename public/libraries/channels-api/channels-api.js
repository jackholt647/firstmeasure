/* libraries/channels-api/channels-api.js
 * Browser client for /v1/channels — internal team messaging (channels, threads,
 * reactions, DMs, project messages).
 *
 * Keep all channels URL construction and JSON request handling here; UI code
 * (channels-ui, apps) should call ChannelsAPI rather than fetch directly.
 */
(function(){
  const root = window;
  if (root.ChannelsAPI) return;
  const APP = root.__APP || {};

  const state = { baseUrl: '' };

  function cleanText(value){
    return String(value ?? '').trim();
  }

  function defaultBaseUrl(){
    if (APP.channelsApiBase) return cleanText(APP.channelsApiBase).replace(/\/+$/, '');
    if (APP.platformApiBase) return cleanText(APP.platformApiBase).replace(/\/+$/, '').replace(/\/v1\/platform$/, '/v1/channels');
    const host = cleanText(location.hostname).toLowerCase();
    if (host === '127.0.0.1' || host === 'localhost' || host === '10.0.2.2') {
      return `${location.origin}/v1/channels`;
    }
    return `${location.origin}/v1/channels`;
  }

  function baseUrl(){
    if (!state.baseUrl) state.baseUrl = defaultBaseUrl();
    return state.baseUrl;
  }

  function configure(options = {}){
    if (options.baseUrl) state.baseUrl = cleanText(options.baseUrl).replace(/\/+$/, '');
    return api;
  }

  function cookieValue(name){
    const target = `${encodeURIComponent(name)}=`;
    return document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(target))?.slice(target.length) || '';
  }

  function csrfToken(){
    const sessionName = String(window.__APP?.platformSessionCookieName || 'fm_platform_session').trim();
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(sessionName)) return '';
    const prefix = sessionName + '_csrf=';
    const value = document.cookie.split(';').map(part => part.trim()).find(part => part.startsWith(prefix));
    try { return value ? decodeURIComponent(value.slice(prefix.length)) : ''; }
    catch { return ''; }
  }

  /** What a person is told when the server cannot be reached: a read is not on the device, a change was not made. */
  function noConnectionText(method){
    const words = (key, english) => root.PlatformLanguage?.text?.('shared', key, english) ?? english;
    return ['GET', 'HEAD'].includes(method)
      ? words('offline_not_on_device', 'This is not saved on this device. Connect to the internet to see it.')
      : words('offline_change_needs_connection', 'This needs a connection. Nothing was saved.');
  }

  async function request(path, options = {}){
    const method = cleanText(options.method || 'GET').toUpperCase();
    const isForm = options.body instanceof FormData;
    const body = options.body == null || isForm || typeof options.body === 'string'
      ? options.body
      : JSON.stringify(options.body);
    const headers = {
      Accept: 'application/json',
      ...(body && !isForm ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    };
    const csrf = csrfToken();
    if (csrf && !['GET', 'HEAD', 'OPTIONS'].includes(method)) headers['X-Platform-CSRF'] = csrf;
    let res;
    try {
      res = await fetch(`${baseUrl()}/${cleanText(path).replace(/^\/+/, '')}`, {
        method,
        body,
        headers,
        cache: 'no-store',
        credentials: 'include',
        signal: options.signal
      });
    } catch (failure) {
      // No answer at all (docs/architecture/offline.md): say what a person can act on instead of "Failed to fetch".
      // The error keeps no status, which is how unreachable() knows it.
      if (failure?.name === 'AbortError') throw failure;
      const error = new Error(noConnectionText(method));
      error.offline = true;
      error.cause = failure;
      throw error;
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) {}
    if (!res.ok || data?.ok === false) {
      const error = new Error((cleanText(data?.error) === 'offline_unavailable' ? noConnectionText(method) : cleanText(data?.message || data?.error)) || `Channels API request failed (${res.status})`);
      if (cleanText(data?.error) === 'offline_unavailable') error.offline = true;
      error.status = res.status;
      error.data = data;
      throw error;
    }
    return data;
  }

  const enc = (value) => encodeURIComponent(cleanText(value));
  const orgPath = (orgId, suffix = '') => `organizations/${enc(orgId)}${suffix}`;

  function queryString(params = {}){
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
    }
    const encoded = search.toString();
    return encoded ? `?${encoded}` : '';
  }

  /*
   * Offline (docs/architecture/offline.md). A project's channel is found or made with a POST, which a device
   * without a connection cannot send. The channel is then taken from what the device holds: the read-only
   * lookup by project (saved, or made for a project that was created on this device), else the channel list.
   * With neither, the failure of the request that was tried is thrown, as before.
   */
  const hex = (bytes) => { const values = new Uint8Array(bytes); if (window.crypto?.getRandomValues) window.crypto.getRandomValues(values); else values.forEach((_, index) => { values[index] = Math.floor(Math.random() * 256); }); return [...values].map((value) => value.toString(16).padStart(2, '0')).join(''); };
  const uploadIds = new WeakMap();
  function uploadIdsFor(file, channelId){
    const made = () => ({ attachment: `att_${hex(16)}`, media: `media_${hex(8)}` });
    if (!file || typeof file !== 'object') return made();
    if (!uploadIds.has(file)) uploadIds.set(file, new Map());
    const byChannel = uploadIds.get(file);
    const key = cleanText(channelId);
    if (!byChannel.has(key)) byChannel.set(key, made());
    return byChannel.get(key);
  }
  const LOCAL_CHANNEL = 'chan_local_';
  const isLocalChannel = (channelId) => cleanText(channelId).startsWith(LOCAL_CHANNEL);
  const unreachable = (error) => !Number(error?.status || 0) || cleanText(error?.data?.error) === 'offline_unavailable';
  async function projectChannelOnDevice(orgId, projectId, error){
    if (!unreachable(error)) throw error;
    try {
      const found = await request(orgPath(orgId, `/channels/project/${enc(projectId)}`));
      if (found?.channel?.id) return { ...found, offline: true };
    } catch (e) {}
    try {
      const listed = await request(orgPath(orgId, '/channels'));
      const channel = (listed?.channels || []).find((item) => cleanText(item?.project_id) === cleanText(projectId));
      if (channel?.id) return { ok: true, channel, offline: true };
    } catch (e) {}
    // The channel is not on this device: that, not the request that could not be sent, is what a person is told.
    if (error?.offline) error.message = noConnectionText('GET');
    throw error;
  }
  /** A contact's notes thread (GP-523) without a connection: only the read-only lookup, saved on this device. */
  async function contactChannelOnDevice(orgId, contactId, error){
    if (!unreachable(error)) throw error;
    try {
      const found = await request(orgPath(orgId, `/channels/contact/${enc(contactId)}`));
      if (found?.channel?.id) return { ...found, offline: true };
    } catch (e) {}
    if (error?.offline) error.message = noConnectionText('GET');
    throw error;
  }

  const api = {
    configure,
    baseUrl,
    request,
    unreachable,
    isLocalChannel,

    directory: {
      list: (orgId) => request(orgPath(orgId, '/directory'))
    },
    gifs: {config:orgId=>request(orgPath(orgId,'/gifs/config'))},

    channels: {
      discover: (orgId) => request(orgPath(orgId, '/channels/discover')),
      join: (orgId, channelId) => request(orgPath(orgId, `/channels/${enc(channelId)}/join`), {method:'POST'}),
      setRole: (orgId, channelId, userId, role) => request(orgPath(orgId, `/channels/${enc(channelId)}/members/${enc(userId)}`), {method:'PATCH',body:{role}}),
      list: (orgId, params = {}) => request(orgPath(orgId, `/channels${queryString(params)}`)),
      create: (orgId, input) => request(orgPath(orgId, '/channels'), { method: 'POST', body: input }),
      get: (orgId, channelId) => request(orgPath(orgId, `/channels/${enc(channelId)}`)),
      update: (orgId, channelId, patch) => request(orgPath(orgId, `/channels/${enc(channelId)}`), { method: 'PATCH', body: patch }),
      archive: (orgId, channelId) => request(orgPath(orgId, `/channels/${enc(channelId)}/archive`), { method: 'POST' }),
      unarchive: (orgId, channelId) => request(orgPath(orgId, `/channels/${enc(channelId)}/unarchive`), { method: 'POST' }),
      ensurePhoto: (orgId, mediaId) => request(orgPath(orgId, `/channels/photo/${enc(mediaId)}`), { method: 'POST' }),
      ensureDocument: (orgId, input) => request(orgPath(orgId, '/channels/document'), { method: 'POST', body: input }),
      ensureProject: (orgId, projectId) => request(orgPath(orgId, `/channels/project/${enc(projectId)}`), { method: 'POST' })
        .catch((error) => projectChannelOnDevice(orgId, projectId, error)),
      // A contact's own notes thread (GP-523): found or made, with the contact's access.
      ensureContact: (orgId, contactId) => request(orgPath(orgId, `/channels/contact/${enc(contactId)}`), { method: 'POST' })
        .catch((error) => contactChannelOnDevice(orgId, contactId, error)),
      // The contact's notes thread as the caller already sees it, without making or joining it (404 when there is none).
      contact: (orgId, contactId) => request(orgPath(orgId, `/channels/contact/${enc(contactId)}`)),
      addMembers: (orgId, channelId, userIds) => request(orgPath(orgId, `/channels/${enc(channelId)}/members`), { method: 'POST', body: { user_ids: userIds } }),
      removeMember: (orgId, channelId, userId) => request(orgPath(orgId, `/channels/${enc(channelId)}/members/${enc(userId)}`), { method: 'DELETE' }),
      setNotifyLevel: (orgId, channelId, userId, level) => request(orgPath(orgId, `/channels/${enc(channelId)}/members/${enc(userId)}`), { method: 'PATCH', body: { notify_level: level } })
    },

    messages: {
      noteAuthors: (orgId, channelId) => request(orgPath(orgId, `/channels/${enc(channelId)}/note-authors`)),
      updateVisibility: (orgId, messageId, input) => request(orgPath(orgId, `/messages/${enc(messageId)}/visibility`), { method:'PATCH', body:input }),
      list: (orgId, channelId, params = {}) => request(orgPath(orgId, `/channels/${enc(channelId)}/messages${queryString(params)}`)),
      post: (orgId, channelId, input) => request(orgPath(orgId, `/channels/${enc(channelId)}/messages`), { method: 'POST', body: input }),
      // A message addressed by project: the server finds or makes the channel. For a project whose channel
      // the device does not know yet (the project was created without a connection).
      postToProject: (orgId, projectId, input) => request(orgPath(orgId, `/channels/project/${enc(projectId)}/messages`), { method: 'POST', body: input }),
      // A message addressed by contact: the server finds or makes the contact's notes thread (GP-523).
      postToContact: (orgId, contactId, input) => request(orgPath(orgId, `/channels/contact/${enc(contactId)}/messages`), { method: 'POST', body: input }),
      get: (orgId, messageId) => request(orgPath(orgId, `/messages/${enc(messageId)}`)),
      edit: (orgId, messageId, input) => request(orgPath(orgId, `/messages/${enc(messageId)}`), { method: 'PATCH', body: input }),
      remove: (orgId, messageId) => request(orgPath(orgId, `/messages/${enc(messageId)}`), { method: 'DELETE' }),
      restore: (orgId, messageId) => request(orgPath(orgId, `/messages/${enc(messageId)}/restore`), { method: 'POST' }),
      revisions: (orgId, messageId) => request(orgPath(orgId, `/messages/${enc(messageId)}/revisions`)),
      translate: (orgId, messageId) => request(orgPath(orgId, `/messages/${enc(messageId)}/translation`), { method: 'POST' }),
      thread: (orgId, messageId, params = {}) => request(orgPath(orgId, `/messages/${enc(messageId)}/thread${queryString(params)}`)),
      react: (orgId, messageId, emoji, on = true) => request(orgPath(orgId, `/messages/${enc(messageId)}/reactions`), { method: 'PUT', body: { emoji, on } }),
      shareNote: (orgId, messageId) => request(orgPath(orgId, `/messages/${enc(messageId)}/share-note`), {method:"POST", body:{}}),
      pin: (orgId, messageId) => request(orgPath(orgId, `/messages/${enc(messageId)}/pin`), { method: 'POST' }),
      unpin: (orgId, messageId) => request(orgPath(orgId, `/messages/${enc(messageId)}/unpin`), { method: 'POST' })
    },

    preferences: {
      get: (orgId) => request(orgPath(orgId, '/preferences')),
      collaboration: (orgId) => request(orgPath(orgId, '/collaboration-preferences')),
      updateCollaboration: (orgId, patch) => request(orgPath(orgId, '/collaboration-preferences'), { method: 'PATCH', body: patch })
    },

    pins: {
      list: (orgId, channelId, params = {}) => request(orgPath(orgId, `/channels/${enc(channelId)}/pins${queryString(params)}`)),
      // The notes pinned on a project, without making or joining its thread (the crew job view).
      project: (orgId, projectId) => request(orgPath(orgId, `/projects/${enc(projectId)}/pinned-notes`))
    },

    saved: {
      list: (orgId) => request(orgPath(orgId, '/saved')),
      add: (orgId, messageId) => request(orgPath(orgId, `/saved/${enc(messageId)}`), { method: 'PUT' }),
      remove: (orgId, messageId) => request(orgPath(orgId, `/saved/${enc(messageId)}`), { method: 'DELETE' })
    },

    readState: {
      markRead: (orgId, channelId, lastReadSeq) => request(orgPath(orgId, `/channels/${enc(channelId)}/read`), { method: 'POST', body: { last_read_seq: lastReadSeq } }),
      markUnread: (orgId, channelId, seq) => request(orgPath(orgId, `/channels/${enc(channelId)}/unread`), { method: 'POST', body: { seq } }),
      markAllRead: (orgId) => request(orgPath(orgId, '/read-all'), { method: 'POST', body: {} }),
      undo: (orgId, operationId) => request(orgPath(orgId, `/read-operations/${enc(operationId)}/undo`), { method: 'POST', body: {} }),
      unreads: (orgId) => request(orgPath(orgId, '/unreads')),
      messages: (orgId, params = {}) => request(orgPath(orgId, `/unreads/messages${queryString(params)}`)),
      inbox: (orgId, params = {}) => request(orgPath(orgId, `/inbox${params.limit ? `?limit=${encodeURIComponent(params.limit)}` : ''}`)),
      inboxRead: (orgId, entry) => request(orgPath(orgId, '/inbox/read'), {method:'POST', body:{entry_id:entry.entry_id,message_id:entry.message_id,kind:entry.kind}}),
      inboxSeen: (orgId) => request(orgPath(orgId, '/inbox/seen'), { method:'POST', body:{} })
    },

    activity: {
      list: (orgId, params = {}) => request(orgPath(orgId, `/activity${queryString(params)}`)),
      update: (orgId, itemId, patch) => request(orgPath(orgId, `/activity/${enc(itemId)}`), { method:'PATCH', body:patch }),
      readAll: (orgId) => request(orgPath(orgId, '/activity/read-all'), { method:'POST', body:{} })
    },

    threads: {
      list: (orgId) => request(orgPath(orgId, '/threads')),
      subscribe: (orgId, rootMessageId, following = true, notifyLevel = 'all') => request(
        orgPath(orgId, `/threads/${enc(rootMessageId)}/subscription`),
        { method:'PUT', body:{ following, notify_level:notifyLevel } }
      ),
      markRead: (orgId, rootMessageId, lastReplySeq) => request(
        orgPath(orgId, `/threads/${enc(rootMessageId)}/read`),
        { method:'POST', body:{ last_reply_seq:lastReplySeq } }
      )
    },

    compose: {polish:(orgId,channelId,input,options={})=>request(orgPath(orgId,`/channels/${enc(channelId)}/compose/polish`),{method:'POST',body:input,signal:options.signal})},

    drafts: {
      get: (orgId, draftKey) => request(orgPath(orgId, `/drafts/${enc(draftKey)}`)),
      save: (orgId, draftKey, input) => request(orgPath(orgId, `/drafts/${enc(draftKey)}`), { method:'PUT', body:input }),
      remove: (orgId, draftKey) => request(orgPath(orgId, `/drafts/${enc(draftKey)}`), { method:'DELETE' })
    },

    scheduled: {
      list: (orgId) => request(orgPath(orgId, '/scheduled-messages')),
      create: (orgId, input) => request(orgPath(orgId, '/scheduled-messages'), { method:'POST', body:input }),
      update: (orgId, scheduledId, patch) => request(orgPath(orgId, `/scheduled-messages/${enc(scheduledId)}`), { method:'PATCH', body:patch }),
      remove: (orgId, scheduledId) => request(orgPath(orgId, `/scheduled-messages/${enc(scheduledId)}`), { method:'DELETE' })
    },

    reminders: {
      list: (orgId) => request(orgPath(orgId, '/reminders')),
      create: (orgId, messageId, remindAt) => request(orgPath(orgId, `/messages/${enc(messageId)}/reminders`), { method:'POST', body:{ remind_at:remindAt } }),
      remove: (orgId, reminderId) => request(orgPath(orgId, `/reminders/${enc(reminderId)}`), { method:'DELETE' })
    },

    tabs: {
      list: (orgId, channelId) => request(orgPath(orgId, `/channels/${enc(channelId)}/tabs`)),
      create: (orgId, channelId, input) => request(orgPath(orgId, `/channels/${enc(channelId)}/tabs`), { method:'POST', body:input }),
      update: (orgId, channelId, tabId, patch) => request(orgPath(orgId, `/channels/${enc(channelId)}/tabs/${enc(tabId)}`), { method:'PATCH', body:patch }),
      remove: (orgId, channelId, tabId) => request(orgPath(orgId, `/channels/${enc(channelId)}/tabs/${enc(tabId)}`), { method:'DELETE' })
    },

    folders: {
      list: (orgId, channelId) => request(orgPath(orgId, `/channels/${enc(channelId)}/folders`)),
      create: (orgId, channelId, input) => request(orgPath(orgId, `/channels/${enc(channelId)}/folders`), { method:'POST', body:input }),
      update: (orgId, channelId, folderId, patch) => request(orgPath(orgId, `/channels/${enc(channelId)}/folders/${enc(folderId)}`), { method:'PATCH', body:patch }),
      remove: (orgId, channelId, folderId) => request(orgPath(orgId, `/channels/${enc(channelId)}/folders/${enc(folderId)}`), { method:'DELETE' })
    },

    resources: {
      list: (orgId, channelId, params = {}) => request(orgPath(orgId, `/channels/${enc(channelId)}/resources${queryString(params)}`)),
      add: (orgId, channelId, input) => request(orgPath(orgId, `/channels/${enc(channelId)}/resources`), { method:'POST', body:input }),
      remove: (orgId, channelId, refId) => request(orgPath(orgId, `/channels/${enc(channelId)}/resources/${enc(refId)}`), { method:'DELETE' })
    },

    todos: {
      fromMessage: (orgId, messageId, input = {}) => request(orgPath(orgId, `/messages/${enc(messageId)}/action-items`), { method:'POST', body:input })
    },

    sidebarSections: {
      list: (orgId) => request(orgPath(orgId, '/sidebar-sections')),
      save: (orgId, sectionId, input) => request(orgPath(orgId, `/sidebar-sections/${enc(sectionId)}`), { method:'PUT', body:input }),
      remove: (orgId, sectionId) => request(orgPath(orgId, `/sidebar-sections/${enc(sectionId)}`), { method:'DELETE' })
    },

    huddles: {
      manage: (orgId,huddleId,input) => request(orgPath(orgId, `/huddles/${enc(huddleId)}/settings`),{method:"PATCH",body:input}),
      invite: (orgId, huddleId, userIds) => request(orgPath(orgId, `/huddles/${enc(huddleId)}/invite`), { method:'POST', body:{user_ids:userIds} }),
      removeParticipant: (orgId, huddleId, userId) => request(orgPath(orgId, `/huddles/${enc(huddleId)}/participants/${enc(userId)}`), { method:'DELETE' }),
      create: (orgId, channelId, input = {}) => request(orgPath(orgId, `/channels/${enc(channelId)}/huddles`), { method:'POST', body:input }),
      get: (orgId, huddleId) => request(orgPath(orgId, `/huddles/${enc(huddleId)}`)),
      join: (orgId, huddleId) => request(orgPath(orgId, `/huddles/${enc(huddleId)}/join`), { method:'POST', body:{} }),
      leave: (orgId, huddleId) => request(orgPath(orgId, `/huddles/${enc(huddleId)}/leave`), { method:'POST', body:{} }),
      end: (orgId, huddleId) => request(orgPath(orgId, `/huddles/${enc(huddleId)}/end`), { method:'POST', body:{} }),
      mediaState: (orgId, huddleId, input) => request(orgPath(orgId, `/huddles/${enc(huddleId)}/media-state`), { method:'PATCH', body:input }),
      recording: (orgId, huddleId, attachmentId) => request(orgPath(orgId, `/huddles/${enc(huddleId)}/recording`), { method:'POST', body:{ attachment_id:attachmentId } }),
      signals: (orgId, huddleId, peerId, after = 0) => request(orgPath(orgId, `/huddles/${enc(huddleId)}/signals${queryString({ peer_id:peerId, after })}`)),
      signal: (orgId, huddleId, input) => request(orgPath(orgId, `/huddles/${enc(huddleId)}/signals`), { method:'POST', body:input })
    },

    typing: {
      note: (orgId, channelId, typing = true) => request(orgPath(orgId, `/channels/${enc(channelId)}/typing`), { method: 'POST', body: {typing} })
    },

    search: (orgId, q, params = {}) => request(orgPath(orgId, `/search${queryString({ q, ...params })}`)),

    uploads: {
      // options.deviceIds: the attachment and its media are named here, not by the server, so the file can be
      // kept without a connection and the note that follows can name it (docs/architecture/offline.md,
      // "Uploads of other apps"). The same file sent again to the same channel carries the same ids.
      send: (orgId, file, channelId, options = {}) => {
        const form = new FormData();
        form.append('file', file, file.name || 'upload');
        if (channelId) form.append('channel_id', channelId);
        if (options.deviceIds) {
          const ids = uploadIdsFor(file, channelId);
          form.append('attachment_id', ids.attachment);
          form.append('media_id', ids.media);
        }
        return request(orgPath(orgId, '/uploads'), { method: 'POST', body: form });
      }
    },

    // `variant` names a smaller copy to show in a page (`thumb_320`, `thumb_640`); an image that has none is
    // served from its original. Without it, the file itself: what a link opens and a player plays.
    mediaFileUrl: (orgId, mediaId, variant = '') => {
      const platformBase = APP.platformApiBase
        ? cleanText(APP.platformApiBase).replace(/\/+$/, '')
        : baseUrl().replace(/\/v1\/channels$/, '/v1/platform');
      return `${platformBase}/organizations/${enc(orgId)}/media/${enc(mediaId)}/file${variant ? `?variant=${enc(variant)}` : ''}`;
    }
  };

  api.feed = {
    polish: (orgId,input,options={}) => request(orgPath(orgId,'/feed/compose/polish'),{method:'POST',body:input,signal:options.signal}),
    catalog: (orgId,departmentId='') => request(orgPath(orgId, '/feed/catalog')+(departmentId?`?department_id=${enc(departmentId)}`:'')),
    team: orgId => request(orgPath(orgId, '/feed/team')),
    row: (orgId, id) => request(orgPath(orgId, `/feed/posts/${enc(id)}/row`)),
    publish: (orgId, id) => request(orgPath(orgId, `/feed/posts/${enc(id)}/publish`), {method:'POST',body:{}}),
    pin: (orgId, id, pinned) => request(orgPath(orgId, `/feed/posts/${enc(id)}/pin`), {method:'PUT',body:{pinned}}),
    createPost: (orgId, body) => request(orgPath(orgId, '/feed/posts/manual'), {method:'POST',body}),
    settings: orgId => request(orgPath(orgId, '/feed/settings')),
    saveSettings: (orgId, body) => request(orgPath(orgId, '/feed/settings'), {method:'PUT',body}),
    authorize: (orgId, refs,department_id='') => request(orgPath(orgId, '/feed/authorize'), {method:'POST',body:{refs,department_id}}),
    lookup: (orgId, refs) => request(orgPath(orgId, '/feed/posts/lookup'), {method:'POST',body:{refs}}),
    upload: (orgId, id, file) => { const body=new FormData();body.append('file',file,file.name);return request(orgPath(orgId, `/feed/posts/${enc(id)}/uploads`),{method:'POST',body}); },
    resolve: (orgId, refs) => request(orgPath(orgId, '/feed/posts/resolve'), {method:'POST',body:{refs}}),
    thread: (orgId, id) => request(orgPath(orgId, `/feed/posts/${enc(id)}`)),
    comment: (orgId, id, body) => request(orgPath(orgId, `/feed/posts/${enc(id)}/comments`), {method:'POST',body}),
    react: (orgId, id, emoji, on) => request(orgPath(orgId, `/feed/messages/${enc(id)}/reactions`), {method:'POST',body:{emoji,on}}),
    edit: (orgId, id, body) => request(orgPath(orgId, `/feed/messages/${enc(id)}`), {method:'PATCH',body:typeof body==='string'?{text:body}:body}),
    remove: (orgId, id) => request(orgPath(orgId, `/feed/messages/${enc(id)}`), {method:'DELETE'}),
    restore: (orgId,id) => request(orgPath(orgId, `/feed/messages/${enc(id)}/restore`),{method:'POST'}),
    share: (orgId, id, channel_id, text='') => request(orgPath(orgId, `/feed/messages/${enc(id)}/share`), {method:'POST',body:{channel_id,text}})
  };
  root.ChannelsAPI = api;
})();
