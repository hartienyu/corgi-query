// Public destinations and capability descriptions only; never expose credentials.
const channels = {
  lenovo:{mode:'automatic',url:'https://newsupport.lenovo.com.cn/guardeploySearch.html',globalUrl:'https://pcsupport.lenovo.com/us/en/warranty-lookup'},
  hp:{mode:'identity_only',url:'https://support.hp.com/cn-zh/check-warranty',globalUrl:'https://support.hp.com/us-en/check-warranty'},
  dell:{mode:'authorization_required',url:'https://www.dell.com/support/contractservices/zh-cn/',globalUrl:'https://www.dell.com/support/home/en-us'},
  gigabyte:{mode:'testing',url:'https://www.gigabyte.cn/Support/Consumer/Warranty/Check',globalUrl:'https://www.gigabyte.com/Support/Consumer/Warranty'},
  asus:{mode:'official_verification',url:'https://www.asus.com.cn/support/warranty-status-inquiry/',globalUrl:'https://www.asus.com/support/warranty-status-inquiry/'},
  apple:{mode:'official_verification',url:'https://checkcoverage.apple.com/?locale=zh_CN',globalUrl:'https://checkcoverage.apple.com/?locale=en_US'},
  razer:{mode:'official_only',url:'https://mysupport.razer.com/app/warranty-support/',globalUrl:'https://mysupport.razer.com/app/warranty-support/'},
  acer:{mode:'identity_only',url:'https://www.acer.com.cn/zbcx',globalUrl:'https://service.acer.com/warranty/en/US'},
  msi:{mode:'official_only',url:'https://account.msi.com/zh-Hans/services/warranty-book',globalUrl:'https://account.msi.com/en/services/warranty-book'},
  xiaomi:{mode:'official_only',url:'https://www.mi.com/service',globalUrl:'https://www.mi.com/global/support/warranty/'},
  mechrevo:{mode:'official_app',url:'https://www.mechrevo.com/cn/policy',globalUrl:null},
};

export function warrantyChannel(brandId) {
  const channel = channels[brandId];
  return channel ? {...channel} : {mode:'unavailable',url:null,globalUrl:null};
}

export function lookupFailure(brandId,resolved) {
  const reason = resolved?.reasonCode;
  const status = resolved?.status === 'not_found' ? 'not_found' : resolved?.status === 'not_configured' ? 'not_configured' : 'provider_unavailable';
  let message = status === 'not_found' ? '厂商未查到此序列号，请核对输入。' : status === 'not_configured' ? '该品牌暂未支持自动查询，可前往官网查看保修。' : '厂商查询暂时不可用，请稍后重试。';
  if (reason === 'invalid_serial_format') message = '序列号格式与所选品牌不符，请核对输入或品牌。';
  else if (reason === 'api_authorization_required') message = '戴尔自动保修查询需开通 TechDirect API 授权，目前可前往官网查询。';
  else if (reason === 'verification_required' || status === 'not_configured' && warrantyChannel(brandId).mode === 'official_verification') message = '该品牌保修查询需在官网完成验证，请前往官网查看。';
  else if (reason === 'oem_product_number_required') message = '厂商还需要产品编号才能确认设备，请前往官网查询。';
  else if (reason === 'oem_access_required') message = '厂商未允许本次自动查询，请前往官网查看保修。';
  else if (reason === 'oem_rate_limited') message = '厂商查询繁忙，请稍后重试或前往官网查看。';
  else if (status === 'not_configured' && warrantyChannel(brandId).mode === 'official_app') message = '机械革命请通过官方“机械革命服务”小程序查询保修，官网入口提供二维码。';
  return {status,message};
}
