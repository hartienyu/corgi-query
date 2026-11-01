import test from 'node:test';
import assert from 'node:assert/strict';
import {createOfficialManualsEnricher,officialDocumentUrl,parseHpManualDirectory,parseLenovoProductResolver} from '../enrichment/official-manuals.mjs';

const json=value=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}});
const html=value=>new Response(value,{headers:{'Content-Type':'text/html'}});
const pdf=()=>new Response('%PDF-1.7\nFixture manual',{headers:{'Content-Type':'application/pdf'}});
const fixture={brandId:'lenovo',device:{modelCode:'FX01000XYZ',machineType:'FX01'},model:{displayName:'Fixture Laptop 16',modelCode:'Fixture_Laptop_16',resources:[]}};

test('official documentation URL boundary rejects arbitrary hosts, insecure schemes and credentials',()=>{
  assert.equal(officialDocumentUrl('https://attacker.example/manual.pdf','lenovo'),null);
  assert.equal(officialDocumentUrl('https://download.lenovo.com.attacker.example/a.pdf','lenovo'),null);
  assert.equal(officialDocumentUrl('http://download.lenovo.com/a.pdf','lenovo'),null);
  assert.equal(officialDocumentUrl('https://user:secret@support.hp.com/a','hp'),null);
  assert.equal(officialDocumentUrl('https://127.0.0.1/a','lenovo'),null);
  assert.equal(officialDocumentUrl('http://h10032.www1.hp.com/ctg/Manual/fixture.pdf','hp'),'https://h10032.www1.hp.com/ctg/Manual/fixture.pdf');
});

test('Lenovo resolver must identify exactly one machine type or exact platform name',()=>{
  const identity={machineType:'FX01',names:['fixturelaptop16']};
  const one={Id:'laptops-and-netbooks/fixture-series/fixture-laptop-16/fx01',Name:'Fixture Laptop 16'};
  assert.equal(parseLenovoProductResolver([one],identity).id,one.Id);
  assert.equal(parseLenovoProductResolver([one,{...one,Id:one.Id+'/fx01000001'}],identity),null);
  assert.equal(parseLenovoProductResolver([{...one,Id:'laptops-and-netbooks/fixture-series/fixture-laptop-16/fx02'}],identity),null);
  assert.equal(parseLenovoProductResolver([{Id:'https://attacker.example/x',Name:'Fixture Laptop 16'}],identity),null);
});

test('existing precisely linked official PDFs are checked without discovering a different product',async()=>{
  const calls=[];
  const enrich=createOfficialManualsEnricher({fetchImpl:async url=>{calls.push(url);return pdf();}});
  const result=await enrich({...fixture,model:{...fixture.model,resources:[{title:'old label',url:'https://download.lenovo.com/consumer/mobiles_pub/fixture_hmm.pdf',kind:'manual',scope:'Exact fixture platform'}]}});
  assert.equal(result.status,'enriched');assert.equal(result.resources.length,1);assert.deepEqual(result.fields,{});
  assert.equal(result.resources[0].scope,'Exact fixture platform');assert.equal(calls.length,1);
});

test('Lenovo verified directory and its actual HMM anchor are discovered from the OEM resolver',async()=>{
  const calls=[];
  const enrich=createOfficialManualsEnricher({fetchImpl:async url=>{
    calls.push(url);
    if(url.includes('/api/v4/mse/getproducts'))return json([{Id:'laptops-and-netbooks/fixture-series/fixture-laptop-16/fx01',Name:'Fixture Laptop 16'}]);
    if(url.endsWith('/documentation'))return html('<h1>Fixture Laptop 16</h1><h2>Guides and Manuals</h2><a href="https://download.lenovo.com/consumer/mobiles_pub/fixture_hmm.pdf">Hardware Maintenance Manual</a>');
    return pdf();
  }});
  const result=await enrich(fixture);
  assert.equal(result.status,'enriched');assert.deepEqual(result.resources.map(row=>row.kind),['manuals','manual']);
  assert.match(result.resources[0].url,/fixture-laptop-16\/fx01\/documentation$/);assert.deepEqual(result.fields,{});assert.equal(calls.length,3);
});

