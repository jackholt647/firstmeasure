import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores, operatorFixtureClient } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

let app: any = null;
let storageRoot = "";

type Json = Record<string, any>;

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const match = values.find((value) => value.startsWith(`${name}=`));
  return match?.split(";")[0] || "";
}

function createSessionClient() {
  let cookie = "";
  let csrf = "";
  const raw = async (method: string, url: string, payload?: unknown) => {
    return await app.inject({
      method,
      url,
      payload,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(csrf && !["GET", "HEAD"].includes(method.toUpperCase()) ? { "x-platform-csrf": csrf } : {})
      }
    });
  };
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await raw(method, url, payload);
    const setCookie = response.headers["set-cookie"];
    const sessionCookie = readCookie(setCookie, "fm_platform_session");
    const csrfCookie = readCookie(setCookie, "fm_platform_session_csrf");
    if (sessionCookie || csrfCookie) {
      cookie = [
        sessionCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session=")) || "",
        csrfCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session_csrf=")) || ""
      ].filter(Boolean).join("; ");
      csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf);
    }
    const json = response.body ? JSON.parse(response.body) : null;
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return json;
  };
  return { request, raw };
}

type TestClient = ReturnType<typeof createSessionClient>;

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-feed-test-"));
  process.env.NODE_ENV = "test";
  process.env.PLATFORM_HEARTBEAT_DISABLED = "1";
  process.env.V1_LOG_LEVEL = "error";
  process.env.PLATFORM_STORAGE_ROOT = path.join(storageRoot, "platform");
  process.env.MESSAGING_STORAGE_ROOT = path.join(storageRoot, "messaging");
  process.env.CHANNELS_STORAGE_ROOT = path.join(storageRoot, "channels");
  process.env.CALLS_STORAGE_ROOT = path.join(storageRoot, "calls");
  process.env.INTERNAL_STORAGE_ROOT = path.join(storageRoot, "internal");
  process.env.FIRSTMEASURE_STORAGE_ROOT = path.join(storageRoot, "firstmeasure");
  process.env.FIRSTMEASURE_INDEX_DB_PATH = path.join(storageRoot, "firstmeasure", "projects_index.sqlite");
  process.env.PRICEBOOK_STORAGE_ROOT = path.join(storageRoot, "pricebook");
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});

after(async () => {
  const { closeChannelsDatabase } = await import("../channels/storage.js");
  const { closeCallsDatabase } = await import("../calls/storage.js");
  (await closeChannelsDatabase());
  (await closeCallsDatabase());
  if (app) await app.close();
  await closePlatformFixtureStores();
  if (storageRoot) {
    try {
      await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (error: any) {
      if (error?.code !== "EBUSY" && error?.code !== "EPERM") throw error;
    }
  }
});

async function registerOwner() {
  const client = createSessionClient();
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const registered = await client.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(),
    email: `channels-owner-${suffix}@example.test`,
    password: "correct horse battery staple",
    name: "Channels Owner",
    company: "Channels Test Org",
    organization_id: `org_channels_${suffix}`
  });
  await enableExpandedPlatformFixture(registered.organization.id, {"platform.project_photos":true,"platform.photos_feed":true});
  return { client, suffix, orgId: String(registered.organization.id), userId: String(registered.user.id) };
}

