// Public OEM service-reference data. Never receives a serial or unit configuration.
export const PROVIDER_VERSION = 'lenovo-thermal-matrix-v3';
const SOURCE = 'https://seservice.lenovo.com/static_file/tape/tape.html';

function plain(value) {
  return String(value).replace(/<[^>]*>/g, ' ').replace(/&#(x[0-9a-f]+|\d+);/gi, (_, n) => {
    const code = n[0].toLowerCase() === 'x' ? parseInt(n.slice(1), 16) : Number(n);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
  }).replace(/&(?:nbsp|amp|lt|gt|quot|apos);/gi, entity => ({'&nbsp;':' ', '&amp;':'&', '&lt;':'<', '&gt;':'>', '&quot;':'"', '&apos;':"'"}[entity.toLowerCase()]))
    .replace(/\s+/g, ' ').trim();
}

function platformName(value) {
  if (typeof value !== 'string' || value.length > 180) return '';
  // Keep complete words, generations and the '+' variant marker. Only the
  // optional vendor prefix and punctuation/spacing used by PSREF keys differ.
  return value.normalize('NFKC').trim().toLowerCase().replace(/[^\p{L}\p{N}+]+/gu, ' ')
    .trim().replace(/\s+/g, ' ').replace(/^lenovo\s+/, '').replace(/\bgen\s+(\d+)\b/g, 'gen$1');
}

export function parseThermalMatrix(html) {
  if (typeof html !== 'string') throw new Error('invalid_matrix');
  const table = /<table\b[^>]*\bid\s*=\s*["']TableThermalGrease["'][^>]*>([\s\S]*?)<\/table>/i.exec(html)?.[1];
  if (!table) throw new Error('invalid_matrix');
  const rows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(match =>
    [...match[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(cell => plain(cell[1])));
  if (!rows[0] || rows[0][0] !== 'Product Name' || rows[0][1] !== 'MT' || !/GPU\s*\/\s*CPU.*Grease/i.test(rows[0][2])) throw new Error('invalid_matrix');
  const output = [];
  for (const cells of rows.slice(1)) {
    if (cells.length !== 5 || !cells[0] || !cells[2]) continue;
    const types = cells[1].toUpperCase().split(/[\s/,;]+/).filter(Boolean);
    if (!types.length || types.some(type => !/^[A-Z0-9]{4}$/.test(type))) continue;
    output.push({ name: cells[0], machineTypes: [...new Set(types)], material: cells[2] });
  }
  if (!output.length) throw new Error('invalid_matrix');
  return output;
}

function materialFields(value) {
  const note = '（官方维修参考；未逐芯确认原厂）';
  if (/^standard$/i.test(value)) return { cpuTim: '标准导热膏' + note, gpuTim: '标准导热膏' + note };
  if (/^PTM795X\s+series$/i.test(value)) return { cpuTim: 'PTM795X 相变材料' + note, gpuTim: 'PTM795X 相变材料' + note };
  if (/^GPU\s+PTM795X\s+series\s*\/\s*CPU\s+Liquid\s+Metal$/i.test(value)) return {
    cpuTim: '液金（官方维修参考）', gpuTim: 'PTM795X 相变材料（官方维修参考）'
  };
  // RTX-specific combined FRUs do not establish which chip uses liquid metal
  // for a submitted SKU. Preserve this uncertainty rather than guessing.
  return null;
}

async function boundedText(response, maximum) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('invalid_response');
  const chunks = []; let size = 0;
  while (true) {
    const {done, value} = await reader.read(); if (done) break;
    size += value.byteLength;
    if (size > maximum) { await reader.cancel(); throw new Error('oversized_response'); }
    chunks.push(value);
  }
  const data = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(data);
}

function abortable(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new Error('aborted'));
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error('aborted'));
    signal.addEventListener('abort', abort, {once:true});
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export function createLenovoThermalEnricher({fetchImpl = globalThis.fetch, timeoutMs = 4000,
  cacheTtlMs = 6 * 60 * 60 * 1000, maxResponseBytes = 1_500_000, now = Date.now} = {}) {
  let snapshot = null, expires = 0, pending = null;
  async function matrix() {
    if (snapshot && now() < expires) return snapshot;
    if (!pending) pending = (async () => {
      const response = await fetchImpl(SOURCE, {redirect:'error', signal:AbortSignal.timeout(Math.max(1, Math.min(timeoutMs, 6000))), headers:{Accept:'text/html'}});
      if (!response.ok || !/text\/html/i.test(response.headers.get('content-type') || '')) throw new Error('matrix_unavailable');
      const rows = parseThermalMatrix(await boundedText(response, maxResponseBytes));
      snapshot = rows; expires = now() + cacheTtlMs; return rows;
    })().finally(() => { pending = null; });
    return pending;
  }
  return async function enrich({brandId, device, model = {}, signal} = {}) {
    const base = {providerVersion:PROVIDER_VERSION};
    if (brandId !== 'lenovo') return {...base,status:'unsupported'};
    if (signal?.aborted) return {...base,status:'unavailable'};
    const code = typeof device?.modelCode === 'string' ? device.modelCode.toUpperCase() : '';
    const derived = /^(?:[A-Z0-9]{4}|[A-Z0-9]{7,12})$/.test(code) ? code.slice(0, 4) : null;
    const supplied = typeof device?.machineType === 'string' ? device.machineType.toUpperCase() : '';
    if (supplied && (!/^[A-Z0-9]{4}$/.test(supplied) || (derived && derived !== supplied))) return {...base,status:'not_found'};
    const type = supplied || derived;
    const names = new Set([device?.displayName,model.displayName,model.modelCode].map(platformName).filter(name => name.length >= 7));
    if (!type && !names.size) return {...base,status:'not_found'};
    try {
      const matrixRows = await abortable(matrix(), signal);
      // A submitted MT always governs. Names are only an exact platform lookup
      // for catalog-only identities that have no MT; never a fuzzy fallback
      // after a known/unknown MT misses its official row.
      const rows = matrixRows.filter(row => type ? row.machineTypes.includes(type) : names.has(platformName(row.name)));
      if (signal?.aborted) return {...base,status:'unavailable'};
      if (!rows.length) return {...base,status:'not_found'};
      if (new Set(rows.map(row => row.material.toLowerCase())).size !== 1) return {...base,status:'not_found'};
      const fields = materialFields(rows[0].material);
      if (!fields) return {...base,status:'not_found'};
      return {...base,status:'enriched',fields,sources:[{
        title:'联想官方维修用料参考',url:SOURCE,kind:'official',evidenceLevel:'official_repair_reference',
        scope:`${type ? `机器类型 ${type}` : `完整平台名称精确匹配 ${[...new Set(rows.map(row => row.name))].join(' / ')}；涵盖机器类型 ${[...new Set(rows.flatMap(row => row.machineTypes))].join('/')}`}；官方名称 ${rows[0].name}；GPU/CPU Grease 列：${rows[0].material}。这是维修用料参考。官方 Notes 1 说明 CPU/GPU 可能使用不同材料；Standard 的具体维修推荐见 Notes 2，相变材料见 Notes 3。不能据此确认逐芯出厂材料或已维修实物。`
      }]};
    } catch { return {...base,status:'unavailable'}; }
  };
}

export const enrichLenovoThermal = createLenovoThermalEnricher();
export const enrich = enrichLenovoThermal;
