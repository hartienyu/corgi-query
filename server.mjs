import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdir, readFile, realpath, stat, writeFile, chmod } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHmac, createHash, randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { identify as identifyManufacturer } from './providers/index.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const defaults = [
  ['asus', '华硕 / ROG'], ['lenovo', '联想'], ['dell', '戴尔 / 外星人'],
  ['hp', '惠普'], ['acer', '宏碁'], ['msi', '微星'], ['xiaomi', '小米 / REDMI'],
  ['mechrevo', '机械革命'], ['gigabyte', '技嘉'], ['other', '其他品牌']
].map(([id, name]) => ({ id, name, warrantyUrl: null }));
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ico': 'image/x-icon' };
const modelIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/;

class PublicError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function normalizeSerial(value) {
  if (typeof value !== 'string') throw new PublicError(400, '请输入序列号');
  const serial = value.trim().toUpperCase();
  if (!/^[A-Z0-9-]{3,64}$/.test(serial)) throw new PublicError(400, '请检查序列号，支持 3–64 位字母、数字和连字符');
  return serial;
}

export function guessBrands(value) {
  const serial = String(value || '').trim().toUpperCase();
  if (/^(PF|MP|LR|R9|Y9)[A-Z0-9]{1,10}$/.test(serial)) return ['lenovo'];
  if (/^(CND|5CG|5CD|8CG)[A-Z0-9]{1,12}$/.test(serial)) return ['hp'];
  if (/^[MNPSTUVW][1-9ABC][A-Z0-9]{1,13}$/.test(serial)) return ['asus'];
  if (/^[A-Z0-9]{7}$/.test(serial)) return ['dell'];
  return [];
}

function safeUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? url.href : null; } catch { return null; }
}

function cleanText(value, maximum = 500) { return typeof value === 'string' ? value.slice(0, maximum) : null; }

function publicModel(value, brands) {
  if (!value || !modelIdPattern.test(value.id || '') || !brands.some(b => b.id === value.brandId)) return null;
  const slots = v => Number.isInteger(v) && v >= 0 && v <= 16 ? v : null;
  const links = list => Array.isArray(list) ? list.slice(0, 20).flatMap(item => {
    const url = safeUrl(item?.url);
    return url ? [{ title: cleanText(item.title, 160) || '资料链接', url, kind: cleanText(item.kind, 40), timestamp: cleanText(item.timestamp, 40), reviewedAt: cleanText(item.reviewedAt, 40), scope: cleanText(item.scope, 500) }] : [];
  }) : [];
  const images = Array.isArray(value.images) ? value.images.slice(0, 12).flatMap(item => {
    const url = safeUrl(item?.url);
    return url ? [{ kind: cleanText(item.kind, 40), url, caption: cleanText(item.caption, 160) }] : [];
  }) : [];
  const connector = typeof value.batteryConnector === 'string' ? cleanText(value.batteryConnector) : value.batteryConnector && typeof value.batteryConnector === 'object' ? {
    label: cleanText(value.batteryConnector.label, 100),
    description: cleanText(value.batteryConnector.description, 600),
    imageUrl: safeUrl(value.batteryConnector.imageUrl),
    animationUrl: safeUrl(value.batteryConnector.animationUrl)
  } : null;
  return {
    id: value.id, brandId: value.brandId,
    displayName: cleanText(value.displayName, 180) || value.id,
    modelCode: cleanText(value.modelCode, 100), year: Number.isInteger(value.year) ? value.year : null,
    manufacturerSku: cleanText(value.manufacturerSku, 40),
    configurationScope: cleanText(value.configurationScope, 600),
    machineTypes: Array.isArray(value.machineTypes) ? value.machineTypes.filter(v => typeof v === 'string' && /^[A-Z0-9-]{2,40}$/i.test(v)).map(v => v.toUpperCase()).slice(0, 30) : [],
    cpuTim: cleanText(value.cpuTim, 180), gpuTim: cleanText(value.gpuTim, 180),
    invertedMotherboard: typeof value.invertedMotherboard === 'boolean' ? value.invertedMotherboard : null,
    batteryConnector: connector,
    memorySlotsTotal: slots(value.memorySlotsTotal), ssdSlotsTotal: slots(value.ssdSlotsTotal),
    memoryType: cleanText(value.memoryType, 100), ssdType: cleanText(value.ssdType, 100),
    warrantyUrl: safeUrl(value.warrantyUrl) || brands.find(b => b.id === value.brandId)?.warrantyUrl || null,
    sources: links(value.sources), resources: links(value.resources), images,
    verificationStatus: ['verified', 'reference', 'unverified', 'conflict'].includes(value.verificationStatus) ? value.verificationStatus : 'unverified'
  };
}

