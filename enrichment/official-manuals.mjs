// Public model-level documentation only. This module never receives a serial.
export const PROVIDER_VERSION = 'official-manuals-v1';
const HOSTS = {
  lenovo: new Set(['pcsupport.lenovo.com','support.lenovo.com','download.lenovo.com','psref.lenovo.com','psrefstuff.lenovo.com']),
  hp: new Set(['support.hp.com','h10032.www1.hp.com','kaas.hpcloud.hp.com'])
};

function plain(value) {
  return String(value ?? '').replace(/<[^>]*>/g,' ').replace(/&amp;/gi,'&').replace(/&quot;/gi,'"')
    .replace(/&#39;|&apos;/gi,"'").replace(/&nbsp;|&#160;/gi,' ').replace(/\s+/g,' ').trim();
}
function normalized(value) { return plain(value).normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g,''); }
function text(value, maximum = 180) { return typeof value === 'string' && value.trim() ? value.trim().slice(0,maximum) : null; }

export function officialDocumentUrl(value, brandId, base) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value,base);
    // HP's public manual directory still supplies this old HTTP hostname.
    if (url.protocol === 'http:' && url.hostname === 'h10032.www1.hp.com') url.protocol='https:';
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !HOSTS[brandId]?.has(url.hostname)) return null;
    return url.href;
  } catch { return null; }
}

async function boundedText(response, maximum) {
  const reader=response.body?.getReader(); if (!reader) throw Error('invalid_body');
  const chunks=[];let size=0;
  try {
    while (true) {
      const part=await reader.read();if(part.done)break;
      size+=part.value.byteLength;if(size>maximum)throw Error('oversized_body');chunks.push(part.value);
    }
  } catch(error) { await reader.cancel().catch(()=>{});throw error; }
  const bytes=new Uint8Array(size);let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  return new TextDecoder().decode(bytes);
}

function identityFor(device,model) {
  const code=text(device?.modelCode,100)?.toUpperCase();
  const derived=code&&/^(?:[A-Z0-9]{4}|[A-Z0-9]{7,12})$/.test(code)?code.slice(0,4):null;
  const supplied=text(device?.machineType,20)?.toUpperCase();
  if(supplied&&(!/^[A-Z0-9]{4}$/.test(supplied)||derived&&supplied!==derived))return null;
  const machineType=supplied||derived;
  const names=[model?.displayName,model?.modelCode,device?.displayName]
    .map(normalized).filter(name=>name.length>=8);
  return {machineType,code,names:[...new Set(names)]};
}

export function parseLenovoProductResolver(payload,identity) {
  const rows=Array.isArray(payload)?payload:Array.isArray(payload?.data)?payload.data:Array.isArray(payload?.Data)?payload.Data:[];
  const matches=[];
  for(const row of rows) {
    const id=text(row?.Id||row?.id,400)?.replace(/^\/+|\/+$/g,'').toLowerCase();
    if(!id||!/^laptops-and-netbooks\/[a-z0-9-]+(?:\/[a-z0-9-]+){1,5}$/.test(id))continue;
    const parts=id.split('/');
    const machineTypeMatch=identity.machineType&&parts.includes(identity.machineType.toLowerCase());
    const nameMatch=[row.Name,row.name,row.ProductName,parts[2]].map(normalized).some(name=>identity.names.includes(name));
    if(!machineTypeMatch&&!nameMatch)continue;
    if(identity.machineType&&parts.some(part=>/^[a-z0-9]{4}$/.test(part)&&/\d/.test(part)&&part!==identity.machineType.toLowerCase()))continue;
    matches.push({id,name:plain(row.Name||row.name||row.ProductName||parts[2])});
  }
  const unique=[...new Map(matches.map(row=>[row.id,row])).values()];
  return unique.length===1?unique[0]:null;
}

export function parseHpManualDirectory(payload) {
  if(payload?.code!==200||!Array.isArray(payload?.data?.manuals))return [];
  const rows=payload.data.manuals.filter(row=>row&&typeof row==='object');
  const maintenance=rows.filter(row=>/maintenance|service manual|service guide|维修|維修/i.test(row.value||row.contentType||''));
  const selected=maintenance.length?maintenance:rows.filter(row=>/user guide|用户指南|使用手册/i.test(row.value||''));
  const english=selected.filter(row=>/^en(?:[-_]|$)/i.test(row.languageCode||''));
  return (english.length?english:selected).flatMap(row=>{
    const url=officialDocumentUrl(row.url,'hp');
    if(!url||!new URL(url).pathname.toLowerCase().endsWith('.pdf'))return [];
    return [{title:/maintenance|service|维修|維修/i.test(row.value||'')?'惠普官方维修手册':'惠普官方用户指南',url,kind:'manual',
      scope:`HP 官方型号目录列出的 ${plain(row.value).slice(0,140)}；目录关联不代表 PDF 正文适用于每个配置，未据此推断插槽或主板布局。`}];
  }).slice(0,4);
}

