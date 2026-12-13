#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';

const TODAY = new Date().toISOString().slice(0, 10);
const COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;

const OEM_DOMAINS = {
  lenovo: ['lenovo.com', 'lenovocdn.com'],
  dell: ['dell.com', 'delltechnologies.com'],
  hp: ['hp.com', 'hpe.com'],
  asus: ['asus.com', 'asus.com.cn'],
  acer: ['acer.com'],
  msi: ['msi.com'],
  apple: ['apple.com'],
  razer: ['razer.com'],
  gigabyte: ['gigabyte.com'],
  xiaomi: ['mi.com', 'xiaomi.com'],
  mechrevo: ['mechrevo.com'],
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
];

const TIM_TRUSTED_DOMAINS = [
  ...ALL_OEM_DOMAINS,
  'notebookcheck.net',
  'notebookcheck.org',
  'laptopmedia.com',
  'ifixit.com',
  'ultrabookreview.com',
];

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
    mode: 'auto',
    batchSize: 12,
    concurrency: 2,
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
    else if (a === '--mode') opts.mode = argv[++i];
    else if (a === '--batch-size') opts.batchSize = Math.max(1, Math.min(25, Number(argv[++i]) || 12));
    else if (a === '--concurrency') opts.concurrency = Math.max(1, Math.min(3, Number(argv[++i]) || 2));
    else if (a === '--dry-run') opts.dryRun = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!opts.out) opts.out = opts.catalog;
  return opts;
}

function isPlatform(m) {
  return !String(m.id || '').startsWith('psref-sku-') && !m.manufacturerSku;
}