test('Feed draft polish uses Feed access without Channels and never creates or posts a draft',async()=>{
  const {client,orgId,userId}=await registerOwner();
  const {upsertDocument,readDocument}=await import('../platform/storage.js');
  const {findChannelByDmKey,listMessageRecords}=await import('../channels/storage.js');
  const base=`/v1/channels/organizations/${orgId}/feed`,url=base+'/compose/polish';
  await upsertDocument(orgId,'projects',{id:'polish-project',data:{title:'Polish fixture',photos:[{id:'polish-photo',src:'/photo.jpg'}]}});
  await enableExpandedPlatformFixture(orgId,{'apps.channels':false});
  const {env}=await import('../src/config/env.js');const oldKey=env.openaiApiKey,oldFetch=globalThis.fetch;Object.assign(env,{openaiApiKey:'polish-fixture-key'});let calls=0;
  globalThis.fetch=async(_url,options)=>{calls++;const input=JSON.parse(String(options?.body));assert.equal(input.store,false);assert.equal(input.tools,undefined);return new Response(JSON.stringify({output_text:input.input.replace('helo','Hello'),usage:{input_tokens:20,output_tokens:10}}));};
  try{
    const draft={kind:'post',text:'**helo** @Ada Bell, https://example.com/ for 50 units.',mention_names:['Ada Bell']};
    assert.equal((await app.inject({method:'POST',url,payload:draft})).statusCode,401);
    assert.equal((await client.raw('POST',url,{...draft,kind:'comment'})).statusCode,403);
    assert.equal((await client.raw('POST',url,{...draft,text:' '})).statusCode,400);assert.equal(calls,0);
    const result=await client.request('POST',url,draft);assert.equal(result.text,'**Hello** @Ada Bell, https://example.com/ for 50 units.');
    assert.equal(await findChannelByDmKey(orgId,'company-feed'),null,'polishing a new post creates no channel');
    const refs=[{kind:'media',id:'polish-photo',project_id:'polish-project'}];
    assert.equal((await client.request('POST',url,{kind:'comment',text:'helo first comment',refs})).text,'Hello first comment');
    assert.equal(await findChannelByDmKey(orgId,'company-feed'),null,'polishing the first comment creates no root');
    const {root}=await client.request('POST',base+'/posts/resolve',{refs});
    assert.equal((await client.request('POST',url,{kind:'comment',text:'helo existing thread',post_id:root.id})).text,'Hello existing thread');
    const channel=await findChannelByDmKey(orgId,'company-feed');assert.equal((await listMessageRecords(orgId,channel!.id,{})).length,1,'polish posts no comments');
    const previous=calls;assert.ok((await client.raw('POST',url,{kind:'comment',text:'helo',post_id:'outside-org'})).statusCode>=400);assert.equal(calls,previous);
    const member=await readDocument(orgId,'users',userId);
    await upsertDocument(orgId,'users',{id:userId,data:{...member.data,org_permissions:{level:'owner',items:{comment_feed:false}}}});
    assert.equal((await client.raw('POST',url,draft)).statusCode,403);assert.equal(calls,previous);
    await upsertDocument(orgId,'users',{id:userId,data:{...member.data,org_permissions:{level:'owner',items:{view_media:false}}}});
    assert.ok((await client.raw('POST',url,{kind:'comment',text:'helo',post_id:root.id})).statusCode>=400);assert.equal(calls,previous);
  }finally{globalThis.fetch=oldFetch;Object.assign(env,{openaiApiKey:oldKey});}
});

