/* public/libraries/apps/settings/equipment.js
 *
 * Equipment's settings: how much of it a company uses, and how it acts. On the settings kit (docs/architecture/settings.md),
 * for the Equipment app and Settings › Equipment. The amount is a preset: it sets the switches under it, which stay free to
 * change. The app itself is turned on and off in Features & Apps.
 */
(function(root){
  'use strict';
  const K = root.FirstMateSettingsKit;
  if (!K || !root.FirstMateAppSettings || root.FirstMateEquipmentSettings) return;
  const { esc, object, group, row, toggle, seg, fold } = K, { t, term, may } = root.FirstMateAppSettings;
  const FEATURES = [
    ['scheduling', 'fa-calendar-days', () => t('equipment_scheduling', 'Scheduling'), () => t('equipment_scheduling_tip', 'Equipment on schedule events, with conflicts shown.')],
    ['requirements', 'fa-list-check', () => t('equipment_requirements', 'Requirements'), () => t('equipment_requirements_tip', 'A scope says which types it needs; scheduling picks the units.')],
    ['maintenance', 'fa-wrench', () => t('equipment_maintenance', 'Maintenance'), () => t('equipment_maintenance_tip', 'Service programs, work orders, inspections and downtime.')],
    ['meters', 'fa-gauge-high', () => t('equipment_meters', 'Meters'), () => t('equipment_meters_tip', 'Hours, miles and fuel, and service by the meter.')],
    ['operators', 'fa-id-card', () => t('equipment_operators', 'Operator requirements'), () => t('equipment_operators_tip', 'Certifications are checked when equipment is assigned.')],
    ['costing', 'fa-dollar-sign', () => t('equipment_costing', 'Costing'), () => t('equipment_costing_tip', 'Rates, equipment costs on projects and utilization.')],
    ['custody', 'fa-qrcode', () => t('equipment_custody', 'Check-out and check-in'), () => t('equipment_custody_tip', 'Who has a unit, and printable QR labels.')]
  ].map(([id, ...rest]) => [`equipment.${id}`, ...rest]);
  const tier = (on, settings) => ({ capabilities:Object.fromEntries(FEATURES.map(([key]) => [key, on.includes(key.slice(10))])), settings });
  const TIERS = {
    simple:tier(['scheduling'], { tier:'simple', conflict_mode:'warn', auto_fulfill_single_unit:true }),
    standard:tier(['scheduling', 'requirements', 'maintenance', 'costing'], { tier:'standard', conflict_mode:'block', auto_fulfill_single_unit:true }),
    advanced:tier(FEATURES.map(([key]) => key.slice(10)), { tier:'advanced', conflict_mode:'block', operator_enforcement:'block', field_meter_entry:true })
  };
  const own = (capabilities, key) => { const raw = object(capabilities?.raw); return key in raw ? raw[key] !== false : capabilities?.definitions_by_key?.[key]?.default !== false; };
  const idOf = (key) => key.slice(10);

  const S = K.create({ id:'equipment', title:() => term('equipment.portal_tab', t('equipment', 'Equipment')), icon:'fa-truck-pickup' });
  S.define({
    id:'equipment', icon:'fa-truck-pickup', title:() => term('equipment.portal_tab', t('equipment', 'Equipment')), find:'equipment tier scheduling maintenance meters operators costing custody double booking', allowed:(ctx) => may('manage_company_settings') && ctx.can('apps.equipment'),
    async load(ctx){
      if (!root.EquipmentAPI) await root.FirstMateEmbeddableApps.ensureFiles(['/libraries/equipment-api/equipment-api.js']);
      [ctx.data.capabilities, ctx.data.equipment] = await ctx.read('equipment', () => Promise.all([root.PlatformAPI.capabilities.load(ctx.org, { refresh:true }), root.EquipmentAPI.settings(ctx.org)]));
    },
    draw(ctx){
      const capabilities = ctx.data.capabilities, names = capabilities?.definitions_by_key || {};
      const matches = (on, name) => FEATURES.every(([key]) => on[idOf(key)] === TIERS[name].capabilities[key]);
      const which = ctx.doc('equipment', () => ({
        value:{ on:Object.fromEntries(FEATURES.map(([key]) => [idOf(key), own(capabilities, key)])), settings:object(ctx.data.equipment.settings) },
        // The amount shown is the one the switches add up to; choosing one sets them.
        view:(value) => { const stored = object(value.settings).tier; return { ...value, tier:TIERS[stored] && matches(value.on, stored) ? stored : 'custom' }; },
        before:(value, path) => { if (path.startsWith('on.')) value.settings = { ...value.settings, tier:'custom' }; },
        write:async (value) => {
          const now = await root.EquipmentAPI.settings(ctx.org), saved = await root.EquipmentAPI.saveSettings(ctx.org, { ...value.settings, expected_revision:Number(now.revision || 0) || undefined });
          await root.PlatformAPI.capabilities.update(ctx.org, Object.fromEntries(FEATURES.map(([key]) => [key, !!value.on[idOf(key)]])));
          return { settings:object(saved.settings) };
        }
      }));
      const pick = (key, choices, label) => row({ label, control:seg(`settings.${key}`, choices, label) });
      return {
        html:`<div data-doc="equipment">
          ${group(t('equipment_much', 'How much you use'), `<div class="fmst-block"><span class="fmst-seg" role="radiogroup" data-tiers>${[['simple', t('equipment_simple', 'Simple')], ['standard', t('equipment_standard', 'Standard')], ['advanced', t('equipment_advanced', 'Everything')]].map(([id, label]) => `<button type="button" role="radio" aria-checked="${which.get('tier') === id}" data-act="tier" data-tier="${id}">${esc(label)}</button>`).join('')}</span></div>
            ${FEATURES.map(([key, icon, label, tip]) => { const needs = names[key]?.parent, line = toggle(`on.${idOf(key)}`, label(), { icon }).replace('class="fmst-row"', `class="fmst-row" title="${esc(tip())}"`); return needs && needs !== 'apps.equipment' && FEATURES.some(([one]) => one === needs) ? fold(`on.${idOf(needs)}`, line) : line; }).join('')}`)}
          ${group(t('equipment_acts', 'How it acts'), `${pick('conflict_mode', [['off', t('equipment_ignore', 'Allow')], ['warn', t('equipment_warn', 'Warn')], ['block', t('equipment_block', 'Block')]], t('equipment_twice', 'A unit booked twice'))}
            ${toggle('settings.auto_fulfill_single_unit', t('equipment_single', 'Pick the unit when there is only one'))}
            ${fold('on.operators', pick('operator_enforcement', [['warn', t('equipment_warn', 'Warn')], ['block', t('equipment_block', 'Block')]], t('equipment_uncertified', 'An operator without the certification')))}
            ${fold('on.meters', pick('default_meter_units', [['hours', t('equipment_hours', 'Hours')], ['miles', t('equipment_miles', 'Miles')], ['both', t('equipment_both', 'Both')]], t('equipment_units', 'New types are measured in')))}
            ${fold('on.meters', toggle('settings.field_meter_entry', t('equipment_field', 'Meters can be read in the field')))}`)}</div>`,
        ready:(view) => { const draw = () => view.querySelectorAll('[data-tier]').forEach((one) => one.setAttribute('aria-checked', String(one.dataset.tier === which.get('tier')))); (which.redraws ||= new Set()).add(draw); return () => which.redraws.delete(draw); }
      };
    },
    act(ctx, act, hit){ const which = ctx.doc('equipment'), next = TIERS[hit.dataset.tier]; which.set('on', Object.fromEntries(FEATURES.map(([key]) => [idOf(key), next.capabilities[key]])), { soon:true }); which.set('settings', { ...which.value.settings, ...next.settings }); ctx.fill(ctx.host); which.redraws?.forEach((run) => run()); }
  });
  root.FirstMateEquipmentSettings = S;
})(window);
