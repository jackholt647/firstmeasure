// GP-240: a shift-click range in the staff Customers list cleared the selection
// first, so rows picked before the range were dropped. The range adds to it.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'../public/measure/internal/portal_scripts/customers.js'),'utf8');

test('a shift range adds to the Customers selection',()=>{
  const at=src.indexOf('e.shiftKey && lastClickedIndex !== null');
  const stop=src.indexOf('for (let i = lo; i <= hi; i++)',at);
  assert.ok(at>=0&&stop>at,'shift-range block not found');
  assert.doesNotMatch(src.slice(at,stop),/\.clear\(\)/);
});
