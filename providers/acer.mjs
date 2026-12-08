// Acer global service portal anonymous adapter.
// Uses /api/anonymous token + /api/asset/validate for verified device identity,
// and /api/warranty/request for regions supported by the global portal.
// No credentials, captcha bypass, retries, serial caches, or raw-response logging.
import { boundedJson, isoDate, publicText, requestSignal, responseFailure } from './http.mjs';

const ORIGIN = 'https://service.acer.com';
const WARRANTY_PAGE = 'https://www.acer.com.cn/zbcx';
const GLOBAL_WARRANTY_PAGE = `${ORIGIN}/warranty/en/US`;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function parseAcerDate(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const direct = isoDate(trimmed);
  if (direct) return direct;
  const slash = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(trimmed);
  if (slash) return isoDate(`${slash.at(1)}-${slash.at(2).padStart(2, '0')}-${slash.at(3).padStart(2, '0')}`);
  const mdy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(trimmed);
  if (mdy) return isoDate(`${mdy.at(3)}-${mdy.at(1).padStart(2, '0')}-${mdy.at(2).padStart(2, '0')}`);
  return null;
}

function regionCountry(regionCode) {
  const code = String(regionCode || '').trim().toUpperCase();
  if (code === 'USA' || code === 'US' || code === 'NORTH AMERICA') return 'US';
  if (code === 'CANADA' || code === 'CA') return 'CA';
  if (code === 'UK' || code === 'UNITED KINGDOM') return 'GB';
  if (code === 'GERMANY' || code === 'DE') return 'DE';
  if (code === 'FRANCE' || code === 'FR') return 'FR';
  if (code === 'JAPAN' || code === 'JP') return 'JP';
  if (code === 'TAIWAN' || code === 'TW') return 'TW';
  if (code === 'CHINA' || code === 'CN') return 'CN';
  return 'US';
}

