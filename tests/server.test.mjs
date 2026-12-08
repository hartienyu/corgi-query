import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.mjs';

const registeredSerial = 'FIXTURE-SERIAL-REGISTERED-0001';
const unknownSerial = 'FIXTURE-SERIAL-UNKNOWN-0002';
const allowedOrigin = 'http://127.0.0.1';
const modelA = 'fixture-asus-alpha';
const modelB = 'fixture-asus-beta';
const modelC = 'fixture-lenovo-gamma';

async function fixture(t, extra = {}) {
  const {beforeStart,...appExtra} = extra;
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'corgi-query-tests-'));
  const dataDir = path.join(temporaryRoot, 'private');
  const publicDir = path.join(temporaryRoot, 'public');
  await Promise.all([mkdir(dataDir), mkdir(publicDir)]);
  const files = {
    catalogPath: path.join(dataDir, 'catalog.json'),
    providersPath: path.join(dataDir, 'providers.json'),
    serialIndexPath: path.join(dataDir, 'serial-index.json')
  };
  await Promise.all([
    writeFile(path.join(publicDir, 'index.html'), '<!doctype html><title>Fixture public page</title>'),
    writeFile(path.join(dataDir, 'private-note.html'), 'FIXTURE-PRIVATE-NOT-FOR-PUBLIC'),
    writeFile(files.catalogPath, JSON.stringify({ models: [
      {
        id: modelA, brandId: 'asus', displayName: 'Fixture Alpha', modelCode: 'FA-001', year: 2025,
        configurationScope: 'Fixture configuration alpha', verificationStatus: 'reference',
        cpuTim: null, gpuTim: null, invertedMotherboard: null,
        memorySlotsTotal: null, ssdSlotsTotal: null
      },
      {
        id: modelB, brandId: 'asus', displayName: 'Fixture Beta', modelCode: 'FB-002', year: 2024,
        configurationScope: 'Fixture configuration beta', verificationStatus: 'unverified',
        invertedMotherboard: false, memorySlotsTotal: 0, ssdSlotsTotal: 2
      },
      {
        id: modelC, brandId: 'lenovo', displayName: 'Fixture Gamma', modelCode: 'FG-003', year: 2023,
        configurationScope: 'Fixture configuration gamma', memorySlotsTotal: -1, ssdSlotsTotal: '2'
      }
    ] })),
    writeFile(files.providersPath, JSON.stringify({ brands: [
      { id: 'asus', warrantyUrl: 'https://warranty.example/asus' },
      { id: 'lenovo', warrantyUrl: 'https://warranty.example/lenovo' }
    ] })),
    writeFile(files.serialIndexPath, JSON.stringify({ mappings: [] }))
  ]);
  if (beforeStart) await beforeStart({dataDir,...files});

  let app;
  let baseUrl;
  const options = { dataDir, publicDir, ...files, origin: allowedOrigin, trustProxy: false,
    resolver: async () => ({ status: 'not_configured' }), enricher:async () => ({status:'unsupported',fields:{},sources:[]}), ...appExtra };
  async function start() {
    app = await createApp(options);
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  }
  await start();
  t.after(async () => {
    if (app) await app.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  });

  return {
    dataDir,
    fingerprint: value => app.fingerprint(value),
    async setModels(models) {
      await writeFile(files.catalogPath, JSON.stringify({models}));
    },
    async register(serial = registeredSerial, brandId = 'asus', modelId = modelA) {
      await writeFile(files.serialIndexPath, JSON.stringify({ mappings: [
        { fingerprint: app.fingerprint(serial), brandId, modelId }
      ] }));
    },
    async reopen() {
      await app.close();
      app = null;
      await start();
    },
    async stop() {
      await app.close();
      app = null;
    },
    async get(route) {
      const response = await fetch(baseUrl + route);
      return { status: response.status, body: await response.json() };
    },
    async post(route, body, origin = allowedOrigin, headers = {}) {
      const response = await fetch(baseUrl + route, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, ...headers }, body: JSON.stringify(body)
      });
      return { status: response.status, body: await response.json() };
    },
    async rawPath(route) {
      return new Promise((resolve, reject) => {
        const req = httpRequest(new URL(baseUrl), { path: route, method: 'GET' }, res => {
          const chunks = [];
          res.on('data', chunk => chunks.push(chunk));
          res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
        });
        req.on('error', reject);
        req.end();
      });
    }
  };
}

function assertNoSerial(value, serials = [registeredSerial, unknownSerial]) {
  const serialized = JSON.stringify(value).toUpperCase();
  for (const serial of serials) assert.ok(!serialized.includes(serial.toUpperCase()), 'Response must not echo the input serial');
  assert.ok(!serialized.includes('FINGERPRINT'), 'Public responses must not disclose the private serial fingerprint');
}

function legacyModelId(brandId, value) {
  return `oem-${brandId}-${createHash('sha256').update(value.toUpperCase()).digest('hex').slice(0,24)}`;
}

function storedRows(dataDir, sql, ...parameters) {
  const database = new DatabaseSync(path.join(dataDir,'comments.sqlite'));
  try { return database.prepare(sql).all(...parameters); } finally { database.close(); }
}

function seedLegacyComment(dataDir, id, modelId, text, createdAt = '2024-01-01T00:00:00Z') {
  const database = new DatabaseSync(path.join(dataDir,'comments.sqlite'));
  try {
    database.prepare('INSERT INTO comments(id,model_id,text,nickname,created_at) VALUES(?,?,?,?,?)')
      .run(id,modelId,text,'Fixture legacy visitor',createdAt);
  } finally { database.close(); }
}

test('unknown serial asks for a brand without inventing a match or echoing the serial', async t => {
  const f = await fixture(t);
  const result = await f.post('/api/identify', { serialNumber: unknownSerial });
  assert.equal(result.status, 200);
  assert.equal(result.body.status, 'needs_brand');
  assert.deepEqual(result.body.brandCandidates, []);
  assert.equal(result.body.model, undefined);
  assertNoSerial(result.body);
});

test('brand candidates never substitute a manual model choice for manufacturer identification', async t => {
  const f = await fixture(t);
  const guessed = await f.post('/api/identify', { serialNumber: 'PFTEST1234' });
  assert.equal(guessed.status, 200);
  assert.equal(guessed.body.status, 'not_configured');
  assert.equal(guessed.body.brandId, 'lenovo');
  assert.deepEqual(guessed.body.brandCandidates, ['lenovo']);
  assert.equal(guessed.body.model, undefined);
  assertNoSerial(guessed.body, ['PFTEST1234']);

  const selected = await f.post('/api/identify', { serialNumber: unknownSerial, brandId: 'asus' });
  assert.equal(selected.body.status, 'not_configured');
  assert.equal(selected.body.brandId, 'asus');
  assert.equal(selected.body.model, undefined);
  assertNoSerial(selected.body);
});

test('Razer and every known brand have an official destination without conflating automatic warranty support', async t => {
  const f = await fixture(t);
  const {body:{brands}} = await f.get('/api/config');
  assert.ok(brands.find(b=>b.id === 'razer' && b.name.includes('Razer')));
  for (const brand of brands.filter(b=>b.id !== 'other')) assert.ok(brand.warrantyUrl?.startsWith('https://'),brand.id);
  assert.equal(brands.find(b=>b.id === 'gigabyte').warrantyLookup,'testing');
  assert.equal(brands.find(b=>b.id === 'hp').warrantyLookup,'identity_only');
  assert.equal(brands.find(b=>b.id === 'dell').warrantyLookup,'authorization_required');
  const result = await f.post('/api/identify',{serialNumber:'CQRAZER00000001',brandId:'razer'});
  assert.equal(result.body.status,'not_configured');
  assert.match(result.body.warrantyUrl,/^https:\/\/mysupport\.razer\.com\//);
  assert.match(result.body.message,/官网/);
  assert.ok(!result.body.message.includes('未查到'));
  assertNoSerial(result.body,['CQRAZER00000001']);
});

test('authorization and verification failures remain distinct from an OEM not_found result', async t => {
  for (const [brandId,reasonCode,fragment] of [['dell','api_authorization_required','TechDirect'],['hp','verification_required','验证'],
    ['hp','oem_product_number_required','产品编号'],['gigabyte','oem_rate_limited','繁忙']]) {
    const f = await fixture(t,{resolver:async()=>({status:'unavailable',reasonCode})});
    const result = await f.post('/api/identify',{serialNumber:'CQTEST1234567',brandId});
    assert.equal(result.body.status,'provider_unavailable');
    assert.ok(result.body.message.includes(fragment));
    assert.ok(!result.body.message.includes('未查到'));
    assertNoSerial(result.body,['CQTEST1234567']);
  }
});

test('only a registered fingerprint matches and an incompatible selected brand cannot use that mapping', async t => {
  const f = await fixture(t);
  await f.register();
  const result = await f.post('/api/identify', { serialNumber: `  ${registeredSerial.toLowerCase()}  ` });
  assert.equal(result.status, 200);
  assert.equal(result.body.status, 'matched');
  assert.equal(result.body.matchMethod, 'registered');
  assert.equal(result.body.model.id, modelA);
  assert.equal(result.body.brandId, 'asus');
  assertNoSerial(result.body);

  const incompatible = await f.post('/api/identify', { serialNumber: registeredSerial, brandId: 'lenovo' });
  assert.equal(incompatible.body.status, 'not_configured');
  assert.equal(incompatible.body.model, undefined);
  assertNoSerial(incompatible.body);
});

test('model search filters by brand and query and manual selection returns the chosen model', async t => {
  const f = await fixture(t);
  const filtered = await f.get('/api/models?brandId=asus');
  assert.deepEqual(filtered.body.models.map(model => model.id), [modelA, modelB]);
  const named = await f.get('/api/models?brandId=asus&q=FB-002');
  assert.deepEqual(named.body.models.map(model => model.id), [modelB]);
  const excluded = await f.get('/api/models?brandId=lenovo&q=Alpha');
  assert.deepEqual(excluded.body.models, []);
  const manual = await f.get(`/api/models/${modelB}`);
  assert.equal(manual.status, 200);
  assert.equal(manual.body.model.id, modelB);
  assert.equal(manual.body.model.warrantyUrl, 'https://warranty.example/asus');
  assert.equal(manual.body.matchMethod, undefined, 'Manual browsing must not be labeled serial-verified');
  assert.equal((await f.get('/api/models/fixture-missing')).status, 404);
});

test('unknown material, layout, connector and slot values stay null while a confirmed zero stays zero', async t => {
  const f = await fixture(t);
  const { body: { model } } = await f.get(`/api/models/${modelA}`);
  for (const key of ['cpuTim', 'gpuTim', 'invertedMotherboard', 'batteryConnector', 'memorySlotsTotal', 'ssdSlotsTotal']) {
    assert.equal(model[key], null, key);
  }
  const beta = (await f.get(`/api/models/${modelB}`)).body.model;
  assert.equal(beta.memorySlotsTotal, 0);
  assert.equal(beta.ssdSlotsTotal, 2);
  assert.equal(beta.invertedMotherboard, false);
  const gamma = (await f.get(`/api/models/${modelC}`)).body.model;
  assert.equal(gamma.memorySlotsTotal, null);
  assert.equal(gamma.ssdSlotsTotal, null);
});

test('catalog code tables expand memory and storage strings while official documents, BIOS keys and diagnostic codes stay bound to their own model', async t => {
  const coded = {
    codes: { memoryType: ['DDR4-3200 SO-DIMM（双条支持双通道）'], ssdType: ['M.2 2280 PCIe NVMe'] },
    models: [{
      id: modelC, brandId: 'lenovo', displayName: 'Fixture coded platform', modelCode: 'FGC-004', year: 2023,
      mtCode: 0, ssdCode: 0, verificationStatus: 'reference',
      boardDocuments: [{ title: 'Fixture service manual', kind: 'service_manual', url: 'https://docs.example/fixture.pdf' }],
      biosKeys: { setup: 'F2', bootMenu: 'F12' },
      diagnosticCodes: [{ code: 'amber 1, white 1', description: 'TPM detection failure', sourceUrl: 'https://docs.example/diag' }]
    }]
  };
  const f = await fixture(t, { beforeStart: async ({ catalogPath }) => writeFile(catalogPath, JSON.stringify(coded)) });
  const detail = (await f.get(`/api/models/${modelC}`)).body.model;
  assert.equal(detail.memoryType, coded.codes.memoryType[0], 'A code table value projects exactly as the stored string');
  assert.equal(detail.ssdType, coded.codes.ssdType[0]);
  assert.deepEqual(detail.boardDocuments.map(row => row.url), ['https://docs.example/fixture.pdf']);
  assert.equal(detail.boardDocuments[0].title, 'Fixture service manual');
  assert.deepEqual(detail.biosKeys, { setup: 'F2', bootMenu: 'F12' });
  assert.equal(detail.diagnosticCodes[0].code, 'amber 1, white 1');
  assert.equal(detail.diagnosticCodes[0].sourceUrl, 'https://docs.example/diag');
  const listed = (await f.get('/api/models?q=FGC-004')).body.models[0];
  assert.equal(listed.memoryType, undefined, 'List rows stay slim and never carry spec text');
  const compact = await fixture(t, { beforeStart: async ({ catalogPath }) => writeFile(catalogPath, JSON.stringify({ models: [{
    id: modelC, brandId: 'lenovo', displayName: 'Fixture compact document platform', modelCode: 'FGC-005',
    boardUrl: 'https://docs.example/compact.pdf', boardTitle: 'Fixture compact manual', verificationStatus: 'reference'
  }] })) });
  const compactDetail = (await compact.get(`/api/models/${modelC}`)).body.model;
  assert.deepEqual(compactDetail.boardDocuments.map(row => row.url), ['https://docs.example/compact.pdf'], 'A stored document URL projects as its own document row');
  assert.equal(compactDetail.boardDocuments[0].title, 'Fixture compact manual');
});

test('text comments are immediately visible only on their associated model', async t => {
  const f = await fixture(t);
  const commentRoute = `/api/models/${modelA}/comments`;
  assert.deepEqual((await f.get(commentRoute)).body.comments, []);
  const submitted = await f.post(commentRoute, { text: '  Fixture repair note <b>plain text</b>  ', nickname: 'Fixture visitor' });
  assert.equal(submitted.status, 201);
  assert.equal(submitted.body.comment.text, 'Fixture repair note <b>plain text</b>');
  assert.equal(submitted.body.comment.nickname, 'Fixture visitor');
  assert.ok(submitted.body.comment.id);
  assert.ok(!Number.isNaN(Date.parse(submitted.body.comment.createdAt)));
  assert.equal(submitted.body.comment.status, undefined, 'Comments must not enter a pending moderation state');
  assert.deepEqual((await f.get(commentRoute)).body.comments, [submitted.body.comment]);
  assert.deepEqual((await f.get(`/api/models/${modelB}/comments`)).body.comments, []);
  assert.equal((await f.post('/api/models/fixture-missing/comments', { text: 'Fixture note' })).status, 404);
});

test('comments and serial fingerprint registrations survive closing and reopening the app', async t => {
  const f = await fixture(t);
  const route = `/api/models/${modelA}/comments`;
  await f.register();
  const fingerprint = f.fingerprint(registeredSerial);
  const posted = await f.post(route, { text: 'Fixture persistent repair note' });
  assert.equal(posted.status, 201);
  await f.reopen();
  assert.equal(f.fingerprint(registeredSerial), fingerprint);
  assert.deepEqual((await f.get(route)).body.comments, [posted.body.comment]);
  const identified = await f.post('/api/identify', { serialNumber: registeredSerial });
  assert.equal(identified.body.status, 'matched');
  assert.equal(identified.body.model.id, modelA);
});

test('comment writes reject image fields, empty text and overlong text without storing them', async t => {
  const f = await fixture(t);
  const route = `/api/models/${modelA}/comments`;
  for (const body of [
    { text: 'Fixture note', image: 'data:image/png;base64,AAAA' },
    { text: 'Fixture note', images: [] },
    { text: '   ' },
    { text: 'x'.repeat(1001) }
  ]) assert.equal((await f.post(route, body)).status, 400);
  assert.deepEqual((await f.get(route)).body.comments, []);
});

test('cross-origin writes are denied for both identification and comments', async t => {
  const f = await fixture(t);
  const commentRoute = `/api/models/${modelA}/comments`;
  const crossOrigin = 'http://localhost';
  assert.equal((await f.post('/api/identify', { serialNumber: unknownSerial }, crossOrigin)).status, 403);
  assert.equal((await f.post(commentRoute, { text: 'Fixture cross-origin note' }, crossOrigin)).status, 403);
  assert.deepEqual((await f.get(commentRoute)).body.comments, []);
  assert.equal((await f.post(commentRoute, { text: 'Fixture same-origin note' })).status, 201);
});

test('the public directory serves its index but cannot expose private files or traverse outside it', async t => {
  const f = await fixture(t);
  const index = await f.rawPath('/');
  assert.equal(index.status, 200);
  assert.match(index.text, /Fixture public page/);
  for (const route of [
    '/.serial-key', '/comments.sqlite', '/catalog.json', '/serial-index.json', '/server.mjs',
    '/private/private-note.html', '/../private/private-note.html',
    '/..%2fprivate%2fprivate-note.html', '/..%5cprivate%5cprivate-note.html',
    '/%2e%2e%2fprivate%2fprivate-note.html', '/%00private-note.html'
  ]) {
    const response = await f.rawPath(route);
    assert.equal(response.status, 404, route);
    assert.ok(!response.text.includes('FIXTURE-PRIVATE-NOT-FOR-PUBLIC'), route);
  }
});

test('identification and provider failures do not return or persist raw serials', async t => {
  const f = await fixture(t, { resolver: async ({ serialNumber }) => { throw new Error(`Fixture provider failed for ${serialNumber}`); } });
  await f.register();
  for (const body of [
    { serialNumber: registeredSerial },
    { serialNumber: unknownSerial },
    { serialNumber: unknownSerial, brandId: 'asus' }
  ]) {
    const response = await f.post('/api/identify', body);
    assert.equal(response.status, 200);
    assertNoSerial(response.body);
  }
  assert.equal((await f.post(`/api/models/${modelA}/comments`, { text: 'Fixture database checkpoint' })).status, 201);
  await f.stop();
  const database = await readFile(path.join(f.dataDir, 'comments.sqlite'));
  assert.ok(database.length > 0);
  for (const file of await readdir(f.dataDir)) {
    const contents = (await readFile(path.join(f.dataDir, file))).toString('utf8').toUpperCase();
    for (const serial of [registeredSerial, unknownSerial]) assert.ok(!contents.includes(serial), `${file} must not contain a raw serial`);
  }
});

test('manufacturer identity and separate hardware/service coverage work without a catalog match', async t => {
  const f = await fixture(t, { resolver: async () => ({
    device: { displayName: 'Fixture manufacturer notebook', modelCode: 'FIXTURE-OEM-MTM', machineType: 'FX42', productUrl: 'https://support.example/product/fixture' },
    warranty: { status: 'expired', startDate: '2021-01-01', endDate: '2023-01-01', sourceUrl: 'https://support.example/warranty', coverages: [
      { name: 'Hardware extension', type: 'extension', status: 'expired', startDate: '2022-01-02', endDate: '2023-01-01', description: 'Battery excluded', parts: { endDate: '2023-01-01' } },
      { name: 'Software advice', type: 'service', status: 'active', startDate: '2021-01-01', endDate: '2041-01-01' }
    ] }
  }) });
  const response = await f.post('/api/identify', { serialNumber: unknownSerial, brandId: 'lenovo' });
  assert.equal(response.body.status, 'matched');
  assert.equal(response.body.matchMethod, 'manufacturer');
  assert.equal(response.body.device.modelCode, 'FIXTURE-OEM-MTM');
  assert.equal(response.body.warranty.endDate, '2023-01-01');
  assert.equal(response.body.warranty.coverages[1].type, 'service');
  assert.equal(response.body.warranty.coverages[0].description, 'Battery excluded');
  assert.equal(response.body.warranty.coverages[0].parts.endDate, '2023-01-01');
  assert.equal(response.body.model.cpuTim, null);
  assert.equal(response.body.model.memorySlotsTotal, null);
  assertNoSerial(response.body);
  const id = response.body.model.id;
  assert.equal((await f.get(`/api/models/${id}`)).body.model.displayName, 'Fixture manufacturer notebook');
  assert.deepEqual((await f.get(`/api/models/${id}/comments`)).body.comments, []);
  const repeat = await f.post('/api/identify', { serialNumber: unknownSerial, brandId: 'lenovo' });
  assert.equal(repeat.body.model.id, id);
});

test('manufacturer partial failure preserves model identity and never manufactures warranty dates', async t => {
  const f = await fixture(t, { resolver: async () => ({
    device: { displayName: 'Fixture partial notebook', modelCode: 'FIXTURE-PARTIAL-MTM' },
    warranty: { status: 'unknown', endDate: '2023-02-31', coverages: [] }
  }) });
  const response = await f.post('/api/identify', { serialNumber: unknownSerial, brandId: 'lenovo' });
  assert.equal(response.body.status, 'matched');
  assert.equal(response.body.warranty.status, 'unknown');
  assert.equal(response.body.warranty.endDate, null);
  assertNoSerial(response.body);
});

test('manufacturer public fields drop any accidental serial-bearing text or links', async t => {
  const f = await fixture(t, { resolver: async () => ({
    device: { displayName: 'Fixture privacy notebook', modelCode: 'FIXTURE-PRIVACY', productUrl: `https://support.example/${unknownSerial}` },
    warranty: { status: 'unknown', sourceUrl: `https://support.example/?sn=${unknownSerial}`, coverages: [
      { name: unknownSerial, description: `private ${unknownSerial}`, type: 'service' }
    ] }
  }) });
  const response = await f.post('/api/identify', { serialNumber: unknownSerial, brandId: 'lenovo' });
  assert.equal(response.body.status, 'matched');
  assert.equal(response.body.warranty.sourceUrl, null);
  assert.equal(response.body.warranty.coverages[0].description, null);
  assert.deepEqual(response.body.model.sources, []);
  assertNoSerial(response.body);
});

test('manufacturer SKU takes precedence over shared names and ignores another brand with the same SKU', async t=>{
  const manufacturerSku = 'FXSKUA1';
  const sharedName = 'Fixture HP 16.1 Laptop';
  const f = await fixture(t, {resolver:async()=>({
    device:{displayName:sharedName,modelCode:sharedName,manufacturerSku},
    warranty:{status:'unknown',startDate:null,endDate:null,coverages:[]},
  })});
  await f.setModels([
    {id:'fixture-hp-sku-a',brandId:'hp',displayName:'Fixture HP exact SKU',modelCode:sharedName,manufacturerSku:'fxskua1',cpuTim:'Fixture SKU A material'},
    {id:'fixture-hp-sku-b',brandId:'hp',displayName:'Fixture HP other SKU',modelCode:sharedName,manufacturerSku:'FXSKUB2',cpuTim:'Fixture SKU B material'},
    {id:'fixture-other-brand-sku-a',brandId:'lenovo',displayName:'Fixture other brand',modelCode:sharedName,manufacturerSku,cpuTim:'Fixture other brand material'},
  ]);
  const response = await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'hp'});
  assert.equal(response.body.status,'matched');
  assert.equal(response.body.model.id,'fixture-hp-sku-a');
  assert.equal(response.body.model.cpuTim,'Fixture SKU A material');
  assert.equal(response.body.device.manufacturerSku,manufacturerSku);
  assertNoSerial(response.body);
});