test('manual company and department posts obey membership and posts settings', async () => {
  const {client,orgId,userId}=await registerOwner();
  const {upsertDocument,readDocument}=await import('../platform/storage.js');
  const base=`/v1/channels/organizations/${orgId}/feed`;
  const company=await client.request('POST',base+'/posts/manual',{text:'Happy birthday, team!',mention_user_ids:[userId],client_msg_id:'birthday'});
  const duplicate=await client.request('POST',base+'/posts/manual',{text:'Happy birthday, team!',mention_user_ids:[userId],client_msg_id:'birthday'});
  assert.equal(company.post.id,duplicate.post.id);
  assert.equal(company.post.mention_users[0].id,userId);
  const gif=await client.request('POST',base+'/posts/manual',{text:'',giphy:{id:'birthday123',url:'https://media1.giphy.com/media/birthday123/giphy.gif',title:'Birthday GIF',width:200,height:150}});
  assert.equal(gif.post.metadata.giphy.id,'birthday123');
  assert.equal((await client.raw('POST',base+'/posts/manual',{text:''})).statusCode,400);
  assert.equal((await client.request('GET',base+'/catalog')).manual_posts.some((post:any)=>post.id===company.post.id),true);
  const comment=await client.request('POST',`${base}/posts/${company.post.id}/comments`,{text:'Cheers!'});
  assert.equal(comment.message.parent_id,company.post.id);
  await upsertDocument(orgId,'organization_departments',{id:'catalog',data:{departments:[{id:'roofing',label:'Roofing',color:'#64748b',group_id:'',subject_keys:[`organization_user:${userId}`],role_ids:[],group_kind_ids:[]}],groups:[]}});
  const department=await client.request('POST',base+'/posts/manual',{text:'Roofing crew update',department_id:'roofing'});
  assert.equal((await client.request('GET',base+'/catalog')).manual_posts.some((post:any)=>post.id===department.post.id),true);
  const settings=await client.request('GET',base+'/settings');
  assert.equal(settings.activity_options.find((option:Json)=>option.type==='project.event.completed')?.label,'Scheduled event completed');
  assert.ok(settings.activity_options.some((option:Json)=>option.type==='work.node.completed'));
  assert.ok(settings.activity_options.some((option:Json)=>option.type==='work.plan.completed'));
  const saved=await client.request('PUT',base+'/settings',{...settings.settings,company_activity_types:['media.uploaded'],department_activity_types:{roofing:['note.created']}});
  assert.deepEqual(saved.settings.department_activity_types.roofing,['note.created']);
  await upsertDocument(orgId,'organization_departments',{id:'catalog',data:{departments:[{id:'roofing',label:'Roofing',color:'#64748b',group_id:'',subject_keys:[],role_ids:[],group_kind_ids:[]}],groups:[]},expected_revision:1},{replace:true});
  const owner=await readDocument(orgId,'users',userId);
  await upsertDocument(orgId,'users',{id:userId,data:{...owner.data,permission_overrides:{view_feed_all_departments:false}}});
  const hidden=await client.request('GET',base+'/catalog');
  assert.equal(hidden.manual_posts.some((post:any)=>post.id===department.post.id),false);
  assert.equal((await client.raw('GET',`${base}/posts/${department.post.id}`)).statusCode,403);
  assert.equal((await client.raw('POST',`${base}/posts/${department.post.id}/comments`,{text:'Should be denied'})).statusCode,403);
});


