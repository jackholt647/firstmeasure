/* Shared device adapter. Ordinary browsers retain their existing controls. */
(function(root){
  'use strict';
  const pending=new Map();let sequence=0,info=null;
  const transport=()=>root.FirstMeasureNative?.postMessage ? root.FirstMeasureNative : root.webkit?.messageHandlers?.firstmeasure;
  function receive(value){
    let reply;try{reply=typeof value==='string'?JSON.parse(value):value;}catch{return;}
    const call=pending.get(reply?.id);if(!call)return;
    pending.delete(reply.id);clearTimeout(call.timer);
    reply.error?call.reject(Object.assign(new Error(reply.error.message||'Phone action failed.'),{code:reply.error.code||'native_error'})):call.resolve(reply.result);
  }
  function request(method,payload={}){
    const bridge=transport();if(!bridge)return Promise.reject(Object.assign(new Error('This feature requires the mobile app.'),{code:'unsupported'}));
    const id=String(++sequence);
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{pending.delete(id);reject(Object.assign(new Error('The phone action timed out.'),{code:'timeout'}));},method==='cameraRecord'?180000:method==='cameraOpen'||method==='offlineUploads.enqueue'||method==='photoLibrarySave'||method==='locationTracking.requestPermission'?120000:30000);
      pending.set(id,{resolve,reject,timer});
      try{bridge.postMessage(JSON.stringify({version:1,id,method,payload}));}catch(error){clearTimeout(timer);pending.delete(id);reject(error);}
    });
  }
  function pickFiles({source='library',multiple=false,accept='image/*'}={}){
    return new Promise(resolve=>{
      const input=document.createElement('input');input.type='file';input.accept=accept;input.multiple=multiple;
      if(source==='camera')input.setAttribute('capture','environment');
      input.style.display='none';document.body.appendChild(input);
      const finish=()=>{const files=Array.from(input.files||[]);input.remove();resolve(files);};
      input.addEventListener('change',finish,{once:true});input.addEventListener('cancel',finish,{once:true});input.click();
    });
  }
  async function share({title='',text='',url=''}={}){
    if(url){const parsed=new URL(url,location.href);if(!['https:','http:'].includes(parsed.protocol))throw new Error('Unsupported link.');url=parsed.href;}
    if(transport())return request('share',{title,text,url});
    if(navigator.share)return navigator.share({title,text,...(url?{url}:{})});
    throw Object.assign(new Error('Sharing is not available in this browser.'),{code:'unsupported'});
  }
  async function saveFile(blob,name='download'){
    if(!(blob instanceof Blob)||blob.size>16*1024*1024)throw new Error('Choose a file smaller than 16 MB to share.');
    if(!transport())throw Object.assign(new Error('Use your browser download control.'),{code:'unsupported'});
    const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(new Error('Unable to read file.'));reader.readAsDataURL(blob);});
    return request('saveFile',{name,mime:blob.type||'application/octet-stream',data});
  }
  async function download(url){
    const parsed=new URL(url,location.href);
    if(parsed.origin!==location.origin)throw new Error('Downloads must start from this application.');
    if(transport())return request('download',{url:parsed.href});
    const link=document.createElement('a');link.href=parsed.href;link.download='';link.click();
  }
  if(root.FirstMeasureNative)root.FirstMeasureNative.onmessage=event=>receive(event.data);
  root.addEventListener('fm:native:reply',event=>receive(event.detail));
  root.addEventListener('pagehide',()=>{for(const call of pending.values()){clearTimeout(call.timer);call.reject(new Error('Page closed.'));}pending.clear();});
  const ready=transport()?request('info').then(value=>{
    if(value?.bridgeVersion!==1)throw new Error('Please update the mobile app.');
    info=Object.freeze(value);document.documentElement.dataset.nativeApp=value.platform;
    root.dispatchEvent(new CustomEvent('fm:phone:ready',{detail:info}));return info;
  }).catch(error=>{root.dispatchEvent(new CustomEvent('fm:phone:error',{detail:{message:error.message}}));return null;}):Promise.resolve(null);
  // Native hosts cannot resolve JavaScript blob URLs. Keep the existing export controls
  // and deliver their generated file to the OS share sheet instead.
  if(transport())document.addEventListener('click',event=>{
    const link=event.target?.closest?.('a[download]');if(!link||!link.href.startsWith('blob:'))return;
    event.preventDefault();fetch(link.href).then(r=>r.blob()).then(blob=>saveFile(blob,link.download||'download')).catch(error=>root.dispatchEvent(new CustomEvent('fm:phone:error',{detail:{message:error.message}})));
  },true);
  const camera=Object.freeze({
    diagnostics:()=>request('cameraDiagnostics'),
    session(){
      const session=crypto.randomUUID(),call=(method,payload={})=>request(method,{...payload,session});
      return Object.freeze({open:options=>call('cameraOpen',options),bounds:bounds=>call('cameraBounds',bounds),zoom:value=>call('cameraZoom',{value}),photo:()=>call('cameraPhoto'),record:()=>call('cameraRecord'),stopRecording:()=>call('cameraRecordStop'),pause:paused=>call('cameraRecordPause',{paused}),close:()=>call('cameraClose'),file:capture=>camera.file(capture)});
    },
    open:options=>request('cameraOpen',options),bounds:bounds=>request('cameraBounds',bounds),zoom:value=>request('cameraZoom',{value}),
    photo:()=>request('cameraPhoto'),record:()=>request('cameraRecord'),stopRecording:()=>request('cameraRecordStop'),pause:paused=>request('cameraRecordPause',{paused}),close:()=>request('cameraClose'),
    async file(capture){
      if(!capture||!Number.isSafeInteger(capture.size)||capture.size<1||capture.size>150*1024*1024)throw new Error('Invalid camera capture');
      const parts=[];let offset=0;
      try{
        while(offset<capture.size){const reply=await request('cameraRead',{token:capture.token,offset});const bytes=Uint8Array.from(atob(reply.data),c=>c.charCodeAt(0));if(!bytes.length||bytes.length>256*1024||offset+bytes.length>capture.size)throw new Error('Invalid camera data');parts.push(bytes);offset+=bytes.length;}
        return new File(parts,capture.name,{type:capture.mime});
      }finally{await request('cameraRelease',{token:capture.token}).catch(()=>{});}
    }
  });
  // Offline (native/firstmate/README.md, "Offline"): the host keeps a file in private app storage and uploads
  // it in the background, also after the app is closed. Every ability is a capability checked before use.
  const supports=name=>Array.isArray(info?.capabilities)&&info.capabilities.includes(name);
  async function native(capability,method,payload){
    await ready;
    if(!supports(capability))throw Object.assign(new Error('This feature requires a newer version of the mobile app.'),{code:'unsupported'});
    return request(method,payload);
  }
  const CHUNK=256*1024,MAX_UPLOAD=150*1024*1024;
  function base64(bytes){let text='';for(let i=0;i<bytes.length;i+=0x8000)text+=String.fromCharCode.apply(null,bytes.subarray(i,i+0x8000));return btoa(text);}
  function uploadUrl(url){
    const parsed=new URL(url,location.href);
    if(parsed.origin!==location.origin||!parsed.pathname.startsWith('/v1/'))throw Object.assign(new Error('Uploads must go to this application.'),{code:'untrusted_url'});
    return parsed.href;
  }
  const offlineUploads=Object.freeze({
    chunkSize:CHUNK,
    available:()=>supports('offlineUploads'),
    // One step of a transfer. Without data it only asks what the host holds: { size, done, accepted }.
    put:(id,offset=0,data='',done=false)=>native('offlineUploads','offlineUploads.put',{id,offset,data,done}),
    // Hands a whole Blob to the host in 256 KB steps, continuing a transfer that was cut short.
    async putBlob(id,blob,{onProgress}={}){
      if(!(blob instanceof Blob)||blob.size<1)throw Object.assign(new Error('Choose a file to upload.'),{code:'invalid_file'});
      if(blob.size>MAX_UPLOAD)throw Object.assign(new Error('Choose a file smaller than 150 MB.'),{code:'file_too_large'});
      const resume=state=>!state.done&&state.size<=blob.size?state.size:0;
      let state=await offlineUploads.put(id,0),resynced=false;
      if(state.done&&state.size===blob.size)return state;
      let offset=resume(state);
      for(;;){
        const end=Math.min(offset+CHUNK,blob.size);
        const data=end>offset?base64(new Uint8Array(await blob.slice(offset,end).arrayBuffer())):'';
        state=await offlineUploads.put(id,offset,data,end===blob.size);
        if(state.accepted){
          onProgress?.(end,blob.size);
          if(end<blob.size){offset=end;continue;}
          if(!state.done||state.size!==blob.size)throw Object.assign(new Error('The file could not be handed to the app.'),{code:'put_out_of_sync'});
          return state;
        }
        // The host holds something else than expected (another page wrote, or it was cleared): follow it once.
        if(resynced)throw Object.assign(new Error('The file could not be handed to the app.'),{code:'put_out_of_sync'});
        resynced=true;offset=resume(state);
      }
    },
    async enqueue(job){
      if(!job||typeof job!=='object')throw Object.assign(new Error('Invalid upload.'),{code:'invalid_request'});
      return native('offlineUploads','offlineUploads.enqueue',{...job,url:uploadUrl(job.url)});
    },
    status:ids=>native('offlineUploads','offlineUploads.status',ids?{ids:Array.from(ids)}:{}),
    ack:ids=>native('offlineUploads','offlineUploads.ack',{ids:Array.from(ids||[])}),
    cancel:id=>native('offlineUploads','offlineUploads.cancel',{id})
  });
  // An add-only copy in the camera roll. Nothing is saved there unless a page calls this (or enqueues with saveToPhotos).
  const saveToPhotoLibrary=(source={})=>native('photoLibrarySave','photoLibrarySave',source.cameraToken?{cameraToken:source.cameraToken}:{put:source.put,contentType:source.contentType,fileName:source.fileName});
  // Location tracking while clocked in (native/firstmate/README.md, "Location tracking"): the host samples the phone's
  // location in the background between start and stop and sends it to the server itself, also after the app is closed.
  // The page (libraries/assignee-tracking) makes it match the server's answer; browsers never track.
  const LEVELS=['foreground','background'],TARGETS=['app','battery','location'];
  const locationTracking=Object.freeze({
    available:()=>supports('locationTracking'),
    status:()=>native('locationTracking','locationTracking.status',{}),
    start({shiftId,orgId,userId,uploadUrl:url,sampling,csrfCookie}={}){
      if(![shiftId,orgId,userId,csrfCookie].every(value=>typeof value==='string'&&value))return Promise.reject(Object.assign(new Error('Invalid tracking request.'),{code:'invalid_request'}));
      let target;try{target=uploadUrl(url);}catch(error){return Promise.reject(error);}
      return native('locationTracking','locationTracking.start',{shiftId,orgId,userId,uploadUrl:target,sampling:sampling&&typeof sampling==='object'?sampling:{},csrfCookie});
    },
    stop:shiftId=>native('locationTracking','locationTracking.stop',shiftId?{shiftId}:{}),
    requestPermission:(level='foreground')=>LEVELS.includes(level)?native('locationTracking','locationTracking.requestPermission',{level}):Promise.reject(Object.assign(new Error('Invalid permission level.'),{code:'invalid_request'})),
    openSettings:(target='app')=>native('locationTracking','locationTracking.openSettings',{target:TARGETS.includes(target)?target:'app'})
  });
  // Development builds (native/firstmate/README.md, "Development tools"): the web view as it is on screen, as a JPEG.
  async function screenshot(){
    const shot=await native('screenshot','screenshot',{});
    if(!shot||typeof shot.data!=='string'||!/^image\/(jpeg|png)$/.test(shot.mime||''))throw Object.assign(new Error('The app did not return a screenshot.'),{code:'invalid_screenshot'});
    const bytes=Uint8Array.from(atob(shot.data),c=>c.charCodeAt(0));
    return new Blob([bytes],{type:shot.mime});
  }
  // System bars (GP-270): the status bar (top) and the navigation bar (bottom) sit outside the web view in the app's
  // own colour. A black screen that reaches an edge (the photo and video viewer, the camera) holds that bar black with
  // light icons; it returns to the app's colour when the last holder lets go. A holder in a frame passes its window,
  // so a frame that goes away lets go. App builds without the 'systemBars' capability keep their bars as they are.
  const darkHolds={top:0,bottom:0},barsSent={top:false,bottom:false};
  function syncBars(){
    ready.then(()=>{
      const want={top:darkHolds.top>0,bottom:darkHolds.bottom>0};
      if((want.top===barsSent.top&&want.bottom===barsSent.bottom)||!supports('systemBars'))return;
      Object.assign(barsSent,want);return request('systemBars',want);
    }).catch(()=>{});
  }
  function darkSystemBars({owner,top=true,bottom=true}={}){
    const edges=[top&&'top',bottom&&'bottom'].filter(Boolean);let held=true;
    edges.forEach(edge=>darkHolds[edge]++);syncBars();
    const release=()=>{if(!held)return;held=false;edges.forEach(edge=>darkHolds[edge]--);try{owner?.removeEventListener?.('pagehide',release);}catch{}syncBars();};
    try{if(owner&&owner!==root)owner.addEventListener('pagehide',release);}catch{}
    return release;
  }
  root.PhoneFeatures=Object.freeze({version:1,screenshot,darkSystemBars,ready,isNative:()=>!!transport(),info:()=>info,supports,offlineUploads,locationTracking,saveToPhotoLibrary,pickFiles,capturePhoto:()=>pickFiles({source:'camera'}),share,download,saveFile,camera,
    haptic:()=>transport()?request('haptic'):Promise.resolve(),openSettings:()=>request('settings'),authenticate:()=>request('authenticate'),
    pushStatus:()=>request('pushStatus'),pushRegister:()=>request('pushRegister'),pushUnregister:()=>request('pushUnregister')});
})(window);
