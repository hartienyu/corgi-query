import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {parseThermalMatrix} from './lenovo-thermal.mjs';
import {parseLenovoProductResolver} from './official-manuals.mjs';

export const PROVIDER_VERSION = 'official-specs-v3';
const TREE = 'https://psref.lenovo.com/api/ph/ProductCategoryTree';
const MATRIX = 'https://seservice.lenovo.com/static_file/tape/tape.html';
const HOSTS = {
  lenovo:['psref.lenovo.com','psrefstuff.lenovo.com','download.lenovo.com','support.lenovo.com','pcsupport.lenovo.com','seservice.lenovo.com'],
  hp:['support.hp.com','h10032.www1.hp.com','www8.hp.com','www.hp.com'],
  dell:['www.dell.com','dl.dell.com','downloads.dell.com'],
  asus:['www.asus.com','dlcdnets.asus.com','dlcdnwebimgs.asus.com','rog.asus.com'],
  acer:['www.acer.com','global-download.acer.com'],
  msi:['www.msi.com','download.msi.com','storage-asset.msi.com']
};
const execute = promisify(execFile);
const normal = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g,'');
const text = value => typeof value === 'string' ? value.replace(/\s+/g,' ').trim() : '';
const numbers = {no:0,zero:0,one:1,single:1,two:2,three:3,four:4,eight:8};
const number = value => /^\d+$/.test(value) ? Number(value) : numbers[String(value).toLowerCase()];
const COUNT = '(?:[0-9]{1,2}|one|single|two|three|four|eight)';

