import assert from "node:assert/strict";
import test,{before,after} from "node:test";
import {mkdtemp} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {stripeBillingFixture} from "./helpers/stripe-billing-fixture.js";
let billing:typeof import("../platform-billing/subscriptions.js"),store:typeof import("../platform-billing/storage.js"),service:typeof import("../platform-billing/service.js"),storage:typeof import("../platform/storage.js"),caps:typeof import("../platform/capabilities.js");
let sms:any,ai:any,free:any;
before(async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"subscription-checkout-"));Object.assign(process.env,{NODE_ENV:"test",PLATFORM_STORAGE_ROOT:root,STRIPE_TEST_MODE:"true",STRIPE_SECRET_KEY:"sk_test_fixture",STRIPE_BASE_URL:"https://dev.1m8.ai/portal"});
  if(process.env.TEST_POSTGRES_URL)Object.assign(process.env,{FIRSTMEASURE_DATABASE_MODE:"postgres",DATABASE_URL:process.env.TEST_POSTGRES_URL,POSTGRES_AUTO_MIGRATE:"false",POSTGRES_POOL_MAX:"4"});
  await import("../platform/capability_defs.js");await import("../assistant/capabilities.js");billing=await import("../platform-billing/subscriptions.js");store=await import("../platform-billing/storage.js");service=await import("../platform-billing/service.js");storage=await import("../platform/storage.js");caps=await import("../platform/capabilities.js");
  for(const [product,capability,monthly] of [["sms","apps.messaging",3000],["ai","apps.assistant",3000],["free","apps.equipment",0]] as const) {
    const price=await service.createPrice({product_id:product,name:product,capability_key:capability,monthly_cents:monthly},"operator");await service.publishPrice(price.id,"operator");if(product==="sms")sms=price;if(product==="ai")ai=price;if(product==="free")free=price;
  }
});
after(async()=>{await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores();});
async function org(id:string) {await storage.createOrganization({id,name:id});await caps.saveCapabilityValues(id,{"platform.expanded_access":true,"apps.messaging":true,"apps.assistant":true,"apps.equipment":true});await service.setAccount(id,true,"operator");}
test("first checkout charges first month; add-on charges only proration and preserves the paid plan",async()=>{
  const f=stripeBillingFixture();try{
    await org("checkout_delta");const original=(await storage.readGlobal("checkout_delta")).data;
    const q=await billing.quoteSubscription("checkout_delta",sms.id);assert.equal(q.current_monthly_cents,0);assert.equal(q.new_monthly_cents,3000);assert.equal(q.due_now_cents,3000);
    assert.equal((await store.records("checkout_delta","subscription")).length,0);
    const replies=await Promise.all([billing.acceptSubscription("checkout_delta",q.id,"owner"),billing.acceptSubscription("checkout_delta",q.id,"owner")]);assert.ok(replies.every(r=>r.paid));assert.equal(f.creates,1);
    const next=await billing.quoteSubscription("checkout_delta",ai.id);assert.equal(next.current_monthly_cents,3000);assert.equal(next.new_monthly_cents,6000);assert.equal(next.due_now_cents,1500);assert.equal(next.items.length,2);
    await billing.acceptSubscription("checkout_delta",next.id,"owner");assert.equal(f.mutations,1);assert.equal((await store.records("checkout_delta","subscription")).length,2);
    const update=f.calls.find(c=>c.route.startsWith("subscriptions/")&&c.fields.has("payment_behavior"))!;
    assert.equal(update.fields.get("payment_behavior"),"pending_if_incomplete");assert.equal(update.fields.get("proration_behavior"),"always_invoice");assert.equal(update.fields.get("proration_date"),String(next.proration_date));assert.equal(update.fields.get("items[1][price]"),null);
    assert.equal((await service.estimate("checkout_delta",new Date().toISOString().slice(0,7))).total_cents,0,"prepaid fees must not reappear in usage invoices");assert.deepEqual((await storage.readGlobal("checkout_delta")).data,original);
    const local=(await store.records<any>("checkout_delta","subscription"))[0];await billing.cancelRecurring("checkout_delta",local.id,"owner");assert.ok((await store.record<any>("checkout_delta","subscription",local.id)).ends_at);assert.equal([...f.subscriptions.values()][0].items.data.length,1);
  }finally{f.restore();}
});
test("declined and asynchronous add-on payments cannot grant access; verified retry activates once",async()=>{
  const f=stripeBillingFixture();try{
    await org("checkout_decline");await billing.acceptSubscription("checkout_decline",(await billing.quoteSubscription("checkout_decline",sms.id)).id,"owner");
    f.paid=false;const q=await billing.quoteSubscription("checkout_decline",ai.id);const result=await billing.acceptSubscription("checkout_decline",q.id,"owner");assert.ok("pending" in result&&result.pending);assert.ok("url" in result&&result.url?.startsWith("https://invoice.stripe.com"));
    assert.equal((await service.applyEntitlements("checkout_decline",{"apps.assistant":true}))["apps.assistant"],false);
    const sub=[...f.subscriptions.values()][0];sub.latest_invoice.status="paid";sub.items.data.push(sub.pending_update.item);sub.pending_update=null;
    await billing.reconcileSubscriptions("checkout_decline","test");await billing.reconcileSubscriptions("checkout_decline","test");assert.equal((await store.records("checkout_decline","subscription")).length,2);
    assert.equal((await service.applyEntitlements("checkout_decline",{"apps.assistant":true}))["apps.assistant"],true);
    const local=(await store.records<any>("checkout_decline","subscription")).find(s=>s.product_id===ai.product_id);local.paid_through="2000-01-01T00:00:00.000Z";await store.put("checkout_decline","subscription",local.id,local);sub.latest_invoice.status="open";sub.status="past_due";
    await billing.reconcileSubscriptions("checkout_decline","test");assert.equal((await service.applyEntitlements("checkout_decline",{"apps.assistant":true}))["apps.assistant"],false);
    sub.latest_invoice.status="paid";sub.status="active";await billing.reconcileSubscriptions("checkout_decline","test");assert.equal((await service.applyEntitlements("checkout_decline",{"apps.assistant":true}))["apps.assistant"],true);
  }finally{f.restore();}
});
test("lost responses reuse persisted requests and concurrent different quotes cannot double charge",async()=>{
  const f=stripeBillingFixture();try{
    await org("checkout_retry");const q=await billing.quoteSubscription("checkout_retry",sms.id);const competing=await billing.quoteSubscription("checkout_retry",ai.id);
    f.loseResponse=true;await assert.rejects(billing.acceptSubscription("checkout_retry",q.id,"owner"),/response was lost/);assert.equal((await store.records("checkout_retry","subscription")).length,0);
    await assert.rejects(billing.acceptSubscription("checkout_retry",competing.id,"owner"),{code:"billing_checkout_pending"});
    assert.equal((await billing.acceptSubscription("checkout_retry",q.id,"owner")).paid,true);assert.equal(f.creates,1);
    const keys=f.calls.filter(c=>c.route==="checkout/sessions").map(c=>c.key);assert.equal(keys[0],keys[1]);
    const upgrade=await billing.quoteSubscription("checkout_retry",ai.id);f.loseResponse=true;await assert.rejects(billing.acceptSubscription("checkout_retry",upgrade.id,"owner"));assert.equal((await billing.acceptSubscription("checkout_retry",upgrade.id,"owner")).paid,true);assert.equal(f.mutations,1);
  }finally{f.restore();}
});
test("stale quotes, changed amounts, wrong tenants and mismatched payments fail closed",async()=>{
  const f=stripeBillingFixture();try{
    await org("checkout_guards");let q=await billing.quoteSubscription("checkout_guards",sms.id);q.expires_at="2000-01-01T00:00:00.000Z";await store.put("checkout_guards","quote",q.id,q);
    await assert.rejects(billing.acceptSubscription("checkout_guards",q.id,"owner"),{code:"billing_quote_expired"});await assert.rejects(billing.acceptSubscription("another_org",q.id,"owner"),{code:"billing_quote_missing"});assert.equal(f.creates,0);
    q=await billing.quoteSubscription("checkout_guards",sms.id);f.paid=false;await billing.acceptSubscription("checkout_guards",q.id,"owner");const session=[...f.sessions.values()][0];session.payment_status="paid";session.amount_total++;
    await assert.rejects(billing.reconcileSubscriptions("checkout_guards","test"),{code:"billing_payment_mismatch"});assert.equal((await store.records("checkout_guards","subscription")).length,0);
    session.amount_total--;session.payment_status="unpaid";await billing.cancelPurchase("checkout_guards",q.id);assert.equal((await store.record<any>("checkout_guards","purchase",q.id)).status,"expired");
    f.paid=true;await billing.acceptSubscription("checkout_guards",(await billing.quoteSubscription("checkout_guards",sms.id)).id,"owner");
    const upgrade=await billing.quoteSubscription("checkout_guards",ai.id);f.proration++;await assert.rejects(billing.acceptSubscription("checkout_guards",upgrade.id,"owner"),{code:"billing_quote_changed"});assert.equal(f.mutations,0);
    await caps.saveCapabilityValues("checkout_guards",{"apps.assistant":false});await assert.rejects(billing.quoteSubscription("checkout_guards",ai.id),{code:"billing_feature_unavailable"});
  }finally{f.restore();}
});
test("an abandoned Stripe checkout never locks the organization out (GP-228)",async()=>{
  const f=stripeBillingFixture();try{
    await org("checkout_abandoned");f.paid=false;
    const first=await billing.quoteSubscription("checkout_abandoned",sms.id);const left=await billing.acceptSubscription("checkout_abandoned",first.id,"owner");assert.ok("pending" in left&&left.pending);
    // The person went Back from Stripe (or its page never loaded): reviewing again is allowed, and only accepting expires the old session.
    const again=await billing.quoteSubscription("checkout_abandoned",sms.id);assert.equal([...f.sessions.values()][0].status,"open");
    const retry=await billing.acceptSubscription("checkout_abandoned",again.id,"owner");assert.ok("url" in retry&&retry.url);assert.equal(f.creates,2);
    const sessions=[...f.sessions.values()];assert.equal(sessions[0].status,"expired");assert.equal(sessions[1].status,"open");
    assert.equal((await store.record<any>("checkout_abandoned","purchase",first.id)).status,"expired");assert.equal((await store.record<any>("checkout_abandoned","purchase",again.id)).status,"pending");
    // A session paid in the meantime is recorded as paid, never expired, and the stale review fails closed.
    const other=await billing.quoteSubscription("checkout_abandoned",ai.id);sessions[1].payment_status="paid";sessions[1].status="complete";const paidSub=f.subscriptions.get(sessions[1].subscription);paidSub.status="active";paidSub.latest_invoice.status="paid";
    await assert.rejects(billing.acceptSubscription("checkout_abandoned",other.id,"owner"),{code:"billing_quote_changed"});
    assert.equal((await store.record<any>("checkout_abandoned","purchase",again.id)).status,"paid");assert.equal(sessions[1].status,"complete");assert.equal(f.creates,2);
    assert.equal((await store.records("checkout_abandoned","subscription")).length,1);
  }finally{f.restore();}
});
test("free products activate without contacting Stripe",async()=>{
  const f=stripeBillingFixture();try{await org("checkout_free");const q=await billing.quoteSubscription("checkout_free",free.id);assert.equal(q.due_now_cents,0);await billing.acceptSubscription("checkout_free",q.id,"owner");assert.equal(f.calls.length,0);assert.equal((await store.records("checkout_free","subscription")).length,1);}finally{f.restore();}
});

