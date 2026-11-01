// Explicit specification tables in public Chinese Lenovo guides. This module
// does not infer hardware from installed capacities, replacement instructions,
// diagrams, a marketing name, or a shared guide's alternative configurations.
export const PROVIDER_VERSION='lenovo-cn-guide-specs-v1';

const normalize=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/^lenovo\s+/,'').replace(/[^a-z0-9+]/g,'');
const clean=value=>String(value||'').normalize('NFKC').replace(/\u0000/g,'').replace(/[®™]/g,'');
const noConditional=value=>!/(?:\b(?:or|optional|depending|selected|some|either|varies)\b|或|视|可选|部分|仅限|根据|取决于|依配置)/i.test(value);

function identity(options={}) {
  const code=String(options.modelCode||'').toUpperCase();
  const supplied=String(options.machineType||'').toUpperCase();
  const derived=/^(?:[A-Z0-9]{4}|[A-Z0-9]{7,12})$/.test(code)?code.slice(0,4):'';
  if(supplied&&(!/^[A-Z0-9]{4}$/.test(supplied)||derived&&derived!==supplied))return null;
  const name=String(options.displayName||'').trim();
  return {machineType:supplied||derived,name};
}

function applicableModels(content) {
  const lines=content.split(/\r?\n/).map(line=>line.replace(/^\f/,''));
  const start=lines.findIndex(line=>/^\s*关于本(?:指南|手册)\s*$/.test(line));
  if(start<0)return [];
  const header=lines.slice(start,start+45);
  const table=header.findIndex(line=>/型号名称/.test(line)&&/机器类型/.test(line));
  if(table<0)return [];
  const rows=[];
  for(const line of header.slice(table+1)) {
    if(/©|Copyright|^\s*[•·]\s*(?:有关|本指南|该指南|如需|如要)/i.test(line))break;
    const row=/^\s*([^•·\r\n]{7,150}?)\s{2,}([A-Z0-9]{4}(?:\s*[,/;、]\s*[A-Z0-9]{4})*)\s*$/.exec(line);
    if(!row)continue;
    const name=row[1].trim(),machineTypes=row[2].split(/\s*[,/;、]\s*/);
    if(!/[A-Za-z]/.test(name))continue;
    rows.push({name,machineTypes});
  }
  return rows;
}

function chooseIdentity(rows,expected) {
  if(!expected)return null;
  const candidates=expected.machineType?rows.filter(row=>row.machineTypes.includes(expected.machineType)):
    rows.filter(row=>normalize(row.name)===normalize(expected.name));
  if(candidates.length!==1)return null;
  // A full supplied name which explicitly identifies a different row conflicts
  // with the MT. A different OEM marketing alias alone does not defeat the MT.
  const named=rows.filter(row=>normalize(row.name)===normalize(expected.name));
  if(named.length&&named.some(row=>row!==candidates[0]))return null;
  return candidates[0];
}

function specificationRegion(content) {
  const lines=content.split(/\r?\n/).map(line=>line.replace(/^\f/,''));
  const start=lines.findIndex(line=>/^\s*(?:规格|产品规格|功能部件和规格)\s*$/.test(line));
  if(start<0)return [];
  const result=[];let size=0;
  for(const line of lines.slice(start+1)) {
    if(/^\s*(?:USB\s*传输速率声明|运行环境|第\s*[2-9二三四五六七八九]\s*章)/i.test(line))break;
    size+=line.length;if(size>20000)return [];
    result.push(line);
  }
  return result;
}

function sectionHeading(line) {
  const match=/^\s*(内存|大容量存储设备|辅助存储设备|存储设备)(?=\s|[（(]|$)(.*)$/.exec(line);
  if(!match)return null;
  const kind=match[1]==='内存'?'memory':'storage';
  let tail=match[2].trim(),scope='';
  const scoped=/^[（(]([^）)]+)[）)]\s*(.*)$/.exec(tail);
  if(scoped){scope=scoped[1];tail=scoped[2].trim();}
  if(tail&&!/^(?:[•·]|类型\s*[:：]|(?:物理)?插槽)/.test(tail))return null;
  return {kind,scope,lines:tail?[tail]:[]};
}

