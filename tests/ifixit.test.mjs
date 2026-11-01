import test from 'node:test';
import assert from 'node:assert/strict';
import {createIfixitEnricher,normalizeIfixitModelName,ifixitGuideUrl} from '../enrichment/ifixit.mjs';

const json=value=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}});
const category={dataType:'wiki',namespace:'CATEGORY',wikiid:101,title:'Lenovo Fixture Book 14 Gen 3 AMD',display_title:'Lenovo Fixture Book 14 Gen 3 AMD',url:'https://www.ifixit.com/Device/Lenovo_Fixture_Book_14_Gen_3_AMD'};
const guide=(id,title='Fixture Book 14 Thermal Paste Replacement',extra={})=>({guideid:id,category:category.title,public:true,type:'replacement',title,url:`https://www.ifixit.com/Guide/Fixture+Book+14+Repair/${id}`,username:'Fixture Author',...extra});
const wiki={namespace:'CATEGORY',wikiid:101,title:category.title,guides:[guide(301)]};
const fixture={brandId:'lenovo',model:{displayName:'Fixture Book 14 Gen 3 AMD',modelCode:'Fixture_Book_14_Gen_3_AMD'},device:{serialNumber:'FIXTURE-PRIVATE-SERIAL',configuration:{gpu:'PRIVATE GPU'}}};
function setup({suggestions=[category],detail=wiki,fetchImpl, ...options}={}){
  const calls=[];const enrich=createIfixitEnricher({...options,fetchImpl:async(url,request)=>{calls.push(url);assert.equal(request.redirect,'manual');
    assert.ok(!JSON.stringify([url,request]).includes('FIXTURE-PRIVATE-SERIAL'));assert.ok(!JSON.stringify([url,request]).includes('PRIVATE GPU'));
    return fetchImpl?fetchImpl(url,request):json(url.includes('/suggest/')?{query:'fixture',results:suggestions}:detail);}});return {enrich,calls};
}

