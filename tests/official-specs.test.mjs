import test from 'node:test';
import assert from 'node:assert/strict';
import {createOfficialSpecsEnricher,parsePsrefSpecificationHtml,parseOfficialSpecsText,officialSpecificationUrl} from '../enrichment/official-specs.mjs';

function page(title,values={}) {
  return `<div class="titleProductName">${title}<span>Last Modify Time</span></div>`+Object.entries(values).map(([key,value])=>`<h3 id='l3_${key}'>${key}</h3><div class='divFeatureValue'>${value}</div>`).join('');
}
const complete={MemorySlots:'Two DDR5 SO-DIMM slots, dual-channel capable',MemoryType:'DDR5-5200',StorageSlot:'Two M.2 2280 PCIe&reg; 4.0 x4 slots',StorageSupport:'Up to two drives, M.2 2242 / 2280 SSD',StorageType:'M.2 SSD PCIe 4.0 x4'};
const html=value=>new Response(value,{headers:{'Content-Type':'text/html'}});
const json=value=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}});
const fixtureTree={code:1,data:{ProductClassificationList:[{ClassificationName:'Laptops',ProductLineList:[{ProductLine:'Fixture',ProductSeriesList:[{ProductList:[{ProductID:'100',ProductKey:'Fixture_Notebook_1',ProductName:'Fixture Notebook 1'}]}]}]}]}};
const matrix=`<table id="TableThermalGrease"><tr><th>Product Name</th><th>MT</th><th>GPU/CPU Grease</th><th>Gel</th><th>Remark</th></tr><tr><td>Fixture Notebook 1</td><td>FX01</td><td>Standard</td><td>No</td><td></td></tr></table>`;
const graphicsTable=(types,notes='')=>`<table><tr><td class="attr-header">Graphics</td><td class="attr-header">Type</td><td class="attr-header">Memory</td></tr>${types.map((type,index)=>`<tr><td>Fixture Graphics ${index+1}</td><td>${type}</td><td>Shared</td></tr>`).join('')}</table>${notes}`;

test('PSREF graphics classification uses the labelled table column and requires all platform options to agree',()=>{
  for(const [types,expected] of [[['Integrated'],'integrated'],[['Discrete','Discrete'],'discrete'],[['Integrated','Discrete'],undefined],[['Integrated','-'],undefined],[[],undefined]]) {
    const result=parsePsrefSpecificationHtml(page('Fixture Notebook 1',{Graphics:graphicsTable(types)}));
    assert.equal(result.fields.gpuType,expected,types.join('/'));
  }
  const notes='<p>Notes: Some operating systems use the discrete graphics driver.</p>';
  assert.equal(parsePsrefSpecificationHtml(page('Fixture Notebook 1',{Graphics:graphicsTable(['Integrated'],notes)})).fields.gpuType,'integrated');
  assert.equal(parsePsrefSpecificationHtml(page('Fixture Notebook 1',{Graphics:'Fixture Radeon Graphics. Supports discrete graphics drivers.'})).fields.gpuType,undefined);
  assert.equal(parsePsrefSpecificationHtml(page('Fixture Notebook 1',{Processor:graphicsTable(['Integrated']),Graphics:'Fixture Graphics'})).fields.gpuType,undefined);
});

test('clearly labelled graphics types are supported without guessing from GPU or CPU names',()=>{
  assert.equal(parsePsrefSpecificationHtml(page('Fixture Notebook 1',{GraphicsType:'Integrated'})).fields.gpuType,'integrated');
  assert.equal(parsePsrefSpecificationHtml(page('Fixture Notebook 1',{GraphicsType:'Integrated',Graphics:graphicsTable(['Discrete'])})).fields.gpuType,undefined);
  assert.equal(parseOfficialSpecsText('Fixture Notebook 1\nGraphics Type: Integrated\nMemory\n16GB').fields.gpuType,'integrated');
  assert.equal(parseOfficialSpecsText('Fixture Notebook 1\nGraphics Type\nDiscrete\nMemory\n16GB').fields.gpuType,'discrete');
  for(const content of ['Graphics\nIntel Iris Xe Graphics\nProcessor\nFixture CPU','Graphics Type: Integrated or Discrete','Graphics\nFixture Graphics\nNotes:\nGraphics Type: Discrete','Graphics\nFixture Graphics\nNotes: Example only.\nGraphics Type: Discrete']) {
    assert.equal(parseOfficialSpecsText(content).fields.gpuType,undefined,content);
  }
});

