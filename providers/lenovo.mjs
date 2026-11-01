// Lenovo China support website adapter. Its public website endpoints are not
// an externally versioned API; preserve the official-page fallback on failures.
// No serials, response bodies, cookies, credentials, or request URLs are logged.
const ORIGIN = 'https://newsupport.lenovo.com.cn';
const WARRANTY_PAGE = `${ORIGIN}/guardeploySearch.html`;
const CONFIGURATION_PAGE = `${ORIGIN}/deviceDeploy.html`;
const MAIN_SERVICE_CLASSES = new Set(['基础服务', 'EB延保类', 'EB上门类', '延保类', '延保类服务',
  '上门类', '延保及上门类服务', '部件延保及上门类服务', 'SB延保类']);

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
  // hardware-service classes and parts dates establish a hardware extension.
  const serviceClass = text(item.ServiceProductSmallClass)?.replace(/\r?\n/g, '') || '';
  return MAIN_SERVICE_CLASSES.has(serviceClass) && /延保/.test(serviceClass) &&
    !/部件加装|保外维修/.test(text(item.ServiceProductName) || '') &&
    Boolean(isoDate(item.PartStartDate) && isoDate(item.PartEndDate));
}

function normalizeConfiguration(data, mtm, serial, checkedAt) {
  const result = {cpu:null, gpu:null, gpuType:null, memory:null, storage:null, memorySlotsTotal:null, sourceUrl:CONFIGURATION_PAGE, checkedAt};
  if (!Array.isArray(data)) return result;
  if (!mtm) return {...result, reasonCode:'oem_configuration_identity_missing'};
  const selected = [];
  const labels = new Set(['CPU型号', '独立显卡', '集成显卡', '标配内存', '硬盘', '固态硬盘', '机械硬盘']);
  for (const group of data) {
    for (const row of Array.isArray(group?.data) ? group.data : []) {
      const label = text(row?.material_name, 100)?.replace(/^\d+[.．]\s*/, '');
      const explicitMemorySlots = /^141[.．]\s*内存接口数量$/.test(text(row?.material_name, 100) || '');
      if (labels.has(label) || explicitMemorySlots) selected.push({row,label});
    }
  }
  // The public page returns the MTM on every configuration row. Do not merge
  // another SKU's factory values into this serial's independently verified model.
  if (selected.some(({row}) => text(row.material_code, 100)?.toUpperCase() !== mtm.toUpperCase())) {
    return {...result, reasonCode:'oem_configuration_mismatch'};
  }
  function values(names) {
    return [...new Set(selected.filter(({label}) => names.includes(label)).map(({row}) => text(row.material_notes, 500))
      .filter(value => value && !/^(?:N\/?A|无|暂无|未知|--?|未提供)$/i.test(value) && !value.toUpperCase().includes(serial)))];
  }
  result.cpu = values(['CPU型号']).join('；') || null;
  const discrete = values(['独立显卡']).join('；');
  const integrated = values(['集成显卡']).join('；');
  // Only verified OEM field labels establish graphics type. Hybrid systems
  // retain their discrete GPU; never infer a type from names or missing fields.
  result.gpu = discrete || integrated || null;
  result.gpuType = discrete ? 'discrete' : integrated ? 'integrated' : null;
  // These are installed factory capacities, not maximum capacities or slot counts.
  result.memory = values(['标配内存']).join('；') || null;
  result.storage = values(['硬盘', '固态硬盘', '机械硬盘']).join('；') || null;
  const slotValues = values(['内存接口数量']);
  const counts = slotValues.map(value => {
    const match = /^(?:内存插槽数量\s*[:：]\s*)?(\d{1,2})(?:\s*个)?$/.exec(value);
    const count = match ? Number(match[1]) : null;
    return Number.isInteger(count) && count >= 0 && count <= 16 ? count : null;
  });
  if (counts.length && counts.every(count => count !== null && count === counts[0])) result.memorySlotsTotal = counts[0];
  return result;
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
  // The official deviceGuarantee client computes 主要服务保修期 from these
  // exact service classes. baseinfo.category=0 can instead contain the expiry
  // of accidental-damage cover, so it is not a trustworthy hardware summary.
  const main = ['warranty', 'onsite', 'other'].flatMap(group => Array.isArray(details[group]) ? details[group] : [])
    .filter(item => item && MAIN_SERVICE_CLASSES.has(text(item.ServiceProductSmallClass)?.replace(/\r?\n/g, '')) &&
      !/部件加装|保外维修/.test(text(item.ServiceProductName) || ''))
    .flatMap(item => {
      const parts = {startDate:isoDate(item.PartStartDate), endDate:isoDate(item.PartEndDate)};
      const labor = {startDate:isoDate(item.LaborStartDate), endDate:isoDate(item.LaborEndDate)};
      const completePair = dates => dates.startDate && dates.endDate && dates.startDate <= dates.endDate;
      const dates = completePair(parts) ? parts : completePair(labor) ? labor : null;
      return dates ? [{...dates, status:officialStatus(item.type)}] : [];
    });
  const startDate = main.map(item => item.startDate).filter(Boolean).sort()[0] || null;
  const endDate = main.map(item => item.endDate).filter(Boolean).sort().at(-1) || null;
  const statuses = new Set(main.filter(item => item.endDate === endDate).map(item => item.status));
  const complete = Boolean(startDate && endDate && startDate <= endDate);
  return {
    status: complete && statuses.size === 1 ? [...statuses][0] : 'unknown',
    startDate,
    endDate: complete ? endDate : null,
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
    const [machineResult,warrantyResult,configurationResult] = await Promise.all([
      request('/api/machine/getmachineinfo', {sn:serial}),
      request(`/api/drive/${encodeURIComponent(serial)}/drivewarrantyinfo`),
      request('/api/SupportMachine/ConfigListInfo', {sn:serial}),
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
    const machineType = mtm && /^(?:[A-Z0-9]{4}|[A-Z0-9]{7,12})$/i.test(mtm) ? mtm.slice(0,4).toUpperCase() : null;
    const checkedAt = new Date().toISOString();
    const warranty = normalizeWarranty(warrantyResult.data, checkedAt);
    if (warrantyResult.error) warranty.reasonCode = warrantyResult.error;
    const configuration = normalizeConfiguration(configurationResult.data, mtm, serial, checkedAt);
    if (configurationResult.error) configuration.reasonCode = configurationResult.error;
    return {
      device: {
        displayName,
        modelCode: mtm,
        machineType,
        productId: text(machine.CataLogID, 100),
        lookupKeys: [...new Set([mtm,machineType].filter(Boolean))],
        configuration,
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
