/* Customer portal style variant 5 (GP-478), loaded by boot.js for ?v=5. Optional markup tweaks only:
 * window.CustomerPortalVariant.afterRender(mount) runs after every render of the portal.
 *
 * v5 only marks state the stylesheet cannot read cheaply (no broad :has()): whether the header names the project,
 * whether the Summary is showing, and how far through the next steps the customer is. Nothing is moved or bound. */
(function(){
  function afterRender(mount){
    if (!mount || !mount.querySelector) return;
    // render() resets the mount's className each time, so these are set again on every render.
    mount.classList.toggle('cp-v5-has-project', !!mount.querySelector('.cp-header .cp-project-id'));
    mount.classList.toggle('cp-v5-summary', !!mount.querySelector('.cp-tab-panel > .cp-summary-layout'));
    var overview = mount.querySelector('.cp-overview');
    if (overview) {
      var steps = overview.querySelectorAll('.cp-step').length;
      var done = overview.querySelectorAll('.cp-step.complete').length;
      var share = steps ? done / steps : 0;
      overview.style.setProperty('--cp-v5-progress', String(Math.round(share * 1000) / 1000));
    }
  }
  window.CustomerPortalVariant = { afterRender: afterRender };
  // This script may arrive after the portal's first render: style what is already drawn.
  var mount = document.getElementById('customerPortalApp');
  if (mount && mount.querySelector('.cp-header')) {
    try { afterRender(mount); } catch (error) {}
  }
})();
