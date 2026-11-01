// Read known original repair documents, then discover missing ones through the
// public repair-video index. A catalog link is a candidate, never applicability.
// Nearby family names select document candidates only; the PDF must independently
// list the exact machine type before any material-table information is accepted.
import {extractPdfText} from './official-specs.mjs';

export const PROVIDER_VERSION='lenovo-repair-docs-v3';
export const INDEX_URL='https://pcsupport.lenovo.com/ca/en/products/laptops-and-netbooks/solutions/ht505031-parts-removal-and-replacement-videos-pcs-and-smart-devices';
const HOSTS=new Set(['support.lenovo.com','pcsupport.lenovo.com','download.lenovo.com']);
const clean=value=>String(value||'').replace(/<[^>]*>/g,' ').replace(/&amp;/gi,'&').replace(/&nbsp;|&#160;/gi,' ').replace(/&#39;|&apos;/gi,"'").replace(/&quot;/gi,'"').replace(/\s+/g,' ').trim();
const normal=value=>clean(value).normalize('NFKC').toLowerCase().replace(/^lenovo\s+/,'').replace(/\bg(?:en)?\s*(\d+)\s*(?:plus|\+)/gi,'gen$1+').replace(/\bg(?:en)?\s*(\d+)/gi,'gen$1').replace(/[^a-z0-9+]/g,'');
function family(value){return normal(clean(value).replace(/\([^)]*\)/g,' ').replace(/(?:\s|_)+(?:[A-Z]{3,4}\d{0,2}[A-Z]?|AMD|Intel)\s*$/,''));}
function identity(device={},model={}){
  const code=clean(device.modelCode).toUpperCase(),supplied=clean(device.machineType).toUpperCase();
  const derived=/^(?:[A-Z0-9]{4}|[A-Z0-9]{7,12})$/.test(code)?code.slice(0,4):'';
  if(supplied&&(!/^[A-Z0-9]{4}$/.test(supplied)||derived&&supplied!==derived))return null;
  const names=[device.displayName,model.displayName,model.modelCode].map(clean).filter(value=>normal(value).length>=8&&!/^[A-Z0-9_-]{4,15}$/i.test(value));
  return {machineType:supplied||derived,names:[...new Set(names)],families:[...new Set(names.map(family))]};
}
export function officialRepairUrl(value,base){
  try{const url=new URL(value,base);if(url.protocol!=='https:'||url.port||url.username||url.password||!HOSTS.has(url.hostname)||[...url.searchParams.keys()].some(key=>/^(?:sn|serial|serialnumber|token|password)$/i.test(key)))return null;return url.href;}catch{return null;}
}
export function parseRepairCdnBody(script){
  if(typeof script!=='string'||script.length>2_000_000)throw Error('invalid_cdn_body');
  const match=/^\s*window\.cdnData\s*=\s*window\.cdnData\s*\|\|\s*\{\}\s*;\s*Object\.assign\(\s*window\.cdnData\s*,\s*(\{[\s\S]*\})\s*\)\s*;?\s*$/.exec(script);
  if(!match)throw Error('invalid_cdn_wrapper');
  const value=JSON.parse(match[1]);if(typeof value.body!=='string'||value.body.length>1_500_000)throw Error('invalid_cdn_body');
  return value.body;
}
export function parseRepairIndex(body){
  return [...String(body||'').matchAll(/<h4\b[^>]*>([\s\S]*?)<\/h4>/gi)].flatMap(block=>{
    const anchor=/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i.exec(block[1]);
    const url=officialRepairUrl(anchor?.[1],INDEX_URL),label=clean(anchor?.[2]);
    if(!url||!/^\/(?:[a-z]{2}\/[a-z-]{2,8}\/)?solutions\/ht\d+(?:-[a-z0-9-]+)?\/?$/i.test(new URL(url).pathname)||!label)return [];
    const machineTypes=[...new Set([...label.matchAll(/\(([^)]+)\)/g)].flatMap(part=>part[1].match(/\b[A-Z0-9]{4}\b/g)||[]))];
    return [{label,url,machineTypes,family:family(label)}];
  });
}
export function parseRepairManual(text){
  if(typeof text!=='string'||text.length>2_000_000)throw Error('invalid_manual');
  const about=/About this manual\s+This manual contains[\s\S]{0,500}?(?:Model name|Machine)\s+Machine type\s*\(MT\)([\s\S]{0,5000}?)(?:Important:|© Copyright)/i.exec(text);
  if(!about)return {models:[],thermal:[]};
  const models=about[1].split(/\r?\n/).flatMap(line=>{
    const row=/^\s*(\S.*?)\s{2,}((?:[A-Z0-9]{4}(?:\s*[,/]\s*|\s+)?)+)\s*$/.exec(line);
    return row?[{name:clean(row[1]),machineTypes:row[2].match(/\b[A-Z0-9]{4}\b/g)||[]}]:[];
  });
  const thermal=[];
  const headings=[...text.matchAll(/Type,\s*quantity,\s*and\s*areas\s*of\s*thermal\s*interface\s*materials\s*application\s*on\s*the\s*heat\s*sink\s*\(([^)]+)\)/gi)];
  for(let index=0;index<headings.length;index++){
    const heading=headings[index];const content=text.slice(heading.index+heading[0].length,Math.min(headings[index+1]?.index||text.length,heading.index+5000));
    if(!/The table and figure below provide information/.test(content)||!/^\s*Area\s+Type\s+Quantity\s*$/mi.test(content))continue;
    const table=content.split(/^\s*Area\s+Type\s+Quantity\s*$/mi)[1].split(/Areas on the system board/i)[0];
    const rows=table.split(/\r?\n/).flatMap(line=>{
      const row=/^\s*(CPU|GPU|[a-z])\s{2,}([A-Za-z0-9][A-Za-z0-9 .+_/-]{1,70}?)\s{2,}(\d[^\r\n]{1,120})\s*$/i.exec(line);
      return row?[{area:row[1],material:clean(row[2]),quantity:clean(row[3])}]:[];
    });
    // Retain an explicitly scoped table even when its material codes could not
    // be parsed: dropping a DIS variant could misclassify a mixed platform UMA.
    thermal.push({scope:clean(heading[1]),platform:clean(heading[1].split(',')[0]),rows,page:text.includes('\f')?text.slice(0,heading.index).split('\f').length:null});
  }
  return {models,thermal};
}
function matchManual(parsed,target){
  const models=parsed.models.filter(row=>target.machineType?row.machineTypes.includes(target.machineType):target.names.some(name=>normal(name)===normal(row.name)));
  return models.length===1?models[0]:null;
}
function scopedGraphicsType(tables){
  const types=tables.map(table=>{
    // The comma-delimited qualifier belongs to this exact platform's thermal
    // table. Mentions in another model, area label, or paragraph are irrelevant.
    const qualifiers=table.scope.split(',').slice(1).map(clean);
    if(qualifiers.length!==1)return null;
    if(/^UMA(?:\s+models?)?$/i.test(qualifiers[0]))return 'integrated';
    if(/^DIS(?:\s+models?)?$/i.test(qualifiers[0]))return 'discrete';
    return null;
  });
  return types.length&&types[0]&&types.every(type=>type===types[0])?types[0]:null;
}
function manualHints(model){
  const hints=[];
  for(const item of [...(Array.isArray(model.resources)?model.resources:[]),...(Array.isArray(model.sources)?model.sources:[])]){
    const safe=officialRepairUrl(item?.url);if(!safe)continue;
    const url=new URL(safe);
    if(url.hostname!=='download.lenovo.com'||!/\.pdf$/i.test(url.pathname)||
      !(item.kind==='manual'||/Hardware Maintenance Manual|\bHMM\b|维修手册|維修手冊/i.test(clean(item.title))||/_hmm(?:[._-]|$)/i.test(url.pathname)))continue;
    // Page fragments select a viewer position, not a different PDF. Normalize
    // them before deduplication and the bounded document cache lookup.
    url.hash='';if(!hints.includes(url.href))hints.push(url.href);
    if(hints.length===2)break;
  }
  return hints;
}
function manualResult(parsed,target,url,base){
  const found=matchManual(parsed,target);if(!found)return null;
  const tables=parsed.thermal.filter(table=>normal(table.platform)===normal(found.name));
  const materials=[...new Set(tables.flatMap(table=>table.rows.map(row=>row.material)))];
  const materialText=materials.length===1?materials[0]:null;
  const scope=`官方维修手册适用型号表：${found.name}，机器类型 ${found.machineTypes.join('/')}。${tables.length?'导热用料原文：'+tables.map(table=>table.scope+': '+table.rows.map(row=>row.area+'='+row.material).join(', ')).join('；')+'。未将区域字母自动映射为 CPU/GPU。':'未从相近型号继承硬件字段。'}`;
  const title=materialText?`联想官方维修手册 · 导热用料表：${materialText}`:'联想官方维修手册';
  const result={...base,fields:{},status:'enriched',sources:[{title:'联想官方维修手册',url,scope,evidenceLevel:'official_specification'}],resources:[{title,url:tables[0]?.page?url+'#page='+tables[0].page:url,kind:'manual',scope}]};
  const gpuType=scopedGraphicsType(tables);if(gpuType)result.fields.gpuType=gpuType;
  // Literal CPU/GPU area labels are safe; unlabelled a/b regions remain
  // in the linked table instead of being guessed from a picture.
  for(const role of ['CPU','GPU']){
    const values=tables.flatMap(table=>table.rows.filter(row=>row.area.toUpperCase()===role).map(row=>row.material));
    if(values.length&&tables.every(table=>table.rows.some(row=>row.area.toUpperCase()===role))&&new Set(values).size===1)result.fields[role==='CPU'?'cpuTim':'gpuTim']=values[0]+'（官方维修用料）';
  }
  if(result.fields.cpuTim||result.fields.gpuTim)result.sources.push({title:'联想官方导热用料表',url,scope,evidenceLevel:'official_repair_reference'});
  return result;
}
async function responseBytes(response,maximum){
  if(Number(response.headers.get('content-length'))>maximum){await response.body?.cancel();throw Error('oversized_response');}
  const reader=response.body?.getReader();if(!reader)throw Error('invalid_body');let total=0;const parts=[];
  try{while(true){const part=await reader.read();if(part.done)break;total+=part.value.length;if(total>maximum)throw Error('oversized_response');parts.push(part.value);}}catch(error){await reader.cancel().catch(()=>{});throw error;}
  const result=new Uint8Array(total);let offset=0;for(const part of parts){result.set(part,offset);offset+=part.length;}return result;
}
export function createLenovoRepairDocsEnricher({fetchImpl=globalThis.fetch,pdfTextImpl=extractPdfText,timeoutMs=4500,pdfTimeoutMs=12000,cacheTtlMs=6*60*60*1000,now=Date.now}={}){
  const cache=new Map();
  const recall=key=>{const item=cache.get(key);if(item&&item.expires>now())return item.value;cache.delete(key);return null;};
  function remember(key,value){if(cache.size>=64)cache.delete(cache.keys().next().value);cache.set(key,{value,expires:now()+cacheTtlMs});return value;}
  async function request(url,signal,maximum){
    let target=officialRepairUrl(url);if(!target)throw Error('untrusted_url');
    const duration=maximum>=20_000_000?Math.min(pdfTimeoutMs,18000):Math.min(timeoutMs,6000);
    const deadline=AbortSignal.timeout(Math.max(1,duration)),requestSignal=signal?AbortSignal.any([signal,deadline]):deadline;
    for(let redirects=0;redirects<=2;redirects++){
      const response=await fetchImpl(target,{redirect:'manual',signal:requestSignal,headers:{Accept:'text/html,application/javascript,application/pdf'}});
      if([301,302,303,307,308].includes(response.status)){const next=officialRepairUrl(response.headers.get('location'),target);await response.body?.cancel();if(!next||redirects===2)throw Error('untrusted_redirect');target=next;continue;}
      if(!response.ok){await response.body?.cancel();throw Error('official_source_unavailable');}
      return {url:target,bytes:await responseBytes(response,maximum)};
    }throw Error('redirect_limit');
  }
  async function article(url,signal){
    const cached=recall(url);if(cached)return cached;
    const response=await request(url,signal,1_000_000),html=new TextDecoder().decode(response.bytes);
    const id=/\/solutions\/(ht\d+)/i.exec(new URL(response.url).pathname)?.[1];if(!id)throw Error('invalid_article');
    const src=[...html.matchAll(/<script\b[^>]*src=["']([^"']+)["'][^>]*>/gi)].map(row=>officialRepairUrl(row[1],response.url))
      .find(value=>value&&new RegExp(`^/[a-z]{2}/[a-z-]{2,8}/api/v4/contents/cdn/${id}_\\d+\\.js$`,'i').test(new URL(value).pathname));
    if(!src)throw Error('article_body_missing');
    const body=await request(src,signal,2_000_000);return remember(url,parseRepairCdnBody(new TextDecoder().decode(body.bytes)));
  }
  async function manual(url,signal){
    const cached=recall(url);if(cached)return cached;
    const response=await request(url,signal,20_000_000);if(new TextDecoder().decode(response.bytes.subarray(0,5))!=='%PDF-')throw Error('invalid_pdf');
    const text=await pdfTextImpl(response.bytes,{signal,timeoutMs:6000,maxBytes:20_000_000,preservePageBreaks:true});return remember(url,parseRepairManual(text));
  }
  return async function enrich({brandId,device={},model={},signal,onPartial}={}){
    const base={providerVersion:PROVIDER_VERSION,fields:{},sources:[],resources:[]};
    if(brandId!=='lenovo')return {...base,status:'unsupported'};
    if(signal?.aborted)return {...base,status:'unavailable'};
    const target=identity(device,model);if(!target||!target.machineType&&!target.names.length)return {...base,status:'not_found'};
    let unavailable=false;
    try{
      // An already known official PDF avoids four directory/article requests.
      // Its body must still independently verify the exact public identity.
      for(const url of manualHints(model)){
        if(signal?.aborted)break;
        let parsed;try{parsed=await manual(url,signal);}catch{unavailable=true;continue;}
        const result=manualResult(parsed,target,url,base);if(!result)continue;
        try{onPartial?.(result);}catch{}return result;
      }
      if(signal?.aborted)return {...base,status:'unavailable'};
      const index=parseRepairIndex(await article(INDEX_URL,signal));
      const exact=index.filter(row=>target.machineType&&row.machineTypes.includes(target.machineType));
      const candidates=(exact.length?exact:index.filter(row=>target.families.includes(row.family))).slice(0,2);
      for(const candidate of candidates){
        if(signal?.aborted)break;
        let body;try{body=await article(candidate.url,signal);}catch{unavailable=true;continue;}
        const links=[...body.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)].flatMap(row=>{
          const url=officialRepairUrl(clean(row[1]),candidate.url);
          return url&&new URL(url).hostname==='download.lenovo.com'&&/\.pdf$/i.test(new URL(url).pathname)&&/Hardware Maintenance Manual|\bHMM\b/i.test(clean(row[2]))?[url]:[];
        }).slice(0,1);
        for(const url of links){
          let parsed;try{parsed=await manual(url,signal);}catch{unavailable=true;continue;}
          const result=manualResult(parsed,target,url,base);if(!result)continue;
          try{onPartial?.(result);}catch{}return result;
        }
      }
      return {...base,status:signal?.aborted||unavailable?'unavailable':'not_found'};
    }catch{return {...base,status:'unavailable'};}
  };
}
export const enrichLenovoRepairDocs=createLenovoRepairDocsEnricher();