function countStats(models) {
  const plats = models.filter(isPlatform);
  const c = { total: plats.length, memSlots: 0, ssdSlots: 0, gpuTim: 0, cpuTim: 0, boardNumber: 0, invertedMb: 0 };
  for (const m of plats) {
    if (typeof m.memorySlotsTotal === 'number') c.memSlots++;
    if (typeof m.ssdSlotsTotal === 'number') c.ssdSlots++;
    if (m.gpuTim) c.gpuTim++;
    if (m.cpuTim) c.cpuTim++;
    if (m.boardNumber) c.boardNumber++;
    if (typeof m.invertedMotherboard === 'boolean') c.invertedMb++;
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

async function searchBing(query) {
  const url = 'https://www.bing.com/search?cc=us&setlang=en&q=' + encodeURIComponent(query) + '&count=10';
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
    let href = decodeHtmlEntities(aMatch[1]);
    if (href.includes('bing.com/ck/a')) {
      const uMatch = /[?&]u=a1([A-Za-z0-9_-]+)/.exec(href);
      if (uMatch) {
        try {
          href = Buffer.from(uMatch[1], 'base64url').toString('utf8');
        } catch {
          continue;
        }
      }
    }
    if (!href.startsWith('https://')) continue;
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
    const k = await searchKeenableMcp(query);
    if (k.length > 0) return k;
  } catch (err) {
    console.warn(`[search] keenable failed (${err.message}), trying fallback`);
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
  const kwRe = /\b(memory|so-?dimm|soldered|onboard|storage|m\.2|nvme|pcie|ssd|slot|maintenance|disassembly|teardown|heatsink|thermal|grease|paste|liquid metal|phase[- ]change|schematic|boardview|motherboard|la-[a-z0-9]{4,}|da0[a-z0-9]{4,}|nm-[a-z0-9]{3,}|6050a[0-9]{5,})\b/gi;
  const windows = [];
  let m;
  while ((m = kwRe.exec(rest)) !== null && windows.length < 12) {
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

function buildSearchQueries(model, mode) {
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
  if (brand && !name.toLowerCase().includes(brand)) name = `${brand} ${name}`.trim();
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
    if (mode === 'mem_ssd' && hostMatches(r.url, brandDomains)) score += 100;
    if (mode === 'board' && hostMatches(r.url, REPAIR_DOMAINS)) score += 100;
    if (mode === 'tim_inv' && hostMatches(r.url, TIM_TRUSTED_DOMAINS)) score += 80;
    if (/schematic|boardview|bios|la-|da0|nm-|6050a/i.test(r.title + ' ' + r.snippet)) score += mode === 'board' ? 30 : 0;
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
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: modelName,
      temperature: 0,
      max_tokens: 1200,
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
      'Task: Extract missing physical memory slot count and physical SSD slot count from official OEM evidence.',
      'Rules:',
      '- memorySlotsTotal: integer (0 if soldered-only / onboard-only; physical SO-DIMM/CAMM slot count if socketed). Omit if already present or ambiguous.',
      '- memoryType: concise Chinese/technical string, e.g. "DDR5-5600 SO-DIMM" or "LPDDR5X 板载内存".',
      '- ssdSlotsTotal: integer physical M.2/SSD slots (do NOT count 2.5-inch SATA HDD-only bays unless official spec explicitly certifies SATA SSD). Omit if already present or ambiguous.',
      '- ssdType: concise string, e.g. "2× M.2 2280 PCIe Gen4 x4 NVMe".',
      '- sources: array of {"url","title","scope","accessedAt"} using ONLY official OEM URLs from [E*].',
      'Return JSON schema: {"skip":false,"memorySlotsTotal":number?,"memoryType":string?,"ssdSlotsTotal":number?,"ssdType":string?,"sources":[...]} or {"skip":true}.',
    ].join('\n');
  } else if (mode === 'board') {
    taskSpec = [
      'Task: Extract exact motherboard part number (boardNumber) and >=2 independent repair-site document links (schematic/boardview/bios).',
      'Rules:',
      '- boardNumber: exact PCB code like "LA-L99FP", "DA0X8HMB8E0", "NM-E531", "6050A3375101". Never use the marketing model name.',
      '- boardDocuments: array of >=2 objects from AT LEAST 2 DIFFERENT independent repair-site hostnames in [E*]. Each object: {"title","kind":"schematic"|"boardview"|"bios","scope","url"}. Ordinary OEM user manuals do NOT count.',
      '- sources: array of {"url","title","scope","accessedAt"} matching the verified repair-site URLs.',
      'Return JSON schema: {"skip":false,"boardNumber":string,"boardDocuments":[...],"sources":[...]} or {"skip":true}.',
    ].join('\n');
  } else {
    taskSpec = [
      'Task: Extract factory thermal interface material (cpuTim, gpuTim) and motherboard orientation (invertedMotherboard).',
      'Rules:',
      '- cpuTim / gpuTim: only when evidence explicitly names chip-level factory TIM (e.g. "传统导热硅脂", "相变导热垫", "液态金属"). If official spec confirms iGPU-only (no discrete GPU), set gpuTim to "无". Never guess.',
      '- invertedMotherboard: boolean. false if removing bottom cover gives direct access to heatsink/fans without removing motherboard; true only if motherboard must be removed and flipped to access heatsink. Omit if unclear.',
      '- sources: array of {"url","title","scope","accessedAt"} from [E*].',
      'Return JSON schema: {"skip":false,"cpuTim":string?,"gpuTim":string?,"invertedMotherboard":boolean?,"sources":[...]} or {"skip":true}.',
    ].join('\n');
  }

  const userPrompt = [
    `Target Model:`,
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
  if (fields.length === 0) return { applied: false, fields: [] };
  mergeSources(model, trustedSources, 'official_repair_reference');
  return { applied: true, fields };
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

function pickMode(requested, state, stats) {
  if (requested !== 'auto') return requested;
  const modes = ['mem_ssd', 'board', 'tim_inv'];
  const nextIdx = ((state.lastModeIndex ?? -1) + 1) % modes.length;
  state.lastModeIndex = nextIdx;
  const chosen = modes[nextIdx];
  if (chosen === 'mem_ssd' && stats.memSlots >= stats.total && stats.ssdSlots >= stats.total) return 'board';
  return chosen;
}

function selectTargets(models, mode, state, batchSize) {
  const now = Date.now();
  const attempted = state.attempted || {};
  const candidates = [];
  for (const m of models) {
    if (!isPlatform(m)) continue;
    const needs =
      mode === 'mem_ssd'
        ? typeof m.memorySlotsTotal !== 'number' || typeof m.ssdSlotsTotal !== 'number'
        : mode === 'board'
          ? !m.boardNumber
          : !m.cpuTim || !m.gpuTim || typeof m.invertedMotherboard !== 'boolean';
    if (!needs) continue;
    const lastTry = attempted[m.id]?.[mode];
    if (lastTry && now - Date.parse(lastTry) < COOLDOWN_MS) continue;
    candidates.push(m);
  }
  const isIfixit = m => String(m.id || '').startsWith('ifixit-');
  if (mode === 'mem_ssd') {
    const memRank = m => {
      const y = Number(m.year) || 0;
      const prefixBonus = isIfixit(m) ? 0 : 5000;
      return prefixBonus + y;
    };
    candidates.sort((a, b) => memRank(b) - memRank(a));
  } else if (mode === 'board') {
    // Schematics/boardviews are most abundant for 2015-2023 laptops; 2025-2026 rarely leak yet
    const boardRank = m => {
      const y = Number(m.year) || 0;
      const prefixBonus = isIfixit(m) ? 0 : 1000;
      if (y >= 2016 && y <= 2023) return 4000 + prefixBonus + y;
      if (y === 2024 || (y >= 2012 && y <= 2015)) return 2500 + prefixBonus + y;
      if (y === 0) return 2000 + prefixBonus;
      return 1000 + y;
    };
    candidates.sort((a, b) => boardRank(b) - boardRank(a));
  } else {
    // Teardowns (Notebookcheck/LaptopMedia) & service manuals are richest for 2019-2024 mainstream models;
    // prioritize models still missing invertedMotherboard (much higher hit rate than dGPU-only gpuTim gaps)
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
    candidates.sort((a, b) => timRank(b) - timRank(a));
  }
  return candidates.slice(0, batchSize);
}

async function processModel(model, mode, cfg) {
  const queries = buildSearchQueries(model, mode);
  const rawResults = [];
  for (const q of queries) {
    const hits = await webSearch(q);
    rawResults.push(...hits);
  }
  const ranked = rankCandidates(rawResults, model, mode).slice(0, 8);
  if (ranked.length === 0) return { id: model.id, applied: false, reason: 'no_search_results', fields: [] };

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
  return { id: model.id, ...result };
}

async function main() {
  const opts = parseArgs(process.argv);
  const baseUrl = process.env.NEW_API_BASE_URL || '';
  const apiKey = process.env.NEW_API_KEY || '';
  const primaryModel = process.env.PRIMARY_MODEL || 'Gemini-4-Hydrogen';
  const fallbackModel = process.env.FALLBACK_MODEL || 'Gemini-4-Neon';
  const maxRuntimeMs = Number(process.env.MAX_RUNTIME_MS) || 720000;
  const startedAt = Date.now();

  if (!opts.dryRun && (!baseUrl || !apiKey)) {
    throw new Error('Missing NEW_API_BASE_URL or NEW_API_KEY environment variables');
  }

  const catalogRaw = JSON.parse(fs.readFileSync(opts.catalog, 'utf8'));
  const models = catalogRaw.models;
  if (!Array.isArray(models)) throw new Error('Invalid catalog: missing models array');

  let state = { lastModeIndex: -1, attempted: {} };
  if (fs.existsSync(opts.state)) {
    try {
      state = JSON.parse(fs.readFileSync(opts.state, 'utf8'));
      if (!state.attempted || typeof state.attempted !== 'object') state.attempted = {};
    } catch {
      state = { lastModeIndex: -1, attempted: {} };
    }
  }

  const before = countStats(models);
  const mode = pickMode(opts.mode, state, before);
  const targets = selectTargets(models, mode, state, opts.batchSize);
  console.log(`[auto-enrich] mode=${mode} targets=${targets.length} primary=${primaryModel} fallback=${fallbackModel}`);

  if (opts.dryRun) {
    console.log('[auto-enrich] dry-run sample targets:', targets.slice(0, 5).map(t => `${t.id} (${t.displayName})`));
    return;
  }

  const results = [];
  let idx = 0;
  async function worker() {
    while (idx < targets.length) {
      if (Date.now() - startedAt > maxRuntimeMs) {
        console.warn('[auto-enrich] reached MAX_RUNTIME_MS, stopping early');
        break;
      }
      const cur = targets[idx++];
      try {
        const r = await processModel(cur, mode, { baseUrl, apiKey, primaryModel, fallbackModel });
        results.push(r);
        if (!state.attempted[cur.id]) state.attempted[cur.id] = {};
        state.attempted[cur.id][mode] = new Date().toISOString();
        console.log(`[auto-enrich] ${cur.id} -> applied=${r.applied} fields=${(r.fields || []).join(',') || '-'} reason=${r.reason || 'ok'}`);
      } catch (err) {
        results.push({ id: cur.id, applied: false, fields: [], reason: err.message });
        console.warn(`[auto-enrich] ${cur.id} -> error: ${err.message}`);
      }
    }
  }

  await Promise.all(Array.from({ length: opts.concurrency }, () => worker()));

  const after = countStats(models);
  const updatedCount = results.filter(r => r.applied).length;
  const delta = {
    memSlots: after.memSlots - before.memSlots,
    ssdSlots: after.ssdSlots - before.ssdSlots,
    gpuTim: after.gpuTim - before.gpuTim,
    cpuTim: after.cpuTim - before.cpuTim,
    boardNumber: after.boardNumber - before.boardNumber,
    invertedMb: after.invertedMb - before.invertedMb,
  };

  fs.writeFileSync(opts.state, JSON.stringify(state, null, 2), 'utf8');

  let rawSha = '';
  let gzSha = '';
  if (updatedCount > 0) {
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

  const summary = {
    mode,
    attempted: results.length,
    updated: updatedCount,
    before,
    after,
    delta,
    rawSha,
    gzSha,
    elapsedSec: Math.round((Date.now() - startedAt) / 1000),
  };
  fs.writeFileSync(opts.summary, JSON.stringify(summary, null, 2), 'utf8');
  console.log('[auto-enrich] SUMMARY:', JSON.stringify(summary));
}

main().catch(err => {
  console.error('[auto-enrich] FATAL:', err);
  process.exit(1);
});
