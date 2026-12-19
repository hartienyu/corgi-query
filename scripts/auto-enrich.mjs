#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';

const TODAY = new Date().toISOString().slice(0, 10);
const COOLDOWN_MS = 14 * 24 * 60 * 60 * 1000;
const SEED_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;

const VALID_BRANDS = new Set([
  'asus', 'lenovo', 'dell', 'hp', 'apple', 'acer',
  'msi', 'xiaomi', 'mechrevo', 'gigabyte', 'razer', 'other',
]);

const OEM_DOMAINS = {
  lenovo: ['lenovo.com', 'lenovocdn.com'],
  dell: ['dell.com', 'delltechnologies.com'],
  hp: ['hp.com', 'hpe.com'],
  asus: ['asus.com', 'asus.com.cn', 'rog.asus.com'],
  acer: ['acer.com'],
  msi: ['msi.com'],
  apple: ['apple.com'],
  razer: ['razer.com'],
  gigabyte: ['gigabyte.com'],
  xiaomi: ['mi.com', 'xiaomi.com'],
  mechrevo: ['mechrevo.com'],
  other: [
    'frame.work', 'huawei.com', 'honor.com', 'samsung.com', 'lg.com',
    'microsoft.com', 'huawei.com.cn', 'dynabook.com', 'fujitsu.com',
    'vaio.com', 'system76.com', 'tuxedocomputers.com', 'tongfang.com',
    'clevo.com.tw', 'schenker-tech.de', 'xmg.gg', 'gpd.hk', 'ayaneo.com',
    'minisforum.com', 'beelink.com', 'chuwi.com', 'hasee.com', 'machenike.com',
    'thunderobot.com', 'colorful.cn', 'redmibook.com',
  ],
};

const ALL_OEM_DOMAINS = Object.values(OEM_DOMAINS).flat();

const REPAIR_DOMAINS = [
  'badcaps.net',
  'vinafix.com',
  'repairlap.com',
  'laptop-schematics.com',
  'schematic-x.com',
  'dr-bios.com',
  's-manuals.com',
  'elvikom.pl',
  'electronicsrepairshop.com',
  'laboneinside.com',
  'bios-fix.com',
  'bios-pw.org',
  'kythuatphancung.vn',
  'alisaler.com',
  'schematics.vn',
  'manualzz.com',
  'ifixit.com',
  'chambersdesigninc.com',
  'enginerys.com',
];

const TIM_TRUSTED_DOMAINS = [
  ...ALL_OEM_DOMAINS,
  'notebookcheck.net',
  'notebookcheck.org',
  'laptopmedia.com',
  'ifixit.com',
  'ultrabookreview.com',
];

function buildDiscoverySeeds() {
  const seeds = [];
  const add = (brandId, query) => {
    const key = `${brandId}:${crypto.createHash('sha1').update(query).digest('hex').slice(0, 10)}`;
    seeds.push({ key, brandId, query });
  };

  const matrix = [
    { brandId: 'lenovo', site: 'site:psref.lenovo.com', series: ['ThinkPad T14', 'ThinkPad T14s', 'ThinkPad T16', 'ThinkPad X1 Carbon', 'ThinkPad X1 2-in-1', 'ThinkPad X13', 'ThinkPad P1', 'ThinkPad P14s', 'ThinkPad P16', 'ThinkPad P16s', 'ThinkPad L14', 'ThinkPad E14', 'ThinkPad E16', 'Legion Pro 5', 'Legion Pro 7', 'Legion 5', 'Legion 7', 'Legion 9', 'Legion Slim', 'LOQ 15', 'Yoga Pro 7', 'Yoga Pro 9', 'Yoga Slim 7', 'Yoga 7 2-in-1', 'ThinkBook 14', 'ThinkBook 16', 'IdeaPad Pro 5', 'IdeaPad Slim 5'], eras: ['2025', '2026', 'Gen 6 OR Gen 7 OR Gen 10'] },
    { brandId: 'asus', site: 'site:asus.com', series: ['Zenbook 14', 'Zenbook S 14', 'Zenbook S 16', 'Zenbook Duo', 'Vivobook S 14', 'Vivobook S 15', 'Vivobook S 16', 'Vivobook Pro 15', 'ProArt P16', 'ProArt PX13', 'ProArt PZ13', 'ExpertBook P1', 'ExpertBook P5', 'ExpertBook B5', 'TUF Gaming A14', 'TUF Gaming A15', 'TUF Gaming A16', 'TUF Gaming F16'], eras: ['techspec 2025', 'techspec 2026'] },
    { brandId: 'asus', site: 'site:rog.asus.com', series: ['ROG Strix SCAR 16', 'ROG Strix SCAR 18', 'ROG Strix G16', 'ROG Strix G18', 'ROG Zephyrus G14', 'ROG Zephyrus G16', 'ROG Flow Z13', 'ROG Flow X13'], eras: ['spec 2024', 'spec 2025', 'spec 2026'] },
    { brandId: 'dell', site: 'site:dell.com', series: ['Dell Pro 13', 'Dell Pro 14', 'Dell Pro 16', 'Dell Pro Max 14', 'Dell Pro Max 16', 'Dell 14 Plus', 'Dell 16 Plus', 'XPS 13', 'XPS 14', 'XPS 16', 'Latitude 5450', 'Latitude 5550', 'Latitude 7350', 'Latitude 7450', 'Precision 5490', 'Precision 5690', 'Alienware 16 Area-51', 'Alienware 18 Area-51', 'Alienware m16 R2', 'Alienware x16 R2'], eras: ['"Setup and Specifications"', 'specifications 2025 OR 2026'] },
    { brandId: 'hp', site: 'site:hp.com', series: ['OmniBook Ultra', 'OmniBook X', 'OmniBook 7', 'EliteBook Ultra', 'EliteBook X', 'EliteBook 840 G11', 'EliteBook 860 G11', 'EliteBook 640 G11', 'ProBook 440 G11', 'ProBook 460 G11', 'ZBook Fury G11', 'ZBook Studio G11', 'ZBook Power G11', 'ZBook Firefly G11', 'OMEN MAX 16', 'OMEN Transcend 14', 'OMEN 16', 'Victus 15', 'Victus 16'], eras: ['specifications 2025', 'specifications 2026', 'QuickSpecs'] },
    { brandId: 'acer', site: 'site:acer.com', series: ['Swift 14 AI', 'Swift 16 AI', 'Swift Go 14', 'Swift Go 16', 'Swift X 14', 'Aspire 14 AI', 'Aspire 16 AI', 'Predator Helios 16', 'Predator Helios 18', 'Predator Helios Neo 16', 'Predator Triton Neo 16', 'Nitro V 15', 'Nitro V 16', 'Nitro 16', 'TravelMate P4', 'TravelMate P6'], eras: ['specifications 2025', 'specifications 2026'] },
    { brandId: 'msi', site: 'site:msi.com', series: ['Stealth 14', 'Stealth 16', 'Stealth 18', 'Raider 16', 'Raider 18', 'Vector 16', 'Vector 17', 'Titan 18 HX', 'Prestige 13 AI', 'Prestige 14 AI', 'Prestige 16 AI', 'Summit 13 AI', 'Modern 14', 'Modern 15', 'Katana 15', 'Katana 17', 'Cyborg 15', 'Crosshair 16', 'Pulse 16', 'Venture 14 OR Venture 16'], eras: ['specification 2025', 'specification 2026', '"Memory" "Storage"'] },
    { brandId: 'gigabyte', site: 'site:gigabyte.com', series: ['AORUS MASTER 16', 'AORUS MASTER 18', 'AORUS ELITE 16', 'AORUS 15', 'AORUS 16X', 'AORUS 17X', 'AERO X16', 'AERO 14', 'AERO 16', 'GAMING A16', 'G6X', 'G6'], eras: ['specification', 'memory M.2 2025 OR 2026'] },
    { brandId: 'razer', site: 'site:razer.com', series: ['Razer Blade 14', 'Razer Blade 15', 'Razer Blade 16', 'Razer Blade 18'], eras: ['technical specifications 2024', 'technical specifications 2025', 'technical specifications 2026'] },
    { brandId: 'apple', site: 'site:apple.com', series: ['MacBook Air 13-inch', 'MacBook Air 15-inch', 'MacBook Pro 14-inch', 'MacBook Pro 16-inch'], eras: ['technical specifications M3', 'technical specifications M4', 'technical specifications M5'] },
    { brandId: 'xiaomi', site: 'site:mi.com OR site:xiaomi.com', series: ['REDMI Book Pro 14', 'REDMI Book Pro 16', 'REDMI Book 14', 'REDMI Book 16', 'Xiaomi Book Pro', 'REDMI G Pro'], eras: ['2024 OR 2025', '2026 参数 规格'] },
    { brandId: 'mechrevo', site: 'site:mechrevo.com', series: ['蛟龙16 Pro', '旷世16', '耀世16', '无界14', '无界15', '极光X', '翼龙15 Pro', '星耀14'], eras: ['参数 规格', '2025 OR 2026'] },
  ];

  // Interleave across brands so every run covers diverse OEMs
  const perBrand = matrix.map(g => {
    const list = [];
    for (const era of g.eras) {
      for (const s of g.series) {
        list.push({ brandId: g.brandId, query: `${g.site} ${s} ${era}` });
      }
    }
    return list;
  });

  const otherSeeds = [
    { brandId: 'other', query: 'site:frame.work Framework Laptop 12 OR 13 technical specifications' },
    { brandId: 'other', query: 'site:frame.work Framework Laptop 16 technical specifications' },
    { brandId: 'other', query: 'site:microsoft.com Surface Laptop 7th Edition OR Surface Laptop 13 specifications' },
    { brandId: 'other', query: 'site:microsoft.com Surface Pro 11th Edition OR Surface Pro 12 specifications' },
    { brandId: 'other', query: 'site:lg.com LG gram Pro 16 OR 17 specifications 2025 OR 2026' },
    { brandId: 'other', query: 'site:lg.com LG gram 14 OR 15 OR 16 specifications 2025 OR 2026' },
    { brandId: 'other', query: 'site:samsung.com Galaxy Book4 Pro OR Ultra specifications' },
    { brandId: 'other', query: 'site:samsung.com Galaxy Book5 Pro OR 360 specifications' },
    { brandId: 'other', query: 'site:huawei.com MateBook X Pro OR MateBook 14 OR MateBook GT 14 specifications' },
    { brandId: 'other', query: 'site:honor.com MagicBook Art 14 OR MagicBook Pro 16 specifications' },
    { brandId: 'other', query: 'site:dynabook.com Portégé OR Tecra specifications 2024 OR 2025' },
    { brandId: 'other', query: 'site:fujitsu.com LIFEBOOK U9 OR U7 specifications 2024 OR 2025' },
    { brandId: 'other', query: 'site:vaio.com VAIO SX14 OR SX12 OR F14 specifications' },
    { brandId: 'other', query: 'site:system76.com Oryx Pro OR Lemur Pro OR Pangolin OR Darter Pro tech specs' },
    { brandId: 'other', query: 'site:tuxedocomputers.com InfinityBook Pro OR Stellaris OR Pulse specifications' },
    { brandId: 'other', query: 'site:xmg.gg XMG NEO 16 OR XMG PRO OR XMG EVO specifications' },
    { brandId: 'other', query: 'site:gpd.hk GPD Win Max 2 OR GPD Pocket 4 OR GPD Duo specifications' },
    { brandId: 'other', query: 'site:colorful.cn 隐星 P15 OR P16 OR EVOL 参数 规格' },
    { brandId: 'other', query: 'site:machenike.com 曙光 16 OR 创物者 参数 规格' },
    { brandId: 'other', query: 'site:thunderobot.com ZERO OR 猎刃 16 OR aibook 参数 规格' },
    { brandId: 'other', query: 'site:hasee.com 战神 Z8 OR T8 OR 优雅 参数 规格' },
  ];
  perBrand.push(otherSeeds);

  const maxLen = Math.max(...perBrand.map(a => a.length));
  for (let i = 0; i < maxLen; i++) {
    for (const bucket of perBrand) {
      if (i < bucket.length) add(bucket[i].brandId, bucket[i].query);
    }
  }
  return seeds;
}

