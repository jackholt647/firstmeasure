import { commsMessageView } from "../service.js";
import type { SQLInputValue } from "node:sqlite";
import { incomingWorkflowSql } from "../../messaging/communications_storage.js";
import { listCalls, readCall, callRow, database, object, text, type CustomerCall, type Json } from "./storage.js";

// People read a call's outcome as words, never as its stored key (FM-555).
const dispositionLabels:Record<string,string>={answered:"Answered",voicemail:"Left voicemail",no_answer:"No answer",busy:"Busy",wrong_number:"Wrong number",
  callback:"Call back",do_not_call:"Do not call",technical_failure:"Technical failure",skipped:"Skipped"};
const stateLabels:Record<string,string>={created:"Starting call",agent_connecting:"Connecting",dialing:"Dialing",ringing:"Ringing",queued:"Waiting in queue",
  connected:"On call",held:"On hold",ended:"Call ended",canceled:"Canceled",failed:"Could not connect",busy:"Busy",no_answer:"No answer",rejected:"Declined"};
function humanize(value:string){return value.replaceAll("_"," ").replace(/^./,c=>c.toUpperCase());}
export function callOutcomeText(call:Pick<CustomerCall,"direction"|"state"|"connected_at"|"result">){
  const disposition=text(object(call.result).disposition),state=text(call.state);
  if(disposition)return dispositionLabels[disposition]||humanize(disposition);
  if(!call.connected_at&&call.direction==="inbound"&&["no_answer","busy","rejected","ended"].includes(state))return "Missed call";
  if(!call.connected_at&&state==="ended")return "No answer";
  return stateLabels[state]||humanize(state)||"Call";
}
export function callActivity(call:CustomerCall){
  return commsMessageView({id:call.id,conversation_id:call.id,channel:"call",direction:call.direction,status:call.state,
    subject:text(call.metadata.purpose)||"Customer call",text_body:call.notes||callOutcomeText(call),
    sender:{name:call.customer_name,phone:call.customer_number},recipients:[],tags:[],project_id:call.project_id,contact_id:call.contact_id,
    created_at:call.created_at,updated_at:call.updated_at,metadata:{call_id:call.id,mode:call.mode,wrap_up_state:call.wrap_up_state,result:call.result},source:{type:"user"}});
}
export async function callActivityRows(orgId:string,filters:Json={}){return (await listCalls(orgId,filters)).calls.map(callActivity);}
export async function workflow(orgId:string,kind:string,sourceId:string,fallback:Json={}):Promise<Json & {status:string;owner_user_id:string;snoozed_until:string;revision:number}>{
  if(kind==='call'){const call=(await readCall(orgId,sourceId));fallback={owner_user_id:call.owner_user_id,status:call.wrap_up_state==='saved'?'closed':'open',...fallback};}
  const row=object((await database().prepare("SELECT * FROM customer_communication_workflow WHERE organization_id=? AND kind=? AND source_id=?").get(orgId,kind,sourceId)));
  return {status:"open",owner_user_id:"",snoozed_until:"",revision:0,...fallback,...row};
}
export async function incomingWorkflow(orgId:string,kind:string,sourceId:string,inboundAt:string,userId='',fallback:Json={}){
  let flow=(await workflow(orgId,kind,sourceId,fallback));
  if(inboundAt&&text(flow.updated_at)&&inboundAt>text(flow.updated_at)&&(flow.status==='closed'||text(flow.snoozed_until))){
    (await database().prepare("UPDATE customer_communication_workflow SET status='open',snoozed_until='',revision=revision+1,updated_at=? WHERE organization_id=? AND kind=? AND source_id=? AND revision=?")
      .run(inboundAt,orgId,kind,sourceId,flow.revision));flow=(await workflow(orgId,kind,sourceId,fallback));
  }
  return {...flow,unread_count:(await unreadSince(orgId,userId,kind,sourceId,inboundAt))?1:0};
}
/** Whether this person has not opened the conversation since its last inbound message (their read marker). */
export async function unreadSince(orgId:string,userId:string,kind:string,sourceId:string,inboundAt:string){
  if(!userId||!inboundAt)return false;
  const marker=object((await database().prepare("SELECT read_at FROM customer_communication_read_markers WHERE organization_id=? AND user_id=? AND kind=? AND source_id=?").get(orgId,userId,kind,sourceId)));
  return inboundAt>text(marker.read_at);
}
/**
 * One page of calls for the organization inbox, newest first. Branch, workflow status and snooze are applied in
 * the query before the limit; `before_at` + `before_id` continue after the previous page's last row.
 */
export async function callInbox(orgId:string,filters:Json={}){
  const flow=incomingWorkflowSql("(CASE WHEN c.direction='inbound' THEN c.created_at ELSE '' END)","(CASE WHEN c.wrap_up_state='saved' THEN 'closed' ELSE 'open' END)");
  const clauses=["c.organization_id=?","c.mode<>'diagnostic'"],values:SQLInputValue[]=[orgId];
  if(text(filters.branch_id)){clauses.push("c.branch_id=?");values.push(text(filters.branch_id));}
  if(text(filters.before_at)&&text(filters.before_id)){clauses.push("(c.created_at<? OR (c.created_at=? AND c.id<?))");values.push(text(filters.before_at),text(filters.before_at),text(filters.before_id));}
  if(text(filters.status)){clauses.push(`${flow.status}=?`);values.push(text(filters.status));}
  if(text(filters.project_id)){clauses.push("c.project_id=?");values.push(text(filters.project_id));}
  const owner=text(filters.owner_user_id);
  if(owner==="none")clauses.push("COALESCE(w.owner_user_id,c.owner_user_id,'')=''");
  else if(owner){clauses.push("COALESCE(w.owner_user_id,c.owner_user_id,'')=?");values.push(owner);}
  // A call somebody has to answer is one we missed (callOutcomeText's "Missed call").
  if(filters.missed===true||filters.needs_reply===true)clauses.push("c.direction='inbound' AND COALESCE(c.connected_at,'')='' AND c.state IN ('no_answer','busy','rejected','ended')");
  const now=text(filters.now)||new Date().toISOString();
  if(filters.snoozed===true){clauses.push(`${flow.snoozedUntil}>?`);values.push(now);}
  else if(filters.snoozed===false){clauses.push(`(${flow.snoozedUntil}='' OR ${flow.snoozedUntil}<=?)`);values.push(now);}
  const limit=Math.max(1,Math.min(251,Number(filters.limit)||50));
  const calls=(await database().prepare(`SELECT c.* FROM customer_calls c
    LEFT JOIN customer_communication_workflow w ON w.organization_id=c.organization_id AND w.kind='call' AND w.source_id=c.id
    WHERE ${clauses.join(" AND ")} ORDER BY c.created_at DESC,c.id DESC LIMIT ?`).all(...values,limit)).map(callRow) as CustomerCall[];
  return Promise.all(calls.map(async call=>{
    const flow=(await incomingWorkflow(orgId,"call",call.id,call.direction==='inbound'?call.created_at:'',text(filters.user_id)));
    return {id:call.id,channel:"call",subject:text(call.metadata.purpose)||"Customer call",project_id:call.project_id,project_title:"",contact_name:call.customer_name,contact_id:call.contact_id,
      missed:call.direction==='inbound'&&!call.connected_at&&['no_answer','busy','rejected','ended'].includes(text(call.state)),
      contact_address:call.customer_number,last_message:callActivity(call),last_message_at:call.created_at,...flow};
  }));
}
