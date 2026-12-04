/* Customer portal style variant 3 (GP-478), loaded by boot.js for ?v=3. Optional markup tweaks only:
 * window.CustomerPortalVariant.afterRender(mount) runs after every render of the portal.
 *
 * Three small additions, all redone on every render (the portal redraws #customerPortalApp each time):
 * - a progress bar under the "Next steps" heading, from how many steps are complete;
 * - the summary's title and address are hidden when they only repeat the project the header already names
 *   (the contact details stay). A project with its own title keeps it;
 * - a class on the Summary tab's panel, so the CSS can put the next steps first. */
(function(){
  function text(node){
    return String(node && node.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
  }
  function progressBar(mount){
    mount.querySelectorAll('[data-cp-overview]').forEach(function(overview){
      var steps = overview.querySelectorAll('.cp-step');
      var head = overview.querySelector('.cp-overview-head');
      if (!head || !steps.length) return;
      var done = overview.querySelectorAll('.cp-step.complete').length;
      var bar = overview.querySelector('.v3-progress');
      if (!bar) {
        bar = document.createElement('div');
        bar.className = 'v3-progress';
        bar.setAttribute('aria-hidden', 'true');
        bar.appendChild(document.createElement('i'));
        head.insertAdjacentElement('afterend', bar);
      }
      bar.firstChild.style.width = Math.round(done / steps.length * 100) + '%';
    });
  }
  function sameAsHeader(mount){
    var summary = mount.querySelector('.cp-project-summary');
    if (!summary) return;
    var headerProject = mount.querySelector('.cp-header-actions .cp-project-id strong');
    var title = summary.querySelector('.cp-title');
    var repeats = !!(headerProject && title && text(headerProject) === text(title));
    summary.classList.toggle('v3-same-as-header', repeats && !!summary.querySelector('.cp-customer-card'));
  }
  // The summary's parts are laid out together by v3.css (next steps first); mark the panel that holds them.
  function summaryPanel(mount){
    var panel = mount.querySelector('.cp-tab-panel');
    if (!panel) return;
    var layout = panel.querySelector(':scope > .cp-summary-layout');
    panel.classList.toggle('v3-summary', !!layout);
    panel.classList.toggle('v3-no-widgets', !!layout && !layout.querySelector(':scope > .cp-widget-grid'));
  }
  function apply(mount){
    if (!mount) return;
    progressBar(mount);
    sameAsHeader(mount);
    summaryPanel(mount);
  }
  window.CustomerPortalVariant = { afterRender: apply };
  // This script can arrive after the portal's first render: apply once to what is already drawn.
  var mount = document.getElementById('customerPortalApp');
  if (mount && mount.querySelector('.cp-header')) apply(mount);
})();
