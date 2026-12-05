import { billingStore, put, record, records } from "./storage.js";
import type { Account, Price, Subscription } from "./model.js";
import { conflict, PlatformError } from "../platform/errors.js";

export async function storageAllowance(org:string) {
  const subscriptions=await records<Subscription>(org,"subscription");
  if(!subscriptions.some(s=>s.price.allowances?.storage_bytes!==undefined)){
    if(!(await record<Account>(org,"account","account"))?.enforce)return null;
    if(!(await records<Price>("_platform","price")).some(p=>p.published&&p.allowances?.storage_bytes!==undefined))return null;
  }
  const now=new Date().toISOString();
  const active=subscriptions.filter(s=>s.starts_at<=now&&(!s.ends_at||s.ends_at>now)&&(!s.stripe_subscription_id||(s.paid_through||"")>now));
  const limits=active.map(s=>s.price.allowances?.storage_bytes||0);
  return Math.max(await (await import("./storage-usage.js")).freeStorageBytes(org),...limits);
}
/** Render first, then check and commit under the same lock used by plan changes.
 * Everything the organization stores counts (storage-usage.ts); replacing media credits its old bytes. */
export async function withStorageAllowance<T>(org:string,mediaId:string,bytes:number,commit:()=>Promise<T>):Promise<T> {
  if(await storageAllowance(org)===null)return commit();
  return billingStore().transaction(async()=>{
    const limit=await storageAllowance(org);if(limit===null)return commit();
    const storage=await import("../platform/storage.js");
    // Everything the organization stores counts against its allowance, not only media.
    const usage=await (await import("./storage-usage.js")).organizationStorageUsage(org);
    let replaced=0;
    try {
      const old=await storage.readMediaMetadata(org,mediaId);
      replaced=Object.values((old.variants||{}) as Record<string,any>).reduce((sum,v)=>sum+Number(v.size_bytes||0),0)||Number(old.size_bytes||0);
    }catch(error){if(!(error instanceof PlatformError)||error.statusCode!==404)throw error;}
    const after=usage.used_bytes-replaced+bytes;
    if(after>limit){
      // GP-526: going over is a soft stop. The first time, the extra storage is given and said (storage-attention.ts);
      // only past it is an upload refused.
      const grace=await storageGraceBytes(org),given=await storageGraceGiven(org,limit);
      if(after>limit+grace){
        if(given)throw conflict("storage_grace_used","You have used the extra storage too. Get more storage or remove files to keep adding.");
        throw conflict("billing_storage_allowance","That would put you over your storage limit. Get more storage or remove files first.");
      }
      if(!given){
        await put(org,"storage-grace","current",{allowance_bytes:limit,grace_bytes:grace,given_at:new Date().toISOString()} satisfies StorageGrace);
        (await import("./storage-attention.js")).forgetStorageStanding(org);
      }
    }
    return commit();
  },org);
}

/** Extra storage an organization may use past its allowance before uploads stop (the `platform.storage_grace_mb` setting). */
export async function storageGraceBytes(org:string) {
  const values=await (await import("../platform/capabilities.js")).rawCapabilityValues(org);
  const mb=Number(values["platform.storage_grace_mb"]??100);
  return Math.floor(Math.max(0,Number.isFinite(mb)?mb:100)*1048576);
}

export type StorageGrace={allowance_bytes:number;grace_bytes:number;given_at:string};
/** The extra storage was given while the organization had this allowance; a new allowance (more storage bought, a plan
 * ending) starts over, so going over it is said again. */
export async function storageGraceGiven(org:string,limit:number) {
  const grace=await record<StorageGrace>(org,"storage-grace","current");
  return grace&&grace.allowance_bytes===limit?grace:null;
}
