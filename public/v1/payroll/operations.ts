/** Shared orchestration for HTTP and publication consumers. Domain services own effects. */
import type { PlatformAuthContext } from '../platform/auth.js';
import { peopleWithApp } from '../workforce/access.js';
import { hydratedWorkforceUser } from '../workforce/service.js';
import { listDocuments } from '../platform/storage.js';
import { getWorkforceDatabase, listAssignmentGroups } from '../workforce/storage.js';
import { listOrganizationConnections } from '../connections/storage.js';
import { asArray, asObject, cleanText, listPayrollBatches, listPayrollSchedules, readPayrollBatch, readPayrollLedgerEntry, type JsonObject } from './storage.js';
import { forbidden } from '../platform/errors.js';
import { payeeScope, assertPayeeManageable, scopedBatch, type PayeeScope } from './payee-scope.js';
import { readCrewTimeShift } from '../workforce/crew_storage.js';
import { upcomingPayroll, createPayrollBatch, patchPayrollBatchItem, applyPayrollBatchAction, type MayPay } from './service.js';
import { assertBillsUnpaid, reimbursementEntriesPaidElsewhere, routesForSchedule, settleReimbursementsPaidInPayables, syncPayRunBills, withPaymentRoutes } from './payables.js';
import { syncPaidPayrollReimbursements } from '../payments/reimbursements.js';
import { refreshOrganizationEarnings } from './pay-refresh.js';
import { payRunApprovalChanged } from './approval-notice.js';

/** Upcoming pay dates, with how each payee would be paid (with payroll, or through payables and when due). A read. */
export async function upcomingWithRoutes(orgId:string,options:JsonObject={}){
  return withPaymentRoutes(orgId,await upcomingPayroll(orgId,options));
}
/**
 * Upcoming pay dates plus recent pay runs. The runs are headers (dates, status, totals and `item_count`, with `items`
 * empty), worked out from the payees `scope` shows: who was paid what is one run's read (payroll.batch.read). A list of
 * runs with every payee and earning they pay outgrew what a read may return (GP-634).
 */
