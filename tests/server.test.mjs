import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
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

  let app;
  let baseUrl;
  const options = { dataDir, publicDir, ...files, origin: allowedOrigin, trustProxy: false, resolver: async () => ({ status: 'not_configured' }), ...extra };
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
    async post(route, body, origin = allowedOrigin) {
      const response = await fetch(baseUrl + route, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body)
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