function plain(value, lines = false) {
  let source=String(value || '').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,' ');
  if(lines) source=source.replace(/<br\s*\/?\s*>|<\/(?:p|tr|h[1-6]|div)>/gi,'\n');
  source=source.replace(/<[^>]*>/g,' ').replace(/&#(x[0-9a-f]+|\d+);/gi,(_,value)=>{
    const code=value[0].toLowerCase()==='x'?parseInt(value.slice(1),16):Number(value);
    return code>0&&code<=0x10ffff?String.fromCodePoint(code):' ';
  }).replace(/&(?:nbsp|amp|lt|gt|quot|apos|reg|trade);/gi,entity=>({'&nbsp;':' ','&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'",'&reg;':'','&trade;':''}[entity.toLowerCase()]));
  return lines ? source.split(/\r?\n/).map(line=>line.replace(/\s+/g,' ').trim()).filter(Boolean).join('\n') : text(source);
}

function conditional(value) {
  return /\b(?:depending|selected models?|some models?|optional|varies|either|alternatively|one or two|one\/two)\b|根据配置|视配置|二选一|互斥/i.test(value);
}

function memoryCount(value) {
  if(!value||conditional(value)) return null;
  if(/\bno (?:memory )?slots?\b/i.test(value)&&/soldered|onboard|on-board/i.test(value)) return 0;
  const pattern=new RegExp(`\\b(${COUNT})\\s*(?:[x×]\\s*)?(?:DDR[3456]X?\\s+)?(?:SO[- ]?DIMM|DIMM|LPCAMM2?|CAMM2?|memory module)\\s+(?:memory\\s+)?(?:slots?|sockets?)\\b`,'gi');
  const counts=[...value.matchAll(pattern)].map(match=>number(match[1]));
  if(!counts.length) {
    const reverse=new RegExp(`\\b(?:SO[- ]?DIMM|DIMM|LPCAMM2?|CAMM2?)\\s+(?:slots?|sockets?)\\s*[:：x×]\\s*(${COUNT})\\b`,'gi');
    counts.push(...[...value.matchAll(reverse)].map(match=>number(match[1])));
  }
  return counts.length&&counts.every(count=>count===counts[0]&&count>=0&&count<=16)?counts[0]:null;
}

function storageCount(value) {
  if(!value||conditional(value)||/\b(?:WWAN|WLAN|wireless)\b/i.test(value)) return null;
  // Count SSD sockets independently of a separately labelled 2.5-inch HDD bay.
  // Repeated battery/layout variants establish a total only when each explicit
  // branch gives the same M.2 socket count.
  const variants=value.split(/\bModels?\s+(?:with|without)\s+/i);
  if(variants.length>1) {
    if(variants[0].trim()) return null;
    const counts=variants.slice(1).map(branch=>{
      const colon=branch.indexOf(':');
      return colon<0?null:storageCount(branch.slice(colon+1));
    });
    return counts.length&&counts[0]!==null&&counts.every(count=>count===counts[0])?counts[0]:null;
  }
  if(/\bor\b/i.test(value)) return null;
  const bullets=value.split(/[•\n]/).map(part=>part.trim()).filter(Boolean);
  if(bullets.length>1) {
    const summary=new RegExp(`^(${COUNT})\\s+M\\.2\\s+slots?[:.]?$`,'i').exec(bullets[0]);
    if(summary) {
      const detailCount=storageCount(bullets.slice(1).join(' '));
      return detailCount===number(summary[1])?detailCount:null;
    }
  }
  if(bullets.length>1&&/\bHDD\b|2\.5\s*(?:inch|in\b|["”])/i.test(value)) {
    // An introductory drive summary can repeat the following socket bullets.
    // Use the labelled socket breakdown once; never add the summary to it.
    if(bullets.slice(1).some(part=>/\bM\.2\b.*\bslots?\b/i.test(part))) value=bullets.slice(1).join(' ');
  }
  const total=new RegExp(`^\\s*(${COUNT})\\s+M\\.2\\b[^;\\n]*?\\bslots?\\b`,'i').exec(value);
  // A leading total governs the following per-slot breakdown.
  if(total) {
    const count=number(total[1]);
    const more=new RegExp(`\\b${COUNT}\\s+(?:[x×]\\s*)?M\\.2\\b`,'gi');
    if(count>1||[...value.matchAll(more)].length===1) return count>=1&&count<=8?count:null;
  }
  const parts=[...value.matchAll(new RegExp(`\\b(${COUNT})\\s*(?:[x×]\\s*)?M\\.2\\b(?:(?!\\b${COUNT}\\s+M\\.2).){0,100}?\\bslots?\\b`,'gi'))];
  if(!parts.length) return null;
  const count=parts.reduce((sum,match)=>sum+number(match[1]),0);
  return count>=1&&count<=8?count:null;
}

function sizes(value) {
  return [...new Set([...String(value||'').matchAll(/\bM\.2\s+((?:22\d{2})(?:\s*[/,]\s*22\d{2})*)/gi)].flatMap(match=>match[1].match(/22\d{2}/g)||[]))];
}

function explicitGraphicsType(value) {
  const label=text(value).replace(/\s*\[\d+(?:[,\s]+\d+)*\]|\*+$/g,'').trim();
  if(/^(?:integrated(?: graphics| GPU)?|集成显卡|核芯显卡)$/i.test(label)) return 'integrated';
  if(/^(?:discrete(?: graphics| GPU)?|独立显卡)$/i.test(label)) return 'discrete';
  return null;
}

function unanimousGraphicsType(values) {
  const types=values.map(explicitGraphicsType);
  return types.length&&types[0]&&types.every(type=>type===types[0])?types[0]:null;
}

function graphicsTableTypes(html) {
  const values=[];
  for(const table of String(html||'').matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    const rows=[...table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(row=>
      [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(cell=>plain(cell[1])));
    const header=rows.findIndex(row=>row.some(cell=>/^Graphics(?: Model)?$/i.test(cell))&&row.some(cell=>/^(?:Graphics )?Type$/i.test(cell)));
    if(header<0) continue;
    const column=rows[header].findIndex(cell=>/^(?:Graphics )?Type$/i.test(cell));
    // Read only the labelled Type cells. A GPU name or a note elsewhere in the
    // section cannot establish the type; an unknown option blocks consensus.
    values.push(...rows.slice(header+1).filter(row=>row.length).map(row=>row[column]||''));
  }
  return values;
}

function graphicsTextTypes(content) {
  const lines=String(content||'').split(/\r?\n/);
  const stop=/^(?:Notes?|Memory(?: Slots?| Type|,? standard| Support| Max| soldered)?|Max Memory|Storage(?: Slots?| Type| Support| options)?|Hard Drive|Removable Storage|Optical|Processor|Chipset|Camera|Audio|Display|Monitor Support|Dimensions|Power|Ports|Connectivity|Battery|Security|Operating System|Certifications|Design)\s*[:：]?$/i;
  const isStop=line=>stop.test(line)||/^Notes?\s*[:：]/i.test(line);
  const values=[];
  let inGraphics=false,inNotes=false;
  for(let index=0;index<lines.length;index++) {
    const line=text(lines[index]).replace(/\[\d+(?:[,\s]+\d+)*\]|\*+$/g,'').trim();
    if(/^Graphics\s*[:：]?$/i.test(line)) {inGraphics=true;inNotes=false;continue;}
    if(isStop(line)) {inGraphics=false;inNotes=/^Notes?/i.test(line);continue;}
    const label=/^Graphics Type\s*[:：]\s*(.+)$/i.exec(line);
    if(!inNotes&&label) {values.push(label[1]);continue;}
    if(!inNotes&&/^Graphics Type\s*[:：]?$/i.test(line)) {
      values.push(text(lines[index+1]));index++;continue;
    }
    if(!inGraphics) continue;
    const columns=lines[index].trim().split(/\s{2,}/).map(text);
    const typeColumn=columns.findIndex(cell=>/^(?:Graphics )?Type$/i.test(cell));
    if(typeColumn<0||!columns.some(cell=>/^Graphics(?: Model)?$/i.test(cell))) continue;
    for(index++;index<lines.length;index++) {
      const rowText=text(lines[index]);
      if(!rowText) continue;
      if(isStop(rowText)) {index--;break;}
      const cells=lines[index].trim().split(/\s{2,}/).map(text);
      if(/\bReference$|\s-\s+[A-Za-z]+\s+\d{1,2}\s+\d{4}\s+\d+\s+of\s+\d+$/i.test(rowText)) continue;
      values.push(cells[typeColumn]||'');
    }
  }
  return values;
}

function fieldsFromSections(sections) {
  const fields={};
  const gpuType=unanimousGraphicsType(sections.graphicsTypes||[]);
  if(gpuType) fields.gpuType=gpuType;
  const memorySlots=memoryCount(sections.memorySlots);
  if(memorySlots!==null) fields.memorySlotsTotal=memorySlots;
  if(sections.memoryType&&!conditional(sections.memoryType)) {
    let type=sections.memoryType.replace(/\s*\[\d+\]/g,'');
    if(/SO[- ]?DIMM/i.test(sections.memorySlots)&&!/SO[- ]?DIMM/i.test(type)) type+=' SO-DIMM';
    if(/LPCAMM2/i.test(sections.memorySlots)&&!/LPCAMM2/i.test(type)) type+=' LPCAMM2';
    if(/soldered|onboard|on-board/i.test(sections.memorySlots)) type+='（含板载内存）';
    if(type.length<=180) fields.memoryType=type;
  }
  const count=storageCount(sections.storageSlots);
  if(count!==null) fields.ssdSlotsTotal=count;
  if(sections.storageSlots||sections.storageType) {
    let description=(sections.storageSlots||sections.storageType).replace(/[;；]/g,'，');
    if(count!==null) {
      const positions=[...sections.storageSlots.matchAll(new RegExp(`\\b(${COUNT})\\s*(?:[x×]\\s*)?M\\.2\\s+((?:22\\d{2})(?:\\s*[/,]\\s*22\\d{2})*)([^;\\n•]*?)\\s+slots?\\b`,'gi'))];
      if(positions.length&&positions.reduce((sum,item)=>sum+number(item[1]),0)===count) {
        description=positions.map(item=>`M.2 ${item[2]}${item[3].trim()?' '+item[3].trim():''}${positions.length>1?' ×'+number(item[1]):''}`).join(' / ');
      }
    }
    const slotSizes=sizes(sections.storageSlots), supportedSizes=sizes(sections.storageSupport);
    const extra=supportedSizes.filter(size=>!slotSizes.includes(size));
    if(!/PCIe/i.test(description)) {
      const interfaces=[...new Set(sections.storageType.match(/PCIe\s*(?:NVMe[,，]?\s*)?(?:[3456]\.0\s*x\s*[1248])?/gi)||[])];
      if(interfaces.length) description+='，'+interfaces.join(' / ');
    }
    if(extra.length) description+=`，支持SSD ${[...new Set([...slotSizes,...supportedSizes])].join('/')}`;
    // Long or conditional text must not be cut in a way that drops a qualifier.
    if(description.length<=240) fields.ssdType=description;
  }
  return fields;
}

export function parsePsrefSpecificationHtml(html) {
  if(typeof html!=='string') throw new Error('invalid_specification');
  const title=plain(/<div\b[^>]*class=["'][^"']*\btitleProductName\b[^"']*["'][^>]*>([\s\S]*?)(?:<span\b|<\/div>)/i.exec(html)?.[1]);
  if(!title) throw new Error('invalid_specification');
  const sectionHtml=key=>new RegExp(`id=["']l3_${key}["'][\\s\\S]*?<\\/h3>\\s*<div\\b[^>]*class=["'][^"']*\\bdivFeatureValue\\b[^"']*["'][^>]*>([\\s\\S]*?)<\\/div>`,'i').exec(html)?.[1]||'';
  const section=key=>plain(sectionHtml(key));
  const graphicsTypes=graphicsTableTypes(sectionHtml('Graphics'));
  const labelledType=section('GraphicsType');if(labelledType) graphicsTypes.push(labelledType);
  const sections={memorySlots:section('MemorySlots'),memoryType:section('MemoryType'),storageSlots:section('StorageSlot'),storageSupport:section('StorageSupport'),storageType:section('StorageType'),graphicsTypes};
  return {title,sections,fields:fieldsFromSections(sections)};
}

function plainSection(content, heading) {
  const lines=content.split(/\r?\n/).map(line=>text(line).replace(/\[\d+(?:[,\s]+\d+)*\]|\*+$/g,'').trim()).filter(Boolean);
  const index=lines.findIndex(line=>heading.test(line));
  if(index<0) return '';
  const stop=/^(?:Notes?|Memory(?: Slots?| Type|,? standard| Support| Max| soldered)?|Max Memory|Storage(?: Slots?| Type| Support| options)?|Hard [Dd]rive|Removable Storage|Optical|Graphics|Processor|Chipset|Camera|Audio|Display|Dimensions|Power|Ports|Connectivity|Battery|Security|Operating System|Certifications|Design)\s*[:：]?$/i;
  const collected=[];
  for(const line of lines.slice(index+1,index+18)) {
    if(stop.test(line)) break;
    if (/\bReference$|\s-\s+[A-Za-z]+\s+\d{1,2}\s+\d{4}\s+\d+\s+of\s+\d+$/i.test(line)) continue;
    collected.push(line);
  }
  return collected.join(' ');
}

export function parseOfficialSpecsText(content) {
  if(typeof content!=='string'||content.length>2_000_000) throw new Error('invalid_specification');
  const cleaned=content.replace(/\u0000|[®™]/g,'');
  const sections={
    memorySlots:plainSection(cleaned,/^Memory Slots?\s*[:：]?$/i),
    memoryType:plainSection(cleaned,/^Memory Type\s*[:：]?$/i),
    storageSlots:plainSection(cleaned,/^Storage Slots?\s*[:：]?$/i),
    storageSupport:plainSection(cleaned,/^Storage Support\s*[:：]?$/i),
    storageType:plainSection(cleaned,/^Storage Type\s*[:：]?$/i),
    graphicsTypes:graphicsTextTypes(cleaned)
  };
  if(!sections.memorySlots) {
    const memory=plainSection(cleaned,/^Memory(?:,? standard)?\s*[:：]?$/i);
    const explicit=/(?:\b(?:[1248]|one|two|four|eight)\s+(?:customer[- ]accessible\s+|accessible\/upgradeable\s+)?(?:SO[- ]?DIMM|DIMM|memory module)\s+(?:slots?|sockets?)\b|soldered[^.\n]{0,80}\bno slots\b)/i.exec(memory);
    if(explicit) sections.memorySlots=explicit[0];
    const type=/\b(?:LPDDR[3456]X?|DDR[3456])[- ]\d{3,5}\b/i.exec(memory)?.[0];
    if(type) sections.memoryType=type;
  }
  return {sections,fields:fieldsFromSections(sections)};
}

export async function extractPdfText(bytes,{signal,timeoutMs=6000,maxBytes=8_000_000,preservePageBreaks=false}={}) {
  const maximum=Math.max(1,Math.min(maxBytes,20_000_000));
  if(!(bytes instanceof Uint8Array)||bytes.length>maximum||Buffer.from(bytes.subarray(0,5)).toString()!=='%PDF-') throw new Error('invalid_pdf');
  if(signal?.aborted) throw new Error('aborted');
  const parent=path.resolve(tmpdir());
  const directory=await mkdtemp(path.join(parent,'corgi-spec-pdf-'));
  try {
    const file=path.join(directory,'source.pdf');
    await writeFile(file,bytes,{mode:0o600});
    const {stdout}=await execute(process.env.PDFTOTEXT_BIN||'pdftotext',['-layout','-enc','UTF-8',...(preservePageBreaks?[]:['-nopgbrk']),file,'-'],{timeout:Math.max(1,Math.min(timeoutMs,8000)),maxBuffer:2_000_000,encoding:'utf8',signal,windowsHide:true});
    return stdout;
  } finally {
    const resolved=path.resolve(directory);
    if(path.dirname(resolved)===parent&&path.basename(resolved).startsWith('corgi-spec-pdf-')) await rm(resolved,{recursive:true,force:true});
  }
}

export function officialSpecificationUrl(value,brandId) {
  try {
    const url=new URL(value);
    if(url.protocol!=='https:'||url.port||url.username||url.password||!HOSTS[brandId]?.includes(url.hostname.toLowerCase())) return null;
    if([...url.searchParams.keys()].some(key=>/^(?:sn|serial|serialnumber|token|access_token|password|key|api_key)$/i.test(key))) return null;
    url.hash='';return url.href;
  } catch { return null; }
}

async function bodyBytes(response,maximum) {
  const reader=response.body?.getReader();if(!reader) throw new Error('invalid_response');
  const parts=[];let total=0;
  while(true) {
    const {done,value}=await reader.read();if(done) break;
    total+=value.byteLength;if(total>maximum) {await reader.cancel();throw new Error('oversized_response');}
    parts.push(value);
  }
  const bytes=new Uint8Array(total);let offset=0;for(const part of parts){bytes.set(part,offset);offset+=part.length;}return bytes;
}

function platformRows(value) {
  if(value?.code!==1||!Array.isArray(value?.data?.ProductClassificationList)) throw new Error('invalid_platform_index');
  return value.data.ProductClassificationList.filter(item=>item.ClassificationName==='Laptops').flatMap(category=>
    (category.ProductLineList||[]).flatMap(line=>(line.ProductSeriesList||[]).flatMap(series=>(series.ProductList||[]).flatMap(product=>
      typeof product.ProductName==='string'&&/^[A-Za-z0-9_]+$/.test(product.ProductKey||'')&&/^[A-Za-z0-9_]+$/.test(line.ProductLine||'')?
        [{name:text(product.ProductName),key:product.ProductKey,line:line.ProductLine,id:String(product.ProductID)}]:[]))));
}

function identities(device,model) {
  return [...new Set([model?.manufacturerProductKey,model?.modelCode,model?.displayName,device?.displayName,device?.modelCode].map(value=>text(value).replace(/_/g,' ')).filter(value=>normal(value).length>=7&&!/^[A-Z0-9]{7,15}$/i.test(value)))];
}

function identityMatches(content,expected) {
  const header=content.slice(0,15000).normalize('NFKC');
  return expected.some(name=>{
    const tokens=name.match(/[A-Za-z0-9]+/g)||[];
    if(normal(name).length<7||!tokens.length) return false;
    const expression=tokens.join('[\\W_]*');
    return new RegExp(`(?<![A-Za-z0-9])${expression}(?![A-Za-z0-9])`,'i').test(header);
  });
}

function specificationHints(model,brandId) {
  return [...(model?.resources||[]),...(model?.sources||[])].flatMap(item=>{
    if(!item||typeof item!=='object'||!(item.kind==='specification'||/PSREF|规格|\bspecifications?\b/i.test(item.title||''))) return [];
    const url=officialSpecificationUrl(item.url,brandId);
    return url&&(/\.(?:pdf|html?)$/i.test(new URL(url).pathname)||brandId==='hp'&&/\/document\//i.test(new URL(url).pathname))?[url]:[];
  });
}

export function createOfficialSpecsEnricher({fetchImpl=globalThis.fetch,pdfTextImpl=extractPdfText,timeoutMs=3500,
  maxResponseBytes=8_000_000,cacheTtlMs=6*60*60*1000,now=Date.now}={}) {
  let tree=null,treeExpires=0,treePending=null,matrix=null,matrixExpires=0,matrixPending=null;
  const documents=new Map();
  async function request(url,brandId,signal,maximum=maxResponseBytes) {
    let target=officialSpecificationUrl(url,brandId);if(!target) throw new Error('untrusted_source');
    const deadline=AbortSignal.timeout(Math.max(1,Math.min(timeoutMs,6000)));
    const requestSignal=signal?AbortSignal.any([signal,deadline]):deadline;
    for(let redirects=0;redirects<=2;redirects++) {
      const response=await fetchImpl(target,{redirect:'manual',signal:requestSignal,headers:{Accept:'application/json, text/html, application/pdf'}});
      if([301,302,303,307,308].includes(response.status)) {
        const next=officialSpecificationUrl(new URL(response.headers.get('location')||'',target).href,brandId);
        if(!next||redirects===2) throw new Error('untrusted_redirect');target=next;continue;
      }
      if(!response.ok) { await response.body?.cancel(); const error=new Error('official_source_unavailable');error.status=response.status;throw error; }
      const contentType=response.headers.get('content-type')||'';
      if(!/application\/(?:json|pdf|octet-stream)|text\/html/i.test(contentType)) throw new Error('unexpected_content_type');
      return {url:target,contentType,bytes:await bodyBytes(response,Math.min(maximum,maxResponseBytes))};
    }
    throw new Error('too_many_redirects');
  }
  async function productTree() {
    if(tree&&now()<treeExpires) return tree;
    if(!treePending) treePending=(async()=>{
      const result=await request(TREE,'lenovo',null,6_000_000);
      tree=platformRows(JSON.parse(new TextDecoder().decode(result.bytes)));treeExpires=now()+cacheTtlMs;return tree;
    })().finally(()=>{treePending=null;});
    return treePending;
  }
  async function thermalNames(type) {
    if(!matrix||now()>=matrixExpires) {
      if(!matrixPending) matrixPending=(async()=>{
        const result=await request(MATRIX,'lenovo',null,1_500_000);
        matrix=parseThermalMatrix(new TextDecoder().decode(result.bytes));matrixExpires=now()+cacheTtlMs;
      })().finally(()=>{matrixPending=null;});
      await matrixPending;
    }
    return [...new Set(matrix.filter(row=>row.machineTypes.includes(type)).map(row=>row.name))];
  }
  async function discoverLenovo(device,model,signal) {
    if(signal?.aborted) throw new Error('aborted');
    const keys=[model?.manufacturerProductKey,model?.modelCode].filter(value=>typeof value==='string'&&value.includes('_')&&/^[A-Za-z0-9_]+$/.test(value));
    for(const source of [...(model?.resources||[]),...(model?.sources||[])]) {
      const url=officialSpecificationUrl(source?.url,'lenovo');if(!url) continue;
      const found=/\/product\/(?:[^/]+\/)?([A-Za-z0-9_]+)\/?$/i.exec(new URL(url).pathname)?.[1];if(found) keys.push(found);
    }
    const rows=await productTree();
    let candidates=rows.filter(row=>keys.some(key=>key.toLowerCase()===row.key.toLowerCase()));
    let resolverUrl=null;
    if(!candidates.length) {
      const names=identities(device,model).map(normal);
      candidates=rows.filter(row=>names.includes(normal(row.name)));
    }
    if(!candidates.length) {
      const code=text(device?.modelCode).toUpperCase(), supplied=text(device?.machineType).toUpperCase();
      const derived=/^(?:[A-Z0-9]{4}|[A-Z0-9]{7,12})$/.test(code)?code.slice(0,4):'';
      if(supplied&&derived&&supplied!==derived) return null;
      const type=supplied||derived;
      if(/^[A-Z0-9]{4}$/.test(type)) {
        try {
          const names=(await thermalNames(type)).map(normal);
          candidates=rows.filter(row=>names.includes(normal(row.name)));
        } catch {}
        if(!candidates.length) {
          const resolver=new URL('https://pcsupport.lenovo.com/us/en/api/v4/mse/getproducts');
          resolver.searchParams.set('productId',type);
          const response=await request(resolver.href,'lenovo',signal,1_000_000);
          const product=parseLenovoProductResolver(JSON.parse(new TextDecoder().decode(response.bytes)),{machineType:type,names:identities(device,model).map(normal)});
          if(product) {
            const names=[normal(product.id.split('/')[2]),normal(product.name.replace(/\s*-\s*Type\s+[A-Z0-9]{4}\s*$/i,''))];
            candidates=rows.filter(row=>names.includes(normal(row.name))||names.includes(normal(row.key)));
            resolverUrl=response.url;
          }
        }
      }
    }
    const unique=[...new Map(candidates.map(row=>[row.id,row])).values()];
    if(unique.length!==1||signal?.aborted) return null;
    const product=unique[0];
    return {...product,resolverUrl,url:`https://psref.lenovo.com/syspool/Sys/PDF/${product.line}/${product.key}/${product.key}_Spec.html`,productUrl:`https://psref.lenovo.com/product/${product.key}`};
  }
  async function document(url,brandId,expected,signal) {
    const cached=documents.get(url);
    if(cached&&cached.expires>now()&&cached.expected.some(name=>expected.includes(name))) return cached.value;
    const response=await request(url,brandId,signal);
    let result,body;
    if(/application\/pdf/i.test(response.contentType)||Buffer.from(response.bytes.subarray(0,5)).toString()==='%PDF-') {
      body=await pdfTextImpl(response.bytes,{signal,timeoutMs:6000});
      if(!identityMatches(body,expected)) return null;
      result=parseOfficialSpecsText(body);
    } else {
      body=new TextDecoder().decode(response.bytes);
      if(brandId==='lenovo'&&/_Spec\.html?$/i.test(new URL(response.url).pathname)) {
        result=parsePsrefSpecificationHtml(body);
        if(!expected.some(name=>normal(name)===normal(result.title))) return null;
      } else {
        const readable=plain(body,true);
        if(!identityMatches(readable,expected)) return null;
        result=parseOfficialSpecsText(readable);
      }
    }
    const scope=`官方规格明确字段：Memory Slots=${result.sections.memorySlots||'未提供'}；Memory Type=${result.sections.memoryType||'未提供'}；Storage Slot=${result.sections.storageSlots||'未提供'}；Storage Support=${result.sections.storageSupport||'未提供'}；Graphics Type=${result.sections.graphicsTypes?.join(' / ')||'未提供'}。连接位数量只取明确插槽字段，不由已装条数、硬盘数或最大容量推算；显卡类型只取明确类型字段，平台选项不一致时不作判断。`.slice(0,950);
    const source={title:'官方内存与存储规格',url:response.url,scope,evidenceLevel:'official_specification'};
    const value={fields:result.fields,sources:[source],resources:[{title:'官方内存与存储规格',url:response.url,kind:'specification',scope}]};
    documents.set(url,{value,expected:[...expected],expires:now()+cacheTtlMs});
    if(documents.size>32) documents.delete(documents.keys().next().value);
    return value;
  }
  return async function enrich({brandId,device={},model={},signal}={}) {
    const base={providerVersion:PROVIDER_VERSION};
    if(!HOSTS[brandId]) return {...base,status:'unsupported',fields:{},sources:[],resources:[]};
    if(signal?.aborted) return {...base,status:'unavailable',fields:{},sources:[],resources:[]};
    if(brandId==='lenovo') {
      const code=text(device.modelCode).toUpperCase(),type=text(device.machineType).toUpperCase();
      const derived=/^[A-Z0-9]{7,12}$/.test(code)?code.slice(0,4):'';
      if(type&&!/^[A-Z0-9]{4}$/.test(type)||type&&derived&&type!==derived||type&&Array.isArray(model.machineTypes)&&model.machineTypes.length&&!model.machineTypes.map(value=>String(value).toUpperCase()).includes(type)) {
        return {...base,status:'not_found',fields:{},sources:[],resources:[]};
      }
    }
    let unavailable=false,platform=null;
    const hints=specificationHints(model,brandId);
    if(brandId==='lenovo') {
      try {platform=await discoverLenovo(device,model,signal);} catch {unavailable=true;}
      if(platform) hints.unshift(platform.url);
    }
    const expected=identities(device,model);if(platform) expected.push(platform.name,platform.key.replace(/_/g,' '));
    const output={fields:{},sources:[],resources:[]};
    for(const url of [...new Set(hints)].slice(0,3)) {
      if(signal?.aborted) return {...base,status:'unavailable',...output};
      try {
        let found;
        try { found=await document(url,brandId,expected,signal); }
        catch (error) {
          // Some official PSREF entries publish only PDF, with no HTML edition.
          // A denied source is not retried through a different format.
          if (error.status!==404 || brandId!=='lenovo' || !/_Spec\.html?$/i.test(new URL(url).pathname)) throw error;
          found=await document(url.replace(/_Spec\.html?$/i,'_Spec.PDF'),brandId,expected,signal);
        }
        if(!found) continue;
        for(const [key,value] of Object.entries(found.fields)) if(output.fields[key]===undefined) output.fields[key]=value;
        output.sources.push(...found.sources);output.resources.push(...found.resources);
        if(['memorySlotsTotal','memoryType','ssdSlotsTotal','ssdType'].every(key=>output.fields[key]!==undefined)) break;
      } catch {unavailable=true;}
    }
    if(platform&&output.resources.length) {
      output.resources.push({title:'联想官方规格页',url:platform.productUrl,kind:'product',scope:'由官方平台索引与规格正文名称一致性核验。'});
      if(platform.resolverUrl) output.sources.push({title:'联想官方机器类型目录',url:platform.resolverUrl,scope:'官方机器类型目录、PSREF 平台索引与规格正文三者一致后匹配；不按相近营销名称继承规格。',evidenceLevel:'official_specification'});
    }
    return {...base,status:output.resources.length?'enriched':unavailable?'unavailable':'not_found',...output};
  };
}

export const enrichOfficialSpecs=createOfficialSpecsEnricher();
