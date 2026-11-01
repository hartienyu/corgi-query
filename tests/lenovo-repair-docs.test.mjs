import test from 'node:test';
import assert from 'node:assert/strict';
import {INDEX_URL,createLenovoRepairDocsEnricher,parseRepairCdnBody,parseRepairIndex,parseRepairManual,officialRepairUrl} from '../enrichment/lenovo-repair-docs.mjs';

const wrap=body=>'window.cdnData = window.cdnData ||{};Object.assign(window.cdnData,'+JSON.stringify({body,updated:'1'})+')';
const index='<h4><a href="https://support.lenovo.com/us/en/solutions/ht111111">Fixture Book 14 Gen 6+ (FX01)</a></h4>';
const docUrl='https://download.lenovo.com/consumer/mobiles_pub/fixture_hmm.pdf';
const article='<h2>Fixture Book 14 Gen 6+</h2><a href="'+docUrl+'">Hardware Maintenance Manual (HMM)</a>';
function hmm({mt='FX99',area='a',material='7958-SP',platform='Fixture Book 14 G6+ AHP',graphics='UMA'}={}){return `Hardware Maintenance Manual\nAbout this manual\nThis manual contains service and reference information for the following Lenovo products.\nModel name               Machine type (MT)\nFixture Book 14 G6+ AHP   ${mt}\nFixture Book 14 G6+ IMH   FX01\nImportant:\nFollow the instructions.\fType, quantity, and areas of thermal interface materials application on\nthe heat sink (${platform}${graphics?', '+graphics:''})\nThe table and figure below provide information on the type and quantity of thermal interface materials.\n Area                     Type                    Quantity\n ${area}                        ${material}                 0.16 g, 20 mm x 14 mm x 0.2 mm\n\n28 Hardware Maintenance Manual\fFigure 3. Areas on the heat sink where thermal interface materials should be applied\n`;}
const request={brandId:'lenovo',device:{machineType:'FX99',modelCode:'FX99000ABC',displayName:'Fixture Book 14 G6+ AHP'}};
function setup({text=hmm(),indexBody=index,articleBody=article,pdfResponse=()=>new Response('%PDF-fixture')}={}){
  const calls=[];
  const enrich=createLenovoRepairDocsEnricher({pdfTextImpl:async(bytes,options)=>{assert.equal(Buffer.from(bytes).subarray(0,5).toString(),'%PDF-');assert.equal(options.maxBytes,20_000_000);return text;},fetchImpl:async url=>{
    calls.push(url);
    if(url===INDEX_URL)return new Response('<script src="/ca/en/api/v4/contents/cdn/ht505031_1.js"></script>');
    if(url.endsWith('/ht505031_1.js'))return new Response(wrap(indexBody));
    if(url==='https://support.lenovo.com/us/en/solutions/ht111111')return new Response('<script src="/us/en/api/v4/contents/cdn/ht111111_2.js"></script>');
    if(url.endsWith('/ht111111_2.js'))return new Response(wrap(articleBody));
    if(url===docUrl)return pdfResponse();
    throw Error('Unexpected request: '+url);
  }});
  return {enrich,calls};
}

