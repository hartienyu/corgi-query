import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdir, readFile, realpath, stat, writeFile, chmod } from 'node:fs/promises';
import { createReadStream, openSync, readSync, closeSync, readFileSync } from 'node:fs';
import { createHmac, createHash, randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { identify as identifyManufacturer } from './providers/index.mjs';
import { warrantyChannel, lookupFailure } from './providers/warranty-channels.mjs';
import { enrich as enrichRepairModel, ENRICHMENT_VERSION } from './enrichment/index.mjs';
import {createDataAccess,DataAccessError,contributionGuide,dataHash} from './data-access.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const defaults = [
  ['asus', '华硕 / ROG'], ['lenovo', '联想'], ['dell', '戴尔 / 外星人'],
  ['hp', '惠普'], ['apple', '苹果 / Apple'], ['acer', '宏碁'], ['msi', '微星'], ['xiaomi', '小米 / REDMI'],
  ['mechrevo', '机械革命'], ['gigabyte', '技嘉'], ['razer', '雷蛇 / Razer'], ['other', '其他品牌']
].map(([id, name]) => ({ id, name, warrantyUrl: warrantyChannel(id).url, globalWarrantyUrl: warrantyChannel(id).globalUrl || null, warrantyLookup: warrantyChannel(id).mode }));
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

const gpuType = value => ['integrated','discrete'].includes(value) ? value : null;
function integratedGpuMaterial(value) {
  // Compatibility for explicit catalog statements, never GPU-name heuristics
  // or a bare "无" that could mean the thermal information is simply absent.
  return typeof value === 'string' && /^(?:(?:集显|集成显卡|核显|无独显)(?:[，,；;：:\s（(]|$)|integrated(?:\s+(?:graphics|gpu))?(?:[\s,;:(]|$))/i.test(value.trim());
}
function graphicsProjection(model, configuration = null) {
  const modelType = gpuType(model.gpuType) || (integratedGpuMaterial(model.gpuTim) ? 'integrated' : null);
  const deviceType = gpuType(configuration?.gpuType);
  const type = modelType === 'discrete' || deviceType === 'discrete' ? 'discrete' : modelType || deviceType;
  const material = type === 'integrated' ? '无' : type === 'discrete' &&
    (integratedGpuMaterial(model.gpuTim) || model.gpuTim?.trim() === '无') ? null : model.gpuTim;
  return {...model,gpuType:type,gpuTim:material};
}

let modelStatsCache = null;
// 目录规模到十万级后，把 141k 条全量公开投影常驻内存要吃掉 200 MB 以上堆内存。
// 列表/搜索只需要身份字段，详情页一次只看一条，所以启动时只建身份索引 + 字节区间，
// 需要整条记录时再按区间从目录文件读回来投影。RSS 因此与记录总数基本脱钩。
function identityRow(value, brands) {
  if (!value || !modelIdPattern.test(value.id || '') || !brands.some(b => b.id === value.brandId)) return null;
  return {
    id: value.id, brandId: value.brandId,
    displayName: cleanText(value.displayName, 180) || value.id,
    modelCode: cleanText(value.modelCode, 100), year: Number.isInteger(value.year) ? value.year : null,
    manufacturerSku: cleanText(value.manufacturerSku, 40),
    configurationScope: cleanText(value.configurationScope, 600),
    machineTypes: Array.isArray(value.machineTypes) ? value.machineTypes.filter(v => typeof v === 'string' && /^[A-Z0-9-]{2,40}$/i.test(v)).map(v => v.toUpperCase()).slice(0, 30) : []
  };
}

function codeTableProjection(record, codeTable) {
  if (!record || !codeTable) return record;
  const memory = Array.isArray(codeTable.memoryType) ? codeTable.memoryType : null;
  const storage = Array.isArray(codeTable.ssdType) ? codeTable.ssdType : null;
  if (memory && Number.isInteger(record.mtCode)) record.memoryType = typeof memory[record.mtCode] === 'string' ? memory[record.mtCode] : null;
  if (storage && Number.isInteger(record.ssdCode)) record.ssdType = typeof storage[record.ssdCode] === 'string' ? storage[record.ssdCode] : null;
  delete record.mtCode; delete record.ssdCode;
  return record;
}

// 从 start（指向 '{' 或 '['）起跳到配对的闭合括号之后；跳过字符串与转义。
function objectEnd(buffer, start) {
  const length = buffer.length;
  let depth = 0; let inString = false; let escaped = false;
  for (let at = start; at < length; at += 1) {
    const c = buffer[at];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === 0x5c) escaped = true;
      else if (c === 0x22) inString = false;
      continue;
    }
    if (c === 0x22) { inString = true; continue; }
    if (c === 0x7b || c === 0x5b) depth += 1;
    else if (c === 0x7d || c === 0x5d) { depth -= 1; if (depth === 0) return at + 1; }
  }
  return -1;
}

const HINT_KEYS = ['manufacturerProductId', 'manufacturerProductKey', 'productLine', 'hpSupportModelId', 'hpSupportSeriesId'];
const EXTRA_KEYS = ['boardUrl', 'boardTitle', 'boardDocuments', 'biosKeys', 'diagnosticCodes', 'boardNumber', 'boardRevision'];
const CATALOG_INDEX_VERSION = '2';

