/** Contact notes (GP-523): a contact's own notes thread, the same Notes contract as a project's. It is a channel of
 * type `project` with no project, keyed `contact-notes:<contact id>` and naming its contact in `settings.contact_id`,
 * which only this adapter writes. Access is the contact's: `view_contacts` and the contact's branches
 * (docs/architecture/contacts.md), checked on every read and post; nothing the caller sends names who they are.
 * A contact merge carries the thread to the survivor (contactNotesReferenceAdapter). */
import type {PlatformAuthContext} from '../platform/auth.js';
import {hasPermission} from '../platform/auth.js';
import {forbidden,notFound} from '../platform/errors.js';
import {assertSeeBranches,branchScope} from '../workforce/branch-scope.js';
import type {ReferenceAdapter} from '../contacts/references.js';
import * as store from './storage.js';
import {channelViewFor} from './service.js';
const clean=(v:unknown)=>String(v??'').trim();
export const contactNotesKey=(contactId:string)=>'contact-notes:'+contactId;

/** The contact as the caller may see it (a merged id resolves to the contact it was merged into). */
export async function authorizeContactNotes(ctx:PlatformAuthContext,contactId:string){
 if(!hasPermission(ctx,'view_contacts'))throw forbidden('contact_notes_denied','This contact\'s notes are not available to you.');
 const {readContact}=await import('../contacts/records.js');
 let contact;
 try{contact=await readContact(ctx.orgId,clean(contactId));}
 catch{throw notFound('contact_not_found','This contact does not exist.');}
 if(contact.branch_ids.length)assertSeeBranches(branchScope(ctx),contact.branch_ids);
 return contact;
}

const contactName=(contact:{name?:string;email?:string;phone?:string})=>clean(contact.name||contact.email||contact.phone).slice(0,80)||'Contact';

/** Finds or makes the contact's thread and joins the caller to it, like `ensureProjectChannel`. */
export async function ensureContactNotes(ctx:PlatformAuthContext,contactId:string){
 const contact=await authorizeContactNotes(ctx,contactId);
 const key=contactNotesKey(contact.id),name=contactName(contact);
 let channel=await store.findChannelByDmKey(ctx.orgId,key);
 if(!channel){
  try{channel=await store.createChannelRecord({organization_id:ctx.orgId,type:'project',dm_key:key,name,created_by:ctx.userId,settings:{contact_id:contact.id}});}
  catch(error){channel=await store.findChannelByDmKey(ctx.orgId,key);if(!channel)throw error;}
 }else if(channel.name!==name)channel=await store.updateChannelRecord(ctx.orgId,channel.id,{name})||channel;
 if(!(await store.readChannelMember(channel.id,ctx.userId)))await store.upsertChannelMember({channel_id:channel.id,organization_id:ctx.orgId,user_id:ctx.userId,role:'member'});
 return channelViewFor(ctx,channel);
}

/** The contact's thread as this member sees it, without creating or joining anything; null when there is none yet
 * or they are not in it (then `ensureContactNotes` is the way in). */
export async function findContactNotes(ctx:PlatformAuthContext,contactId:string){
 const contact=await authorizeContactNotes(ctx,contactId);
 const channel=await store.findChannelByDmKey(ctx.orgId,contactNotesKey(contact.id));
 if(!channel||!(await store.readChannelMember(channel.id,ctx.userId)))return null;
 return channelViewFor(ctx,channel);
}

/** A merge carries the merged contact's notes to the survivor. With no thread on the survivor the thread itself is
 * renamed to it; otherwise its messages move into the survivor's thread after the survivor's own (new sequence
 * numbers, everything keyed to them moved too), its members join, and the emptied thread is archived. */
export function contactNotesReferenceAdapter():ReferenceAdapter{
 return {
  id:'contact-notes',
  async repoint(org,fromId,toId){
   const db=store.getChannelsDatabase();
   return db.transaction(async tx=>{
    const from=await store.findChannelByDmKey(org,contactNotesKey(fromId));
    if(!from)return 0;
    const to=await store.findChannelByDmKey(org,contactNotesKey(toId));
    if(!to){
     await store.updateChannelRecord(org,from.id,{dm_key:contactNotesKey(toId),settings:{...from.settings,contact_id:toId}});
     return 1;
    }
    // Serialize posts to the survivor's thread while its sequence is extended.
    await tx.prepare('UPDATE channels SET updated_at=updated_at WHERE organization_id=? AND id=?').run(org,to.id);
    const base=Number((await tx.prepare('SELECT message_seq FROM channels WHERE organization_id=? AND id=?').get(org,to.id) as {message_seq?:unknown}|undefined)?.message_seq||0);
    const rows=await tx.prepare('SELECT id, created_at FROM messages WHERE organization_id=? AND channel_id=? ORDER BY seq').all(org,from.id) as Array<{id:unknown;created_at:unknown}>;
    let seq=base,last=clean(to.last_message_at);
    for(const row of rows){
     const id=clean(row.id);seq++;
     await tx.prepare('UPDATE messages SET channel_id=?, seq=? WHERE organization_id=? AND id=?').run(to.id,seq,org,id);
     await tx.prepare('UPDATE message_mentions SET channel_id=?, seq=? WHERE organization_id=? AND message_id=?').run(to.id,seq,org,id);
     await tx.prepare('UPDATE message_reactions SET channel_id=? WHERE organization_id=? AND message_id=?').run(to.id,org,id);
     await tx.prepare('UPDATE messages_fts SET channel_id=? WHERE organization_id=? AND message_id=?').run(to.id,org,id);
     if(clean(row.created_at)>last)last=clean(row.created_at);
    }
    for(const table of ['message_attachments','channel_attention_items','channel_thread_subscriptions'])await tx.prepare(`UPDATE ${table} SET channel_id=? WHERE organization_id=? AND channel_id=?`).run(to.id,org,from.id);
    await tx.prepare('UPDATE channels SET message_seq=?, last_message_at=? WHERE organization_id=? AND id=?').run(seq,last||null,org,to.id);
    for(const member of await store.listChannelMembers(from.id))if(!(await store.readChannelMember(to.id,member.user_id)))await store.upsertChannelMember({channel_id:to.id,organization_id:org,user_id:member.user_id,role:'member'});
    await store.updateChannelRecord(org,from.id,{dm_key:null,archived_at:new Date().toISOString(),settings:{...from.settings,merged_into_channel_id:to.id}});
    return rows.length+1;
   });
  }
 };
}
