/**
 * Development-only: the demo roofing company's people (docs: development/README.md, "Demo company"). A smaller company
 * than roofing-people.ts's 40-person contractor, built with the same generator: two departments (Sales and
 * Production), three in-house roofing groups of the Crew type, a service technician, and two gutter and two siding
 * subcontractors as outside companies. A trade turned off drops what only it uses.
 */
import { ROOFING_COMPANIES, ROOFING_PEOPLE, type CompanySpec, type DepartmentSpec, type GroupSpec, type PeopleCompany, type Person } from '../roofing-people.js';
import type { DemoTrades } from './profile.js';

const person = (key: string, title?: string): Person => {
  const found = ROOFING_PEOPLE.find((entry) => entry.key === key);
  if (!found) throw new Error(`No roofing person ${key}`);
  return title ? { ...found, title } : found;
};

/** Office and sales: always there. */
/** Who runs sales appointments: they hold the `sales_appointments` role that the sales appointment event type books. */
const booksAppointments = (entry: Person): Person => ({ ...entry, userRoles: ['sales_appointments'] });
const OFFICE = [person('gm'), person('morgan'), booksAppointments(person('derek')), booksAppointments(person('sam')), booksAppointments(person('jasmine'))];
/** Production leadership and the service technician (roof repairs). */
const PRODUCTION = [person('alex'), person('frank', 'Service Technician')];
/** Three in-house roofing groups: a foreman and two installers each. */
const CREW_PEOPLE = [person('chris'), person('jamie'), person('dana'), person('mateo'), person('ryan'), person('kevin'), person('victor', 'Crew Foreman'), person('eli'), person('javier')];

const lead = (label: string) => ({ id: 'lead', label, count: 1, where: { rules: [{ field: 'type_ids', operator: 'contains', value: 'crew_foreman' }] } });
const cdl = { id: 'cdl', label: 'CDL driver', count: 1, where: { rules: [{ field: 'fields.has_cdl', operator: 'equals', value: true }] } };
const roofGroup = (key: string, name: string, foreman: string, members: string[], truck: string): GroupSpec => ({
  key, name, formerNames: [], type: 'crew', lead: foreman, members, tags: ['steep_slope'], scopes: ['roof_replacement', 'repairs'], kinds: ['roofing'], staffing: [lead('crew foreman'), cdl], truck
});
export const DEMO_GROUPS: GroupSpec[] = [
  roofGroup('demo_crew_1', 'Crew 1 – Bennett', 'chris', ['jamie', 'dana'], 'Truck 01 (F-350 + dump trailer)'),
  roofGroup('demo_crew_2', 'Crew 2 – Alvarez', 'mateo', ['ryan', 'kevin'], 'Truck 02 (F-450 dump)'),
  roofGroup('demo_crew_3', 'Crew 3 – Novak', 'victor', ['eli', 'javier'], 'Truck 03 (F-350 + dump trailer)')
];

const sub = (key: string, name: string, legal: string, trade: 'gutters' | 'siding', contact: [string, string], coi: string): CompanySpec => ({
  key, name, legal, contact,
  types: [trade === 'gutters' ? 'gutter_subcontractor' : 'siding_subcontractor'], tags: [trade], roles: ['crew_member'],
  fields: { coi_expires: coi, workers_comp_on_file: true }, scopes: [trade === 'gutters' ? 'gutters' : 'siding_replacement'], kinds: [trade]
});
const valley = ROOFING_COMPANIES.find((entry) => entry.key === 'valley_gutters')!;
export const DEMO_SUBS: Record<'gutters' | 'siding', CompanySpec[]> = {
  gutters: [
    sub('demo_gutters_valley', 'Valley Seamless Gutters', 'Valley Seamless Gutters LLC', 'gutters', valley.contact, '2027-04-30'),
    sub('demo_gutters_keystone', 'Keystone Gutter Co.', 'Keystone Gutter Company LLC', 'gutters', ['Marty Kowalski', 'Owner'], '2027-02-28')
  ],
  siding: [
    sub('demo_siding_northeast', 'Northeast Siding Pros', 'Northeast Siding Pros Co.', 'siding', ['Irene Vance', 'Estimating'], '2027-03-31'),
    sub('demo_siding_heritage', 'Heritage Exteriors', 'Heritage Exteriors Inc.', 'siding', ['Paul Brennan', 'Operations'], '2027-06-30')
  ]
};

export const DEMO_DEPARTMENT_IDS = { sales: 'sales', production: 'production' } as const;

/** The people definition for the trades that are on. With roofing off there are no roofing groups or installers. */
export function demoPeopleCompany(trades: DemoTrades): PeopleCompany {
  const groups = trades.roofing ? DEMO_GROUPS : [];
  const companies = [...(trades.gutters ? DEMO_SUBS.gutters : []), ...(trades.siding ? DEMO_SUBS.siding : [])];
  const people = [...OFFICE, ...PRODUCTION, ...(trades.roofing ? CREW_PEOPLE : [])];
  const departments: DepartmentSpec[] = [
    { id: DEMO_DEPARTMENT_IDS.sales, label: 'Sales', color: '#16a34a', icon: 'fa-handshake', roles: ['sales_manager', 'estimator', 'salesperson'], groupTypes: [], people: ['gm', 'derek', 'sam', 'jasmine'], companies: [] },
    { id: DEMO_DEPARTMENT_IDS.production, label: 'Production', color: '#2563eb', icon: 'fa-helmet-safety', roles: ['production_manager', 'repairman'], groupTypes: ['crew'], people: ['alex', 'frank', 'morgan'], companies: companies.map((entry) => entry.key) }
  ];
  return {
    people, groups, companies, departments, onlyDepartments: true,
    scoped: [['derek', 'department_manager', ['sales']], ['alex', 'department_manager', ['production']]],
    // Installers keep the Crew Member role's hourly plan at their own rate: what Timesheets shows them earning.
    ownPay: { chris: { hourly: 32 }, jamie: { hourly: 26 }, dana: { hourly: 23 }, mateo: { hourly: 32 }, ryan: { hourly: 28 }, kevin: { hourly: 25 }, victor: { hourly: 32 }, frank: { hourly: 34 }, gm: { salary: 105000 } }
  };
}
