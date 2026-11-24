import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const source=await readFile(new URL('../../libraries/markup/firstmate-markup.js',import.meta.url),'utf8');
async function fixture(browser,touch=false){
 const page=await browser.newPage({viewport:{width:1000,height:800},hasTouch:touch,isMobile:touch});
 await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1">');
 await page.evaluate(()=>{window.Portal={util:{injectCSS:(id,css)=>{const style=document.createElement('style');style.textContent=css;document.head.append(style);}}};});
 await page.addScriptTag({content:source});
 await page.evaluate(()=>{FirstMateMarkup.openPhotoViewer({photos:[]});document.querySelectorAll('.fm-photo-modal').forEach(node=>node.remove());const root=document.createElement('div');root.className='fm-photo-modal';root.style.cssText='inset:0;display:block';root.innerHTML='<div id="stage" style="position:absolute;left:50px;top:50px;width:800px;height:600px"></div>';document.body.append(root);window.markup=new FirstMateMarkup.PhotoMarkup(document.querySelector('#stage'));markup.setActive(true);markup.tool='text';});
 return page;
}
test('text boxes click wider, drag in either direction, resize independently and retain typed dimensions',async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
 const page=await fixture(browser);
 await page.mouse.click(150,150);
 assert.equal(await page.evaluate(()=>markup.items[0].width),.36);
 await page.keyboard.type('A note');
 assert.equal(await page.evaluate(()=>markup.items[0].text),'A note');
 await page.mouse.move(450,280);await page.mouse.down();await page.mouse.move(650,420,{steps:8});await page.mouse.up();
 let item=await page.evaluate(()=>markup.items[1]);assert.ok(Math.abs(item.width-.25)<.002);assert.ok(Math.abs(item.height-140/600)<.002);
 await page.keyboard.type('Sized note');assert.equal(await page.evaluate(()=>markup.items[1].text),'Sized note');
 const original=await page.evaluate(()=>({...markup.items[1]}));
 await page.locator('.fm-photo-markup-text').nth(1).hover();
 let handle=page.locator('[data-markup-handle="text-size"]').nth(1);let box=await handle.boundingBox();
 await page.mouse.move(box.x+10,box.y+10);await page.mouse.down();await page.mouse.move(box.x+90,box.y-30,{steps:8});await page.mouse.up();
 item=await page.evaluate(()=>markup.items[1]);assert.ok(item.width>original.width+.09);assert.ok(item.height<original.height-.05);assert.equal(item.fontPx,original.fontPx);
 const resized={width:item.width,height:item.height};
 await page.locator('.fm-photo-markup-text').nth(1).click();await page.keyboard.type(' more words');
 assert.deepEqual(await page.evaluate(()=>({width:markup.items[1].width,height:markup.items[1].height})),resized);
 await page.mouse.move(700,600);await page.mouse.down();await page.mouse.move(550,500,{steps:8});await page.mouse.up();
 item=await page.evaluate(()=>markup.items[2]);assert.ok(Math.abs(item.x-.625)<.002);assert.ok(Math.abs(item.width-.1875)<.002);
 }finally{await browser.close();}
});
test('text controls reveal on hover or touch focus, delete is undoable, and Done hides controls',async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{for(const touch of [false,true]){
 const page=await fixture(browser,touch);await page.mouse.click(200,200);await page.keyboard.type('Keep or delete');
 const text=page.locator('.fm-photo-markup-text'),remove=page.locator('[data-markup-delete]');
 if(!touch){await page.mouse.move(10,10);await page.waitForTimeout(700);assert.equal(await remove.isVisible(),false);await text.hover();}
 else await text.tap();
 assert.ok(await remove.isVisible());await remove.click();assert.equal(await text.count(),0);
 await page.evaluate(()=>markup.undo());assert.equal(await text.count(),1);assert.equal(await text.textContent(),'Keep or delete');
 await page.evaluate(()=>markup.setActive(false));await page.waitForTimeout(300);assert.equal(await remove.isVisible(),false);
 await page.close();
 }}finally{await browser.close();}
});

