/* Communications' platform widgets (docs/architecture/platform-widgets.md, communications-app.md): the inbox, one
 * conversation, a new message and call lists, each the very piece the Communications tab and a project's Comms tab are
 * built from (libraries/apps/comms/kit.js, workspace.js). The piece fits itself to its own width; nothing is drawn,
 * timed or styled here, and nothing is sent until the person presses Send. */
(function(global){
  'use strict';
  const text = (value) => String(value ?? '').trim();
  const t = (key, english) => global.PlatformLanguage?.text?.('comms', key, english) ?? english;

  /* Mounts what `show(root, config, state, projectId)` returns ({ setActive, refresh, destroy, state }) for as long as the
     widget lives, and again when it is given another configuration (a dashboard moved to another project). */
  function attach(name, show){
    global.FirstMateWidgets.attachRenderer(`comms.${name}`, '1', async (root, { config, reference, state, visible }) => {
      let piece = null, drawn = '', shown = visible;
      const mount = async (saved) => {
        drawn = JSON.stringify(config);
        piece = await show(root, { ...config }, saved || {}, text(config.project_id || reference.target?.projectId));
        piece.setActive?.(shown);
      };
      await mount(state);
      return {
        async refresh(){
          if (JSON.stringify(config) === drawn) return piece.refresh?.();
          piece.destroy();
          return mount();
        },
        setVisible(value){ shown = !!value; piece.setActive?.(shown); },
        serialize:() => piece.state?.() || {},
        destroy:() => piece.destroy()
      };
    });
  }
  async function inbox(root, options){
    const ui = global.Portal?.CommunicationsUI;
    if (!ui?.inbox) throw Error(t('kit_unavailable', 'Communications is unavailable here.'));
    return (await ui.inbox()).mount(root, { surface:'widget', ...options });
  }
  const piece = (handle, state) => ({ setActive:handle.setActive, refresh:handle.refresh, destroy:handle.destroy, state });

  attach('inbox', async (root, config, saved, projectId) => {
    const handle = await inbox(root, { projectId, view:saved.view || config.view, channel:saved.channel ?? config.channel, conversation:saved.conversation, conversationChannel:saved.conversation_channel });
    return piece(handle, () => { const now = handle.context(); return { view:now.comms_view || '', channel:now.comms_channel || '', conversation:now.conversation_id || '', conversation_channel:now.conversation_channel || '' }; });
  });
  attach('conversation', async (root, config, saved, projectId) => {
    if (!text(config.conversation_id)) throw Error(t('kit_choose_conversation', 'Choose a conversation.'));
    return piece(await inbox(root, { solo:true, projectId, conversation:config.conversation_id, conversationChannel:config.channel }));
  });
  attach('compose', async (root, config, saved, projectId) => {
    const handle = await inbox(root, { solo:true, projectId });
    handle.compose({ channel:config.channel || 'email', push:false, ...(text(config.to) ? { to:text(config.to).split(/[,;]\s*/).filter(Boolean) } : {}), ...(config.subject ? { subject:config.subject } : {}), ...(config.text ? { text:config.text } : {}) });
    return piece(handle);
  });
  attach('call_lists', async (root, config) => {
    const calls = global.Portal?.CommunicationsWorkspace;
    if (!calls?.mountView) throw Error(t('kit_unavailable', 'Communications is unavailable here.'));
    const handle = calls.mountView(root, 'lists', { ...(text(config.list) ? { listId:text(config.list) } : {}) });
    return { refresh:() => handle.refresh?.(), destroy:() => handle.destroy() };
  });
})(window);