function providerText(value, serial, maximum = 180) {
  const text = cleanText(value, maximum);
  return text && !text.toUpperCase().includes(serial) ? text : null;
}

function providerUrl(value, serial) {
  const url = safeUrl(value);
  try { return url && !decodeURIComponent(url).toUpperCase().includes(serial) ? url : null; } catch { return null; }
}

function publicConfiguration(value, serial) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return {
    cpu: providerText(value.cpu, serial, 240), gpu: providerText(value.gpu, serial, 240),
    memory: providerText(value.memory, serial, 240), storage: providerText(value.storage, serial, 500),
    memorySlotsTotal: Number.isInteger(value.memorySlotsTotal) && value.memorySlotsTotal >= 0 && value.memorySlotsTotal <= 16 ? value.memorySlotsTotal : null,
    sourceUrl: providerUrl(value.sourceUrl, serial), checkedAt: new Date().toISOString()
  };
}

function publicOfficialWarranty(value, serial, brandId, manufacturerSku) {
  if (brandId !== 'hp' || !value || typeof value !== 'object') return null;
  const fields = { seriesId: providerText(value.seriesId, serial, 20), modelId: providerText(value.modelId, serial, 20),
    slug: providerText(value.slug, serial, 200), sku: providerText(value.sku, serial, 16) };
  if (!/^\d{3,20}$/.test(fields.seriesId || '') || !/^\d{3,20}$/.test(fields.modelId || '') ||
      !/^[a-z0-9][a-z0-9.-]{0,199}$/.test(fields.slug || '') || fields.slug.includes('..') ||
      !/^[A-Z0-9]{6,16}$/.test(fields.sku || '') || fields.sku !== manufacturerSku?.toUpperCase()) return null;
  return fields;
}

function publicWarranty(value, serial) {
  if (!value || typeof value !== 'object') return null;
  const date = v => {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
    const parsed = new Date(v + 'T00:00:00Z');
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === v ? v : null;
  };
  const status = v => ['active', 'expired', 'unknown'].includes(v) ? v : 'unknown';
  const coverages = Array.isArray(value.coverages) ? value.coverages.slice(0, 30).map(item => ({
    name: providerText(item?.name, serial, 120) || '保修服务',
    type: ['base', 'extension', 'service'].includes(item?.type) ? item.type : 'service',
    status: status(item?.status), startDate: date(item?.startDate), endDate: date(item?.endDate),
    description: providerText(item?.description, serial, 2500),
    parts: { startDate: date(item?.parts?.startDate), endDate: date(item?.parts?.endDate) },
    labor: { startDate: date(item?.labor?.startDate), endDate: date(item?.labor?.endDate) },
    onsite: { startDate: date(item?.onsite?.startDate), endDate: date(item?.onsite?.endDate) }
  })) : [];
  return { status: status(value.status), startDate: date(value.startDate), endDate: date(value.endDate), coverages,
    reasonCode: value.reasonCode === 'verification_required' ? 'verification_required' : null,
    checkedAt: new Date().toISOString(), sourceUrl: providerUrl(value.sourceUrl, serial) };
}

async function jsonFile(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return fallback; throw new Error('Invalid private configuration'); }
}

async function readJson(req, max = 8192) {
  if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) throw new PublicError(415, '请使用 JSON 请求');
  let size = 0; const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw new PublicError(413, '提交内容过长');
    chunks.push(chunk);
  }
  try { const value = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error(); return value; }
  catch { throw new PublicError(400, '请求内容无效'); }
}