const DISCOVERY_SEEDS = buildDiscoverySeeds();

const BLOCKED_SEARCH_HOSTS = new Set([
  'duckduckgo.com',
  'bing.com',
  'www.bing.com',
  'google.com',
  'www.google.com',
  'youtube.com',
  'www.youtube.com',
  'amazon.com',
  'www.amazon.com',
  'ebay.com',
  'www.ebay.com',
  'aliexpress.com',
  'www.aliexpress.com',
  'wikipedia.org',
  'en.wikipedia.org',
]);

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function parseArgs(argv) {
  const opts = {
    catalog: 'catalog.json',
    out: '',
    gzipOut: '',
    shaOut: '',
    state: 'auto-enrich-state.json',
    summary: 'auto-enrich-summary.json',
    patchOut: '',
    applyPatch: '',
    lane: 'all',
    mode: 'auto',
    batchSize: 100,
    concurrency: 6,
    dryRun: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--catalog') opts.catalog = argv[++i];
    else if (a === '--out') opts.out = argv[++i];
    else if (a === '--gzip-out') opts.gzipOut = argv[++i];
    else if (a === '--sha-out') opts.shaOut = argv[++i];
    else if (a === '--state') opts.state = argv[++i];
    else if (a === '--summary') opts.summary = argv[++i];
    else if (a === '--patch-out') opts.patchOut = argv[++i];
    else if (a === '--apply-patch') opts.applyPatch = argv[++i];
    else if (a === '--lane') opts.lane = argv[++i];
    else if (a === '--mode') opts.mode = argv[++i];
    else if (a === '--batch-size') opts.batchSize = Math.max(1, Math.min(200, Number(argv[++i]) || 100));
    else if (a === '--concurrency') opts.concurrency = Math.max(1, Math.min(8, Number(argv[++i]) || 6));
    else if (a === '--dry-run') opts.dryRun = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!opts.out && !opts.patchOut) opts.out = opts.catalog;
  return opts;
}

function isPlatform(m) {
  return !String(m.id || '').startsWith('psref-sku-') && !m.manufacturerSku;
}

function hasSpecificBiosKeys(m) {
  return Boolean(m.biosKeys?.setup && !String(m.biosKeys.setup).includes('品牌级官方参考'));
}

function countStats(models) {
  const plats = models.filter(isPlatform);
  const c = {
    totalModels: models.length,
    total: plats.length,
    memSlots: 0,
    ssdSlots: 0,
    gpuTim: 0,
    cpuTim: 0,
    boardNumber: 0,
    invertedMb: 0,
    year: 0,
    gpuType: 0,
    images: 0,
    specificBios: 0,
    warrantyUrl: 0,
  };
  for (const m of plats) {
    if (typeof m.memorySlotsTotal === 'number') c.memSlots++;
    if (typeof m.ssdSlotsTotal === 'number') c.ssdSlots++;
    if (m.gpuTim) c.gpuTim++;
    if (m.cpuTim) c.cpuTim++;
    if (m.boardNumber) c.boardNumber++;
    if (typeof m.invertedMotherboard === 'boolean') c.invertedMb++;
    if (typeof m.year === 'number') c.year++;
    if (m.gpuType === 'integrated' || m.gpuType === 'discrete') c.gpuType++;
    if (Array.isArray(m.images) && m.images.length > 0) c.images++;
    if (hasSpecificBiosKeys(m)) c.specificBios++;
    if (m.warrantyUrl) c.warrantyUrl++;
  }
  return c;
}

function hostMatches(urlStr, allowedDomains) {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    return allowedDomains.some(d => host === d || host.endsWith('.' + d));
  } catch {
    return false;
  }
}

