// HP's anonymous public-web identity lookup, not a contracted API.
// No credentials, captcha acquisition, retries, cookies, serial caches or logging.
// Warranty dates deliberately stay unknown: the tested normal empty-captcha
// branch returned business-code 406 "invalid captcha" on 2026-10-31.
const ORIGIN = 'https://support.hp.com';
const WARRANTY_PAGE = `${ORIGIN}/cn-zh/check-warranty`;

function text(value, maximum = 250) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, maximum) : null;
}

function safeProductUrl(value, sku) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value, ORIGIN);
    if (url.origin !== ORIGIN || !/^\/(?:cn-zh\/)?product\/troubleshooting\/[a-z0-9][a-z0-9.-]*\/model\/\d+$/.test(url.pathname)) return null;
    if (url.pathname.startsWith('/product/')) url.pathname = `/cn-zh${url.pathname}`;
    url.search = '';
    url.searchParams.set('sku', sku);
    url.hash = '';
    return url.href;
  } catch { return null; }
}

async function boundedJson(response, maximumBytes) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('oem_response_invalid');
  const chunks = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > maximumBytes) {
      await reader.cancel();
      throw new Error('oem_response_too_large');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder().decode(bytes));
}

export function createHpResolver({ fetchImpl = globalThis.fetch, timeoutMs = 10000, maxResponseBytes = 262144, enableGlobalFallback = fetchImpl === globalThis.fetch } = {}) {
  return async function identify({ serialNumber, brandId, signal } = {}) {
    if (brandId && brandId !== 'hp') return { status: 'not_configured', reasonCode: 'provider_brand_mismatch' };
    const serial = typeof serialNumber === 'string' ? serialNumber.trim().toUpperCase() : '';
    if (!/^[A-Z0-9]{10,15}$/.test(serial)) return { status: 'not_found', reasonCode: 'invalid_serial_format' };
    if (signal?.aborted) return { status: 'unavailable', reasonCode: 'lookup_aborted' };
    const deadline = AbortSignal.timeout(Math.max(1, Math.min(timeoutMs, 11000)));
    const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const fetchLocale = async locale => {
      const url = new URL(`/wcc-services/searchresult/${locale}`, ORIGIN);
      url.search = new URLSearchParams({ q: serial, context: 'pdp', navigation: 'false', authState: 'anonymous', template: 'WarrantyLanding' });
      const response = await fetchImpl(url, { signal: requestSignal, redirect: 'error', headers: { Accept: 'application/json' } });
      if (!response.ok) return { error: [401, 403].includes(response.status) ? 'oem_access_required' : response.status === 429 ? 'oem_rate_limited' : 'oem_http_error' };
      if (!/application\/json/i.test(response.headers.get('content-type') || '')) return { error: 'oem_response_invalid' };
      return { payload: await boundedJson(response, Math.max(1024, Math.min(maxResponseBytes, 1048576))) };
    };
    let payload;
    try {
      if (enableGlobalFallback) {
        const cnPromise = fetchLocale('cn-zh');
        const usPromise = fetchLocale('us-en');
        usPromise.catch(() => {});
        const cn = await cnPromise;
        if (!cn.error && cn.payload?.data?.verifyResponse?.code === 200) {
          payload = cn.payload;
        } else {
          const us = await usPromise;
          if (!us.error && us.payload?.data?.verifyResponse?.code === 200) payload = us.payload;
          else if (cn.error) return { status: 'unavailable', reasonCode: cn.error };
          else payload = cn.payload;
        }
      } else {
        const cn = await fetchLocale('cn-zh');
        if (cn.error) return { status: 'unavailable', reasonCode: cn.error };
        payload = cn.payload;
      }
    } catch (error) {
      return { status: 'unavailable', reasonCode: signal?.aborted ? 'lookup_aborted' : deadline.aborted ? 'oem_timeout' : error.message === 'oem_response_too_large' ? error.message : 'oem_unavailable' };
    }
    if (signal?.aborted) return { status: 'unavailable', reasonCode: 'lookup_aborted' };
    if (payload?.conflict) return { status: 'unavailable', reasonCode: 'oem_identity_ambiguous' };
    const verified = payload?.data?.verifyResponse;
    if (verified?.code === 406 && /multiple products.*need pn/i.test(verified.message || '')) {
      return { status: 'unavailable', reasonCode: 'oem_product_number_required' };
    }
    if ([401, 403].includes(payload?.code) || [401, 403].includes(verified?.code)) return { status: 'unavailable', reasonCode: 'oem_access_required' };
    if (/captcha/i.test(verified?.message || payload?.message || '')) return { status: 'unavailable', reasonCode: 'verification_required' };
    // Do not use KaaS model-name search results as an SN identity.
    if (payload?.code !== 200 || verified?.code !== 200 || !verified.data || typeof verified.data !== 'object') {
      return { status: verified?.code === 204 ? 'not_found' : 'unavailable', reasonCode: verified?.code === 204 ? 'oem_not_found' : 'oem_response_invalid' };
    }
    const data = verified.data;
    if (text(data.serialNumber, 64)?.toUpperCase() !== serial) return { status: 'unavailable', reasonCode: 'oem_identity_mismatch' };
    const productNumber = text(data.altProductNumber, 100) || text(data.productNumber, 100);
    if (!productNumber || !/^[A-Z0-9]{6,16}(?:#[A-Z0-9]{1,6})?$/i.test(productNumber)) return { status: 'unavailable', reasonCode: 'oem_identity_incomplete' };
    const regionalSku = productNumber.toUpperCase();
    const manufacturerSku = regionalSku.split('#')[0];
    const displayName = text(data.description) || text(data.productName);
    const modelId = /^\d{3,20}$/.test(String(data.productNameOID)) ? String(data.productNameOID) : null;
    const seriesId = /^\d{3,20}$/.test(String(data.productSeriesOID)) ? String(data.productSeriesOID) : null;
    if (!displayName || !modelId || !seriesId) return { status: 'unavailable', reasonCode: 'oem_identity_incomplete' };
    const checkedAt = new Date().toISOString();
    const productUrl = safeProductUrl(data.targetUrl, manufacturerSku);
    const slug = text(data.SEOFriendlyName, 200);
    if ([displayName, manufacturerSku, regionalSku, modelId, seriesId, productUrl, slug].some(value => value?.toUpperCase().includes(serial))) {
      return { status: 'unavailable', reasonCode: 'oem_identity_invalid' };
    }
    const officialWarranty = slug && /^[a-z0-9][a-z0-9.-]*$/.test(slug)
      ? { seriesId, modelId, slug, sku: manufacturerSku }
      : null;
    return {
      device: {
        // Retain HP's exact name; do not guess a model-code suffix from prose.
        displayName, modelCode: displayName, machineType: null,
        productId: modelId, manufacturerSku,
        regionalSku,
        hpSupportModelId: modelId, hpSupportSeriesId: seriesId,
        lookupKeys: [...new Set([manufacturerSku, regionalSku])],
        productUrl,
        officialWarranty,
        configuration: { cpu: null, gpu: null, memory: null, storage: null, sourceUrl: productUrl || WARRANTY_PAGE, checkedAt },
      },
      warranty: {
        status: 'unknown', startDate: null, endDate: null, coverages: [],
        reasonCode: 'verification_required', checkedAt, sourceUrl: WARRANTY_PAGE,
      },
    };
  };
}

export const identify = createHpResolver();
export default identify;
