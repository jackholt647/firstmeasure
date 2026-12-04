/* Customer portal style variant 2 (GP-478), loaded by boot.js for ?v=2. Optional markup tweaks only:
 * window.CustomerPortalVariant.afterRender(mount) runs after every render of the portal.
 *
 * The next steps card draws a progress bar (v2.css) from --v2-progress: the share of steps done, the same count
 * as the "2/9" beside its title. The customer's contact details move from above the summary into the foot of that
 * card (the summary's title repeats the header's project, so v2.css hides it on a desktop). Nothing else changes. */
(function(){
  function apply(mount){
    var overview = mount && mount.querySelector && mount.querySelector('[data-cp-overview]');
    if (!overview) return;
    var steps = overview.querySelectorAll('.cp-step');
    var done = overview.querySelectorAll('.cp-step.complete');
    var share = steps.length ? Math.round(done.length / steps.length * 100) : 0;
    var value = share + '%';
    if (overview.style.getPropertyValue('--v2-progress') !== value) overview.style.setProperty('--v2-progress', value);
    var summary = mount.querySelector('.cp-project-summary');
    var contact = summary && summary.querySelector('.cp-customer-card');
    if (contact) {
      overview.appendChild(contact);
      summary.classList.add('v2-contact-moved');
    }
  }
  window.CustomerPortalVariant = { afterRender: apply };
  // This script can arrive after the portal's first render: apply once to what is already drawn.
  apply(document.getElementById('customerPortalApp'));
})();
