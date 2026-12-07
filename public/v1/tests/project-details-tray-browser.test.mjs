import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const source=(await readFile(new URL('../../libraries/apps/project-request/app.js',import.meta.url),'utf8')).replace(/\r\n/g,'\n');
const launch=()=>chromium.launch({executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
const tray=source.slice(source.indexOf('  const detailsTrayText='),source.indexOf('  // Measurements under the address'));
const shell=`<div id="rOverlay"><div class="r-win"><div class="r-window-bar"><button id="rProjectIdentityTrigger"></button><span id="rWindowProjectTitle">Project</span></div><div class="r-overview-details"></div></div></div>`;
// The window's own state, which open() and the order flow change, around the tray's real code.
const harness=`
  let activeBaseProject=null,overviewWorkflowMode='',requestedWorkflow='project',ordered=false,phone=matchMedia('(max-width: 760px)').matches,detailsTrayAsked=false,activePreviewTab='map',projectContentPane=window.contentPane===true;
  const projectOpenId=()=>activeBaseProject?.id||'';
  const hasReportOrdered=()=>ordered;
  const isMobileProjectOrder=()=>phone;
  const shouldUseMobileOrderPagination=()=>isMobileProjectOrder() && requestedWorkflow==='report' && !hasReportOrdered();
  const syncTrayMeasurements=()=>{};
  // The window's surface announcement (GP-204): no shell loading, no report order showing.
  let projectShellLoading=false;
  const reportOrderOpen=()=>requestedWorkflow==='report' && !ordered;
  // The tab apps' manifest presentation as the window resolves it (projectModalResolvedPresentation): Operations
  // declares detailsTray 'aside' (GP-195); an app only offered shows its welcome.
  window.tabApps={materials:{detailsTray:'aside'},docs:{},map:{}};
  const projectModalResolvedPresentation=(tab)=>{const entry=window.tabApps[tab];return entry ? {app:{id:tab,entitlement:{offered:entry.offered===true}},modal:{detailsTray:entry.detailsTray}} : {app:null,modal:{}};};
  ${tray}
  window.t={
    sync:syncDetailsTray,
    openProject(id){detailsTrayProjectKey=null;activeBaseProject=id?{id}:null;overviewWorkflowMode=id?'':'project';syncDetailsTray();},
    save(id){activeBaseProject={id};overviewWorkflowMode='';syncDetailsTray();},
    // A project made with New project and saved in the same window: the window keeps its creation mode (GP-293).
    autosave(id){activeBaseProject={id};syncDetailsTray();},
    // An order placed in this window (enterReportOrderedMode): the window keeps its order mode (GP-293).
    placeInWindow(id){activeBaseProject={id};ordered=true;syncDetailsTray();},
    startOrder(){requestedWorkflow='report';overviewWorkflowMode='report';syncDetailsTray();},
    orderPlaced(id){activeBaseProject={id};requestedWorkflow='project';overviewWorkflowMode='';ordered=true;syncDetailsTray();},
    orderPages(on){document.getElementById('rOverlay').classList.toggle('mobile-order',on);syncDetailsTray();},
    userSet(open){setDetailsTrayOpen(open,{user:true});},
    // The window's tab change (setActivePreviewTab), an app's mount, and the guide runtime's play and end in this window.
    tab(id){activePreviewTab=id;syncDetailsTrayTab();},
    app(id,entry){window.tabApps[id]=entry;syncDetailsTrayTab();},
    guide(id){window.dispatchEvent(new CustomEvent('fm:guides:playing',{detail:{id}}));},
    guideEnded(id){window.dispatchEvent(new CustomEvent('fm:guides:ended',{detail:{id}}));},
    // A flow (GP-100): its start asks for the tray, its end calls the release it was given.
    hold(owner){(window.flowReleases||={})[owner]=holdDetailsTray(owner);},
    end(owner){window.flowReleases[owner]();},
    setPhone(on){phone=on;window.dispatchEvent(new Event('resize'));},
    isOpen:()=>document.getElementById('rOverlay').classList.contains('details-tray-open'),
    isSheet:()=>document.getElementById('rOverlay').classList.contains('details-tray-sheet'),
  };
`;

async function mount(browser,width,{pane=false}={}){
  const page=await browser.newPage({viewport:{width,height:800}}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('https://dev.1m8.ai/tray',route=>route.fulfill({contentType:'text/html',body:`<!doctype html>${shell}`}));
  await page.goto('https://dev.1m8.ai/tray');
  // A browser that closed the tray before it stopped being remembered.
  await page.evaluate(()=>localStorage.setItem('firstmate.project.detailsTray','closed'));
  if(pane)await page.evaluate(()=>{window.contentPane=true;});
  await page.addScriptTag({content:harness});
  return {page,errors,isOpen:()=>page.evaluate(()=>t.isOpen()),run:(name,...args)=>page.evaluate(([n,a])=>t[n](...a),[name,args])};
}

test('on a desktop window any project starts with the details tray open, whatever this browser remembered',async()=>{
  const browser=await launch();
  try{
    const {run,isOpen,errors,page}=await mount(browser,1280);
    await run('openProject','project_a');
    assert.equal(await isOpen(),true,'existing project');
    assert.equal(await page.evaluate(()=>t.isSheet()),false);
    await run('openProject','');
    assert.equal(await isOpen(),true,'new project');
    await run('openProject','project_ordered');
    assert.equal(await isOpen(),true,'project with an order');
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('a docked pane shows its tab alone: the tray stays with the window around it (GP-501)',async()=>{
  const browser=await launch();
  try{
    const {run,isOpen,errors}=await mount(browser,700,{pane:true});
    await run('openProject','project_a');
    assert.equal(await isOpen(),false,'existing project');
    await run('openProject','');
    assert.equal(await isOpen(),false,'new project');
    await run('startOrder');
    assert.equal(await isOpen(),false,'report order');
    await run('userSet',true);
    assert.equal(await isOpen(),false,'even asked for');
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('an order hands back to the project with the tray still open, also when the order saved a new project',async()=>{
  const browser=await launch();
  try{
    const {run,isOpen}=await mount(browser,1280);
    await run('openProject','');
    await run('startOrder');
    assert.equal(await isOpen(),true,'ordering');
    await run('orderPlaced','project_new');
    assert.equal(await isOpen(),true,'new project after its order');
    await run('openProject','project_a');
    await run('startOrder');
    await run('orderPlaced','project_a');
    assert.equal(await isOpen(),true,'existing project after its order');
  }finally{await browser.close();}
});

test('a person closing the tray holds for that project, through a save, until another project opens',async()=>{
  const browser=await launch();
  try{
    const {run,isOpen,page}=await mount(browser,1280);
    await run('openProject','project_a');
    await run('userSet',false);
    await run('sync');
    assert.equal(await isOpen(),false,'re-render keeps the close');
    await run('openProject','project_b');
    assert.equal(await isOpen(),true,'the next project starts open');
    await run('openProject','');
    await run('userSet',false);
    await run('save','project_new');
    assert.equal(await isOpen(),false,'taking an id is the same project');
    await run('openProject','project_b');
    assert.equal(await isOpen(),true);
    assert.equal(await page.evaluate(()=>localStorage.getItem('firstmate.project.detailsTray')),'closed','no choice is written any more');
  }finally{await browser.close();}
});

test('on a phone the sheet stays out of the way unless the form is the work',async()=>{
  const browser=await launch();
  try{
    const {run,isOpen,page}=await mount(browser,390);
    await page.evaluate(()=>localStorage.setItem('firstmate.project.detailsTray','open'));
    await run('openProject','project_a');
    assert.equal(await isOpen(),false,'existing project');
    assert.equal(await page.evaluate(()=>t.isSheet()),true);
    await run('openProject','');
    assert.equal(await isOpen(),true,'a new project is filled in on the sheet');
    await run('save','project_new');
    assert.equal(await isOpen(),true,'saving does not pull the form away');
    await run('orderPages',true);
    assert.equal(await isOpen(),false,'the order pages keep the form in Overview');
  }finally{await browser.close();}
});

test('crossing between desktop and phone follows the default unless the person chose',async()=>{
  const browser=await launch();
  try{
    const {run,isOpen}=await mount(browser,1280);
    await run('openProject','project_a');
    await run('setPhone',true);
    assert.equal(await isOpen(),false,'a sheet would cover the project');
    await run('setPhone',false);
    assert.equal(await isOpen(),true,'back beside the content');
    await run('userSet',false);
    await run('setPhone',true);
    await run('setPhone',false);
    assert.equal(await isOpen(),false,'the close holds');
  }finally{await browser.close();}
});

test('the window wiring reapplies the default per project and implicit report landings leave the phone sheet shut',()=>{
  assert.match(source,/function open\(baseProject = null[\s\S]{0,1200}!baseProject \|\| projectOpenId\(baseProject\) !== projectOpenId\(activeBaseProject\)\) detailsTrayProjectKey = null;/);
  assert.match(source,/function close\(options = \{\}\)\{[\s\S]{0,700}detailsTrayProjectKey = null;/);
  assert.equal(source.includes('firstmate.project.detailsTray'),false);
  assert.match(source,/if \(!options\.preferredTab\) setActivePreviewTab\('measurements',\{keepTrayClosed:true\}\);/);
  assert.match(source,/!validPreviewTabs\(\)\.includes\(activePreviewTab\)\) \{\n\s+setActivePreviewTab\('measurements',\{keepTrayClosed:true\}\);/);
});

// FM-360: guided experiences hear the tray (panel `project.details`): a tab's tour waits while the sheet covers a phone,
// the tray's tour plays when it opens and the window's tour on the person's first close.
test('the tray announces opening and closing to guided experiences, whether it covers the page and who closed it',async()=>{
  const browser=await launch();
  try{
    const {run,page,errors}=await mount(browser,390);
    await page.evaluate(()=>{window.panelEvents=[];for(const type of ['opened','closed'])addEventListener('fm:project-panel:'+type,e=>panelEvents.push({type,panel:e.detail.panel,covers:e.detail.covers,user:e.detail.user,covering:e.detail.covering()}));document.getElementById('rOverlay').classList.add('active');});
    const take=()=>page.evaluate(()=>panelEvents.splice(0));
    await run('openProject','');
    assert.deepEqual(await take(),[{type:'opened',panel:'project.details',covers:true,user:false,covering:true}],'a new project on a phone opens the sheet');
    assert.equal(await page.evaluate(()=>document.getElementById('rProjectIdentityTrigger').getAttribute('aria-expanded')),'true');
    await run('userSet',false);
    assert.deepEqual(await take(),[{type:'closed',panel:'project.details',covers:true,user:true,covering:false}]);
    assert.equal(await page.evaluate(()=>document.getElementById('rProjectIdentityTrigger').getAttribute('aria-expanded')),'false');
    await run('userSet',false);
    assert.deepEqual(await take(),[],'nothing changed, nothing announced');
    // A hidden window announces nothing; it announces the open tray once it shows.
    await page.evaluate(()=>document.getElementById('rOverlay').classList.remove('active'));
    await run('userSet',true);
    assert.deepEqual(await take(),[]);
    await page.evaluate(()=>document.getElementById('rOverlay').classList.add('active'));
    await page.waitForFunction(()=>panelEvents.length===1);
    assert.deepEqual(await take(),[{type:'opened',panel:'project.details',covers:true,user:false,covering:true}]);
    // Widened to a desktop it stays open beside the content: it no longer covers the page.
    await run('setPhone',false);
    await page.setViewportSize({width:1280,height:800});
    await page.waitForFunction(()=>panelEvents.length===1);
    assert.deepEqual(await take(),[{type:'opened',panel:'project.details',covers:false,user:false,covering:false}]);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('the title carries arrows pointing the way the tray will go',()=>{
  assert.match(source,/#rProjectIdentityTrigger,\.r-project-identity-trigger\)::after\{content:'\\\\f101'/,'closed: arrows pointing right, to open');
  assert.match(source,/#rProjectIdentityTrigger\[aria-expanded=true\]::after\{content:'\\\\f100'\}/,'open: arrows pointing left, as the sheet\'s close');
  assert.match(source,/close\.innerHTML='<i class="fas fa-angles-left"/);
});

// FM-611: Operations shows the measurements itself, so once Operations is set up the tray steps aside on that tab and
// comes back on leaving it, unless the person set it by hand there.
test('the Operations tab closes the tray and gives it back on leaving',async()=>{
  const browser=await launch();
  try{
    const {run,isOpen,errors,page}=await mount(browser,1280);
    const settle=()=>page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,20)));
    await page.evaluate(()=>{window.panelEvents=[];addEventListener('fm:project-panel:closed',e=>panelEvents.push(e.detail.user));document.getElementById('rOverlay').classList.add('active');});
    await run('openProject','project_a');
    await run('tab','materials');
    assert.equal(await isOpen(),false,'Operations closes it at once, whatever its setup says');
    assert.deepEqual(await page.evaluate(()=>panelEvents),[false],'announced as not the person\'s close, so no close tour plays');
    await run('tab','docs');
    assert.equal(await isOpen(),true,'leaving Operations opens it again');
    // A tray the person had closed stays closed both ways.
    await run('userSet',false);
    await run('tab','materials');
    await run('tab','map');
    assert.equal(await isOpen(),false,'never opened by leaving when Operations did not close it');
    // Set by hand on Operations: that holds for the visit and is what stays after it.
    await run('userSet',true);
    await run('tab','materials');
    assert.equal(await isOpen(),false);
    await run('userSet',true);
    await run('tab','materials');
    assert.equal(await isOpen(),true,'opened by hand on Operations stays open there, also when the tab is asked again');
    await run('userSet',false);
    await run('tab','map');
    assert.equal(await isOpen(),false,'closed by hand on Operations stays closed after');
    // Opening a project straight on Operations closes it too.
    await run('openProject','project_b');
    assert.equal(await isOpen(),true);
    await run('tab','materials');
    await run('openProject','project_c');
    assert.equal(await isOpen(),false,'the next project opened on Operations');
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('a tab takes the tray only as declared, only as the app itself, and not from under a guide',async()=>{
  const browser=await launch();
  try{
    const {run,isOpen,errors,page}=await mount(browser,1280);
    const settle=()=>page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,20)));
    await run('openProject','project_a');
    await run('tab','docs');
    assert.equal(await isOpen(),true,'a tab that declares nothing leaves it');
    // Any tab can declare it (GP-195).
    await run('app','docs',{detailsTray:'aside'});
    assert.equal(await isOpen(),false,'declared on the tab showing: it steps aside');
    await page.evaluate(()=>{document.getElementById('rOverlay').classList.add('active');window.panelEvents=[];addEventListener('fm:project-panel:opened',()=>panelEvents.push('opened'));});
    await run('tab','materials');
    assert.equal(await isOpen(),false,'from one such tab to another it stays aside');
    assert.deepEqual(await page.evaluate(()=>panelEvents),[],'without opening in between');
    await run('tab','map');
    assert.equal(await isOpen(),true,'and comes back after the last');
    await run('app','docs',{});
    // The declaration is the only gate: an app only offered (its welcome) takes it too, and starting it there keeps it
    // aside (GP-293).
    await run('app','materials',{detailsTray:'aside',offered:true});
    await run('tab','materials');
    assert.equal(await isOpen(),false,'its welcome takes the tray');
    await run('app','materials',{detailsTray:'aside'});
    assert.equal(await isOpen(),false,'started there, the app keeps it');
    await run('tab','map');
    assert.equal(await isOpen(),true);
    // A guide on screen (the tray's own tour, a setup) keeps the tray until it ends; the tab then closes it.
    await run('guide','project.details_tour');
    await run('tab','materials');
    assert.equal(await isOpen(),true,'not from under a guide');
    await run('guide','operations.setup');
    await run('guideEnded','project.details_tour');await settle();
    assert.equal(await isOpen(),true,'while any guide here still plays');
    await run('guideEnded','operations.setup');await settle();
    assert.equal(await isOpen(),false,'the last guide ended: Operations closes it');
    await run('tab','map');
    assert.equal(await isOpen(),true,'and gives it back on leaving');
    // A guide that starts after the tab took the tray leaves it as it is.
    await run('tab','materials');
    await run('guide','operations.setup');await run('guideEnded','operations.setup');await settle();
    assert.equal(await isOpen(),false);
    // A guide ending after the person set the tray leaves their choice.
    await run('tab','map');
    await run('guide','project.details_tour');
    await run('tab','materials');
    await run('userSet',false);await run('userSet',true);
    await run('guideEnded','project.details_tour');await settle();
    assert.equal(await isOpen(),true,'the person\'s tray holds');
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

// GP-293: the three earlier fixes (FM-611, GP-163, GP-195) were each checked on a saved project opened from a link. A
// project started with New project keeps the window's creation mode (overviewWorkflowMode 'project') while it is open,
// also after it is saved, and the tray counted that as "the form is the work", so Operations never took it there.
test('a project started with New project gives the tray to Operations, before and after it is saved',async()=>{
  const browser=await launch();
  try{
    const {run,isOpen,errors}=await mount(browser,1280);
    await run('openProject','');
    assert.equal(await isOpen(),true,'a new project starts with its form open');
    await run('tab','materials');
    assert.equal(await isOpen(),false,'Operations takes the tray from a new project');
    await run('tab','map');
    assert.equal(await isOpen(),true,'and gives it back on leaving');
    await run('autosave','project_new');
    assert.equal(await isOpen(),true,'saving it keeps the tray');
    await run('tab','materials');
    assert.equal(await isOpen(),false,'saved in the window, still in its creation mode: Operations takes it');
    await run('sync');
    assert.equal(await isOpen(),false,'the window rendering again does not open it over Operations');
    await run('tab','docs');
    assert.equal(await isOpen(),true);
    // A flow (a new document) takes it from a new project too.
    await run('hold','documents.new');
    assert.equal(await isOpen(),false);
    await run('end','documents.new');
    assert.equal(await isOpen(),true);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

// GP-293, the next day: an order placed in the window keeps its order mode too (enterReportOrderedMode never clears
// it), and the order was still counted as the form's work, so Operations kept the tray after every order placed there.
// No window mode holds a tab or flow back now.
test('after an order is placed in the window, and during one, Operations takes the tray',async()=>{
  const browser=await launch();
  try{
    const {run,isOpen,errors}=await mount(browser,1280);
    await run('openProject','project_a');
    await run('startOrder');
    assert.equal(await isOpen(),true,'the order is filled in the tray');
    await run('tab','materials');
    assert.equal(await isOpen(),false,'leaving the order for Operations: Operations takes it');
    await run('tab','map');
    assert.equal(await isOpen(),true,'back at the order, the tray is back');
    await run('placeInWindow','project_a');
    assert.equal(await isOpen(),true);
    await run('tab','photos');
    await run('tab','materials');
    assert.equal(await isOpen(),false,'placed in this window, still in its order mode: Operations takes it');
    await run('sync');
    assert.equal(await isOpen(),false,'the window rendering again does not open it over Operations');
    await run('tab','docs');
    assert.equal(await isOpen(),true,'and gives it back on leaving');
    await run('hold','documents.new');
    assert.equal(await isOpen(),false,'a new document takes it too');
    await run('end','documents.new');
    assert.equal(await isOpen(),true);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('on a phone Operations leaves the tray sheet alone',async()=>{
  const browser=await launch();
  try{
    const {run,isOpen,errors,page}=await mount(browser,390);
    const settle=()=>page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,20)));
    await run('openProject','');
    assert.equal(await isOpen(),true,'a new project is filled in on the sheet');
    await run('tab','materials');await settle();
    assert.equal(await isOpen(),true);
    await run('openProject','project_a');
    await run('tab','map');await settle();
    assert.equal(await isOpen(),false,'never opened over the page by leaving Operations');
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

// GP-100: any flow that needs the window's width (Operations, a new document) closes the tray while it runs and gives
// it back when it ends, unless the person set the tray by hand meanwhile.
test('a flow closes the tray while it runs and gives it back when it ends',async()=>{
  const browser=await launch();
  try{
    const {run,isOpen,errors,page}=await mount(browser,1280);
    const settle=()=>page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,20)));
    await page.evaluate(()=>{window.panelEvents=[];addEventListener('fm:project-panel:closed',e=>panelEvents.push(e.detail.user));document.getElementById('rOverlay').classList.add('active');});
    await run('openProject','project_a');
    await run('hold','documents.new');
    assert.equal(await isOpen(),false,'a new document closes it');
    assert.deepEqual(await page.evaluate(()=>panelEvents),[false],'not the person\'s close');
    await run('end','documents.new');
    assert.equal(await isOpen(),true,'leaving the document opens it again');
    await run('end','documents.new');
    assert.equal(await isOpen(),true,'a release twice is one end');
    // A tray that was closed when the flow started stays closed after it.
    await run('userSet',false);
    await run('hold','documents.new');await run('end','documents.new');
    assert.equal(await isOpen(),false,'never opened by a flow that did not close it');
    // Opening it by hand during the flow cancels the giving back and holds: asking again leaves it open.
    await run('userSet',true);
    await run('hold','documents.new');
    await run('userSet',true);
    assert.equal(await isOpen(),true);
    await run('hold','documents.new');
    assert.equal(await isOpen(),true,'the same run asking again leaves the person\'s tray alone');
    await run('userSet',false);
    await run('end','documents.new');
    assert.equal(await isOpen(),false,'closed by hand during the flow stays closed after it');
    // Flows overlap: the tray comes back when the last one ends.
    await run('userSet',true);
    await run('tab','materials');await settle();
    assert.equal(await isOpen(),false,'Operations is one of them');
    await run('hold','documents.new');
    await run('tab','docs');await settle();
    assert.equal(await isOpen(),false,'still closed while the document runs');
    await run('end','documents.new');
    assert.equal(await isOpen(),true,'given back when the last flow ends');
    // Another project drops every run: its release later does nothing.
    await run('hold','documents.new');
    await run('openProject','project_b');
    assert.equal(await isOpen(),true);
    await run('userSet',false);
    await run('end','documents.new');
    assert.equal(await isOpen(),false,'a run from the last project gives nothing back');
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('on a phone a flow leaves the tray sheet alone',async()=>{
  const browser=await launch();
  try{
    const {run,isOpen,errors}=await mount(browser,390);
    await run('openProject','');
    assert.equal(await isOpen(),true,'a new project is filled in on the sheet');
    await run('hold','documents.new');
    assert.equal(await isOpen(),true);
    await run('openProject','project_a');
    await run('hold','documents.new');await run('end','documents.new');
    assert.equal(await isOpen(),false,'never opened over the page when a flow ends');
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('tab apps reach the flows through their host, and building a document is one',async()=>{
  assert.match(source,/holdDetailsTray: \(owner, options = \{\}\) => holdDetailsTray\(owner, options\)/);
  const documents=(await readFile(new URL('../../libraries/apps/documents/project.js',import.meta.url),'utf8')).replace(/\r\n/g,'\n');
  assert.match(documents,/context\.host\?\.holdDetailsTray\?\.\('documents\.new'\)/);
  // Made here and not yet left, opened on its steps, opening it, leaving it, the tab and the end of the engine all say so.
  assert.match(documents,/if \(id\) state\.flowDocIds\.add\(id\);/);
  assert.match(documents,/state\.openingDoc = true;\n\s+setEditorFocus\(true\);\n\s+syncDetailsTrayHold\(\);/);
  assert.match(documents,/state\.docView = stepsFirst\(\) \|\| expectsSteps \? 'workflow' : 'editor';\n\s+if \(state\.docView === 'workflow'\) state\.flowDocIds\.add\(cleanText\(state\.doc\.id\)\);\n\s+syncDetailsTrayHold\(\);/);
  assert.match(documents,/state\.flowDocIds\.delete\(cleanText\(closing\.id\)\);\n\s+syncDetailsTrayHold\(\);/);
  assert.ok((documents.match(/syncDetailsTrayHold\(\);/g) || []).length>=6);
  // Browsing documents is not a flow (GP-358): the Docs tab keeps the tray, as Photos does; building one takes it.
  const manifest=(await readFile(new URL('../../libraries/apps/firstmate-apps-manifest.js',import.meta.url),'utf8')).replace(/\r\n/g,'\n');
  const docs=manifest.slice(manifest.indexOf("id: 'project.docs'"),manifest.indexOf("id: 'project.documents'"));
  assert.doesNotMatch(docs,/detailsTray/);
});

test('the window tells the tray about every tab change and app mount, and Operations declares its tab takes it',async()=>{
  assert.match(source,/syncProjectModalAppActivation\(previousTab\);\n\s+syncDetailsTrayTab\(\);/);
  assert.match(source,/if \(app\.id === activePreviewTab\) syncDetailsTrayTab\(\);/);
  // No setup, capability or offer is asked: a tab declares it in its manifest presentation (GP-195, GP-293).
  assert.doesNotMatch(tray,/operations\.setup|platform\.materials|'materials'|\.offered\b|entitlement\?\./);
  // The tab's rule asks only the declaration; the new-project creation mode gives way to a tab or flow (GP-293).
  assert.match(tray,/return !!policy\?\.app && String\(policy\.modal\?\.detailsTray \|\| ''\)\.trim\(\)\.toLowerCase\(\)==='aside';/);
  // No window mode (New project, an order) holds a tab or flow back: the holders outrank the form, and holding never
  // asks the form (GP-293, twice).
  assert.match(tray,/function detailsTrayWorkflow\(\)\{\n\s+if\(detailsTrayTab\.owner \|\| detailsTrayFlows\.size\)return false;/);
  const hold=tray.slice(tray.indexOf('function holdDetailsTray('),tray.indexOf('function releaseDetailsTray('));
  assert.doesNotMatch(hold,/detailsTrayWorkflow|overviewWorkflowMode|requestedWorkflow|hasReportOrdered/);
  const manifest=(await readFile(new URL('../../libraries/apps/firstmate-apps-manifest.js',import.meta.url),'utf8')).replace(/\r\n/g,'\n');
  const ops=manifest.slice(manifest.indexOf("id: 'project.materials'"),manifest.indexOf("id: 'project.money'"));
  assert.match(ops,/presentation: \{ projectModal: \{ detailsTray: 'aside' \} \}/);
  // Financials steps the tray aside too, in every split-test version (GP-607).
  const money=manifest.slice(manifest.indexOf("id: 'project.money'"),manifest.indexOf("id: 'project.request'"));
  assert.match(money,/presentation: \{ projectModal: \{ detailsTray: 'aside' \} \}/);
});

// GP-279: an organization with measurements off has no Measurements section in the tray: its measurements app is off,
// or it cannot order reports and the widget has nothing to offer (no measurements, none to enter by hand), where it
// would only say measurements are not available. A person who may not order reports still sees it (a permission
// never hides an app).
test('the tray has no Measurements section when the organization has measurements off',async()=>{
  const measurements=source.slice(source.indexOf('  // Measurements under the address'),source.indexOf('  // The measurement widget\'s order status'));
  const scope=(await readFile(new URL('../../libraries/apps/materials/scope-of-work.js',import.meta.url),'utf8'));
  // The widget's launcher names what it offers; with nothing it says measurements are not available here.
  assert.match(scope,/data-measurement-options="\$\{\[canOrder&&'order',canEnter&&'manual'\]\.filter\(Boolean\)\.join\(' '\)\}"/);
  const browser=await launch();
  try{
    const page=await browser.newPage(),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    // The section goes under the address.
    await page.route('https://dev.1m8.ai/tray',route=>route.fulfill({contentType:'text/html',body:`<!doctype html>${shell.replace('<div class="r-overview-details"></div>','<div class="r-overview-details"><div id="rStepAddress"></div></div>')}`}));
    // The widget as scope-of-work.js draws its launcher: options from what the window lets it do.
    await page.route('https://dev.1m8.ai/libraries/apps/materials/scope-of-work.js*',route=>route.fulfill({contentType:'text/javascript',body:`
      export async function loadDocuments(){return {documents:[]};}
      export function mountSidebar(root,documents,error,key,options){
        const offers=[options.canOrderMeasurements&&'order',window.flags.manual&&'manual'].filter(Boolean).join(' ');
        root.innerHTML='<div class="sw-viewport"><div class="sw-panel" data-scope-measurement-start><div data-measurement-start data-measurement-options="'+offers+'"></div></div></div>';
      }`}));
    await page.goto('https://dev.1m8.ai/tray');
    await page.addScriptTag({content:`
      window.flags={app:true,orders:true,manual:false,order_reports:true};
      let requestedWorkflow='project',detailsTrayOpen=true;
      const projectOrgId=()=>'org_1',projectOpenId=()=>'p1',hasReportOrdered=()=>false,reportOrderIsCompleteLike=()=>false,reportOrderIsActivelyPending=()=>false;
      const escapeHtml=value=>String(value),detailsTrayText=(key,text)=>text,startMeasurementOrder=()=>{},projectMeasurementsInvoke=async()=>null;
      const appFeatureEnabled=(group,flag,fallback)=>group==='apps'&&flag==='firstmeasure'?window.flags.app:fallback;
      const firstMeasureReportOrdersEnabled=()=>window.flags.app&&window.flags.orders;
      const hasPerm=name=>name==='order_reports'?window.flags.order_reports:true;
      ${measurements}
      window.sync=async(flags)=>{Object.assign(window.flags,flags);syncTrayMeasurements();for(let i=0;i<20&&trayMeasurements.loading;i++)await new Promise(r=>setTimeout(r,20));};
    `});
    const hidden=async(flags)=>page.evaluate(async(f)=>{await window.sync(f);const section=document.querySelector('#rTrayMeasurements');return !section||section.hidden;},flags);
    assert.equal(await hidden({}),false,'on: the section shows');
    assert.equal(await hidden({app:false}),true,'the measurements app off: no section');
    assert.equal(await hidden({app:true,orders:false}),true,'no report orders and nothing to enter by hand: no section');
    assert.equal(await hidden({manual:true}),false,'measurements to enter by hand: the section shows');
    assert.equal(await hidden({orders:true,manual:false,order_reports:false}),false,'a person who may not order reports still sees it');
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