function getHost(urlStr) {
  try {
    return new URL(urlStr).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function decodeHtmlEntities(s) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function stripHtml(html) {
  return decodeHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

async function searchKeenableMcp(query) {
  const res = await fetch('https://api.keenable.ai/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'User-Agent': UA,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method: 'tools/call',
      params: { name: 'search_web_pages', arguments: { query } },
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`Keenable HTTP ${res.status}`);
  const data = await res.json();
  if (data.error || data.result?.isError) {
    throw new Error(`Keenable MCP error: ${data.error?.message || 'tool error'}`);
  }
  const text = (data.result?.content || [])
    .filter(b => b && b.type === 'text' && typeof b.text === 'string')
    .map(b => b.text)
    .join('\n');
  const results = [];
  const blocks = text.split(/\n(?=Title:)/);
  for (const block of blocks) {
    const title = (block.match(/^Title: (.+)$/m)?.[1] || '').trim();
    const url = (block.match(/^URL: (\S+)$/m)?.[1] || '').trim();
    const snippet = (block.split(/^Snippets:$/m)[1] || '')
      .replace(/\n---\s*$/, '')
      .split('\n')
      .map(l => l.trim())
      .filter(Boolean)
      .join('\n')
      .slice(0, 3500);
    if (!url.startsWith('https://')) continue;
    const host = getHost(url);
    if (!host || BLOCKED_SEARCH_HOSTS.has(host)) continue;
    results.push({ url, title: title.slice(0, 180), snippet });
    if (results.length >= 10) break;
  }
  return results;
}

async function searchDuckDuckGo(query) {
  const url = 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(query);
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) return [];
  const html = await res.text();
  const results = [];
  const linkRe = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const snipRe = /<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>|<div[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/div>/gi;
  const snippets = [];
  let sm;
  while ((sm = snipRe.exec(html)) !== null) {
    snippets.push(stripHtml(sm[1] || sm[2] || ''));
  }
  let m;
  let idx = 0;
  while ((m = linkRe.exec(html)) !== null && results.length < 10) {
    let href = decodeHtmlEntities(m[1]);
    if (href.includes('uddg=')) {
      try {
        const u = new URL(href.startsWith('//') ? 'https:' + href : href);
        const real = u.searchParams.get('uddg');
        if (real) href = real;
      } catch {
        continue;
      }
    }
    if (!href.startsWith('https://')) {
      idx++;
      continue;
    }
    const host = getHost(href);
    if (!host || BLOCKED_SEARCH_HOSTS.has(host)) {
      idx++;
      continue;
    }
    results.push({
      url: href,
      title: stripHtml(m[2]).slice(0, 180),
      snippet: (snippets[idx] || '').slice(0, 320),
    });
    idx++;
  }
  return results;
}

function decodeBingRedirect(href) {
  try {
    const u = new URL(href);
    if (!u.hostname.endsWith('bing.com')) return href;
    const raw = u.searchParams.get('u');
    if (!raw || !raw.startsWith('a1')) return href;
    const b64 = raw.slice(2).replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
    const decoded = Buffer.from(b64 + pad, 'base64').toString('utf8');
    return decoded.startsWith('https://') ? decoded : href;
  } catch {
    return href;
  }
}

async function searchBing(query) {
  const url = 'https://www.bing.com/search?q=' + encodeURIComponent(query) + '&count=10';
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) return [];
  const html = await res.text();
  const results = [];
  const blockRe = /<li[^>]+class="b_algo"[^>]*>([\s\S]*?)<\/li>/gi;
  let bm;
  while ((bm = blockRe.exec(html)) !== null && results.length < 10) {
    const block = bm[1];
    const aMatch = /<h2[^>]*>\s*<a[^>]+href="(https:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!aMatch) continue;
    const href = decodeBingRedirect(decodeHtmlEntities(aMatch[1]));
    const host = getHost(href);
    if (!host || BLOCKED_SEARCH_HOSTS.has(host)) continue;
    const pMatch = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(block);
    results.push({
      url: href,
      title: stripHtml(aMatch[2]).slice(0, 180),
      snippet: pMatch ? stripHtml(pMatch[1]).slice(0, 320) : '',
    });
  }
  return results;
}

async function webSearch(query) {
  try {
    const kn = await searchKeenableMcp(query);
    if (kn.length > 0) return kn;
  } catch {
    // fall through to DDG/Bing
  }
  try {
    const ddg = await searchDuckDuckGo(query);
    if (ddg.length > 0) return ddg;
  } catch {
    // fall through to Bing
  }
  try {
    return await searchBing(query);
  } catch {
    return [];
  }
}

function hasPdftotext() {
  try {
    execFileSync('pdftotext', ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const PDFTOTEXT_OK = hasPdftotext();

function extractRelevantText(fullText, maxChars = 12000) {
  if (fullText.length <= maxChars) return fullText;
  const headLen = Math.min(4000, Math.floor(maxChars * 0.35));
  const head = fullText.slice(0, headLen);
  const rest = fullText.slice(headLen);
  const kwRe = /\b(memory|so-?dimm|soldered|onboard|storage|m\.2|nvme|pcie|ssd|slot|maintenance|disassembly|teardown|heatsink|thermal|grease|paste|liquid metal|phase[- ]change|schematic|boardview|motherboard|bios|boot menu|f2|f12|f10|del|beep|blink|led code|diagnostic|graphics|integrated|discrete|rtx|radeon|geforce|release|announced|la-[a-z0-9]{4,}|da0[a-z0-9]{4,}|nm-[a-z0-9]{3,}|6050a[0-9]{5,})\b/gi;
  const windows = [];
  let m;
  while ((m = kwRe.exec(rest)) !== null && windows.length < 14) {
    const start = Math.max(0, m.index - 250);
    const end = Math.min(rest.length, m.index + 650);
    if (windows.length > 0 && start <= windows[windows.length - 1][1]) {
      windows[windows.length - 1][1] = Math.max(windows[windows.length - 1][1], end);
    } else {
      windows.push([start, end]);
    }
  }
  if (windows.length === 0) return fullText.slice(0, maxChars);
  let body = head;
  for (const [s, e] of windows) {
    const chunk = ' ... ' + rest.slice(s, e);
    if (body.length + chunk.length > maxChars) break;
    body += chunk;
  }
  return body.slice(0, maxChars);
}

async function fetchExcerpt(urlStr, maxChars = 12000) {
  try {
    const res = await fetch(urlStr, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
      redirect: 'follow',
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) return { ok: false, status: res.status, text: '' };
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('pdf') || urlStr.toLowerCase().endsWith('.pdf')) {
      if (!PDFTOTEXT_OK) return { ok: true, status: res.status, text: '' };
      const ab = await res.arrayBuffer();
      if (ab.byteLength > 8 * 1024 * 1024) return { ok: true, status: res.status, text: '' };
      const tmpPdf = `/tmp/corgi_${crypto.randomBytes(6).toString('hex')}.pdf`;
      try {
        fs.writeFileSync(tmpPdf, Buffer.from(ab));
        const txt = execFileSync('pdftotext', ['-l', '15', tmpPdf, '-'], { timeout: 8000, maxBuffer: 2 * 1024 * 1024 }).toString('utf8');
        return { ok: true, status: res.status, text: extractRelevantText(txt.replace(/\s+/g, ' ').trim(), maxChars) };
      } catch {
        return { ok: true, status: res.status, text: '' };
      } finally {
        try { fs.unlinkSync(tmpPdf); } catch {}
      }
    }
    if (!ct.includes('text') && !ct.includes('html') && !ct.includes('json')) {
      return { ok: true, status: res.status, text: '' };
    }
    const raw = await res.text();
    return { ok: true, status: res.status, text: extractRelevantText(stripHtml(raw), maxChars) };
  } catch {
    return { ok: false, status: 0, text: '' };
  }
}

async function verifyImageUrl(urlStr) {
  if (typeof urlStr !== 'string' || !urlStr.startsWith('https://')) return false;
  try {
    const res = await fetch(urlStr, {
      method: 'HEAD',
      headers: { 'User-Agent': UA },
      redirect: 'follow',
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return false;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    return ct.startsWith('image/');
  } catch {
    return false;
  }
}

async function fetchIfixitCategoryImages(model) {
  const clean = s => String(s || '').replace(/（[^）]*）|\([^)]*\)/g, ' ').replace(/[\u4e00-\u9fff]+/g, ' ').replace(/\s+/g, ' ').trim();
  const q = clean(model.modelCode || model.displayName);
  if (!q || q.length < 3) return [];
  try {
    const sRes = await fetch('https://www.ifixit.com/api/2.0/suggest/' + encodeURIComponent(q) + '?doctypes=category', {
      headers: { 'User-Agent': UA, accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    if (!sRes.ok) return [];
    const sData = await sRes.json();
    const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const qNorm = norm(q);
    const hit = (sData.results || []).find(r => {
      const t = norm(r.title || r.display_title);
      return t && (t === qNorm || t.includes(qNorm) || qNorm.includes(t)) && Math.abs(t.length - qNorm.length) <= 18;
    });
    if (!hit?.title) return [];
    const wRes = await fetch('https://www.ifixit.com/api/2.0/wikis/CATEGORY/' + encodeURIComponent(hit.title), {
      headers: { 'User-Agent': UA, accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    if (!wRes.ok) return [];
    const wiki = await wRes.json();
    const out = [];
    const imgUrl = wiki?.image?.standard || wiki?.image?.medium || wiki?.image?.large;
    if (typeof imgUrl === 'string' && imgUrl.startsWith('https://')) {
      out.push({
        url: imgUrl,
        kind: 'product',
        caption: `iFixit 公开设备图（${wiki.display_title || hit.title}）`,
        sourceUrl: wiki.url || `https://www.ifixit.com/Device/${encodeURIComponent(hit.title)}`,
        sourceTitle: `iFixit: ${wiki.display_title || hit.title}`,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function cleanModelQueryName(model) {
  const clean = s => {
    let t = String(s || '').replace(/（[^）]*）|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
    const asciiOnly = t.replace(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (asciiOnly.length >= 4) t = asciiOnly;
    return t;
  };
  const disp = clean(model.displayName);
  const code = clean(model.modelCode);
  const brand = (model.brandId || '').toLowerCase();
  let name = code && !disp.toLowerCase().includes(code.toLowerCase()) ? `${disp} ${code}`.trim() : (disp || code);
  if (brand && brand !== 'other' && !name.toLowerCase().includes(brand)) name = `${brand} ${name}`.trim();
  return name;
}

function buildSearchQueries(model, mode) {
  const name = cleanModelQueryName(model);
  const brand = (model.brandId || '').toLowerCase();
  if (mode === 'mem_ssd') {
    if (brand === 'lenovo') return [`${name} site:psref.lenovo.com`, `${name} site:lenovo.com memory slots M.2 SSD`];
    if (brand === 'dell') return [`${name} site:dell.com specifications memory storage`, `${name} site:dell.com memory slots M.2`];
    if (brand === 'hp') return [`${name} site:hp.com specifications memory M.2`, `${name} site:hp.com QuickSpecs OR Maintenance and Service Guide`];
    if (brand === 'asus') return [`${name} site:asus.com specifications memory M.2`, `${name} site:asus.com Expansion Slots`];
    if (brand === 'acer') return [`${name} site:acer.com specifications memory SSD`];
    return [`${name} official specifications memory slots M.2 SSD`];
  }
  if (mode === 'board') {
    return [
      `${name} schematic boardview bios`,
      `${name} motherboard part number schematic bios`,
    ];
  }
  if (mode === 'meta_bios') {
    return [
      `${name} official specifications release year graphics GPU`,
      `${name} user manual BIOS setup key boot menu LED blink diagnostic code`,
    ];
  }
  return [
    `${name} notebookcheck review maintenance`,
    `${name} laptopmedia disassembly upgrade`,
    `${name} service manual thermal grease OR liquid metal OR phase change`,
  ];
}

function rankCandidates(results, model, mode) {
  const brandDomains = OEM_DOMAINS[(model.brandId || '').toLowerCase()] || ALL_OEM_DOMAINS;
  const seen = new Set();
  const dedup = [];
  for (const r of results) {
    if (seen.has(r.url)) continue;
    seen.add(r.url);
    let score = 0;
    if ((mode === 'mem_ssd' || mode === 'meta_bios') && hostMatches(r.url, brandDomains)) score += 100;
    if (mode === 'board' && hostMatches(r.url, REPAIR_DOMAINS)) score += 100;
    if (mode === 'tim_inv' && hostMatches(r.url, TIM_TRUSTED_DOMAINS)) score += 80;
    if (/schematic|boardview|bios|la-|da0|nm-|6050a/i.test(r.title + ' ' + r.snippet)) score += mode === 'board' ? 30 : 10;
    if (/psref|quickspecs|specifications|manual|maintenance|disassembly/i.test(r.title + ' ' + r.url)) score += 20;
    dedup.push({ ...r, score });
  }
  dedup.sort((a, b) => b.score - a.score);
  return dedup;
}

function extractJsonObject(text) {
  const cleaned = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) throw new Error('No JSON object in LLM output');
  return JSON.parse(cleaned.slice(start, end + 1));
}

async function callLlmOnce(baseUrl, apiKey, modelName, systemPrompt, userPrompt) {
  const endpoint = baseUrl.replace(/\/+$/, '') + '/chat/completions';
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: modelName,
      temperature: 0,
      max_tokens: 1800,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
    signal: AbortSignal.timeout(45000),
  });
  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}: ${errTxt.slice(0, 200)}`);
  }
  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content;
  if (!content || typeof content !== 'string') throw new Error('Empty LLM response');
  return extractJsonObject(content);
}

async function callLlm(baseUrl, apiKey, primaryModel, fallbackModel, systemPrompt, userPrompt) {
  try {
    return await callLlmOnce(baseUrl, apiKey, primaryModel, systemPrompt, userPrompt);
  } catch (err) {
    if (!fallbackModel || fallbackModel === primaryModel) throw err;
    console.warn(`[LLM] primary ${primaryModel} failed (${err.message}), falling back to ${fallbackModel}`);
    return await callLlmOnce(baseUrl, apiKey, fallbackModel, systemPrompt, userPrompt);
  }
}

function buildPrompts(model, mode, evidenceDocs) {
  const evidenceText = evidenceDocs
    .map((d, i) => `[E${i + 1}] URL: ${d.url}\nTitle: ${d.title}\nSnippet: ${d.snippet}\nExcerpt: ${d.excerpt || '(none)'}`)
    .join('\n\n');

  const systemPrompt = [
    'You are a strict laptop hardware specification verifier.',
    'Output ONLY one valid JSON object. No markdown fences, no commentary.',
    'NEVER guess or infer missing hardware facts. Only extract values explicitly confirmed in the provided evidence.',
    'Every URL you output MUST be copied verbatim from the provided [E*] URL list.',
    'If evidence is insufficient, ambiguous across sub-configurations, or for a different model, return {"skip": true}.',
  ].join(' ');

  let taskSpec = '';
  if (mode === 'mem_ssd') {
    taskSpec = [
      'Task: Extract missing physical memory slot count, physical SSD slot count, and (if explicitly confirmed) release year and gpuType from official OEM evidence.',
      'Rules:',
      '- memorySlotsTotal: integer (0 if soldered-only / onboard-only; physical SO-DIMM/CAMM slot count if socketed). Omit if already present or ambiguous.',
      '- memoryType: concise Chinese/technical string, e.g. "DDR5-5600 SO-DIMM" or "LPDDR5X 板载内存".',
      '- ssdSlotsTotal: integer physical M.2/SSD slots (do NOT count 2.5-inch SATA HDD-only bays unless official spec explicitly certifies SATA SSD). Omit if already present or ambiguous.',
      '- ssdType: concise string, e.g. "2× M.2 2280 PCIe Gen4 x4 NVMe".',
      '- year: integer release year (2000-2027) ONLY if explicitly stated in official doc and hasYear is false.',
      '- gpuType: "integrated" (if official spec confirms integrated graphics only) or "discrete" (if official spec confirms discrete GPU) ONLY if hasGpuType is false.',
      '- sources: array of {"url","title","scope","accessedAt"} using ONLY official OEM URLs from [E*].',
      'Return JSON schema: {"skip":false,"memorySlotsTotal":number?,"memoryType":string?,"ssdSlotsTotal":number?,"ssdType":string?,"year":number?,"gpuType":"integrated"|"discrete"?,"sources":[...]} or {"skip":true}.',
    ].join('\n');
  } else if (mode === 'board') {
    taskSpec = [
      'Task: Extract exact motherboard part number (boardNumber), optional boardRevision, and >=2 independent repair-site document links (schematic/boardview/bios).',
      'Rules:',
      '- boardNumber: exact PCB code like "LA-L99FP", "DA0X8HMB8E0", "NM-E531", "6050A3375101". Never use the marketing model name.',
      '- boardRevision: optional short rev string like "Rev 1.0" if explicitly confirmed.',
      '- boardDocuments: array of >=2 objects from AT LEAST 2 DIFFERENT independent repair-site hostnames in [E*]. Each object: {"title","kind":"schematic"|"boardview"|"bios","scope","url"}. Ordinary OEM user manuals do NOT count.',
      '- sources: array of {"url","title","scope","accessedAt"} matching the verified repair-site URLs.',
      'Return JSON schema: {"skip":false,"boardNumber":string,"boardRevision":string?,"boardDocuments":[...],"sources":[...]} or {"skip":true}.',
    ].join('\n');
  } else if (mode === 'meta_bios') {
    taskSpec = [
      'Task: Extract missing metadata & official reference fields: year, gpuType, model-specific biosKeys, diagnosticCodes, warrantyUrl, and official resources.',
      'Rules:',
      '- year: integer release year (2000-2027) ONLY if explicitly confirmed for this exact model and hasYear is false.',
      '- gpuType: "integrated" (only integrated graphics) or "discrete" (has discrete GPU) ONLY if explicitly confirmed and hasGpuType is false.',
      '- biosKeys: object {"setup":string,"bootMenu":string,"recovery":string?} ONLY when an official manual/support doc for THIS model explicitly states the BIOS/Boot keys (do NOT repeat generic brand guesses). Omit if hasSpecificBios is true.',
      '- diagnosticCodes: array of {"code":string,"description":string,"sourceUrl":string} ONLY when official manual explicitly lists LED blink / beep diagnostic codes for this model.',
      '- warrantyUrl: official OEM product/support/warranty https URL from [E*] if hasWarrantyUrl is false.',
      '- resources: array of {"title":string,"url":string,"kind":"manual"|"specification"|"product"|"teardown","scope":string} from [E*].',
      '- sources: array of {"url","title","scope","accessedAt"} from [E*].',
      'Return JSON schema: {"skip":false,"year":number?,"gpuType":"integrated"|"discrete"?,"biosKeys":{...}?,"diagnosticCodes":[...]?,"warrantyUrl":string?,"resources":[...]?,"sources":[...]} or {"skip":true}.',
    ].join('\n');
  } else {
    taskSpec = [
      'Task: Extract factory thermal interface material (cpuTim, gpuTim), gpuType, and motherboard orientation (invertedMotherboard).',
      'Rules:',
      '- cpuTim / gpuTim: only when evidence explicitly names chip-level factory TIM (e.g. "传统导热硅脂", "相变导热垫", "液态金属"). If official spec confirms iGPU-only (no discrete GPU), set gpuTim to "无" and gpuType to "integrated". Never guess.',
      '- gpuType: "integrated" or "discrete" ONLY if explicitly confirmed and hasGpuType is false.',
      '- invertedMotherboard: boolean. false if removing bottom cover gives direct access to heatsink/fans without removing motherboard; true only if motherboard must be removed and flipped to access heatsink. Omit if unclear.',
      '- sources: array of {"url","title","scope","accessedAt"} from [E*].',
      'Return JSON schema: {"skip":false,"cpuTim":string?,"gpuTim":string?,"gpuType":"integrated"|"discrete"?,"invertedMotherboard":boolean?,"sources":[...]} or {"skip":true}.',
    ].join('\n');
  }

  const userPrompt = [
    'Target Model:',
    JSON.stringify({
      id: model.id,
      brandId: model.brandId,
      displayName: model.displayName,
      modelCode: model.modelCode,
      year: model.year,
      hasMem: typeof model.memorySlotsTotal === 'number',
      hasSsd: typeof model.ssdSlotsTotal === 'number',
      hasBoard: Boolean(model.boardNumber),
      hasCpuTim: Boolean(model.cpuTim),
      hasGpuTim: Boolean(model.gpuTim),
      hasInv: typeof model.invertedMotherboard === 'boolean',
      hasYear: typeof model.year === 'number',
      hasGpuType: model.gpuType === 'integrated' || model.gpuType === 'discrete',
      hasSpecificBios: hasSpecificBiosKeys(model),
      hasWarrantyUrl: Boolean(model.warrantyUrl),
      today: TODAY,
    }),
    '',
    taskSpec,
    '',
    'Evidence:',
    evidenceText,
  ].join('\n');

  return { systemPrompt, userPrompt };
}

function mergeSources(model, newSources, evidenceLevel) {
  const existing = Array.isArray(model.sources) ? model.sources : [];
  const urls = new Set(existing.map(s => s.url));
  for (const s of newSources) {
    if (urls.has(s.url)) continue;
    existing.push({
      url: s.url,
      title: String(s.title || getHost(s.url)).slice(0, 180),
      scope: String(s.scope || model.modelCode || model.displayName || '').slice(0, 200),
      accessedAt: TODAY,
      evidenceLevel,
    });
    urls.add(s.url);
  }
  model.sources = existing;
}

function applyOptionalYearAndGpu(model, parsed, fields) {
  if (typeof model.year !== 'number' && Number.isInteger(parsed.year) && parsed.year >= 2000 && parsed.year <= 2027) {
    model.year = parsed.year;
    fields.push('year');
  }
  if (!model.gpuType && (parsed.gpuType === 'integrated' || parsed.gpuType === 'discrete')) {
    model.gpuType = parsed.gpuType;
    fields.push('gpuType');
    if (parsed.gpuType === 'integrated' && !model.gpuTim) {
      model.gpuTim = '无';
      fields.push('gpuTim');
    }
  }
}

function validateAndApply(model, mode, parsed, allowedUrls) {
  if (!parsed || parsed.skip === true) return { applied: false, fields: [], reason: 'llm_skip' };
  const sources = Array.isArray(parsed.sources) ? parsed.sources : [];
  const validSources = sources.filter(
    s => s && typeof s.url === 'string' && s.url.startsWith('https://') && allowedUrls.has(s.url)
  );
  if (validSources.length === 0) return { applied: false, fields: [], reason: 'no_valid_sources' };

  const brandDomains = OEM_DOMAINS[(model.brandId || '').toLowerCase()] || ALL_OEM_DOMAINS;
  const fields = [];

  if (mode === 'mem_ssd') {
    const officialSources = validSources.filter(s => hostMatches(s.url, brandDomains));
    if (officialSources.length === 0) return { applied: false, fields: [], reason: 'no_official_source' };

    if (
      typeof model.memorySlotsTotal !== 'number' &&
      typeof parsed.memorySlotsTotal === 'number' &&
      Number.isInteger(parsed.memorySlotsTotal) &&
      parsed.memorySlotsTotal >= 0 &&
      parsed.memorySlotsTotal <= 8
    ) {
      model.memorySlotsTotal = parsed.memorySlotsTotal;
      fields.push('memorySlotsTotal');
      if (!model.memoryType && typeof parsed.memoryType === 'string' && parsed.memoryType.trim()) {
        model.memoryType = parsed.memoryType.trim().slice(0, 120);
      }
    }
    if (
      typeof model.ssdSlotsTotal !== 'number' &&
      typeof parsed.ssdSlotsTotal === 'number' &&
      Number.isInteger(parsed.ssdSlotsTotal) &&
      parsed.ssdSlotsTotal >= 0 &&
      parsed.ssdSlotsTotal <= 6
    ) {
      model.ssdSlotsTotal = parsed.ssdSlotsTotal;
      fields.push('ssdSlotsTotal');
      if (!model.ssdType && typeof parsed.ssdType === 'string' && parsed.ssdType.trim()) {
        model.ssdType = parsed.ssdType.trim().slice(0, 160);
      }
    }
    applyOptionalYearAndGpu(model, parsed, fields);
    if (fields.length === 0) return { applied: false, fields: [] };
    mergeSources(model, officialSources, 'official_specification');
    return { applied: true, fields };
  }

  if (mode === 'board') {
    if (model.boardNumber) return { applied: false, fields: [] };
    const bn = typeof parsed.boardNumber === 'string' ? parsed.boardNumber.trim() : '';
    if (!bn || !/^[A-Za-z0-9][A-Za-z0-9._\/-]{3,36}$/.test(bn)) {
      return { applied: false, fields: [], reason: 'invalid_board_number' };
    }
    const docs = Array.isArray(parsed.boardDocuments) ? parsed.boardDocuments : [];
    const validDocs = [];
    const hosts = new Set();
    for (const d of docs) {
      if (!d || typeof d.url !== 'string' || !d.url.startsWith('https://') || !allowedUrls.has(d.url)) continue;
      if (!['schematic', 'boardview', 'bios'].includes(d.kind)) continue;
      if (hostMatches(d.url, ALL_OEM_DOMAINS)) continue;
      const h = getHost(d.url);
      if (!h) continue;
      hosts.add(h);
      validDocs.push({
        title: String(d.title || `${model.displayName} ${bn} ${d.kind}`).slice(0, 160),
        kind: d.kind,
        scope: String(d.scope || `${model.modelCode || model.displayName} / ${bn}`).slice(0, 160),
        url: d.url,
      });
    }
    if (hosts.size < 2 || validDocs.length < 2) {
      return { applied: false, fields: [], reason: 'lt2_independent_repair_domains' };
    }
    model.boardNumber = bn;
    if (!model.boardRevision && typeof parsed.boardRevision === 'string' && parsed.boardRevision.trim().length <= 40) {
      model.boardRevision = parsed.boardRevision.trim();
    }
    const existingDocs = Array.isArray(model.boardDocuments) ? model.boardDocuments : [];
    const docUrls = new Set(existingDocs.map(x => x.url));
    for (const d of validDocs) {
      if (!docUrls.has(d.url)) {
        existingDocs.push(d);
        docUrls.add(d.url);
      }
    }
    model.boardDocuments = existingDocs;
    mergeSources(model, validSources, 'repair_reference');
    return { applied: true, fields: ['boardNumber'] };
  }

  if (mode === 'meta_bios') {
    const trustedSources = validSources.filter(s => hostMatches(s.url, TIM_TRUSTED_DOMAINS));
    if (trustedSources.length === 0) return { applied: false, fields: [], reason: 'no_trusted_meta_source' };
    const officialSources = trustedSources.filter(s => hostMatches(s.url, brandDomains));

    applyOptionalYearAndGpu(model, parsed, fields);

    if (!hasSpecificBiosKeys(model) && officialSources.length > 0 && parsed.biosKeys && typeof parsed.biosKeys === 'object') {
      const setup = typeof parsed.biosKeys.setup === 'string' ? parsed.biosKeys.setup.trim() : '';
      const bootMenu = typeof parsed.biosKeys.bootMenu === 'string' ? parsed.biosKeys.bootMenu.trim() : '';
      const recovery = typeof parsed.biosKeys.recovery === 'string' ? parsed.biosKeys.recovery.trim() : '';
      if (setup && !setup.includes('品牌级官方参考')) {
        model.biosKeys = {
          setup: setup.slice(0, 220),
          bootMenu: (bootMenu || model.biosKeys?.bootMenu || '').slice(0, 220),
          ...(recovery ? { recovery: recovery.slice(0, 220) } : {}),
        };
        fields.push('biosKeys');
      }
    }

    if (officialSources.length > 0 && Array.isArray(parsed.diagnosticCodes) && parsed.diagnosticCodes.length > 0) {
      const existingDiag = Array.isArray(model.diagnosticCodes) ? model.diagnosticCodes : [];
      const seenCodes = new Set(existingDiag.map(x => String(x.code || '').toLowerCase()));
      let addedDiag = 0;
      for (const dc of parsed.diagnosticCodes) {
        if (!dc || typeof dc.code !== 'string' || typeof dc.description !== 'string') continue;
        if (typeof dc.sourceUrl !== 'string' || !allowedUrls.has(dc.sourceUrl)) continue;
        const key = dc.code.trim().toLowerCase();
        if (!key || seenCodes.has(key)) continue;
        existingDiag.push({
          code: dc.code.trim().slice(0, 60),
          description: dc.description.trim().slice(0, 200),
          sourceUrl: dc.sourceUrl,
        });
        seenCodes.add(key);
        addedDiag++;
      }
      if (addedDiag > 0) {
        model.diagnosticCodes = existingDiag.slice(0, 25);
        fields.push('diagnosticCodes');
      }
    }

    if (!model.warrantyUrl && typeof parsed.warrantyUrl === 'string' && allowedUrls.has(parsed.warrantyUrl) && hostMatches(parsed.warrantyUrl, brandDomains)) {
      model.warrantyUrl = parsed.warrantyUrl;
      fields.push('warrantyUrl');
    }

    if (Array.isArray(parsed.resources) && parsed.resources.length > 0) {
      const existingRes = Array.isArray(model.resources) ? model.resources : [];
      const resUrls = new Set(existingRes.map(x => x.url));
      let addedRes = 0;
      for (const r of parsed.resources) {
        if (!r || typeof r.url !== 'string' || !allowedUrls.has(r.url) || resUrls.has(r.url)) continue;
        if (!hostMatches(r.url, TIM_TRUSTED_DOMAINS)) continue;
        const kind = ['manual', 'specification', 'product', 'teardown'].includes(r.kind) ? r.kind : 'reference';
        existingRes.push({
          title: String(r.title || getHost(r.url)).slice(0, 160),
          url: r.url,
          kind,
          reviewedAt: TODAY,
          scope: String(r.scope || model.modelCode || model.displayName || '').slice(0, 200),
        });
        resUrls.add(r.url);
        addedRes++;
      }
      if (addedRes > 0) {
        model.resources = existingRes.slice(0, 20);
        fields.push('resources');
      }
    }

    if (fields.length === 0) return { applied: false, fields: [] };
    mergeSources(model, trustedSources, officialSources.length > 0 ? 'official_specification' : 'official_repair_reference');
    return { applied: true, fields };
  }

  // tim_inv
  const trustedSources = validSources.filter(s => hostMatches(s.url, TIM_TRUSTED_DOMAINS));
  if (trustedSources.length === 0) return { applied: false, fields: [], reason: 'no_trusted_tim_source' };
  if (!model.cpuTim && typeof parsed.cpuTim === 'string' && parsed.cpuTim.trim().length > 0 && parsed.cpuTim.trim().length <= 40) {
    model.cpuTim = parsed.cpuTim.trim();
    fields.push('cpuTim');
  }
  if (!model.gpuTim && typeof parsed.gpuTim === 'string' && parsed.gpuTim.trim().length > 0 && parsed.gpuTim.trim().length <= 40) {
    model.gpuTim = parsed.gpuTim.trim();
    fields.push('gpuTim');
  }
  if (typeof model.invertedMotherboard !== 'boolean' && typeof parsed.invertedMotherboard === 'boolean') {
    model.invertedMotherboard = parsed.invertedMotherboard;
    fields.push('invertedMotherboard');
  }
  applyOptionalYearAndGpu(model, parsed, fields);
  if (fields.length === 0) return { applied: false, fields: [] };
  mergeSources(model, trustedSources, 'official_repair_reference');
  return { applied: true, fields };
}

function slugify(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function normKey(str) {
  return String(str || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function selectDiscoverySeeds(state, maxSeeds) {
  const now = Date.now();
  const tried = state.discoverySeedTried && typeof state.discoverySeedTried === 'object' ? state.discoverySeedTried : {};
  let cursor = Number.isInteger(state.discoverySeedCursor) ? state.discoverySeedCursor : 0;
  const total = DISCOVERY_SEEDS.length;
  const picked = [];
  let scanned = 0;
  while (picked.length < maxSeeds && scanned < total) {
    const seed = DISCOVERY_SEEDS[cursor % total];
    cursor = (cursor + 1) % total;
    scanned++;
    const last = tried[seed.key];
    if (last && now - Date.parse(last) < SEED_COOLDOWN_MS) continue;
    picked.push(seed);
  }
  if (picked.length === 0) {
    // All seeds in cooldown: take oldest batch from cursor
    for (let i = 0; i < Math.min(maxSeeds, total); i++) {
      picked.push(DISCOVERY_SEEDS[cursor % total]);
      cursor = (cursor + 1) % total;
    }
  }
  return { picked, nextCursor: cursor };
}

async function runDiscovery(models, state, cfg, maxSeeds, concurrency, startedAt, maxRuntimeMs) {
  const existingIds = new Set(models.map(m => m.id));
  const existingKeys = new Set();
  for (const m of models) {
    if (!isPlatform(m)) continue;
    if (m.modelCode) existingKeys.add(`${m.brandId}|mc|${normKey(m.modelCode)}`);
    if (m.displayName) existingKeys.add(`${m.brandId}|dn|${normKey(m.displayName)}`);
  }

  const { picked, nextCursor } = selectDiscoverySeeds(state, maxSeeds);
  state.discoverySeedCursor = nextCursor;
  if (!state.discoverySeedTried || typeof state.discoverySeedTried !== 'object') state.discoverySeedTried = {};
  const discoverySeedTriedDelta = {};
  const addedModels = [];
  let attemptedSeeds = 0;
  let idx = 0;

  async function seedWorker() {
    while (idx < picked.length) {
      if (Date.now() - startedAt > maxRuntimeMs) {
        console.warn('[discover] reached MAX_RUNTIME_MS, stopping early');
        break;
      }
      const seed = picked[idx++];
      attemptedSeeds++;
      const nowIso = new Date().toISOString();
      state.discoverySeedTried[seed.key] = nowIso;
      discoverySeedTriedDelta[seed.key] = nowIso;

      let hits = [];
      try {
        hits = await webSearch(seed.query);
      } catch (err) {
        console.warn(`[discover] seed ${seed.brandId} search error: ${err.message}`);
        continue;
      }
      const brandDomains = OEM_DOMAINS[seed.brandId] || ALL_OEM_DOMAINS;
      const officialHits = hits.filter(h => hostMatches(h.url, brandDomains)).slice(0, 8);
      if (officialHits.length === 0) continue;

      const evidenceDocs = [];
      for (let i = 0; i < officialHits.length; i++) {
        let excerpt = '';
        if (i < 4) {
          const fetched = await fetchExcerpt(officialHits[i].url, 8000);
          if (fetched.ok) excerpt = fetched.text;
        }
        evidenceDocs.push({ ...officialHits[i], excerpt });
      }
      const allowedUrls = new Set(evidenceDocs.map(d => d.url));
      const evidenceText = evidenceDocs
        .map((d, i) => `[E${i + 1}] URL: ${d.url}\nTitle: ${d.title}\nSnippet: ${d.snippet}\nExcerpt: ${d.excerpt || '(none)'}`)
        .join('\n\n');

      const systemPrompt = [
        'You are a strict hardware catalog curator.',
        'Extract distinct laptop/hardware PLATFORM models (NOT individual retail SKUs) explicitly documented on official OEM pages in the evidence.',
        'Output ONLY one valid JSON object: {"models": [...]} with up to 6 verified platforms. Never guess specs. Copy URLs verbatim from [E*].',
      ].join(' ');

      const userPrompt = [
        `Target brandId: ${seed.brandId}`,
        'For each distinct hardware platform confirmed in [E*], output:',
        '{',
        '  "displayName": string (full official model name, e.g. "MSI Raider GE78 HX 14V"),',
        '  "modelCode": string (official series/chassis code, e.g. "GE78 HX 14V" or "A16-71M"),',
        '  "year": integer (2015-2027, only if confirmed) or null,',
        '  "configurationScope": string (concise scope of this platform),',
        '  "memorySlotsTotal": integer or null (only if explicitly confirmed),',
        '  "memoryType": string or null,',
        '  "ssdSlotsTotal": integer or null (only if explicitly confirmed),',
        '  "ssdType": string or null,',
        '  "gpuType": "integrated"|"discrete" or null,',
        '  "sourceUrl": string (exact official https URL from [E*]),',
        '  "sourceTitle": string',
        '}',
        '',
        'Evidence:',
        evidenceText,
      ].join('\n');

      let parsed;
      try {
        parsed = await callLlm(cfg.baseUrl, cfg.apiKey, cfg.primaryModel, cfg.fallbackModel, systemPrompt, userPrompt);
      } catch (err) {
        console.warn(`[discover] seed ${seed.brandId} LLM error: ${err.message}`);
        continue;
      }
      const list = Array.isArray(parsed?.models) ? parsed.models : [];
      for (const item of list) {
        if (!item || typeof item.displayName !== 'string' || typeof item.modelCode !== 'string') continue;
        if (typeof item.sourceUrl !== 'string' || !allowedUrls.has(item.sourceUrl) || !hostMatches(item.sourceUrl, brandDomains)) continue;
        const displayName = item.displayName.trim().slice(0, 180);
        const modelCode = item.modelCode.trim().slice(0, 100);
        if (displayName.length < 4 || modelCode.length < 2) continue;
        const mcKey = `${seed.brandId}|mc|${normKey(modelCode)}`;
        const dnKey = `${seed.brandId}|dn|${normKey(displayName)}`;
        if (existingKeys.has(mcKey) || existingKeys.has(dnKey)) continue;
        const baseId = `auto-${seed.brandId}-${slugify(modelCode || displayName)}`;
        if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{3,119}$/.test(baseId) || existingIds.has(baseId)) continue;

        const newModel = {
          id: baseId,
          brandId: seed.brandId,
          displayName,
          modelCode,
          year: Number.isInteger(item.year) && item.year >= 2000 && item.year <= 2027 ? item.year : null,
          manufacturerSku: null,
          configurationScope: String(item.configurationScope || `${displayName} 官方平台规格`).slice(0, 500),
          machineTypes: [],
          cpuTim: null,
          gpuTim: item.gpuType === 'integrated' ? '无' : null,
          gpuType: item.gpuType === 'integrated' || item.gpuType === 'discrete' ? item.gpuType : null,
          invertedMotherboard: null,
          batteryConnector: null,
          memorySlotsTotal: Number.isInteger(item.memorySlotsTotal) && item.memorySlotsTotal >= 0 && item.memorySlotsTotal <= 8 ? item.memorySlotsTotal : null,
          memoryType: typeof item.memoryType === 'string' && item.memoryType.trim() ? item.memoryType.trim().slice(0, 120) : null,
          ssdSlotsTotal: Number.isInteger(item.ssdSlotsTotal) && item.ssdSlotsTotal >= 0 && item.ssdSlotsTotal <= 6 ? item.ssdSlotsTotal : null,
          ssdType: typeof item.ssdType === 'string' && item.ssdType.trim() ? item.ssdType.trim().slice(0, 160) : null,
          boardNumber: null,
          boardRevision: null,
          boardDocuments: [],
          biosKeys: null,
          diagnosticCodes: [],
          warrantyUrl: item.sourceUrl,
          images: [],
          resources: [
            {
              title: String(item.sourceTitle || `${displayName} 官方规格`).slice(0, 160),
              url: item.sourceUrl,
              kind: 'specification',
              reviewedAt: TODAY,
              scope: `${displayName} 官方页面`,
            },
          ],
          sources: [
            {
              url: item.sourceUrl,
              title: String(item.sourceTitle || `${displayName} 官方规格`).slice(0, 180),
              scope: `${displayName} (${modelCode})`,
              accessedAt: TODAY,
              evidenceLevel: 'official_specification',
            },
          ],
          verificationStatus: 'reference',
        };

        models.push(newModel);
        existingIds.add(baseId);
        existingKeys.add(mcKey);
        existingKeys.add(dnKey);
        addedModels.push(newModel);
        console.log(`[discover] ADDED ${baseId} (${displayName} | ${modelCode})`);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, picked.length || 1) }, () => seedWorker()));
  return { addedModels, attemptedSeeds, discoverySeedCursor: nextCursor, discoverySeedTriedDelta };
}

const LANE_MODES = {
  lane_a: ['board', 'tim_inv', 'meta_bios', 'discover', 'mem_ssd'],
  lane_b: ['tim_inv', 'meta_bios', 'board'],
  lane_c: ['meta_bios', 'board', 'tim_inv', 'mem_ssd'],
  lane_d: ['board', 'tim_inv', 'meta_bios', 'discover'],
  all: ['discover', 'mem_ssd', 'meta_bios', 'board', 'tim_inv'],
};

const LANE_SHARDS = {
  lane_a: 0,
  lane_b: 1,
  lane_c: 2,
  lane_d: 3,
};

const SHARED_MODES = new Set(['board', 'tim_inv', 'meta_bios', 'mem_ssd']);

function pickMode(requested, lane, state, stats, models) {
  if (requested !== 'auto') return { mode: requested, laneModeIndex: null };
  const modes = LANE_MODES[lane] || LANE_MODES.all;
  if (!state.laneModeIndex || typeof state.laneModeIndex !== 'object') state.laneModeIndex = {};
  const prevIdx = Number.isInteger(state.laneModeIndex[lane]) ? state.laneModeIndex[lane] : (lane === 'all' ? (state.lastModeIndex ?? -1) : -1);
  const nextIdx = (prevIdx + 1) % modes.length;
  state.laneModeIndex[lane] = nextIdx;
  if (lane === 'all') state.lastModeIndex = nextIdx;
  let chosen = modes[nextIdx];
  if (chosen === 'mem_ssd') {
    const memDone = stats.memSlots >= stats.total && stats.ssdSlots >= stats.total;
    const noEligible = Array.isArray(models) && selectTargets(models, 'mem_ssd', state, 1, lane).length === 0;
    if (memDone || noEligible) {
      chosen = (lane === 'lane_a' || lane === 'lane_d') ? 'board' : 'meta_bios';
    }
  }
  return { mode: chosen, laneModeIndex: nextIdx };
}

function selectTargets(models, mode, state, batchSize, lane = 'all') {
  const now = Date.now();
  const attempted = state.attempted || {};
  const candidates = [];
  for (const m of models) {
    if (!isPlatform(m)) continue;
    let needs = false;
    if (mode === 'mem_ssd') {
      needs = typeof m.memorySlotsTotal !== 'number' || typeof m.ssdSlotsTotal !== 'number';
    } else if (mode === 'board') {
      needs = !m.boardNumber;
    } else if (mode === 'meta_bios') {
      needs =
        typeof m.year !== 'number' ||
        (m.gpuType !== 'integrated' && m.gpuType !== 'discrete') ||
        !Array.isArray(m.images) ||
        m.images.length === 0 ||
        !hasSpecificBiosKeys(m) ||
        !m.warrantyUrl;
    } else {
      needs = !m.cpuTim || !m.gpuTim || typeof m.invertedMotherboard !== 'boolean';
    }
    if (!needs) continue;
    const lastTry = attempted[m.id]?.[mode];
    if (lastTry && now - Date.parse(lastTry) < COOLDOWN_MS) continue;
    candidates.push(m);
  }

  const isIfixit = m => String(m.id || '').startsWith('ifixit-');
  const cmpId = (a, b) => String(a.id || '').localeCompare(String(b.id || ''));
  if (mode === 'mem_ssd') {
    const memRank = m => (isIfixit(m) ? 0 : 5000) + (Number(m.year) || 0);
    candidates.sort((a, b) => (memRank(b) - memRank(a)) || cmpId(a, b));
  } else if (mode === 'board') {
    const boardRank = m => {
      const y = Number(m.year) || 0;
      const prefixBonus = isIfixit(m) ? 0 : 1000;
      if (y >= 2016 && y <= 2023) return 4000 + prefixBonus + y;
      if (y === 2024 || (y >= 2012 && y <= 2015)) return 2500 + prefixBonus + y;
      if (y === 0) return 2000 + prefixBonus;
      return 1000 + y;
    };
    candidates.sort((a, b) => (boardRank(b) - boardRank(a)) || cmpId(a, b));
  } else if (mode === 'meta_bios') {
    const metaRank = m => {
      let score = isIfixit(m) ? 0 : 1500;
      if (!Array.isArray(m.images) || m.images.length === 0) score += 2500;
      if (typeof m.year !== 'number') score += 1200;
      if (!m.gpuType) score += 1000;
      if (!hasSpecificBiosKeys(m)) score += 600;
      return score + (Number(m.year) || 0);
    };
    candidates.sort((a, b) => (metaRank(b) - metaRank(a)) || cmpId(a, b));
  } else {
    const timRank = m => {
      const y = Number(m.year) || 0;
      const prefixBonus = isIfixit(m) ? 0 : 1000;
      const invBonus = typeof m.invertedMotherboard !== 'boolean' ? 3000 : 0;
      const gpuBonus = !m.gpuTim ? 500 : 0;
      if (y >= 2019 && y <= 2024) return 4000 + invBonus + gpuBonus + prefixBonus + y;
      if (y >= 2015 && y <= 2018) return 2500 + invBonus + gpuBonus + prefixBonus + y;
      if (y === 2025) return 2000 + invBonus + gpuBonus + prefixBonus + y;
      if (y === 0) return 1500 + invBonus + gpuBonus + prefixBonus;
      return 500 + invBonus + gpuBonus + y;
    };
    candidates.sort((a, b) => (timRank(b) - timRank(a)) || cmpId(a, b));
  }

  // Deterministic 4-way sharding across lane_a..lane_d on shared modes to avoid duplicate work
  if (SHARED_MODES.has(mode) && Object.prototype.hasOwnProperty.call(LANE_SHARDS, lane)) {
    const shardIdx = LANE_SHARDS[lane];
    if (candidates.length >= 40) {
      return candidates.filter((_, idx) => idx % 4 === shardIdx).slice(0, batchSize);
    }
    if (candidates.length >= 20) {
      return candidates.filter((_, idx) => idx % 2 === (shardIdx % 2)).slice(0, batchSize);
    }
  }
  return candidates.slice(0, batchSize);
}

async function processModel(model, mode, cfg) {
  const extraFields = [];
  if (mode === 'meta_bios' && (!Array.isArray(model.images) || model.images.length === 0)) {
    const ifixitImgs = await fetchIfixitCategoryImages(model);
    for (const im of ifixitImgs) {
      if (await verifyImageUrl(im.url)) {
        model.images = [{ kind: im.kind, url: im.url, caption: im.caption }];
        mergeSources(model, [{ url: im.sourceUrl, title: im.sourceTitle, scope: model.displayName }], 'community_guide');
        extraFields.push('images');
        break;
      }
    }
  }

  const queries = buildSearchQueries(model, mode);
  const rawResults = [];
  for (const q of queries) {
    const hits = await webSearch(q);
    rawResults.push(...hits);
  }
  const ranked = rankCandidates(rawResults, model, mode).slice(0, 8);
  if (ranked.length === 0) {
    return {
      id: model.id,
      applied: extraFields.length > 0,
      reason: extraFields.length > 0 ? 'ok' : 'no_search_results',
      fields: extraFields,
    };
  }

  const evidenceDocs = [];
  for (let i = 0; i < ranked.length; i++) {
    const item = ranked[i];
    let excerpt = '';
    if (i < 3) {
      const fetched = await fetchExcerpt(item.url, 10000);
      if (fetched.ok) excerpt = fetched.text;
    }
    evidenceDocs.push({ ...item, excerpt });
  }

  const allowedUrls = new Set(evidenceDocs.map(d => d.url));
  const { systemPrompt, userPrompt } = buildPrompts(model, mode, evidenceDocs);
  const parsed = await callLlm(
    cfg.baseUrl,
    cfg.apiKey,
    cfg.primaryModel,
    cfg.fallbackModel,
    systemPrompt,
    userPrompt
  );
  const result = validateAndApply(model, mode, parsed, allowedUrls);
  const mergedFields = [...new Set([...extraFields, ...(result.fields || [])])];
  return {
    id: model.id,
    applied: result.applied || extraFields.length > 0,
    fields: mergedFields,
    reason: result.applied || extraFields.length > 0 ? 'ok' : (result.reason || 'llm_skip'),
  };
}

const SCALAR_PATCH_FIELDS = [
  'memorySlotsTotal', 'memoryType', 'ssdSlotsTotal', 'ssdType',
  'year', 'gpuType', 'gpuTim', 'cpuTim', 'invertedMotherboard',
  'boardNumber', 'boardRevision', 'warrantyUrl', 'biosKeys',
];

function snapshotModel(m) {
  return {
    scalars: Object.fromEntries(SCALAR_PATCH_FIELDS.map(k => [k, m[k] === undefined ? null : JSON.stringify(m[k])])),
    sourcesLen: Array.isArray(m.sources) ? m.sources.length : 0,
    resourcesLen: Array.isArray(m.resources) ? m.resources.length : 0,
    boardDocsLen: Array.isArray(m.boardDocuments) ? m.boardDocuments.length : 0,
    diagLen: Array.isArray(m.diagnosticCodes) ? m.diagnosticCodes.length : 0,
    imagesLen: Array.isArray(m.images) ? m.images.length : 0,
  };
}

function extractModelPatch(snap, m, fields) {
  const set = {};
  for (const k of SCALAR_PATCH_FIELDS) {
    const cur = m[k] === undefined ? null : JSON.stringify(m[k]);
    if (cur !== snap.scalars[k]) set[k] = m[k];
  }
  const append = {};
  if (Array.isArray(m.sources) && m.sources.length > snap.sourcesLen) append.sources = m.sources.slice(snap.sourcesLen);
  if (Array.isArray(m.resources) && m.resources.length > snap.resourcesLen) append.resources = m.resources.slice(snap.resourcesLen);
  if (Array.isArray(m.boardDocuments) && m.boardDocuments.length > snap.boardDocsLen) append.boardDocuments = m.boardDocuments.slice(snap.boardDocsLen);
  if (Array.isArray(m.diagnosticCodes) && m.diagnosticCodes.length > snap.diagLen) append.diagnosticCodes = m.diagnosticCodes.slice(snap.diagLen);
  if (Array.isArray(m.images) && m.images.length > snap.imagesLen && snap.imagesLen === 0) append.images = m.images;
  return { id: m.id, fields, set, append };
}

function applyModelPatchFillOnly(target, entry) {
  let touched = false;
  const set = entry.set || {};
  for (const [k, val] of Object.entries(set)) {
    if (val === undefined || val === null) continue;
    if (k === 'biosKeys') {
      if (!hasSpecificBiosKeys(target) && val && typeof val === 'object') {
        target.biosKeys = val;
        touched = true;
      }
    } else if (k === 'memorySlotsTotal' || k === 'ssdSlotsTotal' || k === 'year') {
      if (typeof target[k] !== 'number' && typeof val === 'number') {
        target[k] = val;
        touched = true;
      }
    } else if (k === 'invertedMotherboard') {
      if (typeof target[k] !== 'boolean' && typeof val === 'boolean') {
        target[k] = val;
        touched = true;
      }
    } else {
      if (!target[k]) {
        target[k] = val;
        touched = true;
      }
    }
  }
  const append = entry.append || {};
  if (Array.isArray(append.images) && append.images.length > 0 && (!Array.isArray(target.images) || target.images.length === 0)) {
    target.images = append.images;
    touched = true;
  }
  if (Array.isArray(append.boardDocuments) && append.boardDocuments.length > 0) {
    const existing = Array.isArray(target.boardDocuments) ? target.boardDocuments : [];
    const urls = new Set(existing.map(x => x.url));
    for (const d of append.boardDocuments) {
      if (d?.url && !urls.has(d.url)) { existing.push(d); urls.add(d.url); touched = true; }
    }
    target.boardDocuments = existing;
  }
  if (Array.isArray(append.resources) && append.resources.length > 0) {
    const existing = Array.isArray(target.resources) ? target.resources : [];
    const urls = new Set(existing.map(x => x.url));
    for (const r of append.resources) {
      if (r?.url && !urls.has(r.url)) { existing.push(r); urls.add(r.url); touched = true; }
    }
    target.resources = existing.slice(0, 20);
  }
  if (Array.isArray(append.diagnosticCodes) && append.diagnosticCodes.length > 0) {
    const existing = Array.isArray(target.diagnosticCodes) ? target.diagnosticCodes : [];
    const seen = new Set(existing.map(x => String(x.code || '').toLowerCase()));
    for (const dc of append.diagnosticCodes) {
      const key = String(dc?.code || '').trim().toLowerCase();
      if (key && !seen.has(key)) { existing.push(dc); seen.add(key); touched = true; }
    }
    target.diagnosticCodes = existing.slice(0, 25);
  }
  if (Array.isArray(append.sources) && append.sources.length > 0) {
    const existing = Array.isArray(target.sources) ? target.sources : [];
    const urls = new Set(existing.map(x => x.url));
    for (const s of append.sources) {
      if (s?.url && !urls.has(s.url)) { existing.push(s); urls.add(s.url); }
    }
    target.sources = existing;
  }
  return touched;
}

function loadState(statePath) {
  let state = { lastModeIndex: -1, laneModeIndex: {}, discoverySeedCursor: 0, discoverySeedTried: {}, attempted: {} };
  if (fs.existsSync(statePath)) {
    try {
      const loaded = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      state = {
        ...state,
        ...loaded,
        laneModeIndex: loaded.laneModeIndex && typeof loaded.laneModeIndex === 'object' ? loaded.laneModeIndex : {},
        discoverySeedTried: loaded.discoverySeedTried && typeof loaded.discoverySeedTried === 'object' ? loaded.discoverySeedTried : {},
        attempted: loaded.attempted && typeof loaded.attempted === 'object' ? loaded.attempted : {},
      };
    } catch {
      // keep default state
    }
  }
  return state;
}

function writeCatalogOutputs(catalogRaw, opts, changedCount) {
  let rawSha = '';
  let gzSha = '';
  if (changedCount > 0 && opts.out) {
    fs.writeFileSync(opts.out, JSON.stringify(catalogRaw), 'utf8');
    const rawBuf = fs.readFileSync(opts.out);
    rawSha = crypto.createHash('sha256').update(rawBuf).digest('hex');
    if (opts.gzipOut) {
      const gzBuf = zlib.gzipSync(rawBuf, { level: 9 });
      fs.writeFileSync(opts.gzipOut, gzBuf);
      gzSha = crypto.createHash('sha256').update(gzBuf).digest('hex');
      const verifySha = crypto.createHash('sha256').update(zlib.gunzipSync(fs.readFileSync(opts.gzipOut))).digest('hex');
      if (verifySha !== rawSha) throw new Error('gzip roundtrip verification failed');
      if (opts.shaOut) {
        const gzName = path.basename(opts.gzipOut);
        const rawName = path.basename(opts.out);
        fs.writeFileSync(opts.shaOut, `${gzSha}  ${gzName}\n${rawSha}  ${rawName}\n`, 'utf8');
      }
    }
  }
  return { rawSha, gzSha };
}

function computeDelta(before, after) {
  return {
    totalModels: after.totalModels - before.totalModels,
    platforms: after.total - before.total,
    memSlots: after.memSlots - before.memSlots,
    ssdSlots: after.ssdSlots - before.ssdSlots,
    gpuTim: after.gpuTim - before.gpuTim,
    cpuTim: after.cpuTim - before.cpuTim,
    boardNumber: after.boardNumber - before.boardNumber,
    invertedMb: after.invertedMb - before.invertedMb,
    year: after.year - before.year,
    gpuType: after.gpuType - before.gpuType,
    images: after.images - before.images,
    specificBios: after.specificBios - before.specificBios,
    warrantyUrl: after.warrantyUrl - before.warrantyUrl,
  };
}

function runApplyPatch(opts) {
  const startedAt = Date.now();
  const catalogRaw = JSON.parse(fs.readFileSync(opts.catalog, 'utf8'));
  const models = catalogRaw.models;
  if (!Array.isArray(models)) throw new Error('Invalid catalog: missing models array');
  const state = loadState(opts.state);
  const patch = JSON.parse(fs.readFileSync(opts.applyPatch, 'utf8'));

  const before = countStats(models);
  const byId = new Map(models.map(m => [m.id, m]));
  const existingKeys = new Set();
  for (const m of models) {
    if (!isPlatform(m)) continue;
    if (m.modelCode) existingKeys.add(`${m.brandId}|mc|${normKey(m.modelCode)}`);
    if (m.displayName) existingKeys.add(`${m.brandId}|dn|${normKey(m.displayName)}`);
  }

  let addedCount = 0;
  for (const nm of (patch.addedModels || [])) {
    if (!nm?.id || byId.has(nm.id)) continue;
    const mcKey = nm.modelCode ? `${nm.brandId}|mc|${normKey(nm.modelCode)}` : '';
    const dnKey = nm.displayName ? `${nm.brandId}|dn|${normKey(nm.displayName)}` : '';
    if ((mcKey && existingKeys.has(mcKey)) || (dnKey && existingKeys.has(dnKey))) continue;
    models.push(nm);
    byId.set(nm.id, nm);
    if (mcKey) existingKeys.add(mcKey);
    if (dnKey) existingKeys.add(dnKey);
    addedCount++;
  }

  let updatedCount = 0;
  for (const entry of (patch.updatedModels || [])) {
    const target = byId.get(entry.id);
    if (!target) continue;
    if (applyModelPatchFillOnly(target, entry)) updatedCount++;
  }

  // Merge state deltas cleanly without overwriting other lanes
  if (patch.lane && Number.isInteger(patch.laneModeIndex)) {
    state.laneModeIndex[patch.lane] = patch.laneModeIndex;
    if (patch.lane === 'all') state.lastModeIndex = patch.laneModeIndex;
  }
  if (Number.isInteger(patch.discoverySeedCursor)) {
    state.discoverySeedCursor = patch.discoverySeedCursor;
  }
  for (const [k, ts] of Object.entries(patch.discoverySeedTriedDelta || {})) {
    state.discoverySeedTried[k] = ts;
  }
  for (const [id, modesMap] of Object.entries(patch.attemptedDelta || {})) {
    if (!state.attempted[id]) state.attempted[id] = {};
    Object.assign(state.attempted[id], modesMap);
  }

  const after = countStats(models);
  const changedCount = updatedCount + addedCount;
  if (changedCount > 0) {
    if (catalogRaw.counts && typeof catalogRaw.counts === 'object') {
      catalogRaw.counts.models = models.length;
      catalogRaw.counts.staticCatalog = models.length;
    }
    catalogRaw.exportedAt = new Date().toISOString();
  }

  fs.writeFileSync(opts.state, JSON.stringify(state, null, 2), 'utf8');
  const { rawSha, gzSha } = writeCatalogOutputs(catalogRaw, opts, changedCount);
  const summary = {
    lane: patch.lane || 'all',
    mode: patch.mode || 'unknown',
    attempted: patch.attempted || 0,
    updated: updatedCount,
    added: addedCount,
    changed: changedCount,
    before,
    after,
    delta: computeDelta(before, after),
    rawSha,
    gzSha,
    elapsedSec: patch.elapsedSec || Math.round((Date.now() - startedAt) / 1000),
  };
  fs.writeFileSync(opts.summary, JSON.stringify(summary, null, 2), 'utf8');
  console.log('[auto-enrich] REBASE-MERGE SUMMARY:', JSON.stringify(summary));
}

async function main() {
  const opts = parseArgs(process.argv);
  if (opts.applyPatch) {
    runApplyPatch(opts);
    return;
  }

  const baseUrl = process.env.NEW_API_BASE_URL || '';
  const apiKey = process.env.NEW_API_KEY || '';
  const primaryModel = process.env.PRIMARY_MODEL || 'Gemini-4-Hydrogen';
  const fallbackModel = process.env.FALLBACK_MODEL || 'Gemini-4-Neon';
  const maxRuntimeMs = Number(process.env.MAX_RUNTIME_MS) || 1380000;
  const startedAt = Date.now();

  if (!opts.dryRun && (!baseUrl || !apiKey)) {
    throw new Error('Missing NEW_API_BASE_URL or NEW_API_KEY environment variables');
  }

  const catalogRaw = JSON.parse(fs.readFileSync(opts.catalog, 'utf8'));
  const models = catalogRaw.models;
  if (!Array.isArray(models)) throw new Error('Invalid catalog: missing models array');

  const state = loadState(opts.state);
  const before = countStats(models);
  const { mode, laneModeIndex } = pickMode(opts.mode, opts.lane, state, before, models);
  console.log(`[auto-enrich] lane=${opts.lane} mode=${mode} batchSize=${opts.batchSize} concurrency=${opts.concurrency} seedsPool=${DISCOVERY_SEEDS.length} primary=${primaryModel} fallback=${fallbackModel}`);

  if (opts.dryRun) {
    if (mode === 'discover') {
      const { picked } = selectDiscoverySeeds(state, Math.min(20, opts.batchSize));
      console.log(`[auto-enrich] dry-run discovery pool=${DISCOVERY_SEEDS.length} sample:`, picked.slice(0, 6).map(s => `${s.brandId}: ${s.query}`));
    } else {
      const targets = selectTargets(models, mode, state, opts.batchSize, opts.lane);
      console.log('[auto-enrich] dry-run sample targets:', targets.slice(0, 6).map(t => `${t.id} (${t.displayName})`));
    }
    return;
  }

  let addedModels = [];
  let discoveryMeta = { attemptedSeeds: 0, discoverySeedCursor: null, discoverySeedTriedDelta: {} };
  const updatedPatches = [];
  const attemptedDelta = {};
  const results = [];

  if (mode === 'discover') {
    const seedCount = Math.max(6, Math.min(40, Math.ceil(opts.batchSize / 3)));
    const disc = await runDiscovery(models, state, { baseUrl, apiKey, primaryModel, fallbackModel }, seedCount, opts.concurrency, startedAt, maxRuntimeMs);
    addedModels = disc.addedModels;
    discoveryMeta = {
      attemptedSeeds: disc.attemptedSeeds,
      discoverySeedCursor: disc.discoverySeedCursor,
      discoverySeedTriedDelta: disc.discoverySeedTriedDelta,
    };
  } else {
    const targets = selectTargets(models, mode, state, opts.batchSize, opts.lane);
    console.log(`[auto-enrich] selected targets=${targets.length}`);
    let idx = 0;
    async function worker() {
      while (idx < targets.length) {
        if (Date.now() - startedAt > maxRuntimeMs) {
          console.warn('[auto-enrich] reached MAX_RUNTIME_MS, stopping early');
          break;
        }
        const cur = targets[idx++];
        const snap = snapshotModel(cur);
        try {
          const r = await processModel(cur, mode, { baseUrl, apiKey, primaryModel, fallbackModel });
          results.push(r);
          const nowIso = new Date().toISOString();
          if (!state.attempted[cur.id]) state.attempted[cur.id] = {};
          state.attempted[cur.id][mode] = nowIso;
          if (!attemptedDelta[cur.id]) attemptedDelta[cur.id] = {};
          attemptedDelta[cur.id][mode] = nowIso;
          if (r.applied) {
            updatedPatches.push(extractModelPatch(snap, cur, r.fields || []));
          }
          console.log(`[auto-enrich] ${cur.id} -> applied=${r.applied} fields=${(r.fields || []).join(',') || '-'} reason=${r.reason || 'ok'}`);
        } catch (err) {
          results.push({ id: cur.id, applied: false, fields: [], reason: err.message });
          console.warn(`[auto-enrich] ${cur.id} -> error: ${err.message}`);
        }
      }
    }
    await Promise.all(Array.from({ length: opts.concurrency }, () => worker()));
  }

  const after = countStats(models);
  const updatedCount = updatedPatches.length;
  const addedCount = addedModels.length;
  const changedCount = updatedCount + addedCount;
  const elapsedSec = Math.round((Date.now() - startedAt) / 1000);

  if (opts.patchOut) {
    const patchObj = {
      lane: opts.lane,
      mode,
      laneModeIndex,
      attempted: mode === 'discover' ? discoveryMeta.attemptedSeeds : results.length,
      elapsedSec,
      addedModels,
      updatedModels: updatedPatches,
      attemptedDelta,
      discoverySeedCursor: discoveryMeta.discoverySeedCursor,
      discoverySeedTriedDelta: discoveryMeta.discoverySeedTriedDelta,
    };
    fs.writeFileSync(opts.patchOut, JSON.stringify(patchObj), 'utf8');
  }

  if (changedCount > 0 && opts.out) {
    if (catalogRaw.counts && typeof catalogRaw.counts === 'object') {
      catalogRaw.counts.models = models.length;
      catalogRaw.counts.staticCatalog = models.length;
    }
    catalogRaw.exportedAt = new Date().toISOString();
  }

  if (!opts.patchOut || opts.out) {
    fs.writeFileSync(opts.state, JSON.stringify(state, null, 2), 'utf8');
  }
  const { rawSha, gzSha } = writeCatalogOutputs(catalogRaw, opts, changedCount);

  const summary = {
    lane: opts.lane,
    mode,
    attempted: mode === 'discover' ? discoveryMeta.attemptedSeeds : results.length,
    updated: updatedCount,
    added: addedCount,
    changed: changedCount,
    before,
    after,
    delta: computeDelta(before, after),
    rawSha,
    gzSha,
    elapsedSec,
  };
  fs.writeFileSync(opts.summary, JSON.stringify(summary, null, 2), 'utf8');
  console.log('[auto-enrich] SUMMARY:', JSON.stringify(summary));
}

main().catch(err => {
  console.error('[auto-enrich] FATAL:', err);
  process.exit(1);
});
