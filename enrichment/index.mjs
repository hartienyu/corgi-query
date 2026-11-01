import { enrichLenovoThermal, PROVIDER_VERSION as THERMAL_VERSION } from './lenovo-thermal.mjs';
import { enrichOfficialSpecs, PROVIDER_VERSION as SPECS_VERSION } from './official-specs.mjs';
import { enrichOfficialManuals, PROVIDER_VERSION as MANUALS_VERSION } from './official-manuals.mjs';
import { enrichLenovoCn, PROVIDER_VERSION as CN_VERSION } from './lenovo-cn.mjs';

export const ENRICHMENT_VERSION = `repair-enrichment-v3:${THERMAL_VERSION}:${SPECS_VERSION}:${MANUALS_VERSION}:${CN_VERSION}`;
const targets = ['cpuTim','gpuTim','memorySlotsTotal','memoryType','ssdSlotsTotal','ssdType','manual','specification'];

export function createRepairEnricher({thermal = enrichLenovoThermal, specifications = enrichOfficialSpecs, manuals = enrichOfficialManuals, china = enrichLenovoCn} = {}) {
  return async function enrich({brandId,device = {},model = {},missing = targets,signal,onPartial} = {}) {
    const requested = new Set(missing);
    const input = {brandId,device:{displayName:device.displayName || null,modelCode:device.modelCode || null,
      manufacturerSku:device.manufacturerSku || null,machineType:device.machineType || null,
      hpSupportModelId:device.hpSupportModelId || null,hpSupportSeriesId:device.hpSupportSeriesId || null},model,signal};
    const parts = [];
    function snapshot() {
      const fields = Object.assign({},...parts.map(part => part.fields || {}));
      const sources = [...new Map(parts.flatMap(part => part.sources || []).map(item => [JSON.stringify([item.url,item.scope,item.evidenceLevel]),item])).values()];
      const resources = [...new Map(parts.flatMap(part => part.resources || []).map(item => [item.url,item])).values()];
      return {providerVersion:ENRICHMENT_VERSION,fields,sources,resources,
        status:parts.some(part => part.status === 'unavailable') ? 'unavailable' : Object.keys(fields).length || resources.length ? 'enriched' :
          parts.length && parts.every(part => part.status === 'unsupported') ? 'unsupported' : 'not_found'};
    }
    async function run(provider) {
      const slot=parts.length;parts.push({status:'not_found'});
      const publish=result=>{
        parts[slot]=result || {status:'not_found'};
        try { onPartial?.(snapshot()); } catch {}
      };
      let result;
      try { result=await provider({...input,onPartial:publish}); }
      catch { result={...parts[slot],status:'unavailable'}; }
      publish(result);return result;
    }
    const jobs = [];
    if (requested.has('cpuTim') || requested.has('gpuTim')) jobs.push(thermal);
    if (['memorySlotsTotal','memoryType','ssdSlotsTotal','ssdType','specification'].some(key => requested.has(key))) jobs.push(specifications);
    const pending=jobs.map(run);
    if (requested.has('manual')) pending.push((async()=>{
      const result=await run(manuals);
      // Start the China fallback as soon as the international directory finishes,
      // without waiting for unrelated specifications or thermal requests.
      const hasManual=[...(model.resources || []),...(result?.resources || [])].some(item=>['manual','manuals'].includes(item.kind));
      if (brandId==='lenovo' && !hasManual && !signal?.aborted) await run(china);
    })());
    await Promise.all(pending);
    return snapshot();
  };
}

// Only public product identities and official catalog hints reach these adapters.
// Serial numbers, warranty responses and per-device factory configuration stay outside.
export const enrich = createRepairEnricher();
