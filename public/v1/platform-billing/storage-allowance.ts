import { billingStore, record, records } from "./storage.js";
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
    if(usage.used_bytes-replaced+bytes>limit)throw conflict("billing_storage_allowance","Your storage allowance is full. Upgrade storage in Billing or remove files before uploading.");
    return commit();
  },org);
}
