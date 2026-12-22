(function(){
  'use strict';

  const runtime = window.FirstMateEmbeddableApps;
  if (!runtime?.registerApp) return;

  // Feedback opens with its assistant (GP-727): docked beside the page or the classic tray, until the person closes it
  // here with the agent button, which is kept for this app (docs/architecture/assistant-dock.md).
  const openAssistantByDefault = () => window.PlatformAssistant?.dock?.setDefault?.('feedback', true);
  openAssistantByDefault();

  function mount(context = {}){
    const root = context.roots?.main || context.root;
    if (!root) return {};
    openAssistantByDefault();
    const navigation = window.Portal?.navigation;
    const feedback = window.FirstMateFeedbackSettings;
    const view = (route = {}) => ['delivery', 'workflow', 'responses'].includes(route.feedbackView) ? route.feedbackView : 'responses';
    // The shared app header (AppChrome.header, as My Contacts, My Projects and Financials: icon and title top left, the
    // Delivery / Workflow / Responses strip, tools on the right) sits above the page and never scrolls with it.
    const shell = document.createElement('div');
    shell.className = 'fm-feedback-app';
    const header = document.createElement('div');
    header.className = 'fm-feedback-header';
    const host = document.createElement('div');
    host.className = 'fm-feedback-host';
    // A full-bleed tab like every other app (GP-71). The whole page is the portal's grey (as My Contacts), cards on it:
    // the shared header's own bottom padding is the one gap above the content, so the host adds none on top, only the
    // header's side inset (22px, 14px where the header uses 14px) and the same at the bottom. On a phone the header ends
    // in its tab strip, so the host gives the 12px under it.
    if (!document.getElementById('fm-feedback-host-style')) {
      const style = document.createElement('style');
      style.id = 'fm-feedback-host-style';
      style.textContent = '.fm-feedback-app{height:100%;display:flex;flex-direction:column;min-height:0}.fm-feedback-header{flex:none}.fm-feedback-header:empty{display:none}.fm-feedback-app{background:var(--fm-bg,#f0f2f5)}.fm-feedback-host{height:100%;flex:1 1 0;min-height:0;overflow:auto;overscroll-behavior:contain;background:var(--fm-bg,#f0f2f5);padding:0 22px 22px;box-sizing:border-box}.fm-feedback-header:empty+.fm-feedback-host{padding-top:22px}.fm-feedback-host>.fb-root{max-width:1600px;margin:0 auto}@media(max-width:800px){.fm-feedback-host{padding:12px 14px 14px}.fm-feedback-header:empty+.fm-feedback-host{padding-top:14px}}';
      document.head.appendChild(style);
    }
    shell.append(header, host);
    root.appendChild(shell);
    feedback.mount(host, {
      headerHost:header,
      orgId: context.orgId || window.__APP?.userOrgId || window.__APP?.orgId,
      branchId: context.branchId || window.Portal?.branchModules?.currentBranchId?.() || window.__APP?.userBranchId || 'default',
      initialView: view(navigation?.read?.()),
      showToast: (title, detail, ok) => {
        const ui = window.Portal?.ui || window.PlatformUI;
        ui?.showToast?.(title, detail, ok);
      },
      onViewChange: (next) => {
        if (!navigation?.applying) navigation?.push?.({ tab:'feedback', feedbackView:next }, { source:'feedback-view', ownedKeys:['feedbackView'] });
      }
    });
    // The assistant knows it is in Feedback (GP-313): the open sub-tab picks its suggested questions
    // (guided_tab_faqs portal.feedback.<sub-tab>), and the settings it sees are the page's.
    const unregisterContext = window.Portal?.assistantContext?.set?.('portal.feedback', () => feedback.context?.(host) || { subtab:view(navigation?.read?.()) });
    const unregisterRoute = navigation?.registerHandler?.(`feedback-view:${context.instanceId || 'main'}`, {
      priority:400,
      apply: (route) => {
        if (route.tab === 'feedback') feedback.setView(host, view(route));
      }
    });
    return {
      destroy(){
        unregisterRoute?.();
        unregisterContext?.();
        feedback.destroy?.(host);
        shell.remove();
      }
    };
  }

  // Delivery, Workflow and Responses are Feedback's sub-tabs (app-groups-and-headers.md): the Apps menu lists them
  // under the app, to open or pin each to the left column.
  window.AppChrome?.registerSubtabs?.('portal.feedback', { param:'feedbackView', icon:'fa-star', items:() => [
    { id:'delivery', title:globalThis.PlatformLanguage?.text("settings","feedback_tab_delivery","Delivery") ?? "Delivery", icon:'fa-paper-plane' },
    { id:'workflow', title:globalThis.PlatformLanguage?.text("settings","feedback_tab_workflow","Workflow") ?? "Workflow", icon:'fa-route' },
    { id:'responses', title:globalThis.PlatformLanguage?.text("settings","feedback_tab_responses","Responses") ?? "Responses", icon:'fa-comments' }
  ] });

  runtime.registerApp({
    id:'portal.feedback', package:'feedback', kind:'portal_tab',
    title:(globalThis.PlatformLanguage?.text("feedback","m_d77e00c8c3f0b8","Feedback") ?? "Feedback"), label:(globalThis.PlatformLanguage?.text("feedback","m_d77e00c8c3f0b8","Feedback") ?? "Feedback"), icon:'fa-star', order:56,
    surfaces:['portal_tab'], regions:['main'], visible:true,
    access:{ capability:'apps.feedback' },
    mount
  });
})();