test('hover formatting tag changes text style and size without resizing, with undo',async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
 const page=await fixture(browser);await page.mouse.click(200,200);await page.keyboard.type('Format this');
 await page.mouse.move(10,10);await page.waitForTimeout(700);const tag=page.locator('[data-markup-format]');assert.equal(await tag.isVisible(),false);
 await page.locator('.fm-photo-markup-text').hover();assert.ok(await tag.isVisible());
 // GP-214: the bar floats just under its box and its icons keep their size, even where a host styles every svg in the layer.
 await page.waitForTimeout(300);
 await page.addStyleTag({content:'.fm-photo-modal .fm-photo-markup-layer svg{position:absolute;inset:0;width:100%;height:100%}'});
 const surfaces=await page.evaluate(()=>{const box=document.querySelector('.fm-photo-markup-text').getBoundingClientRect(),tag=document.querySelector('[data-markup-format]').getBoundingClientRect();return {gap:tag.top-box.bottom,left:tag.left-box.left,icons:[...document.querySelectorAll('[data-markup-format] svg')].map(svg=>svg.getBoundingClientRect().width)};});
 assert.ok(surfaces.gap>4&&surfaces.gap<12,`gap ${surfaces.gap}`);assert.ok(Math.abs(surfaces.left)<1);assert.ok(surfaces.icons.every(width=>width>0&&width<=17),`icons ${surfaces.icons}`);

 const before=await page.evaluate(()=>({...markup.items[0]}));
 await tag.getByRole('button',{name:'Bold',exact:true}).click();
 assert.equal(await page.locator('.fm-photo-markup-text').evaluate(el=>getComputedStyle(el).fontWeight),'400');
 await tag.getByRole('button',{name:'Italic',exact:true}).click();
 assert.equal(await page.locator('.fm-photo-markup-text').evaluate(el=>getComputedStyle(el).fontStyle),'italic');
 await tag.getByRole('spinbutton',{name:'Text size'}).fill('32');await page.keyboard.press('Enter');
 assert.equal(await page.evaluate(()=>markup.items[0].fontPx),32);
 await tag.getByRole('button',{name:'Increase text size'}).click();assert.equal(await page.evaluate(()=>markup.items[0].fontPx),33);
 await tag.getByRole('button',{name:'Decrease text size'}).click();assert.equal(await page.evaluate(()=>markup.items[0].fontPx),32);
 await page.evaluate(()=>{markup.undo();markup.undo();});

 assert.deepEqual(await page.evaluate(()=>[markup.items[0].width,markup.items[0].height]),[before.width,before.height]);
 await page.evaluate(()=>markup.undo());assert.equal(await page.evaluate(()=>markup.items[0].fontPx),before.fontPx);
 await page.mouse.move(10,10);await page.waitForTimeout(700);assert.equal(await tag.isVisible(),false);
 await page.evaluate(()=>markup.setActive(false));await page.waitForTimeout(300);assert.equal(await tag.isVisible(),false);
 }finally{await browser.close();}
});

test('GP-214: placing shows a clear outline, the X tolerates overshoot, and text takes the colour the dock shows',async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
 const page=await fixture(browser);
 const swatch=await page.evaluate(()=>getComputedStyle(document.querySelector('.r-proposal-markup-tool-swatch')).backgroundColor);
 assert.equal(await page.evaluate(()=>document.querySelector('[data-markup-color-pop] .is-selected')?.dataset.markupColor),await page.evaluate(()=>markup.color));
 await page.mouse.move(200,200);await page.mouse.down();await page.mouse.move(320,260,{steps:4});
 const placing=await page.locator('.fm-photo-markup-text').evaluate(el=>({placing:el.classList.contains('is-placing'),style:getComputedStyle(el).outlineStyle,width:parseFloat(getComputedStyle(el).outlineWidth)}));
 assert.deepEqual(placing,{placing:true,style:'dashed',width:2});
 await page.mouse.move(460,300,{steps:4});await page.mouse.up();await page.keyboard.type('Overshoot');
 const text=page.locator('.fm-photo-markup-text');
 assert.equal(await text.evaluate(el=>getComputedStyle(el).color),swatch);
 assert.equal(await text.evaluate(el=>el.classList.contains('is-placing')),false);
 await text.hover();await page.waitForTimeout(250);
 const remove=page.locator('[data-markup-delete]');
 const x=await remove.boundingBox();
 // Past the X's top right corner, outside the box: the controls stay, and the X's hit area still takes the click.
 await page.mouse.move(x.x+x.width+7,x.y-6,{steps:4});await page.waitForTimeout(700);
 assert.ok(await remove.isVisible());
 assert.equal(await page.evaluate(([px,py])=>!!document.elementFromPoint(px,py)?.closest('[data-markup-delete]'),[x.x+x.width+7,x.y+x.height/2]),true);
 await page.mouse.move(x.x+x.width+40,x.y-40,{steps:4});await page.waitForTimeout(700);
 assert.equal(await remove.isVisible(),false);
 // A click elsewhere with the Text tool while typing only ends the edit; an empty box is not kept.
 await text.click();await page.mouse.click(700,600);
 assert.equal(await text.count(),1);
 await page.mouse.click(600,500);assert.equal(await text.count(),2);
 await page.mouse.click(150,600);
 assert.equal(await text.count(),1);assert.equal(await page.evaluate(()=>markup.items.length),1);
 }finally{await browser.close();}
});
