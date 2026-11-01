import { enrichLenovoThermal, PROVIDER_VERSION as THERMAL_VERSION } from './lenovo-thermal.mjs';
import { enrichOfficialSpecs, PROVIDER_VERSION as SPECS_VERSION } from './official-specs.mjs';
import { enrichOfficialManuals, PROVIDER_VERSION as MANUALS_VERSION } from './official-manuals.mjs';
import { enrichLenovoCn, PROVIDER_VERSION as CN_VERSION } from './lenovo-cn.mjs';
import { enrichLenovoRepairDocs, PROVIDER_VERSION as REPAIR_VERSION } from './lenovo-repair-docs.mjs';
import { enrichIfixit, PROVIDER_VERSION as IFIXIT_VERSION } from './ifixit.mjs';

export const ENRICHMENT_VERSION = `repair-enrichment-v7:${THERMAL_VERSION}:${SPECS_VERSION}:${MANUALS_VERSION}:${CN_VERSION}:${REPAIR_VERSION}:${IFIXIT_VERSION}`;
const targets = ['cpuTim','gpuTim','gpuType','memorySlotsTotal','memoryType','ssdSlotsTotal','ssdType','manual','specification','guide'];

export function createRepairEnricher({thermal = enrichLenovoThermal, specifications = enrichOfficialSpecs, manuals = enrichOfficialManuals, china = enrichLenovoCn, repairDocs = enrichLenovoRepairDocs, guides = enrichIfixit} = {}) {
  return async function enrich({brandId,device = {},model = {},missing = targets,signal,onPartial} = {}) {
    const requested = new Set(missing);
    const input = {brandId,device:{displayName:device.displayName || null,modelCode:device.modelCode || null,
      manufacturerSku:device.manufacturerSku || null,machineType:device.machineType || null,
      hpSupportModelId:device.hpSupportModelId || null,hpSupportSeriesId:device.hpSupportSeriesId || null},model,signal};
    const parts = [];
    function snapshot() {
      const fields = {};
      // Prefer an earlier exact specification over a later shared-guide range.
      // Each later source only fills facts the higher-priority source omitted.
      for(const part of parts)for(const [key,value] of Object.entries(part.fields||{})){
        if(!Object.hasOwn(fields,key)&&value!==null&&value!==undefined&&value!=='')fields[key]=value;
      }
      const sources = [...new Map(parts.flatMap(part => part.sources || []).map(item => [JSON.stringify([item.url,item.scope,item.evidenceLevel]),item])).values()];
      const resources = [...new Map(parts.flatMap(part => part.resources || []).map(item => [item.url,item])).values()];
      return {providerVersion:ENRICHMENT_VERSION,fields,sources,resources,
        status:parts.some(part => part.status === 'unavailable') ? 'unavailable' : Object.keys(fields).length || resources.length ? 'enriched' :
          parts.length && parts.every(part => part.status === 'unsupported') ? 'unsupported' : 'not_found'};
    }
    async function run(provider,overrides={}) {
      const slot=parts.length;parts.push({status:'not_found'});
      const publish=result=>{
        parts[slot]=result || {status:'not_found'};
        try { onPartial?.(snapshot()); } catch {}
      };
      let result;
      try { result=await provider({...input,...overrides,onPartial:publish}); }
      catch { result={...parts[slot],status:'unavailable'}; }
      publish(result);return result;
    }
    let chinaPending;
    function chinaFallback() {
      if(brandId!=='lenovo'||signal?.aborted)return Promise.resolve(null);
      if(!chinaPending){
        const partial=snapshot();
        chinaPending=run(china,{model:{...model,resources:[...(model.resources||[]),...partial.resources]}});
      }
      return chinaPending;
    }
    let repairPending;
    function repairFallback() {
      if(brandId!=='lenovo'||signal?.aborted)return Promise.resolve(null);
      if(!repairPending){
        const partial=snapshot();
        repairPending=run(repairDocs,{model:{...model,resources:[...(model.resources||[]),...partial.resources],
          sources:[...(model.sources||[]),...partial.sources]}});
      }
      return repairPending;
    }
    const pending=[];
    // Community guide discovery runs independently and supplies external links,
    // never factory materials, official manuals or device specifications.
    if(requested.has('guide'))pending.push(run(guides));
    if (requested.has('cpuTim') || requested.has('gpuTim')) pending.push((async()=>{
      await run(thermal);
      const fields={...model,...snapshot().fields};
      if(['cpuTim','gpuTim'].some(key=>requested.has(key)&&!fields[key]&&!(key==='gpuTim'&&fields.gpuType==='integrated')))await repairFallback();
    })());
    if (['gpuType','memorySlotsTotal','memoryType','ssdSlotsTotal','ssdType','specification'].some(key => requested.has(key))) pending.push((async()=>{
      await run(specifications);
      // Existing manual links do not establish that their specification tables
      // have been read. A China-only platform can still supply missing facts.
      const fields={...model,...snapshot().fields};
      const noSpecification=![...(model.resources||[]),...snapshot().resources].some(item=>item.kind==='specification');
      const missingFact=['memorySlotsTotal','memoryType','ssdSlotsTotal','ssdType'].some(key=>requested.has(key)&&
        (key.endsWith('Total')?!Number.isInteger(fields[key]):!fields[key]));
      const fallbacks=[];
      if(missingFact||requested.has('specification')&&noSpecification)fallbacks.push(chinaFallback());
      if(requested.has('gpuType')&&!['integrated','discrete'].includes(fields.gpuType))fallbacks.push(repairFallback());
      await Promise.all(fallbacks);
    })());
    if (requested.has('manual')) pending.push((async()=>{
      const result=await run(manuals);
      // Start the China fallback as soon as the international directory finishes,
      // without waiting for unrelated specifications or thermal requests.
      const hasManual=[...(model.resources || []),...(result?.resources || [])].some(item=>['manual','manuals'].includes(item.kind));
      if (!hasManual) await chinaFallback();
    })());
    await Promise.all(pending);
    return snapshot();
  };
}

// Only public product identities and official catalog hints reach these adapters.
// Serial numbers, warranty responses and per-device factory configuration stay outside.
export const enrich = createRepairEnricher();
