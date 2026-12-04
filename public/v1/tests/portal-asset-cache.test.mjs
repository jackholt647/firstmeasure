import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

test('portal asset URLs reuse unchanged bytes and change when file contents change',async t=>{
  if(spawnSync('php',['--version']).error){t.skip('PHP is not installed');return;}
  const dir=await mkdtemp(path.join(tmpdir(),'fm-asset-cache-'));
  try {
    await writeFile(path.join(dir,'asset-version.php'),await readFile(new URL('../../portal/asset-version.php',import.meta.url)));
    const asset=path.join(dir,'app.js');
    const version=()=>{
      const result=spawnSync('php',['-r',"require 'asset-version.php'; echo portalAssetVersion('app.js');"],{cwd:dir,encoding:'utf8'});
      assert.equal(result.status,0,result.stderr);
      return result.stdout;
    };
    await writeFile(asset,'const value=1;');
    const first=version();
    assert.match(first,/^[a-f0-9]{16}$/);
    assert.equal(version(),first,'a separate page request has the same asset URL');
    await writeFile(asset,'const value=2;');
    assert.notEqual(version(),first,'even a same-size change invalidates the cache');
  } finally {await rm(dir,{recursive:true,force:true});}
});

// Scaling audit 2026-12-04, browser finding 10: the hashes were recomputed (24 MB read) on every page render.
test('portal asset versions are computed once per release directory and reused while the file is unchanged',async t=>{
  if(spawnSync('php',['--version']).error){t.skip('PHP is not installed');return;}
  const {createHash}=await import('node:crypto');
  const {utimes,readdir}=await import('node:fs/promises');
  const dir=await mkdtemp(path.join(tmpdir(),'fm-asset-cache-'));
  const temp=await mkdtemp(path.join(tmpdir(),'fm-asset-cache-tmp-'));
  try {
    await writeFile(path.join(dir,'asset-version.php'),await readFile(new URL('../../portal/asset-version.php',import.meta.url)));
    const asset=path.join(dir,'app.js');
    const php=code=>{
      const result=spawnSync('php',['-d',`sys_temp_dir=${temp}`,'-r',`require 'asset-version.php'; ${code}`],{cwd:dir,encoding:'utf8'});
      assert.equal(result.status,0,result.stderr||result.stdout);
      return result.stdout;
    };
    const version=()=>php("echo portalAssetVersion('app.js');");
    const sha=text=>createHash('sha256').update(text).digest('hex').slice(0,16);
    const settle=async()=>{const old=new Date(Date.now()-60_000);await utimes(asset,old,old);};
    const stored=async()=>{
      const files=(await readdir(temp)).filter(name=>/^firstmate-asset-versions-[0-9a-f]{16}\.json$/.test(name));
      return files.length?JSON.parse(await readFile(path.join(temp,files[0]),'utf8')):null;
    };

    await writeFile(asset,'const value=1;');
    assert.equal(version(),sha('const value=1;'),'the version is still the first 16 hex digits of the sha256');
    assert.equal(await stored(),null,'a file written a moment ago is hashed, not remembered');

    await settle();
    assert.equal(version(),sha('const value=1;'));
    const cache=await stored();
    assert.equal(cache.files['app.js'][2],sha('const value=1;'),'an unchanged release file is remembered');

    // Proof the next render reads the stored version instead of hashing: a planted value comes back.
    cache.files['app.js'][2]='0123456789abcdef';
    const [name]=(await readdir(temp)).filter(entry=>entry.endsWith('.json'));
    await writeFile(path.join(temp,name),JSON.stringify(cache));
    assert.equal(version(),'0123456789abcdef');
    assert.equal(php("echo portalAssetVersion('app.js'), portalAssetVersion('app.js'), portalAssetVersion('nope.js');"),'0123456789abcdef0123456789abcdefmissing');

    // A changed file (size or time) is hashed again and the stored entry replaced.
    await writeFile(asset,'const value=22;');
    assert.equal(version(),sha('const value=22;'));
    await settle();
    assert.equal(version(),sha('const value=22;'));
    assert.equal((await stored()).files['app.js'][2],sha('const value=22;'));

    // A damaged or foreign store is ignored, never trusted.
    await writeFile(path.join(temp,name),'{not json');
    assert.equal(version(),sha('const value=22;'));
    await writeFile(path.join(temp,name),JSON.stringify({dir:'/another/release',files:{'app.js':[1,1,'ffffffffffffffff']}}));
    assert.equal(version(),sha('const value=22;'));
  } finally {await rm(dir,{recursive:true,force:true});await rm(temp,{recursive:true,force:true});}
});

test('every portal timestamp asset is now content versioned',async()=>{
  const portal=await readFile(new URL('../../portal/index.php',import.meta.url),'utf8');
  assert.doesNotMatch(portal,/\$ver\s*=\s*time\(/);
  const assets=[...portal.matchAll(/(?:src|href)="([^"?]+)\?v=<\?= portalAssetVersion\('([^']+)'\) \?>"/g)];
  assert.ok(assets.length>100);
  for(const [,url,file] of assets)assert.equal(file,url);
});