test('public CDN wrapper is parsed as JSON and executable or malformed variants are rejected',()=>{
  assert.equal(parseRepairCdnBody(wrap('<h4>Public body</h4>')),'<h4>Public body</h4>');
  for(const script of [wrap('x')+';alert(1)','Object.assign(window.cdnData,{});','window.cdnData={body:danger()}'])assert.throws(()=>parseRepairCdnBody(script));
});
test('repair index reads explicit machine types and actual official article links',()=>{
  assert.equal(parseRepairIndex(index)[0].machineTypes[0],'FX01');
  assert.equal(parseRepairIndex('<h4><a href="https://evil.example/solutions/ht111111">Fixture (FX01)</a></h4>').length,0);
});
test('manual applicability and scoped thermal table retain exact material codes and PDF page',()=>{
  const result=parseRepairManual(hmm());
  assert.deepEqual(result.models[0],{name:'Fixture Book 14 G6+ AHP',machineTypes:['FX99']});
  assert.equal(result.thermal[0].rows[0].material,'7958-SP');assert.equal(result.thermal[0].page,2);
  assert.equal(parseRepairManual('Another publication with FX99 mentioned somewhere.').models.length,0);
});
test('nearby family candidate is accepted only after exact PDF machine-type verification',async()=>{
  const {enrich,calls}=setup();const result=await enrich(request);
  assert.equal(result.status,'enriched');assert.deepEqual(result.fields,{gpuType:'integrated'});
  assert.match(result.resources[0].title,/7958-SP/);assert.equal(result.resources[0].url,docUrl+'#page=2');
  assert.match(result.sources[0].scope,/未将区域字母自动映射/);assert.equal(calls.length,5);
  await enrich(request);assert.equal(calls.length,5);
});
test('wrong MT or different generation cannot inherit a shared candidate manual or its materials',async()=>{
  const wrongType=await setup({text:hmm({mt:'FX88'})}).enrich(request);assert.equal(wrongType.status,'not_found');assert.deepEqual(wrongType.resources,[]);
  const {enrich,calls}=setup({indexBody:index.replace('Gen 6+','Gen 7+')});assert.equal((await enrich(request)).status,'not_found');assert.equal(calls.length,2);
});
test('unrelated thermal sections are not copied to an applicable manual platform',async()=>{
  const result=await setup({text:hmm({platform:'Fixture Book 14 G6+ IMH'})}).enrich(request);
  assert.equal(result.status,'enriched');assert.doesNotMatch(result.resources[0].title,/7958/);assert.deepEqual(result.fields,{});
});
test('blank lines between material rows do not hide a second material or imply one common material',async()=>{
  const text=hmm().replace('0.2 mm\n\n28','0.2 mm\n\n b                        Different-Paste         0.10 g\n\n28');
  assert.equal(parseRepairManual(text).thermal[0].rows.length,2);
  const result=await setup({text}).enrich(request);
  assert.equal(result.resources[0].title,'联想官方维修手册');assert.deepEqual(result.fields,{gpuType:'integrated'});
});
test('text without page separators never fabricates a page-one material-table anchor',async()=>{
  const result=await setup({text:hmm().replace(/\f/g,'\n')}).enrich(request);
  assert.equal(result.resources[0].url,docUrl);
});
test('CPU or GPU fields require literal chip labels and carry a repair-use source',async()=>{
  const result=await setup({text:hmm({area:'CPU',material:'Fixture-Paste'})}).enrich(request);
  assert.equal(result.fields.cpuTim,'Fixture-Paste（官方维修用料）');assert.equal(result.fields.gpuTim,undefined);
  assert.ok(result.sources.some(item=>item.evidenceLevel==='official_repair_reference'));
});

test('a known official HMM is parsed directly, independently verified and cached without directory requests',async()=>{
  const {enrich,calls}=setup({text:hmm({area:'CPU',material:'Fixture-Paste'})});
  const partials=[];
  const input={...request,model:{resources:[{kind:'manual',url:docUrl+'#page=40'}]},onPartial:result=>partials.push(result)};
  const result=await enrich(input);
  assert.equal(result.fields.cpuTim,'Fixture-Paste（官方维修用料）');assert.equal(result.fields.gpuTim,undefined);
  assert.equal(result.resources[0].url,docUrl+'#page=2');assert.deepEqual(calls,[docUrl]);assert.equal(partials.length,1);
  await enrich({...input,model:{sources:[{title:'Hardware Maintenance Manual',url:docUrl+'#page=2'}]}});
  assert.deepEqual(calls,[docUrl]);
});