test('PDF graphics table keeps its labelled columns and excludes notes from the classification',()=>{
  const document=types=>`Fixture Notebook 1\nGraphics\nGraphics                    Type             Memory\n${types.map((type,index)=>`Fixture Graphics ${index}          ${type}        Shared`).join('\n')}\nNotes:\nDiscrete graphics drivers are available.\nMemory Slots\nTwo SO-DIMM slots\n`;
  assert.equal(parseOfficialSpecsText(document(['Integrated'])).fields.gpuType,'integrated');
  assert.equal(parseOfficialSpecsText(document(['Discrete','Discrete'])).fields.gpuType,'discrete');
  assert.equal(parseOfficialSpecsText(document(['Integrated','Discrete'])).fields.gpuType,undefined);
  assert.equal(parseOfficialSpecsText(document(['-'])).fields.gpuType,undefined);
});

test('PSREF explicit connection counts retain supported SSD sizes and PCIe interface in the visible first segment',()=>{
  const result=parsePsrefSpecificationHtml(page('Fixture Notebook 1',complete));
  assert.equal(result.title,'Fixture Notebook 1');
  assert.equal(result.fields.memorySlotsTotal,2);
  assert.equal(result.fields.memoryType,'DDR5-5200 SO-DIMM');
  assert.equal(result.fields.ssdSlotsTotal,2);
  assert.match(result.fields.ssdType,/M\.2 2280 PCIe 4\.0 x4/);assert.doesNotMatch(result.fields.ssdType,/^Two /);
  assert.match(result.fields.ssdType.split(/[;；]/)[0],/2242/);
});

test('soldered memory does not become a socket and multiple supported SSD lengths do not become extra slots',()=>{
  const soldered=parsePsrefSpecificationHtml(page('Fixture Notebook 1',{MemorySlots:'Memory soldered to systemboard, no slots',MemoryType:'LPDDR5x-7500',StorageSlot:'One M.2 2242/2280 PCIe 4.0 x4 slot'})).fields;
  assert.equal(soldered.memorySlotsTotal,0);assert.match(soldered.memoryType,/板载/);assert.equal(soldered.ssdSlotsTotal,1);
  const mixed=parsePsrefSpecificationHtml(page('Fixture Notebook 1',{MemorySlots:'One memory soldered to systemboard, one DDR4 SO-DIMM slot',MemoryType:'DDR4-3200'})).fields;
  assert.equal(mixed.memorySlotsTotal,1);assert.match(mixed.memoryType,/含板载内存/);
});

test('conditional layouts and WLAN positions never get a guessed SSD count',()=>{
  for(const value of ['One or two M.2 2280 slots depending on models','Two M.2 slots, one for WLAN and one for SSD','One M.2 2280 slot or one M.2 2242 slot, selected models']) {
    const result=parsePsrefSpecificationHtml(page('Fixture Notebook 1',{StorageSlot:value}));
    assert.equal(result.fields.ssdSlotsTotal,undefined,value);assert.equal(result.fields.ssdType,value);
  }
  assert.equal(parsePsrefSpecificationHtml(page('Fixture Notebook 1',{StorageSupport:'Up to two drives, 2x M.2 2280 SSD'})).fields.ssdSlotsTotal,undefined);
  assert.equal(parsePsrefSpecificationHtml(page('Fixture Notebook 1',{MemorySlots:'One or two SO-DIMM slots depending on models'})).fields.memorySlotsTotal,undefined);
});

