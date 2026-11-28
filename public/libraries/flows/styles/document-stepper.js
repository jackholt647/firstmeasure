/* libraries/flows/styles/document-stepper.js
 * The `document_stepper` style (flows phase 4; docs/architecture/flows.md, "What phase 4 built"; decision 18): a document
 * flow (decoded by `document_workflow@1`) played as the document stepper always drew it: the step list, the pinned or
 * collapsible preview, `onStepTitle`, `phoneSteps: 'bottom'`, `onBackFromFirst`, `footer: false` or a host footer, the
 * one-step layout, `fm:doc-workflow:opened`. Until phase 5 the stepper's layout and renderers stay in
 * doc-workflow/firstmate-doc-workflow.js, the one file pages load; this style plays the flow through it, with the
 * switch on (`flows: true`), so it shows the decoded flow's steps, sections and items.
 *
 *   FirstMateFlows.host({ flow, style: 'document_stepper', container, frame: { audience, state, contract, preview,
 *     services, onWrite, onStepState, onComplete, ... } })   // `frame` is what FMDocWorkflow.mount takes
 *   -> { frame: the stepper's handle (destroy, goTo, back, position, refresh, validate) }
 */
(function(){
  const F = window.FirstMateFlows;
  if (!F?.registerStyle) return;
  const here = (() => { try { return document.currentScript?.src ? new URL(document.currentScript.src) : null; } catch (e) { return null; } })();
  const load = (relative) => new Promise((resolve, reject) => {
    const tag = document.createElement('script');
    tag.src = here ? new URL(relative, here).href : `/libraries/${relative.replace(/^\.\.\//, '')}`;
    tag.onload = resolve; tag.onerror = () => reject(new Error('The document stepper could not be loaded.'));
    document.head.appendChild(tag);
  });
  /** The stepper and the plan, loaded when a page that plays a document flow has not loaded them itself. */
  function ready(){
    return Promise.all([
      window.FMDocWorkflow ? null : load('../../doc-workflow/firstmate-doc-workflow.js'),
      window.FirstMateDocumentPlan ? null : load('../document-plan.js')
    ]);
  }
  F.registerStyle('document_stepper', {
    blocks: ['documents'],
    ready,
    mount(host, ctx){
      if (!window.FMDocWorkflow || !window.FirstMateDocumentPlan) throw new Error('The document stepper is not loaded: await the style\'s ready() first.');
      const options = { ...ctx };
      for (const key of ['surface', 'style', 'params', 'L', 'esc', 'flow']) delete options[key];
      // The stored definition rebuilt from the flow (lossless) is what the renderers read as `workflow`.
      return window.FMDocWorkflow.mount(host, { ...options, workflow: window.FirstMateDocumentPlan.stored(ctx.flow), flow: ctx.flow, flows: true });
    }
  });
})();