function hpManualIds(device,model) {
  const suppliedModel=String(device.hpSupportModelId||model.hpSupportModelId||'');
  const suppliedSeries=String(device.hpSupportSeriesId||model.hpSupportSeriesId||'');
  const modelIds=new Set(/^\d{3,20}$/.test(suppliedModel)?[suppliedModel]:[]);
  const seriesIds=new Set(/^\d{3,20}$/.test(suppliedSeries)?[suppliedSeries]:[]);
  const urls=[device.productUrl,model.productUrl,...(model.sources||[]).map(source=>source?.url),...(model.resources||[]).map(resource=>resource?.url)];
  for(const value of urls){
    const safe=officialDocumentUrl(value,'hp');if(!safe)continue;
    const url=new URL(safe);if(url.hostname!=='support.hp.com')continue;
    const path=url.pathname;
    const match=/^\/(?:[a-z]{2}-[a-z]{2}\/)?product\/(?:details|setup-user-guides|manuals|troubleshooting)\/[a-z0-9][a-z0-9.-]*\/(?:(\d{3,20})\/)?model\/(\d{3,20})\/?$/i.exec(path);
    if(match){if(match[1])seriesIds.add(match[1]);modelIds.add(match[2]);}
  }
  if(modelIds.size!==1||seriesIds.size>1)return null;
  return {modelId:[...modelIds][0],seriesId:[...seriesIds][0]||null};
}

