// Public iFixit guide links only. Never infer factory materials from repair advice.
export const PROVIDER_VERSION='ifixit-guides-v1';
const API='https://www.ifixit.com/api/2.0';
const LICENSE='https://creativecommons.org/licenses/by-nc-sa/3.0/';
const MAKERS={lenovo:['lenovo','联想'],hp:['hp','hewlett packard','惠普'],asus:['asus','华硕'],dell:['dell','戴尔'],
  acer:['acer','宏碁'],msi:['msi','微星'],gigabyte:['gigabyte','技嘉'],xiaomi:['xiaomi','小米'],mechrevo:['mechrevo','机械革命'],apple:['apple','苹果']};

function text(value,maximum=180){return typeof value==='string'?value.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim().slice(0,maximum):'';}
export function normalizeIfixitModelName(value,brandId){
  let name=text(value).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}+]+/gu,' ').trim().replace(/\s+/g,' ').replace(/\bgen\s+(?=\d)/g,'gen');
  for(const maker of MAKERS[brandId]||[])if(name.startsWith(maker+' ')){name=name.slice(maker.length+1);break;}
  return name;
}
function publicNames(device,model,brandId){
  const names=new Map();
  for(const value of [model.manufacturerProductKey,model.modelCode,model.displayName,device.displayName,device.modelCode]){
    if(typeof value!=='string'||value.length>180)continue;
    const query=text(value).replace(/_/g,' '),name=normalizeIfixitModelName(query,brandId);
    // An opaque SN/SKU/MT is not a device category search. Keep variant tokens.
    if(name.length<7||!/[\p{L}]/u.test(name)||!/[0-9]/.test(name)||!name.includes(' ')||/^[a-z0-9+-]+$/i.test(name))continue;
    if(!names.has(name))names.set(name,query);
    if(names.size===2)break;
  }
  return names;
}
function deviceUrl(value){
  try{if(typeof value!=='string'||!/^https:\/\/(?:www\.)?ifixit\.com\//i.test(value))return null;const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&!url.search&&!url.hash&&
    ['www.ifixit.com','ifixit.com'].includes(url.hostname)&&/^\/Device\/[^/]+\/?$/.test(url.pathname)&&!/%2f|%5c/i.test(url.pathname)?url.href:null;}catch{return null;}
}
export function ifixitGuideUrl(value,id){
  try{if(typeof value!=='string'||!/^https:\/\/(?:www\.)?ifixit\.com\//i.test(value))return null;const url=new URL(value);const match=/^\/Guide\/[^/]+\/([1-9][0-9]{0,9})\/?$/.exec(url.pathname);
    return url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&!url.search&&!url.hash&&
      ['www.ifixit.com','ifixit.com'].includes(url.hostname)&&match&&!/%2f|%5c/i.test(url.pathname)&&
      Number.isSafeInteger(id)&&id>0&&Number(match[1])===id?url.href:null;}catch{return null;}
}
function exactCategory(value,names,brandId){
  if(value?.dataType!=='wiki'||value.namespace!=='CATEGORY'||!Number.isSafeInteger(value.wikiid)||value.wikiid<=0||!deviceUrl(value.url))return null;
  const title=text(value.title),display=text(value.display_title)||title;
  return title&&[title,display].some(name=>names.has(normalizeIfixitModelName(name,brandId)))?{id:value.wikiid,title,display}:null;
}
function priority(guide){
  const label=[guide.title,guide.subject].map(value=>text(value)).join(' ');
  return (/thermal|heat.?sink|散热|导热|液金/i.test(label)?30:0)+(/\b(?:ssd|ram|memory|storage)\b|内存|硬盘/i.test(label)?20:0)+
    (['teardown','disassembly'].includes(guide.type)?15:0)+(/back.?cover|battery|后盖|电池/i.test(label)?8:0);
}
function guideResult(wiki,category,brandId,base){
  if(!wiki||wiki.namespace!=='CATEGORY'||wiki.wikiid!==category.id||normalizeIfixitModelName(wiki.title,brandId)!==normalizeIfixitModelName(category.title,brandId))return null;
  const expected=normalizeIfixitModelName(category.title,brandId),seen=new Set();
  const guides=(Array.isArray(wiki.guides)?wiki.guides:[]).flatMap(guide=>{
    const url=ifixitGuideUrl(guide?.url,guide?.guideid),title=text(guide?.title,145);
    if(!url||!title||guide.public!==true||normalizeIfixitModelName(guide.category,brandId)!==expected||seen.has(guide.guideid))return [];
    seen.add(guide.guideid);return [{...guide,url,title}];
  }).sort((a,b)=>priority(b)-priority(a)||a.guideid-b.guideid).slice(0,2);
  const resources=guides.map(guide=>({kind:'guide',title:'iFixit：'+guide.title,url:guide.url,
    scope:`适用 iFixit 设备页：${category.display}；指南作者：${text(guide.username,80)||'原文署名作者'}。仅保存指南链接与标题，未复制步骤或图片；未据此推断原厂材料或插槽数量。来源：iFixit；CC BY-NC-SA 3.0：${LICENSE}`}));
  return {...base,status:resources.length?'enriched':'not_found',resources,
    sources:resources.map(resource=>({title:resource.title,url:resource.url,scope:resource.scope,evidenceLevel:'community_guide'}))};
}
async function boundedJson(response,maximum){
  if(Number(response.headers.get('content-length'))>maximum){await response.body?.cancel();throw Error('oversized_response');}
  if(!/application\/(?:json|[^;]+\+json)/i.test(response.headers.get('content-type')||'')){await response.body?.cancel();throw Error('invalid_content_type');}
  const reader=response.body?.getReader();if(!reader)throw Error('missing_body');const chunks=[];let size=0;
  try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>maximum)throw Error('oversized_response');chunks.push(part.value);}}
  catch(error){await reader.cancel().catch(()=>{});throw error;}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  return JSON.parse(new TextDecoder().decode(bytes));
}
function abortable(promise,signal){
  if(!signal)return promise;
  if(signal.aborted)return Promise.reject(Error('aborted'));
  return new Promise((resolve,reject)=>{const abort=()=>reject(Error('aborted'));signal.addEventListener('abort',abort,{once:true});
    promise.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));});
}
export function createIfixitEnricher({fetchImpl=globalThis.fetch,timeoutMs=3500,maxResponseBytes=2_000_000,
  cacheTtlMs=6*60*60*1000,negativeTtlMs=60*60*1000,failureTtlMs=60_000,now=Date.now}={}){
  const cache=new Map(),pending=new Map();
  async function request(url){
    // Only URLs constructed from the fixed API origin can reach this function.
    // Shared lookups have their own deadline; one cancelled viewer cannot abort
    // another viewer's identical public model request.
    const response=await fetchImpl(url,{redirect:'manual',headers:{Accept:'application/json'},signal:AbortSignal.timeout(Math.max(1,Math.min(timeoutMs,6000)))});
    if(response.status===404){await response.body?.cancel();return null;}
    if(!response.ok){await response.body?.cancel();throw Error('source_unavailable');}
    return boundedJson(response,Math.max(1,Math.min(maxResponseBytes,2_000_000)));
  }
  async function lookup(brandId,names,base){
    const candidates=new Map();
    for(const query of names.values()){
      const url=new URL(API+'/suggest/'+encodeURIComponent(query));url.searchParams.set('doctypes','device');url.searchParams.set('langid','en');
      const payload=await request(url.href);if(payload===null)continue;
      if(!Array.isArray(payload.results)||payload.results.length>10)throw Error('invalid_suggestions');
      for(const value of payload.results){const category=exactCategory(value,names,brandId);if(category)candidates.set(category.id,category);}
    }
    if(candidates.size!==1)return {...base,status:'not_found'};
    const category=[...candidates.values()][0];
    const wiki=await request(API+'/wikis/CATEGORY/'+encodeURIComponent(category.title)+'?langid=en');
    return guideResult(wiki,category,brandId,base)||{...base,status:'not_found'};
  }
  return async function enrich({brandId,device={},model={},signal,onPartial}={}){
    const base={providerVersion:PROVIDER_VERSION,fields:{},sources:[],resources:[]};
    if(typeof brandId!=='string'||!/^[a-z][a-z0-9_-]{0,29}$/.test(brandId))return {...base,status:'unsupported'};
    if(signal?.aborted)return {...base,status:'unavailable'};
    const names=publicNames(device,model,brandId);if(!names.size)return {...base,status:'not_found'};
    const key=JSON.stringify([brandId,[...names.keys()]]),cached=cache.get(key);
    if(cached&&cached.expires>now())return cached.result;
    cache.delete(key);
    if(!pending.has(key)){
      if(pending.size>=32)return {...base,status:'unavailable'};
      const work=lookup(brandId,names,base).catch(()=>({...base,status:'unavailable'})).then(result=>{
        if(cache.size>=64)cache.delete(cache.keys().next().value);
        cache.set(key,{result,expires:now()+Math.max(1,result.status==='enriched'?cacheTtlMs:result.status==='unavailable'?failureTtlMs:negativeTtlMs)});return result;
      }).finally(()=>pending.delete(key));pending.set(key,work);
    }
    try{const result=await abortable(pending.get(key),signal);if(signal?.aborted)return {...base,status:'unavailable'};
      if(result.status==='enriched')try{onPartial?.(result);}catch{}return result;
    }catch{return {...base,status:'unavailable'};}
  };
}
export const enrichIfixit=createIfixitEnricher();
export const enrich=enrichIfixit;
