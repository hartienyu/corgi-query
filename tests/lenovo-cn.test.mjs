import test from 'node:test';
import assert from 'node:assert/strict';
import {createLenovoChinaEnricher,officialChinaPdfUrl} from '../enrichment/lenovo-cn.mjs';

const ORIGIN='https://iknow.lenovo.com.cn';
const PDF='https://chinakb.lenovo.com.cn/chinakb/prod-api/file/downloadFile?key=uniko/FILE/guide.pdf&name=User%20Guide.pdf';
const samples=[
  {name:'ThinkBook 14 G6+ AHP',mt:'21LF',code:'21LF0000ZZ',id:'guide-thinkbook',
    title:'ThinkBook 14 G6+ IMH、ThinkBook 16 G6+ IMH、ThinkBook 14 G6+ AHP和ThinkBook 16 G6+ AHP 用户指南（21LD，21LE，21LF，21LG）',
    scope:'ThinkBook 14 G6+ IMH；ThinkBook 16 G6+ IMH；ThinkBook 14 G6+ AHP；ThinkBook 16 G6+ AHP；21LD；21LE；21LF；21LG'},
  {name:'Legion R9000P ARX8',mt:'82WM',code:'82WM0000ZZ',id:'guide-legion',
    title:'Legion Y9000P IRX8 和 Legion R9000P ARX8 用户指南（82WK，82WM）',scope:'Legion Y9000P IRX8；Legion R9000P ARX8；82WK；82WM'},
  {name:'ThinkPad E14 Gen 6',mt:'21M3',code:'21M30000ZZ',id:'guide-thinkpad',
    title:'ThinkPad E14 Gen 6、ThinkPad R14 Gen 6 和 ThinkPad E16 Gen 2 用户指南（21M3，21M4）',scope:'ThinkPad E14 Gen 6；ThinkPad R14 Gen 6；ThinkPad E16 Gen 2；21M3；21M4'}
];
function article(sample,overrides={}){
  return {knowledgeNo:sample.id,title:sample.title,keyWords:[sample.name,sample.mt],
    content:`<h3>适用主机型号</h3><p>${sample.scope}</p><h3>用户手册</h3><a href="${PDF.replaceAll('&','&amp;')}">用户指南 PDF</a>`,...overrides};
}
function harness(sample,{detail=article(sample),pdfStatus=200,pdfBytes=Buffer.from('%PDF-1.7\npublic fixture'),pdfText='',rows,headers}={}){
  const requests=[];
  const fetchImpl=async(input,options)=>{
    const url=new URL(input);requests.push({url,options});
    if(url.hostname==='chinakb.lenovo.com.cn')return new Response(pdfBytes,{status:pdfStatus,headers:headers||{'content-type':'application/pdf'}});
    if(url.pathname.endsWith('searchknowledgeList'))return Response.json({code:200,data:{knowledgeDTO:rows||[{knowledgeNo:sample.id,title:sample.title,digest:sample.scope}]}});
    if(url.pathname.endsWith('knowledgeDetails'))return Response.json({code:200,data:detail});
    throw Error('Unexpected public source');
  };
  return {requests,enrich:createLenovoChinaEnricher({fetchImpl,pdfTextImpl:async()=>pdfText}),input:{brandId:'lenovo',device:{displayName:sample.name,modelCode:sample.code,machineType:sample.mt},model:{}}};
}