// 目录到十万级后整份身份数组与查找表会常驻 200 MB 以上堆，
// 因此落盘到 dataDir/catalog-index.sqlite，启动与查询均按索引按需读取，RSS 压到 ~40-60 MB。
function openCatalogIndex(catalogFile, indexFile, catalogSignature, brands) {
  const db = new DatabaseSync(indexFile);
  db.exec('PRAGMA temp_store=MEMORY;');
  let fresh = false;
  try {
    const hasMeta = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta'").get();
    if (hasMeta) {
      const ver = db.prepare("SELECT v FROM meta WHERE k='ver'").get()?.v;
      const sig = db.prepare("SELECT v FROM meta WHERE k='sig'").get()?.v;
      if (ver === CATALOG_INDEX_VERSION && sig === catalogSignature) fresh = true;
    }
  } catch { fresh = false; }

  if (!fresh) {
    db.exec('PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF;');
    db.exec(`
      DROP TABLE IF EXISTS meta;
      DROP TABLE IF EXISTS models;
      DROP TABLE IF EXISTS mts;
      CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT);
      CREATE TABLE models (
        seq INTEGER PRIMARY KEY,
        id TEXT UNIQUE NOT NULL,
        brand_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        model_code TEXT,
        year INTEGER,
        manufacturer_sku TEXT,
        configuration_scope TEXT,
        machine_types TEXT NOT NULL,
        is_sku INTEGER NOT NULL,
        byte_start INTEGER NOT NULL,
        byte_end INTEGER NOT NULL,
        parent_id TEXT,
        product_key TEXT,
        hints_json TEXT,
        extras_json TEXT
      );
      CREATE TABLE mts (
        brand_id TEXT NOT NULL,
        mt TEXT NOT NULL,
        model_id TEXT NOT NULL,
        is_sku INTEGER NOT NULL
      );
    `);
    let codes = null;
    const byBrand = {};
    let platformCount = 0;
    let skuCount = 0;
    let buffer = null;
    try { buffer = readFileSync(catalogFile); } catch { buffer = null; }
    if (buffer) {
      const codesAt = buffer.indexOf(Buffer.from('"codes":'));
      if (codesAt >= 0) {
        const braceAt = buffer.indexOf(0x7b, codesAt);
        if (braceAt >= 0) {
          const end = objectEnd(buffer, braceAt);
          if (end > braceAt) { try { codes = JSON.parse(buffer.subarray(braceAt, end).toString('utf8')); } catch { codes = null; } }
        }
      }
      const needle = Buffer.from('"models":[');
      const startAt = buffer.indexOf(needle);
      if (startAt >= 0) {
        const insModel = db.prepare('INSERT OR REPLACE INTO models VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
        const insMt = db.prepare('INSERT INTO mts VALUES (?,?,?,?)');
        const byMt = new Map(), byMc = new Map(), byName = new Map();
        const addMap = (map, key, id) => { let set = map.get(key); if (!set) { set = new Set(); map.set(key, set); } set.add(id); };
        const length = buffer.length;
        let at = startAt + needle.length;
        let seq = 0;
        db.exec('BEGIN');
        while (at < length) {
          while (at < length) {
            const c = buffer[at];
            if (c === 0x2c || c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09) at += 1; else break;
          }
          if (buffer[at] !== 0x7b) break;
          const begin = at;
          const end = objectEnd(buffer, begin);
          if (end <= begin) break;
          at = end;
          let record;
          try { record = JSON.parse(buffer.subarray(begin, end).toString('utf8')); } catch { continue; }
          if (!record || typeof record.id !== 'string') continue;
          codeTableProjection(record, codes);
          const lite = identityRow(record, brands);
          if (!lite) continue;
          let hint = null; let hintCount = 0;
          for (const key of HINT_KEYS) {
            const value = cleanText(typeof record[key] === 'number' ? String(record[key]) : record[key], 160);
            if (value) { hint = hint || {}; hint[key] = value; hintCount += 1; }
          }
          let extra = null;
          for (const key of EXTRA_KEYS) {
            const value = record[key];
            if (value === undefined || value === null) continue;
            if (Array.isArray(value) && !value.length) continue;
            if (!Array.isArray(value) && typeof value === 'object' && !Object.keys(value).length) continue;
            extra = extra || {}; extra[key] = value;
          }
          const isSku = lite.manufacturerSku ? 1 : 0;
          const productKey = lite.brandId === 'lenovo' && !isSku && hint?.manufacturerProductKey ? hint.manufacturerProductKey.toUpperCase() : null;
          insModel.run(seq++, lite.id, lite.brandId, lite.displayName, lite.modelCode, lite.year, lite.manufacturerSku, lite.configurationScope, JSON.stringify(lite.machineTypes), isSku, begin, end, null, productKey, hintCount ? JSON.stringify(hint) : null, extra ? JSON.stringify(extra) : null);
          for (const mt of lite.machineTypes) insMt.run(lite.brandId, mt, lite.id, isSku);
          const entry = byBrand[lite.brandId] || (byBrand[lite.brandId] = { platform: 0, sku: 0 });
          if (isSku) { skuCount += 1; entry.sku += 1; }
          else {
            platformCount += 1; entry.platform += 1;
            for (const mt of lite.machineTypes) addMap(byMt, `${lite.brandId}|${mt}`, lite.id);
            if (lite.modelCode) addMap(byMc, `${lite.brandId}|${lite.modelCode.toUpperCase()}`, lite.id);
            if (lite.displayName) addMap(byName, `${lite.brandId}|${lite.displayName.trim().toLowerCase()}`, lite.id);
          }
        }
        if (skuCount > 0 && platformCount > 0) {
          const updParent = db.prepare('UPDATE models SET parent_id = ? WHERE id = ?');
          const skuIter = db.prepare('SELECT id, brand_id, display_name, model_code, manufacturer_sku, machine_types FROM models WHERE is_sku = 1').iterate();
          for (const m of skuIter) {
            const b = m.brand_id;
            const cands = new Set();
            let mts = [];
            try { mts = JSON.parse(m.machine_types); } catch { mts = []; }
            if (b === 'lenovo' && m.manufacturer_sku && m.manufacturer_sku.length >= 4) mts.push(m.manufacturer_sku.slice(0, 4).toUpperCase());
            for (const mt of mts) { const s = byMt.get(`${b}|${String(mt).toUpperCase()}`); if (s) for (const id of s) cands.add(id); }
            let pid = null;
            if (cands.size === 1) pid = [...cands][0];
            else if (m.model_code) {
              const s = byMc.get(`${b}|${m.model_code.toUpperCase()}`);
              if (s && s.size === 1) pid = [...s][0];
            }
            if (!pid) {
              const dn = (m.display_name || '').split(' / ')[0].trim().toLowerCase();
              if (dn) {
                const s = byName.get(`${b}|${dn}`) || (b === 'lenovo' ? byName.get(`${b}|lenovo ${dn}`) : null);
                if (s && s.size === 1) pid = [...s][0];
              }
            }
            if (pid) updParent.run(pid, m.id);
          }
        }
        db.exec('COMMIT');
      }
    }
    db.exec(`
      CREATE INDEX idx_models_brand_sku ON models(brand_id, is_sku, seq);
      CREATE INDEX idx_models_sku ON models(is_sku, seq);
      CREATE INDEX idx_models_sku_val ON models(brand_id, manufacturer_sku COLLATE NOCASE) WHERE manufacturer_sku IS NOT NULL;
      CREATE INDEX idx_models_code ON models(brand_id, model_code COLLATE NOCASE, is_sku) WHERE model_code IS NOT NULL;
      CREATE INDEX idx_models_pk ON models(product_key) WHERE product_key IS NOT NULL;
      CREATE INDEX idx_mts ON mts(brand_id, mt, is_sku);
    `);
    const insMeta = db.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)');
    insMeta.run('ver', CATALOG_INDEX_VERSION);
    insMeta.run('sig', catalogSignature);
    insMeta.run('codes', JSON.stringify(codes));
    insMeta.run('stats', JSON.stringify({ platform: platformCount, sku: skuCount, total: platformCount + skuCount, byBrand }));
  }

  const getMeta = k => { try { const r = db.prepare('SELECT v FROM meta WHERE k = ?').get(k); return r ? JSON.parse(r.v) : null; } catch { return null; } };
  const codes = getMeta('codes');
  const stats = getMeta('stats') || { platform: 0, sku: 0, total: 0, byBrand: {} };
  const stmts = {
    hasId: db.prepare('SELECT 1 FROM models WHERE id = ?'),
    getSpan: db.prepare('SELECT byte_start, byte_end FROM models WHERE id = ?'),
    getHint: db.prepare('SELECT hints_json FROM models WHERE id = ?'),
    getExtra: db.prepare('SELECT extras_json FROM models WHERE id = ?'),
    getParent: db.prepare('SELECT parent_id FROM models WHERE id = ?'),
    bySku: db.prepare('SELECT id, brand_id, display_name, model_code, year, manufacturer_sku, configuration_scope, machine_types FROM models WHERE brand_id = ? AND manufacturer_sku = ? COLLATE NOCASE LIMIT 2'),
    byCodeAll: db.prepare('SELECT id, brand_id, display_name, model_code, year, manufacturer_sku, configuration_scope, machine_types FROM models WHERE brand_id = ? AND model_code = ? COLLATE NOCASE LIMIT 2'),
    byCodePlat: db.prepare('SELECT id, brand_id, display_name, model_code, year, manufacturer_sku, configuration_scope, machine_types FROM models WHERE brand_id = ? AND model_code = ? COLLATE NOCASE AND is_sku = 0 LIMIT 2'),
    byMtAll: db.prepare('SELECT DISTINCT m.id, m.brand_id, m.display_name, m.model_code, m.year, m.manufacturer_sku, m.configuration_scope, m.machine_types FROM mts t JOIN models m ON m.id = t.model_id WHERE t.brand_id = ? AND t.mt = ? LIMIT 2'),
    byMtPlat: db.prepare('SELECT DISTINCT m.id, m.brand_id, m.display_name, m.model_code, m.year, m.manufacturer_sku, m.configuration_scope, m.machine_types FROM mts t JOIN models m ON m.id = t.model_id WHERE t.brand_id = ? AND t.mt = ? AND t.is_sku = 0 LIMIT 2'),
    byProductKey: db.prepare('SELECT id, brand_id, display_name, model_code, year, manufacturer_sku, configuration_scope, machine_types FROM models WHERE product_key = ?'),
    allIds: db.prepare('SELECT id FROM models ORDER BY seq')
  };
  const rowToLite = r => r ? {
    id: r.id, brandId: r.brand_id, displayName: r.display_name, modelCode: r.model_code,
    year: r.year, manufacturerSku: r.manufacturer_sku, configurationScope: r.configuration_scope,
    machineTypes: r.machine_types ? JSON.parse(r.machine_types) : []
  } : null;

  return {
    db, codes, stats, stmts, rowToLite,
    hasId: id => typeof id === 'string' && Boolean(stmts.hasId.get(id)),
    getSpan: id => { if (typeof id !== 'string') return null; const r = stmts.getSpan.get(id); return r ? [r.byte_start, r.byte_end] : null; },
    getHint: id => { if (typeof id !== 'string') return null; const r = stmts.getHint.get(id); return r?.hints_json ? JSON.parse(r.hints_json) : null; },
    getExtra: id => { if (typeof id !== 'string') return null; const r = stmts.getExtra.get(id); return r?.extras_json ? JSON.parse(r.extras_json) : null; },
    getParent: id => typeof id === 'string' ? (stmts.getParent.get(id)?.parent_id || null) : null,
    close: () => { try { db.close(); } catch { /* 已关闭 */ } }
  };
}

function catalogReader(file) {
  let fd = null;
  return {
    read(span) {
      if (fd === null) fd = openSync(file, 'r');
      const size = span[1] - span[0];
      const buffer = Buffer.allocUnsafe(size);
      let read = 0;
      while (read < size) {
        const got = readSync(fd, buffer, read, size - read, span[0] + read);
        if (!got) break;
        read += got;
      }
      return JSON.parse(buffer.subarray(0, read).toString('utf8'));
    },
    close() { if (fd !== null) { try { closeSync(fd); } catch { /* 已关闭 */ } fd = null; } }
  };
}

function loadModel(lazy, id) {
  if (!lazy) return null;
  const overlay = lazy.overlays.get(id);
  const span = lazy.idx.getSpan(id);
  if (!span && !overlay) return null;
  let record = null;
  if (span) { try { record = lazy.reader.read(span); } catch { record = null; } }
  if (record && overlay) record = { ...record, ...overlay, id };
  if (!record) record = overlay;
  return publicModel(codeTableProjection(record, lazy.codeTable), lazy.brands);
}

function mergedCatalogStats(baseStats, extraModels) {
  if (!extraModels.length) return baseStats;
  const byBrand = Object.fromEntries(Object.entries(baseStats.byBrand).map(([k, v]) => [k, { ...v }]));
  let platform = baseStats.platform;
  let sku = baseStats.sku;
  for (const model of extraModels) {
    const entry = byBrand[model.brandId] || (byBrand[model.brandId] = { platform: 0, sku: 0 });
    if (model.manufacturerSku) { sku += 1; entry.sku += 1; } else { platform += 1; entry.platform += 1; }
  }
  return { platform, sku, total: platform + sku, byBrand };
}