test("SMS tier changes preserve used messages, pause at limit, and resume after renewal",async()=>{
 const f=stripeBillingFixture();try{
  const allowances=await import("../platform-billing/allowances.js");
  const basic=await service.createPrice({product_id:"sms",plan_key:"basic",name:"SMS Basic",capability_key:"apps.messaging",monthly_cents:3000,allowances:{sms_messages:2}},"operator");await service.publishPrice(basic.id,"operator");
  const advanced=await service.createPrice({product_id:"sms",plan_key:"advanced",name:"SMS Advanced",capability_key:"apps.messaging",monthly_cents:10000,allowances:{sms_messages:5}},"operator");await service.publishPrice(advanced.id,"operator");
  await org("sms_tiers");await billing.acceptSubscription("sms_tiers",(await billing.quoteSubscription("sms_tiers",basic.id)).id,"owner");
  const reservations=await Promise.all(["a","b","c"].map(id=>allowances.reserveSms("sms_tiers",id)));assert.equal(reservations.filter(Boolean).length,2);
  assert.equal(await allowances.reserveSms("sms_tiers","a"),true,"retry does not consume another message");assert.equal((await allowances.smsAllowance("sms_tiers"))?.paused,true);
  const q=await billing.quoteSubscription("sms_tiers",advanced.id);assert.equal(q.current_monthly_cents,3000);assert.equal(q.new_monthly_cents,10000);assert.ok(q.replaces_item_id);
  f.paid=false;await billing.acceptSubscription("sms_tiers",q.id,"owner");assert.equal((await allowances.smsAllowance("sms_tiers"))?.limit,2);
  const sub=[...f.subscriptions.values()][0];sub.latest_invoice.status="paid";sub.items.data=[sub.pending_update.item];sub.pending_update=null;f.paid=true;
  await billing.reconcileSubscriptions("sms_tiers","test");assert.equal(sub.items.data.length,1);assert.equal((await allowances.smsAllowance("sms_tiers"))?.used,2);assert.equal((await allowances.smsAllowance("sms_tiers"))?.limit,5);assert.equal(await allowances.reserveSms("sms_tiers","c"),true);
  sub.items.data[0].current_period_start=Math.floor(Date.now()/1000)+10;sub.items.data[0].current_period_end+=30*86400;
  await billing.reconcileSubscriptions("sms_tiers","test");assert.equal((await allowances.smsAllowance("sms_tiers"))?.used,0);
 }finally{f.restore();}
});
test("cancel, resume and cancel again are independent idempotent operations, including past due",async()=>{
 const f=stripeBillingFixture();try{
  await org("resume_plan");await billing.acceptSubscription("resume_plan",(await billing.quoteSubscription("resume_plan",sms.id)).id,"owner");
  const local=(await store.records<any>("resume_plan","subscription"))[0],sub=[...f.subscriptions.values()][0];
  sub.status="past_due";sub.latest_invoice.status="open";
  await billing.cancelRecurring("resume_plan",local.id,"owner");assert.equal(sub.cancel_at_period_end,true);
  await billing.resumeRecurring("resume_plan",local.id,"owner");assert.equal(sub.cancel_at_period_end,false);assert.equal((await store.record<any>("resume_plan","subscription",local.id)).ends_at,null);
  await billing.cancelRecurring("resume_plan",local.id,"owner");assert.equal(sub.cancel_at_period_end,true);
  const cancels=f.calls.filter(c=>c.fields.get("cancel_at_period_end")==="true");assert.notEqual(cancels[0]!.key,cancels[1]!.key);
  assert.match((await billing.customerPortal("resume_plan")).url,/^https:\/\/billing.stripe.com/);
  await assert.rejects(billing.customerPortal("wrong_org"),{code:"billing_customer_missing"});
 }finally{f.restore();}
});

