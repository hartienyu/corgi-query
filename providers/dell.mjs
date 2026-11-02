// Official TechDirect Warranty Management API. Requires vendor-approved keys.
// The access token exists only in this resolver's memory; device results do not.
import {boundedJson,isoDate,publicText,requestSignal,responseFailure} from './http.mjs';

const ORIGIN = 'https://apigtwb2c.us.dell.com';
const WARRANTY_PAGE = 'https://www.dell.com/support/contractservices/zh-cn/';
const hardware = name => /(?:basic|prosupport|premium\s+support|hardware|onsite|on[ -]site|collect\s*(?:and|&)\s*return|carry[ -]?in|return\s+to\s+depot)/i.test(name) &&
  !/(?:accidental|damage|keep\s+your\s+hard\s+drive|data\s+recovery|software|security|antivirus|digital\s+delivery)/i.test(name);

export function createDellResolver({fetchImpl = globalThis.fetch, timeoutMs = 10000,
  clientId = process.env.DELL_WARRANTY_CLIENT_ID || '', clientSecret = process.env.DELL_WARRANTY_CLIENT_SECRET || '', now = () => new Date()} = {}) {
  let token = null, expiresAt = 0;
  return async function identify({serialNumber,brandId,signal} = {}) {
    if (brandId && brandId !== 'dell') return {status:'not_configured',reasonCode:'provider_brand_mismatch'};
    if (!clientId || !clientSecret) return {status:'not_configured',reasonCode:'api_authorization_required'};
    const serial = typeof serialNumber === 'string' ? serialNumber.trim().toUpperCase() : '';
    if (!/^[A-Z0-9]{7}$/.test(serial)) return {status:'not_found',reasonCode:'invalid_serial_format'};
    if (signal?.aborted) return {status:'unavailable',reasonCode:'lookup_aborted'};
    const request = requestSignal(signal,timeoutMs);
    try {
      if (!token || now().getTime() >= expiresAt) {
        const response = await fetchImpl(ORIGIN + '/auth/oauth/v2/token',{
          method:'POST',signal:request.signal,redirect:'error',
          headers:{Accept:'application/json','Content-Type':'application/x-www-form-urlencoded'},
          body:new URLSearchParams({grant_type:'client_credentials',client_id:clientId,client_secret:clientSecret}),
        });
        if (!response.ok) return {status:'unavailable',reasonCode:[400,401,403].includes(response.status) ? 'api_authorization_required' : responseFailure(response)};
        const auth = await boundedJson(response,16384);
        if (typeof auth.access_token !== 'string' || !/^[A-Za-z0-9._~+\/-]{10,8192}={0,2}$/.test(auth.access_token) ||
            typeof auth.token_type !== 'string' || auth.token_type.toLowerCase() !== 'bearer' ||
            !Number.isFinite(Number(auth.expires_in)) || Number(auth.expires_in) <= 0) return {status:'unavailable',reasonCode:'oem_response_invalid'};
        token = auth.access_token;
        expiresAt = now().getTime() + Math.max(0,Math.min(Number(auth.expires_in),300)-30)*1000;
      }
      const url = new URL('/PROD/sbil/eapi/v5/asset-entitlements',ORIGIN);
      url.searchParams.set('servicetags',serial);
      const response = await fetchImpl(url,{signal:request.signal,redirect:'error',headers:{Accept:'application/json',Authorization:'Bearer ' + token}});
      if (!response.ok) {
        if ([401,403].includes(response.status)) { token = null; expiresAt = 0; }
        return {status:'unavailable',reasonCode:[401,403].includes(response.status) ? 'api_authorization_required' : responseFailure(response)};
      }
      const payload = await boundedJson(response);
      if (!Array.isArray(payload) || payload.length > 1) return {status:'unavailable',reasonCode:'oem_response_invalid'};
      if (!payload.length) return {status:'not_found',reasonCode:'oem_not_found'};
      const data = payload[0];
      if (typeof data?.serviceTag !== 'string' || data.serviceTag.trim().toUpperCase() !== serial) return {status:'unavailable',reasonCode:'oem_identity_mismatch'};
      if (data.invalid === true) return {status:'not_found',reasonCode:'oem_not_found'};
      const displayName = publicText(data.productLineDescription,serial);
      if (!displayName) return {status:'unavailable',reasonCode:'oem_identity_incomplete'};
      const date = now(), today = date.toISOString().slice(0,10);
      const coverages = (Array.isArray(data.entitlements) ? data.entitlements : []).slice(0,30).flatMap(item => {
        const name = publicText(item?.serviceLevelDescription,serial,120);
        if (!name) return [];
        const startDate = isoDate(item.startDate), endDate = isoDate(item.endDate);
        const complete = startDate && endDate && startDate <= endDate;
        const type = hardware(name) && ['INITIAL','EXTENDED'].includes(item.entitlementType) ? item.entitlementType === 'INITIAL' ? 'base' : 'extension' : 'service';
        return [{name,type,startDate,endDate:complete ? endDate : null,
          status:complete && startDate <= today ? endDate >= today ? 'active' : 'expired' : 'unknown'}];
      });
      const main = coverages.filter(c => ['base','extension'].includes(c.type) && c.startDate && c.endDate && c.startDate <= today);
      const startDate = main.map(c => c.startDate).sort()[0] || null;
      const endDate = main.map(c => c.endDate).sort().at(-1) || null;
      return {device:{displayName,modelCode:displayName,productUrl:WARRANTY_PAGE},
        warranty:{status:endDate ? endDate >= today ? 'active' : 'expired' : 'unknown',startDate,endDate,coverages,checkedAt:date.toISOString(),sourceUrl:WARRANTY_PAGE}};
    } catch (error) {
      return {status:'unavailable',reasonCode:signal?.aborted ? 'lookup_aborted' : request.deadline.aborted ? 'oem_timeout' : error.message === 'oem_response_too_large' ? error.message : 'oem_unavailable'};
    }
  };
}

export const identify = createDellResolver();