test('feed threads use shared messages/reactions, stay hidden, and reauthorize artifacts', async () => {
  const {client,orgId,userId}=await registerOwner();
  const {upsertDocument,readDocument}=await import('../platform/storage.js');
  const {listChannelRecords,readMessageRecord,findChannelByDmKey,listMessageRecords,createAttachmentRecord}=await import('../channels/storage.js');
  const base=`/v1/channels/organizations/${orgId}`;
  const projectId='project_feed';
  await upsertDocument(orgId,'projects',{id:projectId,data:{title:'Feed test',branch_id:'default',photos:[{id:'photo_1',src:'/photo-1.jpg',uploaded_at:'2026-09-29T12:00:00Z',uploaded_by_user_id:userId},{id:'photo_2',src:'/photo-2.jpg',uploaded_at:'2026-09-29T12:01:00Z',uploaded_by_user_id:userId}],documents:[{id:'contract_1',type:'contract',title:'Signed contract',total_cents:250000}]}});
  const refs=[{kind:'media',id:'photo_1',project_id:projectId},{kind:'media',id:'photo_2',project_id:projectId}];
  const catalog=await client.request('GET',base+'/feed/catalog');
  assert.deepEqual(catalog.views,['list','small','large','mosaic','posts']);
  const empty=await client.request('POST',base+'/feed/posts/lookup',{refs});
  assert.equal(empty.root,null);
  assert.equal(await findChannelByDmKey(orgId,'company-feed'),null,'reading does not create a hidden channel');
  const post=await client.request('POST',base+'/feed/posts/resolve',{refs});
  const duplicate=await client.request('POST',base+'/feed/posts/resolve',{refs:refs.slice(1)});
  assert.equal(post.root.id,duplicate.root.id,'upload batch has one stable root');
  assert.equal(post.root.author.id,userId);
  const root=await readMessageRecord(orgId,post.root.id);
  assert.equal(root!.metadata.feed_post,true);
  const comment=await client.request('POST',`${base}/feed/posts/${post.root.id}/comments`,{text:'Great work',client_msg_id:'comment-operation',metadata:{feed_post:true,feed_source:[{kind:'document',id:'forged'}]}});
  assert.equal(comment.message.parent_id,post.root.id);
  const stored=await readMessageRecord(orgId,comment.message.id);
  assert.equal(stored!.metadata.feed_comment,true);
  assert.equal(stored!.metadata.feed_post,undefined);
  await client.request('POST',`${base}/feed/posts/${post.root.id}/comments`,{text:'Great work',client_msg_id:'comment-operation'});
  const liked=await client.request('POST',`${base}/feed/messages/${post.root.id}/reactions`,{emoji:'👍',on:true});
  assert.equal(liked.message.reactions[0].count,1);
  const thread=await client.request('GET',`${base}/feed/posts/${post.root.id}`);
  assert.equal(thread.replies.length,1);
  assert.equal(thread.root.reply_count,1);
  assert.equal((await listChannelRecords(orgId)).some(c=>c.type==='feed'),false);
  const channels=await client.request('GET',base+'/channels');
  assert.equal(channels.channels.some((c:any)=>c.id===root!.channel_id),false);
  const search=await client.request('GET',base+'/search?q=Great');
  assert.equal(search.messages.some((m:any)=>m.id===comment.message.id),false);
  const direct=await client.raw('GET',`${base}/channels/${root!.channel_id}/messages`);
  assert.equal(direct.statusCode,404);
  const rootDelete=await client.raw('DELETE',`${base}/feed/messages/${post.root.id}`);
  assert.equal(rootDelete.statusCode,403);
  const forged=await client.raw('POST',base+'/feed/posts/resolve',{refs:[{kind:'media',id:'photo_1',project_id:'wrong_project'}]});
  assert.ok(forged.statusCode>=400);
  const target=await client.request('POST',base+'/channels',{type:'public',name:'Team'});
  const shared=await client.request('POST',`${base}/feed/messages/${comment.message.id}/share`,{channel_id:target.channel.id});
  assert.equal(shared.message.metadata.forwarded.author.id,userId);
  assert.equal(shared.message.metadata.forwarded.text,'Great work');
  await client.request('PATCH',`${base}/feed/messages/${comment.message.id}`,{text:'Looks excellent'});
  const edited=await client.request('GET',`${base}/feed/posts/${post.root.id}`);
  assert.equal(edited.replies[0].text,'Looks excellent');
  // GP-543: an edit can add, keep and remove what a comment holds: a GIF, an audio note, attachments.
  const commentUrl=`${base}/feed/messages/${comment.message.id}`,gif={id:'birthday123',url:'https://media1.giphy.com/media/birthday123/giphy.gif',title:'Birthday GIF',width:200,height:150};
  const gifOnly=await client.request('PATCH',commentUrl,{text:'',metadata:{giphy:gif}});
  assert.equal(gifOnly.message.text,'');assert.equal(gifOnly.message.metadata.giphy.id,'birthday123');
  assert.equal((await client.request('PATCH',commentUrl,{text:'Looks excellent'})).message.metadata.giphy.id,'birthday123','an edit that names no GIF keeps it');
  const file=await createAttachmentRecord({organization_id:orgId,channel_id:root!.channel_id,media_id:'media_gp543',file_name:'plan.pdf',content_type:'application/pdf',size_bytes:10,uploaded_by:userId});
  const stranger=await createAttachmentRecord({organization_id:orgId,channel_id:root!.channel_id,media_id:'media_other',file_name:'other.pdf',content_type:'application/pdf',size_bytes:10,uploaded_by:'someone_else'});
  const withFile=await client.request('PATCH',commentUrl,{text:'Looks excellent',attachment_ids:[file.id,stranger.id]});
  assert.deepEqual(withFile.message.attachments.map((item:any)=>item.id),[file.id],'only the author\'s own unattached upload is added');
  const emptied=await client.raw('PATCH',commentUrl,{text:' ',attachment_ids:[],metadata:{giphy:null}});
  assert.equal(emptied.statusCode,400,'an edit cannot leave the comment empty');
  const plain=await client.request('PATCH',commentUrl,{text:'Looks excellent',attachment_ids:[],metadata:{giphy:null,ignored:true}});
  assert.equal(plain.message.attachments.length,0);assert.equal(plain.message.metadata.giphy,undefined);assert.equal(plain.message.metadata.ignored,undefined);
  const reply=await client.request('POST',`${base}/feed/posts/${post.root.id}/comments`,{text:'Thanks!',parent_id:comment.message.id});
  assert.equal(reply.message.parent_id,post.root.id,'nested comments retain the Channels thread root');
  assert.equal(reply.message.metadata.feed_reply_to.id,comment.message.id);
  await client.request('DELETE',`${base}/feed/messages/${reply.message.id}`);
  await client.request('POST',`${base}/feed/messages/${reply.message.id}/restore`);
  assert.equal((await client.request('GET',`${base}/feed/posts/${post.root.id}`)).replies.length,2);
  const project=await readDocument(orgId,'projects',projectId);
  await upsertDocument(orgId,'projects',{id:projectId,data:{...project.data,photos:[]}});
  const revoked=await client.raw('GET',`${base}/feed/posts/${post.root.id}`);
  assert.ok(revoked.statusCode>=400,'removed artifact revokes thread access');
  const revokedReaction=await client.raw('POST',`${base}/feed/messages/${comment.message.id}/reactions`,{emoji:'❤️',on:true});
  assert.ok(revokedReaction.statusCode>=400);
});