test('known HMM filename hints still verify an exact public platform when no machine type is available',async()=>{
  const {enrich,calls}=setup({text:hmm({area:'GPU',graphics:'DIS'})});
  const result=await enrich({brandId:'lenovo',model:{displayName:'Fixture Book 14 G6+ AHP',sources:[{url:docUrl}]}});
  assert.equal(result.fields.gpuTim,'7958-SP（官方维修用料）');assert.equal(result.fields.gpuType,'discrete');assert.deepEqual(calls,[docUrl]);
});

test('a known PDF for the wrong machine type falls back to the directory without inheriting its materials',async()=>{
  const wrongUrl='https://download.lenovo.com/consumer/mobiles_pub/wrong_hmm.pdf';
  const calls=[];
  const enrich=createLenovoRepairDocsEnricher({pdfTextImpl:async bytes=>Buffer.from(bytes).toString().endsWith('wrong')?hmm({mt:'FX88',area:'CPU',material:'Wrong-Paste'}):hmm({area:'CPU',material:'Right-Paste'}),fetchImpl:async url=>{
    calls.push(url);
    if(url===wrongUrl)return new Response('%PDF-wrong');
    if(url===docUrl)return new Response('%PDF-right');
    if(url===INDEX_URL)return new Response('<script src="/ca/en/api/v4/contents/cdn/ht505031_1.js"></script>');
    if(url.endsWith('/ht505031_1.js'))return new Response(wrap(index));
    if(url==='https://support.lenovo.com/us/en/solutions/ht111111')return new Response('<script src="/us/en/api/v4/contents/cdn/ht111111_2.js"></script>');
    if(url.endsWith('/ht111111_2.js'))return new Response(wrap(article));
    throw Error('Unexpected request');
  }});
  const result=await enrich({...request,model:{resources:[{kind:'manual',url:wrongUrl}]}});
  assert.equal(result.fields.cpuTim,'Right-Paste（官方维修用料）');assert.ok(!JSON.stringify(result).includes('Wrong-Paste'));
  assert.equal(calls[0],wrongUrl);assert.ok(calls.includes(INDEX_URL));
});

test('untrusted, serial-bearing and unrelated PDF hints are skipped before fetching',async()=>{
  const {enrich,calls}=setup({indexBody:''});
  const result=await enrich({...request,model:{resources:[
    {kind:'manual',url:'https://untrusted.example/fixture_hmm.pdf'},
    {kind:'manual',url:docUrl+'?sn=private'},
    {kind:'manual',url:docUrl.replace('https:','http:')},
    {kind:'manual',url:'https://support.lenovo.com/fixture_hmm.pdf'},
    {kind:'specification',url:'https://download.lenovo.com/fixture-specification.pdf'}
  ]}});
  assert.equal(result.status,'not_found');assert.deepEqual(calls,[INDEX_URL,'https://pcsupport.lenovo.com/ca/en/api/v4/contents/cdn/ht505031_1.js']);
});

test('direct HMM hints deduplicate page fragments and are limited to two candidates before directory fallback',async()=>{
  const calls=[];
  const urls=[1,2,3].map(value=>`https://download.lenovo.com/fixture-${value}_hmm.pdf`);
  const enrich=createLenovoRepairDocsEnricher({pdfTextImpl:async()=>hmm({mt:'FX88',material:'Wrong-Paste'}),fetchImpl:async url=>{
    calls.push(url);
    if(urls.includes(url))return new Response('%PDF-fixture');
    if(url===INDEX_URL)return new Response('<script src="/ca/en/api/v4/contents/cdn/ht505031_1.js"></script>');
    if(url.endsWith('/ht505031_1.js'))return new Response(wrap(''));
    throw Error('Unexpected request');
  }});
  const result=await enrich({...request,model:{resources:[urls[0],urls[0]+'#page=2',urls[1],urls[2]].map(url=>({kind:'manual',url}))}});
  assert.equal(result.status,'not_found');assert.deepEqual(calls.slice(0,2),urls.slice(0,2));assert.ok(!calls.includes(urls[2]));assert.equal(calls.length,4);
});

