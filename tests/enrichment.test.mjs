import test from 'node:test';
import assert from 'node:assert/strict';
import {createLenovoThermalEnricher,parseThermalMatrix} from '../enrichment/lenovo-thermal.mjs';
import {createRepairEnricher} from '../enrichment/index.mjs';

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

test('combined enrichment requests only missing targets and passes public identity rather than a serial',async()=>{
  const calls=[];
  const enrich=createRepairEnricher({thermal:async()=>{throw Error('Thermal should be skipped');},
    specifications:async input=>{calls.push(['spec',input]);return {status:'enriched',fields:{memorySlotsTotal:0,ssdSlotsTotal:2},sources:[]};},
    manuals:async input=>{calls.push(['manual',input]);return {status:'enriched',resources:[{url:'https://download.lenovo.com/fixture-manual.pdf',kind:'manual'}],sources:[]};}});
  const result=await enrich({brandId:'lenovo',device:{modelCode:'FX01000XYZ',machineType:'FX01',serialNumber:'FIXTURE-PRIVATE-SERIAL'},missing:['memorySlotsTotal','ssdSlotsTotal','manual']});
  assert.deepEqual(calls.map(([name])=>name).sort(),['manual','spec']);
  assert.equal(result.fields.memorySlotsTotal,0);assert.equal(result.fields.ssdSlotsTotal,2);assert.equal(result.resources.length,1);
  assert.ok(!JSON.stringify(calls).includes('FIXTURE-PRIVATE-SERIAL'));
});

test('a failed document provider preserves completed thermal and specification results in partial callbacks',async()=>{
  const partials=[];
  const enrich=createRepairEnricher({thermal:async()=>({status:'enriched',fields:{cpuTim:'Fixture paste'},sources:[]}),
    specifications:async()=>({status:'enriched',fields:{ssdSlotsTotal:2,ssdType:'M.2 2280 PCIe 4.0 x4'},resources:[],sources:[]}),
    manuals:async()=>{throw Error('Official directory temporarily unavailable');},china:async()=>({status:'not_found'}),repairDocs:async()=>({status:'not_found'})});
  const result=await enrich({brandId:'lenovo',device:{},onPartial:value=>partials.push(value)});
  assert.equal(result.status,'unavailable');assert.equal(result.fields.cpuTim,'Fixture paste');assert.equal(result.fields.ssdSlotsTotal,2);
  assert.equal(partials.length,5);assert.equal(partials.at(-1).fields.ssdSlotsTotal,2);
});

test('China-only platforms fall back by public model identity while a known manual skips the China search',async()=>{
  let searches=0;const privateSerial='FIXTURE-PRIVATE-SERIAL';
  const china=async input=>{searches++;assert.ok(!JSON.stringify(input).includes(privateSerial));return {status:'enriched',fields:{},resources:[{kind:'manual',url:'https://iknow.lenovo.com.cn/detail/123'}],sources:[]};};
  const make=manuals=>createRepairEnricher({manuals,china});
  const missing=await make(async()=>({status:'not_found'}))({brandId:'lenovo',device:{modelCode:'FX01',serialNumber:privateSerial},missing:['manual']});
  assert.equal(searches,1);assert.equal(missing.resources.length,1);
  await make(async()=>({status:'enriched',resources:[{kind:'manuals',url:'https://pcsupport.lenovo.com/fixture'}]}))({brandId:'lenovo',missing:['manual']});
  assert.equal(searches,1);
});

test('bare four-character Lenovo machine type resolves thermal fields without a full MTM',async()=>{
  const enrich=createLenovoThermalEnricher({fetchImpl:async()=>response(page([['Fixture','FX01','Standard']]))});
  const result=await enrich({brandId:'lenovo',device:{modelCode:'FX01'}});
  assert.equal(result.status,'enriched');assert.match(result.fields.cpuTim,/标准导热膏/);
});

test('an existing manual entry still permits missing guide specifications and China search is shared',async()=>{
  let calls=0;
  const enrich=createRepairEnricher({specifications:async()=>({status:'not_found'}),manuals:async()=>({status:'not_found'}),
    china:async()=>{calls++;return {status:'enriched',fields:{ssdSlotsTotal:2,ssdType:'M.2 2242 或 2280；PCIe 4.0 x4 或 5.0 x4（依配置）'},resources:[]};}});
  const result=await enrich({brandId:'lenovo',model:{resources:[{kind:'manual',url:'https://iknow.lenovo.com.cn/detail/123'}]},missing:['ssdSlotsTotal','ssdType','manual']});
  assert.equal(calls,1);assert.equal(result.fields.ssdSlotsTotal,2);assert.match(result.fields.ssdType,/PCIe/);
});

