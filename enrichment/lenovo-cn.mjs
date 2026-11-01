// Public Lenovo China knowledge search. Only public model identities are used.
// Shared-guide facts require an exact applicability table and invariant counts.
import {extractPdfText} from './official-specs.mjs';
import {parseLenovoCnGuideText,PROVIDER_VERSION as GUIDE_VERSION} from './lenovo-cn-specs.mjs';
export const PROVIDER_VERSION = `lenovo-cn-knowledge-v2:${GUIDE_VERSION}`;
const ORIGIN = 'https://iknow.lenovo.com.cn';
const API = `${ORIGIN}/knowledgeapi/api/knowledge/`;
const PDF_HOSTS = new Set(['chinakb.lenovo.com.cn','download.lenovo.com']);
const MANUAL = /用户(?:指南|手册)|使用(?:指南|说明)|设置指南|维修手册|维护手册|硬件维护|\b(?:user|setup|service|maintenance)\s+(?:guide|manual)\b/i;

function plain(value) {
  return String(value ?? '').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,' ')
    .replace(/<[^>]*>/g,' ').replace(/&#(x[0-9a-f]+|\d+);/gi,(_,value)=>{
      const code=value[0].toLowerCase()==='x'?parseInt(value.slice(1),16):Number(value);
      return code>0&&code<=0x10ffff?String.fromCodePoint(code):' ';
    }).replace(/&(?:nbsp|amp|quot|apos|lt|gt);/gi,entity=>({'&nbsp;':' ','&amp;':'&','&quot;':'"','&apos;':"'",'&lt;':'<','&gt;':'>'}[entity.toLowerCase()]))
    .replace(/\s+/g,' ').trim();
}
function normalized(value) {
  return plain(value).normalize('NFKC').toLowerCase().replace(/^lenovo\s+/,'').replace(/[^a-z0-9+]/g,'');
}
function boundedText(value,maximum=180) { return typeof value==='string'&&value.trim()?value.trim().slice(0,maximum):null; }
function token(value,expected) {
  const escaped=expected.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  return new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`,'i').test(plain(value));
}
function mentionsName(value,name) {
  const tokens=plain(name).normalize('NFKC').replace(/^Lenovo\s+/i,'').match(/[A-Za-z0-9]+|\+/g)||[];
  if(tokens.join('').length<8) return false;
  const expression=tokens.map(part=>part.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('[\\s_—–-]*');
  return new RegExp(`(?<![A-Za-z0-9])${expression}(?![A-Za-z0-9+])`,'i').test(plain(value).normalize('NFKC'));
}
function identityFor(device={},model={}) {
  const code=boundedText(device.modelCode,100)?.replace(/-/g,'').toUpperCase()||'';
  const supplied=boundedText(device.machineType,20)?.toUpperCase()||'';
  const derived=/^[A-Z0-9]{4}$/.test(code)?code:/^[A-Z0-9]{7,12}$/.test(code)?code.slice(0,4):'';
  if(supplied&&(!/^[A-Z0-9]{4}$/.test(supplied)||derived&&supplied!==derived)) return null;
  const machineType=supplied||derived;
  const names=[device.displayName,model.displayName,model.modelCode].map(value=>boundedText(value,160))
    .filter(value=>value&&normalized(value).length>=8&&!/^[A-Z0-9_-]{4,15}$/i.test(value));
  return {machineType,names:[...new Map(names.map(value=>[normalized(value),value])).values()]};
}
function applicability(content) {
  const headings=[...String(content||'').matchAll(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/gi)];
  const selected=headings.findIndex(item=>/^(?:适用(?:主机型号|机型|型号|产品)|applicable\s+(?:models?|products?))\s*[:：]?$/i.test(plain(item[1])));
  if(selected<0) return '';
  const item=headings[selected],start=item.index+item[0].length,end=headings[selected+1]?.index;
  return plain(content.slice(start,end));
}
function articleIdentity(article,identity) {
  const scope=applicability(article.content);
  const keywords=Array.isArray(article.keyWords)?article.keyWords.filter(value=>typeof value==='string'):[];
  const machineType=identity.machineType;
  // Do not accept a machine type mentioned only in general prose, related links,
  // search snippets, comments, or a recommended article.
  if(machineType&&!keywords.some(value=>value.trim().toUpperCase()===machineType)&&!token(scope,machineType)) return null;
  const name=identity.names.find(expected=>keywords.some(value=>normalized(value)===normalized(expected))||mentionsName(scope,expected));
  if(!name) return null;
  return {name,scope};
}
export function officialChinaPdfUrl(value) {
  try {
    const url=new URL(plain(value));
    if(url.protocol==='http:'&&PDF_HOSTS.has(url.hostname))url.protocol='https:';
    if(url.protocol!=='https:'||url.port||url.username||url.password||!PDF_HOSTS.has(url.hostname)||
      [...url.searchParams.keys()].some(key=>/^(?:sn|serial|serialnumber|token|access_token|password|authorization)$/i.test(key)))return null;
    const actualPdf=/\.pdf$/i.test(url.pathname)||url.hostname==='chinakb.lenovo.com.cn'&&
      url.pathname==='/chinakb/prod-api/file/downloadFile'&&/\.pdf$/i.test(url.searchParams.get('key')||'');
    if(!actualPdf)return null;
    url.hash='';return url.href;
  }catch{return null;}
}
function pdfLinks(content) {
  return [...new Set([...String(content||'').matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)]
    .filter(match=>MANUAL.test(plain(match[2]))).map(match=>officialChinaPdfUrl(match[1])).filter(Boolean))];
}
async function bytes(response,maximum) {
  const declared=Number(response.headers.get('content-length'));
  if(Number.isFinite(declared)&&declared>maximum){await response.body?.cancel();throw Error('oversized_response');}
  const reader=response.body?.getReader();if(!reader)throw Error('invalid_body');
  const parts=[];let size=0;
  try {
    while(true){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>maximum)throw Error('oversized_response');parts.push(part.value);}
  }catch(error){await reader.cancel().catch(()=>{});throw error;}
  const result=new Uint8Array(size);let offset=0;for(const part of parts){result.set(part,offset);offset+=part.length;}return result;
}

export function createLenovoChinaEnricher({fetchImpl=globalThis.fetch,pdfTextImpl=extractPdfText,timeoutMs=2800,pdfTimeoutMs=12000,cacheTtlMs=30*60*1000,now=Date.now}={}) {
  const cache=new Map(),documents=new Map();
  function remember(map,key,value){if(map.size>=256)map.delete(map.keys().next().value);map.set(key,{value,expires:now()+cacheTtlMs});return value;}
  function recalled(map,key){const entry=map.get(key);if(entry&&entry.expires>now())return entry.value;map.delete(key);return null;}
  async function request(url,signal,maximum,kind) {
    const duration=kind==='pdf'?Math.max(1,Math.min(pdfTimeoutMs,18000)):Math.max(1,Math.min(timeoutMs,3500));
    const requestSignal=signal?AbortSignal.any([signal,AbortSignal.timeout(duration)]):AbortSignal.timeout(duration);
    let target=url;
    for(let redirects=0;redirects<=2;redirects++){
      const response=await fetchImpl(target,{signal:requestSignal,redirect:'manual',headers:{Accept:kind==='pdf'?'application/pdf':'application/json'}});
      if([301,302,303,307,308].includes(response.status)){
        const next=kind==='pdf'?officialChinaPdfUrl(new URL(response.headers.get('location')||'',target).href):null;
        await response.body?.cancel();if(!next||redirects===2)throw Error('untrusted_redirect');target=next;continue;
      }
      if(!response.ok){await response.body?.cancel();throw Error('official_source_unavailable');}
      const contentType=response.headers.get('content-type')||'';
      if(kind==='json'&&!/application\/json/i.test(contentType)){await response.body?.cancel();throw Error('invalid_content_type');}
      return {url:target,body:await bytes(response,maximum)};
    }
    throw Error('too_many_redirects');
  }
  async function json(url,signal){const hit=recalled(cache,url);if(hit)return hit;const result=await request(url,signal,1_000_000,'json');const data=JSON.parse(new TextDecoder().decode(result.body));if(data?.code!==200||!data.data||typeof data.data!=='object')throw Error('invalid_response');return remember(cache,url,data.data);}
  async function document(url,signal){
    const hit=recalled(documents,url);if(hit)return hit;
    const result=await request(url,signal,20_000_000,'pdf');
    if(new TextDecoder().decode(result.body.subarray(0,5))!=='%PDF-')throw Error('invalid_pdf');
    const text=await pdfTextImpl(result.body,{signal,timeoutMs:6000,maxBytes:20_000_000});
    if(typeof text!=='string'||text.length>2_000_000)throw Error('invalid_pdf_text');
    if(documents.size>=16)documents.delete(documents.keys().next().value);
    return remember(documents,url,{url:result.url,text});
  }
  return async function enrich({brandId,device={},model={},signal,onPartial}={}) {
    const base={providerVersion:PROVIDER_VERSION,fields:{},sources:[],resources:[]};
    if(brandId!=='lenovo')return {...base,status:'unsupported'};
    const identity=identityFor(device,model);
    if(!identity||!identity.names.length)return {...base,status:'not_found'};
    const queries=[...new Set([identity.machineType,identity.names[0]].filter(Boolean))].slice(0,2);
    let unavailable=false;
    const searches=await Promise.all(queries.map(async keyWord=>{
      const url=new URL(API+'searchknowledgeList');url.searchParams.set('keyWord',keyWord);url.searchParams.set('pageSize','10');url.searchParams.set('pageNum','1');
      try {const result=await json(url.href,signal);return Array.isArray(result.knowledgeDTO)?result.knowledgeDTO:[];}catch{unavailable=true;return [];}
    }));
    const candidates=[...new Map(searches.flat().filter(row=>row&&/^[A-Za-z0-9_-]{1,60}$/.test(row.knowledgeNo||'')&&MANUAL.test(row.title||'')&&
      (identity.machineType&&token(`${row.title||''} ${row.digest||''}`,identity.machineType)||identity.names.some(name=>mentionsName(row.title||'',name))))
      .map(row=>[row.knowledgeNo,row])).values()]
      .sort((a,b)=>Number(/设置|setup/i.test(a.title))-Number(/设置|setup/i.test(b.title))).slice(0,2);
    const articles=await Promise.all(candidates.map(async candidate=>{
      const url=new URL(API+'knowledgeDetails');url.searchParams.set('knowledgeNo',candidate.knowledgeNo);url.searchParams.set('keyWord','');url.searchParams.set('keyWordId','');
      try {const article=await json(url.href,signal);if(article.knowledgeNo!==candidate.knowledgeNo||!MANUAL.test(article.title||'')||typeof article.content!=='string')return null;
        const match=articleIdentity(article,identity);return match?{article,match}:null;}catch{unavailable=true;return null;}
    }));
    const selected=articles.find(Boolean);
    if(!selected)return {...base,status:unavailable?'unavailable':'not_found'};
    const {article,match}=selected;
    const sourceUrl=`${ORIGIN}/detail/${encodeURIComponent(article.knowledgeNo)}`;
    const scope=`联想中国官方文章的适用型号明确包含 ${match.name}${identity.machineType?'（机器类型 '+identity.machineType+'）':''}。共享指南的规格仍需核对 PDF 适用型号表和配置条件。`;
    const title=/维修|维护|硬件维护|\b(?:service|maintenance)\b/i.test(article.title)?'联想官方维修手册':/设置|setup/i.test(article.title)?'联想官方设置指南':'联想官方用户指南';
    const result={...base,status:'enriched',sources:[{title:'联想中国官方知识库',url:sourceUrl,scope,evidenceLevel:'official_specification'}],
      resources:[{title:title+'入口',url:sourceUrl,kind:'manual',scope}]};
    // Keep the verified article if the PDF download outlasts the caller's budget.
    try { onPartial?.(result); } catch {}
    const pdf=pdfLinks(article.content)[0];
    if(pdf)try {
      const doc=await document(pdf,signal);
      result.resources=[{title,url:doc.url,kind:'manual',scope}];
      const parsed=parseLenovoCnGuideText(doc.text,{machineType:identity.machineType,displayName:match.name,modelCode:device.modelCode});
      if(parsed.scope&&Object.keys(parsed.fields).length){
        result.fields=parsed.fields;
        const evidence=parsed.scope+' 规格表：'+JSON.stringify(parsed.sections);
        result.sources.push({title:'联想官方指南规格表',url:doc.url,scope:evidence.slice(0,1000),evidenceLevel:'official_specification'});
        result.resources=[{title:title+'与规格表',url:doc.url,kind:'specification',scope:parsed.scope},
          {title:title+'入口',url:sourceUrl,kind:'manual',scope}];
      }
    }catch{result.status='unavailable';/* Retain the verified article and retry a transient PDF failure. */}
    return result;
  };
}

export const enrichLenovoChina=createLenovoChinaEnricher();
export const createLenovoCnEnricher=createLenovoChinaEnricher;
export const enrichLenovoCn=enrichLenovoChina;
