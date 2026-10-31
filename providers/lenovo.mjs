// Lenovo China support website adapter. Its public website endpoints are not
// an externally versioned API; preserve the official-page fallback on failures.
// No serials, response bodies, cookies, credentials, or request URLs are logged.
const ORIGIN = 'https://newsupport.lenovo.com.cn';
const WARRANTY_PAGE = `${ORIGIN}/guardeploySearch.html`;

function text(value, limit = 500) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, limit) : null;
}

function isoDate(value) {
  const candidate = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2})(?:[ T]|$)/.exec(value)?.[1];
  if (!candidate) return null;
  const date = new Date(`${candidate}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === candidate ? candidate : null;
}

function officialStatus(value) {
  if (value === 0 || value === 1) return 'active';
  if (value === 2) return 'expired';
  return 'unknown';
}

function hardwareExtension(item) {
  // Some software/telephone subscriptions are also called 延保类. Only explicit
  // parts coverage permits treating an "other" entry as a hardware extension.
  return /延保/.test(text(item.ServiceProductSmallClass) || '') &&
    Boolean(isoDate(item.PartStartDate) && isoDate(item.PartEndDate));
}

function normalizeWarranty(data, checkedAt) {
  const unknown = {status:'unknown', startDate:null, endDate:null, coverages:[], checkedAt, sourceUrl:WARRANTY_PAGE};
  if (!data || typeof data !== 'object' || Array.isArray(data)) return unknown;
  const details = data.detailinfo && typeof data.detailinfo === 'object' ? data.detailinfo : {};
  const coverages = [];
  for (const group of ['warranty', 'onsite', 'other']) {
    for (const item of Array.isArray(details[group]) ? details[group] : []) {
      if (!item || typeof item !== 'object') continue;
      const name = text(item.ServiceProductName);
      if (!name) continue;
      coverages.push({
        name,
        type: group === 'warranty' ? 'base' : hardwareExtension(item) ? 'extension' : 'service',
        startDate: isoDate(item.StartDate),
        endDate: isoDate(item.EndDate),
        status: officialStatus(item.type),
        description: text(item.Remark, 2500),
        parts: {startDate:isoDate(item.PartStartDate), endDate:isoDate(item.PartEndDate)},
        labor: {startDate:isoDate(item.LaborStartDate), endDate:isoDate(item.LaborEndDate)},
        onsite: {startDate:isoDate(item.OnSiteStartDate), endDate:isoDate(item.OnSiteEndDate)},
      });
    }
  }
  const base = coverages.filter(item => item.type === 'base');
  const starts = base.map(item => item.startDate).filter(Boolean).sort();
  // The category=0 "保修服务" entry is the website's explicit hardware summary.
  // Never use max(all coverages): a software consultation service may run decades.
  const summary = (Array.isArray(data.baseinfo) ? data.baseinfo : []).find(item =>
    item && item.category === 0 && text(item.ServiceProductName) === '保修服务');
  return {
    status: summary ? officialStatus(summary.type) : 'unknown',
    startDate: starts[0] || null,
    endDate: isoDate(summary?.EndDate),
    coverages,
    checkedAt,
    sourceUrl: WARRANTY_PAGE,
  };
}

function failureCode(response) {
  if (response.status === 401 || response.status === 403) return 'oem_access_required';
  if (response.status === 429) return 'oem_rate_limited';
  return 'oem_http_error';
}

export function createLenovoResolver({fetchImpl = globalThis.fetch, timeoutMs = 10000} = {}) {
  return async function identify({serialNumber, brandId, signal} = {}) {
    if (brandId && brandId !== 'lenovo') return {status:'not_configured', reasonCode:'provider_brand_mismatch'};
    const serial = typeof serialNumber === 'string' ? serialNumber.trim().toUpperCase() : '';
    if (!/^[A-Z0-9]{6,20}$/.test(serial)) return {status:'not_found', reasonCode:'invalid_serial_format'};
    if (signal?.aborted) return {status:'unavailable', reasonCode:'lookup_aborted'};
    const deadline = AbortSignal.timeout(Math.max(1, Math.min(timeoutMs, 11000)));
    const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    async function request(pathname, query = null) {
      try {
        const url = new URL(pathname, ORIGIN);
        if (query) for (const [key,value] of Object.entries(query)) url.searchParams.set(key, value);
        const response = await fetchImpl(url, {
          signal:requestSignal, redirect:'error', headers:{Accept:'application/json'},
        });
        if (!response.ok) return {error:failureCode(response)};
        if (!/application\/json/i.test(response.headers.get('content-type') || '')) return {error:'oem_response_invalid'};
        const payload = await response.json();
        if (!payload || payload.statusCode !== 200) return {error:'oem_not_found'};
        return {data:payload.data};
      } catch {
        return {error:signal?.aborted ? 'lookup_aborted' : deadline.aborted ? 'oem_timeout' : 'oem_unavailable'};
      }
    }
    const [machineResult,warrantyResult] = await Promise.all([
      request('/api/machine/getmachineinfo', {sn:serial}),
      request(`/api/drive/${encodeURIComponent(serial)}/drivewarrantyinfo`),
    ]);
    if (signal?.aborted) return {status:'unavailable', reasonCode:'lookup_aborted'};
    if (machineResult.error) return {
      status:machineResult.error === 'oem_not_found' ? 'not_found' : 'unavailable',
      reasonCode:machineResult.error,
    };
    const machine = machineResult.data;
    if (!machine || typeof machine !== 'object' || Array.isArray(machine)) return {status:'not_found', reasonCode:'oem_not_found'};
    const returnedSerial = text(machine.MachineNo) || text(machine.SN);
    if (!returnedSerial || returnedSerial.toUpperCase() !== serial) return {status:'unavailable', reasonCode:'oem_identity_mismatch'};
    const mtm = text(machine.MTM, 100);
    const displayName = text(machine.ProductModel) || text(machine.MachineName);
    if (!mtm && !displayName) return {status:'not_found', reasonCode:'oem_not_found'};
    // Lenovo defines the first four characters of an MTM as its machine type.
    const machineType = mtm && /^[A-Z0-9]{7,10}$/i.test(mtm) ? mtm.slice(0,4).toUpperCase() : null;
    const checkedAt = new Date().toISOString();
    const warranty = normalizeWarranty(warrantyResult.data, checkedAt);
    if (warrantyResult.error) warranty.reasonCode = warrantyResult.error;
    return {
      device: {
        displayName,
        modelCode: mtm,
        machineType,
        productId: text(machine.CataLogID, 100),
        lookupKeys: [...new Set([mtm,machineType].filter(Boolean))],
        // No canonical model URL is returned by this endpoint. The official
        // warranty form is available as warranty.sourceUrl without a serial.
        productUrl: null,
      },
      warranty,
    };
  };
}

export const identify = createLenovoResolver();
export default identify;
