/**
 * What a pressed row opens for the kinds that are about another app's records (docs/architecture/crm.md, "People, money
 * and documents"): a person, crew or company in People, a money record in Financials, a document in the Documents viewer.
 * The Views app draws their lists, boards and tiles; only opening is here. A row is never opened in a copy of its app.
 */
(function(){
  'use strict';
  const kinds = window.FirstMateViewKinds;
  if (!kinds || kinds.has('people')) return;
  const text = (v) => String(v ?? '').trim();
  const navigation = () => window.Portal?.navigation;

  const PEOPLE = { person:['users', 'user'], group:['groups', 'group'], company:['subcontractors', 'company'] };
  kinds.register('people', { open(row){
    const [settingsView, prefix] = PEOPLE[text(row.assignee_kind)] || PEOPLE.person;
    navigation()?.navigate?.({ tab:'company_settings', sub:'people', settingsView, settingsEntity:`${prefix}:${text(row.assignee_id)}` }, { source:'view-people', ownedKeys:['tab', 'sub', 'settingsView', 'settingsEntity'] });
  } });

  const money = (id, direction) => navigation()?.navigate?.({ tab:'financials', financeView:direction === 'out' ? 'out' : 'in', financeList:null, financeRecord:id, financeNew:null }, { source:'view-money', ownedKeys:['tab', 'financeView', 'financeList', 'financeRecord', 'financeNew'] });
  kinds.register('money', { open:(row) => money(text(row.id), text(row.direction)) });

  kinds.register('documents', { open(row){
    // An invoice opens in Financials for someone who has it, as the Documents app does.
    if (text(row.invoice_id) && window.Portal?.currentUser?.hasApp?.('portal.financials') !== false) { money(`invoice:${text(row.invoice_id)}`, 'in'); return; }
    navigation()?.navigate?.({ tab:'documents', doc:text(row.id) }, { source:'view-documents', ownedKeys:['tab', 'doc'] });
  } });
})();