test('view denies override defaults and document permission revocation hides comments', async () => {
  const {client,orgId,userId}=await registerOwner();
  const {upsertDocument,readDocument}=await import('../platform/storage.js');
  await upsertDocument(orgId,'projects',{id:'project_contract',data:{title:'Contract project',documents:[{id:'contract',type:'contract',total_cents:500000}]}});
  const base=`/v1/channels/organizations/${orgId}/feed`;
  const post=await client.request('POST',base+'/posts/resolve',{refs:[{kind:'document',id:'contract',project_id:'project_contract'}]});
  const user=await readDocument(orgId,'users',userId);
  await upsertDocument(orgId,'users',{id:userId,data:{...user.data,org_permissions:{level:'owner',items:{view_documents:false,view_feed_mosaic:false}}}});
  const catalog=await client.request('GET',base+'/catalog');
  assert.equal(catalog.views.includes('mosaic'),false);
  assert.equal(catalog.projects[0].data.documents.length,0);
  const response=await client.raw('GET',`${base}/posts/${post.root.id}`);
  assert.ok(response.statusCode>=400);
  const authorization=await client.request('POST',base+'/authorize',{refs:[{kind:'document',id:'contract',project_id:'project_contract'}]});
  assert.equal(authorization.sources.length,0);
});


