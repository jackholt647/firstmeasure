/* The schedule's platform widgets (docs/architecture/schedule-views.md "Widgets", platform-widgets.md): the schedule as a
 * calendar, by person or by job; one person's next visits; what waits to be scheduled; and who is on that day. What they
 * draw is in libraries/schedule-views and loads when the first one is shown; nothing here needs the Scheduling app. */
(function(global){
  'use strict';
  const BASE = '/libraries/', V = '20261231-gp775e';
  const text = (value) => String(value ?? '').trim();
  const t = (key, english) => global.PlatformLanguage?.text?.('schedule-views', key, english) ?? english;
  const loads = new Map();
  /* A file once, whoever asks first; a copy the page already has is not run again. */
  function file(path, ready){
    if (ready?.()) return Promise.resolve();
    if (loads.has(path)) return loads.get(path);
    const promise = new Promise((resolve, reject) => {
      const css = path.endsWith('.css'), node = document.createElement(css ? 'link' : 'script');
      if (css) { node.rel = 'stylesheet'; node.href = `${BASE}${path}?v=${V}`; } else { node.src = `${BASE}${path}?v=${V}`; node.async = false; }
      node.onload = () => resolve();
      node.onerror = () => { loads.delete(path); node.remove(); reject(Error(t('source_failed', 'The schedule could not be loaded'))); };
      document.head.append(node);
    });
    loads.set(path, promise);
    return promise;
  }
  async function library(){
    if (global.FirstMateScheduleWidgets) return global.FirstMateScheduleWidgets;
    await file('schedule-views/core.js', () => global.FirstMateScheduleViews);
    await Promise.all([
      file('schedule-views/source.js', () => global.FirstMateScheduleViews?.source), file('schedule-views/widgets.css'),
      // The page has these at start; a page of its own (a pop-out, a test) loads them here.
      file('platform-scheduling/company-time.js', () => global.FirstMateCompanyTime), file('platform-schedule-view/schedule-header.js', () => global.PlatformScheduleHeader),
      file('availability/firstmate-availability.js', () => global.FirstMateAvailability).catch(() => {})
    ]);
    // "Today" is the company's.
    await global.FirstMateCompanyTime?.ready?.();
    await file('schedule-views/widgets.js', () => global.FirstMateScheduleWidgets);
    return global.FirstMateScheduleWidgets;
  }
  const organization = (context, reference) => text(reference.target?.organizationId || context.target?.organizationId || context.orgId || global.__APP?.userOrgId);
  function attach(id, name){
    global.FirstMateWidgets.attachRenderer(id, '1', async (root, { config, context, reference, state }) => {
      const widgets = await library(), orgId = organization(context, reference), project = text(reference.target?.projectId);
      if (!orgId) throw Error(t('source_failed', 'The schedule could not be loaded'));
      const given = () => ({ ...config, ...(project && !config.project_id ? { project_id:project } : {}) });
      const piece = widgets[name](root, { orgId, config:given(), state:state || {}, context });
      return {
        refresh:({ context:next } = {}) => piece.refresh(given(), next || context),
        setVisible:piece.setVisible, serialize:piece.state, destroy:piece.destroy
      };
    });
  }
  attach('schedule.view', 'view');
  attach('schedule.today', 'today');
  attach('schedule.waiting', 'waiting');
  // Who's on is the day window's (libraries/day-view): it draws anywhere a day is given.
  global.FirstMateWidgets.attachRenderer('schedule.day_availability', '1', async (root, options) => {
    await file('availability/firstmate-availability.js', () => global.FirstMateAvailability).catch(() => {});
    await file('day-view/day-view.js', () => global.FirstMateDayView);
    global.FirstMateDayView.styles();
    return global.FirstMateDayView.renderers.availability(root, options);
  });
})(window);