export async function createApp(options = {}) {
  const dataDir = path.resolve(options.dataDir || process.env.DATA_DIR || path.join(root, '..', 'corgi-query-private'));
  const publicDir = path.resolve(options.publicDir || path.join(root, 'public'));
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const privateRoot = await realpath(dataDir);
  const staticRoot = await realpath(publicDir);
  if (privateRoot === staticRoot || privateRoot.startsWith(staticRoot + path.sep)) throw new Error('DATA_DIR must be outside the public directory');
  const keyFile = path.join(dataDir, '.serial-key');
  let key;
  try { key = await readFile(keyFile); }
  catch (error) { if (error.code !== 'ENOENT') throw error; key = randomBytes(32); try { await writeFile(keyFile, key, { flag: 'wx', mode: 0o600 }); } catch (e) { if (e.code !== 'EEXIST') throw e; key = await readFile(keyFile); } }
  const fingerprint = serial => createHmac('sha256', key).update(normalizeSerial(serial)).digest('hex');
  const dbPath = path.join(dataDir, 'comments.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS comments (id TEXT PRIMARY KEY, model_id TEXT NOT NULL, text TEXT NOT NULL, nickname TEXT NOT NULL, created_at TEXT NOT NULL); CREATE INDEX IF NOT EXISTS comments_model_date ON comments(model_id, created_at DESC);');
  await chmod(dbPath, 0o600).catch(() => {});
  const queryComments = db.prepare('SELECT id, text, nickname, created_at AS createdAt FROM comments WHERE model_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 20');
  const addComment = db.prepare('INSERT INTO comments (id, model_id, text, nickname, created_at) VALUES (?, ?, ?, ?, ?)');
  const configPaths = {
    catalog: options.catalogPath || process.env.CATALOG_PATH || path.join(dataDir, 'catalog.json'),
    providers: options.providersPath || process.env.PROVIDERS_PATH || path.join(dataDir, 'providers.json'),
    serialIndex: options.serialIndexPath || process.env.SERIAL_INDEX_PATH || path.join(dataDir, 'serial-index.json')
  };
  const origin = options.origin || process.env.APP_ORIGIN || null;
  const trustProxy = options.trustProxy ?? process.env.TRUST_PROXY === 'true';
  let resolver = options.resolver || null;
  if (!resolver && process.env.RESOLVER_MODULE) { const extension = await import(pathToFileURL(path.resolve(process.env.RESOLVER_MODULE)).href); resolver = extension.identify; }
  resolver ||= identifyManufacturer;
  const discoveredModels = new Map();
  const rates = new Map();
  const rateKey = randomBytes(32);
  let cachedConfig = null;
  let cachedSignature = '';
  function limit(req, type, amount) {
    const address = trustProxy ? String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim() : req.socket.remoteAddress;
    const bucketKey = type + ':' + createHmac('sha256', rateKey).update(address || '').digest('hex');
    const now = Date.now();
    const bucket = rates.get(bucketKey);
    if (!bucket || bucket.until < now) rates.set(bucketKey, { count: 1, until: now + 60_000 });
    else if (++bucket.count > amount) throw new PublicError(429, '操作较频繁，请稍后重试');
    if (rates.size > 10000) for (const [id, entry] of rates) if (entry.until < now) rates.delete(id);
  }
  async function config() {
    const signature = (await Promise.all([configPaths.providers, configPaths.catalog].map(async file => {
      try { const info = await stat(file); return `${info.mtimeMs}:${info.ctimeMs}:${info.size}`; }
      catch (error) { if (error.code === 'ENOENT') return 'missing'; throw error; }
    }))).join('|');
    if (!cachedConfig || signature !== cachedSignature) {
      const [overrides, catalog] = await Promise.all([jsonFile(configPaths.providers, {}), jsonFile(configPaths.catalog, { models: [] })]);
      const brands = defaults.map(brand => ({ ...brand, warrantyUrl: safeUrl(overrides.brands?.find(b => b.id === brand.id)?.warrantyUrl) }));
      const models = (Array.isArray(catalog.models) ? catalog.models : []).map(model => publicModel(model, brands)).filter(Boolean);
      cachedConfig = { brands, models }; cachedSignature = signature;
    }
    const { brands, models } = cachedConfig;
    return { brands, models: [...models, ...[...discoveredModels.values()].filter(item => !models.some(model => model.id === item.id))] };
  }
  function json(res, status, value) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); }
  function sameOrigin(req) {
    if (!req.headers.origin) return;
    try {
      const current = new URL(req.headers.origin);
      if (origin ? current.origin !== new URL(origin).origin : current.host !== req.headers.host) throw new Error();
    } catch { throw new PublicError(403, '请从本站提交'); }
  }
  async function handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https:; media-src 'self' https:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    try {
      const url = new URL(req.url, 'http://localhost');
      const pathname = decodeURIComponent(url.pathname);
      if (req.method === 'GET' && pathname === '/healthz') return json(res, 200, { ok: true });
      if (pathname.startsWith('/api/')) {
        if (!['GET', 'POST'].includes(req.method)) throw new PublicError(405, '不支持此操作');
        if (req.method === 'POST') sameOrigin(req);
        const { brands, models } = await config();
        if (req.method === 'GET' && pathname === '/api/config') return json(res, 200, { brands, catalogCount: models.length });
        if (req.method === 'POST' && pathname === '/api/identify') {
          limit(req, 'identify', 50);
          const body = await readJson(req);
          const serialNumber = normalizeSerial(body.serialNumber);
          let brandId = typeof body.brandId === 'string' ? body.brandId : '';
          if (brandId && !brands.some(b => b.id === brandId)) throw new PublicError(400, '品牌未知，请选择品牌');
          const index = await jsonFile(configPaths.serialIndex, { mappings: [] });
          const hash = fingerprint(serialNumber);
          const match = Array.isArray(index.mappings) ? index.mappings.find(item => item.fingerprint === hash && (!brandId || item.brandId === brandId)) : null;
          const brandCandidates = guessBrands(serialNumber);
          if (!brandId && match) brandId = match.brandId;
          if (!brandId && brandCandidates.length === 1) brandId = brandCandidates[0];
          if (!brandId) return json(res, 200, { status: 'needs_brand', brandCandidates, message: '品牌未知，请选择品牌' });
          let resolved = null;
          try { resolved = await resolver({ serialNumber, brandId, signal: AbortSignal.timeout(12000) }); }
          catch { /* Never expose provider errors, serials or credentials in logs. */ }
          const warranty = publicWarranty(resolved?.warranty, serialNumber);
          const device = resolved?.device;
          const modelCode = providerText(device?.modelCode, serialNumber, 100);
          const deviceName = providerText(device?.displayName, serialNumber, 180);
          const machineType = providerText(device?.machineType, serialNumber, 40);
          const manufacturerSku = providerText(device?.manufacturerSku, serialNumber, 40);
          let model = resolved?.modelId ? models.find(item => item.id === resolved.modelId && item.brandId === brandId) : null;
          if (!model && modelCode && deviceName) {
            const brandModels = models.filter(item => item.brandId === brandId);
            const skuMatches = manufacturerSku ? brandModels.filter(item => item.manufacturerSku?.toUpperCase() === manufacturerSku.toUpperCase()) : [];
            const matches = skuMatches.length ? skuMatches : brandModels.filter(item =>
              (!manufacturerSku || !item.manufacturerSku) && (item.modelCode?.toUpperCase() === modelCode.toUpperCase() ||
                (machineType && item.machineTypes.includes(machineType.toUpperCase()))));
            if (matches.length === 1) model = matches[0];
            else {
              const id = `oem-${brandId}-${createHash('sha256').update((manufacturerSku || modelCode).toUpperCase()).digest('hex').slice(0, 24)}`;
              const productUrl = providerUrl(device.productUrl, serialNumber);
              model = publicModel({ id, brandId, displayName: deviceName, modelCode, manufacturerSku,
                configurationScope: '厂商序列号查询返回的型号；维修用料与插槽资料尚待补充。',
                sources: productUrl ? [{ title: '厂商产品资料', url: productUrl }] : [], verificationStatus: 'reference' }, brands);
              if (discoveredModels.size >= 3000) discoveredModels.delete(discoveredModels.keys().next().value);
              discoveredModels.set(id, model);
            }
          }
          if (model) return json(res, 200, { status: 'matched', brandId, model,
            device: deviceName && modelCode ? { displayName: deviceName, modelCode, machineType, manufacturerSku,
              officialWarranty: publicOfficialWarranty(device.officialWarranty, serialNumber, brandId, manufacturerSku),
              configuration: publicConfiguration(device.configuration, serialNumber) } : null,
            warranty, matchMethod: 'manufacturer' });
          if (match) {
            model = models.find(item => item.id === match.modelId && item.brandId === match.brandId);
            if (model) return json(res, 200, { status: 'matched', brandId: model.brandId, model, warranty, matchMethod: 'registered' });
          }
          const status = resolved?.status === 'not_found' ? 'not_found' : resolved?.status === 'not_configured' ? 'not_configured' : 'provider_unavailable';
          const message = status === 'not_found' ? '厂商未查到此序列号，请核对输入。' : status === 'not_configured' ? '该品牌的序列号与保修查询尚未接通。' : '厂商查询暂时不可用，请稍后重试。';
          return json(res, 200, { status, brandId, brandCandidates, warrantyUrl: brands.find(item => item.id === brandId)?.warrantyUrl, message });
        }
        if (req.method === 'GET' && pathname === '/api/models') {
          const brandId = url.searchParams.get('brandId');
          const search = (url.searchParams.get('q') || '').slice(0, 100).toLowerCase();
          const matches = models.filter(model => (!brandId || model.brandId === brandId) && [model.displayName, model.modelCode, model.configurationScope].some(value => String(value || '').toLowerCase().includes(search)));
          return json(res, 200, { models: matches.slice(0, 30).map(({ id, brandId: b, displayName, modelCode, year, configurationScope }) => ({ id, brandId: b, displayName, modelCode, year, configurationScope })) });
        }
        const route = pathname.match(/^\/api\/models\/([a-zA-Z0-9_-]+)(\/comments)?$/);
        if (route) {
          const model = models.find(item => item.id === route[1]);
          if (!model) throw new PublicError(404, '型号资料暂未收录');
          if (!route[2] && req.method === 'GET') return json(res, 200, { model });
          if (route[2] && req.method === 'GET') return json(res, 200, { comments: queryComments.all(model.id) });
          if (route[2] && req.method === 'POST') {
            limit(req, 'comment', 6);
            const body = await readJson(req);
            if (Object.keys(body).some(key => !['text', 'nickname'].includes(key))) throw new PublicError(400, '维修补充只支持文字');
            const text = typeof body.text === 'string' ? body.text.trim().replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '') : '';
            const nickname = typeof body.nickname === 'string' ? body.nickname.trim() : '访客';
            if (!text || [...text].length > 1000) throw new PublicError(400, '请输入 1–1000 字的维修补充');
            if ([...nickname].length > 30) throw new PublicError(400, '昵称最多 30 字');
            const comment = { id: randomUUID(), text, nickname: nickname || '访客', createdAt: new Date().toISOString() };
            addComment.run(comment.id, model.id, comment.text, comment.nickname, comment.createdAt);
            return json(res, 201, { comment });
          }
        }
        throw new PublicError(404, '接口不存在');
      }
      if (!['GET', 'HEAD'].includes(req.method)) throw new PublicError(405, '不支持此操作');
      if (pathname.includes('\0') || pathname.split(/[\\/]/).some(part => part.startsWith('.'))) throw new PublicError(404, '页面不存在');
      const requested = path.resolve(publicDir, '.' + (pathname === '/' ? '/index.html' : pathname));
      if (requested !== publicDir && !requested.startsWith(publicDir + path.sep)) throw new PublicError(404, '页面不存在');
      let resolved, info;
      try { resolved = await realpath(requested); info = await stat(resolved); } catch { throw new PublicError(404, '页面不存在'); }
      if (!resolved.startsWith(staticRoot + path.sep) || !info.isFile()) throw new PublicError(404, '页面不存在');
      const contentType = mime[path.extname(resolved).toLowerCase()];
      if (!contentType) throw new PublicError(404, '页面不存在');
      res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': info.size, 'Cache-Control': path.extname(resolved) === '.html' ? 'no-cache' : 'public, max-age=3600' });
      if (req.method === 'HEAD') return res.end();
      const stream = createReadStream(resolved);
      stream.on('error', () => res.destroy());
      stream.pipe(res);
    } catch (error) {
      if (res.headersSent) return res.destroy();
      const status = error instanceof PublicError ? error.status : 500;
      if (status === 429) res.setHeader('Retry-After', '60');
      json(res, status, { error: status === 500 ? '服务暂时不可用，请稍后重试' : error.message });
    }
  }
  const server = http.createServer(handle);
  server.requestTimeout = 20_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  return { server, fingerprint, dataDir, close: async () => { if (server.listening) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } db.close(); } };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = await createApp();
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 3000);
  app.server.listen(port, host, () => console.log(`柯基查询 listening on ${host}:${port}`));
  let stopping = false;
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, async () => { if (stopping) return; stopping = true; await app.close(); process.exit(0); });
}
