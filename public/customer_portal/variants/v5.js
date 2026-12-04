/* Customer portal style variant 5 (GP-478), loaded by boot.js for ?v=5. Optional markup tweaks only:
 * window.CustomerPortalVariant.afterRender(mount) runs after every render of the portal.
 *
 * v5 only marks state the stylesheet cannot read cheaply (no broad :has()): whether the header names the project,
 * whether the Summary is showing, and how far through the next steps the customer is. The one thing it moves is the
 * contact card, under the next steps; nothing is bound. */
(function(){
  function afterRender(mount){
    if (!mount || !mount.querySelector) return;
    // render() resets the mount's className each time, so these are set again on every render.
    mount.classList.toggle('cp-v5-has-project', !!mount.querySelector('.cp-header .cp-project-id'));
    mount.classList.toggle('cp-v5-summary', !!mount.querySelector('.cp-tab-panel > .cp-summary-layout'));
    // The document's Download icon shows its own animated label in v5; the browser's title tooltip would repeat it.
    var download = mount.querySelector('.cp-doc-toolbar-actions > .cp-doc-icon-btn[title]');
    if (download) download.removeAttribute('title');
    var overview = mount.querySelector('.cp-overview');
    // The customer's contact card sits under the next steps (GP-478, Jack): a plain card with no controls, so moving
    // it binds nothing. render() draws it again in the summary header each time, so it is moved again each time.
    var layout = mount.querySelector('.cp-tab-panel > .cp-summary-layout');
    var contact = mount.querySelector('.cp-project-summary > .cp-customer-card');
    if (layout && contact && overview && overview.parentNode === layout) layout.insertBefore(contact, overview.nextSibling);
    mount.classList.toggle('cp-v5-contact-left', !!(layout && layout.querySelector(':scope > .cp-customer-card')));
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
