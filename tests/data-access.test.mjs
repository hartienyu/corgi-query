import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {once} from 'node:events';
import os from 'node:os';
import path from 'node:path';
import {createApp} from '../server.mjs';
import {dataHash,signingMessage} from '../data-access.mjs';

const audience='http://127.0.0.1';
const string=value=>{const b=Buffer.from(value),n=Buffer.alloc(4);n.writeUInt32BE(b.length);return Buffer.concat([n,b]);};
const evidence=fields=>[{fields,url:'https://support.example.com/fixture/specification',title:'Fixture official specification',scope:'Fixture Alpha exact configuration',reviewedAt:'2026-01-01',evidenceLevel:'official_specification'}];
const update=(fields,extra={})=>({id:'fixture-alpha',fields,evidence:evidence(Object.keys(fields)),...extra});
let sequence=0;
const batch=updates=>({format:'corgi-query-update-v1',batchId:'fixture-batch-'+(++sequence),author:'Fixture researcher',updates});

async function fixture(t,options={}) {
  const temporary=await mkdtemp(path.join(os.tmpdir(),'corgi-data-tests-')),dataDir=path.join(temporary,'private'),publicDir=path.join(temporary,'public');
  await Promise.all([mkdir(dataDir),mkdir(publicDir)]);
  const pair=generateKeyPairSync('ed25519');
  const raw=pair.publicKey.export({type:'spki',format:'der'}).subarray(-32),blob=Buffer.concat([string('ssh-ed25519'),string(raw)]);
  const publicKeyPath=path.join(dataDir,'approved.pub');
  if(options.enabled!==false) await writeFile(publicKeyPath,'ssh-ed25519 '+blob.toString('base64')+' fixture');
  await writeFile(path.join(dataDir,'catalog.json'),JSON.stringify({models:[{
    id:'fixture-alpha',brandId:'lenovo',displayName:'Fixture Alpha',modelCode:'FX1234567',manufacturerSku:'FX1234567',
    configurationScope:'Fixture Alpha exact configuration',cpuTim:null,gpuTim:null,invertedMotherboard:false,
    memorySlotsTotal:null,ssdSlotsTotal:null,sources:[],resources:[],images:[],verificationStatus:'unverified',...(options.modelFields||{}),
  }]}));
  await writeFile(path.join(publicDir,'index.html'),'<!doctype html><title>Fixture</title>');
  const config={dataDir,publicDir,origin:audience,contributorPublicKeyPath:publicKeyPath,
    resolver:async()=>({status:'not_configured'}),enricher:async()=>({status:'unsupported',fields:{},sources:[]}),...options};
  let app,base;
  async function start(){app=await createApp(config);app.server.listen(0,'127.0.0.1');await once(app.server,'listening');base='http://127.0.0.1:'+app.server.address().port;}
  await start();
  t.after(async()=>{if(app)await app.close();await rm(temporary,{recursive:true,force:true});});
  function headers(body,operation='push',extra={}) {
    const timestamp=String(Date.now()),nonce=randomBytes(18).toString('hex');
    return {'Content-Type':'application/json','X-Corgi-Timestamp':timestamp,'X-Corgi-Nonce':nonce,'X-Corgi-Content-SHA256':dataHash(body),
      'X-Corgi-Signature':sign(null,signingMessage({audience,timestamp,nonce,operation,body}),pair.privateKey).toString('base64'),...extra};
  }
  async function rawPost(route,body,head){const response=await fetch(base+route,{method:'POST',headers:head,body});return {status:response.status,body:await response.json()};}
  return {dataDir,publicKeyPath,pair,headers,rawPost,
    async get(route){const r=await fetch(base+route);return {status:r.status,body:await r.json()};},
    post(payload,operation='push'){const body=JSON.stringify(payload);return rawPost('/api/data/'+operation,body,headers(body,operation));},
    async reopen(){await app.close();app=null;await start();},
  };
}

test('missing trusted key disables writes; public research export excludes credentials, comments and serial configuration',async t=>{
  const f=await fixture(t,{enabled:false});
  const info=await f.get('/api/data/info');assert.equal(info.body.enabled,false);assert.equal(info.body.serverLogin,false);
  const result=await f.post(batch([update({memorySlotsTotal:2})]));assert.equal(result.status,503);
  const exported=await f.get('/api/data/export');assert.equal(exported.status,200);assert.equal(exported.body.models.length,1);
  assert.equal(exported.body.contribution.format,'corgi-query-update-v1');
  assert.ok(!JSON.stringify(exported.body).includes(f.dataDir));assert.ok(!JSON.stringify(exported.body).includes('PRIVATE KEY'));
  assert.equal(exported.body.comments,undefined);assert.equal(exported.body.serialIndex,undefined);
});

