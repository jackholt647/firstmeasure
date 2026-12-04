/* Customer portal style variant 1 (GP-478), loaded by boot.js for ?v=1. Optional markup tweaks only:
 * window.CustomerPortalVariant.afterRender(mount) runs after every render of the portal.
 *
 * Two small marks for v1.css, nothing else: the Summary's big project title is hidden when the header already shows
 * the same project, and the next steps get their done/total as a CSS variable for the progress bar. */
(function(){
  function clean(value){ return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().toLowerCase(); }
  function afterRender(mount){
    if (!mount || !mount.querySelector) return;
    var summary = mount.querySelector('.cp-project-summary');
    if (summary) {
      var title = clean(summary.querySelector('.cp-title') && summary.querySelector('.cp-title').textContent);
      var address = clean(summary.querySelector('.cp-address') && summary.querySelector('.cp-address').textContent);
      var headerProject = mount.querySelector('.cp-header .cp-project-id');
      var shown = headerProject ? clean(headerProject.textContent) : '';
      var repeated = Boolean(title) && shown.indexOf(title) !== -1 && (!address || shown.indexOf(address) !== -1);
      if (summary.classList.contains('cp-v1-title-in-header') !== repeated) summary.classList.toggle('cp-v1-title-in-header', repeated);
    }
    var count = mount.querySelector('.cp-overview-head > span');
    var overview = mount.querySelector('.cp-overview');
    var match = count && /(\d+)\s*\/\s*(\d+)/.exec(count.textContent || '');
    if (overview && match) {
      var total = Number(match[2]) || 0;
      overview.style.setProperty('--cp-v1-progress', (total ? Math.round(Number(match[1]) / total * 100) : 0) + '%');
    }
  }
  window.CustomerPortalVariant = { afterRender: afterRender };
  // This script can arrive after the first render: mark what is already drawn.
  var drawn = document.getElementById('customerPortalApp');
  if (drawn && drawn.querySelector('.cp-header')) afterRender(drawn);
})();