test('a known different SKU cannot match just because its model name is shared', async t=>{
  const sharedName = 'Fixture HP shared model name';
  const f = await fixture(t,{resolver:async()=>({
    device:{displayName:sharedName,modelCode:sharedName,manufacturerSku:'FXSKUA1'},
    warranty:{status:'unknown',endDate:null,coverages:[]},
  })});
  await f.setModels([
    {id:'fixture-hp-wrong-known-sku',brandId:'hp',displayName:sharedName,modelCode:sharedName,manufacturerSku:'FXSKUB2',cpuTim:'Fixture material for a different SKU'},
  ]);
  const response = await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'hp'});
  assert.equal(response.body.status,'matched');
  assert.notEqual(response.body.model.id,'fixture-hp-wrong-known-sku');
  assert.equal(response.body.model.cpuTim,null);
  assert.equal(response.body.device.manufacturerSku,'FXSKUA1');
  assertNoSerial(response.body);
});

test('multiple same-brand exact SKU records remain ambiguous instead of picking repair data arbitrarily', async t=>{
  const f = await fixture(t,{resolver:async()=>({
    device:{displayName:'Fixture HP manufacturer name',modelCode:'Fixture HP manufacturer name',manufacturerSku:'FXSKUA1'},
    warranty:{status:'unknown',endDate:null,coverages:[]},
  })});
  await f.setModels([
    {id:'fixture-hp-duplicate-a',brandId:'hp',displayName:'Fixture A',modelCode:'FIXA',manufacturerSku:'FXSKUA1',cpuTim:'Fixture A material'},
    {id:'fixture-hp-duplicate-b',brandId:'hp',displayName:'Fixture B',modelCode:'FIXB',manufacturerSku:'FXSKUA1',cpuTim:'Fixture B material'},
  ]);
  const response = await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'hp'});
  assert.equal(response.body.status,'matched');
  assert.ok(!['fixture-hp-duplicate-a','fixture-hp-duplicate-b'].includes(response.body.model.id));
  assert.equal(response.body.model.cpuTim,null);
  assertNoSerial(response.body);
});

test('factory configuration is whitelisted, preserves explicit zero RAM slots and never supplies SSD slots', async t=>{
  const f = await fixture(t,{resolver:async()=>({
    device:{displayName:'Fixture factory notebook',modelCode:'FIXTURE-FACTORY-MTM',configuration:{
      cpu:`Accidental serial ${unknownSerial}`,gpu:'Fixture OEM GPU',memory:'16GB(8GB*2)',storage:'512GB M.2 SSD',
      memorySlotsTotal:0,ssdSlotsTotal:512,storageInterfacesTotal:2,memorySlotsFree:42,
      serialNumber:unknownSerial,token:'FIXTURE-PRIVATE-TOKEN',checkedAt:unknownSerial,
      sourceUrl:`https://support.example/config?sn=${unknownSerial}`,
    }},
    warranty:{status:'unknown',endDate:null,coverages:[]},
  })});
  const response = await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'});
  assert.equal(response.body.status,'matched');
  const config = response.body.device.configuration;
  assert.deepEqual(Object.keys(config).sort(),['cpu','gpu','gpuType','memory','storage','memorySlotsTotal','sourceUrl','checkedAt'].sort());
  assert.equal(config.cpu,null);
  assert.equal(config.gpu,'Fixture OEM GPU');
  assert.equal(config.gpuType,null,'A GPU name alone never establishes whether it is integrated');
  assert.equal(config.memory,'16GB(8GB*2)');
  assert.equal(config.storage,'512GB M.2 SSD');
  assert.equal(config.memorySlotsTotal,0);
  assert.equal(config.sourceUrl,null);
  assert.ok(Number.isFinite(Date.parse(config.checkedAt)));
  assert.equal(response.body.model.memorySlotsTotal,null,'OEM count stays in device configuration instead of mutating catalog data');
  assert.equal(response.body.model.ssdSlotsTotal,null,'Storage capacity and generic interfaces cannot become M.2 slot count');
  assert.ok(!JSON.stringify(response.body).includes('FIXTURE-PRIVATE-TOKEN'));
  assertNoSerial(response.body);
});

test('catalog graphics types and explicit legacy markers project integrated materials without changing source records', async t=>{
  const f=await fixture(t);
  const cases=[
    {id:'gpu-explicit-integrated',gpuType:'integrated',gpuTim:'Old combined CPU/GPU material',expectedType:'integrated',expectedTim:'无'},
    {id:'gpu-legacy-integrated',gpuTim:'集显，与 CPU 共用导热界面',expectedType:'integrated',expectedTim:'无'},
    {id:'gpu-legacy-english',gpuTim:'integrated graphics',expectedType:'integrated',expectedTim:'无'},
    {id:'gpu-legacy-nuclear',gpuTim:'核显',expectedType:'integrated',expectedTim:'无'},
    {id:'gpu-explicit-discrete',gpuType:'discrete',gpuTim:'集显，与 CPU 共用导热界面',expectedType:'discrete',expectedTim:null},
    {id:'gpu-discrete-with-none',gpuType:'discrete',gpuTim:'无',expectedType:'discrete',expectedTim:null},
    {id:'gpu-unknown',expectedType:null,expectedTim:null},
    {id:'gpu-ambiguous',gpuTim:'集显或独显待确认',expectedType:null,expectedTim:'集显或独显待确认'},
    {id:'gpu-name-only',gpuTim:'Synthetic graphics material',gpuType:'hybrid',expectedType:null,expectedTim:'Synthetic graphics material'},
  ];
  const models=cases.map(({expectedType,expectedTim,...item})=>({...item,brandId:'lenovo',displayName:item.id}));
  await f.setModels(models);
  for (const item of cases) {
    const model=(await f.get(`/api/models/${item.id}`)).body.model;
    assert.equal(model.gpuType,item.expectedType,item.id);
    assert.equal(model.gpuTim,item.expectedTim,item.id);
  }
  assert.deepEqual(JSON.parse(await readFile(path.join(f.dataDir,'catalog.json'),'utf8')).models,models);
});