test('valid preview changes nothing; signed push appears immediately in model search, details and export, and persists',async t=>{
  const f=await fixture(t),payload=batch([update({memorySlotsTotal:2,ssdSlotsTotal:2,ssdType:'M.2 2280 PCIe 4.0 x4'})]);
  const before=await readFile(path.join(f.dataDir,'catalog.json'));
  const preview=await f.post(payload,'preview');assert.equal(preview.status,200);assert.equal(preview.body.updatedModels,1);assert.equal(preview.body.applied,false);
  assert.equal((await f.get('/api/models/fixture-alpha')).body.model.memorySlotsTotal,null);
  const pushed=await f.post(payload);assert.equal(pushed.status,200);assert.equal(pushed.body.applied,true);
  assert.equal((await f.get('/api/models/fixture-alpha')).body.model.memorySlotsTotal,2);
  assert.equal((await f.get('/api/data/export')).body.models[0].ssdSlotsTotal,2);
  assert.deepEqual(await readFile(path.join(f.dataDir,'catalog.json')),before,'The source catalog is not replaced');
  await f.reopen();assert.equal((await f.get('/api/models/fixture-alpha')).body.model.memorySlotsTotal,2);
  const repeated=await f.post(payload);assert.equal(repeated.body.alreadyApplied,true);
  const changed={...payload,author:'Different contents'};assert.equal((await f.post(changed)).status,409);
});

test('signature binds audience, operation, bytes, expiry and nonce; invalid signatures never write model data',async t=>{
  const f=await fixture(t),payload=batch([update({memorySlotsTotal:2})]),body=JSON.stringify(payload);
  const valid=f.headers(body,'preview');
  assert.equal((await f.rawPost('/api/data/push',body,valid)).status,403,'A preview signature cannot commit');
  assert.equal((await f.rawPost('/api/data/preview',body,valid)).status,200);
  assert.equal((await f.rawPost('/api/data/preview',body,valid)).status,409,'A nonce cannot be replayed');
  const modified=JSON.stringify({...payload,author:'Modified'});
  assert.equal((await f.rawPost('/api/data/push',modified,f.headers(body))).status,403);
  const expired=f.headers(body);expired['X-Corgi-Timestamp']='1000000000000';assert.equal((await f.rawPost('/api/data/push',body,expired)).status,403);
  const wrong=f.headers(body);wrong['X-Corgi-Signature']=randomBytes(64).toString('base64');assert.equal((await f.rawPost('/api/data/push',body,wrong)).status,403);
  const wrongAudience=f.headers(body),timestamp=wrongAudience['X-Corgi-Timestamp'],nonce=wrongAudience['X-Corgi-Nonce'];
  wrongAudience['X-Corgi-Signature']=sign(null,signingMessage({audience:'https://wrong.example',timestamp,nonce,operation:'push',body}),f.pair.privateKey).toString('base64');
  assert.equal((await f.rawPost('/api/data/push',body,wrongAudience)).status,403);
  assert.equal((await f.get('/api/models/fixture-alpha')).body.model.memorySlotsTotal,null);
});

test('unsigned requests fail before reading the JSON body; removing the public key revokes subsequent writes',async t=>{
  const f=await fixture(t);assert.equal((await f.rawPost('/api/data/push','not JSON',{'Content-Type':'application/json'})).status,403);
  await rm(f.publicKeyPath);
  assert.equal((await f.post(batch([update({memorySlotsTotal:2})]))).status,503);
  assert.equal((await f.get('/api/data/info')).body.enabled,false);
});

test('corrections require matching expected values, including known false and zero',async t=>{
  const f=await fixture(t);
  assert.equal((await f.post(batch([update({invertedMotherboard:true})]))).status,409);
  assert.equal((await f.post(batch([update({invertedMotherboard:true},{expected:{invertedMotherboard:false}})]))).status,200);
  assert.equal((await f.post(batch([update({memorySlotsTotal:0})]))).status,200);
  assert.equal((await f.post(batch([update({memorySlotsTotal:2})]))).status,409);
  assert.equal((await f.post(batch([update({memorySlotsTotal:2},{expected:{memorySlotsTotal:0}})]))).status,200);
  assert.equal((await f.get('/api/models/fixture-alpha')).body.model.memorySlotsTotal,2);
});

