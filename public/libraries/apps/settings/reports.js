/* public/libraries/apps/settings/reports.js
 *
 * Reports' settings: what a new measurement report looks like, beside the report itself, and the materials and labor worked
 * out from one. On the settings kit (docs/architecture/settings.md). A report already ordered keeps what it was made with.
 */
(function(root){
  'use strict';
  const K = root.FirstMateSettingsKit;
  if (!K || !root.FirstMateAppSettings || root.FirstMateReportsSettings) return;
  const { esc, object, group, toggle, row, seg, button } = K, { t, may } = root.FirstMateAppSettings;
  const PREVIEW = '/libraries/apps/settings/report-preview.js', DEFAULTS = '/libraries/apps/settings/measurement-defaults.js';
  const flag = (group, key) => !!root.PlatformAPI?.appFlags?.has?.(group, key);
  const exteriors = () => root.Portal?.capabilities?.value?.('firstmeasure.exteriors', false) === true;
  const pitched = () => flag('firstmeasure', 'report_localization');

  // ---- What a report is made with. v1/platform/app-settings/reports.ts has the same defaults for the assistant. ----
  const GENERAL = { nfva_ratio:300, exterior_dimension_context:true, report_orientation:'portrait', exterior_report_orientation:'landscape' };
  const ON = ['cover_show_customer', 'cover_show_squares', 'cover_show_waste', 'cover_show_breakdown', 'cover_show_pitch', 'cover_show_facets', 'page_top_view', 'page_3d', 'page_pitch', 'page_area', 'page_layers', 'page_summary', 'page_materials', 'page_ventilation', 'page_notes', 'ext_page_summary'];
  const OFF = ['page_gutters', 'ext_page_elevations', 'ext_page_dimensions', 'ext_page_openings', 'ext_page_quantities', 'ext_page_allowances', 'ext_page_notes'];
  const generalOf = (saved) => { const now = { ...GENERAL, ...object(saved) }; return { nfva_ratio:Math.max(1, Math.min(1000, parseInt(now.nfva_ratio, 10) || GENERAL.nfva_ratio)), exterior_dimension_context:now.exterior_dimension_context !== false, report_orientation:now.report_orientation === 'landscape' ? 'landscape' : 'portrait', exterior_report_orientation:now.exterior_report_orientation === 'portrait' ? 'portrait' : 'landscape' }; };
  const customerOf = (saved) => Object.fromEntries([...ON.map((key) => [key, true]), ...OFF.map((key) => [key, false])].map(([key, normal]) => [key, key in object(saved) ? !!saved[key] : normal]));
  const pitchOf = (branch) => [branch.report_preferences?.pitch_notation, branch.localization?.pitch_notation].find((one) => one === 'degrees' || one === 'rise_12');
  const usualPitch = (branch) => (branch.localization?.measurement_system || branch.report_preferences?.measurement_system || root.PlatformLanguage?.companyContext?.()?.measurement_system || (flag('firstmeasure', 'metric_measurements') ? 'metric' : 'imperial')) === 'metric' ? 'degrees' : 'rise_12';
  const shape = (branch) => {
    const saved = object(branch.report_settings), split = !!(saved.general || saved.customer);
    return { general:generalOf(split ? saved.general : { nfva_ratio:saved.nfva_ratio }), customer:customerOf(split ? saved.customer : saved), pitch:pitchOf(branch) || usualPitch(branch) };
  };
  const branchOf = async (ctx) => { const got = await root.PlatformAPI.branches.get(ctx.org, ctx.branch); return object(got?.document?.data || got?.data); };
  async function write(ctx, value){
    // The branch is one document: it is read again so that only the report's part of it changes.
    const branch = await branchOf(ctx), next = { ...branch, report_settings:{ general:generalOf(value.general), customer:customerOf(value.customer) } };
    if (pitched()) {
      next.report_preferences = { ...object(branch.report_preferences), pitch_notation:value.pitch };
      if (branch.localization) { const { pitch_notation, ...rest } = branch.localization; next.localization = rest; }
    }
    await root.PlatformAPI.branches.save(ctx.org, ctx.branch, next, { source:'company_report_settings' });
    return null;
  }

  const S = K.create({ id:'reports', title:() => t('reports', 'Reports'), icon:'fa-file-lines', old:{ general:'report' } });

  const line = (path, label, tip) => toggle(path, label).replace('class="fmst-row"', `class="fmst-row" title="${esc(tip)}"`);
  const choice = (path, label, choices, tip) => row({ label, attrs:`title="${esc(tip)}"`, control:seg(path, choices, label) });
  function pages(){
    const ways = [['portrait', t('reports_portrait', 'Portrait')], ['landscape', t('reports_landscape', 'Landscape')]], full = exteriors();
    const c = (key, label, tip) => line(`customer.${key}`, label, tip);
    return `${group(t('reports_every', 'Every report'), `${pitched() ? choice('pitch', t('reports_pitch', 'Roof pitch'), [['rise_12', t('reports_rise', '6/12')], ['degrees', t('reports_degrees', '26.6°')]], t('reports_pitch_tip', 'Rise over a 12 run, as US roofers write it, or degrees.')) : ''}
        ${choice('general.report_orientation', full ? t('reports_roof', 'Roof reports') : t('reports_page', 'Page'), ways, t('reports_roof_tip', 'Page orientation of roof-only reports.'))}
        ${full ? `${choice('general.exterior_report_orientation', t('reports_full', 'Full Exterior reports'), ways, t('reports_full_tip', 'Page orientation of Full Exterior reports.'))}${line('general.exterior_dimension_context', t('reports_context', 'House behind wall drawings'), t('reports_context_tip', 'Each wall drawing shows the rest of the house, dimmed. Off draws the wall alone.'))}` : ''}`, { tip:t('reports_future', 'For new reports. One already ordered does not change.') })}
      ${group(t('reports_cover', 'Customer’s cover'), [
        c('cover_show_customer', t('reports_customer', 'Customer info'), t('reports_customer_tip', 'The customer’s name and the property address.')),
        c('cover_show_squares', t('reports_squares', 'Total squares'), t('reports_squares_tip', 'Roof area in squares, 100 sq ft each. With waste on, the total includes it.')),
        c('cover_show_waste', t('reports_waste', 'Waste'), t('reports_waste_tip', 'The suggested waste percentage, counted in the squares.')),
        c('cover_show_breakdown', t('reports_breakdown', 'Line lengths'), t('reports_breakdown_tip', 'Eave, ridge, valley and the rest.')),
        c('cover_show_pitch', t('reports_main_pitch', 'Pitch'), t('reports_main_pitch_tip', 'The predominant roof pitch.')),
        c('cover_show_facets', t('reports_facets', 'Facet count'), t('reports_facets_tip', 'How many roof facets were measured.'))].join(''))}
      ${group(t('reports_pages', 'Customer’s pages'), [
        c('page_top_view', t('reports_top', 'Top view'), t('reports_top_tip', 'The roof imagery and the outline from above.')),
        c('page_3d', t('reports_3d', '3D'), t('reports_3d_tip', 'A 3D model of the roof.')),
        c('page_pitch', t('reports_pitches', 'Pitches'), t('reports_pitches_tip', 'Every facet labeled by pitch.')),
        c('page_area', t('reports_areas', 'Areas'), t('reports_areas_tip', 'Every facet labeled by area.')),
        c('page_layers', t('reports_layers', 'Layers'), t('reports_layers_tip', 'One page per drawing layer, for roofs measured in layers.')),
        c('page_summary', t('reports_summary', 'Summary'), t('reports_summary_tip', 'Totals for area, squares, pitch and line lengths.')),
        c('page_materials', t('reports_materials', 'Materials'), t('reports_materials_tip', 'Material quantities, steep and low-slope apart. Not in commercial reports.')),
        c('page_ventilation', t('reports_ventilation', 'Ventilation'), t('reports_ventilation_tip', 'An attic ventilation estimate. Not in commercial reports.')),
        c('page_notes', t('reports_notes', 'Customer notes'), t('reports_notes_tip', 'The roof outline with the notes for the customer.')),
        c('page_gutters', t('reports_gutters', 'Gutters, when ordered'), t('reports_gutters_tip', 'The gutters page, whenever gutters were ordered with the report.'))].join(''), { tip:t('reports_internal', 'The internal PDF always has every page.') })}
      ${full ? group(t('reports_ext_pages', 'Customer’s Full Exterior pages'), [
        c('ext_page_summary', t('reports_ext_summary', 'Exterior summary'), t('reports_ext_summary_tip', 'Wall area, openings and the other exterior totals.')),
        c('ext_page_elevations', t('reports_ext_elevations', 'Elevations'), t('reports_ext_elevations_tip', 'Front, back, left and right with every wall face.')),
        c('ext_page_dimensions', t('reports_ext_dimensions', 'Wall dimensions'), t('reports_ext_dimensions_tip', 'Each wall and trim face drawn with its dimensions.')),
        c('ext_page_openings', t('reports_ext_openings', 'Opening schedule'), t('reports_ext_openings_tip', 'Every window, door and garage door with its size and trim.')),
        c('ext_page_quantities', t('reports_ext_quantities', 'Exterior quantities'), t('reports_ext_quantities_tip', 'Measured lengths, trim by kind and net wall area by material.')),
        c('ext_page_allowances', t('reports_ext_allowances', 'Material allowances'), t('reports_ext_allowances_tip', 'Wall material areas and squares with waste.')),
        c('ext_page_notes', t('reports_ext_notes', 'Wall notes'), t('reports_ext_notes_tip', 'The elevations with the report’s wall notes.'))].join('')) : ''}`;
  }
  S.define({
    id:'report', icon:'fa-file-lines', title:() => t('reports_report', 'Report'), search:() => t('reports_find', 'Report settings'), find:'measurement report pdf cover pages pitch orientation portrait landscape customer waste squares facets gutters exterior', allowed:() => may('manage_report_settings'),
    async load(ctx){ ctx.data.branch = await ctx.read('branch', () => branchOf(ctx)); await root.FirstMateEmbeddableApps.ensureFiles([PREVIEW]).catch(() => null); },
    draw(ctx){
      const which = ctx.doc('reports', () => ({ value:shape(ctx.data.branch), write:(value) => write(ctx, value) }));
      return {
        wide:true, tools:button(t('reports_reset', 'Reset'), 'data-act="reset"', { icon:'fa-rotate-left', tone:'quiet' }),
        html:`<div class="fmas-split"><div class="fmas-side" data-doc="reports">${pages()}</div><aside class="fmas-preview" data-own-look data-preview aria-label="${esc(t('reports_preview', 'Report preview'))}"></aside></div>`,
        ready:(view) => {
          const host = view.querySelector('[data-preview]'), brand = () => ({ primary:'', secondary:'', logo:'', ...object(ctx.options.brand?.()) });
          const paint = () => {
            const { general, customer } = which.value;
            if (!root.FirstMateReportPreview) { host.textContent = t('reports_preview_failed', 'The report preview could not load.'); return; }
            root.FirstMateReportPreview.render(host, { ...brand(), settings:customer, general, exteriors:exteriors(), orientation:general.report_orientation, exteriorOrientation:general.exterior_report_orientation });
          };
          (which.redraws ||= new Set()).add(paint); paint();
          return () => which.redraws.delete(paint);
        }
      };
    },
    act(ctx, act, hit){ ctx.confirm(hit, t('reports_reset_sure', 'Reset everything'), () => { const which = ctx.doc('reports'); which.set('general', { ...generalOf(null), nfva_ratio:which.get('general.nfva_ratio') }); which.set('customer', customerOf(null)); ctx.refresh(); }); }
  });

  S.define({
    id:'defaults', icon:'fa-layer-group', title:() => t('reports_defaults', 'Default materials and labor'), find:'waste calculations generate materials labor from measurements', allowed:(ctx) => may('manage_report_settings') && ctx.can('platform.materials'),
    async mount(view, ctx){
      const pane = root.document.createElement('div');
      pane.dataset.ownLook = ''; pane.className = 'fmas-own';
      view.append(pane);
      await root.FirstMateEmbeddableApps.ensureFiles([DEFAULTS]);
      return pane.isConnected ? root.FirstMateMeasurementDefaults.mount(pane, { orgId:() => ctx.org, surface:'materials_settings', toast:(title, words, good) => ctx.say(good === false ? 'failed' : 'saved', good === false ? words || title : '') }) : null;
    }
  });
  root.FirstMateReportsSettings = S;
})(window);