test("usage auto-collection survives a lost response, cannot duplicate charges and isolates credit billing",async()=>{
 const f=stripeBillingFixture();try{
  const {collectInvoice}=await import("../platform-billing/collection.js");await org("auto_usage");
  await billing.acceptSubscription("auto_usage",(await billing.quoteSubscription("auto_usage",sms.id)).id,"owner");
  const original=(await storage.readGlobal("auto_usage")).data;
  await store.put("auto_usage","invoice","2020-01",{id:"2020-01",period:"2020-01",currency:"USD",total_cents:1250,status:"open",lines:[]});
  f.loseResponse=true;await assert.rejects(collectInvoice("auto_usage","2020-01"),/response was lost/);
  await collectInvoice("auto_usage","2020-01");await collectInvoice("auto_usage","2020-01");
  assert.equal((await store.record<any>("auto_usage","invoice","2020-01")).status,"paid");
  const creates=f.calls.filter(c=>c.route==="invoices");assert.equal(creates.length,2);assert.equal(creates[0]!.key,creates[1]!.key);assert.equal(creates[0]!.fields.get("collection_method"),"charge_automatically");
  assert.equal(f.calls.filter(c=>c.route==="invoiceitems").length,1);assert.deepEqual((await storage.readGlobal("auto_usage")).data,original);
  await store.put("auto_usage","invoice","2020-02",{id:"2020-02",period:"2020-02",currency:"USD",total_cents:500,status:"open",lines:[]});
  f.paid=false;await collectInvoice("auto_usage","2020-02");assert.equal((await store.record<any>("auto_usage","invoice","2020-02")).status,"open");
  const pending=(await store.record<any>("auto_usage","automatic-invoice","2020-02"));f.invoices.get(pending.stripe_id).status="paid";
  await collectInvoice("auto_usage","2020-02");assert.equal((await store.record<any>("auto_usage","invoice","2020-02")).status,"paid");
  f.paid=true;f.credit=500;await store.put("auto_usage","invoice","2020-03",{id:"2020-03",period:"2020-03",currency:"USD",total_cents:500,status:"open",lines:[]});await collectInvoice("auto_usage","2020-03");const credited=await store.record<any>("auto_usage","invoice","2020-03");assert.equal(credited.status,"paid");assert.equal(credited.amount_paid_cents,0);assert.equal(credited.amount_remaining_cents,0);
 }finally{f.restore();}
});
test("storage limits serialize uploads, credit replaced bytes, and retain files after cancellation",async()=>{
 await org("storage_quota");await caps.saveCapabilityValues("storage_quota",{"platform.free_storage_gb":0,"platform.storage_grace_mb":0});
 const price=await service.createPrice({product_id:"storage",name:"Tiny storage fixture",capability_key:"platform.purchasable_storage",monthly_cents:5,allowances:{storage_bytes:10}},"operator");await service.publishPrice(price.id,"operator");
 const local=await service.subscribe("storage_quota",price.id,"storage-accept","owner");
 const effective=await service.applyEntitlements("storage_quota",{"platform.storage_limits":true,"platform.free_storage_gb":0});assert.equal(Number(effective["platform.free_storage_gb"])*1073741824,10,"Existing upload controls receive purchased capacity");
 const upload=(id:string,n:number)=>storage.storeMediaUpload("storage_quota",{id,fileName:"fixture.txt",contentType:"text/plain",bytes:Buffer.alloc(n)});
 const result=await Promise.allSettled([upload("one",6),upload("two",6)]);assert.equal(result.filter(r=>r.status==="fulfilled").length,1);assert.equal((result.find(r=>r.status==="rejected") as PromiseRejectedResult).reason.code,"billing_storage_allowance");
 const media=await storage.listMedia("storage_quota");await upload(String(media[0]!.id),8);assert.equal((await storage.mediaStorageUsage("storage_quota")).used_bytes,8);
 await service.cancelSubscription("storage_quota",local.id,"owner");const ended=await store.record<any>("storage_quota","subscription",local.id);ended.ends_at="2000-01-01T00:00:00Z";await store.put("storage_quota","subscription",local.id,ended);assert.equal((await storage.mediaStorageUsage("storage_quota")).used_bytes,8);await assert.rejects(upload("three",1),{code:"billing_storage_allowance"});
});