export async function payrollDashboard(orgId:string,options:JsonObject={},scope?:PayeeScope){
  const runs=await listPayrollBatches(orgId,{...options,limit:Number(options.history_limit||100),without_entries:true});
  const history=runs.map(run=>{const shown=scope?scopedBatch(run,scope):run;return {...shown,items:[],item_count:asArray(shown.items).length};});
  return {...await upcomingWithRoutes(orgId,options),history};
}
const CANNOT_SIGN_IN=['disabled','deleted','removed','inactive'];
// Explicit payroll projection: no connection credentials or workforce private profile.
function contractorsView(rows:Awaited<ReturnType<typeof listDocuments>>,connections:Awaited<ReturnType<typeof listOrganizationConnections>>){
  const users:JsonObject[]=rows.map(row=>({id:row.id,...asObject(row.data)}));
  return {users:users.filter(u=>!['disabled','deleted'].includes(cleanText(u.status))).map(u=>({id:cleanText(u.id),name:cleanText(u.name||u.email),worker_classification:cleanText(u.worker_classification||'employee'),payment_terms:asObject(u.payment_terms)})),connections:connections.map(c=>({id:cleanText(c.id),name:cleanText(c.name),status:cleanText(c.status),revision:c.revision,payment_terms:asObject(c.payment_terms)}))};
}
export async function payrollContractors(orgId:string){
  return contractorsView(await listDocuments(orgId,'users'),await listOrganizationConnections(orgId));
}
export async function payrollDirectory(orgId:string){
  const rows=await listDocuments(orgId,'users');
  // Someone asked to approve a pay run signs in and opens it in Payroll; a person without an account can do neither, and carries no answer.
  const approvers=rows.filter(row=>cleanText(asObject(row.data).identity_id||asObject(row.metadata).identity_id)&&!CANNOT_SIGN_IN.includes(cleanText(asObject(row.data).status))).map(row=>({id:cleanText(row.id),data:row.data}));
  const [connections,roles,resource_groups,withPayroll]=await Promise.all([listOrganizationConnections(orgId),
    getWorkforceDatabase().prepare("SELECT id,name,status,application_ids_json FROM workforce_access_roles WHERE organization_id=? AND status='active' ORDER BY name,id").all(orgId),
    listAssignmentGroups(orgId,true),peopleWithApp(orgId,'portal.payroll',approvers)]);
  const mayApprove=new Set(approvers.map(row=>row.id)),contractors=contractorsView(rows,connections);
  return {...contractors,users:contractors.users.map(user=>mayApprove.has(user.id)?{...user,opens_payroll:withPayroll.has(user.id)}:user),
    roles:roles.map(r=>({id:String(r.id),name:String(r.name),status:String(r.status),application_ids:JSON.parse(String(r.application_ids_json||'[]'))})),resource_groups};
}
export async function createPayrollRun(ctx:PlatformAuthContext,input:JsonObject){
  // A pay run pays what the rules say as of now, so work that out first. A rule that cannot be evaluated is reported, not a reason to block the run.
  const scope=payeeScope(ctx),earnings_refresh=await refreshOrganizationEarnings(ctx.orgId).then(r=>({posted_count:r.posted_count,posted_cents:r.posted_cents,held_count:r.held_count,unresolved_count:r.unresolved_count,unresolved:r.payees.filter(p=>scope.visible(p.payee)).flatMap(p=>p.unresolved.map(u=>({payee:p.payee,...u}))).slice(0,50)})).catch(error=>({posted_count:0,posted_cents:0,held_count:0,unresolved_count:1,unresolved:[{rule_id:'',reason:String((error as Error)?.message||'Earnings could not be refreshed.')}]}));
  // A reimbursement payables already paid is not paid again here (payables.ts).
  await settleReimbursementsPaidInPayables(ctx.orgId);
  // How each payee is paid (with payroll, or through payables) is read now and kept on the run (payables.ts).
  const batch=await createPayrollBatch(ctx.orgId,input,ctx.userId,await routesForSchedule(ctx.orgId,cleanText(input.schedule_id)),mayPayIn(ctx,'draft'));
  return {batch,bills:await syncPayRunBills(ctx.orgId,batch,ctx),earnings_refresh};
}
async function syncPayments(ctx:PlatformAuthContext,batch:JsonObject){
  await syncPaidPayrollReimbursements(ctx.orgId,batch,ctx);
  // A bill item submitted or paid here has its payable; one marked paid here has that payment recorded on it (payables.ts).
  const bills=await syncPayRunBills(ctx.orgId,batch,ctx);
  const now=await readPayrollBatch(ctx.orgId,cleanText(batch.id)),scope=payeeScope(ctx);
  // Someone who changed their own person in a shared run is answered with what reading the run shows them.
  return {batch:scopedBatch(now as JsonObject,scope),bills:scope.active?bills.filter(bill=>{const ref=asObject(bill.payee_ref);return scope.visible({type:ref.kind,id:ref.id});}):bills};
}
export async function updatePayrollRunItem(ctx:PlatformAuthContext,batchId:string,itemId:string,input:JsonObject){
  return syncPayments(ctx,await patchPayrollBatchItem(ctx.orgId,batchId,itemId,input));
}
export async function actOnPayrollRun(ctx:PlatformAuthContext,batchId:string,input:JsonObject){
  const approvers=input.action==='submit_approval'?await Promise.all((Array.isArray(input.approvers)?input.approvers:[]).map(async value=>{const entry=asObject(value),user=await hydratedWorkforceUser(ctx.orgId,cleanText(entry.user_id));return {user_id:cleanText(entry.user_id),name:cleanText(user.name||user.email||entry.user_id)};})):input.approvers;
  // A run whose bill has a payment in payables keeps it; reopening works out who is paid how again.
  if(['reopen','void'].includes(cleanText(input.action)))await assertBillsUnpaid(ctx.orgId,batchId);
  const current=input.action==='reopen'?await readPayrollBatch(ctx.orgId,batchId):null;
  const routes=current?await routesForSchedule(ctx.orgId,cleanText(current.schedule_id),asArray(current.items).map(item=>asObject(asObject(item).payee))):undefined;
  // Reimbursements payables paid after the run was drafted are left out when it is worked out again, then settled.
  const skip=current?await reimbursementEntriesPaidElsewhere(ctx.orgId,current):undefined;
  const batch=await applyPayrollBatchAction(ctx.orgId,batchId,{...input,approvers,actor:{user_id:ctx.userId,name:cleanText(asObject(ctx.user).name||asObject(ctx.user).email)}},routes,skip,mayPayIn(ctx,'reopen'));
  if(['reopen','void'].includes(cleanText(input.action)))await settleReimbursementsPaidInPayables(ctx.orgId);
  await payRunApprovalChanged(ctx.orgId,batch as JsonObject);
  return syncPayments(ctx,batch);
}

/*
 * Branch scope on payroll writes (docs/architecture/branches.md). Someone who manages only some branches may change
 * what belongs to payees of those branches, and may act on a whole pay run only when every payee in it is theirs.
 */
export async function assertRunManageable(ctx:PlatformAuthContext,batchId:string){
  const scope=payeeScope(ctx);if(!scope.active)return;
  const batch=await readPayrollBatch(ctx.orgId,batchId);
  if(asArray(batch.items).map(asObject).some(item=>!scope.manageable(asObject(item.payee))))throw forbidden('branch_scope_denied','This pay run includes people of branches you do not manage. Someone who manages every branch in it has to do this.');
}
/** Whom this person may put in a run. Asked while the run is worked out (service.ts), so it covers earnings named by id, a period, and what came due since. */
function mayPayIn(ctx:PlatformAuthContext,step:string):MayPay|undefined{
  const scope=payeeScope(ctx);if(!scope.active)return undefined;
  return payee=>{if(!scope.manageable(payee))throw forbidden('branch_scope_denied',`This pay run would include people of branches you do not manage. Someone who manages every branch in it has to ${step} it.`);};
}
export async function assertEntryManageable(ctx:PlatformAuthContext,entryId:string){
  assertPayeeManageable(payeeScope(ctx),(await readPayrollLedgerEntry(ctx.orgId,entryId)).payee);
}
export async function assertRunItemManageable(ctx:PlatformAuthContext,batchId:string,itemId:string){
  const scope=payeeScope(ctx);if(!scope.active)return;
  const item=asArray((await readPayrollBatch(ctx.orgId,batchId)).items).map(asObject).find(row=>cleanText(row.id)===itemId);
  if(item)assertPayeeManageable(scope,asObject(item.payee));
}
export async function assertShiftManageable(ctx:PlatformAuthContext,shiftId:string){
  const scope=payeeScope(ctx);if(!scope.active)return;
  const shift=await readCrewTimeShift(ctx.orgId,shiftId);
  assertPayeeManageable(scope,{type:'organization_user',id:cleanText(shift.user_id)});
}