test('exact public category discovers attributed guide links without material facts or copied content',async()=>{
  const {enrich,calls}=setup({detail:{...wiki,contents_raw:'PRIVATE BODY SHOULD NOT BE STORED',guides:[{...guide(301),steps:[{text_raw:'Apply aftermarket paste'}],image:{original:'https://guide-images.cdn.ifixit.com/image.full'}}]}});
  const partials=[];const result=await enrich({...fixture,onPartial:value=>partials.push(value)});
  assert.equal(result.status,'enriched');assert.deepEqual(result.fields,{});assert.equal(calls.length,2);assert.equal(partials.length,1);
  assert.equal(result.resources[0].kind,'guide');assert.match(result.resources[0].scope,/Fixture Author.*CC BY-NC-SA 3.0/);
  assert.match(result.resources[0].scope,/https:\/\/creativecommons.org\/licenses\/by-nc-sa\/3.0\//);
  assert.equal(result.sources[0].evidenceLevel,'community_guide');assert.ok(!JSON.stringify(result).includes('PRIVATE BODY'));assert.ok(!JSON.stringify(result).includes('aftermarket'));assert.ok(!JSON.stringify(result).includes('image.full'));
});
test('typographic normalization preserves generation, platform, plus and CPU variants',()=>{
  assert.equal(normalizeIfixitModelName('Lenovo Fixture_Book_14_Gen_3_AMD','lenovo'),'fixture book 14 gen3 amd');
  for(const value of ['Fixture Book 14 Gen 4 AMD','Fixture Book 14 Gen 31 AMD','Fixture Book 14 Gen 3 Intel','Fixture Book 14 Gen 3+ AMD','Fixture Book 14 Gen 3'])assert.notEqual(normalizeIfixitModelName(value,'lenovo'),normalizeIfixitModelName(fixture.model.displayName,'lenovo'));
});
test('nearby generations, missing variants, non-device results and ambiguous categories are never borrowed',async()=>{
  for(const suggestions of [[{...category,title:'Fixture Book 14 Gen 4 AMD',display_title:'Fixture Book 14 Gen 4 AMD'}],
    [{...category,title:'Fixture Book 14 Gen 3',display_title:'Fixture Book 14 Gen 3'}],[{...category,dataType:'guide'}],[{...category,namespace:'WIKI'}],[category,{...category,wikiid:102}]]){
    const {enrich,calls}=setup({suggestions});const result=await enrich(fixture);assert.equal(result.status,'not_found');assert.equal(calls.length,1);assert.deepEqual(result.resources,[]);
  }
});
test('detail identity and every guide must match the exact public category',async()=>{
  for(const detail of [{...wiki,wikiid:999},{...wiki,title:'Fixture Book 14 Gen 4 AMD'},{...wiki,namespace:'WIKI'},
    {...wiki,guides:[guide(301,'Wrong device',{category:'Fixture Book 14 Gen 4 AMD'})]}, {...wiki,guides:[guide(301,'Private',{public:false})]}]){
    const {enrich}=setup({detail});assert.equal((await enrich(fixture)).status,'not_found');
  }
});
test('guide URL validation rejects insecure origins, credentials, queries, encoded separators and mismatched IDs',()=>{
  assert.equal(ifixitGuideUrl(guide(301).url,301),guide(301).url);
  for(const url of ['http://www.ifixit.com/Guide/A/301','https://www.ifixit.com.evil.test/Guide/A/301','https://user:secret@www.ifixit.com/Guide/A/301','https://www.ifixit.com:8443/Guide/A/301','https://www.ifixit.com:443/Guide/A/301','https://www.ifixit.com/Guide/A/301?sn=secret','https://www.ifixit.com/Guide/A/301#step1','https://www.ifixit.com/Guide/A%2fB/301','https://www.ifixit.com/Guide/A/302'])assert.equal(ifixitGuideUrl(url,301),null,url);
});
test('unsafe device and guide URLs never become resources or requests',async()=>{
  const noDevice=setup({suggestions:[{...category,url:'https://evil.test/Device/Fixture'}]});assert.equal((await noDevice.enrich(fixture)).status,'not_found');assert.equal(noDevice.calls.length,1);
  const {enrich}=setup({detail:{...wiki,guides:[guide(301,'Unsafe',{url:'https://evil.test/Guide/A/301'}),guide(302,'Wrong ID',{url:guide(301).url})]}});assert.equal((await enrich(fixture)).status,'not_found');
});
test('at most two public names and one exact category request are used; opaque identities make no request',async()=>{
  const {enrich,calls}=setup();await enrich({...fixture,model:{displayName:'Different Fixture Book 14',modelCode:'Fixture_Book_14_Gen_3_AMD'},device:{displayName:'Another Fixture Book 14',modelCode:'FX01000XYZ'}});assert.equal(calls.length,3);assert.equal(calls.filter(url=>url.includes('/suggest/')).length,2);
  for(const model of [{modelCode:'FX01000XYZ',displayName:'FX01'}, {manufacturerSku:'ABCD123456',displayName:'Lenovo Laptop'},{}]){
    const other=setup();assert.equal((await other.enrich({brandId:'lenovo',model})).status,'not_found');assert.equal(other.calls.length,0);
  }
});
test('only two links are kept and relevant component or teardown guides have priority',async()=>{
  const {enrich}=setup({detail:{...wiki,guides:[guide(302,'Fixture keyboard'),guide(304,'Fixture full disassembly',{type:'disassembly'}),guide(303,'Fixture SSD Replacement'),guide(301,'Fixture heatsink replacement'),guide(301)]}});
  const result=await enrich(fixture);assert.equal(result.resources.length,2);assert.deepEqual(result.resources.map(row=>row.url),[guide(301).url,guide(303).url]);
});
test('429 and access denial stop immediately and failure caching avoids retries until expiry',async()=>{
  for(const status of [429,403,500,302]){
    let clock=0;const {enrich,calls}=setup({now:()=>clock,failureTtlMs:10,fetchImpl:async()=>new Response('denied',{status})});
    assert.equal((await enrich(fixture)).status,'unavailable');assert.equal((await enrich(fixture)).status,'unavailable');assert.equal(calls.length,1);
    clock=11;await enrich(fixture);assert.equal(calls.length,2);
  }
});
test('success and negative results share a bounded identity cache with expiry',async()=>{
  for(const found of [true,false]){
    let clock=0;const {enrich,calls}=setup({suggestions:found?[category]:[],now:()=>clock,cacheTtlMs:10,negativeTtlMs:10});
    assert.equal((await enrich(fixture)).status,found?'enriched':'not_found');const count=calls.length;await enrich(fixture);assert.equal(calls.length,count);clock=11;await enrich(fixture);assert.equal(calls.length,count*2);
  }
});
test('malformed, oversized or HTML payloads remain unavailable without guide links',async()=>{
  for(const fetchImpl of [async()=>new Response('<h1>Verify</h1>',{headers:{'Content-Type':'text/html'}}),async()=>json({results:{}}),async()=>json({results:Array(11).fill(category)}),async()=>new Response('{bad',{headers:{'Content-Type':'application/json'}})]){
    const {enrich}=setup({fetchImpl});const result=await enrich(fixture);assert.equal(result.status,'unavailable');assert.deepEqual(result.resources,[]);
  }
  const {enrich}=setup({maxResponseBytes:20});assert.equal((await enrich(fixture)).status,'unavailable');
});
test('one cancelled caller does not abort another identical shared lookup',async()=>{
  let release;const ready=new Promise(resolve=>release=resolve);const {enrich,calls}=setup({fetchImpl:async url=>{await ready;return json(url.includes('/suggest/')?{results:[category]}:wiki);}});
  const controller=new AbortController(),first=enrich({...fixture,signal:controller.signal}),second=enrich(fixture);controller.abort();assert.equal((await first).status,'unavailable');release();assert.equal((await second).status,'enriched');assert.equal(calls.length,2);
  const before=new AbortController();before.abort();const untouched=setup();assert.equal((await untouched.enrich({...fixture,signal:before.signal})).status,'unavailable');assert.equal(untouched.calls.length,0);
});
