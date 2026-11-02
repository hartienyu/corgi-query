import {createHash,createPublicKey,verify} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import path from 'node:path';

export class DataAccessError extends Error {
  constructor(status,message) { super(message);this.status=status; }
}
const fail=(status,message)=>{throw new DataAccessError(status,message);};
const object=value=>value && typeof value==='object' && !Array.isArray(value);
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const empty=value=>value===undefined || value===null || value==='';
export const dataHash=value=>createHash('sha256').update(value).digest('hex');
const ID=/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;
const SCALARS={cpuTim:180,gpuTim:180,memoryType:180,ssdType:240};
const FIELDS=[...Object.keys(SCALARS),'gpuType','invertedMotherboard','memorySlotsTotal','ssdSlotsTotal','batteryConnector','resources','images','diagnosticCodes','biosKeys','boardDocuments'];
const EVIDENCE=['factory','official_repair_reference','official_specification','community_guide'];
function keys(value,allowed) {
  if(!object(value) || Object.keys(value).some(k=>!allowed.includes(k))) fail(400,'资料中包含不支持的字段');
}
function text(value,max,required=true) {
  if(typeof value!=='string' || value.length>max || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value) || required&&!value.trim()) fail(400,'资料文字为空、过长或格式无效');
  if(/PRIVATE\s+KEY|(?:gh[pousr]_)[A-Za-z0-9]{25,}/i.test(value)) fail(400,'资料中不能包含密钥或访问凭据');
  return value.trim();
}
function url(value) {
  const raw=text(value,2048);let parsed;
  try { parsed=new URL(raw); } catch { fail(400,'资料链接必须是 HTTPS 地址'); }
  if(parsed.protocol!=='https:' || parsed.username || parsed.password || parsed.port || !parsed.hostname.includes('.') || /^(?:localhost|127\.|10\.|192\.168\.|169\.254\.|0\.)/i.test(parsed.hostname) ||
      [...parsed.searchParams.keys()].some(k=>/^(?:sn|serial|serialnumber|service.?tag|token|api.?key|password)$/i.test(k))) fail(400,'资料链接不能包含本地地址、序列号或凭据');
  return parsed.href;
}
function date(value) {
  if(typeof value!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(400,'来源核对日期无效');
  const d=new Date(value+'T00:00:00Z');
  if(!Number.isFinite(d.getTime()) || d.toISOString().slice(0,10)!==value) fail(400,'来源核对日期无效');
  return value;
}
function link(value,image=false) {
  keys(value,image?['url','kind','caption']:['url','kind','title','scope','reviewedAt']);
  const result={url:url(value.url),kind:text(value.kind,40)};
  if(image) {
    if(!['screws','cables','battery','thermal'].includes(result.kind)) fail(400,'配图类别无效');
    result.caption=text(value.caption,160);
  } else {
    if(!['manual','specification','video','reference','community_guide','product'].includes(result.kind)) fail(400,'资料链接类别无效');
    result.title=text(value.title,160);result.scope=text(value.scope,500);
    if(value.reviewedAt!==undefined) result.reviewedAt=date(value.reviewedAt);
  }
  return result;
}
function researchRecords(value,type) {
  if(!Array.isArray(value)||value.length>100) fail(400,'研究记录必须是最多 100 项的数组');
  const allowed=type==='diagnosticCodes'?['code','description','action','scope','sourceUrl']:['title','kind','boardId','revision','scope','url'];
  return value.map(item=>{
    keys(item,allowed);const row={};
    for(const [key,v] of Object.entries(item)) row[key]=/^(?:url|sourceUrl)$/.test(key)?url(v):text(v,key==='description'||key==='action'?1000:300);
    if(type==='diagnosticCodes' && (!row.code||!row.description||!row.scope||!row.sourceUrl)) fail(400,'诊断码缺少代码、说明、范围或来源');
    if(type==='boardDocuments' && (!row.title||!['schematic','boardview','service_manual'].includes(row.kind)||!row.scope||!row.url)) fail(400,'主板文档缺少类型、范围或来源');
    if(type==='boardDocuments' && ['schematic','boardview'].includes(row.kind) && (!row.boardId||!row.revision)) fail(400,'原理图与点位图必须注明准确板号及修订版本');
    return row;
  });
}
function field(key,value) {
  if(key in SCALARS) return text(value,SCALARS[key]);
  if(['memorySlotsTotal','ssdSlotsTotal'].includes(key)) {
    if(!Number.isInteger(value)||value<0||value>16) fail(400,'插槽总数必须是 0 到 16 的整数');return value;
  }
  if(key==='invertedMotherboard') { if(typeof value!=='boolean') fail(400,'倒装字段必须为布尔值');return value; }
  if(key==='gpuType') { if(!['integrated','discrete'].includes(value)) fail(400,'显卡类型无效');return value; }
  if(key==='resources'||key==='images') {
    if(!Array.isArray(value)||value.length>(key==='images'?12:20)) fail(400,'资料链接或配图数量过多');
    return value.map(v=>link(v,key==='images'));
  }
  if(key==='batteryConnector') {
    if(typeof value==='string') return text(value,180);
    keys(value,['label','description','imageUrl','animationUrl']);const result={label:text(value.label,100)};
    for(const [k,v] of Object.entries(value)) if(k!=='label') result[k]=k.endsWith('Url')?url(v):text(v,600);
    return result;
  }
  if(key==='biosKeys') {
    keys(value,['setup','bootMenu','diagnostics','recovery']);const result={};
    for(const [k,v] of Object.entries(value)) result[k]=text(v,300);
    if(!Object.keys(result).length) fail(400,'BIOS 按键记录不能为空');return result;
  }
  if(['diagnosticCodes','boardDocuments'].includes(key)) return researchRecords(value,key);
  fail(400,'资料字段无效');
}
function sources(value) {
  if(!Array.isArray(value)||value.length<1||value.length>20) fail(400,'每个型号更新需提供 1 到 20 条来源');
  return value.map(item=>{
    keys(item,['fields','url','title','scope','reviewedAt','evidenceLevel','quote']);
    if(!Array.isArray(item.fields)||!item.fields.length||item.fields.some(k=>!FIELDS.includes(k)&&k!=='identity')) fail(400,'来源字段关联无效');
    if(!EVIDENCE.includes(item.evidenceLevel)) fail(400,'来源证据类别无效');
    return {fields:[...new Set(item.fields)],url:url(item.url),title:text(item.title,160),scope:text(item.scope,500),reviewedAt:date(item.reviewedAt),
      evidenceLevel:item.evidenceLevel,...(item.quote===undefined?{}:{quote:text(item.quote,300)})};
  });
}
function identity(value,id,brands) {
  keys(value,['brandId','displayName','modelCode','manufacturerSku','machineTypes','year','configurationScope','aliases']);
  if(!brands.has(value.brandId)) fail(400,'新增型号品牌无效');
  const row={id,brandId:value.brandId,displayName:text(value.displayName,180),modelCode:text(value.modelCode,100),configurationScope:text(value.configurationScope,600),verificationStatus:'reference'};
  if(value.manufacturerSku!==undefined) row.manufacturerSku=text(value.manufacturerSku,40);
  if(value.year!==undefined) {if(!Number.isInteger(value.year)||value.year<1990||value.year>2100) fail(400,'型号年份无效');row.year=value.year;}
  for(const key of ['machineTypes','aliases']) if(value[key]!==undefined) {
    if(!Array.isArray(value[key])||value[key].length>30) fail(400,'型号别名或机器类型数量无效');
    row[key]=[...new Set(value[key].map(v=>text(v,key==='machineTypes'?40:180)))];
    if(key==='machineTypes'&&row[key].some(v=>!(/^[A-Z0-9-]{2,40}$/i.test(v)))) fail(400,'机器类型代码无效');
  }
  return row;
}
function mergeList(a=[],b=[],image=false,whole=false) {
  const seen=new Set();return [...a,...b].filter(item=>{
    const key=JSON.stringify(whole?item:image?[item.kind,item.url]:[item.url,item.kind,item.scope,item.evidenceLevel]);
    if(seen.has(key)) return false;seen.add(key);return true;
  });
}
function keyInfo(file) {
  let source;try {source=readFileSync(file,'utf8').trim();}catch(error){if(error.code==='ENOENT')return null;throw error;}
  const parts=source.split(/\s+/);if(parts[0]!=='ssh-ed25519'||!parts[1]||!/^[A-Za-z0-9+/]+={0,2}$/.test(parts[1])) fail(503,'资料上传公钥配置无效');
  const blob=Buffer.from(parts[1],'base64');
  if(blob.length!==51||blob.readUInt32BE(0)!==11||blob.subarray(4,15).toString()!=='ssh-ed25519'||blob.readUInt32BE(15)!==32) fail(503,'资料上传公钥配置无效');
  return {fingerprint:'SHA256:'+createHash('sha256').update(blob).digest('base64').replace(/=+$/,''),
    key:createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),blob.subarray(19)]),format:'der',type:'spki'})};
}
export function signingMessage({audience,timestamp,nonce,operation,body,digest}) {
  return Buffer.from(`corgi-query-data-v1\n${audience}\n${timestamp}\n${nonce}\n${operation}\n${digest||dataHash(body)}\n`);
}
export function createDataAccess({dataDir,publicKeyPath=path.join(dataDir,'contributor.pub'),audience,now=()=>Date.now()}) {
  const db=new DatabaseSync(path.join(dataDir,'contributions.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS models(id TEXT PRIMARY KEY,model_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS batches(id TEXT PRIMARY KEY,body_hash TEXT NOT NULL,actor TEXT NOT NULL,created_at TEXT NOT NULL,summary_json TEXT NOT NULL,payload_json TEXT NOT NULL,before_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS nonces(nonce TEXT PRIMARY KEY,expires_at INTEGER NOT NULL);`);
  const getModels=db.prepare('SELECT model_json FROM models ORDER BY id');
  const getBatch=db.prepare('SELECT body_hash,summary_json FROM batches WHERE id=?');
  const putModel=db.prepare('INSERT INTO models(id,model_json) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET model_json=excluded.model_json');
  const putBatch=db.prepare('INSERT INTO batches(id,body_hash,actor,created_at,summary_json,payload_json,before_json) VALUES (?,?,?,?,?,?,?)');
  const putNonce=db.prepare('INSERT OR IGNORE INTO nonces(nonce,expires_at) VALUES (?,?)');
  const purgeNonces=db.prepare('DELETE FROM nonces WHERE expires_at<?');
  const version=db.prepare('SELECT COUNT(*) AS version FROM batches');
  function info() {
    const key=keyInfo(publicKeyPath);
    return {enabled:Boolean(key&&audience),fingerprint:key?.fingerprint||null,audience:audience||null,protocol:'corgi-query-data-v1',maxBytes:8*1024*1024,maxUpdates:500,
      permissions:['model_research_read','model_research_write'],serverLogin:false};
  }
  function beginAuthorization(headers,operation) {
    const key=keyInfo(publicKeyPath);if(!key||!audience) fail(503,'资料上传尚未启用');
    const timestamp=headers['x-corgi-timestamp'],nonce=headers['x-corgi-nonce'],signature=headers['x-corgi-signature'],digest=headers['x-corgi-content-sha256'];
    if(typeof timestamp!=='string'||!/^\d{10,13}$/.test(timestamp)||Math.abs(now()-Number(timestamp))>600000||
        typeof nonce!=='string'||!/^[A-Za-z0-9_-]{16,100}$/.test(nonce)||typeof signature!=='string'||!/^[A-Za-z0-9+/]{86}==$/.test(signature)||
        typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest)) fail(403,'资料签名无效或已过期');
    const signed=signingMessage({audience,timestamp,nonce,operation,digest});
    if(!verify(null,signed,key.key,Buffer.from(signature,'base64'))) fail(403,'资料签名无效');
    purgeNonces.run(now());
    if(!putNonce.run(nonce,now()+600000).changes) fail(409,'该签名已经使用，请重新签名提交');
    return {actor:key.fingerprint,digest};
  }
  function finishAuthorization(context,body) {if(dataHash(body)!==context.digest)fail(403,'资料内容与签名不一致');return context.actor;}
  function authorize(headers,body,operation) {return finishAuthorization(beginAuthorization(headers,operation),body);}
  function prepare(payload,current,brands) {
    keys(payload,['format','batchId','author','updates']);
    if(payload.format!=='corgi-query-update-v1'||!ID.test(payload.batchId||'')) fail(400,'资料批次格式或标识无效');
    const author=text(payload.author,80);
    if(!Array.isArray(payload.updates)||!payload.updates.length||payload.updates.length>500) fail(400,'每批需包含 1 到 500 个型号更新');
    const ids=new Set(),rows=[],before=[],conflicts=[];let changedFields=0,newModels=0;
    const overlays=new Map(getModels.all().map(row=>{const model=JSON.parse(row.model_json);return [model.id,model];}));
    // Another request may have committed after the HTTP layer built its view.
    // Refresh accepted overlay values synchronously before conflict checking.
    current=new Map(current);
    for(const [id,model] of overlays) current.set(id,{...current.get(id),...model});
    for(const update of payload.updates) {
      keys(update,['id','newModel','fields','expected','evidence']);
      if(!ID.test(update.id||'')||ids.has(update.id)) fail(400,'型号 ID 无效或在同一批中重复');ids.add(update.id);
      const existing=current.get(update.id),isNew=!existing;
      let base=existing;
      if(isNew) {
        if(!update.newModel) fail(400,'未知型号需要完整的 newModel 身份');base=identity(update.newModel,update.id,brands);newModels++;
        if([...current.values()].some(m=>m.brandId===base.brandId && (base.manufacturerSku && m.manufacturerSku?.toUpperCase()===base.manufacturerSku.toUpperCase() ||
          !base.manufacturerSku&&!m.manufacturerSku&&m.modelCode?.toUpperCase()===base.modelCode.toUpperCase()))) fail(409,'此准确型号或 SKU 已存在，请更新原型号 ID');
        current.set(update.id,base);
      }
      else if(update.newModel!==undefined) fail(409,'已有型号不能重新定义身份');
      keys(update.fields,FIELDS);keys(update.expected||{},FIELDS);
      if(!Object.keys(update.fields).length) fail(400,'型号更新字段不能为空');
      const evidence=sources(update.evidence);
      if(isNew&&!evidence.some(e=>e.fields.includes('identity'))) fail(400,'新增型号缺少身份来源');
      const knownIdentity=Object.fromEntries(['id','brandId','displayName','modelCode','manufacturerSku','machineTypes','year','configurationScope'].filter(k=>base[k]!==undefined).map(k=>[k,base[k]]));
      const changed={},overlay={...knownIdentity,...(overlays.get(update.id)||{}),...(isNew?base:{id:update.id})};
      for(const [name,value] of Object.entries(update.fields)) {
        const normalized=field(name,value),before=base[name];
        const related=evidence.filter(e=>e.fields.includes(name));
        if(!related.length) fail(400,'更新字段缺少对应来源：'+name);
        if(['cpuTim','gpuTim'].includes(name)&&!related.some(e=>['factory','official_repair_reference'].includes(e.evidenceLevel))) fail(400,'导热材料需明确出厂或官方维修用料来源');
        if(['memorySlotsTotal','ssdSlotsTotal','memoryType','ssdType','gpuType'].includes(name)&&!related.some(e=>e.evidenceLevel==='official_specification')) fail(400,'插槽与规格字段需官方规格证据');
        if(['resources','images','diagnosticCodes','boardDocuments'].includes(name)) {
          const merged=mergeList(before||[],normalized,name==='images',!['resources','images'].includes(name));
          if(merged.length>(name==='images'?12:name==='resources'?20:100)) fail(400,'合并后资料数量超过单型号上限');
          if(!equal(merged,before||[])) changed[name]=merged;
        } else if(!equal(before,normalized)) {
          if(!empty(before)&&(!Object.hasOwn(update.expected||{},name)||!equal(update.expected[name],before))) {
            conflicts.push({id:update.id,field:name,current:before,proposed:normalized});continue;
          }
          changed[name]=normalized;
        }
      }
      if(!isNew&&!Object.keys(changed).length) continue;
      before.push({id:update.id,model:existing||null,previousOverlay:overlays.get(update.id)||null});
      Object.assign(overlay,changed);overlay.verificationStatus='reference';
      overlay.sources=mergeList(evidence.map(({fields,quote,...rest})=>({...rest,kind:'reference'})),existing?.sources||overlay.sources||[]);
      if(overlay.sources.length>50) fail(400,'单型号来源数量超过上限');
      overlay.contributionEvidence=[...(overlay.contributionEvidence||[]),...evidence].slice(-100);
      overlay.contributionUpdatedAt=new Date(now()).toISOString();
      changedFields+=Object.keys(changed).length;rows.push(overlay);
    }
    if(conflicts.length) fail(409,'更新与现有资料冲突，请重新下载并明确填写 expected：'+JSON.stringify(conflicts.slice(0,10)));
    return {rows,before,summary:{batchId:payload.batchId,author,updatedModels:rows.length,newModels,changedFields}};
  }
  function submit({payload,body,actor,preview,current,brands}) {
    keys(payload,['format','batchId','author','updates']);
    if(!ID.test(payload.batchId||'')) fail(400,'资料批次标识无效');
    const hash=dataHash(body),old=getBatch.get(payload?.batchId);
    if(old) {if(old.body_hash!==hash) fail(409,'同一批次标识不能用于不同内容');return {...JSON.parse(old.summary_json),alreadyApplied:true,preview};}
    const {rows,before,summary}=prepare(payload,current,brands);
    if(preview) return {...summary,preview:true,applied:false};
    db.exec('BEGIN IMMEDIATE');
    try {
      for(const row of rows) putModel.run(row.id,JSON.stringify(row));
      putBatch.run(payload.batchId,hash,actor,new Date(now()).toISOString(),JSON.stringify(summary),JSON.stringify(payload),JSON.stringify(before));
      db.exec('COMMIT');
    } catch(error) {db.exec('ROLLBACK');throw error;}
    return {...summary,preview:false,applied:true};
  }
  return {info,authorize,beginAuthorization,finishAuthorization,submit,version:()=>Number(version.get().version),models:()=>getModels.all().map(row=>JSON.parse(row.model_json)),close:()=>db.close()};
}

export const contributionGuide={format:'corgi-query-update-v1',maxUpdates:500,
  fields:FIELDS,identityFields:['brandId','displayName','modelCode','manufacturerSku','machineTypes','year','configurationScope','aliases'],
  evidenceLevels:EVIDENCE,
  fieldTypes:{cpuTim:'string <=180',gpuTim:'string <=180',gpuType:'integrated | discrete',invertedMotherboard:'boolean',memorySlotsTotal:'integer 0..16, total physical sockets',ssdSlotsTotal:'integer 0..16, SSD sockets only',memoryType:'string <=180',ssdType:'string <=240, form factor and PCIe specifications',
    batteryConnector:{label:'required string',description:'optional string',imageUrl:'optional HTTPS',animationUrl:'optional HTTPS'},
    resources:[{kind:'manual | specification | video | reference | community_guide | product',url:'HTTPS',title:'string',scope:'exact model/configuration scope',reviewedAt:'YYYY-MM-DD'}],
    images:[{kind:'screws | cables | battery | thermal',url:'HTTPS with display permission',caption:'string'}],
    biosKeys:{setup:'optional string',bootMenu:'optional string',diagnostics:'optional string',recovery:'optional string'},
    diagnosticCodes:[{code:'string',description:'string',action:'optional string',scope:'exact configuration',sourceUrl:'HTTPS'}],
    boardDocuments:[{kind:'schematic | boardview | service_manual',title:'string',boardId:'required for schematic/boardview',revision:'required for schematic/boardview',scope:'string',url:'HTTPS'}]},
  evidenceShape:{fields:['field names or identity'],url:'HTTPS without a serial or credential',title:'source title',scope:'exact model/year/SKU/configuration',reviewedAt:'YYYY-MM-DD',evidenceLevel:'factory | official_repair_reference | official_specification | community_guide',quote:'optional short evidence excerpt'},
  notes:['每个更新字段必须关联准确型号和来源。','默认补空缺；修正已有值必须在 expected 中填写当前值。','不能删除型号、改型号身份、清空资料或标记为已人工核实。','CPU/GPU用料需出厂或官方维修证据；插槽、内存/SSD规格、显卡类型需 official_specification 证据。','诊断码、BIOS按键与主板文档可保存研究记录；当前主查询页面尚未展示这些新增字段。'],
  template:{format:'corgi-query-update-v1',batchId:'replace-with-unique-batch-id',author:'researcher-name',updates:[]}};
