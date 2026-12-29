export const quadPicker = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Quad view · FirstMeasure</title>
<style>
*{box-sizing:border-box}
body{margin:0;color:#eaf2f4;background:#0b1216;font:16px/1.5 system-ui}
main{max-width:820px;margin:auto;padding:clamp(22px,6vw,74px) 20px}
header{display:flex;align-items:center;gap:10px;font-weight:650}
svg{color:#83e4c9}
h1{font-size:clamp(38px,7vw,54px);letter-spacing:-.045em;margin:34px 0 0}
p{margin:0 0 25px;color:#adbdc4}
form,footer,a{display:flex;align-items:center;gap:10px}
input,button{font:inherit;color:inherit;border:1px solid #34454e;border-radius:9px;background:#142026;padding:12px 16px}
button{cursor:pointer;font-weight:600}
input{min-width:0;flex:1}
form button{color:#0a2421;background:#85e5ca;border-color:transparent}
button:hover{filter:brightness(1.16)}
:focus-visible{outline:3px solid #75d6fd;outline-offset:2px}
details{margin-top:14px;font-size:14px;color:#b6cad1}
summary{cursor:pointer;width:fit-content}
details form{margin:12px 0}
h2{font-size:15px;font-weight:600;color:#adbdc4;margin:34px 0 12px}
a{color:inherit;justify-content:space-between;text-decoration:none;padding:16px 10px;border-top:1px solid #28363d}
a:hover{background:#16272d}
span{overflow-wrap:anywhere;font-weight:550}
small{display:block;font-weight:400;color:#9aadb4;font-size:13px}
b{font-size:13px;font-weight:550;white-space:nowrap;color:#adbdc4}
.ready{color:#85e5ca}
footer{justify-content:space-between;margin-top:16px;font-size:14px}
footer button{padding:7px 14px}
button:disabled{opacity:.4;cursor:default}
[hidden]{display:none}
</style>
<main>
<header><svg width="23" height="23" viewBox="0 0 22 22" fill="currentColor" aria-hidden="true">
<rect width="10" height="10" rx="2"/><rect x="12" width="10" height="10" rx="2" opacity=".6"/>
<rect y="12" width="10" height="10" rx="2" opacity=".6"/><rect x="12" y="12" width="10" height="10" rx="2"/></svg>FirstMeasure</header>
<h1>Quad view</h1>
<p>Open a project to check 45° photography. Switch to 3D tiles where a capture is available.</p>
<form id="search"><input type="search" aria-label="Project address" placeholder="Search by address" maxlength="180"><button>Search</button></form>
<details><summary>Open by project ID</summary>
<form id="direct"><input aria-label="Project ID" placeholder="Project ID" pattern="[a-zA-Z0-9_\\-]+" required maxlength="128"><button>Open</button></form></details>
<h2 role="status">Loading projects…</h2>
<section></section>
<footer hidden><button>Previous</button><output></output><button>Next</button></footer>
</main>
<script>
const find=s=>document.querySelector(s), results=find('section'), heading=find('h2'), footer=find('footer');
const project=id=>'/v1/firstmeasure/projects/'+encodeURIComponent(id)+'/quad';
let current=1, query='', controller;
find('#direct').onsubmit=e=>{e.preventDefault();location.assign(project(find('#direct input').value.trim()))};
find('#search').onsubmit=e=>{e.preventDefault();query=find('#search input').value.trim();list(1)};
find('footer button').onclick=()=>list(current-1);
find('footer button:last-child').onclick=()=>list(current+1);
async function list(page){
  controller?.abort();
  controller=new AbortController();
  const {signal}=controller;
  results.replaceChildren();
  footer.hidden=true;
  heading.textContent='Loading projects…';
  try{
    const response=await fetch('/v1/firstmeasure/projects/list',{
      method:'POST',signal,headers:{'Content-Type':'application/json'},
      body:JSON.stringify({refresh:true,filter:'org',view:'card',limit:8,page,search:query})
    });
    if(response.status===401){heading.textContent='Please sign in to FirstMeasure again.';return}
    if(!response.ok) throw Error();
    const {projects,pagination}=await response.json();
    if(signal.aborted) return;
    current=page;
    const pages=pagination.total_pages;
    heading.textContent=projects.length ? (query?'Search results':'Recent projects') : 'No projects found. Try another address or a project ID.';
    footer.hidden=pages<=1;
    find('output').textContent=page+' / '+pages;
    find('footer button').disabled=page<=1;
    find('footer button:last-child').disabled=page>=pages;
    for(const row of projects){
      const link=document.createElement('a'), label=document.createElement('span'), id=document.createElement('small'), badge=document.createElement('b');
      link.href=project(row.id);
      label.textContent=row.address || 'Untitled project';
      id.textContent=row.id;
      label.append(id);
      badge.textContent='Checking…';
      link.append(label,badge);
      results.append(link);
      fetch(link.href+'?availability=1',{signal}).then(r=>{if(!r.ok) throw Error();return r.json()}).then(data=>{
        badge.textContent=data.available?'3D tiles available →':'Try photography →';
        if(data.available) badge.className='ready';
      }).catch(()=>{badge.textContent='Open →'});
    }
  }catch{if(!signal.aborted) heading.textContent='Could not load projects. Search again or open by project ID.'}
}
list(1);
</script></html>`;
