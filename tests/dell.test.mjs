import test from 'node:test';
import assert from 'node:assert/strict';
import {createDellResolver} from '../providers/dell.mjs';

const serialNumber = 'CQTEST1';
const keys = {clientId:'fixture-client',clientSecret:'fixture-secret'};
const now = () => new Date('2030-01-01T12:00:00Z');
const json = value => new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}});
const auth = () => json({access_token:'fixture-token-12345',token_type:'Bearer',expires_in:3600});
const entitlement = overrides => ({serviceLevelDescription:'Basic Onsite Service',entitlementType:'INITIAL',startDate:'2028-01-01T00:00:00Z',endDate:'2029-12-31T00:00:00Z',...overrides});
const assets = (overrides={}) => [{serviceTag:serialNumber,productLineDescription:'Latitude Fixture 15',entitlements:[entitlement({})],...overrides}];

test('without vendor authorization the Dell adapter does not send any network request',async () => {
  const resolver = createDellResolver({clientId:'',clientSecret:'',fetchImpl:async()=>{throw new Error('must not request');}});
  assert.deepEqual(await resolver({serialNumber}),{status:'not_configured',reasonCode:'api_authorization_required'});
});

test('official OAuth keys stay at the fixed token endpoint; exact service-tag identity is verified',async () => {
  const calls = [];
  const resolver = createDellResolver({...keys,now,fetchImpl:async (input,options) => {
    const url = new URL(input);calls.push(url);
    assert.equal(url.origin,'https://apigtwb2c.us.dell.com');
    assert.equal(options.redirect,'error');
    if (url.pathname.endsWith('/token')) {
      assert.equal(options.method,'POST');
      assert.equal(options.body.get('client_secret'),keys.clientSecret);
      assert.equal(options.body.get('grant_type'),'client_credentials');
      assert.ok(!options.body.toString().includes(serialNumber));
      return auth();
    }
    assert.equal(url.pathname,'/PROD/sbil/eapi/v5/asset-entitlements');
    assert.equal(url.searchParams.get('servicetags'),serialNumber);
    assert.equal(options.headers.Authorization,'Bearer fixture-token-12345');
    assert.ok(!url.href.includes(keys.clientSecret));
    return json(assets());
  }});
  const result = await resolver({brandId:'dell',serialNumber});
  assert.equal(result.device.modelCode,'Latitude Fixture 15');
  assert.equal(result.warranty.status,'expired');
  assert.equal(result.warranty.endDate,'2029-12-31');
  assert.ok(!JSON.stringify(result).includes(serialNumber));
  assert.ok(!JSON.stringify(result).includes(keys.clientSecret));
  await resolver({serialNumber});
  assert.equal(calls.filter(u=>u.pathname.endsWith('/token')).length,1,'Only the access token may be reused in memory');
  assert.equal(calls.length,3,'Each device query still calls Dell');
});

test('accidental damage, software and future coverage cannot extend current hardware warranty',async () => {
  const entitlements = [entitlement({}),
    entitlement({serviceLevelDescription:'Accidental Damage Service',entitlementType:'EXTENDED',endDate:'2034-12-31'}),
    entitlement({serviceLevelDescription:'Premium Support Software',entitlementType:'EXTENDED',endDate:'2035-12-31'}),
    entitlement({serviceLevelDescription:'ProSupport',entitlementType:'EXTENDED',startDate:'2032-01-01',endDate:'2036-12-31'})];
  const resolver = createDellResolver({...keys,now,fetchImpl:async input=>new URL(input).pathname.endsWith('/token') ? auth() : json(assets({entitlements}))});
  const {warranty} = await resolver({serialNumber});
  assert.equal(warranty.status,'expired');
  assert.equal(warranty.endDate,'2029-12-31');
  assert.equal(warranty.coverages.length,4);
  assert.equal(warranty.coverages[1].type,'service');
  assert.equal(warranty.coverages[3].status,'unknown');
});

test('an explicit hardware extension is included, while unclassified services leave hardware status unknown',async () => {
  for (const [entitlements,status,endDate] of [
    [[entitlement({}),entitlement({serviceLevelDescription:'ProSupport',entitlementType:'EXTENDED',endDate:'2031-12-31'})],'active','2031-12-31'],
    [[entitlement({serviceLevelDescription:'Unclassified support service'})],'unknown',null],
    [[entitlement({endDate:'2030-02-31'})],'unknown',null]]) {
    const resolver = createDellResolver({...keys,now,fetchImpl:async input=>new URL(input).pathname.endsWith('/token') ? auth() : json(assets({entitlements}))});
    const result = await resolver({serialNumber});
    assert.equal(result.warranty.status,status);
    assert.equal(result.warranty.endDate,endDate);
  }
});

test('an incorrect service tag, ambiguous assets or serial-contaminated model never produces an identity',async () => {
  for (const payload of [assets({serviceTag:'CQOTHER'}),assets({productLineDescription:serialNumber}),[...assets(),...assets()],{}]) {
    const resolver = createDellResolver({...keys,now,fetchImpl:async input=>new URL(input).pathname.endsWith('/token') ? auth() : json(payload)});
    assert.equal((await resolver({serialNumber})).status,'unavailable');
  }
});

test('Dell distinguishes empty/invalid assets from authorization, rate limits and HTML challenges',async () => {
  for (const [make,status,reasonCode] of [
    [()=>json([]),'not_found','oem_not_found'],
    [()=>json(assets({invalid:true})),'not_found','oem_not_found'],
    [()=>new Response('Denied',{status:403}),'unavailable','api_authorization_required'],
    [()=>new Response('Limited',{status:429}),'unavailable','oem_rate_limited'],
    [()=>new Response('<html>Verify</html>'),'unavailable','oem_unavailable']]) {
    const resolver = createDellResolver({...keys,now,fetchImpl:async input=>new URL(input).pathname.endsWith('/token') ? auth() : make()});
    const result = await resolver({serialNumber});
    assert.equal(result.status,status);assert.equal(result.reasonCode,reasonCode);
  }
});

test('authorization failure does not retry or disclose a credential-bearing vendor error',async () => {
  let calls = 0;
  const resolver = createDellResolver({...keys,now,fetchImpl:async()=>{calls++;return new Response(keys.clientSecret,{status:401});}});
  const result = await resolver({serialNumber});
  assert.equal(result.reasonCode,'api_authorization_required');assert.equal(calls,1);
  assert.ok(!JSON.stringify(result).includes(keys.clientSecret));
});

test('aborts and invalid tags do not initiate OAuth, and oversized OAuth responses fail closed',async () => {
  let calls = 0;
  const resolver = createDellResolver({...keys,now,fetchImpl:async()=>{calls++;return json({padding:'x'.repeat(17000)});}});
  assert.equal((await resolver({serialNumber:'../tag'})).reasonCode,'invalid_serial_format');
  assert.equal((await resolver({serialNumber,signal:AbortSignal.abort()})).reasonCode,'lookup_aborted');
  assert.equal(calls,0);
  assert.equal((await resolver({serialNumber})).reasonCode,'oem_response_too_large');
  assert.equal(calls,1);
});