test('feed managers can save and moderate without company-settings or comment access; denies revoke authority', async () => {
  const {client,orgId,userId}=await registerOwner();
  const {upsertDocument,readDocument}=await import('../platform/storage.js');
  const {createMessageRecord}=await import('../channels/storage.js');
  const base=`/v1/channels/organizations/${orgId}/feed`;
  const post=await client.request('POST',base+'/posts/manual',{text:'Company update'});
  const comment=await createMessageRecord({organization_id:orgId,channel_id:post.post.channel_id,author_id:'other_employee',parent_id:post.post.id,text:'A comment',metadata:{feed_comment:true}});
  const user=await readDocument(orgId,'users',userId);
  const {resolveAccessProfile}=await import('../workforce/access.js');
  const manager=await resolveAccessProfile(orgId,{id:userId,data:{...user.data,access_role_ids:['manager']}});
  assert.equal(manager.effective_permissions.manage_feed,true);
  assert.equal(manager.effective_permissions.view_feed_all_departments,true);
  const setPermissions=async (permissions:Json) => upsertDocument(orgId,'users',{id:userId,data:{...user.data,access_role_ids:['viewer'],permission_overrides:permissions}});
  await setPermissions({manage_company_settings:false,manage_feed:true,comment_feed:false});
  const settings=await client.request('GET',base+'/settings');
  for (const type of ['proposal.signed','contract.signed','project.event.completed']) assert.equal(settings.default_activity_types.includes(type),false);
  const saved=await client.request('PUT',base+'/settings',{...settings.settings,company_activity_types:['proposal.signed']});
  assert.deepEqual(saved.settings.company_activity_types,['proposal.signed']);
  assert.equal((await client.request('GET',base+`/posts/${post.post.id}`)).replies[0].can_delete,true);
  await client.request('DELETE',base+`/messages/${comment.id}`);
  await client.request('POST',base+`/messages/${comment.id}/restore`,{});
  await setPermissions({manage_company_settings:false,manage_feed:false,comment_feed:true});
  assert.equal((await client.raw('GET',base+'/settings')).statusCode,403);
  assert.equal((await client.raw('PUT',base+'/settings',saved.settings)).statusCode,403);
  assert.equal((await client.raw('DELETE',base+`/messages/${comment.id}`)).statusCode,403);
});

test('posts-only and department permissions gate discovery, direct threads, comments and attachments', async () => {
  const {client,orgId,userId}=await registerOwner();
  const {upsertDocument,readDocument}=await import('../platform/storage.js');
  const base=`/v1/channels/organizations/${orgId}/feed`;
  await upsertDocument(orgId,'organization_departments',{id:'catalog',data:{departments:[
    {id:'sales',label:'Sales',color:'#64748b',group_id:'',subject_keys:[`organization_user:${userId}`],role_ids:[],group_kind_ids:[]},
    {id:'roofing',label:'Roofing',color:'#64748b',group_id:'',subject_keys:[],role_ids:[],group_kind_ids:[]}
  ],groups:[]}});
  const company=await client.request('POST',base+'/posts/manual',{text:'Company notice'});
  const {createMessageRecord}=await import('../channels/storage.js');
  const other=await createMessageRecord({organization_id:orgId,channel_id:company.post.channel_id,author_id:'other_employee',text:'Roofing department',metadata:{feed_post:true,feed_manual:true,feed_department_id:'roofing'}});
  await upsertDocument(orgId,'projects',{id:'dept_project',data:{title:'Department project',photos:[{id:'dept_photo',src:'/photo.jpg',department_ids:['roofing'],uploaded_by_user_id:userId}]}});
  const refs=[{kind:'media',id:'dept_photo',project_id:'dept_project'}];
  const user=await readDocument(orgId,'users',userId);
  const setPermissions=async (permissions:Json) => upsertDocument(orgId,'users',{id:userId,data:{...user.data,permission_overrides:permissions}});
  await setPermissions({view_feed_all_departments:false,view_feed_activity:false});
  const restricted=await client.request('GET',base+'/catalog');
  assert.deepEqual(restricted.views,['posts']);
  assert.deepEqual(restricted.departments.map((d:Json)=>d.id),['sales']);
  assert.equal(restricted.manual_posts.some((p:Json)=>p.id===other.id),false);
  assert.equal(restricted.manual_posts.some((p:Json)=>p.id===company.post.id),true);
  assert.equal((await client.request('POST',base+'/authorize',{refs})).sources.length,0);
  assert.equal((await client.raw('GET',base+`/posts/${other.id}`)).statusCode,403);
  assert.equal((await client.raw('POST',base+`/posts/${other.id}/comments`,{text:'Blocked'})).statusCode,403);
  await setPermissions({view_feed_all_departments:true,view_feed_activity:false});
  const all=await client.request('GET',base+'/catalog');
  assert.deepEqual(all.views,['posts']);
  assert.equal(all.departments.length,2);
  assert.equal(all.manual_posts.some((p:Json)=>p.id===other.id),true);
  await client.request('GET',base+`/posts/${other.id}`);
  const automated=await client.request('POST',base+'/posts/resolve',{refs});
  await setPermissions({view_feed_all_departments:false,view_feed_activity:false});
  assert.equal((await client.raw('GET',base+`/posts/${automated.root.id}`)).statusCode,404);
  await setPermissions({view_feed_activity:true,view_feed_posts:false});
  assert.deepEqual((await client.request('GET',base+'/catalog')).views,['list','small','large','mosaic']);
  assert.equal((await client.raw('GET',base+`/posts/${company.post.id}`)).statusCode,403);
});

