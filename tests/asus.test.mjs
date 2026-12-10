import test from 'node:test';
import assert from 'node:assert/strict';
import { createAsusResolver } from '../providers/asus.mjs';

const syntheticSerial = 'M4NRCX012345678';

function htmlResponse(html, status = 200, headers = {}) {
  return new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers } });
}

test('ASUS EU RMA extracts CSRF token, model, country, and warranty dates', async () => {
  let postedBody = '';
  let postedCookie = '';
  const resolver = createAsusResolver({
    now: () => new Date('2026-01-15T00:00:00Z'),
    fetchImpl: async (url, init = {}) => {
      const href = String(url);
      if (href.endsWith('/uk/info/warranty')) {
        return htmlResponse('<form><input type="hidden" name="_token" value="csrf-token-1234567890"></form>', 200, {
          'set-cookie': 'asus_session=abc123; Path=/; HttpOnly',
        });
      }
      if (href.endsWith('/uk/info/warrantyCheck')) {
        postedBody = String(init.body || '');
        postedCookie = init.headers?.Cookie || '';
        return htmlResponse(`
          <ul>
            <li>Model : G713PV-HX051W</li>
            <li>Country : US</li>
            <li>Warranty start date : 2024-06-01</li>
            <li>Warranty end date : 2026-06-01</li>
          </ul>
        `);
      }
      throw new Error('Unexpected URL: ' + href);
    },
  });
  const res = await resolver({ serialNumber: syntheticSerial, brandId: 'asus' });
  assert.ok(postedBody.includes('_token=csrf-token-1234567890'));
  assert.ok(postedBody.includes(`serial_no=${syntheticSerial}`));
  assert.equal(postedCookie, 'asus_session=abc123');
  assert.equal(res.device.displayName, 'ASUS G713PV-HX051W');
  assert.equal(res.device.modelCode, 'G713PV-HX051W');
  assert.equal(res.warranty.status, 'active');
  assert.equal(res.warranty.startDate, '2024-06-01');
  assert.equal(res.warranty.endDate, '2026-06-01');
  assert.equal(res.warranty.coverages.length, 1);
});

test('ASUS EU RMA handles 429 rate-limit and wrong serial cleanly', async () => {
  const rateLimited = createAsusResolver({
    fetchImpl: async url => {
      if (String(url).endsWith('/uk/info/warranty')) {
        return htmlResponse('<input name="_token" value="csrf-token-1234567890">');
      }
      return htmlResponse('Too Many Requests', 429);
    },
  });
  assert.deepEqual(await rateLimited({ serialNumber: syntheticSerial, brandId: 'asus' }), {
    status: 'unavailable',
    reasonCode: 'oem_rate_limited',
  });

  const notFound = createAsusResolver({
    fetchImpl: async url => {
      if (String(url).endsWith('/uk/info/warranty')) {
        return htmlResponse('<input name="_token" value="csrf-token-1234567890">');
      }
      return htmlResponse('<div class="alert">Wrong serial number.</div>');
    },
  });
  assert.deepEqual(await notFound({ serialNumber: syntheticSerial, brandId: 'asus' }), {
    status: 'not_found',
    reasonCode: 'oem_not_found',
  });
});

test('ASUS rejects invalid serial format and mismatched brand', async () => {
  const resolver = createAsusResolver({
    fetchImpl: async () => { throw new Error('Must not fetch'); },
  });
  assert.deepEqual(await resolver({ serialNumber: 'SHORT', brandId: 'asus' }), { status: 'not_found', reasonCode: 'invalid_serial_format' });
  assert.deepEqual(await resolver({ serialNumber: syntheticSerial, brandId: 'dell' }), { status: 'not_configured', reasonCode: 'provider_brand_mismatch' });
});
