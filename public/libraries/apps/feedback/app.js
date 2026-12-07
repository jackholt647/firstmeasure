(function(){
  'use strict';

  const runtime = window.FirstMateEmbeddableApps;
  if (!runtime?.registerApp) return;

  function mount(context = {}){
    const root = context.roots?.main || context.root;
    if (!root) return {};
    const navigation = window.Portal?.navigation;
    const feedback = window.FirstMateFeedbackSettings;
    const view = (route = {}) => ['delivery', 'workflow', 'responses'].includes(route.feedbackView) ? route.feedbackView : 'responses';
    const host = document.createElement('div');
    host.className = 'fm-feedback-host';
    // A full-bleed tab like every other app (GP-71): no grey shell inset around it; the host is the white page and its
    // own scroller, with the portal's usual content inset inside it (12px on a phone, FM-481).
    if (!document.getElementById('fm-feedback-host-style')) {
      const style = document.createElement('style');
      style.id = 'fm-feedback-host-style';
      style.textContent = '.fm-feedback-host{height:100%;overflow:auto;overscroll-behavior:contain;background:#fff;padding:24px;box-sizing:border-box}.fm-feedback-host>.fb-root{max-width:1600px;margin:0 auto}@media(max-width:820px){.fm-feedback-host{padding:12px}}';
      document.head.appendChild(style);
    }
    root.appendChild(host);
    feedback.mount(host, {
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
        host.remove();
      }
    };
  }

  runtime.registerApp({
    id:'portal.feedback', package:'feedback', kind:'portal_tab',
    title:(globalThis.PlatformLanguage?.text("feedback","m_d77e00c8c3f0b8","Feedback") ?? "Feedback"), label:(globalThis.PlatformLanguage?.text("feedback","m_d77e00c8c3f0b8","Feedback") ?? "Feedback"), icon:'fa-star', order:56,
    surfaces:['portal_tab'], regions:['main'], visible:true,
    access:{ capability:'apps.feedback' },
    mount
  });
})();