test('explicit SSD sockets remain countable alongside HDD bays and invariant battery layouts',()=>{
  const fields=value=>parsePsrefSpecificationHtml(page('Fixture Notebook 1',{StorageSlot:value})).fields;
  assert.equal(fields('One M.2 2280 PCIe 3.0 x4 slot and one 2.5 inch HDD slot').ssdSlotsTotal,1);
  assert.equal(fields('One 2.5 inch HDD slot and two M.2 2280 PCIe 4.0 x4 slots').ssdSlotsTotal,2);
  const first='Models with 45Wh or 57Wh battery: one 2.5" drive slot + one M.2 slot • One 2.5" SATA HDD slot • One M.2 2280 PCIe 3.0 x4 slot ';
  assert.equal(fields(first+'Models with 70Wh battery: one M.2 slot • One M.2 2280 PCIe 3.0 x4 slot').ssdSlotsTotal,1);
  assert.equal(fields(first+'Models with 70Wh battery: two M.2 slots').ssdSlotsTotal,undefined);
  assert.equal(fields('One M.2 2280 slot or one 2.5 inch HDD slot').ssdSlotsTotal,undefined);
});

test('explicit separate SSD positions are counted once while a stated total governs its breakdown',()=>{
  assert.equal(parsePsrefSpecificationHtml(page('Fixture Notebook 1',{StorageSlot:'One M.2 2280 PCIe 4.0 x4 slot and one M.2 2242 PCIe 3.0 x4 slot'})).fields.ssdSlotsTotal,2);
  assert.equal(parsePsrefSpecificationHtml(page('Fixture Notebook 1',{StorageSlot:'Two M.2 slots: one M.2 2280 PCIe 4.0 x4 slot and one M.2 2242 PCIe 3.0 x4 slot'})).fields.ssdSlotsTotal,2);
});

test('plain specification text reads labelled sections rather than installed capacities or WLAN references',()=>{
  const result=parseOfficialSpecsText(`Fixture Notebook 1\nMemory Slots\nTwo DDR5 SO-DIMM slots\nMemory Type\nDDR5-5600\nStorage Support\nM.2 2242/2280 SSD up to 2TB\nStorage Slot\nTwo M.2 2280 PCIe 4.0 x4 slots\nStorage Type\nM.2 PCIe 4.0 x4\nConnectivity\nOne M.2 WLAN slot\n`);
  assert.equal(result.fields.memorySlotsTotal,2);assert.equal(result.fields.ssdSlotsTotal,2);assert.match(result.fields.ssdType,/2242/);
  assert.deepEqual(parseOfficialSpecsText('Fixture Notebook 1\nMemory\n16GB (8GB x2)\nStorage\nOne 1TB M.2 SSD\n').fields,{});
});

test('PDF footnotes, trademark signs and page headers do not contaminate memory or SSD specifications',()=>{
  const result=parseOfficialSpecsText('Fixture Notebook 1 Reference\nMemory Slots[1]\nTwo DDR5 SODIMM slots, dual-channel capable\nMemory Type\nDDR5-4800\nNotes:\n[1] Installed memory varies.\nStorage Slot[2]\nTwo M.2 slots\n• One M.2 2242 PCIe® 4.0 x4 slot\n• One M.2 2280 PCIe® 4.0 x4 slot\nStorage Type***\nM.2 SSD PCIe® NVMe®\nNotes:\nPCIe® 5.0 is also described as background information.\n');
  assert.equal(result.fields.memorySlotsTotal,2);assert.equal(result.fields.memoryType,'DDR5-4800 SO-DIMM');
  assert.equal(result.fields.ssdSlotsTotal,2);assert.match(result.fields.ssdType,/2242.*4\.0 x4.*2280.*4\.0 x4/);assert.doesNotMatch(result.fields.ssdType,/5\.0/);
});

test('PSREF PDF-only editions are read after an absent HTML edition; access denial is not retried',async()=>{
  const calls=[];
  const make=status=>createOfficialSpecsEnricher({fetchImpl:async url=>{
    calls.push(url);
    if(url.endsWith('/ProductCategoryTree'))return json(fixtureTree);
    if(url.endsWith('_Spec.html'))return new Response('unavailable',{status});
    if(url.endsWith('_Spec.PDF'))return new Response('%PDF-fixture',{headers:{'Content-Type':'application/pdf'}});
    throw Error('Unexpected request');
  },pdfTextImpl:async()=> 'Fixture Notebook 1\nMemory Slots\nTwo DDR5 SO-DIMM slots\nMemory Type\nDDR5-5600\nStorage Slot\nOne M.2 2280 PCIe 4.0 x4 slot\n'});
  const input={brandId:'lenovo',model:{modelCode:'Fixture_Notebook_1',displayName:'Fixture Notebook 1'}};
  const found=await make(404)(input);assert.equal(found.fields.memorySlotsTotal,2);assert.equal(found.fields.ssdSlotsTotal,1);assert.ok(found.resources.some(item=>item.url.endsWith('_Spec.PDF')));
  calls.length=0;const denied=await make(403)(input);assert.equal(denied.status,'unavailable');assert.ok(!calls.some(url=>url.endsWith('_Spec.PDF')));
});

