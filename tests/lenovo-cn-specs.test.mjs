import test from 'node:test';
import assert from 'node:assert/strict';
import {parseLenovoCnGuideText} from '../enrichment/lenovo-cn-specs.mjs';

const about=`关于本指南\n本指南适用于下面列出的 Lenovo 产品型号。\n型号名称                     机器类型（MT）\nFixtureBook 14 G6+ IMH       FX01\nFixtureBook 14 G6+ AHP       FX02\n• 本指南可能包含未在所有型号中提供的附件。\n`;
const thinkbook=about+`规格\n尺寸（14 英寸型号）  宽322毫米\n\f内存\n类型                 • LPDDR5X，或\n                     • DDR5\n安装                 • 板载，或\n                     • 已安装插槽\n插槽数                • 0，或\n                     • 2\n大容量存储设备\n类型                 固态驱动器（SSD）\n插槽类型               M.2（2242 或 2280）\n插槽数                 2\n接口                  • PCIe Gen4x4\n                      • PCIe Gen5x4\n显示屏\n屏幕尺寸                 14.5英寸\n接口和插槽\nUSB 标准A型接口 数量2\nUSB 传输速率声明\n`;
const legion=about+`功能部件和规格\n尺寸  宽363毫米\n微处理器  请参阅系统信息\n内存        • 类型：双倍数据速率第五代（DDR5）小型双列直插式内存条（SODIMM）\n            • 物理插槽数：2\n辅助存储设备  • 类型：固态驱动器\n            • 外形规格：M.2（2242 或 2280）\n            • 插槽数：2\n            • 总线：PCI Express\n屏幕        大小16英寸\n接口和插槽   USB插槽数4\n运行环境\n`;
const parse=(text=thinkbook,options={})=>parseLenovoCnGuideText(text,{machineType:'FX02',displayName:'FixtureBook 14 G6+ AHP',...options});

test('shared Chinese specification table retains invariant SSD count and qualified configuration ranges',()=>{
  const result=parse();
  assert.equal(result.fields.ssdSlotsTotal,2);
  assert.match(result.fields.ssdType,/2242 或 2280/);
  assert.match(result.fields.ssdType,/4\.0 x4 或 5\.0 x4.*依配置/);
  assert.equal(result.fields.memorySlotsTotal,undefined);
  assert.equal(result.fields.memoryType,undefined);
  assert.equal(result.applicableModels.length,2);assert.match(result.scope,/FX02/);
});

test('inline Chinese guide rows extract explicit RAM and SSD sockets without inventing a PCIe generation',()=>{
  const result=parse(legion).fields;
  assert.equal(result.memorySlotsTotal,2);assert.equal(result.memoryType,'DDR5 SO-DIMM');
  assert.equal(result.ssdSlotsTotal,2);assert.match(result.ssdType,/M\.2 2242 或 2280；PCIe$/);
  assert.doesNotMatch(result.ssdType,/3\.0|4\.0|5\.0/);
});

test('zero slots only come from an explicit no-slot statement, not soldered capacity',()=>{
  const explicit=about+'规格\n内存\n类型 LPDDR5X-6400\n安装 板载\n插槽数 0\n显示屏\n';
  const result=parse(explicit).fields;assert.equal(result.memorySlotsTotal,0);assert.equal(result.memoryType,'LPDDR5X-6400（板载）');
  assert.equal(parse(explicit.replace('插槽数 0','容量 32GB')).fields.memorySlotsTotal,undefined);
});

test('applicability requires a unique official model/MT row; mentions elsewhere do not qualify',()=>{
  assert.deepEqual(parse(thinkbook,{machineType:'FX99'}).fields,{});
  assert.deepEqual(parse('型号FX02\n规格\n辅助存储设备\n类型 SSD\n插槽数2').fields,{});
  assert.deepEqual(parse(thinkbook,{machineType:'FX02',modelCode:'FX01000ABC'}).fields,{});
  assert.deepEqual(parse(thinkbook,{machineType:'FX02',displayName:'FixtureBook 14 G6+ IMH'}).fields,{});
  assert.equal(parse(thinkbook,{machineType:'',modelCode:'',displayName:'FixtureBook 14 G6+ AHP'}).fields.ssdSlotsTotal,2);
});

test('a scoped different-model specification must not leak into a shared guide match',()=>{
  const scoped=about+'规格\n内存（FixtureBook 14 G6+ IMH）\n类型 DDR5\n插槽数2\n辅助存储设备（FX01）\n类型SSD\n插槽数2\n';
  assert.deepEqual(parse(scoped).fields,{});
  assert.equal(parse(scoped,{machineType:'FX01',displayName:'FixtureBook 14 G6+ IMH'}).fields.memorySlotsTotal,2);
});

test('contradictory shared section counts and installed device capacities never become slot totals',()=>{
  const inconsistent=about+'规格\n内存\n类型 DDR5\n插槽数2\n内存\n类型 DDR5\n插槽数1\n辅助存储设备\n类型固态驱动器\n已安装2TB固态驱动器\n';
  const result=parse(inconsistent).fields;assert.equal(result.memorySlotsTotal,undefined);assert.equal(result.ssdSlotsTotal,undefined);
});

test('mixed HDD/SSD total and model-conditional counts remain unknown',()=>{
  const mixed=about+'规格\n辅助存储设备\n类型 SSD或机械硬盘\n插槽数2\n插槽类型 M.2 2280\n';
  assert.equal(parse(mixed).fields.ssdSlotsTotal,undefined);
  const conditional=about+'规格\n辅助存储设备\n类型 SSD\n插槽数2（部分型号）\n插槽类型 M.2 2280\n';
  assert.equal(parse(conditional).fields.ssdSlotsTotal,undefined);
  assert.deepEqual(parse(conditional.replace('类型 SSD','类型 可选SSD').replace('插槽数2（部分型号）','插槽数2')).fields,{});
});

test('table of contents and later removal instructions do not substitute for a specification section',()=>{
  const text=about+'目录\n规格 . . . . 14\n内存\n类型 DDR5\n插槽数2\n更换固态驱动器\n类型 SSD\n插槽数2\n';
  assert.deepEqual(parse(text).fields,{});
  assert.deepEqual(parseLenovoCnGuideText('x'.repeat(2_000_001),{machineType:'FX02'}).fields,{});
});
