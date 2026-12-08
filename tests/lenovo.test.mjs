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

function configurationFixture() {
  const row = (name, notes) => ({material_code:'82ZZ000AAA', material_name:name, material_notes:notes, material_number:'1'});
  return [
    {type_name:'CPU',data:[row('101.CPU型号','Synthetic Ryzen 5 CPU')]},
    {type_name:'存储设备',data:[
      row('108.标配内存','16GB(8GB*2)，DDR4 3200MHz'),
      row('110.支持最大内存','64GB'),
      row('111.硬盘','M.2 2280 NVME 512GB固态硬盘'),
      row('141.内存接口数量','内存插槽数量：2'),
      row('142.硬盘接口数量','硬盘插槽数量：2'),
    ]},
    {type_name:'主板接口',data:[row('117.集成显卡','Synthetic integrated GPU')]},
    {type_name:'显卡',data:[row('118.独立显卡','Synthetic discrete GPU')]},
  ];
}

function resolverWith({machine=syntheticMachine, warranty=warrantyFixture(), configuration=configurationFixture(), machineStatus=200, warrantyStatus=200, configurationStatus=200, onRequest} = {}) {
  return createLenovoResolver({fetchImpl:async (input, options)=>{
    const url = new URL(input);
    const isMachine = url.pathname === '/api/machine/getmachineinfo';
    const isConfiguration = url.pathname === '/api/SupportMachine/ConfigListInfo';
    assert.equal(url.origin,'https://newsupport.lenovo.com.cn');
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.Accept,'application/json');
    assert.equal(url.searchParams.get('sn') || url.pathname.split('/')[3],syntheticSerial);
    onRequest?.(url, options);
    const status = isMachine ? machineStatus : isConfiguration ? configurationStatus : warrantyStatus;
    return Response.json(status === 200 ? {statusCode:200, message:'success', data:isMachine ? machine : isConfiguration ? configuration : warranty} : {Message:'Access denied'}, {status});
  }});
}