test('verified device graphics types improve only that response and explicit discrete classification wins conflicts', async t=>{
  for (const {name,modelType,deviceType,material,expectedType,expectedTim} of [
    {name:'integrated-device',deviceType:'integrated',material:'Fixture old combined thermal material',expectedType:'integrated',expectedTim:'无'},
    {name:'unknown-device',deviceType:'unknown',expectedType:null,expectedTim:null},
    {name:'local-discrete-wins',modelType:'discrete',deviceType:'integrated',material:'Fixture verified discrete thermal material',expectedType:'discrete',expectedTim:'Fixture verified discrete thermal material'},
    {name:'device-discrete-wins',modelType:'integrated',deviceType:'discrete',expectedType:'discrete',expectedTim:null},
  ]) await t.test(name,async sub=>{
    const requests=[];
    const f=await fixture(sub,{resolver:async()=>({device:{displayName:'Fixture classified graphics device',modelCode:'FXGPU000AA',configuration:{
      gpu:'Fixture arbitrary OEM graphics name',gpuType:deviceType,sourceUrl:'https://newsupport.lenovo.com.cn/deviceDeploy.html'}}}),
      enricher:async input=>{requests.push(input);return {status:'not_found'};}});
    await f.setModels([{id:modelC,brandId:'lenovo',displayName:'Fixture graphics platform',modelCode:'FXGPU000AA',gpuType:modelType,gpuTim:material}]);
    const response=(await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body;
    assert.equal(response.device.configuration.gpuType,['integrated','discrete'].includes(deviceType)?deviceType:null);
    assert.equal(response.model.gpuType,expectedType);
    assert.equal(response.model.gpuTim,expectedTim);
    assert.ok(requests.every(input=>!JSON.stringify(input).includes('Fixture arbitrary OEM graphics name')));
    const detail=(await f.get(`/api/models/${modelC}`)).body.model;
    assert.equal(detail.gpuType,modelType || null,'Per-device graphics type must not become a general platform fact');
    assert.ok(storedRows(f.dataDir,'SELECT fields_json FROM model_enrichments').every(row=>!Object.hasOwn(JSON.parse(row.fields_json),'gpuType')));
    assertNoSerial(response);
  });
});

test('explicit official Lenovo RAM slot counts remain available by model after restart, scoped to OEM identity and without saving device configuration', async t=>{
  for (const count of [0,2]) await t.test(String(count),async sub=>{
    const requests=[];
    const f=await fixture(sub,{resolver:async()=>({device:{displayName:'Fixture explicit RAM device',modelCode:`FXC${count}000AAA`,machineType:`FXC${count}`,
      configuration:{memory:'16GB (8GB x2)',memorySlotsTotal:count,sourceUrl:'https://newsupport.lenovo.com.cn/deviceDeploy.html'}}}),
      enricher:async input=>{requests.push(input);return {status:'not_found'};}});
    const response=(await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body;
    assert.equal(response.model.memorySlotsTotal,count);
    assert.ok(response.model.sources.some(source=>source.url==='https://newsupport.lenovo.com.cn/deviceDeploy.html'));
    assert.ok(requests.every(input=>!JSON.stringify(input).includes('16GB')));
    await f.reopen();
    const detail=(await f.get(`/api/models/${response.model.id}`)).body.model;
    assert.equal(detail.memorySlotsTotal,count,'An explicit official physical slot count is reusable from the model page');
    assert.match(detail.memorySlotsScope,new RegExp(`FXC${count}000AAA`));
    assert.ok(detail.sources.some(source=>source.url==='https://newsupport.lenovo.com.cn/deviceDeploy.html'));
    assertNoSerial(detail);
    assert.equal(storedRows(f.dataDir,'SELECT memory_slots_total FROM model_configuration_facts')[0].memory_slots_total,count);
    assert.ok(storedRows(f.dataDir,'SELECT fields_json FROM model_enrichments').every(row=>!Object.hasOwn(JSON.parse(row.fields_json),'memorySlotsTotal')));
  });
  const f=await fixture(t,{resolver:async()=>({device:{displayName:'Fixture existing zero RAM platform',modelCode:'FXCZ000AAA',machineType:'FXCZ',
    configuration:{memorySlotsTotal:2,sourceUrl:'https://newsupport.lenovo.com.cn/deviceDeploy.html'}}})});
  await f.setModels([{id:modelC,brandId:'lenovo',modelCode:'FXCZ000AAA',displayName:'Fixture local no-RAM-slot platform',memorySlotsTotal:0}]);
  assert.equal((await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body.model.memorySlotsTotal,0);
});

test('catalog pages reuse only consistent observed slot counts and keep SKU conflicts separate from platform specifications', async t=>{
  let sku='FXOBS001',count=2;
  const f=await fixture(t,{resolver:async()=>({device:{displayName:'Fixture observed variant',modelCode:'Fixture Observed Platform',
    manufacturerSku:sku,machineType:'FXOB',configuration:{memorySlotsTotal:count,sourceUrl:'https://newsupport.lenovo.com.cn/deviceDeploy.html'}}})});
  await f.setModels([{id:modelC,brandId:'lenovo',displayName:'Fixture Observed Platform',modelCode:'Fixture Observed Platform',machineTypes:['FXOB']}]);
  const first=(await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body;
  assert.equal(first.model.id,modelC);
  let detail=(await f.get(`/api/models/${modelC}`)).body.model;
  assert.equal(detail.memorySlotsTotal,2);
  assert.match(detail.memorySlotsScope,/FXOBS001/);
  sku='FXOBS002';count=1;
  const second=(await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body;
  assert.equal(second.device.configuration.memorySlotsTotal,1);
  detail=(await f.get(`/api/models/${modelC}`)).body.model;
  assert.equal(detail.memorySlotsTotal,null,'Different SKU observations never become a single platform-wide fact');
  assert.match(detail.memorySlotsScope,/不同/);
  assert.equal(storedRows(f.dataDir,'SELECT memory_slots_total FROM model_configuration_facts').length,2);
  await f.setModels([{id:modelC,brandId:'lenovo',displayName:'Fixture Observed Platform',modelCode:'Fixture Observed Platform',machineTypes:['FXOB'],memorySlotsTotal:0}]);
  assert.equal((await f.get(`/api/models/${modelC}`)).body.model.memorySlotsTotal,0,'An existing platform specification remains authoritative');
});

test('Apple is available as a brand with an official warranty entry and brand-filtered model browsing', async t=>{
  const f=await fixture(t);
  await f.setModels([{id:'fixture-apple-notebook',brandId:'apple',displayName:'Fixture Apple notebook',modelCode:'FixtureMac1,1',memorySlotsTotal:0}]);
  const config=(await f.get('/api/config')).body;
  const brand=config.brands.find(item=>item.id==='apple');
  assert.equal(brand.name,'苹果 / Apple');
  assert.equal(new URL(brand.warrantyUrl).hostname,'checkcoverage.apple.com');
  assert.deepEqual((await f.get('/api/models?brandId=apple')).body.models.map(item=>item.id),['fixture-apple-notebook']);
  assert.equal((await f.get('/api/models/fixture-apple-notebook')).body.model.memorySlotsTotal,0);
  assert.equal((await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'apple'})).body.status,'not_configured');
});

test('installed RAM capacities and nonofficial or serial-bearing configuration URLs never fill repair slot counts', async t=>{
  for (const configuration of [
    {memory:'16GB (8GB x2)',sourceUrl:'https://newsupport.lenovo.com.cn/deviceDeploy.html'},
    {memorySlotsTotal:2,sourceUrl:'https://unrelated.example/deviceDeploy.html'},
    {memorySlotsTotal:2,sourceUrl:`https://newsupport.lenovo.com.cn/deviceDeploy.html?sn=${unknownSerial}`}
  ]) {
    const f=await fixture(t,{resolver:async()=>({device:{displayName:'Fixture unverified RAM device',modelCode:'FXNONE000A',configuration}})});
    assert.equal((await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body.model.memorySlotsTotal,null);
  }
});

test('HP official warranty metadata allows a 16.1 slug, strips unknown fields and preserves the verification notice', async t=>{
  const metadata = {seriesId:'1234567',modelId:'7654321',slug:'fixture-hp-16.1-inch-laptop',sku:'FXSKUA1'};
  const f = await fixture(t,{resolver:async()=>({
    device:{displayName:'Fixture HP laptop',modelCode:'Fixture HP laptop',manufacturerSku:'FXSKUA1',officialWarranty:{
      ...metadata,serialNumber:unknownSerial,url:`https://not-official.example/${unknownSerial}`,token:'FIXTURE-PRIVATE-TOKEN',
    }},
    warranty:{status:'unknown',startDate:null,endDate:null,coverages:[],reasonCode:'verification_required',sourceUrl:'https://support.hp.com/cn-zh/check-warranty'},
  })});
  const response = await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'hp'});
  assert.equal(response.body.status,'matched');
  assert.deepEqual(response.body.device.officialWarranty,metadata);
  assert.equal(response.body.warranty.status,'unknown');
  assert.equal(response.body.warranty.endDate,null);
  assert.equal(response.body.warranty.reasonCode,'verification_required');
  assert.ok(!JSON.stringify(response.body).includes('FIXTURE-PRIVATE-TOKEN'));
  assertNoSerial(response.body);
  const manual = await f.get(`/api/models/${response.body.model.id}`);
  assert.equal(manual.body.device,undefined);
  assert.equal(manual.body.warranty,undefined);
  assert.equal(manual.body.matchMethod,undefined);
});

test('HP official warranty metadata rejects malicious paths, serial-bearing fields and use on another brand', async t=>{
  const syntheticHpSerial = 'HPTEST1234';
  let brandId = 'hp';
  let metadata;
  const valid = {seriesId:'1234567',modelId:'7654321',slug:'fixture-hp-16.1-inch-laptop',sku:'FXSKUA1'};
  const f = await fixture(t,{resolver:async()=>({
    device:{displayName:'Fixture warranty target',modelCode:'FIXTURE-WARRANTY-TARGET',manufacturerSku:'FXSKUA1',officialWarranty:metadata},
    warranty:{status:'unknown',endDate:null,reasonCode:'verification_required',coverages:[]},
  })});
  for (const change of [
    {slug:'../outside'}, {slug:'fixture..outside'}, {slug:'fixture%2foutside'},
    {slug:'https://not-official.example'}, {slug:`fixture-${syntheticHpSerial.toLowerCase()}`},
    {sku:'FXSKUB2'}, {sku:syntheticHpSerial}, {seriesId:syntheticHpSerial}, {modelId:syntheticHpSerial},
  ]) {
    metadata = {...valid,...change};
    const response = await f.post('/api/identify',{serialNumber:syntheticHpSerial,brandId});
    assert.equal(response.body.status,'matched');
    assert.equal(response.body.device.officialWarranty,null);
    assertNoSerial(response.body,[syntheticHpSerial]);
  }
  brandId = 'lenovo'; metadata = valid;
  const anotherBrand = await f.post('/api/identify',{serialNumber:syntheticHpSerial,brandId});
  assert.equal(anotherBrand.body.device.officialWarranty,null);
  assertNoSerial(anotherBrand.body,[syntheticHpSerial]);
});

test('unrecognized warranty reason codes are dropped without disclosing provider details', async t=>{
  const f = await fixture(t,{resolver:async()=>({
    device:{displayName:'Fixture warranty notice notebook',modelCode:'FIXTURE-NOTICE-MTM'},
    warranty:{status:'unknown',endDate:null,coverages:[],reasonCode:`PRIVATE-${unknownSerial}`},
  })});
  const response = await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'hp'});
  assert.equal(response.body.warranty.status,'unknown');
  assert.equal(response.body.warranty.reasonCode,null);
  assertNoSerial(response.body);
});

test('model lists page explicitly with totals and still filter by brand and query', async t=>{
  const f = await fixture(t);
  const lenovo = Array.from({length:80},(_,number)=>({id:`fixture-many-${number}`,brandId:'lenovo',
    displayName:`Fixture ${number < 75 ? 'matching' : 'other'} notebook ${number}`,modelCode:`CODE-${String(number).padStart(3,'0')}`}));
  const hp = Array.from({length:5},(_,number)=>({id:`fixture-hp-many-${number}`,brandId:'hp',displayName:`Fixture matching HP ${number}`,modelCode:`HP-${number}`}));
  await f.setModels([...lenovo,...hp]);
  const first = (await f.get('/api/models')).body;
  assert.equal(first.models.length,50);
  assert.equal(first.total,85);
  assert.equal(first.offset,0);
  assert.equal(first.limit,50);
  assert.equal(first.hasMore,true);
  const rest = (await f.get('/api/models?offset=50')).body;
  assert.equal(rest.offset,50);
  assert.equal(rest.hasMore,false);
  assert.equal(rest.models.length,35);
  assert.equal(new Set([...first.models,...rest.models].map(model=>model.id)).size,85);
  assert.equal((await f.get('/api/models?limit=200')).body.models.length,85);
  assert.equal((await f.get('/api/models?brandId=lenovo&limit=200')).body.models.length,80);
  assert.equal((await f.get('/api/models?brandId=lenovo&q=matching&limit=200')).body.models.length,75);
  assert.deepEqual((await f.get('/api/models?brandId=lenovo&q=CODE-074')).body.models.map(model=>model.id),['fixture-many-74']);
  assert.deepEqual((await f.get('/api/models?brandId=hp&q=CODE-074')).body.models,[]);
});

test('model list separates platform models from SKU configurations', async t=>{
  const f = await fixture(t);
  await f.setModels([
    {id:'fixture-platform-one',brandId:'lenovo',displayName:'Fixture platform notebook',modelCode:'TP-1'},
    {id:'fixture-sku-one',brandId:'lenovo',displayName:'Fixture platform notebook',modelCode:'TP-1',manufacturerSku:'20UD001'},
    {id:'fixture-sku-two',brandId:'hp',displayName:'Fixture HP config',modelCode:'HP-9',manufacturerSku:'9VH68EA'},
  ]);
  const all = (await f.get('/api/models?limit=200')).body;
  assert.equal(all.total,3);
  assert.equal(all.level,'all');
  assert.deepEqual(all.models.map(model=>model.recordType).sort(),['platform','sku','sku']);
  const platform = (await f.get('/api/models?level=platform&limit=200')).body;
  assert.equal(platform.total,1);
  assert.deepEqual(platform.models.map(model=>model.id),['fixture-platform-one']);
  const sku = (await f.get('/api/models?level=sku&limit=200')).body;
  assert.equal(sku.total,2);
  assert.deepEqual(sku.models.map(model=>model.manufacturerSku).sort(),['20UD001','9VH68EA']);
  assert.equal((await f.get('/api/models?level=bogus&limit=200')).body.total,3);
  const stats = (await f.get('/api/models?limit=1&stats=1')).body.stats;
  assert.equal(stats.platform,1);
  assert.equal(stats.sku,2);
  assert.equal(stats.byBrand.lenovo.platform,1);
  assert.equal(stats.byBrand.lenovo.sku,1);
  assert.equal(stats.byBrand.hp.sku,1);
});