test('a precise primary specification is retained when a later shared guide supplies a wider alternative',async()=>{
  const enrich=createRepairEnricher({specifications:async()=>({status:'enriched',fields:{ssdType:'M.2 2280 PCIe 4.0 x4'},resources:[]}),
    china:async()=>({status:'enriched',fields:{ssdSlotsTotal:2,ssdType:'M.2 2242 或 2280；PCIe 4.0 x4 或 5.0 x4（依配置）'}})});
  const result=await enrich({brandId:'lenovo',missing:['ssdSlotsTotal','ssdType']});
  assert.equal(result.fields.ssdSlotsTotal,2);assert.equal(result.fields.ssdType,'M.2 2280 PCIe 4.0 x4');
});

test('China fallback starts before a slow specification finishes and preserves a verified article when PDF work aborts',async()=>{
  const controller=new AbortController();const partials=[];
  const enrich=createRepairEnricher({
    specifications:async input=>new Promise(resolve=>input.signal.addEventListener('abort',()=>resolve({status:'unavailable'}),{once:true})),
    manuals:async()=>({status:'not_found'}),
    china:async input=>{
      input.onPartial({status:'enriched',resources:[{kind:'manual',url:'https://iknow.lenovo.com.cn/detail/123'}]});
      controller.abort();throw Error('PDF deadline');
    }
  });
  const result=await enrich({brandId:'lenovo',missing:['manual','ssdSlotsTotal'],signal:controller.signal,onPartial:value=>partials.push(value)});
  assert.equal(result.status,'unavailable');assert.equal(result.resources.length,1);
  assert.ok(partials.some(value=>value.resources.some(item=>item.kind==='manual')));
});

test('official documents can enrich resources without inventing any specification fields',async()=>{
  const enrich=createRepairEnricher({manuals:async()=>({status:'enriched',fields:{},resources:[{url:'https://support.hp.com/fixture-manuals',kind:'manuals'}],sources:[]})});
  const result=await enrich({missing:['manual']});
  assert.equal(result.status,'enriched');assert.deepEqual(result.fields,{});assert.equal(result.resources.length,1);
});

test('missing GPU classification uses public specifications without running thermal or device-specific searches',async()=>{
  let calls=0;
  const enrich=createRepairEnricher({specifications:async input=>{
    calls++;assert.equal(input.device.machineType,'FX01');assert.ok(!JSON.stringify(input).includes('FIXTURE-PRIVATE-SERIAL'));
    return {status:'enriched',fields:{gpuType:'integrated'}};
  },thermal:async()=>{throw Error('Thermal should not run');},repairDocs:async()=>{throw Error('Known classification needs no repair fallback');}});
  const result=await enrich({brandId:'lenovo',device:{machineType:'FX01',serialNumber:'FIXTURE-PRIVATE-SERIAL'},missing:['gpuType']});
  assert.equal(calls,1);assert.equal(result.fields.gpuType,'integrated');assert.equal(result.fields.gpuTim,undefined);
});

test('GPU classification and missing material share one bounded repair-document fallback',async()=>{
  let repairs=0,china=0;
  const enrich=createRepairEnricher({thermal:async()=>({status:'not_found'}),specifications:async()=>({status:'not_found'}),
    repairDocs:async()=>{repairs++;return {status:'enriched',fields:{gpuType:'integrated'}};},china:async()=>{china++;return {status:'not_found'};}});
  const result=await enrich({brandId:'lenovo',missing:['gpuType','gpuTim']});
  assert.equal(repairs,1);assert.equal(china,0);assert.equal(result.fields.gpuType,'integrated');
});

test('ambiguous graphics remain unknown and other brands never use Lenovo repair documents',async()=>{
  let repairs=0;
  const enrich=createRepairEnricher({specifications:async()=>({status:'not_found'}),repairDocs:async()=>{repairs++;return {status:'not_found'};}});
  const lenovo=await enrich({brandId:'lenovo',missing:['gpuType']});
  const other=await enrich({brandId:'hp',missing:['gpuType']});
  assert.equal(repairs,1);assert.deepEqual(lenovo.fields,{});assert.deepEqual(other.fields,{});
});