test('Lenovo normalizes verified identity and keeps hardware expiry separate from long software services', async ()=>{
  let calls = 0;
  const result = await resolverWith({onRequest:()=>calls++})({serialNumber:syntheticSerial,brandId:'lenovo'});
  assert.equal(calls,3);
  const {configuration,...device} = result.device;
  assert.deepEqual(device,{
    displayName:'测试维修笔记本', modelCode:'82ZZ000AAA', machineType:'82ZZ',
    productId:'fixture-catalog', lookupKeys:['82ZZ000AAA','82ZZ'], productUrl:null,
  });
  assert.equal(configuration.cpu,'Synthetic Ryzen 5 CPU');
  assert.equal(configuration.gpu,'Synthetic discrete GPU');
  assert.equal(configuration.gpuType,'discrete');
  assert.equal(configuration.memory,'16GB(8GB*2)，DDR4 3200MHz');
  assert.equal(configuration.storage,'M.2 2280 NVME 512GB固态硬盘');
  assert.equal(configuration.sourceUrl,'https://newsupport.lenovo.com.cn/deviceDeploy.html');
  assert.ok(Number.isFinite(Date.parse(configuration.checkedAt)));
  assert.equal(configuration.memorySlotsTotal,2);
  assert.equal(configuration.ssdSlotsTotal,undefined);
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

test('Lenovo keeps a four-character machine type and derives MT from supported complete MTM lengths', async ()=>{
  for (const mtm of ['FX10','FX11000AAA','FX120000000A']) {
    const result = await resolverWith({machine:{...syntheticMachine,MTM:mtm},configuration:[]})({serialNumber:syntheticSerial,brandId:'lenovo'});
    assert.equal(result.device.modelCode,mtm);
    assert.equal(result.device.machineType,mtm.slice(0,4));
    assert.ok(result.device.lookupKeys.includes(mtm.slice(0,4)));
  }
  for (const mtm of ['FX1','FX100','FX1000','FX10-000AA','FX100000000AA']) {
    const result = await resolverWith({machine:{...syntheticMachine,MTM:mtm},configuration:[]})({serialNumber:syntheticSerial,brandId:'lenovo'});
    assert.equal(result.device.machineType,null,mtm);
  }
});

test('Lenovo derives main hardware coverage from explicit service classes when baseinfo is absent', async ()=>{
  const warranty = warrantyFixture();
  warranty.baseinfo = [];
  const extension = warranty.detailinfo.other[0];
  extension.type = 1;
  extension.EndDate = '2028-01-14';
  extension.PartEndDate = '2028-01-14 00:00:00';
  const result = await resolverWith({warranty})({serialNumber:syntheticSerial,brandId:'lenovo'});
  assert.equal(result.warranty.status,'active');
  assert.equal(result.warranty.startDate,'2020-12-16');
  assert.equal(result.warranty.endDate,'2028-01-14');
  assert.deepEqual(result.warranty.coverages.map(item=>[item.name,item.type,item.status,item.startDate,item.endDate]),[
    ['笔记本标准服务','base','expired','2020-12-16','2022-01-14'],
    ['整机延保（不含电池）','extension','active','2022-01-15','2028-01-14'],
    ['软件咨询服务','service','active','2020-12-16','2041-01-14'],
  ]);
  assert.equal(result.warranty.coverages[1].parts.endDate,'2028-01-14');
});

test('Lenovo main service excludes accidental cover and long software regardless of response order', async ()=>{
  for (const reverse of [false,true]) {
    const warranty = warrantyFixture();
    // The actual public API shape can put the accidental-cover date in this
    // generic summary, while the website rebuilds main service from details.
    warranty.baseinfo[0].EndDate = '2024-01-07';
    const base = warranty.detailinfo.warranty[0];
    Object.assign(base,{StartDate:'2023-06-08',EndDate:'2024-07-07',
      PartStartDate:'2023-06-08 00:00:00',PartEndDate:'2024-07-07 00:00:00',
      LaborStartDate:'2023-06-08 00:00:00',LaborEndDate:'2024-07-07 00:00:00'});
    const extension = warranty.detailinfo.other[0];
    Object.assign(extension,{StartDate:'2024-07-08',EndDate:'2025-07-07',
      PartStartDate:'2024-07-08 00:00:00',PartEndDate:'2025-07-07 00:00:00'});
    const accidental = {ServiceProductName:'消费笔记本6个月保障服务',ServiceProductSmallClass:'意外保',type:2,
      StartDate:'2023-06-08',EndDate:'2024-01-07',PartStartDate:'2023-06-08 00:00:00',PartEndDate:'2024-01-07 00:00:00'};
    warranty.detailinfo.other.push(accidental);
    warranty.detailinfo.other[1].EndDate = '2043-07-07';
    warranty.baseinfo.push({...extension,category:2},{...accidental,category:0});
    if (reverse) {
      warranty.baseinfo.reverse();
      warranty.detailinfo.other.reverse();
    }
    const result = await resolverWith({warranty})({serialNumber:syntheticSerial});
    assert.equal(result.warranty.startDate,'2023-06-08');
    assert.equal(result.warranty.endDate,'2025-07-07');
    assert.equal(result.warranty.status,'expired');
    assert.equal(result.warranty.coverages.find(item=>item.name === '消费笔记本6个月保障服务').endDate,'2024-01-07');
    assert.equal(result.warranty.coverages.find(item=>item.name === '软件咨询服务').endDate,'2043-07-07');
  }
});

test('Lenovo does not promote later accidental, software, added-part or out-of-warranty services into main warranty', async ()=>{
  const warranty = warrantyFixture();
  const row = (name,serviceClass) => ({ServiceProductName:name,ServiceProductSmallClass:serviceClass,type:0,
    StartDate:'2020-12-16',EndDate:'2049-01-14',PartStartDate:'2020-12-16 00:00:00',PartEndDate:'2049-01-14 00:00:00'});
  warranty.detailinfo.other.push(row('意外保障','意外保'),row('软件保障','消费特色产品延保类'),
    row('原厂部件加装服务','EB延保类'),row('保外维修服务','基础服务'),
    {...row('无部件或人工期限的泛服务','基础服务'),PartStartDate:null,PartEndDate:null});
  const result = await resolverWith({warranty})({serialNumber:syntheticSerial});
  assert.equal(result.warranty.endDate,'2023-01-14');
  assert.equal(result.warranty.status,'expired');
  assert.equal(result.warranty.coverages.filter(item=>item.endDate === '2049-01-14').length,5);
  assert.equal(result.warranty.coverages.find(item=>item.name === '软件保障').type,'service');
});

test('Lenovo generic dates without any Part or Labor coverage do not establish main warranty', async ()=>{
  const warranty = {baseinfo:[{ServiceProductName:'保修服务',category:0,type:0,EndDate:'2049-01-14'}],
    detailinfo:{warranty:[],onsite:[],other:[{ServiceProductName:'泛服务',ServiceProductSmallClass:'基础服务',
      StartDate:'2020-12-16',EndDate:'2049-01-14',type:0}]}};
  const result = await resolverWith({warranty})({serialNumber:syntheticSerial});
  assert.equal(result.warranty.status,'unknown');
  assert.equal(result.warranty.startDate,null);
  assert.equal(result.warranty.endDate,null);
  assert.equal(result.warranty.coverages[0].endDate,'2049-01-14');
});

test('Lenovo main warranty requires a complete Part pair or a complete Labor pair from the same service', async ()=>{
  const row = fields => ({ServiceProductName:'Fixture hardware service',ServiceProductSmallClass:'EB延保类',type:0,...fields});
  const warranty = {baseinfo:[],detailinfo:{warranty:[],onsite:[],other:[
    row({PartStartDate:'2020-01-01'}),row({PartEndDate:'2049-01-01'}),
    row({PartStartDate:'2020-01-01',LaborEndDate:'2049-01-01'}),
  ]}};
  const incomplete = await resolverWith({warranty})({serialNumber:syntheticSerial});
  assert.equal(incomplete.warranty.status,'unknown');
  assert.equal(incomplete.warranty.startDate,null);
  assert.equal(incomplete.warranty.endDate,null);
  warranty.detailinfo.other.push(row({PartStartDate:'2020-01-01',LaborStartDate:'2030-01-01',LaborEndDate:'2031-01-01'}));
  const labor = await resolverWith({warranty})({serialNumber:syntheticSerial});
  assert.equal(labor.warranty.startDate,'2030-01-01');
  assert.equal(labor.warranty.endDate,'2031-01-01');
});

test('Lenovo retains identified model when only warranty API requires authorization', async ()=>{
  const result = await resolverWith({warrantyStatus:401})({serialNumber:syntheticSerial});
  assert.equal(result.device.modelCode,'82ZZ000AAA');
  assert.equal(result.warranty.status,'unknown');
  assert.equal(result.warranty.startDate,null);
  assert.equal(result.warranty.endDate,null);
  assert.deepEqual(result.warranty.coverages,[]);
  assert.equal(result.warranty.reasonCode,'oem_access_required');
  assert.equal(result.device.configuration.cpu,'Synthetic Ryzen 5 CPU');
});

test('Lenovo factory configuration failure does not discard the verified identity or warranty', async ()=>{
  const result = await resolverWith({configurationStatus:401})({serialNumber:syntheticSerial});
  assert.equal(result.device.modelCode,'82ZZ000AAA');
  assert.equal(result.warranty.status,'expired');
  assert.deepEqual(result.device.configuration,{
    cpu:null,gpu:null,gpuType:null,memory:null,storage:null,memorySlotsTotal:null,
    sourceUrl:'https://newsupport.lenovo.com.cn/deviceDeploy.html',
    checkedAt:result.warranty.checkedAt,reasonCode:'oem_access_required',
  });
});

test('Lenovo rejects configuration for another MTM while preserving independently verified results', async ()=>{
  const configuration = configurationFixture();
  configuration[0].data[0].material_code = '82ZZOTHERX';
  const result = await resolverWith({configuration})({serialNumber:syntheticSerial});
  assert.equal(result.device.modelCode,'82ZZ000AAA');
  assert.equal(result.device.configuration.reasonCode,'oem_configuration_mismatch');
  for (const key of ['cpu','gpu','gpuType','memory','storage']) assert.equal(result.device.configuration[key],null);
  assert.equal(result.warranty.endDate,'2023-01-14');
});

test('Lenovo missing factory fields stay null and integrated GPU is used only without discrete GPU data', async ()=>{
  const configuration = configurationFixture();
  configuration[3].data[0].material_notes = '无';
  configuration[1].data = configuration[1].data.filter(row=>!row.material_name.includes('标配内存'));
  configuration[1].data.find(row=>row.material_name === '111.硬盘').material_notes = 'N/A';
  const result = await resolverWith({configuration})({serialNumber:syntheticSerial});
  assert.equal(result.device.configuration.gpu,'Synthetic integrated GPU');
  assert.equal(result.device.configuration.gpuType,'integrated');
  assert.equal(result.device.configuration.memory,null);
  assert.equal(result.device.configuration.storage,null);
  assert.equal(result.device.configuration.cpu,'Synthetic Ryzen 5 CPU');
});

test('Lenovo graphics classification requires valid verified OEM labels, with discrete values taking precedence', async ()=>{
  const row = (label,notes) => ({material_code:syntheticMachine.MTM,material_name:label,material_notes:notes});
  const cases = [
    {rows:[],type:null,gpu:null},
    {rows:[row('117.集成显卡','Synthetic arbitrary graphics name')],type:'integrated',gpu:'Synthetic arbitrary graphics name'},
    {rows:[row('117.集成显卡','Synthetic integrated GPU'),row('118.独立显卡','Synthetic discrete GPU')],type:'discrete',gpu:'Synthetic discrete GPU'},
    {rows:[row('117.集成显卡','未知'),row('118.独立显卡','无')],type:null,gpu:null},
    {rows:[row('117.GPU','Synthetic integrated GPU')],type:null,gpu:null},
    {rows:[row('118.独立显卡','Synthetic integrated-name GPU')],type:'discrete',gpu:'Synthetic integrated-name GPU'},
    {rows:[row('117.集成显卡',syntheticSerial)],type:null,gpu:null},
  ];
  for (const {rows,type,gpu} of cases) {
    const result = await resolverWith({configuration:[{type_name:'显卡',data:rows}]})({serialNumber:syntheticSerial});
    assert.equal(result.device.configuration.gpuType,type);
    assert.equal(result.device.configuration.gpu,gpu);
  }
});

test('Lenovo memory slot count comes only from the explicit OEM 141 field, never capacity or installed module count', async ()=>{
  const configuration = configurationFixture();
  configuration[1].data = configuration[1].data.filter(row=>row.material_name !== '141.内存接口数量');
  const capacityOnly = await resolverWith({configuration})({serialNumber:syntheticSerial});
  assert.equal(capacityOnly.device.configuration.memory,'16GB(8GB*2)，DDR4 3200MHz');
  assert.equal(capacityOnly.device.configuration.memorySlotsTotal,null);
  assert.equal(capacityOnly.device.configuration.ssdSlotsTotal,undefined);
  configuration[1].data.push({material_code:'82ZZ000AAA',material_name:'141.内存接口数量',material_notes:'内存插槽数量：2',material_number:'1'});
  const explicit = await resolverWith({configuration})({serialNumber:syntheticSerial});
  assert.equal(explicit.device.configuration.memorySlotsTotal,2);
});

test('Lenovo explicit memory slot counts keep zero and reject invalid or mismatched values', async ()=>{
  for (const [value,expected] of [['0',0],['内存插槽数量：16',16],['内存插槽数量：17',null],['16GB',null],['8GB*2',null],['-1',null]]) {
    const configuration = configurationFixture();
    configuration[1].data.find(row=>row.material_name === '141.内存接口数量').material_notes = value;
    assert.equal((await resolverWith({configuration})({serialNumber:syntheticSerial})).device.configuration.memorySlotsTotal,expected);
  }
  const configuration = configurationFixture();
  configuration[1].data.find(row=>row.material_name === '141.内存接口数量').material_code = '82ZZOTHERX';
  const mismatched = await resolverWith({configuration})({serialNumber:syntheticSerial});
  assert.equal(mismatched.device.configuration.memorySlotsTotal,null);
  assert.equal(mismatched.device.configuration.reasonCode,'oem_configuration_mismatch');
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
  assert.equal(calls,3);
});

test('Lenovo unknown device and non-JSON verification response fail without invented dates', async ()=>{
  const unknown = await resolverWith({machine:''})({serialNumber:syntheticSerial});
  assert.deepEqual(unknown,{status:'not_found',reasonCode:'oem_not_found'});
  const verify = createLenovoResolver({fetchImpl:async()=>new Response('<h1>Verification required</h1>',{headers:{'Content-Type':'text/html'}})});
  assert.deepEqual(await verify({serialNumber:syntheticSerial}),{status:'unavailable',reasonCode:'oem_response_invalid'});
});

test('Lenovo overseas serial falls back to global pcsupport API and resolves global warranty when enabled', async ()=>{
  const resolver = createLenovoResolver({
    enableGlobalFallback: true,
    fetchImpl: async url => {
      const href = String(url);
      if (href.startsWith('https://newsupport.lenovo.com.cn/')) return new Response(JSON.stringify({statusCode:500,data:null}),{headers:{'Content-Type':'application/json'}});
      if (href.startsWith('https://pcsupport.lenovo.com/us/en/api/v4/mse/getproducts')) {
        return new Response(JSON.stringify([{Name:'ThinkPad X1 Carbon Gen 11 (Type 21HM)',Id:'LAPTOPS-AND-NETBOOKS/THINKPAD-X-SERIES-LAPTOPS/THINKPAD-X1-CARBON-11TH-GEN-TYPE-21HM-21HN/21HM002GUS'}]),{headers:{'Content-Type':'application/json'}});
      }
      if (href.startsWith('https://pcsupport.lenovo.com/us/en/api/v4/upsell/redport/getIbaseInfo')) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            oow: false,
            systemTime: '2025-06-01T00:00:00Z',
            machineInfo: { product: '21HM002GUS', type: '21HM', productName: 'ThinkPad X1 Carbon Gen 11 (Type 21HM)', serial: syntheticSerial },
            baseWarranties: [{ name: '3Y Depot Warranty', startDate: '2024-01-10', endDate: '2027-01-09', category: 'MACHINE', description: 'Depot service' }],
            upgradeWarranties: [],
          }
        }), {headers:{'Content-Type':'application/json'}});
      }
      throw new Error('Unexpected URL: ' + href);
    }
  });
  const result = await resolver({serialNumber:syntheticSerial});
  assert.equal(result.device.displayName, 'ThinkPad X1 Carbon Gen 11 (Type 21HM)');
  assert.equal(result.device.modelCode, '21HM002GUS');
  assert.equal(result.device.machineType, '21HM');
  assert.equal(result.warranty.status, 'active');
  assert.equal(result.warranty.startDate, '2024-01-10');
  assert.equal(result.warranty.endDate, '2027-01-09');
  assert.equal(result.warranty.coverages.length, 1);
  assert.equal(result.warranty.sourceUrl, 'https://pcsupport.lenovo.com/us/en/warranty-lookup');
});