test('a catalog platform without a machine type uses exact official name matching rather than a guessed document filename',async()=>{
  const calls=[];
  const enrich=createOfficialManualsEnricher({fetchImpl:async url=>{
    calls.push(url);
    if(url.includes('getproducts')){assert.equal(new URL(url).searchParams.get('productId'),'Fixture Laptop 16');return json([{Id:'laptops-and-netbooks/fixture-series/fixture-laptop-16',Name:'Fixture Laptop 16'}]);}
    return html('<h1>Fixture Laptop 16</h1><p>Documentation and Guides</p>');
  }});
  const result=await enrich({brandId:'lenovo',model:{displayName:'Fixture Laptop 16',modelCode:'Fixture_Laptop_16'}});
  assert.equal(result.status,'enriched');assert.equal(result.resources[0].kind,'manuals');assert.equal(calls.length,2);assert.deepEqual(result.fields,{});
});

test('HP public directory supplies verified document links but never adopts its specification claims',async()=>{
  const calls=[];
  const payload={code:200,data:{manuals:[
    {value:'Maintenance and Service Guide',languageCode:'EN',url:'http://h10032.www1.hp.com/ctg/Manual/fixture.pdf'},
    {value:'Maintenance and Service Guide',languageCode:'EN',url:'https://attacker.example/fixture.pdf'},
    {value:'Regulatory Safety Notices',languageCode:'EN',url:'https://kaas.hpcloud.hp.com/pdf-public/not-a-repair-guide.pdf'}
  ]}};
  assert.equal(parseHpManualDirectory(payload).length,1);
  const enrich=createOfficialManualsEnricher({fetchImpl:async url=>{calls.push(url);return url.includes('getManuals')?json(payload):pdf();}});
  const result=await enrich({brandId:'hp',device:{hpSupportModelId:'123456',hpSupportSeriesId:'123455'}});
  assert.equal(result.status,'enriched');assert.equal(new URL(calls[0]).searchParams.get('productID'),'123455,123456');
  assert.equal(result.resources[0].url,'https://h10032.www1.hp.com/ctg/Manual/fixture.pdf');assert.deepEqual(result.fields,{});
  assert.match(result.resources[0].scope,/未据此推断插槽/);
});

test('HP identity can be recovered from an exact official product URL; conflicts and missing IDs are not guessed',async()=>{
  let calls=0;
  const enrich=createOfficialManualsEnricher({fetchImpl:async url=>{calls++;assert.equal(new URL(url).searchParams.get('productID'),'123456');return json({code:200,data:{manuals:[]}});}});
  const model={sources:[{url:'https://support.hp.com/cn-zh/product/troubleshooting/fixture-notebook/model/123456?sku=FIXTURE'}]};
  assert.equal((await enrich({brandId:'hp',model})).status,'not_found');assert.equal(calls,1);
  assert.equal((await enrich({brandId:'hp',model,device:{hpSupportModelId:'123499'}})).status,'not_found');assert.equal(calls,1);
  assert.equal((await enrich({brandId:'hp',device:{displayName:'Fixture Notebook'}})).status,'not_found');assert.equal(calls,1);
});

test('access denials, wrong identity HTML, verification responses and external redirects are not published',async()=>{
  let calls=0;
  const denied=createOfficialManualsEnricher({fetchImpl:async()=>{calls++;return new Response('Denied',{status:403});}});
  assert.equal((await denied(fixture)).status,'unavailable');assert.equal(calls,1);
  const wrong=createOfficialManualsEnricher({fetchImpl:async url=>url.includes('getproducts')?json([{Id:'laptops-and-netbooks/fixture-series/fixture-laptop-16/fx01',Name:'Fixture Laptop 16'}]):html('<h1>Another Notebook</h1>Manuals')});
  assert.equal((await wrong(fixture)).status,'unavailable');
  const badRedirect=createOfficialManualsEnricher({fetchImpl:async()=>new Response('',{status:302,headers:{Location:'https://attacker.example/x'}})});
  assert.equal((await badRedirect(fixture)).status,'unavailable');
  const fakePdf=createOfficialManualsEnricher({fetchImpl:async()=>html('<html>Verification required</html>')});
  const r=await fakePdf({...fixture,device:{},model:{resources:[{kind:'manual',url:'https://download.lenovo.com/fixture.pdf'}]}});
  assert.equal(r.status,'unavailable');assert.equal(r.resources.length,0);
});

test('unsupported brands, contradictory MTMs and pre-aborted requests do not perform network access',async()=>{
  let calls=0;const enrich=createOfficialManualsEnricher({fetchImpl:async()=>{calls++;throw Error('unexpected');}});
  assert.equal((await enrich({brandId:'other'})).status,'unsupported');
  assert.equal((await enrich({...fixture,device:{modelCode:'FX02000XYZ',machineType:'FX01'}})).status,'not_found');
  const controller=new AbortController();controller.abort();assert.equal((await enrich({...fixture,signal:controller.signal})).status,'unavailable');assert.equal(calls,0);
});