export function createOfficialManualsEnricher({fetchImpl=globalThis.fetch,timeoutMs=3000,maxHtmlBytes=2_000_000,maxJsonBytes=1_000_000}={}) {
  async function request(url,brandId,signal) {
    let current=officialDocumentUrl(url,brandId);if(!current)throw Error('invalid_official_url');
    const deadline=AbortSignal.timeout(Math.max(1,Math.min(timeoutMs,5000)));
    const combined=signal?AbortSignal.any([signal,deadline]):deadline;
    for(let redirect=0;redirect<=2;redirect++) {
      const response=await fetchImpl(current,{redirect:'manual',signal:combined,headers:{Accept:'application/json,text/html,application/pdf'}});
      if([301,302,303,307,308].includes(response.status)){
        const next=officialDocumentUrl(response.headers.get('location'),brandId,current);
        await response.body?.cancel();if(!next)throw Error('invalid_redirect');current=next;continue;
      }
      if(!response.ok){await response.body?.cancel();throw Error('official_unavailable');}
      return {response,url:current};
    }
    throw Error('too_many_redirects');
  }
  async function validatePdf(resource,brandId,signal) {
    try{
      const {response,url}=await request(resource.url,brandId,signal);
      if(!/application\/pdf/i.test(response.headers.get('content-type')||'')){await response.body?.cancel();return null;}
      const reader=response.body?.getReader();if(!reader)return null;
      let prefix='';
      try {for(let i=0;i<3&&prefix.length<5;i++){const part=await reader.read();if(part.done)break;prefix+=new TextDecoder().decode(part.value.slice(0,16));}}
      finally{await reader.cancel().catch(()=>{});}
      return prefix.startsWith('%PDF-')?{...resource,url}:null;
    }catch{return null;}
  }
  return async function enrich({brandId,device={},model={},signal}={}) {
    const base={providerVersion:PROVIDER_VERSION,fields:{},resources:[],sources:[]};
    if(!HOSTS[brandId])return {...base,status:'unsupported'};
    if(signal?.aborted)return {...base,status:'unavailable'};
    const identity=identityFor(device,model);if(!identity)return {...base,status:'not_found'};
    const resources=[];const sources=[];let unavailable=false;
    const existing=(Array.isArray(model.resources)?model.resources:[]).filter(resource=>
      resource?.kind==='manual'&&officialDocumentUrl(resource.url,brandId)&&/\.pdf(?:[?#]|$)/i.test(resource.url)).slice(0,3);
    const checked=await Promise.all(existing.map(resource=>validatePdf({...resource,title:brandId==='hp'?'惠普官方维修手册':'联想官方维修手册',
      scope:resource.scope||'本地准确型号关联的官方手册；已验证文件可访问，未据此自动推断内部结构。'},brandId,signal)));
    resources.push(...checked.filter(Boolean));
    if(existing.length&&!resources.length)unavailable=true;
    if(existing.length&&!resources.length)unavailable=true;
    if(resources.length){
      sources.push(...resources.map(resource=>({title:resource.title,url:resource.url,scope:resource.scope,evidenceLevel:'official_specification'})));
      return {...base,status:'enriched',resources,sources};
    }
    if(brandId==='hp'){
      const ids=hpManualIds(device,model);
      if(!ids)return {...base,status:'not_found'};
      const {modelId,seriesId}=ids;
      const index=new URL('https://support.hp.com/wcc-services/pdp/manuals/getManuals');
      index.search=new URLSearchParams({productID:[...new Set([seriesId,modelId].filter(Boolean))].join(','),countryCode:'us',languageCode:'en',browserLangCode:'en'});
      try{
        const {response}=await request(index.href,brandId,signal);
        if(!/application\/json/i.test(response.headers.get('content-type')||'')){await response.body?.cancel();throw Error('invalid_directory');}
        const payload=JSON.parse(await boundedText(response,Math.min(maxJsonBytes,2_000_000)));
        const candidates=parseHpManualDirectory(payload);
        const validated=await Promise.all(candidates.map(resource=>validatePdf(resource,brandId,signal)));
        resources.push(...validated.filter(Boolean));
        if(resources.length)sources.push({title:'惠普官方型号手册目录',url:index.href,
          scope:`按${seriesId?'官方系列编号 '+seriesId+' 和':''}官方型号编号 ${modelId} 查询；这里只建立官方文档链接，PDF 适用范围仍须核对，未自动继承目录内手册的规格字段。`,evidenceLevel:'official_specification'});
      }catch{unavailable=true;}
    }else{
      const lookup=identity.machineType||text(model.displayName)||text(device.displayName);
      if(!lookup||!identity.machineType&&normalized(lookup).length<8)return {...base,status:unavailable?'unavailable':'not_found'};
      const resolver=new URL('https://pcsupport.lenovo.com/us/en/api/v4/mse/getproducts');
      resolver.searchParams.set('productId',lookup);
      try{
        const {response}=await request(resolver.href,brandId,signal);
        if(!/application\/json/i.test(response.headers.get('content-type')||'')){await response.body?.cancel();throw Error('invalid_product_resolver');}
        const product=parseLenovoProductResolver(JSON.parse(await boundedText(response,Math.min(maxJsonBytes,2_000_000))),identity);
        if(!product)return {...base,status:'not_found'};
        const directory=`https://pcsupport.lenovo.com/us/en/products/${product.id}/documentation`;
        const page=await request(directory,brandId,signal);
        if(!/text\/html/i.test(page.response.headers.get('content-type')||'')){await page.response.body?.cancel();throw Error('invalid_documentation_page');}
        const html=await boundedText(page.response,Math.min(maxHtmlBytes,3_000_000));
        const pageText=normalized(html.replace(/<script\b[\s\S]*?<\/script>/gi,'').replace(/<style\b[\s\S]*?<\/style>/gi,''));
        if(!pageText.includes(normalized(product.name))||!/manual|guide|documentation|手册|指南/i.test(html))throw Error('documentation_identity_missing');
        const scope=`联想公开产品目录按${identity.machineType?'机器类型 '+identity.machineType:'准确型号名称 '+lookup}唯一匹配 ${product.name}；这是对应产品的官方手册目录，不是已核验正文范围的直接维修 PDF。`;
        resources.push({title:'联想官方手册目录',url:page.url,kind:'manuals',scope});
        sources.push({title:'联想官方型号手册目录',url:page.url,scope,evidenceLevel:'official_specification'});
        const candidates=[];
        for(const anchor of html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)){
          const url=officialDocumentUrl(anchor[1].replace(/&amp;/g,'&'),brandId,page.url);
          if(url&&/\.pdf(?:[?#]|$)/i.test(url)&&/hardware maintenance|service manual|维修|維修|\bhmm\b|_hmm[_.]/i.test(plain(anchor[2])+' '+url)){
            candidates.push({title:'联想官方维修手册',url,kind:'manual',scope:'对应型号的官方手册目录所列维修 PDF；只自动发现链接，未从文件名推断规格或主板布局。'});
          }
          if(candidates.length>=3)break;
        }
        resources.push(...(await Promise.all(candidates.map(resource=>validatePdf(resource,brandId,signal)))).filter(Boolean));
      }catch{unavailable=true;}
    }
    const deduped=[...new Map(resources.map(resource=>[resource.url,resource])).values()];
    return {...base,status:deduped.length?'enriched':unavailable?'unavailable':'not_found',resources:deduped,sources};
  };
}

export const enrichOfficialManuals=createOfficialManualsEnricher();
