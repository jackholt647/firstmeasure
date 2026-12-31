/* public/libraries/apps/stats/settings.js
 *
 * A stats view's own settings, and a new view: each a page by itself on the settings kit (docs/architecture/settings.md),
 * opened from Stats. A phone shows it as a full page.
 *   open('view', { only:'view', view, save(changes), remove() })     open('new', { only:'new', presets, create(presetId, form) })
 */
(function(root){
  'use strict';
  const K = root.FirstMateSettingsKit;
  if (!K || !root.FirstMateAppSettings || root.FirstMateStatsSettings) return;
  const { esc, clean, array, fa, group, row, input, button } = K, { t, swatches } = root.FirstMateAppSettings;
  const ICONS = ['fa-chart-line', 'fa-chart-column', 'fa-chart-pie', 'fa-coins', 'fa-trophy', 'fa-helmet-safety', 'fa-bullseye', 'fa-users', 'fa-phone', 'fa-calendar-days', 'fa-truck-fast', 'fa-star'];
  const COLOURS = ['#175cd3', '#067647', '#6941c6', '#b42318', '#b54708', '#0e7090', '#344054', '#c11574'];
  const S = K.create({ id:'stats', title:() => t('stats', 'Stats'), icon:'fa-chart-line' });
  const fields = () => `${group(t('stats_name', 'Name'), `<div class="fmst-block">${input('title', { label:t('stats_name', 'Name'), placeholder:t('stats_name_like', 'Sales overview'), attrs:'data-needed maxlength="60"' })}${input('description', { label:t('stats_description', 'Description'), placeholder:t('stats_description', 'Description'), attrs:'maxlength="140"' })}</div>`)}
    ${group(t('stats_looks', 'Icon and color'), `<div class="fmst-block">${swatches('icon', ICONS.map((value) => [value, fa(value), value.slice(3).replaceAll('-', ' ')]), t('stats_icon', 'Icon'))}${swatches('color', COLOURS.map((value) => [value, `<span class="fmas-colour" style="background:${value}"></span>`]), t('stats_color', 'Color'))}</div>`)}`;
  const shape = (view) => ({ title:clean(view?.title), description:clean(view?.description), icon:ICONS.includes(view?.icon) ? view.icon : ICONS[0], color:clean(view?.color) || COLOURS[0] });

  S.define({
    id:'view', alone:true, icon:'fa-chart-line', title:() => t('stats_view', 'View settings'),
    draw(ctx){
      ctx.doc('view', () => ({ value:shape(ctx.options.view), write:async (value) => { await ctx.options.save(value); return null; } }));
      return `<div data-doc="view">${fields()}<div class="fmst-foot">${button(t('stats_delete', 'Delete view'), 'data-act="delete"', { tone:'danger' })}</div></div>`;
    },
    act(ctx, act, hit){ ctx.confirm(hit, t('stats_delete_sure', 'Delete it for good'), async () => { try { ctx.say('saving'); await ctx.options.remove(); ctx.forget('view'); ctx.close?.(); } catch (error) { ctx.say('failed', error?.message); } }); }
  });
  S.define({
    id:'new', alone:true, icon:'fa-plus', title:() => t('stats_new', 'New stats view'),
    draw(ctx){
      // Nothing is saved until a start is chosen: what is typed here goes with it.
      ctx.doc('new', () => ({ value:shape(null), write:async () => null }));
      const html = `<div data-doc="new">${fields()}${group(t('stats_from', 'Start from'), [{ id:'', icon:'fa-wand-magic-sparkles', title:t('stats_blank', 'Blank'), description:t('stats_blank_note', 'Say what you want to see, or add widgets') }, ...array(ctx.options.presets)].map((one) => row({ icon:clean(one.icon).replace(/^.*(fa-[a-z0-9-]+)$/, '$1') || ICONS[0], label:one.title, note:one.description, tag:'button', chevron:true, attrs:`data-act="make" data-preset="${esc(one.id)}"` })).join(''))}</div>`;
      return { html, ready:(view) => { view.closest('.fmst').querySelector('[data-said]').hidden = true; } };
    },
    async act(ctx, act, hit){
      if (hit.dataset.busy !== undefined) return;
      hit.dataset.busy = '';
      try { ctx.say('saving'); await ctx.options.create(hit.dataset.preset, ctx.doc('new').value); ctx.close?.(); }
      catch (error) { delete hit.dataset.busy; hit.closest('.fmst').querySelector('[data-said]').hidden = false; ctx.say('failed', error?.message); }
    }
  });
  root.FirstMateStatsSettings = S;
})(window);
