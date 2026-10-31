import test from 'node:test';
import assert from 'node:assert/strict';
import {createLenovoResolver} from '../providers/lenovo.mjs';

const syntheticSerial = 'QATEST01';
const syntheticMachine = {
  MachineNo:syntheticSerial, SN:syntheticSerial, MTM:'82ZZ000AAA',
  MachineName:'Synthetic machine configuration', ProductModel:'测试维修笔记本',
  CataLogID:'fixture-catalog', SaleArea:'CN',
  SaleOrder:'FIXTURE-PRIVATE-ORDER', CheckCode:'FIXTURE-PRIVATE-CHECK',
};

function warrantyFixture() {
  return {
    baseinfo:[{ServiceProductName:'保修服务', category:0, type:2, EndDate:'2023-01-14'}],
    detailinfo:{
      warranty:[{
        ServiceProductName:'笔记本标准服务', ServiceProductSmallClass:'基础服务', type:2,
        StartDate:'2020-12-16', EndDate:'2022-01-14',
        PartStartDate:'2020-12-16 00:00:00', PartEndDate:'2022-01-14 00:00:00',
        LaborStartDate:'2020-12-16 00:00:00', LaborEndDate:'2022-01-14 00:00:00',
        OnSiteStartDate:null, OnSiteEndDate:null,
      }],
      onsite:[],
      other:[
        {
          ServiceProductName:'整机延保（不含电池）', ServiceProductSmallClass:'EB延保类', type:2,
          StartDate:'2022-01-15', EndDate:'2023-01-14',
          PartStartDate:'2022-01-15 00:00:00', PartEndDate:'2023-01-14 00:00:00',
          Remark:'整机延保，不含电池。',
        },
        {
          ServiceProductName:'软件咨询服务', ServiceProductSmallClass:'消费特色产品延保类', type:0,
          StartDate:'2020-12-16', EndDate:'2041-01-14', PartStartDate:null, PartEndDate:null,
          LaborStartDate:'2020-12-16 00:00:00', LaborEndDate:'2041-01-14 00:00:00',
          Remark:'预装软件使用线上咨询服务。',
        },
      ],
    },
  };
}

function resolverWith({machine=syntheticMachine, warranty=warrantyFixture(), machineStatus=200, warrantyStatus=200, onRequest} = {}) {
  return createLenovoResolver({fetchImpl:async (input, options)=>{
    const url = new URL(input);
    const isMachine = url.pathname === '/api/machine/getmachineinfo';
    assert.equal(url.origin,'https://newsupport.lenovo.com.cn');
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.Accept,'application/json');
    assert.equal(url.searchParams.get('sn') || url.pathname.split('/')[3],syntheticSerial);
    onRequest?.(url, options);
    const status = isMachine ? machineStatus : warrantyStatus;
    return Response.json(status === 200 ? {statusCode:200, message:'success', data:isMachine ? machine : warranty} : {Message:'Access denied'}, {status});
  }});
}

test('Lenovo normalizes verified identity and keeps hardware expiry separate from long software services', async ()=>{
  let calls = 0;
  const result = await resolverWith({onRequest:()=>calls++})({serialNumber:syntheticSerial,brandId:'lenovo'});
  assert.equal(calls,2);
  assert.deepEqual(result.device,{
    displayName:'测试维修笔记本', modelCode:'82ZZ000AAA', machineType:'82ZZ',
    productId:'fixture-catalog', lookupKeys:['82ZZ000AAA','82ZZ'], productUrl:null,
  });
  assert.equal(result.warranty.status,'expired');
  assert.equal(result.warranty.startDate,'2020-12-16');
  assert.equal(result.warranty.endDate,'2023-01-14');
  assert.equal(result.warranty.sourceUrl,'https://newsupport.lenovo.com.cn/guardeploySearch.html');
  assert.ok(Number.isFinite(Date.parse(result.warranty.checkedAt)));
  assert.deepEqual(result.warranty.coverages.map(item=>[item.name,item.type,item.status,item.endDate]),[
    ['笔记本标准服务','base','expired','2022-01-14'],
    ['整机延保（不含电池）','extension','expired','2023-01-14'],
    ['软件咨询服务','service','active','2041-01-14'],
  ]);
});