test("resuming a removed add-on cannot renew a different cancelled add-on",async()=>{
 const f=stripeBillingFixture();try{
  await org("resume_multiple");await billing.acceptSubscription("resume_multiple",(await billing.quoteSubscription("resume_multiple",sms.id)).id,"owner");await billing.acceptSubscription("resume_multiple",(await billing.quoteSubscription("resume_multiple",ai.id)).id,"owner");
  const locals=await store.records<any>("resume_multiple","subscription"),one=locals.find(s=>s.product_id==="sms"),two=locals.find(s=>s.product_id==="ai"),sub=[...f.subscriptions.values()][0];
  await billing.cancelRecurring("resume_multiple",one.id,"owner");await billing.cancelRecurring("resume_multiple",two.id,"owner");
  await billing.resumeRecurring("resume_multiple",one.id,"owner");assert.equal(sub.cancel_at_period_end,false);assert.equal(sub.items.data.length,1);assert.equal(sub.items.data[0].price.unit_amount,3000);
  assert.ok((await store.record<any>("resume_multiple","subscription",two.id)).ends_at);
  await billing.resumeRecurring("resume_multiple",two.id,"owner");assert.equal(sub.items.data.length,2);assert.equal((await store.record<any>("resume_multiple","subscription",two.id)).ends_at,null);
 }finally{f.restore();}
});