function publicModel(value, brands) {
  if (!value || !modelIdPattern.test(value.id || '') || !brands.some(b => b.id === value.brandId)) return null;
  const slots = v => Number.isInteger(v) && v >= 0 && v <= 16 ? v : null;
  const links = list => Array.isArray(list) ? list.slice(0, 20).flatMap(item => {
    const url = safeUrl(item?.url);
    return url ? [{ title: cleanText(item.title, 160) || '资料链接', url, kind: cleanText(item.kind, 40), timestamp: cleanText(item.timestamp, 40), reviewedAt: cleanText(item.reviewedAt, 40), scope: cleanText(item.scope, 500),
      ...(['factory','official_repair_reference','official_specification'].includes(item.evidenceLevel) || item.evidenceLevel === 'community_guide' && communityGuideUrl(item.url) ? {evidenceLevel:item.evidenceLevel} : {}) }] : [];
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
  return graphicsProjection({
    id: value.id, brandId: value.brandId,
    displayName: cleanText(value.displayName, 180) || value.id,
    modelCode: cleanText(value.modelCode, 100), year: Number.isInteger(value.year) ? value.year : null,
    manufacturerSku: cleanText(value.manufacturerSku, 40),
    configurationScope: cleanText(value.configurationScope, 600),
    machineTypes: Array.isArray(value.machineTypes) ? value.machineTypes.filter(v => typeof v === 'string' && /^[A-Z0-9-]{2,40}$/i.test(v)).map(v => v.toUpperCase()).slice(0, 30) : [],
    cpuTim: cleanText(value.cpuTim, 180), gpuTim: cleanText(value.gpuTim, 180), gpuType: gpuType(value.gpuType),
    invertedMotherboard: typeof value.invertedMotherboard === 'boolean' ? value.invertedMotherboard : null,
    batteryConnector: connector,
    memorySlotsTotal: slots(value.memorySlotsTotal), ssdSlotsTotal: slots(value.ssdSlotsTotal),
    memorySlotsScope: null,
    memoryType: cleanText(value.memoryType, 180), ssdType: cleanText(value.ssdType, 240),
    warrantyUrl: safeUrl(value.warrantyUrl) || brands.find(b => b.id === value.brandId)?.warrantyUrl || null,
    sources: links(value.sources), resources: links(value.resources), images,
    verificationStatus: ['verified', 'reference', 'unverified', 'conflict'].includes(value.verificationStatus) ? value.verificationStatus : 'unverified'
  });
}

function evidenceAttachments(value) {
  if (!value || typeof value !== 'object') return { boardDocuments: [], biosKeys: null, diagnosticCodes: [], boardNumber: null, boardRevision: null };
  const compactUrl = safeUrl(value.boardUrl);
  const boardDocuments = Array.isArray(value.boardDocuments) ? value.boardDocuments.slice(0, 30).flatMap(item => {
    const url = safeUrl(item?.url);
    return url ? [{ title: cleanText(item.title, 160) || '官方文档', kind: cleanText(item.kind, 40), scope: cleanText(item.scope, 300), url }] : [];
  }) : compactUrl ? [{ title: cleanText(value.boardTitle, 160) || '官方文档', kind: 'service_manual', scope: '', url: compactUrl }] : [];
  const biosKeys = value.biosKeys && typeof value.biosKeys === 'object' ? {
    setup: cleanText(value.biosKeys.setup, 240), bootMenu: cleanText(value.biosKeys.bootMenu, 240),
    ...(cleanText(value.biosKeys.recovery, 240) ? { recovery: cleanText(value.biosKeys.recovery, 240) } : {})
  } : null;
  const diagnosticCodes = Array.isArray(value.diagnosticCodes) ? value.diagnosticCodes.slice(0, 25).flatMap(item => {
    const code = cleanText(item?.code, 60);
    return code ? [{ code, description: cleanText(item.description, 200), sourceUrl: safeUrl(item.sourceUrl) }] : [];
  }) : [];
  const boardNumber = cleanText(value.boardNumber, 80);
  const boardRevision = cleanText(value.boardRevision, 40);
  return { boardDocuments, biosKeys, diagnosticCodes, boardNumber, boardRevision };
}

function presentModel(model, index) {
  const ownExtras = evidenceAttachments(index.config.idx.getExtra(model.id));
  const parentId = index.config.idx.getParent(model.id) || null;
  if (!parentId || parentId === model.id) return { ...model, ...ownExtras };
  const parent = loadModel(index.config.lazy, parentId);
  const parentExtras = evidenceAttachments(index.config.idx.getExtra(parentId));
  if (!parent) return { ...model, ...ownExtras };
  const mergeBy = (a, b, keyFn, cap) => {
    const seen = new Set();
    const out = [];
    for (const item of [...(a || []), ...(b || [])]) {
      const k = keyFn(item);
      if (!k || seen.has(k)) continue;
      seen.add(k); out.push(item);
      if (out.length >= cap) break;
    }
    return out;
  };
  return {
    ...model,
    invertedMotherboard: model.invertedMotherboard ?? parent.invertedMotherboard,
    batteryConnector: model.batteryConnector || parent.batteryConnector,
    images: mergeBy(model.images, parent.images, x => x?.url, 12),
    resources: mergeBy(model.resources, parent.resources, x => x?.url, 20),
    boardDocuments: mergeBy(ownExtras.boardDocuments, parentExtras.boardDocuments, x => x?.url, 30),
    biosKeys: ownExtras.biosKeys || parentExtras.biosKeys,
    diagnosticCodes: ownExtras.diagnosticCodes.length ? ownExtras.diagnosticCodes : parentExtras.diagnosticCodes,
    boardNumber: ownExtras.boardNumber || parentExtras.boardNumber,
    boardRevision: ownExtras.boardRevision || parentExtras.boardRevision,
    parentPlatform: { id: parent.id, displayName: parent.displayName }
  };
}

function providerText(value, serial, maximum = 180) {
  const text = cleanText(value, maximum);
  return text && (!serial || !text.toUpperCase().includes(serial)) ? text : null;
}

// Research exports retain complete original evidence rather than the compact
// text limits used by the public result cards. Runtime facts fill missing items.
function researchProjection(available,stored={}) {
  const result={...available,...stored};
  for(const [key,value] of Object.entries(available)) if(stored[key]===undefined||stored[key]===null||stored[key]==='') result[key]=value;
  for(const key of ['sources','resources','images']) {
    const seen=new Set();
    result[key]=[...(Array.isArray(stored[key])?stored[key]:[]),...(available[key]||[])].filter(item=>{
      const identity=JSON.stringify([item?.url,item?.kind,item?.scope,item?.evidenceLevel]);
      if(seen.has(identity))return false;seen.add(identity);return true;
    });
  }
  return result;
}

function providerUrl(value, serial) {
  const url = safeUrl(value);
  try {
    let decoded = url;
    for (let count = 0; decoded && count < 5; count++) {
      if (serial && decoded.toUpperCase().includes(serial)) return null;
      const next = decodeURIComponent(decoded);
      if (next === decoded) return url;
      decoded = next;
    }
    return null;
  } catch { return null; }
}

function oemModelId(brandId, value) {
  return `oem-${brandId}-${createHash('sha256').update(value.toUpperCase()).digest('hex').slice(0, 24)}`;
}

function enrichmentKey(identity) {
  return createHash('sha256').update(JSON.stringify([identity.brandId,identity.modelCode,
    identity.manufacturerSku,identity.machineType].map(value => value?.toUpperCase() || ''))).digest('hex');
}

function hasMaterial(value) { return typeof value === 'string' && Boolean(value.trim()); }

const repairTextFields = ['cpuTim','gpuTim','memoryType','ssdType'];
const repairSlotFields = ['memorySlotsTotal','ssdSlotsTotal'];
const validSlotCount = value => Number.isInteger(value) && value >= 0 && value <= 16;
function missingRepair(model) {
  const resources = model.resources || [];
  return [...repairTextFields.filter(key => !(key === 'gpuTim' && model.gpuType === 'integrated') && !hasMaterial(model[key])),
    ...(!gpuType(model.gpuType) ? ['gpuType'] : []), ...repairSlotFields.filter(key => !validSlotCount(model[key]) || key === 'memorySlotsTotal' && model.memorySlotsScope),
    ...(!resources.some(item => ['manual','manuals'].includes(item.kind)) ? ['manual'] : []),
    ...(!resources.some(item => item.kind === 'specification') ? ['specification'] : []),
    ...(!resources.some(item => item.kind === 'guide' && communityGuideUrl(item.url)) ? ['guide'] : [])];
}
function communityGuideUrl(value) {
  try {
    // Canonical guide links only: no credentials, explicit port, query, fragment,
    // API, Answers, category or shop URLs. Nothing from this host is OEM evidence.
    if (typeof value !== 'string' || !/^https:\/\/(?:www\.)?ifixit\.com\//i.test(value)) return false;
    const url = new URL(value);
    const match = /^\/Guide\/([^/]{1,600})\/([1-9]\d{0,11})\/?$/.exec(url.pathname);
    if (!match || url.username || url.password || url.port || url.search || url.hash) return false;
    return !/[\/\\\u0000-\u001f\u007f]/.test(decodeURIComponent(match[1]));
  } catch { return false; }
}
function ifixitHost(value) {
  try { return ['ifixit.com','www.ifixit.com'].includes(new URL(value).hostname.toLowerCase()); }
  catch { return false; }
}
function officialDocumentUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && (!url.port || url.port === '443') &&
      ['download.lenovo.com','psref.lenovo.com','psrefstuff.lenovo.com','support.lenovo.com','pcsupport.lenovo.com',
        'newsupport.lenovo.com.cn','iknow.lenovo.com','iknow.lenovo.com.cn','chinakb.lenovo.com.cn','support.hp.com','h10032.www1.hp.com',
        'h20195.www2.hp.com','kaas.hpcloud.hp.com','www8.hp.com','www.hp.com','dlcdnets.asus.com','dlcdnwebimgs.asus.com','www.asus.com','rog.asus.com',
        'dl.dell.com','downloads.dell.com','www.dell.com','global-download.acer.com','www.acer.com','download.msi.com','www.msi.com','storage-asset.msi.com'].includes(url.hostname.toLowerCase());
  } catch { return false; }
}
function mergeRepairFields(model, fields = {}, sources = [], resources = []) {
  model = graphicsProjection(model);
  const added = Object.fromEntries([...repairTextFields.filter(key => !(key === 'gpuTim' && model.gpuType === 'integrated') && !hasMaterial(model[key]) && hasMaterial(fields[key])),
    ...repairSlotFields.filter(key => (!validSlotCount(model[key]) || key === 'memorySlotsTotal' && model.memorySlotsScope) && validSlotCount(fields[key]))].map(key => [key,fields[key]]));
  if (Object.hasOwn(added,'memorySlotsTotal')) added.memorySlotsScope = null;
  if (!gpuType(model.gpuType) && gpuType(fields.gpuType)) added.gpuType = fields.gpuType;
  if (!Object.keys(added).length && !resources.length) return model;
  const seen = new Set();
  const combined = [...model.sources,...sources].filter(source => {
    const key = JSON.stringify([source.url,source.scope,source.evidenceLevel]);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  }).slice(0,40);
  const resourceUrls = new Set();
  const combinedResources = [...model.resources,...resources].filter(resource => {
    if (resourceUrls.has(resource.url)) return false;
    resourceUrls.add(resource.url); return true;
  }).slice(0,40);
  return graphicsProjection({...model,...added,sources:combined,resources:combinedResources});
}

function safeEnrichment(value, serial) {
  const sources = Array.isArray(value?.sources) ? value.sources.slice(0,20).flatMap(source => {
    const url = providerUrl(source?.url,serial);
    const scope = providerText(source?.scope,serial,1000);
    if (!url || !scope || !['factory','official_repair_reference','official_specification','community_guide'].includes(source?.evidenceLevel) ||
        (source.evidenceLevel === 'community_guide' ? !communityGuideUrl(source.url) : ifixitHost(url)) ||
        source.evidenceLevel === 'official_specification' && !officialDocumentUrl(url)) return [];
    return [{title:providerText(source.title,serial,160) || '维修资料来源',url,scope,evidenceLevel:source.evidenceLevel}];
  }) : [];
  const fields = {};
  if (sources.some(source => ['factory','official_repair_reference'].includes(source.evidenceLevel))) for (const key of ['cpuTim','gpuTim']) {
    const text = providerText(value?.fields?.[key],serial,180);
    // A repair recommendation must stay visibly distinct from factory TIM.
    if (hasMaterial(text) && (sources.some(source => source.evidenceLevel === 'factory') || /维修参考|维修用料/.test(text))) fields[key] = text;
  }
  if (sources.some(source => source.evidenceLevel === 'official_specification')) {
    if (gpuType(value?.fields?.gpuType)) fields.gpuType = value.fields.gpuType;
    for (const key of repairSlotFields) if (validSlotCount(value?.fields?.[key])) fields[key] = value.fields[key];
    for (const [key,maximum] of [['memoryType',180],['ssdType',240]]) {
      const text = providerText(value?.fields?.[key],serial,maximum);
      if (text) fields[key] = text;
    }
  }
  const resources = sources.length && Array.isArray(value?.resources) ? value.resources.slice(0,20).flatMap(item => {
    const url = providerUrl(item?.url,serial), scope = providerText(item?.scope,serial,1000);
    if (!url || !scope) return [];
    if (item?.kind === 'guide') {
      if (!communityGuideUrl(item.url) || !sources.some(source => source.evidenceLevel === 'community_guide' && source.url === url)) return [];
    } else if (!officialDocumentUrl(url) || !['manual','manuals','specification','product'].includes(item?.kind)) return [];
    return [{title:providerText(item.title,serial,160) || (item.kind === 'guide' ? 'iFixit 拆机指南' : '官方资料'),url,kind:item.kind,scope}];
  }) : [];
  const enriched = Object.keys(fields).length || resources.length;
  const status = enriched ? 'enriched' : ['not_found','unsupported','unavailable'].includes(value?.status) ? value.status : 'not_found';
  return {status,fields,resources,sources:enriched ? sources : []};
}

function exactCatalogMatch(identity, extraModels, idx) {
  const b = identity.brandId;
  const sku = identity.manufacturerSku?.toUpperCase();
  if (sku) {
    const hits = idx.stmts.bySku.all(b, sku).map(idx.rowToLite);
    for (const m of extraModels) if (m.brandId === b && m.manufacturerSku?.toUpperCase() === sku) hits.push(m);
    if (hits.length) return hits.length === 1 ? hits[0] : null;
  }
  const code = identity.modelCode?.toUpperCase();
  if (code) {
    const hits = (sku ? idx.stmts.byCodePlat : idx.stmts.byCodeAll).all(b, code).map(idx.rowToLite);
    for (const m of extraModels) if (m.brandId === b && (!sku || !m.manufacturerSku) && m.modelCode?.toUpperCase() === code) hits.push(m);
    if (hits.length) return hits.length === 1 ? hits[0] : null;
  }
  const mt = identity.machineType?.toUpperCase();
  if (mt) {
    const hits = (sku ? idx.stmts.byMtPlat : idx.stmts.byMtAll).all(b, mt).map(idx.rowToLite);
    for (const m of extraModels) if (m.brandId === b && (!sku || !m.manufacturerSku) && m.machineTypes.includes(mt)) hits.push(m);
    return hits.length === 1 ? hits[0] : null;
  }
  return null;
}

function specificationCatalogMatch(identity, extraModels, idx, enrichment) {
  // The official adapter emits this pair only after the PSREF document's body
  // matches the resolved platform. A support marketing name alone is no bridge.
  if (identity.brandId !== 'lenovo' || identity.manufacturerSku || !enrichment) return null;
  const keys = new Set();
  for (const product of enrichment.resources || []) {
    if (product.kind !== 'product') continue;
    let key;
    try {
      const url = new URL(product.url);
      if (url.protocol !== 'https:' || url.hostname !== 'psref.lenovo.com' || url.search || url.hash) continue;
      key = /^\/product\/([A-Za-z0-9_]+)\/?$/.exec(url.pathname)?.[1];
    } catch { continue; }
    if (!key) continue;
    const expectedPath = new RegExp(`^/syspool/Sys/PDF/[A-Za-z0-9_]+/${key}/${key}_Spec\\.(?:html?|pdf)$`, 'i');
    const specification = (enrichment.resources || []).find(resource => {
      if (resource.kind !== 'specification') return false;
      try { const url = new URL(resource.url); return url.protocol === 'https:' && url.hostname === 'psref.lenovo.com' && !url.search && expectedPath.test(url.pathname); }
      catch { return false; }
    });
    if (specification && (enrichment.sources || []).some(source => source.evidenceLevel === 'official_specification' && source.url === specification.url)) keys.add(key.toUpperCase());
  }
  if (keys.size !== 1) return null;
  const [key] = keys;
  const candidates = idx.stmts.byProductKey.all(key).map(idx.rowToLite);
  for (const m of extraModels) if (m.brandId === 'lenovo' && !m.manufacturerSku && m.manufacturerProductKey?.toUpperCase() === key) candidates.push(m);
  const matches = candidates.filter(model => !model.machineTypes.length || identity.machineType && model.machineTypes.includes(identity.machineType.toUpperCase()));
  return matches.length === 1 ? matches[0] : null;
}

function configurationSlotFact(configuration, identity) {
  // Only an explicitly named physical slot count from the official response is
  // reusable. Capacity, installed modules and other configuration stay private
  // to this response. A saved fact remains scoped to its public OEM identity.
  if (identity?.brandId !== 'lenovo' || !validSlotCount(configuration?.memorySlotsTotal)) return null;
  try {
    const url = new URL(configuration.sourceUrl);
    if (url.origin !== 'https://newsupport.lenovo.com.cn' || url.pathname !== '/deviceDeploy.html' || url.search || url.hash) return null;
  } catch { return null; }
  return {count:configuration.memorySlotsTotal,sourceUrl:configuration.sourceUrl};
}

function oemIdentityKey(identity) {
  return createHash('sha256').update(JSON.stringify([identity.brandId,identity.displayName,
    identity.modelCode,identity.manufacturerSku,identity.machineType].map(value => value?.toUpperCase() || ''))).digest('hex');
}

function publicConfiguration(value, serial) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return {
    cpu: providerText(value.cpu, serial, 240), gpu: providerText(value.gpu, serial, 240),
    gpuType: gpuType(value.gpuType),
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

function commentInput(body, previousNickname = '访客') {
  if (Object.keys(body).some(key => !['text','nickname'].includes(key))) throw new PublicError(400, '维修补充只支持文字');
  const text = typeof body.text === 'string' ? body.text.trim().replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '') : '';
  if (!text || [...text].length > 1000) throw new PublicError(400, '请输入 1–1000 字的维修补充');
  if (body.nickname !== undefined && typeof body.nickname !== 'string') throw new PublicError(400, '请输入文字昵称');
  const nickname = body.nickname === undefined ? previousNickname : body.nickname.replace(/[\u0000-\u001F\u007F]/g, '').trim() || '访客';
  if ([...nickname].length > 30) throw new PublicError(400, '昵称最多 30 字');
  return {text,nickname};
}

function publicComment(row) {
  return {id:row.id,text:row.text,nickname:row.nickname,createdAt:row.createdAt,
    updatedAt:row.updatedAt || null,deletedAt:row.deletedAt || null};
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
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS comments (id TEXT PRIMARY KEY, model_id TEXT NOT NULL, text TEXT NOT NULL, nickname TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS comments_model_date ON comments(model_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS discovered_models (
      id TEXT PRIMARY KEY, brand_id TEXT NOT NULL, display_name TEXT NOT NULL, model_code TEXT NOT NULL,
      manufacturer_sku TEXT, machine_type TEXT, product_url TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS discovered_models_brand ON discovered_models(brand_id);
    CREATE TABLE IF NOT EXISTS oem_identities (
      identity_key TEXT PRIMARY KEY, brand_id TEXT NOT NULL, display_name TEXT NOT NULL, model_code TEXT NOT NULL,
      manufacturer_sku TEXT, machine_type TEXT, discovered_id TEXT NOT NULL, canonical_id TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS oem_identities_canonical ON oem_identities(canonical_id);
    CREATE INDEX IF NOT EXISTS oem_identities_brand ON oem_identities(brand_id);
    CREATE TABLE IF NOT EXISTS model_configuration_facts (
      identity_key TEXT PRIMARY KEY, memory_slots_total INTEGER NOT NULL CHECK(memory_slots_total BETWEEN 0 AND 16),
      source_url TEXT NOT NULL, checked_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS model_aliases (
      alias_id TEXT NOT NULL, identity_key TEXT NOT NULL, PRIMARY KEY(alias_id, identity_key));
    CREATE INDEX IF NOT EXISTS model_aliases_identity ON model_aliases(identity_key);
    CREATE TABLE IF NOT EXISTS model_enrichments (
      cache_key TEXT PRIMARY KEY, brand_id TEXT NOT NULL, model_code TEXT NOT NULL,
      manufacturer_sku TEXT, machine_type TEXT, canonical_id TEXT NOT NULL,
      status TEXT NOT NULL, fields_json TEXT NOT NULL, sources_json TEXT NOT NULL,
      provider_version TEXT NOT NULL, last_checked TEXT NOT NULL, retry_after TEXT);
    CREATE INDEX IF NOT EXISTS model_enrichments_canonical ON model_enrichments(canonical_id);
    CREATE TABLE IF NOT EXISTS comment_revisions (
      id TEXT PRIMARY KEY, comment_id TEXT NOT NULL, model_id TEXT NOT NULL,
      text TEXT NOT NULL, nickname TEXT NOT NULL, created_at TEXT NOT NULL,
      updated_at TEXT, deleted_at TEXT, recorded_at TEXT NOT NULL,
      action TEXT NOT NULL CHECK(action IN ('edit','delete','restore')));
    CREATE INDEX IF NOT EXISTS comment_revisions_comment ON comment_revisions(comment_id,recorded_at);`);
  const commentColumns = new Set(db.prepare('PRAGMA table_info(comments)').all().map(column => column.name));
  for (const column of ['updated_at','deleted_at']) if (!commentColumns.has(column)) db.exec(`ALTER TABLE comments ADD COLUMN ${column} TEXT`);
  const enrichmentColumns = new Set(db.prepare('PRAGMA table_info(model_enrichments)').all().map(column => column.name));
  if (!enrichmentColumns.has('resources_json')) db.exec("ALTER TABLE model_enrichments ADD COLUMN resources_json TEXT NOT NULL DEFAULT '[]'");
  await chmod(dbPath, 0o600).catch(() => {});
  const commentModelPredicate = `(model_id = ? OR model_id IN (
      SELECT aliases.alias_id FROM model_aliases aliases JOIN oem_identities identities ON identities.identity_key = aliases.identity_key
      GROUP BY aliases.alias_id HAVING COUNT(DISTINCT identities.canonical_id) = 1 AND MIN(identities.canonical_id) = ?))`;
  const queryComments = db.prepare(`SELECT id, text, nickname, created_at AS createdAt,
    updated_at AS updatedAt, deleted_at AS deletedAt FROM comments
    WHERE deleted_at IS NULL AND ${commentModelPredicate}
    ORDER BY created_at DESC, rowid DESC LIMIT 20`);
  const addComment = db.prepare('INSERT INTO comments (id, model_id, text, nickname, created_at) VALUES (?, ?, ?, ?, ?)');
  const findComment = db.prepare(`SELECT id, model_id AS modelId, text, nickname, created_at AS createdAt,
    updated_at AS updatedAt, deleted_at AS deletedAt FROM comments WHERE id = ? AND ${commentModelPredicate}`);
  const saveCommentRevision = db.prepare(`INSERT INTO comment_revisions
    (id,comment_id,model_id,text,nickname,created_at,updated_at,deleted_at,recorded_at,action) VALUES (?,?,?,?,?,?,?,?,?,?)`);
  const editComment = db.prepare('UPDATE comments SET text = ?, nickname = ?, updated_at = ? WHERE id = ?');
  const setCommentDeleted = db.prepare('UPDATE comments SET deleted_at = ?, updated_at = ? WHERE id = ?');
  function mutateComment(modelId, commentId, action, body) {
    if (action !== 'edit' && Object.keys(body).length) throw new PublicError(400, '此操作不需要额外字段');
    db.exec('BEGIN IMMEDIATE');
    try {
      const before = findComment.get(commentId,modelId,modelId);
      if (!before || action === 'edit' && before.deletedAt) throw new PublicError(404, '留言不存在');
      const input = action === 'edit' ? commentInput(body,before.nickname) : null;
      const changed = action === 'edit' ? input.text !== before.text || input.nickname !== before.nickname :
        action === 'delete' ? !before.deletedAt : Boolean(before.deletedAt);
      let after = before;
      if (changed) {
        const now = new Date().toISOString();
        saveCommentRevision.run(randomUUID(),before.id,before.modelId,before.text,before.nickname,before.createdAt,
          before.updatedAt,before.deletedAt,now,action);
        if (action === 'edit') {
          editComment.run(input.text,input.nickname,now,before.id);
          after = {...before,...input,updatedAt:now};
        } else {
          const deletedAt = action === 'delete' ? now : null;
          setCommentDeleted.run(deletedAt,now,before.id);
          after = {...before,updatedAt:now,deletedAt};
        }
      }
      db.exec('COMMIT');
      return publicComment(after);
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  const readDiscovered = db.prepare(`SELECT id, brand_id AS brandId, display_name AS displayName, model_code AS modelCode,
    manufacturer_sku AS manufacturerSku, machine_type AS machineType, product_url AS productUrl FROM discovered_models ORDER BY created_at, id`);
  const readIdentities = db.prepare(`SELECT identity_key AS identityKey, brand_id AS brandId, display_name AS displayName,
    model_code AS modelCode, manufacturer_sku AS manufacturerSku, machine_type AS machineType,
    discovered_id AS discoveredId, canonical_id AS canonicalId FROM oem_identities ORDER BY created_at, identity_key`);
  const saveConfigurationSlots = db.prepare(`INSERT INTO model_configuration_facts(identity_key,memory_slots_total,source_url,checked_at)
    VALUES (?,?,?,?) ON CONFLICT(identity_key) DO UPDATE SET memory_slots_total=excluded.memory_slots_total,
    source_url=excluded.source_url,checked_at=excluded.checked_at`);
  const readConfigurationSlots = db.prepare(`SELECT i.brand_id AS brandId,i.model_code AS modelCode,
    i.manufacturer_sku AS manufacturerSku,i.machine_type AS machineType,f.memory_slots_total AS count,
    f.source_url AS sourceUrl,f.checked_at AS checkedAt FROM model_configuration_facts f
    JOIN oem_identities i ON i.identity_key=f.identity_key WHERE i.canonical_id=?`);
  const readAliasTargets = db.prepare(`SELECT aliases.alias_id AS aliasId, identities.canonical_id AS canonicalId
    FROM model_aliases aliases JOIN oem_identities identities ON identities.identity_key = aliases.identity_key`);
  const updateCanonical = db.prepare('UPDATE oem_identities SET canonical_id = ?, updated_at = ? WHERE identity_key = ?');
  const saveDiscovered = db.prepare(`INSERT INTO discovered_models
    (id, brand_id, display_name, model_code, manufacturer_sku, machine_type, product_url, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET
    display_name = excluded.display_name, model_code = excluded.model_code, manufacturer_sku = excluded.manufacturer_sku,
    machine_type = excluded.machine_type, product_url = excluded.product_url, updated_at = excluded.updated_at`);
  const saveIdentity = db.prepare(`INSERT INTO oem_identities
    (identity_key, brand_id, display_name, model_code, manufacturer_sku, machine_type, discovered_id, canonical_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(identity_key) DO UPDATE SET
    canonical_id = excluded.canonical_id, updated_at = excluded.updated_at`);
  const saveAlias = db.prepare('INSERT OR IGNORE INTO model_aliases(alias_id, identity_key) VALUES (?, ?)');
  const readEnrichment = db.prepare(`SELECT cache_key AS cacheKey,brand_id AS brandId,model_code AS modelCode,
    manufacturer_sku AS manufacturerSku,machine_type AS machineType,canonical_id AS canonicalId,status,
    fields_json AS fieldsJson,sources_json AS sourcesJson,resources_json AS resourcesJson,provider_version AS providerVersion,
    last_checked AS lastChecked,retry_after AS retryAfter FROM model_enrichments WHERE cache_key = ?`);
  const readModelEnrichments = db.prepare(`SELECT brand_id AS brandId,model_code AS modelCode,
    manufacturer_sku AS manufacturerSku,machine_type AS machineType,fields_json AS fieldsJson,sources_json AS sourcesJson,resources_json AS resourcesJson,
    provider_version AS providerVersion FROM model_enrichments WHERE canonical_id = ? AND status = 'enriched'`);
  const associateEnrichment = db.prepare('UPDATE model_enrichments SET canonical_id = ? WHERE cache_key = ?');
  const saveEnrichment = db.prepare(`INSERT INTO model_enrichments
    (cache_key,brand_id,model_code,manufacturer_sku,machine_type,canonical_id,status,fields_json,sources_json,resources_json,provider_version,last_checked,retry_after)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(cache_key) DO UPDATE SET
    canonical_id=excluded.canonical_id,status=excluded.status,fields_json=excluded.fields_json,sources_json=excluded.sources_json,resources_json=excluded.resources_json,
    provider_version=excluded.provider_version,last_checked=excluded.last_checked,retry_after=excluded.retry_after`);
  const configPaths = {
    catalog: options.catalogPath || process.env.CATALOG_PATH || path.join(dataDir, 'catalog.json'),
    providers: options.providersPath || process.env.PROVIDERS_PATH || path.join(dataDir, 'providers.json'),
    serialIndex: options.serialIndexPath || process.env.SERIAL_INDEX_PATH || path.join(dataDir, 'serial-index.json')
  };
  const origin = options.origin || process.env.APP_ORIGIN || null;
  const dataAccess = createDataAccess({dataDir,publicKeyPath:options.contributorPublicKeyPath || process.env.CONTRIBUTOR_PUBLIC_KEY_PATH || path.join(dataDir,'contributor.pub'),audience:origin?new URL(origin).origin:null});
  const trustProxy = options.trustProxy ?? process.env.TRUST_PROXY === 'true';
  let resolver = options.resolver || null;
  if (!resolver && process.env.RESOLVER_MODULE) { const extension = await import(pathToFileURL(path.resolve(process.env.RESOLVER_MODULE)).href); resolver = extension.identify; }
  resolver ||= identifyManufacturer;
  const enricher = options.enricher || enrichRepairModel;
  const enrichmentVersion = options.enrichmentVersion || ENRICHMENT_VERSION;
  const enrichmentTimeoutMs = Math.max(1,Math.min(options.enrichmentTimeoutMs ?? 25000,30000));
  const defaultResponseWaitMs = options.enrichmentTimeoutMs === undefined ? (options.enricher ? 4000 : 0) : enrichmentTimeoutMs;
  const enrichmentResponseWaitMs = Math.max(0,Math.min(options.enrichmentResponseWaitMs ?? defaultResponseWaitMs,enrichmentTimeoutMs));
  const enrichmentMaxJobs = Math.max(1,Math.min(options.enrichmentMaxJobs ?? 4,16));
  const enrichmentNegativeTTLms = Math.max(1,options.enrichmentNegativeTTLms ?? 24 * 60 * 60 * 1000);
  const enrichmentFailureTTLms = Math.max(1,options.enrichmentFailureTTLms ?? 60 * 1000);
  const enrichmentInflight = new Map();
  const rates = new Map();
  const rateKey = randomBytes(32);
  let cachedConfig = null;
  let cachedSignature = '';
  let metadataVersion = 0;
  let cachedMetadataVersion = -1;
  let publicIndex = null;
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
    const [provSig, catSig] = await Promise.all([configPaths.providers, configPaths.catalog].map(async file => {
      try { const info = await stat(file); return `${info.mtimeMs}:${info.ctimeMs}:${info.size}`; }
      catch (error) { if (error.code === 'ENOENT') return 'missing'; throw error; }
    }));
    const signature = `${provSig}|${catSig}|contributions:${dataAccess.version()}`;
    if (!cachedConfig || signature !== cachedSignature) {
      const overrides = await jsonFile(configPaths.providers, {});
      const brands = defaults.map(brand => {
        const ov = overrides.brands?.find(b => b.id === brand.id);
        return { ...brand, warrantyUrl: safeUrl(ov?.warrantyUrl) || brand.warrantyUrl, globalWarrantyUrl: safeUrl(ov?.globalWarrantyUrl) || brand.globalWarrantyUrl };
      });
      const reuseCatalog = cachedConfig && cachedConfig.catSig === catSig;
      const idx = reuseCatalog ? cachedConfig.idx : openCatalogIndex(configPaths.catalog, path.join(dataDir, 'catalog-index.sqlite'), catSig, brands);
      const reader = reuseCatalog ? cachedConfig.lazy.reader : catalogReader(configPaths.catalog);
      if (!reuseCatalog) {
        if (cachedConfig?.lazy?.reader) cachedConfig.lazy.reader.close();
        if (cachedConfig?.idx) cachedConfig.idx.close();
      }
      const overlays = new Map();
      const extraModels = [];
      const extraById = new Map();
      for (const overlay of dataAccess.models()) {
        overlays.set(overlay.id, overlay);
        if (!idx.hasId(overlay.id)) {
          const lite = identityRow(overlay, brands);
          if (lite) {
            if (overlay.manufacturerProductKey) lite.manufacturerProductKey = cleanText(overlay.manufacturerProductKey, 160);
            extraModels.push(lite);
            extraById.set(lite.id, lite);
          }
        }
      }
      cachedConfig = { catSig, brands, idx, extraModels, extraById, lazy: { idx, overlays, codeTable: idx.codes, reader, brands } }; cachedSignature = signature;
    }
    if (!publicIndex || cachedMetadataVersion !== metadataVersion || publicIndex.config !== cachedConfig) {
      const { brands, idx, extraModels, extraById } = cachedConfig;
      for (const identity of readIdentities.all()) {
        const enrichment = cachedEnrichment(identity);
        const match = exactCatalogMatch(identity, extraModels, idx) || specificationCatalogMatch(identity, extraModels, idx, enrichment);
        const target = match?.id || identity.discoveredId;
        if (target !== identity.canonicalId) updateCanonical.run(target, new Date().toISOString(), identity.identityKey);
        if (enrichment && enrichment.canonicalId !== target) associateEnrichment.run(target, enrichment.cacheKey);
      }
      const targets = new Map();
      for (const {aliasId,canonicalId} of readAliasTargets.all()) {
        if (!targets.has(aliasId)) targets.set(aliasId, new Set());
        targets.get(aliasId).add(canonicalId);
      }
      const aliases = new Map([...targets].filter(([,ids]) => ids.size === 1).map(([id,ids]) => [id,[...ids][0]]));
      const discoveredModels = [];
      const byId = new Map();
      for (const discovered of readDiscovered.all()) {
        if (idx.hasId(discovered.id) || extraById.has(discovered.id) || (aliases.has(discovered.id) && aliases.get(discovered.id) !== discovered.id)) continue;
        const model = publicModel({id:discovered.id,brandId:discovered.brandId,displayName:discovered.displayName,
          modelCode:discovered.modelCode,manufacturerSku:discovered.manufacturerSku,
          machineTypes:discovered.machineType ? [discovered.machineType] : [],
          configurationScope:'厂商序列号查询返回的型号；维修字段按各自来源与适用范围展示。',
          sources:discovered.productUrl ? [{title:'厂商产品资料',url:discovered.productUrl}] : [],verificationStatus:'reference'},brands);
        if (model) { discoveredModels.push(model); byId.set(model.id, model); }
      }
      const allExtra = discoveredModels.length ? extraModels.concat(discoveredModels) : extraModels;
      publicIndex = { config: cachedConfig, brands, extraModels: allExtra, aliases, identities: readIdentities.all(), byId };
      cachedMetadataVersion = metadataVersion;
    }
    return publicIndex;
  }
  function resolveModel(id, index, includeEnrichment = true) {
    if (typeof id !== 'string' || !id) return null;
    const known = index.config.lazy && (index.config.idx.hasId(id) || index.config.lazy.overlays.has(id));
    const key = known ? id : (index.aliases.get(id) || id);
    let model = loadModel(index.config.lazy, key) || index.byId.get(key) || null;
    if (!model || !includeEnrichment) return model;
    if (!missingRepair(model).length) return withConfigurationSlots(model);
    // Only expose identity-specific cached data in a generic model page when
    // that exact SKU/full code still identifies this one canonical record.
    const rows = readModelEnrichments.all(model.id).filter(row => row.providerVersion === enrichmentVersion && row.brandId === model.brandId);
    const candidates = rows.filter(row =>
      ((row.manufacturerSku && model.manufacturerSku?.toUpperCase() === row.manufacturerSku.toUpperCase()) ||
       (!row.manufacturerSku && !model.manufacturerSku && model.modelCode?.toUpperCase() === row.modelCode.toUpperCase()) ||
       model.id === oemModelId(row.brandId,row.manufacturerSku || row.modelCode)));
    if (candidates.length === 1) {
      const candidate = candidates[0];
      const target = exactCatalogMatch(candidate, index.config.extraModels, index.config.idx)?.id || oemModelId(candidate.brandId,candidate.manufacturerSku || candidate.modelCode);
      if (target === model.id) {
        try { return withConfigurationSlots(mergeRepairFields(model,JSON.parse(candidate.fieldsJson),JSON.parse(candidate.sourcesJson),JSON.parse(candidate.resourcesJson))); }
        catch { return withConfigurationSlots(model); }
      }
    }
    const platform = rows.flatMap(row => {
      try {
        const entry = {fields:JSON.parse(row.fieldsJson),sources:JSON.parse(row.sourcesJson),resources:JSON.parse(row.resourcesJson)};
        return specificationCatalogMatch(row, index.config.extraModels, index.config.idx, entry)?.id === model.id ? [entry] : [];
      } catch { return []; }
    });
    if (!platform.length) return withConfigurationSlots(model);
    const fields = {};
    // Only the agreed PSREF specification fields are platform-wide. Thermal
    // values learned for one MT/SKU must not spread to sibling configurations.
    for (const key of ['gpuType','memorySlotsTotal','memoryType','ssdSlotsTotal','ssdType']) {
      const values = platform.map(entry => entry.fields[key]).filter(value => value !== undefined && value !== null);
      if (values.length && new Set(values).size === 1) fields[key] = values[0];
    }
    return withConfigurationSlots(mergeRepairFields(model,fields,platform.flatMap(entry => entry.sources.filter(source => source.evidenceLevel === 'official_specification')),
      platform.flatMap(entry => entry.resources.filter(resource => resource.kind !== 'guide'))));
  }
  function withConfigurationSlots(model) {
    if (validSlotCount(model.memorySlotsTotal) && !model.memorySlotsScope) return model;
    if (model.memorySlotsScope) model = {...model,memorySlotsTotal:null,memorySlotsScope:null};
    const rows = readConfigurationSlots.all(model.id).filter(row => row.brandId === model.brandId &&
      (!model.manufacturerSku || row.manufacturerSku?.toUpperCase() === model.manufacturerSku.toUpperCase()) &&
      configurationSlotFact({memorySlotsTotal:row.count,sourceUrl:row.sourceUrl},row));
    if (!rows.length) return model;
    const counts = new Set(rows.map(row => row.count));
    const configurations = [...new Set(rows.map(row => row.manufacturerSku || row.modelCode))].sort();
    if (counts.size !== 1) return {...model,memorySlotsScope:'已核对配置的内存槽数不同，请按具体配置核对。'};
    const count = rows[0].count;
    const scope = `已核对配置：${configurations.slice(0,6).join('、')}${configurations.length > 6 ? '等' : ''}；其他配置未核对。`;
    return {...model,memorySlotsTotal:count,memorySlotsScope:scope,sources:[{
      title:'联想官方内存插槽数量',url:rows[0].sourceUrl,evidenceLevel:'official_specification',
      reviewedAt:rows.map(row => row.checkedAt).sort().at(-1)?.slice(0,10),
      scope:`官网配置的内存接口数量=${count}。${scope}仅保存明确的物理槽数，不由已装内存数量或容量推算。`
    },...model.sources].slice(0,20)};
  }
  function cachedEnrichmentByKey(cacheKey) {
    const row = readEnrichment.get(cacheKey);
    if (!row || row.providerVersion !== enrichmentVersion) return null;
    try {
      const fields = JSON.parse(row.fieldsJson), sources = JSON.parse(row.sourcesJson), resources = JSON.parse(row.resourcesJson);
      return fields && typeof fields === 'object' && !Array.isArray(fields) && Array.isArray(sources) && Array.isArray(resources) ? {...row,fields,sources,resources} : null;
    }
    catch { return null; }
  }
  function cachedEnrichment(identity) { return cachedEnrichmentByKey(enrichmentKey(identity)); }
  function enrichmentState(identity) {
    const key = enrichmentKey(identity);
    return {key,pending:enrichmentInflight.has(key)};
  }
  async function enrichModel(model, identity, serial) {
    if (!missingRepair(model).length) return model;
    const cacheKey = enrichmentKey(identity);
    const cached = cachedEnrichment(identity);
    if (cached && cached.canonicalId !== model.id) associateEnrichment.run(model.id,cacheKey);
    const merged = cached ? mergeRepairFields(model,cached.fields,cached.sources,cached.resources) : model;
    let job = enrichmentInflight.get(cacheKey);
    if (!job && (!missingRepair(merged).length || cached && (!cached.retryAfter || Date.parse(cached.retryAfter) > Date.now()))) return merged;
    if (!job && enrichmentInflight.size >= enrichmentMaxJobs) return merged;
    if (!job) {
      job = {identity:{...identity},modelId:model.id,promise:null,cancel:null};
      enrichmentInflight.set(cacheKey,job);
      job.promise = (async () => {
        const controller = new AbortController();
        let timeout;
        let value;
        let partial = {};
        let acceptingPartials = true;
        function persist(result, final) {
          const fresh = safeEnrichment(result,serial);
          const previous = cachedEnrichment(identity);
          const fields = {...fresh.fields,...previous?.fields};
          const sourceKeys = new Set();
          const sources = [...(previous?.sources || []),...fresh.sources].filter(source => {
            const key = JSON.stringify([source.url,source.scope,source.evidenceLevel]);
            if (sourceKeys.has(key)) return false;
            sourceKeys.add(key); return true;
          }).slice(0,20);
          const resourceUrls = new Set();
          const resources = [...(previous?.resources || []),...fresh.resources].filter(item => {
            if (resourceUrls.has(item.url)) return false;
            resourceUrls.add(item.url); return true;
          }).slice(0,20);
          const status = Object.keys(fields).length || resources.length ? 'enriched' : fresh.status;
          const checkedAt = new Date().toISOString();
          const complete = final && !missingRepair(mergeRepairFields(model,fields,sources,resources)).length;
          const retryAfter = complete ? null : new Date(Date.now() + (!final || result?.status === 'unavailable' ? enrichmentFailureTTLms : enrichmentNegativeTTLms)).toISOString();
          saveEnrichment.run(cacheKey,identity.brandId,identity.modelCode,identity.manufacturerSku,identity.machineType,
            previous?.canonicalId || model.id,status,JSON.stringify(fields),JSON.stringify(sources),JSON.stringify(resources),enrichmentVersion,checkedAt,retryAfter);
          metadataVersion++;
          return {fields,sources,resources};
        }
        try {
          value = await Promise.race([
            Promise.resolve().then(() => enricher({brandId:identity.brandId,device:{modelCode:identity.modelCode,
              displayName:identity.displayName,manufacturerSku:identity.manufacturerSku,machineType:identity.machineType,
              hpSupportModelId:identity.hpSupportModelId,hpSupportSeriesId:identity.hpSupportSeriesId},
              model:{...merged,...cachedConfig?.idx?.getHint(model.id)},missing:missingRepair(merged),signal:controller.signal,
              onPartial:result => {
                if (!acceptingPartials) return;
                partial = result || {};
                persist(partial,false);
              }})),
            new Promise(resolve => {
              job.cancel = () => { controller.abort(); resolve({...partial,status:'unavailable'}); };
              timeout = setTimeout(job.cancel,enrichmentTimeoutMs);
            })
          ]);
        } catch { value = {...partial,status:'unavailable'}; }
        finally { acceptingPartials = false; clearTimeout(timeout); }
        return persist(value,true);
      })();
      job.promise.finally(() => { if (enrichmentInflight.get(cacheKey) === job) enrichmentInflight.delete(cacheKey); }).catch(() => {});
    }
    if (enrichmentResponseWaitMs === 0) return merged;
    let responseTimer;
    try {
      await Promise.race([job.promise,new Promise(resolve => { responseTimer = setTimeout(resolve,enrichmentResponseWaitMs); })]);
      const result = cachedEnrichment(identity);
      const canonical = resolveModel(model.id,await config()) || model;
      return result ? mergeRepairFields(canonical,result.fields,result.sources,result.resources) : canonical;
    } catch { return merged; }
    finally { clearTimeout(responseTimer); }
  }
  function rememberIdentity(identity, canonicalId, productUrl) {
    const discoveredId = oemModelId(identity.brandId, identity.manufacturerSku || identity.modelCode);
    const identityKey = oemIdentityKey(identity);
    const target = canonicalId || discoveredId;
    const now = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      saveDiscovered.run(discoveredId,identity.brandId,identity.displayName,identity.modelCode,
        identity.manufacturerSku,identity.machineType,productUrl,now,now);
      saveIdentity.run(identityKey,identity.brandId,identity.displayName,identity.modelCode,
        identity.manufacturerSku,identity.machineType,discoveredId,target,now,now);
      for (const aliasId of new Set([discoveredId,oemModelId(identity.brandId,identity.modelCode)])) saveAlias.run(aliasId,identityKey);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    metadataVersion++;
    return target;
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
        const index = await config();
        const { brands } = index;
        if (req.method === 'GET' && pathname === '/api/config') return json(res, 200, { brands, catalogCount: index.config.idx.stats.total + index.extraModels.length });
        if(req.method==='GET' && pathname==='/api/data/info') return json(res,200,dataAccess.info());
        if(req.method==='GET' && pathname==='/api/data/export') {
          limit(req,'data-export',20);
          const raw=await jsonFile(configPaths.catalog,{models:[]});
          const rawById=new Map((Array.isArray(raw.models)?raw.models:[]).map(m=>[m.id,m]));
          const overlays=new Map(dataAccess.models().map(m=>[m.id,m]));
          const exported=[];
          for (const {id} of index.config.idx.stmts.allIds.iterate()) exported.push(researchProjection(resolveModel(id,index),{...rawById.get(id),...overlays.get(id)}));
          for (const m of index.extraModels) exported.push(researchProjection(resolveModel(m.id,index),{...rawById.get(m.id),...overlays.get(m.id)}));
          const revision=dataHash(JSON.stringify(exported));
          return json(res,200,{format:'corgi-query-database-v1',exportedAt:new Date().toISOString(),revision,
            counts:{models:exported.length,staticCatalog:Array.isArray(raw.models)?raw.models.length:0,contributedRecords:overlays.size},
            privacy:'Public model research only; no serials, warranty results, comments, credentials or authentication state.',
            contribution:contributionGuide,models:exported});
        }
        if(req.method==='POST' && ['/api/data/preview','/api/data/push'].includes(pathname)) {
          limit(req,'data-write',30);
          if(!String(req.headers['content-type']||'').toLowerCase().startsWith('application/json')) throw new PublicError(415,'请使用 JSON 请求');
          const preview=pathname.endsWith('/preview');
          const authorization=dataAccess.beginAuthorization(req.headers,preview?'preview':'push');
          const chunks=[];let length=0;
          for await(const chunk of req) {length+=chunk.length;if(length>8*1024*1024) throw new PublicError(413,'单批资料不能超过 8 MB');chunks.push(chunk);}
          const body=Buffer.concat(chunks);
          const actor=dataAccess.finishAuthorization(authorization,body);
          let payload;try {payload=JSON.parse(body.toString('utf8'));}catch{throw new PublicError(400,'资料 JSON 无效');}
          // Re-read after the body arrives so two clients cannot correct the same
          // old value using a stale pre-upload view of contribution state.
          const currentIndex=await config();
          const contributed=new Map(dataAccess.models().map(row=>[row.id,row]));
          const rawCatalog=await jsonFile(configPaths.catalog,{models:[]});
          const rawById=new Map((Array.isArray(rawCatalog.models)?rawCatalog.models:[]).map(row=>[row.id,row]));
          const current=new Map();
          const allIds=[];
          for (const {id} of currentIndex.config.idx.stmts.allIds.iterate()) allIds.push(id);
          for (const m of currentIndex.extraModels) allIds.push(m.id);
          for (const id of allIds) {
            const record={...rawById.get(id),...contributed.get(id)};
            const projected=publicModel(codeTableProjection(record,rawCatalog.codes),brands);
            if (projected) current.set(id,researchProjection(projected,record));
          }
          const result=dataAccess.submit({payload,body,actor,preview,current,brands:new Set(brands.map(b=>b.id))});
          return json(res,200,result);
        }
        if (req.method === 'POST' && pathname === '/api/identify') {
          limit(req, 'identify', 50);
          const body = await readJson(req);
          const serialNumber = normalizeSerial(body.serialNumber);
          let brandId = typeof body.brandId === 'string' ? body.brandId : '';
          if (brandId && !brands.some(b => b.id === brandId)) throw new PublicError(400, '品牌未知，请选择品牌');
          const serialIndex = await jsonFile(configPaths.serialIndex, { mappings: [] });
          const hash = fingerprint(serialNumber);
          const match = Array.isArray(serialIndex.mappings) ? serialIndex.mappings.find(item => item.fingerprint === hash && (!brandId || item.brandId === brandId)) : null;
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
          let model = resolved?.modelId ? resolveModel(resolved.modelId, index) : null;
          if (model?.brandId !== brandId) model = null;
          let verifiedIdentity = null;
          if (modelCode && deviceName) {
            const identity = {brandId,displayName:deviceName,modelCode,manufacturerSku,machineType,
              hpSupportModelId:providerText(device.hpSupportModelId,serialNumber,30),
              hpSupportSeriesId:providerText(device.hpSupportSeriesId,serialNumber,30)};
            const catalogMatch = exactCatalogMatch(identity, index.config.extraModels, index.config.idx);
            const target = rememberIdentity(identity,catalogMatch?.id,providerUrl(device.productUrl,serialNumber));
            model = resolveModel(target,await config());
            if (!resolved.status || ['identified','matched'].includes(resolved.status)) verifiedIdentity = identity;
          }
          if (model && verifiedIdentity) model = await enrichModel(model,verifiedIdentity,serialNumber);
          if (model && verifiedIdentity) {
            const configuration = publicConfiguration(device.configuration,serialNumber);
            const fact = configurationSlotFact(configuration,verifiedIdentity);
            if (fact) {
              saveConfigurationSlots.run(oemIdentityKey(verifiedIdentity),fact.count,fact.sourceUrl,new Date().toISOString());
              model = withConfigurationSlots(model);
            }
            model = graphicsProjection(model,configuration);
          }
          if (model) {
            const withExtras = presentModel(model, index);
            return json(res, 200, { status: 'matched', brandId, model: withExtras,
            device: deviceName && modelCode ? { displayName: deviceName, modelCode, machineType, manufacturerSku,
              officialWarranty: publicOfficialWarranty(device.officialWarranty, serialNumber, brandId, manufacturerSku),
              configuration: publicConfiguration(device.configuration, serialNumber) } : null,
            warranty, matchMethod: 'manufacturer',...(verifiedIdentity ? {enrichment:enrichmentState(verifiedIdentity)} : {}) });
          }
          if (match) {
            model = resolveModel(match.modelId,index);
            if (model?.brandId !== match.brandId) model = null;
            if (model) return json(res, 200, { status: 'matched', brandId: model.brandId, model: presentModel(model, index), warranty, matchMethod: 'registered' });
          }
          const {status,message} = lookupFailure(brandId,resolved);
          const brandInfo = brands.find(item => item.id === brandId);
          return json(res, 200, { status, brandId, brandCandidates, warrantyUrl: brandInfo?.warrantyUrl, globalWarrantyUrl: brandInfo?.globalWarrantyUrl || null, message });
        }
        if (req.method === 'GET' && pathname === '/api/models') {
          const brandId = url.searchParams.get('brandId');
          const search = (url.searchParams.get('q') || '').slice(0, 100).toLowerCase();
          // 目录里同时有平台级记录（无 manufacturerSku）与 SKU 级配置（有 manufacturerSku），
          // 用 level=platform|sku|all 让调用方按层级取，默认 all 保持兼容。
          const levelParam = (url.searchParams.get('level') || 'all').toLowerCase();
          const level = ['platform','sku','all'].includes(levelParam) ? levelParam : 'all';
          const wantStats = url.searchParams.get('stats') === '1';
          // 目录已到十万级，列表接口必须分页：默认 50 条、上限 200 条，offset 由前端翻页。
          const limitParam = Number.parseInt(url.searchParams.get('limit') || '', 10);
          const offsetParam = Number.parseInt(url.searchParams.get('offset') || '', 10);
          const pageLimit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 200) : 50;
          const pageOffset = Number.isFinite(offsetParam) && offsetParam > 0 ? offsetParam : 0;
          const pageEnd = pageOffset + pageLimit;
          const identityMatches = new Map();
          if (search) {
            for (const identity of index.identities) {
              if (!identityMatches.has(identity.canonicalId) && [identity.displayName, identity.modelCode, identity.manufacturerSku, identity.machineType]
                .some(value => String(value || '').toLowerCase().includes(search))) {
                identityMatches.set(identity.canonicalId, { displayName: identity.displayName, modelCode: identity.modelCode });
              }
            }
          }
          const where = [];
          const params = [];
          if (brandId) { where.push('brand_id = ?'); params.push(brandId); }
          if (level === 'platform') where.push('is_sku = 0');
          else if (level === 'sku') where.push('is_sku = 1');
          if (search) {
            const textCond = "(INSTR(LOWER(display_name), ?) > 0 OR INSTR(LOWER(COALESCE(model_code, '')), ?) > 0 OR INSTR(LOWER(COALESCE(manufacturer_sku, '')), ?) > 0 OR INSTR(LOWER(COALESCE(configuration_scope, '')), ?) > 0)";
            const ids = [...identityMatches.keys()];
            if (ids.length) {
              where.push(`(${textCond} OR id IN (${ids.map(() => '?').join(',')}))`);
              params.push(search, search, search, search, ...ids);
            } else {
              where.push(textCond);
              params.push(search, search, search, search);
            }
          }
          const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
          const idxDb = index.config.idx.db;
          const dbTotal = idxDb.prepare(`SELECT COUNT(*) AS c FROM models ${whereSql}`).get(...params).c;
          const rows = [];
          if (pageOffset < dbTotal) {
            const dbRows = idxDb.prepare(`SELECT id, brand_id, display_name, model_code, year, configuration_scope, manufacturer_sku FROM models ${whereSql} ORDER BY seq LIMIT ? OFFSET ?`).all(...params, pageLimit, pageOffset);
            for (const r of dbRows) {
              const matchedIdentity = identityMatches.get(r.id) || null;
              rows.push({ id: r.id, brandId: r.brand_id, displayName: r.display_name, modelCode: r.model_code, year: r.year, configurationScope: r.configuration_scope,
                recordType: r.manufacturer_sku ? 'sku' : 'platform',
                ...(r.manufacturer_sku ? { manufacturerSku: r.manufacturer_sku } : {}),
                ...(matchedIdentity ? { matchedIdentity } : {}) });
            }
          }
          let extraTotal = 0;
          for (const model of index.extraModels) {
            if (brandId && model.brandId !== brandId) continue;
            if (level === 'platform' && model.manufacturerSku) continue;
            if (level === 'sku' && !model.manufacturerSku) continue;
            const matchedIdentity = identityMatches.get(model.id) || null;
            if (search && !matchedIdentity && ![model.displayName, model.modelCode, model.manufacturerSku, model.configurationScope]
              .some(value => String(value || '').toLowerCase().includes(search))) continue;
            const pos = dbTotal + extraTotal;
            extraTotal += 1;
            if (pos < pageOffset || rows.length >= pageLimit) continue;
            const { id, brandId: b, displayName, modelCode, year, configurationScope, manufacturerSku } = model;
            rows.push({ id, brandId: b, displayName, modelCode, year, configurationScope,
              recordType: manufacturerSku ? 'sku' : 'platform',
              ...(manufacturerSku ? { manufacturerSku } : {}),
              ...(matchedIdentity ? { matchedIdentity } : {}) });
          }
          const total = dbTotal + extraTotal;
          const payload = { models: rows, total, offset: pageOffset, limit: pageLimit, hasMore: pageEnd < total, level };
          if (wantStats) payload.stats = mergedCatalogStats(index.config.idx.stats, index.extraModels);
          return json(res, 200, payload);
        }
        const pollRoute = pathname.match(/^\/api\/models\/([a-zA-Z0-9_-]+)\/enrichment$/);
        if (pollRoute) {
          if (req.method !== 'GET') throw new PublicError(405,'请使用 GET 查询');
          limit(req,'enrichment-poll',300);
          const cacheKey = url.searchParams.get('key');
          if (!/^[a-f0-9]{64}$/.test(cacheKey || '')) throw new PublicError(400,'补充查询标识无效');
          const model = resolveModel(pollRoute[1],index);
          const job = enrichmentInflight.get(cacheKey);
          const cached = cachedEnrichmentByKey(cacheKey);
          const identity = job?.identity || cached;
          const owner = resolveModel(job?.modelId || cached?.canonicalId,index,false);
          if (!model || !identity || !owner || owner.id !== model.id || identity.brandId !== model.brandId || enrichmentKey(identity) !== cacheKey) {
            throw new PublicError(404,'补充查询不存在');
          }
          // Polling reads only sanitized public progress for the original public
          // identity. It never repeats an OEM serial lookup or starts a job.
          const updated = cached ? mergeRepairFields(model,cached.fields,cached.sources,cached.resources) : model;
          return json(res,200,{model:presentModel(updated, index),enrichment:enrichmentState(identity)});
        }
        const route = pathname.match(/^\/api\/models\/([a-zA-Z0-9_-]+)(?:\/(comments)(?:\/([a-zA-Z0-9_-]{1,120})\/(edit|delete|restore))?)?$/);
        if (route) {
          let model = resolveModel(route[1],index);
          if (!model) throw new PublicError(404, '型号资料暂未收录');
          if (route[4]) {
            if (req.method !== 'POST') throw new PublicError(405, '请使用 POST 提交');
            limit(req,'comment-mutation',20);
            const comment = mutateComment(model.id,route[3],route[4],await readJson(req));
            return json(res,200,route[4] === 'delete' ? {deleted:true,comment} : {comment});
          }
          if (!route[2] && req.method === 'GET') {
            const identity = {brandId:model.brandId,displayName:model.displayName,modelCode:model.modelCode || model.id,
              manufacturerSku:model.manufacturerSku || null,machineType:model.machineTypes.length === 1 ? model.machineTypes[0] : null};
            model = await enrichModel(model,identity,null);
            return json(res, 200, { model:presentModel(model, index),enrichment:enrichmentState(identity) });
          }
          if (route[2] && req.method === 'GET') return json(res, 200, { comments: queryComments.all(model.id,model.id) });
          if (route[2] && req.method === 'POST') {
            limit(req, 'comment', 6);
            const body = await readJson(req);
            const {text,nickname} = commentInput(body);
            const comment = {id:randomUUID(),text,nickname,createdAt:new Date().toISOString(),updatedAt:null,deletedAt:null};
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
      const status = error instanceof PublicError || error instanceof DataAccessError ? error.status : 500;
      if (status === 429) res.setHeader('Retry-After', '60');
      json(res, status, { error: status === 500 ? '服务暂时不可用，请稍后重试' : error.message });
    }
  }
  const server = http.createServer(handle);
  server.requestTimeout = 20_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  return { server, fingerprint, dataDir, close: async () => {
    if (server.listening) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    const jobs = [...enrichmentInflight.values()];
    for (const job of jobs) job.cancel?.();
    await Promise.allSettled(jobs.map(job => job.promise));
    cachedConfig?.lazy?.reader?.close();cachedConfig?.idx?.close();dataAccess.close();db.close();
  } };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = await createApp();
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 3000);
  app.server.listen(port, host, () => console.log(`柯基查询 listening on ${host}:${port}`));
  let stopping = false;
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, async () => { if (stopping) return; stopping = true; await app.close(); process.exit(0); });
}