test('Lenovo CN identity hit falls back to global getIbaseInfo when CN warranty is missing', async ()=>{
  const resolver = createLenovoResolver({
    enableGlobalFallback: true,
    fetchImpl: async url => {
      const href = String(url);
      if (href.includes('/api/machine/getmachineinfo')) return new Response(JSON.stringify({statusCode:200,data:syntheticMachine}),{headers:{'Content-Type':'application/json'}});
      if (href.includes('/drivewarrantyinfo')) return new Response(JSON.stringify({statusCode:500,data:null}),{headers:{'Content-Type':'application/json'}});
      if (href.includes('/ConfigListInfo')) return new Response(JSON.stringify({statusCode:500,data:null}),{headers:{'Content-Type':'application/json'}});
      if (href.includes('/api/v4/mse/getproducts')) return new Response(JSON.stringify([]),{headers:{'Content-Type':'application/json'}});
      if (href.includes('/api/v4/upsell/redport/getIbaseInfo')) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            oow: true,
            systemTime: '2026-01-01T00:00:00Z',
            machineInfo: { product: '82ZZ000AAA', type: '82ZZ', serial: syntheticSerial },
            baseWarranties: [{ name: '2Y Depot Warranty', startDate: '2020-01-01', endDate: '2021-12-31', category: 'MACHINE' }],
          }
        }), {headers:{'Content-Type':'application/json'}});
      }
      throw new Error('Unexpected URL: ' + href);
    }
  });
  const result = await resolver({serialNumber:syntheticSerial});
  assert.equal(result.device.modelCode, '82ZZ000AAA');
  assert.equal(result.warranty.status, 'expired');
  assert.equal(result.warranty.startDate, '2020-01-01');
  assert.equal(result.warranty.endDate, '2021-12-31');
  assert.equal(result.warranty.sourceUrl, 'https://pcsupport.lenovo.com/us/en/warranty-lookup');
});