for(const sample of samples)test(`CN manual discovery verifies public applicability across ${sample.name}`,async()=>{
  const {enrich,input,requests}=harness(sample);
  const result=await enrich(input);
  assert.equal(result.status,'enriched');assert.deepEqual(result.fields,{});
  assert.equal(result.resources.length,1);assert.equal(result.resources[0].url,PDF);
  assert.equal(result.resources[0].title,'联想官方用户指南');
  assert.equal(result.sources[0].url,`${ORIGIN}/detail/${sample.id}`);
  assert.match(result.sources[0].scope,new RegExp(sample.mt));
  assert.equal(result.sources[0].evidenceLevel,'official_specification');
  assert.equal(requests.filter(x=>x.url.hostname==='chinakb.lenovo.com.cn').length,1);
  assert.ok(requests.length<=5);assert.ok(requests.every(x=>!x.options.headers.Cookie&&!x.options.headers.Authorization));
});
test('CN lookup derives a four-character MT and never transmits a serial input',async()=>{
  const sample=samples[0],{enrich,input,requests}=harness(sample);
  input.device={displayName:sample.name,modelCode:sample.mt,serialNumber:'PRIVATE_UNIT_VALUE'};
  assert.equal((await enrich(input)).status,'enriched');
  assert.ok(requests.some(x=>x.url.searchParams.get('keyWord')===sample.mt));
  assert.ok(requests.every(x=>!x.url.href.includes('PRIVATE_UNIT_VALUE')&&!x.url.href.includes(sample.code)));
});
test('CN shared guide does not infer hardware values from a different platform or body',async()=>{
  const sample=samples[0],detail=article(sample);
  detail.content+='<h3>ThinkBook 16 G6+ IMH</h3><p>Memory Slots\nTwo SO-DIMM slots\nMemory Type\nDDR5-5600\nStorage Slot\nTwo M.2 2280 PCIe 4.0 x4 slots</p>';
  const {enrich,input}=harness(sample,{detail});const result=await enrich(input);
  assert.equal(result.status,'enriched');assert.deepEqual(result.fields,{});
  assert.match(result.resources[0].scope,/共享指南/);
});
test('CN rejects machine types appearing only in related prose or recommended articles',async()=>{
  const sample=samples[0],detail=article(sample,{keyWords:['ThinkBook 16 G6+ IMH','21LE'],
    content:`<h3>适用主机型号</h3><p>ThinkBook 16 G6+ IMH；21LE</p><h3>相关知识</h3><p>${sample.name} ${sample.mt}</p><a href="${PDF}">用户指南</a>`});
  const {enrich,input,requests}=harness(sample,{detail});
  assert.equal((await enrich(input)).status,'not_found');assert.ok(requests.every(x=>x.url.hostname!== 'chinakb.lenovo.com.cn'));
});
test('CN rejects articles with the right machine type but a different applicable platform',async()=>{
  const sample=samples[0],detail=article(sample,{keyWords:[sample.mt,'ThinkBook 16 G6+ AHP'],content:'<h3>适用主机型号</h3><p>ThinkBook 16 G6+ AHP；21LF</p>'});
  const {enrich,input}=harness(sample,{detail});assert.equal((await enrich(input)).status,'not_found');
});
test('CN rejects a mismatched article response identity',async()=>{
  const sample=samples[0],{enrich,input}=harness(sample,{detail:article(sample,{knowledgeNo:'different-article'})});
  assert.equal((await enrich(input)).status,'not_found');
});
test('CN retains a verified article entry when its PDF is unavailable or not a PDF',async()=>{
  for(const options of [{pdfStatus:403},{pdfBytes:Buffer.from('<html>Login</html>')},{headers:{'content-length':'21000000','content-type':'application/pdf'}}]){
    const sample=samples[0],{enrich,input}=harness(sample,options);const result=await enrich(input);
    assert.equal(result.status,'unavailable');assert.equal(result.resources[0].url,`${ORIGIN}/detail/${sample.id}`);
    assert.equal(result.resources[0].title,'联想官方用户指南入口');
  }
});

test('verified Chinese PDF specification tables enrich invariant slots and keep alternatives qualified',async()=>{
  const sample=samples[0];
  const pdfText=`关于本指南\n型号名称                         机器类型\nThinkBook 14 G6+ AHP              21LF\nThinkBook 16 G6+ IMH              21LE\n© Lenovo\n规格\n内存\n• 类型：LPDDR5X 或 DDR5\n• 插槽数：0 或 2\n存储设备\n• 类型：SSD\n• 插槽类型：M.2（2242 或 2280）\n• 插槽数：2\n• 接口：PCIe Gen4 x4 或 PCIe Gen5 x4\n运行环境\n`;
  const {enrich,input}=harness(sample,{pdfText});const result=await enrich(input);
  assert.equal(result.status,'enriched');assert.equal(result.fields.ssdSlotsTotal,2);
  assert.equal(result.fields.memorySlotsTotal,undefined);assert.match(result.fields.ssdType,/4\.0 x4 或 5\.0 x4（依配置）/);
  assert.ok(result.resources.some(item=>item.kind==='specification'&&item.url===PDF));
  assert.ok(result.sources.some(item=>item.url===PDF&&item.evidenceLevel==='official_specification'));
});
test('CN reads at most two relevant articles and validates one actual PDF',async()=>{
  const sample=samples[0],rows=Array.from({length:12},(_,i)=>({knowledgeNo:'candidate-'+i,title:sample.title,digest:sample.scope}));
  const {enrich,input,requests}=harness(sample,{rows});await enrich(input);
  assert.equal(requests.filter(x=>x.url.pathname.endsWith('knowledgeDetails')).length,2);
});
test('CN caches successful public search, article and PDF validation',async()=>{
  const sample=samples[1],{enrich,input,requests}=harness(sample);await enrich(input);const before=requests.length;
  const second=await enrich(input);assert.equal(second.status,'enriched');assert.equal(requests.length,before);
});
test('CN rejects conflicting MTM and MT identities and unsupported brands without requests',async()=>{
  const sample=samples[0],{enrich,input,requests}=harness(sample);
  assert.equal((await enrich({...input,device:{...input.device,machineType:'21LG'}})).status,'not_found');
  assert.equal((await enrich({...input,brandId:'hp'})).status,'unsupported');assert.equal(requests.length,0);
});
test('CN PDF URLs allow only actual OEM PDF links',()=>{
  assert.equal(officialChinaPdfUrl(PDF),PDF);
  assert.equal(officialChinaPdfUrl('http://download.lenovo.com/manual.pdf'),'https://download.lenovo.com/manual.pdf');
  for(const url of ['https://example.com/guide.pdf','https://chinakb.lenovo.com.cn@evil.example/guide.pdf','https://chinakb.lenovo.com.cn/guide.html','https://download.lenovo.com:8443/guide.pdf','https://download.lenovo.com/guide.pdf?sn=PRIVATE_UNIT_VALUE','javascript:alert(1)'])assert.equal(officialChinaPdfUrl(url),null);
});