test('unknown Lenovo machine type is discovered from exact official MT mapping and unique laptop platform name',async()=>{
  const calls=[];
  const enrich=createOfficialSpecsEnricher({fetchImpl:async url=>{
    calls.push(url);
    if(url.endsWith('/ProductCategoryTree')) return json(fixtureTree);
    if(url.endsWith('/tape.html')) return html(matrix);
    if(url.endsWith('/Fixture/Fixture_Notebook_1/Fixture_Notebook_1_Spec.html')) return html(page('Fixture Notebook 1',complete));
    throw Error('Unexpected URL');
  }});
  const result=await enrich({brandId:'lenovo',device:{modelCode:'FX01000ABC',machineType:'FX01'}});
  assert.equal(result.status,'enriched');assert.equal(result.fields.memorySlotsTotal,2);assert.equal(result.fields.ssdSlotsTotal,2);
  assert.equal(result.sources[0].evidenceLevel,'official_specification');assert.equal(calls.length,3);
  assert.ok(result.resources.some(resource=>resource.url==='https://psref.lenovo.com/product/Fixture_Notebook_1'));
  await enrich({brandId:'lenovo',device:{modelCode:'FX01000ABC',machineType:'FX01'}});assert.equal(calls.length,3);
});

test('a machine type absent from the thermal matrix can use its exact official product resolver identity',async()=>{
  const calls=[];
  const enrich=createOfficialSpecsEnricher({fetchImpl:async url=>{
    calls.push(url);
    if(url.endsWith('/ProductCategoryTree'))return json(fixtureTree);
    if(url.endsWith('/tape.html'))return html(matrix);
    if(url.includes('/getproducts?'))return json([{Id:'laptops-and-netbooks/fixture-series/fixture-notebook-1/fx09',Name:'Fixture Notebook 1 - Type FX09'}]);
    return html(page('Fixture Notebook 1',complete));
  }});
  const result=await enrich({brandId:'lenovo',device:{machineType:'FX09',modelCode:'FX09000XYZ'}});
  assert.equal(result.status,'enriched');assert.equal(result.fields.ssdSlotsTotal,2);assert.ok(calls.some(url=>url.includes('productId=FX09')));
  assert.ok(result.sources.some(source=>source.url.includes('/getproducts?')));
});

test('known catalog PSREF hint works when the platform index is temporarily unavailable, but rejects a different title',async()=>{
  const url='https://psref.lenovo.com/syspool/Sys/PDF/Fixture/Fixture_Notebook_1/Fixture_Notebook_1_Spec.html';
  for(const [title,status] of [['Fixture Notebook 1','enriched'],['Fixture Notebook 2','unavailable']]) {
    const enrich=createOfficialSpecsEnricher({fetchImpl:async target=>target===url?html(page(title,complete)):new Response('denied',{status:403})});
    const result=await enrich({brandId:'lenovo',model:{displayName:'Fixture Notebook 1',resources:[{kind:'specification',url}]}});
    assert.equal(result.status,status);if(status!=='enriched') assert.deepEqual(result.fields,{});
  }
});