test("commercial accounts require an SMS plan and receive only free storage before upgrading",async()=>{
 const {reserveSms}=await import("../platform-billing/allowances.js");const {storageAllowance}=await import("../platform-billing/storage-allowance.js");
 await org("commercial_no_plan");assert.equal(await reserveSms("commercial_no_plan","unpaid-delivery"),false);assert.equal(await storageAllowance("commercial_no_plan"),1073741824);
 await service.setAccount("commercial_no_plan",false,"operator");assert.equal(await reserveSms("commercial_no_plan","legacy-delivery"),true);assert.equal(await storageAllowance("commercial_no_plan"),null);
});

test("card changes including switching back update both renewal and open usage collection",async()=>{
 const f=stripeBillingFixture();try{
  const {collectInvoice}=await import("../platform-billing/collection.js");await org("card_switch");await billing.acceptSubscription("card_switch",(await billing.quoteSubscription("card_switch",sms.id)).id,"owner");
  await store.put("card_switch","invoice","2020-01",{id:"2020-01",period:"2020-01",currency:"USD",total_cents:500,status:"open",lines:[]});f.paid=false;
  for(const method of ['pm_first','pm_second','pm_first']){
   f.customerMethod=method;await billing.reconcileSubscriptions("card_switch","owner");await collectInvoice("card_switch","2020-01");
   assert.equal([...f.subscriptions.values()][0].default_payment_method,method);const attempt=await store.record<any>("card_switch","automatic-invoice","2020-01");assert.equal(f.invoices.get(attempt.stripe_id).default_payment_method,method);
  }
  assert.equal(f.calls.filter(c=>c.route==='invoiceitems').length,1);assert.equal(f.calls.filter(c=>c.route.endsWith('/finalize')).length,1,"Changing the card must not create another usage invoice");
 }finally{f.restore();}
});