test('direct HMM document cache expires without bypassing PDF size limits',async()=>{
  let now=0,calls=0,conversions=0;
  const enrich=createLenovoRepairDocsEnricher({now:()=>now,cacheTtlMs:10,pdfTextImpl:async()=>{conversions++;return hmm();},fetchImpl:async url=>{
    assert.equal(url,docUrl);calls++;return new Response('%PDF-fixture');
  }});
  const input={...request,model:{resources:[{kind:'manual',url:docUrl}]}};
  assert.equal((await enrich(input)).status,'enriched');await enrich(input);assert.equal(calls,1);
  now=11;await enrich(input);assert.equal(calls,2);assert.equal(conversions,2);
  const oversized=setup({indexBody:'',pdfResponse:()=>new Response('%PDF-fixture',{headers:{'content-length':'20000001'}})});
  const result=await oversized.enrich(input);assert.equal(result.status,'unavailable');assert.deepEqual(result.fields,{});
});

test('exact matched platform scopes classify UMA or DIS only when every thermal table agrees',async()=>{
  const thermal=text=>text.slice(text.indexOf('Type, quantity,'));
  for(const [graphics,expected] of [['UMA','integrated'],['DIS','discrete'],['UMA models','integrated'],['',''],['UMA / DIS',''],['UMA, selected models','']]) {
    const result=await setup({text:hmm({graphics})}).enrich(request);
    assert.equal(result.fields.gpuType,expected||undefined,graphics);
    assert.ok(!result.sources.some(item=>item.evidenceLevel==='official_repair_reference'));
  }
  const same=await setup({text:hmm()+thermal(hmm())}).enrich(request);
  assert.equal(same.fields.gpuType,'integrated');
  const mixed=await setup({text:hmm()+thermal(hmm({graphics:'DIS'}))}).enrich(request);
  assert.equal(mixed.fields.gpuType,undefined);
  const incomplete=await setup({text:hmm()+thermal(hmm({graphics:''}))}).enrich(request);
  assert.equal(incomplete.fields.gpuType,undefined);
  const unparsedVariant=thermal(hmm({graphics:'DIS'})).replace('7958-SP','不支持的材料格式');
  assert.equal(parseRepairManual(hmm()+unparsedVariant).thermal[1].rows.length,0);
  assert.equal((await setup({text:hmm()+unparsedVariant}).enrich(request)).fields.gpuType,undefined);
});

test('a different platform or a paragraph mentioning graphics variants cannot classify the matched model',async()=>{
  const thermal=text=>text.slice(text.indexOf('Type, quantity,'));
  const text=hmm()+thermal(hmm({platform:'Fixture Book 14 G6+ IMH',graphics:'DIS'}))+'\nNotes: DIS graphics models are described in another section.';
  assert.equal((await setup({text}).enrich(request)).fields.gpuType,'integrated');
  assert.equal((await setup({text:hmm({graphics:''})+'\nNotes: UMA graphics.'}).enrich(request)).fields.gpuType,undefined);
});
test('unsupported brands, conflicts and aborts make no request',async()=>{
  const {enrich,calls}=setup();
  assert.equal((await enrich({...request,brandId:'hp'})).status,'unsupported');
  assert.equal((await enrich({...request,device:{...request.device,machineType:'FX01'}})).status,'not_found');
  const controller=new AbortController();controller.abort();assert.equal((await enrich({...request,signal:controller.signal})).status,'unavailable');assert.equal(calls.length,0);
});
test('actual PDFs must remain on Lenovo hosts and have a valid signature',async()=>{
  assert.equal(officialRepairUrl('https://download.lenovo.com.evil.test/x.pdf'),null);
  assert.equal(officialRepairUrl('https://download.lenovo.com/x.pdf?sn=private'),null);
  const result=await setup({pdfResponse:()=>new Response('<h1>Verification required</h1>')}).enrich(request);
  assert.notEqual(result.status,'enriched');assert.deepEqual(result.resources,[]);
});
