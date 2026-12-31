import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// A scope saves through the settings kit's record (tests/scopes-settings-browser.test.mjs has the whole page).
const kit = readFileSync(new URL('../../libraries/settings-kit/kit.js', import.meta.url), 'utf8');
const { record } = new Function(`
  const clean=value=>String(value??'').trim(), t=(key,english)=>english;
  ${kit.slice(kit.indexOf('  const clone ='), kit.indexOf('  const t ='))}
  ${kit.slice(kit.indexOf('  const dig ='), kit.indexOf('  // ---- What a page is made of'))}
  return {record};
`)();
function editor(save, read) {
  const said=[];
  const doc=record({ id:'scope', value:{version:1,definition:{id:'scope',name:'Original',details:'Notes'}},
    valid:value=>value.definition.name ? '' : 'A scope needs a name.', told:(_doc,state)=>said.push(state), read,
    write:async value=>{ const template=await save({...value.definition,expected_version:value.version}); return {version:template.version,definition:template.definition}; } });
  return { doc, said };
}

test('autosave serializes changes made during an in-flight save and advances expected version', async () => {
  const calls=[];
  const {doc,said}=editor(body=>new Promise(resolve=>calls.push({body,resolve})));
  doc.set('definition.name','First');
  doc.set('definition.name','Second');
  const pending=doc.flush();
  assert.equal(calls.length,1);
  calls[0].resolve({version:2,definition:{id:'scope',name:'First',details:'Notes'}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.length,2);
  assert.deepEqual([calls[1].body.expected_version,calls[1].body.name,calls[1].body.details],[2,'Second','Notes']);
  calls[1].resolve({version:3,definition:{id:'scope',name:'Second',details:'Notes'}});
  assert.equal(await pending,true);
  assert.deepEqual([doc.get('version'),doc.get('definition.name'),said.at(-1)],[3,'Second','saved']);
});

test('invalid edits and save failures remain unsaved and say so', async () => {
  let calls=0;
  const {doc,said}=editor(async()=>{calls++;throw Error('The server is away');});
  doc.set('definition.name','');
  assert.equal(await doc.flush(),false);
  assert.deepEqual([calls,said.at(-1)],[0,'wait']);
  doc.set('definition.name','Valid');
  assert.equal(await doc.flush(),false);
  assert.deepEqual([calls>0,doc.error,doc.get('definition.name'),said.at(-1)],[true,'The server is away','Valid','failed']);
});

test('a save someone else came before goes on top of theirs, as the API says it: a status and its data', async () => {
  const calls=[];
  const {doc}=editor(async body=>{calls.push(body);if(body.expected_version===1)throw Object.assign(Error('Scope template version does not match.'),{status:409,data:{ok:false,error:'scope_template_version_conflict'}});return {version:9,definition:body};},
    async()=>({version:8,definition:{id:'scope',name:'Original',details:'Theirs'}}));
  doc.set('definition.name','Ours');
  assert.equal(await doc.flush(),true);
  assert.deepEqual([calls.length,calls[1].expected_version,calls[1].name,calls[1].details],[2,8,'Ours','Theirs']);
});

test('an answer with only a part of the record keeps the rest while more is waiting', async () => {
  const waiting=[];
  const doc=record({ id:'start', value:{revision:1,to:'a',rules:[{id:'r'}]}, told(){}, write:value=>new Promise(resolve=>waiting.push(()=>resolve({revision:value.revision+1}))) });
  doc.set('to','b');
  doc.set('to','c');
  const pending=doc.flush();
  waiting.shift()();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(doc.get(),{revision:2,to:'c',rules:[{id:'r'}]});
  waiting.shift()();
  assert.equal(await pending,true);
  assert.equal(doc.get('revision'),3);
});

test('artifact autosave keeps the editor open and uses the returned version for subsequent edits', async () => {
  const source=readFileSync(new URL('../../libraries/apps/settings/scope-artifacts.js',import.meta.url),'utf8');
  const body=source.slice(source.indexOf('      const save=async()=>{'),source.indexOf('      leaveEditor=async()=>{'));
  const calls=[];
  const ui=new Function('request',`
    let revision=0,savedRevision=0,saveTimer,saving,selected,editing=true;
    const creating=false,type='todos',fields=['title'],itemDraft=[],usage=null;
    const config={title:'Before'},item={id:'todo',config:{title:'Before'}},data={template:{version:1}};
    const input={dataset:{saFormat:'text',saField:'title'},value:'Before'};
    const error={textContent:''},host={querySelector:()=>error},form={querySelectorAll:()=>[input]};
    const options={},json=JSON.stringify,root={PlatformAPI:{scopes:{saveArtifact:request}}};
    ${body}
    return {save,edit:title=>{input.value=title;revision++;},state:()=>({editing,config,version:data.template.version,status:error.textContent})};
  `)(async(_org,_branch,_id,payload)=>{calls.push(payload);return {template:{version:payload.expected_version+1},artifact_id:'todo'};});
  ui.edit('After');
  assert.equal(await ui.save(),true);
  assert.equal(ui.state().editing,true);
  assert.equal(ui.state().config.title,'After');
  assert.equal(await ui.save(),true);
  assert.equal(calls.length,1);
  ui.edit('Final');
  assert.equal(await ui.save(),true);
  assert.equal(calls[1].expected_version,2);
});