test('Lenovo missing hardware summary keeps overall warranty unknown and preserves individual coverages', async ()=>{
  const warranty = warrantyFixture();
  warranty.baseinfo = [];
  const extension = warranty.detailinfo.other[0];
  extension.type = 1;
  extension.EndDate = '2028-01-14';
  extension.PartEndDate = '2028-01-14 00:00:00';
  const result = await resolverWith({warranty})({serialNumber:syntheticSerial,brandId:'lenovo'});
  assert.equal(result.warranty.status,'unknown');
  assert.equal(result.warranty.startDate,'2020-12-16');
  assert.equal(result.warranty.endDate,null);
  assert.deepEqual(result.warranty.coverages.map(item=>[item.name,item.type,item.status,item.startDate,item.endDate]),[
    ['笔记本标准服务','base','expired','2020-12-16','2022-01-14'],
    ['整机延保（不含电池）','extension','active','2022-01-15','2028-01-14'],
    ['软件咨询服务','service','active','2020-12-16','2041-01-14'],
  ]);
  assert.equal(result.warranty.coverages[1].parts.endDate,'2028-01-14');
});

test('Lenovo retains identified model when only warranty API requires authorization', async ()=>{
  const result = await resolverWith({warrantyStatus:401})({serialNumber:syntheticSerial});
  assert.equal(result.device.modelCode,'82ZZ000AAA');
  assert.equal(result.warranty.status,'unknown');
  assert.equal(result.warranty.startDate,null);
  assert.equal(result.warranty.endDate,null);
  assert.deepEqual(result.warranty.coverages,[]);
  assert.equal(result.warranty.reasonCode,'oem_access_required');
});

test('Lenovo does not turn a warranty response into an identity when model API is unauthorized', async ()=>{
  const result = await resolverWith({machineStatus:401})({serialNumber:syntheticSerial});
  assert.deepEqual(result,{status:'unavailable',reasonCode:'oem_access_required'});
  assert.equal(result.device,undefined);
});

test('Lenovo rejects a response containing a different serial', async ()=>{
  const result = await resolverWith({machine:{...syntheticMachine,MachineNo:'QAOTHER1',SN:'QAOTHER1'}})({serialNumber:syntheticSerial});
  assert.deepEqual(result,{status:'unavailable',reasonCode:'oem_identity_mismatch'});
});

test('Lenovo does not log serials or return unneeded private OEM fields', async t=>{
  const logs = [];
  for (const method of ['log','warn','error','info','debug']) t.mock.method(console,method,(...args)=>logs.push(args));
  const result = await resolverWith()({serialNumber:syntheticSerial});
  assert.equal(logs.length,0);
  const body = JSON.stringify(result);
  for (const privateValue of [syntheticSerial,'FIXTURE-PRIVATE-ORDER','FIXTURE-PRIVATE-CHECK']) assert.ok(!body.includes(privateValue));
  assert.ok(!body.includes('?sn='));
});

test('Lenovo caller cancellation stops before requests and during concurrent requests', async ()=>{
  const before = new AbortController(); before.abort();
  let calls = 0;
  assert.deepEqual(await resolverWith({onRequest:()=>calls++})({serialNumber:syntheticSerial,signal:before.signal}),{status:'unavailable',reasonCode:'lookup_aborted'});
  assert.equal(calls,0);
  const during = new AbortController();
  const slow = createLenovoResolver({fetchImpl:async (_url,{signal})=>{
    calls++;
    return new Promise((resolve,reject)=>{
      const fail = ()=>reject(new DOMException('Aborted','AbortError'));
      signal.addEventListener('abort',fail,{once:true});
      queueMicrotask(()=>during.abort());
    });
  }});
  assert.deepEqual(await slow({serialNumber:syntheticSerial,signal:during.signal}),{status:'unavailable',reasonCode:'lookup_aborted'});
  assert.equal(calls,2);
});

test('Lenovo unknown device and non-JSON verification response fail without invented dates', async ()=>{
  const unknown = await resolverWith({machine:''})({serialNumber:syntheticSerial});
  assert.deepEqual(unknown,{status:'not_found',reasonCode:'oem_not_found'});
  const verify = createLenovoResolver({fetchImpl:async()=>new Response('<h1>Verification required</h1>',{headers:{'Content-Type':'text/html'}})});
  assert.deepEqual(await verify({serialNumber:syntheticSerial}),{status:'unavailable',reasonCode:'oem_response_invalid'});
});