/** A pay run as a named approver sees it: who is in it and what each is paid, without the ledger detail behind it. */
function approvalView(batch:JsonObject,userId:string,scheduleNames:Map<string,string>){
  const approval=asObject(batch.approval),decisions=asArray(approval.decisions).map(asObject);
  return {
    id:cleanText(batch.id),schedule_id:cleanText(batch.schedule_id),schedule_name:cleanText(scheduleNames.get(cleanText(batch.schedule_id))),
    pay_date:cleanText(batch.pay_date),period_start:cleanText(batch.period_start),period_end:cleanText(batch.period_end),run_type:cleanText(batch.run_type||'regular'),
    status:cleanText(batch.status),currency:cleanText(batch.currency||'USD'),total_cents:Number(batch.total_cents||0),
    employee_total_cents:Number(batch.employee_total_cents||0),subcontractor_total_cents:Number(batch.subcontractor_total_cents||0),
    approval:{status:cleanText(approval.status),requested_approvers:asArray(approval.requested_approvers).map(asObject).map(a=>({user_id:cleanText(a.user_id),name:cleanText(a.name)})),
      decisions:decisions.map(d=>({user_id:cleanText(d.user_id),name:cleanText(d.name),decision:cleanText(d.decision),note:cleanText(d.note),decided_at:cleanText(d.decided_at)})),
      submitted_by:asObject(approval.submitted_by),submitted_at:cleanText(approval.submitted_at)},
    left_out:asArray(asObject(batch.metadata).left_out).map(asObject).map(e=>({payee:{type:cleanText(asObject(e.payee).type),id:cleanText(asObject(e.payee).id),name:cleanText(asObject(e.payee).name)},kind:cleanText(e.kind),amount_cents:Number(e.amount_cents||0),reason:cleanText(e.reason)})),
    my_decision:cleanText(decisions.find(d=>cleanText(d.user_id)===userId)?.decision),
    items:asArray(batch.items).map(asObject).map(item=>({payee:{type:cleanText(asObject(item.payee).type),id:cleanText(asObject(item.payee).id),name:cleanText(asObject(item.payee).name),worker_type:cleanText(asObject(item.payee).worker_type||'employee')},
      gross_cents:Number(item.gross_cents||0),deduction_cents:Number(item.deduction_cents||0),net_cents:Number(item.net_cents||0),subgroup_totals:asObject(item.subgroup_totals),
      paid_through:cleanText(asObject(item.metadata).paid_through)||'payroll',due_date:cleanText(asObject(item.metadata).due_date)}))
  };
}
/** Pay runs waiting for the signed-in user's decision as a named approver. Needs no payroll permission: being named is the authority. */
export async function myPayRunApprovals(ctx:PlatformAuthContext){
  const [runs,schedules]=await Promise.all([listPayrollBatches(ctx.orgId,{limit:200}),listPayrollSchedules(ctx.orgId,true)]);
  const names=new Map(schedules.map(s=>[cleanText(s.id),cleanText(s.name)]));
  const runsList=runs.filter(batch=>cleanText(batch.status)!=='void'&&cleanText(asObject(batch.approval).status)==='pending'&&asArray(asObject(batch.approval).requested_approvers).map(asObject).some(a=>cleanText(a.user_id)===ctx.userId));
  return {approvals:runsList.map(batch=>approvalView(batch as JsonObject,ctx.userId,names)),count:runsList.length};
}
/** A named approver approves or rejects a pay run waiting for them. applyPayrollBatchAction refuses anyone not named. */
export async function decideOnPayRun(ctx:PlatformAuthContext,batchId:string,input:{decision:'approve'|'reject';note?:string}){
  const batch=await applyPayrollBatchAction(ctx.orgId,batchId,{action:input.decision,note:cleanText(input.note),actor:{user_id:ctx.userId,name:cleanText(asObject(ctx.user).name||asObject(ctx.user).email)}});
  await payRunApprovalChanged(ctx.orgId,batch as JsonObject);
  const schedules=await listPayrollSchedules(ctx.orgId,true);
  return approvalView(batch as JsonObject,ctx.userId,new Map(schedules.map(s=>[cleanText(s.id),cleanText(s.name)])));
}