test('known official PDF specifications work across supported brands and reject a mismatched generation',async()=>{
  const brandHosts={hp:'h10032.www1.hp.com',dell:'dl.dell.com',asus:'dlcdnets.asus.com',acer:'global-download.acer.com',msi:'download.msi.com'};
  for(const [brandId,host] of Object.entries(brandHosts)) {
    let conversions=0;
    const enrich=createOfficialSpecsEnricher({fetchImpl:async()=>new Response('%PDF-fixture',{headers:{'Content-Type':'application/pdf'}}),pdfTextImpl:async bytes=>{conversions++;assert.equal(Buffer.from(bytes).subarray(0,5).toString(),'%PDF-');return 'Fixture Notebook 1\nMemory Slots\nTwo DDR5 SO-DIMM slots\nMemory Type\nDDR5-5600\nStorage Slot\nOne M.2 2280 PCIe 4.0 x4 slot\n';}});
    const result=await enrich({brandId,model:{displayName:'Fixture Notebook 1',resources:[{kind:'specification',url:`https://${host}/fixture.pdf`}]}});
    assert.equal(result.status,'enriched',brandId);assert.equal(result.fields.memorySlotsTotal,2);assert.equal(result.fields.ssdSlotsTotal,1);assert.equal(conversions,1);
  }
  const wrong=createOfficialSpecsEnricher({fetchImpl:async()=>new Response('%PDF-fixture',{headers:{'Content-Type':'application/pdf'}}),pdfTextImpl:async()=> 'Fixture Notebook 10\nMemory Slots\nTwo SO-DIMM slots\n'});
  const result=await wrong({brandId:'hp',model:{displayName:'Fixture Notebook 1',resources:[{kind:'specification',url:'https://h10032.www1.hp.com/fixture.pdf'}]}});
  assert.equal(result.status,'not_found');assert.deepEqual(result.fields,{});
});

test('official URL allowlists are brand specific and redirects cannot leave the OEM allowlist',async()=>{
  assert.equal(officialSpecificationUrl('https://h10032.www1.hp.com/fixture.pdf','lenovo'),null);
  assert.equal(officialSpecificationUrl('http://download.lenovo.com/fixture.pdf','lenovo'),null);
  assert.equal(officialSpecificationUrl('https://download.lenovo.com.evil.test/fixture.pdf','lenovo'),null);
  assert.equal(officialSpecificationUrl('https://download.lenovo.com/fixture.pdf?sn=secret','lenovo'),null);
  let calls=0;
  const enrich=createOfficialSpecsEnricher({fetchImpl:async()=>{calls++;return new Response(null,{status:302,headers:{Location:'https://untrusted.test/fixture.pdf'}});}});
  const result=await enrich({brandId:'hp',model:{displayName:'Fixture Notebook 1',resources:[{kind:'specification',url:'https://h10032.www1.hp.com/fixture.pdf'}]}});
  assert.equal(result.status,'unavailable');assert.equal(calls,1);
});

test('conflicting Lenovo machine identities, aborted calls and unknown brands make no requests',async()=>{
  let calls=0;const enrich=createOfficialSpecsEnricher({fetchImpl:async()=>{calls++;throw Error('No request expected');}});
  assert.equal((await enrich({brandId:'lenovo',device:{machineType:'FX01',modelCode:'FX02000ABC'}})).status,'not_found');
  assert.equal((await enrich({brandId:'lenovo',device:{machineType:'FX01'},model:{machineTypes:['FX02']}})).status,'not_found');
  const controller=new AbortController();controller.abort();assert.equal((await enrich({brandId:'hp',signal:controller.signal})).status,'unavailable');
  assert.equal((await enrich({brandId:'other'})).status,'unsupported');assert.equal(calls,0);
});

test('oversized and verification responses never become specifications; valid empty sections retain only the official link',async()=>{
  const model={displayName:'Fixture Notebook 1',resources:[{kind:'specification',url:'https://support.hp.com/us-en/document/fixture'}]};
  const large=createOfficialSpecsEnricher({maxResponseBytes:20,fetchImpl:async()=>html('Fixture Notebook 1'.repeat(20))});
  assert.equal((await large({brandId:'hp',model})).status,'unavailable');
  const denied=createOfficialSpecsEnricher({fetchImpl:async()=>html('<h1>Verification required</h1>')});
  assert.equal((await denied({brandId:'hp',model})).status,'not_found');
  const empty=createOfficialSpecsEnricher({fetchImpl:async()=>html('<h1>Fixture Notebook 1</h1><p>Specifications</p>')});
  const result=await empty({brandId:'hp',model});assert.equal(result.status,'enriched');assert.deepEqual(result.fields,{});assert.equal(result.resources.length,1);
});