test("storage usage counts every store by kind and the allowance includes more than media",async()=>{
  await org("storage_everything");await caps.saveCapabilityValues("storage_everything",{"platform.free_storage_gb":1});
  const usage=await import("../platform-billing/storage-usage.js");
  await storage.storeMediaUpload("storage_everything",{id:"photo",fileName:"p.txt",contentType:"image/x-fixture",bytes:Buffer.alloc(5)});
  await storage.storeMediaUpload("storage_everything",{id:"clip",fileName:"c.txt",contentType:"video/x-fixture",bytes:Buffer.alloc(7)});
  await storage.storeMediaUpload("storage_everything",{id:"pdf",fileName:"d.pdf",contentType:"application/pdf",bytes:Buffer.alloc(3)});
  const payroll=(await import("../payroll/storage.js")).getPayrollDatabase();
  await payroll.prepare("INSERT INTO payroll_artifacts(id,organization_id,artifact_type,report_type,file_name,content_type,content_blob,created_at) VALUES(?,?,?,?,?,?,?,?)").run("pay_1","storage_everything","export","summary","p.csv","text/csv",Buffer.alloc(11),new Date().toISOString());
  const measured=await usage.organizationStorageUsage("storage_everything",{fresh:true});
  const by=Object.fromEntries(measured.categories.map(c=>[c.id,c.bytes]));
  assert.equal(by.photos,5);assert.equal(by.videos,7);assert.equal(by.documents,3+11,"payroll exports count as documents beside PDFs");
  assert.equal(measured.used_bytes,measured.categories.reduce((sum,c)=>sum+c.bytes,0));
  assert.equal(measured.sources.find(s=>s.id==="payroll_exports")?.bytes,11);
  const summary=await usage.storageSummary("storage_everything");assert.equal(summary.free_bytes,1073741824);assert.equal(summary.allowance_bytes,1073741824);assert.equal(summary.used_bytes,measured.used_bytes);assert.equal(summary.plan,null);assert.equal(summary.monthly_cents,0);
  // Storage of other kinds fills the allowance media uploads are checked against.
  await caps.saveCapabilityValues("storage_everything",{"platform.free_storage_gb":0,"platform.storage_grace_mb":0});
  const price=await service.createPrice({product_id:"storage",plan_key:"everything",name:"Storage fixture",capability_key:"platform.purchasable_storage",monthly_cents:5,allowances:{storage_bytes:measured.used_bytes+2}},"operator");await service.publishPrice(price.id,"operator");
  await service.subscribe("storage_everything",price.id,"storage-everything","owner");
  await assert.rejects(storage.storeMediaUpload("storage_everything",{id:"more",fileName:"m.txt",contentType:"text/plain",bytes:Buffer.alloc(3)}),{code:"billing_storage_allowance"});
  const planned=await usage.storageSummary("storage_everything",{fresh:true});assert.equal(planned.plan?.storage_bytes,measured.used_bytes+2);assert.equal(planned.monthly_cents,5);assert.equal(planned.available_bytes,2);
});
test("GP-526: going over storage gives the extra storage once, says so, and stops uploads only past it",async()=>{
  await org("storage_grace");await caps.saveCapabilityValues("storage_grace",{"platform.free_storage_gb":0,"platform.storage_grace_mb":1});
  const usage=await import("../platform-billing/storage-usage.js");const {storageAttentionEntries}=await import("../platform-billing/storage-attention.js");
  const MB=1048576;
  const price=await service.createPrice({product_id:"storage",plan_key:"grace",name:"Grace fixture",capability_key:"platform.purchasable_storage",monthly_cents:5,allowances:{storage_bytes:MB}},"operator");await service.publishPrice(price.id,"operator");
  const first=await service.subscribe("storage_grace",price.id,"storage-grace","owner");
  const base=(await usage.organizationStorageUsage("storage_grace",{fresh:true})).used_bytes;
  const upload=(id:string,n:number)=>storage.storeMediaUpload("storage_grace",{id,fileName:"fixture.txt",contentType:"text/plain",bytes:Buffer.alloc(n)});
  const owner={role:"owner"} as any,crew={role:"member",accessProfile:{roles:[]},permissions:{}} as any,viewer={role:"member",accessProfile:{roles:[]},permissions:{view_platform_billing:true}} as any;
  const standing=async()=>{const s=await usage.storageSummary("storage_grace",{fresh:true});return {summary:s,standing:{state:s.state,percent_used:s.percent_used,grace_bytes:s.grace_bytes,grace_given_at:s.grace_given_at}};};

  await upload("half",Math.floor(MB/2)-base);
  assert.equal((await standing()).summary.state,"ok");assert.deepEqual(storageAttentionEntries((await standing()).standing,owner),[],"no banner under 90 %");
  await upload("near",Math.ceil(MB*0.45)+1);
  let now=await standing();assert.equal(now.summary.state,"near");assert.equal(now.summary.percent_used,95);
  const [near]=storageAttentionEntries(now.standing,owner);assert.equal(near?.title,"You're using 95% of your storage");assert.equal(near?.cta_label,"Get more storage");assert.ok(near!.priority>100,"above the payments setup banner");assert.deepEqual(near?.frontend_action,{route:{tab:"company_settings",sub:"billing",settingsView:"storage"}});
  assert.deepEqual(storageAttentionEntries(now.standing,crew),[],"nearly full is only for billing");
  assert.equal(storageAttentionEntries(now.standing,viewer)[0]?.cta_label,"View storage");

  // Past the allowance: the upload goes through, the extra storage is given once and said.
  await upload("over",Math.floor(MB/2));
  now=await standing();assert.equal(now.summary.state,"over");assert.ok(now.summary.grace_given_at);assert.equal(now.summary.grace_bytes,MB);
  const [over]=storageAttentionEntries(now.standing,owner);assert.equal(over?.title,"You went over your storage");assert.match(over!.body,/given you 1 MB extra/);assert.equal(over?.tone,"danger");
  const [overCrew]=storageAttentionEntries(now.standing,crew);assert.match(overCrew!.body,/Ask a billing administrator/);assert.equal(overCrew?.cta_label,"");
  const given=now.summary.grace_given_at;await upload("more",1000);assert.equal((await standing()).summary.grace_given_at,given,"given once");
  // Past the extra storage too: refused, and said as such.
  await assert.rejects(upload("too_much",MB),{code:"storage_grace_used"});
  await upload("fill",(now.summary.allowance_bytes+MB)-(await usage.organizationStorageUsage("storage_grace",{fresh:true})).used_bytes);
  now=await standing();assert.equal(now.summary.state,"full");assert.match(storageAttentionEntries(now.standing,owner)[0]!.body,/used the extra 1 MB too/);
  // More storage starts over: the next time it goes over, it is said again.
  const bigger=await service.createPrice({product_id:"storage",plan_key:"grace",name:"Grace fixture 2",capability_key:"platform.purchasable_storage",monthly_cents:9,allowances:{storage_bytes:4*MB}},"operator");await service.publishPrice(bigger.id,"operator");
  await service.cancelSubscription("storage_grace",first.id,"owner");const ended=await store.record<any>("storage_grace","subscription",first.id);ended.ends_at="2000-01-01T00:00:00Z";await store.put("storage_grace","subscription",first.id,ended);
  await service.subscribe("storage_grace",bigger.id,"storage-grace-2","owner");
  now=await standing();assert.equal(now.summary.state,"ok");assert.equal(now.summary.grace_given_at,null);
});
test("GP-253: checkout returns to the setup it was bought from, through the app when bought there, and never off the portal",async()=>{
  const id="00000000-0000-4000-8000-000000000253";
  assert.deepEqual(billing.checkoutReturnUrls(id),{success_url:`https://dev.1m8.ai/portal/index.php?tab=company_settings&sub=billing&billing_checkout=${id}`,cancel_url:`https://dev.1m8.ai/portal/index.php?tab=company_settings&sub=billing&billing_checkout=${id}&billing_checkout_cancelled=1`});
  const back=billing.checkoutReturnUrls(id,{path:"/portal/index.php?tab=communications&setup_return=comms.setup&billing_checkout=old#x"});
  assert.equal(back.success_url,`https://dev.1m8.ai/portal/index.php?tab=communications&setup_return=comms.setup&billing_checkout=${id}`);
  assert.equal(back.cancel_url,`${back.success_url}&billing_checkout_cancelled=1`);
  const app=billing.checkoutReturnUrls(id,{path:"/portal/index.php?tab=communications",app:"android"});
  assert.equal(app.success_url,`https://dev.1m8.ai/v1/mobile/return?to=${encodeURIComponent(`/portal/index.php?tab=communications&billing_checkout=${id}`)}&done=1`);
  assert.ok(app.cancel_url.startsWith("https://dev.1m8.ai/v1/mobile/return?to=")&&!app.cancel_url.includes("done=1"));
  for(const path of ["https://evil.example/portal/","//evil.example/portal/","/v1/platform/auth","/portal/../v1/x","/portal/%2e%2e/v1/x","/portal\\x","/portal/ x"])assert.throws(()=>billing.checkoutReturnUrls(id,{path}),{code:"billing_return_url_invalid"},path);
  const f=stripeBillingFixture();try{
    await org("checkout_return");const q=await billing.quoteSubscription("checkout_return",sms.id);
    await billing.acceptSubscription("checkout_return",q.id,"owner",{path:"/portal/index.php?tab=communications&setup_return=comms.setup"});
    const session=f.calls.find(c=>c.route==="checkout/sessions")!.fields;
    assert.equal(session.get("success_url"),`https://dev.1m8.ai/portal/index.php?tab=communications&setup_return=comms.setup&billing_checkout=${q.id}`);
  }finally{f.restore();}
});
test("GP-253: the app's checkout return page opens the app and only links back into the portal",async()=>{
  const {portalReturnPath,appReturnPage}=await import("../mobile/auth.js");
  assert.equal(portalReturnPath("/portal/index.php?tab=communications&billing_checkout=x"),"/portal/index.php?tab=communications&billing_checkout=x");
  for(const to of ["https://evil.example/","//evil.example/","/portal/../v1/x","/portal/%2e%2e/x","/portal\\x","javascript:alert(1)",undefined])assert.equal(portalReturnPath(to),"/portal/",String(to));
  const page=appReturnPage("/portal/index.php?a=1&b=2",true);
  assert.match(page,/href="ai\.firstmeasure\.mobile\.dev:\/\/auth\?return=checkout"/);assert.match(page,/href="\/portal\/index\.php\?a=1&#38;b=2"/);assert.match(page,/Payment complete/);
});
