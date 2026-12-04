/* Customer portal style variant 4 (GP-478), loaded by boot.js for ?v=4. Optional markup tweaks only:
 * window.CustomerPortalVariant.afterRender(mount) runs after every render of the portal.
 *
 * Nothing here changes what the portal does: it only marks things for v4.css.
 * - The next steps' progress bar: --v4-progress on the overview, the share of steps done.
 * - The summary's title: when it only repeats the project the header already names (title and address), it is
 *   marked so v4.css hides it and the summary card keeps the contact details; with no contact either, the card goes.
 */
(function(){
  function text(node){
    return String((node && node.textContent) || '').replace(/\s+/g, ' ').trim().toLowerCase();
  }
  function apply(mount){
    if (!mount || !mount.querySelector) return;
    var overview = mount.querySelector('.cp-overview');
    if (overview) {
      var steps = overview.querySelectorAll('.cp-step').length;
      var done = overview.querySelectorAll('.cp-step.complete').length;
      overview.style.setProperty('--v4-progress', steps ? Math.round(done / steps * 100) + '%' : '0%');
    }
    var summary = mount.querySelector('.cp-project-summary');
    if (summary) {
      var headerProject = mount.querySelector('.cp-header-actions .cp-project-id');
      var title = text(summary.querySelector('.cp-title'));
      var address = text(summary.querySelector('.cp-address'));
      var headerTitle = text(headerProject && headerProject.querySelector('strong'));
      var headerAddress = text(headerProject && headerProject.querySelector('.cp-project-address'));
      var repeats = !!title && (title === headerTitle || title === headerAddress) && (!address || address === headerAddress || address === headerTitle);
      summary.classList.toggle('v4-title-in-header', repeats);
      summary.classList.toggle('v4-empty', repeats && !summary.querySelector('.cp-customer-card'));
    }
  }
  window.CustomerPortalVariant = { afterRender: apply };
  // This script can arrive after the first render: mark what is already drawn.
  var drawn = document.getElementById('customerPortalApp');
  if (drawn && drawn.querySelector('.cp-tabs')) apply(drawn);
})();
