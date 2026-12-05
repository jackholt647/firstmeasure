/**
 * Development-only: the demo company's stats dashboards (stats/presets.ts metrics, saved as ordinary stats views).
 * Sales, Production and Money, each over the last twelve months so an organization with history shows trends at once.
 * The numbers come from the organization's own records (stats/sync.ts); nothing here writes a figure.
 */
import type { JsonObject } from '../../platform/storage.js';

const sold = [{ field: 'sold_at', op: 'is_set' }];
const open = [{ field: 'status', op: 'eq', value: 'open' }];
const year = 'last_12_months';
const w = (id: string, type: string, size: string, title: string, format: string, metric: JsonObject, extra: JsonObject = {}) => ({ id, type, size, title, format, metric, ...extra });
// Production work on the schedule: not sales appointments, not canceled (GP-538: the old card counted every scheduling event ever).
const work = [{ field: 'status', op: 'neq', value: 'canceled' }, { field: 'event_type', op: 'not_in', values: ['sales_appointment'] }];

export const DEMO_DASHBOARDS: { id: string; title: string; icon: string; color: string; description: string; definition: JsonObject }[] = [
  {
    id: 'demo_dashboard_sales', title: 'Sales', icon: 'fa-chart-line', color: '#175cd3',
    description: 'Leads by source, close rate, revenue sold by month and the open pipeline.',
    definition: { time_default: year, widgets: [
      w('leads', 'kpi', 'sm', 'Leads', 'number', { source: 'projects', agg: 'count', time: { field: 'created_at' } }),
      w('close_rate', 'kpi', 'sm', 'Close rate', 'percent', { formula: 'sold / leads * 100', inputs: {
        sold: { source: 'projects', agg: 'count', filters: sold, time: { field: 'created_at' } },
        leads: { source: 'projects', agg: 'count', time: { field: 'created_at' } } } }),
      w('revenue', 'kpi', 'sm', 'Revenue sold', 'money', { source: 'projects', agg: 'sum', measure: 'contract_cents', filters: sold, time: { field: 'sold_at' } }),
      w('pipeline_value', 'kpi', 'sm', 'Open pipeline value', 'money', { source: 'projects', agg: 'sum', measure: 'contract_cents', filters: open, time: {} }),
      w('revenue_by_month', 'bar', 'lg', 'Revenue sold by month', 'money', { source: 'projects', agg: 'sum', measure: 'contract_cents', filters: sold, time: { field: 'sold_at', bucket: 'month' } }),
      w('sources', 'donut', 'md', 'Leads by source', 'number', { source: 'projects', agg: 'count', group_by: 'source', time: { field: 'created_at' }, limit: 10 }),
      w('reps', 'leaderboard', 'md', 'Sales by rep', 'money', { source: 'projects', agg: 'sum', measure: 'contract_cents', group_by: 'primary_user_id', filters: sold, time: { field: 'sold_at' }, limit: 10 }),
      w('average_job', 'kpi', 'sm', 'Average job size', 'money', { source: 'projects', agg: 'avg', measure: 'contract_cents', filters: sold, time: { field: 'sold_at' } }),
      w('speed', 'kpi', 'sm', 'Days to sale', 'days', { source: 'projects', agg: 'avg', measure: 'days_to_sale', time: { field: 'sold_at' } }),
      w('stages', 'bar', 'lg', 'Open jobs by stage', 'number', { source: 'projects', agg: 'count', group_by: 'stage_title', filters: open, time: {}, limit: 12 })
    ] }
  },
  {
    id: 'demo_dashboard_production', title: 'Production', icon: 'fa-helmet-safety', color: '#067647',
    description: 'Jobs scheduled and completed, cycle time and the open backlog.',
    definition: { time_default: year, widgets: [
      w('active', 'kpi', 'sm', 'Open jobs', 'number', { source: 'projects', agg: 'count', filters: open, time: {} }, { unit: 'jobs' }),
      w('completed', 'kpi', 'sm', 'Jobs completed', 'number', { source: 'projects', agg: 'count', filters: [{ field: 'completed_at', op: 'is_set' }], time: { field: 'completed_at' } }, { unit: 'jobs' }),
      w('cycle', 'kpi', 'sm', 'Days from sale to done', 'days', { source: 'projects', agg: 'avg', measure: 'days_to_complete', time: { field: 'completed_at' } }),
      w('scheduled', 'kpi', 'sm', 'Jobs scheduled', 'number', { source: 'schedule', agg: 'count_distinct', measure: 'project_id', filters: work, time: { field: 'starts_at' } }, { unit: 'jobs' }),
      w('completed_by_month', 'bar', 'lg', 'Jobs completed by month', 'number', { source: 'projects', agg: 'count', filters: [{ field: 'completed_at', op: 'is_set' }], time: { field: 'completed_at', bucket: 'month' } }),
      w('scheduled_by_week', 'line', 'lg', 'Work visits by week', 'number', { source: 'schedule', agg: 'count', filters: work, time: { field: 'starts_at', bucket: 'week' } }),
      w('by_type', 'table', 'md', 'Completed by job type', 'number', { source: 'projects', agg: 'count', group_by: 'template_id', filters: [{ field: 'completed_at', op: 'is_set' }], time: { field: 'completed_at' }, limit: 10 })
    ] }
  },
  {
    id: 'demo_dashboard_money', title: 'Money', icon: 'fa-coins', color: '#6941c6',
    description: 'Collected, receivables and margin.',
    definition: { time_default: year, widgets: [
      w('collected', 'kpi', 'sm', 'Collected', 'money', { source: 'projects', agg: 'sum', measure: 'collected_cents', time: { field: 'sold_at' } }),
      w('receivables', 'kpi', 'sm', 'Receivables', 'money', { source: 'projects', agg: 'sum', measure: 'outstanding_cents', filters: [{ field: 'status', op: 'in', values: ['open', 'completed'] }], time: {} }),
      w('margin', 'kpi', 'sm', 'Projected margin', 'percent', { formula: 'profit / contract * 100', inputs: {
        profit: { source: 'projects', agg: 'sum', measure: 'projected_profit_cents', filters: sold, time: { field: 'sold_at' } },
        contract: { source: 'projects', agg: 'sum', measure: 'contract_cents', filters: sold, time: { field: 'sold_at' } } } }),
      { id: 'sold_vs_collected', type: 'line', size: 'xl', title: 'Sold vs collected by month', format: 'money', metrics: [
        { key: 'Sold', spec: { source: 'projects', agg: 'sum', measure: 'contract_cents', filters: sold, time: { field: 'sold_at', bucket: 'month' } } },
        { key: 'Collected', spec: { source: 'projects', agg: 'sum', measure: 'collected_cents', filters: sold, time: { field: 'sold_at', bucket: 'month' } } }
      ] },
      w('receivables_by_rep', 'table', 'md', 'Receivables by rep', 'money', { source: 'projects', agg: 'sum', measure: 'outstanding_cents', group_by: 'primary_user_id', filters: [{ field: 'outstanding_cents', op: 'gt', value: 0 }], time: {}, limit: 10 })
    ] }
  }
];
/** Saves the dashboards (stable ids, so a second run updates them) ahead of the default two the Stats app would add. */
export async function installDemoDashboards(orgId: string, actorUserId: string) {
  const { saveStatsView, listStatsViews } = await import('../../stats/service.js');
  for (const [index, view] of DEMO_DASHBOARDS.entries()) {
    await saveStatsView(orgId, { id: view.id, title: view.title, icon: view.icon, color: view.color, description: view.description, sort_order: index, definition: view.definition, created_by_user_id: actorUserId });
  }
  // Marks the default views as handled: the organization has its own.
  await listStatsViews(orgId);
  return DEMO_DASHBOARDS.map((view) => view.id);
}
