/* Flagged customer Full Exterior ordering. State stays separate from the roof workflow. */
(function(){
  const P=window.Portal, esc=P.util.escapeHtml, views=['front','front-left','left','back-left','back','back-right','right','front-right'];
  let ctx=null,root=null,scope=null,preferredScope=null,page=0,quote=null,delivery='exteriors_standard',busy=false,error='',notes='',lastType='',lastCount=0,lastProperty='',generation=0,quoteError='',quoteLoading=0,quoteTimer=0;
  const files=new Map();
  // GP-440: the order screen's stylesheets go into the page when the screen first shows, not when this script loads,
  // so a project window that never orders a Full Exterior does not carry its rules.
  const sheets=[];let sheetsShown=false;
  const injectCSS=(id,text)=>{sheets.push([id,text]);if(sheetsShown)showSheets();};
  function showSheets(){sheetsShown=true;while(sheets.length)P.util.injectCSS(...sheets.shift());}
  injectCSS('exterior-guided-capture',`
    .ext-capture{--capture-primary:var(--primary,#d93025);font-size:14px}.ext-capture-heading{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:12px}.ext-capture-heading>span{font-size:10px;font-weight:800;letter-spacing:1.4px;color:#667085}.ext-capture h3{font-size:23px;letter-spacing:-.6px;margin-bottom:6px}.ext-capture p{margin:6px 0 12px}.ext-camera{height:clamp(230px,40dvh,420px);position:relative;background:linear-gradient(145deg,#1d2939,#101828);border-radius:22px;overflow:hidden;isolation:isolate}.ext-camera video{width:100%;height:100%;object-fit:cover;display:block;visibility:hidden}.ext-camera.live video{visibility:visible}.ext-camera-idle{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:12px;color:#cbd5e1}.ext-camera-idle>i{font-size:32px}.ext-camera.live .ext-camera-idle{display:none}.ext-camera-status{position:absolute;bottom:12px;left:12px;right:12px;background:#101828b8;color:#fff;font-size:12px;line-height:1.4;border-radius:12px;padding:8px 12px;pointer-events:none}.ext-camera-status:empty{display:none}.ext-angle-guide{position:absolute;top:10px;right:10px;width:128px;height:142px;background:#fffffff0;border:1px solid #fff;border-radius:18px;display:flex;align-items:center;flex-direction:column;color:var(--primary-readable,var(--primary,#d93025));box-shadow:0 4px 20px #0002}.ext-angle-guide strong{font-size:11px;margin-top:-8px}.ext-model-scene{width:124px;height:118px;perspective:500px;display:grid;place-items:center;overflow:hidden}.ext-model{position:relative;width:80px;height:60px;transform-style:preserve-3d;transition:transform .7s cubic-bezier(.22,.7,.24,1);transform:rotateX(-18deg) rotateY(-25deg)}.ext-model>*{position:absolute;backface-visibility:hidden}.ext-ground{width:124px;height:124px;left:-22px;top:-32px;background:color-mix(in srgb,var(--primary,#d93025) 18%,white);border-radius:14px;transform:rotateX(90deg) translateZ(-62px)}.ext-wall{width:80px;height:56px;top:12px;background:#faf6e9;border:1px solid #d3d6c9;display:flex;align-items:center;justify-content:space-around}.ext-wall.front{transform:translateZ(40px)}.ext-wall.back{transform:rotateY(180deg) translateZ(40px);background:#e3e6d9}.ext-wall.left{transform:rotateY(-90deg) translateZ(40px);background:#e9eddf}.ext-wall.right{transform:rotateY(90deg) translateZ(40px);background:#eceddf}.ext-wall i{width:16px;height:19px;background:linear-gradient(90deg,transparent 45%,#f3f7ee 45%,#f3f7ee 55%,transparent 55%),linear-gradient(transparent 45%,#f3f7ee 45%,#f3f7ee 55%,transparent 55%),#87afba;border:2px solid #fff}.ext-wall b{height:32px;width:16px;background:color-mix(in srgb,color-mix(in srgb,var(--primary,#d93025) 35%,#475467) 70%,black);align-self:flex-end;border:2px solid #fff;border-bottom:0}.ext-gable{width:80px;height:31px;top:-18px;clip-path:polygon(50% 0,100% 100%,0 100%);background:#f4f0e0}.ext-gable.front{transform:translateZ(40px)}.ext-gable.back{transform:rotateY(180deg) translateZ(40px)}.ext-roof{width:52px;height:88px;background:repeating-linear-gradient(0deg,color-mix(in srgb,var(--primary,#d93025) 35%,#475467) 0 9px,color-mix(in srgb,var(--primary,#d93025) 35%,#344054) 9px 10px);top:-47px;left:14px;border:1px solid color-mix(in srgb,var(--primary,#d93025) 30%,#1d2939)}.ext-roof.left{transform:translateX(-21px) rotateX(90deg) rotateY(-36deg)}.ext-roof.right{transform:translateX(21px) rotateX(90deg) rotateY(36deg)}.ext-path{width:90px;height:20px;left:-5px;top:81px;transform:rotateX(90deg) translateZ(25px);background:#98a2b3;color:#fff;text-align:center;font-size:9px;letter-spacing:2px;line-height:20px}.ext-shutter-row{display:flex;align-items:center;justify-content:space-evenly;gap:12px;margin:16px 0 10px}.ext-shutter{width:64px;height:64px;flex-shrink:0;border:5px solid white;outline:2px solid var(--primary,#d93025);border-radius:50%;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:23px;cursor:pointer}.ext-shutter-control{display:flex;flex-direction:column;align-items:center;gap:8px}.ext-shutter-control>span{font-size:12px;font-weight:600;color:#344054}.ext-shutter:active{transform:scale(.94)}.ext-angle-photos{display:flex;gap:8px;overflow:auto;margin-bottom:12px}.ext-angle-photos>div{position:relative;flex:0 0 118px;background:#f2f4f7;border-radius:12px;overflow:hidden}.ext-angle-photos img{width:118px;height:88px;object-fit:cover}.ext-angle-photos span{display:block;font-size:10px;padding:5px}.ext-angle-photos button{border:0;background:white;color:var(--primary-readable,var(--primary,#d93025));padding:6px;font:inherit;font-size:11px;cursor:pointer}.ext-angle-photos [data-guide-remove]{position:absolute;right:4px;top:4px;border-radius:50%;width:28px;height:28px;font-size:18px;padding:0}.ext-guide-footer{position:sticky;bottom:0;background:#fff;padding:12px 0 4px;z-index:3}.ext-guide-progress{height:5px;border-radius:8px;background:color-mix(in srgb,var(--primary,#d93025) 10%,white);overflow:hidden}.ext-guide-progress span{display:block;height:100%;background:var(--primary,#d93025);transition:width .3s}.ext-guide-progress-label{font-size:11px;color:#667085;margin:7px 0 10px;text-align:center}.ext-guide-buttons{display:flex;gap:10px}.ext-guide-buttons button{min-height:44px}.ext-guide-buttons [data-guide-forward]{flex:1;background:var(--primary,#d93025);color:var(--on-primary,#fff);border-color:var(--primary,#d93025)}.ext-photo-summary-head{display:flex;justify-content:space-between;align-items:center;gap:12px}.ext-photo-summary-head h3{font-size:22px}.ext-photo-summary-head p{margin:6px 0}.ext-photo-extras{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0}.ext-photo-extras h3{flex-basis:100%}.ext-summary-extra{display:flex;align-items:center;gap:8px;padding:8px;border:1px solid #e4e7ec;border-radius:12px;margin:8px 0}.ext-summary-extra img{width:48px;height:48px;object-fit:cover;border-radius:8px}.ext-summary-extra span{flex:1;min-width:0;overflow-wrap:anywhere}.ext-summary-extra button{flex-shrink:0}.ext-summary-guide .ext-house{overflow:hidden}.ext-summary-guide .ext-model-scene{transform:scale(.8);margin:-10px}.ext-summary-guide .ext-view{min-height:104px}.ext-summary-guide .ext-view>button[data-view]{min-height:104px}
    @media(max-width:720px){.r-overlay.mobile-order-photos.ext-guiding .r-mobile-pager{display:none!important}.r-overlay.mobile-order-photos.ext-guiding .r-scroll{padding-bottom:8px!important}.r-overlay.mobile-order-photos .ext-order{margin:0}.r-overlay.mobile-order-photos .ext-pages{margin-top:0}.r-overlay.mobile-order-details.exteriors-active .r-group{margin-bottom:18px}.r-overlay.mobile-order-details.exteriors-active .ext-delivery-heading{margin-top:20px}.r-overlay.mobile-order-details.exteriors-active .ext-summary{font-size:14px}.r-overlay.mobile-order-final .ext-summary div{flex-wrap:wrap}.r-overlay.mobile-order-final .ext-summary strong{overflow-wrap:anywhere}.r-overlay.mobile-order-photos .ext-tool{min-height:44px}}
    .ext-order .ext-capture h3,.ext-order .ext-photo-summary-head h3{font-size:23px;line-height:1.2}.ext-angle-guide .ext-model{scale:.8}.ext-angle-guide strong{margin-top:0}.ext-angle-guide .ext-model-scene{height:116px}.ext-order .ext-guide-footer{padding-bottom:max(8px,env(safe-area-inset-bottom,0px))}html[data-native-app="android"] .ext-order .ext-guide-footer{padding-bottom:8px}
    @media(max-width:720px){.r-overlay.mobile-order-photos.ext-guiding .r-win{padding-bottom:0!important}}
    .ext-capture-heading{display:grid;grid-template-columns:minmax(0,1fr) 104px;gap:12px;margin:0;min-height:98px}.ext-capture-heading>div:first-child{min-width:0}.ext-capture-heading [data-guide-step]{display:block;margin-top:8px;font-size:12px;color:#667085}.ext-capture-heading .ext-angle-guide{position:static;width:104px;height:98px;box-shadow:none;background:color-mix(in srgb,var(--primary,#d93025) 4%,white);border:0;border-radius:16px}.ext-capture-heading .ext-model-scene{width:104px;height:98px}.ext-capture-heading .ext-model{scale:.7}.ext-camera{height:auto;min-height:0}.ext-camera video{position:absolute;inset:0}.ext-shutter-row{position:relative;justify-content:center;margin:0;padding:10px 0 6px}.ext-shutter{width:58px;height:58px}.ext-shutter-control{gap:5px}.ext-shutter-row [data-guide-retry-camera]{position:absolute;right:0;max-width:90px;font-size:11px}.ext-guide-footer{position:static;padding:6px 0 4px!important}.ext-guide-footer .ext-shutter{box-sizing:border-box}.ext-guide-footer .ext-shutter-control{padding:2px}.ext-guide-buttons{display:grid;grid-template-columns:minmax(0,.7fr) minmax(0,1.2fr) minmax(0,1.2fr);gap:8px}.ext-guide-buttons .ext-tool{padding:8px 4px;min-height:44px;font-size:12px;white-space:nowrap}.ext-angle-photos{position:absolute;bottom:10px;left:10px;right:10px;max-height:108px;margin:0}.ext-angle-photos:empty{display:none}.ext-angle-photos>div{flex-basis:96px}.ext-angle-photos img{width:96px;height:52px}.ext-angle-photos span{padding:3px;font-size:9px}.ext-angle-photos button{padding:4px}.ext-extra-drop{width:100%;min-height:170px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;border:2px dashed color-mix(in srgb,var(--primary,#d93025) 40%,white);border-radius:18px;background:color-mix(in srgb,var(--primary,#d93025) 3%,white);color:var(--primary-readable,var(--primary,#d93025));font:inherit;cursor:pointer}.ext-extra-drop>i{font-size:28px}.ext-extra-drop strong{font-size:18px}.ext-extra-drop span{font-size:14px;color:#667085}.ext-extra-drop:hover,.ext-extra-drop:focus-visible{background:color-mix(in srgb,var(--primary,#d93025) 8%,white);border-color:var(--primary,#d93025)}
    @media(max-width:720px){.r-overlay.mobile-order-photos.ext-guiding .r-scroll{display:flex;flex-direction:column;overflow:hidden!important;scrollbar-gutter:auto;padding-bottom:0!important}.r-overlay.mobile-order-photos.ext-guiding #rExteriorOrder{display:flex;flex-direction:column;flex:1;min-height:0;margin:0}.r-overlay.mobile-order-photos.ext-guiding .ext-pages,.r-overlay.mobile-order-photos.ext-guiding [data-guide-mount]{display:flex;flex-direction:column;flex:1;min-height:0}.r-overlay.mobile-order-photos.ext-guiding .ext-capture{display:grid;grid-template-rows:auto minmax(0,1fr) auto auto;gap:8px;flex:1;min-height:0}.r-overlay.mobile-order-photos.ext-guiding .r-form{gap:0;margin:0}.r-overlay.mobile-order-photos.ext-guiding .ext-progress{display:none}.r-overlay.mobile-order-photos.ext-guiding .ext-error{flex-shrink:0}.r-overlay.mobile-order-photos.ext-guiding .r-overview-details{padding-bottom:max(8px,env(safe-area-inset-bottom,0px))}html[data-native-app="android"] .r-overlay.mobile-order-photos.ext-guiding .r-overview-details{padding-bottom:8px}}
    .ext-photo-dock{position:absolute;bottom:12px;left:12px;right:12px;display:flex;gap:6px;align-items:center;min-width:0;z-index:2}.ext-upload-tile{flex:0 0 76px;width:76px;height:76px;border:1px dashed #ffffffa8;border-radius:12px;background:color-mix(in srgb,var(--primary,#d93025) 4%,#fffffff0);color:var(--primary-readable,var(--primary,#d93025));display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;font:inherit;cursor:pointer}.ext-upload-tile i{font-size:22px}.ext-upload-tile span{font-size:11px;font-weight:600}.ext-photo-dock .ext-angle-photos{position:static;display:flex;flex:1;min-width:0;gap:8px;overflow-x:auto;overflow-y:hidden;max-height:none;margin:0;padding:4px 4px 4px 8px;mask-image:linear-gradient(to right,transparent,#000 8px);scrollbar-width:none;overscroll-behavior-x:contain}.ext-photo-dock .ext-angle-photos::-webkit-scrollbar{display:none}:is(.ext-photo-dock,.ext-summary-tiles) .ext-photo-tile{position:relative;flex:0 0 76px;width:76px;height:76px;border-radius:12px;overflow:visible;background:#1d2939;border:2px solid transparent;box-sizing:border-box}:is(.ext-photo-dock,.ext-summary-tiles) .ext-photo-tile.primary{border-color:var(--primary,#d93025);box-shadow:0 0 0 1px color-mix(in srgb,var(--primary,#d93025) 55%,#101828)}:is(.ext-photo-dock,.ext-summary-tiles) .ext-photo-tile .ext-thumb-select{position:relative;width:100%;height:100%;border:0;padding:0;display:block;overflow:hidden;border-radius:9px;cursor:pointer;background:none}:is(.ext-photo-dock,.ext-summary-tiles) .ext-photo-tile img{display:block;width:100%;height:100%;object-fit:cover}:is(.ext-photo-dock,.ext-summary-tiles) .ext-photo-tile .ext-thumb-primary{position:absolute;bottom:0;left:0;right:0;display:block;padding:4px 0;background:color-mix(in srgb,var(--primary,#d93025) 35%,#101828e8);color:color-mix(in srgb,var(--primary,#d93025) 40%,white);font-size:10px;font-weight:700;text-align:center;line-height:1.2}:is(.ext-photo-dock,.ext-summary-tiles) .ext-photo-tile .ext-thumb-remove{position:absolute;right:3px;top:3px;width:24px;height:24px;min-height:24px;max-height:24px;padding:0;line-height:24px;border:0;border-radius:50%;background:#fff;color:#344054;font:inherit;font-size:18px;z-index:4;cursor:pointer;display:grid;place-items:center}:is(.ext-photo-dock,.ext-summary-tiles) .ext-photo-tile .ext-thumb-busy{position:absolute;inset:0;display:grid;place-items:center;background:#10182866;padding:0}.ext-thumb-busy i{display:block;width:20px;height:20px;border:2px solid #ffffff66;border-top-color:white;border-radius:50%;animation:extPhotoUploadSpin .75s linear infinite}:is(.ext-photo-dock,.ext-summary-tiles) .ext-photo-tile .ext-thumb-retry{position:absolute;left:4px;right:4px;top:27px;z-index:3;border-radius:6px;background:#fff;color:#8e2721;font-size:10px;padding:3px}:is(.ext-photo-dock,.ext-summary-tiles) .ext-photo-tile .ext-thumb-error{position:absolute;left:0;right:0;top:0;font-size:9px;color:#fff;background:#992b26;padding:3px;pointer-events:none}.ext-thumb-error:empty{display:none!important}.ext-capture-flight{position:fixed;pointer-events:none;z-index:100000;object-fit:cover;transform-origin:top left}.ext-camera [data-guide-retry-camera]{position:absolute;top:12px;left:12px;z-index:3}.ext-camera-status:not(:empty){bottom:108px}.ext-guide-footer .ext-guide-buttons{grid-template-columns:minmax(0,1fr) 82px minmax(0,1fr);align-items:center;gap:12px;padding:7px 0 0}.ext-guide-footer .ext-shutter-control{justify-self:center}.ext-guide-footer [data-guide-back],.ext-guide-footer [data-guide-forward]{align-self:center}.ext-summary-guide .ext-view>button.ext-remove{width:32px;height:32px;min-height:32px;max-height:32px;aspect-ratio:1;padding:0;justify-content:center;align-items:center;border-radius:50%}
    .ext-summary-group{margin:20px 0}.ext-summary-group h4{margin:0 0 10px;font-size:15px}.ext-summary-group h4 button{float:right;border:0;background:none;color:var(--primary,#d93025);font:inherit;font-size:13px;cursor:pointer}.ext-summary-tiles{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}.ext-summary-tiles .ext-photo-tile{width:100%;height:auto;aspect-ratio:1;min-width:0}.ext-summary-tiles .ext-thumb-remove{min-width:24px;max-width:24px}.ext-summary-empty{color:#667085;font-size:13px;margin:0}.ext-photo-toast{position:fixed;right:16px;bottom:calc(90px + env(safe-area-inset-bottom,0px));max-width:calc(100vw - 32px);box-sizing:border-box;background:color-mix(in srgb,var(--primary,#d93025) 30%,#101828);color:white;padding:14px 18px;border-radius:14px;box-shadow:0 6px 24px #0003;z-index:100001;font-size:14px;pointer-events:none}.ext-guide-footer .ext-guide-buttons{padding-top:3px}
    .ext-review-section{margin:0 0 20px}.ext-review-section>h3{margin:0 0 12px}.ext-review-section .ext-photo-grid{margin-bottom:12px}.ext-review-view{position:relative;overflow:hidden}.ext-review-view>img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}.ext-review-section .ext-review-view>.ext-caption{position:absolute;bottom:0;left:0;right:0;padding:6px;background:#ffffffe8;font-size:11px;text-align:center}
    @media(max-width:720px){.r-overlay.mobile-order-details .r-mobile-customer-heading{display:block;margin:0 0 8px;font-size:13px;color:#667085}.r-overlay.mobile-order-details .r-contact-card .r-mobile-customer-label{display:none}.r-overlay.mobile-order-details #rStepCustomer .r-group{margin:0;gap:6px}.r-overlay.mobile-order-details #rStepCustomer .r-step-body{padding-bottom:0;gap:8px}.r-overlay.mobile-order-details #rStepCustomer{margin-bottom:12px}.r-overlay.mobile-order-details #rTechNotes{margin-top:0}}
    .r-mobile-customer-heading{display:none}
    @keyframes extPhotoUploadSpin{to{transform:rotate(360deg)}}
    @media(max-width:720px){.r-overlay.mobile-order-photos.ext-guiding .ext-capture{grid-template-rows:auto minmax(0,1fr) auto}}
    .ext-capture-heading [data-rec-step]:empty,.ext-rec .ext-upload-tile[hidden],.ext-order .ext-rec-photos[hidden]{display:none}.ext-rec.is-mobile .ext-capture-heading{grid-template-columns:minmax(0,1fr);min-height:0;padding:12px 2px 6px}.ext-rec.is-mobile .ext-capture-heading h3{margin:0}.ext-order .ext-rec .ext-rec-photos{margin:0 auto;padding:2px 10px;min-height:32px;font-size:12px}
    .ext-capture:not(.ext-rec) .ext-capture-heading{position:relative;grid-template-columns:minmax(0,1fr);min-height:0;padding:10px 2px 4px}.ext-capture:not(.ext-rec) .ext-capture-heading h3{margin:0}.ext-guide-step-row{display:flex;align-items:center;gap:8px;margin-top:6px;min-width:0}.ext-capture-heading .ext-guide-step-row [data-guide-step]{margin-top:0}.ext-example-tip{display:inline-flex;align-items:center;gap:5px;border:0;border-radius:999px;background:color-mix(in srgb,var(--primary,#d93025) 8%,white);color:var(--primary-readable,var(--primary,#d93025));font:inherit;font-size:12px;font-weight:600;padding:3px 9px;min-height:26px;cursor:pointer}.ext-example-tip[aria-expanded=true]{background:color-mix(in srgb,var(--primary,#d93025) 16%,white)}.ext-example-pop{position:absolute;top:calc(100% + 4px);left:0;z-index:8;width:min(280px,100%);box-sizing:border-box;padding:8px;border:1px solid rgba(15,23,42,.12);border-radius:14px;background:#fff;box-shadow:0 14px 36px rgba(15,23,42,.22)}.ext-example-pop[hidden]{display:none}.ext-example-pop img{display:block;width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:9px;background:#f2f4f7}.ext-example-pop span{display:block;margin-top:6px;font-size:12px;font-weight:600;color:#344054}
    .ext-video-record{margin:12px 0 4px}.ext-mobile-total{margin-top:12px}.ext-mobile-total .total{display:flex;justify-content:space-between;align-items:center;font-size:16px}.ext-mobile-total+.ext-order-blocker{margin-top:10px}
    .ext-desk-title p .ext-desk-sample{margin-left:2px;vertical-align:baseline}.ext-desk-infopop.is-sample{padding:12px}.ext-sample-card h4{margin:0 0 10px;font-size:14px;color:#101828}.ext-sample-card .ext-sample-more{margin-top:12px}.ext-sample-card video{display:block;width:100%;aspect-ratio:16/9;border-radius:10px;background:#101828}.ext-sample-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}.ext-sample-grid a{display:block;color:#475467;text-decoration:none;font-size:11px;text-align:center}.ext-sample-grid img{display:block;width:100%;aspect-ratio:1;object-fit:cover;border-radius:8px;background:#f2f4f7;margin-bottom:3px}.ext-sample-grid a:hover img,.ext-sample-grid a:focus-visible img{outline:2px solid var(--primary,#d93025);outline-offset:1px}
    .ext-intro-sample{position:relative;flex:none}.ext-intro-sample-pop{position:absolute;left:0;right:0;top:calc(100% + 6px);z-index:8;box-sizing:border-box;max-width:420px;display:flex;flex-direction:column;overflow:hidden;border:1px solid rgba(15,23,42,.12);border-radius:14px;background:#fff;box-shadow:0 1px 2px rgba(16,24,40,.06),0 6px 16px rgba(16,24,40,.1)}.ext-intro-sample-pop.is-above{top:auto;bottom:calc(100% + 8px);box-shadow:0 -1px 2px rgba(16,24,40,.05),0 -6px 16px rgba(16,24,40,.09)}.ext-intro-sample-pop[hidden]{display:none}.ext-intro-sample-head{flex:none;display:flex;align-items:center;gap:8px;padding:8px 8px 8px 12px}.ext-intro-sample-head h4{flex:1;min-width:0;margin:0;font-size:14px;color:#101828}.ext-intro-sample-body{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;padding:0 12px 12px}.ext-intro-sample-close{flex:none;display:flex;align-items:center;justify-content:center;width:30px;height:30px;padding:0;border:0;border-radius:50%;background:#f2f4f7;color:#344054;font-size:15px;cursor:pointer}.ext-sample-grid [data-sample-zoom]{display:block;min-width:0;border:0;padding:0;background:none;color:#475467;font:inherit;font-size:11px;text-align:center;cursor:zoom-in}.ext-sample-grid [data-sample-zoom][aria-pressed=true]{grid-column:1/-1;cursor:zoom-out}.ext-sample-grid [data-sample-zoom][aria-pressed=true] img{aspect-ratio:auto 4/3;height:auto}.ext-sample-card.is-zoomed [data-sample-zoom]:not([aria-pressed=true]),.ext-sample-card.is-zoomed .ext-sample-more{display:none}
    @media(prefers-reduced-motion:reduce){.ext-thumb-busy i{animation-duration:1.5s}}
    @media(prefers-reduced-motion:reduce){.ext-model,.ext-guide-progress span{transition:none}}
  `);
  // Keep the guide DOM (especially the video) alive across upload/status renders.
  injectCSS('exterior-camera-controls',`
    .ext-camera-controls{animation:extCameraControlsIn .24s ease-out;position:absolute;bottom:10px;left:12px;right:12px;z-index:3;display:flex;align-items:center;gap:10px;color:white;background:#101828a8;border-radius:24px;padding:5px 10px}.ext-camera-controls[hidden],.ext-camera-controls [hidden]{display:none!important}.ext-camera-controls button{border:0;border-radius:50%;background:transparent;color:inherit;min-width:38px;min-height:38px;padding:4px;font:inherit;font-size:13px;cursor:pointer}.ext-camera-controls button:disabled{opacity:.4}.ext-camera-controls [data-camera-switch]{font-size:20px;flex:none}.ext-camera-zoom{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}.ext-camera-controls [data-zoom-presets]{display:flex;justify-content:space-evenly;overflow-x:auto}.ext-camera-controls [aria-pressed=true]{background:var(--primary,#d93025);color:var(--on-primary,#fff)}.ext-camera-controls input{width:100%;margin:0;height:18px;accent-color:var(--primary,#d93025)}.ext-camera-controls output{min-width:32px;font-size:12px;text-align:right}.ext-camera.has-camera-controls{touch-action:none}.ext-camera.has-camera-controls .ext-photo-dock{bottom:calc(20px + var(--camera-controls-height,68px));touch-action:pan-x}.ext-camera.has-camera-controls .ext-camera-status{bottom:180px}
  `);
  injectCSS('exterior-camera-controls-motion',`@keyframes extCameraControlsIn{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:translateY(0)}}@media(prefers-reduced-motion:reduce){.ext-camera-controls{animation:none}}`);
  let guideNode=null, guideIndex=0, photoSummary=false, cameraStream=null, nativeCameraCleanup=null, cameraEpoch=0, cameraStarting=false, cameraFallback=false, cameraNeedsUpdate=false, cameraMessage='', capturing=false;
  // Orbital video is the default capture; the eight guided photos are the fallback.
  let captureMode='video', videoStage='intro', photoIntroSeen=false, photosFromVideo=false, recNode=null, filmLayer=null, filmFullscreen=null;
  let recorder=null, recTake=null, recElapsed=0, recResumedAt=0, recTimer=null, wakeLock=null, videoPreview=null, photoViewer=null;
  const VIDEO_MAX_BYTES=120*1024*1024, SEGMENT_MAX_MS=150000, VIDEO_BITRATE=5000000;
  const VIDEO_TYPES='video/mp4,video/quicktime,video/webm', IMAGE_TYPES='image/jpeg,image/png,image/webp';
  // Sample footage from real Full Exterior orders (FM-530): eight angles of one house and one walkaround video.
  const SAMPLE_BASE=(()=>{try{return new URL('../../../../portal/samples/full-exterior/',document.currentScript?.src||location.href).href;}catch{return '/portal/samples/full-exterior/';}})();
  const SAMPLE_V='?v=20261118', sampleImage=view=>SAMPLE_BASE+view+'.jpg'+SAMPLE_V, SAMPLE_VIDEO=SAMPLE_BASE+'walkaround.mp4'+SAMPLE_V, SAMPLE_POSTER=SAMPLE_BASE+'walkaround-poster.jpg'+SAMPLE_V, SAMPLE_OTHER_ANGLES=4;
  function videoPoster(){
    const value=getComputedStyle(root||document.documentElement).getPropertyValue('--primary').trim();
    const color=value && CSS.supports('color',value) && !value.includes('var(') ? value : '#d93025';
    return 'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#1d2939"/><path d="M38 31v34l28-17z" fill="'+esc(color)+'"/></svg>');
  }
  const isVideoKey=key=>key.includes(':video-');
  const isVideoFile=file=>/^video\//.test(file.type||'')||/\.(mp4|m4v|mov|webm)$/i.test(file.name||'');
  const orbitVideos=index=>[...files].filter(([k])=>k.startsWith(index+':video-'));
  const anyVideo=()=>[...files.keys()].some(isVideoKey);
  // Every structure has a walkaround (uploaded or on its way), so the eight photos are optional.
  const videoCovers=()=>!!ctx?.count&&Array.from({length:ctx.count},(_,i)=>orbitVideos(i).some(([,f])=>!f.error)).every(Boolean);
  const cameraStage=()=>captureMode==='video'?videoStage==='record':photoIntroSeen;
  const cameraNode=()=>captureMode==='video'?recNode:guideNode;
  const updateCapture=()=>captureMode==='video'?updateRecorder():updateGuide();
  const clock=ms=>{const total=Math.max(0,Math.round(ms/1000));return Math.floor(total/60)+':'+String(total%60).padStart(2,'0');};
  const guideKey=()=>Math.floor(guideIndex/8)+':'+views[guideIndex%8];
  const anglePhotos=key=>[...files].filter(([k,f])=>k===key||f.angleKey===key);
  // Every angle already has a photo (Add photos from the review, FM-569): forward goes back to the review, not on to the next angle.
  const everyAngleTaken=()=>!!ctx?.count&&Array.from({length:ctx.count*8},(_,i)=>anglePhotos(Math.floor(i/8)+':'+views[i%8]).some(([,f])=>!f.error)).every(Boolean);
  let cameraFacing='environment',cameraDevices=[],cameraZoom=null,zoomPending=null,zoomApplying=false;
  const mobileCamera=()=>/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)||window.matchMedia?.('(pointer:coarse)').matches;
  const zoomLabel=value=>Number(value.toFixed(1))+'x';
  function updateCameraControls(node){
    if(!node)return;
    let bar=node.querySelector('.ext-camera-controls');
    if(!bar){
      bar=document.createElement('div');bar.className='ext-camera-controls';
      bar.innerHTML='<button type="button" data-camera-switch aria-label="' + (globalThis.PlatformLanguage?.htmlText("firstmeasure","switch_camera","Switch camera") ?? "Switch camera") + '"><i class="fas fa-camera-rotate" aria-hidden="true"></i></button><div class="ext-camera-zoom"><div data-zoom-presets></div><input type="range" data-camera-zoom aria-label="' + (globalThis.PlatformLanguage?.htmlText("firstmeasure","camera_zoom","Camera zoom") ?? "Camera zoom") + '"></div><output data-camera-zoom-value aria-live="off"></output>';
      node.querySelector('.ext-camera').append(bar);
      bar.querySelector('[data-camera-switch]').onclick=switchCamera;
      bar.querySelector('[data-camera-zoom]').oninput=e=>setCameraZoom(Number(e.target.value));
      bar.querySelector('[data-zoom-presets]').onclick=e=>{const b=e.target.closest('[data-zoom]');if(b)setCameraZoom(Number(b.dataset.zoom));};
      const surface=node.querySelector('.ext-camera');let pinch=null;
      const distance=e=>Math.hypot(e.touches[0].clientX-e.touches[1].clientX,e.touches[0].clientY-e.touches[1].clientY);
      surface.addEventListener('touchstart',e=>{if(mobileCamera()&&cameraZoom&&e.touches.length===2&&!e.target.closest('button,input,.ext-photo-dock')){pinch={distance:distance(e),zoom:cameraZoom.value};e.preventDefault();}},{passive:false});
      surface.addEventListener('touchmove',e=>{if(pinch&&cameraZoom&&e.touches.length===2){e.preventDefault();setCameraZoom(pinch.zoom*distance(e)/Math.max(1,pinch.distance));}},{passive:false});
      for(const type of ['touchend','touchcancel'])surface.addEventListener(type,e=>{if(e.touches.length<2)pinch=null;});
    }
    let phone;try{phone=window.top.PhoneFeatures||window.PhoneFeatures;}catch{phone=window.PhoneFeatures;}
    if(phone?.info?.()?.environment==='development'&&phone.info().capabilities?.includes('physicalCameraZoom')&&!bar.querySelector('[data-camera-diagnostics]')){
      const details=document.createElement('button');details.type='button';details.dataset.cameraDiagnostics='';details.setAttribute('aria-label',(globalThis.PlatformLanguage?.text("firstmeasure","ext_97cdf353d9de69","Share camera diagnostics") ?? "Share camera diagnostics"));details.title=(globalThis.PlatformLanguage?.text("firstmeasure","ext_97cdf353d9de69","Share camera diagnostics") ?? "Share camera diagnostics");details.innerHTML='<i class="fas fa-circle-info" aria-hidden="true"></i>';
      details.onclick=async()=>{try{await phone.share({title:(globalThis.PlatformLanguage?.text("firstmeasure","m_d42e44d94cf26d","FirstMate camera diagnostics") ?? "FirstMate camera diagnostics"),text:JSON.stringify(await phone.camera.diagnostics(),null,2)});}catch{cameraMessage=(globalThis.PlatformLanguage?.text("firstmeasure","ext_7a70fe7e1b8507","Camera diagnostics could not be shared.") ?? "Camera diagnostics could not be shared.");updateCapture();}};bar.append(details);
    }
    bar.hidden=!mobileCamera();
    node.querySelector('.ext-camera').classList.toggle('has-camera-controls',!bar.hidden);
    const flip=bar.querySelector('[data-camera-switch]');flip.disabled=!cameraStream||cameraStarting||recording()||cameraDevices.length<2;
    flip.title=recording()?(globalThis.PlatformLanguage?.text("firstmeasure","ext_eaa92b29e7d508","Stop recording to switch cameras") ?? "Stop recording to switch cameras"):(globalThis.PlatformLanguage?.text("firstmeasure","ext_43f019ea133423","Switch camera") ?? "Switch camera");
    const group=bar.querySelector('.ext-camera-zoom'),output=bar.querySelector('output');group.hidden=false;output.hidden=false;
    {
      const {min,max,step,value}=cameraZoom||{min:1,max:3,step:.1,value:1},input=bar.querySelector('input');input.disabled=!cameraStream||!cameraZoom;input.min=min;input.max=max;input.step=step;input.value=value;
      output.textContent=zoomLabel(value);
      const presets=[min,max,...[.5,1,2,3,5,10,20].filter(v=>v>=min&&v<=max)].filter((v,i,all)=>all.findIndex(other=>zoomLabel(other)===zoomLabel(v))===i).sort((a,b)=>a-b);
      const host=bar.querySelector('[data-zoom-presets]'),key=presets.join(',');
      if(host.dataset.range!==key){host.dataset.range=key;host.innerHTML=presets.map(v=>'<button type="button" data-zoom="'+v+'" aria-label="Zoom '+zoomLabel(v)+'">'+zoomLabel(v)+'</button>').join('');}
      for(const b of host.children){b.disabled=!cameraStream||!cameraZoom;b.setAttribute('aria-pressed',String(Math.abs(Number(b.dataset.zoom)-value)<step/2+.001));}
      group.setAttribute('aria-label',cameraZoom?.digital?(globalThis.PlatformLanguage?.text("firstmeasure","ext_bb0783864ee081","Digital camera zoom") ?? "Digital camera zoom"):(globalThis.PlatformLanguage?.text("firstmeasure","ext_a3a35b570535e1","Camera zoom") ?? "Camera zoom"));
      const surface=node.querySelector('.ext-camera');surface.style.setProperty('--camera-controls-height',bar.offsetHeight+'px');
      const preview=surface.querySelector('video');if(preview)preview.style.transform=cameraZoom?.digital?'scale('+value+')':'';
    }
  }
  async function setCameraZoom(value){
    if(!cameraZoom||!cameraStream)return;
    const {min,max,step}=cameraZoom;
    cameraZoom.value=Math.max(min,Math.min(max,min+Math.round((value-min)/step)*step));zoomPending=cameraZoom.value;updateCameraControls(cameraNode());
    if(cameraZoom.digital){zoomPending=null;return;}
    if(zoomApplying)return;zoomApplying=true;
    try{while(zoomPending!==null&&cameraStream&&cameraZoom){
      const desired=zoomPending,track=cameraStream.getVideoTracks()[0];zoomPending=null;
      try{await track.applyConstraints({advanced:[{zoom:desired}]});}
      catch{if(track===cameraStream?.getVideoTracks()[0]){cameraZoom.value=track.getSettings?.().zoom??min;zoomPending=null;cameraMessage=(globalThis.PlatformLanguage?.text("firstmeasure","ext_e0eadf1224c32d","This camera could not change zoom.") ?? "This camera could not change zoom.");updateCapture();}}
    }}finally{zoomApplying=false;updateCameraControls(cameraNode());}
  }
  async function configureCameraControls(stream){
    if(stream.native){cameraZoom={...stream.native.zoom,step:.01};cameraDevices=stream.native.canSwitch?[{},{}]:[{}];updateCameraControls(cameraNode());return;}
    const track=stream.getVideoTracks()[0],caps=track.getCapabilities?.()||{},settings=track.getSettings?.()||{};
    cameraFacing=settings.facingMode||cameraFacing;
    cameraZoom=caps.zoom&&Number.isFinite(caps.zoom.min)&&caps.zoom.max>caps.zoom.min?{min:caps.zoom.min,max:caps.zoom.max,step:caps.zoom.step||.1,value:settings.zoom??caps.zoom.min}:mobileCamera()?{min:1,max:3,step:.1,value:1,digital:true}:null;
    updateCameraControls(cameraNode());
    try{const devices=await navigator.mediaDevices.enumerateDevices();if(stream===cameraStream){cameraDevices=devices.filter(d=>d.kind==='videoinput');updateCameraControls(cameraNode());}}catch{if(stream===cameraStream){cameraDevices=[];updateCameraControls(cameraNode());}}
  }
  async function switchCamera(){
    if(!mobileCamera()||cameraStarting||recording()||cameraDevices.length<2)return;
    const previous=cameraFacing;stopCamera();cameraFacing=previous==='environment'?'user':'environment';cameraFallback=false;
    await startCamera(true);
    if(cameraFallback&&cameraNode()?.isConnected&&page===1&&!workspaceSuspended){cameraFacing=previous;cameraFallback=false;await startCamera();}
  }
  function stopCamera(){stopRecording();nativeCameraCleanup?.();cameraEpoch++;cameraStarting=false;cameraStream?.getTracks().forEach(track=>track.stop());cameraStream=null;cameraZoom=null;zoomPending=null;for(const node of [guideNode,recNode])if(node?.querySelector('video'))node.querySelector('video').srcObject=null;}
  function resetGuide(){photoToast?.remove();if(photoToastTimer)clearTimeout(photoToastTimer);closeVideoPreview();stopCamera();guideNode?.remove();guideNode=null;recNode?.remove();recNode=null;closePhoneFilm();guideIndex=0;photoSummary=false;cameraMessage='';cameraFallback=false;cameraNeedsUpdate=false;captureMode='video';videoStage='intro';photoIntroSeen=false;}
  function houseModel(){return `<div class="ext-model-scene" role="img" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_e4b02dd6cf2314","House angle guide") ?? "House angle guide")}"><div class="ext-model"><div class="ext-ground"></div><div class="ext-wall front"><i></i><b></b><i></i></div><div class="ext-wall back"><i></i><i></i></div><div class="ext-wall left"><i></i><i></i></div><div class="ext-wall right"><i></i><i></i></div><div class="ext-gable front"></div><div class="ext-gable back"></div><div class="ext-roof left"></div><div class="ext-roof right"></div><div class="ext-path">${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_76f61845dd2aea","STREET") ?? "STREET")}</div></div></div>`;}
  function nativeBounds(surface){
    let box=surface.getBoundingClientRect(),x=box.x,y=box.y,owner=window;
    while(owner!==owner.top){const frame=owner.frameElement;if(!frame)break;const outer=frame.getBoundingClientRect();x+=outer.x;y+=outer.y;owner=owner.parent;}
    return {x,y,width:box.width,height:box.height,viewportWidth:owner.innerWidth};
  }
  async function openNativeCamera(api,mode){
    api=api.session();
    const surface=cameraNode().querySelector('.ext-camera'),restores=[];
    // Keep the page opaque everywhere except the native preview rectangle.
    // Transparent ancestors alone expose sibling apps underneath the project.
    const layers=[],hidden=new Map();
    let node=surface,owner=window;
    while(node){
      const ref=node,old=ref.style.getPropertyValue('background'),priority=ref.style.getPropertyPriority('background');
      restores.push(()=>old?ref.style.setProperty('background',old,priority):ref.style.removeProperty('background'));
      layers.push({node:ref,owner});
      if(node.parentElement)node=node.parentElement;
      else if(owner!==owner.top){node=owner.frameElement;owner=owner.parent;}else break;
    }
    const paint=()=>{
      let box=surface.getBoundingClientRect(),owner=window;
      for(const layer of layers){
        while(owner!==layer.owner){const b=owner.frameElement.getBoundingClientRect();box={left:box.left+b.left,top:box.top+b.top,right:box.right+b.left,bottom:box.bottom+b.top};owner=owner.parent;}
        const el=layer.node,b=el.getBoundingClientRect();
        if(el===surface)el.style.setProperty('background','transparent','important');
        else {
          const x=Math.max(0,box.left-b.left),y=Math.max(0,box.top-b.top),right=Math.max(0,box.right-b.left),bottom=Math.max(0,box.bottom-b.top);
          el.style.setProperty('background',`linear-gradient(white,white) left top / 100% ${y}px no-repeat,linear-gradient(white,white) left ${bottom}px / 100% 100% no-repeat,linear-gradient(white,white) left top / ${x}px 100% no-repeat,linear-gradient(white,white) ${right}px top / 100% 100% no-repeat transparent`,'important');
        }
        for(const sibling of el.parentElement?.children||[]){
          if(sibling===el||['STYLE','SCRIPT','LINK','HEAD'].includes(sibling.tagName))continue;
          const r=sibling.getBoundingClientRect();
          if(r.width&&r.height&&r.left<box.right&&r.right>box.left&&r.top<box.bottom&&r.bottom>box.top){
            if(!hidden.has(sibling))hidden.set(sibling,['visibility','opacity'].map(key=>[key,sibling.style.getPropertyValue(key),sibling.style.getPropertyPriority(key)]));
            sibling.style.setProperty('visibility','hidden','important');sibling.style.setProperty('opacity','0','important');
          }
        }
      }
    };
    const preview=surface.querySelector('video'),oldVisibility=preview.style.visibility;preview.style.visibility='hidden';
    let closed=false,observer;
    const release=()=>{if(closed)return;closed=true;if(nativeCameraCleanup===release)nativeCameraCleanup=null;observer?.disconnect();window.removeEventListener('resize',resize);window.removeEventListener('scroll',resize,true);preview.style.visibility=oldVisibility;restores.reverse().forEach(fn=>fn());for(const [el,properties] of hidden)for(const [key,value,priority] of properties)value?el.style.setProperty(key,value,priority):el.style.removeProperty(key);void api.close().catch(()=>{});};
    const resize=()=>{if(!closed&&surface.isConnected){paint();void api.bounds(nativeBounds(surface)).catch(()=>{});}};
    nativeCameraCleanup=release;paint();
    try{
      const info=await api.open({mode,facing:cameraFacing,bounds:nativeBounds(surface)});
      observer=new ResizeObserver(resize);observer.observe(surface);window.addEventListener('resize',resize);window.addEventListener('scroll',resize,true);
      const track={stop:release,getSettings:()=>({zoom:info.value,facingMode:cameraFacing}),applyConstraints:async c=>{const state=await api.zoom(c.advanced[0].zoom);Object.assign(info,state);if(cameraStream?.native?.api===api){Object.assign(cameraStream.native.zoom,{min:info.min,max:info.max,value:info.value});if(cameraZoom)Object.assign(cameraZoom,cameraStream.native.zoom);cameraMessage=state.warning||'';}}};
      return {native:{api,zoom:{min:info.min,max:info.max,value:info.value},canSwitch:info.canSwitch},getTracks:()=>[track],getVideoTracks:()=>[track]};
    }catch(error){release();throw error;}
  }
  async function captureNativePhoto(key){
    if(capturing||files.size>=100)return;
    const epoch=generation,api=cameraStream.native.api;capturing=true;
    try{const capture=await api.photo(),file=await api.file(capture);if(epoch===generation)await upload(file,key,true);}
    catch(e){cameraMessage=(globalThis.PlatformLanguage?.text("firstmeasure","ext_412f498a96cdba","Photo could not be captured. Please try again.") ?? "Photo could not be captured. Please try again.");updateCapture();}
    finally{capturing=false;}
  }
  class NativeRecorder {
    constructor(stream){this.api=stream.native.api;this.state='inactive';this.mimeType='video/mp4';}
    start(){
      this.state='recording';
      this.api.record().then(capture=>{this.captureDuration=capture.duration;return this.api.file(capture);}).then(file=>{cameraMessage='';this.ondataavailable?.({data:file});}).catch(()=>{cameraMessage=(globalThis.PlatformLanguage?.text("firstmeasure","ext_d2debb79a7c303","Recording could not be saved. Please try again.") ?? "Recording could not be saved. Please try again.");}).finally(()=>{this.state='inactive';this.onstop?.();});
    }
    stop(){if(this.state==='inactive'||this.stopping)return;this.stopping=true;this.state='stopping';cameraMessage=(globalThis.PlatformLanguage?.text("firstmeasure","ext_35fd0238b55b3d","Saving segment…") ?? "Saving segment…");updateCapture();void this.api.stopRecording().catch(()=>{});}
    pause(){this.state='paused';void this.api.pause(true).catch(()=>{});}
    resume(){this.state='recording';void this.api.pause(false).catch(()=>{});}
  }
  async function startCamera(switching=false){
    if(cameraStream||cameraStarting||cameraFallback||photoSummary||page!==1||!(ctx?.mobileOrder||deskRecording())||!cameraStage())return;
    const video=captureMode==='video',noun=video?'videos':'photos';
    cameraStarting=true;cameraMessage=(globalThis.PlatformLanguage?.text("firstmeasure","ext_cf13458f003dfc","Opening camera…") ?? "Opening camera…");const epoch=++cameraEpoch;updateCapture();
    try{
      // Known legacy hosts retain the update hint; unknown capability state must
      // not delay the browser's own camera permission request.
      let phone=window.PhoneFeatures;
      try{phone=window.top.PhoneFeatures||phone;}catch{}
      const native=phone?.isNative?.(),info=native?phone.info?.():null;
      // Permission should open immediately. A child-frame bridge reply can never
      // arrive on Android (native messages are main-frame only), so do not await it.
      if(epoch!==cameraEpoch||page!==1||photoSummary||workspaceSuspended)return;
      cameraNeedsUpdate=!!(native&&info?.platform==='android'&&info?.capabilities&&!info.capabilities.includes('liveCamera'));
      if(cameraNeedsUpdate){cameraFallback=true;cameraMessage=`Update FirstMate from Settings → App download for the live camera. You can still take or upload ${noun} below.`;return;}
      if(info?.capabilities?.includes('nativeCameraZoom')&&phone.camera){
        const stream=await openNativeCamera(phone.camera,video?'video':'photo');
        if(epoch!==cameraEpoch||page!==1||workspaceSuspended||!cameraStage()){stream.getTracks().forEach(t=>t.stop());return;}
        cameraStream=stream;cameraFallback=false;cameraMessage='';await configureCameraControls(stream);return;
      }
      if(!navigator.mediaDevices?.getUserMedia||(video&&typeof MediaRecorder!=='function')){cameraFallback=true;cameraMessage=(globalThis.PlatformLanguage?.text("firstmeasure","ext_f662ce48780d0c","Live camera is unavailable here. Use the camera button or Upload below.") ?? "Live camera is unavailable here. Use the camera button or Upload below.");return;}
      const stream=await navigator.mediaDevices.getUserMedia({video:video?{facingMode:switching?{exact:cameraFacing}:{ideal:cameraFacing},width:{ideal:1920},height:{ideal:1080},frameRate:{ideal:30}}:{facingMode:switching?{exact:cameraFacing}:{ideal:cameraFacing},width:{ideal:2560},height:{ideal:1920}},audio:false});
      if(epoch!==cameraEpoch||page!==1||photoSummary||workspaceSuspended||!cameraStage()||video!==(captureMode==='video')){stream.getTracks().forEach(track=>track.stop());return;}
      if(document.hidden){stream.getTracks().forEach(track=>track.stop());return;}
      cameraStream=stream;cameraFallback=false;cameraMessage='';const preview=cameraNode()?.querySelector('video');if(preview){preview.srcObject=stream;await preview.play();}if(epoch===cameraEpoch)void configureCameraControls(stream);
    }catch(e){if(epoch!==cameraEpoch)return;stopCamera();cameraFallback=true;cameraMessage=e.name==='NotAllowedError'?`Camera access is off. Allow it in device settings, or upload your ${noun}.`:video?(globalThis.PlatformLanguage?.text("firstmeasure","ext_0748faa1268982","Camera unavailable. You can still upload a video of the house.") ?? "Camera unavailable. You can still upload a video of the house."):(globalThis.PlatformLanguage?.text("firstmeasure","ext_5414e89a1bc03f","Camera unavailable. You can still upload photos for every angle.") ?? "Camera unavailable. You can still upload photos for every angle.");}
    finally{if(epoch===cameraEpoch)cameraStarting=false;updateCapture();}
  }
  function pickGuided(key,camera=false){
    // Angle slots take photos only; additional uploads take photos and videos.
    const epoch=generation,input=document.createElement('input');input.type='file';input.accept=key?IMAGE_TYPES:IMAGE_TYPES+','+VIDEO_TYPES;input.multiple=!camera;if(camera)input.setAttribute('capture','environment');input.hidden=true;document.body.append(input);
    input.onchange=()=>{const chosen=Array.from(input.files||[]);input.remove();if(epoch!==generation||!active())return;for(const file of chosen)void upload(file,key||structure+':additional-'+crypto.randomUUID(),true);};input.oncancel=()=>input.remove();input.click();
  }
  let captureSequence=0;
  const photoTiles=new WeakMap();
  const reduceCaptureMotion=()=>window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  function placeGuidedEntry(key,entry){const old=files.get(key);if(old){old.angleKey=key;files.set(key.split(':')[0]+':additional-'+crypto.randomUUID(),old);}files.set(key,entry);}
  function animateCapture(entry){
    const tile=photoTiles.get(entry),camera=guideNode?.querySelector('.ext-camera');if(!tile||!camera||!guideNode.isConnected)return;
    const strip=guideNode.querySelector('.ext-angle-photos');strip.scrollLeft=strip.scrollWidth;
    if(reduceCaptureMotion())return;
    const from=camera.getBoundingClientRect(),to=tile.getBoundingClientRect(),fly=document.createElement('img');fly.src=referenceThumbnail(entry);fly.className='ext-capture-flight';fly.setAttribute('aria-hidden','true');Object.assign(fly.style,{left:from.left+'px',top:from.top+'px',width:from.width+'px',height:from.height+'px'});document.body.append(fly);
    const animation=fly.animate([{transform:'translate(0,0) scale(1)',opacity:.95,borderRadius:'22px'},{transform:`translate(${to.x-from.x}px,${to.y-from.y}px) scale(${to.width/from.width},${to.height/from.height})`,opacity:.6,borderRadius:'12px'}],{duration:420,easing:'cubic-bezier(.2,.75,.25,1)'});animation.onfinish=animation.oncancel=()=>fly.remove();
    tile.animate([{opacity:.2,transform:'scale(.85)'},{opacity:1,transform:'scale(1)'}],{duration:300,delay:180,easing:'ease-out'});
    guideNode.querySelector('[data-guide-capture]').animate([{transform:'scale(.88)'},{transform:'scale(1)'}],{duration:200});
  }
  function captureGuided(){
    if(capturing)return;const key=guideKey(),epoch=generation;
    if(!cameraStream){if(cameraFallback)pickGuided(key,true);else void startCamera();return;}
    if(cameraStream.native){void captureNativePhoto(key);return;}
    const video=guideNode.querySelector('video');if(!video.videoWidth)return;
    if(files.size>=100){error=(globalThis.PlatformLanguage?.text("firstmeasure","ext_65b044714a33c6","You can upload up to 100 photos per order.") ?? "You can upload up to 100 photos per order.");render();return;}
    capturing=true;
    try{
      const canvas=document.createElement('canvas'),scale=Math.min(1,2560/video.videoWidth);canvas.width=Math.round(video.videoWidth*scale);canvas.height=Math.round(video.videoHeight*scale);drawCameraFrame(canvas,video);
      const thumb=document.createElement('canvas');thumb.width=192;thumb.height=Math.max(1,Math.round(192*canvas.height/canvas.width));thumb.getContext('2d').drawImage(canvas,0,0,thumb.width,thumb.height);
      const entry={name:`${key.replace(':','-')}-${Date.now()}.jpg`,thumbnail:thumb.toDataURL('image/jpeg',.8),encoding:true,sequence:++captureSequence,uploaded_at:new Date().toISOString()};
      placeGuidedEntry(key,entry);error='';render();animateCapture(entry);
      canvas.toBlob(blob=>{
        if(epoch!==generation||![...files.values()].includes(entry))return;
        entry.encoding=false;
        if(!blob){entry.error=(globalThis.PlatformLanguage?.text("firstmeasure","ext_8c541d052647e6","Could not process photo. Please retake.") ?? "Could not process photo. Please retake.");render();return;}
        entry.file=new File([blob],entry.name,{type:'image/jpeg'});entry.url=URL.createObjectURL(blob);void send(entry);
      },'image/jpeg',.9);
    }catch(e){error=(globalThis.PlatformLanguage?.text("firstmeasure","ext_67731319e91d6d","Could not take this photo. Please try again.") ?? "Could not take this photo. Please try again.");render();}
    finally{capturing=false;updateGuide();}
  }
  function visitGuide(index){captureMode='photos';photoIntroSeen=true;const previous=guideIndex;guideIndex=Math.max(0,Math.min(ctx.count*8-1,index));structure=Math.floor(guideIndex/8);photoSummary=false;render();if(previous!==guideIndex&&!reduceCaptureMotion()){const direction=guideIndex>previous?1:-1;guideNode?.querySelector('.ext-capture-heading>div')?.animate([{opacity:.2,transform:`translateX(${direction*18}px)`},{opacity:1,transform:'translateX(0)'}],{duration:300,easing:'ease-out'});guideNode?.querySelector('.ext-photo-dock')?.animate([{opacity:0,transform:`translateX(${direction*14}px)`},{opacity:1,transform:'translateX(0)'}],{duration:280,easing:'ease-out'});}void startCamera();}
  function finishGuide(){photoSummary=true;stopCamera();render();root?.closest('.r-scroll')?.scrollTo?.({top:0});}
  function removeGuided(key){const f=files.get(key);if(!f)return;files.delete(key);if(f.url)URL.revokeObjectURL(f.url);const remaining=anglePhotos(key);if(remaining.length){const [other,entry]=remaining.at(-1);files.delete(other);delete entry.angleKey;files.set(key,entry);}render();}
  function mountGuide(){
    if(!guideNode){
      guideNode=document.createElement('section');guideNode.className='ext-capture';
      guideNode.innerHTML=`<header class="ext-capture-heading"><div><h3 data-guide-title></h3><span class="ext-guide-step-row"><span data-guide-step></span><button type="button" class="ext-example-tip" data-guide-example aria-expanded="false" aria-controls="extExamplePop"><i class="fas fa-circle-info" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_example_photo","Example") ?? "Example")}</span></button></span></div><div class="ext-example-pop" id="extExamplePop" data-guide-example-pop role="tooltip" hidden><img alt="" decoding="async"><span data-guide-example-caption></span></div></header><div class="ext-camera"><video autoplay muted playsinline aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_8247c56c226358","Live rear camera preview") ?? "Live rear camera preview")}"></video><div class="ext-camera-idle"><i class="fas fa-camera" aria-hidden="true"></i></div><div class="ext-photo-dock"><button type="button" class="ext-upload-tile" data-guide-upload aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_c7a97e0bb50632","Upload photos") ?? "Upload photos")}"><i class="fas fa-plus" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_48cd840a98035f","Upload") ?? "Upload")}</span></button><div class="ext-angle-photos" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_1a58fdc6bb20bf","Photos for this angle") ?? "Photos for this angle")}"></div></div><span class="ext-camera-status" role="status"></span><button type="button" class="ext-tool" data-guide-retry-camera>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_86d43ca533f4ae","Retry camera") ?? "Retry camera")}</button></div><footer class="ext-guide-footer"><div class="ext-guide-buttons"><button type="button" class="ext-tool" data-guide-back>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_121372231b5699","Back") ?? "Back")}</button><div class="ext-shutter-control"><button type="button" class="ext-shutter" data-guide-capture aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_6555da398c64e6","Take photo") ?? "Take photo")}"><i class="fas fa-camera" aria-hidden="true"></i></button></div><button type="button" class="ext-tool" data-guide-forward></button></div></footer>`;
      guideNode.querySelector('[data-guide-capture]').onclick=captureGuided;
      bindExample(guideNode);
      guideNode.querySelector('[data-guide-upload]').onclick=()=>pickGuided(guideKey());
      guideNode.querySelector('[data-guide-retry-camera]').onclick=()=>{cameraFallback=false;void startCamera();};
      guideNode.querySelector('[data-guide-back]').onclick=()=>{if(guideIndex)visitGuide(guideIndex-1);else{photoIntroSeen=false;stopCamera();render();}};
      guideNode.querySelector('[data-guide-forward]').onclick=()=>guideIndex+1<ctx.count*8&&!everyAngleTaken()?visitGuide(guideIndex+1):finishGuide();
    }
    guideIndex=Math.min(guideIndex,Math.max(0,ctx.count*8-1));
    root.querySelector('[data-guide-mount]')?.append(guideNode);updateGuide();void startCamera();
  }
  // The example is a photo of the same angle from a real Full Exterior order. Hover or focus shows it, a tap keeps it
  // open, and it closes on the next angle, a tap elsewhere or Escape.
  let examplePinned=false,exampleBound=false;
  function showExample(show,pin=false){
    const pop=guideNode?.querySelector('[data-guide-example-pop]'),tip=guideNode?.querySelector('[data-guide-example]');if(!pop||!tip)return;
    examplePinned=show&&(pin||examplePinned);pop.hidden=!show;tip.setAttribute('aria-expanded',String(show));
  }
  function bindExample(node){
    const tip=node.querySelector('[data-guide-example]');
    tip.onclick=e=>{e.stopPropagation();showExample(!(examplePinned&&!node.querySelector('[data-guide-example-pop]').hidden),true);};
    tip.onpointerenter=e=>{if(e.pointerType==='mouse')showExample(true);};
    tip.onpointerleave=e=>{if(e.pointerType==='mouse'&&!examplePinned)showExample(false);};
    tip.onfocus=()=>showExample(true);tip.onblur=()=>{if(!examplePinned)showExample(false);};
    if(exampleBound)return;exampleBound=true;
    document.addEventListener('pointerdown',e=>{if(guideNode&&!guideNode.querySelector('[data-guide-example-pop]')?.hidden&&!e.target.closest?.('[data-guide-example],[data-guide-example-pop]'))showExample(false);},true);
    document.addEventListener('keydown',e=>{if(e.key==='Escape'&&guideNode&&!guideNode.querySelector('[data-guide-example-pop]')?.hidden){e.stopPropagation();showExample(false);}},true);
  }
  function fillExample(view){
    const pop=guideNode?.querySelector('[data-guide-example-pop]');if(!pop)return;
    if(pop.dataset.view!==view){pop.dataset.view=view;showExample(false);const img=pop.querySelector('img');img.src=sampleImage(view);img.alt=((v0) => globalThis.PlatformLanguage?.text("firstmeasure","ext_example_angle_alt",`Example ${v0} photo of a house`,{v0}) ?? `Example ${v0} photo of a house`)(label(view));pop.querySelector('[data-guide-example-caption]').textContent=((v0) => globalThis.PlatformLanguage?.text("firstmeasure","ext_example_angle_caption",`Example: ${v0}`,{v0}) ?? `Example: ${v0}`)(label(view));}
    guideNode.querySelector('[data-guide-example]').setAttribute('aria-label',((v0) => globalThis.PlatformLanguage?.text("firstmeasure","ext_example_angle_label",`See an example ${v0} photo`,{v0}) ?? `See an example ${v0} photo`)(label(view)));
  }
  // Phone intros (FM-569): "View sample" under the steps opens the sample walkaround, or the whole sample gallery on the
  // photos page; each angle's Example then shows just that angle. A tap toggles it; a tap elsewhere or Escape closes it.
  let introSample=null,introSampleBound=false;
  // Above the tip, over the picture and the steps (FM-573), and never over Start recording / Add photos. When it does not
  // fit above the tip it starts at the top of the page and covers the tip (Ben: the gallery stays high, View sample may
  // be hidden), and when even that span is too short the sample shrinks to fit: the popover never scrolls inside. The
  // title and the X are a header row of their own, so the X never sits on the video or photos. A tapped photo shows on its
  // own, as large as fits; another tap goes back to the gallery.
  function placeIntroSample(pop,button,stay=false){
    const card=pop.querySelector('.ext-sample-card');if(!card)return;const wasTop=pop.style.top!=='';
    pop.classList.add('is-above');pop.style.top=pop.style.bottom=pop.style.maxHeight=card.style.width=card.style.margin='';
    const scroller=root.closest('.r-scroll')?.getBoundingClientRect(),tip=button.parentElement.getBoundingClientRect();
    const actions=button.closest('.ext-orbit-intro')?.querySelector('.ext-orbit-actions')?.getBoundingClientRect();
    const gap=12,top=Math.max(0,scroller?.top??0)+gap,bottom=Math.min(window.innerHeight,scroller?.bottom??Infinity,actions?.height?actions.top:Infinity)-gap,room=Math.max(0,bottom-top),tall=()=>pop.offsetHeight>room-1;
    if(tall()){let lo=.25,hi=1;for(let i=0;i<9;i++){const f=(lo+hi)/2;card.style.width=f*100+'%';if(tall())hi=f;else lo=f;}card.style.width=lo*100+'%';card.style.margin='0 auto';}
    if(pop.offsetHeight>tip.top-8-top||stay&&wasTop){pop.style.top=(top-tip.top)+'px';pop.style.bottom='auto';}
    pop.style.maxHeight=room+'px';
  }
  function showIntroSample(key){
    const button=root?.querySelector('[data-intro-sample]'),pop=root?.querySelector('[data-intro-sample-pop]');
    introSample=key&&button?.dataset.introSample===key?key:null;
    if(!button||!pop)return;
    button.setAttribute('aria-expanded',String(!!introSample));
    if(!introSample){pop.querySelector('video')?.pause?.();pop.hidden=true;return;}
    if(pop.dataset.key!==key){
      pop.innerHTML=`<div class="ext-intro-sample-head"><h4>${sampleTitle(key)}</h4><button type="button" class="ext-intro-sample-close" data-intro-sample-close aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_close_sample","Close sample") ?? "Close sample")}"><i class="fas fa-xmark" aria-hidden="true"></i></button></div><div class="ext-intro-sample-body">${deskSampleHtml(key,true)}</div>`;pop.dataset.key=key;
      pop.onclick=e=>{if(e.target.closest('[data-intro-sample-close]')){showIntroSample(null);button.focus?.();return;}const b=e.target.closest('[data-sample-zoom]');if(!b)return;const on=b.getAttribute('aria-pressed')!=='true';pop.querySelectorAll('[data-sample-zoom][aria-pressed="true"]').forEach(x=>x.setAttribute('aria-pressed','false'));if(on)b.setAttribute('aria-pressed','true');pop.querySelector('.ext-sample-card')?.classList.toggle('is-zoomed',on);placeIntroSample(pop,button,true);};
      pop.addEventListener('load',e=>{if(e.target.closest?.('[aria-pressed="true"]'))placeIntroSample(pop,button,true);},true);
    }
    pop.hidden=false;placeIntroSample(pop,button);
    pop.querySelector('video')?.play?.()?.catch?.(()=>{});
    if(introSampleBound)return;introSampleBound=true;
    document.addEventListener('pointerdown',e=>{if(introSample&&!e.target.closest?.('.ext-intro-sample'))showIntroSample(null);},true);
    document.addEventListener('keydown',e=>{if(e.key==='Escape'&&introSample){e.stopPropagation();showIntroSample(null);}},true);
  }
  function updateGuide(){
    if(!guideNode)return;const key=guideKey(),view=views[guideIndex%8],photos=anglePhotos(key),total=(ctx?.count||1)*8;
    guideNode.querySelector('[data-guide-step]').textContent=((v0,v1) => globalThis.PlatformLanguage?.text("firstmeasure","ext_structure_view_step",`Structure ${v0} · View ${v1} of 8`,{v0,v1}) ?? `Structure ${v0} · View ${v1} of 8`)(Math.floor(guideIndex/8)+1,guideIndex%8+1);
    guideNode.querySelector('[data-guide-title]').textContent=((v0) => globalThis.PlatformLanguage?.text("firstmeasure","m_8ac00bef24971e",`${v0} of House`,{v0}) ?? `${v0} of House`)(label(view));
    fillExample(view);
    guideNode.querySelector('.ext-camera').classList.toggle('live',!!cameraStream);updateCameraControls(guideNode);
    guideNode.querySelector('.ext-camera-status').textContent=cameraMessage;
    guideNode.querySelector('[data-guide-capture]').disabled=capturing||cameraStarting;
    guideNode.querySelector('[data-guide-retry-camera]').hidden=!!cameraStream||cameraStarting||cameraNeedsUpdate;
    const strip=guideNode.querySelector('.ext-angle-photos');
    mountPhotoTiles(strip,photos,key,view);
    if(strip.dataset.angle!==key){strip.dataset.angle=key;strip.scrollLeft=0;}
    guideNode.querySelector('[data-guide-forward]').textContent=everyAngleTaken()?(globalThis.PlatformLanguage?.text("firstmeasure","ext_aff0766a5290e1","Review") ?? "Review"):photos.length?(guideIndex+1===total?(globalThis.PlatformLanguage?.text("firstmeasure","ext_4352d9d52c47d2","Review photos") ?? "Review photos"):(globalThis.PlatformLanguage?.text("firstmeasure","ext_bc14e13e94c48e","Next angle") ?? "Next angle")):(globalThis.PlatformLanguage?.text("firstmeasure","ext_b58eb52c8810b9","Skip for now") ?? "Skip for now");
  }
  function mountPhotoTiles(strip,photos,key,view){
    const wanted=new Set();
    for(const [,f] of photos)if(!f.sequence)f.sequence=++captureSequence;
    photos.sort((a,b)=>(a[1].sequence||0)-(b[1].sequence||0));
    for(const [position,[k,f]] of photos.entries()){
      let tile=photoTiles.get(f);
      if(!tile){tile=document.createElement('div');tile.className='ext-photo-tile';tile.innerHTML=`<button type="button" class="ext-thumb-select" data-guide-primary><img alt=""><span class="ext-thumb-video" hidden><i class="fas fa-play" aria-hidden="true"></i><b></b></span><span class="ext-thumb-busy" role="status" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_173c36d4fce52b","Uploading photo") ?? "Uploading photo")}"><i></i><b data-upload-progress></b></span><span class="ext-thumb-primary">${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_2436076ece8629","Primary") ?? "Primary")}</span></button><button type="button" class="ext-thumb-remove" data-guide-remove aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_06170cce538389","Remove photo") ?? "Remove photo")}">×</button><button type="button" class="ext-thumb-retry" data-guide-retry>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_48a9cdd2af44f4","Retry") ?? "Retry")}</button><span class="ext-thumb-error" role="status"></span>`;
        tile.querySelector('[data-guide-primary]').onclick=()=>{const from=tile.dataset.key;if(files.get(from)?.kind==='video'){previewVideo(files.get(from));return;}if(!tile.dataset.primaryKey){selectedPhoto=from;render();return;}if(from===tile.dataset.primaryKey)return;const chosen=files.get(from),old=files.get(tile.dataset.primaryKey);if(!chosen)return;files.delete(from);if(old){old.angleKey=tile.dataset.primaryKey;files.set(from,old);}delete chosen.angleKey;files.set(tile.dataset.primaryKey,chosen);render();};
        tile.querySelector('[data-guide-remove]').onclick=()=>removeGuided(tile.dataset.key);
        tile.querySelector('[data-guide-retry]').onclick=()=>send(files.get(tile.dataset.key));photoTiles.set(f,tile);
      }
      tile.dataset.key=k;tile.dataset.primaryKey=key||'';wanted.add(tile);tile.classList.toggle('primary',k===key);tile.classList.toggle('uploading',!!(f.encoding||f.uploading));
      const select=tile.querySelector('[data-guide-primary]');select.dataset.guidePrimary=k;select.setAttribute('aria-pressed',String(k===key));select.setAttribute('aria-label',f.kind==='video'?(globalThis.PlatformLanguage?.text("firstmeasure","play_video","Play video {number}",{number:position+1}) ?? `Play video ${position+1}`):k===key?(globalThis.PlatformLanguage?.text("firstmeasure","primary_angle_photo","{angle} photo, primary",{angle:label(view)}) ?? `${label(view)} photo, primary`):key?(globalThis.PlatformLanguage?.text("firstmeasure","set_primary_angle_photo","Select {angle} photo as primary",{angle:label(view)}) ?? `Select ${label(view)} photo as primary`):(globalThis.PlatformLanguage?.text("firstmeasure","view_angle_photo","View {angle} photo",{angle:label(view)}) ?? `View ${label(view)} photo`));
      const img=tile.querySelector('img'),src=referenceThumbnail(f);if(img.getAttribute('src')!==src)img.src=src;img.alt=(globalThis.PlatformLanguage?.text("firstmeasure","angle_photo","{angle} photo",{angle:label(view)}) ?? `${label(view)} photo`);
      tile.querySelector('[data-guide-remove]').dataset.guideRemove=k;
      tile.querySelector('.ext-thumb-busy').hidden=!(f.encoding||f.uploading);tile.querySelector('.ext-thumb-primary').hidden=k!==key;
      const badge=tile.querySelector('.ext-thumb-video');badge.hidden=f.kind!=='video';badge.querySelector('b').textContent=f.duration?clock(f.duration*1000):'';tile.classList.toggle('is-video',f.kind==='video');
      tile.querySelector('[data-upload-progress]').textContent=f.uploading&&f.progress?Math.round(f.progress*100)+'%':'';
      tile.querySelector('[data-guide-retry]').hidden=!f.error||!f.file;tile.querySelector('.ext-thumb-error').textContent=f.error?(globalThis.PlatformLanguage?.text("firstmeasure","ext_6efc5d27f30b20","Upload failed") ?? "Upload failed"):'';tile.querySelector('.ext-thumb-error').title=f.error||'';
      if(strip.children[position]!==tile)strip.insertBefore(tile,strip.children[position]||null);
    }
    for(const tile of [...strip.children])if(!wanted.has(tile))tile.remove();
  }
  window.addEventListener?.('pagehide',stopCamera);
  document.addEventListener?.('visibilitychange',()=>{
    // Android permission dialogs can temporarily hide the document. Keep the
    // pending request alive so its accepted stream is not discarded as stale.
    if(document.hidden){if(!cameraStarting)stopCamera();}
    else if(cameraNode()?.isConnected&&!photoSummary&&page===1&&!workspaceSuspended){updateCapture();void startCamera();}
  });
  // ---- Orbital video: explainer animation, recorder and video uploads ----
  const HOUSE_PARTS='<div class="ext-wall front"><i></i><b></b><i></i></div><div class="ext-wall back"><i></i><i></i></div><div class="ext-wall left"><i></i><i></i></div><div class="ext-wall right"><i></i><i></i></div><div class="ext-gable front"></div><div class="ext-gable back"></div><div class="ext-roof left"></div><div class="ext-roof right"></div>';
  const WALKER='<svg viewBox="0 0 18 32" width="18" height="32"><rect class="ext-orbit-leg" x="4" y="20" width="4" height="12" rx="2" fill="color-mix(in srgb,var(--primary,#d93025) 55%,#101828)"/><rect class="ext-orbit-leg" x="9" y="20" width="4" height="12" rx="2" fill="color-mix(in srgb,var(--primary,#d93025) 55%,#101828)"/><path d="M3 12a5.5 5.5 0 0 1 11 0v10H3z" fill="var(--primary,#d93025)"/><circle cx="8.5" cy="4.5" r="4.2" fill="#f0c49a"/><path d="M11 13l4.5-2" stroke="#f0c49a" stroke-width="2.6" stroke-linecap="round"/><rect x="13.6" y="6" width="4" height="7" rx="1" fill="#101828"/></svg>';
  // The walker shares the house's 3D space, so it passes behind the house on the far side.
  function orbitScene(eight=false){
    const moving=eight?Array.from({length:8},(_,i)=>`<i class="ext-orbit-dot" style="--a:${i*45}deg;--i:${i}"></i>`).join(''):`<div class="ext-orbit-trail"></div><div class="ext-orbit-arm"><div class="ext-orbit-cone"></div><div class="ext-orbit-walker"><div class="ext-orbit-bill"><div class="ext-orbit-bob">${WALKER}</div></div></div></div>`;
    return `<div class="ext-orbit${eight?' ext-orbit-eight':''}" role="img" aria-label="${eight?'Eight photo positions spaced evenly around the house':(globalThis.PlatformLanguage?.text("firstmeasure","ext_loop_animation","Animation: a person walks one full loop around the house while recording it") ?? "Animation: a person walks one full loop around the house while recording it")}">${eight?'':'<div class="ext-orbit-rec" aria-hidden="true"><i></i>'+(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_rec_badge","REC") ?? "REC")+'</div>'}<div class="ext-model ext-orbit-world" aria-hidden="true"><div class="ext-orbit-lawn"></div><div class="ext-orbit-ring"></div>${HOUSE_PARTS}${moving}</div>${eight?'':'<div class="ext-orbit-done" aria-hidden="true"><i class="fas fa-check"></i>'+(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_full_loop_badge","Full loop") ?? "Full loop")+'</div>'}</div>`;
  }
  const recording=()=>!!recorder&&recorder.state!=='inactive';
  const recordedMs=()=>recElapsed+(recorder?.state==='recording'?Date.now()-recResumedAt:0);
  function recorderType(){for(const type of ['video/mp4;codecs=avc1.42E01E','video/mp4','video/webm;codecs=vp9','video/webm;codecs=vp8','video/webm'])if(MediaRecorder.isTypeSupported?.(type))return type;return '';}
  function drawCameraFrame(canvas,video){
    const zoom=cameraZoom?.digital?cameraZoom.value:1,w=video.videoWidth/zoom,h=video.videoHeight/zoom;
    canvas.getContext('2d').drawImage(video,(video.videoWidth-w)/2,(video.videoHeight-h)/2,w,h,0,0,canvas.width,canvas.height);
  }
  function recordingSource(video){
    if(!cameraZoom?.digital)return {stream:cameraStream,release(){}};
    if(!video?.videoWidth)throw Error((globalThis.PlatformLanguage?.text("firstmeasure","ext_7cad7a14ed0291","Camera is not ready") ?? "Camera is not ready"));
    const canvas=document.createElement('canvas'),scale=Math.min(1,1920/Math.max(video.videoWidth,video.videoHeight));
    canvas.width=Math.round(video.videoWidth*scale);canvas.height=Math.round(video.videoHeight*scale);
    drawCameraFrame(canvas,video);const stream=canvas.captureStream(30);
    const timer=setInterval(()=>{if(video.readyState>=2)drawCameraFrame(canvas,video);},1000/30);
    return {stream,release(){clearInterval(timer);stream.getTracks().forEach(t=>t.stop());}};
  }
  function framePoster(video){try{if(!video?.videoWidth)return '';const canvas=document.createElement('canvas');canvas.width=192;canvas.height=Math.max(1,Math.round(192*video.videoHeight/video.videoWidth));if(video===cameraNode()?.querySelector('video'))drawCameraFrame(canvas,video);else canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);return canvas.toDataURL('image/jpeg',.8);}catch(e){return '';}}
  async function holdWake(){try{wakeLock=await navigator.wakeLock?.request('screen');}catch(e){wakeLock=null;}}
  function releaseWake(){wakeLock?.release?.().catch(()=>{});wakeLock=null;}
  function startRecording(){
    if(recording()||!cameraStream)return;
    if(files.size>=100){error=(globalThis.PlatformLanguage?.text("firstmeasure","ext_2ab245a1129a5c","You can upload up to 100 files per order.") ?? "You can upload up to 100 files per order.");render();return;}
    const epoch=generation,index=structure,type=recorderType();let active,source;
    try{source=recordingSource(recNode?.querySelector('video'));active=new (source.stream.native?NativeRecorder:MediaRecorder)(source.stream,{...(type?{mimeType:type}:{}),videoBitsPerSecond:VIDEO_BITRATE});}
    catch(e){source?.release();cameraMessage=(globalThis.PlatformLanguage?.text("firstmeasure","ext_0384d0be0a6f1a","Recording is unavailable here. Upload a video instead.") ?? "Recording is unavailable here. Upload a video instead.");updateRecorder();return;}
    const chunks=[],take={duration:0,again:false,poster:framePoster(recNode?.querySelector('video'))};
    recorder=active;recTake=take;recElapsed=0;recResumedAt=Date.now();
    active.ondataavailable=e=>{if(e.data?.size)chunks.push(e.data);};
    active.onstop=()=>{
      source.release();
      take.duration=active.captureDuration??take.duration;
      if(recorder===active){recorder=null;clearInterval(recTimer);recTimer=null;releaseWake();}
      if(epoch!==generation)return;
      const blob=new Blob(chunks,{type:(active.mimeType||type||'video/webm').split(';')[0]});
      // A tap that starts and immediately stops leaves only a container header, not a playable segment.
      if(blob.size>=4096&&take.duration>=1000)addSegment(index,blob,take);
      else if(!take.again&&cameraStage()&&!photoSummary)showToast((globalThis.PlatformLanguage?.text("firstmeasure","ext_e1338e330e2e95","That recording was too short to save. Record for at least a few seconds.") ?? "That recording was too short to save. Record for at least a few seconds."));
      if(take.again&&cameraStream&&cameraStage()&&!photoSummary)startRecording();else updateRecorder();
    };
    active.onerror=()=>stopRecording();
    active.start(1000);
    clearInterval(recTimer);recTimer=setInterval(()=>{if(recordedMs()>=SEGMENT_MAX_MS)stopRecording(true);else updateRecorderClock();},250);
    void holdWake();error='';updateRecorder();
  }
  // Long walks roll into a new segment so each upload stays within the size limit.
  function stopRecording(again=false){if(!recording())return;recTake.duration=recordedMs();recTake.again=again;try{recorder.stop();}catch(e){}}
  function togglePause(){if(!recording())return;if(recorder.state==='recording'){recElapsed=recordedMs();recorder.pause();}else{recorder.resume();recResumedAt=Date.now();}updateRecorder();}
  function addSegment(index,blob,take){
    const type=blob.type||'video/webm',name=`house-${index+1}-orbit-${orbitVideos(index).length+1}.${type.includes('mp4')?'mp4':'webm'}`;
    const entry={name,kind:'video',type,duration:take.duration/1000,thumbnail:take.poster,sequence:++captureSequence,uploaded_at:new Date().toISOString(),file:new File([blob],name,{type}),url:URL.createObjectURL(blob)};
    files.set(index+':video-'+crypto.randomUUID(),entry);
    if(blob.size>VIDEO_MAX_BYTES){entry.error=(globalThis.PlatformLanguage?.text("firstmeasure","ext_dceb79d9c01f21","This segment is too large to upload. Remove it and record a shorter one.") ?? "This segment is too large to upload. Remove it and record a shorter one.");entry.file=null;render();return;}
    if(!entry.thumbnail)videoThumb(entry);render();void send(entry);
  }
  function toggleRecording(){
    if(recording()){stopRecording();return;}
    if(!cameraStream){if(cameraFallback)pickVideo(structure,true);else void startCamera();return;}
    startRecording();
  }
  function pickVideo(index,camera=false){
    const epoch=generation,input=document.createElement('input');input.type='file';input.accept=camera?'video/*':VIDEO_TYPES;input.multiple=!camera;if(camera)input.setAttribute('capture','environment');input.hidden=true;document.body.append(input);
    input.onchange=()=>{const chosen=Array.from(input.files||[]);input.remove();if(epoch!==generation||!active())return;if(chosen.length&&ctx.mobileOrder&&videoStage==='intro')photoSummary=true;for(const file of chosen)void upload(file,index+':video-'+crypto.randomUUID(),true);};input.oncancel=()=>input.remove();input.click();
  }
  // Uploaded videos get a poster frame and duration without blocking the upload.
  function videoThumb(entry){
    if(typeof document.createElement!=='function'||!entry.url)return;
    const probe=document.createElement('video');probe.muted=true;probe.playsInline=true;probe.preload='auto';
    const done=()=>{probe.removeAttribute('src');probe.load?.();if([...files.values()].includes(entry))render();};
    probe.onloadeddata=()=>{if(Number.isFinite(probe.duration))entry.duration=probe.duration;entry.thumbnail=framePoster(probe)||entry.thumbnail;done();};
    probe.onerror=done;probe.src=entry.url;
  }
  function closeVideoPreview(){videoPreview?.remove();videoPreview=null;closePhotoViewer(false);}
  function previewVideo(entry){
    const src=entry&&referenceSource(entry);if(!src)return;closeVideoPreview();
    videoPreview=document.createElement('div');videoPreview.className='ext-video-preview';videoPreview.setAttribute('role','dialog');videoPreview.setAttribute('aria-label',(globalThis.PlatformLanguage?.text("firstmeasure","ext_fc63d3e097f799","Video preview") ?? "Video preview"));
    videoPreview.innerHTML=`<video controls autoplay playsinline></video><button type="button" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_45483cba8b2363","Close video") ?? "Close video")}">×</button>`;
    videoPreview.querySelector('video').src=src;videoPreview.onclick=e=>{if(e.target.tagName!=='VIDEO')closeVideoPreview();};document.body.append(videoPreview);
  }
  function switchMode(mode){if(captureMode===mode)return;stopCamera();photosFromVideo=mode==='photos';captureMode=mode;photoSummary=false;videoStage='intro';photoIntroSeen=false;cameraFallback=false;cameraNeedsUpdate=false;cameraMessage='';selectedPhoto=null;render();root?.closest('.r-scroll')?.scrollTo?.({top:0});}
  // The order is sequential (FM-530): the video walkaround, then the eight photos. Either one can be skipped, and once
  // one has started, going back is the only way to change it, so the switch links appear only before then.
  const toPhotos=()=>switchMode('photos');
  function backToVideo(){switchMode('video');if(ctx?.mobileOrder&&anyVideo()){photoSummary=true;render();}}
  function skipPhotos(){if(!videoCovers())return;stopCamera();photoIntroSeen=false;photoSummary=false;ctx.setMobileOrderPage?.('details');}
  function recorderBack(){if(structure>0){structure--;render();return;}videoStage='intro';stopCamera();render();}
  function recorderForward(){if(!orbitVideos(structure).length)return;if(structure+1<ctx.count){structure++;render();}else finishGuide();}
  function mountRecorder(){
    if(!recNode){
      recNode=document.createElement('section');recNode.className='ext-capture ext-rec';
      recNode.innerHTML=`<header class="ext-capture-heading"><div><h3 data-rec-title></h3><span data-guide-step data-rec-step></span></div></header><div class="ext-camera"><video autoplay muted playsinline aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_8247c56c226358","Live rear camera preview") ?? "Live rear camera preview")}"></video><div class="ext-camera-idle"><i class="fas fa-video" aria-hidden="true"></i></div><div class="ext-rec-badge" data-rec-badge role="timer" hidden><i></i><b data-rec-time>0:00</b></div><div class="ext-rec-hint" data-rec-hint></div><div class="ext-photo-dock"><button type="button" class="ext-upload-tile" data-rec-upload aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_d1072adbf4a739","Upload videos") ?? "Upload videos")}"><i class="fas fa-plus" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_48cd840a98035f","Upload") ?? "Upload")}</span></button><div class="ext-angle-photos" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_679e3f0532c8f6","Recorded segments") ?? "Recorded segments")}"></div></div><span class="ext-camera-status" role="status"></span><button type="button" class="ext-tool" data-guide-retry-camera>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_86d43ca533f4ae","Retry camera") ?? "Retry camera")}</button></div><footer class="ext-guide-footer"><div class="ext-guide-buttons"><button type="button" class="ext-tool" data-rec-back></button><div class="ext-shutter-control"><button type="button" class="ext-shutter ext-rec-shutter" data-rec-toggle><i aria-hidden="true"></i></button></div><button type="button" class="ext-tool" data-rec-forward></button></div></footer><button type="button" class="ext-orbit-switch ext-rec-photos" data-rec-photos>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_skip_video_upload","Skip video upload") ?? "Skip video upload")}</button>`;
      recNode.querySelector('[data-rec-toggle]').onclick=toggleRecording;
      recNode.querySelector('[data-rec-upload]').onclick=()=>pickVideo(structure);
      recNode.querySelector('[data-guide-retry-camera]').onclick=()=>{cameraFallback=false;void startCamera();};
      recNode.querySelector('[data-rec-back]').onclick=()=>recording()?togglePause():recorderBack();
      recNode.querySelector('[data-rec-forward]').onclick=recorderForward;
      recNode.querySelector('[data-rec-photos]').onclick=toPhotos;
    }
    structure=Math.max(0,Math.min(structure,ctx.count-1));
    (filmMount()||(deskRecording()?deskNode:root).querySelector('[data-guide-mount]'))?.append(recNode);updateRecorder();void startCamera();
  }
  function updateRecorderClock(){const time=recNode?.querySelector('[data-rec-time]');if(time)time.textContent=clock(recordedMs());}
  function updateRecorder(){
    if(!recNode||!ctx)return;
    const takes=orbitVideos(structure),live=recording(),paused=recorder?.state==='paused',total=takes.reduce((sum,[,f])=>sum+(f.duration||0),0);
    recNode.classList.toggle('recording',live&&!paused);recNode.classList.toggle('paused',!!paused);
    recNode.querySelector('[data-rec-title]').textContent=paused?(globalThis.PlatformLanguage?.text("firstmeasure","ext_e159b06187d369","Paused") ?? "Paused"):live?(globalThis.PlatformLanguage?.text("firstmeasure","ext_record_a_video_walkaround","Record a video walkaround") ?? "Record a video walkaround"):takes.length?(globalThis.PlatformLanguage?.text("firstmeasure","ext_record_another_video","Record another video") ?? "Record another video"):(globalThis.PlatformLanguage?.text("firstmeasure","ext_record_a_video_walkaround","Record a video walkaround") ?? "Record a video walkaround");
    recNode.querySelector('[data-rec-step]').textContent=[ctx.count>1?(globalThis.PlatformLanguage?.text("firstmeasure","ext_rec_structure_of","Structure {number} of {count}",{number:structure+1,count:ctx.count}) ?? `Structure ${structure+1} of ${ctx.count}`):'',takes.length?`${globalThis.PlatformLanguage?.text("firstmeasure","ext_rec_segment_count","{count, plural, one {# segment} other {# segments}}",{count:takes.length}) ?? `${takes.length} segment${takes.length===1?'':'s'}`} · ${clock(total*1000)}`:''].filter(Boolean).join(' · ');
    // A repeat recording on the same structure gets no tip on the camera (FM-567).
    recNode.querySelector('[data-rec-hint]').textContent=live||!cameraStream||takes.length?'':(globalThis.PlatformLanguage?.text("firstmeasure","ext_rec_capture_hint","Capture every side & corner, keeping the full house in frame.") ?? "Capture every side & corner, keeping the full house in frame.");
    recNode.querySelector('.ext-camera').classList.toggle('live',!!cameraStream);updateCameraControls(recNode);
    recNode.querySelector('.ext-camera-status').textContent=cameraMessage;
    const toggle=recNode.querySelector('[data-rec-toggle]');toggle.disabled=cameraStarting||recorder?.state==='stopping';toggle.setAttribute('aria-label',live?(globalThis.PlatformLanguage?.text("firstmeasure","ext_3d591e826d5459","Stop recording") ?? "Stop recording"):(globalThis.PlatformLanguage?.text("firstmeasure","ext_30756af0134e4b","Start recording") ?? "Start recording"));
    recNode.querySelector('[data-rec-badge]').hidden=!live;updateRecorderClock();
    recNode.querySelector('[data-guide-retry-camera]').hidden=!!cameraStream||cameraStarting||cameraNeedsUpdate;
    recNode.querySelector('[data-rec-upload]').disabled=live;
    recNode.querySelector('[data-rec-back]').textContent=live?(paused?(globalThis.PlatformLanguage?.text("firstmeasure","ext_d640c7421da066","Resume") ?? "Resume"):(globalThis.PlatformLanguage?.text("firstmeasure","ext_858e4ba7a29fd3","Pause") ?? "Pause")):(globalThis.PlatformLanguage?.text("firstmeasure","ext_76900f1bfd16c8","Back") ?? "Back");
    // Upload is the tile on the camera. The button right of the shutter has nothing to do until something is
    // recorded, so it appears only then. On a phone, the link below skips the video for the eight photos, and only
    // before any video exists: once one does, going back is how the order changes.
    const desk=deskRecording(),forward=recNode.querySelector('[data-rec-forward]');recNode.classList.toggle('is-mobile',!desk);
    recNode.querySelector('[data-rec-photos]').hidden=desk||live||anyVideo();forward.classList.toggle('is-hidden',live||!takes.length);forward.disabled=live||!takes.length;
    forward.textContent=takes.length?(structure+1<ctx.count?(globalThis.PlatformLanguage?.text("firstmeasure","ext_next_structure","Next structure") ?? "Next structure"):desk?(globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_done_recording","Done") ?? "Done"):(globalThis.PlatformLanguage?.text("firstmeasure","ext_aff0766a5290e1","Review") ?? "Review")):'';
    const strip=recNode.querySelector('.ext-angle-photos');mountPhotoTiles(strip,takes,'','video');
    if(strip.dataset.count!==String(takes.length)){strip.dataset.count=String(takes.length);strip.scrollLeft=strip.scrollWidth;}
  }
  // FM-656: built when drawn, not when this script loads, or the copy is fixed in English before the catalog arrives.
  const deskSteps=()=>`<ol class="ext-orbit-steps"><li><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_step_fit_house","Stand far enough back to fit the entire house in the frame.") ?? "Stand far enough back to fit the entire house in the frame.")}</span></li><li><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_step_all_sides","Walk all the way around the house, capturing all sides and corners.") ?? "Walk all the way around the house, capturing all sides and corners.")}</span></li><li><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_step_hidden_extra","If anything was hidden from view, take an extra video from a different angle.") ?? "If anything was hidden from view, take an extra video from a different angle.")}</span></li></ol>`;
  const orbitSteps=()=>`<ol class="ext-orbit-steps"><li><span><b>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_6bfeca260a706b","Start at the front.") ?? "Start at the front.")}</b>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_8d450f8f09d474"," Step back until the whole house fits in the frame, roofline to foundation.") ?? " Step back until the whole house fits in the frame, roofline to foundation.")}</span></li><li><span><b>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_walk_one_full_loop","Walk one full loop.") ?? "Walk one full loop.")}</b>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_loop_steady_centered"," Move slowly and steadily around the house, keeping it centered in the frame at all times. Make sure the video clearly captures all sides and features of the house.") ?? " Move slowly and steadily around the house, keeping it centered in the frame at all times. Make sure the video clearly captures all sides and features of the house.")}</span></li><li><span><b>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_28a19a351341b7","Pause whenever you need to.") ?? "Pause whenever you need to.")}</b>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_586094cc3ecf92"," Record in as many segments as it takes, or upload videos you already have.") ?? " Record in as many segments as it takes, or upload videos you already have.")}</span></li></ol>`;
  const introSampleUI=key=>`<div class="ext-intro-sample"><button type="button" class="ext-example-tip" data-intro-sample="${key}" aria-expanded="false" aria-controls="extIntroSamplePop"><i class="fas ${key==='sample-video'?'fa-circle-play':'fa-images'}" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_view_sample","View sample") ?? "View sample")}</span></button><div class="ext-intro-sample-pop" id="extIntroSamplePop" data-intro-sample-pop role="dialog" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_view_sample","View sample") ?? "View sample")}" hidden></div></div>`;
  function videoIntroUI(){
    const have=Array.from({length:ctx.count},(_,i)=>orbitVideos(i).length).reduce((a,b)=>a+b,0);
    return `<section class="ext-orbit-intro ext-fill-intro ext-video-intro"><h3>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_record_a_video_walkaround","Record a video walkaround") ?? "Record a video walkaround")}</h3>${ctx.count>1?`<p>${((v0) => globalThis.PlatformLanguage?.text("firstmeasure","ext_video_intro_structures",`You will record each of the ${v0} structures separately.`,{v0}) ?? `You will record each of the ${v0} structures separately.`)(ctx.count)}</p>`:''}${orbitScene()}<div class="ext-intro-middle">${deskSteps()}${introSampleUI('sample-video')}</div><div class="ext-orbit-actions"><button type="button" class="ext-orbit-primary" data-video-start><i class="fas fa-video" aria-hidden="true"></i>${have?(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_record_another_video","Record another video") ?? "Record another video"):(globalThis.PlatformLanguage?.text("firstmeasure","ext_30756af0134e4b","Start recording") ?? "Start recording")}</button><button type="button" class="ext-orbit-secondary" data-video-upload><i class="fas fa-arrow-up-from-bracket" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_15f72513cd842e","Upload a video") ?? "Upload a video")}</button>${have?`<button type="button" class="ext-orbit-secondary" data-video-review>${globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_review_video_count","{count, plural, one {Review # video} other {Review # videos}}",{count:have}) ?? `Review ${have} video${have===1?'':'s'}`}</button>`:''}</div>${have?'':`<button type="button" class="ext-orbit-switch" data-mode="photos">${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_skip_video_upload","Skip video upload") ?? "Skip video upload")}</button>`}</section>`;
  }
  function photoIntroUI(){
    return `<section class="ext-orbit-intro ext-fill-intro ext-photo-intro"><h3>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_upload_photos","Upload photos") ?? "Upload photos")}</h3>${orbitScene(true)}<div class="ext-intro-middle"><ol class="ext-orbit-steps"><li><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_photo_step_eight_angles","Upload one exterior photo of the house for each of the eight angles shown above.") ?? "Upload one exterior photo of the house for each of the eight angles shown above.")}</span></li><li><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_photo_step_extras","Add extra photos or a video to show any details that are missed or hidden in the eight photos.") ?? "Add extra photos or a video to show any details that are missed or hidden in the eight photos.")}</span></li></ol>${introSampleUI('sample-photos')}</div><div class="ext-orbit-actions"><button type="button" class="ext-orbit-primary" data-photos-start><i class="fas fa-camera" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_add_photos","Add photos") ?? "Add photos")}</button></div>${videoCovers()?`<button type="button" class="ext-orbit-switch" data-skip-photos>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_skip_photo_upload","Skip photo upload") ?? "Skip photo upload")}</button>`:''}</section>`;
  }
  const summaryGroup=(key,title)=>`<section class="ext-summary-group"><h4>${esc(title)}${key?`<button type="button" data-view="${key}">${globalThis.PlatformLanguage?.htmlText('firstmeasure','m_cb96f1b0af21d8','Add photos') ?? 'Add photos'}</button>`:''}</h4><div class="ext-summary-tiles" data-summary-tiles="${key}" aria-label="${esc(title)}"></div></section>`;
  const extrasDrop=(dock=false)=>`<div class="ext-photo-extras${dock?' ext-extras-dock':''}"><button type="button" class="ext-extra-drop" data-extra-upload><i class="fas fa-cloud-arrow-up" aria-hidden="true"></i><strong>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_0352f26fd9d997","Additional photos and videos") ?? "Additional photos and videos")}</strong><span>${ctx.mobileOrder?(globalThis.PlatformLanguage?.text("firstmeasure","ext_2753cf960a1fa7","Tap to upload") ?? "Tap to upload"):(globalThis.PlatformLanguage?.text("firstmeasure","ext_823428e67d8d52","Click to choose, or drop files here") ?? "Click to choose, or drop files here")}</span></button></div>`;
  const extrasGroup=()=>summaryGroup('',(globalThis.PlatformLanguage?.text("firstmeasure","ext_037939e415c28b","Additional photos and videos") ?? "Additional photos and videos"));
  const extrasUI=()=>extrasDrop()+extrasGroup();
  // The walkaround review adds only more video, recorded into the walkaround itself; the photos' final screen keeps
  // "Additional photos and videos". Extra files from elsewhere still show here, under their own heading.
  const videoExtras=()=>[...files].some(([k,f])=>k.startsWith('tray:')||(k.includes(':additional')&&!f.angleKey));
  const videoExtrasGroup=()=>videoExtras()?summaryGroup('',(globalThis.PlatformLanguage?.text("firstmeasure","ext_additional_videos","Additional videos") ?? "Additional videos")):'';
  const videoGroup=(i,buttons='')=>`<section class="ext-summary-group"><h4>${((v0) => globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_video_walkaround_for",`${v0}Video walkaround`,{v0}) ?? `${v0}Video walkaround`)(ctx.count>1?`${globalThis.PlatformLanguage?.htmlText("firstmeasure","structure_number","Structure {number}",{number:i+1}) ?? `Structure ${i+1}`} · `:'')}${buttons}</h4><div class="ext-summary-tiles" data-video-tiles="${i}" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_video_walkaround","Video walkaround") ?? "Video walkaround")}"></div></section>`;
  function videoSummaryUI(){
    const groups=Array.from({length:ctx.count},(_,i)=>videoGroup(i,ctx.mobileOrder?'':`<button type="button" data-video-add="${i}">${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_48cd840a98035f","Upload") ?? "Upload")}</button>`)).join('');
    const lead=ctx.mobileOrder?'':`<div class="ext-orbit-intro"><h3>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_add_a_video_walkaround","Add a video walkaround") ?? "Add a video walkaround")}</h3><p>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_loop_upload_lead","Record one full loop around the house on your phone, then upload it here. Ordering from the FirstMate app records it for you.") ?? "Record one full loop around the house on your phone, then upload it here. Ordering from the FirstMate app records it for you.")}</p>${orbitScene()}${orbitSteps()}</div>`;
    const record=ctx.mobileOrder?`<div class="ext-orbit-actions ext-video-record">${Array.from({length:ctx.count},(_,i)=>`<button type="button" class="ext-orbit-secondary" data-video-record="${i}"><i class="fas fa-video" aria-hidden="true"></i>${ctx.count>1?((v0) => globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_record_structure",`Record Structure ${v0}`,{v0}) ?? `Record Structure ${v0}`)(i+1):(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_record_additional_videos","Record additional videos") ?? "Record additional videos")}</button>`).join('')}</div>`:'';
    return `<section class="ext-summary-guide ext-video-summary">${lead}${groups}${videoExtrasGroup()}<p class="ext-video-hint">${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_other_angles_hint","Add other angles of anything the video does not show well, like dormers, additions or tight side yards.") ?? "Add other angles of anything the video does not show well, like dormers, additions or tight side yards.")}</p>${record}</section>`;
  }
  let photoWorkspace=null, referenceViewer=null, workspaceFilter='all', workspaceStep=false, closingViewer=false, workspaceSuspended=false;
  window.addEventListener?.('fm:modal:open',event=>{if(event.detail?.id==='request'){workspaceSuspended=event.detail.open===false;if(workspaceSuspended){stopCamera();closePhoneFilm();removePhotoWorkspace();if(deskNode){deskLeaving?.cancel();deskLeaving=null;deskNode.remove();deskShown=false;}}else if(deskEligible())render();}});
  const photoKey=photo=>[...files].find(([,f])=>f.media_id===photo.media_id)?.[0];
  function closeReferenceViewer(){const viewer=referenceViewer;referenceViewer=null;closingViewer=true;try{viewer?.close();}finally{closingViewer=false;}}
  function removePhotoWorkspace(){closeReferenceViewer();photoWorkspace?.remove();photoWorkspace=null;document.getElementById('rOverlay')?.classList.remove('exteriors-photos');workspaceStep=false;}
  function referenceSource(f){return f.url||window.PlatformAPI?.media?.fileUrl?.(P.cfg.userOrgId||P.cfg.orgId,f.media_id)||'';}
  function referenceThumbnail(f){return f.thumbnail||(f.kind==='video'?videoPoster():referenceSource(f));}
  window.addEventListener?.('fm:media-renamed',event=>{
    const detail=event.detail||{},entry=[...files.values()].find(f=>f.media_id===detail.mediaId);
    if(entry&&detail.name){entry.name=detail.name;render();}
  });
  window.addEventListener?.('fm:media-markup-saved',event=>{
    const detail=event.detail||{},entry=[...files.values()].find(f=>f.media_id===detail.mediaId);
    if(entry&&window.PlatformAPI?.media?.markupThumbnailUrl){entry.thumbnail=window.PlatformAPI.media.markupThumbnailUrl(detail.orgId,detail.mediaId,640,detail.revision||Date.now());render();}
  });
  function assignmentLabel(key){return key.startsWith('tray:')?(globalThis.PlatformLanguage?.text("firstmeasure","ext_14d33bd014e6b4","Unassigned") ?? "Unassigned"):`${globalThis.PlatformLanguage?.text("firstmeasure","structure_number","Structure {number}",{number:Number(key.split(':')[0])+1}) ?? `Structure ${Number(key.split(':')[0])+1}`} · ${isVideoKey(key)?(globalThis.PlatformLanguage?.text("firstmeasure","ext_video_walkaround","Video walkaround") ?? "Video walkaround"):key.includes(':additional')?(globalThis.PlatformLanguage?.text("firstmeasure","ext_f34702ef3c459c","Extra reference") ?? "Extra reference"):label(key.split(':')[1])}`;}
  function viewReference(key){
    const entry=files.get(key);if(entry?.kind==='video'){previewVideo(entry);return;}
    if(!entry?.media_id||!window.FirstMateMarkup?.openPhotoViewer)return;
    closeReferenceViewer();selectedPhoto=key;render();
    const photos=[...files].filter(([,f])=>f.media_id&&f.kind!=='video').map(([,f])=>({id:f.media_id,media_id:f.media_id,src:referenceSource(f),name:f.name,label:f.name,content_type:f.file?.type||'image/jpeg'}));
    referenceViewer=window.FirstMateMarkup.openPhotoViewer({photos,index:photos.findIndex(p=>p.media_id===entry.media_id),project:{title:(globalThis.PlatformLanguage?.text("firstmeasure","m_711bf09bbd2160","Exterior reference photos") ?? "Exterior reference photos")},boundsTarget:photoWorkspace?.querySelector('[data-reference-gallery]')||root?.querySelector('.ext-photo-grid'),embedded:!!photoWorkspace,projectLinkEnabled:false,
      onChange:({photo})=>{const key=photoKey(photo);if(key&&selectedPhoto!==key){selectedPhoto=key;render();}},
      onClose:()=>{referenceViewer=null;if(!closingViewer)renderPhotoWorkspace();}
    });
    for(const event of ['dragenter','dragover','dragleave','drop','dragend'])referenceViewer.el?.addEventListener(event,e=>photoWorkspace?.['on'+event]?.(e));
    return referenceViewer;
  }
  function renderPhotoWorkspace(){
    if(document.getElementById('rOverlay')?.classList.contains('mobile-order')){
      if(photoWorkspace||workspaceStep)removePhotoWorkspace();
      // A phone turned upright mid-order: the phone order replaces the desktop panel (and its camera) (FM-621).
      if(deskShown||deskNode?.isConnected)closeDesk(false);
      return;
    }
    // Desktop: once the pins are confirmed the map becomes one capture-and-order panel.
    renderDesk();
  }
  let uploadsInFlight=0;const uploadWaiters=[];let mobileDetails=false;
  let selectedPhoto=null, structure=0, confirmedPins=null, pinSignature='', mapOpen=false;
  const pinsConfirmed=()=>!!ctx?.count && (ctx.locationConfirmed ?? confirmedPins===pinSignature);
  const reviewTestEnabled=()=>quote?.allow_incomplete_photo_review===true;
  const photosReviewable=()=> (ready()||reviewTestEnabled()) && !unassigned().length && !pending();
  const shared=new Map();
  function restoreShared(){for(const {node,home} of shared.values())if(home.isConnected)home.after(node);}
  function mountShared(id,slot,group=false){const node=document.getElementById(id);const target=root.querySelector(slot);if(!node||!target)return;const element=group?node.closest('.r-group'):node;if(!shared.has(id)||shared.get(id).node!==element){const home=document.createComment('shared '+id);element.before(home);shared.set(id,{node:element,home});}target.append(element);}

  function scopeIcon(value){
    const path=value==='roof'
      ? 'M9.5 4a2 2 0 0 0-1.6.8L1.4 14a1.25 1.25 0 0 0 1 2h19.2a1.25 1.25 0 0 0 1-2l-6.5-9.2a2 2 0 0 0-1.6-.8h-5ZM4 18a1.5 1.5 0 0 0 0 3h16a1.5 1.5 0 0 0 0-3H4Z'
      : 'M10.7 2.5a2 2 0 0 1 2.6 0l9 7.5a1.4 1.4 0 0 1-.9 2.5H20V20a2 2 0 0 1-2 2h-3v-6a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v6H6a2 2 0 0 1-2-2v-7.5H2.6a1.4 1.4 0 0 1-.9-2.5l9-7.5ZM6 11v3h3v-3H6Zm9 0v3h3v-3h-3Z';
    return `<svg class="ext-scope-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" fill-rule="evenodd" d="${path}"/></svg>`;
  }

  const pending=()=>[...files.values()].some(f=>f.encoding||f.uploading||f.error);
  const unassigned=()=>[...files.keys()].filter(k=>k.startsWith('tray:'));
  const canVisit=i=>!busy && (i===0 || (pinsConfirmed() && !!option() && (i===1 || photosReviewable())));
  function go(i){if(!canVisit(i))return;page=i;mapOpen=false;render();const scroller=root?.closest('.r-scroll');if(scroller)scroller.scrollTop=0;root?.querySelector('[aria-current="step"]')?.focus();}
  function assign(from,to){
    if(from===to){selectedPhoto=null;render();return;}
    const photo=files.get(from);if(!photo)return;
    // A video can be the orbital video or supporting media, never one of the eight views.
    if(photo.kind==='video'&&!to.includes(':additional')&&!isVideoKey(to))to=to.split(':')[0]+':video-'+crypto.randomUUID();
    const displaced=files.get(to);files.delete(from);files.set(to,photo);
    // Replacing a view never discards the previous photo: keep it in the tray.
    if(displaced)files.set('tray:'+crypto.randomUUID(),displaced);
    selectedPhoto=referenceViewer?to:unassigned()[0]||null;render();
  }
  function pick(key,multiple=false){const input=root.querySelector('[data-picker]');input.multiple=multiple;input.onchange=()=>{const picked=[...input.files];input.value='';for(const file of picked)void upload(file,key||'tray:'+crypto.randomUUID());};input.click();}

  function deliveryLabel(option){
    const labels={"exteriors_standard":(globalThis.PlatformLanguage?.text("firstmeasure","exteriors_standard_label","Standard · 12 hours") ?? "Standard · 12 hours"),"exteriors_same_day":(globalThis.PlatformLanguage?.text("firstmeasure","exteriors_under_6h_label","Under 6 hours") ?? "Under 6 hours"),"exteriors_priority":(globalThis.PlatformLanguage?.text("firstmeasure","exteriors_under_3h_label","Under 3 hours") ?? "Under 3 hours")};
    return labels[option?.key] || '';
  }
  function deliveryBusyLabel(){
    if (quote?.busy_label === 'We are very busy') return (globalThis.PlatformLanguage?.text("firstmeasure","delivery_very_busy","We are very busy") ?? "We are very busy");
    if (quote?.busy_label === 'We are busy') return (globalThis.PlatformLanguage?.text("firstmeasure","delivery_busy","We are busy") ?? "We are busy");
    if (quote?.busy_label === "We aren't very busy") return (globalThis.PlatformLanguage?.text("firstmeasure","delivery_not_busy","We aren't very busy") ?? "We aren't very busy");
    return (globalThis.PlatformLanguage?.text("firstmeasure","current_delivery_estimate","Current delivery estimate") ?? "Current delivery estimate");
  }
  const label=v=>({"front":(globalThis.PlatformLanguage?.text("firstmeasure","angle_front","Front") ?? "Front"),"front-left":(globalThis.PlatformLanguage?.text("firstmeasure","angle_front_left","Front Left") ?? "Front Left"),"left":(globalThis.PlatformLanguage?.text("firstmeasure","angle_left","Left") ?? "Left"),"back-left":(globalThis.PlatformLanguage?.text("firstmeasure","angle_back_left","Back Left") ?? "Back Left"),"back":(globalThis.PlatformLanguage?.text("firstmeasure","angle_back","Back") ?? "Back"),"back-right":(globalThis.PlatformLanguage?.text("firstmeasure","angle_back_right","Back Right") ?? "Back Right"),"right":(globalThis.PlatformLanguage?.text("firstmeasure","angle_right","Right") ?? "Right"),"front-right":(globalThis.PlatformLanguage?.text("firstmeasure","angle_front_right","Front Right") ?? "Front Right")})[v] || String(v || '');
  const money=n=>window.PlatformCommerce.credit(n);
  const allowed=type=>type==='residential' && P.capabilities?.value?.('firstmeasure.exteriors',false)===true;
  const active=()=>scope==='full_house' && ctx && allowed(ctx.type) && !ctx.ordered;
  const closed=()=>ctx?.closed===true||quote?.ordering_closed===true;
  const option=()=>quote?.options.find(o=>o.key===delivery);
  // Like the roof report's, the price is on the order button and there is no separate Total line.
  const orderLabel=()=>{const q=option();return q?((v0) => globalThis.PlatformLanguage?.text("firstmeasure","ext_order_full_exterior_price",`Order Full Exterior - ${v0}`,{v0}) ?? `Order Full Exterior - ${v0}`)(String(money(q.amount))):(globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_order","Order Full Exterior") ?? "Order Full Exterior");};
  // A structure is covered by an orbital video, or by all eight views.
  const structureReady=i=>orbitVideos(i).some(([,f])=>f.media_id)||views.every(v=>files.get(i+':'+v)?.media_id);
  const ready=()=>!!ctx?.count && Array.from({length:ctx.count},(_,i)=>structureReady(i)).every(Boolean);
  // Single source of truth for whether a Full Structure order can be placed. Every order control
  // (desktop review button, mobile pager, generic submit) must agree with this, and the review
  // page shows the returned reason so a disabled order button is never unexplained.
  function orderBlocker(){
    if(!active())return (globalThis.PlatformLanguage?.text("firstmeasure","ext_choose_full_exterior","Choose Full Exterior to order this report.") ?? "Choose Full Exterior to order this report.");
    if(error)return error;
    if(quoteError)return quoteError;
    if(!quote||!option())return (globalThis.PlatformLanguage?.text("firstmeasure","ext_b564227b7d3de2","Delivery pricing is still loading.") ?? "Delivery pricing is still loading.");
    if(!pinsConfirmed())return (globalThis.PlatformLanguage?.text("firstmeasure","ext_b543835fdc1ff1","Confirm the structure location on the map.") ?? "Confirm the structure location on the map.");
    if(closed()&&delivery!=='exteriors_standard')return (globalThis.PlatformLanguage?.text("firstmeasure","ext_6e21162913b0dc","Expedited delivery is unavailable right now. Choose Standard delivery.") ?? "Expedited delivery is unavailable right now. Choose Standard delivery.");
    const inFlight=[...files.values()].filter(f=>f.encoding||f.uploading).length;
    const noun=list=>list.some(f=>f.kind==='video')?(list.every(f=>f.kind==='video')?'video':'file'):'photo';
    const flying=[...files.values()].filter(f=>f.encoding||f.uploading);
    if(inFlight)return `Waiting for ${inFlight} ${noun(flying)}${inFlight===1?'':'s'} to finish uploading.`;
    const broken=[...files.values()].filter(f=>f.error),failed=broken.length;
    if(failed)return `${failed} ${noun(broken)}${failed===1?'':'s'} failed to upload. Retry or remove ${failed===1?'it':'them'} before ordering.`;
    const loose=unassigned().length;
    if(loose)return `Assign or remove ${loose} unassigned photo${loose===1?'':'s'} before ordering.`;
    if(!ready())return captureMode==='video'?(globalThis.PlatformLanguage?.text("firstmeasure","ext_walkaround_each_structure","Add a video walkaround of each structure before ordering.") ?? "Add a video walkaround of each structure before ordering."):anyVideo()?(globalThis.PlatformLanguage?.text("firstmeasure","ext_walkaround_or_eight","Add a video walkaround or all eight photos of each structure before ordering.") ?? "Add a video walkaround or all eight photos of each structure before ordering."):(globalThis.PlatformLanguage?.text("firstmeasure","ext_85b3a77a8ba1d7","Add all eight required views for each structure before ordering.") ?? "Add all eight required views for each structure before ordering.");
    return '';
  }
  const css=`
  .ext-order{margin:8px 0 14px;color:#344054;font-size:12px}.ext-order *{box-sizing:border-box}.ext-order [hidden]{display:none!important}
  .ext-choices{display:grid;grid-template-columns:1fr 1fr;gap:8px}.ext-choice,.ext-delivery{font:inherit;cursor:pointer;border:1px solid #d0d5dd;border-radius:12px;background:#fff;color:#344054;padding:14px;text-align:left;display:grid;gap:6px}
  .ext-choice strong{font-size:11px;font-weight:900}.ext-choice span,.ext-order p{font-size:12px;line-height:1.5;color:#667085}.ext-choice.selected,.ext-delivery.selected{border-color:var(--primary,#d93025);background:rgba(var(--primary-rgb,217,48,37),.06)}
  .ext-choices.compact .ext-choice{padding:8px 10px}.ext-choices.compact .ext-choice span{display:none}.ext-choices.compact strong{font-size:11px}
  .ext-order [data-reload]{border:0;background:none;color:var(--primary,#d93025);font:inherit;text-decoration:underline;cursor:pointer;padding:3px}.ext-pages{margin-top:14px}.ext-progress{display:flex;justify-content:space-between;gap:6px;font-size:10px;color:#667085;border-bottom:1px solid #eaecf0;padding-bottom:10px;margin-bottom:14px}.ext-progress strong{color:var(--primary,#d93025)}
  .ext-order h3{font-size:16px;margin:0 0 8px}.ext-deliveries{display:grid;gap:8px}.ext-delivery{grid-template-columns:1fr auto;align-items:center}.ext-delivery small{grid-column:1/-1;color:#667085}.ext-busy{padding:12px;background:#f8fafc;border-radius:10px;margin:12px 0}.ext-meter{height:5px;background:linear-gradient(90deg,#39a76c,#e8b751,#d93025);border-radius:6px;margin-top:9px;position:relative}.ext-meter i{position:absolute;top:-3px;height:11px;width:5px;border:1px solid white;background:#344054;border-radius:4px;left:var(--load)}
  .ext-notes{width:100%;min-height:80px;border:1px solid #d0d5dd;border-radius:10px;padding:10px;font:inherit;margin-top:6px}.ext-nav{display:flex;gap:8px;margin-top:14px;position:sticky;bottom:0;background:#fff;padding:10px 0 2px;z-index:4;border-top:1px solid #eaecf0}.ext-nav button{flex:1;border:1px solid #d0d5dd;border-radius:10px;padding:11px;font:inherit;font-weight:700;cursor:pointer;background:#fff;color:#344054}.ext-nav .primary{background:var(--primary,#d93025);color:var(--on-primary,#fff);border-color:transparent}.ext-order button:disabled{opacity:.5;cursor:not-allowed}.ext-error{color:#b42318!important}.ext-summary{padding:14px;background:#f8fafc;border:1px solid #e4e7ec;border-radius:12px;display:grid;gap:10px}.ext-summary div{display:flex;justify-content:space-between;gap:10px}.ext-summary strong{text-align:right}.ext-summary .total{border-top:1px solid #d0d5dd;padding-top:12px;font-size:17px}
  .r-overlay.exteriors-active #rStepReport,.r-overlay.exteriors-choose #rStepReport,.r-overlay.exteriors-active #rExpeditePanel{display:none!important}
  @media(max-width:720px){.r-overlay.mobile-order .ext-progress,.r-overlay.mobile-order .ext-nav{display:none}.r-overlay.mobile-order-location.exteriors-active .ext-order [data-pin-mount],.r-overlay.mobile-order-location.exteriors-active .ext-order [data-notes-mount],.r-overlay.mobile-order-location.exteriors-active .ext-order [data-cc-mount],.r-overlay.mobile-order-location.exteriors-active .ext-order .ext-delivery-heading,.r-overlay.mobile-order-location.exteriors-active .ext-order .r-expedite-panel,.r-overlay.mobile-order-location.exteriors-active .ext-order .ext-price-unit,.r-overlay.mobile-order-location.exteriors-active .ext-map-edit{display:none!important}.r-overlay.mobile-order-details.exteriors-active .ext-order [data-pin-mount],.r-overlay.mobile-order-details.exteriors-active .ext-order [data-confirm-mount],.r-overlay.mobile-order-details.exteriors-active .ext-map-edit{display:none!important}.r-overlay.mobile-order-photos.exteriors-active #rStepCustomer,.r-overlay.mobile-order-photos.exteriors-active #rStepAddress,.r-overlay.mobile-order-photos.exteriors-active #rStepType,.r-overlay.mobile-order-final.exteriors-active #rStepCustomer,.r-overlay.mobile-order-final.exteriors-active #rStepAddress,.r-overlay.mobile-order-final.exteriors-active #rStepType{display:none!important}}
  .ext-progress button{flex:1;border:0;border-bottom:2px solid transparent;background:none;padding:8px 2px;font:inherit;font-size:11px;cursor:pointer;color:#667085;min-height:38px}.ext-progress button[aria-current=step]{color:var(--primary,#d93025);border-color:currentColor;font-weight:700}.ext-progress{padding:0;gap:4px}
  .r-overlay.exteriors-active:not(.mobile-order) .r-left-bottom{display:flex}.r-overlay.exteriors-details:not(.mobile-order) #rStepCustomer,.r-overlay.exteriors-details:not(.mobile-order) #rStepAddress{display:none!important}
  .ext-toolbar{display:flex;align-items:center;gap:8px;margin:12px 0}.ext-tool{border:1px solid #d0d5dd;border-radius:9px;background:white;color:#344054;font:inherit;padding:9px 12px;cursor:pointer;min-height:38px}.ext-toolbar .ext-tool{flex:1}.ext-toolbar select{min-width:0;max-width:45%;font:inherit;padding:9px;border:1px solid #d0d5dd;border-radius:9px}
  .ext-toolbar .ext-drop-zone{display:flex;flex-direction:column;align-items:center;gap:6px;padding:18px 12px;border:2px dashed #98a2b3;border-radius:12px;background:#f8fafc;text-align:center}.ext-drop-zone>i{font-size:22px;color:var(--primary,#d93025)}.ext-drop-zone span,.ext-drop-zone small{color:#667085}.ext-drop-zone:hover,.ext-order.is-file-drag .ext-drop-zone{border-color:var(--primary,#d93025);background:rgba(var(--primary-rgb,217,48,37),.08)}.ext-order.is-file-drag .ext-photo-grid{outline:2px dashed var(--primary,#d93025);outline-offset:4px;border-radius:10px}
  .ext-photo-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}.ext-view{position:relative;min-width:0;min-height:82px;border:1px dashed #cbd5e1;border-radius:10px;background:#f8fafc;overflow:hidden}.ext-view>button{width:100%;height:100%;min-height:82px;padding:8px 3px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;border:0;background:none;color:#475467;font:inherit;font-size:11px;cursor:pointer}.ext-view .ext-plus{font-size:22px;line-height:1;color:var(--primary,#d93025)}.ext-view.done{border:1px solid var(--primary,#d93025)}.ext-view.has-photo>button[data-view]{justify-content:end;padding:0}.ext-view img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}.ext-view .ext-caption{position:relative;z-index:1}.ext-view.has-photo .ext-caption{width:100%;padding:5px 2px;background:rgba(16,24,40,.78);color:white}.ext-view.selected{outline:2px solid var(--primary,#d93025);outline-offset:1px}.ext-view .ext-remove{position:absolute;right:3px;top:3px;z-index:2;width:32px;height:32px;min-height:0;padding:0;background:white;border-radius:50%;color:#344054;box-shadow:0 1px 4px #0003;font-size:17px}.ext-house{display:flex;flex-direction:column;align-items:center;justify-content:center;color:var(--primary,#d93025);font-size:9px;gap:3px}.ext-house svg{width:62px;height:48px;max-width:80%}.ext-street{margin:7px 0 12px;padding:5px;background:#eef1f5;border-radius:6px;text-align:center;letter-spacing:1px;font-size:9px;color:#667085}.ext-count{display:flex;justify-content:space-between;gap:8px;align-items:center;margin:8px 0;font-size:11px}.ext-count strong{color:var(--primary,#d93025)}
  .ext-tray{padding:10px;background:#f8fafc;border:1px solid #e4e7ec;border-radius:10px;margin:10px 0}.ext-tray p{margin:0 0 8px}.ext-thumbs{display:flex;gap:7px;overflow-x:auto;padding:3px 2px 6px}.ext-thumb{flex:0 0 72px;min-width:0}.ext-thumb>button:first-child{position:relative;width:72px;height:58px;padding:0;border:2px solid transparent;border-radius:8px;overflow:hidden;background:#e4e7ec;cursor:pointer}.ext-thumb.selected>button:first-child{border-color:var(--primary,#d93025)}.ext-thumb img{width:100%;height:100%;object-fit:cover}.ext-thumb small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10px}.ext-thumb .ext-tool{padding:3px;min-height:28px;font-size:10px;width:100%;margin-top:3px}.ext-selection img{width:42px;height:42px;border-radius:6px;object-fit:cover;float:left;margin-right:8px}.ext-selection strong{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ext-selection{padding:9px;border-radius:9px;background:rgba(var(--primary-rgb,217,48,37),.07);line-height:1.5;margin:8px 0}.ext-selection .ext-tool{margin:5px 4px 0 0;padding:5px 8px;font-size:11px;min-height:32px}.ext-order details{margin-top:12px}.ext-order summary{cursor:pointer;padding:8px 0;font-weight:600}.ext-pin-confirm{display:flex;align-items:center;gap:8px;margin:12px 0;padding:12px;border:1px solid #d0d5dd;border-radius:10px;cursor:pointer}.ext-pin-confirm input{accent-color:var(--primary,#d93025);width:18px;height:18px;flex-shrink:0}.ext-map-return{display:none}
  .ext-choices[hidden]{display:none!important}
  .ext-choice-wrap{position:relative}.ext-choice-wrap .ext-choice{width:100%;height:100%;padding:12px 30px 12px 12px}.ext-choice-wrap>.ext-choice-info{position:absolute;right:7px;top:50%;transform:translateY(-50%);border:0;padding:0;cursor:pointer}.ext-choice strong{display:flex;align-items:center;gap:6px}.ext-scope-icon{width:14px;height:14px;flex-shrink:0;display:block}.r-order-select>.ext-scope-icon{position:absolute;left:9px;pointer-events:none}.ext-choice strong>i{font-size:11px}.ext-info{font:inherit;border:0;background:none;color:var(--primary,#d93025);cursor:pointer;padding:8px 0}.ext-delivery-heading{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:12px}.ext-delivery-heading h3{margin:0}.ext-price-unit{font-size:10px!important;margin:6px 0}.ext-order #rConfirm{margin:10px 0;cursor:pointer}.ext-map-edit{display:none}.ext-test-notice{padding:10px;border:1px solid #e6c778;border-radius:8px;background:#fffaeb;color:#754b0d!important}.ext-order [data-notes-mount] .r-group{margin-top:12px}.ext-order [data-cc-mount] .r-group{margin-top:12px}
  @media(max-width:720px){.ext-map-edit{display:block;width:100%;margin:8px 0}.ext-order #rConfirm{display:flex!important}.ext-choice strong,.ext-choices.compact strong{font-size:12px}.ext-choice-wrap .ext-choice{min-height:54px;padding:12px 30px 12px 12px}}
  @media(max-width:420px){.ext-order .r-expedite-options{grid-template-columns:1fr}.ext-order .r-expedite-btn{min-height:64px}}
  .ext-order button:focus-visible,.ext-order select:not(.r-order-select select):focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:3px}
  @media(max-width:720px){.r-overlay.exteriors-map .r-overview-details{display:none!important}.r-overlay.exteriors-map .r-right{display:flex!important;width:100%;flex:1;min-height:0}.r-overlay.exteriors-map .ext-map-return{display:block;position:absolute;bottom:18px;left:50%;transform:translateX(-50%);z-index:200;border:0;border-radius:12px;padding:14px 22px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font:inherit;font-weight:700;box-shadow:0 3px 16px #0003;white-space:nowrap}}
  `;
  injectCSS('exterior-order',css);
  injectCSS('exterior-photo-workspace',`.ext-view.drop-target{outline:3px solid var(--primary,#d93025);background:rgba(var(--primary-rgb,217,48,37),.1)}`);
  injectCSS('exterior-orbital-capture',`
    @property --ext-sweep{syntax:'<angle>';inherits:false;initial-value:0deg}
    .ext-orbit{position:relative;height:214px;display:grid;place-items:center;perspective:900px;overflow:hidden;border-radius:18px;background:radial-gradient(120% 90% at 50% 0,color-mix(in srgb,var(--primary,#d93025) 4%,white) 0,color-mix(in srgb,var(--primary,#d93025) 10%,white) 100%)}
    .ext-orbit .ext-orbit-world{transform:translateY(-12px) rotateX(-27deg) rotateY(-32deg);scale:1.12;transition:none}
    .ext-orbit-lawn{left:-90px;top:-62px;width:260px;height:260px;border-radius:50%;background:radial-gradient(closest-side,color-mix(in srgb,var(--primary,#d93025) 16%,white) 0,color-mix(in srgb,var(--primary,#d93025) 16%,white) 62%,transparent 100%);transform:translateY(1px) rotateX(90deg)}
    .ext-orbit-ring,.ext-orbit-trail{left:-65px;top:-37px;width:210px;height:210px;border-radius:50%;box-sizing:border-box;transform:rotateX(90deg)}
    .ext-orbit-ring{border:2px dashed color-mix(in srgb,var(--primary,#d93025) 45%,white)}
    .ext-orbit-trail{background:conic-gradient(from 180deg,transparent calc(360deg - var(--ext-sweep)),var(--primary,#d93025) 0);-webkit-mask:radial-gradient(closest-side,#0000 calc(100% - 5px),#000 calc(100% - 4px));mask:radial-gradient(closest-side,#0000 calc(100% - 5px),#000 calc(100% - 4px));animation:extOrbitSweep 10s linear infinite}
    .ext-orbit .ext-path{width:58px;left:11px;top:140px;transform:rotateX(90deg);background:#98a2b3;font-size:8px;font-weight:700;letter-spacing:1.5px;height:16px;line-height:16px;border-radius:3px}
    .ext-orbit-arm{left:40px;top:68px;width:0;height:0;transform-style:preserve-3d;animation:extOrbitArm 10s linear infinite}
    .ext-orbit-arm,.ext-orbit-arm *{backface-visibility:visible}
    .ext-orbit-cone{position:absolute;left:-34px;top:-36px;width:68px;height:72px;transform:translateY(-1px) translateZ(68px) rotateX(90deg);clip-path:polygon(50% 100%,0 0,100% 0);background:linear-gradient(to top,color-mix(in srgb,var(--primary,#d93025) 60%,transparent),color-mix(in srgb,var(--primary,#d93025) 8%,transparent))}
    .ext-orbit-walker{position:absolute;left:0;top:0;width:0;height:0;transform:translateZ(105px);transform-style:preserve-3d}
    .ext-orbit-bill{position:absolute;left:-9px;bottom:0;width:18px;height:32px;transform-origin:50% 100%;transform:rotateY(32deg) rotateX(27deg);animation:extOrbitBill 10s linear infinite}
    .ext-orbit-bob{animation:extOrbitBob .5s ease-in-out infinite alternate}.ext-orbit-bob svg{display:block;overflow:visible;animation:extOrbitFace 10s step-end infinite}
    .ext-orbit-leg{transform-box:fill-box;transform-origin:50% 0;animation:extOrbitStride .5s ease-in-out infinite alternate}.ext-orbit-leg+.ext-orbit-leg{animation-direction:alternate-reverse}
    .ext-orbit-rec{position:absolute;left:12px;top:12px;z-index:2;display:flex;align-items:center;gap:6px;padding:5px 10px;border-radius:999px;background:#101828d9;color:#fff;font-size:11px;font-weight:800;letter-spacing:1px}
    .ext-orbit-rec i{width:8px;height:8px;border-radius:50%;background:#f04438;animation:extOrbitBlink 1.1s steps(2,jump-none) infinite}
    .ext-orbit-done{position:absolute;right:12px;top:12px;z-index:2;display:flex;align-items:center;gap:6px;padding:5px 10px;border-radius:999px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:11px;font-weight:700;opacity:0;animation:extOrbitDone 10s linear infinite}
    .ext-orbit-dot{left:34px;top:62px;width:12px;height:12px;border-radius:50%;background:var(--primary,#d93025);box-shadow:0 0 0 3px color-mix(in srgb,var(--primary,#d93025) 20%,transparent);transform:rotateY(var(--a)) translateZ(105px) rotateX(90deg);animation:extOrbitDot 4s linear infinite;animation-delay:calc(var(--i)*.5s - 4s)}
    @keyframes extOrbitArm{0%{transform:rotateY(0deg)}88%,100%{transform:rotateY(360deg)}}
    @keyframes extOrbitBill{0%{transform:rotateY(0deg) rotateY(32deg) rotateX(27deg)}88%,100%{transform:rotateY(-360deg) rotateY(32deg) rotateX(27deg)}}
    @keyframes extOrbitSweep{0%{--ext-sweep:0deg}88%,100%{--ext-sweep:360deg}}
    @keyframes extOrbitDone{0%,87%{opacity:0;translate:0 6px}90%,97%{opacity:1;translate:0 0}100%{opacity:0;translate:0 0}}
    @keyframes extOrbitFace{0%{scale:1 1}7.8%{scale:-1 1}51.8%,100%{scale:1 1}}
    @keyframes extOrbitBlink{50%{opacity:.2}}
    @keyframes extOrbitBob{to{translate:0 -1.5px}}
    @keyframes extOrbitStride{from{rotate:-20deg}to{rotate:20deg}}
    @keyframes extOrbitDot{0%,10%{transform:rotateY(var(--a)) translateZ(105px) rotateX(90deg) scale(1.5);background:#e8b751;box-shadow:0 0 0 4px #e8b75155}22%,100%{transform:rotateY(var(--a)) translateZ(105px) rotateX(90deg) scale(1);background:var(--primary,#d93025);box-shadow:0 0 0 3px color-mix(in srgb,var(--primary,#d93025) 20%,transparent)}}
    .ext-order .ext-orbit-intro{display:flex;flex-direction:column;gap:14px;font-size:14px;color:#344054}
    .ext-order .ext-orbit-intro h3{font-size:23px;line-height:1.2;letter-spacing:-.6px;margin:0}
    .ext-order .ext-orbit-intro>p{margin:0;font-size:14px;line-height:1.5;color:#475467}
    .ext-order .ext-orbit-steps{margin:0;padding:0;list-style:none;display:grid;gap:10px;counter-reset:orbit}
    .ext-order .ext-orbit-steps li{counter-increment:orbit;display:grid;grid-template-columns:26px minmax(0,1fr);gap:10px;align-items:start;font-size:13px;line-height:1.45;color:#475467}
    .ext-order .ext-orbit-steps li::before{content:counter(orbit);width:26px;height:26px;border-radius:50%;background:color-mix(in srgb,var(--primary,#d93025) 12%,white);color:var(--primary,#d93025);font-weight:800;font-size:12px;display:grid;place-items:center}
    .ext-order .ext-orbit-steps b{color:#1d2939}
    .ext-orbit-actions{display:grid;gap:8px}
    /* Spend available height between instructions, not on fixed viewport-sized gutters. */
    .mobile-order .r-scroll:has(>.ext-has-fill){display:flex;flex-direction:column;scrollbar-gutter:auto}
    .mobile-order #rExteriorOrder.ext-has-fill,.mobile-order .ext-pages:has(>.ext-fill-intro){display:flex;flex-direction:column;flex:1 0 auto;margin:0}
    .mobile-order .ext-order .ext-fill-intro{flex:1 0 auto;gap:0}
    .mobile-order .ext-fill-intro>h3,.mobile-order .ext-fill-intro>p{flex:none;margin:0 0 16px}
    .mobile-order .ext-fill-intro>.ext-orbit{flex:none}
    .mobile-order .ext-fill-intro>.ext-orbit-steps,.mobile-order .ext-fill-intro>.ext-intro-middle{display:flex;flex-direction:column;justify-content:flex-start;flex:1 0 auto;gap:14px;padding:18px 0 16px;margin:0}
    .mobile-order .ext-fill-intro>.ext-orbit-actions{flex:none;gap:8px}
    .mobile-order .ext-order .ext-fill-intro>.ext-orbit-switch{flex:none;margin:4px auto 0;padding:6px 0;min-height:36px}
    .ext-order .ext-intro-middle{display:flex;flex-direction:column;gap:14px;counter-reset:orbit}.ext-order .ext-intro-middle>.ext-orbit-steps{display:contents}
    .ext-order .ext-structure-pills{display:flex;flex-wrap:wrap;gap:8px;padding:3px}
    .ext-order .ext-structure-pill{border:1px solid #d0d5dd;border-radius:999px;background:#fff;color:#344054;font:inherit;font-size:13px;font-weight:600;padding:7px 14px;min-height:36px;cursor:pointer}
    .ext-order .ext-structure-pill[aria-pressed=true]{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
    .ext-order .ext-structure-pill:focus-visible{outline-offset:1px}
    .mobile-order .ext-order .ext-extras-dock{position:sticky;bottom:0;z-index:5;margin:12px 0 0;padding:8px 0;background:#fff}
    .r-overlay.mobile-order .r-scroll:has(>#rExteriorOrder.ext-has-dock){display:flex;flex-direction:column;scrollbar-gutter:auto;scrollbar-width:none}
    .r-overlay.mobile-order .r-scroll:has(>#rExteriorOrder.ext-has-dock)::-webkit-scrollbar{display:none}
    .r-overlay.mobile-order .r-scroll:has(>#rExteriorOrder.ext-has-dock)>*{flex-shrink:0}
    .r-overlay.mobile-order .r-scroll>#rExteriorOrder.ext-has-dock,.r-overlay.mobile-order #rExteriorOrder.ext-has-dock>.ext-pages,.r-overlay.mobile-order #rExteriorOrder.ext-has-dock .ext-pages>:where(.ext-summary-guide){display:flex;flex-direction:column;flex:1 0 auto}
    .r-overlay.mobile-order .ext-order .ext-extras-dock{margin:auto 0 0;padding:8px 0 0}
    .r-overlay.mobile-order .ext-order .ext-extras-dock::before{content:'';position:absolute;left:0;right:0;top:-12px;height:12px;background:linear-gradient(rgba(255,255,255,0),#fff);pointer-events:none}
    .mobile-order .ext-order .ext-extras-dock .ext-extra-drop{min-height:68px;flex-direction:row;gap:10px;padding:8px 14px;border-radius:14px}
    .mobile-order .ext-order .ext-extras-dock .ext-extra-drop>i{font-size:20px}.mobile-order .ext-order .ext-extras-dock .ext-extra-drop strong{font-size:15px}.mobile-order .ext-order .ext-extras-dock .ext-extra-drop span{font-size:13px}

    .ext-order .ext-orbit-primary,.ext-order .ext-orbit-secondary{min-height:50px;border-radius:14px;font:inherit;font-size:15px;font-weight:700;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:10px;padding:10px 16px}
    .ext-order .ext-orbit-primary{border:0;background:var(--primary,#d93025);color:var(--on-primary,#fff)}.ext-order .ext-orbit-primary:active{transform:scale(.98)}
    .ext-order .ext-orbit-secondary{border:1px solid color-mix(in srgb,var(--primary,#d93025) 28%,white);background:#fff;color:var(--primary-readable,var(--primary,#d93025));font-weight:600;min-height:46px}
    .ext-order .ext-orbit-switch{display:block;margin:4px auto 0;border:0;background:none;color:#475467;font:inherit;font-size:13px;text-decoration:underline;text-underline-offset:3px;padding:10px;cursor:pointer;min-height:44px}
    .ext-order .ext-photo-warning{display:grid;grid-template-columns:auto minmax(0,1fr);gap:10px;align-items:start;margin:0;padding:12px;border:1px solid #e6c778;border-radius:12px;background:#fffaeb;color:#754b0d;font-size:13px;line-height:1.45}.ext-photo-warning>i{margin-top:2px}
    .ext-order .ext-summary-guide>.ext-photo-warning{margin:16px 0 4px}
    .ext-order .ext-video-hint{font-size:14px;line-height:1.45;color:#475467;margin:0 0 4px}
    .ext-video-summary .ext-orbit-intro{margin-bottom:20px}.ext-video-summary .ext-summary-group h4 button{margin-left:14px}
    .ext-capture-heading .ext-rec-guide{overflow:hidden}.ext-capture-heading .ext-rec-guide .ext-orbit{width:104px;height:98px;background:none;border-radius:0}
    .ext-capture-heading .ext-rec-guide .ext-orbit-world{scale:.37;transform:translateY(-30px) rotateX(-27deg) rotateY(-32deg)}
    .ext-rec-guide .ext-orbit-rec,.ext-rec-guide .ext-orbit-done{display:none}
    .ext-rec:not(.recording) .ext-rec-guide *{animation-play-state:paused}
    .ext-rec .ext-rec-shutter{background:#fff;outline-color:#d92d20;display:grid;place-items:center;padding:0}
    .ext-rec-shutter i{display:block;width:30px;height:30px;border-radius:50%;background:#d92d20;transition:width .18s,height .18s,border-radius .18s}
    .ext-rec.recording .ext-rec-shutter i,.ext-rec.paused .ext-rec-shutter i{width:20px;height:20px;border-radius:5px}
    .ext-rec-badge{position:absolute;top:12px;left:12px;z-index:3;display:flex;align-items:center;gap:7px;padding:6px 11px;border-radius:999px;background:#101828d9;color:#fff;font-size:13px;font-weight:700;font-variant-numeric:tabular-nums}.ext-rec-badge[hidden]{display:none}
    .ext-rec-badge i{width:9px;height:9px;border-radius:50%;background:#f04438;animation:extOrbitBlink 1.1s steps(2,jump-none) infinite}
    .ext-rec.paused .ext-rec-badge i{animation:none;border-radius:2px;background:#fdb022}
    .ext-rec-hint{position:absolute;top:12px;left:12px;right:12px;z-index:2;padding:8px 12px;border-radius:12px;background:#101828b8;color:#fff;font-size:12px;line-height:1.4;text-align:center;pointer-events:none}.ext-rec-hint:empty{display:none}
    .ext-rec [data-rec-forward].is-hidden{visibility:hidden}
    .ext-thumb-video{position:absolute;left:4px;bottom:4px;display:flex;align-items:center;gap:4px;padding:2px 6px;border-radius:999px;background:#101828cc;color:#fff;font-size:10px;font-weight:700;line-height:1.4;pointer-events:none}.ext-thumb-video[hidden]{display:none}.ext-thumb-video i{font-size:8px}
    .ext-thumb-busy [data-upload-progress]{position:absolute;left:0;right:0;bottom:5px;text-align:center;color:#fff;font-size:10px;font-weight:700}
    .ext-photo-tile.is-video.uploading .ext-thumb-video{display:none}
    .ext-review-videos{display:flex;gap:8px;overflow-x:auto;margin-bottom:12px}.ext-review-video{position:relative;flex:0 0 104px;height:78px;border-radius:10px;overflow:hidden;background:#1d2939}.ext-review-video img{width:100%;height:100%;object-fit:cover;display:block}.ext-review-video span{position:absolute;left:5px;bottom:5px;display:flex;align-items:center;gap:5px;padding:2px 7px;border-radius:999px;background:#101828cc;color:#fff;font-size:10px;font-weight:700}.ext-review-video span i{font-size:8px}
    .ext-video-preview{position:fixed;inset:0;z-index:2147483500;display:grid;place-items:center;padding:16px;background:#101828f2}.ext-video-preview video{max-width:100%;max-height:calc(100dvh - 32px);border-radius:12px;background:#000}.ext-video-preview button{position:absolute;top:max(14px,env(safe-area-inset-top,0px));right:14px;width:40px;height:40px;border:0;border-radius:50%;background:#fff;color:#1d2939;font-size:22px;line-height:1;cursor:pointer}
    @media(min-width:721px){.ext-order .ext-extra-drop{min-height:120px}.ext-order .ext-summary-tiles{grid-template-columns:repeat(auto-fill,minmax(76px,1fr))}}
    @media(prefers-reduced-motion:reduce){.ext-orbit *,.ext-orbit-rec i,.ext-rec-badge i{animation:none!important}.ext-orbit-arm{transform:rotateY(55deg)}.ext-orbit-bill{transform:rotateY(-55deg) rotateY(32deg) rotateX(27deg)}.ext-orbit-bob svg{scale:-1 1}.ext-orbit-trail{--ext-sweep:55deg}}
  `);
  // The order was opened for this scope (an announcement's Try It Now), or for none: it answers the Roof or Full Exterior choice once the choice is offered.
  function applyPreferredScope(){if(!preferredScope||!ctx||scope||ctx.ordered||!ctx.orderWorkflow||!allowed(ctx.type))return;scope=preferredScope;preferredScope=null;page=0;ctx.hideInfo?.();if(scope==='full_house'){ctx.setPinConfirmed?.(false);ctx.locationConfirmed=false;}ctx.refresh();}
  function reset(){photosFromVideo=false;resetGuide();removePhotoWorkspace();deskLeaving?.cancel();deskLeaving=null;deskNode?.remove();deskNode=null;deskShown=false;deskTray='';deskPhotosDone=false;deskRows.clear();document.getElementById('rOverlay')?.classList.remove('exteriors-capture');workspaceSuspended=false;workspaceFilter='all';document.getElementById('rScopeSelect')?.remove();restoreShared();shared.clear();selectedPhoto=null;structure=0;confirmedPins=null;pinSignature='';mapOpen=false;document.getElementById('rOverlay')?.classList.remove('exteriors-map','exteriors-details');document.getElementById('extMapReturn')?.remove();generation++;for(const f of files.values())if(f.url)URL.revokeObjectURL(f.url);files.clear();scope=null;page=0;quote=null;quoteError='';stopQuoteRetry();delivery='exteriors_standard';busy=false;error='';notes='';lastType='';lastCount=0;root?.remove();root=null;}
  // Prices wait while an address is typed but not yet placed on the map (a half-typed address cannot be priced).
  // Connection and server failures retry twice; what is left shows under Delivery with Retry, never as a banner.
  const stopQuoteRetry=()=>{if(quoteTimer)clearTimeout(quoteTimer);quoteTimer=0;};
  function scheduleQuote(){stopQuoteRetry();if(!ctx||!ctx.type||!allowed(ctx.type)||(!(ctx.pins||[]).length&&String(ctx.getAddress?.()||'').trim()))return;void load();}
  async function load(attempt=0){stopQuoteRetry();const gen=generation;quoteError='';quoteLoading++;let retry=false;
    try{const {res,data}=await P.util.postAction('exteriors_quote',{project_type:ctx.type,structure_count:Math.max(1,ctx.count),address:ctx.getAddress?.()||'',pins:JSON.stringify(ctx.pins||[])});if(gen!==generation)return;
      if(!data?.success){const failure=Error(data?.message||'');failure.retry=!data||!res||res.status>=500;throw failure;}
      quote=data;if(!quote.options?.some(o=>o.key===delivery))delivery='exteriors_standard';}
    catch(e){if(gen!==generation)return;if(e?.retry!==false&&attempt<2){retry=true;quoteTimer=setTimeout(()=>{quoteTimer=0;if(gen===generation)void load(attempt+1);},1500*(attempt+1));}
      else quoteError=(e?.retry===false&&e.message)||(globalThis.PlatformLanguage?.text("firstmeasure","ext_prices_unavailable","We couldn’t load Full Exterior prices. Check your connection, then try again.") ?? "We couldn’t load Full Exterior prices. Check your connection, then try again.");}
    finally{quoteLoading--;}
    if(!retry)render();}
  function reviewPhotosUI(){
    const layout=['back-left','back','back-right','left',null,'right','front-left','front','front-right'];
    const uploaded=[...files].filter(([k,f])=>!k.startsWith('tray:')&&f.media_id);
    const videos=uploaded.filter(([k])=>isVideoKey(k)).length,primary=uploaded.filter(([k])=>!k.includes(':additional')&&!isVideoKey(k)).length;
    // A structure covered by video shows its segments; the eight-view grid appears only where photos are in play.
    const showsGrid=i=>!orbitVideos(i).some(([,f])=>f.media_id)||views.some(v=>files.has(i+':'+v));
    const gridCount=Array.from({length:ctx.count},(_,i)=>showsGrid(i)).filter(Boolean).length;
    const strip=i=>{const takes=orbitVideos(i).filter(([,f])=>f.media_id);return takes.length?`<div class="ext-review-videos" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_video_walkaround","Video walkaround") ?? "Video walkaround")}">${takes.map(([,f])=>`<div class="ext-review-video"><img src="${esc(referenceThumbnail(f))}" alt=""><span><i class="fas fa-play" aria-hidden="true"></i>${f.duration?clock(f.duration*1000):(globalThis.PlatformLanguage?.text("firstmeasure","ext_d534be829e3219","Video") ?? "Video")}</span></div>`).join('')}</div>`:'';};
    return `<section class="ext-review-section ext-summary-guide" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_be4cfb58b9c4d7","Photos") ?? "Photos")}">${Array.from({length:ctx.count},(_,i)=>`${ctx.count>1?`<h4>${((v0) => globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_structure_heading",`Structure ${v0}`,{v0}) ?? `Structure ${v0}`)(i+1)}</h4>`:''}${strip(i)}${!showsGrid(i)?'':`<div class="ext-photo-grid">${layout.map(v=>{if(!v)return `<div class="ext-house">${houseModel()}</div>`;const f=files.get(i+':'+v);return `<div class="ext-view ext-review-view ${f?'has-photo':''} ${f?.media_id?'done':''}">${f?`<img src="${esc(referenceThumbnail(f))}" alt="${((v1,v2) => globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_structure_angle_alt",`Structure ${v1}, ${v2}`,{v1,v2}) ?? `Structure ${v1}, ${v2}`)(i+1,esc(label(v)))}">`:''}<span class="ext-caption">${label(v)}</span></div>`;}).join('')}</div>`}`).join('')}<div class="ext-summary">${videos?`<div><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_video_walkaround","Video walkaround") ?? "Video walkaround")}</span><strong>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","video_segment_count","Video segments: {count}",{count:videos}) ?? `Video segments: ${videos}`)}</strong></div>`:''}${gridCount?`<div><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_bf0345adc5299e","Required angles") ?? "Required angles")}</span><strong>${primary} / ${gridCount*8}</strong></div>`:''}<div><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","additional_media","Additional photos and videos") ?? "Additional photos and videos")}</span><strong>${uploaded.length-primary-videos}</strong></div><div><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","total_files","Total files") ?? "Total files")}</span><strong>${uploaded.length}</strong></div></div></section>`;
  }
  function mobileOrderFoot(){
    const blocker=orderBlocker();
    return `${blocker?`<p class="ext-order-blocker ext-test-notice" role="status" data-order-blocker>${esc(blocker)}</p>`:''}`;
  }
  function photoUI(){
    structure=Math.max(0,Math.min(structure,ctx.count-1));
    if(ctx.mobileOrder&&!photoSummary)return cameraStage()?'<div data-guide-mount></div>':captureMode==='video'?videoIntroUI():photoIntroUI();
    if(captureMode==='video')return videoSummaryUI();
    const count=views.filter(v=>files.get(structure+':'+v)?.media_id).length;
    const order=['back-left','back','back-right','left',null,'right','front-left','front','front-right'];
    const selection=selectedPhoto&&files.get(selectedPhoto);
    const grid=`<h3>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_8d70961775865d","Add your exterior photos") ?? "Add your exterior photos")}</h3><p>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_a758edd5a86c46","Eight views per house. Left and right are as you face the house from the street.") ?? "Eight views per house. Left and right are as you face the house from the street.")}</p><div class="ext-toolbar">${String(ctx.count>1?`<div class="ext-structure-pills" role="group" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_0dc366a939cb1d","Structure") ?? "Structure")}">${Array.from({length:ctx.count},(_,i)=>`<button type="button" class="ext-structure-pill" data-structure-pill="${i}" aria-pressed="${i===structure}">${((v2) => globalThis.PlatformLanguage?.htmlText("firstmeasure","m_10390ed58d9d2e",`Structure ${v2}`,{v2}) ?? `Structure ${v2}`)(i+1)}</button>`).join('')}</div>`:'')}</div><input type="file" accept="image/jpeg,image/png,image/webp" data-picker hidden><div class="ext-count"><span>${String(ctx.count>1?(globalThis.PlatformLanguage?.htmlText("firstmeasure","structure_number","Structure {number}",{number:structure+1}) ?? `Structure ${structure+1}`):(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_94e36843761633","Photo positions") ?? "Photo positions"))}</span><strong role="status">${((v2) => globalThis.PlatformLanguage?.htmlText("firstmeasure","m_cbe79335d5c117",`${v2} of 8 ready`,{v2}) ?? `${v2} of 8 ready`)(count)}</strong></div>
    ${String(selection?`<div class="ext-selection">${selection.url?`<img src="${selection.url}" alt="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_a41e0c05153e74","Selected photo") ?? "Selected photo")}">`:""}<strong>${esc(selection.name)}</strong>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_a32cdb9d1056f2","Tap a position below to assign.") ?? "Tap a position below to assign.")}<br><button type="button" class="ext-tool" data-additional>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_05a79c7def4dac","Keep as extra") ?? "Keep as extra")}</button><button type="button" class="ext-tool" data-cancel-selection>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_59741c3f6d31f8","Deselect") ?? "Deselect")}</button>${selection.error?`<button type="button" class="ext-tool" data-retry-selected>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_0dd87f826c8c39","Retry upload") ?? "Retry upload")}</button>`:''}</div>`:'')}
    <div class="ext-photo-grid">${String(order.map(v=>{if(!v)return `<div class="ext-house"><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_9506f115fde6af","BACK") ?? "BACK")}</span><svg viewBox="0 0 80 60" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_9e22418c14100e","House viewed from above, front at bottom") ?? "House viewed from above, front at bottom")}" role="img"><rect x="14" y="7" width="52" height="42" rx="4" fill="currentColor" opacity=".12"/><path d="M14 7L40 18L66 7M40 18V38M14 49L40 38L66 49" fill="none" stroke="currentColor" stroke-width="2"/><rect x="32" y="45" width="16" height="10" rx="2" fill="currentColor"/></svg><strong>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_4042bd99ed30d1","FRONT ↓") ?? "FRONT ↓")}</strong></div>`;
    const key=structure+':'+v,f=files.get(key);return `<div class="ext-view ${f?'has-photo':''} ${f?.media_id?'done':''} ${selectedPhoto===key?'selected':''}"><button type="button" data-view="${key}" aria-label="${f ? (globalThis.PlatformLanguage?.htmlText("firstmeasure","select_angle_photo","Select {angle} photo",{angle:label(v)}) ?? `Select ${label(v)} photo`) : (globalThis.PlatformLanguage?.htmlText("firstmeasure","upload_angle_photo","Upload {angle} photo",{angle:label(v)}) ?? `Upload ${label(v)} photo`)}" aria-pressed="${selectedPhoto===key}">${f&&referenceThumbnail(f)?`<img src="${esc(referenceThumbnail(f))}" alt="">`:!f?'<span class="ext-plus" aria-hidden="true">＋</span>':''}<span class="ext-caption">${label(v)}${f?`<br>${f.uploading?(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_5ce44dd77dae78","Uploading…") ?? "Uploading…"):f.error?(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_731dc6e3f07ab1","Retry upload") ?? "Retry upload"):f.media_id?'✓':''}`:''}</span></button>${f?`<button type="button" class="ext-remove" data-remove="${key}" aria-label="${((v1) => globalThis.PlatformLanguage?.htmlText("firstmeasure","m_94fef39d56d52f",`Remove ${v1} photo`,{v1}) ?? `Remove ${v1} photo`)(label(v))}">×</button>`:''}</div>`;}).join(''))}</div><div class="ext-street">${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_0978cf3656f92e","FRONT OF HOUSE · STREET") ?? "FRONT OF HOUSE · STREET")}</div>

`;
    if(!ctx.mobileOrder)return grid+`<section class="ext-summary-guide">${extrasUI()}</section>`;
    const walkaround=Array.from({length:ctx.count},(_,i)=>orbitVideos(i).length?videoGroup(i):'').join('');
    const overview=grid.slice(grid.indexOf('<div class="ext-toolbar">')).replace(/<div class="ext-count">[\s\S]*?<\/div>/,'').replace(/<div class="ext-house">[\s\S]*?<\/div>/,`<div class="ext-house">${houseModel()}</div>`);
    return `<section class="ext-summary-guide">${overview}${walkaround}${views.map(v=>summaryGroup(structure+':'+v,label(v))).join('')}${extrasGroup()}${extrasDrop(true)}</section>`;
  }
  function mountSummaryTiles(){
    root.querySelectorAll('[data-summary-tiles]').forEach(grid=>{
      const key=grid.dataset.summaryTiles,photos=key?anglePhotos(key):[...files].filter(([k,f])=>k.startsWith('tray:')||(k.includes(':additional')&&!f.angleKey));
      mountPhotoTiles(grid,photos,key,key?key.split(':')[1]:'additional');
      if(!photos.length){const empty=document.createElement('p');empty.className='ext-summary-empty';empty.textContent=key?(globalThis.PlatformLanguage?.text("firstmeasure","ext_no_photos_yet","No photos yet") ?? "No photos yet"):(globalThis.PlatformLanguage?.text("firstmeasure","ext_678d7d1afa2c16","Nothing added yet") ?? "Nothing added yet");grid.after(empty);}
    });
    root.querySelectorAll('[data-video-tiles]').forEach(grid=>{
      const takes=orbitVideos(Number(grid.dataset.videoTiles));mountPhotoTiles(grid,takes,'','video');
      if(!takes.length){const empty=document.createElement('p');empty.className='ext-summary-empty';empty.textContent=(globalThis.PlatformLanguage?.text("firstmeasure","m_6e81feb28a2b17","No video yet") ?? "No video yet");grid.after(empty);}
    });
  }
  let photoToast=null,photoToastTimer=null;
  function explainMissingPhotos(){
    const open=Array.from({length:ctx.count},(_,i)=>i).filter(i=>!structureReady(i)&&!orbitVideos(i).length);
    const missing=captureMode==='video'?0:open.map(i=>views.filter(v=>!files.has(i+':'+v)).length).reduce((a,b)=>a+b,0);
    const message=captureMode==='video'&&open.length?(ctx.count>1?(globalThis.PlatformLanguage?.text("firstmeasure","ext_walkaround_structure_continue","Add a video walkaround for Structure {structure} to continue.",{structure:open[0]+1}) ?? `Add a video walkaround for Structure ${open[0]+1} to continue.`):(globalThis.PlatformLanguage?.text("firstmeasure","ext_walkaround_house_continue","Add a video walkaround of the house to continue.") ?? "Add a video walkaround of the house to continue.")):missing?(globalThis.PlatformLanguage?.text("firstmeasure","missing_angles","Missing {count} angles. Please add photos for the missing angles.",{count:missing}) ?? `Missing ${missing} angles. Please add photos for the missing angles.`):[...files.values()].some(f=>f.error)?(globalThis.PlatformLanguage?.text("firstmeasure","ext_b6aed00cb43845","Some photos could not upload. Retry or remove them.") ?? "Some photos could not upload. Retry or remove them."):unassigned().length?(globalThis.PlatformLanguage?.text("firstmeasure","ext_300f36b25f353f","Some photos need an angle. Assign them before continuing.") ?? "Some photos need an angle. Assign them before continuing."):(globalThis.PlatformLanguage?.text("firstmeasure","ext_c51af26e781045","Your uploads are still finishing. Please wait a moment.") ?? "Your uploads are still finishing. Please wait a moment.");
    showToast(message);
  }
  function showToast(message){
    photoToast?.remove();clearTimeout(photoToastTimer);photoToast=document.createElement('div');photoToast.className='ext-photo-toast';photoToast.setAttribute('role','status');photoToast.setAttribute('aria-live','polite');document.body.append(photoToast);photoToast.textContent=message;
    if(!reduceCaptureMotion())photoToast.animate([{opacity:0,transform:'translateY(12px)'},{opacity:1,transform:'translateY(0)'}],{duration:220,easing:'ease-out'});
    photoToastTimer=setTimeout(()=>{photoToast?.remove();photoToast=null;},4200);

  }
  function render(){const scroller=root?.closest('.r-scroll');const savedScroll=scroller?.scrollTop;const focused=document.activeElement;const caret=focused&&/^(INPUT|TEXTAREA)$/.test(focused.tagName)?[focused.selectionStart,focused.selectionEnd]:null;restoreShared();if(!ctx)return;const step=document.getElementById('rStepType');if(!step)return;
    if(!root?.isConnected){root=document.createElement('section');root.className='ext-order';root.id='rExteriorOrder';}
    // Workflow fields can nest the type picker inside Customer, which is hidden during capture.
    const host=step.closest('.r-scroll');let anchor=step;
    if(host){while(anchor.parentElement!==host)anchor=anchor.parentElement;if(root.parentElement!==host)anchor.after(root);}
    else if(!root.isConnected)step.after(root);
    const visible=!ctx.ordered && ctx.type && allowed(ctx.type) && ctx.orderWorkflow && (!ctx.mobileOrder || (ctx.type==='residential' && ctx.addressSelected && !ctx.typeTransitioning));
    const overlay=document.getElementById('rOverlay');const mobileOrder=!!overlay?.classList.contains('mobile-order');
    root.hidden=!visible||(mobileOrder&&scope==='roof');overlay?.classList.toggle('exteriors-active',!!visible&&active());overlay?.classList.toggle('exteriors-choose',!!visible&&!scope);
    // Desktop Full Exterior keeps the order form on the left; capture, delivery and price live in the panel on the right.
    const desk=!!visible&&deskEligible();if(desk)page=deskWanted()?1:0;
    overlay?.classList.toggle('exteriors-details',!!visible&&active()&&page>0&&!desk);
    overlay?.classList.toggle('exteriors-map',!!visible&&active()&&mapOpen);
    let returnButton=document.getElementById('extMapReturn');
    if(!returnButton&&overlay&&visible){returnButton=document.createElement('button');returnButton.id='extMapReturn';returnButton.type='button';returnButton.className='ext-map-return';returnButton.textContent=(globalThis.PlatformLanguage?.text("firstmeasure","m_a1b1e8267a2fa9","Done · Return to order") ?? "Done · Return to order");overlay.querySelector('.r-right')?.append(returnButton);}
    if(returnButton)returnButton.onclick=()=>{mapOpen=false;render();};
    if(!visible||!scope)document.getElementById('rScopeSelect')?.remove();
    if(!visible){removePhotoWorkspace();if(deskNode)closeDesk(true);return;}
    showSheets();
    const noteFocus=root.contains(document.activeElement)&&document.activeElement?.matches('.ext-notes') ? [document.activeElement.selectionStart,document.activeElement.selectionEnd] : null;
    if(closed()&&delivery!=='exteriors_standard')delivery='exteriors_standard';
    const q=option();
    let body='';
    if(desk)body=deskLeftUI();
    else if(active()){
      body=`<div class="ext-progress">${[(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_6be090825c9971","Order") ?? "Order"),(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_1900b478a58603","Capture") ?? "Capture"),(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_aff0766a5290e1","Review") ?? "Review")].map((s,i)=>`<button type="button" data-page="${i}" ${i===page?'aria-current="step"':''} ${!canVisit(i)?'disabled':''}>${i+1}. ${s}</button>`).join('')}</div>`;
      if(page===0)body+=`<div class="ext-shared-pins" data-pin-mount></div><button type="button" class="ext-tool ext-map-edit" data-edit-map><i class="fas fa-map-location-dot" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_cf9f938683d5b6"," Place pins on map") ?? " Place pins on map")}</button><div data-confirm-mount></div><div ${String(!pinsConfirmed()?'hidden':'')}><div data-notes-mount></div><div data-cc-mount></div><div class="ext-delivery-heading"><h3>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_b73185deef6d79","Delivery") ?? "Delivery")}</h3><button type="button" class="ext-info" data-details="full_house" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_full_exterior_info","Full Exterior report information") ?? "Full Exterior report information")}"><i class="fas fa-circle-info" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_76a7f763084e05"," What’s included") ?? " What’s included")}</button></div>${String(quote?`<div class="r-expedite-panel visible ${closed()?'is-closed':''}"><div class="r-expedite-wait"><div class="r-expedite-default-head"><div class="r-expedite-status"><strong>${esc(deliveryBusyLabel())}</strong><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_484b63459c1357","Estimated wait time right now") ?? "Estimated wait time right now")}</span></div><div class="r-expedite-eta">${((v2) => globalThis.PlatformLanguage?.htmlText("firstmeasure","m_7b8bab306cc5c2",`${v2} hr estimate`,{v2}) ?? `${v2} hr estimate`)(Math.round(quote.estimated_wait_minutes/60))}</div></div><div class="r-expedite-bar" style="--wait-position:${Math.max(0,Math.min(98,(quote.estimated_wait_minutes/60-9)/3*98))}%"><span class="r-expedite-marker" aria-hidden="true"></span></div><div class="r-expedite-bar-labels"><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_70bebe3d5e1c4a","9 hrs") ?? "9 hrs")}</span><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_a5dd2a1c20d0a5","12 hrs") ?? "12 hrs")}</span></div></div><div class="r-expedite-options">${quote.options.map(o=>`<button type="button" class="r-expedite-btn ${o.key==='exteriors_standard'?'r-expedite-default':''} ${o.key===delivery?'selected':''}" data-delivery="${o.key}" aria-pressed="${o.key===delivery}" ${o.key!=='exteriors_standard'&&closed()?'disabled':''}><span class="r-expedite-copy"><span class="r-expedite-name">${esc(deliveryLabel(o))}</span>${o.key!=='exteriors_standard'?`<span class="r-expedite-pill">${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_b51f2220e8185c","Expedited") ?? "Expedited")}</span>`:''}</span><span class="r-expedite-price">${o.key!=='exteriors_standard'?'+':''}${money(o.key==='exteriors_standard'?o.unit_price:o.fee)}</span></button>`).join('')}</div>${closed()?`<p class="ext-price-unit">${(globalThis.PlatformLanguage?.htmlText("firstmeasure","closed_expedite","Expediting unavailable while closed") ?? "Expediting unavailable while closed")}</p>`:''}</div>`:quoteError?`<p class="ext-error ext-quote-error" role="alert">${esc(quoteError)} <button type="button" data-reload>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_942087cc2d41e0","Retry") ?? "Retry")}</button></p>`:`<p>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_29ee01b139b644","Loading prices…") ?? "Loading prices…")}</p>`)}${ctx.mobileOrder&&quote?mobileOrderFoot():''}</div>`;
      if(page===1)body+=photoUI();
      if(page===2){
        const customers=(ctx.getContacts?.()||[]).filter(contact=>contact.name||contact.email||contact.phone);
        const customerText=customers.map(contact=>[contact.name,contact.email,contact.phone].filter(Boolean).join(' · ')).join('; ');
        const internalNotes=ctx.getInternalNotes?.()||'';
        body+=`<h3>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","review_full_exterior_report","Review your full exterior report") ?? "Review your full exterior report")}</h3>${reviewPhotosUI()}<section class="ext-review-section" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_3fd6a5025f8036","Report details") ?? "Report details")}"><div class="ext-summary"><div><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_f27fa22720bb9a","Property") ?? "Property")}</span><strong>${esc(ctx.getAddress?.()||'')}</strong></div><div><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_dccbe8abe35b17","Property type") ?? "Property type")}</span><strong>${esc(ctx.getTypeLabel?.()||ctx.type||'')}</strong></div><div><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_ae8e4953e07d70","Customer") ?? "Customer")}</span><strong>${esc(customerText||'—')}</strong></div><div><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_4169276a19a978","Structures") ?? "Structures")}</span><strong>${String(ctx.count)}</strong></div><div><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_b73185deef6d79","Delivery") ?? "Delivery")}</span><strong>${String(esc(deliveryLabel(q)))}</strong></div><div><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_55b0bb36ef9924","Base / structure") ?? "Base / structure")}</span><strong>${String(money(quote?.base_price))}</strong></div><div><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_2dcc431639f55d","Expediting / structure") ?? "Expediting / structure")}</span><strong>${String(money(q?.fee))}</strong></div><div><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_ecc15b597e6d14","Includes") ?? "Includes")}</span><strong>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_65d8712cd3229f","Roof, walls, windows,") ?? "Roof, walls, windows,")}<br>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_649ceb7c3b77e9","doors + gutters") ?? "doors + gutters")}</strong></div><div class="total"><strong>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_9403c7637d4905","Total") ?? "Total")}</strong><strong>${String(money(q?.amount))}</strong></div></div>${String((ctx.getNotes?.()||notes)?`<p><strong>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_0f0032d7c26618","Notes for Technician") ?? "Notes for Technician")}</strong><br>${esc(ctx.getNotes?.()||notes)}</p>`:'')}${String(ctx.getCc?.().length?`<p><strong>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_0b730c79a5c5eb","CC for Reports") ?? "CC for Reports")}</strong><br>${esc(ctx.getCc().join(', '))}</p>`:'')}${String(internalNotes?`<p><strong>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_bc21fa8a42be31","Internal Notes") ?? "Internal Notes")}</strong><br>${esc(internalNotes)}</p>`:'')}${String(!ready()?`<p class="ext-test-notice">${captureMode==='video'?(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_walkaround_test_preview","Test preview only. Add a video walkaround of each structure before placing an order.") ?? "Test preview only. Add a video walkaround of each structure before placing an order."):(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_100206f83a1d97","Test preview only. Add all eight views per structure before placing an order.") ?? "Test preview only. Add all eight views per structure before placing an order.")}</p>`:'')}</section><p>${String(closed()?'Reports placed now will be processed first thing tomorrow morning.':(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_8a958b5d470770","Delivery timing starts when your order is submitted.") ?? "Delivery timing starts when your order is submitted."))}</p>`;
      }
      const blocker=page===2&&ready()?orderBlocker():'';
      if(blocker)body+=`<p class="ext-order-blocker ext-test-notice" role="status" data-order-blocker>${esc(blocker)}</p>`;
      body+=`<div class="ext-nav">${page?`<button type="button" data-back ${busy?'disabled':''}>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_121372231b5699","Back") ?? "Back")}</button>`:''}<button type="button" class="primary" data-next ${busy||!!error||!quote||!pinsConfirmed()||(page===1&&!photosReviewable())||(page===2&&!!orderBlocker())?'disabled':''}>${busy?(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_please_wait","Please wait…") ?? "Please wait…"):page===2?(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_order_full_exterior_amount","Order Full Exterior · {amount}",{amount:money(q?.amount)}) ?? 'Order Full Exterior · '+money(q?.amount)):page===0?(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_continue_to_capture","Continue to capture →") ?? "Continue to capture →"):(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_12ff7ed621202f","Review order →") ?? "Review order →")}</button></div>`;
    }
    guideNode?.remove();if(!deskRecording())recNode?.remove();
    root.innerHTML=`<div class="ext-choices ${scope?'compact':''}">${[['roof',(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_scope_roof","Roof") ?? "Roof"),'fa-house-chimney'],['full_house',(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_full_exterior","Full Exterior") ?? "Full Exterior"),'fa-house']].map(([key,title,icon])=>`<div class="ext-choice-wrap"><button type="button" class="ext-choice ${String(scope===key?'selected':'')}" data-scope="${String(key)}" aria-pressed="${String(scope===key)}"><strong>${String(scopeIcon(key))} ${String(title)}</strong></button><button type="button" class="ext-choice-info r-info-tip" data-details="${String(key)}" data-addon-info="${String(key)}" aria-label="${((v7) => globalThis.PlatformLanguage?.htmlText("firstmeasure","m_79e68d505c1bac",`${v7} report information`,{v7}) ?? `${v7} report information`)(title)}"><i class="fas fa-info" aria-hidden="true"></i></button></div>`).join('')}</div><div class="ext-pages">${body}</div>${error&&!desk?`<p class="ext-error" role="alert">${esc(error)} <button type="button" data-dismiss-error>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_48845bff334a50","Dismiss") ?? "Dismiss")}</button></p>`:''}`;
    // What the order screen shows, for its rules (classes, not :has(), which slows the whole project window: GP-440).
    root.classList.toggle('ext-has-fill',!!root.querySelector('.ext-fill-intro'));root.classList.toggle('ext-has-dock',!!root.querySelector('.ext-extras-dock'));
    if(active()&&(page===0||desk)){mountShared('rPinInfo','[data-pin-mount]');if(!mobileOrder)mountShared('rMobilePinStage','[data-confirm-mount]');mountShared('rTechNotes','[data-notes-mount]',true);mountShared('rCcList','[data-cc-mount]',true);}
    root.querySelectorAll('[data-details]').forEach(b=>{b.onclick=e=>{e.stopPropagation();ctx.showInfo?.(b.dataset.details);};});
    root.querySelectorAll('[data-addon-info]').forEach(b=>{b.onmouseenter=()=>ctx.hoverInfo?.(b);b.onmouseleave=()=>ctx.hideInfo?.();b.onfocus=()=>ctx.hoverInfo?.(b);b.onblur=()=>ctx.hideInfo?.();});
    if(scope){
      const pill=document.getElementById('rTypePill');
      if(pill){
        let control=document.getElementById('rScopeSelect');
        if(!control){control=document.createElement('label');control.id='rScopeSelect';control.className='r-order-select';pill.append(control);}
        if(control.dataset.scope!==scope||control.dataset.busy!==String(busy)){
          control.innerHTML=(String(scopeIcon(scope)) + "<select aria-label=\"" + (globalThis.PlatformLanguage?.htmlText("firstmeasure","m_09612fd6ab85db","Report scope") ?? "Report scope") + "\" " + String(busy?'disabled':'') + "><option value=\"roof\" " + String(scope==='roof'?'selected':'') + ">" + (globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_scope_roof","Roof") ?? "Roof") + "</option><option value=\"full_house\" " + String(scope==='full_house'?'selected':'') + ">" + (globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_full_exterior","Full Exterior") ?? "Full Exterior") + "</option></select><i class=\"fas fa-chevron-down\" aria-hidden=\"true\"></i>");
          control.dataset.scope=scope;control.dataset.busy=String(busy);
          control.querySelector('select').onchange=e=>root.querySelector(`[data-scope="${e.target.value}"]`)?.click();
        }
        root.querySelector('.ext-choices').hidden=true;
      }
    }
    root.querySelectorAll('[data-scope]').forEach(b=>b.onclick=()=>{if(busy)return;ctx.hideInfo?.();scope=b.dataset.scope;page=0;if(scope==='full_house'){ctx.setPinConfirmed?.(false);ctx.locationConfirmed=false;}ctx.refresh();render();});
    root.querySelectorAll('[data-delivery]').forEach(b=>b.onclick=()=>{delivery=b.dataset.delivery;render();});
    root.querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>go(Number(b.dataset.page)));
    root.querySelector('[data-back]')?.addEventListener('click',()=>{if(!busy)go(page-1);});
    root.querySelector('[data-confirm-pins]')?.addEventListener('change',e=>{confirmedPins=e.target.checked?pinSignature:null;render();});
    root.querySelector('[data-next]')?.addEventListener('click',async()=>{if(busy)return;if(page<2){go(page+1);}else{busy=true;render();try{await ctx.submit();}finally{busy=false;render();}}});
    root.querySelector('[data-edit-map]')?.addEventListener('click',()=>{mapOpen=true;ctx.showMap?.();render();});
    root.querySelector('[data-reload]')?.addEventListener('click',()=>{quoteError='';render();void load();});
    root.querySelector('[data-dismiss-error]')?.addEventListener('click',()=>{error='';render();});
    root.querySelector('.ext-notes')?.addEventListener('input',e=>{notes=e.target.value;});
    root.querySelector('[data-bulk]')?.addEventListener('click',()=>pick(null,true));
    root.querySelectorAll('[data-structure-pill]').forEach(b=>b.onclick=()=>{structure=Number(b.dataset.structurePill);render();});
    root.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>{const key=b.dataset.view;if(ctx.mobileOrder&&!selectedPhoto){visitGuide(Number(key.split(':')[0])*8+views.indexOf(key.split(':')[1]));return;}if(selectedPhoto)assign(selectedPhoto,key);else if(files.has(key)){selectedPhoto=key;viewReference(key);render();}else pick(key);});
    root.querySelectorAll('[data-select]').forEach(b=>b.onclick=()=>{selectedPhoto=b.dataset.select;render();});
    root.querySelector('[data-cancel-selection]')?.addEventListener('click',()=>{closeReferenceViewer();selectedPhoto=null;render();});
    root.querySelector('[data-additional]')?.addEventListener('click',()=>assign(selectedPhoto,structure+':additional-'+crypto.randomUUID()));
    root.querySelectorAll('[data-retry]').forEach(b=>b.onclick=()=>send(files.get(b.dataset.retry)));
    root.querySelector('[data-retry-selected]')?.addEventListener('click',()=>send(files.get(selectedPhoto)));
    root.querySelectorAll('[data-remove]').forEach(b=>b.onclick=()=>{if(ctx.mobileOrder){removeGuided(b.dataset.remove);return;}closeReferenceViewer();const f=files.get(b.dataset.remove);if(f?.url)URL.revokeObjectURL(f.url);files.delete(b.dataset.remove);if(selectedPhoto===b.dataset.remove)selectedPhoto=null;render();});
    if(noteFocus){const field=root.querySelector('.ext-notes');field?.focus({preventScroll:true});field?.setSelectionRange(...noteFocus);}
    if(caret&&focused.isConnected&&focused.offsetParent!==null){focused.focus({preventScroll:true});if(focused.type!=='email')focused.setSelectionRange?.(...caret);}
    if(scroller&&savedScroll!=null)scroller.scrollTop=savedScroll;
    let dragDepth=0;
    const isFileDrag=e=>Array.from(e.dataTransfer?.types||[]).includes('Files');
    const clearDrag=()=>{dragDepth=0;root.classList.remove('is-file-drag');const label=root.querySelector('[data-drop-label]');if(label)label.textContent=(globalThis.PlatformLanguage?.text("firstmeasure","m_9138e9cdd68343","Drag photos here") ?? "Drag photos here");};
    clearDrag();
    root.ondragenter=e=>{if(page<1||desk||!isFileDrag(e))return;e.preventDefault();dragDepth++;root.classList.add('is-file-drag');const hint=root.querySelector('[data-drop-label]');if(hint)hint.textContent=(globalThis.PlatformLanguage?.text("firstmeasure","m_9b208988dee1f1","Drop to upload photos") ?? "Drop to upload photos");};
    root.ondragover=e=>{if(page<1||desk||!isFileDrag(e))return;e.preventDefault();e.dataTransfer.dropEffect='copy';};
    root.ondragleave=e=>{if(--dragDepth<=0||!root.contains(e.relatedTarget))clearDrag();};
    root.ondrop=e=>{if(page<1||desk||!isFileDrag(e))return;e.preventDefault();e.stopPropagation();clearDrag();for(const file of Array.from(e.dataTransfer.files))void upload(file,'tray:'+crypto.randomUUID());};
    root.ondragend=clearDrag;
    root.querySelectorAll('[data-view]').forEach(button=>{
      button.ondragover=e=>{if(Array.from(e.dataTransfer?.types||[]).includes('application/x-exterior-reference')){e.preventDefault();e.dataTransfer.dropEffect='move';button.closest('.ext-view,.ext-summary-group').classList.add('drop-target');}};
      button.ondragleave=()=>button.closest('.ext-view,.ext-summary-group').classList.remove('drop-target');
      button.ondrop=e=>{const from=e.dataTransfer?.getData('application/x-exterior-reference');if(!files.has(from))return;e.preventDefault();e.stopPropagation();assign(from,button.dataset.view);};
    });
    const guiding=mobileOrder&&active()&&page===1&&!photoSummary&&!workspaceSuspended&&cameraStage();
    overlay?.classList.toggle('ext-guiding',guiding);
    if(guiding){if(captureMode==='video')mountRecorder();else mountGuide();}else if(!deskRecording())stopCamera();
    if(active()&&page===1&&!desk)mountSummaryTiles();
    root.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>switchMode(b.dataset.mode));
    root.querySelector('[data-video-start]')?.addEventListener('click',()=>{videoStage='record';render();});
    root.querySelector('[data-video-upload]')?.addEventListener('click',()=>pickVideo(structure));
    root.querySelector('[data-video-review]')?.addEventListener('click',()=>finishGuide());
    root.querySelector('[data-photos-start]')?.addEventListener('click',()=>{photoIntroSeen=true;render();});
    root.querySelector('[data-intro-sample]')?.addEventListener('click',e=>{e.stopPropagation();showIntroSample(introSample?null:e.currentTarget.dataset.introSample);});
    if(introSample)showIntroSample(introSample);
    root.querySelector('[data-skip-photos]')?.addEventListener('click',skipPhotos);
    root.querySelectorAll('[data-video-add]').forEach(b=>b.onclick=()=>pickVideo(Number(b.dataset.videoAdd)));
    root.querySelectorAll('[data-video-record]').forEach(b=>b.onclick=()=>{structure=Number(b.dataset.videoRecord);photoSummary=false;videoStage='record';render();});
    root.querySelector('[data-extra-upload]')?.addEventListener('click',()=>pickGuided(null));
    const extraDrop=root.querySelector('[data-extra-upload]');
    if(extraDrop){extraDrop.ondragover=e=>{if(isFileDrag(e)){e.preventDefault();e.stopPropagation();e.dataTransfer.dropEffect='copy';}};extraDrop.ondrop=e=>{if(!isFileDrag(e))return;e.preventDefault();e.stopPropagation();clearDrag();for(const file of Array.from(e.dataTransfer.files))void upload(file,structure+':additional-'+crypto.randomUUID(),true);};}
    renderPhotoWorkspace();
    if(mobileOrder)ctx.updateMobilePager?.();
  }
  async function upload(file,key,keepAngle=false){if(!file)return;const video=isVideoFile(file);
    if(video?file.size>VIDEO_MAX_BYTES:(file.size>8*1024*1024||!/^image\/(jpeg|png|webp)$/.test(file.type))){error=video?(globalThis.PlatformLanguage?.text("firstmeasure","ext_loop_video_size","Videos can be up to 120 MB each. Record the loop in shorter segments and upload them separately.") ?? "Videos can be up to 120 MB each. Record the loop in shorter segments and upload them separately."):(globalThis.PlatformLanguage?.text("firstmeasure","ext_2eb9e35e8239cf","Use JPG, PNG or WebP photos up to 8 MB, or MP4, MOV or WebM videos.") ?? "Use JPG, PNG or WebP photos up to 8 MB, or MP4, MOV or WebM videos.");render();return;}
    if(files.size>=100){error=(globalThis.PlatformLanguage?.text("firstmeasure","ext_2ab245a1129a5c","You can upload up to 100 files per order.") ?? "You can upload up to 100 files per order.");render();return;}
    // Videos never fill an angle slot; while ordering by video, loose photos are supporting media.
    const house=/^\d+:/.test(key)?key.split(':')[0]:structure;
    if(video){if(!isVideoKey(key)&&!key.includes(':additional'))key=house+(captureMode==='video'?':video-':':additional-')+crypto.randomUUID();}
    else if(isVideoKey(key)){error=(globalThis.PlatformLanguage?.text("firstmeasure","ext_ccd317947e12ef","Choose a video file (MP4, MOV or WebM).") ?? "Choose a video file (MP4, MOV or WebM).");render();return;}
    else if(captureMode==='video'&&key.startsWith('tray:'))key=house+':additional-'+crypto.randomUUID();
    const old=files.get(key);if(old){if(keepAngle){old.angleKey=key;files.set(key.split(':')[0]+':additional-'+crypto.randomUUID(),old);}else files.set('tray:'+crypto.randomUUID(),old);}
    const entry={name:file.name,url:URL.createObjectURL(file),file,...(video?{kind:'video',type:file.type||'video/mp4'}:{}),sequence:++captureSequence,uploaded_at:new Date().toISOString()};files.set(key,entry);if(!selectedPhoto&&key.startsWith('tray:'))selectedPhoto=key;error='';if(video)videoThumb(entry);await send(entry);
  }
  async function send(entry){if(!entry?.file||entry.uploading)return;entry.uploading=true;entry.error='';entry.progress=null;render();
    if(uploadsInFlight>=3)await new Promise(resolve=>uploadWaiters.push(resolve));
    uploadsInFlight++;
    try{if(![...files.values()].includes(entry))return;const fd=new FormData();fd.append('action','exteriors_upload');fd.append('project_type',ctx.type);fd.append('reference',entry.file);const csrfName=(P.cfg.platformSessionCookieName||'fm_platform_session')+'_csrf';const csrf=document.cookie.split('; ').find(s=>s.startsWith(csrfName+'='))?.slice(csrfName.length+1);const headers=csrf?{'X-Platform-CSRF':decodeURIComponent(csrf)}:{};entry.progress=0;
      // Videos are large enough to need a visible percentage, which fetch cannot report.
      const {ok,data}=(entry.kind==='video'||deskShown)&&typeof XMLHttpRequest==='function'?await sendWithProgress(fd,headers,entry):await fetch(P.cfg.serverEndpoint,{method:'POST',body:fd,credentials:'include',headers}).then(async response=>({ok:response.ok,data:await response.json()}));
      if(!ok||!data.success)throw Error(data.message||data.error||(globalThis.PlatformLanguage?.text("firstmeasure","ext_d42fb51e78b578","Upload failed. Try again.") ?? "Upload failed. Try again."));if([...files.values()].includes(entry))entry.media_id=data.media_id;}catch(e){if([...files.values()].includes(entry))entry.error=e.message;}finally{uploadsInFlight--;uploadWaiters.shift()?.();entry.uploading=false;if([...files.values()].includes(entry))render();}}

  function sendWithProgress(fd,headers,entry){
    return new Promise((resolve,reject)=>{
      const xhr=new XMLHttpRequest();entry.xhr=xhr;xhr.open('POST',P.cfg.serverEndpoint);xhr.withCredentials=true;for(const [name,value] of Object.entries(headers))xhr.setRequestHeader(name,value);
      xhr.upload.onprogress=e=>{if(!e.lengthComputable)return;entry.progress=e.loaded/e.total;const shown=photoTiles.get(entry)?.querySelector('[data-upload-progress]');if(shown)shown.textContent=Math.round(entry.progress*100)+'%';deskProgress(entry);};
      xhr.onloadend=()=>{if(entry.xhr===xhr)entry.xhr=null;};
      xhr.onload=()=>{let data={};try{data=JSON.parse(xhr.responseText)||{};}catch(e){}resolve({ok:xhr.status>=200&&xhr.status<300,data});};
      xhr.onerror=xhr.onabort=()=>reject(Error((globalThis.PlatformLanguage?.text("firstmeasure","ext_2ba73c5827ad58","Upload failed. Check your connection and try again.") ?? "Upload failed. Check your connection and try again.")));xhr.send(fd);
    });
  }

  // ---- Desktop Full Exterior: once the pins are confirmed, the map becomes one capture-and-order panel ----
  // Footage is usually shot on a phone and moved to the computer, so uploading is the main action and
  // recording is secondary. What is still needed, the uploads, delivery, price and the order button share
  // one screen; only a long list of uploads scrolls. Mobile keeps its paged capture flow.
  let deskNode=null,deskShown=false,deskLeaving=null,deskTray='',deskGuarded=false,deskOpening=false,deskPhotosDone=false;
  const deskRows=new Map();
  const deskEligible=()=>!!ctx&&!ctx.mobileOrder&&active();
  const deskWanted=()=>deskEligible()&&pinsConfirmed()&&!workspaceSuspended&&!!root&&!root.hidden;
  const deskRecording=()=>deskShown&&captureMode==='video'&&videoStage==='record'&&!photoSummary;
  // The order column waits for the photos: it slides in once every angle is uploaded or the photos are skipped
  // or Continue is pressed (FM-568: with any number of photos; the order column then says what is still missing).
  // Until then Continue at the bottom right moves on, after the video and after the photos.
  const deskAllPhotos=()=>!!ctx?.count&&Array.from({length:ctx.count},(_,i)=>views.every(v=>files.get(i+':'+v)?.media_id)).every(Boolean);
  const deskOrderShown=()=>{if(captureMode!=='photos')return false;if(deskAllPhotos())deskPhotosDone=true;return deskPhotosDone;};
  const deskCanRecord=()=>typeof MediaRecorder==='function'&&!!navigator.mediaDevices?.getUserMedia;
  // A phone held sideways gets this desktop order, in a project window that fills the screen (FM-621). Filming the walkaround
  // there fills the whole screen until it ends: the recorder moves to its own layer (the order panel is a size container,
  // which would hold a fixed layer inside it), and the browser goes full screen where it can.
  const phoneLandscape=()=>{const query='(pointer: coarse) and (orientation: landscape) and (max-height: 500px)';try{return !!window.top.matchMedia(query).matches;}catch(e){return !!window.matchMedia?.(query).matches;}};
  function filmMount(){
    if(!deskRecording()||workspaceSuspended||!phoneLandscape()){closePhoneFilm();return null;}
    if(!filmLayer){
      filmLayer=document.createElement('div');filmLayer.className='ext-order ext-phone-film';filmLayer.setAttribute('role','dialog');filmLayer.setAttribute('aria-modal','true');
      filmLayer.setAttribute('aria-label',(globalThis.PlatformLanguage?.text("firstmeasure","ext_record_a_video_walkaround","Record a video walkaround") ?? "Record a video walkaround"));document.body.append(filmLayer);
      let doc=document;try{doc=window.top.document;}catch(e){}
      const page=doc.documentElement;
      if(!page.dataset.nativeApp&&!doc.fullscreenElement&&page.requestFullscreen)page.requestFullscreen({navigationUI:'hide'}).then(()=>{filmFullscreen=doc;if(!filmLayer)leaveFilmFullscreen();}).catch(()=>{});
    }
    return filmLayer;
  }
  function leaveFilmFullscreen(){const doc=filmFullscreen;filmFullscreen=null;if(doc&&doc.fullscreenElement===doc.documentElement)doc.exitFullscreen?.().catch(()=>{});}
  function closePhoneFilm(){if(!filmLayer)return;filmLayer.remove();filmLayer=null;leaveFilmFullscreen();}
  const deskHTML=(el,html)=>{if(el&&el.__deskHTML!==html){el.__deskHTML=html;el.innerHTML=html;}};
  const deskSize=bytes=>!bytes?'':bytes>=1048576?(bytes/1048576).toFixed(bytes>=104857600?0:1)+' MB':Math.max(1,Math.round(bytes/1024))+' KB';
  const deskFileDrag=e=>Array.from(e.dataTransfer?.types||[]).includes('Files');
  const deskMoveDrag=e=>Array.from(e.dataTransfer?.types||[]).includes('application/x-exterior-reference');
  const deskStructureName=i=>((v2) => globalThis.PlatformLanguage?.text("firstmeasure","m_10390ed58d9d2e",`Structure ${v2}`,{v2}) ?? `Structure ${v2}`)(i+1);
  const deskLeftUI=()=>`<div class="ext-shared-pins" data-pin-mount></div><div data-confirm-mount></div><div ${pinsConfirmed()?'':'hidden'}><div data-notes-mount></div><div data-cc-mount></div></div>`;
  // A batch of walkaround clips goes to the first structure without one; "Use as" moves a clip anywhere.
  function deskTarget(){for(let i=0;i<ctx.count;i++)if(!orbitVideos(i).some(([,f])=>!f.error))return i;return Math.max(0,Math.min(structure,ctx.count-1));}
  function deskAdd(list,{at=null,extra=false}={}){
    const chosen=Array.from(list||[]);if(!chosen.length||!deskEligible())return;
    const target=at??(captureMode==='video'&&!extra?deskTarget():Math.max(0,Math.min(structure,ctx.count-1)));
    for(const file of chosen){
      const video=isVideoFile(file),id=crypto.randomUUID();
      const key=extra?target+':additional-'+id:captureMode==='video'?target+(video?':video-':':additional-')+id:video?target+':additional-'+id:'tray:'+id;
      void upload(file,key);
    }
  }
  function deskPick(options={},accept=''){
    const epoch=generation,input=document.createElement('input');input.type='file';input.multiple=true;input.hidden=true;
    input.accept=accept||(captureMode==='video'&&!options.extra?VIDEO_TYPES+','+IMAGE_TYPES:IMAGE_TYPES+','+VIDEO_TYPES);document.body.append(input);
    input.onchange=()=>{const chosen=Array.from(input.files||[]);input.remove();if(epoch===generation)deskAdd(chosen,options);};input.oncancel=()=>input.remove();input.click();
  }
  function deskRemove(key){const f=files.get(key);if(!f)return;try{f.xhr?.abort();}catch{}if(selectedPhoto===key)selectedPhoto=null;removeGuided(key);}
  function deskPreview(key,opener=null){
    const f=files.get(key);if(!f)return;if(f.kind==='video'){previewVideo(f);return;}
    if(!referenceSource(f))return;closeVideoPreview();openPhotoViewer(f,opener);
  }
  // A photo opens large in the photo viewer: its name, what it is used as (changed right there with the same
  // dropdown as its row), and the previous or next photo. It is a modal dialog, so it sits in the top layer above
  // the order window, keeps focus inside, and Escape or the close button dismisses it.
  const viewerPhotos=()=>[...files].filter(([,f])=>f.kind!=='video'&&referenceSource(f)).sort((a,b)=>(a[1].sequence||0)-(b[1].sequence||0));
  const viewerChevron=d=>`<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path d="${d}" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  function openPhotoViewer(entry,opener){
    closePhotoViewer(false);
    const dialog=document.createElement('dialog');dialog.className='ext-photo-viewer';dialog.setAttribute('aria-labelledby','extViewerName');
    dialog.innerHTML=`<header class="ext-viewer-head"><div class="ext-viewer-title" aria-live="polite" aria-atomic="true"><h2 id="extViewerName" data-viewer-name></h2><span data-viewer-count></span></div><button type="button" class="ext-viewer-close" data-viewer-close aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_close_preview","Close preview") ?? "Close preview")}">×</button></header>`
      +`<div class="ext-viewer-stage" data-viewer-stage><button type="button" class="ext-viewer-step is-prev" data-viewer-step="-1" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_viewer_previous_photo","Previous photo") ?? "Previous photo")}">${viewerChevron('M15 5l-7 7 7 7')}</button><img data-viewer-img alt=""><button type="button" class="ext-viewer-step is-next" data-viewer-step="1" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_viewer_next_photo","Next photo") ?? "Next photo")}">${viewerChevron('M9 5l7 7-7 7')}</button></div>`
      +`<footer class="ext-viewer-foot"><span class="ext-viewer-use" id="extViewerUse">${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_viewer_use_as","Use as") ?? "Use as")}</span><button type="button" class="ext-viewer-role" data-desk-role aria-haspopup="listbox" aria-expanded="false" aria-labelledby="extViewerUse extViewerRole"><span id="extViewerRole" data-viewer-role></span>${viewerChevron('M6 9l6 6 6-6')}</button></footer>`;
    document.body.append(dialog);
    photoViewer={dialog,entry,opener};
    const step=delta=>{const list=viewerPhotos(),at=list.findIndex(([,f])=>f===photoViewer?.entry);if(list.length<2||at<0)return;photoViewer.entry=list[(at+delta+list.length)%list.length][1];fillPhotoViewer();};
    dialog.addEventListener('click',e=>{
      const button=e.target.closest('button');
      if(!button){if(e.target===dialog||e.target.matches('[data-viewer-stage]'))closePhotoViewer();return;}
      if('viewerClose' in button.dataset)closePhotoViewer();
      else if(button.dataset.viewerStep)step(Number(button.dataset.viewerStep));
      else if('deskRole' in button.dataset&&!button.disabled&&!(e.detail===0&&Date.now()-(button.__spacePicked||0)<500))openDeskMenu(button);
    });
    dialog.addEventListener('keydown',e=>{
      if(deskMenu||e.altKey||e.ctrlKey||e.metaKey)return;
      const role=e.target.closest?.('[data-desk-role]');
      if(role&&(e.key==='ArrowDown'||e.key==='ArrowUp')){e.preventDefault();if(!role.disabled)openDeskMenu(role);}
      else if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();step(e.key==='ArrowLeft'?-1:1);}
    });
    // Escape that closes the dropdown is cancelled there, so the viewer stays open.
    dialog.addEventListener('cancel',e=>{if(deskMenu)e.preventDefault();});
    dialog.addEventListener('close',()=>{if(photoViewer?.dialog===dialog)closePhotoViewer();});
    fillPhotoViewer();
    dialog.showModal();dialog.querySelector('[data-viewer-close]').focus({preventScroll:true});
  }
  function fillPhotoViewer(){
    const viewer=photoViewer;if(!viewer)return;const {dialog,entry}=viewer;
    const list=viewerPhotos(),at=list.findIndex(([,f])=>f===entry);if(at<0){closePhotoViewer();return;}
    const key=list[at][0],name=entry.name||'',options=deskRoleOptions(key,entry),value=deskRole(key),chosen=options.find(o=>o.value===value);
    dialog.querySelector('[data-viewer-name]').textContent=name;
    dialog.querySelector('[data-viewer-count]').textContent=list.length>1?(globalThis.PlatformLanguage?.text("firstmeasure","ext_viewer_photo_count","Photo {number} of {total}",{number:at+1,total:list.length}) ?? `Photo ${at+1} of ${list.length}`):'';
    const img=dialog.querySelector('[data-viewer-img]'),src=referenceSource(entry);if(img.getAttribute('src')!==src)img.setAttribute('src',src);img.alt=chosen&&!chosen.placeholder?`${chosen.label} · ${name}`:name;
    dialog.querySelectorAll('[data-viewer-step]').forEach(b=>b.hidden=list.length<2);
    const role=dialog.querySelector('[data-desk-role]');role.__roleOptions=options;role.dataset.deskRole=key;role.dataset.value=chosen?value:'';
    role.querySelector('[data-viewer-role]').textContent=chosen?.label||'';role.classList.toggle('needs-choice',key.startsWith('tray:'));role.disabled=busy;
    if(deskMenu?.button===role&&busy)closeDeskMenu();
  }
  function closePhotoViewer(restore=true){
    const viewer=photoViewer;if(!viewer)return;photoViewer=null;
    if(deskMenu&&viewer.dialog.contains(deskMenu.button))closeDeskMenu();
    if(viewer.dialog.open)viewer.dialog.close();viewer.dialog.remove();
    if(!restore)return;
    // Focus returns to the photo that opened it, or to the shown photo's thumbnail when that one was redrawn.
    const key=[...files].find(([,f])=>f===viewer.entry)?.[0];
    const back=viewer.opener?.isConnected?viewer.opener:key&&(deskNode?.querySelector(`.ext-desk-grid [data-desk-preview="${CSS.escape(key)}"]`)||deskRows.get(viewer.entry)?.querySelector('[data-desk-preview]'));
    if(back?.isConnected)back.focus({preventScroll:true});
  }
  const deskRole=key=>key.startsWith('tray:')?'tray':isVideoKey(key)?key.split(':')[0]+':walk':key.includes(':additional')?key.split(':')[0]+':extra':key;
  function deskReassign(from,role){
    const entry=files.get(from);if(!entry||deskRole(from)===role)return;
    const [i,what]=role==='tray'?['','tray']:[role.split(':')[0],role.split(':').slice(1).join(':')],id=crypto.randomUUID();
    delete entry.angleKey;
    assign(from,what==='tray'?'tray:'+id:what==='walk'?i+':video-'+id:what==='extra'?i+':additional-'+id:i+':'+what);
  }
  // What a file can be used as: [{value, label, short, group}] in plain text. With several structures each label names
  // its structure, so the closed control says where the file goes; the open list groups them under the structure.
  function deskRoleOptions(key,f){
    const video=f.kind==='video',role=deskRole(key),angles=!video&&(captureMode==='photos'||(role!=='tray'&&views.includes(role.split(':')[1])));
    const walk=(globalThis.PlatformLanguage?.text("firstmeasure","ext_video_walkaround","Video walkaround") ?? "Video walkaround"),closeUp=(globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_role_other_angle","Other angle") ?? "Other angle");
    const several=ctx.count>1,named=(i,text)=>several?((v0,v1) => globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_role_in_structure",`${v0} · ${v1}`,{v0,v1}) ?? `${v0} · ${v1}`)(deskStructureName(i),text):text;
    const walkShort=several?(globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_role_walkaround","Walkaround") ?? "Walkaround"):walk;
    const options=Array.from({length:ctx.count},(_,i)=>[...(video?[[i+':walk',walkShort]]:[]),...(angles?views.map(v=>[i+':'+v,label(v)]):[]),[i+':extra',closeUp]].map(([value,text])=>({value,label:named(i,text),short:text,group:several?deskStructureName(i):''}))).flat();
    return role==='tray'?[{value:'tray',label:(globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_choose_angle","Choose an angle…") ?? "Choose an angle…"),short:'',group:'',placeholder:true},...options]:options;
  }
  // "Use as" is the platform's dropdown: a button that opens a listbox under it. It keeps a select's keys: Enter, Space
  // or the arrows open it; the arrows, Home and End move; Enter or Space picks; Escape or Tab closes.
  let deskMenu=null;
  function closeDeskMenu(focus=false){
    if(!deskMenu)return;const {pop,button,cleanup}=deskMenu;deskMenu=null;cleanup();try{pop.hidePopover?.();}catch{}pop.remove();button.setAttribute('aria-expanded','false');button.removeAttribute('aria-activedescendant');
    if(focus&&button.isConnected)button.focus({preventScroll:true});
  }
  function openDeskMenu(button){
    if(deskMenu?.button===button){closeDeskMenu(true);return;}
    closeDeskMenu();const options=(button.__roleOptions||[]).filter(o=>!o.placeholder),from=button.dataset.deskRole,current=button.dataset.value;if(!options.length||button.disabled)return;
    const pop=document.createElement('div');pop.className='ext-desk-role-pop';pop.setAttribute('data-fmr-ignore','');
    pop.style.setProperty('--ext-role-font',getComputedStyle(button).fontFamily);
    const list=document.createElement('div');list.className='ext-desk-role-list';list.setAttribute('role','listbox');list.id='extRoleList';list.setAttribute('aria-label',button.getAttribute('aria-label')||'');
    let group=null;
    list.innerHTML=options.map((o,i)=>{const head=o.group&&o.group!==group?`<div class="ext-desk-role-group" role="presentation">${esc(o.group)}</div>`:'';group=o.group||group;
      return `${head}<div class="ext-desk-role-opt" role="option" id="extRoleOpt${i}" data-value="${esc(o.value)}" aria-selected="${o.value===current}">${esc(o.group?o.short:o.label)}${o.value===current?'<i class="fas fa-check" aria-hidden="true"></i>':''}</div>`;}).join('');
    // The list lives in the top layer (a manual popover) where supported, so no ancestor's overflow, stacking or
    // modal dialog can cover or clip it; inside the photo viewer it stays in the dialog so the dialog keeps it live.
    if(typeof pop.showPopover==='function')pop.popover='manual';
    pop.append(list);(button.closest('dialog')||document.body).append(pop);try{pop.showPopover?.();}catch{}
    const opts=[...list.querySelectorAll('[role=option]')];let active=Math.max(0,opts.findIndex(o=>o.dataset.value===current));
    const show=i=>{active=(i+opts.length)%opts.length;opts.forEach((o,n)=>o.classList.toggle('is-active',n===active));button.setAttribute('aria-activedescendant',opts[active].id);const o=opts[active];if(o.offsetTop<list.scrollTop)list.scrollTop=o.offsetTop-4;else if(o.offsetTop+o.offsetHeight>list.scrollTop+list.clientHeight)list.scrollTop=o.offsetTop+o.offsetHeight-list.clientHeight+4;};
    // A row low in the scrolling upload list is first brought fully into that list's view.
    const strip=button.closest('.ext-desk-list'),row=button.closest('.ext-desk-file');
    if(strip&&row){const s=strip.getBoundingClientRect(),r=row.getBoundingClientRect(),fade=24;if(r.bottom>s.bottom-fade)strip.scrollTop+=r.bottom-s.bottom+fade;else if(r.top<s.top)strip.scrollTop-=s.top-r.top;}
    // It opens below its button when the whole list fits there, else above when it fits there, else on the roomier
    // side with its height cut to that room so the list scrolls: every option can always be reached.
    const place=()=>{
      const box=button.getBoundingClientRect(),vv=window.visualViewport,top=vv?.offsetTop||0,left=vv?.offsetLeft||0,height=vv?.height||innerHeight,width=vv?.width||innerWidth,edge=8,gap=4;
      pop.style.minWidth=Math.max(box.width,200)+'px';pop.style.maxHeight='';
      const natural=pop.offsetHeight,below=top+height-box.bottom-gap-edge,above=box.top-top-gap-edge;
      const down=natural<=below||(natural>above&&below>=above),room=Math.max(0,down?below:above);
      if(natural>room)pop.style.maxHeight=room+'px';
      const tall=pop.offsetHeight;
      pop.style.left=Math.max(left+edge,Math.min(box.right-pop.offsetWidth,left+width-pop.offsetWidth-edge))+'px';
      pop.style.top=(down?box.bottom+gap:box.top-gap-tall)+'px';pop.dataset.side=down?'below':'above';
    };
    place();button.setAttribute('aria-expanded','true');button.setAttribute('aria-controls',list.id);show(active);
    const pick=value=>{closeDeskMenu(true);if(value&&value!==current&&files.has(from))deskReassign(from,value);};
    pop.addEventListener('pointerdown',e=>e.preventDefault());
    pop.addEventListener('click',e=>{const o=e.target.closest('[role=option]');if(o)pick(o.dataset.value);});
    const onKey=e=>{
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeDeskMenu(true);}
      else if(e.key==='Tab')closeDeskMenu();
      else if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();e.stopPropagation();show(active+(e.key==='ArrowDown'?1:-1));}
      else if(e.key==='Home'||e.key==='End'){e.preventDefault();show(e.key==='Home'?0:opts.length-1);}
      // Space picks on keydown; its keyup would click the button again, so that one click is ignored.
      else if(e.key==='Enter'||e.key===' '){e.preventDefault();e.stopPropagation();if(e.key===' ')button.__spacePicked=Date.now();pick(opts[active]?.dataset.value);}
    };
    const onDown=e=>{if(!pop.contains(e.target)&&!button.contains(e.target))closeDeskMenu();};
    // A scroll or resize around it moves it with its button; once the button leaves the screen, or scrolls out of
    // the upload list, it closes.
    const onScroll=e=>{if(pop.contains(e.target))return;const box=button.getBoundingClientRect(),clip=strip?.getBoundingClientRect();if(!button.isConnected||box.bottom<0||box.top>innerHeight||(clip&&(box.bottom<=clip.top||box.top>=clip.bottom)))closeDeskMenu();else place();};
    const onResize=()=>{if(button.isConnected)place();else closeDeskMenu();};
    document.addEventListener('keydown',onKey,true);document.addEventListener('pointerdown',onDown,true);document.addEventListener('scroll',onScroll,true);window.addEventListener('resize',onResize);window.visualViewport?.addEventListener('resize',onResize);
    deskMenu={pop,button,cleanup(){document.removeEventListener('keydown',onKey,true);document.removeEventListener('pointerdown',onDown,true);document.removeEventListener('scroll',onScroll,true);window.removeEventListener('resize',onResize);window.visualViewport?.removeEventListener('resize',onResize);}};
  }
  function deskStatus(f){
    if(f.error)return ['failed',f.error];
    if(f.encoding)return ['busy',(globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_preparing","Preparing…") ?? "Preparing…")];
    if(f.uploading)return ['busy',f.progress==null?(globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_waiting_to_upload","Waiting to upload") ?? "Waiting to upload"):((v0) => globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_uploading_percent",`Uploading ${v0}%`,{v0}) ?? `Uploading ${v0}%`)(Math.round(f.progress*100))];
    if(f.media_id)return ['done',[deskSize(f.file?.size),f.duration?clock(f.duration*1000):''].filter(Boolean).join(' · ')||(globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_uploaded","Uploaded") ?? "Uploaded")];
    return ['busy',(globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_waiting_to_upload","Waiting to upload") ?? "Waiting to upload")];
  }
  function deskRow(){
    const row=document.createElement('div');row.className='ext-desk-file';row.setAttribute('role','listitem');row.draggable=true;
    row.innerHTML=`<button type="button" class="ext-desk-thumb" data-desk-preview aria-haspopup="dialog"><img alt=""><span class="ext-desk-play" hidden><i class="fas fa-play" aria-hidden="true"></i><b></b></span></button><div class="ext-desk-file-info"><div class="ext-desk-file-top"><strong data-desk-name></strong><span data-desk-status></span></div><button type="button" class="ext-desk-role" data-desk-role aria-haspopup="listbox" aria-expanded="false" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_use_as","Use this file as") ?? "Use this file as")}"><span data-desk-role-label></span><i class="fas fa-chevron-down" aria-hidden="true"></i></button></div><div class="ext-desk-file-actions"><button type="button" class="ext-desk-iconbtn" data-desk-retry data-fm-tooltip="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_0dd87f826c8c39","Retry upload") ?? "Retry upload")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_0dd87f826c8c39","Retry upload") ?? "Retry upload")}"><i class="fas fa-rotate" aria-hidden="true"></i></button><button type="button" class="ext-desk-iconbtn" data-desk-remove data-fm-tooltip="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_remove","Remove") ?? "Remove")}">×</button></div><small class="ext-desk-file-error" data-desk-error role="alert" hidden></small><div class="ext-desk-bar" aria-hidden="true"><i></i></div>`;
    if(!reduceCaptureMotion())row.animate([{opacity:0,transform:'translateY(-8px)'},{opacity:1,transform:'none'}],{duration:280,easing:'cubic-bezier(.22,1,.36,1)'});
    return row;
  }
  function deskFillRow(row,key,f){
    const [state,text]=deskStatus(f),video=f.kind==='video',name=f.name||'';
    row.className='ext-desk-file is-'+state;row.dataset.key=key;
    const img=row.querySelector('img'),src=referenceThumbnail(f)||'';if(img.getAttribute('src')!==src)img.setAttribute('src',src);
    const play=row.querySelector('.ext-desk-play');play.hidden=!video;play.querySelector('b').textContent=f.duration?clock(f.duration*1000):'';
    const thumb=row.querySelector('[data-desk-preview]');thumb.dataset.deskPreview=key;thumb.setAttribute('aria-label',((v0) => globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_preview_file",`Preview ${v0}`,{v0}) ?? `Preview ${v0}`)(name));
    const title=row.querySelector('[data-desk-name]');title.textContent=name;title.dataset.fmTooltip=name;
    // A finished upload shows a check and its size; the word stays for screen readers.
    const status=row.querySelector('[data-desk-status]'),done=state==='done'?(globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_uploaded","Uploaded") ?? "Uploaded"):'';
    const shown=state==='failed'?(globalThis.PlatformLanguage?.text("firstmeasure","ext_6efc5d27f30b20","Upload failed") ?? "Upload failed"):text;
    status.innerHTML=(done&&done!==text?`<span class="ext-desk-sr">${esc(done)} </span>`:'')+esc(shown);
    // A reason that only repeats "Upload failed" adds nothing; the retry button says what to do.
    const reason=row.querySelector('[data-desk-error]');reason.hidden=state!=='failed'||String(text).toLowerCase().startsWith(String(shown).toLowerCase());reason.textContent=state==='failed'?text:'';if(state==='failed')reason.dataset.fmTooltip=text;else delete reason.dataset.fmTooltip;
    const bar=row.querySelector('.ext-desk-bar');bar.hidden=state!=='busy';bar.classList.toggle('is-indeterminate',state==='busy'&&(f.progress==null||!!f.encoding));bar.firstElementChild.style.width=Math.round((f.progress||0)*100)+'%';
    const role=row.querySelector('[data-desk-role]'),options=deskRoleOptions(key,f),value=deskRole(key),chosen=options.find(o=>o.value===value);
    role.__roleOptions=options;role.dataset.deskRole=key;role.dataset.value=chosen?value:'';role.querySelector('[data-desk-role-label]').textContent=chosen?.label||'';
    role.classList.toggle('needs-choice',key.startsWith('tray:'));role.disabled=busy;if(busy&&deskMenu?.button===role)closeDeskMenu();
    const retry=row.querySelector('[data-desk-retry]');retry.hidden=!(f.error&&f.file);retry.dataset.deskRetry=key;
    const remove=row.querySelector('[data-desk-remove]');remove.dataset.deskRemove=key;remove.disabled=busy;remove.setAttribute('aria-label',((v0) => globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_remove_file",`Remove ${v0}`,{v0}) ?? `Remove ${v0}`)(name));
  }
  function deskProgress(entry){
    const row=deskRows.get(entry),key=row&&[...files].find(([,f])=>f===entry)?.[0];
    if(key&&row.isConnected)deskFillRow(row,key,entry);
  }
  const deskSkipLink=()=>anyVideo()?'':`<button type="button" class="ext-desk-link" data-desk-mode="photos" ${busy?'disabled':''}>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_skip_video_upload","Skip video upload") ?? "Skip video upload")}</button>`;
  function deskHeadUI(){
    const video=captureMode==='video';
    const sample=`<button type="button" class="ext-desk-info ext-desk-sample" data-details="${video?'sample-video':'sample-photos'}" aria-controls="extDeskInfoPop" aria-expanded="false"><i class="fas ${video?'fa-circle-play':'fa-images'}" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_view_sample","View sample") ?? "View sample")}</button>`;
    return `<div class="ext-desk-title"><h2>${video?(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_upload_video_walkaround","Upload a video walkaround") ?? "Upload a video walkaround"):(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_upload_photos","Upload photos") ?? "Upload photos")}</h2><p>${video?(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_video_lead","Record a video of the entire house then upload it here. Or, upload from your phone at app.1m8.ai.") ?? "Record a video of the entire house then upload it here. Or, upload from your phone at app.1m8.ai."):(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_photos_lead","Upload one exterior photo of the house for each of the eight angles shown below.") ?? "Upload one exterior photo of the house for each of the eight angles shown below.")} ${sample}</p></div>`;
  }
  // Back sits at the start of the upload strip: to the map from the video, to the video from the photos.
  function deskBackUI(){
    if(captureMode==='photos'){const back=(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_121372231b5699","Back") ?? "Back");return `<button type="button" class="ext-desk-map" data-desk-mode="video" ${busy?'disabled':''} aria-label="${back}" data-fm-tooltip="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_back_to_video_tip","Back to the video walkaround") ?? "Back to the video walkaround")}"><i class="fas fa-arrow-left" aria-hidden="true"></i><span class="ext-desk-btn-text">${back}</span></button>`;}
    const name=(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_back_to_map","Back to Map") ?? "Back to Map");
    return `<button type="button" class="ext-desk-map" data-desk-pins ${busy?'disabled':''} aria-label="${name}" data-fm-tooltip="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_map_tip","Back to the map to move or add pins") ?? "Back to the map to move or add pins")}"><i class="fas fa-arrow-left" aria-hidden="true"></i><span class="ext-desk-btn-text">${name}</span></button>`;
  }
  // The walkaround guidance: the loop animation beside the three steps (the eight-angle grid when ordering from photos).
  function deskGuideUI(){
    if(captureMode==='photos')return deskAnglesUI();
    return `<div class="ext-desk-film">${orbitScene()}</div><div class="ext-desk-steps">${deskSteps()}${deskSkipLink()}</div>`;
  }
  function deskAnglesUI(){
    const i=Math.max(0,Math.min(structure,ctx.count-1)),ready=n=>views.filter(v=>files.get(n+':'+v)?.media_id).length;
    const pills=ctx.count>1?`<div class="ext-desk-pills" role="group" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_0dc366a939cb1d","Structure") ?? "Structure")}">${Array.from({length:ctx.count},(_,n)=>`<button type="button" class="ext-structure-pill" data-desk-pill="${n}" aria-pressed="${n===i}">${esc(deskStructureName(n))}</button>`).join('')}</div>`:'';
    const layout=['back-left','back','back-right','left',null,'right','front-left','front','front-right'];
    const cells=layout.map(v=>{
      if(!v)return `<div class="ext-desk-house"><svg viewBox="0 0 80 60" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_9e22418c14100e","House viewed from above, front at bottom") ?? "House viewed from above, front at bottom")}" role="img"><rect x="14" y="7" width="52" height="42" rx="4" fill="currentColor" opacity=".12"/><path d="M14 7L40 18L66 7M40 18V38M14 49L40 38L66 49" fill="none" stroke="currentColor" stroke-width="2"/><rect x="32" y="45" width="16" height="10" rx="2" fill="currentColor"/></svg><strong>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_4042bd99ed30d1","FRONT ↓") ?? "FRONT ↓")}</strong></div>`;
      const key=i+':'+v,f=files.get(key),name=esc(label(v));
      return `<div class="ext-desk-cell ${f?'has-file':''} ${f?.media_id?'is-done':''} ${f?.error?'is-failed':''}" data-desk-angle="${key}">${f?`<button type="button" class="ext-desk-cell-thumb" data-desk-preview="${key}" aria-haspopup="dialog" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_view_angle_photo","View {angle} photo",{angle:label(v)}) ?? `View ${name} photo`)}"><img src="${esc(referenceThumbnail(f))}" alt=""></button><button type="button" class="ext-desk-cell-remove" data-desk-remove="${key}" aria-label="${((v1) => globalThis.PlatformLanguage?.htmlText("firstmeasure","m_94fef39d56d52f",`Remove ${v1} photo`,{v1}) ?? `Remove ${v1} photo`)(name)}">×</button>`:`<button type="button" class="ext-desk-cell-add" data-desk-angle-pick="${key}" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","upload_angle_photo","Upload {angle} photo",{angle:label(v)}) ?? `Upload ${name} photo`)}"><span aria-hidden="true">+</span></button>`}<span class="ext-desk-cell-label">${name}${f&&(f.uploading||f.encoding)?' · <i class="ext-desk-spin"></i>':f?.error?' · !':''}</span></div>`;
    });
    return `${pills}<div class="ext-desk-grid">${cells.join('')}</div>`;
  }
  // One thin upload strip: drop, choose files, or record. Formats and limits live in its tooltip.
  function deskDropUI(){
    const video=captureMode==='video',target=deskTarget()+1;
    const text=!video?(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_drop_photos","Drag your photos here") ?? "Drag your photos here"):ctx.count>1?((v0) => globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_drop_structure",`Drag videos for Structure ${v0} here`,{v0}) ?? `Drag videos for Structure ${v0} here`)(target):(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_drop_videos","Drag your videos here") ?? "Drag your videos here");
    const tip=video?(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_video_limits","MP4, MOV or WebM · up to 120 MB each") ?? "MP4, MOV or WebM · up to 120 MB each")+'. '+(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_video_limit_tip","Shot in 4K? Record at 1080p, or in shorter segments, so each video stays under 120 MB.") ?? "Shot in 4K? Record at 1080p, or in shorter segments, so each video stays under 120 MB."):(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_2eb9e35e8239cf","Use JPG, PNG or WebP photos up to 8 MB, or MP4, MOV or WebM videos.") ?? "Use JPG, PNG or WebP photos up to 8 MB, or MP4, MOV or WebM videos.");
    return `<i class="fas fa-cloud-arrow-up ext-desk-drop-icon" aria-hidden="true"></i><span class="ext-desk-drop-label">${text}</span><button type="button" class="ext-desk-btn primary" data-desk-pick><i class="fas fa-arrow-up-from-bracket" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_choose_files","Choose files") ?? "Choose files")}</button>${video&&deskCanRecord()?`<button type="button" class="ext-desk-btn ghost" data-desk-record aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_record","Record") ?? "Record")}" data-fm-tooltip="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_record_tip","Record with this computer’s camera") ?? "Record with this computer’s camera")}"><i class="fas fa-video" aria-hidden="true"></i><span class="ext-desk-btn-text">${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_record","Record") ?? "Record")}</span></button>`:''}<i class="fas fa-circle-info ext-desk-tip" tabindex="0" role="img" aria-label="${tip}" data-fm-tooltip="${tip}"></i>`;
  }
  // What is still needed, one chip per structure; a chip also takes dropped files for its structure.
  function deskChipsUI(){
    const many=ctx.count>1,video=captureMode==='video',target=deskTarget();
    const chips=Array.from({length:ctx.count},(_,i)=>{
      const takes=orbitVideos(i).map(([,f])=>f),done=takes.some(f=>f.media_id&&!f.error),moving=takes.some(f=>f.uploading||f.encoding),failed=takes.some(f=>f.error);
      const angles=views.filter(v=>files.get(i+':'+v)?.media_id).length;
      let state,text;
      if(moving){state='busy';text=many?((v0) => globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_chip_busy_structure",`Structure ${v0} uploading`,{v0}) ?? `Structure ${v0} uploading`)(i+1):(globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_chip_busy","Walkaround uploading") ?? "Walkaround uploading");}
      else if(failed&&!done){state='failed';text=many?((v0) => globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_chip_failed_structure",`Structure ${v0}: upload failed`,{v0}) ?? `Structure ${v0}: upload failed`)(i+1):(globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_chip_failed","Walkaround upload failed") ?? "Walkaround upload failed");}
      else if(done||angles===8){state='done';text=many?deskStructureName(i):video||done?(globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_chip_done","Walkaround uploaded") ?? "Walkaround uploaded"):(globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_chip_angles_done","All eight angles") ?? "All eight angles");}
      else if(!video){state='needed';text=many?((v0,v1) => globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_chip_angles_structure",`Structure ${v0} · ${v1} of 8 angles`,{v0,v1}) ?? `Structure ${v0} · ${v1} of 8 angles`)(i+1,angles):((v0) => globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_chip_angles",`${v0} of 8 angles`,{v0}) ?? `${v0} of 8 angles`)(angles);}
      else{state='needed';text=many?((v0) => globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_chip_need_structure",`Structure ${v0} needs a walkaround`,{v0}) ?? `Structure ${v0} needs a walkaround`)(i+1):(globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_chip_need","Needs a video walkaround") ?? "Needs a video walkaround");}
      // One structure needs no "done" or "still needed" chip: the uploads are listed right below and the order column says what is missing.
      if((state==='done'||state==='needed')&&!many)return '';
      const icon=state==='done'?'<i class="fas fa-check" aria-hidden="true"></i>':state==='busy'?'<i class="ext-desk-spin" aria-hidden="true"></i>':state==='failed'?'<i class="fas fa-triangle-exclamation" aria-hidden="true"></i>':'<i class="ext-desk-dot" aria-hidden="true"></i>';
      return `<span class="ext-desk-chip is-${state}${video&&many&&i===target?' is-target':''}" data-desk-drop-structure="${i}">${icon}${esc(text)}</span>`;
    });
    const extras=[...files.keys()].filter(k=>k.includes(':additional')).length;
    if(extras)chips.push(`<span class="ext-desk-chip is-extra" data-desk-drop-extra tabindex="0" data-fm-tooltip="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_other_angles_hint","Add other angles of anything the video does not show well, like dormers, additions or tight side yards.") ?? "Add other angles of anything the video does not show well, like dormers, additions or tight side yards.")}"><i class="fas fa-images" aria-hidden="true"></i>${extras===1?(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_one_other_angle","1 other angle") ?? "1 other angle"):((v0) => globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_other_angle_count",`${v0} other angles`,{v0}) ?? `${v0} other angles`)(extras)}</span>`);
    return chips.filter(Boolean).join('');
  }
  // Ordering is a column of its own, styled like the roof report's: what you're ordering, delivery, total and the button.
  function deskBlocker(){const saved=error;error='';try{return orderBlocker();}finally{error=saved;}}
  function deskSideUI(){
    const q=option(),blocker=deskBlocker(),many=ctx.count>1;
    const structures=many?((v0) => globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_structure_count",`${v0} structures`,{v0}) ?? `${v0} structures`)(ctx.count):(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_one_structure","1 structure") ?? "1 structure");
    const summary=`<div class="ext-desk-what"><span class="ext-desk-what-icon" aria-hidden="true">${scopeIcon('full_house')}</span><div class="ext-desk-what-text"><strong>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_full_exterior","Full Exterior") ?? "Full Exterior")}</strong><small>${structures}</small></div></div><p class="ext-desk-includes"><button type="button" class="ext-desk-info" data-details="full_house" aria-controls="extDeskInfoPop" aria-expanded="false" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_full_exterior_info","Full Exterior report information") ?? "Full Exterior report information")}"><i class="fas fa-circle-info" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_76a7f763084e05"," What’s included") ?? " What’s included")}</button></p>`;
    const choices=quote?`<div class="r-expedite-wait"><div class="r-expedite-default-head"><div class="r-expedite-status"><strong>${esc(deliveryBusyLabel())}</strong><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_484b63459c1357","Estimated wait time right now") ?? "Estimated wait time right now")}</span></div><div class="r-expedite-eta">${((v2) => globalThis.PlatformLanguage?.htmlText("firstmeasure","m_7b8bab306cc5c2",`${v2} hr estimate`,{v2}) ?? `${v2} hr estimate`)(Math.round(quote.estimated_wait_minutes/60))}</div></div><div class="r-expedite-bar" style="--wait-position:${Math.max(0,Math.min(98,(quote.estimated_wait_minutes/60-9)/3*98))}%"><span class="r-expedite-marker" aria-hidden="true"></span></div><div class="r-expedite-bar-labels"><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_70bebe3d5e1c4a","9 hrs") ?? "9 hrs")}</span><span>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_a5dd2a1c20d0a5","12 hrs") ?? "12 hrs")}</span></div></div><div class="r-expedite-options" role="group" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_b73185deef6d79","Delivery") ?? "Delivery")}">${quote.options.map(o=>`<button type="button" class="r-expedite-btn ${o.key==='exteriors_standard'?'r-expedite-default':''} ${o.key===delivery?'selected':''}" data-delivery="${o.key}" aria-pressed="${o.key===delivery}" ${(o.key!=='exteriors_standard'&&closed())||busy?'disabled':''}><span class="r-expedite-copy"><span class="r-expedite-name">${esc(deliveryLabel(o))}</span>${o.key!=='exteriors_standard'?`<span class="r-expedite-pill">${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_b51f2220e8185c","Expedited") ?? "Expedited")}</span>`:''}</span><span class="r-expedite-price">${o.key!=='exteriors_standard'?'+':''}${money(o.key==='exteriors_standard'?o.unit_price:o.fee)}</span></button>`).join('')}</div>${closed()?`<p class="ext-desk-closed">${(globalThis.PlatformLanguage?.htmlText("firstmeasure","closed_expedite","Expediting unavailable while closed") ?? "Expediting unavailable while closed")}</p>`:''}`
      :quoteError?`<p class="ext-desk-quote" role="alert">${esc(quoteError)} <button type="button" data-reload>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_942087cc2d41e0","Retry") ?? "Retry")}</button></p>`
      :`<p class="ext-desk-quote">${(globalThis.PlatformLanguage?.htmlText("firstmeasure","m_29ee01b139b644","Loading prices…") ?? "Loading prices…")}</p>`;
    // Only something missing gets a message; a complete order needs none.
    const status=blocker||error?`<p class="ext-desk-status is-blocked" role="status"><i class="fas fa-circle-exclamation" aria-hidden="true"></i><span>${esc(blocker||error)}</span></p>`:'';
    const button=`<button type="button" class="r-btn primary r-report-submit ext-desk-order" data-desk-order ${busy||blocker||error?'disabled':''} data-fm-tooltip="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_8a958b5d470770","Delivery timing starts when your order is submitted.") ?? "Delivery timing starts when your order is submitted.")}">${busy?(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_ordering","Ordering…") ?? "Ordering…"):esc(orderLabel())}</button>`;
    return `${summary}<div class="r-expedite-panel visible ext-desk-pay ${closed()?'is-closed':''}">${choices}${status}${button}</div>`;
  }
  function deskFootUI(){
    if(captureMode==='video')return ready()?`<button type="button" class="ext-desk-btn primary ext-desk-next" data-desk-next ${busy?'disabled':''}>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_continue","Continue") ?? "Continue")}<i class="fas fa-arrow-right" aria-hidden="true"></i></button>`:'';
    return deskOrderShown()?'':`<button type="button" class="ext-desk-btn primary ext-desk-next" data-desk-skip-photos ${busy?'disabled':''}>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_continue","Continue") ?? "Continue")}<i class="fas fa-arrow-right" aria-hidden="true"></i></button>`;
  }
  function updateDesk(){
    if(!deskNode||!ctx)return;
    const video=captureMode==='video',recordingNow=deskRecording(),list=[...files].sort((a,b)=>(a[1].sequence||0)-(b[1].sequence||0));
    deskNode.classList.toggle('is-photos',!video);deskNode.classList.toggle('is-recording',recordingNow);deskNode.classList.toggle('has-files',list.length>0);deskNode.classList.toggle('is-ready',deskOrderShown()&&!recordingNow);deskNode.setAttribute('aria-busy',String(busy));
    deskHTML(deskNode.querySelector('[data-desk-head]'),deskHeadUI());
    deskHTML(deskNode.querySelector('[data-desk-alert]'),error?`<div class="ext-desk-alert" role="alert"><i class="fas fa-circle-exclamation" aria-hidden="true"></i><span>${esc(error)}</span><button type="button" data-desk-dismiss>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_48845bff334a50","Dismiss") ?? "Dismiss")}</button></div>`:'');
    const guide=deskNode.querySelector('[data-desk-guide]');deskHTML(guide,deskGuideUI());guide.classList.toggle('is-angles',!video);
    deskHTML(deskNode.querySelector('[data-desk-back]'),deskBackUI());
    deskHTML(deskNode.querySelector('[data-desk-drop]'),deskDropUI());
    deskHTML(deskNode.querySelector('[data-desk-chips]'),deskChipsUI());
    if(recordingNow)mountRecorder();else{if(recNode&&(deskNode.contains(recNode)||filmLayer?.contains(recNode))){stopCamera();recNode.remove();}closePhoneFilm();}
    const strip=deskNode.querySelector('[data-desk-list]'),keep=new Set();
    let reveal=null;
    list.forEach(([key,f],index)=>{let row=deskRows.get(f);const added=!row;if(!row){row=deskRow();deskRows.set(f,row);}keep.add(f);const wasFailed=row.classList.contains('is-failed');deskFillRow(row,key,f);if(strip.children[index]!==row)strip.insertBefore(row,strip.children[index]||null);if(added||(!wasFailed&&row.classList.contains('is-failed')))reveal=row;});
    for(const [f,row] of deskRows)if(!keep.has(f)){row.remove();deskRows.delete(f);}
    // A new file, or one that just failed, is scrolled into view inside the list (never the page).
    if(reveal){const bottom=reveal.offsetTop+reveal.offsetHeight-strip.clientHeight;if(bottom>strip.scrollTop)strip.scrollTop=bottom;else if(reveal.offsetTop<strip.scrollTop)strip.scrollTop=reveal.offsetTop;}
    deskListEdge(strip);
    deskHTML(deskNode.querySelector('[data-desk-foot]'),recordingNow?'':deskFootUI());
    deskHTML(deskNode.querySelector('[data-desk-side]'),deskSideUI());
    if(deskInfoOpen()){const b=deskNode.querySelector(`[data-details="${deskInfoPop().dataset.key}"]`);if(b){b.setAttribute('aria-expanded','true');placeDeskInfo(b);}else hideDeskInfo();}
    fillPhotoViewer();
  }
  // A long upload list scrolls on its own; an edge fades while more rows sit beyond it.
  function deskListEdge(strip){if(!strip)return;strip.style.setProperty('--fade-top',strip.scrollTop>2?'20px':'0px');strip.style.setProperty('--fade-bottom',strip.scrollHeight-strip.scrollTop-strip.clientHeight>2?'32px':'0px');}
  function deskClick(e){
    const target=e.target.closest('button');if(!target||!deskNode?.contains(target)||target.disabled)return;const d=target.dataset;
    if('deskRole' in d){if(!(e.detail===0&&Date.now()-(target.__spacePicked||0)<500))openDeskMenu(target);}
    else if('deskPins' in d){confirmedPins=null;ctx.setPinConfirmed?.(false);ctx.locationConfirmed=false;ctx.refresh?.();render();}
    else if(d.deskMode)switchMode(d.deskMode);
    else if('deskPick' in d)deskPick();
    else if('deskRecord' in d){structure=deskTarget();photoSummary=false;videoStage='record';cameraFallback=false;render();}
    else if(d.deskAnglePick)pickGuided(d.deskAnglePick);
    else if(d.deskPill!=null){structure=Number(d.deskPill);render();}
    else if(d.deskRetry)void send(files.get(d.deskRetry));
    else if(d.deskRemove)deskRemove(d.deskRemove);
    else if(d.deskPreview)deskPreview(d.deskPreview,target);
    else if('deskDismiss' in d){error='';render();}
    else if(d.delivery){delivery=d.delivery;render();}
    else if(d.details){e.stopPropagation();toggleDeskInfo(target);}
    else if('reload' in d){quoteError='';render();void load();}
    else if('deskOrder' in d)void deskOrder();
    else if('deskNext' in d)toPhotos();
    else if('deskSkipPhotos' in d){deskPhotosDone=true;render();}
  }
  // "What's included" is a card anchored to its link, like the scope choice's hover help: hover or focus shows it,
  // a click keeps it open, and there is no sheet or backdrop over the order window.
  let deskInfoTimer=null,deskInfoPinned=false,deskInfoBound=false;
  const deskInfoPop=()=>deskNode?.querySelector('.ext-desk-infopop');
  const deskInfoOpen=()=>!!deskInfoPop()?.classList.contains('is-open');
  function placeDeskInfo(button){
    const pop=deskInfoPop();if(!pop||!button?.isConnected)return;
    const d=deskNode.getBoundingClientRect(),b=button.getBoundingClientRect(),gap=10,edge=8;
    const width=Math.min(pop.classList.contains('is-sample')?420:340,d.width-edge*2);pop.style.width=width+'px';
    const left=Math.max(edge,Math.min(d.width-width-edge,b.left-d.left));
    const h=pop.offsetHeight,below=b.bottom-d.top+gap,above=b.top-d.top-gap-h,up=below+h>d.height-edge&&above>=edge;
    pop.style.left=left+'px';pop.style.top=Math.max(edge,up?above:below)+'px';
    pop.style.setProperty('--caret-x',Math.max(14,Math.min(width-14,b.left+b.width/2-d.left-left))+'px');
    pop.classList.toggle('is-above',up);
  }
  function showDeskInfo(button,pin=false){
    const pop=deskInfoPop(),key=button?.dataset.details,html=key&&(key.startsWith('sample-')?deskSampleHtml(key):ctx?.infoHtml?.(key));
    // A host without the card's content still gets the information, in its own dialog.
    if(!pop||!html){if(pin)ctx?.showInfo?.(key);return;}
    clearTimeout(deskInfoTimer);
    if(pop.dataset.key!==key||!pop.innerHTML){pop.innerHTML=html;pop.dataset.key=key;}
    if(pin)deskInfoPinned=true;
    pop.hidden=false;pop.classList.add('is-open');pop.classList.toggle('is-sample',key.startsWith('sample-'));button.setAttribute('aria-expanded','true');
    placeDeskInfo(button);pop.querySelector('video')?.play?.()?.catch?.(()=>{});
  }
  function hideDeskInfo(delay=0){
    clearTimeout(deskInfoTimer);
    const close=()=>{deskInfoPinned=false;const pop=deskInfoPop();if(pop){pop.classList.remove('is-open');pop.hidden=true;pop.querySelector('video')?.pause?.();}deskNode?.querySelectorAll('[data-details][aria-expanded="true"]').forEach(b=>b.setAttribute('aria-expanded','false'));};
    if(delay>0)deskInfoTimer=setTimeout(close,delay);else close();
  }
  // "View sample": the walkaround video, or the eight angles and some other angles, from a real house. On a phone a
  // tap enlarges a photo in place: a link would leave the order (the app opens it in place of the page).
  // On a phone the title is the popover's header, beside its close X (FM-573), so the card leaves it out.
  const sampleTitle=key=>key==='sample-video'?(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_sample_video_title","Sample video walkaround") ?? "Sample video walkaround"):(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_sample_photos_title","Sample photos") ?? "Sample photos");
  function deskSampleHtml(key,phone=false){
    const head=phone?'':`<h4>${sampleTitle(key)}</h4>`;
    if(key==='sample-video')return `<div class="ext-sample-card">${head}<video src="${esc(SAMPLE_VIDEO)}" poster="${esc(SAMPLE_POSTER)}" muted loop playsinline controls preload="metadata"></video></div>`;
    const layout=['back-left','back','back-right','left','right','front-left','front','front-right'];
    const other=(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_sample_other_angles","Other angles") ?? "Other angles");
    const item=(src,name='')=>phone?`<button type="button" data-sample-zoom aria-pressed="false" aria-label="${name||other}"><img src="${esc(src)}" alt="" loading="lazy">${name?`<span>${name}</span>`:''}</button>`:`<a href="${esc(src)}" target="_blank" rel="noopener"><img src="${esc(src)}" alt="" loading="lazy">${name?`<span>${name}</span>`:''}</a>`;
    return `<div class="ext-sample-card">${head}<div class="ext-sample-grid">${layout.map(v=>item(sampleImage(v),esc(label(v)))).join('')}</div><h4 class="ext-sample-more">${other}</h4><div class="ext-sample-grid">${Array.from({length:SAMPLE_OTHER_ANGLES},(_,i)=>item(sampleImage('other-'+(i+1)))).join('')}</div></div>`;
  }
  function toggleDeskInfo(button){if(deskInfoOpen()&&deskInfoPinned)hideDeskInfo();else showDeskInfo(button,true);}
  function bindDeskInfo(node){
    const trigger=e=>e.target.closest?.('.ext-desk [data-details]'),inside=el=>!!el?.closest?.('.ext-desk-infopop,.ext-desk [data-details]');
    node.addEventListener('mouseover',e=>{const b=trigger(e);if(b&&!b.disabled)showDeskInfo(b);else if(e.target.closest?.('.ext-desk-infopop'))clearTimeout(deskInfoTimer);});
    node.addEventListener('mouseout',e=>{if(!inside(e.target)||inside(e.relatedTarget)||deskInfoPinned)return;hideDeskInfo(120);});
    node.addEventListener('focusin',e=>{const b=trigger(e);if(b)showDeskInfo(b);else if(inside(e.target))clearTimeout(deskInfoTimer);});
    node.addEventListener('focusout',e=>{if(inside(e.target)&&!inside(e.relatedTarget))hideDeskInfo(120);});
    node.querySelector('[data-desk-side]').addEventListener('scroll',()=>{if(deskInfoOpen())hideDeskInfo();},{passive:true});
    if(deskInfoBound)return;deskInfoBound=true;
    document.addEventListener('pointerdown',e=>{if(deskInfoOpen()&&!inside(e.target))hideDeskInfo();},true);
    document.addEventListener('keydown',e=>{if(e.key!=='Escape'||!deskInfoOpen())return;const b=deskNode.querySelector('[data-details][aria-expanded="true"]');hideDeskInfo();e.stopPropagation();b?.focus();},true);
    window.addEventListener('resize',()=>{if(deskInfoOpen())hideDeskInfo();});
  }
  async function deskOrder(){if(busy||orderBlocker())return;busy=true;render();try{await ctx.submit();}finally{busy=false;render();}}
  function buildDesk(){
    const node=document.createElement('section');node.className='ext-order ext-desk';node.setAttribute('aria-label',(globalThis.PlatformLanguage?.text("firstmeasure","ext_desk_label","Footage and order") ?? "Footage and order"));
    node.innerHTML=`<div class="ext-desk-mid" data-desk-reveal><header class="ext-desk-head" data-desk-head></header><div data-desk-alert></div><div class="ext-desk-guide" data-desk-guide></div><div class="ext-desk-rec" data-guide-mount></div><div class="ext-desk-droprow"><span class="ext-desk-back" data-desk-back></span><div class="ext-desk-drop" data-desk-drop></div></div><div data-desk-chips role="status"></div><div class="ext-desk-list" data-desk-list role="list" aria-label="${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_uploads","Your uploads") ?? "Your uploads")}"></div><div class="ext-desk-foot" data-desk-foot></div></div><aside class="ext-desk-side" data-desk-side data-desk-reveal></aside><div class="ext-desk-infopop" id="extDeskInfoPop" hidden></div><div class="ext-desk-dropping" aria-hidden="true"><span><i class="fas fa-cloud-arrow-up"></i>${(globalThis.PlatformLanguage?.htmlText("firstmeasure","ext_desk_drop_to_upload","Drop to upload") ?? "Drop to upload")}</span></div>`;
    node.addEventListener('click',deskClick);
    bindDeskInfo(node);
    node.querySelector('[data-desk-list]').addEventListener('scroll',e=>deskListEdge(e.currentTarget),{passive:true});
    node.addEventListener('keydown',e=>{const role=e.target.closest?.('[data-desk-role]');if(!role||deskMenu?.button===role||role.disabled)return;if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();openDeskMenu(role);}});
    node.addEventListener('dragstart',e=>{const row=e.target.closest?.('.ext-desk-file');if(!row||busy)return;e.dataTransfer.setData('application/x-exterior-reference',row.dataset.key);e.dataTransfer.effectAllowed='move';});
    const spotOf=e=>e.target.closest?.('[data-desk-angle],[data-desk-drop-structure],[data-desk-drop-extra]');
    const clear=()=>{node.classList.remove('is-dragging');node.querySelectorAll('.is-drop-target').forEach(el=>el.classList.remove('is-drop-target'));};
    node.addEventListener('dragover',e=>{
      const moving=deskMoveDrag(e);if(!moving&&!deskFileDrag(e))return;e.preventDefault();e.dataTransfer.dropEffect=moving?'move':'copy';
      if(!moving)node.classList.add('is-dragging');const spot=spotOf(e);
      node.querySelectorAll('.is-drop-target').forEach(el=>{if(el!==spot)el.classList.remove('is-drop-target');});spot?.classList.add('is-drop-target');
    });
    node.addEventListener('dragleave',e=>{if(!node.contains(e.relatedTarget))clear();});
    node.addEventListener('drop',e=>{
      const spot=spotOf(e),from=e.dataTransfer?.getData('application/x-exterior-reference');clear();
      if(from&&files.has(from)){e.preventDefault();if(spot?.dataset.deskAngle)deskReassign(from,spot.dataset.deskAngle);else if(spot?.dataset.deskDropStructure!=null)deskReassign(from,spot.dataset.deskDropStructure+(files.get(from).kind==='video'?':walk':':extra'));else if(spot&&'deskDropExtra' in spot.dataset)deskReassign(from,Math.max(0,Math.min(structure,ctx.count-1))+':extra');return;}
      if(!deskFileDrag(e))return;e.preventDefault();e.stopPropagation();const list=Array.from(e.dataTransfer.files||[]);
      if(spot?.dataset.deskAngle){const photo=list.findIndex(file=>!isVideoFile(file));if(photo>=0)void upload(list.splice(photo,1)[0],spot.dataset.deskAngle,true);deskAdd(list);}
      else if(spot?.dataset.deskDropStructure!=null)deskAdd(list,{at:Number(spot.dataset.deskDropStructure)});
      else if(spot&&'deskDropExtra' in spot.dataset)deskAdd(list,{extra:true});
      else deskAdd(list);
    });
    return node;
  }
  // Files dropped anywhere else in the order window join the uploads instead of opening in the browser.
  function deskGuard(){
    if(deskGuarded)return;deskGuarded=true;
    const elsewhere=e=>deskShown&&!e.defaultPrevented&&deskFileDrag(e)&&!deskNode?.contains(e.target);
    document.addEventListener('dragover',e=>{if(elsewhere(e)){e.preventDefault();e.dataTransfer.dropEffect='copy';}});
    document.addEventListener('drop',e=>{if(elsewhere(e)){e.preventDefault();deskAdd(e.dataTransfer.files);}});
    document.addEventListener('keydown',e=>{if(e.key==='Escape'&&videoPreview){e.preventDefault();e.stopPropagation();closeVideoPreview();}},true);
  }
  function renderDesk(){
    if(deskOpening)return;
    if(!deskWanted()){if(deskShown||deskNode?.isConnected)closeDesk(true);return;}
    let host=document.querySelector('#rOverlay .r-preview-panel[data-panel="map"] .r-tab-main');if(!host)return;
    if(!deskShown||!deskNode?.isConnected||deskLeaving){deskOpening=true;try{host=openDesk(host)||host;}finally{deskOpening=false;}}
    deskShown=true;document.getElementById('rOverlay')?.classList.add('exteriors-capture');deskGuard();updateDesk();
  }
  // The map's footprint expands into the panel: it grows from where a side tray stood (or the right edge)
  // across the map, and its sections settle in just behind the edge.
  function openDesk(host){
    const resuming=!!deskLeaving;deskLeaving?.cancel();deskLeaving=null;
    if(!resuming){ctx.syncPhotoTabs?.();ctx.showMap?.();}
    host=document.querySelector('#rOverlay .r-preview-panel[data-panel="map"] .r-tab-main')||host;
    const before=host.getBoundingClientRect().width;let freed=false;
    // The panel needs the width an open side tray takes; the tray returns with the map.
    if(!resuming&&before&&before<900){const tab=document.querySelector('.fm-project-tray-tabs [data-tray][aria-selected="true"]'),close=document.querySelector('.fm-project-tray-close');if(tab&&close&&close.offsetParent!==null){deskTray=tab.dataset.tray;close.click();freed=true;}}
    if(!deskNode)deskNode=buildDesk();
    host.append(deskNode);deskShown=true;
    const width=host.getBoundingClientRect().width;
    if(!reduceCaptureMotion()&&width){
      const start=resuming?Math.max(0,width-24):freed&&width>before+40?before:width;
      // Hold the map at its old width under the panel so it does not visibly re-layout while covered.
      const map=freed?[...host.children].find(el=>el!==deskNode):null;if(map)map.style.width=before+'px';
      const sweep=deskNode.animate([{clipPath:`inset(0 0 0 ${start}px)`},{clipPath:'inset(0 0 0 0)'}],{duration:720,easing:'cubic-bezier(.65,0,.25,1)'});
      deskEdge(host,start,0,720,'cubic-bezier(.65,0,.25,1)');
      sweep.onfinish=sweep.oncancel=()=>map?.style.removeProperty('width');
      deskNode.querySelectorAll('[data-desk-reveal]').forEach((el,i)=>el.animate([{opacity:0,transform:'translateX(28px)'},{opacity:1,transform:'none'}],{duration:540,delay:240+i*70,easing:'cubic-bezier(.22,1,.36,1)',fill:'backwards'}));
    }
    return host;
  }
  function closeDesk(animate){
    const node=deskNode;deskShown=false;closePhotoViewer(false);document.getElementById('rOverlay')?.classList.remove('exteriors-capture');
    if(recNode&&(node?.contains(recNode)||filmLayer?.contains(recNode))){stopCamera();recNode.remove();videoStage='intro';}closePhoneFilm();
    if(deskLeaving)return;
    if(!node?.isConnected){restoreDeskTray();return;}
    const finish=()=>{const leaving=deskLeaving;deskLeaving=null;if(deskShown)return;node.remove();leaving?.cancel();restoreDeskTray();};
    if(animate&&!reduceCaptureMotion()){
      const width=node.getBoundingClientRect().width;
      deskLeaving=node.animate([{clipPath:'inset(0 0 0 0)'},{clipPath:`inset(0 0 0 ${width}px)`}],{duration:460,easing:'cubic-bezier(.55,0,.35,1)',fill:'forwards'});
      deskEdge(node.parentElement,0,width,460,'cubic-bezier(.55,0,.35,1)');
      deskLeaving.onfinish=finish;
    }else finish();
  }
  function deskEdge(host,from,to,duration,easing){
    if(!host)return;const edge=document.createElement('div');edge.className='ext-desk-edge';edge.setAttribute('aria-hidden','true');host.append(edge);
    const motion=edge.animate([{transform:`translateX(${from}px)`,opacity:1},{transform:`translateX(${to}px)`,opacity:to>from?.4:1}],{duration,easing,fill:'forwards'});motion.onfinish=motion.oncancel=()=>edge.remove();
  }
  function restoreDeskTray(){
    const key=deskTray;deskTray='';
    if(key&&!workspaceSuspended&&!document.querySelector('.fm-project-tray-tabs [data-tray][aria-selected="true"]'))document.querySelector(`.fm-project-tray-tabs [data-tray="${key}"]`)?.click();
  }
  injectCSS('exterior-desk-capture',`
    .ext-desk{position:absolute;inset:0;z-index:12;margin:0!important;display:grid;grid-template-columns:minmax(0,1fr) clamp(320px,36%,390px);background:#fff;color:#344054;font-size:13px;line-height:1.45;container:ext-desk/size;overflow:hidden}
    .ext-desk [hidden]{display:none!important}
    .ext-desk-mid{min-width:0;min-height:0;display:flex;flex-direction:column;gap:16px;padding:24px 28px 20px;container:ext-mid/inline-size}
    @container ext-mid (max-width:540px){.ext-desk-drop{gap:8px;padding-left:12px}.ext-desk-drop-icon{display:none}.ext-desk .ext-desk-drop .ext-desk-btn{padding:0 11px}.ext-desk .ext-desk-drop [data-desk-record]{width:36px;padding:0;justify-content:center}.ext-desk [data-desk-record] .ext-desk-btn-text,.ext-desk .ext-desk-map .ext-desk-btn-text{display:none}.ext-desk .ext-desk-droprow .ext-desk-map{padding:0 12px}.ext-desk-drop-label{font-size:12.5px}.ext-desk .ext-desk-mid .ext-desk-guide{grid-template-columns:136px minmax(0,1fr);gap:16px}.ext-desk .ext-desk-mid .ext-desk-film .ext-orbit-world{scale:.82}.ext-desk .ext-desk-mid .ext-desk-link{font-size:12px}.ext-desk .ext-desk-mid .ext-orbit-rec{left:8px;top:8px}.ext-desk .ext-desk-mid .ext-orbit-done{top:auto;right:8px;bottom:8px;white-space:nowrap}}
    .ext-desk-side{min-width:0;min-height:0;display:flex;flex-direction:column;gap:14px;padding:24px 24px 20px;border-left:1px solid #eaecf0;background:#fcfcfd;overflow:auto;scrollbar-width:thin;container:ext-side/inline-size}
    /* The order tray waits until every structure has its walkaround (or all eight photos): until then the capture
       column has the full width, then the tray's column opens and the tray slides in at its own width. */
    .ext-desk{grid-template-columns:minmax(0,1fr) auto}
    .ext-desk-side{width:clamp(320px,36cqw,390px);overflow-x:hidden;transition:width .45s cubic-bezier(.2,.7,.2,1),padding .45s cubic-bezier(.2,.7,.2,1),opacity .3s ease .15s,transform .45s cubic-bezier(.2,.7,.2,1)}
    .ext-desk-side>*{min-width:272px}
    .ext-desk:not(.is-ready) .ext-desk-side{width:0;padding-left:0;padding-right:0;border-left-width:0;opacity:0;transform:translateX(48px);visibility:hidden;transition:width .3s ease,padding .3s ease,opacity .2s ease,transform .3s ease,visibility 0s .3s}
    @media (prefers-reduced-motion:reduce){.ext-desk-side{transition:none}}
    @container ext-side (max-width:370px){.ext-desk-side .r-expedite-options{grid-template-columns:minmax(0,1fr)}.ext-desk-side .r-expedite-btn{min-height:52px}.ext-desk-side .r-expedite-copy{flex-direction:row;align-items:center;flex-wrap:wrap;gap:6px}.ext-desk-side .r-expedite-pill{margin:0;align-self:center}.ext-desk-side .r-expedite-status span{display:none}.ext-desk-side .r-expedite-price{font-size:21px}}
    .ext-desk .ext-desk-head{flex:none;display:flex;align-items:flex-start;gap:16px}
    .ext-desk-title{flex:1;min-width:0}
    .ext-desk .ext-desk-title h2{margin:0;font-size:21px;line-height:1.25;letter-spacing:-.4px;color:#101828;font-weight:700}
    .ext-desk .ext-desk-title p{margin:4px 0 0;font-size:13px;line-height:1.45;color:#667085}
    .ext-desk .ext-desk-map{flex:none;display:inline-flex;align-items:center;gap:7px;height:34px;padding:0 12px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#344054;font:inherit;font-weight:600;cursor:pointer;transition:background .15s,border-color .15s}
    .ext-desk .ext-desk-map:hover{background:#f9fafb;border-color:#98a2b3}
    .ext-desk .ext-desk-map:disabled{opacity:.55;cursor:default}
    .ext-desk-droprow{flex:none;display:flex;align-items:stretch;gap:10px}
    .ext-desk-droprow>.ext-desk-drop{flex:1;min-width:0}
    .ext-desk-back{display:contents}
    .ext-desk .ext-desk-droprow .ext-desk-map{height:auto;min-height:40px;border-radius:14px;padding:0 14px;white-space:nowrap}
    .ext-desk-infopop{position:absolute;z-index:30;box-sizing:border-box;padding:14px 16px;border:1px solid rgba(15,23,42,.12);border-radius:14px;background:#fff;box-shadow:0 18px 44px rgba(15,23,42,.18);text-align:left;color:#344054}
    .ext-desk-infopop:not(.is-open){display:none}
    .ext-desk-infopop::before{content:'';position:absolute;top:-6px;left:calc(var(--caret-x,24px) - 6px);width:10px;height:10px;background:#fff;border-left:1px solid rgba(15,23,42,.12);border-top:1px solid rgba(15,23,42,.12);transform:rotate(45deg)}
    .ext-desk-infopop.is-above::before{top:auto;bottom:-6px;transform:rotate(225deg)}
    .ext-desk-infopop .r-addon-info-card{position:relative}
    .ext-desk .ext-desk-link{border:0;background:none;color:#475467;font:inherit;font-size:12.5px;text-decoration:underline;text-underline-offset:3px;padding:4px 0;cursor:pointer;text-align:left}
    .ext-desk .ext-desk-link:hover{color:#101828}
    .ext-desk-alert{flex:none;display:flex;align-items:center;gap:10px;padding:9px 12px;background:#fef3f2;color:#b42318;border-radius:10px;animation:extDeskIn .24s ease-out}
    .ext-desk-alert span{flex:1;min-width:0}
    .ext-desk .ext-desk-alert button{border:0;background:none;color:inherit;font:inherit;font-weight:600;text-decoration:underline;cursor:pointer;padding:4px}
    .ext-desk [data-desk-alert]:empty{display:none}
    .ext-desk-guide{flex:none;display:grid;grid-template-columns:minmax(150px,36%) minmax(0,1fr);gap:22px;align-items:center}
    .ext-desk .ext-desk-film .ext-orbit{height:clamp(150px,21vh,210px)}
    .ext-desk .ext-desk-film .ext-orbit-world{scale:.92}
    .ext-desk-steps{min-width:0;display:flex;flex-direction:column;gap:6px}
    .ext-desk .ext-desk-steps .ext-orbit-steps{gap:10px}
    .ext-desk .ext-desk-steps .ext-orbit-steps li{font-size:13px;line-height:1.45}
    .ext-desk-guide.is-angles{flex:1 0 230px;min-height:0;display:flex;flex-direction:column;align-items:stretch;gap:10px}
    .ext-desk.is-photos .ext-desk-list{flex:0 1 auto;min-height:56px}
    .ext-desk-rec{display:none}
    .ext-desk.is-recording .ext-desk-guide,.ext-desk.is-recording .ext-desk-droprow,.ext-desk.is-recording .ext-desk-list{display:none}
    .ext-desk.is-recording .ext-desk-rec{display:flex;flex-direction:column;flex:1;min-height:0}
    /* Recording has one header: the recorder's own (it follows the take, and has its own way back). */
    .ext-desk-mid{position:relative}
    .ext-desk.is-recording .ext-desk-head{display:none}
    .ext-desk.is-recording .ext-rec-guide{display:none}
    .ext-desk .ext-rec{flex:1;min-height:0;display:grid;grid-template-rows:auto minmax(0,1fr) auto;gap:10px}
    .ext-desk .ext-rec .ext-camera{height:100%;min-height:0}
    .ext-desk .ext-rec .ext-capture-heading h3{font-size:19px}
    .ext-desk .ext-rec .ext-guide-footer{padding:0!important}
    .ext-desk-drop{flex:none;display:flex;align-items:center;gap:10px;padding:9px 10px 9px 16px;border:1.5px dashed color-mix(in srgb,var(--primary,#d93025) 35%,#d0d5dd);border-radius:14px;background:color-mix(in srgb,var(--primary,#d93025) 3%,white);transition:background .2s,border-color .2s}
    .ext-desk.is-dragging .ext-desk-drop{border-color:var(--primary,#d93025);background:color-mix(in srgb,var(--primary,#d93025) 9%,white)}
    .ext-desk-drop-icon{font-size:18px;color:var(--primary-readable,var(--primary,#d93025));transition:transform .25s cubic-bezier(.22,1,.36,1)}
    .ext-desk.is-dragging .ext-desk-drop-icon{transform:translateY(-2px) scale(1.12)}
    .ext-desk-drop-label{flex:1;min-width:0;font-size:13.5px;font-weight:600;line-height:1.3;color:#344054;text-wrap:balance}
    .ext-desk .ext-desk-btn{flex:none;display:inline-flex;align-items:center;gap:8px;height:36px;padding:0 14px;border-radius:10px;font:inherit;font-size:13px;font-weight:650;cursor:pointer;white-space:nowrap;transition:transform .15s,box-shadow .15s,background .15s}
    .ext-desk .ext-desk-btn.primary{border:0;background:var(--primary,#d93025);color:var(--on-primary,#fff)}
    .ext-desk .ext-desk-btn.primary:hover{transform:translateY(-1px);box-shadow:0 6px 14px color-mix(in srgb,var(--primary,#d93025) 28%,transparent)}
    .ext-desk .ext-desk-btn.ghost{border:1px solid #d0d5dd;background:#fff;color:#344054}
    .ext-desk .ext-desk-btn.ghost:hover{background:#f9fafb;border-color:#98a2b3}
    .ext-desk-foot{flex:none;display:flex;justify-content:flex-end;margin-top:auto}.ext-desk-foot:empty{display:none}
    .ext-desk .ext-desk-next{height:44px;padding:0 20px;font-size:14px;animation:ext-desk-next-in .3s cubic-bezier(.22,1,.36,1)}
    @keyframes ext-desk-next-in{from{opacity:0;transform:translateY(6px)}}
    @media (prefers-reduced-motion:reduce){.ext-desk .ext-desk-next{animation:none}}
    .ext-desk-tip{flex:none;font-size:14px;color:#98a2b3;cursor:help;padding:4px}
    .ext-desk [data-desk-chips]{flex:none;display:flex;flex-wrap:wrap;gap:6px}
    .ext-desk [data-desk-chips]:empty{display:none}
    .ext-desk-chip{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:999px;font-size:12px;font-weight:600;background:#f2f4f7;color:#475467;transition:box-shadow .15s,background .15s}
    .ext-desk-chip.is-done{background:#ecfdf3;color:#067647}
    .ext-desk-chip.is-needed{background:color-mix(in srgb,var(--primary,#d93025) 8%,white);color:var(--primary-readable,var(--primary,#d93025))}
    .ext-desk-chip.is-failed{background:#fef3f2;color:#b42318}
    .ext-desk-chip.is-target{box-shadow:inset 0 0 0 1.5px currentColor}
    .ext-desk-chip.is-extra{cursor:help}
    .ext-desk-chip i{font-size:11px}
    .ext-desk-dot{display:inline-block;width:6px;height:6px;border-radius:50%;background:currentColor}
    .ext-desk-chip .ext-desk-spin{width:11px;height:11px}
    .ext-desk .is-drop-target{box-shadow:0 0 0 3px color-mix(in srgb,var(--primary,#d93025) 22%,transparent)!important}
    .ext-desk-spin{display:inline-block;width:14px;height:14px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:extPhotoUploadSpin .8s linear infinite;vertical-align:-2px}
    .ext-desk-list{position:relative;flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:2px;margin:8px -8px 0;padding:2px 8px 0;scrollbar-width:thin;overscroll-behavior:contain}
    .ext-desk-list{-webkit-mask-image:linear-gradient(to bottom,transparent,#000 var(--fade-top,0px),#000 calc(100% - var(--fade-bottom,0px)),transparent);mask-image:linear-gradient(to bottom,transparent,#000 var(--fade-top,0px),#000 calc(100% - var(--fade-bottom,0px)),transparent)}
    .ext-desk-file{position:relative;flex:none;display:grid;grid-template-columns:56px minmax(0,1fr) auto;align-items:center;gap:12px;padding:6px 6px 6px 6px;border-radius:12px;overflow:hidden;cursor:grab;transition:background .15s}
    .ext-desk-file:hover{background:#f9fafb}
    .ext-desk-file:active{cursor:grabbing}
    .ext-desk-file.is-failed{background:#fffbfa}
    .ext-desk .ext-desk-thumb{position:relative;width:56px;height:42px;padding:0;border:0;border-radius:8px;overflow:hidden;background:#1d2939;cursor:zoom-in}
    .ext-desk-thumb img{width:100%;height:100%;object-fit:cover;display:block}
    .ext-desk-play{position:absolute;left:3px;bottom:3px;display:flex;align-items:center;gap:3px;padding:0 5px;border-radius:999px;background:#101828cc;color:#fff;font-size:9px;font-weight:700;line-height:1.6}.ext-desk-play i{font-size:6px}
    .ext-desk-file-info{min-width:0;display:flex;align-items:center;gap:12px}
    .ext-desk-file-top{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
    .ext-desk-file-top strong{min-width:0;font-size:13px;font-weight:600;color:#101828;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .ext-desk-file-top>span{min-width:0;font-size:12px;color:#667085;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-variant-numeric:tabular-nums}
    .ext-desk-file.is-done .ext-desk-file-top>span{color:#067647}.ext-desk-file.is-done .ext-desk-file-top>span::before{content:'✓ ';font-weight:700}
    .ext-desk-file.is-failed .ext-desk-file-top>span{color:#b42318;font-weight:600}
    .ext-desk .ext-desk-role{flex:none;display:inline-flex;align-items:center;gap:7px;max-width:58%;height:30px;padding:0 9px 0 10px;border:1px solid #e4e7ec;border-radius:8px;background:#fff;color:#344054;font:inherit;font-size:12px;cursor:pointer;text-align:left;transition:border-color .15s,box-shadow .15s}
    .ext-desk .ext-desk-role>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .ext-desk .ext-desk-role>i{flex:none;font-size:9px;color:#98a2b3;transition:transform .15s}
    .ext-desk .ext-desk-role:hover{border-color:#98a2b3}
    .ext-desk .ext-desk-role:focus-visible{outline:none;border-color:var(--primary,#d93025);box-shadow:0 0 0 3px color-mix(in srgb,var(--primary,#d93025) 14%,transparent)}
    .ext-desk .ext-desk-role[aria-expanded="true"]{border-color:var(--primary,#d93025);box-shadow:0 0 0 3px color-mix(in srgb,var(--primary,#d93025) 10%,transparent)}
    .ext-desk .ext-desk-role[aria-expanded="true"]>i{transform:rotate(180deg)}
    .ext-desk .ext-desk-role:disabled{cursor:default;opacity:.6}
    .ext-desk .ext-desk-role.needs-choice{border-color:#fdb022;background:#fffaeb;color:#93370d;font-weight:600}
    .ext-desk .ext-desk-role.needs-choice>i{color:#93370d}
    .ext-desk-role-pop{position:fixed;z-index:2147483600;max-width:320px;max-height:300px;display:flex;flex-direction:column;border:1px solid #e4e7ec;border-radius:10px;background:#fff;box-shadow:0 16px 40px rgba(16,24,40,.16),0 2px 6px rgba(16,24,40,.06);overflow:hidden;color:#101828;font-family:var(--ext-role-font,inherit);font-size:12.5px;animation:extRolePop .14s ease-out}
    @keyframes extRolePop{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}@keyframes extRolePopUp{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
    .ext-desk-role-pop{inset:auto;margin:0;padding:0}.ext-desk-role-pop[data-side="above"]{animation-name:extRolePopUp}
    .ext-desk-role-list{min-height:0;overflow:auto;padding:4px;scrollbar-width:thin;overscroll-behavior:contain}
    .ext-desk-role-group{padding:8px 8px 3px;font-size:10.5px;font-weight:650;color:#98a2b3;letter-spacing:.03em;text-transform:uppercase}
    .ext-desk-role-opt{display:flex;align-items:center;gap:8px;min-height:30px;padding:5px 8px;border-radius:7px;cursor:pointer;white-space:nowrap}
    .ext-desk-role-opt:hover,.ext-desk-role-opt.is-active{background:#f2f4f7}
    .ext-desk-role-opt[aria-selected="true"]{font-weight:600}
    .ext-desk-role-opt i{margin-left:auto;padding-left:10px;font-size:10px;color:var(--primary,#d93025)}
    /* The photo viewer: a modal dialog over the whole window. Its layout follows its own size. */
    .ext-photo-viewer{position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:0;border:0;background:#0c111df0;color:#fff;font-size:14px;line-height:1.4;container:ext-viewer/size;overscroll-behavior:contain}
    .ext-photo-viewer[open]{display:grid;grid-template-rows:auto minmax(0,1fr) auto}
    .ext-photo-viewer::backdrop{background:transparent}
    .ext-viewer-head{display:flex;align-items:center;gap:16px;padding:14px 16px 10px 24px;padding-top:max(14px,env(safe-area-inset-top,0px))}
    .ext-viewer-title{flex:1;min-width:0;display:flex;align-items:baseline;gap:12px}
    .ext-photo-viewer .ext-viewer-title h2{margin:0;min-width:0;font-size:16px;font-weight:650;line-height:1.3;color:#fff;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .ext-viewer-title span{flex:none;font-size:13px;color:#d0d5dd;font-variant-numeric:tabular-nums}
    .ext-photo-viewer .ext-viewer-close{flex:none;width:40px;height:40px;border:0;border-radius:50%;background:#fff;color:#1d2939;font:inherit;font-size:24px;line-height:1;cursor:pointer;display:grid;place-items:center;padding:0 0 2px}
    .ext-viewer-stage{position:relative;min-height:0;display:grid;place-items:center;padding:4px 72px}
    .ext-viewer-stage img{display:block;max-width:100%;max-height:100%;object-fit:contain;border-radius:10px;background:#000;box-shadow:0 12px 48px #0008;user-select:none}
    .ext-photo-viewer .ext-viewer-step{position:absolute;top:50%;width:48px;height:48px;margin-top:-24px;border:0;border-radius:50%;background:#ffffffeb;color:#1d2939;cursor:pointer;display:grid;place-items:center;padding:0;box-shadow:0 2px 10px #0004}
    .ext-viewer-step.is-prev{left:14px}.ext-viewer-step.is-next{right:14px}
    .ext-photo-viewer .ext-viewer-step:hover,.ext-photo-viewer .ext-viewer-close:hover{background:#fff;box-shadow:0 0 0 4px #ffffff40}
    .ext-viewer-foot{display:flex;align-items:center;justify-content:center;gap:10px;padding:12px 16px 18px;padding-bottom:max(18px,env(safe-area-inset-bottom,0px))}
    .ext-viewer-use{font-size:13px;font-weight:600;color:#d0d5dd}
    .ext-photo-viewer .ext-viewer-role{display:inline-flex;align-items:center;gap:10px;min-width:180px;max-width:min(360px,70cqw);height:40px;padding:0 12px 0 14px;border:1px solid #fff;border-radius:10px;background:#fff;color:#101828;font:inherit;font-size:14px;font-weight:600;cursor:pointer;text-align:left}
    .ext-viewer-role>span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .ext-viewer-role>svg{flex:none;width:16px;height:16px;color:#667085;transition:transform .15s}
    .ext-viewer-role[aria-expanded="true"]>svg{transform:rotate(180deg)}
    .ext-photo-viewer .ext-viewer-role.needs-choice{border-color:#fdb022;background:#fffaeb;color:#93370d}
    .ext-photo-viewer .ext-viewer-role:disabled{opacity:.6;cursor:default}
    .ext-photo-viewer button:focus-visible{outline:3px solid #fff;outline-offset:3px;box-shadow:0 0 0 6px var(--primary,#d93025)}
    .ext-photo-viewer [hidden]{display:none!important}
    @container ext-viewer (max-width:600px){.ext-viewer-head{padding-left:16px}.ext-viewer-stage{padding:4px 8px}.ext-photo-viewer .ext-viewer-step{top:auto;bottom:12px;margin-top:0;width:44px;height:44px}.ext-viewer-title{flex-direction:column;gap:0}.ext-photo-viewer .ext-viewer-role{min-width:0;flex:1}}
    @media(prefers-reduced-motion:reduce){.ext-desk-role-pop{animation:none}.ext-desk .ext-desk-role>i{transition:none}}
    .ext-desk-file-error{grid-column:2/-1;font-size:12px;line-height:1.35;color:#b42318;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
    .ext-desk-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
    .ext-desk-file-actions{display:flex;gap:0}
    .ext-desk .ext-desk-iconbtn{width:30px;height:30px;border:0;border-radius:8px;background:none;color:#98a2b3;font:inherit;font-size:18px;line-height:1;display:grid;place-items:center;cursor:pointer;transition:background .15s,color .15s}
    .ext-desk .ext-desk-iconbtn i{font-size:12px}
    .ext-desk .ext-desk-iconbtn:hover{background:#f2f4f7;color:#101828}
    .ext-desk-bar{position:absolute;left:68px;right:6px;bottom:2px;height:3px;border-radius:3px;background:#eaecf0;overflow:hidden}
    .ext-desk-bar i{display:block;height:100%;width:0;background:var(--primary,#d93025);transition:width .3s ease}
    .ext-desk-bar.is-indeterminate i{width:30%!important;animation:extDeskIndeterminate 1.1s ease-in-out infinite}
    .ext-desk-pills{display:flex;gap:6px;flex-wrap:wrap}
    .ext-desk-grid{flex:1;min-height:0;width:100%;max-width:620px;align-self:center;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));grid-template-rows:repeat(3,minmax(52px,1fr));gap:8px}
    .ext-desk-cell{position:relative;min-height:0;border:1.5px dashed #d0d5dd;border-radius:12px;background:#f9fafb;overflow:hidden;transition:border-color .15s,box-shadow .15s}
    .ext-desk-cell.has-file{border-style:solid;border-color:#e4e7ec}.ext-desk-cell.is-done{border-color:#75e0a7}.ext-desk-cell.is-failed{border-color:#fda29b}
    .ext-desk .ext-desk-cell-add{position:absolute;inset:0;width:100%;border:0;background:none;color:var(--primary-readable,var(--primary,#d93025));font:inherit;font-size:20px;cursor:pointer;display:grid;place-items:center;padding:0 0 16px}
    .ext-desk .ext-desk-cell-add:hover{background:color-mix(in srgb,var(--primary,#d93025) 5%,white)}
    .ext-desk .ext-desk-cell-thumb{position:absolute;inset:0;border:0;padding:0;cursor:zoom-in;background:#1d2939}
    .ext-desk-cell-thumb img{width:100%;height:100%;object-fit:cover;display:block}
    .ext-desk-cell-label{position:absolute;left:0;right:0;bottom:0;padding:3px 6px;font-size:11px;font-weight:600;text-align:center;color:#475467;pointer-events:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .ext-desk-cell.has-file .ext-desk-cell-label{background:#101828b8;color:#fff}
    .ext-desk .ext-desk-cell-remove{position:absolute;top:4px;right:4px;width:24px;height:24px;border:0;border-radius:50%;background:#fff;color:#344054;font:inherit;font-size:16px;line-height:1;cursor:pointer;box-shadow:0 1px 3px #0003;display:grid;place-items:center;padding:0}
    .ext-desk-house{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;overflow:hidden;min-height:0;color:var(--primary-readable,var(--primary,#d93025))}.ext-desk-house svg{width:56px;max-width:70%;height:auto;max-height:70%}.ext-desk-house strong{font-size:9px;letter-spacing:.08em}
    .ext-desk-angles-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
    .ext-desk-what{display:flex;align-items:center;gap:12px}
    .ext-desk-what-icon{width:42px;height:42px;flex:none;border-radius:12px;display:grid;place-items:center;background:color-mix(in srgb,var(--primary,#d93025) 9%,white);color:var(--primary-readable,var(--primary,#d93025))}
    .ext-desk-what-icon .ext-scope-icon{width:20px;height:20px}
    .ext-desk-what-text{flex:1;min-width:0;display:flex;flex-direction:column}
    .ext-desk-what-text strong{font-size:16px;font-weight:700;color:#101828;line-height:1.25}
    .ext-desk-what-text small{font-size:12.5px;color:#667085}
    .ext-desk .ext-desk-info{border:0;background:none;color:var(--primary-readable,var(--primary,#d93025));font:inherit;font-size:12.5px;font-weight:600;cursor:pointer;display:inline-flex;gap:5px;align-items:center;padding:0 2px;border-radius:6px;white-space:nowrap}
    .ext-desk .ext-desk-includes{margin:6px 0 0;font-size:12.5px;line-height:1.45;color:#475467}
        .ext-desk-side .ext-desk-pay{flex:none;gap:10px;padding:12px;margin:0}
    .ext-desk .ext-desk-closed,.ext-desk .ext-desk-quote{margin:0;font-size:12px;color:#667085}.ext-desk .ext-desk-quote[role=alert]{color:#b42318}
    .ext-desk .ext-desk-quote button{border:0;background:none;color:var(--primary,#d93025);font:inherit;font-weight:600;text-decoration:underline;cursor:pointer}
    .ext-desk .ext-desk-status{margin:0;display:flex;align-items:flex-start;gap:8px;padding:0 4px;font-size:12.5px;line-height:1.4}
    .ext-desk .ext-desk-status i{margin-top:2px}
    .ext-desk .ext-desk-status.is-blocked{color:#b54708}.ext-desk .ext-desk-status.is-ready{color:#067647;font-weight:600}
    .ext-desk .ext-desk-order{flex:none;min-height:48px;font:inherit;font-size:15px;font-weight:800}
    .ext-desk-dropping{position:absolute;top:8px;bottom:8px;left:8px;width:calc(100% - clamp(320px,36%,390px) - 16px);border:2px dashed var(--primary,#d93025);border-radius:18px;pointer-events:none;opacity:0;transition:opacity .15s;display:flex;align-items:flex-start;justify-content:center;padding-top:10px;z-index:20}
    .ext-desk-dropping span{display:inline-flex;align-items:center;gap:8px;padding:7px 14px;border-radius:999px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-weight:700;box-shadow:0 6px 18px #10182833}
    .ext-desk.is-dragging .ext-desk-dropping{opacity:1}
    .ext-desk-edge{position:absolute;top:0;bottom:0;left:-28px;width:28px;z-index:13;pointer-events:none;background:linear-gradient(to left,rgba(16,24,40,.16),rgba(16,24,40,0))}
    .ext-desk button:focus-visible,.ext-desk select:focus-visible,.ext-desk [tabindex]:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
    .ext-video-preview img{max-width:100%;max-height:calc(100dvh - 32px);border-radius:12px;background:#000}
    @keyframes extDeskIndeterminate{from{transform:translateX(-100%)}to{transform:translateX(340%)}}
    @keyframes extDeskIn{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
    /* With room to spare (two columns and a tall enough panel; the panel fills the project window, so its height is
       fixed), the walkaround animation is square at the same width and the steps spread down beside it; a shorter
       panel keeps the compact strip above. */
    @container ext-desk (min-width:641px) and (min-height:600px){
      .ext-desk-guide{grid-template-columns:clamp(240px,42%,340px) minmax(0,1fr);align-items:center;gap:36px;margin:14px 0 10px}
      /* More specific than the narrower-panel rules below, which set a fixed 150px height. */
      .ext-desk .ext-desk-guide .ext-desk-film{container-type:inline-size}
      .ext-desk .ext-desk-guide .ext-desk-film .ext-orbit{width:100%;height:100cqi;aspect-ratio:auto}
      .ext-desk .ext-desk-guide .ext-desk-film .ext-orbit-world{scale:1.1}
      .ext-desk-steps{gap:22px}
      .ext-desk .ext-desk-steps .ext-orbit-steps{gap:24px}
      .ext-desk .ext-desk-steps .ext-orbit-steps li{font-size:14px;line-height:1.55}
    }
    @container ext-desk (max-width:900px){.ext-desk-mid{padding:20px 20px 16px;gap:14px}.ext-desk-side{padding:20px 18px 16px}.ext-desk-guide{gap:16px}.ext-desk .ext-desk-steps .ext-orbit-steps li{font-size:12.5px}.ext-desk-drop-label{font-size:13px}}
    @container ext-desk (max-width:640px){.ext-desk{grid-template-columns:minmax(0,1fr);overflow:auto}.ext-desk-side{border-left:0;border-top:1px solid #eaecf0}.ext-desk-guide{grid-template-columns:minmax(0,1fr)}}
    /* A short order panel (not a short screen: the panel sits in the project window) packs tighter. */
    /* Filming on a phone held sideways (FM-621): the camera fills the screen, the controls stand in a column at the right.
       The layer sits above the project window and below a segment's preview; a toast shows on it. */
    .ext-phone-film{position:fixed;inset:0;z-index:2147483200;margin:0!important;display:flex;background:#0b0f17;color:#fff}.ext-phone-film~.ext-photo-toast{z-index:2147483300}
    .ext-phone-film .ext-rec{flex:1;min-width:0;display:grid;grid-template-columns:minmax(0,1fr) 112px;grid-template-rows:auto minmax(0,1fr);gap:0;margin:0}
    .ext-phone-film .ext-rec .ext-capture-heading{grid-column:1;grid-row:1;display:block;min-height:0;padding:8px 14px}
    .ext-phone-film .ext-rec .ext-capture-heading h3{margin:0;font-size:16px;line-height:1.25;color:#fff}
    .ext-phone-film .ext-rec .ext-capture-heading [data-rec-step]{margin-top:2px;color:#d0d5dd}
    .ext-phone-film .ext-rec .ext-camera{grid-column:1;grid-row:2;height:auto;min-height:0;border-radius:0}
    .ext-phone-film .ext-rec .ext-guide-footer{grid-column:2;grid-row:1 / 3;display:flex;position:static;background:transparent;padding:10px 10px 10px 8px!important}
    .ext-phone-film .ext-rec .ext-guide-buttons{flex:1;display:flex;flex-direction:column;justify-content:space-between;align-items:stretch;gap:10px;padding:0}
    .ext-phone-film .ext-rec .ext-guide-buttons .ext-tool{flex:none;width:100%}
    .ext-phone-film .ext-rec .ext-shutter-control{align-self:center}
    @container ext-desk (max-height:599px){.ext-desk-mid{padding-top:18px;gap:12px}.ext-desk-side{padding-top:18px;gap:12px}.ext-desk .ext-desk-film .ext-orbit{height:150px}}
    @media(prefers-reduced-motion:reduce){.ext-desk *{transition:none!important}.ext-desk-bar.is-indeterminate i{animation:none}.ext-desk-alert{animation:none}}
  `);
  P.ExteriorOrder={active,reset,render,prefer(value){preferredScope=value||null;if(!ctx||!preferredScope)return;applyPreferredScope();render();},renderPhotos:renderPhotoWorkspace,offersChoice:type=>allowed(type),selectedScope:type=>['commercial','multifamily'].includes(type)?'roof':ctx?.type===type?scope:null,
    orderSession(){return {scope,page,structure,guideIndex,photoIntroSeen,photoSummary,videoStage,fields:this.payload()};},
    restoreOrderSession(saved){
      if (!saved || !ctx || !allowed(ctx.type)) return;
      if (saved.scope === 'full_house') this.restore(saved.fields || {});
      else scope = saved.scope === 'roof' ? 'roof' : null;
      page = [0,1,2].includes(saved.page) ? saved.page : 0;
      structure = Math.max(0,Math.min(Number(saved.structure)||0,ctx.count-1));
      guideIndex = Math.max(0,Number(saved.guideIndex)||0);
      photoIntroSeen = !!saved.photoIntroSeen;photoSummary = !!saved.photoSummary;
      videoStage = saved.videoStage === 'record' ? 'record' : 'intro';
      render();
    },
    mobileDetailsReady:()=>active()&&pinsConfirmed()&&!!option()&&!busy&&!error,
    mobilePhotosReady:()=>active()&&photosReviewable(),
    mobilePhotoSummary:()=>photoSummary,
    mobileIntroShowing:()=>active()&&page===1&&(captureMode==='video'&&photoSummary||!photoSummary&&!cameraStage()),
    mobileIntroStart(){if(!this.mobileIntroShowing())return false;if(captureMode==='video'&&photoSummary)toPhotos();else if(captureMode==='video')videoStage='record';else photoIntroSeen=true;render();return true;},
    explainMissingPhotos,
    mobilePhotoBack(){
      if(captureMode==='video'){
        if(photoSummary){photoSummary=false;videoStage='record';render();return true;}
        if(videoStage!=='record')return false;
        if(recording())stopRecording();else recorderBack();
        return true;
      }
      if(photoSummary){visitGuide(guideIndex);return true;}
      if(!photoIntroSeen){backToVideo();return true;}
      if(guideIndex){visitGuide(guideIndex-1);return true;}
      photoIntroSeen=false;stopCamera();render();return true;
    },
    // Only the phone order has pages. Turning the phone upright mid-order asks for one before the next sync() says so: the
    // desktop layout goes, rather than taking back the page and being asked again, endlessly (FM-621).
    setMobilePage(step){if(!active())return;const wasDesk=!ctx.mobileOrder;ctx.mobileOrder=true;const next=step==='photos'?1:step==='final'?2:0,details=step==='details';if(wasDesk||page!==next||mobileDetails!==details){if(next!==1)stopCamera();page=next;mobileDetails=details;render();}},
    previewTabChanged(tab){if(tab!=='map')closeReferenceViewer();},
    failed(data){error=data?.message||data?.error||(globalThis.PlatformLanguage?.text("firstmeasure","ext_26a03939c7a9dc","Could not submit this order.") ?? "Could not submit this order.");page=0;if(data?.error==='pricing_changed'||data?.error==='exteriors_closed')scheduleQuote();render();},
    restore(fields){if(!ctx||!allowed(ctx.type)||fields.measurement_scope!=='full_house')return;scope='full_house';delivery=fields.report_expedite_option;notes=fields.tech_notes||'';ctx.setNotes?.(notes);page=0;let refs=[];try{refs=JSON.parse(fields.exterior_references||'[]');}catch{}for(const r of refs){const orbit=r.view==='orbital_video';files.set(r.structure+':'+(orbit?'video-'+r.media_id:r.view+(r.view==='additional'?'-'+r.media_id:'')),{media_id:r.media_id,name:orbit?(globalThis.PlatformLanguage?.text("firstmeasure","ext_video_walkaround","Video walkaround") ?? "Video walkaround"):(globalThis.PlatformLanguage?.text("firstmeasure","ext_angle_reference","{angle} reference",{angle:label(r.view)}) ?? label(r.view)+' reference'),...(orbit||r.kind==='video'?{kind:'video'}:{}),...(r.angle?{angleKey:r.structure+':'+r.angle}:{})});}
      // A draft resumes in the capture mode it was saved in.
      const hasVideo=refs.some(r=>r.view==='orbital_video'),hasViews=refs.some(r=>views.includes(r.view));
      captureMode=!hasVideo&&(hasViews||fields.exterior_capture_mode==='photos')?'photos':'video';photosFromVideo=false;photoIntroSeen=captureMode==='photos'&&hasViews;videoStage='intro';photoSummary=captureMode==='video'&&hasVideo;
      ctx.refresh();render();},needsChoice:()=>!!ctx&&!ctx.ordered&&ctx.orderWorkflow&&allowed(ctx.type)&&!scope,ready:()=>(page===2||deskShown&&deskOrderShown()||mobileDetails&&!!ctx?.mobileOrder)&&!orderBlocker(),orderBlocker,price:()=>option()?.amount??0,orderLabel,
    sync(context){ctx=context;const nextSignature=JSON.stringify([ctx.type,ctx.count,ctx.pins||[]]);if(nextSignature!==pinSignature){pinSignature=nextSignature;confirmedPins=null;if(active()){ctx.setPinConfirmed?.(false);if(ctx.setPinConfirmed)ctx.locationConfirmed=false;}if(page>0)page=0;}const propertySignature=JSON.stringify([ctx.getAddress?.()||'',ctx.pins||[]]);const changed=ctx.type!==lastType||ctx.count!==lastCount||propertySignature!==lastProperty;
      if(ctx.type!==lastType){resetGuide();selectedPhoto=null;structure=0;scope=null;page=0;for(const f of files.values())if(f.url)URL.revokeObjectURL(f.url);files.clear();}
      if(changed){generation++;quote=null;quoteError='';stopQuoteRetry();lastType=ctx.type;lastCount=ctx.count;lastProperty=propertySignature;for(const [key,f] of files)if(!key.startsWith('tray:')&&Number(key.split(':')[0])>=ctx.count){files.delete(key);files.set('tray:'+crypto.randomUUID(),f);}}
      applyPreferredScope();if(changed||(!quote&&!quoteTimer&&!quoteLoading&&!quoteError))scheduleQuote();render();},
    payload(){if(!active())return {};return {measurement_scope:'full_house',report_mode:'full',report_expedite_option:delivery,report_pricing_revision:quote?.pricing_revision,exteriors_quoted_amount:option()?.amount,include_gutter_measurements:'1',gutter_addon:'1',include_weather_report:'0',weather_addon:'0',tech_notes:ctx.getNotes?.()??notes,exterior_capture_mode:captureMode,exterior_references:JSON.stringify([...files].filter(([key,f])=>!key.startsWith('tray:')&&f.media_id).map(([key,f])=>({structure:Number(key.split(':')[0]),view:isVideoKey(key)?'orbital_video':key.includes(':additional')?'additional':key.split(':')[1],...(f.kind==='video'&&!isVideoKey(key)?{kind:'video'}:{}),media_id:f.media_id,...(f.angleKey&&key.includes(':additional')?{angle:f.angleKey.split(':')[1]}:{})})))};}
  };
})();
