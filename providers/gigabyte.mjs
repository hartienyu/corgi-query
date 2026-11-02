// Anonymous path used by GIGABYTE's public Quick Search. No session, cookie,
// challenge handling, retries, serial cache or raw-response logging.
import {boundedJson,isoDate,publicText,requestSignal,responseFailure} from './http.mjs';

const ORIGIN = 'https://www.gigabyte.cn';
const WARRANTY_PAGE = ORIGIN + '/Support/Consumer/Warranty/Check';

export function createGigabyteResolver({fetchImpl = globalThis.fetch, timeoutMs = 10000, now = () => new Date()} = {}) {
  return async function identify({serialNumber,brandId,signal} = {}) {
    if (brandId && brandId !== 'gigabyte') return {status:'not_configured',reasonCode:'provider_brand_mismatch'};
    const serial = typeof serialNumber === 'string' ? serialNumber.trim().toUpperCase() : '';
    if (!/^[A-Z0-9]{6,32}$/.test(serial)) return {status:'not_found',reasonCode:'invalid_serial_format'};
    if (signal?.aborted) return {status:'unavailable',reasonCode:'lookup_aborted'};
    const request = requestSignal(signal,timeoutMs);
    try {
      const url = new URL('/iisApplicationNuxt/api/proxy/api/v1.0/Support/cn/Warranty/SN/' + encodeURIComponent(serial),ORIGIN);
      const response = await fetchImpl(url,{signal:request.signal,redirect:'error',headers:{Accept:'application/json'}});
      if (!response.ok) return {status:'unavailable',reasonCode:responseFailure(response)};
      const payload = await boundedJson(response);
      if (payload?.status !== 0) return {status:'unavailable',reasonCode:'oem_response_invalid'};
      if (payload.data === null) return {status:'not_found',reasonCode:'oem_not_found'};
      const data = payload.data;
      if (!data || typeof data !== 'object' || Array.isArray(data)) return {status:'unavailable',reasonCode:'oem_response_invalid'};
      // Never accept a model based on a response for another serial.
      if (typeof data.snCode !== 'string' || data.snCode.trim().toUpperCase() !== serial) return {status:'unavailable',reasonCode:'oem_identity_mismatch'};
      const displayName = publicText(data.productName,serial);
      if (!displayName) return {status:'unavailable',reasonCode:'oem_identity_incomplete'};
      const date = now();
      const checkedAt = date.toISOString();
      const endDate = isoDate(data.warrantyEndDate);
      // The official client treats the returned date as the end of a UTC+8 day.
      const today = new Date(date.getTime() + 8*60*60*1000).toISOString().slice(0,10);
      return {
        device:{displayName,modelCode:displayName,productUrl:WARRANTY_PAGE},
        warranty:{status:endDate ? endDate >= today ? 'active' : 'expired' : 'unknown',
          startDate:null,endDate,coverages:[],checkedAt,sourceUrl:WARRANTY_PAGE},
      };
    } catch (error) {
      return {status:'unavailable',reasonCode:signal?.aborted ? 'lookup_aborted' : request.deadline.aborted ? 'oem_timeout' : error.message === 'oem_response_too_large' ? error.message : 'oem_unavailable'};
    }
  };
}

export const identify = createGigabyteResolver();