test('new manufacturer models and model comments survive restart without persisting serial, warranty or factory configuration', async t=>{
  let lookups = 0;
  const f = await fixture(t,{resolver:async()=>{
    lookups++;
    return {device:{displayName:'Fixture persistent OEM notebook',modelCode:'FMPERSIST0001',manufacturerSku:'FMPERS1',machineType:'FMP1',
      productUrl:`https://support.example/model?private=${encodeURIComponent(encodeURIComponent(unknownSerial))}`,
      configuration:{cpu:'FIXTURE-PRIVATE-FACTORY-CPU',memory:'FIXTURE-PRIVATE-FACTORY-MEMORY',storage:'FIXTURE-PRIVATE-FACTORY-STORAGE',memorySlotsTotal:2}},
      warranty:{status:'unknown',endDate:null,coverages:[{name:'FIXTURE-PRIVATE-WARRANTY-DATA',type:'service'}]}};
  }});
  const identified = (await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body;
  const id = identified.model.id;
  assert.equal(identified.status,'matched');
  const comment = await f.post(`/api/models/${id}/comments`,{text:'Fixture persistent discovered-model comment'});
  await f.reopen();
  const found = (await f.get('/api/models?brandId=lenovo&q=FMPERSIST0001')).body.models;
  assert.equal(found.length,1);
  assert.equal(found[0].id,id);
  assert.equal(lookups,1,'Browsing persisted metadata must not trigger another OEM request');
  const manual = (await f.get(`/api/models/${id}`)).body;
  assert.equal(manual.model.displayName,'Fixture persistent OEM notebook');
  assert.equal(manual.model.memorySlotsTotal,null,'Per-device configuration must not become persisted repair metadata');
  assert.deepEqual(manual.model.sources,[],'An encoded serial-bearing product URL must not persist');
  assert.equal(manual.warranty,undefined);
  assert.equal(manual.device,undefined);
  assert.deepEqual((await f.get(`/api/models/${id}/comments`)).body.comments,[comment.body.comment]);
  await f.stop();
  for (const filename of await readdir(f.dataDir)) {
    const contents = (await readFile(path.join(f.dataDir,filename))).toString('utf8').toUpperCase();
    for (const privateValue of [unknownSerial,'FIXTURE-PRIVATE-FACTORY-CPU','FIXTURE-PRIVATE-FACTORY-MEMORY',
      'FIXTURE-PRIVATE-FACTORY-STORAGE','FIXTURE-PRIVATE-WARRANTY-DATA']) assert.ok(!contents.includes(privateValue),filename);
  }
});

test('static OEM matches register searchable aliases and recover both legacy hash IDs without rewriting old comments', async t=>{
  const identity = {displayName:'Fixture original English OEM name',modelCode:'FM42000AAA',manufacturerSku:'FXALIAS1',machineType:'FM42'};
  const canonical = 'fixture-catalog-chinese';
  const oldId = legacyModelId('lenovo',identity.modelCode);
  const skuId = legacyModelId('lenovo',identity.manufacturerSku);
  const f = await fixture(t,{resolver:async()=>({device:identity,warranty:{status:'unknown',endDate:null,coverages:[]}})});
  await f.setModels([{id:canonical,brandId:'lenovo',displayName:'测试国行维修机型',modelCode:'PLATFORM-42',manufacturerSku:'FXALIAS1',machineTypes:['FM42']}]);
  seedLegacyComment(f.dataDir,'fixture-old-model-hash',oldId,'Fixture original model-code hash note');
  seedLegacyComment(f.dataDir,'fixture-old-sku-hash',skuId,'Fixture original SKU hash note','2024-01-02T00:00:00Z');
  seedLegacyComment(f.dataDir,'fixture-old-canonical',canonical,'Fixture existing canonical note','2024-01-03T00:00:00Z');
  const response = (await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body;
  assert.equal(response.model.id,canonical);
  const search = (await f.get('/api/models?brandId=lenovo&q=original%20English')).body.models;
  assert.equal(search.length,1);
  assert.equal(search[0].id,canonical);
  assert.equal(search[0].displayName,'测试国行维修机型');
  assert.deepEqual(search[0].matchedIdentity,{displayName:identity.displayName,modelCode:identity.modelCode});
  assert.equal((await f.get('/api/models?brandId=lenovo&q=FM42000AAA')).body.models[0].id,canonical);
  for (const id of [canonical,oldId,skuId]) {
    assert.equal((await f.get(`/api/models/${id}`)).body.model.id,canonical);
    assert.equal((await f.get(`/api/models/${id}/comments`)).body.comments.length,3);
  }
  const posted = await f.post(`/api/models/${oldId}/comments`,{text:'Fixture new comment through legacy alias'});
  assert.equal(posted.status,201);
  assert.equal(storedRows(f.dataDir,'SELECT model_id FROM comments WHERE id = ?',posted.body.comment.id)[0].model_id,canonical);
  assert.equal(storedRows(f.dataDir,'SELECT model_id FROM comments WHERE id = ?','fixture-old-model-hash')[0].model_id,oldId);
  assert.equal(storedRows(f.dataDir,'SELECT model_id FROM comments WHERE id = ?','fixture-old-sku-hash')[0].model_id,skuId);
  await f.reopen();
  for (const id of [canonical,oldId,skuId]) assert.equal((await f.get(`/api/models/${id}/comments`)).body.comments.length,4);
  assert.equal((await f.get('/api/config')).body.catalogCount,1,'Aliases must not create duplicate list entries');
});

test('persisted OEM metadata reattaches to later catalog records only through a unique SKU, full code or machine type', async t=>{
  for (const matchBy of ['sku','code','type']) await t.test(matchBy,async sub=>{
    const identity = {displayName:'Fixture earlier OEM language name',modelCode:'FM83000AAA',manufacturerSku:'FXLATER1',machineType:'FM83'};
    const f = await fixture(sub,{resolver:async()=>({device:identity,warranty:{status:'unknown',endDate:null,coverages:[]}})});
    await f.setModels([]);
    const first = (await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body;
    const oldId = first.model.id;
    const note = await f.post(`/api/models/${oldId}/comments`,{text:'Fixture note predating reviewed catalog'});
    const canonical = {id:`fixture-later-catalog-${matchBy}`,brandId:'lenovo',displayName:'后续新增的正式中文机型',modelCode:'OTHER-PLATFORM'};
    if (matchBy === 'sku') canonical.manufacturerSku = identity.manufacturerSku;
    if (matchBy === 'code') canonical.modelCode = identity.modelCode;
    if (matchBy === 'type') canonical.machineTypes = [identity.machineType];
    await f.setModels([canonical]);
    await f.reopen();
    assert.equal((await f.get(`/api/models/${oldId}`)).body.model.id,canonical.id);
    const search = (await f.get('/api/models?brandId=lenovo&q=earlier%20OEM')).body.models;
    assert.equal(search.length,1);
    assert.equal(search[0].id,canonical.id);
    assert.equal(search[0].matchedIdentity.displayName,identity.displayName);
    assert.deepEqual((await f.get(`/api/models/${canonical.id}/comments`)).body.comments,[note.body.comment]);
    assert.deepEqual((await f.get(`/api/models/${oldId}/comments`)).body.comments,[note.body.comment]);
  });
});

test('a newly ambiguous SKU or machine type revokes the previous catalog association without moving comments', async t=>{
  for (const matchBy of ['sku','type']) await t.test(matchBy,async sub=>{
    const identity = {displayName:'Fixture association identity',modelCode:'FM99000AAA',manufacturerSku:matchBy === 'sku' ? 'FXAMBIG1' : null,machineType:'FM99'};
    const originalId = legacyModelId('lenovo',identity.manufacturerSku || identity.modelCode);
    const first = {id:`fixture-once-unique-${matchBy}`,brandId:'lenovo',displayName:'Fixture first reviewed model',modelCode:'FIRST-PLATFORM',cpuTim:'Fixture first model material'};
    const second = {id:`fixture-now-duplicate-${matchBy}`,brandId:'lenovo',displayName:'Fixture second reviewed model',modelCode:'SECOND-PLATFORM',cpuTim:'Fixture second model material'};
    for (const record of [first,second]) {
      if (matchBy === 'sku') record.manufacturerSku = identity.manufacturerSku;
      else record.machineTypes = [identity.machineType];
    }
    const f = await fixture(sub,{resolver:async()=>({device:identity,warranty:{status:'unknown',endDate:null,coverages:[]}})});
    await f.setModels([first]);
    seedLegacyComment(f.dataDir,`fixture-ambiguous-legacy-${matchBy}`,originalId,'Fixture original dynamic comment');
    assert.equal((await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body.model.id,first.id);
    const canonicalNote = await f.post(`/api/models/${first.id}/comments`,{text:'Fixture first canonical-only comment'});
    await f.setModels([first,second]);
    await f.reopen();
    const detached = (await f.get(`/api/models/${originalId}`)).body.model;
    assert.equal(detached.id,originalId);
    assert.equal(detached.cpuTim,null);
    assert.deepEqual((await f.get(`/api/models/${first.id}/comments`)).body.comments,[canonicalNote.body.comment]);
    assert.deepEqual((await f.get(`/api/models/${second.id}/comments`)).body.comments,[]);
    assert.equal((await f.get(`/api/models/${originalId}/comments`)).body.comments[0].text,'Fixture original dynamic comment');
    assert.equal((await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body.model.id,originalId);
    assert.equal(storedRows(f.dataDir,'SELECT model_id FROM comments WHERE id = ?',`fixture-ambiguous-legacy-${matchBy}`)[0].model_id,originalId);
  });
});

test('shared legacy name hashes for different exact SKUs remain ambiguous and cannot merge their comments', async t=>{
  const sharedName = 'Fixture shared manufacturer model name';
  const legacyId = legacyModelId('hp',sharedName);
  let sku = 'FXSPLIT1';
  const f = await fixture(t,{resolver:async()=>({device:{displayName:sharedName,modelCode:sharedName,manufacturerSku:sku},warranty:{status:'unknown',endDate:null,coverages:[]}})});
  await f.setModels([
    {id:'fixture-split-a',brandId:'hp',displayName:'Fixture SKU one',modelCode:'SKU-ONE',manufacturerSku:'FXSPLIT1'},
    {id:'fixture-split-b',brandId:'hp',displayName:'Fixture SKU two',modelCode:'SKU-TWO',manufacturerSku:'FXSPLIT2'},
  ]);
  seedLegacyComment(f.dataDir,'fixture-unknown-shared-legacy',legacyId,'Fixture legacy comment with an ambiguous generic name');
  assert.equal((await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'hp'})).body.model.id,'fixture-split-a');
  const firstNote = await f.post('/api/models/fixture-split-a/comments',{text:'Fixture SKU one note'});
  sku = 'FXSPLIT2';
  assert.equal((await f.post('/api/identify',{serialNumber:registeredSerial,brandId:'hp'})).body.model.id,'fixture-split-b');
  const secondNote = await f.post('/api/models/fixture-split-b/comments',{text:'Fixture SKU two note'});
  assert.deepEqual((await f.get('/api/models/fixture-split-a/comments')).body.comments,[firstNote.body.comment]);
  assert.deepEqual((await f.get('/api/models/fixture-split-b/comments')).body.comments,[secondNote.body.comment]);
  assert.equal(storedRows(f.dataDir,'SELECT model_id FROM comments WHERE id = ?','fixture-unknown-shared-legacy')[0].model_id,legacyId);
  assert.equal((await f.get(`/api/models/${legacyId}`)).status,404,'An unresolved shared hash must not pick one SKU');
});

test('similar display names alone never promote an OEM record into catalog repair data', async t=>{
  const identity = {displayName:'Fixture same marketing name',modelCode:'FMTARGET0001',machineType:null};
  const f = await fixture(t,{resolver:async()=>({device:identity,warranty:{status:'unknown',endDate:null,coverages:[]}})});
  await f.setModels([]);
  const first = (await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body;
  await f.setModels([{id:'fixture-similar-name-only',brandId:'lenovo',displayName:identity.displayName,modelCode:'FMTARGET0002',cpuTim:'Fixture unrelated material'}]);
  await f.reopen();
  const after = (await f.get(`/api/models/${first.model.id}`)).body.model;
  assert.equal(after.id,first.model.id);
  assert.equal(after.cpuTim,null);
});

test('legacy comment schema gains nullable timestamps without changing existing content or nickname', async t=>{
  const f = await fixture(t,{beforeStart:async({dataDir})=>{
    const database = new DatabaseSync(path.join(dataDir,'comments.sqlite'));
    try {
      database.exec('CREATE TABLE comments(id TEXT PRIMARY KEY,model_id TEXT NOT NULL,text TEXT NOT NULL,nickname TEXT NOT NULL,created_at TEXT NOT NULL)');
      database.prepare('INSERT INTO comments VALUES(?,?,?,?,?)').run('fixture-before-migration',modelA,'Fixture untouched legacy text','原有昵称','2024-02-03T04:05:06Z');
    } finally { database.close(); }
  }});
  const comments = (await f.get(`/api/models/${modelA}/comments`)).body.comments;
  assert.equal(comments.length,1);
  assert.deepEqual(comments[0],{id:'fixture-before-migration',text:'Fixture untouched legacy text',nickname:'原有昵称',
    createdAt:'2024-02-03T04:05:06Z',updatedAt:null,deletedAt:null});
  assert.equal(storedRows(f.dataDir,'SELECT COUNT(*) AS total FROM comment_revisions')[0].total,0);
  await f.reopen();
  assert.deepEqual((await f.get(`/api/models/${modelA}/comments`)).body.comments,comments);
});

test('any visitor can edit, soft-delete and restore comments with prior versions retained and no author credentials', async t=>{
  const f = await fixture(t);
  const route = `/api/models/${modelA}/comments`;
  const original = (await f.post(route,{text:'Fixture original comment',nickname:'原访客'})).body.comment;
  const endpoint = `${route}/${original.id}`;
  assert.equal(original.updatedAt,null);
  assert.equal(original.deletedAt,null);
  const edited = await f.post(`${endpoint}/edit`,{text:'Fixture revised by another visitor',nickname:'另一位访客'});
  assert.equal(edited.status,200);
  assert.equal(edited.body.comment.nickname,'另一位访客');
  assert.equal(edited.body.comment.text,'Fixture revised by another visitor');
  assert.equal(edited.body.comment.createdAt,original.createdAt);
  assert.ok(Number.isFinite(Date.parse(edited.body.comment.updatedAt)));
  const deleted = await f.post(`${endpoint}/delete`,{});
  assert.equal(deleted.status,200);
  assert.equal(deleted.body.deleted,true);
  assert.ok(Number.isFinite(Date.parse(deleted.body.comment.deletedAt)));
  assert.deepEqual((await f.get(route)).body.comments,[]);
  assert.equal((await f.post(`${endpoint}/edit`,{text:'Cannot edit while deleted'})).status,404);
  const repeatedDelete = await f.post(`${endpoint}/delete`,{});
  assert.equal(repeatedDelete.body.comment.deletedAt,deleted.body.comment.deletedAt);
  await f.reopen();
  assert.deepEqual((await f.get(route)).body.comments,[]);
  const restored = await f.post(`${endpoint}/restore`,{});
  assert.equal(restored.status,200);
  assert.equal(restored.body.comment.deletedAt,null);
  assert.equal(restored.body.comment.text,edited.body.comment.text);
  assert.equal(restored.body.comment.nickname,edited.body.comment.nickname);
  assert.deepEqual((await f.get(route)).body.comments,[restored.body.comment]);
  assert.equal((await f.post(`${endpoint}/restore`,{})).body.comment.updatedAt,restored.body.comment.updatedAt);
  const revisions = storedRows(f.dataDir,'SELECT action,text,nickname,created_at,deleted_at FROM comment_revisions WHERE comment_id = ? ORDER BY rowid',original.id);
  assert.deepEqual(revisions.map(row=>row.action),['edit','delete','restore']);
  assert.equal(revisions[0].text,original.text);
  assert.equal(revisions[0].nickname,original.nickname);
  assert.equal(revisions[0].created_at,original.createdAt);
  assert.equal(revisions[1].deleted_at,null);
  assert.equal(revisions[2].deleted_at,deleted.body.comment.deletedAt);
  assert.equal(storedRows(f.dataDir,'SELECT COUNT(*) AS total FROM comments WHERE id = ?',original.id)[0].total,1);
});

test('comment mutations work across canonical and legacy aliases but never through another model', async t=>{
  const identity = {displayName:'Fixture comment alias device',modelCode:'FMCUD00001',manufacturerSku:'FXCRUD1',machineType:'FMC1'};
  const canonical = 'fixture-comment-canonical';
  const oldId = legacyModelId('lenovo',identity.modelCode);
  const skuId = legacyModelId('lenovo',identity.manufacturerSku);
  const commentId = 'fixture-legacy-mutable-comment';
  const f = await fixture(t,{resolver:async()=>({device:identity,warranty:{status:'unknown',endDate:null,coverages:[]}})});
  await f.setModels([{id:canonical,brandId:'lenovo',displayName:'Fixture canonical device',modelCode:'FMC-PLATFORM',manufacturerSku:'FXCRUD1'},
    {id:'fixture-wrong-comment-model',brandId:'lenovo',displayName:'Fixture unrelated device',modelCode:'UNRELATED'}]);
  seedLegacyComment(f.dataDir,commentId,oldId,'Fixture legacy text to edit');
  await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'});
  for (const action of ['edit','delete','restore']) {
    const body = action === 'edit' ? {text:'Wrong-model edit'} : {};
    assert.equal((await f.post(`/api/models/fixture-wrong-comment-model/comments/${commentId}/${action}`,body)).status,404);
  }
  const edit = await f.post(`/api/models/${skuId}/comments/${commentId}/edit`,{text:'Fixture edited through SKU alias',nickname:'跨入口访客'});
  assert.equal(edit.status,200);
  assert.equal((await f.get(`/api/models/${canonical}/comments`)).body.comments[0].text,'Fixture edited through SKU alias');
  assert.equal((await f.post(`/api/models/${canonical}/comments/${commentId}/delete`,{})).status,200);
  for (const id of [canonical,oldId,skuId]) assert.deepEqual((await f.get(`/api/models/${id}/comments`)).body.comments,[]);
  assert.equal((await f.post(`/api/models/${oldId}/comments/${commentId}/restore`,{})).status,200);
  for (const id of [canonical,oldId,skuId]) assert.equal((await f.get(`/api/models/${id}/comments`)).body.comments[0].nickname,'跨入口访客');
  assert.equal(storedRows(f.dataDir,'SELECT model_id FROM comments WHERE id = ?',commentId)[0].model_id,oldId,'Editing must not rewrite the legacy association row');
});

test('comment nickname validation defaults explicit blanks, preserves omitted edit nicknames and enforces text limits', async t=>{
  const f = await fixture(t);
  const route = `/api/models/${modelA}/comments`;
  const nickname = '名'.repeat(30);
  const original = (await f.post(route,{text:'Fixture text',nickname})).body.comment;
  const endpoint = `${route}/${original.id}/edit`;
  assert.equal((await f.post(endpoint,{text:'Fixture text-only edit'})).body.comment.nickname,nickname);
  for (const body of [{text:' '},{text:'字'.repeat(1001)},{text:'Fixture text',nickname:'名'.repeat(31)},
    {text:'Fixture text',nickname:{}},{text:'Fixture text',image:'data:image/png;base64,AAAA'}]) {
    assert.equal((await f.post(endpoint,body)).status,400);
  }
  const blank = await f.post(endpoint,{text:'Fixture blank nickname',nickname:' \t\n '});
  assert.equal(blank.body.comment.nickname,'访客');
  assert.equal((await f.post(route,{text:'Fixture blank create nickname',nickname:'   '})).body.comment.nickname,'访客');
  assert.equal((await f.post(route,{text:'Fixture too-long create nickname',nickname:'名'.repeat(31)})).status,400);
  assert.equal(storedRows(f.dataDir,'SELECT COUNT(*) AS total FROM comment_revisions WHERE comment_id = ?',original.id)[0].total,2,'Rejected edits must not create revisions');
});

test('comment edit/delete/restore require same-origin JSON and reject unknown actions or missing comments', async t=>{
  const f = await fixture(t);
  const route = `/api/models/${modelA}/comments`;
  const original = (await f.post(route,{text:'Fixture guarded comment',nickname:'Fixture visitor'})).body.comment;
  for (const action of ['edit','delete','restore']) {
    const endpoint = `${route}/${original.id}/${action}`;
    const body = action === 'edit' ? {text:'Fixture edited text'} : {};
    assert.equal((await f.post(endpoint,body,'https://not-the-app.example')).status,403);
    assert.equal((await f.post(endpoint,body,allowedOrigin,{'Content-Type':'text/plain'})).status,415);
    assert.equal((await f.get(endpoint)).status,405);
    assert.equal((await f.post(`${route}/fixture-no-such-comment/${action}`,body)).status,404);
  }
  assert.equal((await f.post(`${route}/${original.id}/delete`,{token:'Not needed'})).status,400);
  assert.equal((await f.post(`${route}/${original.id}/restore`,{text:'Not allowed'})).status,400);
  assert.equal((await f.post(`${route}/${original.id}/erase`,{})).status,404);
  assert.deepEqual((await f.get(route)).body.comments,[original]);
  assert.equal(storedRows(f.dataDir,'SELECT COUNT(*) AS total FROM comment_revisions')[0].total,0);
});

test('comment mutations share a rate limit while preserving the last accepted edit', async t=>{
  const f = await fixture(t);
  const route = `/api/models/${modelA}/comments`;
  const original = (await f.post(route,{text:'Fixture rate-limited comment'})).body.comment;
  for (let number=1;number<=20;number++) assert.equal((await f.post(`${route}/${original.id}/edit`,{text:`Fixture revision ${number}`})).status,200);
  assert.equal((await f.post(`${route}/${original.id}/delete`,{})).status,429);
  assert.equal((await f.post(`${route}/${original.id}/restore`,{})).status,429);
  assert.equal((await f.get(route)).body.comments[0].text,'Fixture revision 20');
  assert.equal(storedRows(f.dataDir,'SELECT COUNT(*) AS total FROM comment_revisions WHERE comment_id = ?',original.id)[0].total,20);
});

const repairIdentity = {displayName:'Fixture repair notebook',modelCode:'FXMT00001',machineType:'FXMT',manufacturerSku:null};
const repairWarranty = {status:'expired',startDate:'2021-01-01',endDate:'2023-01-01',coverages:[]};
function repairResult(fields = {}) {
  return {status:'enriched',fields:{cpuTim:'Fixture PTM 相变材料（官方维修参考；未逐芯确认原厂）',
    gpuTim:'Fixture PTM 相变材料（官方维修参考；未逐芯确认原厂）',...fields},sources:[{
    title:'Fixture official repair matrix',url:'https://seservice.lenovo.com/static_file/tape/tape.html',
    scope:'Exact fixture machine type FXMT; combined CPU/GPU repair recommendation, not factory certification.',
    evidenceLevel:'official_repair_reference'
  }]};
}

const localSpecificationFields = {
  memorySlotsTotal:2,memoryType:'Fixture DDR5 SO-DIMM',
  ssdSlotsTotal:2,ssdType:'Fixture M.2 2280 PCIe 4.0 x4'
};
function officialSpecificationResources() {
  return [
    {title:'Fixture official maintenance manual',url:'https://download.lenovo.com/consumer/mobiles_pub/fixture_hmm.pdf',kind:'manual',scope:'Exact fixture platform maintenance manual.'},
    {title:'Fixture official product specification',url:'https://psref.lenovo.com/syspool/Sys/PDF/Fixture/Fixture/Fixture_Spec.PDF',kind:'specification',scope:'Exact fixture platform specification.'}
  ];
}
function specificationResult(fields = {}, resources = officialSpecificationResources()) {
  return {status:'enriched',fields:{...localSpecificationFields,...fields},resources,sources:[{
    title:'Fixture official specification evidence',url:'https://psref.lenovo.com/syspool/Sys/PDF/Fixture/Fixture/Fixture_Spec.PDF',
    scope:'Exact fixture platform; explicit removable memory slots and storage connector count, sizes and PCIe interface.',
    evidenceLevel:'official_specification'
  }]};
}

const fixtureGuideUrl='https://www.ifixit.com/Guide/Fixture+Notebook+Fan+Replacement/919191';
function communityGuideResult(url=fixtureGuideUrl) {
  const scope='Exact fixture platform guide. iFixit; author Fixture Contributor; CC BY-NC-SA 3.0. No guide steps or photos copied.';
  return {status:'enriched',fields:{},resources:[{title:'iFixit：Fixture fan replacement',url,kind:'guide',scope}],
    sources:[{title:'iFixit fixture guide',url,scope,evidenceLevel:'community_guide'}]};
}

test('community guide links persist with attribution but cannot authorize hardware or thermal facts or replace official documentation',async t=>{
  const requests=[];
  const f=await fixture(t,{resolver:async()=>({device:repairIdentity}),enricher:async input=>{
    requests.push(input);assertNoSerial(input);
    return {...communityGuideResult(),fields:{cpuTim:'Unverified paste（维修参考）',gpuTim:'Unverified GPU paste（维修用料）',
      gpuType:'integrated',memorySlotsTotal:16,ssdSlotsTotal:16,memoryType:'Unverified memory',ssdType:'Unverified SSD'}};
  }});
  await f.setModels([{id:modelC,brandId:'lenovo',displayName:'Fixture guide platform',modelCode:repairIdentity.modelCode,machineTypes:['FXMT']}]);
  const first=(await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body;
  for(const key of ['cpuTim','gpuTim','gpuType','memorySlotsTotal','ssdSlotsTotal','memoryType','ssdType'])assert.equal(first.model[key],null,key);
  assert.equal(first.model.resources.length,1);assert.equal(first.model.resources[0].kind,'guide');
  assert.equal(first.model.sources[0].evidenceLevel,'community_guide');assert.match(first.model.sources[0].scope,/Fixture Contributor.*CC BY-NC-SA/);
  assert.ok(requests[0].missing.includes('guide'));assertNoSerial(first);
  const row=storedRows(f.dataDir,'SELECT fields_json,sources_json,resources_json,retry_after FROM model_enrichments')[0];
  assert.equal(row.fields_json,'{}');assert.ok(row.retry_after);assert.equal(JSON.parse(row.resources_json)[0].url,fixtureGuideUrl);
  await f.reopen();
  const repeat=(await f.get(`/api/models/${modelC}`)).body;
  assert.deepEqual(repeat.model.resources,first.model.resources);assert.equal(requests.length,1);
  storedRows(f.dataDir,"UPDATE model_enrichments SET retry_after='2000-01-01T00:00:00Z'");
  await f.get(`/api/models/${modelC}`);assert.equal(requests.length,2);
  assert.ok(!requests[1].missing.includes('guide'));assert.ok(requests[1].missing.includes('manual'));assert.ok(requests[1].missing.includes('specification'));
});

test('community guide URLs require exact canonical guide paths and matching same-URL community evidence',async t=>{
  const unsafe=[
    'http://www.ifixit.com/Guide/Fixture/919191','https://www.ifixit.com:443/Guide/Fixture/919191',
    'https://www.ifixit.com:8443/Guide/Fixture/919191','https://reader@www.ifixit.com/Guide/Fixture/919191',
    'https://www.ifixit.com.evil.example/Guide/Fixture/919191','https://www.ifixit.com/Device/Fixture',
    'https://www.ifixit.com/Answers/View/919191','https://www.ifixit.com/api/2.0/guides/919191',
    'https://www.ifixit.com/Guide/Fixture/0','https://www.ifixit.com/Guide/Fixture/not-a-number',
    'https://www.ifixit.com/Guide/Fixture%2FOther/919191','https://www.ifixit.com/Guide/Fixture%5COther/919191',
    'https://www.ifixit.com/Guide/Fixture/919191?view=all','https://www.ifixit.com/Guide/Fixture/919191#step1',
    `https://www.ifixit.com/Guide/${unknownSerial}/919191`
  ];
  for(const [number,url] of unsafe.entries())await t.test('unsafe-'+number,async sub=>{
    const f=await fixture(sub,{resolver:async()=>({device:repairIdentity}),enricher:async()=>communityGuideResult(url)});
    const result=(await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body;
    assert.deepEqual(result.model.resources,[]);assert.deepEqual(result.model.sources,[]);assertNoSerial(result);
  });
  for(const url of [fixtureGuideUrl,fixtureGuideUrl.replace('www.ifixit.com','ifixit.com')])await t.test('valid-'+new URL(url).hostname,async sub=>{
    const f=await fixture(sub,{enricher:async()=>communityGuideResult(url)});
    assert.equal((await f.get(`/api/models/${modelC}`)).body.model.resources[0].url,url);
  });
  for(const kind of ['other-guide-url','manual-kind','factory-source','official-repair-source','official-specification-source'])await t.test(kind,async sub=>{
    const evidence=communityGuideResult();
    if(kind==='other-guide-url')evidence.resources[0].url=fixtureGuideUrl.replace('919191','929292');
    if(kind==='manual-kind')evidence.resources[0].kind='manual';
    if(kind==='factory-source')evidence.sources[0].evidenceLevel='factory';
    if(kind==='official-repair-source')evidence.sources[0].evidenceLevel='official_repair_reference';
    if(kind==='official-specification-source')evidence.sources[0].evidenceLevel='official_specification';
    evidence.fields.cpuTim='Unverified paste（维修参考）';
    const f=await fixture(sub,{enricher:async()=>evidence});
    const result=(await f.get(`/api/models/${modelC}`)).body.model;
    assert.deepEqual(result.resources,[]);assert.equal(result.cpuTim,null);
  });
});

test('background polling retains verified community guide links without device configuration or warranty changes',async t=>{
  let release;const gate=new Promise(resolve=>release=resolve);
  const f=await fixture(t,{enrichmentTimeoutMs:1000,enrichmentResponseWaitMs:5,
    resolver:async()=>({device:repairIdentity,warranty:repairWarranty}),enricher:async({onPartial})=>{
      onPartial(communityGuideResult());await gate;return communityGuideResult();
    }});
  await f.setModels([{id:modelC,brandId:'lenovo',displayName:'Fixture guide platform',modelCode:repairIdentity.modelCode}]);
  const first=(await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body;
  assert.equal(first.enrichment.pending,true);assert.equal(first.model.resources[0].url,fixtureGuideUrl);
  assert.equal(first.warranty.endDate,repairWarranty.endDate);
  const route=`/api/models/${modelC}/enrichment?key=${first.enrichment.key}`;
  const pending=(await f.get(route)).body;
  assert.equal(pending.model.resources[0].kind,'guide');assert.equal(pending.model.sources[0].evidenceLevel,'community_guide');
  release();await new Promise(resolve=>setImmediate(resolve));
  const complete=(await f.get(route)).body;
  assert.equal(complete.enrichment.pending,false);assert.equal(complete.model.resources[0].url,fixtureGuideUrl);
  assert.equal(complete.model.cpuTim,null);assert.equal(complete.model.gpuTim,null);
  assert.equal(complete.device,undefined);assert.equal(complete.warranty,undefined);assertNoSerial(complete);
});

test('integrated catalog models skip GPU material enrichment and reject returned GPU grease in cached projections', async t=>{
  const requests=[];
  const f=await fixture(t,{resolver:async()=>({device:repairIdentity}),enricher:async input=>{requests.push(input);return repairResult();}});
  await f.setModels([{id:modelC,brandId:'lenovo',displayName:'Fixture integrated platform',modelCode:repairIdentity.modelCode,gpuType:'integrated'}]);
  const identified=(await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body;
  assert.equal(identified.model.gpuType,'integrated');
  assert.equal(identified.model.gpuTim,'无');
  assert.ok(requests.length);
  assert.ok(requests.every(input=>!input.missing.includes('gpuTim')));
  const polled=(await f.get(`/api/models/${modelC}/enrichment?key=${identified.enrichment.key}`)).body;
  assert.equal(polled.model.gpuTim,'无');
  assert.equal(polled.model.gpuType,'integrated');
  await f.reopen();
  assert.equal((await f.get(`/api/models/${modelC}`)).body.model.gpuTim,'无');
});

test('complete local repair data skip enrichment while manufacturer warranty remains live', async t=>{
  let lookups=0,enrichments=0;
  const f=await fixture(t,{resolver:async()=>{lookups++;return {device:repairIdentity,warranty:repairWarranty};},
    enricher:async()=>{enrichments++;throw new Error('Must not request repair data');}});
  await f.setModels([{id:modelC,brandId:'lenovo',displayName:'Fixture local platform',modelCode:repairIdentity.modelCode,
    cpuTim:'Local verified CPU material',gpuTim:'Local verified GPU material',gpuType:'discrete',verificationStatus:'verified',
    ...localSpecificationFields,resources:[...officialSpecificationResources(),...communityGuideResult().resources]}]);
  for(let index=0;index<2;index++){
    const response=await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'});
    assert.equal(response.body.model.cpuTim,'Local verified CPU material');
    assert.equal(response.body.model.gpuTim,'Local verified GPU material');
    assert.equal(response.body.warranty.endDate,'2023-01-01');
  }
  assert.equal(lookups,2);assert.equal(enrichments,0);
  assert.equal(storedRows(f.dataDir,'SELECT COUNT(*) AS total FROM model_enrichments')[0].total,0);
});

test('missing materials fetch once and persist evidence across restart and model detail reads', async t=>{
  let enrichments=0,lookups=0;
  const requests=[];
  const f=await fixture(t,{resolver:async()=>{lookups++;return {device:repairIdentity,warranty:repairWarranty};},
    enricher:async request=>{requests.push(request);enrichments++;return repairResult();}});
  await f.setModels([{id:modelC,brandId:'lenovo',displayName:'Fixture exact platform',modelCode:repairIdentity.modelCode,cpuTim:null,gpuTim:null,gpuType:'discrete',
    ...localSpecificationFields,resources:[...officialSpecificationResources(),...communityGuideResult().resources]}]);
  const first=await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'});
  assert.equal(first.body.model.id,modelC);assert.match(first.body.model.cpuTim,/维修参考/);
  assert.equal(first.body.model.sources[0].evidenceLevel,'official_repair_reference');
  assert.equal(first.body.warranty.endDate,'2023-01-01');
  assert.deepEqual(Object.keys(requests[0]).sort(),['brandId','device','missing','model','onPartial','signal']);
  assert.equal(requests[0].device.modelCode,repairIdentity.modelCode);
  assert.equal(requests[0].device.manufacturerSku,null);assert.equal(requests[0].device.machineType,'FXMT');
  assert.equal(requests[0].model.id,modelC);
  assert.ok(requests[0].missing.includes('cpuTim'));assert.ok(requests[0].missing.includes('gpuTim'));
  assert.ok(!requests[0].missing.includes('memorySlotsTotal'));assert.ok(!requests[0].missing.includes('manual'));
  assert.ok(requests[0].signal instanceof AbortSignal);assertNoSerial(requests[0]);
  await f.post(`/api/models/${modelC}/comments`,{text:'Fixture retained comment',nickname:'Fixture visitor'});
  assert.equal((await f.get(`/api/models/${modelC}`)).body.model.cpuTim,first.body.model.cpuTim);
  const row=storedRows(f.dataDir,'SELECT status,provider_version,last_checked,retry_after FROM model_enrichments')[0];
  assert.equal(row.status,'enriched');assert.ok(row.provider_version);assert.ok(Number.isFinite(Date.parse(row.last_checked)));assert.equal(row.retry_after,null);
  await f.reopen();
  const repeat=await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'});
  assert.equal(repeat.body.model.cpuTim,first.body.model.cpuTim);assert.equal(repeat.body.model.sources[0].scope,first.body.model.sources[0].scope);
  assert.equal(enrichments,1);assert.equal(lookups,2);
  assert.equal((await f.get(`/api/models/${modelC}/comments`)).body.comments.length,1);
});

test('graphics classification enrichment accepts only strict enums backed by official specifications and persists them without factory configuration', async t=>{
  for (const {name,type,evidence,expected} of [
    {name:'official-integrated',type:'integrated',evidence:'official_specification',expected:'integrated'},
    {name:'official-discrete',type:'discrete',evidence:'official_specification',expected:'discrete'},
    {name:'invalid-enum',type:'hybrid',evidence:'official_specification',expected:null},
    {name:'factory-is-not-classification',type:'integrated',evidence:'factory',expected:null},
    {name:'repair-is-not-classification',type:'integrated',evidence:'official_repair_reference',expected:null},
  ]) await t.test(name,async sub=>{
    const requests=[];
    const f=await fixture(sub,{resolver:async()=>({device:repairIdentity}),enricher:async input=>{
      requests.push(input);
      const result=specificationResult({gpuType:type});
      result.sources[0].evidenceLevel=evidence;
      return result;
    }});
    const result=(await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body;
    assert.equal(result.model.gpuType,expected);
    assert.equal(result.model.gpuTim,expected==='integrated'?'无':null);
    assert.ok(requests[0].missing.includes('gpuType'),'Known GPU classification is an independent enrichment target');
    const fields=JSON.parse(storedRows(f.dataDir,'SELECT fields_json FROM model_enrichments')[0].fields_json);
    assert.equal(fields.gpuType,expected || undefined);
    assert.ok(!Object.hasOwn(fields,'configuration'));
    await f.reopen();
    const detail=(await f.get(`/api/models/${result.model.id}`)).body.model;
    assert.equal(detail.gpuType,expected);
    assertNoSerial(result);
  });
});

test('local explicit graphics classification wins conflicting official enrichment without guessing from thermal materials', async t=>{
  const f=await fixture(t,{resolver:async()=>({device:repairIdentity}),enricher:async()=>specificationResult({gpuType:'integrated'})});
  await f.setModels([{id:modelC,brandId:'lenovo',displayName:'Fixture explicit local discrete model',modelCode:repairIdentity.modelCode,
    gpuType:'discrete',gpuTim:'Fixture local verified GPU material'}]);
  const result=(await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body.model;
  assert.equal(result.gpuType,'discrete');
  assert.equal(result.gpuTim,'Fixture local verified GPU material');
  await f.reopen();
  assert.equal((await f.get(`/api/models/${modelC}`)).body.model.gpuType,'discrete');
});

test('enrichment fills only missing materials without overwriting existing local evidence', async t=>{
  let calls=0;
  const f=await fixture(t,{resolver:async()=>({device:repairIdentity,warranty:repairWarranty}),
    enricher:async()=>{calls++;return repairResult({gpuTim:'Different repair GPU material（官方维修参考）'});}});
  await f.setModels([{id:modelC,brandId:'lenovo',displayName:'Fixture partial platform',modelCode:repairIdentity.modelCode,
    cpuTim:null,gpuTim:'Existing verified GPU material',sources:[{title:'Factory evidence',url:'https://support.example/factory',evidenceLevel:'factory'}]}]);
  const response=await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'});
  assert.match(response.body.model.cpuTim,/维修参考/);assert.equal(response.body.model.gpuTim,'Existing verified GPU material');
  assert.equal(response.body.model.sources[0].evidenceLevel,'factory');assert.equal(response.body.model.sources[1].evidenceLevel,'official_repair_reference');
  await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'});assert.equal(calls,1);
});

test('negative repair results persist for a day and retry after expiry', async t=>{
  let calls=0;
  const f=await fixture(t,{resolver:async()=>({device:repairIdentity,warranty:repairWarranty}),
    enricher:async()=>{calls++;return {status:'not_found',fields:{},sources:[]};}});
  for(let index=0;index<2;index++)assert.equal((await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body.model.cpuTim,null);
  const row=storedRows(f.dataDir,'SELECT status,last_checked,retry_after FROM model_enrichments')[0];
  assert.equal(row.status,'not_found');assert.ok(Date.parse(row.retry_after)-Date.parse(row.last_checked)>=23*60*60*1000);
  await f.reopen();await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'});assert.equal(calls,1);
  storedRows(f.dataDir,"UPDATE model_enrichments SET retry_after='2000-01-01T00:00:00Z'");
  await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'});assert.equal(calls,2);
});

test('repair source failure and timeout preserve model and live warranty and can retry', async t=>{
  let calls=0,timedOutSignal;
  const f=await fixture(t,{resolver:async()=>({device:repairIdentity,warranty:repairWarranty}),enrichmentTimeoutMs:25,
    enricher:async({signal})=>{calls++;if(calls===1)throw new Error('Fixture unavailable');if(calls===2){timedOutSignal=signal;return new Promise(()=>{});}return repairResult();}});
  const query=()=>f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'});
  const failed=await query();assert.equal(failed.body.status,'matched');assert.equal(failed.body.warranty.endDate,'2023-01-01');assert.equal(failed.body.model.cpuTim,null);
  assert.equal(storedRows(f.dataDir,'SELECT status FROM model_enrichments')[0].status,'unavailable');
  await query();assert.equal(calls,1);
  storedRows(f.dataDir,"UPDATE model_enrichments SET retry_after='2000-01-01T00:00:00Z'");
  const started=Date.now(),timedOut=await query();assert.ok(Date.now()-started<1500);assert.equal(timedOutSignal.aborted,true);
  assert.equal(timedOut.body.status,'matched');assert.equal(timedOut.body.warranty.endDate,'2023-01-01');
  storedRows(f.dataDir,"UPDATE model_enrichments SET retry_after='2000-01-01T00:00:00Z'");
  assert.match((await query()).body.model.cpuTim,/维修参考/);assert.equal(calls,3);
});

test('concurrent exact identities share one enrichment request but each fetches live warranty', async t=>{
  let release,entered,calls=0,lookups=0;
  const started=new Promise(resolve=>{entered=resolve;}),pending=new Promise(resolve=>{release=resolve;});
  const f=await fixture(t,{resolver:async()=>{lookups++;return {device:repairIdentity,warranty:repairWarranty};},
    enricher:async()=>{calls++;entered();return pending;}});
  const first=f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'});await started;
  const second=f.post('/api/identify',{serialNumber:registeredSerial,brandId:'lenovo'});
  await new Promise(resolve=>setTimeout(resolve,20));release(repairResult());
  const responses=await Promise.all([first,second]);assert.equal(calls,1);assert.equal(lookups,2);
  for(const response of responses){assert.match(response.body.model.cpuTim,/维修参考/);assert.equal(response.body.warranty.endDate,'2023-01-01');}
  assert.equal(storedRows(f.dataDir,'SELECT COUNT(*) AS total FROM model_enrichments')[0].total,1);
});

test('SKU-specific enrichment cannot spread through a shared platform name or another SKU', async t=>{
  const identities=[{displayName:'Fixture shared OEM platform',modelCode:'Fixture shared OEM platform',manufacturerSku:'FIXSKU-A',machineType:'FXMT'},
    {displayName:'Fixture shared OEM platform',modelCode:'Fixture shared OEM platform',manufacturerSku:'FIXSKU-B',machineType:'FXMT'}];
  let selected=0,calls=0;
  const f=await fixture(t,{resolver:async()=>({device:identities[selected],warranty:repairWarranty}),
    enricher:async({device})=>{if(!device.manufacturerSku)return {status:'not_found',fields:{},resources:[],sources:[]};calls++;return repairResult({cpuTim:`${device.manufacturerSku} material（官方维修参考）`});}});
  await f.setModels([{id:modelC,brandId:'lenovo',displayName:'Fixture catalog shared platform',modelCode:identities[0].modelCode,machineTypes:['FXMT']}]);
  const first=await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'});assert.equal(first.body.model.id,modelC);assert.match(first.body.model.cpuTim,/FIXSKU-A/);
  assert.equal((await f.get(`/api/models/${modelC}`)).body.model.cpuTim,null,'Unscoped platform must not inherit one SKU cache');
  selected=1;
  const second=await f.post('/api/identify',{serialNumber:registeredSerial,brandId:'lenovo'});assert.equal(second.body.model.id,modelC);assert.match(second.body.model.cpuTim,/FIXSKU-B/);assert.equal(calls,2);
});

test('brands without matching official sources keep unknown fields and registered matches wait for explicit model detail enrichment', async t=>{
  const f=await fixture(t,{resolver:async()=>({device:{displayName:'Fixture unsupported brand',modelCode:'FIXTURE-OTHER'},warranty:repairWarranty}),enricher:undefined});
  const response=await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'asus'});assert.equal(response.body.status,'matched');assert.equal(response.body.model.cpuTim,null);
  assert.equal(storedRows(f.dataDir,'SELECT status FROM model_enrichments')[0].status,'not_found');
  let calls=0;const g=await fixture(t,{enricher:async()=>{calls++;return repairResult();}});await g.register();
  assert.equal((await g.post('/api/identify',{serialNumber:registeredSerial,brandId:'asus'})).body.matchMethod,'registered');
  assert.equal(calls,0);
  await g.get(`/api/models/${modelA}`);assert.equal(calls,1);
});

test('enrichment persists only public repair evidence and invalidates old provider versions', async t=>{
  let calls=0;
  const f=await fixture(t,{resolver:async()=>({device:repairIdentity,warranty:repairWarranty}),enrichmentVersion:'fixture-repair-v2',
    enricher:async request=>{calls++;assertNoSerial(request);return {...repairResult(),serialNumber:unknownSerial,warranty:{endDate:'2099-01-01'},
      configuration:{storage:'Fixture private per-device configuration'},fields:{cpuTim:`Unsafe ${unknownSerial}`,gpuTim:'Factory paste without factory source',ssdSlotsTotal:16},
      sources:[...repairResult().sources,{title:unknownSerial,url:`https://support.example/${unknownSerial}`,scope:'Unsafe source',evidenceLevel:'factory'}]};}});
  const first=await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'});assert.equal(first.body.model.cpuTim,null);assert.equal(first.body.model.gpuTim,null);assert.equal(first.body.model.ssdSlotsTotal,null);assertNoSerial(first.body);
  storedRows(f.dataDir,"UPDATE model_enrichments SET provider_version='fixture-repair-v1'");await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'});assert.equal(calls,2);
  const row=storedRows(f.dataDir,'SELECT fields_json,sources_json,provider_version FROM model_enrichments')[0];assert.equal(row.fields_json,'{}');assert.equal(row.sources_json,'[]');assert.equal(row.provider_version,'fixture-repair-v2');
  await f.stop();for(const file of await readdir(f.dataDir)){
    const contents=(await readFile(path.join(f.dataDir,file))).toString('utf8').toUpperCase();assert.ok(!contents.includes(unknownSerial));assert.ok(!contents.includes('FIXTURE PRIVATE PER-DEVICE CONFIGURATION'));assert.ok(!contents.includes('2099-01-01'));
  }
});

test('zero removable memory and SSD slot counts from official specifications persist across restart', async t=>{
  let calls=0;
  const f=await fixture(t,{resolver:async()=>({device:repairIdentity,warranty:repairWarranty}),
    enricher:async()=>{calls++;return specificationResult({memorySlotsTotal:0,memoryType:'Fixture soldered LPDDR5X; no memory slots',
      ssdSlotsTotal:0,ssdType:'Fixture soldered storage; no removable SSD connectors'});}});
  await f.setModels([{id:modelC,brandId:'lenovo',displayName:'Fixture soldered platform',modelCode:repairIdentity.modelCode,
    machineTypes:['FXMT'],cpuTim:'Fixture local CPU material',gpuTim:'Fixture local GPU material'}]);
  const query=()=>f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'});
  const first=await query();
  assert.equal(first.body.model.memorySlotsTotal,0);assert.equal(first.body.model.ssdSlotsTotal,0);
  assert.match(first.body.model.memoryType,/soldered/);assert.match(first.body.model.ssdType,/no removable/);
  assert.equal(first.body.warranty.endDate,repairWarranty.endDate);
  const row=storedRows(f.dataDir,'SELECT fields_json,resources_json FROM model_enrichments')[0];
  assert.equal(JSON.parse(row.fields_json).memorySlotsTotal,0);assert.equal(JSON.parse(row.fields_json).ssdSlotsTotal,0);
  assert.equal(JSON.parse(row.resources_json).length,2);
  await f.reopen();
  const repeat=await query();
  assert.equal(repeat.body.model.memorySlotsTotal,0);assert.equal(repeat.body.model.ssdSlotsTotal,0);
  assert.deepEqual(repeat.body.model.resources,first.body.model.resources);
  assert.equal(calls,1);assertNoSerial(repeat.body);
});

test('official specification enrichment preserves local zero counts, text, resource titles and evidence', async t=>{
  let calls=0;
  const localManual=officialSpecificationResources()[0];
  const localSource={title:'Fixture reviewed local evidence',url:'https://download.lenovo.com/consumer/mobiles_pub/fixture_local_evidence.pdf',
    scope:'Existing reviewed fixture evidence.',evidenceLevel:'official_specification'};
  const f=await fixture(t,{resolver:async()=>({device:repairIdentity,warranty:repairWarranty}),
    enricher:async()=>{calls++;return specificationResult({memorySlotsTotal:2,memoryType:'Changed fixture memory type',
      ssdSlotsTotal:4,ssdType:'Changed fixture SSD type'},[
        {...localManual,title:'Replacement fixture manual title'},officialSpecificationResources()[1]
      ]);}});
  const localFields={memorySlotsTotal:0,memoryType:'Fixture local soldered memory',ssdSlotsTotal:2,ssdType:'Fixture local SSD specification'};
  await f.setModels([{id:modelC,brandId:'lenovo',displayName:'Fixture reviewed local platform',modelCode:repairIdentity.modelCode,
    cpuTim:'Fixture local CPU material',gpuTim:'Fixture local GPU material',...localFields,resources:[localManual],sources:[localSource]}]);
  const response=await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'});
  for(const [key,value] of Object.entries(localFields))assert.equal(response.body.model[key],value);
  assert.equal(response.body.model.resources.filter(resource=>resource.url===localManual.url).length,1);
  assert.equal(response.body.model.resources.find(resource=>resource.url===localManual.url).title,localManual.title);
  assert.equal(response.body.model.sources[0].title,localSource.title);
  assert.equal(response.body.model.sources[0].scope,localSource.scope);
  await f.reopen();
  const repeat=await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'});
  for(const [key,value] of Object.entries(localFields))assert.equal(repeat.body.model[key],value);
  assert.equal(calls,1);
});

test('resource-only model GET enrichment is persisted and an official manuals directory satisfies manual coverage', async t=>{
  let calls=0;
  const directory={title:'Fixture official manuals page',url:'https://pcsupport.lenovo.com/us/en/products/laptops-and-netbooks/fixture/fxmt/document-userguide',
    kind:'manuals',scope:'Official manuals directory for the exact fixture platform.'};
  const resources=[directory,officialSpecificationResources()[1]];
  const f=await fixture(t,{enricher:async()=>{calls++;return {...specificationResult({},resources),fields:{}};}});
  await f.setModels([{id:modelC,brandId:'lenovo',displayName:'Fixture resources-only platform',modelCode:repairIdentity.modelCode,
    machineTypes:['FXMT'],cpuTim:'Fixture local CPU material',gpuTim:'Fixture local GPU material',...localSpecificationFields}]);
  const first=await f.get(`/api/models/${modelC}`);
  assert.equal(first.status,200);assert.equal(first.body.model.resources.length,2);
  assert.ok(first.body.model.resources.some(resource=>resource.kind==='manuals'&&resource.url===directory.url));
  const row=storedRows(f.dataDir,'SELECT status,fields_json,resources_json FROM model_enrichments')[0];
  assert.equal(row.status,'enriched');assert.equal(row.fields_json,'{}');assert.equal(JSON.parse(row.resources_json).length,2);
  await f.get(`/api/models/${modelC}`);assert.equal(calls,1);
  await f.reopen();
  const repeat=await f.get(`/api/models/${modelC}`);
  assert.deepEqual(repeat.body.model.resources,first.body.model.resources);assert.equal(calls,1);
});

test('partial resource discovery is retained while absent specification fields retry after the negative-cache interval', async t=>{
  let calls=0;
  const resources=officialSpecificationResources();
  const f=await fixture(t,{enricher:async()=>{calls++;return calls===1?{...specificationResult({},resources),fields:{}}:specificationResult();}});
  await f.setModels([{id:modelC,brandId:'lenovo',displayName:'Fixture partially available platform',modelCode:repairIdentity.modelCode,
    machineTypes:['FXMT'],cpuTim:'Fixture local CPU material',gpuTim:'Fixture local GPU material'}]);
  const first=await f.get(`/api/models/${modelC}`);
  assert.equal(first.body.model.memorySlotsTotal,null);assert.equal(first.body.model.resources.length,2);
  const row=storedRows(f.dataDir,'SELECT status,last_checked,retry_after,resources_json FROM model_enrichments')[0];
  assert.equal(row.status,'enriched');assert.ok(Date.parse(row.retry_after)-Date.parse(row.last_checked)>=23*60*60*1000);
  await f.reopen();
  await f.get(`/api/models/${modelC}`);assert.equal(calls,1);
  storedRows(f.dataDir,"UPDATE model_enrichments SET retry_after='2000-01-01T00:00:00Z'");
  const repeat=await f.get(`/api/models/${modelC}`);
  assert.equal(calls,2);assert.equal(repeat.body.model.memorySlotsTotal,2);assert.equal(repeat.body.model.ssdSlotsTotal,2);
  assert.equal(repeat.body.model.resources.length,2,'Repeated resources must be deduplicated');
});

test('adding resource persistence migrates an existing thermal cache table without changing legacy evidence', async t=>{
  const fields=JSON.stringify({cpuTim:'Fixture original stored CPU material（官方维修参考）'});
  const sources=JSON.stringify(repairResult().sources);
  const f=await fixture(t,{beforeStart:async({dataDir})=>{
    const database=new DatabaseSync(path.join(dataDir,'comments.sqlite'));
    try {
      database.exec(`CREATE TABLE model_enrichments (
        cache_key TEXT PRIMARY KEY,brand_id TEXT NOT NULL,model_code TEXT NOT NULL,
        manufacturer_sku TEXT,machine_type TEXT,canonical_id TEXT NOT NULL,
        status TEXT NOT NULL,fields_json TEXT NOT NULL,sources_json TEXT NOT NULL,
        provider_version TEXT NOT NULL,last_checked TEXT NOT NULL,retry_after TEXT)`);
      database.prepare('INSERT INTO model_enrichments VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(
        'fixture-legacy-enrichment-key','lenovo','FXMT00001',null,'FXMT',modelC,'enriched',fields,sources,
        'fixture-legacy-enrichment-v1','2024-03-04T05:06:07Z',null);
    } finally { database.close(); }
  }});
  assert.ok(storedRows(f.dataDir,'PRAGMA table_info(model_enrichments)').some(column=>column.name==='resources_json'));
  const row=storedRows(f.dataDir,'SELECT * FROM model_enrichments WHERE cache_key=?','fixture-legacy-enrichment-key')[0];
  assert.equal(row.fields_json,fields);assert.equal(row.sources_json,sources);assert.equal(row.resources_json,'[]');
  assert.equal(row.last_checked,'2024-03-04T05:06:07Z');assert.equal(row.provider_version,'fixture-legacy-enrichment-v1');
});

test('known local CPU and GPU materials do not prevent missing specifications and official links from being filled', async t=>{
  const requests=[];
  const f=await fixture(t,{resolver:async()=>({device:repairIdentity,warranty:repairWarranty}),
    enricher:async request=>{requests.push(request);return specificationResult();}});
  await f.setModels([{id:modelC,brandId:'lenovo',displayName:'Fixture known thermal platform',modelCode:repairIdentity.modelCode,
    cpuTim:'Fixture already verified CPU material',gpuTim:'Fixture already verified GPU material'}]);
  const response=await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'});
  assert.equal(requests.length,1);
  for(const name of ['memorySlotsTotal','memoryType','ssdSlotsTotal','ssdType','manual','specification'])assert.ok(requests[0].missing.includes(name));
  assert.ok(!requests[0].missing.includes('cpuTim'));assert.ok(!requests[0].missing.includes('gpuTim'));
  assert.equal(response.body.model.cpuTim,'Fixture already verified CPU material');
  assert.equal(response.body.model.gpuTim,'Fixture already verified GPU material');
  for(const [key,value] of Object.entries(localSpecificationFields))assert.equal(response.body.model[key],value);
  assert.equal(response.body.model.resources.length,2);
});

test('only explicit model-detail GETs discover public model data; list and comment requests do not enrich or call the serial resolver', async t=>{
  const requests=[];let lookups=0;
  const productUrl='https://psref.lenovo.com/product/Fixture_Public_Platform';
  const f=await fixture(t,{resolver:async()=>{lookups++;throw Error('Model details must not perform serial identification');},
    enricher:async request=>{requests.push(request);return {...specificationResult(),fields:{...specificationResult().fields,...repairResult().fields},
      sources:[...specificationResult().sources,...repairResult().sources]};}});
  await f.setModels([{id:modelC,brandId:'lenovo',displayName:'Fixture public platform',modelCode:'Fixture_Public_Platform',machineTypes:['FXMT'],
    sources:[{title:'Fixture public platform source',url:productUrl,scope:'Exact fixture platform page.'}]}]);
  await f.get('/api/models?brandId=lenovo');await f.get('/api/models?brandId=lenovo&q=Fixture');
  await f.get(`/api/models/${modelC}/comments`);
  const note=await f.post(`/api/models/${modelC}/comments`,{text:'Fixture independent model note'});
  assert.equal(note.status,201);assert.equal(requests.length,0);assert.equal(lookups,0);
  const detail=await f.get(`/api/models/${modelC}`);
  assert.equal(detail.status,200);assert.equal(requests.length,1);assert.equal(lookups,0);
  assert.equal(requests[0].device.modelCode,'Fixture_Public_Platform');
  assert.equal(requests[0].model.id,modelC);assert.equal(requests[0].model.sources[0].url,productUrl);
  assert.ok(!('serialNumber' in requests[0]));assert.ok(!('serialNumber' in requests[0].device));
  assert.ok(requests[0].signal instanceof AbortSignal);assertNoSerial(requests[0]);
  assert.equal(detail.body.model.memorySlotsTotal,2);assert.equal(detail.body.model.resources.length,2);
  await f.get(`/api/models/${modelC}/comments`);assert.equal(requests.length,1);
});

test('specification enrichment rejects unsafe resource hosts and serial-bearing evidence before storage', async t=>{
  const safeManual=officialSpecificationResources()[0];
  const f=await fixture(t,{resolver:async()=>({device:repairIdentity,warranty:repairWarranty}),
    enricher:async()=>({...specificationResult({memoryType:`Unsafe ${unknownSerial}`}),resources:[
      safeManual,
      {title:'Fixture unsafe external manual',url:'https://not-an-oem.example/fixture.pdf',kind:'manual',scope:'Untrusted host.'},
      {title:'Fixture unsafe local manual',url:'https://127.0.0.1/fixture.pdf',kind:'manual',scope:'Local host.'},
      {title:'Fixture serial-bearing manual',url:`https://download.lenovo.com/consumer/mobiles_pub/${encodeURIComponent(unknownSerial)}.pdf`,kind:'manual',scope:'Forbidden serial-bearing path.'}
    ]})});
  const response=await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'});
  assert.equal(response.body.model.memoryType,null);assert.equal(response.body.model.memorySlotsTotal,2);
  assert.deepEqual(response.body.model.resources.map(resource=>resource.url),[safeManual.url]);assertNoSerial(response.body);
  const row=storedRows(f.dataDir,'SELECT fields_json,sources_json,resources_json FROM model_enrichments')[0];
  const serialized=JSON.stringify(row).toUpperCase();
  assert.ok(!serialized.includes(unknownSerial));assert.ok(!serialized.includes('NOT-AN-OEM.EXAMPLE'));assert.ok(!serialized.includes('127.0.0.1'));
});

test('a slow specification provider cannot discard completed material enrichment when the shared deadline expires', async t=>{
  let calls=0,requestSignal;
  const f=await fixture(t,{resolver:async()=>({device:repairIdentity,warranty:repairWarranty}),enrichmentTimeoutMs:25,
    enricher:async({signal,onPartial})=>{calls++;requestSignal=signal;onPartial(repairResult());return new Promise(()=>{});}});
  const response=await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'});
  assert.equal(response.body.status,'matched');assert.equal(response.body.warranty.endDate,repairWarranty.endDate);
  assert.match(response.body.model.cpuTim,/维修参考/);assert.match(response.body.model.gpuTim,/维修参考/);
  assert.equal(response.body.model.memorySlotsTotal,null);assert.equal(requestSignal.aborted,true);
  const row=storedRows(f.dataDir,'SELECT status,fields_json,last_checked,retry_after FROM model_enrichments')[0];
  assert.equal(row.status,'enriched');assert.match(JSON.parse(row.fields_json).cpuTim,/维修参考/);
  const retryDelay=Date.parse(row.retry_after)-Date.parse(row.last_checked);
  assert.ok(retryDelay>0&&retryDelay<=65000,'A partial network timeout must use the short failure retry interval');
  await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'});assert.equal(calls,1);
});

function platformBridgeResult(key, fields = {}) {
  const url=`https://psref.lenovo.com/syspool/Sys/PDF/Fixture/${key}/${key}_Spec.PDF`;
  return {status:'enriched',fields:{...localSpecificationFields,...fields},
    sources:[{title:'Fixture verified platform specification',url,scope:'Exact official product resolver, PSREF platform and document body agree.',evidenceLevel:'official_specification'}],
    resources:[{title:'Fixture verified specification',url,kind:'specification',scope:'Exact fixture platform body verified.'},
      {title:'Fixture official platform page',url:`https://psref.lenovo.com/product/${key}`,kind:'product',scope:'Exact fixture PSREF platform.'}]};
}

test('only agreed official platform graphics classifications can be shared with the generic catalog model', async t=>{
  for (const types of [['integrated','integrated'],['integrated','discrete']]) await t.test(types.join('-'),async sub=>{
    const key='Fixture_Graphics_Platform';
    const identities=[{displayName:'Fixture graphics device alpha',modelCode:'FXGA000AAA',machineType:'FXGA'},
      {displayName:'Fixture graphics device beta',modelCode:'FXGB000AAA',machineType:'FXGB'}];
    let selected=0;
    const f=await fixture(sub,{resolver:async()=>({device:identities[selected]}),enricher:async({device})=>{
      if (!device.machineType) return {status:'not_found'};
      const index=identities.findIndex(item=>item.machineType===device.machineType);
      return platformBridgeResult(key,{gpuType:types[index]});
    }});
    await f.setModels([{id:modelC,brandId:'lenovo',displayName:'Fixture generic graphics platform',modelCode:key,manufacturerProductKey:key}]);
    await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'});
    selected=1;
    await f.post('/api/identify',{serialNumber:registeredSerial,brandId:'lenovo'});
    const detail=(await f.get(`/api/models/${modelC}`)).body.model;
    assert.equal(detail.gpuType,types[0]===types[1]?'integrated':null);
    assert.equal(detail.gpuTim,types[0]===types[1]?'无':null);
  });
});

test('verified official platform evidence joins arbitrary MTs to local catalog records immediately with local fields winning', async t=>{
  for (const [type,key] of [['FX31','Fixture_Family_Alpha'],['FX42','Fixture_Family_Beta'],['FX53','Fixture_Family_Gamma']]) await t.test(type,async sub=>{
    const identity={displayName:`Fixture OEM sales name ${type}`,modelCode:type==='FX31'?type:`${type}000AAA`,machineType:type};
    const canonical=`fixture-platform-${type.toLowerCase()}`;
    let calls=0;
    const f=await fixture(sub,{resolver:async()=>({device:identity,warranty:repairWarranty}),enricher:async()=>{calls++;return platformBridgeResult(key);}});
    await f.setModels([{id:canonical,brandId:'lenovo',displayName:`Fixture local family ${type}`,modelCode:key,manufacturerProductKey:key,
      cpuTim:'Fixture local verified CPU material',memorySlotsTotal:0}]);
    const oldId=legacyModelId('lenovo',identity.modelCode);
    seedLegacyComment(f.dataDir,'fixture-before-platform-bridge',oldId,'Fixture comment before automatic association');
    const first=(await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body;
    assert.equal(first.model.id,canonical);
    assert.equal(first.device.displayName,identity.displayName);
    assert.equal(first.model.cpuTim,'Fixture local verified CPU material');
    assert.equal(first.model.memorySlotsTotal,0);
    assert.equal(first.model.ssdSlotsTotal,2);
    assert.equal(first.warranty.endDate,repairWarranty.endDate);
    const found=(await f.get(`/api/models?brandId=lenovo&q=${type}`)).body.models;
    assert.equal(found.length,1);assert.equal(found[0].id,canonical);
    assert.equal((await f.get(`/api/models/${oldId}`)).body.model.id,canonical);
    assert.equal((await f.get(`/api/models/${canonical}/comments`)).body.comments.length,1);
    assert.equal(storedRows(f.dataDir,'SELECT model_id FROM comments WHERE id=?','fixture-before-platform-bridge')[0].model_id,oldId);
    await f.reopen();
    const detail=(await f.get(`/api/models/${oldId}`)).body.model;
    assert.equal(detail.id,canonical);assert.equal(detail.ssdSlotsTotal,2);
    assert.equal((await f.get(`/api/models/${oldId}/comments`)).body.comments.length,1);
    assert.equal(storedRows(f.dataDir,'SELECT canonical_id FROM model_enrichments')[0].canonical_id,canonical);
    assert.equal(calls,2,'The separate generic platform identity may check its still-missing fields once; persisted exact identities are reused');
  });
});

test('previously discovered model details can associate verified platform evidence and preserve comments without another serial lookup', async t=>{
  let enabled=false,lookups=0;
  const key='Fixture_Persisted_Platform';
  const identity={displayName:'Fixture runtime public name',modelCode:'FX64000AAA',machineType:'FX64'};
  const f=await fixture(t,{resolver:async()=>{lookups++;return {device:identity};},enricher:async()=>enabled?platformBridgeResult(key):{status:'not_found'}});
  await f.setModels([{id:modelC,brandId:'lenovo',displayName:'Fixture local platform',modelCode:key,manufacturerProductKey:key}]);
  const before=(await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body.model;
  assert.notEqual(before.id,modelC);
  const comment=(await f.post(`/api/models/${before.id}/comments`,{text:'Fixture existing runtime comment'})).body.comment;
  enabled=true;storedRows(f.dataDir,"UPDATE model_enrichments SET retry_after='2000-01-01T00:00:00Z'");
  const after=(await f.get(`/api/models/${before.id}`)).body.model;
  assert.equal(after.id,modelC);assert.equal(after.memorySlotsTotal,2);assert.equal(lookups,1);
  assert.deepEqual((await f.get(`/api/models/${modelC}/comments`)).body.comments,[comment]);
  assert.equal(storedRows(f.dataDir,'SELECT model_id FROM comments WHERE id=?',comment.id)[0].model_id,before.id);
  await f.reopen();
  assert.equal((await f.get(`/api/models/${before.id}`)).body.model.id,modelC);
  assert.equal(lookups,1);
});

test('platform associations reject incomplete evidence, ambiguous keys, SKU-only records and a conflicting machine type', async t=>{
  for (const kind of ['product-only','wrong-spec-key','missing-source','duplicate-catalog','sku-catalog','other-type']) await t.test(kind,async sub=>{
    const key='Fixture_Restricted_Platform',identity={displayName:'Fixture restricted OEM name',modelCode:'FX75000AAA',machineType:'FX75'};
    const evidence=platformBridgeResult(key);
    if(kind==='product-only') evidence.resources=evidence.resources.filter(resource=>resource.kind==='product');
    if(kind==='wrong-spec-key') evidence.resources[1].url='https://psref.lenovo.com/product/Fixture_Different_Platform';
    if(kind==='missing-source') evidence.sources[0].url='https://psref.lenovo.com/syspool/Sys/PDF/Fixture/Different/Different_Spec.PDF';
    const catalog={id:modelC,brandId:'lenovo',displayName:'Fixture local platform',modelCode:key,manufacturerProductKey:key};
    if(kind==='sku-catalog') catalog.manufacturerSku='FIXTURE-ANOTHER-SKU';
    if(kind==='other-type') catalog.machineTypes=['FX76'];
    const f=await fixture(sub,{resolver:async()=>({device:identity}),enricher:async()=>evidence});
    await f.setModels(kind==='duplicate-catalog'?[catalog,{...catalog,id:'fixture-duplicate-platform'}]:[catalog]);
    const response=(await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body.model;
    assert.equal(response.id,legacyModelId('lenovo',identity.modelCode));
  });
});

test('platform specification cache never spreads MT-specific thermal values to a generic catalog page', async t=>{
  const key='Fixture_Shared_Specification',identity={displayName:'Fixture exact OEM name',modelCode:'FX86000AAA',machineType:'FX86'};
  const f=await fixture(t,{resolver:async()=>({device:identity}),enricher:async({device})=>{
    if(!device.machineType)return {status:'not_found'};
    const result=platformBridgeResult(key);
    result.fields.cpuTim='Fixture MT-specific factory paste';result.fields.gpuTim='Fixture MT-specific factory paste';
    result.sources.push({title:'Fixture exact MT factory evidence',url:'https://download.lenovo.com/fixture-factory.pdf',scope:'Exact MT only.',evidenceLevel:'factory'});
    result.sources.push(...communityGuideResult().sources);result.resources.push(...communityGuideResult().resources);
    return result;
  }});
  await f.setModels([{id:modelC,brandId:'lenovo',displayName:'Fixture generic platform',modelCode:key,manufacturerProductKey:key}]);
  const serial=(await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body.model;
  assert.equal(serial.id,modelC);assert.equal(serial.cpuTim,'Fixture MT-specific factory paste');
  assert.ok(serial.resources.some(resource=>resource.kind==='guide'));
  const detail=(await f.get(`/api/models/${modelC}`)).body.model;
  assert.equal(detail.memorySlotsTotal,2);assert.equal(detail.ssdSlotsTotal,2);
  assert.equal(detail.cpuTim,null);assert.equal(detail.gpuTim,null);
  assert.ok(!detail.resources.some(resource=>resource.kind==='guide'));assert.ok(!detail.sources.some(source=>source.evidenceLevel==='community_guide'));
});

test('background enrichment returns known model and live warranty promptly, persists partial documents and completes through scoped polling', async t=>{
  let release,lookups=0,enrichments=0;
  const gate=new Promise(resolve=>{release=resolve;});
  const manual=officialSpecificationResources()[0];
  const f=await fixture(t,{enrichmentTimeoutMs:1000,enrichmentResponseWaitMs:5,
    resolver:async()=>{lookups++;return {device:repairIdentity,warranty:repairWarranty};},
    enricher:async({onPartial})=>{
      enrichments++;
      onPartial({status:'enriched',serialNumber:unknownSerial,fields:{gpuTim:`Unsafe ${unknownSerial} 维修参考`},resources:[manual],sources:[{
        title:'Fixture manual progress',url:manual.url,scope:'Verified public manual directory progress.',evidenceLevel:'official_specification'}]});
      await gate;return specificationResult();
    }});
  const first=(await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body;
  assert.equal(first.status,'matched');assert.equal(first.warranty.endDate,repairWarranty.endDate);
  assert.equal(first.model.memorySlotsTotal,null);assert.ok(first.model.resources.some(resource=>resource.kind==='manual'));
  assert.equal(first.model.gpuTim,null);assertNoSerial(first);
  assert.equal(first.enrichment.pending,true);assert.match(first.enrichment.key,/^[a-f0-9]{64}$/);assertNoSerial(first.enrichment);
  const route=`/api/models/${first.model.id}/enrichment?key=${first.enrichment.key}`;
  const progress=(await f.get(route)).body;
  assert.equal(progress.enrichment.pending,true);assert.equal(progress.model.memorySlotsTotal,null);
  assertNoSerial(progress);
  assert.equal(lookups,1);assert.equal(enrichments,1,'Polling must not start a second provider job');
  release();
  const complete=(await f.get(route)).body;
  assert.equal(complete.enrichment.pending,false);assert.equal(complete.model.memorySlotsTotal,2);assert.equal(complete.model.ssdSlotsTotal,2);
  assert.equal(complete.device,undefined);assert.equal(complete.warranty,undefined);assertNoSerial(complete);
  const cached=storedRows(f.dataDir,'SELECT cache_key,last_checked,fields_json,resources_json FROM model_enrichments')[0];
  assert.equal(JSON.parse(cached.fields_json).ssdSlotsTotal,2);assert.ok(JSON.parse(cached.resources_json).some(resource=>resource.kind==='manual'));
  await f.reopen();
  assert.equal((await f.get(route)).body.enrichment.pending,false);
  assert.equal((await f.get(route)).body.model.ssdSlotsTotal,2);
  assert.deepEqual(storedRows(f.dataDir,'SELECT cache_key,last_checked,fields_json,resources_json FROM model_enrichments')[0],cached);
  assert.equal(lookups,1);assert.equal(enrichments,1);
});

test('enrichment polling rejects invalid, unknown and other-model keys without starting lookups or enrichment', async t=>{
  let release,lookups=0,enrichments=0;
  const gate=new Promise(resolve=>{release=resolve;});
  const f=await fixture(t,{enrichmentTimeoutMs:1000,enrichmentResponseWaitMs:2,
    resolver:async()=>{lookups++;return {device:repairIdentity};},enricher:async()=>{enrichments++;await gate;return specificationResult();}});
  assert.equal((await f.get(`/api/models/${modelC}/enrichment?key=${'a'.repeat(64)}`)).status,404);
  assert.equal(lookups,0);assert.equal(enrichments,0);
  const first=(await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body;
  assert.equal((await f.get(`/api/models/${first.model.id}/enrichment?key=invalid`)).status,400);
  assert.equal((await f.get(`/api/models/${modelA}/enrichment?key=${first.enrichment.key}`)).status,404);
  assert.equal((await f.get(`/api/models/${first.model.id}/enrichment?key=${'b'.repeat(64)}`)).status,404);
  assert.equal((await f.post(`/api/models/${first.model.id}/enrichment?key=${first.enrichment.key}`,{})).status,405);
  assert.equal(lookups,1);assert.equal(enrichments,1);
  release();
});

test('simultaneous background identities keep independent progress and results while repeated queries share the same job', async t=>{
  let releaseA,releaseB,enrichments=0,lookups=0;
  const gates={FX91:new Promise(resolve=>{releaseA=resolve;}),FX92:new Promise(resolve=>{releaseB=resolve;})};
  const identities={FX91:{displayName:'Fixture first background model',modelCode:'FX91000AAA',machineType:'FX91'},
    FX92:{displayName:'Fixture second background model',modelCode:'FX92000AAA',machineType:'FX92'}};
  const f=await fixture(t,{enrichmentTimeoutMs:1000,enrichmentResponseWaitMs:3,
    resolver:async({serialNumber})=>{lookups++;return {device:serialNumber===registeredSerial?identities.FX91:identities.FX92};},
    enricher:async({device})=>{enrichments++;await gates[device.machineType];return specificationResult({memorySlotsTotal:device.machineType==='FX91'?2:0});}});
  const a=(await f.post('/api/identify',{serialNumber:registeredSerial,brandId:'lenovo'})).body;
  const b=(await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body;
  const aAgain=(await f.post('/api/identify',{serialNumber:registeredSerial,brandId:'lenovo'})).body;
  assert.equal(a.enrichment.key,aAgain.enrichment.key);assert.notEqual(a.enrichment.key,b.enrichment.key);
  assert.equal(enrichments,2);assert.equal(lookups,3);
  releaseB();
  const bDone=(await f.get(`/api/models/${b.model.id}/enrichment?key=${b.enrichment.key}`)).body;
  const aPending=(await f.get(`/api/models/${a.model.id}/enrichment?key=${a.enrichment.key}`)).body;
  assert.equal(bDone.enrichment.pending,false);assert.equal(bDone.model.memorySlotsTotal,0);
  assert.equal(aPending.enrichment.pending,true);assert.equal(aPending.model.memorySlotsTotal,null);
  releaseA();
  const aDone=(await f.get(`/api/models/${a.model.id}/enrichment?key=${a.enrichment.key}`)).body;
  assert.equal(aDone.enrichment.pending,false);assert.equal(aDone.model.memorySlotsTotal,2);
  assert.equal(enrichments,2);assert.equal(lookups,3);
});

test('background hard deadline keeps sanitized partial fields, ends polling and ignores late callbacks', async t=>{
  let signal,latePartial;
  const f=await fixture(t,{enrichmentTimeoutMs:150,enrichmentResponseWaitMs:2,
    resolver:async()=>({device:repairIdentity,warranty:repairWarranty}),enricher:async input=>{
      signal=input.signal;latePartial=input.onPartial;input.onPartial(repairResult());return new Promise(()=>{});
    }});
  const first=(await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body;
  assert.equal(first.enrichment.pending,true);assert.match(first.model.cpuTim,/PTM/);
  await new Promise(resolve=>setTimeout(resolve,175));
  const route=`/api/models/${first.model.id}/enrichment?key=${first.enrichment.key}`;
  const done=(await f.get(route)).body;
  assert.equal(done.enrichment.pending,false);assert.equal(signal.aborted,true);assert.match(done.model.cpuTim,/PTM/);
  const before=storedRows(f.dataDir,'SELECT fields_json,last_checked,retry_after FROM model_enrichments')[0];
  assert.ok(Date.parse(before.retry_after)-Date.parse(before.last_checked)<=65000);
  latePartial(specificationResult());
  assert.equal((await f.get(route)).body.model.memorySlotsTotal,null);
  assert.deepEqual(storedRows(f.dataDir,'SELECT fields_json,last_checked,retry_after FROM model_enrichments')[0],before);
});

test('background platform association keeps the original polling key scoped through canonical aliases', async t=>{
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const key='Fixture_Background_Platform';
  const f=await fixture(t,{enrichmentTimeoutMs:1000,enrichmentResponseWaitMs:2,resolver:async()=>({device:repairIdentity}),
    enricher:async()=>{await gate;return platformBridgeResult(key);}});
  await f.setModels([{id:modelC,brandId:'lenovo',displayName:'Fixture background local platform',modelCode:key,manufacturerProductKey:key}]);
  const first=(await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body;
  assert.notEqual(first.model.id,modelC);assert.equal(first.enrichment.pending,true);
  const note=(await f.post(`/api/models/${first.model.id}/comments`,{text:'Fixture draft model comment retained'})).body.comment;
  release();
  const poll=(await f.get(`/api/models/${first.model.id}/enrichment?key=${first.enrichment.key}`)).body;
  assert.equal(poll.model.id,modelC);assert.equal(poll.enrichment.pending,false);assert.equal(poll.model.ssdSlotsTotal,2);
  assert.equal((await f.get(`/api/models/${modelC}/enrichment?key=${first.enrichment.key}`)).status,200);
  assert.deepEqual((await f.get(`/api/models/${first.model.id}/comments`)).body.comments,[note]);
  assert.equal((await f.get(`/api/models/${modelA}/enrichment?key=${first.enrichment.key}`)).status,404);
});

test('background concurrency is bounded and shutdown saves partial progress without waiting for an unresponsive provider', async t=>{
  let started=0,signal;
  const f=await fixture(t,{enrichmentTimeoutMs:1000,enrichmentResponseWaitMs:2,enrichmentMaxJobs:1,
    resolver:async({serialNumber})=>({device:{displayName:'Fixture bounded model',modelCode:serialNumber===registeredSerial?'FXB1000AAA':'FXB2000AAA',machineType:serialNumber===registeredSerial?'FXB1':'FXB2'}}),
    enricher:async input=>{started++;signal=input.signal;input.onPartial(repairResult());return new Promise(()=>{});}});
  const a=(await f.post('/api/identify',{serialNumber:registeredSerial,brandId:'lenovo'})).body;
  const b=(await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body;
  assert.equal(a.enrichment.pending,true);assert.equal(b.enrichment.pending,false);assert.equal(started,1);
  await f.reopen();assert.equal(signal.aborted,true);
  const saved=(await f.get(`/api/models/${a.model.id}/enrichment?key=${a.enrichment.key}`)).body;
  assert.equal(saved.enrichment.pending,false);assert.match(saved.model.cpuTim,/PTM/);assert.equal(started,1);
});

test('identify and config expose boardDocuments, boardNumber, biosKeys, diagnosticCodes and globalWarrantyUrl', async t=>{
  const f=await fixture(t,{resolver:async()=>({device:{displayName:'Fixture Board Laptop',modelCode:'FBL-01',manufacturerSku:'FBLSKU1'},warranty:{status:'unknown',endDate:null,coverages:[]}})});
  await f.setModels([{id:'fixture-board-1',brandId:'lenovo',displayName:'Fixture Board Laptop',modelCode:'FBL-01',manufacturerSku:'FBLSKU1',
    boardNumber:'NM-D562',boardRevision:'Rev 1.0',
    boardDocuments:[{title:'NM-D562 Schematic (Backup 1)',kind:'schematic',url:'https://docs.example/nm-d562.pdf'}],
    biosKeys:{setup:'F1',bootMenu:'F12'},
    diagnosticCodes:[{code:'010288',description:'Computer display error',sourceUrl:'https://docs.example/diag'}]}]);
  const cfg=(await f.get('/api/config')).body;
  const acer=cfg.brands.find(b=>b.id==='acer');
  assert.equal(acer.warrantyUrl,'https://www.acer.com.cn/zbcx');
  assert.equal(acer.globalWarrantyUrl,'https://service.acer.com/warranty/en/US');
  const idRes=(await f.post('/api/identify',{serialNumber:unknownSerial,brandId:'lenovo'})).body;
  assert.equal(idRes.status,'matched');
  assert.equal(idRes.model.boardNumber,'NM-D562');
  assert.equal(idRes.model.boardRevision,'Rev 1.0');
  assert.equal(idRes.model.boardDocuments.length,1);
  assert.deepEqual(idRes.model.biosKeys,{setup:'F1',bootMenu:'F12'});
  assert.equal(idRes.model.diagnosticCodes.length,1);
});

test('SKU records inherit parent platform board/image/resource evidence without leaking TIM', async t=>{
  const f=await fixture(t);
  await f.setModels([
    {id:'fixture-parent-1',brandId:'lenovo',displayName:'ThinkPad T14 Gen 4',modelCode:'21HD',machineTypes:['21HD'],
      cpuTim:'PTM7950',invertedMotherboard:false,boardNumber:'NM-E821',biosKeys:{setup:'F1',bootMenu:'F12'},
      boardDocuments:[{title:'NM-E821 Schematic',kind:'schematic',url:'https://docs.example/e821.pdf'}],
      images:[{kind:'battery',url:'https://images.example/t14g4-batt.jpg',caption:'Battery'}]},
    {id:'fixture-sku-child-1',brandId:'lenovo',displayName:'ThinkPad T14 Gen 4 / 21HD0001CD',modelCode:'21HD',manufacturerSku:'21HD0001CD',machineTypes:['21HD']}
  ]);
  const res=(await f.get('/api/models/fixture-sku-child-1')).body;
  assert.equal(res.model.parentPlatform.id,'fixture-parent-1');
  assert.equal(res.model.boardNumber,'NM-E821');
  assert.equal(res.model.invertedMotherboard,false);
  assert.deepEqual(res.model.biosKeys,{setup:'F1',bootMenu:'F12'});
  assert.equal(res.model.boardDocuments.length,1);
  assert.equal(res.model.images.length,1);
  assert.equal(res.model.cpuTim,null);
});