test('concurrent stale updates cannot overwrite the first accepted value',async t=>{
  const f=await fixture(t);
  const results=await Promise.all([f.post(batch([update({memorySlotsTotal:2})])),f.post(batch([update({memorySlotsTotal:4})]))]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  assert.ok([2,4].includes((await f.get('/api/models/fixture-alpha')).body.model.memorySlotsTotal));
});

test('batch validation is atomic and cannot delete models, change identities, execute commands or mark facts verified',async t=>{
  const f=await fixture(t);
  const invalid=batch([update({memorySlotsTotal:2}),{id:'fixture-new',newModel:{brandId:'lenovo',displayName:'Fixture New',modelCode:'FX-NEW',configurationScope:'Exact new platform'},fields:{ssdSlotsTotal:99},evidence:evidence(['identity','ssdSlotsTotal'])}]);
  assert.equal((await f.post(invalid)).status,400);assert.equal((await f.get('/api/models/fixture-alpha')).body.model.memorySlotsTotal,null);
  for(const payload of [
    {...batch([update({memorySlotsTotal:2})]),command:'arbitrary command'},
    batch([{...update({memorySlotsTotal:2}),delete:true}]),
    batch([update({brandId:'dell'})]),
    batch([update({verificationStatus:'verified'})]),
    batch([update({serialNumber:'FIXTURE-PRIVATE-DEVICE'})]),
  ]) assert.equal((await f.post(payload)).status,400);
  assert.equal((await f.get('/api/models')).body.models.length,1);
});

test('each changed field requires scoped evidence and material/specification evidence classes cannot be substituted',async t=>{
  const f=await fixture(t);
  const missing=update({memorySlotsTotal:2});missing.evidence=evidence(['ssdSlotsTotal']);assert.equal((await f.post(batch([missing]))).status,400);
  const community=update({memorySlotsTotal:2});community.evidence[0].evidenceLevel='community_guide';assert.equal((await f.post(batch([community]))).status,400);
  const grease=update({cpuTim:'Fixture phase-change compound'});assert.equal((await f.post(batch([grease]))).status,400);
  grease.evidence[0].evidenceLevel='official_repair_reference';assert.equal((await f.post(batch([grease]))).status,200);
  const model=(await f.get('/api/models/fixture-alpha')).body.model;
  assert.equal(model.verificationStatus,'reference');assert.equal(model.sources[0].evidenceLevel,'official_repair_reference');
});

test('new models require evidence and exact identity; duplicate SKU/platform records are rejected',async t=>{
  const f=await fixture(t);
  const fresh={id:'fixture-new',newModel:{brandId:'razer',displayName:'Fixture New',modelCode:'FX-NEW',configurationScope:'Exact new platform'},fields:{memorySlotsTotal:0,invertedMotherboard:false},evidence:evidence(['identity','memorySlotsTotal','invertedMotherboard'])};
  const pushed=await f.post(batch([fresh]));assert.equal(pushed.status,200);assert.equal(pushed.body.newModels,1);
  assert.equal((await f.get('/api/models?brandId=razer&q=FX-NEW')).body.models[0].id,'fixture-new');
  const same={...fresh,id:'fixture-duplicate'};assert.equal((await f.post(batch([same]))).status,409);
  const inBatch={...fresh,id:'fixture-batch-first',newModel:{...fresh.newModel,modelCode:'FX-BATCH'}};
  assert.equal((await f.post(batch([inBatch,{...inBatch,id:'fixture-batch-duplicate'}]))).status,409);
  assert.equal((await f.get('/api/models?brandId=razer')).body.models.length,1);
  assert.equal((await f.post(batch([{...fresh,id:'fixture-without-evidence',newModel:{...fresh.newModel,modelCode:'FX-ANOTHER'},evidence:evidence(['memorySlotsTotal','invertedMotherboard'])}]))).status,400);
  await f.reopen();assert.equal((await f.get('/api/models/fixture-new')).body.model.memorySlotsTotal,0);
});

test('research-only BIOS, diagnostic and board document fields are retained in export without being confused with manuals',async t=>{
  const f=await fixture(t);
  const fields={biosKeys:{setup:'F2',bootMenu:'F12'},diagnosticCodes:[
    {code:'1,2',description:'Fixture first code',scope:'Exact board revision A',sourceUrl:'https://support.example.com/codes'},
    {code:'2,1',description:'Fixture second code',scope:'Exact board revision A',sourceUrl:'https://support.example.com/codes'},
  ],boardDocuments:[{title:'Fixture circuit schematic',kind:'schematic',boardId:'FX-BOARD',revision:'A',scope:'Exact board revision A',url:'https://support.example.com/board.pdf'}]};
  assert.equal((await f.post(batch([update(fields)]))).status,200);
  const exported=(await f.get('/api/data/export')).body.models[0];
  assert.equal(exported.diagnosticCodes.length,2);assert.equal(exported.biosKeys.setup,'F2');assert.equal(exported.boardDocuments[0].kind,'schematic');
  const bad=update({boardDocuments:[{title:'Unknown board',kind:'schematic',scope:'Unknown revision',url:'https://support.example.com/unknown.pdf'}]});
  assert.equal((await f.post(batch([bad]))).status,400);
});

test('private/unsafe URLs, missing metadata, null erasure and too many updates are rejected without changes',async t=>{
  const f=await fixture(t);
  for(const url of ['http://support.example.com/spec','https://user:password@support.example.com/spec','https://127.0.0.1/spec','https://support.example.com/spec?serialnumber=FIXTURE']) {
    const row=update({memorySlotsTotal:2});row.evidence[0].url=url;assert.equal((await f.post(batch([row]))).status,400);
  }
  const blank=update({memorySlotsTotal:2});blank.evidence[0].scope='';assert.equal((await f.post(batch([blank]))).status,400);
  assert.equal((await f.post(batch([update({memorySlotsTotal:null})]))).status,400);
  const repeated=Array.from({length:501},()=>update({memorySlotsTotal:2}));assert.equal((await f.post(batch(repeated))).status,400);
  assert.equal((await f.get('/api/models/fixture-alpha')).body.model.memorySlotsTotal,null);
});

test('export includes previously learned public slot counts without querying or exporting serial/warranty/comment data',async t=>{
  let calls=0;const serial='PFTEST123';
  const f=await fixture(t,{resolver:async()=>{calls++;return {device:{displayName:'Fixture Alpha',modelCode:'FX1234567',manufacturerSku:'FX1234567',machineType:'FX12',configuration:{memorySlotsTotal:2,sourceUrl:'https://newsupport.lenovo.com.cn/deviceDeploy.html'}},warranty:{status:'active',startDate:'2020-01-01',endDate:'2099-01-01',coverages:[]}};}});
  const response=await f.rawPost('/api/identify',JSON.stringify({serialNumber:serial,brandId:'lenovo'}),{'Content-Type':'application/json'});assert.equal(response.status,200);
  const exported=(await f.get('/api/data/export')).body;assert.equal(exported.models[0].memorySlotsTotal,2);assert.equal(calls,1);
  assert.ok(!JSON.stringify(exported).includes(serial));assert.ok(!JSON.stringify(exported).includes('2099-01-01'));
});

test('research export preserves full evidence and correction preconditions use the same full value',async t=>{
  const longScope='Fixture documented configuration. '.repeat(40),longMaterial='Fixture long original material description. '.repeat(8);
  const f=await fixture(t,{modelFields:{configurationScope:longScope,cpuTim:longMaterial,sources:[{title:'Original source',url:'https://support.example.com/original',scope:longScope}],thermalServiceReference:{factoryCpuConfirmed:false}}});
  const exported=(await f.get('/api/data/export')).body.models[0];
  assert.equal(exported.configurationScope,longScope);assert.equal(exported.cpuTim,longMaterial);assert.equal(exported.sources[0].scope,longScope);
  assert.equal(exported.thermalServiceReference.factoryCpuConfirmed,false);
  const row=update({cpuTim:'Fixture corrected material'},{expected:{cpuTim:longMaterial}});row.evidence[0].evidenceLevel='official_repair_reference';
  assert.equal((await f.post(batch([row]))).status,200);
  assert.equal((await f.get('/api/models/fixture-alpha')).body.model.cpuTim,'Fixture corrected material');
});
