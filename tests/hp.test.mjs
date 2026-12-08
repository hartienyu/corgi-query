import test from 'node:test';
import assert from 'node:assert/strict';
import { createHpResolver } from '../providers/hp.mjs';

// Synthetic identities, not live serials or stored results from the user's device.
const serialNumber = 'FIXTURE0001';
function body(overrides = {}) {
  return { code: 200, data: { kaaSResponse: { code: 204 }, verifyResponse: { code: 200, data: {
    serialNumber, description: 'HP Fixture Laptop 16-test', productName: 'HP Generic Platform',
    productNumber: 'AB123CD#UUF', altProductNumber: 'AB123CD#UUF',
    productNameOID: '1234567890', productSeriesOID: '1234567000',
    SEOFriendlyName: 'hp-fixture-laptop',
    targetUrl: `/product/troubleshooting/hp-fixture-laptop/model/1234567890?sku=AB123CD&serialnumber=${serialNumber}`,
    ...overrides,
  } } } };
}
const response = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
test('anonymous request resolves verified SKU and removes serial from public source link', async () => {
  let requests = 0;
  const resolver = createHpResolver({ fetchImpl: async (url, init) => {
    requests++;
    assert.equal(url.origin, 'https://support.hp.com');
    assert.equal(url.searchParams.get('q'), serialNumber);
    assert.equal(url.searchParams.get('authState'), 'anonymous');
    assert.equal(init.headers.Authorization, undefined);
    return response(body());
  } });
  const result = await resolver({ brandId: 'hp', serialNumber });
  assert.equal(result.device.modelCode, 'HP Fixture Laptop 16-test');
  assert.equal(result.device.manufacturerSku, 'AB123CD');
  assert.equal(result.device.regionalSku, 'AB123CD#UUF');
  assert.equal(result.device.displayName, 'HP Fixture Laptop 16-test');
  assert.equal(result.device.hpSupportModelId, '1234567890');
  assert.equal(result.device.productUrl, 'https://support.hp.com/cn-zh/product/troubleshooting/hp-fixture-laptop/model/1234567890?sku=AB123CD');
  assert.equal(result.warranty.status, 'unknown');
  assert.equal(result.warranty.endDate, null);
  assert.deepEqual(result.device.officialWarranty, { modelId: '1234567890', seriesId: '1234567000', slug: 'hp-fixture-laptop', sku: 'AB123CD' });
  assert.equal(requests, 1, 'no repeated invalid-captcha calls');
  assert.ok(!JSON.stringify(result).includes(serialNumber));
});
test('model name search alone never counts as SN match', async () => {
  const resolver = createHpResolver({ fetchImpl: async () => response({ code: 200, data: { kaaSResponse: { code: 200, data: { model: 'HP Fixture' } }, verifyResponse: { code: 204 } } }) });
  assert.equal((await resolver({ serialNumber })).status, 'not_found');
});
test('mismatching serial and nonunique SN do not produce a device', async () => {
  const mismatch = createHpResolver({ fetchImpl: async () => response(body({ serialNumber: 'FIXTURE0002' })) });
  assert.equal((await mismatch({ serialNumber })).reasonCode, 'oem_identity_mismatch');
  const multiple = createHpResolver({ fetchImpl: async () => response({ code: 200, data: { verifyResponse: { code: 406, message: 'Multiple products, need PN' } } }) });
  assert.equal((await multiple({ serialNumber })).reasonCode, 'oem_product_number_required');
});
test('access denial stops after one normal request', async () => {
  let requests = 0;
  const resolver = createHpResolver({ fetchImpl: async () => { requests++; return new Response('Denied', { status: 403 }); } });
  assert.equal((await resolver({ serialNumber })).reasonCode, 'oem_access_required');
  assert.equal(requests, 1);
});
test('non-HP selection and already-aborted lookup make no request', async () => {
  const resolver = createHpResolver({ fetchImpl: () => { throw new Error('Must not fetch'); } });
  assert.equal((await resolver({ brandId: 'dell', serialNumber })).status, 'not_configured');
  assert.equal((await resolver({ serialNumber, signal: AbortSignal.abort() })).reasonCode, 'lookup_aborted');
});
test('oversized response is bounded and cannot produce a device', async () => {
  const resolver = createHpResolver({ maxResponseBytes: 1024, fetchImpl: async () => response({ ...body(), padding: 'x'.repeat(1500) }) });
  const result = await resolver({ serialNumber });
  assert.equal(result.reasonCode, 'oem_response_too_large');
  assert.equal(result.device, undefined);
});
test('official slugs containing screen-size decimals are preserved; arbitrary hosts rejected', async () => {
  const resolver = createHpResolver({ fetchImpl: async () => response(body({
    SEOFriendlyName: 'hp-fixture-16.1-inch-laptop',
    targetUrl: `/product/troubleshooting/hp-fixture-16.1-inch-laptop/model/1234567890?sku=AB123CD&serialnumber=${serialNumber}`,
  })) });
  const result = await resolver({ serialNumber });
  assert.equal(result.device.officialWarranty.slug, 'hp-fixture-16.1-inch-laptop');
  assert.ok(result.device.productUrl.includes('hp-fixture-16.1-inch-laptop'));
  const unsafe = createHpResolver({ fetchImpl: async () => response(body({ targetUrl: 'https://example.com/product/troubleshooting/hp-fixture/model/1234567890' })) });
  assert.equal((await unsafe({ serialNumber })).device.productUrl, null);
});
test('serial accidentally echoed in display fields is never returned', async () => {
  const resolver = createHpResolver({ fetchImpl: async () => response(body({ description: `HP ${serialNumber}` })) });
  const result = await resolver({ serialNumber });
  assert.equal(result.reasonCode, 'oem_identity_invalid');
  assert.ok(!JSON.stringify(result).includes(serialNumber));
});
test('overseas HP serial falls back from cn-zh 204 to us-en when enabled', async () => {
  const calls = [];
  const resolver = createHpResolver({
    enableGlobalFallback: true,
    fetchImpl: async url => {
      const href = String(url);
      calls.push(href);
      if (href.includes('/cn-zh')) return response({ code: 200, data: { verifyResponse: { code: 204 } } });
      return response(body());
    }
  });
  const result = await resolver({ serialNumber });
  assert.equal(calls.length, 2);
  assert.ok(calls.at(1).includes('/us-en'));
  assert.equal(result.device.manufacturerSku, 'AB123CD');
});