function tableSections(lines,matched) {
  const found=[];let current=null;
  const stop=/^\s*(?:显示屏|屏幕|尺寸|交流电源适配器|电池组?|微处理器|键盘|接口和插槽|安全|音频|无线|操作系统)(?=\s|$|[（(])/;
  for(const line of lines) {
    const heading=sectionHeading(line);
    if(heading){current=heading;found.push(current);continue;}
    if(stop.test(line)){current=null;continue;}
    if(current)current.lines.push(line);
  }
  return found.filter(section=>!section.scope||normalize(section.scope)===normalize(matched.name)||matched.machineTypes.some(mt=>new RegExp(`(?<![A-Za-z0-9])${mt}(?![A-Za-z0-9])`,'i').test(section.scope)));
}

function tableFields(section) {
  const result={};let active=null;
  for(const source of section.lines) {
    const line=source.trim().replace(/^[•·]\s*/,'');
    if(!line||/^\d+\s+用户指南$|^第\s*\d+\s*章/.test(line))continue;
    const field=/^(物理插槽数|插槽总数|插槽数量|插槽数|插槽类型|外形规格|类型|安装|接口|总线)\s*(?:[:：]\s*)?(.*)$/.exec(line);
    if(field){active=field[1];result[active]=field[2].trim();}
    else if(active)result[active]+=' '+line;
  }
  return result;
}

function slotCount(value) {
  if(!value||!noConditional(value))return null;
  const normalized=value.replace(/[•·，,。]/g,'').replace(/\s+/g,'').trim();
  if(/^(?:无插槽|无内存插槽|0(?:个)?(?:插槽)?)$/.test(normalized))return 0;
  const match=/^(?:共)?(\d{1,2}|零|一|二|两|三|四|八)(?:个)?(?:物理)?(?:插槽)?$/.exec(normalized);
  if(!match)return null;
  const counts={零:0,一:1,二:2,两:2,三:3,四:4,八:8};
  const valueNumber=/^\d+$/.test(match[1])?Number(match[1]):counts[match[1]];
  return valueNumber>=0&&valueNumber<=16?valueNumber:null;
}

function sameValue(values) {
  return values.length&&values.every(value=>value!==null&&value!==undefined&&value===values[0])?values[0]:null;
}

function memoryType(fields) {
  const type=fields['类型']||'';
  const types=[...new Set(type.toUpperCase().match(/\b(?:LPDDR[3456]X?|DDR[3456])\b/g)||[])];
  if(types.length!==1||!noConditional(type))return null;
  let result=types[0];
  const speed=/\b(?:LPDDR[3456]X?|DDR[3456])[- ](\d{3,5})\b/i.exec(type)?.[1];
  if(speed)result+='-'+speed;
  if(/SO[- ]?DIMM|小型双列直插式/i.test(type))result+=' SO-DIMM';
  if(/板载/.test(fields['安装']||'')&&noConditional(fields['安装']))result+='（板载）';
  return result;
}

function storageType(rows) {
  const valid=rows.filter(row=>/SSD|固态/i.test(row['类型']||'')&&!/HDD|机械|2\.5/i.test(row['类型']||'')&&noConditional(row['类型']||''));
  if(valid.length!==rows.length||!valid.length)return null;
  const dimensions=[...new Set(valid.flatMap(row=>{
    const form=row['插槽类型']||row['外形规格']||'';
    return /M\.2/i.test(form)?form.match(/\b22\d{2}\b/g)||[]:[];
  }))];
  const bus=valid.map(row=>[row['接口'],row['总线']].filter(Boolean).join(' ')).join(' ');
  const interfaces=[...new Set([...bus.matchAll(/PCI(?:e|\s+Express)\s*(?:Gen\s*)?([3456])(?:\.0)?\s*[x×]\s*([1248])/gi)].map(match=>`${match[1]}.0 x${match[2]}`))];
  const form=dimensions.length?'M.2 '+dimensions.join(' 或 '):valid.some(row=>/M\.2/i.test(row['插槽类型']||row['外形规格']||''))?'M.2':'';
  const protocol=interfaces.length?'PCIe '+interfaces.join(' 或 ')+(interfaces.length>1?'（依配置）':''):/PCI\s*(?:e|Express)/i.test(bus)?'PCIe':'';
  const result=[form,protocol].filter(Boolean).join('；');
  return result&&result.length<=240?result:null;
}

export function parseLenovoCnGuideText(value,options={}) {
  const empty={fields:{},sections:[],applicableModels:[],scope:null};
  if(typeof value!=='string'||value.length>2_000_000)return empty;
  const content=clean(value),rows=applicableModels(content),matched=chooseIdentity(rows,identity(options));
  if(!matched)return empty;
  const sections=tableSections(specificationRegion(content),matched).map(section=>({...section,values:tableFields(section)}));
  const preferred=kind=>{
    const candidates=sections.filter(section=>section.kind===kind);
    const scoped=candidates.filter(section=>section.scope);
    return (scoped.length?scoped:candidates).map(section=>section.values);
  };
  const memory=preferred('memory'),storage=preferred('storage');
  const count=row=>row['物理插槽数']||row['插槽总数']||row['插槽数量']||row['插槽数'];
  const fields={};
  const ramCount=sameValue(memory.map(row=>slotCount(count(row))));
  if(ramCount!==null)fields.memorySlotsTotal=ramCount;
  const ramType=sameValue(memory.map(memoryType));
  if(ramType!==null)fields.memoryType=ramType;
  const ssdRows=storage.filter(row=>/SSD|固态/i.test(row['类型']||'')&&!/HDD|机械|2\.5/i.test(row['类型']||'')&&noConditional(row['类型']||''));
  const ssdCount=ssdRows.length===storage.length?sameValue(ssdRows.map(row=>slotCount(count(row)))):null;
  if(ssdCount!==null)fields.ssdSlotsTotal=ssdCount;
  const ssdDescription=storageType(storage);
  if(ssdDescription)fields.ssdType=ssdDescription;
  const evidence=sections.map(section=>({kind:section.kind,scope:section.scope||'共享规格表',...section.values}));
  return {fields,sections:evidence,applicableModels:rows,
    scope:`官方指南适用型号表包含 ${matched.name}（${matched.machineTypes.join('/')}）。仅取规格表中明确且各配置一致的插槽数量；尺寸及 PCIe 多种规格保留为可选范围，不视为每个插槽的确定规格。`};
}
