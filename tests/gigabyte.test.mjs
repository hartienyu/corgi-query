import test from 'node:test';
import assert from 'node:assert/strict';
import {createGigabyteResolver} from '../providers/gigabyte.mjs';

const serialNumber = 'CQTEST00000000';
const now = () => new Date('2030-01-01T12:00:00Z');
const body = (data = {}) => ({status:0,message:'success',data:{snCode:serialNumber,productName:'AERO Fixture 16',warrantyEndDate:'2030-01-01T00:00:00',...data}});
const json = value => new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}});

test('anonymous GIGABYTE lookup validates the serial and returns only public identity and warranty',async () => {
  const resolver = createGigabyteResolver({now,fetchImpl:async (url,options) => {
    assert.equal(url.origin,'https://www.gigabyte.cn');
    assert.equal(url.pathname,'/iisApplicationNuxt/api/proxy/api/v1.0/Support/cn/Warranty/SN/' + serialNumber);
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.Authorization,undefined);
    assert.equal(options.headers.Cookie,undefined);
    return json(body());
  }});
  const result = await resolver({brandId:'gigabyte',serialNumber});
  assert.equal(result.device.displayName,'AERO Fixture 16');
  assert.equal(result.warranty.status,'active');
  assert.equal(result.warranty.endDate,'2030-01-01');
  assert.equal(result.warranty.startDate,null,'An expiry date cannot establish the purchase/start date');
  assert.ok(!JSON.stringify(result).includes(serialNumber));
});

test('expiry changes only after the complete official UTC+8 warranty day',async () => {
  for (const [time,status] of [['2030-01-01T15:59:59.999Z','active'],['2030-01-01T16:00:00.000Z','expired']]) {
    const resolver = createGigabyteResolver({now:()=>new Date(time),fetchImpl:async()=>json(body())});
    assert.equal((await resolver({serialNumber})).warranty.status,status);
  }
});

test('a genuine successful null result is not_found; challenge and HTTP failures are unavailable',async () => {
  for (const [response,status] of [[json({status:0,data:null}),'not_found'],[json({status:1,data:null}),'unavailable'],
    [new Response('Access denied',{status:403}),'unavailable'],[new Response('<html>Verification required</html>'),'unavailable']]) {
    const resolver = createGigabyteResolver({fetchImpl:async()=>response});
    const result = await resolver({serialNumber});
    assert.equal(result.status,status);
    assert.equal(result.device,undefined);
  }
});

test('a missing or conflicting serial and a serial embedded in the product name cannot identify a device',async () => {
  for (const changes of [{snCode:'CQOTHER0000000'},{snCode:null},{productName:serialNumber},{productName:''}]) {
    const resolver = createGigabyteResolver({fetchImpl:async()=>json(body(changes))});
    assert.equal((await resolver({serialNumber})).status,'unavailable');
  }
});

test('invalid dates preserve an identified device without inventing coverage',async () => {
  for (const warrantyEndDate of [null,'2030-02-31','01/01/2030','']) {
    const resolver = createGigabyteResolver({now,fetchImpl:async()=>json(body({warrantyEndDate}))});
    const result = await resolver({serialNumber});
    assert.ok(result.device);
    assert.equal(result.warranty.status,'unknown');
    assert.equal(result.warranty.endDate,null);
  }
});

test('oversize, aborted and invalid-format requests fail closed without a retry',async () => {
  let calls = 0;
  const resolver = createGigabyteResolver({fetchImpl:async()=>{calls++;return json({padding:'x'.repeat(270000)});}});
  assert.equal((await resolver({serialNumber:'bad/path'})).reasonCode,'invalid_serial_format');
  assert.equal((await resolver({serialNumber,signal:AbortSignal.abort()})).reasonCode,'lookup_aborted');
  assert.equal(calls,0);
  assert.equal((await resolver({serialNumber})).reasonCode,'oem_response_too_large');
  assert.equal(calls,1);
});