test('durable automated event posts keep actor attribution, deduplicate and stay outside channel inboxes',async()=>{
  const {client,orgId,userId}=await registerOwner();
  const {upsertDocument}=await import('../platform/storage.js');
  const {emitWorkEvent}=await import('../work/engine.js');
  const {recordFeedEvent}=await import('../channels/feed.js');
  const {findChannelByDmKey,listMessageRecords}=await import('../channels/storage.js');
  await upsertDocument(orgId,'projects',{id:'event_project',data:{title:'Event project'}});
  const event=await emitWorkEvent({organization_id:orgId,project_id:'event_project',type:'project.created',actor_user_id:userId,context:{actor_user_id:userId},payload:{title:'Event project'},idempotency_key:'feed-test-event'},{process:false});
  assert.ok(event);
  await Promise.all(Array.from({length:4},()=>recordFeedEvent(event)));
  const channel=await findChannelByDmKey(orgId,'company-feed');assert.ok(channel);
  const messages=await listMessageRecords(orgId,channel.id,{parentId:null});assert.equal(messages.length,1);
  const thread=await client.request('POST',`/v1/channels/organizations/${orgId}/feed/posts/lookup`,{refs:[{kind:'activity',id:event.id,project_id:'event_project'}]});
  assert.equal(thread.root.author.id,userId);
  const {createPlanRecord,createNodeRecord}=await import('../work/storage.js');
  await createPlanRecord({id:'feed-custom-plan',organization_id:orgId,project_id:'event_project',title:'Service delivery',metadata:{private_detail:'never render'}});
  await createNodeRecord({id:'feed-custom-node',organization_id:orgId,project_id:'event_project',plan_id:'feed-custom-plan',title:'Customer handoff'});
  const completed=await emitWorkEvent({organization_id:orgId,project_id:'event_project',plan_id:'feed-custom-plan',node_id:'feed-custom-node',type:'work.node.completed',actor_user_id:userId,idempotency_key:'feed-custom-node-completed'},{process:false});
  assert.ok(completed);
  const catalog=await client.request('GET',`/v1/channels/organizations/${orgId}/feed/catalog`);
  const presented=catalog.events.find((entry:Json)=>entry.id===completed.id).feed_presentation;
  assert.equal(presented.scope_title,'Service delivery');
  assert.equal(presented.node_title,'Customer handoff');
  assert.equal(presented.private_detail,undefined);
  const {feedEventPresentation}=await import('../channels/feed-presentation.js');
  const denied=await feedEventPresentation({orgId,permissions:{view_projects:false}} as any,completed);
  assert.equal(denied.scope_title,undefined);
  assert.equal(denied.node_title,undefined);
  const {createAuthSession}=await import('../platform/storage.js');
  const {feedPermission}=await import('../channels/feed.js');
  assert.equal(feedPermission({permissions:{}} as any,'view_feed_small'),true);
  assert.equal(feedPermission({permissions:{'*':true,view_feed_small:false}} as any,'view_feed_small'),false);
});
