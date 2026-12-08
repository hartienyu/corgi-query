import test from 'node:test';
import assert from 'node:assert/strict';
import { createAcerResolver } from '../providers/acer.mjs';

const syntheticSerial = 'NHQBCAA001123456789012';
const syntheticSnid = '12345678901';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

test('Acer validates SN and extracts model + global warranty dates', async () => {
  const resolver = createAcerResolver({
    now: () => new Date('2026-01-15T00:00:00Z'),
    fetchImpl: async url => {
      const href = String(url);
      if (href.endsWith('/api/anonymous')) return jsonResponse({ token: 'tok-123' });
      if (href.includes('/api/asset/validate')) {
        return jsonResponse({
          success: true,
          serviceIsUnavailable: false,
          SERIAL_NUMBER: syntheticSerial,
          SNID: syntheticSnid,
          REGION_CODE: 'USA',
          MODEL: 'AN515-45',
          SUB_BRAND: 'Nitro',
          AI_PRODUCT_NUMBER: 'NH.QBCAA.001',
        });
      }
      if (href.endsWith('/api/warranty/request')) {
        return jsonResponse({
          success: true,
          result: {
            warranty: {
              inWarranty: true,
              name: 'Standard Warranty',
              start: '2025/06/01',
              end: '2026/06/01',
              friendlyDescription: 'Carry-in service',
            },
          },
        });
      }
      throw new Error('Unexpected URL: ' + href);
    },
  });
  const res = await resolver({ serialNumber: syntheticSerial, brandId: 'acer' });
  assert.equal(res.device.displayName, 'Acer Nitro AN515-45');
  assert.equal(res.device.modelCode, 'AN515-45');
  assert.equal(res.device.manufacturerSku, 'NH.QBCAA.001');
  assert.equal(res.warranty.status, 'active');
  assert.equal(res.warranty.startDate, '2025-06-01');
  assert.equal(res.warranty.endDate, '2026-06-01');
  assert.equal(res.warranty.coverages.length, 1);
});

test('Acer keeps verified identity when warranty endpoint returns success=false (CN region)', async () => {
  const resolver = createAcerResolver({
    fetchImpl: async url => {
      const href = String(url);
      if (href.endsWith('/api/anonymous')) return jsonResponse({ token: 'tok-cn' });
      if (href.includes('/api/asset/validate')) {
        return jsonResponse({
          success: true,
          serviceIsUnavailable: false,
          SERIAL_NUMBER: syntheticSerial,
          SNID: syntheticSnid,
          REGION_CODE: 'CHINA',
          MODEL: 'AN515-45',
          SUB_BRAND: 'Nitro',
          AI_PRODUCT_NUMBER: 'NH.QBCCN.002',
        });
      }
      if (href.endsWith('/api/warranty/request')) return jsonResponse({ success: false });
      throw new Error('Unexpected URL: ' + href);
    },
  });
  const res = await resolver({ serialNumber: syntheticSnid, brandId: 'acer' });
  assert.equal(res.device.displayName, 'Acer Nitro AN515-45');
  assert.equal(res.warranty.status, 'unknown');
  assert.equal(res.warranty.reasonCode, 'verification_required');
  assert.equal(res.warranty.sourceUrl, 'https://www.acer.com.cn/zbcx');
});

test('Acer rejects invalid serial format and mismatched returned serial', async () => {
  const resolver = createAcerResolver({
    fetchImpl: async url => {
      const href = String(url);
      if (href.endsWith('/api/anonymous')) return jsonResponse({ token: 'tok-x' });
      return jsonResponse({ success: true, SERIAL_NUMBER: 'OTHER00000000000000000', SNID: '99999999999', MODEL: 'Swift 3' });
    },
  });
  assert.deepEqual(await resolver({ serialNumber: 'SHORT', brandId: 'acer' }), { status: 'not_found', reasonCode: 'invalid_serial_format' });
  assert.deepEqual(await resolver({ serialNumber: syntheticSerial, brandId: 'acer' }), { status: 'unavailable', reasonCode: 'oem_identity_mismatch' });
});