export function createAcerResolver({ fetchImpl = globalThis.fetch, timeoutMs = 10000, now = () => new Date() } = {}) {
  return async function identify({ serialNumber, brandId, signal } = {}) {
    if (brandId && brandId !== 'acer') return { status: 'not_configured', reasonCode: 'provider_brand_mismatch' };
    const serial = typeof serialNumber === 'string' ? serialNumber.trim().toUpperCase() : '';
    if (!/^(?:[A-Z0-9]{22}|\d{11,12})$/.test(serial)) return { status: 'not_found', reasonCode: 'invalid_serial_format' };
    if (signal?.aborted) return { status: 'unavailable', reasonCode: 'lookup_aborted' };
    const request = requestSignal(signal, timeoutMs);
    try {
      const tokenResp = await fetchImpl(new URL('/api/anonymous', ORIGIN), {
        signal: request.signal,
        redirect: 'error',
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT, Referer: GLOBAL_WARRANTY_PAGE },
      });
      if (!tokenResp.ok) return { status: 'unavailable', reasonCode: responseFailure(tokenResp) };
      const tokenPayload = await boundedJson(tokenResp);
      const token = typeof tokenPayload?.token === 'string' && tokenPayload.token.trim() ? tokenPayload.token.trim() : null;
      if (!token) return { status: 'unavailable', reasonCode: 'oem_response_invalid' };

      const validateUrl = new URL('/api/asset/validate', ORIGIN);
      validateUrl.searchParams.set('SerialNumberOrSnid', serial);
      const validateResp = await fetchImpl(validateUrl, {
        signal: request.signal,
        redirect: 'error',
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}`, 'User-Agent': USER_AGENT, Referer: GLOBAL_WARRANTY_PAGE },
      });
      if (!validateResp.ok) return { status: 'unavailable', reasonCode: responseFailure(validateResp) };
      const asset = await boundedJson(validateResp);
      if (!asset || typeof asset !== 'object' || Array.isArray(asset)) return { status: 'unavailable', reasonCode: 'oem_response_invalid' };
      if (asset.serviceIsUnavailable) return { status: 'unavailable', reasonCode: 'oem_unavailable' };
      if (asset.success !== true) return { status: 'not_found', reasonCode: 'oem_not_found' };

      const returnedSerial = publicText(asset.SERIAL_NUMBER, null, 64)?.toUpperCase();
      const returnedSnid = publicText(asset.SNID, null, 32)?.toUpperCase();
      if (returnedSerial !== serial && returnedSnid !== serial) {
        return { status: 'unavailable', reasonCode: 'oem_identity_mismatch' };
      }
      const modelCode = publicText(asset.MODEL, serial, 100);
      const subBrand = publicText(asset.SUB_BRAND, serial, 60);
      const partNumber = publicText(asset.AI_PRODUCT_NUMBER, serial, 40) || publicText(asset.PO_PRODUCT_NUMBER, serial, 40);
      const displayName = modelCode
        ? (subBrand && !modelCode.toLowerCase().includes(subBrand.toLowerCase()) ? `Acer ${subBrand} ${modelCode}` : `Acer ${modelCode}`)
        : null;
      if (!displayName) return { status: 'unavailable', reasonCode: 'oem_identity_incomplete' };

      const checkedAt = now().toISOString();
      const isChina = String(asset.REGION_CODE || '').trim().toUpperCase() === 'CHINA';
      let warranty = {
        status: 'unknown',
        startDate: null,
        endDate: null,
        coverages: [],
        reasonCode: 'verification_required',
        checkedAt,
        sourceUrl: isChina ? WARRANTY_PAGE : GLOBAL_WARRANTY_PAGE,
      };

      try {
        const wResp = await fetchImpl(new URL('/api/warranty/request', ORIGIN), {
          method: 'POST',
          signal: request.signal,
          redirect: 'error',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
            'User-Agent': USER_AGENT,
            Origin: ORIGIN,
            Referer: GLOBAL_WARRANTY_PAGE,
          },
          body: JSON.stringify({ recordEvents: false, input: serial, country: regionCountry(asset.REGION_CODE), language: 'en' }),
        });
        if (wResp.ok) {
          const wPayload = await boundedJson(wResp);
          const w = wPayload?.success === true ? wPayload?.result?.warranty : null;
          if (w && typeof w === 'object') {
            const startDate = parseAcerDate(w.start);
            const endDate = parseAcerDate(w.end);
            const today = new Date(now().getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
            const status = typeof w.inWarranty === 'boolean'
              ? (w.inWarranty ? 'active' : 'expired')
              : (endDate ? (endDate >= today ? 'active' : 'expired') : 'unknown');
            const coverageName = publicText(w.name, serial, 120) || 'Acer Standard Warranty';
            const description = publicText(w.friendlyDescription, serial, 500);
            if (status !== 'unknown' || startDate || endDate) {
              warranty = {
                status,
                startDate,
                endDate,
                coverages: [{ name: coverageName, type: 'base', status, startDate, endDate, description, parts: { startDate: null, endDate: null }, labor: { startDate: null, endDate: null }, onsite: { startDate: null, endDate: null } }],
                checkedAt,
                sourceUrl: GLOBAL_WARRANTY_PAGE,
              };
            }
          }
        }
      } catch { /* 保留机型识别，保修回退官网核验 */ }

      return {
        device: {
          displayName,
          modelCode: modelCode || displayName,
          manufacturerSku: partNumber,
          lookupKeys: [...new Set([modelCode, partNumber].filter(Boolean))],
          productUrl: isChina ? WARRANTY_PAGE : GLOBAL_WARRANTY_PAGE,
        },
        warranty,
      };
    } catch (error) {
      return {
        status: 'unavailable',
        reasonCode: signal?.aborted ? 'lookup_aborted' : request.deadline.aborted ? 'oem_timeout' : error.message === 'oem_response_too_large' ? error.message : 'oem_unavailable',
      };
    }
  };
}

export const identify = createAcerResolver();
