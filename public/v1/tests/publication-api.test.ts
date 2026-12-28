import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";

let app: any, root: string;
before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "publication-api-"));
  Object.assign(process.env, { NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", CUSTOMER_CALL_WORKER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", V1_LOG_LEVEL: "error" });
  for (const key of ["PLATFORM", "MESSAGING", "CHANNELS", "CRM", "FIRSTMEASURE", "PRICEBOOK"]) process.env[`${key}_STORAGE_ROOT`] = path.join(root, key.toLowerCase());
  process.env.FIRSTMEASURE_INDEX_DB_PATH = path.join(root, "firstmeasure", "index.sqlite");
  app = await (await import("../src/app.js")).buildApp();
  await app.ready();
});
after(async () => {
  await app?.close(); await closePlatformFixtureStores();
  // The existing FirstMeasure background worker can reopen its index during
  // full-app teardown on Windows. Preserve that isolated fixture if still open.
  await rm(root, { recursive: true, force: true }).catch(error => {
    if (!["EBUSY", "EPERM"].includes(error?.code)) throw error;
  });
});

test("publication API shares auth, CSRF, typed dataset actions and project isolation", async () => {
  assert.equal((await app.inject({ method: "GET", url: "/v1/publication/organizations/no-session/catalog" })).statusCode, 401);
  const response = await app.inject({ method: "POST", url: "/v1/platform/auth/register", payload: {
    phone: nextTestPhone(), email: "publication@example.test", password: "correct horse battery staple", name: "Publication Owner", company: "Publication Test", organization_id: "org_publication"
  } });
  assert.equal(response.statusCode, 201, response.body);
  const cookies: string[] = (Array.isArray(response.headers["set-cookie"]) ? response.headers["set-cookie"] : [response.headers["set-cookie"]]).filter(Boolean).map((s: string) => s.split(";")[0]!);
  const csrf = decodeURIComponent(cookies.find(s => s.startsWith("fm_platform_session_csrf="))!.split("=")[1]!);
  const orgId = response.json().organization.id;
  await enableExpandedPlatformFixture(orgId);
  const {resolveAccessProfile}=await import("../workforce/access.js");
  const legacyKeys=["order_reports","view_reports","manage_billing","manage_company_settings","manage_report_settings","manage_company_users","manage_company_user_permissions"];
  const legacyItems=Object.fromEntries(legacyKeys.map((key,index)=>[key,index%2===0]));
  const migrated=await resolveAccessProfile(orgId,{id:"legacy-viewer",org_permissions:{level:"custom",items:legacyItems}});
  for(const key of legacyKeys) assert.equal(migrated.effective_permissions[key],legacyItems[key],`legacy permission ${key}`);
  const storage = await import("../platform/storage.js");
  await storage.upsertDocument(orgId, "projects", { id: "project", data: { name: "Move" } });
  const headers = { cookie: cookies.join("; "), "x-platform-csrf": csrf };
  const prefix = `/v1/publication/organizations/${orgId}`;
  const catalog = await app.inject({ method: "GET", url: `${prefix}/catalog?scope=project&projectId=project`, headers });
  assert.equal(catalog.statusCode, 200, catalog.body);
  assert.ok(catalog.json().providers.some((p: any) => p.id === "datasets"));
  assert.ok(catalog.json().actions.some((a: any) => a.id === "datasets.save"));
  const target = { scope: "project", organizationId: orgId, projectId: "project" };
  const payload = { action: "datasets.save", target, idempotencyKey: "cube-create", input: { name: "Cube sheet", type: "inventory", schemaVersion: "1", value: { items: [{ id: "sofa", name: "Sofa", quantity: 2, volume: 30, volumeUnit: "ft3" }] } } };
  const missingCsrf = await app.inject({ method: "POST", url: `${prefix}/actions/invoke`, headers: { cookie: headers.cookie }, payload });
  assert.equal(missingCsrf.statusCode, 403);
  const created = await app.inject({ method: "POST", url: `${prefix}/actions/invoke`, headers, payload });
  assert.equal(created.statusCode, 200, created.body);
  const replay = await app.inject({ method: "POST", url: `${prefix}/actions/invoke`, headers, payload });
  assert.equal(replay.statusCode, 200, replay.body);
  assert.equal(replay.json().receipt.replayed, true);
  const source = { provider: "datasets", export: "value", target: { ...target, id: created.json().value.id } };
  const read = await app.inject({ method: "POST", url: `${prefix}/data/read`, headers, payload: source });
  assert.equal(read.json().status, "ready", read.body);
  assert.equal(read.json().value.items[0].quantity, 2);
  const denied = await app.inject({ method: "POST", url: `${prefix}/data/read`, headers, payload: { ...source, target: { ...source.target, organizationId: "other" } } });
  assert.equal(denied.json().status, "denied", denied.body);
  // Scope publication stamps server authority; execution refreshes that author's membership.
  const {saveScopeTemplate}=await import("../scopes/storage.js");
  const {executeScopeCode}=await import("../work/automations/code.js");
  const owner=(await storage.listDocuments(orgId,"users"))[0]!;
  const {backgroundAuthContext}=await import("../platform/auth.js");
  const {platformAgentTools}=await import("../agents/platform_tools.js");
  const agentRun={agentId:"stats",orgId,branchId:"default",userId:owner.id,ctx:await backgroundAuthContext(orgId,owner.id),settings:{},scratch:{}} as any;
  const agentTool=(name:string)=>platformAgentTools.find(tool=>tool.name===name)!;
  const todoSource={provider:"todos",export:"items",target:{scope:"organization",organizationId:orgId}};
  const todoFound=await agentTool("platform_search").execute(agentRun,{query:"work.todos",kind:"action"});
  assert.ok((todoFound as any).matches.some((item:any)=>item.id==="work.todos.create"));
  assert.ok((todoFound as any).matches.some((item:any)=>item.id==="work.todos.patch"));
  const restrictedRun={...agentRun,agentId:"assistant",settings:{data_scope:{projects:false}}};
  // Words in any order; words nothing has together answer with the closest; no company id is needed.
  const anyOrder=await agentTool("platform_search").execute(agentRun,{query:"todos work",kind:"action"});assert.equal((anyOrder as any).closest,undefined);assert.ok((anyOrder as any).matches.some((match:any)=>match.id==="work.todos"||match.id.startsWith("work.todos")));
  const closest=await agentTool("platform_search").execute(agentRun,{query:"work.todos zebra"}) as any;assert.equal(closest.closest,true);assert.ok(closest.matches.length);
  assert.deepEqual((await agentTool("platform_search").execute(agentRun,{query:"zebra"}) as any).matches,[]);
  // A target without a company is this one, and an id given whole as the export is that provider's export.
  const own=await agentTool("platform_read").execute(agentRun,{source:{...todoSource,target:{scope:"organization"}}}) as any;assert.equal(own.status,"ready");
  const wholeId=await agentTool("platform_read").execute(agentRun,{source:{provider:"firstmate",export:"todos.items",target:{scope:"organization"}}}) as any;assert.deepEqual(wholeId.value,own.value);assert.equal(wholeId.source.provider,"todos");
  // A person named in words is found as the person asking may see them, and a navigation place takes the name.
  const {findPeople}=await import("../agents/people.js");const [me]=await findPeople(agentRun as any,"publication own");assert.equal(me?.name,"Publication Owner");assert.equal(me?.id,`organization_user:${me?.assignee_id}`);
  const {navigationTools}=await import("../assistant/navigation.js");const screen={...(agentRun as any),renders:[],input:{ui_context:{navigation:{where:{app:"payroll"},apps:[{id:"payroll",title:"Payroll",places:[{key:"payrollWhy",about:"one person",who:"payee"},{key:"payrollPerson",about:"whose hours",who:"user"}]}]}}}};
  const goTo=async(place:Record<string,string>)=>await navigationTools[0]!.execute(screen,{target:{app:"payroll",place}}) as any;
  assert.equal((await goTo({payrollWhy:"Publication Owner"})).target.place.payrollWhy,me!.id);assert.equal((await goTo({payrollPerson:"publication~2026-12-21"})).target.place.payrollPerson,`${me!.assignee_id}~2026-12-21`);
  assert.equal((await goTo({payrollWhy:"Nobody Here"})).reason,"person_not_found");
  const restrictedSearch=await agentTool("platform_search").execute(restrictedRun,{query:"todos",kind:"data"});
  assert.equal((restrictedSearch as any).matches.length,0);
  await assert.rejects(Promise.resolve().then(()=>agentTool("platform_read").execute(restrictedRun,{source:todoSource})),{code:"agent_data_denied"});
  const found=await agentTool("platform_search").execute(agentRun,{query:"datasets.save",kind:"action"});
  assert.ok((found as any).matches.some((item:any)=>item.id==="datasets.save"));
  const described=await agentTool("platform_describe").execute(agentRun,{kind:"action",id:"datasets.save"});
  assert.equal((described as any).available,true);
  assert.equal(Object.hasOwn(described as any,"policy"),false);
  const agentRead=await agentTool("platform_read").execute(agentRun,{source});
  assert.equal((agentRead as any).status,"ready");
  const agentWrite=await agentTool("platform_invoke").execute(agentRun,{action:"datasets.save",target,input:{name:"Agent dataset",type:"inventory",schemaVersion:"1",value:{items:[]}}},"agent-dataset-create");
  assert.equal((agentWrite as any).receipt.status,"succeeded");
  await storage.upsertDocument(orgId,"users",{id:owner.id,data:{permission_overrides:{manage_project_data:false}}});
  const hidden=await agentTool("platform_search").execute(agentRun,{query:"datasets.save",kind:"action"});
  assert.equal((hidden as any).matches.length,0);
  await assert.rejects(async()=>agentTool("platform_invoke").execute(agentRun,{action:"datasets.save",target,input:{name:"Denied dataset",type:"inventory",schemaVersion:"1",value:{items:[]}}},"agent-denied"),/not permitted/);
  await storage.upsertDocument(orgId,"users",{id:owner.id,data:{permission_overrides:{}}});
  const program={id:"calculate",source:"const value=await api.data.read('inventory');return {outputs:{count:value.items.length}};",mode:"evaluate",inputs:{},inputSchema:{type:"object"},outputSchema:{type:"object"},bindings:{inventory:{kind:"data",policy:"live",source:{...source,target:{...source.target,organizationId:"$organization",projectId:"$project"}}}}};
  const template=await saveScopeTemplate(orgId,"default",{id:"coded",name:"Coded scope",metadata:{publication_author_id:"attacker"},work_plan:{root_nodes:[{id:"root",title:"Root"}],automation_bindings:{onStarted:[{automation:"scope.code.run.v1",input:program}]}}},{publicationAuthorId:owner.id});
  assert.equal((template.definition as any).metadata.publication_author_id,owner.id);
  const context={event:{organization_id:orgId,project_id:"project",branch_id:"default"},plan:{id:"plan",template_id:"coded",template_version:template.version,branch_id:"default"},node:{id:"root"},project:{id:"project"},scope:{},proposal:{},now:new Date().toISOString(),idempotencyKey:"scope-once",data:{},services:{}} as any;
  assert.deepEqual(await executeScopeCode(context,program),{count:1});
  await assert.rejects(executeScopeCode({...context,idempotencyKey:"forged"},{...program,source:"return {outputs:{forged:true}};"}),/does not match/);
  const identityId=String(owner.data.identity_id);
  const identity=await storage.readIdentity(identityId);
  await storage.patchIdentity(identityId,{memberships:[]});
  await assert.rejects(executeScopeCode(context,program),/no longer belongs/);
  await assert.rejects(async()=>agentTool("platform_invoke").execute(agentRun,{action:"datasets.save",target,input:{name:"Revoked dataset",type:"inventory",schemaVersion:"1",value:{items:[]}}},"agent-revoked"),/no longer belongs/);
  await storage.patchIdentity(identityId,{memberships:identity.memberships});

});
