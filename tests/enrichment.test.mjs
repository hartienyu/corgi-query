import test from 'node:test';
import assert from 'node:assert/strict';
import {createLenovoThermalEnricher,parseThermalMatrix} from '../enrichment/lenovo-thermal.mjs';

function page(rows) { return `<table id="TableThermalGrease"><tr><th>Product Name</th><th>MT</th><th>GPU/CPU Grease</th><th>Gel</th><th>Remark</th></tr>${rows.map(([name,type,material])=>`<tr><td>${name}</td><td>${type}</td><td>${material}</td><td>No</td><td></td></tr>`).join('')}</table>`; }
const request = type => ({brandId:'lenovo',device:{modelCode:type+'000XYZ',machineType:type}});
const response = html => new Response(html,{headers:{'Content-Type':'text/html'}});

test('matrix parsing uses the exact OEM table, decodes cells and preserves machine types',()=>{
  const rows=parseThermalMatrix(page([['Fixture &amp; Notebook','FX01 / FX02','PTM795X series']]));
  assert.deepEqual(rows,[{name:'Fixture & Notebook',machineTypes:['FX01','FX02'],material:'PTM795X series'}]);
  assert.throws(()=>parseThermalMatrix('<table><tr><td>FX01 PTM795X</td></tr></table>'));
});
test('PTM and Standard are explicitly service references and the shared snapshot avoids repeated downloads',async()=>{
  let calls=0;
  const enrich=createLenovoThermalEnricher({fetchImpl:async url=>{calls++;assert.equal(url,'https://seservice.lenovo.com/static_file/tape/tape.html');return response(page([['Fixture PTM','FX01','PTM795X series'],['Fixture grease','FX02','Standard']]));}});
  const ptm=await enrich(request('FX01')), grease=await enrich(request('FX02'));
  assert.equal(ptm.status,'enriched');assert.match(ptm.fields.cpuTim,/PTM795X/);assert.match(ptm.fields.gpuTim,/维修参考/);
  assert.match(grease.fields.cpuTim,/标准导热膏/);assert.equal(ptm.sources[0].evidenceLevel,'official_repair_reference');assert.equal(calls,1);
});
test('only an explicitly split CPU/GPU row assigns liquid metal to a chip',async()=>{
  const enrich=createLenovoThermalEnricher({fetchImpl:async()=>response(page([['Split fixture','FX01','GPU PTM795X SERIES/CPU Liquid Metal'],['Conditional fixture','FX02','PTM795X series(RTX with Liquid Metal combined FRU)']]))});
  const split=await enrich(request('FX01'));assert.match(split.fields.cpuTim,/液金/);assert.match(split.fields.gpuTim,/PTM795X/);
  const conditional=await enrich(request('FX02'));assert.equal(conditional.status,'not_found');assert.equal(conditional.fields,undefined);
});
test('wrong brands and contradictory machine types make no request; unknown and conflicting rows never guess',async()=>{
  let calls=0;const enrich=createLenovoThermalEnricher({fetchImpl:async()=>{calls++;return response(page([['Fixture A','FX01','Standard'],['Fixture B','FX01','PTM795X series']]));}});
  assert.equal((await enrich({brandId:'hp',device:{}})).status,'unsupported');
  assert.equal((await enrich({...request('FX01'),device:{modelCode:'FX02000XYZ',machineType:'FX01'}})).status,'not_found');assert.equal(calls,0);
  assert.equal((await enrich(request('FX01'))).status,'not_found');assert.equal((await enrich(request('FX99'))).status,'not_found');
});
test('errors, HTML verification pages and oversized responses remain unavailable',async()=>{
  for(const fetchImpl of [async()=>new Response('denied',{status:403}),async()=>response('<html>Verification required</html>'),async()=>{throw Error('network');}]) {
    assert.equal((await createLenovoThermalEnricher({fetchImpl})(request('FX01'))).status,'unavailable');
  }
  const enrich=createLenovoThermalEnricher({maxResponseBytes:20,fetchImpl:async()=>response(page([['Fixture','FX01','Standard']]))});
  assert.equal((await enrich(request('FX01'))).status,'unavailable');
});
test('an aborted caller cannot produce a result and the reusable matrix has a bounded lifetime',async()=>{
  let clock=1,calls=0;const enrich=createLenovoThermalEnricher({cacheTtlMs:10,now:()=>clock,fetchImpl:async()=>{calls++;return response(page([['Fixture','FX01','Standard']]));}});
  const aborted=new AbortController();aborted.abort();assert.equal((await enrich({...request('FX01'),signal:aborted.signal})).status,'unavailable');assert.equal(calls,0);
  await enrich(request('FX01'));clock=20;await enrich(request('FX01'));assert.equal(calls,2);
});
